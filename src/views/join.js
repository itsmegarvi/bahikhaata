// The screens shown before entering the app when ensureHousehold does not simply return a
// household (rulings R26, R27): the join card (invites, for a brand-new user too) and the
// "removed" screen (the admin removed this user and there is no invite). Nothing switches or
// joins households without the user tapping Join. Emails reach the DOM through esc().
import { inviteOfferText, joinWarning } from '../family.js';
import { esc } from '../ui.js';

export const MEMBER_NOTICE = 'In a household, your expenses are private by default; you can share individual '
  + 'expenses with the household. The household admin can see all expenses, including private ones, '
  + 'but cannot edit or delete yours.';

const errText = (e) => (e?.code === 'invite-gone'
  ? e.message
  : `Something went wrong (${e?.code || e?.message || 'error'}). ${navigator.onLine ? 'Please try again.' : 'You are offline.'}`);

/**
 * The join card: every pending invite, each with the inviting admin's email (ruling R27), and a
 * Join button per invite. Joining one invite consumes only that one.
 * @param {HTMLElement} root
 * @param {{invites: {hid: string, email: string, invitedByEmail: string|null}[], removed: boolean,
 *   newUser: boolean, role?: string|null,
 *   loadFootprint: (() => Promise<{ownExpenses: number|null, otherMembers: number|null}>) | null}} opts
 *   loadFootprint is null when there is no current household (removed, brand-new): no warning then.
 *   newUser: a brand-new user gets "Start my own household instead" in place of "Not now".
 * @param {{onJoin: (invite: object) => Promise<void>, onNotNow: () => void,
 *   onStartOwn?: () => Promise<void>, onSignOut: () => void}} handlers
 */
export function renderJoinCard(root, { invites, removed, newUser, role = null, loadFootprint },
  { onJoin, onNotNow, onStartOwn, onSignOut }) {
  const many = invites.length > 1;
  root.innerHTML = `
    <h1 id="joinTitle">${many ? `You have ${invites.length} invites to join a household` : "You've been invited to join a household"}</h1>
    ${removed ? '<p class="muted">You were removed from your previous household.</p>' : ''}
    <p>Only join a household if you know the person who invited you.</p>
    <ul class="people join-offers">
      ${invites.map((inv, i) => `<li><span class="grow">${esc(inviteOfferText(inv))}</span>
        <button class="btn primary" type="button" data-join="${i}" ${loadFootprint ? 'disabled' : ''}>Join</button></li>`).join('')}
    </ul>
    <p class="banner">${esc(MEMBER_NOTICE)}</p>
    <p id="joinWarn" class="banner warn hidden" role="alert"></p>
    <div id="joinStep2" class="join-actions hidden">
      <p><strong>Join anyway?</strong> This cannot be undone from the app.</p>
      <button id="joinConfirmBtn" class="btn primary" type="button">Yes, join this household</button>
      <button id="joinBackBtn" class="btn" type="button">Go back</button>
    </div>
    <div id="joinStep1" class="join-actions">
      ${newUser
    ? '<button id="startOwnBtn" class="btn" type="button">Start my own household instead</button>'
    : '<button id="notNowBtn" class="btn" type="button">Not now</button>'}
    </div>
    <p id="joinError" class="error hidden" role="alert"></p>
    <button id="joinSignOut" class="link" type="button">Sign out</button>`;

  const $ = (sel) => root.querySelector(sel);
  let warning = null;
  let chosen = null; // the invite whose Join was tapped
  let footprintReady = !loadFootprint;
  const showError = (text) => { $('#joinError').textContent = text; $('#joinError').classList.toggle('hidden', !text); };
  const busy = (on) => {
    for (const b of root.querySelectorAll('button')) b.disabled = on || (!footprintReady && b.hasAttribute('data-join'));
  };

  async function run(action) {
    showError('');
    busy(true);
    try {
      await action();
    } catch (e) {
      showError(errText(e));
      busy(false);
    }
  }

  if (loadFootprint) {
    loadFootprint()
      .catch(() => ({ ownExpenses: null, otherMembers: null }))
      .then((fp) => {
        warning = joinWarning({ ...fp, role });
        $('#joinWarn').textContent = warning || '';
        $('#joinWarn').classList.toggle('hidden', !warning);
        footprintReady = true;
        for (const b of root.querySelectorAll('[data-join]')) b.disabled = false;
      });
  }

  root.querySelector('.join-offers').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-join]');
    if (!b || b.disabled) return;
    chosen = invites[Number(b.dataset.join)];
    if (!warning) { run(() => onJoin(chosen)); return; }
    $('#joinStep2').classList.remove('hidden');
    $('#joinConfirmBtn').focus();
  });
  $('#joinConfirmBtn').addEventListener('click', () => chosen && run(() => onJoin(chosen)));
  $('#joinBackBtn').addEventListener('click', () => {
    chosen = null;
    $('#joinStep2').classList.add('hidden');
  });
  if (newUser) $('#startOwnBtn').addEventListener('click', () => run(onStartOwn));
  else $('#notNowBtn').addEventListener('click', onNotNow);
  $('#joinSignOut').addEventListener('click', onSignOut);
}

/**
 * @param {HTMLElement} root
 * @param {{onStartOwn: () => Promise<void>, onRetry: () => void, onSignOut: () => void}} handlers
 */
export function renderRemoved(root, { onStartOwn, onRetry, onSignOut }) {
  root.innerHTML = `
    <h1 id="joinTitle">You were removed from a household</h1>
    <p>Ask the admin for a new invite. If you just want to use Bahikhaata alone, start your own household.</p>
    <div class="join-actions">
      <button id="startOwnBtn" class="btn primary" type="button">Start my own household</button>
      <button id="retryInviteBtn" class="btn" type="button">Try again</button>
    </div>
    <p id="joinError" class="error hidden" role="alert"></p>
    <button id="joinSignOut" class="link" type="button">Sign out</button>`;
  const $ = (sel) => root.querySelector(sel);
  $('#startOwnBtn').addEventListener('click', async () => {
    for (const b of root.querySelectorAll('button')) b.disabled = true;
    try {
      await onStartOwn();
    } catch (e) {
      $('#joinError').textContent = errText(e);
      $('#joinError').classList.remove('hidden');
      for (const b of root.querySelectorAll('button')) b.disabled = false;
    }
  });
  $('#retryInviteBtn').addEventListener('click', onRetry);
  $('#joinSignOut').addEventListener('click', onSignOut);
}
