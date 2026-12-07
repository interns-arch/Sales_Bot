'use strict';
// M2 — one-off import of past demand into inv_demand_events.
//
// DRY RUN BY DEFAULT: it reads, builds the events and reports counts; it
// writes only when called with write: true. Every event has the same kind of
// idem_key the live hooks use, so running it twice adds nothing.
//
// Sources (all read-only):
//   1. bot_customer_events, type 'part_enquiry' (Postgres), only BEFORE `until`
//      — the moment live capture was switched on. Those rows have no INQ id,
//      so they cannot share keys with live enquiry events; the cut-off is what
//      stops one enquiry being counted twice. `until` is required.
//      (An agent's enquiry with no account chosen was never kept there.)
//   2. the bot's own orders (state.json): confirmed and cancelled, same keys as live.
//   3. the Dealer Portal order list: orders punched on the portal itself. An
//      order the bot made is skipped (the bot's record is used), except that a
//      portal cancellation of a bot order is recorded against the bot's order.

const ev = require('./events');
const { partKey } = require('./parts');

const num = (v) => Number(String(v == null ? 0 : v).replace(/[^\d.-]/g, '')) || 0;
// Portal times have no zone; they are India time (as core/monthTrend reads them).
const msOf = (s) => Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(String(s || '')) ? s : String(s || '') + '+05:30') || 0;

// 1. part_enquiry rows → enquiry events.
function fromBehaviorRows(rows, untilMs) {
  const out = [];
  for (const r of rows || []) {
    const at = new Date(r.at).getTime();
    if (!(at < untilMs)) continue;
    const d = r.data || {};
    const e = ev.makeEvent({
      idemKey: 'enq:bce:' + r.id,
      type: 'enquiry',
      source: 'backfill',
      sourceId: 'bce:' + r.id,
      partNo: d.partNo,
      customer: ev.customerRef({ accountId: r.account_id, phone: r.phone }),
      qty: Number(d.qty) || 1,
      outcome: d.outcome || 'unknown',
      attrs: { from: 'bot_customer_events' },
      at: r.at,
    });
    if (e) out.push(e);
  }
  return out;
}

// 3. portal orders → so_confirmed (+ so_cancelled) for orders the bot did not make.
function fromPortalOrders(list, botOrders) {
  const botBySo = new Map();
  for (const o of botOrders || []) for (const id of ev.soIds(o)) botBySo.set(id, o);
  const kids = new Map();
  for (const r of list || []) if (r && r.parent_order_id != null) kids.set(String(r.parent_order_id), [...(kids.get(String(r.parent_order_id)) || []), r]);
  const qtyOf = (l) => num(l.final_quantity) || num(l.quantity) || num(l.qty);
  const out = [];
  const skipped = { transfer: 0, bot: 0, noLines: 0 };
  for (const r of list || []) {
    if (!r || r.parent_order_id != null) continue; // counted through its parent
    if (r.is_internal_transfer || r.is_inter_branch) {
      skipped.transfer++;
      continue;
    }
    const id = String(r.order_id == null ? '' : r.order_id).replace(/\D/g, '');
    if (!id) continue;
    const cancelled = /cancel/i.test(String(r.status || ''));
    const bot = botBySo.get(id) || (kids.get(id) || []).map((k) => botBySo.get(String(k.order_id))).find(Boolean);
    if (bot) {
      skipped.bot++;
      if (cancelled && bot.status !== 'cancelled') out.push(...ev.cancelledEvents({ ...bot, cancelledAt: r.updated_at || r.order_date || bot.confirmedAt }));
      continue;
    }
    let lines = r.lines || [];
    if (!perPartOf(lines, qtyOf).length) lines = (kids.get(id) || []).filter((k) => !/cancel/i.test(String(k.status || ''))).flatMap((k) => k.lines || []);
    const parts = perPartOf(lines, qtyOf);
    if (!parts.length) {
      skipped.noLines++;
      continue;
    }
    const at = new Date(msOf(r.order_date) || Date.now()).toISOString();
    const customer = ev.customerRef({ accountId: r.buyer_id || r.customer_id || r.account_id });
    for (const p of parts) {
      const base = { source: 'portal', sourceId: id, partNo: p.partNo, customer, qty: p.qty, attrs: { status: r.status || null }, at };
      const c = ev.makeEvent({ ...base, idemKey: `so:portal:${id}:${partKey(p.partNo)}`, type: 'so_confirmed' });
      if (c) out.push(c);
      if (cancelled) {
        const x = ev.makeEvent({ ...base, idemKey: `socan:portal:${id}:${partKey(p.partNo)}`, type: 'so_cancelled', at: r.updated_at ? new Date(msOf(r.updated_at)).toISOString() : at });
        if (x) out.push(x);
      }
    }
  }
  return { events: out, skipped };
}
const perPartOf = (lines, qtyOf) => ev.perPart(lines, qtyOf);

function summarise(events) {
  const by = {};
  for (const e of events) {
    const k = e.source + ' ' + e.event_type;
    by[k] = (by[k] || 0) + 1;
  }
  return { total: events.length, parts: new Set(events.map((e) => e.part_key)).size, by };
}

// deps: { query?, portal?, botOrders?, until (Date|ms|string), write?, limit? }
// -> { dryRun, until, counts, written, errors, sample }
async function run({ query, portal, botOrders, until, write = false, portalLimit = 6000 } = {}) {
  const untilMs = new Date(until).getTime();
  if (!Number.isFinite(untilMs)) throw new Error('backfill needs `until`: when live capture was switched on');
  if (write && typeof query !== 'function') throw new Error('write needs a query function');
  const errors = [];
  const events = [];

  if (typeof query === 'function') {
    try {
      const res = await query("SELECT id, phone, account_id, data, at FROM bot_customer_events WHERE type = 'part_enquiry' AND at < $1 ORDER BY id", [new Date(untilMs).toISOString()]);
      events.push(...fromBehaviorRows((res && res.rows) || [], untilMs));
    } catch (e) {
      errors.push('enquiries: ' + String((e && e.message) || e).slice(0, 100));
    }
  }

  const orders = botOrders || [];
  events.push(...ev.botOrderEvents(orders));

  let skipped = null;
  if (portal && portal.ordersList) {
    try {
      const list = await portal.ordersList(portalLimit);
      const r = fromPortalOrders(list, orders);
      events.push(...r.events);
      skipped = r.skipped;
    } catch (e) {
      errors.push('portal orders: ' + String((e && e.message) || e).slice(0, 100));
    }
  }

  // The same key twice in one run (a bot order seen twice): keep the first.
  const seen = new Set();
  const unique = events.filter((e) => (seen.has(e.idem_key) ? false : seen.add(e.idem_key)));

  let written = 0;
  if (write) {
    for (let i = 0; i < unique.length; i += 200) written += await ev.writeBatch(query, unique.slice(i, i + 200));
  }
  return { dryRun: !write, until: new Date(untilMs).toISOString(), counts: summarise(unique), portalSkipped: skipped, written, errors, sample: unique.slice(0, 5) };
}

module.exports = { run, fromBehaviorRows, fromPortalOrders, summarise };
