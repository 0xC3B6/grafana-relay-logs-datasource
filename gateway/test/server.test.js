'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { validateCatalog } = require('../lib/catalog');
const { createServer } = require('../lib/server');

function createCatalog(profileOverrides = {}) {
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
          ...profileOverrides,
        },
      },
    },
    {}
  );
}

async function withServer(callback, options = {}) {
  const sessionPool = options.sessionPool || {
    sessions: new Map(),
    async execute() {
      return Buffer.from('/srv/log/meta.log\tINFO | SERVICE | req-1 | 2026-07-14 20:03:43 | message\n');
    },
  };
  const server = createServer({
    catalog: options.catalog || createCatalog(),
    sessionPool,
    instanceDiscovery: options.instanceDiscovery,
    logger: { error() {} },
  });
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
    assert.equal(catalog.profiles[0].project, 'adas');
    assert.equal(catalog.profiles[0].runtime, 'physical');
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
    assert.equal(body.logs[0].labels.project, 'adas');
    assert.equal(body.logs[0].labels.runtime, 'physical');
    assert.equal(body.logs[0].labels.instance, 'ADAS sandbox');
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

test('gateway aborts Relay work when the HTTP client disconnects', async () => {
  let started;
  const executionStarted = new Promise((resolve) => {
    started = resolve;
  });
  let relaySignal;
  const sessionPool = {
    sessions: new Map(),
    execute(_profile, _script, options) {
      relaySignal = options.signal;
      started();
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('client disconnected')), { once: true });
      });
    },
  };
  await withServer(
    async (baseUrl) => {
      const request = require('node:http').request(`${baseUrl}/query`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      });
      request.on('error', () => {});
      request.end(
        JSON.stringify({
          profile: 'adas-sandbox',
          source: 'meta',
          from: Date.UTC(2026, 6, 14, 12),
          to: Date.UTC(2026, 6, 14, 13),
        })
      );
      await executionStarted;
      request.destroy();
      if (!relaySignal.aborted) {
        await new Promise((resolve) => relaySignal.addEventListener('abort', resolve, { once: true }));
      }
      assert.equal(relaySignal.aborted, true);
    },
    { sessionPool }
  );
});

test('gateway exposes project-scoped aggregate queries', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/aggregate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        project: 'adas',
        service: '*',
        environment: '*',
        runtime: '*',
        instance: '*',
        source: 'meta',
        from: Date.UTC(2026, 6, 14, 12),
        to: Date.UTC(2026, 6, 14, 13),
        limit: 50,
      }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.logs[0].labels.project, 'adas');
    assert.equal(body.stats.targets, 1);
    assert.equal(body.stats.succeeded, 1);
    assert.equal(body.stats.failed, 0);
  });
});

test('gateway discovers Running Pods and executes a query in the selected Pod', async () => {
  const catalog = createCatalog({
    discovery: {
      type: 'cnap',
      account: 'example-account',
      environment: 'dev',
      cluster: 'example-cluster',
      application: 'php-meta',
      container: 'php-meta',
    },
  });
  const instances = [{ id: 'php-meta-a', label: 'php-meta-a', status: 'Running' }];
  const resolved = [];
  const instanceDiscovery = {
    async list() {
      return instances;
    },
    async resolve(_profile, requested) {
      resolved.push(requested);
      return instances[0];
    },
  };
  const scripts = [];
  const executionProfiles = [];
  const executionOptions = [];
  const sessionPool = {
    sessions: new Map(),
    async execute(profile, script, options) {
      executionProfiles.push(profile);
      scripts.push(script);
      executionOptions.push(options);
      return Buffer.from('/srv/log/meta.log\tINFO | SERVICE | req-1 | 2026-07-14 20:03:43 | message\n');
    },
  };
  await withServer(
    async (baseUrl) => {
      const listResponse = await fetch(`${baseUrl}/instances?profile=adas-sandbox`);
      assert.equal(listResponse.status, 200);
      assert.deepEqual((await listResponse.json()).instances, instances);

      const response = await fetch(`${baseUrl}/query`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          profile: 'adas-sandbox',
          source: 'meta',
          instance: 'php-meta-a',
          from: Date.UTC(2026, 6, 14, 12),
          to: Date.UTC(2026, 6, 14, 13),
        }),
      });
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.deepEqual(resolved, ['php-meta-a']);
      assert.equal(scripts.length, 1);
      assert.match(executionProfiles[0].id, /^cnap-control:/);
      assert.match(executionOptions[0].entryCommand, /--no-update exec 'php-meta-a'/);
      assert.equal(executionOptions[0].entryPrompt, catalog.profiles[0].sshPrompt);
      assert.equal(body.logs[0].labels.instance, 'php-meta-a');
      assert.equal(body.stats.instance, 'php-meta-a');
    },
    { catalog, instanceDiscovery, sessionPool }
  );
});
