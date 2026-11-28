// Run: node --test tests/fit.test.mjs   (sample data is made up)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guessSize, sizeOf, slackFor, betterDay } from '../js/fit.js';

test('size guesses from the name, and a set size wins', () => {
  assert.equal(guessSize('Clean the bathrooms'), 'big');
  assert.equal(guessSize('Mow the lawn'), 'big');
  assert.equal(guessSize('Wash the bedding'), 'big');
  assert.equal(guessSize('Water the plants'), 'quick');
  assert.equal(guessSize('Take out recycling'), 'quick');
  assert.equal(guessSize('Change the air filter'), 'quick');
  assert.equal(sizeOf({ title: 'Water the plants', effort: 'big' }), 'big');
});

test('slack grows with how often a chore repeats', () => {
  assert.equal(slackFor({ every: 1, unit: 'week' }), 2);
  assert.equal(slackFor({ every: 1, unit: 'month' }), 7);
  assert.equal(slackFor({ every: 3, unit: 'month' }), 14);
});

const week = { '2026-12-01': 'busy', '2026-12-02': 'light', '2026-12-03': 'busy', '2026-12-04': 'free', '2026-12-05': 'free', '2026-11-30': 'busy', '2026-12-06': 'busy' };
const loadOf = (d) => week[d] || 'unknown';

test('busy due date moves to the nearest free day', () => {
  assert.equal(betterDay('2026-12-03', '2026-11-30', 2, loadOf), '2026-12-04');
});
test('a free day beats a closer light day', () => {
  assert.equal(betterDay('2026-12-01', '2026-11-30', 7, loadOf), '2026-12-04');
});
test('light is used when nothing is free in reach', () => {
  assert.equal(betterDay('2026-12-01', '2026-11-30', 1, loadOf), '2026-12-02');
});
test('never before today, and nothing to do on a free day or an overdue chore', () => {
  assert.equal(betterDay('2026-12-04', '2026-11-30', 7, loadOf), null);
  assert.equal(betterDay('2026-11-30', '2026-12-01', 7, loadOf), null);
  assert.equal(betterDay('2026-12-06', '2026-12-06', 0, loadOf), null); // nowhere to go
});

import { planWeek } from '../js/fit.js';
const days7 = [
  { date: '2026-12-01', load: 'busy' }, { date: '2026-12-02', load: 'busy' }, { date: '2026-12-03', load: 'free' },
  { date: '2026-12-04', load: 'light' }, { date: '2026-12-05', load: 'free' }, { date: '2026-12-06', load: 'busy' }, { date: '2026-12-07', load: 'free' }
];

test('a pile-up on a shift day spreads to the days off', () => {
  const chores = [
    { id: 'a', due: '2026-12-01', size: 'big', slack: 2 },
    { id: 'b', due: '2026-12-01', size: 'big', slack: 2 },
    { id: 'c', due: '2026-12-01', size: 'quick', slack: 2 },
    { id: 'd', due: '2026-12-01', size: 'quick', slack: 2 }
  ];
  const m = Object.fromEntries(planWeek(chores, days7, '2026-12-01').map((x) => [x.id, x.to]));
  assert.equal(m.a, '2026-12-03'); // big, off the shift day, onto the first day off
  assert.equal(m.b, '2026-12-03');
  assert.equal(m.c, undefined);   // one quick chore fits a busy day
  assert.ok(m.d);                  // the second quick one moves
});

test('overdue chores land on the first day with room, never before today', () => {
  const r = planWeek([{ id: 'x', due: '2026-11-25', size: 'big', slack: 2 }], days7, '2026-12-01');
  assert.deepEqual(r, [{ id: 'x', from: '2026-11-25', to: '2026-12-03' }]);
  const q = planWeek([{ id: 'y', due: '2026-11-25', size: 'quick', slack: 2 }], days7, '2026-12-01');
  assert.deepEqual(q, [{ id: 'y', from: '2026-11-25', to: '2026-12-01' }]);
});

test('a chore already on a day with room stays put; full days push to the nearest open one', () => {
  assert.deepEqual(planWeek([{ id: 'k', due: '2026-12-05', size: 'big', slack: 2 }], days7, '2026-12-01'), []);
  const many = ['p', 'q', 'r'].map((id) => ({ id, due: '2026-12-05', size: 'big', slack: 2 }));
  const out = planWeek(many, days7, '2026-12-01');
  assert.equal(out.length, 1);           // two bigs fit Saturday (capacity 5), the third moves
  assert.equal(out[0].to, '2026-12-03'); // nearest open day within slack, earlier first
});
