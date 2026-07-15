'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { RelayLogsError } = require('./errors');
const { encodeRequest, encodeStartup } = require('./frame-codec');
const { ResultParser } = require('./result-parser');

const READY = Buffer.from('__RELAY_LOGS_SESSION_READY__\n');
const MAX_RESULT_BYTES = 16 * 1024 * 1024;

function terminate(child) {
  if (!child?.pid) {
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch (_error) {
    try {
      child.kill('SIGTERM');
    } catch (_ignored) {}
  }
}

function childEnvironment(source = process.env) {
  const allowed = ['HOME', 'PATH', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'USER', 'LOGNAME', 'SHELL', 'SSH_AUTH_SOCK'];
  return Object.fromEntries(allowed.filter((key) => source[key] != null).map((key) => [key, source[key]]));
}

class PersistentSession {
  constructor(profile, options = {}) {
    this.profile = profile;
    this.spawn = options.spawn || spawn;
    this.expectPath = options.expectPath || '/usr/bin/expect';
    this.expectScript = options.expectScript || path.resolve(__dirname, '../runner/relay-logs-session.exp');
    this.onDead = options.onDead || (() => {});
    this.queue = [];
    this.child = null;
    this.current = null;
    this.ready = false;
    this.readyBuffer = Buffer.alloc(0);
    this.dead = false;
    this.lastUsedAt = Date.now();
  }

  execute(script, options = {}) {
    return new Promise((resolve, reject) => {
      this.queue.push({ script, timeoutMs: options.timeoutMs || 30_000, resolve, reject, timer: null, parser: null });
      this.pump();
    });
  }

  pump() {
    if (this.dead || this.current) {
      return;
    }
    this.current = this.queue.shift() || null;
    if (!this.current) {
      return;
    }
    this.current.timer = setTimeout(() => {
      this.current?.reject(new RelayLogsError('timeout', 'Relay log query timed out', 504));
      this.destroy('timeout');
    }, this.current.timeoutMs);
    this.current.timer.unref?.();
    if (!this.child) {
      this.start();
    }
    if (this.ready) {
      this.sendCurrent();
    }
  }

  start() {
    this.child = this.spawn(this.expectPath, ['-f', this.expectScript], {
      detached: true,
      env: childEnvironment(),
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stdout.on('data', (chunk) => this.onStdout(chunk));
    this.child.stderr.resume();
    this.child.stdin.on('error', () => {});
    this.child.on('error', () => this.failAll('runner'));
    this.child.on('close', () => {
      if (!this.dead) {
        this.failAll('session_closed');
      }
    });
    this.child.stdin.write(encodeStartup(this.profile));
  }

  onStdout(chunk) {
    if (this.dead) {
      return;
    }
    if (!this.ready) {
      this.readyBuffer = Buffer.concat([this.readyBuffer, Buffer.from(chunk)]);
      const index = this.readyBuffer.indexOf(READY);
      if (index < 0) {
        return;
      }
      const remainder = this.readyBuffer.subarray(index + READY.length);
      this.readyBuffer = Buffer.alloc(0);
      this.ready = true;
      this.sendCurrent();
      if (remainder.length) {
        this.onStdout(remainder);
      }
      return;
    }
    if (!this.current?.parser) {
      return;
    }
    let result;
    try {
      result = this.current.parser.push(chunk);
    } catch (error) {
      this.failAll(error.message === 'result_too_large' ? 'result_too_large' : 'runner');
      return;
    }
    if (!result) {
      return;
    }
    const item = this.current;
    this.current = null;
    clearTimeout(item.timer);
    this.lastUsedAt = Date.now();
    if (result.category === 'OK') {
      item.resolve(result.stdout);
    } else {
      item.reject(new RelayLogsError('remote_error', 'Remote log query failed', 502));
    }
    this.pump();
  }

  sendCurrent() {
    if (!this.current || this.current.parser) {
      return;
    }
    const nonce = crypto.randomBytes(16).toString('hex');
    this.current.parser = new ResultParser(nonce, MAX_RESULT_BYTES);
    this.child.stdin.write(encodeRequest(nonce, this.current.script));
  }

  failAll(category) {
    if (this.dead) {
      return;
    }
    this.dead = true;
    const items = [this.current, ...this.queue].filter(Boolean);
    this.current = null;
    this.queue = [];
    for (const item of items) {
      clearTimeout(item.timer);
      item.reject(new RelayLogsError(category, 'Persistent Relay session ended', 502));
    }
    terminate(this.child);
    this.onDead(this);
  }

  destroy(category = 'closed') {
    this.failAll(category);
  }

  isIdle(now, ttlMs) {
    return !this.current && this.queue.length === 0 && now - this.lastUsedAt >= ttlMs;
  }
}

module.exports = { MAX_RESULT_BYTES, PersistentSession, childEnvironment, terminate };
