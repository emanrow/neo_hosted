/* ================= NEO, HOSTED: COUNTERS WHILE A BOOK LOADS ================= */
/* openBook in app.js sets `book` as soon as book.json is back and then reads */
/* the chapters one by one. From a disk that takes microseconds; over HTTP,  */
/* on a phone, it takes seconds, and the editor's own timers (the selection  */
/* counter, the scroll tracker) can call updateCounters() meanwhile. That    */
/* pass counts a page with no chapters on it: zero words, which              */
/* trackDailyWords takes for a cut and moves today's start down to zero.     */
/* Today then reads as the whole book. The page is still on the shelf during */
/* that gap (openBook shows #editor-view only once every chapter is in), so  */
/* a counter pass over a hidden editor is a pass over a page that is not     */
/* there yet, and is skipped. app.js is untouched; web/lib/daily-words.js    */
/* mends the days this already damaged.                                       */

(function () {
  'use strict';

  const editor = document.getElementById('editor-view');
  const upstream = window.updateCounters;
  if (!editor || typeof upstream !== 'function') return;

  window.updateCounters = function hostedUpdateCounters() {
    if (editor.hidden) return undefined;
    return upstream.apply(this, arguments);
  };
})();
