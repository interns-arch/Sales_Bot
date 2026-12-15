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
//   REPEAT_SUGGEST_MAX    parts in one pitch (2: "one or two part at once", founder 7 Dec); REPEAT_SUGGEST_MIN fewest (1)
//   REPEAT_SUGGEST_FRESH_DAYS  a part bought within this many days is not pitched (14)
//   REPEAT_SUGGEST_HOURS  IST hours it may send, "11-18"
//   REPEAT_SUGGEST_SKIP   portal account ids never sent to, comma separated
//   REPEAT_SOURCE         portal (default since 14 Dec) | files (the sales-report file + Odoo bills, as before)
//
// FROM THE PORTAL ONLY (founder, 14 Dec: "create a post api for dealer portal where they give information what usually
// customer bought from us and using that data bot nudge to customer like i give you data of customer stop that from
// now"): what a customer usually buys comes from POST /api/portal/purchase-history (core/portalPurchases), by their
// portal buyer id. The files below are not read, and the nightly Odoo read stops, unless REPEAT_SOURCE=files.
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
const MAX = () => Math.min(10, Math.max(1, Number(process.env.REPEAT_SUGGEST_MAX) || 2)); // one or two at once (founder, 7 Dec)
const FRESH_DAYS = () => Math.max(1, Number(process.env.REPEAT_SUGGEST_FRESH_DAYS) || 14); // not bought in this many days
const MIN_SET = () => Math.max(1, Number(process.env.REPEAT_SUGGEST_MIN) || 1);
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

const source = () => (String(process.env.REPEAT_SOURCE || 'portal').trim().toLowerCase() === 'files' ? 'files' : 'portal');
// "Top" = bought on the most bills, then the most pieces, then the latest.
const best = (a, b) => b.bills - a.bills || b.qty - a.qty || (b.last > a.last ? 1 : b.last < a.last ? -1 : 0);

// One customer's parts. -> { matched, parts: [{ partNo, name, bills, qty, last }] } best first.
function partsOf({ name, odooPartnerId, buyerId }) {
  if (source() === 'portal') {
    const r = require('./portalPurchases').partsFor(buyerId);
    return { matched: { portal: r.found }, parts: r.parts.map((p) => ({ ...p, last: p.last || '' })).sort(best) };
  }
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
  return { matched: { csv: Boolean(fromCsv), odoo: Boolean(fromOdoo) }, parts: [...out.values()].sort(best) };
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
// THE BOT'S OWN KNOWLEDGE, ON TOP OF THE HISTORY (founder, 7 Dec: "bot use this dump only for history, after that bot
// store their own knowledge … merge"): orders it placed for them (before Odoo has billed them), parts in their cart now,
// and what they said to earlier pitches. -> { recent:Set, inCart:Set }
function ownKnowledge(buyerId, chatId, now) {
  const recent = new Set();
  const since = now - FRESH_DAYS() * DAY;
  for (const o of store.orders() || []) {
    const who = (o.portalCustomer && o.portalCustomer.buyerId) || (o.customer && o.customer.buyerId);
    if (Number(who) !== Number(buyerId) || o.status !== 'confirmed' || !(Date.parse(o.confirmedAt) >= since)) continue;
    for (const l of o.lines || []) recent.add(normNo(l.partNo || l.item));
  }
  const draft = chatId ? require('./orders').findDraft(chatId) : null;
  const inCart = new Set(((draft && draft.lines) || []).map((l) => normNo(l.partNo || l.item)));
  return { recent, inCart };
}

// -> { lines:[{ partNo, name, qty, usual }], looked, why } — the next parts not pitched yet that are in stock now.
async function nextSet(customer, { odooPartnerId = null, now = Date.now(), chatId = null } = {}) {
  const { parts, matched } = partsOf({ name: customer.name, odooPartnerId, buyerId: customer.buyerId });
  if (!parts.length) return { lines: [], looked: 0, why: matched.portal || matched.csv || matched.odoo ? 'no parts in their history' : source() === 'portal' ? 'the portal has sent no purchase data for them' : 'name not found in the sales history', matched };
  const st = slot.get(String(customer.buyerId)) || { shown: [], sets: 0 };
  // NOT BOUGHT IN THE LAST TWO WEEKS (founder, 7 Dec: "pitch a part which customer at least not buy in last two week"),
  // by the bills or by an order the bot placed; never a part already in their cart; a part they said no to rests 30 days.
  const fresh = new Date(now - FRESH_DAYS() * DAY).toISOString().slice(0, 10);
  const own = ownKnowledge(customer.buyerId, chatId, now);
  const declined = st.declined || {};
  const pool = parts.filter((p) => {
    const k = normNo(p.partNo);
    return !(p.last && p.last >= fresh) && !own.recent.has(k) && !own.inCart.has(k) && !(declined[k] && now - declined[k] < 30 * DAY);
  });
  let shown = new Set((st.shown || []).map(normNo));
  let order = pool.filter((p) => !shown.has(normNo(p.partNo)));
  let restarted = false;
  if (!order.length && pool.length) {
    // All pitched: a new round, the last set left out.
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
      // WHAT THEY USUALLY TAKE ON ONE BILL, IN FULL (founder, 7 Dec: "2 pcs bhej dun? don't reduce number" -> their usual
      // quantity, never lowered to the stock). Pieces per bill, rounded up. Short stock: the cart takes what is there and
      // the rest is offered as an advance order, as for every order.
      const usual = Math.max(1, Math.ceil((Number(p.qty) || 1) / Math.max(1, Number(p.bills) || 1)));
      lines.push({ partNo: p.partNo, name: shortName(s.name || p.name, p.partNo), qty: s.qty, usual, mrp: Number(p.mrp) > 0 ? Number(p.mrp) : null, brand: p.brand || null });
    }
  };
  await take(order);
  // NONE NOT PITCHED YET IN STOCK: a new round — first the parts not in the last pitch, and only then those too.
  if (!lines.length && !restarted) {
    const last = new Set((st.lastSet || []).map(normNo));
    await take(pool.filter((p) => !last.has(normNo(p.partNo))));
    if (!lines.length) await take(pool);
    if (lines.length) restarted = true;
  }
  if (lines.length) await priced(customer.buyerId, lines);
  return { lines, looked, restarted, matched, why: lines.length ? null : 'none of their parts is in stock at their branch (or all bought in the last 2 weeks)' };
}

// THEIR RATE ON EACH PART (founder, 14 Dec: "also i want mrp in body of api, and bot should calculate customer discount
// we give on that part"). The MRP the portal sent; the customer's discount from their portal rules that count today —
// that part's own rule first, then its brand, then "all parts" (core/discountSetup.ruleFor, as every price the bot
// quotes); rate = MRP less it, GST included like the MRP. Rules that cannot be read now: no price is shown at all
// (never an MRP that reads as "no discount"). Each line gets { mrp, pct, rate } or priceKnown: false.
async function priced(buyerId, lines, { now = new Date() } = {}) {
  const withMrp = lines.filter((l) => l.mrp > 0);
  if (!withMrp.length) return lines;
  let rules = null;
  let dealerId = null;
  try {
    const dp = require('../integrations/dealerPortal');
    dealerId = (await dp.dealerIdForAccount(buyerId)).dealerId || null;
    rules = dealerId ? await dp.activeDiscounts(buyerId) : [];
  } catch (e) {
    store.log('repeat', `account ${buyerId}: discount rules not read — no price in the pitch: ${String((e && e.message) || e).slice(0, 80)}`);
    for (const l of withMrp) l.priceKnown = false;
    return lines;
  }
  const { ruleFor } = require('./discountSetup');
  for (const l of withMrp) {
    const rule = dealerId ? ruleFor(rules, { dealerId, partNo: l.partNo, brand: l.brand, qty: l.usual || 1, now }) : null;
    l.pct = rule ? Number(rule.discount_value) || 0 : 0;
    l.rate = Math.round(l.mrp * (1 - l.pct / 100) * 100) / 100;
    l.priceKnown = true;
  }
  return lines;
}
const rupees = (v) => '₹' + Number(v).toLocaleString('en-IN', { minimumFractionDigits: Number(v) % 1 ? 2 : 0, maximumFractionDigits: 2 });
// "MRP ₹2,210 · Discount 15% → ₹1,878.50/pc" | "MRP ₹2,210/pc" | null
function priceLine(l) {
  if (!(l.mrp > 0) || l.priceKnown !== true) return null;
  return l.pct > 0 ? `MRP ${rupees(l.mrp)} · Discount ${l.pct}% → ${rupees(l.rate)}/pc` : `MRP ${rupees(l.mrp)}/pc`;
}

// THE PITCH (founder, 7 Dec: "sir aap ye part aksar lete hai to kya mai aapko ye part de du"). Stock: more than 10 →
// "available"; 10 or fewer → the count. Their "haan" puts these parts, at the usual quantity, in the cart (agent tool
// repeat_offer "accept").
function messageFor(customer, lines) {
  const stock = (q) => (q > 10 ? 'abhi stock mein available hai' : `abhi stock mein sirf ${q} pcs hain`);
  const pcs = (n) => `${n} pcs`;
  if (lines.length === 1) {
    const l = lines[0];
    const price = priceLine(l);
    return `Namaste 🙏 Sir, aap *${l.name || l.partNo}* (${l.partNo}) aksar humse lete hain — ${stock(l.qty)}.${price ? '\n' + price : ''}\nKya main aapke liye *${pcs(l.usual)}* bhej dun? (haan / nahi)\n${CHANGE_HINT(l.partNo)}`;
  }
  return [
    'Namaste 🙏 Sir, ye parts aap aksar humse lete hain:',
    '',
    // A BLANK LINE BETWEEN PARTS (founder, 14 Dec: "make line space between parts").
    ...lines.flatMap((l, i) => [...(i ? [''] : []), `${i + 1}. *${l.name || l.partNo}* (${l.partNo}) — ${stock(l.qty)}` + (priceLine(l) ? '\n    ' + priceLine(l) : '')]),
    '',
    `Kya main aapke liye ye bhej dun — ${lines.map((l) => `${l.partNo} × ${l.usual}`).join(', ')}? (haan / nahi)`,
    CHANGE_HINT(lines[lines.length - 1].partNo),
  ].join('\n');
}
// THEIR OWN QUANTITY (founder, 14 Dec: "if customer want to change quantity then can bot do this"): said in the pitch,
// read by agent/tools/repeatOffer "change".
const CHANGE_HINT = (partNo) => `Quantity badalni ho to likhiye, jaise "${partNo} 10".`;

// A quantity of their own for pitched parts: [{ partNo, qty }] — qty 0 takes the part out. Parts not in the pitch are
// left out (-> unknown). -> { offer, changed, unknown, empty } | null when no pitch is open.
function changeOffer(chatId, changes) {
  const o = offerFor(chatId);
  if (!o) return null;
  const parts = o.parts.map((p) => ({ ...p }));
  const changed = [];
  const unknown = [];
  for (const c of changes || []) {
    const p = parts.find((x) => normNo(x.partNo) === normNo(c && c.partNo));
    const q = Math.floor(Number(c && c.qty));
    if (!p || !(q >= 0)) {
      unknown.push(String((c && c.partNo) || ''));
      continue;
    }
    p.qty = q;
    changed.push({ partNo: p.partNo, qty: q });
  }
  const left = parts.filter((p) => p.qty > 0);
  if (!changed.length) return { offer: o, changed, unknown, empty: false };
  if (!left.length) return { offer: { ...o, parts: [] }, changed, unknown, empty: true };
  const next = { ...o, parts: left, changedAt: Date.now() };
  offers.set(chatId, next);
  store.log('repeat', `${chatId}: pitch quantities changed — ${left.map((p) => p.partNo + ' x' + p.qty).join(', ')}`);
  return { offer: next, changed, unknown, empty: false };
}
// The pitch again with their quantities: "CTHNKAM889WP × 5, CT001 GREEN × 10 — bhej dun? (haan / nahi)".
const changedText = (o) => `Theek hai ji 🙏 — ${o.parts.map((p) => `${p.partNo} × ${p.qty}`).join(', ')}. Bhej dun? (haan / nahi)`;

// THE OPEN PITCH of a chat, for the customer's answer (agent/tools/repeatOffer; agent/memory shows it). Until the next
// pitch, a yes, a no, or 3 days.
const offers = chatState.slot('repeatSuggest.offer', { maxAgeMs: 3 * DAY });
const offerFor = (chatId) => (chatId ? offers.get(chatId) || null : null);
function closeOffer(chatId, outcome, now = Date.now()) {
  const o = offerFor(chatId);
  if (!o) return null;
  offers.delete(chatId);
  const st = slot.get(String(o.buyerId)) || { shown: [], sets: 0 };
  const key = outcome === 'declined' ? 'declined' : 'accepted';
  const map = { ...(st[key] || {}) };
  for (const p of o.parts) map[normNo(p.partNo)] = now;
  slot.set(String(o.buyerId), { ...st, [key]: map });
  store.log('repeat', `${chatId}: pitch ${outcome} — ${o.parts.map((p) => p.partNo).join(', ')}`);
  return o;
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

// NEW PURCHASE DATA FROM THE PORTAL (core/portalPurchases.receive): a customer never pitched yet is looked at again in
// the next round, not after the 3-day wait a check with nothing to send started (founder, 14 Dec: Customer Testing's
// parts came at 12:43, the wait from a check the day before held them to 16 Dec). After a real pitch the 3 days stand.
function dataArrived(buyerId) {
  const k = String(Number(buyerId));
  const st = slot.get(k);
  if (!st || Number(st.sets) > 0 || st.sentAt) return false;
  if (!st.lastAt && !st.previewAt) return false;
  slot.set(k, { ...st, lastAt: 0, previewAt: 0 });
  store.log('repeat', `account ${k}: new purchase data from the portal — looked at in the next round`);
  return true;
}

// ---------------------------------------------------------------- the round
let running = false;
async function tick(bot, now = Date.now(), { perTick = 12 } = {}) {
  const m = mode();
  if (m === 'off' || running || !bot || !bot.transport) return 0;
  const [from, to] = hours();
  const h = istHour(now);
  if (h < from || h >= to) return 0;
  if (source() === 'portal' ? !require('./portalPurchases').stats().customers : !history().csv && !history().odoo) return 0;
  running = true;
  let done = 0;
  try {
    const skip = new Set(skipIds());
    for (const t of await targets(now)) {
      if (done >= perTick) break;
      const id = Number(t.customer.buyerId);
      if (skip.has(id) || !t.customer.branchId) continue;
      // NO PORTAL DATA FOR THEM: not looked at, no wait started, no turn of this round used — the pitch can go as soon
      // as the portal sends their parts (founder, 14 Dec: "check why customer testing not get msg").
      if (source() === 'portal' && !require('./portalPurchases').partsFor(id).found) continue;
      const st = slot.get(String(id)) || { shown: [], sets: 0 };
      const last = m === 'dry' ? st.previewAt || 0 : st.lastAt || 0;
      if (now - last < everyMs()) continue;
      if (!t.group && t.lastInAt && now - t.lastInAt > 23 * 60 * MIN) continue;
      if (busy(t.chatId, now)) continue;
      const acc = source() === 'files' ? await require('../integrations/dealerPortal').account(id).catch(() => null) : null;
      const set = await nextSet({ ...t.customer, name: (acc && (acc.name || acc.customer_name)) || t.customer.name }, { odooPartnerId: acc && acc.odoo_partner_id, now, chatId: t.chatId });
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
      slot.set(String(id), { ...st, shown: shownNow.slice(-500), lastSet: set.lines.map((l) => l.partNo), lastAt: now, sentAt: now, sets: (st.sets || 0) + 1 });
      // Open for their answer: "haan" puts these in the cart (agent/tools/repeatOffer).
      offers.set(t.chatId, { buyerId: id, customer: t.customer.name, at: now, parts: set.lines.map((l) => ({ partNo: l.partNo, name: l.name, qty: l.usual, stock: l.qty, ...(l.priceKnown ? { mrp: l.mrp, discountPercent: l.pct, rate: l.rate } : {}) })) });
      require('./lastAsked').note(t.chatId, text);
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
    if (source() === 'files' && istHour(now) === 2 && lastSyncDay !== day) {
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

module.exports = { changeOffer, changedText, source, dataArrived, priced, priceLine, offerFor, closeOffer, offers, mode, normName, partsOf, nextSet, messageFor, targets, tick, syncOdoo, start, previews, stockAt, shortName, _slot: slot, _reset: () => (cache = { csv: null, csvAt: 0, odoo: null, odooAt: 0 }) };
