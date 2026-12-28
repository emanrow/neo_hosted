'use strict';

// Today's words, as book.json keeps them: dailyCounts[YYYY-MM-DD] = { start, end },
// the book's word total when the writing day began and the last total seen.
// app.js writes them (trackDailyWords) and reads them (the goal counter, the
// progress dialog); the stats endpoint the widgets poll reads them too.
//
// A day can be damaged: app.js counts the page, and a pass that runs while
// the book's chapters are still arriving over HTTP sees an empty page, takes
// the empty page for a cut, and moves the day's start down to zero. Today
// then reads as the whole book. web/public/web-counters.js stops that pass
// on the page; this module mends what is already on disk, on every read and
// write of book.json, so the page and the widgets agree.

/**
 * Mend the days whose start is zero although an earlier day ended with
 * words: a book does not go from thousands of words to none and back in a
 * day, so that start is the counter's mistake, and the day began where the
 * last counted day ended. Mutates and returns `meta`.
 *
 * Gotchas: a brand-new book (no earlier day) keeps its zero start; a day whose
 * earlier days never saw words is left alone too, because there is nothing to
 * mend it from. A writer who really cut a book to nothing and rewrote it in a
 * day reads that day as net growth since the cut, never as a negative number.
 * @template {object} T
 * @param {T} meta  a book.json as the editor writes it, or null
 * @returns {T}
 */
function healDailyCounts(meta) {
  const days = meta && meta.dailyCounts;
  if (!days || typeof days !== 'object') return meta;
  let lastEnd = 0; // the end of the latest earlier day that saw words
  for (const day of Object.keys(days).sort()) {
    const count = days[day];
    if (!count || typeof count !== 'object') continue;
    const end = Number(count.end) || 0;
    if (count.start === 0 && lastEnd > 0) count.start = Math.min(lastEnd, end);
    if (end > 0) lastEnd = end;
  }
  return meta;
}

module.exports = { healDailyCounts };
