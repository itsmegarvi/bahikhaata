import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emulatorSetup, isEmulatorMode } from '../src/emulator.js';

const loc = (hostname, search = '') => ({ hostname, search });

test('on for localhost and 127.0.0.1 with ?emulator=1', () => {
  assert.equal(isEmulatorMode(loc('localhost', '?emulator=1')), true);
  assert.equal(isEmulatorMode(loc('127.0.0.1', '?emulator=1')), true);
  assert.equal(isEmulatorMode(loc('localhost', '?x=2&emulator=1')), true);
});

test('off without the flag or with another value', () => {
  assert.equal(isEmulatorMode(loc('localhost')), false);
  assert.equal(isEmulatorMode(loc('localhost', '?emulator=0')), false);
  assert.equal(isEmulatorMode(loc('localhost', '?emulator=true')), false);
  assert.equal(isEmulatorMode(loc('localhost', '?emulator')), false);
});

test('never on for any other host, even with the flag', () => {
  for (const h of ['user.github.io', 'localhost.evil.com', 'evil.localhost', '127.0.0.2', '::1', '[::1]', '0.0.0.0', '192.168.1.5', '']) {
    assert.equal(isEmulatorMode(loc(h, '?emulator=1')), false, h);
  }
});

test('off for missing or malformed input', () => {
  assert.equal(isEmulatorMode(undefined), false);
  assert.equal(isEmulatorMode(null), false);
  assert.equal(isEmulatorMode({}), false);
  assert.equal(isEmulatorMode({ hostname: 'localhost' }), false);
});

test('emulator hosts follow the page hostname; demo project id', () => {
  const a = emulatorSetup(loc('localhost', '?emulator=1'));
  assert.equal(a.authUrl, 'http://localhost:9099');
  assert.equal(a.firestoreHost, 'localhost');
  assert.equal(a.firestorePort, 8080);
  assert.match(a.config.projectId, /^demo-/);
  assert.equal(emulatorSetup(loc('127.0.0.1')).authUrl, 'http://127.0.0.1:9099');
});
