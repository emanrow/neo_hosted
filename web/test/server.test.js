'use strict';

// The server end to end: a fresh data folder, a writer signing up, and the
// window.neo channels answering over HTTP.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, test, before, after } = require('node:test');

const { createApp } = require('../server');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-hosted-server-'));
const bucketPuts = [];                                 // what the stand-in bucket was sent
const bucketObjects = new Map();                       // and keeps, by key
const objectStore = { enabled: true, bucket: 'words', put: async (key, bytes, type) => { bucketPuts.push({ key, size: bytes.length, type }); bucketObjects.set(key, Buffer.from(bytes)); }, get: async (key) => bucketObjects.get(key) || null };
// the stand-in printer: off until a test turns it on and says what it renders
const printer = { enabled: false, calls: [], render: async (html, opts) => { printer.calls.push({ html, opts }); return { pdf: Buffer.from('%PDF-1.4 stand-in'), pages: 12, paged: true }; } };
const app = createApp({ dev: true, dataDir, sessionSecret: 's'.repeat(40), signup: 'invite', inviteCode: 'come-in', trustProxy: false, port: 0 }, { objectStore, printer });
let base = '';
let cookie = '';

const call = (method, p, { body, headers = {}, raw } = {}) => fetch(base + p, {
  method,
  headers: { 'Sec-Fetch-Site': 'same-origin', ...(raw ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}), ...headers },
  body: raw || (body === undefined ? undefined : JSON.stringify(body)),
  redirect: 'manual'
});
const api = async (channel, ...args) => {
  const res = await call('POST', '/api/' + channel, { body: { args } });
  const data = await res.json();
  return { status: res.status, ...data };
};

before(() => new Promise((resolve) => app.server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${app.server.address().port}`; resolve(); })));
after(() => app.close());

describe('the hosted server', () => {
  test('answers the health check and sends the sign-in page to strangers', async () => {
    assert.equal(await (await call('GET', '/healthz')).text(), 'ok');
    const home = await call('GET', '/');
    assert.equal(home.status, 302);
    assert.equal(home.headers.get('location'), '/login');
    const login = await call('GET', '/login');
    assert.equal(login.status, 200);
    assert.match(login.headers.get('content-security-policy'), /script-src 'self'/);
    assert.match(await login.text(), /<html lang="en">[\s\S]*id="submit">Sign in</, 'English without a preference');
    const german = await call('GET', '/login', { headers: { 'Accept-Language': 'de-DE,de;q=0.9,en;q=0.5' } });
    assert.match(await german.text(), /<html lang="de">[\s\S]*id="submit">Anmelden</, 'the browser\'s language');
    assert.equal(german.headers.get('vary'), 'Accept-Language');
    const wrong = await call('POST', '/auth/signup', { body: { email: 'not-an-address', password: 'longenough' }, headers: { 'Accept-Language': 'fr' } });
    assert.equal(wrong.status, 400);
    assert.equal((await wrong.json()).error, 'Cela ne ressemble pas à une adresse e-mail', 'errors speak it too');
    assert.equal((await api('library:read')).status, 401);
    assert.equal((await call('GET', '/library/book-x/cover-1.png')).status, 401);
  });

  test('serves the desktop app\'s own files and refuses to leave the folder', async () => {
    assert.equal((await call('GET', '/app.js')).status, 200);
    assert.match((await call('GET', '/styles.css')).headers.get('content-type'), /text\/css/);
    assert.equal((await call('GET', '/locales/fr.json')).status, 200);
    assert.equal((await call('GET', '/jszip.min.js')).status, 200);
    assert.equal((await call('GET', '/web/web-bridge.js')).status, 200);
    // the hosted edition's book faces: declared in web.css, served from fonts/
    const hostedCss = await (await call('GET', '/web/web.css')).text();
    for (const family of ['Libron', 'Literata', 'EB Garamond', 'Crimson Pro']) {
      const faces = hostedCss.match(new RegExp(`@font-face \\{ font-family: '${family}'; src: url\\('(/fonts/[^']+)'\\)`, 'g')) || [];
      assert.equal(faces.length, 4, `${family} in regular, italic, bold and bold italic`);
      for (const face of faces) {
        const file = face.match(/url\('([^']+)'\)/)[1];
        const res = await call('GET', file);
        assert.equal(res.status, 200, `${file} is served`);
        assert.equal(res.headers.get('content-type'), 'font/woff2');
      }
    }
    assert.equal((await call('GET', '/favicon.ico')).headers.get('content-type'), 'image/png');
    assert.equal((await call('GET', '/main.js')).status, 404, 'the main process is not for the browser');
    assert.equal((await call('GET', '/web/../package.json')).status, 404);
    assert.equal((await call('GET', '/locales/..%2F..%2Fpackage.json')).status, 404);
  });

  test('the first writer signs up without an invitation, the next one needs it', async () => {
    const bad = await call('POST', '/auth/signup', { body: { email: 'not-an-email', password: 'longenough' } });
    assert.equal(bad.status, 400);
    const short = await call('POST', '/auth/signup', { body: { email: 'w@example.com', password: 'short' } });
    assert.equal(short.status, 400);
    const first = await call('POST', '/auth/signup', { body: { email: 'w@example.com', password: 'longenough' } });
    assert.equal(first.status, 200);
    cookie = first.headers.get('set-cookie').split(';')[0];
    assert.match(first.headers.get('set-cookie'), /HttpOnly/);
    assert.match(first.headers.get('set-cookie'), /SameSite=Lax/);
    const saved = cookie;
    cookie = '';
    const second = await call('POST', '/auth/signup', { body: { email: 'two@example.com', password: 'longenough' } });
    assert.equal(second.status, 403);
    const invited = await call('POST', '/auth/signup', { body: { email: 'two@example.com', password: 'longenough', invite: 'come-in' } });
    assert.equal(invited.status, 200);
    const dup = await call('POST', '/auth/signup', { body: { email: 'W@example.com', password: 'longenough', invite: 'come-in' } });
    assert.equal(dup.status, 409);
    cookie = saved;
  });

  test('cross-site posts are refused even with the cookie', async () => {
    const res = await call('POST', '/api/library:read', { body: { args: [] }, headers: { 'Sec-Fetch-Site': 'cross-site' } });
    assert.equal(res.status, 403);
  });

  test('the writing room is the desktop page with this writer\'s facts in it', async () => {
    const res = await call('GET', '/');
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('id="neo-hosted-config"'));
    assert.ok(html.includes('"email":"w@example.com"'));
    assert.ok(html.includes('/web/web-menu.js'));
    assert.ok(html.includes('/web/web-history.js'));
    assert.equal((await call('GET', '/web/web-history.js')).status, 200);
    assert.ok(html.includes('/web/web-branches.js'));
    assert.equal((await call('GET', '/web/web-branches.js')).status, 200);
    assert.ok(html.includes('/web/web-mobile.js'));
    assert.equal((await call('GET', '/web/web-mobile.js')).status, 200);
    assert.ok(html.includes('name="viewport"'));
    assert.ok(html.includes('/web/web-feedback.js'));
    assert.equal((await call('GET', '/web/web-feedback.js')).status, 200);
    assert.ok(html.includes('/web/web-timeline.js'));
    assert.equal((await call('GET', '/web/web-timeline.js')).status, 200);
    const [, version] = html.match(/src="app\.js\?v=([0-9a-f]{10})"/) || [];
    assert.ok(version, 'the page loads app.js with the deploy fingerprint');
    assert.ok(html.includes(`"/web/web.css?v=${version}"`), 'the same fingerprint on every asset');
    assert.equal((await call('GET', '/web/web.css?v=' + version)).status, 200, 'the query is ignored when serving the file');
    assert.equal((await call('GET', '/app.js?v=' + version)).status, 200);
    assert.ok(html.includes('/web/web-mindmap.js'));
    assert.equal((await call('GET', '/web/web-mindmap.js')).status, 200);
    assert.ok(html.includes('/web/web-map.js'));
    assert.equal((await call('GET', '/web/web-map.js')).status, 200);
    assert.ok(html.includes('/web/web-handwriting.js'));
    assert.equal((await call('GET', '/web/web-handwriting.js')).status, 200);
    assert.match(html, /"feedback":false/, 'with email off, Send Feedback… stays off the menu');
    assert.match(html, /"welcome":""/);
    const feedback = await api('feedback:send', 'Hello?');
    assert.equal(feedback.status, 503);
    assert.match(feedback.error, /not set up/);
    assert.match(res.headers.get('content-security-policy'), /connect-src 'self'/);
    const login = await call('GET', '/login');
    assert.equal(login.status, 302, 'a signed-in writer is sent to the room');
  });

  test('branches: create, switch, delete, with the book following the active one', async () => {
    const book = (await api('book:create', { title: 'Forked' })).result;
    await api('book:writeMeta', book.id, { ...book, chapterOrder: ['ch-1'] });
    await api('chapter:write', book.id, 'ch-1', '<p>Main.</p>');
    const made = (await api('branch:create', book.id, 'alt'));
    assert.equal(made.status, 200);
    assert.equal(made.result.active, 'alt');
    assert.deepEqual(made.result.branches.map((b) => b.name), ['main', 'alt']);
    await api('chapter:write', book.id, 'ch-1', '<p>Alt.</p>');
    assert.equal((await api('chapter:read', book.id, 'ch-1')).result, '<p>Alt.</p>');
    assert.equal((await api('branch:switch', book.id, 'main')).result.active, 'main');
    assert.equal((await api('chapter:read', book.id, 'ch-1')).result, '<p>Main.</p>');
    const beside = (await api('branch:read', book.id, 'alt')).result;
    assert.equal(beside.name, 'alt');
    assert.deepEqual(beside.meta.chapterOrder, ['ch-1']);
    assert.deepEqual(beside.chapters, { 'ch-1': '<p>Alt.</p>' }, 'the other draft can be read without switching to it');
    assert.equal((await api('chapter:read', book.id, 'ch-1')).result, '<p>Main.</p>', 'and reading it changes nothing here');
    assert.equal((await api('branch:read', book.id, 'nope')).status, 500, 'a branch that is not there is an error');
    assert.equal((await api('revision:list', book.id, 'ch-1')).result.length, 0, 'no database, no history, no error');
    const refused = await api('branch:create', book.id, 'main');
    assert.equal(refused.status, 500);
    assert.match(refused.error, /branch name/);
    assert.deepEqual((await api('branch:delete', book.id, 'alt')).result.branches.map((b) => b.name), ['main']);
    assert.equal((await api('book:delete', book.id)).result, true); // the shelf test below counts books
  });

  test('the window.neo channels answer with the desktop\'s shapes', async () => {
    const lib = await api('library:read');
    assert.equal(lib.ok, true);
    assert.equal(lib.result.shelves[0].name, 'Works in Progress');

    const created = await api('book:create', { title: 'Hosted Book', author: 'W' });
    const book = created.result;
    assert.match(book.id, /^book-hosted-book-/);
    assert.equal((await api('chapter:write', book.id, 'ch-1', '<p>First words.</p>')).result, true);
    assert.equal((await api('chapter:read', book.id, 'ch-1')).result, '<p>First words.</p>');
    assert.match((await api('chapter:stamps', book.id)).result['ch-1'], /:19$/, 'mtime:size, and the size is the HTML\'s 19 bytes');
    assert.equal((await api('aux:write', book.id, 'notes', '<p>n</p>')).result, true);
    assert.equal((await api('aux:read', book.id, 'notes')).result, '<p>n</p>');
    assert.deepEqual((await api('json:read', book.id, 'darlings', 'fb')).result, []);
    const timeline = {
      lanes: [{ id: 'ln-1', name: 'Winden, 1986', color: '#5fb3d9' }],
      characters: [{ id: 'ch-a', name: 'Jonas', color: '#c9a86a' }],
      sheets: [{ id: 'sh-1', name: 'The other world', color: '#8fd17a' }],
      events: [{ id: 'ev-1', when: 'Day 1', title: 'The letter arrives', chapterId: 'ch-1', endChapterId: 'ch-2', laneId: 'ln-1', characterIds: ['ch-a'], sheetId: 'sh-1' }],
    };
    assert.equal((await api('json:write', book.id, 'timeline', timeline)).ok, true, 'the timeline is a sidecar like any other');
    assert.deepEqual((await api('json:read', book.id, 'timeline', { events: [] })).result, timeline);
    const map = { nodes: [{ id: 'n-1', text: 'Silo', x: 100, y: 80, chapterId: 'ch-1' }, { id: 'n-2', text: 'The lottery', x: 300, y: 80, chapterId: '' }], links: [{ from: 'n-1', to: 'n-2' }] };
    assert.equal((await api('json:write', book.id, 'mindmap', map)).ok, true);
    assert.deepEqual((await api('json:read', book.id, 'mindmap', { nodes: [], links: [] })).result, map);
    // the map map's sheet uploads like a cover, is served like one, and can be removed
    const sheet = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9]);
    const sheetUp = await call('POST', `/api/map:upload?bookId=${book.id}&ext=png`, { raw: sheet, headers: { 'Content-Type': 'application/octet-stream' } });
    const sheetName = (await sheetUp.json()).result;
    assert.match(sheetName, /^map-\d+\.png$/);
    const served = await call('GET', `/library/${book.id}/${sheetName}`);
    assert.equal(served.status, 200);
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), sheet);
    assert.equal((await call('POST', `/api/map:upload?bookId=${book.id}&ext=gif`, { raw: sheet, headers: { 'Content-Type': 'application/octet-stream' } })).status, 400);
    assert.equal((await api('map:removeImage', book.id)).result, '');
    assert.equal((await call('GET', `/library/${book.id}/${sheetName}`)).status, 404, 'the sheet is gone');
    // a chapter's picture uploads like a cover too, and is served like one
    const figUp = await call('POST', `/api/figure:upload?bookId=${book.id}&ext=png`, { raw: sheet, headers: { 'Content-Type': 'application/octet-stream' } });
    const figName = (await figUp.json()).result;
    assert.match(figName, /^fig-\d+\.png$/);
    const figServed = await call('GET', `/library/${book.id}/${figName}`);
    assert.equal(figServed.status, 200);
    assert.equal(figServed.headers.get('content-type'), 'image/png');
    assert.equal((await call('POST', `/api/figure:upload?bookId=${book.id}&ext=svg`, { raw: sheet, headers: { 'Content-Type': 'application/octet-stream' } })).status, 400);
    const pages = { pages: [{ id: 'hw-1', title: 'Margin note', createdAt: '2026-10-05T12:00:00.000Z', chapterId: 'ch-1', strokes: [{ id: 's-1', ink: 'ink', width: 4, points: [[10, 10], [40, 30.5]] }] }] };
    assert.equal((await api('json:write', book.id, 'handwriting', pages)).ok, true, 'handwriting is a sidecar like the other rooms');
    assert.deepEqual((await api('json:read', book.id, 'handwriting', { pages: [] })).result, pages);
    assert.equal((await api('json:write', book.id, 'stickies', [{ a: 1 }])).result, true);
    assert.deepEqual((await api('json:read', book.id, 'stickies', null)).result, [{ a: 1 }]);
    assert.equal(typeof (await api('book:writeMeta', book.id, { ...book, title: 'Renamed' })).result, 'string');
    assert.equal((await api('book:readMeta', book.id)).result.title, 'Renamed');
    // today's words: a day whose start fell to zero is mended on the way in and on the way out
    const damaged = { '2026-12-20': { start: 1800, end: 2698 }, '2026-12-28': { start: 0, end: 2698 } };
    await api('book:writeMeta', book.id, { ...book, title: 'Renamed', dailyCounts: damaged });
    assert.deepEqual((await api('book:readMeta', book.id)).result.dailyCounts['2026-12-28'], { start: 2698, end: 2698 });
    assert.deepEqual((await api('library:listBooks')).result.map((b) => b.title), ['Renamed']);
    assert.match((await api('app:version')).result, /\(NEO \d+\.\d+\.\d+\)$/);

    const bad = await api('chapter:read', '../etc', 'passwd');
    assert.equal(bad.status, 500);
    assert.equal(bad.ok, false);
    assert.match(bad.error, /Invalid library name/);
    assert.equal((await api('no:such')).status, 404);

    // the files are where desktop NEO would keep them
    const userDirs = fs.readdirSync(path.join(dataDir, 'users'));
    const libraryDir = path.join(dataDir, 'users', userDirs.find((d) => fs.existsSync(path.join(dataDir, 'users', d, 'NEO Library', book.id))), 'NEO Library');
    assert.equal(fs.readFileSync(path.join(libraryDir, book.id, 'chapters', 'ch-1.html'), 'utf8'), '<p>First words.</p>');
    assert.ok(fs.readFileSync(path.join(libraryDir, '_catalog.txt'), 'utf8').includes('Renamed'));
  });

  test('covers upload as raw bytes and come back as images, per writer', async () => {
    const book = (await api('book:create', { title: 'Covered' })).result;
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const up = await call('POST', `/api/cover:upload?bookId=${book.id}&ext=png`, { raw: png, headers: { 'Content-Type': 'application/octet-stream' } });
    const fname = (await up.json()).result;
    assert.match(fname, /^cover-\d+\.png$/);
    const img = await call('GET', `/library/${book.id}/${fname}`);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await img.arrayBuffer()), png);
    assert.equal((await call('GET', `/library/${book.id}/book.json`)).status, 404, 'only images are served from a book folder');
    // the bytes went to the bucket under the writer's id; the folder holds the stub in their place
    const userDirs = fs.readdirSync(path.join(dataDir, 'users'));
    const writerId = userDirs.find((d) => fs.existsSync(path.join(dataDir, 'users', d, 'NEO Library', book.id)));
    assert.deepEqual(bucketObjects.get(`images/${writerId}/${book.id}/${fname}`), png, 'the bucket has the cover');
    assert.equal(fs.readFileSync(path.join(dataDir, 'users', writerId, 'NEO Library', book.id, fname), 'utf8'), 'neo-image-in-bucket\n', 'the folder has the stub');
    // the download puts the cover back in the stub's place
    const JSZip = require('jszip');
    const zip = await JSZip.loadAsync(Buffer.from(await (await call('GET', '/library.zip')).arrayBuffer()));
    assert.deepEqual(await zip.file(`${book.id}/${fname}`).async('nodebuffer'), png, 'the zip carries the picture');
    const gif = await call('POST', `/api/cover:upload?bookId=${book.id}&ext=gif`, { raw: png, headers: { 'Content-Type': 'application/octet-stream' } });
    assert.equal(gif.status, 400);
    assert.equal((await api('cover:remove', book.id)).result, true);
    assert.equal((await call('GET', `/library/${book.id}/${fname}`)).status, 404);
  });

  test('the whole library downloads as the desktop folder, zipped', async () => {
    const res = await call('GET', '/library.zip');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/zip');
    assert.match(res.headers.get('content-disposition'), /attachment; filename="NEO Library.zip"/);
    const JSZip = require('jszip');
    const zip = await JSZip.loadAsync(Buffer.from(await res.arrayBuffer()));
    assert.ok(zip.file('library.json'), 'library.json is in it');
    assert.ok(Object.keys(zip.files).some((n) => /^book-hosted-book-.*\/chapters\/ch-1\.html$/.test(n)), 'and the chapters');
    const signedIn = cookie;
    cookie = '';
    assert.equal((await call('GET', '/library.zip')).status, 401);
    cookie = signedIn;
  });

  test('manuscripts upload as raw bytes and come back split into chapters', async () => {
    const upload = async (name, bytes) => {
      const res = await call('POST', '/api/import:upload?name=' + encodeURIComponent(name), { raw: bytes, headers: { 'Content-Type': 'application/octet-stream' } });
      return { status: res.status, ...(await res.json()) };
    };
    const prose = (chapter) => chapter.paras.filter((p) => p.text).map((p) => p.text);

    const txt = await upload('Short Story.txt', Buffer.from('Chapter 1\n\nIt began.\n\nChapter 2\n\nIt ended.', 'utf8'));
    assert.equal(txt.status, 200);
    assert.equal(txt.ok, true);
    assert.equal(txt.result.name, 'Short Story');
    assert.equal(txt.result.chapters.length, 2);
    assert.deepEqual(prose(txt.result.chapters[0]), ['It began.']);
    assert.deepEqual(prose(txt.result.chapters[1]), ['It ended.']);

    const md = await upload('draft.md', Buffer.from('# Chapter 1\n\nShe knocked.\n\n# Chapter 2\n\nNobody came.', 'utf8'));
    assert.equal(md.result.chapters.length, 2);
    assert.deepEqual(md.result.chapters.map((c) => c.title), ['', ''], 'NEO numbers chapters itself');
    assert.deepEqual(prose(md.result.chapters[1]), ['Nobody came.']);

    // a .docx built here: two paragraphs, one italic run
    const JSZip = require('jszip');
    const zip = new JSZip();
    zip.file('word/document.xml', '<?xml version="1.0"?><w:document xmlns:w="w"><w:body>'
      + '<w:p><w:r><w:t>She spoke </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>softly</w:t></w:r><w:r><w:t>.</w:t></w:r></w:p>'
      + '<w:p><w:r><w:t>He did not hear.</w:t></w:r></w:p>'
      + '</w:body></w:document>');
    const docx = await upload('Quiet.docx', await zip.generateAsync({ type: 'nodebuffer' }));
    assert.equal(docx.status, 200);
    assert.equal(docx.result.name, 'Quiet');
    assert.deepEqual(prose(docx.result.chapters[0]), ['She spoke *softly*.', 'He did not hear.']);

    // what the server refuses, and how: the page turns these into { name, error }
    const notZip = await upload('broken.docx', Buffer.from('this is not a zip'));
    assert.equal(notZip.status, 500);
    assert.equal(notZip.ok, false);
    assert.equal(typeof notZip.error, 'string');
    const logs = fs.readdirSync(path.join(dataDir, 'users')).map((u) => path.join(dataDir, 'users', u, 'NEO Library', 'neo-errors.log')).filter((f) => fs.existsSync(f));
    assert.ok(logs.some((f) => fs.readFileSync(f, 'utf8').includes('[import]')), 'the failure is in the writer\'s own error log');
    assert.equal((await upload('cover.png', Buffer.from([1, 2, 3]))).status, 400);
    assert.equal((await upload('', Buffer.from('x'))).status, 400);
    const signedIn = cookie;
    cookie = '';
    assert.equal((await upload('a.txt', Buffer.from('x'))).status, 401, 'strangers may not use the parser');
    cookie = signedIn;
  });

  test('a book deleted from the page lands in the writer\'s Trash', async () => {
    const book = (await api('book:create', { title: 'Trashed' })).result;
    assert.equal((await api('book:delete', book.id)).result, true);
    assert.equal((await api('book:readMeta', book.id)).result, null);
  });

  test('secrets, spellcheck and the error log answer', async () => {
    assert.equal((await api('secret:has', 'openai')).result, false);
    assert.equal((await api('secret:set', 'openai', 'sk-abc')).result, true);
    assert.equal((await api('secret:has', 'openai')).result, true);
    assert.equal((await api('secret:set', 'bad name!', 'x')).status, 500);
    const checked = await api('spell:check', ['writing', 'wrtiing']);
    assert.deepEqual(checked.result, { writing: true, wrtiing: false });
    assert.equal((await api('spell:setLanguage', 'xx')).result, false);
    assert.equal((await api('spell:setLanguage', 'en-GB')).result, true);
    assert.equal((await api('log:error', 'the page hiccuped')).result, true);
  });

  test('the interface language is the writer\'s choice, saved for next time', async () => {
    assert.equal((await api('settings:language', 'fr-CA')).result, 'fr-CA');
    const html = await (await call('GET', '/')).text();
    assert.ok(html.includes('"locale":"fr-CA"'));
    assert.equal((await api('settings:language', 'en')).result, 'en');
  });

  test('the owner sees every account on /admin and can remove one, whose library is zipped and kept', async () => {
    const owner = cookie;
    const page = await call('GET', '/admin');
    assert.equal(page.status, 200, 'the oldest account is the owner');
    const html = await page.text();
    assert.ok(html.includes('w@example.com') && html.includes('two@example.com'), 'both accounts listed');
    assert.match(html, /<td class="num">\d+<\/td>/, 'the counts are there');
    const other = await call('POST', '/auth/login', { body: { email: 'two@example.com', password: 'longenough' } });
    assert.equal(other.status, 200);
    cookie = other.headers.get('set-cookie').split(';')[0];
    assert.equal((await call('GET', '/admin')).status, 404, 'anyone else: nothing to see');
    assert.equal((await call('POST', '/admin/remove', { raw: 'userId=x&confirm=x', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status, 404);
    const two = await api('library:read');
    assert.equal(two.status, 200);
    cookie = owner;
    const ids = Object.fromEntries([...html.matchAll(/name="userId" value="([^"]+)"[\s\S]*?aria-label="type ([^ ]+) to confirm"/g)].map((m) => [m[2], m[1]]));
    assert.ok(ids['two@example.com'], 'the form names the account');
    const form = (body) => call('POST', '/admin/remove', { raw: body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal((await form(`userId=${ids['two@example.com']}&confirm=wrong@example.com`)).status, 400, 'the address must be typed back');
    const me = (await call('GET', '/')).status === 200 && [...html.matchAll(/name="userId" value="([^"]+)"/g)].map((m) => m[1]).find((id) => id !== ids['two@example.com']);
    assert.ok(!me, 'the owner has no remove form of their own');
    const removed = await form(`userId=${ids['two@example.com']}&confirm=TWO%40example.com`);
    assert.equal(removed.status, 302);
    assert.match(removed.headers.get('location'), /^\/admin\?notice=Removed/);
    const after = await (await call('GET', '/admin')).text();
    assert.ok(after.includes('w@example.com') && !after.includes('two@example.com'), 'gone from the list');
    assert.equal(await app.users.findByEmail('two@example.com'), null, 'the account is gone (a sign-in attempt here would count against the throttle test below)');
    const kept = fs.readdirSync(path.join(dataDir, 'removed'));
    assert.ok(kept.some((f) => f.endsWith('.zip')), 'the library was zipped first');
    assert.ok(kept.some((f) => !f.endsWith('.zip') && fs.existsSync(path.join(dataDir, 'removed', f, 'NEO Library'))), 'the folder moved under removed/');
    assert.ok(!fs.existsSync(path.join(dataDir, 'users', ids['two@example.com'])), 'and left users/');
  });

  test('wrong passwords are counted and the throttle closes the door', async () => {
    cookie = '';
    for (let i = 0; i < 10; i++) {
      const res = await call('POST', '/auth/login', { body: { email: 'two@example.com', password: 'nope-nope' } });
      assert.equal(res.status, 401);
    }
    const blocked = await call('POST', '/auth/login', { body: { email: 'two@example.com', password: 'longenough' } });
    assert.equal(blocked.status, 429);
    const other = await call('POST', '/auth/login', { body: { email: 'w@example.com', password: 'longenough' }, headers: { 'X-Forwarded-For': '10.0.0.9' } });
    assert.equal(other.status, 429, 'the IP is throttled too, and a forwarded address is not believed without a trusted proxy');
  });

  test('with email off, a forgotten password has nowhere to go', async () => {
    assert.equal(app.mailer.enabled, false);
    const res = await call('POST', '/auth/forgot', { body: { email: 'w@example.com' } });
    assert.equal(res.status, 503);
    assert.equal((await call('GET', '/auth/verify?token=junk')).headers.get('location'), '/login?notice=link-expired');
  });

  test('signing out clears the cookie', async () => {
    const first = await call('POST', '/auth/signup', { body: { email: 'three@example.com', password: 'longenough', invite: 'come-in' } });
    cookie = first.headers.get('set-cookie').split(';')[0];
    assert.equal((await api('library:read')).ok, true);
    const out = await call('POST', '/auth/logout');
    assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
  });

  test('a published page is served to anyone with the link, and only its owner can take it down', async () => {
    const html = '<!doctype html><html><head><title>Wool</title></head><body><p>Once.</p></body></html>';
    const bookId = 'book-shared';                    // a page is a snapshot; the book need not still be on the shelf
    const share = (await api('share:publish', bookId, null, 'Wool', html)).result;
    assert.match(share.token, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(share.chapterId, '');
    const listed = (await api('share:list', bookId)).result;
    assert.equal(listed.length, 1);
    assert.equal(listed[0].token, share.token);
    const saved = cookie;
    cookie = '';
    const page = await call('GET', '/s/' + share.token);
    assert.equal(page.status, 200, 'no sign-in needed');
    assert.equal(await page.text(), html);
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
    assert.equal(page.headers.get('x-robots-tag'), 'noindex');
    assert.equal((await call('GET', '/s/' + share.token.slice(1) + 'x')).status, 404, 'a token off by one is nothing');
    assert.equal((await call('GET', '/s/%2e%2e%2flogin')).status, 404, 'a token is letters and digits only');
    cookie = saved;
    const refused = await api('share:publish', bookId, null, 'Wool', '<p>not a page</p>');
    assert.match(refused.error, /whole web page/);
    const again = (await api('share:publish', bookId, 'ch-1', 'Holston', html.replace('Once.', 'Twice.'))).result;
    assert.notEqual(again.token, share.token, 'a chapter has its own link');
    assert.equal((await api('share:list', bookId)).result.length, 2);
    assert.equal((await api('share:remove', share.token)).result, true);
    assert.equal((await call('GET', '/s/' + share.token)).status, 404, 'taken down');
    assert.equal((await api('share:remove', share.token)).result, false);
  });

  test('a phone widget pairs by a typed code and then reads the stats, and nothing else, with its token', async () => {
    const book = (await api('book:create', { title: 'Counted' })).result;
    await api('book:writeMeta', book.id, { ...book, wordCount: 1200, wordGoal: 50000, dailyCounts: { '2026-12-28': { start: 900, end: 1200 } } });
    await api('library:write', { ...(await api('library:read')).result, dailyGoal: 500, dayEndsAt: 4 });
    const saved = cookie;
    cookie = '';
    // the widget, with no cookie: a code to show, then asking until it is typed
    const started = await (await call('GET', '/widget/pair', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).json();
    assert.match(started.result.code, /^[A-Z2-9]{6}$/);
    const claim = (secret, headers) => call('GET', '/widget/claim?secret=' + encodeURIComponent(secret), { headers });
    assert.equal((await (await claim(started.result.secret)).json()).result.status, 'pending');
    assert.equal((await (await claim('nope')).json()).result.status, 'expired');
    assert.equal((await call('GET', '/widget/stats', { headers: { Authorization: 'Bearer ' + 'a'.repeat(32) } })).status, 401, 'no token, no numbers');
    cookie = saved;
    assert.equal((await api('widget:pair', 'ZZZZZZ')).result, false);
    assert.equal((await api('widget:pair', started.result.code.toLowerCase())).result, true, 'the writer types it, loosely');
    cookie = '';
    const claimed = (await (await claim(started.result.secret, { 'X-Neo-Widget': 'Writer iPhone' })).json()).result;
    assert.equal(claimed.status, 'paired');
    assert.match(claimed.token, /^[A-Za-z0-9_-]{32}$/);
    const stats = await call('GET', '/widget/stats', { headers: { Authorization: 'Bearer ' + claimed.token } });
    assert.equal(stats.status, 200);
    const { result } = await stats.json();
    assert.equal(result.dailyGoal, 500);
    assert.equal(result.dayEndsAt, 4);
    const counted = result.books.find((b) => b.id === book.id);
    assert.deepEqual(counted, { id: book.id, title: 'Counted', modified: counted.modified, wordCount: 1200, wordGoal: 50000, dailyCounts: { '2026-12-28': { start: 900, end: 1200 } } });
    assert.ok(result.books.every((b) => !('chapterOrder' in b) && !('chapters' in b)), 'numbers only');
    cookie = saved;
    const listed = (await api('widget:list')).result;
    assert.equal(listed.length, 1);
    assert.equal(listed[0].label, 'Writer iPhone');
    assert.equal((await api('widget:remove', listed[0].id)).result, true);
    cookie = '';
    assert.equal((await call('GET', '/widget/stats', { headers: { Authorization: 'Bearer ' + claimed.token } })).status, 401, 'unpaired: the widget asks for a new code');
    cookie = saved;
  });

  test('Export → PDF goes to the printer when there is one, and says so to the page', async () => {
    const book = '<!DOCTYPE html><html><head><title>A Book</title></head><body><section class="chapter"><p>Words.</p></section></body></html>';
    const print = (body, query = '') => call('POST', '/api/export:pdf' + query, { raw: body, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    assert.match(await (await call('GET', '/')).text(), /"print":false/, 'without a printer the bridge opens the print view');
    assert.match(await (await call('GET', '/')).text(), /"pages":\{"trims":\[\{"value":"5\.5x8\.5"[^\]]*"contentWidthIn":4,/, 'the page learns the trims\' geometry for the page count, printer or not');
    const pretext = await call('GET', '/vendor/pretext/layout.js');
    assert.equal(pretext.status, 200);
    assert.match(pretext.headers.get('content-type'), /javascript/);
    assert.equal((await call('GET', '/vendor/../server.js')).status, 404, 'nothing above vendor/ is served');
    assert.equal((await api('print:settings')).status, 200, 'the choices can still be read');
    assert.equal((await print(book)).status, 503, 'and the route says there is none');

    printer.enabled = true;
    try {
      assert.match(await (await call('GET', '/')).text(), /"print":\{"trims":\[\{"value":"5\.5x8\.5"/, 'with one, the page is told the choices');
      assert.deepEqual((await api('print:settings')).result, { trim: '5.5x8.5', scene: 'asterisks' }, 'the defaults before any choice');
      assert.deepEqual((await api('print:settings', { trim: '6x9', scene: 'ornament', other: 'ignored' })).result, { trim: '6x9', scene: 'ornament' }, 'a choice is kept');
      assert.deepEqual((await api('print:settings', { trim: 'tabloid' })).result, { trim: '5.5x8.5', scene: 'ornament' }, 'an unknown trim falls back, the rest stays');
      assert.deepEqual((await api('print:settings', { trim: 'a5' })).result, { trim: 'a5', scene: 'ornament' });
      const res = await print(book, '?trim=6x9');
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'application/pdf');
      assert.equal(res.headers.get('x-neo-pages'), '12');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(await res.text(), '%PDF-1.4 stand-in');
      assert.equal(printer.calls.length, 1);
      assert.equal(printer.calls[0].html, book, 'the document goes up as it is');
      assert.deepEqual(printer.calls[0].opts, { lang: 'en', trim: '6x9', scene: 'ornament' }, 'with the writer\'s language, the trim sent along and the saved scene break');
      await print(book);
      assert.deepEqual(printer.calls[1].opts, { lang: 'en', trim: 'a5', scene: 'ornament' }, 'nothing sent along: the saved choices');
      await print(book, '?trim=tabloid&scene=none');
      assert.deepEqual(printer.calls[2].opts, { lang: 'en', trim: '5.5x8.5', scene: 'asterisks' }, 'unknown names fall back on the defaults rather than reaching the printer');
      await print(book, '?layout=sheet&trim=6x9');
      assert.deepEqual(printer.calls[3].opts, { lang: 'en', layout: 'sheet' }, 'a sheet goes up with its own page and none of the book choices');
      await print(book, '?layout=poster');
      assert.deepEqual(printer.calls[4].opts, { lang: 'en', trim: 'a5', scene: 'ornament' }, 'an unknown layout is a book');
      assert.equal((await print('not a document')).status, 400);
      const signedIn = cookie;
      cookie = '';
      assert.equal((await print(book)).status, 401);
      cookie = signedIn;
    } finally {
      printer.enabled = false;
    }
  });

  test('the backup sweep zips every writer\'s library and sends each zip to the bucket', async () => {
    const put = bucketPuts;
    await app.backupEveryone();
    const users = fs.readdirSync(path.join(dataDir, 'users'));
    const withLibrary = users.filter((u) => fs.existsSync(path.join(dataDir, 'users', u, 'NEO Library')));
    assert.ok(withLibrary.length >= 1);
    for (const u of withLibrary) {
      const files = fs.readdirSync(path.join(dataDir, 'users', u, 'NEO Library', 'Backups')).sort();
      assert.equal(files.filter((f) => f.endsWith('.zip')).length, 1);
      assert.equal(files.filter((f) => f.endsWith('.zip.offsite')).length, 1, 'marked as copied');
      assert.ok(put.some((p) => p.key.startsWith(`${u}/neo-backup-`) && p.key.endsWith('.zip') && p.type === 'application/zip' && p.size > 0), `${u} was sent`);
    }
    assert.equal(put.filter((p) => !p.key.startsWith('images/')).length, withLibrary.length);
  });
});
