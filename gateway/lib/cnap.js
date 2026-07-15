'use strict';

const crypto = require('node:crypto');
const { RelayLogsError } = require('./errors');
const { shellQuote } = require('./query');

const DEFAULT_DISCOVERY_TTL_MS = 15_000;
const POD_NAME = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;

function frameScript(body) {
  return `#!/usr/bin/env bash
set -u
set -o pipefail
export LC_ALL=C

nonce="\${1:-}"
case "$nonce" in
  ''|*[!a-f0-9]*) exit 15 ;;
esac
marker="__RELAY_LOGS_\${nonce}"
printf '%s_BEGIN__\\n' "$marker"

status=0
(
${body}
) || status=$?

printf '\\n%s_END__\\n' "$marker"
if [ "$status" -eq 0 ]; then
  printf '%s_STATUS__OK\\n' "$marker"
else
  printf '%s_STATUS__REMOTE_ERROR\\n' "$marker"
fi
`;
}

function cnapBinary() {
  return '"$HOME/.cnap/bin/cnap"';
}

function buildCnapPodListScript(discovery) {
  return frameScript(`${cnapBinary()} --no-update get pod \\
  -A ${shellQuote(discovery.account)} \\
  -E ${shellQuote(discovery.environment)} \\
  -C ${shellQuote(discovery.cluster)} \\
  -o json`);
}

function buildCnapEntryCommand(discovery, instance) {
  return `cnap=${cnapBinary()}; "$cnap" --no-update env switch -A ${shellQuote(discovery.account)} -E ${shellQuote(
    discovery.environment
  )} -C ${shellQuote(discovery.cluster)} >/dev/null && "$cnap" --no-update exec ${shellQuote(instance)} -c ${shellQuote(
    discovery.container
  )} --bash`;
}

function buildCnapExecScript(discovery, instance, script) {
  if (!POD_NAME.test(instance) || !instance.startsWith(discovery.podPrefix)) {
    throw new RelayLogsError('instance_invalid', 'The selected Pod is invalid', 400);
  }
  const encodedScript = Buffer.from(script, 'utf8').toString('base64');
  return `#!/usr/bin/env bash
set -u
set -o pipefail
export LC_ALL=C

nonce="\${1:-}"
case "$nonce" in
  ''|*[!a-f0-9]*) exit 15 ;;
esac
marker="__RELAY_LOGS_\${nonce}"
cnap=${cnapBinary()}

"$cnap" --no-update exec ${shellQuote(instance)} \
  -A ${shellQuote(discovery.account)} \
  -E ${shellQuote(discovery.environment)} \
  -C ${shellQuote(discovery.cluster)} \
  -c ${shellQuote(discovery.container)} \
  --readonly -- bash -c "\$(printf '%s' '${encodedScript}' | base64 -d)" relay-logs "$nonce"
rc=$?
if [ "$rc" -ne 0 ]; then
  printf '%s_BEGIN__\n\n%s_END__\n%s_STATUS__REMOTE_ERROR\n' "$marker" "$marker" "$marker"
fi
exit 0
`;
}

function cnapControlSessionId(profile) {
  const identity = JSON.stringify([
    profile.relayCommand,
    profile.relayArgs,
    profile.relayPrompt,
    profile.relayPasswordPrompt,
    profile.relayPassword,
    profile.sshTarget,
    profile.sshPrompt,
    profile.sshPasswordPrompt,
    profile.sshPassword,
  ]);
  return `cnap-control:${crypto.createHash('sha256').update(identity).digest('hex').slice(0, 24)}`;
}

function cnapControlProfile(profile) {
  return { ...profile, id: cnapControlSessionId(profile), entryCommand: '', entryPrompt: '' };
}

function cnapInstanceProfile(profile, instance) {
  return {
    ...profile,
    id: `${profile.id}:cnap:${instance}`,
    entryCommand: buildCnapEntryCommand(profile.discovery, instance),
    entryPrompt: profile.entryPrompt || profile.sshPrompt,
  };
}

function parseCnapPods(output, discovery) {
  const text = Buffer.isBuffer(output) ? output.toString('utf8').trim() : String(output).trim();
  let document;
  const arrayStart = text.indexOf('[');
  const arrayEnd = text.lastIndexOf(']');
  const objectStart = text.indexOf('{');
  const objectEnd = text.lastIndexOf('}');
  const candidates = [
    arrayStart >= 0 && arrayEnd > arrayStart ? text.slice(arrayStart, arrayEnd + 1) : '',
    objectStart >= 0 && objectEnd > objectStart ? text.slice(objectStart, objectEnd + 1) : '',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      document = JSON.parse(candidate);
      break;
    } catch (_error) {}
  }
  if (document == null) {
    throw new RelayLogsError('discovery_invalid', 'CNAP Pod discovery returned invalid JSON', 502);
  }
  const pods = Array.isArray(document) ? document : document?.items;
  if (!Array.isArray(pods)) {
    throw new RelayLogsError('discovery_invalid', 'CNAP Pod discovery returned an invalid document', 502);
  }
  const names = new Set();
  for (const pod of pods) {
    const name = pod?.metadata?.name;
    if (
      typeof name === 'string' &&
      POD_NAME.test(name) &&
      name.startsWith(discovery.podPrefix) &&
      pod?.status?.phase === 'Running'
    ) {
      names.add(name);
    }
  }
  return [...names].sort().map((name) => ({ id: name, label: name, status: 'Running' }));
}

class CnapDiscoveryService {
  constructor(options) {
    this.sessionPool = options.sessionPool;
    this.timeoutMs = options.timeoutMs || 120_000;
    this.ttlMs = options.ttlMs || DEFAULT_DISCOVERY_TTL_MS;
    this.cache = new Map();
  }

  async list(profile, options = {}) {
    if (!profile.discovery || profile.discovery.type !== 'cnap') {
      throw new RelayLogsError('discovery_unavailable', 'The selected target does not support Pod discovery', 400);
    }
    const now = Date.now();
    const cached = this.cache.get(profile.id);
    if (!options.force && cached && cached.expiresAt > now) {
      return cached.promise;
    }
    const promise = this.sessionPool
      .execute(cnapControlProfile(profile), buildCnapPodListScript(profile.discovery), { timeoutMs: this.timeoutMs })
      .then((output) => parseCnapPods(output, profile.discovery));
    this.cache.set(profile.id, { expiresAt: now + this.ttlMs, promise });
    try {
      return await promise;
    } catch (error) {
      if (this.cache.get(profile.id)?.promise === promise) {
        this.cache.delete(profile.id);
      }
      throw error;
    }
  }

  async resolve(profile, requested) {
    const value = requested == null ? '' : String(requested);
    if (value && (!POD_NAME.test(value) || !value.startsWith(profile.discovery.podPrefix))) {
      throw new RelayLogsError('instance_invalid', 'The selected Pod is invalid', 400);
    }
    let instances = await this.list(profile);
    let instance = value ? instances.find((item) => item.id === value) : instances[0];
    if (!instance && value) {
      instances = await this.list(profile, { force: true });
      instance = instances.find((item) => item.id === value);
    }
    if (!instance && value) {
      instance = instances[0];
    }
    if (!instance) {
      throw new RelayLogsError(
        'instance_unavailable',
        'No Running CNAP Pod was discovered',
        502
      );
    }
    return instance;
  }

  invalidate(profileId) {
    this.cache.delete(profileId);
  }
}

module.exports = {
  CnapDiscoveryService,
  DEFAULT_DISCOVERY_TTL_MS,
  POD_NAME,
  buildCnapEntryCommand,
  buildCnapExecScript,
  buildCnapPodListScript,
  cnapControlProfile,
  cnapControlSessionId,
  cnapInstanceProfile,
  parseCnapPods,
};
