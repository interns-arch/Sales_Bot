'use strict';
// A "NO" TO AN ADVANCE ORDER ALREADY ON ITS WAY (founder, 3 Nov, Kalra Motors: "why bot punch
// advance order?"; live: Raju's photo caption "1set" was read as a yes, it waited 4 hours for
// loss approval, and N Kalra's "Jo available hai bhejo" before and "No, Leave" after it were heard
// by nobody). Read while one is open:
//   - the question still open, from someone else in the group: their no closes it;
//   - waiting for approval: the approvers are told, and the customer is not told it is booked
//     (core/lossPortal asks the approvers instead);
//   - just booked: the approvers are told, and the customer hears that they were.
// The bot cancels nothing here: a person decides. Read by the model; no model, nothing changes.
const store = require('../store');
const chatState = require('./chatState');

const JUST_BOOKED_MS = 30 * 60 * 1000;
const QUESTION_MS = 2 * 60 * 60 * 1000;
const booked = chatState.slot('advance.justBooked', { maxAgeMs: 24 * 60 * 60 * 1000 }); // chatId -> { orderNo, lines, customer, at }

const STEP =
  'Does this person NOT want the advance order listed above? value: "no" when they refuse THOSE parts ("no", "leave", "nahi chahiye", "only what is available"). value: "yes" when they keep them. Anything else, or a no about OTHER parts the recent messages are talking about, is "new".';

function noteBooked(chatId, { orderNo, lines, customer } = {}) {
  if (!chatId || !orderNo) return;
  booked.set(chatId, { orderNo: String(orderNo), lines: (lines || []).map((l) => ({ partNo: l.partNo || l.item, qty: l.qty })), customer: customer || null, at: Date.now() });
}

const WAITING = ['approval', 'lossPortal', 'lossQueued'];
const waiting = (chatId) => store.orders().filter((o) => o.advance && o.advance.customerChat === chatId && !o.advance.customerNo && WAITING.includes(o.status));
const rows = (lines) => (lines || []).map((l) => `• ${l.partNo || l.item} × ${l.qty}`).join('\n');

// -> true when the customer has been answered; false goes on as usual.
async function read(bot, m, words) {
  const chatId = m.chatId;
  const said = String(words || '').trim();
  if (!said || said.split(/\s+/).length > 12) return false;
  const phone = store.normPhone(m.from);
  const justBooked = booked.get(chatId);
  const done = justBooked && Date.now() - justBooked.at < JUST_BOOKED_MS ? justBooked : null;
  const hold = waiting(chatId);
  const ei = require('./etaInquiry');
  const q = ei.get(chatId);
  // Whoever asked answers the question itself (customerBot.answerEtaInquiry).
  const question = q && m.isGroup && phone !== q.asker && Date.now() - q.at < QUESTION_MS ? q : null;
  if (!done && !hold.length && !question) return false;
  const lines = [...(done ? done.lines : []), ...hold.flatMap((o) => o.lines || []), ...(question ? question.lines : [])];
  const r = await require('./replyReader')
    .readFormReply({
      flow: 'an advance order for out-of-stock parts',
      step: STEP,
      question: `Advance order for:\n${rows(lines)}`,
      reply: said,
      phone,
      recent: m.isGroup ? require('./groupContext').block(chatId, said) : undefined,
    })
    .catch(() => null);
  const no = r && ((r.intent === 'answer' && String(r.value).toLowerCase() === 'no') || r.intent === 'quit');
  if (!no) return false;
  const who = m.profileName || phone;
  if (question) {
    ei.close(chatId);
    store.log('advance', `${question.id}: closed by ${phone}: "${said.slice(0, 60)}"`);
  }
  for (const o of hold) {
    o.advance.customerNo = { at: Date.now(), said: said.slice(0, 200), by: who };
    store.save();
    store.log('advance', `${o.id}: ${phone} said "${said.slice(0, 60)}" while it waits for approval`);
    const req = o.lossPortal && o.lossPortal.requestNumber ? ` (${o.lossPortal.requestNumber})` : '';
    await bot.toApprovers(`⚠️ *Advance order waiting for approval*${req} — ${(o.portalCustomer || {}).name || 'customer'}\n${rows(o.lines)}\n\n${who} wrote: "${said.slice(0, 200)}". If they do not want it, please reject the request.`).catch(() => {});
  }
  if (!done) return false;
  booked.delete(chatId);
  store.log('advance', `order ${done.orderNo}: ${phone} said "${said.slice(0, 60)}" right after it was booked`);
  await bot.toApprovers(`⚠️ *Advance order just booked, customer said no* — ${done.customer || 'customer'}, order ${done.orderNo}\n${rows(done.lines)}\n\n${who} wrote: "${said.slice(0, 200)}". Nothing is cancelled: please speak to them, and cancel it if they do not want it.`).catch(() => {});
  const text = require('./lang').for(chatId)('OK — our team has been told, and they will talk to you about this order.', 'Theek hai — hamari team ko bata diya hai, wo is order ke baare mein aapse baat karenge.');
  const id = await bot.transport.sendToChat(chatId, text);
  if (bot.recordOutgoing) bot.recordOutgoing(chatId, id, text);
  return true;
}

module.exports = { noteBooked, read, _booked: booked };
