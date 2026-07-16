'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const zlib = require('node:zlib');
const { RelayLogsError } = require('./errors');

const COMPRESSED_PAYLOAD_MARKER = '__RELAY_LOGS_PAYLOAD_GZIP_BASE64__';
const MAX_DECOMPRESSED_BYTES = 32 * 1024 * 1024;

const ADAS_PIPE_LINE =
  /^\s*([A-Za-z]+)\s*\|\s*([^|]*)\|\s*([^|]*)\|\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\s*\|/;
const PREFIXED_PIPE_LINE =
  /^\s*([A-Za-z]+):\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})(?:\.\d+)?\s*\|\s*([^|]*)\|\s*([^|]*)\s*\|/;
const PREFIXED_LINE = /^\s*([A-Za-z]+):\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})(?:\.\d+)?(?:\s|$)/;
const BRACKETED_REQUEST_ID = /\b(?:REQ_ID|REQUEST_ID)\[([^\]]+)\]/;

function timestampToEpoch(value, utcOffsetMinutes) {
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(value);
  if (!match) {
    return null;
  }
  const [, year, month, day, hour, minute, second] = match.map(Number);
  return Date.UTC(year, month - 1, day, hour, minute, second) - utcOffsetMinutes * 60_000;
}

function severity(value) {
  const level = value.toLowerCase();
  if (level === 'fatal') {
    return 'critical';
  }
  if (level === 'warn') {
    return 'warning';
  }
  if (['trace', 'debug', 'info', 'notice', 'warning', 'error', 'critical'].includes(level)) {
    return level;
  }
  return 'unknown';
}

function decodeLogPayload(output) {
  const buffer = Buffer.isBuffer(output) ? output : Buffer.from(String(output), 'utf8');
  const text = buffer.toString('ascii').trimStart();
  if (!text.startsWith(COMPRESSED_PAYLOAD_MARKER)) {
    return buffer;
  }
  const encoded = text.slice(COMPRESSED_PAYLOAD_MARKER.length).replace(/\s/g, '');
  try {
    return zlib.gunzipSync(Buffer.from(encoded, 'base64'), { maxOutputLength: MAX_DECOMPRESSED_BYTES });
  } catch (_error) {
    throw new RelayLogsError('transport_invalid', 'Relay log payload could not be decoded', 502);
  }
}

function parseLine(body) {
  const adas = ADAS_PIPE_LINE.exec(body);
  if (adas) {
    return { level: adas[1], timestamp: adas[4], requestId: adas[3].trim() };
  }
  const prefixedPipe = PREFIXED_PIPE_LINE.exec(body);
  if (prefixedPipe) {
    return { level: prefixedPipe[1], timestamp: prefixedPipe[2], requestId: prefixedPipe[4].trim() };
  }
  const prefixed = PREFIXED_LINE.exec(body);
  if (!prefixed) {
    return null;
  }
  const requestId = BRACKETED_REQUEST_ID.exec(body)?.[1]?.trim() || '';
  return { level: prefixed[1], timestamp: prefixed[2], requestId };
}

function parseLogOutput(output, context) {
  const lines = decodeLogPayload(output).toString('utf8').split(/\r?\n/);
  const result = [];
  for (const encodedLine of lines) {
    if (!encodedLine) {
      continue;
    }
    const tab = encodedLine.indexOf('\t');
    if (tab < 1) {
      continue;
    }
    const file = encodedLine.slice(0, tab);
    const body = encodedLine.slice(tab + 1);
    const parsed = parseLine(body);
    if (!parsed) {
      continue;
    }
    const timestamp = timestampToEpoch(parsed.timestamp, context.utcOffsetMinutes);
    if (timestamp == null) {
      continue;
    }
    const requestId = parsed.requestId;
    const id = crypto
      .createHash('sha256')
      .update(`${context.profileId}\0${context.sourceId}\0${context.instance || ''}\0${file}\0${body}`)
      .digest('hex');
    result.push({
      timestamp,
      body,
      severity: severity(parsed.level),
      id,
      requestId,
      labels: {
        ...(context.project ? { project: context.project } : {}),
        environment: context.environment,
        service: context.service,
        ...(context.runtime ? { runtime: context.runtime } : {}),
        source: context.sourceId,
        ...(context.instance ? { instance: context.instance } : {}),
        file: path.basename(file),
      },
    });
  }
  return result;
}

module.exports = {
  COMPRESSED_PAYLOAD_MARKER,
  MAX_DECOMPRESSED_BYTES,
  decodeLogPayload,
  parseLogOutput,
  severity,
  timestampToEpoch,
};
