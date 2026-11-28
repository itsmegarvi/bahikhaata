import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkInvite, inviteOfferText, joinWarning, normaliseEmail } from '../src/family.js';

test('normaliseEmail trims and lowercases', () => {
  assert.equal(normaliseEmail('  B@Example.COM '), 'b@example.com');
  assert.equal(normaliseEmail(undefined), '');
});

test('checkInvite accepts a well-formed email and returns it lowercased', () => {
  assert.deepEqual(checkInvite(' Bee@Example.com ', { ownEmail: 'a@example.com', pending: [] }), {
    ok: true, email: 'bee@example.com',
  });
});

test('checkInvite rejects empty and malformed input with plain messages', () => {
  for (const bad of ['', '   ']) {
    const r = checkInvite(bad, { ownEmail: 'a@example.com', pending: [] });
    assert.equal(r.ok, false);
    assert.match(r.error, /enter an email/i);
  }
  for (const bad of ['bee', 'bee@', '@example.com', 'bee@example', 'b ee@example.com', 'a/b@example.com', 'a@b@example.com', `${'x'.repeat(250)}@example.com`]) {
    const r = checkInvite(bad, { ownEmail: 'a@example.com', pending: [] });
    assert.equal(r.ok, false, bad);
    assert.match(r.error, /does not look like an email/i, bad);
  }
});

test("checkInvite rejects the admin's own email, whatever its case", () => {
  const r = checkInvite('A@EXAMPLE.com', { ownEmail: 'a@example.com', pending: [] });
  assert.equal(r.ok, false);
  assert.match(r.error, /your own email/i);
});

test('checkInvite says "already invited" for an email with a pending invite, whatever its case', () => {
  const r = checkInvite('Bee@example.com', { ownEmail: 'a@example.com', pending: ['bee@example.com'] });
  assert.equal(r.ok, false);
  assert.equal(r.already, true);
  assert.match(r.error, /already invited/i);
});

test('joinWarning: a trivially empty household (only member, no expenses) needs no warning', () => {
  assert.equal(joinWarning({ ownExpenses: 0, otherMembers: 0 }), null);
});

test('joinWarning: own expenses are counted plainly', () => {
  assert.equal(joinWarning({ ownExpenses: 3, otherMembers: 0 }),
    'Your 3 expenses stay in your current household and will no longer be visible to you.');
  assert.equal(joinWarning({ ownExpenses: 1, otherMembers: 0 }),
    'Your 1 expense stays in your current household and will no longer be visible to you.');
});

test('joinWarning: other members are named as their own variant', () => {
  assert.equal(joinWarning({ ownExpenses: 0, otherMembers: 2 }),
    'Other people are in your current household. If you join another household, you will leave them without an admin.');
  assert.equal(joinWarning({ ownExpenses: 2, otherMembers: 1 }),
    'Your 2 expenses stay in your current household and will no longer be visible to you. '
    + 'Other people are in your current household. If you join another household, you will leave them without an admin.');
});

test('joinWarning: an unknown count (either one) gives the truthful unknown variant', () => {
  const unknown = 'We could not check your current household. If it has other members or expenses, they will stay behind.';
  assert.equal(joinWarning({ ownExpenses: null, otherMembers: null }), unknown);
  assert.equal(joinWarning({ ownExpenses: null, otherMembers: 0 }), unknown);
  assert.equal(joinWarning({ ownExpenses: 0, otherMembers: null }), unknown);
  assert.equal(joinWarning({ ownExpenses: 2, otherMembers: null }),
    `Your 2 expenses stay in your current household and will no longer be visible to you. ${unknown}`);
});

test('inviteOfferText names the inviting admin by email, or an unknown inviter for an old invite (R27)', () => {
  assert.equal(inviteOfferText({ email: 'b@example.com', invitedByEmail: 'mum@example.com' }), 'From mum@example.com, for b@example.com');
  assert.equal(inviteOfferText({ email: 'b@example.com', invitedByEmail: null }), 'From an unknown inviter, for b@example.com');
  assert.equal(inviteOfferText({ email: 'b@example.com' }), 'From an unknown inviter, for b@example.com');
});

// I8: a non-admin who leaves by joining another household keeps their members doc there, so the
// old admin still lists them and still reads their expenses there. The card must say so.
test('joinWarning for a member (not the admin) says the old admin still lists them and sees their expenses', () => {
  const w = joinWarning({ ownExpenses: 3, otherMembers: null, role: 'member' });
  assert.match(w, /Your 3 expenses stay in your current household/);
  assert.match(w, /admin of your current household will still list you as a member and can still see your expenses there, including private ones/);
  assert.doesNotMatch(joinWarning({ ownExpenses: 3, otherMembers: 0, role: 'admin' }), /still list you/);
  assert.match(joinWarning({ ownExpenses: 0, otherMembers: null, role: 'member' }), /still list you/);
});
