'use strict';

// Widget tokens on files and the pairing handshake: a token is handed out
// once and kept only as a hash, a writer sees and removes only their own,
// a code is claimed once and expires, and the stats are numbers alone.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { JsonWidgetStore, WidgetPairings, isToken, normalizeCode, CODE_LENGTH } = require('../lib/widget-store');
const { writingStats, recentDailyCounts, DAYS_KEPT } = require('../lib/writing-stats');

describe('JsonWidgetStore', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-widgets-'));
  const store = new JsonWidgetStore(path.join(dir, 'widgets.json'));

  test('creates a token once, finds by it, and keeps only the hash', async () => {
    const made = await store.create('u1', '  iPhone  widget ');
    assert.ok(isToken(made.token));
    assert.equal((await store.find(made.token)).userId, 'u1');
    assert.equal((await store.find(made.token)).label, 'iPhone widget');
    const onDisk = fs.readFileSync(path.join(dir, 'widgets.json'), 'utf8');
    assert.ok(!onDisk.includes(made.token), 'the token itself is never written');
    const listed = await store.list('u1');
    assert.equal(listed.length, 1);
    assert.deepEqual(Object.keys(listed[0]).sort(), ['createdAt', 'id', 'label', 'lastUsedAt']);
    assert.ok(listed[0].lastUsedAt, 'a find notes the use');
    assert.deepEqual(await store.list('u2'), [], 'another writer sees nothing');
  });

  test('only the owner removes, and a bad token is nothing', async () => {
    const [mine] = await store.list('u1');
    assert.equal(await store.remove('u2', mine.id), false);
    assert.equal(await store.remove('u1', mine.id), true);
    assert.deepEqual(await store.list('u1'), []);
    assert.equal(await store.find(''), null);
    assert.equal(await store.find('x'.repeat(32)), null);
    await store.create('u1', 'a'); await store.create('u1', 'b'); await store.create('u3', 'c');
    assert.equal(await store.removeAll('u1'), 2);
    assert.equal((await store.list('u3')).length, 1);
  });
});

describe('WidgetPairings', () => {
  test('a code is claimed by one writer, redeemed once, and forgotten', () => {
    const pairings = new WidgetPairings();
    const { code, secret } = pairings.start();
    assert.equal(code.length, CODE_LENGTH);
    assert.ok(!/[01IOL]/.test(code), 'no look-alike letters');
    assert.deepEqual(pairings.redeem(secret), { status: 'pending' });
    assert.equal(pairings.claim('nope', 'u1'), false);
    assert.equal(pairings.claim(code.toLowerCase().replace(/^(...)/, '$1-'), 'u1'), true, 'typed loosely');
    assert.equal(pairings.claim(code, 'u2'), false, 'a second writer is too late');
    assert.deepEqual(pairings.redeem(secret), { status: 'paired', userId: 'u1' });
    assert.deepEqual(pairings.redeem(secret), { status: 'expired' }, 'handed over once');
    assert.deepEqual(pairings.redeem('never'), { status: 'expired' });
  });

  test('a code expires on the clock', () => {
    let now = 1000;
    const pairings = new WidgetPairings({ ttlMs: 500, now: () => now });
    const { code, secret } = pairings.start();
    now += 600;
    assert.equal(pairings.claim(code, 'u1'), false);
    assert.deepEqual(pairings.redeem(secret), { status: 'expired' });
  });

  test('a typed code forgives zeros and ones', () => {
    assert.equal(normalizeCode(' ab0-1l2 '), 'ABOII2');
  });
});

describe('writingStats', () => {
  const library = (lib, metas) => ({
    readLibrary: async () => lib,
    listBooks: async () => metas.map((m) => ({ id: m.id, title: m.title || 'Untitled', modified: m.modified || '' })),
    readBookMeta: async (id) => metas.find((m) => m.id === id) || null
  });

  test('numbers from book.json and library.json, nothing else', async () => {
    const stats = await writingStats(library({ dailyGoal: 500, dayEndsAt: 4 }, [
      { id: 'b1', title: 'Wool', modified: '2026-12-28T10:00:00Z', wordCount: 2698, wordGoal: 80000, dailyCounts: { '2026-12-27': { start: 2000, end: 2300 }, '2026-12-28': { start: 2300, end: 2698 } }, chapterOrder: ['ch-1'] },
      { id: 'b2', title: 'Shift', dailyCounts: { '2026-12-20': { start: 0, end: 120 } } }
    ]));
    assert.deepEqual(stats, {
      dailyGoal: 500, dayEndsAt: 4,
      books: [
        { id: 'b1', title: 'Wool', modified: '2026-12-28T10:00:00Z', wordCount: 2698, wordGoal: 80000, dailyCounts: { '2026-12-27': { start: 2000, end: 2300 }, '2026-12-28': { start: 2300, end: 2698 } } },
        { id: 'b2', title: 'Shift', modified: '', wordCount: 120, wordGoal: 0, dailyCounts: { '2026-12-20': { start: 0, end: 120 } } }
      ]
    });
  });

  test('keeps the last two months of days and drops what is not a day', () => {
    const counts = {};
    for (let i = 0; i < 100; i++) counts[`2026-${String(1 + Math.floor(i / 28)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`] = { start: i, end: i + 1.6 };
    counts.junk = { start: 1, end: 2 };
    counts['2026-05-01'] = { start: 'x', end: -4 };
    const kept = recentDailyCounts(counts);
    const days = Object.keys(kept);
    assert.equal(days.length, DAYS_KEPT);
    assert.equal(days[days.length - 1], '2026-05-01');
    assert.deepEqual(kept['2026-05-01'], { start: 0, end: 0 });
    assert.deepEqual(kept['2026-04-16'], { start: 99, end: 101 }, 'the newest day, rounded');
    assert.ok(!('junk' in kept));
  });
});
