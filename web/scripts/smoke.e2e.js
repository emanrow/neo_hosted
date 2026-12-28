'use strict';

// The hosted edition, end to end in a real browser. Boots web/server.js with
// a throwaway data folder, signs up in headless Chromium, walks the first-run
// questions, opens a menu, changes the page theme through it, creates a book
// and a chapter, types a sentence, opens each room off the hallway (Timeline,
// Mind Map, Map, Handwriting, History, Share) and does one thing in it, and
// checks that the chapter HTML landed on disk, with no console errors along
// the way.
//
//   npm i -D playwright            (or CHROMIUM_PATH=/path/to/chrome, with
//                                   playwright-core already in web/node_modules)
//   node web/scripts/smoke.e2e.js
//
// Not part of npm test: it needs a browser. Run it after touching the bridge,
// the menu bar, or the page transform. See docs/testing.md.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const PORT = Number(process.env.SMOKE_PORT) || 18080;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-hosted-smoke-'));
const shots = process.env.SMOKE_SHOTS || dataDir;

let chromium;
try { ({ chromium } = require('playwright')); } catch {
  try { ({ chromium } = require(path.join(ROOT, 'web', 'node_modules', 'playwright-core'))); } catch {
    console.error('Playwright is not installed: npm i -D playwright');
    process.exit(2);
  }
}

const server = spawn('node', ['web/server.js'], {
  cwd: ROOT,
  env: { ...process.env, NEO_DEV: '1', NEO_SIGNUP: 'open', NEO_DATA_DIR: dataDir, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe']
});
server.stdout.on('data', (d) => process.stdout.write('[server] ' + d));
server.stderr.on('data', (d) => process.stdout.write('[server:err] ' + d));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const check = (ok, what) => { if (!ok) throw new Error('FAILED: ' + what); console.log('ok   ' + what); };

(async () => {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/healthz`)).ok) break; } catch { /* not up yet */ }
    await wait(100);
  }
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  // the lost-answer pass below drops one request on purpose; the browser logs that
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('ERR_INTERNET_DISCONNECTED')) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });

  await page.goto(`http://127.0.0.1:${PORT}/`);
  check(page.url().endsWith('/login'), 'a stranger lands on the sign-in page');
  await page.click('#switch');
  await page.fill('#email', 'smoke@example.com');
  await page.fill('#password', 'longenough-pass');
  await page.click('#submit');
  await page.waitForURL(`http://127.0.0.1:${PORT}/`);
  await page.waitForSelector('#firstrun:not([hidden])', { timeout: 10000 });
  check(true, 'the first account is created and the first-run questions appear');

  await page.fill('#fr-name', 'Smoke Tester');
  await page.click('.fr-choice[data-style="pantser"]');
  await page.waitForSelector('#fr-step2:not([hidden])');
  await page.click('#fr-done');
  await page.waitForSelector('#firstrun', { state: 'hidden' });
  await wait(800);
  await page.screenshot({ path: path.join(shots, 'shelf.png') });
  check((await page.textContent('#shelves')).includes('Works in Progress'), 'the shelf renders');

  const opacity = () => page.evaluate(() => getComputedStyle(document.getElementById('hosted-menubar')).opacity);
  check((await opacity()) === '0', 'the menu bar is hidden until asked for');
  await page.mouse.move(400, 2);
  await wait(400);
  check((await opacity()) === '1', 'the menu bar appears at the top edge');
  await page.click('#hosted-menubar .hm-title:has-text("View")');
  await wait(200);
  const items = await page.$$eval('#hosted-menubar .hm-top.hm-open > ul > li', (els) => els.map((e) => e.textContent.trim()).filter(Boolean));
  check(items.some((i) => i.startsWith('Page')), 'the View menu opens with its items');
  await page.hover('#hosted-menubar .hm-top.hm-open > ul > li.hm-has-sub:has-text("Page")');
  await page.click('#hosted-menubar .hm-top.hm-open > ul > li.hm-has-sub:has-text("Page") > ul > li:has-text("Paper")');
  await wait(600);

  await page.click('.new-book');
  await page.waitForSelector('#editor-view:not([hidden])', { timeout: 10000 });
  await wait(800);
  await page.mouse.move(2, 400);
  await wait(400);
  await page.evaluate(() => document.getElementById('nav-add').click());
  await page.waitForSelector('#chapters .chapter-body', { timeout: 10000 });
  await page.click('#chapters .chapter-body');
  await page.keyboard.type('It was a dark and stormy night on the server.');
  await wait(1800); // past the 800 ms save debounce
  await page.keyboard.press('Control+Shift+O');
  await wait(300);
  check((await page.evaluate(() => (typeof focusLevel !== 'undefined' ? focusLevel : '?'))) !== 'off', 'an accelerator the menu bar owns reaches app.js');
  await page.screenshot({ path: path.join(shots, 'editor.png') });

  // ---- a save whose answer is lost (a phone going to the background mid-request) ----
  // the write reaches the server, the response never comes back; the words typed
  // after it stay unsaved on the page; then the editor looks at the server as it
  // does on focus. Before web-saves.js this made a twin chapter "from other device".
  await page.route('**/api/chapter:write', async (route) => { await route.fetch(); await route.abort('internetdisconnected'); });
  await page.keyboard.type(' The answer never came back.');
  await wait(2500);
  await page.unroute('**/api/chapter:write');
  await page.keyboard.type(' Still typing.');
  await wait(200);
  await page.evaluate(() => refreshFromDisk());
  await wait(1000);
  check((await page.evaluate(() => book.chapterOrder.length)) === 1, 'a save whose answer was lost is not taken for another device\'s edit');
  await wait(1800); // the last words save

  // ---- today's words while a book is still loading (a phone on a slow signal) ----
  // the editor's selection timer counts the page while the chapters are still on
  // their way; that pass used to see no words and move today's start to zero
  await page.evaluate(async () => {
    const d = new Date(); d.setDate(d.getDate() - 1);
    book.dailyCounts = { [writingDay(d)]: { start: 0, end: bookWordCount() } };
    await saveMeta();
  });
  const wordsBefore = await page.evaluate(() => bookWordCount());
  await page.evaluate(() => backToShelf());
  await wait(600);
  await page.reload();
  await page.waitForSelector('#shelves .book', { timeout: 10000 });
  await page.route('**/api/chapter:read', async (route) => { await wait(1200); await route.continue(); });
  await page.click('#shelves .book');
  await wait(500);
  await page.evaluate(() => document.dispatchEvent(new Event('selectionchange')));
  await page.waitForSelector('#editor-view:not([hidden])', { timeout: 10000 });
  await page.unroute('**/api/chapter:read');
  await wait(1200);
  const today = await page.evaluate(() => book.dailyCounts[writingDay()]);
  check(today && today.start === wordsBefore && today.end === wordsBefore, 'a count taken while the chapters load does not become today\'s words (' + JSON.stringify(today) + ')');
  await page.click('#chapters .chapter-body');
  await page.keyboard.press('End');

  // ---- the rooms off the hallway: each opens, takes one action, closes on Escape ----
  const room = async (what, open, selector, act) => {
    await page.evaluate(open);
    await page.waitForSelector(selector, { timeout: 5000 });
    await wait(400);
    if (act) await act();
    await page.screenshot({ path: path.join(shots, what.replace(/\W+/g, '-') + '.png') });
    // one Escape leaves a field the action focused, the next closes the panel; app.js owns Escape once the panel is gone
    for (let i = 0; i < 2 && (await page.$(selector)); i++) { await page.keyboard.press('Escape'); await wait(300); }
    check(!(await page.$(selector)), what);
  };
  const pages = await page.evaluate(async () => ({ ...(await window.neoHosted.pageCount.now()), shown: !document.getElementById('page-counter').hidden }));
  check(pages.pages >= 3 && pages.trim === '5.5x8.5' && pages.shown, 'the page count stands beside the word count (' + JSON.stringify(pages) + ')');
  await room('the timeline opens, takes a place, a character and an event, draws them, closes', () => window.neoHosted.openTimeline(), '.hosted-timeline-modal', async () => {
    await page.click('.ht-add-lane'); await page.keyboard.type('The lighthouse'); await page.keyboard.press('Tab');
    await page.click('.ht-add-char'); await page.keyboard.type('Ada'); await page.keyboard.press('Tab');
    await page.click('.ht-add'); await page.keyboard.type('Dawn'); await page.keyboard.press('Tab');
    await page.selectOption('.ht-event:last-child .ht-place', { index: 1 });
    await page.click('.ht-event:last-child .ht-who button');
    await page.waitForSelector('.ht-svg .ht-path', { state: 'attached', timeout: 2000 });
    const sheet = await page.evaluate(() => window.neoHosted.timelinePrintDocument());
    check(/<svg[^>]*viewBox/.test(sheet) && sheet.includes('Dawn') && sheet.includes('The lighthouse') && sheet.includes('Ada') && /@page \{ size: (letter|A4) landscape/.test(sheet), 'the printable chart carries the event, its place and its character on a landscape sheet');
  });
  await room('the mind map opens, takes a node, closes', () => window.neoHosted.openMindMap(), '.hosted-mindmap-modal', async () => {
    await page.click('.mm-add'); await page.keyboard.type('A thought'); await page.keyboard.press('Enter'); await page.click('.mm-zoom-in');
  });
  await room('the map opens with a blank sheet, takes a pin, closes', () => window.neoHosted.openMap(), '.hosted-map-modal', async () => {
    const box = await (await page.$('.mp-sheet')).boundingBox();
    await page.mouse.dblclick(box.x + 100, box.y + 80); await page.keyboard.type('Here'); await page.keyboard.press('Tab');
  });
  await room('the handwriting pad opens, takes a stroke, closes', () => window.neoHosted.openHandwriting(), '.hosted-handwriting-modal', async () => {
    await page.click('.hw-new');
    const box = await (await page.$('.hw-sheet')).boundingBox();
    await page.mouse.move(box.x + 40, box.y + 40); await page.mouse.down(); await page.mouse.move(box.x + 200, box.y + 120, { steps: 5 }); await page.mouse.up();
  });
  await page.click('#chapters .chapter-body');
  await room('the history panel opens on the chapter, closes', () => window.neoHosted.openHistory(), '.hosted-history-modal');
  await room('the share panel opens, closes', () => window.neoHosted.openShare(), '.hosted-share-modal');
  await wait(600); // past the rooms' save debounce

  const users = fs.readdirSync(path.join(dataDir, 'users'));
  const lib = path.join(dataDir, 'users', users[0], 'NEO Library');
  const libraryJson = JSON.parse(fs.readFileSync(path.join(lib, 'library.json'), 'utf8'));
  check(libraryJson.authorName === 'Smoke Tester' && libraryJson.firstRunDone === true, 'library.json carries the first-run answers');
  check(libraryJson.pageTheme === 'paper', 'the theme chosen in the menu was saved');
  const bookDir = fs.readdirSync(lib).find((d) => d.startsWith('book-'));
  const chapters = fs.readdirSync(path.join(lib, bookDir, 'chapters'));
  const html = fs.readFileSync(path.join(lib, bookDir, 'chapters', chapters[0]), 'utf8');
  check(html.includes('dark and stormy night'), 'the typed sentence reached the chapter file');
  const sidecar = (name) => JSON.parse(fs.readFileSync(path.join(lib, bookDir, name + '.json'), 'utf8'));
  check(sidecar('timeline').events.length === 1 && sidecar('timeline').events[0].laneId === sidecar('timeline').lanes[0].id && sidecar('timeline').events[0].characterIds.length === 1 && sidecar('mindmap').nodes.length === 1 && sidecar('maps').pins.length === 1 && sidecar('handwriting').pages[0].strokes.length === 1,
    'each room left its sidecar beside the book');
  check(errors.length === 0, 'no console errors or failed requests' + (errors.length ? ': ' + errors.join('; ') : ''));

  // ---- the same pages on a phone: a touch screen at phone width, the menu from its button, a dialog that fits ----
  // (device emulation: touch events and (hover: none), which is what web-mobile.js and web.css key on)
  const phone = await browser.newContext({ viewport: { width: 390, height: 664 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const small = await phone.newPage();
  small.on('pageerror', (e) => errors.push('phone pageerror: ' + e.message));
  await small.goto(`http://127.0.0.1:${PORT}/login`);
  await small.fill('#email', 'smoke@example.com');
  await small.fill('#password', 'longenough-pass');
  await small.click('#submit');
  await small.waitForURL(`http://127.0.0.1:${PORT}/`);
  await small.waitForSelector('#shelves .book, #shelves .new-book', { timeout: 10000 });
  const header = await small.evaluate(() => ({ shelfButton: Math.round(document.getElementById('add-shelf-btn').getBoundingClientRect().right), screen: innerWidth, page: document.documentElement.scrollWidth }));
  check(header.shelfButton <= header.screen && header.page <= header.screen, 'the shelf header keeps + Shelf on the screen at phone width (' + JSON.stringify(header) + ')');
  await small.click('#shelves .book');
  await small.waitForSelector('#editor-view:not([hidden])', { timeout: 10000 });
  await wait(600);
  check(await small.evaluate(() => document.body.classList.contains('hosted-touch')), 'a touch screen gets the ☰ button');
  const bar = await small.evaluate(() => {
    const el = document.getElementById('bottombar');
    const edges = [...document.querySelectorAll('#tabs .tab'), document.getElementById('goal-counter')].map((n) => Math.round(n.getBoundingClientRect().right));
    const canvas = document.getElementById('paper-scroll').getBoundingClientRect();
    return { screen: innerWidth, rightEdges: edges, scrollable: el.scrollWidth > el.clientWidth, barTop: Math.round(el.getBoundingClientRect().top), pageBottom: Math.round(canvas.bottom) };
  });
  check(!bar.scrollable && bar.rightEdges.every((r) => r <= bar.screen) && bar.pageBottom <= bar.barTop, 'the bottom bar holds every tab and today\'s words on a phone screen with nothing to drag (' + JSON.stringify(bar) + ')');
  await small.tap('#hosted-menu-button');
  await wait(400);
  await small.tap('#hosted-menubar .hm-title:has-text("File")');
  await wait(400);
  const sheet = await small.evaluate(() => {
    const first = document.querySelector('#hosted-menubar .hm-top.hm-open > ul > li:not(.hm-sep)');
    if (!first) return { open: false };
    const r = first.getBoundingClientRect();
    return { open: true, underTheFinger: first.contains(document.elementFromPoint(r.left + 20, r.top + r.height / 2)), top: r.top };
  });
  check(sheet.open && sheet.underTheFinger, 'a tap on a menu title drops its sheet where the next tap reaches it (' + JSON.stringify(sheet) + ')');
  await small.screenshot({ path: path.join(shots, 'phone-menu.png') });
  await small.tap('#hosted-menubar .hm-top.hm-open > ul > li:has-text("Goals")');
  await small.waitForSelector('#st-daily', { timeout: 5000 });
  await wait(300);
  const dialog = await small.evaluate(() => {
    const modal = document.querySelector('#st-daily').closest('.modal');
    return { client: modal.clientWidth, scroll: modal.scrollWidth, page: document.documentElement.scrollWidth, screen: window.innerWidth };
  });
  check(dialog.scroll <= dialog.client && dialog.page <= dialog.screen, 'the progress dialog fits a phone screen without sideways scrolling (' + JSON.stringify(dialog) + ')');
  await small.screenshot({ path: path.join(shots, 'phone-stats.png') });
  await small.tap('.m-ok');
  await wait(300);
  await phone.close();

  console.log(`\nAll good. Screenshots in ${shots}`);
  await browser.close();
  server.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
})().catch((err) => { console.error(err.message || err); server.kill(); process.exit(1); });
