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
