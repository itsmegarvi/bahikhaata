// Spendmark app shell: sign-in, household bootstrap, bottom-nav screens, offline state.
import { firebaseConfig } from '../firebase-config.js';
import { initFirebase, isConfigured, onUser, redirectResult, signIn, signOut } from './auth.js';
import * as fs from '../vendor/firebase/13.3.0/firebase-firestore.js';
import {
  ensureHousehold, householdFootprint, initDb, joinInvitedHousehold, listenCategories, listenExpenses,
  listenSubcategories, seedStarterCategories, startOwnHousehold,
} from './db.js';
import { toCsv, toJson } from './export.js';
import { todayLocal } from './dates.js';
import { emulatorSetup, isEmulatorMode } from './emulator.js';
import { mountDashboard } from './views/dashboard.js';
import { mountEntry } from './views/entry.js';
import { mountExpenses } from './views/expenses.js';
import { mountImport } from './views/import.js';
import { renderJoinCard, renderRemoved } from './views/join.js';
import { mountSettings } from './views/settings.js';
import { mountCategories } from './views/categories.js';
import { backgroundAction, backgroundErrorAction, setupErrorText } from './startup.js';
import { toast } from './ui.js';

export const VERSION = '0.5.1';
const TABS = ['add', 'dashboard', 'import', 'settings'];
const VIEWS = ['viewLoading', 'viewSignIn', 'viewSetupError', 'viewJoin', 'viewApp'];

const $ = (sel) => document.querySelector(sel);

// What the rest of the app reads. Later tasks import this.
export const session = { user: null, hid: null, role: null };

// Dev-only: localhost/127.0.0.1 with ?emulator=1 (src/emulator.js). Never on GitHub Pages.
const emulator = isEmulatorMode(location) ? emulatorSetup(location) : null;

/* ---------------- views and tabs ---------------- */

function showView(id) {
  for (const v of VIEWS) $(`#${v}`).classList.toggle('hidden', v !== id);
  $('#tabs').classList.toggle('hidden', id !== 'viewApp');
}

function showTab(name) {
  if (!TABS.includes(name)) name = 'add';
  if (name === 'add') addScreen?.focus();
  dashboard?.setActive(name === 'dashboard'); // its listeners run only while the tab shows
  for (const s of document.querySelectorAll('[data-screen]')) {
    s.classList.toggle('hidden', s.dataset.screen !== name);
  }
  for (const b of document.querySelectorAll('[data-tab]')) {
    if (b.dataset.tab === name) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
}

for (const b of document.querySelectorAll('[data-tab]')) {
  b.addEventListener('click', () => {
    if (location.hash !== `#${b.dataset.tab}`) location.hash = b.dataset.tab;
    else showTab(b.dataset.tab);
  });
}
addEventListener('hashchange', () => showTab(location.hash.slice(1)));

/* ---------------- online / offline ---------------- */

function renderNetwork() {
  const online = navigator.onLine;
  const dot = $('#netDot');
  dot.classList.toggle('offline', !online);
  dot.title = online ? 'Online' : 'Offline';
  dot.setAttribute('aria-label', dot.title);
  $('#offlineBanner').classList.toggle('hidden', online);
}
addEventListener('online', renderNetwork);
addEventListener('offline', renderNetwork);

/* ---------------- household cache (for offline start) ---------------- */

const cacheKey = (uid) => `spendmark.household.${uid}`;

function readCachedHousehold(uid) {
  try {
    const v = JSON.parse(localStorage.getItem(cacheKey(uid)) || 'null');
    return v && typeof v.hid === 'string' ? v : null;
  } catch {
    return null;
  }
}

function clearCachedHousehold(uid) {
  try {
    localStorage.removeItem(cacheKey(uid));
  } catch {
    // Storage unavailable: nothing cached.
  }
}

function writeCachedHousehold(uid, value) {
  try {
    localStorage.setItem(cacheKey(uid), JSON.stringify(value));
  } catch {
    // Storage unavailable (private mode): the app still works online.
  }
}

/* ---------------- Add screen ---------------- */

let addScreen = null; // { focus, unmount } while signed in

function mountAddScreen() {
  let list = null;
  const entry = mountEntry(session, { onCatalog: (c) => list?.setCatalog(c) });
  list = mountExpenses(session, {
    onEdit: (row) => entry.startEdit(row),
    onRows: (rows) => entry.setRows(rows),
    onDeleted: (id) => entry.forget(id),
  });
  return {
    focus: () => entry.focus(),
    unmount: () => { list.unmount(); entry.unmount(); },
  };
}

function unmountAddScreen() {
  addScreen?.unmount();
  addScreen = null;
}

/* ---------------- Dashboard ---------------- */

let dashboard = null; // { setActive, unmount } while signed in

function unmountDashboard() {
  dashboard?.unmount();
  dashboard = null;
}

/* ---------------- Import ---------------- */

let importScreen = null; // { unmount } while signed in

function unmountImport() {
  importScreen?.unmount();
  importScreen = null;
}

/* ---------------- Export ---------------- */

// First snapshot of a listener, then unsubscribe.
function once(listen) {
  return new Promise((resolve, reject) => {
    let unsub = null;
    let done = false;
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      if (unsub) unsub();
      fn(v);
    };
    unsub = listen((rows) => finish(resolve, rows), (err) => finish(reject, err));
    if (done) unsub();
  });
}

function download(filename, mime, text) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

// Always the caller's own expenses ('mine'), even for the admin.
async function exportOwn(kind) {
  const { hid, user } = session;
  const msg = $('#exportMsg');
  const buttons = [$('#exportCsvBtn'), $('#exportJsonBtn')];
  for (const b of buttons) b.disabled = true;
  msg.textContent = '';
  try {
    const [expenses, cats, subs] = await Promise.all([
      once((cb, err) => listenExpenses(hid, 'mine', user.uid, cb, err)),
      once((cb, err) => listenCategories(hid, cb, err)),
      once((cb, err) => listenSubcategories(hid, cb, err)),
    ]);
    if (!expenses.length) {
      msg.textContent = 'You have no expenses to export yet.';
      return;
    }
    const name = `spendmark-expenses-${todayLocal()}`;
    if (kind === 'csv') download(`${name}.csv`, 'text/csv;charset=utf-8', toCsv(expenses, cats, subs));
    else download(`${name}.json`, 'application/json', toJson(expenses));
    msg.textContent = `Exported ${expenses.length} expense${expenses.length === 1 ? '' : 's'}.`;
  } catch (e) {
    msg.textContent = `Could not export (${e?.code || e?.message || 'error'}).`;
  } finally {
    for (const b of buttons) b.disabled = false;
  }
}

$('#exportCsvBtn').addEventListener('click', () => exportOwn('csv'));
$('#exportJsonBtn').addEventListener('click', () => exportOwn('json'));

/* ---------------- signed-in flow ---------------- */

function renderSettings() {
  const { user, hid, role } = session;
  $('#accountInfo').textContent = `Signed in as ${user.displayName || user.email || 'you'}${user.email ? ` (${user.email})` : ''}.`;
  $('#householdInfo').textContent = role === 'admin'
    ? 'You are the admin of this household.'
    : 'You are a member of this household.';
  $('#householdInfo').dataset.hid = hid;
}

let settingsScreen = null; // { unmount } while signed in
let categoriesCard = null; // { unmount } while signed in (Settings > Categories)

function unmountSettings() {
  settingsScreen?.unmount();
  settingsScreen = null;
  categoriesCard?.unmount();
  categoriesCard = null;
}

// The uid whose join card was dismissed with "Not now" in this app run: no nagging until the
// next app start (ruling R26).
let inviteDismissedFor = null;

// Start-up (final review I6). A returning user with a cached household enters it at once, so
// the amount field is usable without waiting for the network, and ensureHousehold runs in the
// background (onBackground). Without a cache (first sign-in on this device, or after "removed")
// the app waits for ensureHousehold as before.
async function enterApp(user) {
  const cached = readCachedHousehold(user.uid);
  if (cached) {
    enterHousehold(user, cached);
    ensureHousehold(user, { create: false }).then(
      (household) => onBackground(user, cached, household),
      (err) => onBackgroundError(user, cached, err),
    );
    return;
  }
  showView('viewLoading');
  let household;
  try {
    household = await ensureHousehold(user);
  } catch (e) {
    if (session.user?.uid !== user.uid) return;
    // No cached household to fall back to (M11: offline wording only when offline).
    $('#setupErrorText').textContent = setupErrorText(e, navigator.onLine);
    showView('viewSetupError');
    return;
  }
  if (session.user?.uid !== user.uid) return; // signed out or switched meanwhile
  route(user, household);
}

// Show what ensureHousehold decided, when nothing is mounted yet.
function route(user, household) {
  if (household.removed) clearCachedHousehold(user.uid); // never reopen the old household offline
  // A removed or brand-new user always sees their invites; a member can dismiss them for this run.
  if (household.pendingInvites?.length
    && (household.removed || household.newUser || inviteDismissedFor !== user.uid)) {
    showJoinCard(user, household);
  } else if (household.removed || household.newUser) {
    showRemoved(user);
  } else {
    enterHousehold(user, household);
  }
}

// The background ensureHousehold result, while the cached household is already showing.
function onBackground(user, cached, household) {
  // Signed out, switched user, or already moved on (joined, started own) meanwhile: ignore.
  if (session.user?.uid !== user.uid || session.hid !== cached.hid) return;
  const action = backgroundAction(cached, household, { dismissed: inviteDismissedFor === user.uid });
  switch (action.kind) {
    case 'join':
      if (household.removed || household.newUser) {
        closeHousehold(user);
        route(user, household);
      } else {
        showJoinCard(user, household, { overApp: true });
      }
      break;
    case 'removed':
      closeHousehold(user);
      route(user, { ...household, removed: true });
      break;
    case 'role':
      enterHousehold(user, household);
      break;
    case 'moved':
      // Joined another household on another device: open that one from the next start.
      writeCachedHousehold(user.uid, { hid: household.hid, role: household.role });
      toast('You are now in another household (joined on another device). Close and reopen Spendmark to switch to it.');
      break;
    default:
      break; // same household: nothing to do
  }
}

function onBackgroundError(user, cached, err) {
  if (session.user?.uid !== user.uid || session.hid !== cached.hid) return;
  const { notify } = backgroundErrorAction(err, navigator.onLine);
  if (notify) toast(`Could not check your household (${err?.code || err?.message || 'error'}). Showing the data on this device.`);
}

// Unmount every household screen and forget the cached household (removed from it).
function closeHousehold(user) {
  clearCachedHousehold(user.uid);
  unmountAddScreen();
  unmountDashboard();
  unmountImport();
  unmountSettings();
  session.hid = null;
  session.role = null;
}

// Mount the app for a household the user is a member of.
function enterHousehold(user, { hid, role }) {
  if (session.user?.uid !== user.uid) return;
  writeCachedHousehold(user.uid, { hid, role });
  // Idempotent (flag on the household doc); a failure here must not block sign-in.
  if (role === 'admin') seedStarterCategories(hid).catch(() => {});
  session.hid = hid;
  session.role = role;
  renderSettings();
  unmountSettings();
  settingsScreen = mountSettings(session);
  categoriesCard = mountCategories(session);
  unmountAddScreen();
  addScreen = mountAddScreen();
  unmountDashboard();
  dashboard = mountDashboard(session);
  unmountImport();
  importScreen = mountImport(session);
  showView('viewApp');
  showTab(location.hash.slice(1)); // after showView, so the amount field can take focus
}

const doSignOut = () => signOut().catch(() => {});

// overApp: the cached household is already mounted (background check found an invite). The
// card is shown over it and "Not now" goes back to it as it was, keeping anything typed.
function showJoinCard(user, household, { overApp = false } = {}) {
  const { pendingInvites, removed, newUser } = household;
  const current = Boolean(household.hid);
  renderJoinCard($('#joinRoot'), {
    invites: pendingInvites,
    removed: Boolean(removed),
    newUser: Boolean(newUser),
    role: household.role,
    loadFootprint: current ? () => householdFootprint(household.hid, user.uid) : null,
  }, {
    onJoin: async (invite) => enterHousehold(user, await joinInvitedHousehold(user, invite)),
    onNotNow: () => {
      inviteDismissedFor = user.uid;
      if (removed) showRemoved(user);
      else if (overApp && session.hid === household.hid) {
        showView('viewApp');
        showTab(location.hash.slice(1));
      } else enterHousehold(user, household);
    },
    onStartOwn: async () => enterHousehold(user, await startOwnHousehold(user)),
    onSignOut: doSignOut,
  });
  showView('viewJoin');
}

function showRemoved(user) {
  renderRemoved($('#joinRoot'), {
    onStartOwn: async () => enterHousehold(user, await startOwnHousehold(user)),
    onRetry: () => enterApp(user),
    onSignOut: doSignOut,
  });
  showView('viewJoin');
}

// Fields left undefined keep what they show, so a redirect sign-in error is not wiped by
// the onUser(null) that may arrive after it.
function showSignIn({ note, error } = {}) {
  if (note !== undefined) {
    $('#signInNote').innerHTML = note; // static markup from this file only
    $('#signInNote').classList.toggle('hidden', !note);
  }
  if (error !== undefined) {
    $('#signInError').textContent = error;
    $('#signInError').classList.toggle('hidden', !error);
  }
  showView('viewSignIn');
}

function signInErrorText(e) {
  if (e?.code === 'auth/unauthorized-domain') {
    return `Sign-in failed: this site (${location.hostname}) is not in the Firebase project's Authorized domains.`;
  }
  return `Sign-in failed${e?.code ? `: ${e.code}` : ''}. ${navigator.onLine ? 'Please try again.' : 'You are offline.'}`;
}

/* ---------------- start ---------------- */

function start() {
  $('#version').textContent = VERSION;
  renderNetwork();
  $('#emulatorBanner').classList.toggle('hidden', !emulator);
  const config = emulator ? emulator.config : firebaseConfig;

  if (!isConfigured(config)) {
    $('#signInBtn').disabled = true;
    showSignIn({
      note: 'Firebase isn\'t set up yet. Replace the placeholder values in <code>firebase-config.js</code> with your project\'s web config (see README.md).',
    });
    return;
  }

  const app = initFirebase(config, { emulatorUrl: emulator?.authUrl });
  const db = fs.initializeFirestore(app, {
    localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }),
  });
  if (emulator) fs.connectFirestoreEmulator(db, emulator.firestoreHost, emulator.firestorePort);
  initDb(fs, db);

  redirectResult().catch((e) => showSignIn({ error: signInErrorText(e) }));

  $('#signInBtn').addEventListener('click', async () => {
    $('#signInBtn').disabled = true;
    showSignIn({ error: '' });
    try {
      await signIn(); // onUser takes it from here
    } catch (e) {
      if (e?.code !== 'auth/popup-closed-by-user') showSignIn({ error: signInErrorText(e) });
    } finally {
      $('#signInBtn').disabled = false;
    }
  });

  $('#signOutBtn').addEventListener('click', doSignOut);
  $('#setupSignOutBtn').addEventListener('click', doSignOut);
  $('#retryBtn').addEventListener('click', () => session.user && enterApp(session.user));

  onUser((user) => {
    unmountAddScreen();
    unmountDashboard();
    unmountImport();
    unmountSettings();
    session.user = user;
    session.hid = null;
    session.role = null;
    if (user) enterApp(user);
    else showSignIn();
  });
}

start();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
