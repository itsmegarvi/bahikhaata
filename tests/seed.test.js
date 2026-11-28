import { test } from 'node:test';
import assert from 'node:assert/strict';
import { starterCategories } from '../src/seed.js';

const byName = (name) => starterCategories().find((c) => c.category.name === name);

test('Food has Zomato, Swiggy and Zepto', () => {
  const food = byName('Food');
  assert.ok(food);
  for (const s of ['Zomato', 'Swiggy', 'Zepto']) assert.ok(food.subs.includes(s), s);
});

test('Grocery exists and Bike has Servicing', () => {
  assert.ok(byName('Grocery'));
  assert.ok(byName('Bike').subs.includes('Servicing'));
});

test('there is a transfer and an income category', () => {
  const kinds = starterCategories().map((c) => c.category.kind);
  assert.ok(kinds.includes('transfer'));
  assert.ok(kinds.includes('income'));
});

test('every category is well formed and unarchived', () => {
  for (const { category, subs } of starterCategories()) {
    assert.equal(typeof category.name, 'string');
    assert.ok(['expense', 'income', 'transfer'].includes(category.kind));
    assert.equal(category.archived, false);
    assert.ok(Array.isArray(subs));
  }
});

test('names and sub names are unique', () => {
  const all = starterCategories();
  assert.equal(new Set(all.map((c) => c.category.name)).size, all.length);
  for (const { category, subs } of all) {
    assert.equal(new Set(subs).size, subs.length, category.name);
  }
});

test('returns fresh objects on each call', () => {
  const a = starterCategories();
  a[0].subs.push('X');
  assert.ok(!starterCategories()[0].subs.includes('X'));
});
