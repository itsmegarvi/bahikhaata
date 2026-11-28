// Settings tab, family part: the member's default visibility (everyone), the Family card
// (admin only: invite, pending invites, members) and the privacy copy for the user's role.
// The Family card is built here only for the admin, so for a member its controls are not in
// the DOM at all. Names and emails are user-controlled: they reach the DOM through esc().
import {
  inviteMember, listInvites, listenMember, listMembers, removeMember, revokeInvite, setDefaultVisibility,
} from '../db.js';
import { checkInvite } from '../family.js';
import { $, esc, reportError, toast } from '../ui.js';

export const ADMIN_NOTICE = 'Everyone you invite can add their own expenses. Their expenses are private by default; '
  + 'they can share individual expenses with the household. As the household admin you can see all expenses, '
  + 'including private ones, but you cannot edit or delete theirs. Tell family members this before they join.';

const removeText = (name) => `Remove ${name} from the household?\n\n`
  + `${name} loses access to this household straight away. Their past expenses stay in the household `
  + 'and remain visible to you. To come back they need a new invite from you: the next time they open '
  + 'Bahikhaata they are offered to join it, or to start their own household.';

/**
 * @param {{hid: string, role: string|null, user: {uid: string, email?: string|null}}} session
 * @returns {{unmount: () => void}}
 */
export function mountSettings(session) {
  const { hid } = session;
  const uid = session.user.uid;
  const isAdmin = session.role === 'admin';
  const root = $('#settingsFamily');
  const unsubs = [];

  /* ---------- privacy copy for this role ---------- */

  // Static markup from this file only (no user data).
  $('#privacyText').innerHTML = isAdmin
    ? 'New expenses are private by default. <strong>As the household admin you can see all expenses</strong>, '
      + 'including members\' private ones, but you cannot edit or delete theirs. Members see this in their Settings: '
      + '"The household admin can see all expenses."'
    : 'New expenses are private by default. <strong>The household admin can see all expenses.</strong> '
      + 'That includes private ones, but the admin cannot edit or delete yours.';

  /* ---------- default visibility (everyone) ---------- */

  root.innerHTML = `
    <div class="card">
      <h3>Default visibility for new expenses</h3>
      <div id="defVis" class="seg" role="group" aria-label="Default visibility for new expenses">
        <button type="button" data-vis="private" aria-pressed="true">Private</button>
        <button type="button" data-vis="shared" aria-pressed="false">Shared</button>
      </div>
      <p class="muted tiny">Shared expenses show in the household's shared view. You can still change each expense.</p>
    </div>
    ${isAdmin ? `
    <div id="familyCard" class="card">
      <h3>Family</h3>
      <p class="banner">${esc(ADMIN_NOTICE)}</p>
      <form id="inviteForm" class="invite-form" novalidate>
        <label for="inviteEmail">Google account email to invite</label>
        <div class="row gap">
          <input id="inviteEmail" type="email" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="name@gmail.com" required>
          <button class="btn primary" type="submit">Invite</button>
        </div>
        <p id="inviteMsg" class="note" role="status" aria-live="polite"></p>
      </form>
      <h4>Pending invites</h4>
      <ul id="inviteList" class="people"></ul>
      <h4>Members</h4>
      <ul id="memberList" class="people"></ul>
      <p class="muted tiny">Invites are single-use. The invited person signs in with that Google account and is asked whether to join; the invite shows your email so they know it is from you.</p>
    </div>` : ''}`;

  const defVis = $('#defVis');
  const showVis = (v) => {
    for (const b of defVis.querySelectorAll('[data-vis]')) b.setAttribute('aria-pressed', String(b.dataset.vis === v));
  };
  const onVisClick = (ev) => {
    const b = ev.target.closest('[data-vis]');
    if (!b || b.getAttribute('aria-pressed') === 'true') return;
    showVis(b.dataset.vis); // optimistic; the listener below confirms
    setDefaultVisibility(hid, uid, b.dataset.vis).catch(reportError('Could not save the setting'));
  };
  defVis.addEventListener('click', onVisClick);

  let wasMember = false;
  unsubs.push(listenMember(hid, uid, (m) => {
    if (m) {
      wasMember = true;
      showVis(m.defaultVisibility === 'shared' ? 'shared' : 'private');
    } else if (wasMember) {
      toast('The admin removed you from this household. Close and reopen Bahikhaata to join again with a new invite or start your own household.');
    }
  }, () => {}));

  /* ---------- family (admin only) ---------- */

  if (isAdmin) {
    let pending = [];
    const form = $('#inviteForm');
    const input = $('#inviteEmail');
    const msg = $('#inviteMsg');
    const say = (text, isError) => { msg.textContent = text; msg.classList.toggle('error', Boolean(isError)); };

    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const check = checkInvite(input.value, { ownEmail: session.user.email, pending });
      if (!check.ok) { say(check.error, !check.already); return; }
      const btn = form.querySelector('button');
      btn.disabled = true;
      say('Sending the invite…');
      try {
        const r = await inviteMember(hid, check.email, session.user.email);
        say(r.status === 'already-invited'
          ? `${r.email} is already invited.`
          : `Invited ${r.email}. Ask them to sign in to Bahikhaata with that Google account.`);
        input.value = '';
      } catch (e) {
        say(`Could not send the invite (${e?.code || e?.message || 'error'}). Inviting needs a connection.`, true);
      } finally {
        btn.disabled = false;
      }
    });

    const inviteList = $('#inviteList');
    unsubs.push(listInvites(hid, (rows) => {
      pending = rows.map((r) => r.email);
      inviteList.innerHTML = rows.length
        ? rows.map((r) => `<li><span class="grow">${esc(r.email)}</span>
            <button type="button" class="link danger" data-revoke="${esc(r.email)}">Revoke</button></li>`).join('')
        : '<li class="muted">No pending invites.</li>';
    }, reportError('Could not load invites')));
    inviteList.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-revoke]');
      if (!b) return;
      revokeInvite(hid, b.dataset.revoke)
        .then(() => toast(`Invite for ${b.dataset.revoke} revoked.`))
        .catch(reportError('Could not revoke the invite'));
    });

    const memberList = $('#memberList');
    let members = new Map();
    unsubs.push(listMembers(hid, (rows) => {
      members = new Map(rows.map((r) => [r.uid, r]));
      const sorted = [...rows].sort((a, b) => (a.role === 'admin' ? -1 : b.role === 'admin' ? 1 : 0)
        || String(a.displayName).localeCompare(String(b.displayName)));
      memberList.innerHTML = sorted.map((m) => `<li><span class="grow">${esc(m.displayName || 'Unnamed')}
          ${m.uid === uid ? ' <span class="muted">(you)</span>' : ''}</span>
          <span class="badge">${m.role === 'admin' ? 'Admin' : 'Member'}</span>
          ${m.uid === uid ? '' : `<button type="button" class="link danger" data-remove="${esc(m.uid)}">Remove</button>`}</li>`).join('');
    }, reportError('Could not load members')));
    memberList.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-remove]');
      const m = b && members.get(b.dataset.remove);
      if (!m || m.uid === uid) return;
      // confirm() shows plain text, so the name needs no escaping here.
      if (!confirm(removeText(m.displayName || 'This member'))) return;
      removeMember(hid, m.uid)
        .then(() => toast(`${m.displayName || 'Member'} removed.`))
        .catch(reportError('Could not remove the member'));
    });
  }

  return {
    unmount() {
      for (const u of unsubs) u();
      defVis.removeEventListener('click', onVisClick);
      root.replaceChildren(); // never leave this household's members or invites for the next user
      $('#privacyText').textContent = '';
    },
  };
}
