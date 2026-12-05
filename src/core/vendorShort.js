'use strict';
// THE SUPPLIER HAS FEWER THAN ASKED (founder, 5 Dec; live, ORD-2343-ADV Anil Trading Impex: 57300M74L00 × 4 on an
// advance order, Mohan Spares had 3 — the portal refused the loss billing request "available=3, required=4", the bot
// tried 4 more times over 12 minutes and then told Prateek Sir it "could not go", when there was nothing for him to
// approve). That refusal is not a portal hiccup: no retry can pass it. The agent who agreed to the advance order is
// asked instead — book only what the supplier has? — and his yes sends the request again with that quantity.
const store = require('../store');

// The portal's refusal -> { partNo, vendor, available, required } | null
function parse(why) {
  const m = String(why || '').match(/vendor stock is insufficient for\s+([A-Za-z0-9][A-Za-z0-9\-_.\/]*)\s+at\s+(.+?):\s*available\s*=\s*(\d+),\s*required\s*=\s*(\d+)/i);
  if (!m) return null;
  return { partNo: m[1], vendor: m[2].trim(), available: Number(m[3]), required: Number(m[4]) };
}

const norm = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const lineOf = (order, partNo) => (order.lines || []).find((l) => norm(l.partNo || l.item) === norm(partNo));
// Only an agent's own chat is asked; a customer never hears of suppliers or loss billing.
const agentChat = (chatId) => {
  try {
    return Boolean(chatId) && require('./salesOrder').isSalesPerson(String(chatId).split('@')[0]);
  } catch (_) {
    return false;
  }
};

function question(order, s) {
  const cust = (order.portalCustomer && order.portalCustomer.name) || 'customer';
  const others = (order.lines || []).filter((l) => norm(l.partNo || l.item) !== norm(s.partNo)).length;
  if (s.available > 0) {
    return `📦 *${order.id}* (${cust}): supplier ke paas *${s.partNo}* ke sirf *${s.available}* piece hain — aapne ${s.required} maange the.\n\n${s.available} piece ka advance book karun? (haan / nahi)`;
  }
  return others
    ? `📦 *${order.id}* (${cust}): *${s.partNo}* supplier ke paas abhi nahi hai.\n\nIske bina baaki parts ka advance book karun? (haan / nahi)`
    : `📦 *${order.id}* (${cust}): *${s.partNo}* supplier ke paas abhi nahi hai, isliye ye advance order book nahi ho sakta. Order place nahi hua hai.`;
}

// The refusal handled: the agent asked. -> true when it was this refusal and an agent's chat; false: carry on as before.
async function ask(bot, order, why) {
  const s = parse(why);
  if (!s || !order || !agentChat(order.chatId) || !lineOf(order, s.partNo)) return false;
  const nothingLeft = s.available <= 0 && (order.lines || []).length <= 1;
  order.vendorShort = { ...s, at: Date.now(), was: order.status };
  order.status = nothingLeft ? 'lossFailed' : 'vendorShort';
  store.save();
  const text = question(order, s);
  store.log('loss', `${order.id}: the supplier has ${s.available} of ${s.required} × ${s.partNo} — ${nothingLeft ? 'nothing to book, the agent is told' : 'the agent is asked'}, no retries`);
  const id = await bot.transport.sendToChat(order.chatId, text).catch(() => null);
  if (id && typeof bot.recordOutgoing === 'function') bot.recordOutgoing(order.chatId, id, text);
  return true;
}

// The order waiting on this chat's answer, or null.
function pending(chatId) {
  return store.orders().find((o) => o.status === 'vendorShort' && o.chatId === chatId && o.vendorShort) || null;
}

// Their answer. yes: the line cut to what the supplier has (out when 0), and the request sent again through the
// queue. no: nothing booked. -> the line to send back.
function answer(bot, order, yes) {
  const s = order.vendorShort;
  if (!yes) {
    order.status = 'cancelled';
    store.save();
    store.log('loss', `${order.id}: the agent said no to ${s.available} × ${s.partNo} — not booked`);
    return `Theek hai — ${order.id} book nahi kiya. Order place nahi hua hai.`;
  }
  const line = lineOf(order, s.partNo);
  if (line && s.available > 0) line.qty = s.available;
  else if (line) order.lines = order.lines.filter((l) => l !== line);
  if (order.lossDetail && Array.isArray(order.lossDetail.lines)) {
    order.lossDetail.lines = order.lossDetail.lines.map((l) => (norm(l.partNo) === norm(s.partNo) ? { ...l, qty: Math.min(Number(l.qty) || s.available, s.available) } : l)).filter((l) => norm(l.partNo) !== norm(s.partNo) || s.available > 0);
  }
  order.status = 'lossQueued';
  store.save();
  require('./portalQueue').add({ kind: 'lossSubmit', key: 'loss:' + order.id, chatId: order.chatId || null, label: order.id, data: { orderId: order.id } });
  store.log('loss', `${order.id}: the agent agreed — ${s.available > 0 ? s.available + ' × ' + s.partNo : s.partNo + ' left out'}, loss billing request sent again`);
  return s.available > 0
    ? `Theek hai — ${s.partNo} ke ${s.available} piece ka advance loss billing approval ke liye bhej raha hoon. Request number bante hi yahin bataunga.`
    : `Theek hai — ${s.partNo} ke bina baaki parts ka advance loss billing approval ke liye bhej raha hoon. Request number bante hi yahin bataunga.`;
}

module.exports = { parse, ask, pending, answer, question };
