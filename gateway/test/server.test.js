'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { validateCatalog } = require('../lib/catalog');
const { createServer } = require('../lib/server');

function createCatalog() {
  return validateCatalog(
    {
      version: 1,
      profiles: {
        'adas-sandbox': {
          label: 'ADAS sandbox',
          environment: 'sandbox',
          service: 'adas',
          relayCommand: '/bin/relay',
          relayArgs: [],
          relayPrompt: 'RELAY> \\$',
          relayPasswordEnv: '',
          sshTarget: 'user@example.invalid',
          sshPrompt: '[$#] $',
          sshPasswordEnv: '',
          timezone: 'Asia/Shanghai',
          utcOffsetMinutes: 480,
          sources: [{ id: 'meta', label: 'Meta', paths: ['/srv/log/meta.log'] }],
        },
      },
    },
    {}
  );
}

async function withServer(callback) {
  const sessionPool = {
    sessions: new Map(),
    async execute() {
      return Buffer.from('/srv/log/meta.log\tINFO | SERVICE | req-1 | 2026-07-14 20:03:43 | message\n');
    },
  };
  const server = createServer({ catalog: createCatalog(), sessionPool, logger: { error() {} } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
    await once(server, 'close');
  }
}

test('gateway exposes a safe catalog and structured log results', async () => {
  await withServer(async (baseUrl) => {
    const catalog = await fetch(`${baseUrl}/catalog`).then((response) => response.json());
    assert.equal(catalog.profiles[0].id, 'adas-sandbox');
    assert.equal(catalog.profiles[0].sshTarget, undefined);

    const response = await fetch(`${baseUrl}/query`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        profile: 'adas-sandbox',
        source: 'meta',
        from: Date.UTC(2026, 6, 14, 12),
        to: Date.UTC(2026, 6, 14, 13),
        limit: 50,
      }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.logs[0].requestId, 'req-1');
    assert.equal(body.stats.returned, 1);
  });
});

test('gateway rejects unknown targets before opening a Relay session', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/query`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profile: 'missing', source: 'meta', from: 1, to: 2 }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'target_not_found');
  });
});
