#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const runtimeDirectory = path.join(root, '.local');
const tokenFile = path.join(runtimeDirectory, 'api-token');
const catalogFile = process.env.RELAY_LOGS_CATALOG || path.join(runtimeDirectory, 'catalog.json');

function ensureToken() {
  fs.mkdirSync(runtimeDirectory, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(tokenFile)) {
    fs.writeFileSync(tokenFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  fs.chmodSync(tokenFile, 0o600);
  return fs.readFileSync(tokenFile, 'utf8').trim();
}

function start(command, args, env) {
  return spawn(command, args, {
    cwd: root,
    env,
    shell: false,
    stdio: 'inherit',
  });
}

function main() {
  const lite = process.argv.includes('--lite');
  if (!fs.existsSync(catalogFile)) {
    process.stderr.write(`Relay Logs catalog is missing: ${catalogFile}\n`);
    process.stderr.write('Copy config/catalog.example.json to .local/catalog.json and edit the local copy.\n');
    process.exitCode = 1;
    return;
  }
  const token = ensureToken();
  const env = {
    ...process.env,
    RELAY_LOGS_API_TOKEN: token,
    RELAY_LOGS_BIND: '0.0.0.0',
    RELAY_LOGS_CATALOG: catalogFile,
  };
  const build = spawnSync('npm', ['run', 'build'], { cwd: root, env, stdio: 'inherit', shell: false });
  if (build.status !== 0) {
    process.exitCode = build.status || 1;
    return;
  }

  const composeArgs = lite
    ? ['compose', '-f', 'docker-compose.yaml', '-f', 'docker-compose.lite.yaml', 'up', '--build']
    : ['compose', 'up', '--build'];
  const children = [start(process.execPath, ['gateway/index.js'], env)];
  if (!lite) {
    children.push(start('npm', ['run', 'dev'], env));
  }
  children.push(start('docker', composeArgs, env));
  process.stdout.write(`Relay Logs started in ${lite ? 'lite' : 'development'} mode.\n`);
  let stopping = false;
  const stop = (code = 0) => {
    if (stopping) {return;}
    stopping = true;
    for (const child of children) {
      if (!child.killed) {child.kill('SIGTERM');}
    }
    process.exitCode = code;
  };
  for (const child of children) {
    child.once('exit', (code, signal) => {
      if (!stopping && (code !== 0 || signal)) {stop(code || 1);}
    });
    child.once('error', () => stop(1));
  }
  process.once('SIGINT', () => stop(0));
  process.once('SIGTERM', () => stop(0));
}

main();
