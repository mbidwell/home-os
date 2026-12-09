// Run: node --test tests/dump.test.mjs   (sample text is made up)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitDump, ideaOf } from '../js/dump.js';

test('one item per line, bullets and numbers dropped', () => {
  assert.deepEqual(splitDump('- buy diapers\n• call the dentist\n1. fix the gate\n2) order boots\n[ ] return library books'),
    ['Buy diapers', 'Call the dentist', 'Fix the gate', 'Order boots', 'Return library books']);
});

test('dictated sentences split into items', () => {
  assert.deepEqual(splitDump('Buy diapers. Call the dentist about Thursday! Do we need a new filter? Fix the gate'),
    ['Buy diapers', 'Call the dentist about Thursday', 'Do we need a new filter?', 'Fix the gate']);
});

test('titles like Dr. and St. do not split', () => {
  assert.deepEqual(splitDump('Call Dr. Smith about the rash. Drop off at St. Mark’s'), ['Call Dr. Smith about the rash', 'Drop off at St. Mark’s']);
});

test('links stay whole, blanks and repeats are dropped', () => {
  assert.deepEqual(splitDump('lemon pasta https://example.com/a.b?c=1\n\n\nLemon pasta https://example.com/a.b?c=1\n  \n'), ['Lemon pasta https://example.com/a.b?c=1']);
});

test('long items are cut to 120 characters', () => {
  assert.equal(splitDump('x'.repeat(300))[0].length, 120);
});

test('recipe ideas keep their link', () => {
  assert.deepEqual(ideaOf('Lemon pasta from Sarah'), { title: 'Lemon pasta from Sarah', url: null });
  assert.deepEqual(ideaOf('sheet pan gnocchi - https://www.example.com/recipes/gnocchi'), { title: 'Sheet pan gnocchi', url: 'https://www.example.com/recipes/gnocchi' });
  assert.deepEqual(ideaOf('https://www.instagram.com/reel/abc123/'), { title: 'Recipe from instagram.com', url: 'https://www.instagram.com/reel/abc123/' });
  assert.equal(ideaOf('https://www.pinterest.com/pin/1/', 'Activity').title, 'Activity from pinterest.com');
});
