'use strict';

const { RelayLogsError } = require('./errors');
const { buildCnapEntryCommand, cnapControlProfile } = require('./cnap');
const { buildRemoteScript, normalizeQuery } = require('./query');
const { parseLogOutput } = require('./log-parser');

const ALL = '*';
const MAX_AGGREGATE_TARGETS = 24;
const MAX_AGGREGATE_LIMIT = 1000;
const AGGREGATE_CONCURRENCY = 4;
const SCOPE_VALUE = /^[a-z][a-z0-9_-]{0,63}$/;

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw new RelayLogsError('cancelled', 'Relay log query was cancelled', 499);
  }
}

function optionalScopeValue(value, label) {
  if (value == null || value === '' || value === ALL) {
    return '';
  }
  if (typeof value !== 'string' || !SCOPE_VALUE.test(value)) {
    throw new RelayLogsError('query_invalid', `${label} is invalid`, 400);
  }
  return value;
}

function selectProfiles(catalog, body) {
  const profileId = optionalScopeValue(body.profile, 'profile');
  if (profileId) {
    const profile = catalog.profiles.find((item) => item.id === profileId);
    if (!profile) {
      throw new RelayLogsError('target_not_found', 'The selected log scope does not exist', 400);
    }
    return [profile];
  }
  const project = optionalScopeValue(body.project, 'project');
  if (!project) {
    throw new RelayLogsError('query_invalid', 'project is required for an aggregate query', 400);
  }
  const service = optionalScopeValue(body.service, 'service');
  const environment = optionalScopeValue(body.environment, 'environment');
  const runtime = optionalScopeValue(body.runtime, 'runtime');
  const profiles = catalog.profiles.filter(
    (profile) =>
      profile.project === project &&
      (!service || profile.service === service) &&
      (!environment || profile.environment === environment) &&
      (!runtime || profile.runtime === runtime)
  );
  if (!profiles.length) {
    throw new RelayLogsError('target_not_found', 'The selected log scope does not exist', 400);
  }
  return profiles;
}

function selectedSources(profile, requested) {
  if (requested === ALL) {
    return profile.sources;
  }
  return profile.sources.filter((source) => source.id === requested);
}

function pushTarget(targets, target) {
  targets.push(target);
  if (targets.length > MAX_AGGREGATE_TARGETS) {
    throw new RelayLogsError(
      'aggregate_too_broad',
      `Aggregate query expands to more than ${MAX_AGGREGATE_TARGETS} targets`,
      400
    );
  }
}

async function buildTargets(profiles, body, instanceDiscovery, signal) {
  const sourceId = body.source == null || body.source === '' ? ALL : String(body.source);
  if (sourceId !== ALL && !SCOPE_VALUE.test(sourceId)) {
    throw new RelayLogsError('query_invalid', 'source is invalid', 400);
  }
  const requestedInstance = body.instance == null || body.instance === '' ? ALL : String(body.instance);
  const targets = [];
  const failures = [];
  for (const profile of profiles) {
    throwIfAborted(signal);
    const sources = selectedSources(profile, sourceId);
    if (!sources.length) {
      continue;
    }
    if (!profile.discovery) {
      for (const source of sources) {
        pushTarget(targets, { profile, source, instance: null });
      }
      continue;
    }
    if (!instanceDiscovery) {
      failures.push({ profile: profile.id, source: sourceId, instance: '', code: 'discovery_unavailable' });
      continue;
    }
    let instances;
    try {
      instances = await instanceDiscovery.list(profile);
      throwIfAborted(signal);
    } catch (error) {
      if (error instanceof RelayLogsError && error.category === 'cancelled') {
        throw error;
      }
      failures.push({
        profile: profile.id,
        source: sourceId,
        instance: '',
        code: error instanceof RelayLogsError ? error.category : 'discovery_failed',
      });
      continue;
    }
    if (requestedInstance !== ALL) {
      instances = instances.filter((instance) => instance.id === requestedInstance);
    }
    for (const instance of instances) {
      for (const source of sources) {
        pushTarget(targets, { profile, source, instance });
      }
    }
  }
  if (!targets.length && !failures.length) {
    throw new RelayLogsError('target_not_found', 'No log target matches the selected scope', 400);
  }
  return { targets, failures };
}

async function settleWithConcurrency(items, concurrency, worker, signal) {
  const results = new Array(items.length);
  let nextIndex = 0;
  async function run() {
    while (nextIndex < items.length) {
      if (signal?.aborted) {
        return;
      }
      const index = nextIndex++;
      try {
        results[index] = { status: 'fulfilled', value: await worker(items[index]) };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
  return results;
}

async function executeTarget(target, body, options) {
  const query = normalizeQuery(body, target.profile);
  let executionProfile = target.profile;
  const script = buildRemoteScript(query, target.source);
  let entryCommand = '';
  let entryPrompt = '';
  if (target.instance) {
    executionProfile = cnapControlProfile(target.profile);
    entryCommand = buildCnapEntryCommand(target.profile.discovery, target.instance.id);
    entryPrompt = target.profile.entryPrompt || target.profile.sshPrompt;
  }
  const output = await options.sessionPool.execute(executionProfile, script, {
    timeoutMs: options.queryTimeoutMs,
    signal: options.signal,
    entryCommand,
    entryPrompt,
  });
  return parseLogOutput(output, {
    profileId: target.profile.id,
    sourceId: target.source.id,
    project: target.profile.project,
    environment: target.profile.environment,
    service: target.profile.service,
    runtime: target.profile.runtime,
    instance: target.instance?.id || target.profile.instanceLabel,
    utcOffsetMinutes: target.profile.utcOffsetMinutes,
  });
}

function failureFor(target, error) {
  return {
    profile: target.profile.id,
    source: target.source.id,
    instance: target.instance?.id || target.profile.instanceLabel,
    code: error instanceof RelayLogsError ? error.category : 'query_failed',
  };
}

async function aggregateQuery(body, options) {
  const started = Date.now();
  const profiles = selectProfiles(options.catalog, body);
  const normalized = normalizeQuery(body, profiles[0]);
  if (normalized.limit > MAX_AGGREGATE_LIMIT) {
    throw new RelayLogsError('query_invalid', `aggregate limit must not exceed ${MAX_AGGREGATE_LIMIT}`, 400);
  }
  const { targets, failures } = await buildTargets(profiles, body, options.instanceDiscovery, options.signal);
  const settled = await settleWithConcurrency(
    targets,
    AGGREGATE_CONCURRENCY,
    (target) => executeTarget(target, body, options),
    options.signal
  );
  throwIfAborted(options.signal);
  const logs = [];
  let succeeded = 0;
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      succeeded += 1;
      logs.push(...result.value);
    } else {
      failures.push(failureFor(targets[index], result.reason));
    }
  });
  if (!succeeded && failures.length) {
    throw new RelayLogsError('aggregate_failed', 'All targets in the aggregate query failed', 502);
  }
  const unique = new Map(logs.map((log) => [log.id, log]));
  const merged = [...unique.values()].sort(
    (left, right) => left.timestamp - right.timestamp || left.id.localeCompare(right.id)
  );
  const limited = merged.slice(Math.max(0, merged.length - normalized.limit));
  return {
    logs: limited,
    stats: {
      returned: limited.length,
      limit: normalized.limit,
      truncated: merged.length > normalized.limit,
      durationMs: Date.now() - started,
      targets: targets.length,
      succeeded,
      failed: failures.length,
    },
    warnings: failures,
  };
}

module.exports = {
  AGGREGATE_CONCURRENCY,
  ALL,
  MAX_AGGREGATE_LIMIT,
  MAX_AGGREGATE_TARGETS,
  aggregateQuery,
  buildTargets,
  selectProfiles,
  settleWithConcurrency,
};
