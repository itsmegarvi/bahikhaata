// Start-up decisions for a returning user who enters the cached household at once (final review I6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backgroundAction, backgroundErrorAction, setupErrorText } from '../src/startup.js';

const cached = { hid: 'h1', role: 'member' };
const inv = { hid: 'h2', email: 'b@example.com', invitedByEmail: 'mum@example.com' };

test('same household, no invites: no-op', () => {
  assert.deepEqual(backgroundAction(cached, { hid: 'h1', role: 'member' }), { kind: 'none' });
});

test('same household with an invite elsewhere: join card over the app, unless dismissed this run', () => {
  const h = { hid: 'h1', role: 'member', pendingInvites: [inv] };
  assert.deepEqual(backgroundAction(cached, h), { kind: 'join' });
  assert.deepEqual(backgroundAction(cached, h, { dismissed: true }), { kind: 'none' });
});

test('removed: the removed screen; removed with an invite: the join card (never dismissible)', () => {
  assert.deepEqual(backgroundAction(cached, { hid: null, role: null, removed: true }), { kind: 'removed' });
  assert.deepEqual(backgroundAction(cached, { hid: null, role: null, removed: true, pendingInvites: [inv] }, { dismissed: true }), { kind: 'join' });
});

test('no pointer on the server (newUser) is treated like removed', () => {
  assert.deepEqual(backgroundAction(cached, { hid: null, role: null, newUser: true, pendingInvites: [inv] }), { kind: 'join' });
  // ensureHousehold(user, {create: false}) with no pointer and no invite: closed, never a new household.
  assert.deepEqual(backgroundAction(cached, { hid: null, role: null, newUser: true, pendingInvites: [] }), { kind: 'removed' });
});

test('the server names another household: moved (never switched silently)', () => {
  assert.deepEqual(backgroundAction(cached, { hid: 'h9', role: 'member' }), { kind: 'moved' });
  assert.deepEqual(backgroundAction(cached, { hid: 'h9', role: 'member', pendingInvites: [inv] }), { kind: 'moved' });
});

test('same household, different role: remount for the role', () => {
  assert.deepEqual(backgroundAction(cached, { hid: 'h1', role: 'admin' }), { kind: 'role' });
});

test('a missing or odd result is a no-op', () => {
  assert.deepEqual(backgroundAction(cached, undefined), { kind: 'none' });
});

test('background errors: stay; offline is silent, other errors are reported', () => {
  assert.deepEqual(backgroundErrorAction({ code: 'unavailable' }), { kind: 'stay', notify: false });
  assert.deepEqual(backgroundErrorAction({ code: 'permission-denied' }, false), { kind: 'stay', notify: false });
  assert.deepEqual(backgroundErrorAction({ code: 'permission-denied' }), { kind: 'stay', notify: true });
  assert.deepEqual(backgroundErrorAction({ code: 'failed-precondition' }), { kind: 'stay', notify: true });
});

test('setup error text: connection wording only when offline or unreachable; otherwise the real code (M11)', () => {
  assert.match(setupErrorText({ code: 'unavailable' }), /could not reach the server/i);
  assert.match(setupErrorText(new Error('x'), false), /offline/i);
  assert.equal(setupErrorText({ code: 'failed-precondition' }), 'Something went wrong while setting up your household (failed-precondition).');
});
