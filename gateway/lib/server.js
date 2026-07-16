'use strict';

const crypto = require('node:crypto');
const http = require('node:http');
const { findProfile, findTarget, publicCatalog } = require('./catalog');
const { aggregateQuery } = require('./aggregate');
const { buildCnapEntryCommand, cnapControlProfile } = require('./cnap');
const { RelayLogsError } = require('./errors');
const { parseLogOutput } = require('./log-parser');
const { buildRemoteScript, normalizeQuery } = require('./query');

const MAX_BODY_BYTES = 64 * 1024;

function json(response, statusCode, body) {
  if (response.destroyed || response.writableEnded) {
    return;
  }
  response.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}

function requestCancellation(request, response) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const abortOnEarlyClose = () => {
    if (!response.writableEnded) {
      abort();
    }
  };
  request.once('aborted', abort);
  response.once('close', abortOnEarlyClose);
  return {
    signal: controller.signal,
    cleanup() {
      request.removeListener('aborted', abort);
      response.removeListener('close', abortOnEarlyClose);
    },
  };
}

function secureEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function authorized(request, token) {
  if (!token) {
    return true;
  }
  const header = String(request.headers.authorization || '');
  if (header.startsWith('Bearer ')) {
    return secureEqual(header.slice(7), token);
  }
  if (header.startsWith('Basic ')) {
    let decoded = '';
    try {
      decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    } catch (_error) {
      return false;
    }
    return secureEqual(decoded.slice(decoded.indexOf(':') + 1), token);
  }
  return false;
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    request.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) {
        reject(new RelayLogsError('body_too_large', 'Request body is too large', 413));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (_error) {
        reject(new RelayLogsError('query_invalid', 'Request body is invalid', 400));
      }
    });
    request.on('error', () => reject(new RelayLogsError('request_failed', 'Request could not be read', 400)));
  });
}

function createHandler({
  catalog,
  sessionPool,
  instanceDiscovery,
  token = '',
  logger = console,
  queryTimeoutMs = 120_000,
}) {
  return async function handler(request, response) {
    const cancellation = requestCancellation(request, response);
    try {
      if (!authorized(request, token)) {
        json(response, 401, { error: { code: 'unauthorized', message: 'Authentication required' } });
        return;
      }
      const url = new URL(request.url, 'http://relay-logs.local');
      if (request.method === 'GET' && url.pathname === '/health') {
        json(response, 200, { status: 'ok', profiles: catalog.profiles.length, sessions: sessionPool.sessions.size });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/catalog') {
        json(response, 200, publicCatalog(catalog));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/instances') {
        const profile = findProfile(catalog, url.searchParams.get('profile'));
        if (!profile.discovery) {
          json(response, 200, { instances: [] });
          return;
        }
        if (!instanceDiscovery) {
          throw new RelayLogsError('discovery_unavailable', 'CNAP Pod discovery is unavailable', 500);
        }
        json(response, 200, { instances: await instanceDiscovery.list(profile) });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/query') {
        const started = Date.now();
        const body = await readJson(request);
        const { profile, source } = findTarget(catalog, body.profile, body.source);
        const query = normalizeQuery(body, profile);
        let instance;
        let executionProfile = profile;
        let entryCommand = '';
        let entryPrompt = '';
        if (profile.discovery) {
          if (!instanceDiscovery) {
            throw new RelayLogsError('discovery_unavailable', 'CNAP Pod discovery is unavailable', 500);
          }
          instance = await instanceDiscovery.resolve(profile, body.instance);
          executionProfile = cnapControlProfile(profile);
          entryCommand = buildCnapEntryCommand(profile.discovery, instance.id);
          entryPrompt = profile.entryPrompt || profile.sshPrompt;
        }
        const output = await sessionPool.execute(executionProfile, buildRemoteScript(query, source), {
          timeoutMs: queryTimeoutMs,
          signal: cancellation.signal,
          entryCommand,
          entryPrompt,
        });
        const logs = parseLogOutput(output, {
          profileId: profile.id,
          sourceId: source.id,
          project: profile.project,
          environment: profile.environment,
          service: profile.service,
          runtime: profile.runtime,
          instance: instance?.id || profile.instanceLabel,
          utcOffsetMinutes: profile.utcOffsetMinutes,
        });
        json(response, 200, {
          logs,
          stats: {
            returned: logs.length,
            limit: query.limit,
            truncated: logs.length >= query.limit,
            durationMs: Date.now() - started,
            instance: instance?.id || profile.instanceLabel,
          },
        });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/aggregate') {
        const body = await readJson(request);
        json(
          response,
          200,
          await aggregateQuery(body, {
            catalog,
            sessionPool,
            instanceDiscovery,
            queryTimeoutMs,
            signal: cancellation.signal,
          })
        );
        return;
      }
      json(response, 404, { error: { code: 'not_found', message: 'Endpoint not found' } });
    } catch (error) {
      if (cancellation.signal.aborted || response.destroyed) {
        return;
      }
      const known = error instanceof RelayLogsError;
      logger.error?.(`[relay-logs] ${known ? error.category : 'internal_error'}`);
      json(response, known ? error.statusCode : 500, {
        error: {
          code: known ? error.category : 'internal_error',
          message: known ? error.message : 'Relay Logs gateway failed',
        },
      });
    } finally {
      cancellation.cleanup();
    }
  };
}

function createServer(options) {
  return http.createServer(createHandler(options));
}

module.exports = {
  MAX_BODY_BYTES,
  authorized,
  createHandler,
  createServer,
  readJson,
  requestCancellation,
  secureEqual,
};
