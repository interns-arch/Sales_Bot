'use strict';
// Inquiry / sale-loss log — the founder's "purchase intelligence":
//
//   "jitni inquiry mere paas aa rahi hai, jitno ko main mana kar raha hoon,
//    vo store honi chahiye purchase wale ke paas ... mere paas AC gas ki
//    inquiry pichhle 15 din se regular aa rahi hai, lekin aaj bhi ye log AC
//    gas nahi laaye ... vo sale loss ho rahi hai meri, vo opportunity loss."
//
// EVERY inquiry is recorded, and every NA is flagged. The repeat count across
// customers is the signal that decides what purchase should start stocking.
// This is the data that does not exist anywhere else in the company today.
const store = require('../store');

function bucket() {
  const s = store.load();
  if (!s.inquiries) s.inquiries = [];
  return s.inquiries;
}

// OLDER ENQUIRIES ARE KEPT, NOT LOST (founder, 8 Dec: Part trend could look back only 3 months). What leaves state.json
// (90 days, 5,000 rows) is added to DATA_DIR/inquiries-archive.jsonl, one row a line; core/monthTrend reads both.
const archiveFile = () => require('path').join(require('../config').dataDir, 'inquiries-archive.jsonl');
function archive(rows) {
  if (!rows || !rows.length) return;
  try {
    require('fs').appendFileSync(archiveFile(), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  } catch (e) {
    store.log('inquiry', 'older enquiries not archived: ' + String((e && e.message) || e).slice(0, 80));
  }
}
// The archive's rows since `sinceMs` (oldest first).
function archived(sinceMs = 0) {
  let text = '';
  try {
    text = require('fs').readFileSync(archiveFile(), 'utf8');
  } catch (_) {
    return [];
  }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const r = JSON.parse(line);
      if (!sinceMs || new Date(r.at || 0).getTime() >= sinceMs) out.push(r);
    } catch (_) {
      /* a half-written line */
    }
  }
  return out;
}

function keyFor(item, partNo) {
  return String(partNo || item || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '');
}

// Record one requested line and how we answered it.
//   outcome: 'available' | 'partial' | 'na' | 'unknown'
function record({ item, partNo, qty, customer, chatId, outcome, available, forCustomer, partName }) {
  const row = {
    id: 'INQ-' + store.nextSeq('inquiry'),
    key: keyFor(item, partNo),
    item: String(item || '').trim(),
    partNo: partNo || null,
    qty: Number(qty) || 1,
    customer: store.normPhone(customer) || null,
    chatId: chatId || null,
    outcome: outcome || 'unknown',
    available: Number(available) || 0,
    // The customer an agent was working on when they asked (core/restockWatch tells them).
    ...(forCustomer ? { forCustomer: String(forCustomer) } : {}),
    ...(partName ? { partName: String(partName) } : {}),
    at: new Date().toISOString(),
  };
  bucket().push(row);
  const all = bucket();
  // Two caps, because one is not enough. 5,000 rows keeps the file from ever
  // growing without bound; 90 days keeps it from holding a year of questions
  // nobody will ever look at. What must survive forever is not this — it is
  // core/knowledge.js, the answers a human gave, so the same question is never
  // escalated twice.
  const KEEP_DAYS = 90;
  const cutoff = Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000;
  let dropped = 0;
  const gone = [];
  while (all.length && new Date(all[0].at || 0).getTime() < cutoff) {
    gone.push(all.shift());
    dropped++;
  }
  if (all.length > 5000) gone.push(...all.splice(0, all.length - 5000));
  archive(gone);
  store.save();
  if (outcome === 'na') {
    store.log('inquiry', `SALE LOSS: "${row.item}" x${row.qty} for ${row.customer || 'customer'} — not available`);
  }
  try {
    require('./behavior').record('part_enquiry', { phone: row.customer, chatId: row.chatId, partNo: row.partNo, item: row.item.slice(0, 80), qty: row.qty, outcome: row.outcome });
  } catch (_) {
    /* a record, never a gate */
  }
  // Inventory Intelligence demand event (off unless INVENTORY_DEMAND_CAPTURE_ENABLED; never throws).
  try {
    require('./inventoryIntelligence/events').onEnquiry(row);
  } catch (_) {
    /* a record, never a gate */
  }
  return row;
}

function recordMany(lines, { customer, chatId }) {
  let forCustomer = null;
  try {
    const on = chatId ? require('./salesOrder').activeCustomer(chatId) : null;
    forCustomer = (on && on.name) || null;
  } catch (_) {
    /* a record, never a gate */
  }
  return (lines || []).map((l) =>
    record({
      item: l.requested || l.item,
      partNo: l.partNo,
      qty: l.qty,
      customer,
      chatId,
      outcome:
        l.source === 'unavailable' ? 'na' : l.source === 'unknown' ? 'unknown' : l.partial ? 'partial' : 'available',
      available: l.available,
      forCustomer,
      partName: l.partName || l.name || null,
    })
  );
}

// Everything we said no to, grouped by part, most-demanded first.
// `sinceDays` defaults to 30 — the window the founder reviews.
function lostSales(sinceDays = 30) {
  const cutoff = Date.now() - sinceDays * 24 * 60 * 60 * 1000;
  const grouped = new Map();
  for (const row of bucket()) {
    if (row.outcome !== 'na' && row.outcome !== 'partial') continue;
    if (new Date(row.at).getTime() < cutoff) continue;
    const g = grouped.get(row.key) || {
      key: row.key,
      item: row.item,
      partNo: row.partNo,
      requests: 0,
      totalQty: 0,
      customers: new Set(),
      lastAt: row.at,
    };
    g.requests += 1;
    g.totalQty += row.qty;
    if (row.customer) g.customers.add(row.customer);
    if (row.at > g.lastAt) g.lastAt = row.at;
    grouped.set(row.key, g);
  }
  return [...grouped.values()]
    .map((g) => ({ ...g, customers: g.customers.size }))
    .sort((a, b) => b.customers - a.customers || b.requests - a.requests);
}

// WhatsApp-ready report for the daily admin push.
function lostSalesMessage(sinceDays = 1, limit = 15) {
  const rows = lostSales(sinceDays).slice(0, limit);
  if (!rows.length) return `📉 *Sale loss (last ${sinceDays}d):* none — everything asked for was available.`;
  const lines = rows.map(
    (r, i) =>
      `${i + 1}. ${r.item}${r.partNo && r.partNo !== r.item ? ` (${r.partNo})` : ''} — ` +
      `${r.requests} request(s), ${r.customers} customer(s), qty ${r.totalQty}`
  );
  return (
    `📉 *Sale loss — what we said NO to (last ${sinceDays}d)*\n` +
    lines.join('\n') +
    `\n\nRepeat demand here is what purchase should stock next.`
  );
}

function recent(limit = 100) {
  return [...bucket()].reverse().slice(0, limit);
}

module.exports = { record, recordMany, lostSales, lostSalesMessage, recent, archived };
