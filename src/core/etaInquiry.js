'use strict';
// AN INQUIRY FOR A PART NOT IN STOCK -> AN ADVANCE ORDER ON THE DEALER
// PORTAL, ON THEIR YES (founder, 31 Oct: "sales bot from now only punch
// advance order on dealer portal ... and never call procurehub bot").
//
// An ORDER's missing parts are booked as an advance order on the yes to
// "advance order?" (core/etaConsent). Someone only ASKING about a part we do
// not have is asked, after the answer, whether to book it as an advance
// order; their yes books it on the portal the same way (bot.bookAdvanceNow).
// The same parts are not asked about twice in a day.
const store = require('../store');
const chatState = require('./chatState');

const asks = chatState.slot('etaInquiry', { maxAgeMs: 2 * 24 * 60 * 60 * 1000 }); // chatId -> { id, lines, ctx, customerChat, requestedBy, at }
const asked = chatState.slot('etaInquiry.asked', { maxAgeMs: 2 * 24 * 60 * 60 * 1000 }); // "chatId|PARTNO" -> at
const DAY = 24 * 60 * 60 * 1000;
const key = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const get = (chatId) => asks.get(chatId) || null;
const close = (chatId) => asks.delete(chatId);

// The parts of a stock answer worth asking about: known to the portal, and
// not in stock or short. -> [{ partNo, item, qty }] (qty = what is missing)
function missing(lines) {
  const out = [];
  for (const l of lines || []) {
    if (!l || !l.partNo || l.source === 'unidentified' || l.source === 'unknown') continue;
    const want = Math.max(1, Number(l.qty) || 1);
    const have = Math.max(0, Number(l.available) || 0);
    if (l.source !== 'unavailable' && have >= want) continue;
    out.push({ partNo: String(l.partNo), item: String(l.item || l.name || l.partNo), qty: Math.max(1, want - have) });
  }
  return out;
}

function text(rec, t) {
  const rows = rec.lines.map((l) => `• ${l.partNo} × ${l.qty}`).join('\n');
  const days = require('../config').onOrderEtaDays;
  return t(
    `📦 Not in stock right now:\n${rows}\n\nShall I book them as an advance order? They come in about ${days} days and are sent as soon as they arrive. (yes / no)`,
    `📦 Abhi stock mein nahi hai:\n${rows}\n\nInhe advance order mein book kar dun? Lagbhag ${days} din mein aayenge, aate hi bhej denge. (haan / nahi)`,
  );
}

// After a stock answer: ask, once, whether to book the missing parts as an
// advance order. -> the question record, or null when there is nothing to ask.
function offer(bot, { chatId, customer, lines, requestedBy = null, customerChat = null }) {
  if (!bot || !bot.transport || !chatId) return null;
  if (!customer || !customer.buyerId) return null;
  if (!bot.bookAdvanceNow || !require('../config').advanceAskFirst) return null;
  // An order's own question is already waiting: that one is answered first.
  if (require('./etaConsent').get(chatId)) return null;
  const now = Date.now();
  const fresh = missing(lines).filter((l) => !(now - (asked.get(chatId + '|' + key(l.partNo)) || 0) < DAY));
  if (!fresh.length) return null;
  for (const l of fresh) asked.set(chatId + '|' + key(l.partNo), now);
  const rec = {
    id: 'INQ-' + now.toString(36).toUpperCase(),
    lines: fresh,
    ctx: { buyerId: customer.buyerId, name: customer.name || null, phone: customer.phone || null, branchId: customer.branchId || null },
    customerChat,
    requestedBy,
    at: now,
  };
  asks.set(chatId, rec);
  const send = async () => {
    try {
      const q = text(rec, require('./lang').for(chatId));
      const id = await bot.transport.sendToChat(chatId, q);
      if (bot.recordOutgoing) bot.recordOutgoing(chatId, id, q);
      store.log('advance', `${chatId}: asked whether to book ${fresh.length} part(s) as an advance order (${rec.id})`);
    } catch (e) {
      store.log('advance', `${chatId}: advance order question not sent: ` + String((e && e.message) || e).slice(0, 80));
    }
  };
  if (bot.afterReply) bot.afterReply(chatId, send);
  else send();
  return rec;
}

// Their yes: the advance order, booked on the portal for that customer.
// -> bot.bookAdvanceNow's answer ({ booked, orderNo, offer } | { bookingFailed } …), or null.
async function accept(bot, chatId) {
  const rec = get(chatId);
  if (!rec) return null;
  close(chatId);
  const order = { id: rec.id, chatId, portalCustomer: rec.ctx, requestedBy: rec.requestedBy || null, lines: [] };
  return bot.bookAdvanceNow(order, { skipped: rec.lines.map((l) => ({ ...l, source: 'unavailable' })), short: [] }, null, rec.customerChat || null);
}

module.exports = { offer, accept, get, close, text, missing, _asks: asks, _asked: asked };
