#!/usr/bin/env node
'use strict';

const { loadCatalog } = require('./lib/catalog');
const { CnapDiscoveryService } = require('./lib/cnap');
const { createServer } = require('./lib/server');
const { SessionPool } = require('./lib/session-pool');

function main(env = process.env) {
  const host = env.RELAY_LOGS_BIND || '127.0.0.1';
  const port = Number(env.RELAY_LOGS_PORT || 4319);
  const queryTimeoutMs = Number(env.RELAY_LOGS_QUERY_TIMEOUT_MS || 120_000);
  const token = env.RELAY_LOGS_API_TOKEN || '';
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('RELAY_LOGS_PORT is invalid');
  }
  if (!Number.isInteger(queryTimeoutMs) || queryTimeoutMs < 1_000 || queryTimeoutMs > 300_000) {
    throw new Error('RELAY_LOGS_QUERY_TIMEOUT_MS is invalid');
  }
  if (!['127.0.0.1', '::1', 'localhost'].includes(host) && !token) {
    throw new Error('RELAY_LOGS_API_TOKEN is required when binding outside loopback');
  }
  const catalog = loadCatalog({ env });
  const sessionPool = new SessionPool();
  const instanceDiscovery = new CnapDiscoveryService({ sessionPool, timeoutMs: queryTimeoutMs });
  const server = createServer({ catalog, sessionPool, instanceDiscovery, token, queryTimeoutMs });
  server.listen(port, host, () => {
    process.stdout.write(`Relay Logs gateway listening on http://${host}:${port}\n`);
  });
  const stop = () => {
    sessionPool.close();
    server.close(() => process.exit(0));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return { server, sessionPool };
}

if (require.main === module) {
  main();
}

module.exports = { main };
