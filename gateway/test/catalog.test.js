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
        environment: 'sandbox',
        service: 'adas',
        sources: [{ id: 'meta', label: 'Meta' }],
      },
    ],
  });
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
