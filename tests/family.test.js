import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkInvite, normaliseEmail } from '../src/family.js';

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
