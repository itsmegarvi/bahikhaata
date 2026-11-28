// Firestore access for Bahikhaata.
//
// This module takes the Firestore functions as an argument (initDb) instead of importing
// them, so the same code runs in the browser with the vendored SDK (src/app.js passes
// vendor/firebase/<v>/firebase-firestore.js) and in Node emulator tests with the npm
// `firebase/firestore` package (tests/rules/*.test.js).

import { starterCategories } from './seed.js';

/**
 * @typedef {Object} ExpenseInput
 * @property {'expense'|'income'|'transfer'} type
 * @property {number} amountPaise integer paise, > 0
 * @property {string} date YYYY-MM-DD
 * @property {string} categoryId
 * @property {string} [subcategoryId]
 * @property {string} [merchant]
 * @property {string} [note]
 * @property {'private'|'shared'} visibility
 *
 * @typedef {ExpenseInput & {id: string, ownerUid: string, source: 'manual'|'import',
 *   refKey?: string, importId?: string, deleted?: boolean,
 *   createdAt: number, updatedAt: number}} Expense  createdAt/updatedAt are epoch ms
 *
 * @typedef {{id?: string, name: string, icon?: string, color?: string,
 *   kind: 'expense'|'income'|'transfer', archived?: boolean}} Category
 * @typedef {{id?: string, categoryId: string, name: string, archived?: boolean}} Subcategory
 */

let fs = null; // the Firestore modular API: { doc, getDoc, ... }
let currentDb = null; // a Firestore instance

export function initDb(firestoreApi, firestore) {
  fs = firestoreApi;
  currentDb = firestore;
}

function requireDb() {
  if (!fs || !currentDb) throw new Error('initDb() must be called before using src/db.js');
}

function displayNameOf(user) {
  const name = (user.displayName || '').trim();
  if (name) return name;
  const local = (user.email || '').split('@')[0].trim();
  return local || 'Me';
}

function requireServer(snap) {
  if (snap.metadata.fromCache) {
    const err = new Error('Offline: cannot finish household setup until back online');
    err.code = 'unavailable';
    throw err;
  }
}

const newMember = (user, role) => ({
  displayName: displayNameOf(user),
  defaultVisibility: 'private', // expenses default to private (spec section 9)
  role,
});

// Invites for the user's verified, lowercased email, as [{hid, email, invitedByEmail, ref}],
// oldest first, read from the server. The rules only let a verified email read them; an
// unverified user gets []. invitedByEmail is the inviting admin's verified email (ruling R27);
// an invite written before R27 has none and shows as an unknown inviter (null).
async function findInvites(db, user) {
  if (!user.emailVerified || !user.email) return [];
  const { getDocsFromServer, query, collectionGroup, where, limit } = fs;
  const snap = await getDocsFromServer(
    query(collectionGroup(db, 'invites'), where('email', '==', user.email.toLowerCase()), limit(10)),
  );
  return snap.docs
    .map((d) => {
      const v = d.data();
      return {
        hid: v.hid, email: v.email, ref: d.ref, createdAt: Number(v.createdAt) || 0,
        invitedByEmail: typeof v.invitedByEmail === 'string' && v.invitedByEmail ? v.invitedByEmail : null,
      };
    })
    .sort((a, b) => a.createdAt - b.createdAt);
}

// What the app (the join card) gets for each pending invite.
const publicInvite = ({ hid, email, invitedByEmail }) => ({ hid, email, invitedByEmail });

// Inside a transaction: join the invite's household as 'member' (members/{uid}, invite deleted
// because it is single-use, users/{uid} pointer written) in one commit. Only the chosen invite
// is consumed; any other pending invite stays. Used by the join card (joinInvitedHousehold).
function joinInTx(tx, db, user, inviteRef, hid) {
  tx.set(fs.doc(db, 'households', hid, 'members', user.uid), newMember(user, 'member'));
  tx.delete(inviteRef);
  tx.set(fs.doc(db, 'users', user.uid), { hid });
  return { hid, role: 'member' };
}

// Inside a transaction: a new household with this user as admin, in one commit.
function createInTx(tx, db, user, householdRef) {
  const hid = householdRef.id;
  tx.set(householdRef, { adminUid: user.uid, name: 'Home', createdAt: Date.now() });
  tx.set(fs.doc(db, 'households', hid, 'members', user.uid), newMember(user, 'admin'));
  tx.set(fs.doc(db, 'users', user.uid), { hid });
  return { hid, role: 'admin' };
}

// Inside a transaction: the user's current membership via the pointer, or null.
async function currentInTx(tx, db, uid) {
  const p = await tx.get(fs.doc(db, 'users', uid));
  if (!p.exists()) return null;
  const { hid } = p.data();
  const m = await tx.get(fs.doc(db, 'households', hid, 'members', uid));
  return m.exists() ? { hid, role: m.data().role } : null;
}

// A racing join can be rejected outright rather than retried: when another tab or device has
// already consumed the invite, the rules deny this commit (no invite left). If that other call
// joined `wantHid` for us, return what it wrote; otherwise rethrow.
async function recoverDeniedJoin(db, uid, err, wantHid) {
  if (err?.code !== 'permission-denied') throw err;
  const p = await fs.getDocFromServer(fs.doc(db, 'users', uid));
  if (!p.exists()) throw err;
  const { hid } = p.data();
  if (hid !== wantHid) throw err;
  const m = await fs.getDocFromServer(fs.doc(db, 'households', hid, 'members', uid));
  if (!m.exists()) throw err;
  return { hid, role: m.data().role };
}

/**
 * Find the user's household. Never puts a user in a household by itself: joining always needs
 * the user to tap Join on the join card (rulings R26, R27). Resolves one of:
 *   {hid, role}                         the household to enter;
 *   {hid, role, pendingInvites}         a member somewhere, with invites to OTHER households:
 *                                       the app shows the join card;
 *   {hid: null, role: null, removed: true [, pendingInvites]}
 *                                       the pointer is stale (the admin removed them): the app
 *                                       shows the join card or the "removed" screen;
 *   {hid: null, role: null, newUser: true, pendingInvites}
 *                                       a brand-new user with invites: the join card, with
 *                                       "Start my own household instead".
 * pendingInvites is a non-empty list of {hid, email, invitedByEmail|null}, oldest first.
 * Steps:
 *   1. users/{uid} pointer -> members/{uid} in that household. When it is a membership, also look
 *      for invites to other households (server only; offline that check is skipped quietly).
 *      When the members doc is gone (removed), report removed, with any pending invites.
 *   2. No pointer (brand-new user): invites for their verified, lowercased email -> report them.
 *   3. No pointer and no invite: create a household with them as admin (createInTx), in a
 *      transaction that re-reads the pointer, so two tabs or devices signing in at the same
 *      moment end up in ONE household.
 * "Not found" only counts when the server said so, so an offline device never creates a stray
 * household: it throws instead, and the caller stays in its cached household. With
 * { create: false } step 3 is skipped and {hid: null, role: null, newUser: true, pendingInvites: []}
 * is returned (the app's background check, which already shows a cached household).
 */
export async function ensureHousehold(user, { create = true } = {}) {
  requireDb();
  // Capture the client for this call, so a later initDb() never mixes instances mid-call.
  const db = currentDb;
  const { doc, getDoc, collection, runTransaction } = fs;
  const uid = user.uid;
  const pointerRef = doc(db, 'users', uid);

  // 1. Existing pointer (fast path, no transaction).
  // getDoc serves from the local cache when offline, so a returning user starts offline.
  const pointer = await getDoc(pointerRef);
  if (!pointer.exists()) requireServer(pointer);
  else {
    const { hid } = pointer.data();
    const member = await getDoc(doc(db, 'households', hid, 'members', uid));
    if (member.exists()) {
      const current = { hid, role: member.data().role };
      let invites = [];
      try { invites = await findInvites(db, user); } catch { /* offline or unavailable: carry on */ }
      const others = invites.filter((i) => i.hid !== hid).map(publicInvite);
      return others.length ? { ...current, pendingInvites: others } : current;
    }
    requireServer(member);
    // Stale pointer: the admin removed this member. Never create a household silently.
    // Any invite counts here, including a fresh one to the household they were removed from.
    // On ANY lookup error report plain "removed" rather than throwing, so the app never falls
    // back to the cached old household (the removed screen's "Try again" checks again).
    const invites = (await findInvites(db, user).catch(() => [])).map(publicInvite);
    return invites.length
      ? { hid: null, role: null, removed: true, pendingInvites: invites }
      : { hid: null, role: null, removed: true };
  }

  // 2. Brand-new user with invites: never join silently (a stranger who knows the app could have
  // invited them). The join card lists every invite with the inviter's email.
  const invites = (await findInvites(db, user)).map(publicInvite);
  if (invites.length) return { hid: null, role: null, newUser: true, pendingInvites: invites };
  // The app's background check (create: false) never creates a household: the device already
  // shows one, so a missing pointer is reported (newUser, no invites) instead.
  if (!create) return { hid: null, role: null, newUser: true, pendingInvites: [] };

  // New household id, chosen once so transaction retries do not mint more ids.
  const householdRef = doc(collection(db, 'households'));

  return runTransaction(db, async (tx) => {
    // Re-check the pointer: another tab or device may have joined or created meanwhile.
    const current = await currentInTx(tx, db, uid);
    if (current) return current;

    // 3. New household, this user as admin.
    return createInTx(tx, db, user, householdRef);
  });
}

// The join card's Join button: join the invited household (ruling R26). One transaction re-reads
// the invite, creates members/{uid} as 'member', deletes the invite and overwrites the pointer.
// The user's previous household is left as it is (it cannot be deleted); their expenses there
// stay theirs but the app no longer shows them. Rejects with code 'invite-gone' when the invite
// was revoked or used meanwhile. A second tab joining at the same moment resolves the same way.
/** @param {{uid: string, email?: string|null, emailVerified?: boolean, displayName?: string|null}} user
 *  @param {{hid: string, email: string}} pendingInvite @returns {Promise<{hid: string, role: string}>} */
export async function joinInvitedHousehold(user, pendingInvite) {
  requireDb();
  const db = currentDb;
  const { hid, email } = pendingInvite;
  const inviteRef = fs.doc(db, 'households', hid, 'invites', String(email).toLowerCase());
  const gone = () => Object.assign(
    new Error('This invite is no longer there: it was revoked or already used. Ask the admin for a new one.'),
    { code: 'invite-gone' },
  );
  try {
    return await fs.runTransaction(db, async (tx) => {
      const current = await currentInTx(tx, db, user.uid);
      if (current && current.hid === hid) return current; // already joined (another tab)
      const inv = await tx.get(inviteRef);
      if (!inv.exists()) throw gone();
      return joinInTx(tx, db, user, inviteRef, hid);
    });
  } catch (err) {
    if (err?.code === 'invite-gone') throw err;
    try {
      return await recoverDeniedJoin(db, user.uid, err, hid);
    } catch {
      // Reading a missing invite is denied by the rules (they check its email), so a denial
      // here may mean the invite is gone: ask the server whether it still exists.
      if (err?.code === 'permission-denied') {
        let invites = null;
        try { invites = await findInvites(db, user); } catch { /* fall through to err */ }
        if (invites && !invites.some((i) => i.hid === hid)) throw gone();
      }
      throw err;
    }
  }
}

// The "removed" screen's "Start my own household" button: the old create-as-admin path, in a
// transaction that re-checks the pointer (two taps or two tabs end up in one household).
export async function startOwnHousehold(user) {
  requireDb();
  const db = currentDb;
  const householdRef = fs.doc(fs.collection(db, 'households'));
  return fs.runTransaction(db, async (tx) => {
    const current = await currentInTx(tx, db, user.uid);
    if (current) return current;
    return createInTx(tx, db, user, householdRef);
  });
}

/* ---------------- expenses ---------------- */

const EXPENSE_FIELDS = ['type', 'amountPaise', 'date', 'categoryId', 'subcategoryId', 'merchant', 'note', 'visibility'];

// Keep only whitelisted fields and drop undefined (Firestore rejects undefined values).
// ownerUid, source, refKey, importId and createdAt are never taken from the caller.
function pickDefined(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

const colRef = (hid, name) => fs.collection(currentDb, 'households', hid, name);
const docRef = (hid, name, id) => fs.doc(currentDb, 'households', hid, name, id);
const withIds = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

// `uid` is the signed-in user's uid (src/db.js has no access to auth state). It is stamped as
// ownerUid and used to read members/{uid}.defaultVisibility when e.visibility is omitted.
/** @param {string} hid @param {Partial<ExpenseInput>} e @param {string} uid @returns {Promise<string>} */
export async function addExpense(hid, e, uid) {
  requireDb();
  if (!uid) throw new Error('addExpense needs the signed-in uid');
  const data = pickDefined(e, EXPENSE_FIELDS);
  if (!data.visibility) {
    const m = await fs.getDoc(docRef(hid, 'members', uid));
    data.visibility = m.exists() && m.data().defaultVisibility === 'shared' ? 'shared' : 'private';
  }
  const now = Date.now();
  const ref = await fs.addDoc(colRef(hid, 'expenses'), {
    ...data, ownerUid: uid, source: 'manual', createdAt: now, updatedAt: now,
  });
  return ref.id;
}

const CLEARABLE_FIELDS = ['subcategoryId', 'merchant', 'note'];

// A null value clears that field (Firestore deleteField()), so the edit form can remove a
// note, merchant or subcategory. Only those optional fields can be cleared.
/** @param {string} hid @param {string} id @param {Partial<ExpenseInput>} patch */
export async function updateExpense(hid, id, patch) {
  requireDb();
  const data = pickDefined(patch, EXPENSE_FIELDS);
  for (const [k, v] of Object.entries(data)) {
    if (v !== null) continue;
    if (!CLEARABLE_FIELDS.includes(k)) throw new Error(`${k} cannot be cleared`);
    data[k] = fs.deleteField();
  }
  await fs.updateDoc(docRef(hid, 'expenses', id), { ...data, updatedAt: Date.now() });
}

// A row with a refKey (an imported row, or a manual entry merged with a statement row) keeps a
// tombstone (deleted: true plus its refKey, made private) so re-importing the same statement does
// not bring it back (spec 7.4); any other expense is hard-deleted.
// A caller that already holds the row passes it (or 'import' / 'manual' when it knows the row has
// a refKey / has none) to skip the read. The write is then queued synchronously, so an immediate
// restoreExpense (undo) is applied after it, in order.
const keepsTombstone = (row) => Boolean(row) && (row.source === 'import' || (typeof row.refKey === 'string' && row.refKey !== ''));

/** @param {string} hid @param {string} id @param {Expense | 'manual' | 'import'} [known] */
export async function deleteExpense(hid, id, known) {
  requireDb();
  const ref = docRef(hid, 'expenses', id);
  let tombstone;
  if (known && typeof known === 'object') tombstone = keepsTombstone(known);
  else if (known === 'import' || known === 'manual') tombstone = known === 'import';
  else {
    const snap = await fs.getDoc(ref);
    tombstone = snap.exists() && keepsTombstone(snap.data());
  }
  if (tombstone) {
    // Private, so a deleted shared row is no longer readable by other members (final review M1).
    await fs.updateDoc(ref, { deleted: true, visibility: 'private', updatedAt: Date.now() });
  } else {
    await fs.deleteDoc(ref);
  }
}

// Undo for deleteExpense. `row` is the expense as a listener delivered it (with its id). A
// manual row is written back under the same id with its original owner, source and createdAt
// (the rules still require ownerUid == the caller); a tombstoned row (imported, or merged and so
// carrying a refKey) loses its tombstone.
/** @param {string} hid @param {Expense} row */
export async function restoreExpense(hid, row) {
  requireDb();
  const ref = docRef(hid, 'expenses', row.id);
  if (keepsTombstone(row)) {
    const visibility = row.visibility === 'shared' ? 'shared' : 'private'; // as it was before delete
    await fs.updateDoc(ref, { deleted: fs.deleteField(), visibility, updatedAt: Date.now() });
    return;
  }
  const data = pickDefined(row, [...EXPENSE_FIELDS, 'ownerUid', 'source', 'refKey', 'importId', 'createdAt']);
  await fs.setDoc(ref, { ...data, updatedAt: Date.now() });
}

// One of the three query shapes the rules allow (rules are not filters):
//   'mine' ownerUid == uid, 'shared' visibility == 'shared', 'everyone' unfiltered (admin only).
// A denied query (e.g. 'everyone' as a non-admin) arrives through onError, not as a throw.
// Tombstoned rows (deleted: true) are not delivered. Returns the unsubscribe function.
/** @param {string} hid @param {'mine'|'shared'|'everyone'} scope @param {string} uid
 *  @param {(rows: Expense[]) => void} cb @param {(err: Error) => void} [onError] */
export function listenExpenses(hid, scope, uid, cb, onError = (err) => console.error('listenExpenses', err)) {
  requireDb();
  const { query, where, onSnapshot } = fs;
  const col = colRef(hid, 'expenses');
  let q;
  if (scope === 'mine') q = query(col, where('ownerUid', '==', uid));
  else if (scope === 'shared') q = query(col, where('visibility', '==', 'shared'));
  else if (scope === 'everyone') q = col;
  else throw new Error(`Unknown expense scope: ${scope}`);
  return onSnapshot(q, (snap) => cb(withIds(snap).filter((r) => !r.deleted)), onError);
}

/* ---------------- members ---------------- */

// The signed-in member's own doc ({displayName, defaultVisibility, role}), or null when missing.
// Returns the unsubscribe function.
export function listenMember(hid, uid, cb, onError = (err) => console.error('listenMember', err)) {
  requireDb();
  return fs.onSnapshot(docRef(hid, 'members', uid), (snap) => cb(snap.exists() ? snap.data() : null), onError);
}

// The member's own setting (spec 9): applied to new expenses they add or import.
/** @param {string} hid @param {string} uid @param {'private'|'shared'} v */
export async function setDefaultVisibility(hid, uid, v) {
  requireDb();
  if (v !== 'private' && v !== 'shared') throw new Error(`Default visibility must be private or shared, not ${v}`);
  await fs.updateDoc(docRef(hid, 'members', uid), { defaultVisibility: v });
}

/* ---------------- family (admin only: the rules deny these to members) ---------------- */

// All members of the household, as [{uid, displayName, role, defaultVisibility}] (merchant
// rules left out). Admin only. Returns the unsubscribe function.
export function listMembers(hid, cb, onError = (err) => console.error('listMembers', err)) {
  requireDb();
  return fs.onSnapshot(colRef(hid, 'members'), (snap) => cb(snap.docs.map((d) => {
    const { displayName, role, defaultVisibility } = d.data();
    return { uid: d.id, displayName, role, defaultVisibility };
  })), onError);
}

// The admin removes a member: their members doc goes, so they lose access at once. Their past
// expenses stay in the household (the admin still reads them). Rejoining needs a fresh invite.
export async function removeMember(hid, uid) {
  requireDb();
  await fs.deleteDoc(docRef(hid, 'members', uid));
}

// Members of the household other than `uid`, counted from the SERVER (a cache-first read can miss
// someone who joined while this device was not listening). null on ANY error: offline, denied
// (only the admin can list members), anything else.
export async function countOtherMembersFromServer(hid, uid) {
  requireDb();
  try {
    const snap = await fs.getDocsFromServer(colRef(hid, 'members'));
    return snap.docs.filter((d) => d.id !== uid).length;
  } catch {
    return null;
  }
}

// The caller's own live (not tombstoned) expenses in the household, counted from the SERVER.
// null on ANY error.
export async function countOwnExpensesFromServer(hid, uid) {
  requireDb();
  try {
    const snap = await fs.getDocsFromServer(fs.query(colRef(hid, 'expenses'), fs.where('ownerUid', '==', uid)));
    return snap.docs.filter((d) => !d.data().deleted).length;
  } catch {
    return null;
  }
}

// How much the user leaves behind in their current household, for the join card's warning:
// {ownExpenses, otherMembers}, each a server count or null when it could not be read (and
// joinWarning then warns).
export async function householdFootprint(hid, uid) {
  const [ownExpenses, otherMembers] = await Promise.all([
    countOwnExpensesFromServer(hid, uid),
    countOtherMembersFromServer(hid, uid),
  ]);
  return { ownExpenses, otherMembers };
}

// Pending invites ([{email, hid, invitedBy, invitedByEmail, createdAt}], oldest first). Invites are single-use:
// joining deletes one, so every doc here is still pending. Returns the unsubscribe function.
export function listInvites(hid, cb, onError = (err) => console.error('listInvites', err)) {
  requireDb();
  return fs.onSnapshot(colRef(hid, 'invites'), (snap) => cb(
    snap.docs.map((d) => d.data()).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)),
  ), onError);
}

// Invite the Google account with this email (lowercased: invite ids are the lowercased email).
// Resolves {status: 'invited'|'already-invited', email}; an existing invite is left untouched.
// Runs in a transaction (server only), which also reads the household's adminUid for invitedBy.
// invitedByEmail is the signed-in admin's own email: the rules require it to equal their verified
// token email (ruling R27), so the invitee sees who really invited them.
/** @param {string} hid @param {string} email @param {string} inviterEmail */
export async function inviteMember(hid, email, inviterEmail) {
  requireDb();
  const clean = String(email ?? '').trim().toLowerCase();
  if (!clean || clean.includes('/')) throw new Error('inviteMember needs an email address');
  const by = String(inviterEmail ?? '').trim().toLowerCase();
  if (!by) throw new Error("inviteMember needs the admin's own email");
  const db = currentDb;
  const ref = fs.doc(db, 'households', hid, 'invites', clean);
  return fs.runTransaction(db, async (tx) => {
    const household = await tx.get(fs.doc(db, 'households', hid));
    if (!household.exists()) throw new Error('No such household');
    const existing = await tx.get(ref);
    if (existing.exists()) return { status: 'already-invited', email: clean };
    tx.set(ref, { email: clean, hid, invitedBy: household.data().adminUid, invitedByEmail: by, createdAt: Date.now() });
    return { status: 'invited', email: clean };
  });
}

/** @param {string} hid @param {string} email */
export async function revokeInvite(hid, email) {
  requireDb();
  await fs.deleteDoc(docRef(hid, 'invites', String(email ?? '').trim().toLowerCase()));
}

/* ---------------- statement import ---------------- */

// The Firestore API and instance, for src/import/commit.js (batched import writes).
export function firestoreHandle() {
  requireDb();
  return { fs, db: currentDb };
}

// All of the caller's own expenses, tombstones (deleted: true) included, read once. Only the
// 'mine' query shape: the rules forbid reading other members' private rows.
/** @param {string} hid @param {string} uid @returns {Promise<Expense[]>} */
export async function loadOwnExpenses(hid, uid) {
  requireDb();
  const snap = await fs.getDocs(fs.query(colRef(hid, 'expenses'), fs.where('ownerUid', '==', uid)));
  return withIds(snap);
}

// The refKeys planImport must treat as known (dedupe.js): the caller's imported and merged rows,
// live or tombstoned. listenExpenses hides tombstones, so it cannot be used for this.
/** @param {Expense[]} rows @returns {{refKey: string, deleted?: boolean}[]} */
export const importKeysOf = (rows) => rows
  .filter((r) => typeof r.refKey === 'string' && r.refKey)
  .map((r) => (r.deleted ? { refKey: r.refKey, deleted: true } : { refKey: r.refKey }));

/** @param {string} hid @param {string} uid @returns {Promise<{refKey: string, deleted?: boolean}[]>} */
export async function loadImportKeys(hid, uid) {
  return importKeysOf(await loadOwnExpenses(hid, uid));
}

// Merchant rules live in members/{uid}.rules (spec 6, 7.4), newest first: applyRules takes the
// first match, so the latest decision for a merchant wins. One rule per match text (compared
// case-insensitively); at most MAX_RULES, so the members doc stays far below Firestore's 1 MiB.
export const MAX_RULES = 300;
const MAX_MATCH = 80;
const RULE_TYPES = ['expense', 'income', 'transfer'];

/** @returns {import('./import/rules.js').Rule | null} */
function cleanRule(r) {
  if (!r || typeof r !== 'object') return null;
  const match = typeof r.match === 'string' ? r.match.trim() : '';
  if (!match || match.length > MAX_MATCH) return null;
  if (typeof r.categoryId !== 'string' || !r.categoryId) return null;
  const out = { match, categoryId: r.categoryId };
  if (r.subcategoryId !== undefined && r.subcategoryId !== null) {
    if (typeof r.subcategoryId !== 'string' || !r.subcategoryId) return null;
    out.subcategoryId = r.subcategoryId;
  }
  if (r.type !== undefined && r.type !== null) {
    if (!RULE_TYPES.includes(r.type)) return null;
    out.type = r.type;
  }
  return out;
}

/** The member's rules ([] when there are none); malformed stored entries are dropped. */
export async function loadRules(hid, uid) {
  requireDb();
  const snap = await fs.getDoc(docRef(hid, 'members', uid));
  const list = snap.exists() ? snap.data().rules : null;
  return Array.isArray(list) ? list.map(cleanRule).filter(Boolean) : [];
}

// Adds (or replaces, same match text) one rule at the front, in a transaction so two tabs never
// drop each other's rules. Resolves with the new list. Needs the server (transactions do).
/** @param {string} hid @param {string} uid @param {import('./import/rules.js').Rule} rule */
export async function saveRule(hid, uid, rule) {
  requireDb();
  const clean = cleanRule(rule);
  if (!clean) throw new Error('Invalid rule: it needs a match text (up to 80 characters) and a category');
  const ref = docRef(hid, 'members', uid);
  return fs.runTransaction(currentDb, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('No member profile to save the rule in');
    const stored = snap.data().rules;
    const key = clean.match.toLowerCase();
    const rest = (Array.isArray(stored) ? stored.map(cleanRule).filter(Boolean) : [])
      .filter((r) => r.match.toLowerCase() !== key);
    if (rest.length >= MAX_RULES) throw new Error('Too many rules (' + MAX_RULES + '): remove some before adding more');
    const rules = [clean, ...rest];
    tx.update(ref, { rules });
    return rules;
  });
}

/* ---------------- categories and subcategories ---------------- */

function listenCollection(hid, name, cb, onError) {
  requireDb();
  return fs.onSnapshot(colRef(hid, name), (snap) => cb(withIds(snap)), onError || ((err) => console.error(name, err)));
}

// Create (no id) or merge-update (id given). Returns the id. Rules need name, kind and
// archived on the resulting doc, so new ones default to archived: false.
async function saveInCollection(hid, name, item, fields) {
  requireDb();
  const { id, ...rest } = item;
  const data = pickDefined(rest, fields);
  if (id) {
    await fs.setDoc(docRef(hid, name, id), data, { merge: true });
    return id;
  }
  return (await fs.addDoc(colRef(hid, name), { archived: false, ...data })).id;
}

export const listenCategories = (hid, cb, onError) => listenCollection(hid, 'categories', cb, onError);
export const saveCategory = (hid, cat) => saveInCollection(hid, 'categories', cat, ['name', 'icon', 'color', 'kind', 'archived']);
export async function archiveCategory(hid, id) {
  requireDb();
  await fs.updateDoc(docRef(hid, 'categories', id), { archived: true });
}

export async function unarchiveCategory(hid, id) {
  requireDb();
  await fs.updateDoc(docRef(hid, 'categories', id), { archived: false });
}

// Rename touches only the name (kind and archived stay), trimmed, at most 40 characters.
function cleanName(name) {
  const clean = String(name ?? '').trim().slice(0, 40);
  if (!clean) throw new Error('A category name cannot be empty');
  return clean;
}
export async function renameCategory(hid, id, name) {
  requireDb();
  await fs.updateDoc(docRef(hid, 'categories', id), { name: cleanName(name) });
}

export const listenSubcategories = (hid, cb, onError) => listenCollection(hid, 'subcategories', cb, onError);
export const saveSubcategory = (hid, sub) => saveInCollection(hid, 'subcategories', sub, ['categoryId', 'name', 'archived']);
export async function archiveSubcategory(hid, id) {
  requireDb();
  await fs.updateDoc(docRef(hid, 'subcategories', id), { archived: true });
}
export async function unarchiveSubcategory(hid, id) {
  requireDb();
  await fs.updateDoc(docRef(hid, 'subcategories', id), { archived: false });
}
export async function renameSubcategory(hid, id, name) {
  requireDb();
  await fs.updateDoc(docRef(hid, 'subcategories', id), { name: cleanName(name) });
}

// Seed the starter categories once per household. Runs in a transaction that checks and sets
// households/{hid}.categoriesSeeded, so two tabs or devices seed exactly once. It cannot sit
// inside ensureHousehold's creating transaction: the categories rules check isMember() against
// the state before the write, and the admin's members doc is created in that same commit.
// Admin-only in practice (the household doc update rule). Resolves true when it seeded.
export async function seedStarterCategories(hid) {
  requireDb();
  const db = currentDb;
  const { runTransaction, doc, collection } = fs;
  const hRef = doc(db, 'households', hid);
  return runTransaction(db, async (tx) => {
    const h = await tx.get(hRef);
    if (!h.exists() || h.data().categoriesSeeded) return false;
    for (const { category, subs } of starterCategories()) {
      const cRef = doc(collection(db, 'households', hid, 'categories'));
      tx.set(cRef, category);
      for (const name of subs) {
        tx.set(doc(collection(db, 'households', hid, 'subcategories')), { categoryId: cRef.id, name, archived: false });
      }
    }
    tx.update(hRef, { categoriesSeeded: true });
    return true;
  });
}
