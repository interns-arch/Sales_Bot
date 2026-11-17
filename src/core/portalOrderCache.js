'use strict';
// ONE READING OF A PORTAL ORDER, SHARED (founder, 14 Nov: "can we make less api call show dealer portal not get that
// much stress? plan somthing" → "do 1 and 2"; live: GET /orders/:id 140,000 times in 7 days — the cancellation check
// every 10 minutes and the order-update check every 15 each read the same 71 orders day and night, delivered ones
// too, and the open dashboard read the last 60 again every 5 minutes).
//
// The cancellation check (core/cancelWatch), the order updates (core/orderUpdates) and the dashboard
// (core/dashboardData) all read an order through here. A reading is reused while it is young enough for that order:
//   advance order, not delivered      15 minutes (the customer was told "aate hi bhej denge")
//   punched in the last 3 days        15 minutes
//   older, still on its way           60 minutes
//   at night (10 pm – 8 am)           60 minutes
//   delivered, cancelled or returned  a day (the checks stop asking; the dashboard reads it once a day)
// A customer's own "mera order kahan hai?" does not come here: it is read live, as before.

const config = require('../config');
const chatState = require('./chatState');

const MIN = 60 * 1000;
const FRESH_MS = 15 * MIN;
const OLD_MS = 60 * MIN;
const DONE_MS = 24 * 60 * MIN;
const NEW_FOR_MS = 3 * 24 * 60 * MIN;

const readings = new Map(); // portal order id -> { at, value }
const inFlight = new Map(); // portal order id -> Promise
const finishedSlot = chatState.slot('portalOrder.finished', { maxAgeMs: 30 * 24 * 60 * MIN }); // id -> { stage, at }

const idOf = (x) => String(x == null ? '' : x).replace(/[^0-9]/g, '');

// What the portal says the order is now: delivered, cancelled, returned, or on its way.
function stageOf(p) {
  if (!p) return null;
  try {
    return require('./customerLookup')._liveStage(p).stage || null;
  } catch (_) {
    return /cancel/i.test(String(p.status || '') + ' ' + String(p.do_status || '')) ? 'cancelled' : null;
  }
}
const FINISHED = new Set(['delivered', 'cancelled', 'returned']);

// Known to be finished (delivered, cancelled, returned): the checks need not ask again.
function finished(id) {
  const k = idOf(id);
  return Boolean(k && finishedSlot.get(k));
}

function night(now = Date.now()) {
  const h = Number(new Date(now + 5.5 * 60 * MIN).toISOString().slice(11, 13)); // IST
  return h >= 22 || h < 8;
}

// How it finished, or null: 'delivered' | 'cancelled' | 'returned'.
function finishedStage(id) {
  const r = finishedSlot.get(idOf(id));
  return (r && r.stage) || null;
}

// How old a reading may be for this order (`order` is the bot's own order, when there is one).
function maxAge(id, order = null, now = Date.now()) {
  if (finished(id)) return DONE_MS;
  // An advance order waits for stock to come in, and they were told it goes the moment it does: 15 minutes, night too.
  if (order && order.advance) return FRESH_MS;
  if (night(now)) return OLD_MS;
  const at = order ? Date.parse(order.confirmedAt || order.createdAt || order.quotedAt || '') || 0 : 0;
  if (!order || !at || now - at < NEW_FOR_MS) return FRESH_MS;
  return OLD_MS;
}

// The order as the portal has it, a reading no older than `ageMs` (by default the age for that order).
async function read(id, { order = null, ageMs = null, now = Date.now() } = {}) {
  const k = idOf(id);
  if (!k) return null;
  const age = ageMs == null ? maxAge(k, order, now) : ageMs;
  const hit = readings.get(k);
  if (hit && now - hit.at < age) return hit.value;
  if (inFlight.has(k)) return inFlight.get(k);
  const p = require('../integrations/dealerPortal')
    .order(Number(k))
    .then((raw) => {
      const value = (raw && raw.data) || raw || null;
      readings.set(k, { at: Date.now(), value });
      if (readings.size > 3000) readings.delete(readings.keys().next().value);
      const stage = stageOf(value);
      if (stage && FINISHED.has(stage) && !finishedSlot.get(k)) finishedSlot.set(k, { stage, at: Date.now() });
      return value;
    })
    .finally(() => inFlight.delete(k));
  inFlight.set(k, p);
  return p;
}

// The bill number from the invoice route, read once per bill: kept with the order once found.
const bills = new Map(); // id -> { at, value }
async function invoiceStatus(id, { ageMs = FRESH_MS, now = Date.now() } = {}) {
  const k = idOf(id);
  if (!k) return null;
  const hit = bills.get(k);
  if (hit && (hit.value && hit.value.invoice_no ? true : now - hit.at < ageMs)) return hit.value;
  const value = await require('../integrations/dealerPortal').invoiceStatus(k);
  bills.set(k, { at: Date.now(), value });
  if (bills.size > 3000) bills.delete(bills.keys().next().value);
  return value;
}

module.exports = { read, invoiceStatus, finished, finishedStage, maxAge, stageOf, night, FRESH_MS, OLD_MS, DONE_MS, _reset: () => { readings.clear(); inFlight.clear(); bills.clear(); finishedSlot.clear(); } };
