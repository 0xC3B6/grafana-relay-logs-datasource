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
      const item = {
        script,
        entryCommand: options.entryCommand || '',
        entryPrompt: options.entryPrompt || '',
        timeoutMs: options.timeoutMs || 30_000,
        resolve,
        reject,
        timer: null,
        parser: null,
        signal: options.signal,
        abortListener: null,
        settled: false,
      };
      if (item.signal?.aborted) {
        this.rejectItem(item, new RelayLogsError('cancelled', 'Relay log query was cancelled', 499));
        return;
      }
      if (item.signal) {
        item.abortListener = () => this.cancel(item);
        item.signal.addEventListener('abort', item.abortListener, { once: true });
      }
      this.queue.push(item);
      this.pump();
    });
  }

  cancel(item) {
    if (item.settled) {
      return;
    }
    const error = new RelayLogsError('cancelled', 'Relay log query was cancelled', 499);
    if (item === this.current) {
      // The framed response still has to be consumed to keep the shared shell in sync.
      // Reject the caller now, then let onStdout discard the completed result.
      this.rejectItem(item, error, false);
      return;
    }
    const index = this.queue.indexOf(item);
    if (index >= 0) {
      this.queue.splice(index, 1);
      this.rejectItem(item, error);
    }
  }

  cleanupItem(item) {
    if (item?.signal && item.abortListener) {
      item.signal.removeEventListener('abort', item.abortListener);
      item.abortListener = null;
    }
  }

  rejectItem(item, error, cleanup = true) {
    if (item.settled) {
      return;
    }
    item.settled = true;
    if (cleanup) {
      this.cleanupItem(item);
    }
    item.reject(error);
  }

  resolveItem(item, value) {
    if (item.settled) {
      return;
    }
    item.settled = true;
    this.cleanupItem(item);
    item.resolve(value);
  }

  pump() {
    if (this.dead || this.current) {
      return;
    }
    this.current = this.queue.shift() || null;
    if (!this.current) {
      return;
    }
    const item = this.current;
    item.timer = setTimeout(() => {
      this.rejectItem(item, new RelayLogsError('timeout', 'Relay log query timed out', 504));
      this.destroy('timeout');
    }, item.timeoutMs);
    item.timer.unref?.();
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
    this.cleanupItem(item);
    this.lastUsedAt = Date.now();
    if (result.category === 'OK') {
      this.resolveItem(item, result.stdout);
    } else {
      this.rejectItem(item, new RelayLogsError('remote_error', 'Remote log query failed', 502));
    }
    this.pump();
  }

  sendCurrent() {
    if (!this.current || this.current.parser) {
      return;
    }
    const nonce = crypto.randomBytes(16).toString('hex');
    this.current.parser = new ResultParser(nonce, MAX_RESULT_BYTES);
    this.child.stdin.write(
      encodeRequest(nonce, this.current.script, {
        entryCommand: this.current.entryCommand,
        entryPrompt: this.current.entryPrompt,
      })
    );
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
      this.cleanupItem(item);
      this.rejectItem(item, new RelayLogsError(category, 'Persistent Relay session ended', 502));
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
