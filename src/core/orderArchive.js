'use strict';
// CLOSED ORDERS LEAVE state.json (QA review Phase 4, 8 Oct).
//
// Every order ever made stayed in state.json — 108 orders were 691 KB of the
// 1.6 MB file on 7 Oct, and the whole file is rewritten on every change. An
// order that is closed (placed, cancelled, expired, rejected) and older than
// KEEP_DAYS has nothing left to do in the live state: nobody approves it, no
// cart waits on it. It moves to Postgres (bot_orders_archive, created here when
// missing; migrations/008 is the record), or — with the database down — to
// DATA_DIR/orders-archive.jsonl, and is removed from state only once it is
// safely written. The dashboard reads both (core/dashboardData).

const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');

const db = () => require('./kb/db');
const KEEP_DAYS = Number(process.env.ORDER_ARCHIVE_DAYS || 30);
const CLOSED = new Set(['confirmed', 'cancelled', 'expired', 'rejected']);
const file = () => path.join(config.dataDir, 'orders-archive.jsonl');

let tableReady = false;
async function ensureTable() {
  if (tableReady) return true;
  if (!db().configured()) return false;
  const r = await db().query(
    `CREATE TABLE IF NOT EXISTS bot_orders_archive (
       id          text PRIMARY KEY,
       chat_id     text,
       status      text,
       created_at  timestamptz,
       closed_at   timestamptz,
       data        jsonb NOT NULL,
       archived_at timestamptz NOT NULL DEFAULT now()
     );
     CREATE INDEX IF NOT EXISTS bot_orders_archive_created ON bot_orders_archive (created_at DESC);`,
    undefined,
    null,
  );
  tableReady = Boolean(r);
  return tableReady;
}

const closedAt = (o) => o.confirmedAt || o.decidedAt || o.cancelledAt || o.updatedAt || o.createdAt || null;

// Which orders are due to leave: closed, and quiet for KEEP_DAYS.
function due(now = Date.now(), days = KEEP_DAYS) {
  const cutoff = now - days * 86400000;
  return store.orders().filter((o) => o && CLOSED.has(o.status) && Date.parse(closedAt(o) || 0) < cutoff);
}

// Move them. -> { moved, where }
async function run({ now = Date.now(), days = KEEP_DAYS } = {}) {
  const list = due(now, days);
  if (!list.length) return { moved: 0, where: null };
  let where = 'file';
  if (await ensureTable()) {
    let ok = true;
    for (const o of list) {
      const r = await db().query(
        `INSERT INTO bot_orders_archive (id, chat_id, status, created_at, closed_at, data) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, closed_at = EXCLUDED.closed_at, data = EXCLUDED.data`,
        [o.id, o.chatId || null, o.status, o.createdAt || null, closedAt(o), JSON.stringify(o)],
        null,
      );
      if (!r) {
        ok = false;
        break;
      }
    }
    where = ok ? 'database' : 'file';
  }
  if (where === 'file') {
    try {
      fs.mkdirSync(path.dirname(file()), { recursive: true });
      fs.appendFileSync(file(), list.map((o) => JSON.stringify(o)).join('\n') + '\n');
    } catch (e) {
      store.log('orders', 'archive not written, orders kept in state: ' + String((e && e.message) || e).slice(0, 80));
      return { moved: 0, where: null };
    }
  }
  // Only now, with every one of them safely written somewhere else.
  const ids = new Set(list.map((o) => o.id));
  const all = store.orders();
  for (let i = all.length - 1; i >= 0; i--) if (ids.has(all[i].id)) all.splice(i, 1);
  store.save();
  store.log('orders', `${list.length} closed order(s) older than ${days} days moved to the archive (${where})`);
  return { moved: list.length, where };
}

// Archived orders created since `sinceIso` (or all), newest first.
async function list({ since = null, limit = 5000 } = {}) {
  const out = new Map();
  if (await ensureTable()) {
    const r = await db().query(
      'SELECT data FROM bot_orders_archive WHERE ($1::timestamptz IS NULL OR created_at >= $1) ORDER BY created_at DESC LIMIT $2',
      [since, limit],
      null,
    );
    for (const row of (r && r.rows) || []) {
      const o = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
      if (o && o.id) out.set(o.id, o);
    }
  }
  try {
    for (const line of fs.readFileSync(file(), 'utf8').split('\n')) {
      if (!line) continue;
      try {
        const o = JSON.parse(line);
        if (o && o.id && !out.has(o.id) && (!since || String(o.createdAt || '') >= since)) out.set(o.id, o);
      } catch (_) {
        /* a torn line */
      }
    }
  } catch (_) {
    /* no file yet */
  }
  return [...out.values()].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

// One order by id, wherever it is now.
async function find(id) {
  const live = store.orders().find((o) => o.id === id);
  if (live) return live;
  if (await ensureTable()) {
    const r = await db().query('SELECT data FROM bot_orders_archive WHERE id = $1', [id], null);
    if (r && r.rows[0]) return typeof r.rows[0].data === 'string' ? JSON.parse(r.rows[0].data) : r.rows[0].data;
  }
  return (await list()).find((o) => o.id === id) || null;
}

module.exports = { run, due, list, find, KEEP_DAYS, _reset: () => (tableReady = false) };
