// Emulator tests for firestore.rules. Run with `npm run test:rules`.
// Every denial is paired with the matching allowed case, so a rule set that
// denies everything (or allows everything) cannot pass.
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, test } from 'node:test';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  setLogLevel,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';

const PROJECT_ID = 'demo-bahikhaata';
const HID = 'h1';
const ADMIN = 'admin';
const B = 'memberB';
const C = 'outsiderC';
const B_EMAIL = 'b@example.com';

let testEnv;

const adminDb = () =>
  testEnv.authenticatedContext(ADMIN, { email: 'admin@example.com', email_verified: true }).firestore();
const bDb = (token = { email: B_EMAIL, email_verified: true }) =>
  testEnv.authenticatedContext(B, token).firestore();
const cDb = () =>
  testEnv.authenticatedContext(C, { email: 'c@example.com', email_verified: true }).firestore();
const anonDb = () => testEnv.unauthenticatedContext().firestore();

const hh = (db, ...rest) => doc(db, 'households', HID, ...rest);
const expensesCol = (db) => collection(db, 'households', HID, 'expenses');

const expense = (ownerUid, overrides = {}) => ({
  ownerUid,
  type: 'expense',
  amountPaise: 12345,
  date: '2026-11-28',
  categoryId: 'food',
  visibility: 'private',
  source: 'manual',
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

const member = (displayName, role, overrides = {}) => ({
  displayName,
  defaultVisibility: 'private',
  role,
  rules: [],
  ...overrides,
});

// Seed: household h1 with admin + member B, one private and one shared expense
// each, a category, a subcategory, an import per member, and B's invite.
async function seed({ withMemberB = true, withInvite = true } = {}) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(hh(db), { adminUid: ADMIN, name: 'Home', createdAt: 1 });
    await setDoc(hh(db, 'members', ADMIN), member('Admin', 'admin'));
    if (withMemberB) await setDoc(hh(db, 'members', B), member('B', 'member'));
    if (withInvite) {
      await setDoc(hh(db, 'invites', B_EMAIL), {
        email: B_EMAIL,
        hid: HID,
        invitedBy: ADMIN,
        createdAt: 1,
      });
    }
    await setDoc(hh(db, 'expenses', 'adminPrivate'), expense(ADMIN));
    await setDoc(hh(db, 'expenses', 'adminShared'), expense(ADMIN, { visibility: 'shared' }));
    await setDoc(hh(db, 'expenses', 'bPrivate'), expense(B));
    await setDoc(hh(db, 'expenses', 'bShared'), expense(B, { visibility: 'shared' }));
    await setDoc(hh(db, 'categories', 'food'), {
      name: 'Food',
      icon: 'utensils',
      color: '#f00',
      kind: 'expense',
      archived: false,
    });
    await setDoc(hh(db, 'subcategories', 'groceries'), {
      categoryId: 'food',
      name: 'Groceries',
      archived: false,
    });
    await setDoc(hh(db, 'imports', 'adminImport'), { ownerUid: ADMIN, fileName: 'a.pdf' });
    await setDoc(hh(db, 'imports', 'bImport'), { ownerUid: B, fileName: 'b.pdf' });
  });
}

before(async () => {
  setLogLevel('silent');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
  });
});

after(async () => {
  await testEnv?.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

describe('expenses: read', () => {
  beforeEach(() => seed());

  test('admin reads B private expense; B cannot read admin private expense', async () => {
    await assertSucceeds(getDoc(hh(adminDb(), 'expenses', 'bPrivate')));
    await assertFails(getDoc(hh(bDb(), 'expenses', 'adminPrivate')));
  });

  test('B reads own private expense', async () => {
    await assertSucceeds(getDoc(hh(bDb(), 'expenses', 'bPrivate')));
  });

  test('B reads admin shared expense by doc and via visibility==shared query', async () => {
    await assertSucceeds(getDoc(hh(bDb(), 'expenses', 'adminShared')));
    const snap = await assertSucceeds(
      getDocs(query(expensesCol(bDb()), where('visibility', '==', 'shared'))),
    );
    const ids = snap.docs.map((d) => d.id).sort();
    if (ids.join() !== 'adminShared,bShared') throw new Error(`unexpected ids ${ids}`);
  });

  test('B queries own expenses via ownerUid filter: allowed', async () => {
    const snap = await assertSucceeds(getDocs(query(expensesCol(bDb()), where('ownerUid', '==', B))));
    if (snap.size !== 2) throw new Error(`expected 2, got ${snap.size}`);
  });

  test('unfiltered expenses query: denied for B, allowed for admin', async () => {
    await assertFails(getDocs(expensesCol(bDb())));
    const snap = await assertSucceeds(getDocs(expensesCol(adminDb())));
    if (snap.size !== 4) throw new Error(`expected 4, got ${snap.size}`);
  });

  test('B querying ownerUid==admin (someone else private data): denied', async () => {
    await assertFails(getDocs(query(expensesCol(bDb()), where('ownerUid', '==', ADMIN))));
  });

  test('outsider reads nothing, even shared expenses', async () => {
    const db = cDb();
    await assertFails(getDoc(hh(db, 'expenses', 'adminShared')));
    await assertFails(getDoc(hh(db, 'expenses', 'bPrivate')));
    await assertFails(getDocs(query(expensesCol(db), where('visibility', '==', 'shared'))));
    await assertFails(getDocs(expensesCol(db)));
    await assertFails(getDoc(hh(db)));
    await assertFails(getDoc(hh(db, 'members', B)));
    await assertFails(getDoc(hh(db, 'categories', 'food')));
    await assertFails(getDocs(collection(db, 'households', HID, 'categories')));
    await assertFails(getDoc(hh(db, 'invites', B_EMAIL)));
    await assertFails(getDoc(hh(db, 'imports', 'bImport')));
  });

  test('unauthenticated reads nothing', async () => {
    const db = anonDb();
    await assertFails(getDoc(hh(db, 'expenses', 'adminShared')));
    await assertFails(getDoc(hh(db)));
  });
});

describe('expenses: write', () => {
  beforeEach(() => seed());

  test('B creates expense with ownerUid=B: allowed; with ownerUid=admin: denied', async () => {
    await assertSucceeds(setDoc(hh(bDb(), 'expenses', 'new1'), expense(B)));
    await assertFails(setDoc(hh(bDb(), 'expenses', 'new2'), expense(ADMIN)));
  });

  test('outsider cannot create an expense even with ownerUid=self', async () => {
    await assertFails(setDoc(hh(cDb(), 'expenses', 'c1'), expense(C)));
  });

  test('create rejects a non-positive or non-integer amount and an unknown visibility', async () => {
    await assertFails(setDoc(hh(bDb(), 'expenses', 'bad1'), expense(B, { amountPaise: 0 })));
    await assertFails(setDoc(hh(bDb(), 'expenses', 'bad2'), expense(B, { amountPaise: 10.5 })));
    await assertFails(setDoc(hh(bDb(), 'expenses', 'bad3'), expense(B, { visibility: 'public' })));
    await assertSucceeds(setDoc(hh(bDb(), 'expenses', 'ok'), expense(B, { amountPaise: 1 })));
  });

  test('B updates own expense: allowed; admin updates B expense: denied', async () => {
    await assertSucceeds(updateDoc(hh(bDb(), 'expenses', 'bPrivate'), { note: 'mine', updatedAt: 2 }));
    await assertFails(updateDoc(hh(adminDb(), 'expenses', 'bPrivate'), { note: 'admin', updatedAt: 3 }));
  });

  test('B cannot hand an expense to someone else by changing ownerUid', async () => {
    await assertFails(updateDoc(hh(bDb(), 'expenses', 'bPrivate'), { ownerUid: ADMIN }));
  });

  test('B updates admin shared expense: denied', async () => {
    await assertFails(updateDoc(hh(bDb(), 'expenses', 'adminShared'), { note: 'x' }));
  });

  test('B deletes own expense: allowed; admin deletes B expense: denied', async () => {
    await assertFails(deleteDoc(hh(adminDb(), 'expenses', 'bShared')));
    await assertSucceeds(deleteDoc(hh(bDb(), 'expenses', 'bShared')));
  });
});

describe('households', () => {
  test('admin creates household with adminUid=self plus own members doc in one batch', async () => {
    const db = adminDb();
    const batch = writeBatch(db);
    batch.set(doc(db, 'households', 'hNew'), { adminUid: ADMIN, name: 'New', createdAt: 1 });
    batch.set(doc(db, 'households', 'hNew', 'members', ADMIN), member('Admin', 'admin'));
    await assertSucceeds(batch.commit());
  });

  test('admin creates household then own members doc in separate writes', async () => {
    const db = adminDb();
    await assertSucceeds(setDoc(doc(db, 'households', 'hSeq'), { adminUid: ADMIN, name: 'Seq', createdAt: 1 }));
    await assertSucceeds(setDoc(doc(db, 'households', 'hSeq', 'members', ADMIN), member('Admin', 'admin')));
    await assertSucceeds(getDoc(doc(db, 'households', 'hSeq')));
  });

  test('creating a household naming someone else as admin: denied', async () => {
    await assertFails(setDoc(doc(cDb(), 'households', 'hX'), { adminUid: ADMIN, name: 'X', createdAt: 1 }));
    await assertSucceeds(setDoc(doc(cDb(), 'households', 'hY'), { adminUid: C, name: 'Y', createdAt: 1 }));
  });

  test('unauthenticated cannot create a household', async () => {
    await assertFails(setDoc(doc(anonDb(), 'households', 'hZ'), { adminUid: null, name: 'Z' }));
  });

  describe('existing household', () => {
    beforeEach(() => seed());

    test('admin updates household: allowed; member B and outsider: denied', async () => {
      await assertSucceeds(updateDoc(hh(adminDb()), { name: 'Renamed' }));
      await assertFails(updateDoc(hh(bDb()), { name: 'B was here' }));
      await assertFails(updateDoc(hh(cDb()), { name: 'C was here' }));
    });

    test('nobody can take over adminUid of an existing household', async () => {
      await assertFails(updateDoc(hh(bDb()), { adminUid: B }));
      await assertFails(setDoc(hh(cDb()), { adminUid: C, name: 'mine', createdAt: 1 }));
      await assertFails(updateDoc(hh(adminDb()), { adminUid: B }));
    });

    test('members read the household doc; nobody deletes it, not even the admin (R8)', async () => {
      await assertSucceeds(getDoc(hh(bDb())));
      await assertSucceeds(updateDoc(hh(adminDb()), { name: 'still mine' }));
      await assertFails(deleteDoc(hh(bDb())));
      await assertFails(deleteDoc(hh(adminDb())));
    });

    test('after an attempted admin delete, B cannot take over the household or read admin private data', async () => {
      await assertFails(deleteDoc(hh(adminDb())));
      await assertFails(setDoc(hh(bDb()), { adminUid: B, name: 'mine now', createdAt: 2 }));
      await assertFails(getDoc(hh(bDb(), 'expenses', 'adminPrivate')));
      await assertSucceeds(getDoc(hh(adminDb(), 'expenses', 'adminPrivate')));
    });

    test('a non-admin cannot create own members doc by claiming to be admin of an existing household', async () => {
      await assertFails(setDoc(hh(cDb(), 'members', C), member('C', 'admin')));
    });
  });
});

// The join flow (R9): one batch creates members/{uid} and consumes (deletes) the invite.
function join(db, memberUid, data, { inviteEmail = B_EMAIL, deleteInvite = true } = {}) {
  const batch = writeBatch(db);
  batch.set(hh(db, 'members', memberUid), data);
  if (deleteInvite) batch.delete(hh(db, 'invites', inviteEmail));
  return batch.commit();
}

describe('joining: members/{uid} create', () => {
  beforeEach(() => seed({ withMemberB: false }));

  test('B joins with a batch that creates members/B and deletes the invite: allowed', async () => {
    await assertSucceeds(join(bDb(), B, member('B', 'member')));
    let inviteStillExists;
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      inviteStillExists = (await getDoc(hh(ctx.firestore(), 'invites', B_EMAIL))).exists();
    });
    if (inviteStillExists !== false) throw new Error('invite should have been consumed');
  });

  test('a join that does not delete the invite: denied', async () => {
    await assertFails(join(bDb(), B, member('B', 'member'), { deleteInvite: false }));
    await assertFails(setDoc(hh(bDb(), 'members', B), member('B', 'member')));
  });

  test('B with unverified email: denied', async () => {
    const db = bDb({ email: B_EMAIL, email_verified: false });
    await assertFails(join(db, B, member('B', 'member')));
  });

  test('uninvited outsider: denied', async () => {
    await assertFails(join(cDb(), C, member('C', 'member'), { inviteEmail: 'c@example.com' }));
  });

  test('invited user cannot create someone else members doc', async () => {
    await assertFails(join(bDb(), C, member('C', 'member')));
  });

  // I9 (final review): negatives the owner relies on.
  test("a verified user with a different email cannot consume B's invite with a hand-built batch (denied); B can (allowed)", async () => {
    await assertFails(join(cDb(), C, member('C', 'member'), { inviteEmail: B_EMAIL }));
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      if (!(await getDoc(hh(ctx.firestore(), 'invites', B_EMAIL))).exists()) throw new Error('invite must still be pending');
    });
    await assertSucceeds(join(bDb(), B, member('B', 'member')));
  });

  test('the admin cannot create a members doc for someone else (denied); their own exists already (allowed update)', async () => {
    await assertFails(setDoc(hh(adminDb(), 'members', C), member('C', 'member')));
    await assertFails(setDoc(hh(adminDb(), 'members', B), member('B', 'admin')));
    await assertSucceeds(setDoc(hh(adminDb(), 'members', ADMIN), member('Admin renamed', 'admin')));
  });

  test('invited user cannot grant themselves role admin', async () => {
    await assertFails(join(bDb(), B, member('B', 'admin')));
  });

  test('after joining, B can create an expense', async () => {
    await assertFails(setDoc(hh(bDb(), 'expenses', 'pre'), expense(B)));
    await assertSucceeds(join(bDb(), B, member('B', 'member')));
    await assertSucceeds(setDoc(hh(bDb(), 'expenses', 'post'), expense(B)));
  });

  test('removed member cannot rejoin until the admin issues a fresh invite', async () => {
    await assertSucceeds(join(bDb(), B, member('B', 'member')));
    await assertSucceeds(deleteDoc(hh(adminDb(), 'members', B)));
    // Invite was consumed by the first join, so both join shapes now fail.
    await assertFails(join(bDb(), B, member('B', 'member')));
    await assertFails(setDoc(hh(bDb(), 'members', B), member('B', 'member')));
    await assertFails(getDoc(hh(bDb(), 'expenses', 'adminShared')));
    await assertSucceeds(
      setDoc(hh(adminDb(), 'invites', B_EMAIL), {
        email: B_EMAIL, hid: HID, invitedBy: ADMIN, invitedByEmail: 'admin@example.com', createdAt: 2,
      }),
    );
    await assertSucceeds(join(bDb(), B, member('B', 'member')));
    await assertSucceeds(getDoc(hh(bDb(), 'expenses', 'adminShared')));
  });
});

describe('joining without an invite', () => {
  beforeEach(() => seed({ withMemberB: false, withInvite: false }));

  test('B with verified email but no invite: denied', async () => {
    await assertFails(join(bDb(), B, member('B', 'member'), { deleteInvite: false }));
    await assertFails(join(bDb(), B, member('B', 'member')));
  });
});

describe('members/{uid} read, update, delete', () => {
  beforeEach(() => seed());

  test('member reads own doc; admin reads all; B cannot read admin doc', async () => {
    await assertSucceeds(getDoc(hh(bDb(), 'members', B)));
    await assertSucceeds(getDoc(hh(adminDb(), 'members', B)));
    await assertSucceeds(getDocs(collection(adminDb(), 'households', HID, 'members')));
    await assertFails(getDoc(hh(bDb(), 'members', ADMIN)));
  });

  test('B updates own doc: allowed; admin updates B doc: denied', async () => {
    await assertSucceeds(updateDoc(hh(bDb(), 'members', B), { defaultVisibility: 'shared' }));
    await assertFails(updateDoc(hh(adminDb(), 'members', B), { defaultVisibility: 'private' }));
  });

  test('B cannot promote own role to admin or set an unknown visibility', async () => {
    await assertFails(updateDoc(hh(bDb(), 'members', B), { role: 'admin' }));
    await assertFails(updateDoc(hh(bDb(), 'members', B), { defaultVisibility: 'everyone' }));
  });

  test('admin removes B: allowed; B cannot remove admin', async () => {
    await assertFails(deleteDoc(hh(bDb(), 'members', ADMIN)));
    await assertSucceeds(deleteDoc(hh(adminDb(), 'members', B)));
  });

  test('removed member loses shared read access', async () => {
    await assertSucceeds(getDoc(hh(bDb(), 'expenses', 'adminShared')));
    await deleteDoc(hh(adminDb(), 'members', B));
    await assertFails(getDoc(hh(bDb(), 'expenses', 'adminShared')));
  });
});

describe('invites', () => {
  beforeEach(() => seed({ withMemberB: false }));

  const invite = (email, invitedBy = ADMIN, invitedByEmail = `${invitedBy}@example.com`) =>
    ({ email, hid: HID, invitedBy, invitedByEmail, createdAt: 1 });

  test('admin creates and deletes invites; member and outsider cannot', async () => {
    await testEnv.withSecurityRulesDisabled((ctx) =>
      setDoc(hh(ctx.firestore(), 'members', B), member('B', 'member')),
    );
    await assertSucceeds(setDoc(hh(adminDb(), 'invites', 'd@example.com'), invite('d@example.com')));
    await assertFails(setDoc(hh(bDb(), 'invites', 'e@example.com'), invite('e@example.com', B)));
    await assertFails(setDoc(hh(cDb(), 'invites', 'c@example.com'), invite('c@example.com', C)));
    await assertFails(deleteDoc(hh(bDb(), 'invites', 'd@example.com')));
    await assertSucceeds(deleteDoc(hh(adminDb(), 'invites', 'd@example.com')));
  });

  test('admin invite must match the doc id, be lowercase, and name this household', async () => {
    await assertFails(setDoc(hh(adminDb(), 'invites', 'd@example.com'), invite('x@example.com')));
    await assertFails(setDoc(hh(adminDb(), 'invites', 'D@example.com'), invite('D@example.com')));
    await assertFails(
      setDoc(hh(adminDb(), 'invites', 'd@example.com'), { ...invite('d@example.com'), hid: 'other' }),
    );
  });

  // R27: the invite names the inviting admin by their verified token email (lowercased).
  test("invitedByEmail must be the admin's own verified email: allowed when it matches; denied when missing, someone else's, or unverified", async () => {
    await assertSucceeds(setDoc(hh(adminDb(), 'invites', 'd@example.com'), invite('d@example.com')));
    const { invitedByEmail: _drop, ...noInviter } = invite('e@example.com');
    await assertFails(setDoc(hh(adminDb(), 'invites', 'e@example.com'), noInviter));
    await assertFails(setDoc(hh(adminDb(), 'invites', 'e@example.com'), invite('e@example.com', ADMIN, 'mum@example.com')));
    await assertFails(setDoc(hh(adminDb(), 'invites', 'e@example.com'), invite('e@example.com', ADMIN, 'ADMIN@example.com')));
    const unverified = testEnv.authenticatedContext(ADMIN, { email: 'admin@example.com', email_verified: false }).firestore();
    await assertFails(setDoc(hh(unverified, 'invites', 'e@example.com'), invite('e@example.com')));
    // A token email with capitals is compared lowercased.
    const caps = testEnv.authenticatedContext(ADMIN, { email: 'Admin@Example.com', email_verified: true }).firestore();
    await assertSucceeds(setDoc(hh(caps, 'invites', 'f@example.com'), invite('f@example.com')));
  });

  test('invitee finds own invite via collection-group query on email', async () => {
    const snap = await assertSucceeds(
      getDocs(query(collectionGroup(bDb(), 'invites'), where('email', '==', B_EMAIL))),
    );
    if (snap.size !== 1 || snap.docs[0].data().hid !== HID) throw new Error('invite not found');
  });

  test('collection-group invite query: denied when unverified, for another email, or unfiltered', async () => {
    const unverified = bDb({ email: B_EMAIL, email_verified: false });
    await assertFails(getDocs(query(collectionGroup(unverified, 'invites'), where('email', '==', B_EMAIL))));
    await assertFails(getDocs(query(collectionGroup(cDb(), 'invites'), where('email', '==', B_EMAIL))));
    await assertFails(getDocs(collectionGroup(bDb(), 'invites')));
  });

  test('invitee may delete own invite; another user may not', async () => {
    await assertFails(deleteDoc(hh(cDb(), 'invites', B_EMAIL)));
    await assertFails(deleteDoc(hh(bDb({ email: B_EMAIL, email_verified: false }), 'invites', B_EMAIL)));
    await assertSucceeds(deleteDoc(hh(bDb(), 'invites', B_EMAIL)));
  });

  test('admin reads invites of own household', async () => {
    await assertSucceeds(getDocs(collection(adminDb(), 'households', HID, 'invites')));
  });
});

describe('categories and subcategories', () => {
  beforeEach(() => seed());

  test('member creates and updates (archives) a category; outsider cannot', async () => {
    const cat = { name: 'Travel', icon: 'plane', color: '#00f', kind: 'expense', archived: false };
    await assertSucceeds(setDoc(hh(bDb(), 'categories', 'travel'), cat));
    await assertSucceeds(updateDoc(hh(bDb(), 'categories', 'food'), { archived: true }));
    await assertFails(setDoc(hh(cDb(), 'categories', 'c'), cat));
    await assertFails(updateDoc(hh(cDb(), 'categories', 'food'), { archived: true }));
  });

  test('member reads categories and subcategories', async () => {
    await assertSucceeds(getDocs(collection(bDb(), 'households', HID, 'categories')));
    await assertSucceeds(getDocs(collection(bDb(), 'households', HID, 'subcategories')));
  });

  test('category and subcategory delete: denied for everyone, including admin', async () => {
    for (const db of [adminDb(), bDb(), cDb()]) {
      await assertFails(deleteDoc(hh(db, 'categories', 'food')));
      await assertFails(deleteDoc(hh(db, 'subcategories', 'groceries')));
    }
  });

  test('member creates and archives a subcategory; outsider cannot', async () => {
    const sub = { categoryId: 'food', name: 'Dining', archived: false };
    await assertSucceeds(setDoc(hh(bDb(), 'subcategories', 'dining'), sub));
    await assertSucceeds(updateDoc(hh(bDb(), 'subcategories', 'groceries'), { archived: true }));
    await assertFails(setDoc(hh(cDb(), 'subcategories', 'c'), sub));
  });
});

describe('imports', () => {
  beforeEach(() => seed());

  test('owner and admin read an import; another member cannot', async () => {
    await assertSucceeds(getDoc(hh(bDb(), 'imports', 'bImport')));
    await assertSucceeds(getDoc(hh(adminDb(), 'imports', 'bImport')));
    await assertFails(getDoc(hh(bDb(), 'imports', 'adminImport')));
  });

  test('owner writes own import; admin cannot write B import', async () => {
    await assertSucceeds(setDoc(hh(bDb(), 'imports', 'b2'), { ownerUid: B, fileName: 'x.pdf' }));
    await assertSucceeds(updateDoc(hh(bDb(), 'imports', 'bImport'), { addedCount: 3 }));
    await assertFails(updateDoc(hh(adminDb(), 'imports', 'bImport'), { addedCount: 9 }));
    await assertFails(deleteDoc(hh(adminDb(), 'imports', 'bImport')));
    await assertFails(setDoc(hh(bDb(), 'imports', 'b3'), { ownerUid: ADMIN, fileName: 'y.pdf' }));
  });

  test('outsider cannot create an import', async () => {
    await assertFails(setDoc(hh(cDb(), 'imports', 'c1'), { ownerUid: C, fileName: 'c.pdf' }));
  });
});

describe('users/{uid} pointer docs', () => {
  test('owner creates, reads, updates and deletes own pointer', async () => {
    await assertSucceeds(setDoc(doc(bDb(), 'users', B), { hid: HID }));
    await assertSucceeds(getDoc(doc(bDb(), 'users', B)));
    await assertSucceeds(setDoc(doc(bDb(), 'users', B), { hid: 'h2' }));
    await assertSucceeds(deleteDoc(doc(bDb(), 'users', B)));
  });

  test('another user, the admin, or anon cannot read or write it', async () => {
    await testEnv.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'users', B), { hid: HID }));
    await assertFails(getDoc(doc(cDb(), 'users', B)));
    await assertFails(getDoc(doc(adminDb(), 'users', B)));
    await assertFails(getDoc(doc(anonDb(), 'users', B)));
    await assertFails(setDoc(doc(cDb(), 'users', B), { hid: 'h2' }));
    await assertFails(deleteDoc(doc(adminDb(), 'users', B)));
    await assertFails(setDoc(doc(cDb(), 'users', 'newUser'), { hid: HID }));
  });

  test('pointer holds only a string hid', async () => {
    await assertSucceeds(setDoc(doc(bDb(), 'users', B), { hid: HID }));
    await assertFails(setDoc(doc(bDb(), 'users', B), { hid: HID, role: 'admin' }));
    await assertFails(setDoc(doc(bDb(), 'users', B), { hid: 7 }));
    await assertFails(setDoc(doc(bDb(), 'users', B), {}));
  });
});
