'use strict';
// A GROUP IS ONE CUSTOMER, WITH THEIR POCs AND OUR STAFF IN IT (founder, 28 Oct:
// "bot should know staff in group and if he try to punch order on that group
// he able to punch order for that customer in group").
//
//   * The group is linked to ONE portal account, kept in state.json
//     (groupCustomers): by itself, the first time a member's number IS that
//     customer or one of their POC numbers (customers.resolve); or by a staff
//     member naming the customer in the group (their pick is the link).
//   * Everyone in the group shares one conversation and one cart (the group's
//     chat id) — the customer, their POCs and the staff alike.
//   * Staff are known by their number. What they write to the BOT — part
//     numbers, "cart dikhao", "order punch karo", "haan" to its question — is
//     acted on, on the group's customer, without picking anyone. What they
//     write to the CUSTOMER ("ok sir", "kal aa jayega") gets nothing from the bot.
//
// Only for groups on Whapi (integrations/whapi), which says who wrote.
const store = require('../store');

function root() {
  const st = store.load();
  if (!st.groupCustomers || typeof st.groupCustomers !== 'object') st.groupCustomers = {};
  return st.groupCustomers;
}
// The customer this group is, as customers.resolve gives one, or null.
function get(chatId) {
  const r = root()[String(chatId || '')];
  return r && r.customer && r.customer.buyerId ? r.customer : null;
}
// `phone`: the account's own number, so its ledger and orders are read for the
// group whoever in it asks (founder, 28 Oct, "Test whapi 2": LEDGER DEDO got
// "not registered" — it was read for the sender's number).
function set(chatId, customer, by, phone) {
  if (!chatId || !customer || !customer.buyerId) return false;
  const cur = get(chatId);
  if (cur && Number(cur.buyerId) === Number(customer.buyerId)) return false;
  const raw = customer.raw || {};
  const ten = String(phone || customer.phone || raw.phone || raw.mobile || '').replace(/\D/g, '').slice(-10);
  const c = { found: true, buyerId: customer.buyerId, branchId: customer.branchId || null, name: customer.name || '', gstNo: customer.gstNo || null, canAnalyze: customer.canAnalyze !== false, canConfirm: customer.canConfirm !== false, onBehalf: true, ...(ten.length === 10 ? { phone: '91' + ten } : {}) };
  root()[String(chatId)] = { customer: c, by: by || null, at: new Date().toISOString() };
  store.save();
  store.log('group', `${chatId}: this group is ${c.name} (account ${c.buyerId})${by ? ' — set by ' + by : ''}`);
  return true;
}

// IS THIS STAFF MESSAGE FOR THE BOT? Read by the model, with what the bot said
// last (a "haan" to its "Sahi hai?" is for the bot). No model: only a reply to
// a question the bot just asked counts — the bot stays out of a conversation
// it cannot read.
async function forBot(text, lastBot) {
  const said = String(text || '').trim();
  if (!said) return false;
  const ai = require('./ai');
  if (ai.modelAvailable() || ai._stubbed()) {
    try {
      const r = await ai._model(
        'A WhatsApp group has a car-parts shop\'s customer, the shop\'s staff and the shop\'s ordering bot in it. A STAFF member wrote the message below. Return ONLY JSON {"forBot": true|false}. forBot is true when it is work for the ordering bot: part numbers or parts with quantities, add/remove/change in the cart, show the cart, place/punch an order or an advance order, check stock/price/discount, ledger/invoice/order status, or an answer (haan/nahi/a choice/a number) to the question the bot just asked. forBot is false when the staff member is talking to the customer or to colleagues ("ok sir", "kal tak aa jayega", "payment kar dijiye", "main dekh leta hoon").',
        JSON.stringify({ staffMessage: said.slice(0, 500), botLastSaid: String(lastBot || '').slice(0, 400) }),
        { timeoutMs: 8000 },
      );
      if (r && typeof r.forBot === 'boolean') return r.forBot;
    } catch (_) {
      /* below */
    }
  }
  return Boolean(lastBot) && /\?\s*(\(.*\))?\s*$/.test(String(lastBot).trim()) && said.split(/\s+/).length <= 3;
}

// The account's own number, learned when it writes in the group (a link made
// before the number was kept).
function notePhone(chatId, phone) {
  const r = root()[String(chatId || '')];
  const ten = String(phone || '').replace(/\D/g, '').slice(-10);
  if (!r || !r.customer || r.customer.phone || ten.length !== 10) return false;
  r.customer.phone = '91' + ten;
  store.save();
  return true;
}

module.exports = { get, set, forBot, notePhone };
