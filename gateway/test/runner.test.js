'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('persistent Runner stabilizes the shell around framed queries', () => {
  const runner = fs.readFileSync(path.resolve(__dirname, '../runner/relay-logs-session.exp'), 'utf8');

  assert.match(runner, /match_max -d 131072/);
  assert.match(runner, /set send_slow \{64 0\.002\}/);
  const disableEcho = runner.indexOf('send -- "stty -echo\\r"');
  const sessionReady = runner.indexOf('puts stdout "__RELAY_LOGS_SESSION_READY__"');
  const querySend = runner.indexOf('send -s -- "bash -c');

  assert.ok(disableEcho >= 0);
  assert.ok(disableEcho < sessionReady);
  assert.ok(sessionReady < querySend);
  assert.match(runner, /set requestEntryCommand \[decode_frame \[read_frame\]\]/);
  assert.match(runner, /send -s -- "\$requestEntryCommand\\r"/);
  assert.match(runner, /send -- "exit\\r"/);
  assert.match(runner, /full_buffer \{/);
  assert.match(runner, /puts -nonewline stdout \$expect_out\(buffer\)/);
  assert.doesNotMatch(runner, /log_file/);
  assert.doesNotMatch(runner, /stty sane/);
});
