'use strict';
// WHAT A CUSTOMER USUALLY BUYS, FROM THE DEALER PORTAL (founder, 14 Dec: "create a post api for dealer portal where they
// give information what usually customer bought from us and using that data bot nudge to customer like i give you data
// of customer stop that from now"). The portal calls POST /api/portal/purchase-history (console/server mountNotify)
// with, per customer (its buyer_id on the portal), the parts they buy; the repeat pitch (core/repeatSuggest) reads only
// this since then — the founder's sales-report file and the Odoo bills are no longer read for it.
//
// One customer's list in a call REPLACES what the portal sent for them before (the portal sends the whole picture).
// Kept in DATA_DIR/purchase-history-portal.json: { customers: { "<buyer_id>": { name, parts: { "<PARTNO>": {...} },
// receivedAt } }, updatedAt }. Each part: { partNo, name, bills, qty, last, mrp, brand }.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');

const MAX_CUSTOMERS = 500; // in one call
const MAX_PARTS = 300; // for one customer
const file = () => path.join(config.dataDir, 'purchase-history-portal.json');
const normNo = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

let cache = null;
let cacheAt = -1;
function load() {
  try {
    const m = fs.statSync(file()).mtimeMs;
    if (cache && m === cacheAt) return cache;
    cache = JSON.parse(fs.readFileSync(file(), 'utf8'));
    cacheAt = m;
  } catch (_) {
    if (!cache) cache = { customers: {}, updatedAt: null };
  }
  if (!cache.customers || typeof cache.customers !== 'object') cache.customers = {};
  return cache;
}
function save(data) {
  const f = file();
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, f);
  cache = data;
  try {
    cacheAt = fs.statSync(f).mtimeMs;
  } catch (_) {
    cacheAt = -1;
  }
}

const isDate = (v) => /^\d{4}-\d{2}-\d{2}/.test(String(v || '')) && !Number.isNaN(Date.parse(String(v).slice(0, 10)));
const whole = (v) => (v === undefined || v === null || v === '' ? null : Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v)) : NaN);

// One customer as the portal sent it -> { error } | { buyerId, name, parts: { PARTNO: { partNo, name, bills, qty, last } }, skipped }
function checkCustomer(c) {
  if (!c || typeof c !== 'object') return { error: 'each customer must be an object' };
  const buyerId = Number(c.buyer_id != null ? c.buyer_id : c.buyerId);
  if (!Number.isInteger(buyerId) || buyerId <= 0) return { error: 'buyer_id (a whole number, the customer on the portal) is missing' };
  const list = Array.isArray(c.parts) ? c.parts : null;
  if (!list) return { error: `buyer ${buyerId}: "parts" must be a list (it may be empty, to clear the customer)` };
  if (list.length > MAX_PARTS) return { error: `buyer ${buyerId}: at most ${MAX_PARTS} parts` };
  const parts = {};
  const skipped = [];
  for (const p of list) {
    const partNo = String((p && (p.part_no || p.partNo || p.part_number)) || '').trim();
    const k = normNo(partNo);
    const bills = whole(p && (p.times_bought != null ? p.times_bought : p.bills));
    const qty = whole(p && (p.total_qty != null ? p.total_qty : p.qty));
    const last = p && (p.last_bought || p.last);
    // THE MRP, AND THE BRAND FOR A BRAND DISCOUNT (founder, 14 Dec: "also i want mrp in body of api, and bot should
    // calculate customer discount we give on that part"). MRP per piece in rupees, GST included, as on the portal.
    const mrpRaw = p && (p.mrp != null ? p.mrp : p.MRP);
    const mrp = mrpRaw === undefined || mrpRaw === null || mrpRaw === '' ? null : Number(mrpRaw);
    const brand = String((p && p.brand) || '').trim().slice(0, 60) || null;
    if (!k) { skipped.push({ part_no: partNo || null, why: 'part_no missing' }); continue; }
    if (Number.isNaN(bills) || Number.isNaN(qty)) { skipped.push({ part_no: partNo, why: 'times_bought / total_qty must be whole numbers, 0 or more' }); continue; }
    if (last != null && last !== '' && !isDate(last)) { skipped.push({ part_no: partNo, why: 'last_bought must be a date, YYYY-MM-DD' }); continue; }
    if (mrp !== null && !(Number.isFinite(mrp) && mrp > 0 && mrp < 10000000)) { skipped.push({ part_no: partNo, why: 'mrp must be a number of rupees above 0' }); continue; }
    const cur = parts[k];
    // The same part twice in one list: added together.
    parts[k] = {
      partNo,
      name: (p.part_name || p.name || (cur && cur.name) || null) && String(p.part_name || p.name || cur.name).slice(0, 200),
      bills: ((cur && cur.bills) || 0) + (bills == null ? 1 : bills),
      qty: ((cur && cur.qty) || 0) + (qty == null ? 0 : qty),
      last: [cur && cur.last, last ? String(last).slice(0, 10) : null].filter(Boolean).sort().pop() || null,
      mrp: mrp !== null ? Math.round(mrp * 100) / 100 : (cur && cur.mrp) || null,
      brand: brand || (cur && cur.brand) || null,
    };
  }
  return { buyerId, name: String(c.customer_name || c.name || '').trim().slice(0, 200) || null, parts, skipped };
}

// The call's body -> { error } | { results: [...] }; what was accepted is kept.
function receive(body, { now = Date.now() } = {}) {
  const b = body || {};
  const list = Array.isArray(b.customers) ? b.customers : Array.isArray(b) ? b : b.buyer_id != null || b.buyerId != null ? [b] : null;
  if (!list || !list.length) return { error: 'send "customers": [ { "buyer_id": …, "parts": [ … ] } ]' };
  if (list.length > MAX_CUSTOMERS) return { error: `at most ${MAX_CUSTOMERS} customers in one call` };
  const checked = list.map(checkCustomer);
  if (checked.length === 1 && checked[0].error) return { error: checked[0].error };
  const data = load();
  const at = new Date(now).toISOString();
  const results = checked.map((c, i) => {
    if (c.error) return { buyer_id: (list[i] && list[i].buyer_id) || null, accepted: false, why: c.error };
    data.customers[String(c.buyerId)] = { name: c.name, parts: c.parts, receivedAt: at };
    return { buyer_id: c.buyerId, accepted: true, parts: Object.keys(c.parts).length, ...(c.skipped.length ? { skipped: c.skipped.slice(0, 20) } : {}) };
  });
  if (results.some((r) => r.accepted)) {
    data.updatedAt = at;
    save(data);
    // Their pitch is not held back by a wait from a check that had nothing to send (core/repeatSuggest.dataArrived).
    for (const r of results) {
      if (!r.accepted || !r.parts) continue;
      try {
        require('./repeatSuggest').dataArrived(r.buyer_id);
      } catch (_) {
        /* the data is kept either way */
      }
    }
  }
  return { results };
}

// One customer's parts -> { found, parts: [{ partNo, name, bills, qty, last }] } (not sorted).
function partsFor(buyerId) {
  const c = load().customers[String(Number(buyerId))];
  return { found: Boolean(c), parts: c ? Object.values(c.parts || {}) : [] };
}

function stats() {
  const d = load();
  const ids = Object.keys(d.customers);
  return { customers: ids.length, parts: ids.reduce((n, id) => n + Object.keys(d.customers[id].parts || {}).length, 0), updatedAt: d.updatedAt || null };
}

module.exports = { receive, partsFor, stats, checkCustomer, _file: file, _reset: () => ((cache = null), (cacheAt = -1)) };
