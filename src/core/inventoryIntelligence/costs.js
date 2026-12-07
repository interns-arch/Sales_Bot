'use strict';
// M18 — purchase cost per part (CONFIDENTIAL: Super Admin only).
//
// SOURCE (founder, 7 Dec): the portal's own purchase cost, `base_price` on the
// allocations of a priced check (`commercialAnalyze`). It is taken from the
// checks the bot ALREADY makes when it quotes a customer — one fire-and-forget
// line in dealerPortal.js — so no extra portal call is made and no extra
// enquiry row is added on the portal. A part nobody asked about has no cost
// until someone does, or until a person enters one.
//
// A cost a person enters is the policy 'unit_cost' (inv_policies; part, brand,
// supplier or global scope) and wins over the portal's.
//
// Capture rules (like M2 events): nothing unless INVENTORY_INTELLIGENCE_ENABLED
// and INVENTORY_COST_CAPTURE_ENABLED; never throws, never waits; a small capped
// queue written by a timer; one row per part per day (latest of the day kept).
// The cost is never logged, never put on a line, never sent anywhere.

const cfg = require('./config');
const { partKey } = require('./parts');

const MAX_QUEUE = 2000;
const EVERY_MS = 10000;
const queue = new Map(); // 'KEY|day' -> { part_key, day, unit_cost, seen_n }
const stats = { seen: 0, written: 0, dropped: 0, failed: 0, lastWriteAt: null };
let timer = null;
let queryFn = null;

const round2 = (v) => Math.round(v * 100) / 100;
const istDay = (t) => new Date(t + 5.5 * 3600e3).toISOString().slice(0, 10);

// One portal row → our cost for one piece: base_price weighted by each
// allocation's qty (the highest when none gives a qty); null when none says.
// (Same reading as core/lossBilling costOf.)
function costOfRow(row) {
  const allocs = (row && (Array.isArray(row.allocations) ? row.allocations : Array.isArray(row.dealers) ? row.dealers : [])) || [];
  const priced = allocs.filter((a) => Number(a.base_price) > 0);
  if (priced.length) {
    const qty = priced.reduce((s, a) => s + (Number(a.qty) || 0), 0);
    if (qty > 0) return round2(priced.reduce((s, a) => s + Number(a.base_price) * (Number(a.qty) || 0), 0) / qty);
    return Math.max(...priced.map((a) => Number(a.base_price)));
  }
  if (row && Number(row.base_price) > 0) return Number(row.base_price);
  return null;
}

// rows of a commercial-analyze answer → [{ part_key, unit_cost }] (pure)
function fromRows(rows) {
  const out = [];
  for (const r of rows || []) {
    const k = partKey(r && r.part_no);
    const c = costOfRow(r);
    if (k && c > 0) out.push({ part_key: k, unit_cost: c });
  }
  return out;
}

// THE HOOK (dealerPortal.commercialAnalyze). Returns at once; never throws.
function seen(rows, now = Date.now()) {
  try {
    if (!cfg.costCapture()) return 0;
    const day = istDay(now);
    let n = 0;
    for (const c of fromRows(rows)) {
      const k = c.part_key + '|' + day;
      const had = queue.get(k);
      if (!had && queue.size >= MAX_QUEUE) {
        stats.dropped++;
        continue;
      }
      queue.set(k, { part_key: c.part_key, day, unit_cost: c.unit_cost, seen_n: (had ? had.seen_n : 0) + 1 });
      n++;
    }
    stats.seen += n;
    if (n) schedule();
    return n;
  } catch (_) {
    return 0;
  }
}

function db() {
  if (queryFn) return queryFn;
  try {
    const kb = require('../kb/db');
    if (!kb.configured() || !kb.ok()) return null;
    return (text, params) => kb.pool().query(text, params);
  } catch (_) {
    return null;
  }
}

function schedule() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    drain().catch(() => {});
  }, EVERY_MS);
  if (timer.unref) timer.unref();
}

async function writeBatch(q, rows) {
  if (!rows.length) return 0;
  const r = await q(
    `INSERT INTO inv_part_costs (part_key, source, day, unit_cost, seen_n)
     SELECT part_key, 'portal_base_price', day, unit_cost, seen_n
       FROM jsonb_to_recordset($1::jsonb) AS x(part_key text, day date, unit_cost numeric, seen_n int)
     ON CONFLICT (part_key, source, day) DO UPDATE
       SET unit_cost = EXCLUDED.unit_cost, seen_n = inv_part_costs.seen_n + EXCLUDED.seen_n, observed_at = now()`,
    [JSON.stringify(rows)],
  );
  return (r && (r.rowCount != null ? r.rowCount : r.affectedRows)) || rows.length;
}

async function drain() {
  if (!queue.size) return 0;
  const q = db();
  if (!q) return 0; // kept for the next try; the queue is capped
  const rows = [...queue.values()];
  queue.clear();
  try {
    const n = await writeBatch(q, rows);
    stats.written += n;
    stats.lastWriteAt = new Date().toISOString();
    return n;
  } catch (_) {
    stats.failed++;
    return 0; // a record, never a gate: dropped, the next check of the part brings it again
  }
}

// The cost to use per part: a person's 'unit_cost' policy, else the newest portal cost.
// keys: [{ part_key, brand?, supplier?, cls? }]; pol: policies.load() map.
// -> Map part_key -> { unit_cost, source: 'entered' | 'portal', day?, scope? } (absent: no cost known)
async function latest(query, keys, pol) {
  const policies = require('./policies');
  const out = new Map();
  const parts = [...new Set(keys.map((k) => k.part_key))];
  const portal = new Map();
  if (parts.length) {
    const r = await query(
      `SELECT DISTINCT ON (part_key) part_key, unit_cost, day::text AS day FROM inv_part_costs
        WHERE part_key = ANY($1::text[]) ORDER BY part_key, day DESC`,
      [parts],
    );
    for (const x of (r && r.rows) || []) portal.set(x.part_key, { unit_cost: Number(x.unit_cost), day: x.day });
  }
  for (const k of keys) {
    const entered = policies.resolve(pol, 'unit_cost', { part: k.part_key, supplier: k.supplier, brand: k.brand, cls: k.cls });
    const v = entered && Number(entered.value && typeof entered.value === 'object' ? entered.value.value : entered.value);
    if (v > 0) out.set(k.part_key, { unit_cost: v, source: 'entered', scope: entered.scope });
    else if (portal.has(k.part_key)) out.set(k.part_key, { ...portal.get(k.part_key), source: 'portal' });
  }
  return out;
}

module.exports = {
  seen,
  drain,
  writeBatch,
  latest,
  fromRows,
  costOfRow,
  stats: () => ({ ...stats, inQueue: queue.size }),
  _setQuery: (q) => (queryFn = q),
  _reset: () => {
    queue.clear();
    if (timer) clearTimeout(timer);
    timer = null;
  },
};
