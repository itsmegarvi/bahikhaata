// Start-up decisions (final review I6), pure so they are tested with node --test.
// A returning user with a cached household enters it at once and ensureHousehold runs in the
// background; these functions decide what to do with that background result. They never switch
// households silently, never show "removed" on a cache-only read (ensureHousehold throws
// 'unavailable' then, which means "stay"), and never create a household.

/**
 * What to do when ensureHousehold resolves after the app already entered `cached`.
 * @param {{hid: string, role: string}} cached the household the app is showing
 * @param {object} household ensureHousehold's result
 * @param {{dismissed?: boolean}} [opts] dismissed: the join card was already dismissed this run
 * @returns {{kind: 'none'} | {kind: 'join'} | {kind: 'removed'} | {kind: 'role'} | {kind: 'moved'}}
 *   none:    same household, nothing to show (no-op);
 *   join:    show the join card over the app (Not now returns to the app as it was, so anything
 *            typed in the Add form is kept); for a removed user the household is closed first;
 *   removed: close the household and show the "removed" screen;
 *   role:    same household, the role changed: remount for the new role;
 *   moved:   the server says the user is now in another household (they joined on another
 *            device): never switch silently; remember it for the next start and tell the user.
 */
export function backgroundAction(cached, household, { dismissed = false } = {}) {
  if (!household || typeof household !== 'object') return { kind: 'none' };
  const invites = Array.isArray(household.pendingInvites) && household.pendingInvites.length > 0;
  if (household.removed || household.newUser) return { kind: invites ? 'join' : 'removed' };
  if (household.hid !== cached.hid) return { kind: 'moved' };
  if (invites && !dismissed) return { kind: 'join' };
  if (household.role !== cached.role) return { kind: 'role' };
  return { kind: 'none' };
}

/**
 * What to do when the background ensureHousehold fails. The app stays in the cached household
 * either way; offline ('unavailable') is expected and silent, any other error is reported so a
 * real problem (e.g. permission-denied, a missing index) is not hidden.
 * @returns {{kind: 'stay', notify: boolean}}
 */
export function backgroundErrorAction(err, online = true) {
  const offline = err?.code === 'unavailable' || !online;
  return { kind: 'stay', notify: !offline };
}

/**
 * The text for a failed first-time setup (no cached household to fall back to). Offline and an
 * unreachable server ('unavailable') get connection wording; any other error shows its code
 * (final review M11).
 */
export function setupErrorText(err, online = true) {
  if (!online) return 'You are offline. Connect to the internet once to finish setting up.';
  if (err?.code === 'unavailable') return 'Could not reach the server to finish setting up. Check your connection and try again.';
  return `Something went wrong while setting up your household (${err?.code || err?.message || 'error'}).`;
}
