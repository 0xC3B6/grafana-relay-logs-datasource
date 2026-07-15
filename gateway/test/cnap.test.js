'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  CnapDiscoveryService,
  buildCnapEntryCommand,
  buildCnapExecScript,
  buildCnapPodListScript,
  cnapControlProfile,
  cnapControlSessionId,
  cnapInstanceProfile,
  parseCnapPods,
} = require('../lib/cnap');

const discovery = {
  type: 'cnap',
  account: 'account-a',
  environment: 'dev',
  cluster: 'cluster-a',
  application: 'php-meta',
  container: 'php-meta',
  podPrefix: 'php-meta-',
};

test('CNAP discovery keeps only matching Running Pods', () => {
  const output = Buffer.from(
    `CNAP progress\r\n${JSON.stringify([
      { metadata: { name: 'php-meta-b' }, status: { phase: 'Running' } },
      { metadata: { name: 'php-meta-a' }, status: { phase: 'Running' } },
      { metadata: { name: 'php-meta-old' }, status: { phase: 'Failed' } },
      { metadata: { name: 'another-app-a' }, status: { phase: 'Running' } },
    ])}\r\n# 0-4 of 4`
  );
  assert.deepEqual(parseCnapPods(output, discovery), [
    { id: 'php-meta-a', label: 'php-meta-a', status: 'Running' },
    { id: 'php-meta-b', label: 'php-meta-b', status: 'Running' },
  ]);
});

test('CNAP scripts use fixed commands and build a validated persistent Pod entry', () => {
  const listScript = buildCnapPodListScript(discovery);
  assert.match(listScript, /--no-update get pod/);
  assert.match(listScript, /-o json/);

  const entryCommand = buildCnapEntryCommand(discovery, 'php-meta-a');
  assert.match(entryCommand, /--no-update exec 'php-meta-a'/);
  assert.match(entryCommand, /-c 'php-meta' --bash/);
  const instanceProfile = cnapInstanceProfile({ id: 'p', discovery, sshPrompt: '[$#] $' }, 'php-meta-a');
  assert.equal(instanceProfile.id, 'p:cnap:php-meta-a');
  assert.equal(instanceProfile.entryPrompt, '[$#] $');
});

test('CNAP aggregate execution uses a read-only one-shot command inside the selected Pod', () => {
  const script = buildCnapExecScript(discovery, 'php-meta-a', '#!/usr/bin/env bash\nprintf test\n');
  assert.match(script, /--no-update exec 'php-meta-a'/);
  assert.match(script, /-A 'account-a'/);
  assert.match(script, /-E 'dev'/);
  assert.match(script, /-C 'cluster-a'/);
  assert.match(script, /-c 'php-meta'/);
  assert.match(script, /--readonly -- bash -c/);
  assert.doesNotMatch(script, /printf test/);
  assert.throws(() => buildCnapExecScript(discovery, 'another-app-a', 'true'), /selected Pod is invalid/);
});

test('CNAP control sessions are shared only by profiles using the same Relay and SSH connection', () => {
  const connection = {
    id: 'profile-a',
    relayCommand: '/bin/relay',
    relayArgs: ['login'],
    relayPrompt: 'RELAY> \\$',
    sshTarget: 'reader@example.invalid',
    sshPrompt: '[$#] $',
  };
  const sibling = { ...connection, id: 'profile-b' };
  assert.equal(cnapControlSessionId(connection), cnapControlSessionId(sibling));
  assert.equal(cnapControlProfile(connection).id, cnapControlProfile(sibling).id);
  assert.notEqual(
    cnapControlSessionId(connection),
    cnapControlSessionId({ ...sibling, sshTarget: 'reader@other.example.invalid' })
  );
});

test('CNAP discovery coalesces cached requests and refreshes a missing selected Pod', async () => {
  let calls = 0;
  const outputs = [
    [{ metadata: { name: 'php-meta-a' }, status: { phase: 'Running' } }],
    [{ metadata: { name: 'php-meta-b' }, status: { phase: 'Running' } }],
  ];
  const sessionPool = {
    async execute() {
      const output = outputs[Math.min(calls, outputs.length - 1)];
      calls += 1;
      return Buffer.from(JSON.stringify(output));
    },
  };
  const service = new CnapDiscoveryService({ sessionPool, ttlMs: 60_000 });
  const profile = { id: 'dynamic', discovery };
  const [first, cached] = await Promise.all([service.list(profile), service.list(profile)]);
  assert.deepEqual(first, cached);
  assert.equal(calls, 1);
  assert.equal((await service.resolve(profile, 'php-meta-b')).id, 'php-meta-b');
  assert.equal(calls, 2);
  assert.equal((await service.resolve(profile, 'php-meta-old')).id, 'php-meta-b');
  await assert.rejects(() => service.resolve(profile, 'another-app-a'), /selected Pod is invalid/);
});
