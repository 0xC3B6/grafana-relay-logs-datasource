'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { RelayLogsError } = require('./errors');

const ID = /^[a-z][a-z0-9_-]{0,63}$/;
const COMMAND = /^[A-Za-z0-9_./+-]+$/;
const SSH_TARGET = /^[A-Za-z0-9_.@%:+-]+$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const LOG_PATH = /^\/[A-Za-z0-9_./+-]+$/;
const CNAP_VALUE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const DEFAULT_SCAN_LINES = 200_000;
const MAX_SCAN_LINES = 2_000_000;
const ROTATION_PATTERNS = new Set(['timestamp', 'compact-hour', 'compact-day']);

function defaultCatalogPath(env = process.env) {
  return env.RELAY_LOGS_CATALOG || path.join(os.homedir(), '.config', 'relay-logs', 'catalog.json');
}

function string(value, label, options = {}) {
  const { pattern, max = 1024, optional = false } = options;
  if (optional && (value == null || value === '')) {
    return '';
  }
  if (typeof value !== 'string' || !value || value.length > max || /[\0\r\n]/.test(value)) {
    throw new RelayLogsError('catalog_invalid', `${label} is invalid`, 500);
  }
  if (pattern && !pattern.test(value)) {
    throw new RelayLogsError('catalog_invalid', `${label} is invalid`, 500);
  }
  return value;
}

function envValue(profile, field, env, optional = false) {
  const name = string(profile[`${field}Env`], `${field}Env`, { pattern: ENV_NAME, max: 128, optional });
  if (!name) {
    return '';
  }
  const value = env[name];
  if (typeof value !== 'string' || (!optional && !value) || /[\0\r\n]/.test(value)) {
    throw new RelayLogsError('credential_unavailable', `${field} environment value is unavailable`, 500);
  }
  return value;
}

function validateSource(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new RelayLogsError('catalog_invalid', 'source is invalid', 500);
  }
  if (!Array.isArray(source.paths) || source.paths.length < 1 || source.paths.length > 32) {
    throw new RelayLogsError('catalog_invalid', 'source paths are invalid', 500);
  }
  const scanLines = Number(source.scanLines ?? DEFAULT_SCAN_LINES);
  if (!Number.isInteger(scanLines) || scanLines < 1 || scanLines > MAX_SCAN_LINES) {
    throw new RelayLogsError('catalog_invalid', 'source scanLines is invalid', 500);
  }
  const includeRotated = source.includeRotated ?? false;
  if (typeof includeRotated !== 'boolean') {
    throw new RelayLogsError('catalog_invalid', 'source includeRotated is invalid', 500);
  }
  const rotationPattern = source.rotationPattern ?? 'timestamp';
  if (typeof rotationPattern !== 'string' || !ROTATION_PATTERNS.has(rotationPattern)) {
    throw new RelayLogsError('catalog_invalid', 'source rotationPattern is invalid', 500);
  }
  return Object.freeze({
    id: string(source.id, 'source id', { pattern: ID, max: 64 }),
    label: string(source.label, 'source label', { max: 128 }),
    scanLines,
    includeRotated,
    rotationPattern,
    paths: Object.freeze(source.paths.map((value) => string(value, 'log path', { pattern: LOG_PATH, max: 1024 }))),
  });
}

function validateDiscovery(discovery) {
  if (discovery == null) {
    return null;
  }
  if (!discovery || typeof discovery !== 'object' || Array.isArray(discovery) || discovery.type !== 'cnap') {
    throw new RelayLogsError('catalog_invalid', 'profile discovery is invalid', 500);
  }
  const application = string(discovery.application, 'CNAP application', { pattern: CNAP_VALUE, max: 128 });
  return Object.freeze({
    type: 'cnap',
    account: string(discovery.account, 'CNAP account', { pattern: CNAP_VALUE, max: 128 }),
    environment: string(discovery.environment, 'CNAP environment', { pattern: CNAP_VALUE, max: 128 }),
    cluster: string(discovery.cluster, 'CNAP cluster', { pattern: CNAP_VALUE, max: 128 }),
    application,
    container: string(discovery.container, 'CNAP container', { pattern: CNAP_VALUE, max: 128 }),
    podPrefix: string(discovery.podPrefix || `${application}-`, 'CNAP Pod prefix', {
      pattern: CNAP_VALUE,
      max: 128,
    }),
  });
}

function validateProfile(id, profile, env) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    throw new RelayLogsError('catalog_invalid', 'profile is invalid', 500);
  }
  if (!Array.isArray(profile.relayArgs) || profile.relayArgs.length > 32) {
    throw new RelayLogsError('catalog_invalid', 'relay arguments are invalid', 500);
  }
  if (!Array.isArray(profile.sources) || profile.sources.length < 1 || profile.sources.length > 64) {
    throw new RelayLogsError('catalog_invalid', 'profile sources are invalid', 500);
  }
  const sources = profile.sources.map(validateSource);
  if (new Set(sources.map((source) => source.id)).size !== sources.length) {
    throw new RelayLogsError('catalog_invalid', 'source ids must be unique', 500);
  }
  const utcOffsetMinutes = Number(profile.utcOffsetMinutes ?? 480);
  if (!Number.isInteger(utcOffsetMinutes) || utcOffsetMinutes < -720 || utcOffsetMinutes > 840) {
    throw new RelayLogsError('catalog_invalid', 'utcOffsetMinutes is invalid', 500);
  }
  const relayArgs = profile.relayArgs.map((arg) => string(arg, 'relay argument', { max: 2048 }));
  const discovery = validateDiscovery(profile.discovery);
  if (discovery && profile.entryCommand) {
    throw new RelayLogsError('catalog_invalid', 'entryCommand and discovery cannot be used together', 500);
  }
  const label = string(profile.label, 'profile label', { max: 128 });
  const service = string(profile.service, 'service', { pattern: ID, max: 64 });
  const project = string(profile.project || service, 'project', { pattern: ID, max: 64 });
  const runtime = string(profile.runtime || (discovery ? 'cnap' : 'physical'), 'runtime', { pattern: ID, max: 64 });
  return Object.freeze({
    id: string(id, 'profile id', { pattern: ID, max: 64 }),
    label,
    project,
    projectLabel: string(profile.projectLabel || project.toUpperCase(), 'project label', { max: 128 }),
    environment: string(profile.environment, 'environment', { pattern: ID, max: 64 }),
    service,
    runtime,
    runtimeLabel: string(
      profile.runtimeLabel || (runtime === 'cnap' ? 'CNAP' : runtime === 'physical' ? 'Physical host' : runtime),
      'runtime label',
      { max: 128 }
    ),
    instanceLabel: string(profile.instanceLabel || label, 'instance label', { max: 128 }),
    relayCommand: string(profile.relayCommand, 'relay command', { pattern: COMMAND }),
    relayArgs: Object.freeze(relayArgs),
    relayPrompt: string(profile.relayPrompt, 'relay prompt', { max: 512 }),
    relayPasswordPrompt: string(profile.relayPasswordPrompt || '(?i)password:', 'relay password prompt', { max: 512 }),
    relayPassword: envValue(profile, 'relayPassword', env, true),
    sshTarget: string(profile.sshTarget, 'ssh target', { pattern: SSH_TARGET }),
    sshPrompt: string(profile.sshPrompt, 'ssh prompt', { max: 512 }),
    sshPasswordPrompt: string(profile.sshPasswordPrompt || '(?i)password:', 'ssh password prompt', { max: 512 }),
    sshPassword: envValue(profile, 'sshPassword', env, true),
    entryCommand: string(profile.entryCommand, 'entryCommand', { max: 8192, optional: true }),
    entryPrompt: string(profile.entryPrompt, 'entryPrompt', { max: 512, optional: !profile.entryCommand }),
    discovery,
    timezone: string(profile.timezone || 'Asia/Shanghai', 'timezone', { max: 64 }),
    utcOffsetMinutes,
    sources: Object.freeze(sources),
  });
}

function validateCatalog(document, env = process.env) {
  if (
    document?.version !== 1 ||
    !document.profiles ||
    typeof document.profiles !== 'object' ||
    Array.isArray(document.profiles)
  ) {
    throw new RelayLogsError('catalog_invalid', 'catalog version is unsupported', 500);
  }
  const profiles = Object.entries(document.profiles).map(([id, profile]) => validateProfile(id, profile, env));
  if (profiles.length < 1 || profiles.length > 64) {
    throw new RelayLogsError('catalog_invalid', 'catalog profiles are invalid', 500);
  }
  return Object.freeze({ version: 1, profiles: Object.freeze(profiles) });
}

function loadCatalog(options = {}) {
  const filePath = path.resolve(options.filePath || defaultCatalogPath(options.env));
  let document;
  try {
    document = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_error) {
    throw new RelayLogsError('catalog_unavailable', 'Relay Logs catalog is unavailable', 500);
  }
  return validateCatalog(document, options.env || process.env);
}

function publicCatalog(catalog) {
  return {
    profiles: catalog.profiles.map((profile) => ({
      id: profile.id,
      label: profile.label,
      project: profile.project,
      projectLabel: profile.projectLabel,
      environment: profile.environment,
      service: profile.service,
      runtime: profile.runtime,
      runtimeLabel: profile.runtimeLabel,
      instanceLabel: profile.instanceLabel,
      ...(profile.discovery
        ? { instanceDiscovery: { type: profile.discovery.type, label: 'CNAP Pod' } }
        : {}),
      sources: profile.sources.map(({ id, label }) => ({ id, label })),
    })),
  };
}

function findProfile(catalog, profileId) {
  const profile = catalog.profiles.find((item) => item.id === profileId);
  if (!profile) {
    throw new RelayLogsError('target_not_found', 'The selected log target does not exist', 400);
  }
  return profile;
}

function findTarget(catalog, profileId, sourceId) {
  const profile = findProfile(catalog, profileId);
  const source = profile?.sources.find((item) => item.id === sourceId);
  if (!source) {
    throw new RelayLogsError('target_not_found', 'The selected log target does not exist', 400);
  }
  return { profile, source };
}

module.exports = {
  DEFAULT_SCAN_LINES,
  MAX_SCAN_LINES,
  defaultCatalogPath,
  findProfile,
  findTarget,
  loadCatalog,
  publicCatalog,
  validateCatalog,
};
