'use strict';

const { PersistentSession } = require('./persistent-session');

const DEFAULT_IDLE_TTL_MS = 60 * 60 * 1000;

class SessionPool {
  constructor(options = {}) {
    this.idleTtlMs = options.idleTtlMs || DEFAULT_IDLE_TTL_MS;
    this.createSession =
      options.createSession || ((profile, sessionOptions) => new PersistentSession(profile, sessionOptions));
    this.sessions = new Map();
    this.timer = setInterval(() => this.cleanup(), Math.min(30_000, this.idleTtlMs));
    this.timer.unref?.();
  }

  execute(profile, script, options) {
    let session = this.sessions.get(profile.id);
    if (!session || session.dead) {
      session = this.createSession(profile, {
        onDead: (dead) => {
          if (this.sessions.get(profile.id) === dead) {
            this.sessions.delete(profile.id);
          }
        },
      });
      this.sessions.set(profile.id, session);
    }
    return session.execute(script, options);
  }

  cleanup() {
    const now = Date.now();
    for (const session of this.sessions.values()) {
      if (session.isIdle(now, this.idleTtlMs)) {
        session.destroy('idle');
      }
    }
  }

  close() {
    clearInterval(this.timer);
    for (const session of this.sessions.values()) {
      session.destroy('shutdown');
    }
    this.sessions.clear();
  }
}

module.exports = { DEFAULT_IDLE_TTL_MS, SessionPool };
