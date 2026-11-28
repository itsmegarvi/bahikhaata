// Settings "Categories" card helpers (final review I5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catalogTree, checkName } from '../src/categories.js';

test('catalogTree: active categories first by name, archived after; subcategories nested the same way', () => {
  const cats = [
    { id: 'c3', name: 'Old', archived: true },
    { id: 'c2', name: 'Grocery' },
    { id: 'c1', name: 'Food', archived: false },
  ];
  const subs = [
    { id: 's1', categoryId: 'c1', name: 'Zomato' },
    { id: 's2', categoryId: 'c1', name: 'Cafe', archived: true },
    { id: 's3', categoryId: 'c1', name: 'Swiggy' },
    { id: 's4', categoryId: 'c2', name: 'Milk' },
  ];
  const t = catalogTree(cats, subs);
  assert.deepEqual(t.map((c) => c.id), ['c1', 'c2', 'c3']);
  assert.deepEqual(t[0].subs.map((s) => s.id), ['s3', 's1', 's2']);
  assert.deepEqual(t[1].subs.map((s) => s.id), ['s4']);
  assert.deepEqual(t[2].subs, []);
  assert.deepEqual(catalogTree(null, null), []);
});

test('checkName: trims; rejects empty, too long and a duplicate (any case), but not the item itself', () => {
  const sib = [{ id: 'a', name: 'Food' }, { id: 'b', name: 'Grocery' }];
  assert.deepEqual(checkName('  Pets ', sib), { ok: true, name: 'Pets' });
  assert.deepEqual(checkName('   ', sib), { ok: false, error: 'Enter a name.' });
  assert.equal(checkName('x'.repeat(41), sib).ok, false);
  assert.deepEqual(checkName('food', sib), { ok: false, error: 'There is already a category called Food.' });
  assert.deepEqual(checkName('FOOD', sib, { selfId: 'a' }), { ok: true, name: 'FOOD' });
  assert.deepEqual(checkName('zepto', [{ id: 's', name: 'Zepto' }], { what: 'subcategory' }),
    { ok: false, error: 'There is already a subcategory called Zepto.' });
});
