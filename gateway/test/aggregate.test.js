'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { aggregateQuery, buildTargets, selectProfiles } = require('../lib/aggregate');
const { validateCatalog } = require('../lib/catalog');
const { RelayLogsError } = require('../lib/errors');

function profile(label, environment, overrides = {}) {
  return {
    label,
    project: 'waf',
    projectLabel: 'WAF',
    environment,
    service: 'bss-meta',
    runtime: 'cnap',
    runtimeLabel: 'CNAP',
    relayCommand: '/bin/relay',
    relayArgs: [],
    relayPrompt: 'RELAY> \\$',
    relayPasswordEnv: '',
    sshTarget: 'reader@example.invalid',
    sshPrompt: '[$#] $',
    sshPasswordEnv: '',
    timezone: 'Asia/Shanghai',
    utcOffsetMinutes: 480,
    discovery: {
      type: 'cnap',
      account: 'account-a',
      environment,
      cluster: 'cluster-a',
      application: 'bss-meta',
      container: 'bss-meta',
    },
    sources: [
      { id: 'service', label: 'Service logs', paths: ['/srv/log/service.log'] },
      { id: 'error', label: 'Error logs', paths: ['/srv/log/error.log'] },
    ],
    ...overrides,
  };
}

function catalog() {
  return validateCatalog(
    {
      version: 1,
      profiles: {
        'waf-bss-dev': profile('WAF BSS dev', 'dev'),
        'waf-bss-sandbox': profile('WAF BSS sandbox', 'sandbox'),
        'adas-static': profile('ADAS physical', 'sandbox', {
          project: 'adas',
          projectLabel: 'ADAS',
          service: 'php-meta',
          runtime: 'physical',
          discovery: undefined,
          instanceLabel: 'host-a',
        }),
      },
    },
    {}
  );
}

const range = {
  from: Date.UTC(2026, 6, 15, 1),
  to: Date.UTC(2026, 6, 15, 4),
};

test('aggregate scope selection keeps project required and treats * as all descendants', () => {
  const value = catalog();
  assert.deepEqual(
    selectProfiles(value, { project: 'waf', service: 'bss-meta', environment: '*', runtime: 'cnap' }).map(
      (item) => item.id
    ),
    ['waf-bss-dev', 'waf-bss-sandbox']
  );
  assert.deepEqual(selectProfiles(value, { profile: 'waf-bss-dev' }).map((item) => item.id), ['waf-bss-dev']);
  assert.throws(() => selectProfiles(value, { service: 'bss-meta' }), /project is required/);
});

test('aggregate query searches every Running Pod, merges by time and applies one global limit', async () => {
  const value = catalog();
  const instanceDiscovery = {
    async list() {
      return [
        { id: 'bss-meta-a', label: 'bss-meta-a', status: 'Running' },
        { id: 'bss-meta-b', label: 'bss-meta-b', status: 'Running' },
      ];
    },
  };
  const executionProfiles = [];
  const sessionPool = {
    async execute(executionProfile, _script, options) {
      executionProfiles.push(executionProfile.id);
      const pod = options.entryCommand.includes("exec 'bss-meta-a'") ? 'a' : 'b';
      const time = pod === 'a' ? '2026-07-15 10:00:00' : '2026-07-15 11:00:00';
      return Buffer.from(`/srv/log/service.log\tINFO | SERVICE | request-${pod} | ${time} | message-${pod}\n`);
    },
  };
  const response = await aggregateQuery(
    {
      project: 'waf',
      service: 'bss-meta',
      environment: 'dev',
      runtime: 'cnap',
      instance: '*',
      source: 'service',
      limit: 1,
      ...range,
    },
    { catalog: value, instanceDiscovery, sessionPool, queryTimeoutMs: 30_000 }
  );
  assert.equal(response.stats.targets, 2);
  assert.equal(response.stats.succeeded, 2);
  assert.equal(response.stats.failed, 0);
  assert.equal(response.stats.truncated, true);
  assert.equal(response.logs.length, 1);
  assert.equal(response.logs[0].requestId, 'request-b');
  assert.equal(response.logs[0].labels.instance, 'bss-meta-b');
  assert.equal(new Set(executionProfiles).size, 1);
  assert.match(executionProfiles[0], /^cnap-control:/);
});

test('aggregate query returns successful targets together with safe partial-failure warnings', async () => {
  const value = catalog();
  const instanceDiscovery = {
    async list() {
      return [
        { id: 'bss-meta-a', label: 'bss-meta-a', status: 'Running' },
        { id: 'bss-meta-b', label: 'bss-meta-b', status: 'Running' },
      ];
    },
  };
  const sessionPool = {
    async execute(_executionProfile, _script, options) {
      if (options.entryCommand.includes("exec 'bss-meta-b'")) {
        throw new RelayLogsError('remote_error', 'internal detail must not escape', 502);
      }
      return Buffer.from(
        '/srv/log/service.log\tINFO | SERVICE | request-a | 2026-07-15 10:00:00 | message-a\n'
      );
    },
  };
  const response = await aggregateQuery(
    { profile: 'waf-bss-dev', instance: '*', source: 'service', limit: 10, ...range },
    { catalog: value, instanceDiscovery, sessionPool, queryTimeoutMs: 30_000 }
  );
  assert.equal(response.logs.length, 1);
  assert.equal(response.stats.succeeded, 1);
  assert.equal(response.stats.failed, 1);
  assert.deepEqual(response.warnings, [
    { profile: 'waf-bss-dev', source: 'service', instance: 'bss-meta-b', code: 'remote_error' },
  ]);
  assert.equal(JSON.stringify(response).includes('internal detail'), false);
});

test('aggregate target expansion is capped before remote execution', async () => {
  const value = catalog();
  const instances = Array.from({ length: 13 }, (_, index) => ({
    id: `bss-meta-${index}`,
    label: `bss-meta-${index}`,
    status: 'Running',
  }));
  await assert.rejects(
    () =>
      buildTargets(
        selectProfiles(value, { profile: 'waf-bss-dev' }),
        { source: '*', instance: '*' },
        { async list() { return instances; } }
      ),
    (error) => error instanceof RelayLogsError && error.category === 'aggregate_too_broad'
  );
});
