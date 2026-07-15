'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { publicCatalog, validateCatalog } = require('../lib/catalog');

function fixture(overrides = {}) {
  return {
    version: 1,
    profiles: {
      'adas-sandbox': {
        label: 'ADAS sandbox',
        environment: 'sandbox',
        service: 'adas',
        relayCommand: '/usr/local/bin/relay-cli',
        relayArgs: ['login'],
        relayPrompt: 'RELAY> \\$',
        relayPasswordEnv: 'RELAY_PASSWORD',
        sshTarget: 'user@example.invalid',
        sshPrompt: '[$#] $',
        sshPasswordEnv: 'SSH_PASSWORD',
        timezone: 'Asia/Shanghai',
        utcOffsetMinutes: 480,
        sources: [{ id: 'meta', label: 'Meta', paths: ['/srv/log/meta.log'] }],
        ...overrides,
      },
    },
  };
}

test('catalog exposes only UI-safe fields', () => {
  const catalog = validateCatalog(fixture(), { RELAY_PASSWORD: 'secret', SSH_PASSWORD: 'secret' });
  assert.deepEqual(publicCatalog(catalog), {
    profiles: [
      {
        id: 'adas-sandbox',
        label: 'ADAS sandbox',
        project: 'adas',
        projectLabel: 'ADAS',
        environment: 'sandbox',
        service: 'adas',
        runtime: 'physical',
        runtimeLabel: 'Physical host',
        instanceLabel: 'ADAS sandbox',
        sources: [{ id: 'meta', label: 'Meta' }],
      },
    ],
  });
});

test('catalog exposes an explicit project hierarchy without leaking connection details', () => {
  const catalog = validateCatalog(
    fixture({
      project: 'waf',
      projectLabel: 'WAF',
      service: 'bss-meta',
      runtime: 'cnap',
      runtimeLabel: 'CNAP',
      instanceLabel: 'WAF bss-meta target',
    }),
    { RELAY_PASSWORD: 'secret', SSH_PASSWORD: 'secret' }
  );
  const [profile] = publicCatalog(catalog).profiles;
  assert.deepEqual(
    {
      project: profile.project,
      projectLabel: profile.projectLabel,
      service: profile.service,
      environment: profile.environment,
      runtime: profile.runtime,
      runtimeLabel: profile.runtimeLabel,
      instanceLabel: profile.instanceLabel,
    },
    {
      project: 'waf',
      projectLabel: 'WAF',
      service: 'bss-meta',
      environment: 'sandbox',
      runtime: 'cnap',
      runtimeLabel: 'CNAP',
      instanceLabel: 'WAF bss-meta target',
    }
  );
  assert.equal(profile.sshTarget, undefined);
});

test('catalog rejects relative log paths', () => {
  assert.throws(
    () =>
      validateCatalog(
        fixture({
          sources: [{ id: 'meta', label: 'Meta', paths: ['../../etc/passwd'] }],
        }),
        { RELAY_PASSWORD: 'secret', SSH_PASSWORD: 'secret' }
      ),
    /log path is invalid/
  );
});

test('catalog bounds the per-file scan window', () => {
  const catalog = validateCatalog(fixture(), { RELAY_PASSWORD: 'secret', SSH_PASSWORD: 'secret' });
  assert.equal(catalog.profiles[0].sources[0].scanLines, 200_000);
  assert.equal(catalog.profiles[0].sources[0].includeRotated, false);
  assert.equal(catalog.profiles[0].sources[0].rotationPattern, 'timestamp');
  assert.throws(
    () =>
      validateCatalog(
        fixture({
          sources: [{ id: 'meta', label: 'Meta', scanLines: 2_000_001, paths: ['/srv/log/meta.log'] }],
        }),
        { RELAY_PASSWORD: 'secret', SSH_PASSWORD: 'secret' }
      ),
    /source scanLines is invalid/
  );
});

test('catalog accepts the WAF compact rotation patterns', () => {
  for (const rotationPattern of ['compact-hour', 'compact-day']) {
    const catalog = validateCatalog(
      fixture({
        sources: [{ id: 'meta', label: 'Meta', includeRotated: true, rotationPattern, paths: ['/srv/log/meta.log'] }],
      }),
      { RELAY_PASSWORD: 'secret', SSH_PASSWORD: 'secret' }
    );
    assert.equal(catalog.profiles[0].sources[0].rotationPattern, rotationPattern);
  }
  assert.throws(
    () =>
      validateCatalog(
        fixture({
          sources: [
            { id: 'meta', label: 'Meta', includeRotated: true, rotationPattern: 'shell-glob', paths: ['/srv/log/meta.log'] },
          ],
        }),
        { RELAY_PASSWORD: 'secret', SSH_PASSWORD: 'secret' }
      ),
    /source rotationPattern is invalid/
  );
});

test('catalog validates rotated-file discovery as an explicit boolean', () => {
  const catalog = validateCatalog(
    fixture({ sources: [{ id: 'meta', label: 'Meta', includeRotated: true, paths: ['/srv/log/meta.log'] }] }),
    { RELAY_PASSWORD: 'secret', SSH_PASSWORD: 'secret' }
  );
  assert.equal(catalog.profiles[0].sources[0].includeRotated, true);
  assert.throws(
    () =>
      validateCatalog(
        fixture({ sources: [{ id: 'meta', label: 'Meta', includeRotated: 'yes', paths: ['/srv/log/meta.log'] }] }),
        { RELAY_PASSWORD: 'secret', SSH_PASSWORD: 'secret' }
      ),
    /source includeRotated is invalid/
  );
});

test('catalog accepts an optional post-SSH entry command without exposing it publicly', () => {
  const catalog = validateCatalog(
    fixture({ entryCommand: '$HOME/bin/enter-container --bash', entryPrompt: 'container\\$ $' }),
    { RELAY_PASSWORD: 'secret', SSH_PASSWORD: 'secret' }
  );
  assert.equal(catalog.profiles[0].entryCommand, '$HOME/bin/enter-container --bash');
  assert.equal(catalog.profiles[0].entryPrompt, 'container\\$ $');
  assert.equal('entryCommand' in publicCatalog(catalog).profiles[0], false);
  assert.throws(
    () =>
      validateCatalog(fixture({ entryCommand: '$HOME/bin/enter-container --bash' }), {
        RELAY_PASSWORD: 'secret',
        SSH_PASSWORD: 'secret',
      }),
    /entryPrompt is invalid/
  );
});

test('catalog exposes only the safe CNAP discovery capability', () => {
  const catalog = validateCatalog(
    fixture({
      discovery: {
        type: 'cnap',
        account: 'example-account',
        environment: 'dev',
        cluster: 'example-cluster',
        application: 'php-meta',
        container: 'php-meta',
      },
    }),
    { RELAY_PASSWORD: 'secret', SSH_PASSWORD: 'secret' }
  );
  assert.deepEqual(catalog.profiles[0].discovery, {
    type: 'cnap',
    account: 'example-account',
    environment: 'dev',
    cluster: 'example-cluster',
    application: 'php-meta',
    container: 'php-meta',
    podPrefix: 'php-meta-',
  });
  assert.deepEqual(publicCatalog(catalog).profiles[0].instanceDiscovery, { type: 'cnap', label: 'CNAP Pod' });
  assert.equal('account' in publicCatalog(catalog).profiles[0].instanceDiscovery, false);
});

test('catalog rejects mixing a dynamic target with a fixed entry command', () => {
  assert.throws(
    () =>
      validateCatalog(
        fixture({
          entryCommand: 'enter-fixed-pod',
          entryPrompt: 'pod\\$ $',
          discovery: {
            type: 'cnap',
            account: 'example-account',
            environment: 'dev',
            cluster: 'example-cluster',
            application: 'php-meta',
            container: 'php-meta',
          },
        }),
        { RELAY_PASSWORD: 'secret', SSH_PASSWORD: 'secret' }
      ),
    /entryCommand and discovery cannot be used together/
  );
});
