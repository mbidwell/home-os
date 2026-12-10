// Run: node --test tests/totes.test.mjs   (sample text is made up)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextNum, mergeContents, contentLines, findTotes, parseToteHash, askPrompt } from '../js/totes.js';

const T = [
  { id: 'a', num: 7, place: 'Garage shelf', contents: 'Christmas lights\nTree skirt', notes: null, deleted_at: null },
  { id: 'b', num: 2, place: 'Christmas closet', contents: 'Winter hats', notes: null, deleted_at: null },
  { id: 'c', num: 3, place: 'Attic', contents: 'Camping stove', notes: 'old garage overflow', deleted_at: null },
  { id: 'd', num: 5, place: 'Garage', contents: null, notes: null, deleted_at: null },
  { id: 'e', num: 9, place: 'Garage', contents: 'Christmas lights', notes: null, deleted_at: '2026-01-01' },
];

test('nextNum takes the lowest unused number', () => {
  assert.equal(nextNum([{ num: 1 }, { num: 3 }]), 2);
  assert.equal(nextNum([]), 1);
  assert.equal(nextNum([{ num: 1 }, { num: 2 }]), 3);
});

test('mergeContents drops repeats and punctuation, keeping existing first', () => {
  assert.equal(mergeContents('Lights\nTree skirt', ['lights.', 'Stockings', 'Tree skirt,']), 'Lights\nTree skirt\nStockings');
  assert.equal(mergeContents(null, ['A', 'a']), 'A');
});

test('contentLines gives trimmed non-empty lines', () => {
  assert.deepEqual(contentLines('  Lights \n\n Tree skirt\n'), ['Lights', 'Tree skirt']);
  assert.deepEqual(contentLines(null), []);
});

test('findTotes handles extra spaces and capitals', () => {
  const r = findTotes(T, '  christmas LIGHTS ');
  assert.equal(r[0].tote.num, 7);
  assert.deepEqual(r[0].hits, ['Christmas lights']);
  assert.equal(r[0].where, 'contents');
});

test('findTotes matches on place and skips deleted totes', () => {
  const r = findTotes(T, 'garage');
  assert.deepEqual(r.map((x) => [x.tote.num, x.where]), [[5, 'place'], [7, 'place'], [3, 'notes']]);
});

test('contents matches rank above place matches', () => {
  const r = findTotes(T, 'christmas');
  assert.deepEqual(r.map((x) => [x.tote.num, x.where]), [[7, 'contents'], [2, 'place']]);
});

test('a number or "tote N" finds that tote', () => {
  for (const q of ['tote 7', '7', 'Tote 7']) {
    const r = findTotes(T, q);
    assert.equal(r.length, 1);
    assert.equal(r[0].tote.num, 7);
    assert.equal(r[0].where, 'place');
  }
  assert.deepEqual(findTotes(T, '99'), []);
});

test('empty query finds nothing', () => {
  assert.deepEqual(findTotes(T, ''), []);
  assert.deepEqual(findTotes(T, '   '), []);
});

test('parseToteHash reads 1-999 only', () => {
  assert.equal(parseToteHash('#/tote/7'), 7);
  assert.equal(parseToteHash('#/tote/07'), 7);
  assert.equal(parseToteHash('#/tote/0'), null);
  assert.equal(parseToteHash('#/tote/1000'), null);
  assert.equal(parseToteHash('#/tote/abc'), null);
  assert.equal(parseToteHash('#/storage'), null);
});

test('askPrompt lists live totes in order, kitchen by place, and the question', () => {
  const s = askPrompt({
    totes: [{ num: 3, place: 'Attic', contents: 'Tree skirt' }, { num: 1, place: 'Garage, top shelf', contents: 'Christmas lights\nWreath' }, { num: 2, contents: null, deleted_at: 'x' }],
    pantry: [{ name: 'Peas', location: 'freezer', status: 'low' }, { name: 'Rice', location: 'pantry', status: 'have' }],
    question: '  where are the lights? ',
  });
  assert.ok(s.indexOf('Tote 1 — Garage, top shelf: Christmas lights, Wreath') < s.indexOf('Tote 3 — Attic: Tree skirt'));
  assert.ok(!s.includes('Tote 2'));
  assert.ok(s.includes('Freezer: Peas (low)'));
  assert.ok(s.includes('Pantry: Rice'));
  assert.ok(s.endsWith('QUESTION: where are the lights?'));
  assert.ok(askPrompt({}).includes('(none yet)'));
});
