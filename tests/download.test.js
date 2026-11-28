// Export download (M5): the Blob URL is revoked late enough for Android to start the download.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { download } from '../src/download.js';

test('download clicks a Blob link and revokes its URL only after several seconds', () => {
  const calls = [];
  const a = { click: () => calls.push('click'), remove: () => calls.push('remove') };
  let timer = null;
  const env = {
    Blob,
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL: (u) => calls.push(`revoke ${u}`) },
    document: { createElement: () => a, body: { append: () => calls.push('append') } },
    setTimeout: (fn, ms) => { timer = { fn, ms }; },
  };
  download('e.csv', 'text/csv', 'a,b', env);
  assert.equal(a.download, 'e.csv');
  assert.equal(a.href, 'blob:x');
  assert.deepEqual(calls, ['append', 'click', 'remove']);
  assert.ok(timer.ms >= 5000, `revoked after ${timer.ms} ms`);
  timer.fn();
  assert.deepEqual(calls.at(-1), 'revoke blob:x');
});
