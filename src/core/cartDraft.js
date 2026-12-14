'use strict';
// THE DRAFT SO BEFORE THE PUNCH (founder, 17 Oct: "after the confirmation of
// part in the cart you will send a draft so and let the agent or customer
// confirm the draft so then if agent say yes then you will confirm and punch
// the order or if the agent or customer says no then you will again ask what
// to change in the cart ... and if the agents says no you will also ask for to
// cancle the cart"; he chose the bot's own draft, nothing on the portal until
// "haan").
//
//   place_order            -> this draft PDF, made from the cart; "Sahi hai?"
//   "haan"                 -> punched AND confirmed in one step
//   first "nahi"           -> "kya badalna hai?"; the cart is changed, and the
//                             next place_order sends a new draft
//   a later "nahi"         -> "aur kuch badalna hai, ya cancel?"
//   "cancel"               -> the cart is cancelled; nothing was ever punched
//
// What the draft showed is remembered by a fingerprint of the cart, so "haan"
// punches exactly the cart that was seen; a cart changed since gets a new
// draft first.
const store = require('../store');
const chatState = require('./chatState');

const slot = chatState.slot('cartDraft', { maxAgeMs: 24 * 60 * 60 * 1000 }); // chatId -> { orderId, hash, round, at }

const inStock = (l) => Math.min(Number(l.qty) || 0, Number(l.available) || 0);

// The cart as it would be punched: what is in stock, at the cart's rates.
function linesOf(order) {
  const real = (order.lines || []).filter((l) => l.source !== 'unidentified' && l.source !== 'unknown');
  return {
    lines: real
      .filter((l) => inStock(l) > 0)
      .map((l) => ({
        partNo: l.partNo || l.item,
        name: l.partName || l.name || l.item || '',
        brand: l.brand || null,
        qty: inStock(l),
        mrp: Number(l.mrp) || null,
        discountPercent: Number(l.discountPercent) || 0,
        rate: Number(l.rate) || Number(l.price) || Number(l.mrp) || 0,
        taxPercent: Number(l.taxPercent) || null,
      })),
    notInStock: real.filter((l) => inStock(l) < (Number(l.qty) || 0)).map((l) => ({ partNo: l.partNo || l.item, qty: (Number(l.qty) || 0) - inStock(l) })),
  };
}

function hashOf(order) {
  return (order.lines || [])
    .map((l) => [l.partNo || l.item, Number(l.qty) || 0, inStock(l), Number(l.rate) || 0].join(':'))
    .sort()
    .join('|');
}

const get = (chatId) => slot.get(chatId) || null;

// A DRAFT THEY AGREED IS AGREED (founder, 2 Nov: "when order punch on hold due to
// credit block and dealer portal down, it ask again for confirmation with customer
// draft so"). Their "haan" is kept on the order: the punch held on credit, or waiting
// for the portal, comes back to the same cart with no second draft, though a "hi", a
// queue or a restart cleared the chat's own record. The same cart means what the draft
// showed: stock or a rate that really moved gets a new draft, as ever. For a day: older
// than that, today's stock and rate are shown first (customerBot isStaleHeld).
const AGREED_MS = 24 * 60 * 60 * 1000;
function agree(order) {
  order.draftAgreed = { cart: hashOf(order), at: Date.now() };
  store.save();
}
const agreed = (order, now = Date.now()) => Boolean(order && order.draftAgreed && order.draftAgreed.cart === hashOf(order) && now - order.draftAgreed.at < AGREED_MS);
const clear = (chatId) => {
  slot.delete(chatId);
  // Ordered or cancelled: what was offered is done with too.
  require('./offeredParts').forget(chatId);
};

// NO DRAFT SO IN THESE GROUPS (founder, 5 Dec: "on kalra group only when customer say ok for any order punch directly
// . this rule is only for kalra motor"; live, ORD-2352: the "Ok" brought a draft SO nobody answered). Their "ok" to the
// cart punches at once; the punch check (core/punchCheck) still reads that it is a real go-ahead. DIRECT_PUNCH_GROUPS
// (group ids, comma-separated) replaces the list; empty switches it off.
const DIRECT_PUNCH = String(process.env.DIRECT_PUNCH_GROUPS != null ? process.env.DIRECT_PUNCH_GROUPS : '120363022034790269') // Kalra Motors
  .split(/[,\s]+/)
  .map((g) => g.replace(/\D/g, ''))
  .filter(Boolean);
// EVERY CUSTOMER'S GROUP TOO (founder, 14 Dec: "on group if customer say haan, bill kardo, kardo, on part bot directly
// punch the available item part"; live, Anil Trading Impex 13 Dec and Vinod Automobile Reg 11 Dec: "haan" / "Kar
// dijiye" brought a draft SO and a second "Sahi hai?"). A group linked to a customer (core/groupCustomer, never one of
// ours) is a direct-punch group: their go-ahead punches the in-stock lines at once; the punch check still reads that it is
// one. DIRECT_PUNCH_CUSTOMER_GROUPS=off goes back to the draft SO first (Kalra's list above stays either way).
const allCustomerGroups = () => String(process.env.DIRECT_PUNCH_CUSTOMER_GROUPS || 'on').toLowerCase() !== 'off';
function directPunch(chatId) {
  const d = String(chatId || '').replace(/\D/g, '');
  if (!d) return false;
  if (DIRECT_PUNCH.includes(d)) return true;
  if (!allCustomerGroups() || !/^wag-|@g\.us$/.test(String(chatId))) return false;
  try {
    return Boolean(require('./groupCustomer').get(chatId));
  } catch (_) {
    return false;
  }
}

// Was this exact cart shown as a draft in this chat?
function seen(chatId, order) {
  return Boolean(module.exports._testSkip) || directPunch(chatId) || shown(chatId, order); // scripts/smoke: the older checks punch on the first yes
}

// THEIR YES CAME AFTER THE DRAFT (founder, 16 Nov: "why bot don't take confirmation on draft so and punch order
// directly?"; live, Himanshu, ORD-1884: one "Haan" to "Order place karun?" sent the draft SO, and the same "Haan" was
// then read as the yes to that draft — punched 2 s later, nobody had seen it). Only a message that arrived after the
// draft went out answers it. No time on either side: as before.
function answeredAfter(chatId, message) {
  if (module.exports._testSkip || directPunch(chatId)) return true;
  const s = get(chatId);
  const raw = message && message.receivedAt;
  const t = typeof raw === 'number' ? raw : Date.parse(raw || '') || null;
  if (!s || !s.at || !t) return true;
  return t > s.at;
}

// The draft really went out for this exact cart.
function shown(chatId, order) {
  const s = get(chatId);
  return Boolean(s && s.orderId === order.id && s.hash === hashOf(order));
}

// The draft PDF to this chat. -> { sent, total, lines } (sent false when the
// transport cannot send files; the caller still asks "Sahi hai?").
async function send(bot, chatId, order, { customer, by } = {}) {
  const { lines, notInStock } = linesOf(order);
  // NOTHING CONFIRMED IN STOCK: no empty draft (19 Oct, live: a 2 KB draft SO
  // with no lines went to Shubham Singh Rajput — the stock check had timed out).
  if (!lines.length) return { sent: false, empty: true, again: false, lines, total: 0 };
  const was = get(chatId);
  const round = was && was.orderId === order.id ? was.round || 0 : 0;
  const again = Boolean(was && was.orderId === order.id && was.hash !== hashOf(order));
  slot.set(chatId, { orderId: order.id, hash: hashOf(order), round, at: Date.now(), again, lines: linesOf(order).lines.map((l) => ({ partNo: l.partNo, qty: l.qty, rate: l.rate })) });
  let sent = false;
  try {
    const pc = order.portalCustomer || {};
    const raw = pc.raw || {};
    const buf = await require('./pdf').draftSoPdf({
      customer: { name: (customer && customer.name) || pc.name, phone: pc.phone || raw.mobile || raw.phone, gst: pc.gstNo || raw.gst_no, address: raw.address },
      by,
      lines,
      notInStock,
    });
    const tr = bot && bot.transport;
    if (tr && typeof tr.sendDocument === 'function') {
      const who = String((customer && customer.name) || pc.name || '').replace(/[\\/:*?"<>|]+/g, ' ').trim();
      const title = `Draft SO - ${who}${again ? ' (naya)' : ''}`;
      // The question goes ON the PDF: a restart cannot leave one without the other
      // (4 Nov, live, ORD-1661: the PDF went, the question never did).
      // SENT ONLY WHEN THE PDF WENT (founder, 7 Dec, Bansal Auto Parts review: on 29 Oct Whapi refused the PDF, its
      // caption went alone — "Draft SO bhej diya" with nothing above it — and the bot then said "Draft SO upar bheja
      // hai"). Refused: nothing goes, and the caller sends the lines in words (TEXT.inWords).
      const id = await tr.sendDocument(chatId, buf, title + '.pdf', 'application/pdf', `${title}\n\n${TEXT.draft(again)}`, { strict: true });
      sent = Boolean(id);
      if (!sent) store.log('so', `${order.id}: draft SO PDF refused — the lines go in words`);
    }
  } catch (e) {
    store.log('so', `${order.id}: draft SO PDF not sent: ${String((e && e.message) || e).slice(0, 120)}`);
  }
  store.log('so', `${order.id}: bot draft SO sent to ${chatId}${again ? ' (cart changed)' : ''} — nothing punched yet`);
  require('./cartNudge').arm(chatId, order.id, 'draft');
  return { sent, again, lines, total: lines.reduce((s, l) => s + l.rate * l.qty, 0) };
}

// "nahi": the first asks what to change, a later one offers cancel.
function no(chatId) {
  const s = get(chatId);
  if (!s) return null;
  s.round = (s.round || 0) + 1;
  slot.set(chatId, s);
  const order = store.orders().find((o) => o.id === s.orderId);
  if (order) delete order.draftAgreed;
  return s.round;
}

// THE ORDER AND ITS SO NUMBER, BOTH (founder, 20 Oct: "bot send only order id
// not so id to agent" — "SO 2607" was the portal's order id; the SO number is
// Odoo's, 237334, the one on the bill and the SO print).
// -> "Order 2607 · SO 237334" (or "Order 2607" while Odoo has none yet).
async function labelOf(ids) {
  const portal = require('../integrations/dealerPortal');
  const out = [];
  for (const id of [].concat(ids || []).filter(Boolean)) {
    const o = await portal.order(id).catch(() => null);
    const odoo = o && o.odoo_so_name ? String(o.odoo_so_name) : null;
    out.push(`Order ${id}${odoo ? ' · SO ' + odoo : ''}`);
  }
  return out.join(', ');
}

// AFTER "HAAN": the punched SO is confirmed at once (allocation starts) and
// the confirmed SO PDF follows the reply. -> { confirmed, formSays }. One that
// will not confirm stays open for "haan" (core/soReview); a customer is told
// it is placed and the admins hear of the confirm.
async function afterPunch(bot, chatId, order, orderNumber, { who = '', customer = false, phone = null } = {}) {
  const soReview = require('./soReview');
  const portal = require('../integrations/dealerPortal');
  const ids = String(orderNumber || '').split(/[,\s]+/).filter(Boolean);
  const agreed = ((get(chatId) || {}).orderId === order.id && (get(chatId) || {}).lines) || linesOf(order).lines.map((l) => ({ partNo: l.partNo, qty: l.qty, rate: l.rate }));
  const checked = await ratesCheck(bot, ids, agreed, { who, order });
  const done = [];
  for (const id of ids) {
    try {
      await portal.confirmSO(id, order);
      done.push(id);
    } catch (e) {
      store.log('so', `${chatId}: Confirm SO ${id} FAILED after the punch: ` + String((e && e.message) || e).slice(0, 120));
    }
  }
  clear(chatId);
  const so = await labelOf(ids);
  // A rate the portal did not keep as the draft showed: the agent is told, never the customer.
  const warn = !customer && checked.mismatch.length ? '\n\n⚠️ Portal ne rate draft se alag rakha:\n' + checked.mismatch.map((m) => `${m.partNo}: draft ₹${m.agreed} → SO ₹${m.punched}`).join('\n') + '\nAdmin ko bata diya hai.' : '';
  if (ids.length && done.length === ids.length) {
    if (bot && bot.afterReply) {
      const t = require('./lang').for(chatId);
      bot.afterReply(chatId, () => soReview._sendPdfs(bot, chatId, { orderIds: done, customerName: who }, t, 'confirmed').catch(() => 0));
    }
    return { confirmed: true, rates: checked.rates, mismatch: checked.mismatch, formSays: (customer ? `✅ Aapka order punch aur confirm ho gaya — ${so}. Allocation shuru, dispatch jaldi.` : `✅ Order punch aur confirm ho gaya — ${so}, ${who}. Allocation shuru.`) + warn };
  }
  // Not confirmed: queued, tried again by itself, and the result comes here
  // (core/portalQueue — it tells the admins if the portal will not take it).
  const left = ids.filter((id) => !done.includes(id));
  require('./portalQueue').add({ kind: 'confirmSO', key: 'confirm:' + left.join(','), chatId, label: 'Order ' + left.join(', '), data: { ids: left, all: ids, who, customer, name: who || null } });
  if (customer) return { confirmed: false, rates: checked.rates, mismatch: checked.mismatch, formSays: `✅ Aapka order punch ho gaya — ${so}. Confirm hote hi yahin bata dunga.` };
  return { confirmed: false, rates: checked.rates, mismatch: checked.mismatch, formSays: `Order punch ho gaya — ${so}, ${who}. Confirm abhi nahi hua — main khud dobara try kar raha hun, ho jaate hi yahin bataunga.` + warn };
}

// THE RATES THE PORTAL REALLY PUNCHED, read back from the SO, against the
// draft that was agreed (19 Oct: the bot told Alam "rate bhi ₹1,331" for SO
// 2607, which the portal had punched at ₹798.60). -> { rates, mismatch }
async function ratesCheck(bot, ids, agreed, { who, order }) {
  const portal = require('../integrations/dealerPortal');
  const rates = [];
  const mismatch = [];
  for (const id of ids) {
    const o = await portal.order(id).catch(() => null);
    for (const l of (o && o.lines) || []) {
      const punched = Number(l.discounted_unit_price != null ? l.discounted_unit_price : l.price);
      if (!Number.isFinite(punched)) continue;
      const pn = String(l.part_no || '');
      rates.push({ so: id, partNo: pn, qty: Number(l.quantity) || null, rate: punched, discountPercent: l.discount_applied_value != null ? Number(l.discount_applied_value) : null });
      const a = (agreed || []).find((x) => String(x.partNo || '').toUpperCase() === pn.toUpperCase());
      if (a && Number(a.rate) > 0 && Math.abs(Number(a.rate) - punched) >= 1) mismatch.push({ so: id, partNo: pn, agreed: Number(a.rate), punched });
    }
  }
  if (mismatch.length) {
    store.log('so', `${order.id}: the portal punched a rate other than the draft — ${JSON.stringify(mismatch)}`);
    const note = `⚠️ *${order.id}* (${who || 'customer'}) — the Dealer Portal punched a rate other than the one agreed in the draft:\n` + mismatch.map((m) => `SO ${m.so} · ${m.partNo}: draft ₹${m.agreed}, punched ₹${m.punched}`).join('\n') + '\nPlease correct it on the portal.';
    for (const a of require('../config').adminNumbers || []) if (bot && bot.transport) await bot.transport.sendText(a, note).catch(() => null);
  }
  return { rates, mismatch };
}

const TEXT = {
  reactionAsk: (emoji) => `Aapne ${emoji} react kiya hai — order place kar du? (haan / ${emoji})`,
  draft: (again) =>
    again
      ? '📝 Naya draft SO — abhi punch nahi hua. Sahi hai? (haan / nahi)'
      : '📝 Draft SO bhej diya — abhi order punch nahi hua.\nCheck kar lijiye. Sahi hai? (haan / nahi)',
  // Said after the PDF, whose caption already asks.
  draftAbove: 'Draft SO upar bheja hai 👆',
  // Under the lines in words, when the PDF did not go: nothing says it was sent.
  inWords: (again) => (again ? '📝 Naya draft SO — abhi punch nahi hua. Sahi hai? (haan / nahi)' : '📝 Draft SO — abhi order punch nahi hua.\nCheck kar lijiye. Sahi hai? (haan / nahi)'),
  whatToChange: 'Theek hai — kya badalna hai?\n(jaise: "2 hata do", "16 inch 20 pcs", ya naya part number)',
  changeOrCancel: 'Aur kuch badalna hai, ya poora cart cancel kar dun?\n(badlo / cancel)',
  empty: 'Is cart mein abhi koi part stock mein confirm nahi hai, isliye draft SO nahi bana. Stock check ho jaane ke baad "cart dikhao" bolein, phir order karein.',
  cancelled: '❌ Cart cancel kar diya — koi order punch nahi hua. Naya order ho to customer ka naam bhejiye.',
  cancelledCustomer: '❌ Cart cancel kar diya — koi order punch nahi hua. Kuch aur chahiye to part number bhejiye.',
};

// NOTHING IN STOCK, SO NO DRAFT — BUT AN ADVANCE ORDER (founder, 28 Oct, live,
// Shubham Maurya: "ujjwal test 1", both parts "comes in about 7 days"; "order
// punch kardo" and "advance order punch kardo" each got "no part in stock
// confirmed", and there was no way to book them). The "advance order?" question
// is asked for every part at once — the same one asked after a punch for what
// was short (bot.offerEta); their "haan" books it on the portal.
// -> true when the question was asked (the cart is then closed as offered).
async function offerAdvance(bot, chatId, order) {
  if (!bot || typeof bot.offerEta !== 'function' || !order || !(order.lines || []).length) return false;
  const asked = await bot.offerEta(order, { skipped: order.lines, short: [] }, null, { afterReply: true }).catch(() => null);
  if (!asked || !asked.consentAsked) return false;
  order.status = 'eta-offered';
  clear(chatId);
  store.save();
  store.log('so', `${order.id}: nothing in stock — no draft SO; advance order asked for ${(asked.lines || order.lines).length} part(s)`);
  return true;
}
TEXT.advanceAsked = 'Is cart ka koi part abhi stock mein nahi hai, isliye SO nahi bana — advance order ka sawaal neeche bhej raha hoon.';

// A REACTION IS ASKED BACK ONCE (founder, 2 Nov, Kalra Motors: "again ask to customer that you
// reacted on order place kardo msg with thumbs up, can i punch the order; if customer say haan
// or react with positive emoji bot punch order"). -> the question, or null when it may go on:
// no reaction, or already asked for this same cart in the last half hour.
function askAfterReaction(order, message, now = Date.now()) {
  const emoji = message && message.reaction && message.reaction.emoji;
  if (!emoji) return null;
  const cart = order.lines.map((l) => `${l.partNo || l.item}x${l.qty}`).join(',');
  const asked = order.reactionAsked;
  if (asked && asked.cart === cart && now - asked.at < 30 * 60 * 1000) return null;
  order.reactionAsked = { cart, at: now };
  store.save();
  return TEXT.reactionAsk(emoji);
}

module.exports = { answeredAfter, directPunch, agree, agreed, askAfterReaction, labelOf, send, seen, shown, get, clear, no, afterPunch, hashOf, linesOf, offerAdvance, TEXT };
