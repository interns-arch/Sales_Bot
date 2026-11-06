'use strict';
// THE PORTAL BROKE ON A PUNCH: ASKED AGAIN ONCE IT WORKS (founder, 6 Nov: "why his order confimation not ask after
// dealer portal start normal"; live, Krishna Kumar, ORD-1694 for Baljeet Motors: "haan" at 12:08, the portal answered
// HTTP 500 "Internal Server Error", the cart was kept, Krishna was told "Internal Server Error", and nobody came back
// to it, though the portal punched other orders from 13:26).
//
// An HTTP 5xx on the punch is the portal failing, not the portal refusing: the order is kept as it was, and a
// `punchAsk` job waits in core/portalQueue. When the portal answers again the job runs: if the portal made the order
// after all (portal.punchedAlready), they are told its number and nothing is punched; otherwise the chat that agreed
// is asked "punch kar dun? (haan / nahi)". Nothing is ever punched without that "haan" (as for an old held order).
//
//   note(order, chatId)   after the failure
//   register(pq)          at start, beside the other queue kinds
//   waiting(chatId)       -> { orderId } while a question is out (30 minutes), else null
//   done(chatId)          the answer was taken
const store = require('../store');

const KIND = 'punchAsk';
const ANSWER_MS = 30 * 60 * 1000;
const pending = require('./chatState').slot('punchAsk.pending', { maxAgeMs: 24 * 60 * 60 * 1000 }); // chatId -> { orderId, at }

// The portal failing on it, as opposed to saying no: any 5xx.
const portalBroke = (e) => Boolean(e) && Number(e.status) >= 500;

const rupees = (n) => 'Rs ' + Math.round(Number(n) || 0).toLocaleString('en-IN');
const valueOf = (order) => (order.lines || []).reduce((s, l) => s + (Number(l.rate) || Number(l.price) || 0) * (Math.min(Number(l.qty) || 0, Number(l.available) || Number(l.qty) || 0) || 0), 0);
const whoOf = (order) => (order.portalCustomer && order.portalCustomer.name) || (order.customer && order.customer.name) || '';

function note(order, chatId) {
  if (!order || !order.id || !chatId) return false;
  return require('./portalQueue').add({ kind: KIND, key: 'ask:' + order.id, chatId, label: order.id, data: { orderId: order.id, failedAt: Date.now() } });
}

// The SO PDF of a portal order, to this chat alone. -> true when it went.
async function sendSo(bot, chatId, orderId, who, { portal = require('../integrations/dealerPortal') } = {}) {
  if (!bot || !bot.transport || typeof bot.transport.sendDocument !== 'function' || !chatId) return false;
  const pdf = await portal.soPdf(orderId, null);
  if (!pdf || !pdf.buffer) {
    store.log('punch-ask', `order ${orderId}: no SO PDF from the portal yet — not sent`);
    return false;
  }
  const safe = String(who || '').replace(/[\\/:*?"<>|]+/g, '-').trim();
  const title = 'SO ' + pdf.name + ' - Order ' + orderId + (safe ? ' - ' + safe : '');
  await bot.transport.sendDocument(chatId, pdf.buffer, title + '.pdf', 'application/pdf', title);
  store.log('punch-ask', `order ${orderId}: SO ${pdf.name} sent to ${chatId}`);
  return true;
}

// The queue's job: the portal answers again. Throws (portalDown) to stay queued.
async function run(bot, item, { portal = require('../integrations/dealerPortal'), now = Date.now() } = {}) {
  const order = store.orders().find((o) => o.id === item.data.orderId);
  // Placed, cancelled, queued or changed since: nothing to ask.
  if (!order || order.status !== 'draft') {
    store.log('punch-ask', `${item.data.orderId}: no longer waiting (${order ? order.status : 'gone'}) — not asked`);
    return;
  }
  const pq = require('./portalQueue');
  const who = whoOf(order);
  const made = await portal.punchedAlready(order, item.data.failedAt || item.at);
  if (made) {
    store.log('punch-ask', `${order.id}: the portal made it after all, as order ${made} — told, not punched again`);
    // Asked about once: a later start does not tell them again.
    order.punchAskedAt = now;
    order.madeAs = String(made);
    store.save();
    await pq.say(bot, item, `ℹ️ ${order.id}${who ? ' — ' + who : ''}: Dealer Portal par ye order pehle hi ban gaya tha — Order ${made}. Dobara punch nahi kiya.`);
    // ITS SO, TO THEM ONLY (founder, 6 Nov: "send him so pdf also"). Not printed yet: the words above stand alone.
    await sendSo(bot, item.chatId, made, who, { portal }).catch((e) => store.log('punch-ask', `${order.id}: SO of order ${made} not sent: ${String((e && e.message) || e).slice(0, 100)}`));
    return;
  }
  pending.set(item.chatId, { orderId: order.id, at: now });
  order.punchAskedAt = now;
  store.save();
  const value = valueOf(order);
  const parts = (order.lines || []).length;
  store.log('punch-ask', `${order.id}: the portal answers again — asking ${item.chatId} whether to punch it`);
  await pq.say(
    bot,
    item,
    `✅ Dealer Portal ab chal raha hai.\n${who ? '*' + who + '* ka order' : 'Order'} ${order.id} (${parts} part${parts === 1 ? '' : 's'}${value ? ', ' + rupees(value) : ''}) abhi punch nahi hua hai. Punch kar dun? (haan / nahi)`,
  );
}

// ON START: an order the portal broke on that was never asked about is asked about (a restart, or an order from
// before this was live). Asked once: `punchAskedAt` on the order.
// From before this was live (founder, 6 Nov: "resend the punch notification to krishna"): ORD-1694, Baljeet
// Motors, HTTP 500 at 12:09 IST.
const BEFORE_THIS = { 'ORD-1694': Date.parse('2026-11-06T06:39:20Z') };
function register(pq = require('./portalQueue')) {
  pq.register(KIND, (bot, item) => run(bot, item));
  for (const o of store.orders()) {
    const brokeAt = o.portalBrokeAt || BEFORE_THIS[o.id];
    if (!brokeAt || o.status !== 'draft' || o.punchAskedAt || !o.chatId) continue;
    if (Date.now() - brokeAt > 3 * 24 * 60 * 60 * 1000) continue;
    if (pq.add({ kind: KIND, key: 'ask:' + o.id, chatId: o.chatId, label: o.id, data: { orderId: o.id, failedAt: brokeAt } })) store.log('punch-ask', `${o.id}: the portal broke on it and nobody was asked — asked once the portal answers`);
  }
}

function waiting(chatId, now = Date.now()) {
  const p = chatId && pending.get(chatId);
  return p && now - p.at < ANSWER_MS ? p : null;
}
const done = (chatId) => pending.delete(chatId);

// Their answer, as the recall question reads it: 'yes' | 'no' | null (anything else is not this answer).
const YES = /^\s*(haan|han|ha|haa|haanji|yes|y|ok|okay|ji|punch|confirm|kar\s*do|kardo|laga\s*do|lagado)\b/i;
const NO = /^\s*(nahi|nhi|nahin|nai|no|n|cancel|ruko|abhi\s+nahi)\b/i;
const answerOf = (text) => (NO.test(String(text || '')) ? 'no' : YES.test(String(text || '')) ? 'yes' : null);

module.exports = { KIND, portalBroke, note, run, register, waiting, done, answerOf, sendSo, _pending: pending };
