'use strict';
// AN INQUIRY FOR A PART NOT IN STOCK -> THE PURCHASE BOT, ON THEIR YES
// (founder, 13 Oct: "yes for inquiry also send to purchase bot").
//
// An ORDER's missing parts are booked as an advance order on the yes to
// "advance order?" (core/etaConsent). Someone only ASKING about a part we do
// not have is asked, after the answer, whether to check with purchase; their
// yes sends it to the purchase bot (core/etaAsk) — the vendor's days and MRP
// come back to the agent, whose HAAN books the advance order, as for orders.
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
  // "Team se pooch kar batata hoon" — never purchase, a vendor or their rate
  // (founder, 29 Oct: "bot reply only team se puch kar batata hu and never
  // share rate of purchase from vendour").
  return t(
    `📦 Not in stock right now:\n${rows}\n\nShall I check with the team when these can come? (yes / no)`,
    `📦 Abhi stock mein nahi hai:\n${rows}\n\nTeam se pooch kar bataun ki kab tak aa sakta hai? (haan / nahi)`,
  );
}

// After a stock answer: ask, once, whether to send the missing parts to the
// purchase bot. -> the question record, or null when there is nothing to ask.
function offer(bot, { chatId, customer, lines, requestedBy = null, customerChat = null }) {
  if (!bot || !bot.transport || !chatId) return null;
  if (!customer || !customer.buyerId) return null;
  if (!require('./etaAsk').enabled()) return null;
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
      store.log('advance', `${chatId}: asked whether to check ${fresh.length} part(s) with purchase (${rec.id})`);
    } catch (e) {
      store.log('advance', `${chatId}: purchase question not sent: ` + String((e && e.message) || e).slice(0, 80));
    }
  };
  if (bot.afterReply) bot.afterReply(chatId, send);
  else send();
  return rec;
}

// Their yes: to the purchase bot, as an advance-order inquiry for that
// customer. -> the purchase ask (core/etaAsk), or null.
async function accept(bot, chatId) {
  const rec = get(chatId);
  if (!rec) return null;
  close(chatId);
  const order = { id: rec.id, chatId, portalCustomer: rec.ctx, requestedBy: rec.requestedBy || null, lines: [] };
  return require('./etaAsk').ask(bot, { order, res: { skipped: rec.lines.map((l) => ({ ...l, source: 'unavailable' })), short: [] }, customerChat: rec.customerChat || null });
}

module.exports = { offer, accept, get, close, text, missing, _asks: asks, _asked: asked };
