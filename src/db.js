// Firestore access for Spendmark.
//
// This module takes the Firestore functions as an argument (initDb) instead of importing
// them, so the same code runs in the browser with the vendored SDK (src/app.js passes
// vendor/firebase/<v>/firebase-firestore.js) and in Node emulator tests with the npm
// `firebase/firestore` package (tests/rules/bootstrap.test.js).

let fs = null; // the Firestore modular API: { doc, getDoc, ... }
let db = null; // a Firestore instance

export function initDb(firestoreApi, firestore) {
  fs = firestoreApi;
  db = firestore;
}

function requireDb() {
  if (!fs || !db) throw new Error('initDb() must be called before using src/db.js');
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
//   2. An invite for the user's verified, lowercased email -> join as 'member' in ONE batch
//      that creates members/{uid}, deletes the invite (single-use) and writes the pointer.
//   3. Create a new household with the user as admin, in one batch.
// "Not found" only counts when the server said so, and the invite query is read from the
// server, so an offline device never joins or creates a stray household: it throws
// instead, and the caller falls back to its cached hid.
export async function ensureHousehold(user) {
  requireDb();
  const { doc, getDoc, getDocsFromServer, collection, collectionGroup, query, where, limit, writeBatch } = fs;
  const uid = user.uid;
  const pointerRef = doc(db, 'users', uid);

  // 1. Existing membership via the pointer.
  // getDoc serves from the local cache when offline, so a returning user starts offline.
  const pointer = await getDoc(pointerRef);
  if (!pointer.exists()) requireServer(pointer);
  else {
    const { hid } = pointer.data();
    const member = await getDoc(doc(db, 'households', hid, 'members', uid));
    if (member.exists()) return { hid, role: member.data().role };
    requireServer(member);
    // Stale pointer (the admin removed this member): fall through and overwrite it.
  }

  // 2. Join by invite. The rules only let a verified email read or consume an invite.
  if (user.emailVerified && user.email) {
    const email = user.email.toLowerCase();
    const invites = await getDocsFromServer(
      query(collectionGroup(db, 'invites'), where('email', '==', email), limit(1)),
    );
    if (!invites.empty) {
      const inviteRef = invites.docs[0].ref;
      const hid = invites.docs[0].data().hid;
      const batch = writeBatch(db);
      batch.set(doc(db, 'households', hid, 'members', uid), newMember(user, 'member'));
      batch.delete(inviteRef);
      batch.set(pointerRef, { hid });
      await batch.commit();
      return { hid, role: 'member' };
    }
  }

  // 3. New household, this user as admin.
  const householdRef = doc(collection(db, 'households'));
  const hid = householdRef.id;
  const batch = writeBatch(db);
  batch.set(householdRef, { adminUid: uid, name: 'Home', createdAt: Date.now() });
  batch.set(doc(db, 'households', hid, 'members', uid), newMember(user, 'admin'));
  batch.set(pointerRef, { hid });
  await batch.commit();
  return { hid, role: 'admin' };
}
