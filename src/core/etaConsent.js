'use strict';
// "ETA ORDER CHAHIYE?" — ASKED FIRST, SEPARATELY (founder, 10 Oct: "bot always
// ask for eta order to agent/customer sepratly (and when agent/customer say
// yes ..."). The parts that could not be punched are put to whoever placed
// the order; only their yes books them as an advance order on the dealer
// portal (founder, 31 Oct: never ProcureHub).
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
  // How soon: from our other branch when one holds it (founder, 14 Nov; agent/tools/partFacts etaFor).
  const days = Math.max(...(rec.lines.length ? rec.lines : [{}]).map((l) => Number(l.eta) || require('../agent/tools/partFacts').etaFor(l, Math.max(1, Number(l.qty) || 1))));
  return t(
    `📦 *Advance order?* — ${rec.lines.length} part(s) of ${rec.orderId} are not in stock:\n${rows}\n\nShall I book them as an advance order? They come in about ${days} days and are sent as soon as they arrive. (yes / no)`,
    `📦 *Advance order?* — ${rec.orderId} ke ${rec.lines.length} part stock mein nahi hain:\n${rows}\n\nInhe advance order mein book kar dun? Lagbhag ${days} din mein aayenge, aate hi bhej denge. (haan / nahi)`,
  );
}

// THE QUESTION AGAIN, SHORT (customerBot.answerEtaConsent, once, on a reply that is neither yes nor no). It starts as
// the question does ("📦 *Advance order?*" and the order id), so a yes to it answers the same question.
function again(rec, t) {
  const parts = rec.lines.map((l) => `${l.partNo || l.item} × ${l.qty}`).join(', ');
  return t(`📦 *Advance order?* — ${rec.orderId}: ${parts}. Shall I book it as an advance order? (yes / no)`, `📦 *Advance order?* — ${rec.orderId}: ${parts}. Advance order mein book kar dun? (haan / nahi)`);
}
function askedAgain(chatId) {
  const rec = asks.get(chatId);
  if (rec) asks.set(chatId, { ...rec, askedAgain: Date.now() });
}

// FOR THE STAFF AGENT (agent/staff): the question still waiting in this chat, so a yes to it is not answered with
// "the cart is empty" (founder, 7 Dec; live, Nirmal, ORD-2422).
function openNote(chatId) {
  const rec = get(chatId);
  if (!rec) return '';
  const parts = (rec.lines || []).map((l) => `${l.partNo || l.item} x${l.qty}`).join(', ');
  return `[OPEN IN THIS CHAT: the "📦 Advance order?" question for ${rec.orderId} (${parts}) is waiting for their yes or no — the cart is empty because these parts went to that question. Their yes to it: call eta_offer "accept"; their no: eta_offer "decline". Never answer it with "the cart is empty".]\n`;
}

module.exports = { open, get, close, text, again, askedAgain, openNote };
