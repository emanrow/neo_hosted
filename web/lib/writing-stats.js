'use strict';

// A writer's progress, as numbers alone, for the Home Screen widget
// (GET /widget/stats). Everything here is what app.js already keeps in
// book.json and library.json: the editor's own counters are the source,
// so the widget and the progress dialog can never disagree about a day.
//
//   writingStats(library) → {
//     dailyGoal, dayEndsAt,                       library.json (0 when unset)
//     books: [{ id, title, wordCount, wordGoal, modified, dailyCounts }]
//   }
//
// dailyCounts is app.js's own shape, { 'YYYY-MM-DD': { start, end } }, cut
// to the last DAYS_KEPT days. "Today" is NOT worked out here: the writing
// day follows the writer's clock and rolls over at dayEndsAt (writingDay()
// in app.js), and the server knows neither their zone nor their hour. The
// widget runs on the same phone as the editor and does that arithmetic
// itself. No chapter is read: a word of the book never leaves through here.

const DAYS_KEPT = 60;

// The stats dialog's healing of a day that was wrongly started at 0 (a
// counter pass before the chapters had loaded). The module lands with that
// fix; until it has, counts are read as they stand.
let healDailyCounts = (meta) => meta;
try { ({ healDailyCounts } = require('./daily-words')); } catch { /* not merged yet: raw counts */ }

const asCount = (n) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n) : 0);

/** The last DAYS_KEPT days of a book's counts, oldest first, each as { start, end } whole numbers. */
function recentDailyCounts(dailyCounts) {
  const days = Object.keys(dailyCounts && typeof dailyCounts === 'object' ? dailyCounts : {}).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().slice(-DAYS_KEPT);
  return Object.fromEntries(days.map((d) => [d, { start: asCount(dailyCounts[d] && dailyCounts[d].start), end: asCount(dailyCounts[d] && dailyCounts[d].end) }]));
}

/**
 * The word count the shelf shows. The editor caches it in book.json on every
 * change; a book never opened in this edition has none, and the last day's
 * closing count is the next best truth.
 */
function wordCountOf(meta, dailyCounts) {
  if (typeof meta.wordCount === 'number') return asCount(meta.wordCount);
  const days = Object.keys(dailyCounts).sort();
  return days.length ? dailyCounts[days[days.length - 1]].end : 0;
}

/** @param {object} library  this writer's library (folder or rows); every call awaited */
async function writingStats(library) {
  const lib = (await library.readLibrary()) || {};
  const books = [];
  for (const entry of await library.listBooks()) {
    const meta = healDailyCounts((await library.readBookMeta(entry.id)) || {});
    const dailyCounts = recentDailyCounts(meta.dailyCounts);
    books.push({
      id: entry.id,
      title: entry.title,
      modified: entry.modified || '',
      wordCount: wordCountOf(meta, dailyCounts),
      wordGoal: asCount(meta.wordGoal),
      dailyCounts
    });
  }
  return { dailyGoal: asCount(lib.dailyGoal), dayEndsAt: asCount(lib.dayEndsAt) % 24, books };
}

module.exports = { writingStats, recentDailyCounts, DAYS_KEPT };
