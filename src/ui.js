// Small shared UI helpers: HTML escaping and the toast (with an optional action, like
// Shelfmark's "Undo").

export const $ = (sel) => document.querySelector(sel);

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

// Category colours come from household data, so only plain hex colours reach a style attribute.
export const safeColor = (c) => (/^#[0-9a-f]{3,8}$/i.test(c || '') ? c : 'var(--muted)');

let toastTimer;
/** @param {string} msg @param {{label: string, fn: () => void}} [action] */
export function toast(msg, action) {
  const t = $('#toast');
  t.replaceChildren();
  const span = document.createElement('span');
  span.textContent = msg;
  t.appendChild(span);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = action.label;
    b.addEventListener('click', () => { t.classList.remove('show'); action.fn(); }, { once: true });
    t.appendChild(b);
  }
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), action ? 6000 : 2600);
}

// Firestore write promises settle only when the server confirms, so the UI never awaits them
// (offline they would hang): it fires the write and reports a rejection here.
export const reportError = (what) => (err) => toast(`${what} (${err?.code || err?.message || 'error'})`);
