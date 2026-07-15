'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { STARTUP_FIELDS, encodeStartup } = require('../lib/frame-codec');

test('startup frame carries the optional post-SSH entry command and prompt', () => {
  const profile = Object.fromEntries(STARTUP_FIELDS.map((field) => [field, field === 'relayArgs' ? ['login'] : field]));
  profile.entryCommand = '$HOME/bin/enter-container --bash';
  profile.entryPrompt = 'container\\$ $';
  const decoded = encodeStartup(profile)
    .trimEnd()
    .split('\n')
    .map((value) => Buffer.from(value, 'base64').toString('utf8'));
  assert.equal(decoded.length, STARTUP_FIELDS.length);
  assert.equal(decoded[STARTUP_FIELDS.indexOf('entryCommand')], profile.entryCommand);
  assert.equal(decoded[STARTUP_FIELDS.indexOf('entryPrompt')], profile.entryPrompt);
});
