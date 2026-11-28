// Firestore access for Spendmark.
//
// This module takes the Firestore functions as an argument (initDb) instead of importing
// them, so the same code runs in the browser with the vendored SDK (src/app.js passes
// vendor/firebase/<v>/firebase-firestore.js) and in Node emulator tests with the npm
// `firebase/firestore` package (tests/rules/bootstrap.test.js).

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

// Find the user's household, joining by invite or creating one when there is none.
// Order (each step only when the previous found nothing):
//   1. users/{uid} pointer -> members/{uid} in that household -> its role.
//   2. An invite for the user's verified, lowercased email -> join as 'member': create
//      members/{uid}, delete the invite (single-use) and write the pointer in one commit.
//   3. Create a new household with the user as admin, in one commit.
// Steps 2 and 3 run in a transaction that re-reads the pointer, so two tabs or devices
// signing in at the same moment end up in ONE household: the loser's transaction retries,
// sees the winner's pointer and returns that household instead of writing.
// "Not found" only counts when the server said so, the invite query is read from the
// server, and transactions always go to the server, so an offline device never joins or
// creates a stray household: it throws instead, and the caller falls back to its cached hid.
export async function ensureHousehold(user) {
  requireDb();
  // Capture the client for this call, so a later initDb() never mixes instances mid-call.
  const db = currentDb;
  const { doc, getDoc, getDocFromServer, getDocsFromServer, collection, collectionGroup, query, where, limit, runTransaction } = fs;
  const uid = user.uid;
  const pointerRef = doc(db, 'users', uid);
  const memberRef = (hid) => doc(db, 'households', hid, 'members', uid);

  // 1. Existing membership via the pointer (fast path, no transaction).
  // getDoc serves from the local cache when offline, so a returning user starts offline.
  const pointer = await getDoc(pointerRef);
  if (!pointer.exists()) requireServer(pointer);
  else {
    const { hid } = pointer.data();
    const member = await getDoc(memberRef(hid));
    if (member.exists()) return { hid, role: member.data().role };
    requireServer(member);
    // Stale pointer (the admin removed this member): fall through and overwrite it.
  }

  // 2a. Look for an invite. The rules only let a verified email read or consume one.
  // Collection-group queries cannot run inside a transaction, so this stays outside; the
  // transaction re-reads the invite doc itself before consuming it.
  let inviteRef = null;
  if (user.emailVerified && user.email) {
    const email = user.email.toLowerCase();
    const invites = await getDocsFromServer(
      query(collectionGroup(db, 'invites'), where('email', '==', email), limit(1)),
    );
    if (!invites.empty) inviteRef = invites.docs[0].ref;
  }

  // New household id, chosen once so transaction retries do not mint more ids.
  const householdRef = doc(collection(db, 'households'));

  // A racing join can be rejected outright rather than retried: when the other call has
  // already consumed the invite, the rules deny this commit (no invite left). In that case
  // the other call has joined for us, so read the result it wrote.
  const recoverFromDeniedJoin = async (err) => {
    if (err?.code !== 'permission-denied' || !inviteRef) throw err;
    const p = await getDocFromServer(pointerRef);
    if (!p.exists()) throw err;
    const { hid } = p.data();
    const m = await getDocFromServer(memberRef(hid));
    if (!m.exists()) throw err;
    return { hid, role: m.data().role };
  };

  return runTransaction(db, async (tx) => {
    // Re-check the pointer: another tab or device may have joined or created meanwhile.
    const current = await tx.get(pointerRef);
    if (current.exists()) {
      const { hid } = current.data();
      const member = await tx.get(memberRef(hid));
      if (member.exists()) return { hid, role: member.data().role };
    }

    // 2b. Join by invite, if it is still there.
    if (inviteRef) {
      const inv = await tx.get(inviteRef);
      if (inv.exists()) {
        const { hid } = inv.data();
        tx.set(memberRef(hid), newMember(user, 'member'));
        tx.delete(inviteRef);
        tx.set(pointerRef, { hid });
        return { hid, role: 'member' };
      }
    }

    // 3. New household, this user as admin.
    const hid = householdRef.id;
    tx.set(householdRef, { adminUid: uid, name: 'Home', createdAt: Date.now() });
    tx.set(memberRef(hid), newMember(user, 'admin'));
    tx.set(pointerRef, { hid });
    return { hid, role: 'admin' };
  }).catch(recoverFromDeniedJoin);
}
