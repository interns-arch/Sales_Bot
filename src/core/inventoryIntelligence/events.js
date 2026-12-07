'use strict';
// M2 — demand events (docs/inventory-intelligence/IMPLEMENTATION_PLAN.md §3, §5).
//
// The bot's hooks call one of the `on…` functions below. Each builds plain
// event rows and pushes them onto an in-memory queue; a timer writes the queue
// to inv_demand_events. Nothing here can stop, slow or change a WhatsApp reply:
//   - every hook returns at once and never throws,
//   - nothing is queued unless INVENTORY_DEMAND_CAPTURE_ENABLED (and the master
//     switch) is on,
//   - a failed write is retried a few times, then dropped and counted,
//   - the queue is capped, so a database that is down cannot eat memory.
//
// Each event has an idem_key, so writing the same thing twice (a retry, a
// replayed message, the backfill) leaves one row.
//
// customer_ref is 'acct:<portal account id>' or 'ph:<91…>' (a customer's own
// number) — never a name, never a staff number.

const cfg = require('./config');
const { partKey, displayNo } = require('./parts');

const MAX_QUEUE = 5000;
const BATCH = 200;
const EVERY_MS = 5000;
const MAX_TRIES = 5;

const queue = [];
const stats = { queued: 0, written: 0, duplicates: 0, dropped: 0, failedBatches: 0, lastError: null, lastWriteAt: null };
let timer = null;
let draining = null;
let tries = 0;
let queryFn = null; // tests and the backfill pass their own

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};
const iso = (t) => {
  const d = t instanceof Date ? t : new Date(t == null ? Date.now() : t);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
};

// ---------------------------------------------------------------- who

function staff(phone) {
  try {
    return require('../behavior/events').isStaff(phone);
  } catch (_) {
    return false;
  }
}
function phoneOf(v) {
  try {
    return require('../../store').normPhone(String(v || '').replace(/^sim-/, '').split('@')[0]) || null;
  } catch (_) {
    return null;
  }
}
// -> 'acct:123', 'ph:919…', or null
function customerRef({ accountId, phone } = {}) {
  if (Number(accountId) > 0) return 'acct:' + Number(accountId);
  const p = phoneOf(phone);
  if (p && /^91[6-9]\d{9}$/.test(p) && !staff(p)) return 'ph:' + p;
  return null;
}

// ---------------------------------------------------------------- event builders (pure)

// One row, checked. -> row or null (no part number, bad type).
const TYPES = new Set(['enquiry', 'enquiry_answered', 'so_confirmed', 'so_cancelled', 'so_fulfilled', 'stockout']);
function makeEvent({ idemKey, type, source, sourceId, partNo, customer, qty, qtyKnown = true, outcome = null, warehouse = null, attrs = {}, at }) {
  const key = partKey(partNo);
  if (!key || !TYPES.has(type) || !idemKey || !source) return null;
  return {
    idem_key: String(idemKey),
    event_type: type,
    source,
    source_id: sourceId == null ? null : String(sourceId),
    part_key: key,
    part_no: displayNo(partNo),
    customer_ref: customer || null,
    qty: num(qty),
    qty_known: qtyKnown !== false,
    outcome,
    warehouse,
    attrs: attrs || {},
    occurred_at: iso(at),
  };
}

// core/inquiries.record row → enquiry event.
function enquiryEvents(row) {
  if (!row || !row.partNo) return [];
  const ev = makeEvent({
    idemKey: 'enq:' + row.id,
    type: 'enquiry',
    source: 'bot',
    sourceId: row.id,
    partNo: row.partNo,
    customer: customerRef({ phone: row.customer }),
    qty: row.qty,
    outcome: row.outcome || 'unknown',
    attrs: { available: num(row.available), ...(row.partName ? { name: String(row.partName).slice(0, 120) } : {}), ...(row.forCustomer ? { forAgentCustomer: true } : {}) },
    at: row.at,
  });
  return ev ? [ev] : [];
}

// core/enquirySession.close → one 'enquiry_answered' per part answered.
function answeredEvents({ chatId, buyerId, state, lines, at, phone }) {
  if (!['ordered', 'declined'].includes(state)) return [];
  const when = iso(at);
  const customer = customerRef({ accountId: buyerId, phone: phone || chatId });
  const phoneRef = customerRef({ phone: phone || chatId });
  return (lines || [])
    .map((l) =>
      makeEvent({
        idemKey: `ans:${chatId}:${buyerId || 0}:${partKey(l.partNo)}:${l.answeredAt || when}`,
        type: 'enquiry_answered',
        source: 'bot',
        sourceId: chatId,
        partNo: l.partNo,
        customer,
        qty: l.asked,
        qtyKnown: l.qtyKnown !== false,
        outcome: state,
        // phone_ref: the customer's own number beside the account, so M3 can tie phone-keyed enquiries to account-keyed orders.
        attrs: { available: num(l.available), status: l.status || null, ...(phoneRef && phoneRef !== customer ? { phone_ref: phoneRef } : {}) },
        at: l.answeredAt || when,
      }),
    )
    .filter(Boolean);
}

// The portal's order number(s) a bot order became (digits only, as core/orderMap keys them).
function soIds(order) {
  const ids = new Set();
  const add = (v) => {
    const d = String(v == null ? '' : v).replace(/\D/g, '');
    if (d) ids.add(d);
  };
  add(order && order.soNumber);
  for (const p of (order && order.placed) || []) {
    add(p.soNumber);
    add(p.unallocatedOrderId);
  }
  return [...ids];
}

// Lines of an order summed per part (one part can be several lines).
function perPart(lines, qtyOf) {
  const m = new Map();
  for (const l of lines || []) {
    const no = l && (l.partNo || l.part_no || l.item_code);
    const k = partKey(no);
    if (!k) continue;
    const prev = m.get(k) || { partNo: no, qty: 0, flags: {}, value: 0, pricedQty: 0 };
    prev.qty += num(qtyOf(l));
    // The customer's rate on the line (M18 selling price): summed with its qty, lines without a rate left out.
    const rate = num(l.rate || l.price);
    if (rate > 0 && num(qtyOf(l)) > 0) {
      prev.value += rate * num(qtyOf(l));
      prev.pricedQty += num(qtyOf(l));
    }
    if (l.partial) prev.flags.partial = true;
    if (l.source === 'unavailable') prev.flags.unavailable = true;
    m.set(k, prev);
  }
  return [...m.values()].filter((x) => x.qty > 0);
}

// A bot order that was punched → 'so_confirmed' per part. Keyed on the bot
// order id so the portal pull (which skips orders the bot made) cannot double it.
function confirmedEvents(order) {
  if (!order || !order.soNumber) return [];
  let facts = {};
  try {
    facts = require('../behavior/events').orderFacts(order) || {};
  } catch (_) {
    facts = {};
  }
  const customer = customerRef({ accountId: facts.accountId, phone: facts.phone });
  const phoneRef = customerRef({ phone: facts.phone });
  const ids = soIds(order);
  return perPart(
    (order.lines || []).filter((l) => l.source !== 'unidentified'),
    (l) => l.qty,
  )
    .map((p) =>
      makeEvent({
        idemKey: `so:bot:${order.id}:${partKey(p.partNo)}`,
        type: 'so_confirmed',
        source: 'bot',
        sourceId: order.id,
        partNo: p.partNo,
        customer,
        qty: p.qty,
        attrs: { so: ids, via: facts.via || null, ...(phoneRef && phoneRef !== customer ? { phone_ref: phoneRef } : {}), ...(p.pricedQty > 0 ? { rate: Math.round((p.value / p.pricedQty) * 100) / 100, rate_qty: p.pricedQty } : {}), ...p.flags },
        at: order.confirmedAt || order.createdAt,
      }),
    )
    .filter(Boolean);
}

// A punched bot order cancelled. A draft that was never punched is not demand
// taken back (it never became an order), so it makes no event.
function cancelledEvents(order) {
  if (!order || !order.soNumber) return [];
  return confirmedEvents(order).map((e) => ({
    ...e,
    idem_key: e.idem_key.replace(/^so:/, 'socan:'),
    event_type: 'so_cancelled',
    occurred_at: iso(order.cancelledAt || order.confirmedAt || order.createdAt),
  }));
}

// Every bot order that reached the portal: confirmed, and cancelled if it was.
// Orders are confirmed in several places (orders.confirm, the portal queue,
// loss billing, advance booking); the hooks cover the common two, and this
// sweep — same idem keys — catches the rest without touching those paths.
function botOrderEvents(orders) {
  const out = [];
  for (const o of orders || []) {
    if (!o || !o.soNumber) continue;
    out.push(...confirmedEvents(o));
    if (o.status === 'cancelled') out.push(...cancelledEvents(o));
  }
  return out;
}

// ---------------------------------------------------------------- queue

function push(events) {
  if (!events || !events.length) return 0;
  for (const e of events) {
    queue.push(e);
    stats.queued++;
  }
  if (queue.length > MAX_QUEUE) {
    const over = queue.length - MAX_QUEUE;
    queue.splice(0, over);
    stats.dropped += over;
  }
  if (!timer) {
    timer = setInterval(() => drain().catch(() => {}), EVERY_MS);
    if (timer.unref) timer.unref();
  }
  return events.length;
}

function db() {
  if (queryFn) return queryFn;
  const kb = require('../kb/db');
  if (!kb.configured() || !kb.ok()) return null;
  // The pool directly, so a missing table is seen as one (kb.query hides errors).
  return (text, params) => kb.pool().query(text, params);
}

const INSERT_COLS = ['idem_key', 'event_type', 'source', 'source_id', 'part_key', 'customer_ref', 'qty', 'qty_known', 'outcome', 'warehouse', 'attrs', 'occurred_at'];

// One INSERT for a batch. -> rows inserted (duplicates skipped).
async function writeBatch(q, rows) {
  if (!rows.length) return 0;
  const params = [];
  const values = rows.map((r, i) => {
    const b = i * INSERT_COLS.length;
    params.push(r.idem_key, r.event_type, r.source, r.source_id, r.part_key, r.customer_ref, r.qty, r.qty_known, r.outcome, r.warehouse, JSON.stringify(r.attrs || {}), r.occurred_at);
    return '(' + INSERT_COLS.map((_, j) => '$' + (b + j + 1)).join(',') + ')';
  });
  const res = await q(`INSERT INTO inv_demand_events (${INSERT_COLS.join(',')}) VALUES ${values.join(',')} ON CONFLICT (idem_key) DO NOTHING`, params);
  if (!res) throw new Error('no database answer');
  // The part list, so names and brands are known (M1). Best effort.
  try {
    const parts = require('./parts').createRepo(q);
    const seen = new Map();
    for (const r of rows) if (!seen.has(r.part_key)) seen.set(r.part_key, r);
    for (const r of seen.values()) await parts.notePart({ partNo: r.part_no || r.part_key, name: r.attrs && r.attrs.name, at: r.occurred_at });
  } catch (_) {
    /* events are written; the part list catches up next time */
  }
  return Number(res.rowCount != null ? res.rowCount : res.affectedRows) || 0;
}

// Write what is queued. Safe to call any time; one drain runs at once.
async function drain() {
  if (draining) return draining;
  draining = (async () => {
    const q = db();
    if (!q) return 0;
    let written = 0;
    while (queue.length) {
      const rows = queue.slice(0, BATCH);
      try {
        const n = await writeBatch(q, rows);
        queue.splice(0, rows.length);
        written += n;
        stats.written += n;
        stats.duplicates += rows.length - n;
        stats.lastWriteAt = new Date().toISOString();
        tries = 0;
      } catch (e) {
        stats.failedBatches++;
        stats.lastError = String((e && e.message) || e).slice(0, 120);
        // The table not being there yet (022 not applied) will not fix itself: drop.
        if (++tries >= MAX_TRIES || /does not exist/i.test(stats.lastError)) {
          queue.splice(0, rows.length);
          stats.dropped += rows.length;
          tries = 0;
        }
        break;
      }
    }
    return written;
  })();
  try {
    return await draining;
  } finally {
    draining = null;
  }
}

// ---------------------------------------------------------------- hooks (fire and forget)

function guard(build) {
  return (...args) => {
    try {
      if (!cfg.demandCapture()) return 0;
      return push(build(...args));
    } catch (_) {
      return 0; // a record, never a gate
    }
  };
}

const onEnquiry = guard((row) => enquiryEvents(row));
const onAnswered = guard((info) => answeredEvents(info));
const onOrderConfirmed = guard((order) => confirmedEvents(order));
const onOrderCancelled = guard((order) => cancelledEvents(order));

module.exports = {
  onEnquiry,
  onAnswered,
  onOrderConfirmed,
  onOrderCancelled,
  drain,
  writeBatch,
  stats: () => ({ ...stats, inQueue: queue.length }),
  // pure, for the backfill and tests
  makeEvent,
  enquiryEvents,
  answeredEvents,
  confirmedEvents,
  cancelledEvents,
  botOrderEvents,
  customerRef,
  soIds,
  perPart,
  MAX_QUEUE,
  _setQuery: (fn) => {
    queryFn = fn;
  },
  _reset: () => {
    queue.length = 0;
    for (const k of Object.keys(stats)) stats[k] = typeof stats[k] === 'number' ? 0 : null;
    if (timer) clearInterval(timer);
    timer = null;
    tries = 0;
    queryFn = null;
  },
};
