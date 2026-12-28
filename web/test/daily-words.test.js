'use strict';

// Today's words (web/lib/daily-words.js): a day whose start fell to zero
// after days with words is mended to begin where the last of them ended.

const test = require('node:test');
const assert = require('node:assert/strict');
const { healDailyCounts } = require('../lib/daily-words.js');

test('a day that fell to zero begins where the last counted day ended', () => {
  const meta = healDailyCounts({ dailyCounts: { '2026-12-20': { start: 1800, end: 2698 }, '2026-12-28': { start: 0, end: 2698 } } });
  assert.deepEqual(meta.dailyCounts['2026-12-28'], { start: 2698, end: 2698 });
  assert.deepEqual(meta.dailyCounts['2026-12-20'], { start: 1800, end: 2698 }, 'an honest day is untouched');
});

test('words written on the damaged day still count', () => {
  const meta = healDailyCounts({ dailyCounts: { '2026-12-27': { start: 0, end: 2000 }, '2026-12-28': { start: 0, end: 2350 } } });
  assert.deepEqual(meta.dailyCounts['2026-12-28'], { start: 2000, end: 2350 });
});

test('a brand-new book keeps its zero start', () => {
  const meta = healDailyCounts({ dailyCounts: { '2026-12-28': { start: 0, end: 120 } } });
  assert.equal(meta.dailyCounts['2026-12-28'].start, 0);
});

test('a day opened without writing is no evidence, and days are read in date order', () => {
  const days = { '2026-12-28': { start: 0, end: 500 }, '2026-12-26': { start: 0, end: 0 }, '2026-12-01': { start: 0, end: 300 } };
  const meta = healDailyCounts({ dailyCounts: days });
  assert.equal(meta.dailyCounts['2026-12-01'].start, 0, 'the first day ever is honest');
  assert.equal(meta.dailyCounts['2026-12-28'].start, 300, 'the empty 26th does not hide the 1st');
});

test('a day that ended below where the last day ended begins at its own end, never above it', () => {
  const meta = healDailyCounts({ dailyCounts: { '2026-12-27': { start: 0, end: 900 }, '2026-12-28': { start: 0, end: 400 } } });
  assert.deepEqual(meta.dailyCounts['2026-12-28'], { start: 400, end: 400 });
});

test('a book.json without counts, or none at all, passes through', () => {
  assert.equal(healDailyCounts(null), null);
  assert.deepEqual(healDailyCounts({ title: 'x' }), { title: 'x' });
  assert.deepEqual(healDailyCounts({ dailyCounts: 'odd' }), { dailyCounts: 'odd' });
});
