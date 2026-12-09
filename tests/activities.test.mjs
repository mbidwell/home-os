// Run: node --test tests/activities.test.mjs   (sample activities are made up)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { materialsOf, materialsNeeded } from '../js/activities.js';

test('materials: one per line or comma, bullets dropped', () => {
  assert.deepEqual(materialsOf('- flour\n• salt, water\n\npaint, ribbon,'), ['Flour', 'Salt', 'Water', 'Paint', 'Ribbon']);
  assert.deepEqual(materialsOf(null), []);
});

test('running list: next two weeks only, not done, combined across activities', () => {
  const today = '2026-12-08';
  const acts = [
    { id: 'a', title: 'Salt dough ornaments', on_date: '2026-12-10', materials: 'Flour\nSalt\nRibbon' },
    { id: 'b', title: 'Paper snowflakes', on_date: '2026-12-09', materials: 'Paper, scissors, ribbon' },
    { id: 'c', title: 'Painting', on_date: '2026-12-30', materials: 'Paint' },        // too far out
    { id: 'd', title: 'Bird feeder', on_date: '2026-12-11', materials: 'Pinecones', done_at: '2026-12-08T10:00:00Z' }, // done
    { id: 'e', title: 'Fort', on_date: null, materials: 'Blankets' },                 // idea, no day
    { id: 'f', title: 'Cookies', on_date: '2026-12-07', materials: 'Sprinkles' }      // already passed
  ];
  const got = materialsNeeded(acts, today, 14);
  assert.deepEqual(got.map((m) => m.name), ['Paper', 'Scissors', 'Ribbon', 'Flour', 'Salt']);
  assert.deepEqual(got.find((m) => m.name === 'Ribbon').for, ['Paper snowflakes', 'Salt dough ornaments']);
});

test('amounts in front do not make duplicates', () => {
  const acts = [
    { title: 'A', on_date: '2026-12-09', materials: '2 cups flour' },
    { title: 'B', on_date: '2026-12-10', materials: 'Flour' }
  ];
  assert.deepEqual(materialsNeeded(acts, '2026-12-08', 14).map((m) => m.name), ['2 cups flour']);
});
