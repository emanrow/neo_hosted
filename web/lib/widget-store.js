'use strict';

// Widget tokens: how a Home Screen widget on a writer's phone reads their
// writing stats without their password or cookie. A widget never types a
// secret: it asks the server for a short pairing code, shows it, and the
// writer types that code into NEO (Help → iPhone Widget…). The widget then
// collects a long-lived token, which it alone keeps, and the writer can
// take it away from the same dialog. Nothing here reads a word of a book:
// the token opens GET /widget/stats and nothing else.
//
// Two stores, one contract, as for users and public pages: widgets.json on
// a laptop, a table with Postgres. Every method may return a promise.
//
//   list(userId)              → [{ id, label, createdAt, lastUsedAt }]
//   create(userId, label)     → { id, token }      the token is handed out once; only its hash is kept
//   find(token)               → { id, userId, label } | null, and notes the use
//   remove(userId, id)        → true when something was removed
//   removeAll(userId)         → how many went (an account being removed)
//
// Pairings live in memory (WidgetPairings): a code is good for ten minutes
// and a restart forgets it, which costs the writer one more tap on Pair.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { readJSON, writeJSON } = require('../../library-disk');

const TOKEN = /^[A-Za-z0-9_-]{32}$/;
const newToken = () => crypto.randomBytes(24).toString('base64url');
const isToken = (token) => TOKEN.test(String(token || ''));
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');
const newId = () => 'w-' + crypto.randomBytes(6).toString('hex');
const LABEL_LIMIT = 60;
const cleanLabel = (label) => String(label || 'iPhone widget').replace(/\s+/g, ' ').trim().slice(0, LABEL_LIMIT) || 'iPhone widget';

class JsonWidgetStore {
  /** @param {string} file  widgets.json under the data folder */
  constructor(file) { this.file = file; }

  load() {
    const data = readJSON(this.file, { widgets: [] });
    return Array.isArray(data.widgets) ? data.widgets : [];
  }

  save(widgets) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeJSON(this.file, { widgets });
  }

  list(userId) {
    return this.load().filter((w) => w.userId === userId).map(publicFields);
  }

  create(userId, label) {
    const token = newToken();
    const widgets = this.load();
    widgets.push({ id: newId(), userId, tokenHash: hashToken(token), label: cleanLabel(label), createdAt: new Date().toISOString(), lastUsedAt: null });
    this.save(widgets);
    return { id: widgets[widgets.length - 1].id, token };
  }

  find(token) {
    if (!isToken(token)) return null;
    const hash = hashToken(token);
    const widgets = this.load();
    const found = widgets.find((w) => w.tokenHash === hash);
    if (!found) return null;
    // the last use is bookkeeping for the dialog; a day's precision is plenty and spares the disk
    const today = new Date().toISOString().slice(0, 10);
    if (String(found.lastUsedAt || '').slice(0, 10) !== today) { found.lastUsedAt = new Date().toISOString(); this.save(widgets); }
    return { id: found.id, userId: found.userId, label: found.label };
  }

  remove(userId, id) {
    const widgets = this.load();
    const kept = widgets.filter((w) => !(w.userId === userId && w.id === id));
    if (kept.length === widgets.length) return false;
    this.save(kept);
    return true;
  }

  removeAll(userId) {
    const widgets = this.load();
    const kept = widgets.filter((w) => w.userId !== userId);
    if (kept.length !== widgets.length) this.save(kept);
    return widgets.length - kept.length;
  }
}

class PgWidgetStore {
  constructor(db) { this.db = db; }

  async list(userId) {
    const res = await this.db.query('SELECT id, label, created_at, last_used_at FROM widget_tokens WHERE user_id = $1 ORDER BY created_at', [userId]);
    return res.rows.map(rowFields);
  }

  async create(userId, label) {
    const token = newToken();
    const res = await this.db.query('INSERT INTO widget_tokens (id, user_id, token_hash, label) VALUES ($1, $2, $3, $4) RETURNING id', [newId(), userId, hashToken(token), cleanLabel(label)]);
    return { id: res.rows[0].id, token };
  }

  async find(token) {
    if (!isToken(token)) return null;
    const res = await this.db.query(`
      UPDATE widget_tokens SET last_used_at = now()
       WHERE token_hash = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 day')
      RETURNING id, user_id, label`, [hashToken(token)]);
    const row = res.rows[0] || (await this.db.query('SELECT id, user_id, label FROM widget_tokens WHERE token_hash = $1', [hashToken(token)])).rows[0];
    return row ? { id: row.id, userId: row.user_id, label: row.label } : null;
  }

  async remove(userId, id) {
    return (await this.db.query('DELETE FROM widget_tokens WHERE user_id = $1 AND id = $2', [userId, id])).rowCount > 0;
  }

  async removeAll(userId) {
    return (await this.db.query('DELETE FROM widget_tokens WHERE user_id = $1', [userId])).rowCount;
  }
}

const publicFields = ({ id, label, createdAt, lastUsedAt }) => ({ id, label, createdAt, lastUsedAt: lastUsedAt || null });
const rowFields = (row) => ({ id: row.id, label: row.label, createdAt: new Date(row.created_at).toISOString(), lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : null });

// ---------------------------------------------------------------------
// Pairing: the handshake between a widget that can show a code and a
// writer who can type it. The widget keeps the secret, the writer sees
// only the code, and the server joins the two.
// ---------------------------------------------------------------------

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no 0/O, 1/I/L: the writer reads it off a phone
const CODE_LENGTH = 6;
const PAIRING_TTL_MS = 10 * 60 * 1000;
const PENDING_LIMIT = 2000;                                  // a flood of pair requests cannot grow memory past this

const newCode = () => Array.from(crypto.randomBytes(CODE_LENGTH), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
const newSecret = () => crypto.randomBytes(24).toString('base64url');
/** What a writer types, as the server keeps it: upper case, no spaces or dashes, the look-alikes forgiven. */
const normalizeCode = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/0/g, 'O').replace(/[1IL]/g, 'I').replace(/O/g, 'O');

class WidgetPairings {
  constructor({ ttlMs = PAIRING_TTL_MS, now = Date.now } = {}) {
    this.ttlMs = ttlMs;
    this.now = now;
    this.pending = new Map();   // code -> { secret, userId: null | string, expiresAt }
  }

  sweep() {
    const t = this.now();
    for (const [code, p] of this.pending) if (p.expiresAt <= t) this.pending.delete(code);
  }

  /** A widget asks for a code to show. */
  start() {
    this.sweep();
    if (this.pending.size >= PENDING_LIMIT) throw new Error('Too many widgets are pairing right now; try again in a few minutes');
    let code = newCode();
    while (this.pending.has(code)) code = newCode();
    const pairing = { secret: newSecret(), userId: null, expiresAt: this.now() + this.ttlMs };
    this.pending.set(code, pairing);
    return { code, secret: pairing.secret, expiresAt: new Date(pairing.expiresAt).toISOString() };
  }

  /** The writer types the code into NEO: true when a widget was waiting for it. */
  claim(code, userId) {
    this.sweep();
    const pairing = this.pending.get(normalizeCode(code));
    if (!pairing || pairing.userId) return false;
    pairing.userId = userId;
    return true;
  }

  /**
   * The widget asks whether its code was typed yet.
   * @returns {{ status: 'pending' | 'expired' } | { status: 'paired', userId: string }}  'paired' hands the pairing over and forgets it
   */
  redeem(secret) {
    this.sweep();
    for (const [code, p] of this.pending) {
      if (p.secret !== secret) continue;
      if (!p.userId) return { status: 'pending' };
      this.pending.delete(code);
      return { status: 'paired', userId: p.userId };
    }
    return { status: 'expired' };
  }
}

module.exports = { JsonWidgetStore, PgWidgetStore, WidgetPairings, isToken, normalizeCode, CODE_LENGTH, PAIRING_TTL_MS };
