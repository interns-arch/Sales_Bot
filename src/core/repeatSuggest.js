'use strict';
// WHAT THEY BOUGHT BEFORE, NOW IN STOCK (founder, 7 Dec: "Sale Bot should analyse the customer's complete sales history
// and proactively suggest products that the customer has purchased from CarTrends in the past … batches of 5–10 …
// keep suggesting different products … only those currently available in stock … never new, related or alternative
// products"; answered: groups + chats active in the last 24 h, every 3 days, dry run first, new sales from Odoo).
//
// History: DATA_DIR/purchase-history.json, made from the ERP's SalesReportWithItem CSV (scripts/import-sales-history.js,
// Aug 2024 on, keyed by the customer's name), and DATA_DIR/purchase-history-odoo.json, the posted Odoo bills after
// that file's last day, read every night (keyed by the Odoo partner, which the portal account names).
// Stock: the portal's catalogue search (free: no enquiry row is made), the customer's own branch only — what can be
// billed now. More than 10 → "stock mein available"; 10 or fewer → the exact count (founder's rule).
// Rotation: a part shown is not shown again until every one of their in-stock parts has been; then it starts over.
//
//   REPEAT_SUGGEST        off (default) | dry (worked out and kept for the dashboard, nothing sent) | on
//   REPEAT_SUGGEST_DAYS   days between two sets for one customer (3)
//   REPEAT_SUGGEST_MAX    parts in one set (10); REPEAT_SUGGEST_MIN fewest worth sending (3)
//   REPEAT_SUGGEST_HOURS  IST hours it may send, "11-18"
//   REPEAT_SUGGEST_SKIP   portal account ids never sent to, comma separated
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');
const chatState = require('./chatState');

const DAY = 24 * 60 * 60 * 1000;
const MIN = 60 * 1000;
const slot = chatState.slot('repeatSuggest', { maxAgeMs: 120 * DAY }); // buyerId -> { shown:[partNo], lastAt, sets }
const preview = chatState.slot('repeatSuggest.preview', { maxAgeMs: 14 * DAY }); // chatId -> last worked-out set

const mode = () => {
  const v = String(process.env.REPEAT_SUGGEST || 'off').trim().toLowerCase();
  return v === 'on' || v === 'dry' ? v : 'off';
};
const everyMs = () => Math.max(1, Number(process.env.REPEAT_SUGGEST_DAYS) || 3) * DAY;
const MAX = () => Math.min(10, Math.max(1, Number(process.env.REPEAT_SUGGEST_MAX) || 10));
const MIN_SET = () => Math.max(1, Number(process.env.REPEAT_SUGGEST_MIN) || 3);
const CHECK_CAP = 30; // parts looked up for one customer at most, per set
const skipIds = () => String(process.env.REPEAT_SUGGEST_SKIP || '').split(',').map((x) => Number(x.trim())).filter(Boolean);
function hours() {
  const m = String(process.env.REPEAT_SUGGEST_HOURS || '11-18').match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
  return m ? [Number(m[1]), Number(m[2])] : [11, 18];
}
const istHour = (now) => new Date(now + 5.5 * 60 * MIN).getUTCHours();

// ---------------------------------------------------------------- names and numbers
// "M/S. Kalra Motors Pvt. Ltd." and "KALRA MOTORS" are the same shop: only exact equality after this counts.
function normName(v) {
  return String(v || '')
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/^\s*M\s*\/\s*S\.?\s*/, ' ')
    .replace(/\b(PVT|PRIVATE|LTD|LIMITED|LLP|CO|COMPANY)\b\.?/g, ' ')
    .replace(/[^A-Z0-9]/g, '');
}
const normNo = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// ---------------------------------------------------------------- the history
const csvFile = () => path.join(config.dataDir, 'purchase-history.json');
const odooFile = () => path.join(config.dataDir, 'purchase-history-odoo.json');
let cache = { csv: null, csvAt: 0, odoo: null, odooAt: 0 };
function readJson(file, at) {
  try {
    const m = fs.statSync(file).mtimeMs;
    if (m === at) return null;
    return { data: JSON.parse(fs.readFileSync(file, 'utf8')), at: m };
  } catch (_) {
    return { data: null, at: 0 };
  }
}
function history() {
  const c = readJson(csvFile(), cache.csvAt);
  if (c) {
    cache.csv = c.data;
    cache.csvAt = c.at;
    cache.byName = null;
  }
  const o = readJson(odooFile(), cache.odooAt);
  if (o) {
    cache.odoo = o.data;
    cache.odooAt = o.at;
  }
  if (cache.csv && !cache.byName) {
    // A name two different shops normalise to is nobody's: never guessed.
    const by = new Map();
    for (const [key, cust] of Object.entries(cache.csv.customers || {})) {
      const k = normName(cust.name || key);
      by.set(k, by.has(k) ? null : cust);
    }
    cache.byName = by;
  }
  return cache;
}

// One customer's parts, both sources together. -> [{ partNo, name, bills, qty, last }] best first.
function partsOf({ name, odooPartnerId }) {
  const h = history();
  const out = new Map();
  const add = (partNo, p) => {
    const k = normNo(partNo);
    if (!k) return;
    const cur = out.get(k) || { partNo: String(partNo).trim(), name: p.name || null, bills: 0, qty: 0, last: '' };
    cur.bills += Number(p.bills) || 0;
    cur.qty += Number(p.qty) || 0;
    if (String(p.last || '') > cur.last) cur.last = String(p.last);
    if (!cur.name && p.name) cur.name = p.name;
    out.set(k, cur);
  };
  // Some portal accounts carry a trailing "Ct" the bills do not ("Smart Parts Online Private Limited Ct").
  const fromCsv = h.byName && name ? h.byName.get(normName(name)) || h.byName.get(normName(String(name).replace(/\s+ct\.?\s*$/i, ''))) || null : null;
  if (fromCsv) for (const [no, p] of Object.entries(fromCsv.parts || {})) add(no, p);
  const fromOdoo = odooPartnerId && h.odoo && h.odoo.partners ? h.odoo.partners[String(odooPartnerId)] : null;
  if (fromOdoo) for (const [no, p] of Object.entries(fromOdoo.parts || {})) add(no, p);
  // "Top" = bought on the most bills, then the most pieces, then the latest.
  return { matched: { csv: Boolean(fromCsv), odoo: Boolean(fromOdoo) }, parts: [...out.values()].sort((a, b) => b.bills - a.bills || b.qty - a.qty || (b.last > a.last ? 1 : b.last < a.last ? -1 : 0)) };
}

// ---------------------------------------------------------------- stock
// The customer's own branch, from the catalogue search (no enquiry row). -> { qty, name } | null (not known now).
async function stockAt(partNo, branchId) {
  const r = await require('../integrations/dealerPortal').searchByName(partNo, 3).catch(() => null);
  const row = ((r && r.top) || []).find((x) => normNo(x.partNo) === normNo(partNo));
  if (!row) return null;
  const d = (row.dealers || []).find((x) => Number(x.dealerId) === Number(branchId));
  return { qty: Math.max(0, Math.floor(Number(d && d.qty) || 0)), name: row.name || null };
}

// "Door Latch| Front Left Side | Swift 2nd Gen / Dzire 2nd Gen | Petrol" -> "Door Latch · Front Left Side · Swift 2nd Gen / Dzire 2nd Gen"
function shortName(name, partNo) {
  const bits = String(name || '').replace(/\s*\|\s*#\S+\s*$/, '').split('|').map((s) => s.trim()).filter(Boolean);
  const s = bits.slice(0, 3).join(' · ').slice(0, 70);
  return s && normNo(s) !== normNo(partNo) ? s : '';
}

// ---------------------------------------------------------------- one customer's set
// -> { lines:[{ partNo, name, qty }], looked, why } — the next parts not shown yet that are in stock now.
async function nextSet(customer, { odooPartnerId = null, now = Date.now() } = {}) {
  const { parts, matched } = partsOf({ name: customer.name, odooPartnerId });
  if (!parts.length) return { lines: [], looked: 0, why: matched.csv || matched.odoo ? 'no parts in their history' : 'name not found in the sales history', matched };
  const st = slot.get(String(customer.buyerId)) || { shown: [], sets: 0 };
  // Bought in the last 7 days: they have it; not suggested yet.
  const fresh = new Date(now - 7 * DAY).toISOString().slice(0, 10);
  const pool = parts.filter((p) => !(p.last && p.last >= fresh));
  let shown = new Set((st.shown || []).map(normNo));
  let order = pool.filter((p) => !shown.has(normNo(p.partNo)));
  let restarted = false;
  if (!order.length && pool.length) {
    // All shown: a new round, the last set left out.
    shown = new Set((st.lastSet || []).map(normNo));
    order = pool.filter((p) => !shown.has(normNo(p.partNo)));
    restarted = true;
  }
  const lines = [];
  let looked = 0;
  const take = async (list) => {
    for (const p of list) {
      if (lines.length >= MAX() || looked >= CHECK_CAP) break;
      if (lines.some((l) => normNo(l.partNo) === normNo(p.partNo))) continue;
      looked++;
      const s = await stockAt(p.partNo, customer.branchId);
      if (!s || s.qty <= 0) continue;
      lines.push({ partNo: p.partNo, name: shortName(s.name || p.name, p.partNo), qty: s.qty });
    }
  };
  await take(order);
  // TOO FEW NOT SHOWN YET IN STOCK: a new round fills the set — first the parts not in the last set, and only if
  // that is still too few, those too (a customer with a dozen parts in stock will see some again).
  if (lines.length < MAX() && !restarted) {
    const last = new Set((st.lastSet || []).map(normNo));
    const before = lines.length;
    await take(pool.filter((p) => !last.has(normNo(p.partNo))));
    if (lines.length < MIN_SET()) await take(pool);
    if (lines.length > before) restarted = true;
  }
  return { lines, looked, restarted, matched, why: lines.length ? null : 'none of their parts is in stock at their branch' };
}

function messageFor(customer, lines) {
  const stock = (q) => (q > 10 ? '✅ Stock mein available' : `✅ Sirf ${q} pcs available`);
  if (lines.length === 1) {
    const l = lines[0];
    return `Namaste 🙏 Sir, aap *${l.name || l.partNo}* (${l.partNo}) pehle humse purchase kar chuke hain. Abhi hamare stock mein ye item available hai${l.qty <= 10 ? ` (${l.qty} pcs)` : ''}. Batayein, aapke liye kitne pcs ka bill kar dein?`;
  }
  return [
    `Namaste 🙏${customer.name ? ' *' + customer.name + '*' : ''}`,
    'Ye parts aap pehle humse purchase kar chuke hain — abhi hamare stock mein available hain:',
    '',
    ...lines.map((l, i) => `${i + 1}. *${l.partNo}*${l.name ? ' — ' + l.name : ''}\n   ${stock(l.qty)}`),
    '',
    'Batayein, kis part ke kitne pcs ka bill kar dein?',
  ].join('\n');
}

// ---------------------------------------------------------------- who
// Customer groups (any time: no 24-hour window there) and customers' own chats they wrote in within the last 23 hours
// (outside the window a message would only be held). One chat per customer: the group first. Never staff, never a
// taken-over chat, never a chat busy right now.
async function targets(now = Date.now()) {
  const gc = require('./groupCustomer');
  const out = new Map(); // buyerId -> { chatId, customer }
  const groups = (store.load().groupCustomers) || {};
  for (const chatId of Object.keys(groups)) {
    const c = gc.get(chatId);
    if (!c || !c.buyerId) continue;
    if (!out.has(Number(c.buyerId))) out.set(Number(c.buyerId), { chatId, customer: c, group: true });
  }
  const tail = require('./chatLog')._tail() || [];
  const since = now - 23 * 60 * MIN;
  const seen = new Set();
  for (let i = tail.length - 1; i >= 0; i--) {
    const e = tail[i];
    if (!e || e.dir !== 'in' || e.group || !e.at || Date.parse(e.at) < since) continue;
    const chatId = e.chatId;
    if (!chatId || seen.has(chatId) || !/@cloud$/.test(chatId)) continue;
    seen.add(chatId);
    const phone = String(e.phone || chatId.split('@')[0]);
    if (gc.isStaffNumber(phone)) continue;
    const c = await require('./customers').resolve(phone).catch(() => null);
    if (!c || !c.found || !c.buyerId || out.has(Number(c.buyerId))) continue;
    out.set(Number(c.buyerId), { chatId, customer: c, group: false, lastInAt: Date.parse(e.at) });
  }
  return [...out.values()];
}

function busy(chatId, now) {
  if (require('./takeover').active(chatId)) return 'taken over';
  const tail = require('./chatLog')._tail();
  for (let i = tail.length - 1; i >= 0 && i > tail.length - 3000; i--) {
    const e = tail[i];
    if (e && e.chatId === chatId) return now - Date.parse(e.at) < 30 * MIN ? 'talking now' : null;
  }
  return null;
}

// ---------------------------------------------------------------- the round
let running = false;
async function tick(bot, now = Date.now(), { perTick = 12 } = {}) {
  const m = mode();
  if (m === 'off' || running || !bot || !bot.transport) return 0;
  const [from, to] = hours();
  const h = istHour(now);
  if (h < from || h >= to) return 0;
  if (!history().csv && !history().odoo) return 0;
  running = true;
  let done = 0;
  try {
    const skip = new Set(skipIds());
    for (const t of await targets(now)) {
      if (done >= perTick) break;
      const id = Number(t.customer.buyerId);
      if (skip.has(id) || !t.customer.branchId) continue;
      const st = slot.get(String(id)) || { shown: [], sets: 0 };
      const last = m === 'dry' ? st.previewAt || 0 : st.lastAt || 0;
      if (now - last < everyMs()) continue;
      if (!t.group && t.lastInAt && now - t.lastInAt > 23 * 60 * MIN) continue;
      if (busy(t.chatId, now)) continue;
      const acc = await require('../integrations/dealerPortal').account(id).catch(() => null);
      const set = await nextSet({ ...t.customer, name: (acc && (acc.name || acc.customer_name)) || t.customer.name }, { odooPartnerId: acc && acc.odoo_partner_id, now });
      done++;
      const text = set.lines.length >= Math.min(MIN_SET(), MAX()) ? messageFor(t.customer, set.lines) : null;
      preview.set(t.chatId, { at: new Date(now).toISOString(), mode: m, buyerId: id, customer: t.customer.name, group: t.group, matched: set.matched, looked: set.looked, lines: set.lines, text, why: text ? null : set.why || `only ${set.lines.length} in stock (fewer than ${MIN_SET()})` });
      if (m === 'dry' || !text) {
        slot.set(String(id), { ...st, previewAt: now, ...(m === 'on' && !text ? { lastAt: now } : {}) });
        store.log('repeat', `${t.chatId} ${t.customer.name}: ${text ? `${m === 'dry' ? 'DRY — would send' : 'sent'} ${set.lines.length} part(s)` : 'nothing to send — ' + (set.why || 'too few in stock')}`);
        continue;
      }
      const sentId = await bot.transport.sendToChat(t.chatId, text).catch((e) => (store.log('repeat', `${t.chatId}: not sent — ` + String((e && e.message) || e).slice(0, 100)), null));
      if (!sentId) continue;
      if (bot.recordOutgoing) bot.recordOutgoing(t.chatId, sentId, text);
      const shownNow = set.restarted ? set.lines.map((l) => l.partNo) : [...(st.shown || []), ...set.lines.map((l) => l.partNo)];
      slot.set(String(id), { shown: shownNow.slice(-500), lastSet: set.lines.map((l) => l.partNo), lastAt: now, sets: (st.sets || 0) + 1 });
      store.log('repeat', `${t.chatId} ${t.customer.name}: sent ${set.lines.length} part(s) bought before — ${set.lines.map((l) => l.partNo).join(', ')}`);
    }
  } finally {
    running = false;
  }
  return done;
}

// ---------------------------------------------------------------- new bills from Odoo, every night
async function syncOdoo(now = Date.now()) {
  const odoo = require('../integrations/odoo');
  if (!odoo.enabled()) return 0;
  const h = history();
  const cur = (h.odoo && h.odoo.partners ? h.odoo : null) || { upTo: (h.csv && h.csv.upTo) || '2026-08-30', partners: {} };
  const from = cur.upTo;
  const today = new Date(now + 5.5 * 60 * MIN).toISOString().slice(0, 10);
  let offset = 0;
  let n = 0;
  let latest = from;
  for (;;) {
    const rows = await odoo._call(
      'account.move.line',
      'search_read',
      [[['move_id.move_type', '=', 'out_invoice'], ['move_id.state', '=', 'posted'], ['display_type', '=', 'product'], ['date', '>', from], ['date', '<', today]]],
      { fields: ['product_id', 'quantity', 'partner_id', 'date', 'move_id'], limit: 2000, offset, order: 'id asc' },
    );
    if (!rows || !rows.length) break;
    for (const r of rows) {
      const pid = Array.isArray(r.partner_id) ? r.partner_id[0] : null;
      const prod = Array.isArray(r.product_id) ? String(r.product_id[1] || '') : '';
      const no = (prod.match(/^\[([^\]]+)\]/) || [])[1] || (prod.match(/#(\S+)\s*$/) || [])[1];
      if (!pid || !no) continue;
      const p = (cur.partners[pid] = cur.partners[pid] || { name: r.partner_id[1] || null, parts: {} });
      const k = String(no).trim();
      const row = (p.parts[k] = p.parts[k] || { name: prod.replace(/^\[[^\]]+\]\s*/, ''), bills: 0, qty: 0, last: '' });
      row.bills++;
      row.qty += Number(r.quantity) || 0;
      if (r.date > row.last) row.last = r.date;
      if (r.date > latest) latest = r.date;
      n++;
    }
    offset += rows.length;
    if (rows.length < 2000) break;
  }
  cur.upTo = latest > from ? latest : from;
  cur.at = new Date(now).toISOString();
  fs.writeFileSync(odooFile(), JSON.stringify(cur));
  store.log('repeat', `Odoo bills read: ${n} line(s) after ${from}, history now up to ${cur.upTo}`);
  return n;
}

let timer = null;
let lastSyncDay = '';
function start(bot) {
  if (timer) return;
  timer = setInterval(() => {
    const now = Date.now();
    if (mode() === 'off') return;
    const day = new Date(now + 5.5 * 60 * MIN).toISOString().slice(0, 10);
    if (istHour(now) === 2 && lastSyncDay !== day) {
      lastSyncDay = day;
      syncOdoo(now).catch((e) => store.log('repeat', 'Odoo read failed: ' + String((e && e.message) || e).slice(0, 100)));
    }
    tick(bot, now).catch((e) => store.log('repeat', String((e && e.message) || e).slice(0, 100)));
  }, 10 * MIN);
  if (timer.unref) timer.unref();
}

// For the dashboard: what was worked out lately, newest first.
function previews(limit = 300) {
  return [...preview.entries()].map(([chatId, p]) => ({ chatId, ...p })).sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, limit);
}

module.exports = { mode, normName, partsOf, nextSet, messageFor, targets, tick, syncOdoo, start, previews, stockAt, shortName, _slot: slot, _reset: () => (cache = { csv: null, csvAt: 0, odoo: null, odooAt: 0 }) };
