// Pure helpers for the Family settings: email normalisation and invite validation.
// Invite doc ids are the lowercased email (firestore.rules), so the email is lowercased here.

export const normaliseEmail = (s) => String(s ?? '').trim().toLowerCase();

// Deliberately simple: one @, no spaces or slashes (a slash would break the doc path),
// a dot in the domain, at most 254 characters.
const EMAIL_RE = /^[^\s@/]+@[^\s@/]+\.[^\s@/.]+$/;

/**
 * @param {string} input what the admin typed
 * @param {{ownEmail?: string|null, pending: string[]}} ctx the admin's email, pending invite emails
 * @returns {{ok: true, email: string} | {ok: false, error: string, already?: boolean}}
 */
export function checkInvite(input, { ownEmail, pending }) {
  const email = normaliseEmail(input);
  if (!email) return { ok: false, error: 'Enter an email address.' };
  if (email.length > 254 || !EMAIL_RE.test(email)) {
    return { ok: false, error: 'That does not look like an email address.' };
  }
  if (ownEmail && email === normaliseEmail(ownEmail)) {
    return { ok: false, error: 'That is your own email: you are already in this household.' };
  }
  if (pending.map(normaliseEmail).includes(email)) {
    return { ok: false, already: true, error: `${email} is already invited.` };
  }
  return { ok: true, email };
}

/**
 * One join-card line for a pending invite: who invited (the admin's verified email, ruling R27)
 * and for which email. An invite written before R27 has no inviter email.
 * @param {{email: string, invitedByEmail?: string|null}} invite
 */
export function inviteOfferText({ email, invitedByEmail }) {
  const from = typeof invitedByEmail === 'string' && invitedByEmail.trim() ? invitedByEmail.trim() : 'an unknown inviter';
  return `From ${from}, for ${email}`;
}

/**
 * What the join card must warn about before a user leaves their current household (ruling R26).
 * null when the household is trivially empty: they are its only member and own no expenses there.
 * A null count means "could not tell" (offline, or not readable) and warns as if non-empty.
 * role 'member' (not the admin there): leaving by joining another household keeps their members
 * doc, so the old admin still lists them and still reads their expenses there (final review I8).
 * @param {{ownExpenses: number|null, otherMembers: number|null, role?: string|null}} footprint
 * @returns {string|null}
 */
export function joinWarning({ ownExpenses, otherMembers, role = null }) {
  const known = (n) => typeof n === 'number' && Number.isFinite(n);
  if (ownExpenses === 0 && otherMembers === 0) return null;
  const parts = [];
  if (known(ownExpenses) && ownExpenses > 0) {
    parts.push(ownExpenses === 1
      ? 'Your 1 expense stays in your current household and will no longer be visible to you.'
      : `Your ${ownExpenses} expenses stay in your current household and will no longer be visible to you.`);
  }
  if (known(otherMembers) && otherMembers > 0) {
    parts.push('Other people are in your current household. If you join another household, you will leave them without an admin.');
  }
  if (!known(ownExpenses) || !known(otherMembers)) {
    parts.push('We could not check your current household. If it has other members or expenses, they will stay behind.');
  }
  if (role === 'member') {
    parts.push('The admin of your current household will still list you as a member and can still see your expenses there, including private ones, until they remove you.');
  }
  return parts.join(' ');
}
