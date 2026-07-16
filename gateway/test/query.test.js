'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { decodeLogPayload } = require('../lib/log-parser');
const { buildRemoteScript, formatTime, normalizeQuery } = require('../lib/query');

const profile = { timezone: 'Asia/Shanghai' };

function queryBody(stdout, nonce) {
  const start = `__RELAY_LOGS_${nonce}_BEGIN__\n`;
  const end = `\n__RELAY_LOGS_${nonce}_END__`;
  const startIndex = stdout.indexOf(start);
  const endIndex = stdout.indexOf(end, startIndex + start.length);
  assert.ok(startIndex >= 0, 'missing query begin marker');
  assert.ok(endIndex >= 0, 'missing query end marker');
  return decodeLogPayload(stdout.slice(startIndex + start.length, endIndex)).toString('utf8');
}

test('formats Grafana epoch milliseconds in the remote log timezone', () => {
  assert.equal(formatTime(Date.UTC(2026, 6, 14, 12, 3, 43), 'Asia/Shanghai'), '2026-07-14 20:03:43');
});

test('query compiler keeps user text out of shell syntax', () => {
  const query = normalizeQuery(
    {
      from: Date.UTC(2026, 6, 14, 12),
      to: Date.UTC(2026, 6, 14, 13),
      limit: 50,
      search: "health'; touch /tmp/pwned; #",
      requestId: 'request-1',
    },
    profile
  );
  const script = buildRemoteScript(query, { paths: ['/srv/log/meta.log'], scanLines: 12345, includeRotated: true });
  assert.doesNotMatch(script, /touch \/tmp\/pwned/);
  assert.match(script, /base64 -d/);
  assert.match(script, /awk/);
  assert.match(script, /tail -n '12345'/);
  assert.match(script, /grep -F/);
  assert.match(script, /\.\?\?\?\?-\?\?-\?\?_\?\?:\?\?:\?\?/);
});

test('remote query discovers the rotated file covering the requested time range', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-logs-rotation-'));
  const logPath = path.join(directory, 'application.log');
  const selectedRotation = `${logPath}.2026-07-15_12:00:01`;
  const earlierRotation = `${logPath}.2026-07-15_08:00:01`;
  const laterRotation = `${logPath}.2026-07-15_16:00:01`;
  fs.writeFileSync(logPath, 'INFO | SERVICE | current | 2026-07-15 13:00:00 | current');
  fs.writeFileSync(earlierRotation, 'INFO | SERVICE | old | 2026-07-15 07:59:00 | TRIGGERED old');
  fs.writeFileSync(
    selectedRotation,
    [
      'INFO | SERVICE | target | 2026-07-15 10:37:13 | state=TRIGGERED expected',
      'INFO | SERVICE | filler | 2026-07-15 11:59:59 | no match',
    ].join('\n')
  );
  fs.writeFileSync(laterRotation, 'INFO | SERVICE | later | 2026-07-15 15:00:00 | TRIGGERED later');
  try {
    const query = normalizeQuery(
      {
        from: Date.UTC(2026, 6, 15, 2, 30),
        to: Date.UTC(2026, 6, 15, 2, 40),
        limit: 10,
        search: 'TRIGGERED',
      },
      profile
    );
    const nonce = '0123456789abcdef0123456789abcdef';
    const result = spawnSync(
      'bash',
      ['-c', buildRemoteScript(query, { paths: [logPath], scanLines: 1, includeRotated: true }), 'relay-logs', nonce],
      { encoding: 'utf8' }
    );
    assert.equal(result.status, 0, result.stderr);
    const body = queryBody(result.stdout, nonce);
    assert.match(body, /TRIGGERED expected/);
    assert.doesNotMatch(body, /TRIGGERED old/);
    assert.doesNotMatch(body, /TRIGGERED later/);
    assert.match(result.stdout, /_STATUS__OK/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('query validation rejects control characters and oversized limits', () => {
  assert.throws(() => normalizeQuery({ from: 1, to: 2, limit: 2001 }, profile), /limit must be between/);
  assert.throws(() => normalizeQuery({ from: 1, to: 2, search: 'a\nb' }, profile), /search is invalid/);
});

for (const fixture of [
  { rotationPattern: 'compact-hour', suffix: '2026071510', rejectedSuffix: '2026071509' },
  { rotationPattern: 'compact-day', suffix: '20260715', rejectedSuffix: '20260714' },
]) {
  test(`remote query selects WAF ${fixture.rotationPattern} rotations`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-logs-waf-rotation-'));
    const logPath = path.join(directory, 'service.log');
    fs.writeFileSync(logPath, 'NOTICE: 2026-07-15 12:00:00.000001 current');
    fs.writeFileSync(
      `${logPath}.${fixture.suffix}`,
      'NOTICE: 2026-07-15 10:37:13.123456 REQ_ID[expected] state=TRIGGERED'
    );
    fs.writeFileSync(
      `${logPath}.${fixture.rejectedSuffix}`,
      'NOTICE: 2026-07-14 10:37:13.123456 REQ_ID[rejected] state=TRIGGERED'
    );
    try {
      const query = normalizeQuery(
        {
          from: Date.UTC(2026, 6, 15, 2, 30),
          to: Date.UTC(2026, 6, 15, 2, 40),
          limit: 10,
          search: 'TRIGGERED',
        },
        profile
      );
      const nonce = '0123456789abcdef0123456789abcdef';
      const result = spawnSync(
        'bash',
        [
          '-c',
          buildRemoteScript(query, {
            paths: [logPath],
            scanLines: 1,
            includeRotated: true,
            rotationPattern: fixture.rotationPattern,
          }),
          'relay-logs',
          nonce,
        ],
        { encoding: 'utf8' }
      );
      assert.equal(result.status, 0, result.stderr);
      const body = queryBody(result.stdout, nonce);
      assert.match(body, /REQ_ID\[expected\]/);
      assert.doesNotMatch(body, /REQ_ID\[rejected\]/);
      assert.match(result.stdout, /_STATUS__OK/);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

test('remote query scans only the configured tail window', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-logs-query-'));
  const logPath = path.join(directory, 'application.log');
  fs.writeFileSync(
    logPath,
    [
      'INFO | SERVICE | old | 2026-07-14 20:00:00 | MATCH old',
      'INFO | SERVICE | recent-1 | 2026-07-14 20:01:00 | MATCH one',
      'INFO | SERVICE | recent-2 | 2026-07-14 20:02:00 | MATCH two',
    ].join('\n')
  );
  try {
    const query = normalizeQuery(
      {
        from: Date.UTC(2026, 6, 14, 12),
        to: Date.UTC(2026, 6, 14, 13),
        limit: 10,
        search: 'MATCH',
      },
      profile
    );
    const nonce = '0123456789abcdef0123456789abcdef';
    const result = spawnSync('bash', ['-c', buildRemoteScript(query, { paths: [logPath], scanLines: 2 }), 'relay-logs', nonce], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 0);
    const body = queryBody(result.stdout, nonce);
    assert.doesNotMatch(body, /MATCH old/);
    assert.match(body, /MATCH one/);
    assert.match(body, /MATCH two/);
    assert.match(result.stdout, /_STATUS__OK/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
