'use strict';
// AN ORDER OVER THE CREDIT LEFT, AND THEY CANNOT PAY (founder, 10 Oct): "if
// customer has credit days and some remaining credit limit but he want to
// punch order more then remaining credit limit amount then in this case bot
// ask for pay the due amount or amount which exceed the credit limit ... and
// customer/agent say payemnt nhi ho payega but still want to punch order then
// in this case give complete detail to prateek sir like amount and limit
// breakout part he want to order and quantity and say prateek sir if he want
// punch order manually then he can and in reply if sir say done i placed
// order manually then this inform the agent/customer and if he reject the
// manual order then bot say sorry msg to customer/agent that order can't
// proceed".
//
// The agent decides they cannot pay and still want it (agent/tools/
// creditException); this carries it to Prateek Sir as CRX-n with two
// buttons — "Done (punched)" / "Reject" — and his answer back.
const config = require('../config');
const store = require('../store');
const chatState = require('./chatState');

const requests = chatState.slot('creditException', { maxAgeMs: 30 * 24 * 60 * 60 * 1000 }); // CRX-n -> request
const TITLES = ['✅ Done (punched)', '❌ Reject'];

// Who decides, and who is told: "Credit control" on the dashboard (core/approvalRoutes); until it is saved,
// CREDIT_EXCEPTION_TO as before.
function deciders() {
  return Object.entries(require('./approvalRoutes').route('credit_control').approvers).map(([phone, name]) => ({ phone: store.normPhone(phone), name: name || 'Prateek Sir' }));
}
const isDecider = (phone) => deciders().some((d) => d.phone === store.normPhone(phone));

function nextId() {
  let n = 0;
  for (const [k] of requests.entries()) n = Math.max(n, parseInt(String(k).split('-')[1], 10) || 0);
  return `CRX-${n + 1}`;
}

const money = (v) => require('./payments').money(v);

// The order's lines that would be punched: in stock, as many as are in stock.
function linesOf(order) {
  return (order.lines || [])
    .filter((l) => !['unidentified', 'unknown', 'unavailable'].includes(l.source))
    .map((l) => {
      const qty = Math.min(Number(l.qty) || 0, Number(l.available) > 0 ? Number(l.available) : Number(l.qty) || 0);
      const rate = Number(l.rate) || Number(l.price) || Number(l.mrp) || 0;
      return { partNo: l.partNo || l.item, name: l.name || l.description || null, qty, rate, value: Math.round(qty * rate * 100) / 100 };
    })
    .filter((l) => l.qty > 0);
}

function text(r) {
  const c = r.credit || {};
  return (
    `💳 *${r.id} — order over the credit limit*\n` +
    `Customer: *${r.customer}*${r.customerPhone ? ' (+' + r.customerPhone + ')' : ''}\n` +
    `Asked by: ${r.byName || '+' + r.by}${r.reason ? `\nWhy: "${r.reason}"` : ''}\n\n` +
    // The due only with DUE_TO_ADMINS=on (core/dueShare; founder, 30 Nov).
    (require('./dueShare').toAdmins() ? `Due now: ${money(r.due || 0)}\n` : '') +
    `Credit limit: ${money(c.limit || 0)} · free: ${money(Math.max(0, c.available || 0))} · credit days: ${c.creditDays ?? '-'}\n` +
    `This order: ${money(c.orderValue || r.value || 0)} — *${money(c.excess || 0)} over the free credit*\n\n` +
    `Parts (${r.lines.length}):\n` +
    r.lines.map((l, i) => `${i + 1}. ${l.partNo}${l.name ? ' — ' + l.name : ''} × ${l.qty} @ ${money(l.rate)} = ${money(l.value)}`).join('\n') +
    `\n\nThey cannot pay now and still want it. If you punch it manually, tap *Done* once it is placed; otherwise *Reject*.`
  );
}

// -> { id, sent } | { error }
async function ask(bot, { order, reason, phone, chatId, name }) {
  if (!order) return { error: 'no held order' };
  const open = [...requests.entries()].find(([, r]) => r.orderId === order.id && r.status === 'open');
  if (open) return { id: open[0], already: true };
  const hold = order.creditHold || {};
  const id = nextId();
  const r = {
    id,
    orderId: order.id,
    customer: (order.portalCustomer && order.portalCustomer.name) || order.customerName || 'customer',
    customerPhone: order.customerPhone || null,
    by: store.normPhone(phone),
    byName: name || null,
    chatId,
    reason: reason ? String(reason).slice(0, 300) : null,
    due: hold.due || null,
    credit: hold.room || null,
    lines: linesOf(order),
    value: hold.room ? hold.room.orderValue : null,
    status: 'open',
    at: Date.now(),
  };
  requests.set(id, r);
  order.creditException = id;
  store.save();
  let sent = 0;
  for (const d of deciders()) {
    try {
      await require('./escalation').ensureWindow(bot.transport, d.phone, 'Order over credit limit — details follow', r.customer).catch(() => {});
      await bot.sendForApproval(d.phone, text(r), id, TITLES);
      sent++;
    } catch (e) {
      store.log('credit', `${id}: could not reach ${d.name}: ${String((e && e.message) || e).slice(0, 80)}`);
    }
  }
  store.log('credit', `${id}: ${r.customer} order ${order.id} over the credit by ${money((r.credit || {}).excess || 0)} — sent to ${deciders().map((d) => d.name).join(', ')}`);
  require('./approvalLog').record({ kind: 'creditException', id, event: 'requested', by: name || phone, customer: r.customer, detail: `order ${order.id}; over by ${money((r.credit || {}).excess || 0)}`, amount: r.value });
  return { id, sent: sent > 0 };
}

// Prateek Sir's tap (or "done CRX-3" / "no CRX-3"): the asker is told.
// -> reply text for him, or null when the message is not one of these.
async function decide(bot, m) {
  if (!isDecider(m.from)) return null;
  const raw = String(m.buttonId || m.body || '').trim();
  const idm = raw.match(/\bCRX-\d+\b/i);
  if (!idm) return null;
  const id = idm[0].toUpperCase();
  const r = requests.get(id);
  if (!r) return `${id} not found.`;
  if (r.status !== 'open') return `${id} was already ${r.status}.`;
  const verb = raw.replace(idm[0], '').trim().split(/\s+/)[0] || '';
  const yes = m.buttonId ? /^OK$/i.test(verb) : !/^(no|nahi|nhi|reject|rejected|mat)$/i.test(verb);
  const who = (deciders().find((d) => d.phone === store.normPhone(m.from)) || {}).name || 'Prateek Sir';
  r.status = yes ? 'punched manually' : 'rejected';
  r.decidedBy = who;
  r.decidedAt = Date.now();
  requests.set(id, r);
  const order = store.orders().find((o) => o.id === r.orderId);
  if (order) {
    order.creditException = id;
    if (yes) order.status = 'manual';
    store.save();
  }
  const t = require('./lang').for(r.chatId);
  const say = yes
    ? t(
        `✅ ${who} has placed ${r.customer}'s order (${r.orderId}) manually on the portal, over the credit limit. Thank you for your patience.`,
        `✅ ${who} ne ${r.customer} ka order (${r.orderId}) credit limit se upar portal pe manually punch kar diya hai. Intezaar ke liye shukriya.`,
      )
    : t(
        `We are sorry — ${r.customer}'s order (${r.orderId}) cannot go ahead over the credit limit. It is kept, and goes ahead once the due (or the amount over the limit) is paid.`,
        `Maaf kijiye — ${r.customer} ka order (${r.orderId}) credit limit se upar aage nahi badh sakta. Order rakha hua hai; due (ya limit se upar ki rakam) pay hote hi aage badh jayega.`,
      );
  try {
    await bot.transport.sendText(r.by, say);
  } catch (e) {
    store.log('credit', `${id}: could not tell ${r.by}: ${String((e && e.message) || e).slice(0, 80)}`);
  }
  store.log('credit', `${id}: ${r.status} by ${who} — ${r.by} told`);
  require('./approvalRoutes')
    .tellDecision(bot.transport, require('./approvalRoutes').route('credit_control'), 'Credit control decision', yes ? `✅ ${id}: ${r.customer}'s order ${r.orderId} over the credit limit — placed manually by ${who}.` : `❌ ${id}: ${r.customer}'s order ${r.orderId} over the credit limit — rejected by ${who}.`, { except: [m.from] })
    .catch(() => {});
  require('./approvalLog').record({ kind: 'creditException', id, event: yes ? 'punched manually' : 'rejected', by: who, customer: r.customer, detail: `order ${r.orderId}` });
  return yes ? `✅ ${id}: noted — ${r.byName || r.by} has been told the order was placed manually.` : `❌ ${id}: rejected — ${r.byName || r.by} has been told, politely.`;
}

module.exports = { ask, decide, isDecider, deciders, get: (id) => requests.get(String(id || '').toUpperCase()) || null, TITLES };
