'use strict';
// ONE STOCK ENQUIRY, PART BY PART, THEN SUMMED UP (founder, 4 Dec: "each part gets its own reply … after 5–10 minutes
// of silence send Available / Not Available / Part Not Found … keep the original serial numbers … Yes: order only
// the available parts … never punch without the customer's confirmation").
//
// Every part asked in a chat — typed, from a photo or a voice note, by a customer in a group or their own chat, or by
// our agent for a chosen customer — is a line of the chat's enquiry, with its serial number. Asked again: the same
// line, the same number. Each part is answered by itself when asked (agent/tools/commerce, staffOrders part_details);
// what was answered before is not repeated. Once the chat has been quiet ENQUIRY_QUIET_GROUP_MIN (10) minutes in a
// group, ENQUIRY_QUIET_CHAT_MIN (5) in a personal chat, the stock is checked again and up to three summaries go:
// Available (with the question to punch), Not Available (what is short), Part Not Found (to check and send again).
// None is sent empty. A new enquiry is answered first and starts the count again.
//
// Their yes (agent/tools/enquiry) puts the open lines in the cart at the quantity asked — only what is in stock is
// punched, the rest is offered as an advance order after the punch, as for every order — and sends the Draft SO;
// the punch waits for their "haan" to it. A no marks the lines declined. Nothing closes on a timeout: an open enquiry
// stays until it is ordered, declined or replaced (keep-open-work). ENQUIRY_FLOW=off turns it all off.
const store = require('../store');
const chatState = require('./chatState');

const MIN = 60 * 1000;
const slot = chatState.slot('enquiry.session', { maxAgeMs: 7 * 24 * 60 * MIN }); // key -> session
let timer = null;

const on = () => !/^(off|false|0|no)$/i.test(String(process.env.ENQUIRY_FLOW || 'on').trim());
const quietMs = (s) => Math.max(1, Number(s.group ? process.env.ENQUIRY_QUIET_GROUP_MIN : process.env.ENQUIRY_QUIET_CHAT_MIN) || (s.group ? 10 : 5)) * MIN;
const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const isGroupChat = (chatId) => /@whapi|@g\.us|^wag-/.test(String(chatId || ''));
const keyOf = (chatId, buyerId) => String(chatId) + (buyerId ? '|' + buyerId : '');

// The stock a line has against what was asked: available / partial / na.
function statusOf(l, asked) {
  const have = l.source === 'unavailable' ? 0 : Math.max(0, Math.floor(Number(l.available) || 0));
  return { have, status: have >= asked ? 'available' : have > 0 ? 'partial' : 'na' };
}

function moneyOf(l) {
  const mrp = Number(l.mrp) > 0 ? Number(l.mrp) : null;
  const rate = l.pricedForCustomer && Number(l.rate) > 0 ? Number(l.rate) : null;
  let pct = rate ? Number(l.discountPercent) || 0 : 0;
  if (rate && !(pct > 0) && mrp && rate < mrp) pct = Math.round((1 - rate / mrp) * 10000) / 100;
  return { mrp, rate, pct: pct > 0 ? pct : 0 };
}

// The session a chat (and, for our agents, the chosen customer) is in.
function sessionFor(chatId, customer) {
  const buyerId = customer && customer.buyerId ? Number(customer.buyerId) : null;
  return slot.get(keyOf(chatId, buyerId)) || null;
}

// The open session of a chat, whichever customer (the customer's own chat has one).
function openFor(chatId) {
  if (!chatId) return null;
  let best = null;
  for (const [, s] of slot.entries()) {
    if (s.chatId !== chatId || !s.lines.some((l) => l.state === 'open')) continue;
    if (!best || s.lastAt > best.lastAt) best = s;
  }
  return best;
}

// Parts just answered in a chat. `lines`: the portal's lines (partNo, qty asked, available, mrp, rate …).
// `notFound`: what they wrote that is not a part we know. -> the lines touched, with their serial numbers.
function record({ chatId, customer = null, staff = false, group = null, lines = [], notFound = [] }, now = Date.now()) {
  if (!on() || !chatId) return [];
  const buyerId = customer && customer.buyerId ? Number(customer.buyerId) : null;
  const key = keyOf(chatId, buyerId);
  const s = slot.get(key) || { key, chatId, buyerId, customer: null, staff: Boolean(staff), group: group == null ? isGroupChat(chatId) : Boolean(group), lines: [], next: 1, startedAt: now, lastAt: now, summedAt: 0 };
  if (customer) s.customer = { buyerId: customer.buyerId || null, name: customer.name || null, branchId: customer.branchId || null, phone: customer.phone || null };
  const touched = [];
  const put = (partNo, fields) => {
    const k = norm(partNo);
    if (!k) return;
    let row = s.lines.find((x) => norm(x.partNo) === k || (x.asText && norm(x.asText) === k));
    if (!row) {
      row = { n: s.next++, partNo: String(partNo).trim() };
      s.lines.push(row);
    }
    Object.assign(row, fields, { at: new Date(now).toISOString(), state: 'open', replied: true });
    // What the part's own answer told them (summarise: one part told so already is not told again).
    row.answeredAs = toldAs(row);
    touched.push(row);
  };
  for (const l of lines) {
    if (!l || l.source === 'unidentified' || l.source === 'unknown') continue;
    const asked = Math.max(1, Math.floor(Number(l.qty) || 1));
    const { have, status } = statusOf(l, asked);
    const m = moneyOf(l);
    const name = require('./partCard').nameOf(l);
    put(l.partNo || l.item, { asText: l.requested || l.item || null, name, brand: l.brand || null, asked, qtyKnown: l.qtyKnown !== false, available: Math.min(have, asked), status, mrp: m.mrp, rate: m.rate, pct: m.pct });
  }
  for (const w of notFound) {
    const text = String((w && w.item) || w || '').trim();
    if (!text) continue;
    const already = s.lines.find((x) => norm(x.partNo) === norm(text) && x.status !== 'notfound');
    if (already) continue;
    put(text, { asText: text, name: null, asked: Math.max(1, Math.floor(Number(w && w.qty) || 1)), available: 0, status: 'notfound', mrp: null, rate: null, pct: 0 });
  }
  if (!touched.length) return [];
  s.lastAt = now;
  slot.set(key, s);
  return touched;
}

// Someone wrote in the chat: the quiet time starts again (a customer still talking is not done asking).
function touch(chatId, now = Date.now()) {
  if (!chatId) return;
  for (const [k, s] of slot.entries()) if (s.chatId === chatId && s.lines.some((l) => l.state === 'open') && s.summedAt < s.lastAt) slot.set(k, { ...s, lastAt: Math.max(s.lastAt, now) });
}

const pcs = (n) => `${n} Pcs`;
const rupees = (n) => '₹' + Math.round(Number(n)).toLocaleString('en-IN');

// The split under a part asked for more than there is (founder, 4 Dec).
function splitLine(asked, have, t) {
  return t(`  Requested: ${pcs(asked)} · Available: ${pcs(have)} (Partially Available) · Remaining: ${pcs(asked - have)} (Not Available)`, `  Requested: ${pcs(asked)} · Available: ${pcs(have)} (Partially Available) · Remaining: ${pcs(asked - have)} (Not Available)`);
}

// What a line was when a summary last told it; a line told just so is not told again (Kalra Motors, 5 Dec: the same
// Not Available list went to the group three times, once for each new part asked).
const toldAs = (l) => [l.status, l.asked, l.available].join('/');
const isNew = (l) => l.told !== toldAs(l);

// The three summaries of a session's open lines, in serial order. -> [text] (none empty). Available: every open
// available line (the punch question is about all of them), sent only when one of them is new. Not Available and
// Part Not Found: only the lines not told before.
function summaries(s, t) {
  const open = s.lines.filter((l) => l.state === 'open').sort((a, b) => a.n - b.n);
  const availAll = open.filter((l) => l.status === 'available' || l.status === 'partial');
  const avail = availAll.some(isNew) ? availAll : [];
  const short = open.filter((l) => (l.status === 'na' || l.status === 'partial') && isNew(l));
  const missing = open.filter((l) => l.status === 'notfound' && isNew(l));
  const head = (l) => `${l.n}. *${l.partNo}*${l.name ? ' — ' + l.name : ''}`;
  const out = [];
  if (avail.length) {
    const rows = avail.map((l) => {
      const bits = [l.qtyKnown === false ? t('In stock', 'Stock mein hai') : `Available: ${pcs(l.available)}`];
      if (l.mrp) bits.push(`MRP: ${rupees(l.mrp)}`);
      if (l.mrp) bits.push(t(`Discount: ${l.pct > 0 ? l.pct + '%' : 'none'}`, `Discount: ${l.pct > 0 ? l.pct + '%' : 'nahi'}`));
      return head(l) + '\n   ' + bits.join(' · ');
    });
    const ask = s.buyerId
      ? s.staff
        ? t('Shall I put the available pieces in the cart? (yes / no)', 'Available pieces cart mein daal dun? (haan / nahi)')
        : t('Shall we punch the order for the available pieces? (yes / no)', 'Kya hum available pieces ka order punch kar dein? (haan / nahi)')
      : null;
    out.push([t('✅ *Available*', '✅ *Available*'), rows.join('\n\n'), ask].filter(Boolean).join('\n\n'));
  }
  if (short.length) {
    const rows = short.map((l) => head(l) + '\n   ' + (l.qtyKnown === false ? 'Not available' : `Not available: ${pcs(l.asked - l.available)}`));
    out.push([t('❌ *Not Available*', '❌ *Not Available*'), rows.join('\n\n')].join('\n\n'));
  }
  if (missing.length) {
    const rows = missing.map((l) => `${l.n}. *${l.asText || l.partNo}*`);
    out.push([t('🔍 *Part Not Found*', '🔍 *Part Not Found*'), rows.join('\n'), t('Please check these part numbers and send them again (a photo of the label helps).', 'Kripya ye part number check karke dobara bhejiye (label ki photo bhi chalegi).')].join('\n\n'));
  }
  return out;
}

// The stock and price of the open lines, as they are now (founder: "stock always from the latest data").
async function freshen(s) {
  const open = s.lines.filter((l) => l.state === 'open' && l.status !== 'notfound');
  if (!open.length) return;
  let fresh;
  try {
    fresh = await require('./availability').resolve(open.map((l) => ({ item: l.partNo, qty: l.asked })), s.customer || null);
  } catch (_) {
    return;
  }
  open.forEach((l, i) => {
    const f = fresh && fresh[i];
    if (!f || f.source === 'unknown' || f.source === 'unidentified') return;
    const { have, status } = statusOf(f, l.asked);
    const m = moneyOf(f);
    Object.assign(l, { available: Math.min(have, l.asked), status, ...(m.mrp ? { mrp: m.mrp } : {}), ...(m.rate ? { rate: m.rate, pct: m.pct } : {}) });
  });
}

// One look at every session. -> how many were summed up.
const PDF_FROM = () => Math.max(2, Number(process.env.ENQUIRY_PDF_FROM) || 10);

// 10+ PARTS: ONE PDF AND ONE SHORT MESSAGE (founder, 4 Dec: "build pdf for 10+ parts"). -> { data, counts }
function pdfData(s) {
  const open = s.lines.filter((l) => l.state === 'open').sort((a, b) => a.n - b.n);
  const available = open.filter((l) => l.status === 'available' || l.status === 'partial');
  const short = open.filter((l) => l.status === 'na' || l.status === 'partial');
  const missing = open.filter((l) => l.status === 'notfound');
  const total = available.reduce((n, l) => n + (Number(l.rate) || Number(l.mrp) || 0) * (Number(l.available) || 0), 0);
  return {
    data: {
      customer: s.customer || {},
      title: 'Stock enquiry',
      available: available.map((l) => ({ n: l.n, partNo: l.partNo, name: l.name, brand: l.brand || '', asked: l.qtyKnown === false ? '' : l.asked, available: l.available, mrp: l.mrp, pct: l.pct, rate: l.rate })),
      notAvailable: short.map((l) => ({ n: l.n, partNo: l.partNo, name: l.name, short: l.qtyKnown === false ? '' : l.asked - l.available })),
      notFound: missing.map((l) => ({ n: l.n, text: l.asText || l.partNo, qty: l.asked })),
    },
    counts: { parts: open.length, available: available.length, short: short.length, missing: missing.length, total },
  };
}

function pdfText(s, counts, t) {
  const head = [
    `📋 *${counts.parts} parts*`,
    counts.available ? `✅ ${counts.available} available` : null,
    counts.short ? `❌ ${counts.short} not available` : null,
    counts.missing ? `🔍 ${counts.missing} not found` : null,
  ].filter(Boolean).join(' · ');
  const total = counts.total > 0 ? `${t('Total for the available pieces', 'Available pieces ka total')}: ${rupees(counts.total)}` : null;
  const ask = counts.available && s.buyerId
    ? s.staff
      ? t('Shall I put the available pieces in the cart? (yes / no)', 'Available pieces cart mein daal dun? (haan / nahi)')
      : t('Shall we punch the order for the available pieces? (yes / no)', 'Kya hum available pieces ka order punch kar dein? (haan / nahi)')
    : null;
  const nf = counts.missing ? t('Please check the parts under "Part Not Found" and send them again.', '"Part Not Found" wale part number check karke dobara bhejiye.') : null;
  return [head, total, nf, ask].filter(Boolean).join('\n\n');
}

const openCount = (s) => s.lines.filter((l) => l.state === 'open').length;

// The summaries of one session, sent now. -> how many messages.
async function summarise(bot, key, s, now = Date.now()) {
  // Marked first: a summary is sent once for each quiet spell, whatever the send does.
  slot.set(key, { ...s, summedAt: now });
  await freshen(s);
  if (!slot.get(key)) return 0; // cancelled while the stock was read
  if (!s.lines.some((l) => l.state === 'open' && isNew(l))) {
    store.log('enquiry', `${s.chatId}: nothing new since the last summary — not sent again`);
    return 0;
  }
  // ONE PART, ALREADY ANSWERED JUST SO, IS NOT SUMMED UP (founder, 7 Dec, "Fix 1–4"; live, Car Place 16100M68P01,
  // the Celerio bumper, the Creta bumper: "❌ Not Available" at once, then the same part as a "❌ *Not Available*" card
  // 10–11 minutes later). The summary gathers several parts; for a single not-available part, already told, it
  // only repeats itself.
  const fresh = s.lines.filter((l) => l.state === 'open' && isNew(l));
  if (fresh.length === 1 && fresh[0].status === 'na' && fresh[0].answeredAs === toldAs(fresh[0])) {
    for (const l of s.lines) if (l.state === 'open') l.told = toldAs(l);
    slot.set(key, { ...s, summedAt: now });
    store.log('enquiry', `${s.chatId}: one part, not available, already answered — no summary`);
    return 0;
  }
  const t = require('./lang').for(s.chatId);
  let count = 0;
  const send = async (text) => {
    const id = await bot.transport.sendToChat(s.chatId, text);
    if (bot.recordOutgoing) bot.recordOutgoing(s.chatId, id, text);
    count++;
  };
  if (openCount(s) >= PDF_FROM() && bot.transport.sendDocument) {
    const { data, counts } = pdfData(s);
    const buf = await require('./pdf').enquiryPdf(data);
    const day = new Date(now + 5.5 * 60 * MIN).toISOString().slice(0, 10);
    const file = `Stock enquiry ${String((s.customer && s.customer.name) || '').replace(/[^\w .-]+/g, '').trim().slice(0, 40) || 'parts'} ${day}.pdf`.replace(/\s+/g, ' ');
    // ONE MESSAGE: the PDF with the summary as its caption (founder, 7 Dec: "pdf summary, easy to view in one
    // message"). A file the group service refused goes again as text, so the question is never lost.
    const text = pdfText(s, counts, t);
    const id = await bot.transport.sendDocument(s.chatId, buf, file, 'application/pdf', text);
    count++;
    if (!id) await send(text);
    else {
      if (bot.recordOutgoing) bot.recordOutgoing(s.chatId, id, text);
      require('./lastAsked').note(s.chatId, text);
    }
  } else {
    for (const text of summaries(s, t)) await send(text);
  }
  const asked = s.buyerId && s.lines.some((l) => l.state === 'open' && (l.status === 'available' || l.status === 'partial'));
  for (const l of s.lines) if (l.state === 'open') l.told = toldAs(l);
  slot.set(key, { ...s, summedAt: now, askOpen: Boolean(asked) });
  store.log('enquiry', `${s.chatId}: summary sent (${count} message(s), ${openCount(s)} open line(s))`);
  return count;
}

// A list of 10+ parts asked at once: its PDF now, not after the quiet. -> sent?
async function sendNow(bot, chatId, customer, now = Date.now()) {
  if (!on() || !bot || !bot.transport || !bot.transport.sendDocument) return false;
  const key = keyOf(chatId, customer && customer.buyerId ? Number(customer.buyerId) : null);
  const s = slot.get(key);
  if (!s || openCount(s) < PDF_FROM()) return false;
  try {
    return (await summarise(bot, key, s, now)) > 0;
  } catch (e) {
    store.log('enquiry', `${chatId}: PDF not sent: ` + String((e && e.message) || e).slice(0, 100));
    return false;
  }
}

// One look at every session. -> how many were summed up.
async function tick(bot, now = Date.now()) {
  if (!on() || !bot || !bot.transport) return 0;
  let sent = 0;
  for (const [key, s] of slot.entries()) {
    if (!s.lines.some((l) => l.state === 'open')) {
      if (now - s.lastAt > 24 * 60 * MIN) slot.delete(key);
      continue;
    }
    if (s.summedAt >= s.lastAt || now - s.lastAt < quietMs(s)) continue;
    if (require('./takeover').active(s.chatId)) continue;
    try {
      if (await summarise(bot, key, s, now)) sent++;
    } catch (e) {
      store.log('enquiry', `${s.chatId}: summary failed: ` + String((e && e.message) || e).slice(0, 100));
    }
  }
  return sent;
}

// Their answer. -> the lines it is about.
function close(chatId, buyerId, state, now = Date.now()) {
  const key = keyOf(chatId, buyerId);
  const s = slot.get(key);
  if (!s) return [];
  const done = s.lines.filter((l) => l.state === 'open');
  for (const l of done) Object.assign(l, { state: l.status === 'notfound' ? 'dropped' : state, answeredAt: new Date(now).toISOString() });
  slot.set(key, { ...s, askOpen: false, lastAt: s.lastAt });
  const answered = done.filter((l) => l.status !== 'notfound');
  // Inventory Intelligence demand event (off unless INVENTORY_DEMAND_CAPTURE_ENABLED; never throws).
  try {
    require('./inventoryIntelligence/events').onAnswered({ chatId, buyerId, state, lines: answered, at: now, phone: s.customer && s.customer.phone });
  } catch (_) {
    /* a record, never a gate */
  }
  return answered;
}

// AN ORDER PUNCHED ANY OTHER WAY (founder, 7 Dec; live, Kalra Motors: 82202M74LA3 punched as order 5051 by the
// agent's own add_to_order, then the 12- and 14-part enquiry PDFs still listed it as available and asked again
// "Kya hum available pieces ka order punch kar dein?"). The parts of a confirmed order are no longer open in that
// chat's enquiry, for that customer. -> the lines closed.
function ordered(chatId, buyerId, partNos, now = Date.now()) {
  if (!chatId) return [];
  const want = new Set((partNos || []).map(norm).filter(Boolean));
  if (!want.size) return [];
  const done = [];
  for (const [key, s] of slot.entries()) {
    if (s.chatId !== chatId) continue;
    if (buyerId && s.buyerId && Number(s.buyerId) !== Number(buyerId)) continue;
    let hit = false;
    for (const l of s.lines) {
      if (l.state !== 'open' || l.status === 'notfound' || !want.has(norm(l.partNo))) continue;
      Object.assign(l, { state: 'ordered', answeredAt: new Date(now).toISOString() });
      done.push(l);
      hit = true;
    }
    if (hit) slot.set(key, { ...s, askOpen: s.lines.some((l) => l.state === 'open' && (l.status === 'available' || l.status === 'partial')) && Boolean(s.askOpen) });
  }
  if (done.length) store.log('enquiry', `${chatId}: ${done.map((l) => '#' + l.n + ' ' + l.partNo).join(', ')} ordered — off the open list`);
  return done;
}

// The sessions of a chat a cancel or a "ye hata do" is about: the customer's own chat or group has one customer; our
// agents' chat has one for each customer they chose.
function mine(chatId, buyerId) {
  const buyer = Number(buyerId) || null;
  return [...slot.entries()].filter(([, s]) => s.chatId === chatId && (!s.staff || (Number(s.buyerId) || null) === buyer));
}

// THE CART WAS CANCELLED (founder, 18 Dec; core/cartClear): the enquiry goes with it, so no summary brings its parts
// back, and the next part starts a new list at serial 1. -> how many open parts went.
function drop(chatId, buyerId) {
  let n = 0;
  for (const [key, s] of mine(chatId, buyerId)) {
    n += openCount(s);
    slot.delete(key);
  }
  return n;
}

// ONE PART IS NOT WANTED ANY MORE: off the list; the others keep their serial numbers. -> the lines taken off.
function remove(chatId, buyerId, partNos) {
  const want = new Set((partNos || []).map(norm).filter(Boolean));
  const done = [];
  if (!chatId || !want.size) return done;
  for (const [key, s] of mine(chatId, buyerId)) {
    const hits = s.lines.filter((l) => l.state === 'open' && (want.has(norm(l.partNo)) || (l.asText && want.has(norm(l.asText)))));
    if (!hits.length) continue;
    for (const l of hits) Object.assign(l, { state: 'dropped', told: null });
    done.push(...hits);
    slot.set(key, { ...s, askOpen: Boolean(s.askOpen) && s.lines.some((l) => l.state === 'open' && (l.status === 'available' || l.status === 'partial')) });
  }
  if (done.length) store.log('enquiry', `${chatId}: ${done.map((l) => '#' + l.n + ' ' + l.partNo).join(', ')} not wanted — off the list`);
  return done;
}

// What a yes orders: each open line at the quantity asked, in serial order (not-found lines never).
function orderItems(s) {
  return s.lines
    .filter((l) => l.state === 'open' && l.status !== 'notfound')
    .sort((a, b) => a.n - b.n)
    .map((l) => ({ partNumber: l.partNo, qty: l.asked, available: l.available, n: l.n }));
}

function start(bot) {
  if (timer) return;
  timer = setInterval(() => tick(bot).catch((e) => store.log('enquiry', String((e && e.message) || e).slice(0, 100))), MIN);
  if (timer.unref) timer.unref();
}

module.exports = { on, record, touch, tick, start, sendNow, pdfData, pdfText, PDF_FROM, summaries, splitLine, sessionFor, openFor, close, ordered, drop, remove, orderItems, keyOf, slot, quietMs };
