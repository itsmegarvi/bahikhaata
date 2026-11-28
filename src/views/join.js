// The screens shown before entering the app when ensureHousehold does not simply return a
// household (ruling R26): the join card (an invite to another household) and the "removed"
// screen (the admin removed this user and there is no invite). Nothing switches households
// without the user tapping Join. Emails reach the DOM through esc().
import { joinWarning } from '../family.js';
import { esc } from '../ui.js';

export const MEMBER_NOTICE = 'In a household, your expenses are private by default; you can share individual '
  + 'expenses with the household. The household admin can see all expenses, including private ones, '
  + 'but cannot edit or delete yours.';

const errText = (e) => (e?.code === 'invite-gone'
  ? e.message
  : `Something went wrong (${e?.code || e?.message || 'error'}). ${navigator.onLine ? 'Please try again.' : 'You are offline.'}`);

/**
 * @param {HTMLElement} root
 * @param {{email: string, removed: boolean,
 *   loadFootprint: (() => Promise<{ownExpenses: number|null, otherMembers: number|null}>) | null}} opts
 *   loadFootprint is null when there is no current household (removed): no warning then.
 * @param {{onJoin: () => Promise<void>, onNotNow: () => void, onSignOut: () => void}} handlers
 */
export function renderJoinCard(root, { email, removed, loadFootprint }, { onJoin, onNotNow, onSignOut }) {
  root.innerHTML = `
    <h1 id="joinTitle">You've been invited to join a household</h1>
    <p>The invite is for <strong>${esc(email)}</strong>.</p>
    ${removed ? '<p class="muted">You were removed from your previous household.</p>' : ''}
    <p class="banner">${esc(MEMBER_NOTICE)}</p>
    <p id="joinWarn" class="banner warn hidden" role="alert"></p>
    <div id="joinStep1" class="join-actions">
      <button id="joinBtn" class="btn primary" type="button" ${loadFootprint ? 'disabled' : ''}>Join</button>
      <button id="notNowBtn" class="btn" type="button">Not now</button>
    </div>
    <div id="joinStep2" class="join-actions hidden">
      <p><strong>Join anyway?</strong> This cannot be undone from the app.</p>
      <button id="joinConfirmBtn" class="btn primary" type="button">Yes, join this household</button>
      <button id="joinBackBtn" class="btn" type="button">Go back</button>
    </div>
    <p id="joinError" class="error hidden" role="alert"></p>
    <button id="joinSignOut" class="link" type="button">Sign out</button>`;

  const $ = (sel) => root.querySelector(sel);
  let warning = null;
  const showError = (text) => { $('#joinError').textContent = text; $('#joinError').classList.toggle('hidden', !text); };
  const busy = (on) => { for (const b of root.querySelectorAll('button')) b.disabled = on; };

  async function join() {
    showError('');
    busy(true);
    try {
      await onJoin();
    } catch (e) {
      showError(errText(e));
      busy(false);
    }
  }

  if (loadFootprint) {
    loadFootprint()
      .catch(() => ({ ownExpenses: null, otherMembers: null }))
      .then((fp) => {
        warning = joinWarning(fp);
        $('#joinWarn').textContent = warning || '';
        $('#joinWarn').classList.toggle('hidden', !warning);
        $('#joinBtn').disabled = false;
      });
  }

  $('#joinBtn').addEventListener('click', () => {
    if (!warning) { join(); return; }
    $('#joinStep1').classList.add('hidden');
    $('#joinStep2').classList.remove('hidden');
    $('#joinConfirmBtn').focus();
  });
  $('#joinConfirmBtn').addEventListener('click', join);
  $('#joinBackBtn').addEventListener('click', () => {
    $('#joinStep2').classList.add('hidden');
    $('#joinStep1').classList.remove('hidden');
  });
  $('#notNowBtn').addEventListener('click', onNotNow);
  $('#joinSignOut').addEventListener('click', onSignOut);
}

/**
 * @param {HTMLElement} root
 * @param {{onStartOwn: () => Promise<void>, onRetry: () => void, onSignOut: () => void}} handlers
 */
export function renderRemoved(root, { onStartOwn, onRetry, onSignOut }) {
  root.innerHTML = `
    <h1 id="joinTitle">You were removed from a household</h1>
    <p>Ask the admin for a new invite. If you just want to use Spendmark alone, start your own household.</p>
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
