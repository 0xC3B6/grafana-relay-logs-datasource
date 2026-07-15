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
    project: 'adas',
    environment: 'sandbox',
    service: 'adas',
    runtime: 'physical',
    utcOffsetMinutes: 480,
  });
  assert.equal(entry.timestamp, Date.UTC(2026, 6, 14, 12, 3, 43));
  assert.equal(entry.severity, 'trace');
  assert.equal(entry.requestId, 'request-example');
  assert.deepEqual(entry.labels, {
    project: 'adas',
    environment: 'sandbox',
    service: 'adas',
    runtime: 'physical',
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

test('parses WAF Go logs with fractional timestamps and REQ_ID', () => {
  const output =
    '/home/work/log/service/service.log\tWARNING: 2026-07-15 17:03:35.171234 HTTP caller[/api] REQ_ID[waf-request] failed\n';
  const [entry] = parseLogOutput(output, {
    profileId: 'waf-dev-meta',
    sourceId: 'service',
    project: 'waf',
    environment: 'dev',
    service: 'waf-meta',
    runtime: 'cnap',
    instance: 'waf-meta-go-online-example',
    utcOffsetMinutes: 480,
  });
  assert.equal(entry.timestamp, Date.UTC(2026, 6, 15, 9, 3, 35));
  assert.equal(entry.severity, 'warning');
  assert.equal(entry.requestId, 'waf-request');
  assert.equal(entry.labels.instance, 'waf-meta-go-online-example');
});

test('parses WAF PHP pipe logs with prefixed severity', () => {
  const output =
    '/home/work/log/bss_service.log\tFATAL: 2026-07-15 17:00:34.944708 | SERVICE | php-request | route failed\n';
  const [entry] = parseLogOutput(output, {
    profileId: 'waf-dev-bss',
    sourceId: 'warning',
    project: 'waf',
    environment: 'dev',
    service: 'bss-meta',
    runtime: 'cnap',
    utcOffsetMinutes: 480,
  });
  assert.equal(entry.timestamp, Date.UTC(2026, 6, 15, 9, 0, 34));
  assert.equal(entry.severity, 'critical');
  assert.equal(entry.requestId, 'php-request');
});
