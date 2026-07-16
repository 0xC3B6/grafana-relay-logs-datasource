'use strict';

const STARTUP_FIELDS = [
  'protocolVersion',
  'relayCommand',
  'relayArgs',
  'relayPrompt',
  'relayPasswordPrompt',
  'relayPassword',
  'sshTarget',
  'sshPrompt',
  'sshPasswordPrompt',
  'sshPassword',
  'entryCommand',
  'entryPrompt',
];

function encode(value) {
  return Buffer.from(String(value ?? ''), 'utf8').toString('base64');
}

function encodeStartup(profile) {
  const values = {
    protocolVersion: '1',
    relayCommand: profile.relayCommand,
    relayArgs: profile.relayArgs.join('\n'),
    relayPrompt: profile.relayPrompt,
    relayPasswordPrompt: profile.relayPasswordPrompt,
    relayPassword: profile.relayPassword,
    sshTarget: profile.sshTarget,
    sshPrompt: profile.sshPrompt,
    sshPasswordPrompt: profile.sshPasswordPrompt,
    sshPassword: profile.sshPassword,
    entryCommand: profile.entryCommand,
    entryPrompt: profile.entryPrompt,
  };
  return `${STARTUP_FIELDS.map((field) => encode(values[field])).join('\n')}\n`;
}

function encodeRequest(nonce, script, options = {}) {
  return `${encode(nonce)}\n${encode(script)}\n${encode(options.entryCommand)}\n${encode(options.entryPrompt)}\n`;
}

module.exports = { STARTUP_FIELDS, encode, encodeRequest, encodeStartup };
