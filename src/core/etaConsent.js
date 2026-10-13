'use strict';
// "ETA ORDER CHAHIYE?" — ASKED FIRST, SEPARATELY (founder, 10 Oct: "bot always
// ask for eta order to agent/customer sepratly (and when agent/customer say
// yes for ETA then bot only send msg to purchase bot ..."). The parts that
// could not be punched are put to whoever placed the order; only their yes
// sends them to the purchase bot (core/etaAsk), whose vendor ETA then comes
// back with MRP and days for their approval, and that approval books the
// advance order and tells purchase to buy — as before.
const store = require('../store');
const chatState = require('./chatState');

const asks = chatState.slot('etaConsent', { maxAgeMs: 3 * 24 * 60 * 60 * 1000 }); // chatId -> { orderId, res, so, customerChat, lines, at }

function open(chatId, { order, res, so, customerChat, lines }) {
  asks.set(chatId, { orderId: order.id, res, so: so || null, customerChat: customerChat || null, lines, at: Date.now() });
  return asks.get(chatId);
}
const get = (chatId) => asks.get(chatId) || null;
const close = (chatId) => asks.delete(chatId);

function text(rec, t) {
  const rows = rec.lines.map((l) => `• ${l.partNo || l.item} × ${l.qty}${l.name ? ' — ' + String(l.name).split('|')[0].trim() : ''}`).join('\n');
  // Their yes books the advance order on the portal at once (founder, 13 Oct:
  // "tell us again for confirmation and then punch advance order").
  const days = require('../config').onOrderEtaDays;
  return t(
    `📦 *Advance order?* — ${rec.lines.length} part(s) of ${rec.orderId} are not in stock:\n${rows}\n\nShall I book them as an advance order? They come in about ${days} days and are sent as soon as they arrive. (yes / no)`,
    `📦 *Advance order?* — ${rec.orderId} ke ${rec.lines.length} part stock mein nahi hain:\n${rows}\n\nInhe advance order mein book kar dun? Lagbhag ${days} din mein aayenge, aate hi bhej denge. (haan / nahi)`,
  );
}

module.exports = { open, get, close, text };
