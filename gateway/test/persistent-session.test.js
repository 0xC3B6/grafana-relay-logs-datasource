'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PersistentSession } = require('../lib/persistent-session');

const profile = { relayArgs: [] };

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = { resume() {} };
  child.stdin = new EventEmitter();
  child.stdin.write = () => true;
  child.kill = () => {};
  return child;
}

test('an aborted queued request is removed without killing the shared session', async () => {
  const session = new PersistentSession(profile, { spawn: fakeChild });
  const first = session.execute('first');
  first.catch(() => {});
  const controller = new AbortController();
  const queued = session.execute('queued', { signal: controller.signal });
  assert.equal(session.queue.length, 1);

  controller.abort();

  await assert.rejects(queued, (error) => error.category === 'cancelled');
  assert.equal(session.queue.length, 0);
  assert.equal(session.dead, false);
  session.destroy('test_complete');
});

test('aborting the active request keeps its framed response slot until completion', async () => {
  const session = new PersistentSession(profile, { spawn: fakeChild });
  const controller = new AbortController();
  const active = session.execute('active', { signal: controller.signal });
  const current = session.current;

  controller.abort();

  await assert.rejects(active, (error) => error.category === 'cancelled');
  assert.equal(session.current, current);
  assert.equal(session.dead, false);
  session.destroy('test_complete');
});
