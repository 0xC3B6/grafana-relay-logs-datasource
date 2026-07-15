'use strict';

const crypto = require('node:crypto');
const path = require('node:path');

const LINE = /^\s*([A-Za-z]+)\s*\|\s*([^|]*)\|\s*([^|]*)\|\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\s*\|/;

function timestampToEpoch(value, utcOffsetMinutes) {
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(value);
  if (!match) {
    return null;
  }
  const [, year, month, day, hour, minute, second] = match.map(Number);
  return Date.UTC(year, month - 1, day, hour, minute, second) - utcOffsetMinutes * 60_000;
}

function severity(value) {
  const level = value.toLowerCase();
  if (level === 'fatal') {
    return 'critical';
  }
  if (level === 'warn') {
    return 'warning';
  }
  if (['trace', 'debug', 'info', 'notice', 'warning', 'error', 'critical'].includes(level)) {
    return level;
  }
  return 'unknown';
}

function parseLogOutput(output, context) {
  const lines = Buffer.isBuffer(output) ? output.toString('utf8').split(/\r?\n/) : String(output).split(/\r?\n/);
  const result = [];
  for (const encodedLine of lines) {
    if (!encodedLine) {
      continue;
    }
    const tab = encodedLine.indexOf('\t');
    if (tab < 1) {
      continue;
    }
    const file = encodedLine.slice(0, tab);
    const body = encodedLine.slice(tab + 1);
    const match = LINE.exec(body);
    if (!match) {
      continue;
    }
    const timestamp = timestampToEpoch(match[4], context.utcOffsetMinutes);
    if (timestamp == null) {
      continue;
    }
    const requestId = match[3].trim();
    const id = crypto
      .createHash('sha256')
      .update(`${context.profileId}\0${context.sourceId}\0${file}\0${body}`)
      .digest('hex');
    result.push({
      timestamp,
      body,
      severity: severity(match[1]),
      id,
      requestId,
      labels: {
        environment: context.environment,
        service: context.service,
        source: context.sourceId,
        file: path.basename(file),
      },
    });
  }
  return result;
}

module.exports = { parseLogOutput, severity, timestampToEpoch };
