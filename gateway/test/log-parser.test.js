'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseLogOutput } = require('../lib/log-parser');

test('parses ADAS pipe logs into Grafana log fields', () => {
  const output =
    '/srv/log/meta-server.log\tTRACE | SERVICE | request-example | 2026-07-14 20:03:43 | 1.2ms | 127.0.0.1 | POST /callback | /srv/App.php:67 | CALLBACK_OK | handled=1\n';
  const [entry] = parseLogOutput(output, {
    profileId: 'adas-sandbox',
    sourceId: 'php-meta',
    environment: 'sandbox',
    service: 'adas',
    utcOffsetMinutes: 480,
  });
  assert.equal(entry.timestamp, Date.UTC(2026, 6, 14, 12, 3, 43));
  assert.equal(entry.severity, 'trace');
  assert.equal(entry.requestId, 'request-example');
  assert.deepEqual(entry.labels, {
    environment: 'sandbox',
    service: 'adas',
    source: 'php-meta',
    file: 'meta-server.log',
  });
  assert.equal(entry.id.length, 64);
});

test('ignores malformed and continuation lines without timestamps', () => {
  assert.deepEqual(
    parseLogOutput('/srv/log/a.log\tstack trace only\n', {
      profileId: 'p',
      sourceId: 's',
      environment: 'sandbox',
      service: 'adas',
      utcOffsetMinutes: 480,
    }),
    []
  );
});
