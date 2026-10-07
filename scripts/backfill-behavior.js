'use strict';
// BACKFILL CUSTOMER HABITS from what already happened (founder, 7 Oct:
// "backfill habits from past chats and orders").
//
//   node scripts/backfill-behavior.js            -> dry run: counts only
//   node scripts/backfill-behavior.js --write    -> writes the events
//
// Reads, never changes: the chat log (SHARED_DIR/chats.jsonl and the rotated
// chats.1.jsonl), the part enquiries and placed orders in state.json, and the
// hand-offs in bot_escalations. Each becomes the event core/behavior records
// live, at its ORIGINAL time, marked data.backfill = true.
//
// Safe to run again: earlier backfill rows are deleted first, and nothing at
// or after the first live event is taken, so no event is ever counted twice.
// Needs the database (the events table is Postgres).

const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const store = require('../src/store');
const db = require('../src/core/kb/db');
const behavior = require('../src/core/behavior');

const WRITE = process.argv.includes('--write');
const KEEP_MS = behavior.KEEP_DAYS * 86400000;

function readJsonl(file) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch (_) {
          return null;
        }
      })
      .filter(Boolean);
  } catch (_) {
    return [];
  }
}

async function main() {
  if (!db.configured()) throw new Error('no database configured (KB_DATABASE_URL / DATABASE_URL) — the events table is Postgres');
  if (!(await behavior.ensureTable())) throw new Error('database not reachable');

  // Live events start here; the backfill stays before it.
  const first = await db.query("SELECT min(at) AS at FROM bot_customer_events WHERE NOT (data ? 'backfill')", [], null);
  const cutoff = first && first.rows[0] && first.rows[0].at ? Date.parse(first.rows[0].at) : Date.now();
  const since = Date.now() - KEEP_MS;
  const inWindow = (at) => {
    const t = Date.parse(at);
    return Number.isFinite(t) && t >= since && t < cutoff;
  };
  const rows = [];
  const add = (type, at, facts) => {
    const { phone, accountId, chatId, ...data } = facts;
    let p = behavior.norm(phone);
    const acct = Number(accountId) > 0 ? Number(accountId) : null;
    if (p && behavior.isStaff(p)) p = null;
    if (!p && !acct) return;
    rows.push({ phone: p, accountId: acct, type, chatId: chatId || null, data: { ...data, backfill: true }, at: new Date(at).toISOString() });
  };

  // 1. messages
  const dir = config.sharedDir;
  const chatRows = [...readJsonl(path.join(dir, 'chats.1.jsonl')), ...readJsonl(path.join(dir, 'chats.jsonl'))];
  const seen = new Set();
  for (const e of chatRows) {
    if (e.dir !== 'in' || (e.bot && e.bot !== 'customer') || !e.phone || !inWindow(e.at)) continue;
    const k = e.id || e.at + '|' + e.phone;
    if (seen.has(k)) continue;
    seen.add(k);
    add('message', e.at, behavior.messageFacts(e));
  }
  // 2. part enquiries
  for (const q of store.load().inquiries || []) {
    if (!q || !inWindow(q.at)) continue;
    add('part_enquiry', q.at, { phone: q.customer, chatId: q.chatId, partNo: q.partNo, item: String(q.item || '').slice(0, 80), qty: Number(q.qty) || 1, outcome: q.outcome });
  }
  // 3. placed orders
  for (const o of store.orders ? store.orders() : []) {
    if (!o || o.status !== 'confirmed') continue;
    const at = o.confirmedAt || o.createdAt;
    if (!inWindow(at)) continue;
    add('order_placed', at, behavior.orderFacts(o));
  }
  // 4. hand-offs to a person
  const esc = await db.query('SELECT customer_id, conversation_id, reason, created_at FROM bot_escalations WHERE created_at > $1', [new Date(since).toISOString()], null);
  for (const r of (esc && esc.rows) || []) {
    const at = new Date(r.created_at).toISOString();
    if (!inWindow(at)) continue;
    const phone = /^\+?\d{10,13}$/.test(String(r.customer_id || '')) ? r.customer_id : r.conversation_id;
    add('escalation', at, { phone, chatId: r.conversation_id || null, reason: r.reason || null });
  }

  const byType = {};
  for (const r of rows) byType[r.type] = (byType[r.type] || 0) + 1;
  const customers = new Set(rows.map((r) => r.phone || 'acct:' + r.accountId));
  console.log(`backfill window: ${new Date(since).toISOString().slice(0, 10)} to ${new Date(cutoff).toISOString().slice(0, 16)} (first live event)`);
  console.log('events:', JSON.stringify(byType), '| customers:', customers.size);
  if (!WRITE) {
    console.log('dry run — nothing written. Run again with --write.');
    return;
  }

  const del = await db.query("DELETE FROM bot_customer_events WHERE data ? 'backfill'", [], null);
  console.log('earlier backfill rows removed:', del ? del.rowCount : 0);
  // Live rows for a number that counts as staff now (a list grew since).
  const phones = await db.query('SELECT DISTINCT phone FROM bot_customer_events WHERE phone IS NOT NULL', [], null);
  const staff = ((phones && phones.rows) || []).map((r) => r.phone).filter((p) => behavior.isStaff(p));
  if (staff.length) {
    const gone = await db.query('DELETE FROM bot_customer_events WHERE phone = ANY($1) AND account_id IS NULL', [staff], null);
    await db.query('UPDATE bot_customer_events SET phone = NULL WHERE phone = ANY($1)', [staff], null);
    console.log(`staff numbers' rows removed: ${gone ? gone.rowCount : 0} (${staff.length} number(s))`);
  }
  let written = 0;
  for (let i = 0; i < rows.length; i += 400) {
    const chunk = rows.slice(i, i + 400);
    const params = [];
    const values = chunk.map((r, j) => {
      params.push(r.phone, r.accountId, r.type, r.chatId, JSON.stringify(r.data), r.at);
      const b = j * 6;
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6})`;
    });
    const res = await db.query(`INSERT INTO bot_customer_events (phone, account_id, type, chat_id, data, at) VALUES ${values.join(',')}`, params, null);
    if (!res) throw new Error(`insert failed after ${written} rows — run again (it starts clean)`);
    written += res.rowCount;
  }
  console.log('written:', written);
}

main()
  .then(() => db.close && db.close())
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('backfill failed:', e.message);
    process.exit(1);
  });
