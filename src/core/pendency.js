'use strict';
// ENQUIRIES HELD ON A PAYMENT — kept, recalled, and reported.
//
// Founder, 3 Oct:
//   1. "day end summary ki aaj payment naa aane ki wajah se kaunse order
//      chootein" — the orders that stalled today because the money did not
//      come;
//   2. "If the customer balance is due then it should show Enquiry storage,
//      taaki baad mei payment aane ke baad I can pick up same enquiry again
//      and punch once I clear the payment of the customer, recall value" —
//      a held order is an enquiry kept by its number, recalled with "recall
//      ORD-…" once the payment is cleared (customerBot.handleRecall);
//   3. "Day end Summary of Agents Customer Pendency should be received to
//      arun sir and prateek sir, agent mapping jis bhi customer ke saath hai"
//      — every held enquiry, agent by agent.
//
// A held enquiry IS the order (core/orders) in status "awaitingPayment", with
// its PAY-… request (core/payments). Nothing is copied: what is recalled is
// exactly what was asked for.
const config = require('../config');
const store = require('../store');

const money = (v) => 'Rs.' + Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
const when = (ms) =>
  ms ? new Intl.DateTimeFormat('en-IN', { timeZone: config.tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms)) : '?';

// WHOSE CUSTOMER — the AGENT MAPPING first (founder, 3 Oct: "Every ledger
// should be fetched with Agent mapping Only"): the agent the portal maps this
// account to (core/agentMap, "Agent Jagdish- 8700390286"). Only an account
// with no mapping falls back to the staff member who placed the order, the
// sales representative on the account, or "Customer (direct)".
function agentOf(order) {
  const pcm = order.portalCustomer || {};
  const mapped = pcm.buyerId ? require('./agentMap').forAccount(pcm.buyerId) : null;
  if (mapped && mapped.agent) return { name: mapped.agent, phone: mapped.agentPhone || null };
  const by = order.punchedBy ? store.normPhone(order.punchedBy) : null;
  if (by) {
    let who = null;
    try {
      who = require('./staffDirectory').whoIsSync(by);
    } catch (_) {
      who = null;
    }
    if (who && who.staff) return { name: who.name || '+' + by, phone: by };
  }
  const pc = order.portalCustomer || {};
  const rep = (pc.raw && (pc.raw.sales_representative_name || pc.raw.salesRepresentativeName)) || pc.salesRep || null;
  if (rep) return { name: String(rep), phone: null };
  return { name: 'Customer (direct)', phone: null };
}

// One held enquiry, as the report and the desk show it.
function view(order) {
  let req = null;
  try {
    req = order.paymentId ? require('./payments').find(order.paymentId) : null;
  } catch (_) {
    req = null;
  }
  const lines = order.lines || [];
  const value = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.price) || Number(l.rate) || 0), 0);
  const pc = order.portalCustomer || {};
  return {
    id: order.id,
    customer: pc.name || (typeof order.customer === 'object' && order.customer ? order.customer.name : order.customer) || '?',
    buyerId: pc.buyerId || null,
    items: lines.length,
    parts: lines.map((l) => `${l.partNo || l.item} x${l.qty}`).slice(0, 6),
    value: Math.round(value),
    due: req ? Number(req.due) || 0 : null,
    payment: req ? req.id : null,
    paymentStatus: req ? req.status : null,
    heldAt: order.heldAt || (req && req.at) || Date.parse(order.createdAt) || null,
    agent: agentOf(order),
  };
}

function held() {
  return store
    .orders()
    .filter((o) => o && o.status === 'awaitingPayment')
    .map(view)
    .sort((a, b) => (a.heldAt || 0) - (b.heldAt || 0));
}

// The held enquiries this staff member may see and recall: their own; all of
// them for an admin or a Sales Head.
function heldFor(phone) {
  const p = store.normPhone(phone);
  const sees = (config.adminNumbers || []).map(store.normPhone).includes(p) || Object.keys(config.pendencyReportTo || {}).map(store.normPhone).includes(p);
  return held().filter((h) => sees || h.agent.phone === p);
}

function find(idOrNo, list) {
  const s = String(idOrNo || '').trim();
  const id = (s.match(/\bORD-[A-Z0-9]+\b/i) || [])[0];
  if (id) return (list || held()).find((h) => h.id.toUpperCase() === id.toUpperCase()) || null;
  const n = parseInt(s, 10);
  if (n >= 1 && list && list[n - 1]) return list[n - 1];
  // A customer's name: the one held enquiry of theirs, never a guess between two.
  const words = s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 2);
  if (!words.length) return null;
  const hits = (list || held()).filter((h) => words.every((w) => h.customer.toLowerCase().includes(w)));
  return hits.length === 1 ? hits[0] : null;
}

// What the desk shows for "pending enquiry".
function listText(list, t) {
  if (!list.length) return t('No enquiry is held on a payment right now.', 'Abhi koi enquiry payment pe ruki nahi hai.');
  const lines = list.map(
    (h, i) => `${i + 1}. ${h.id} — ${h.customer} — ${h.items} item(s)${h.value ? ', ' + money(h.value) : ''}${h.due ? t(' — due ', ' — baaki ') + money(h.due) : ''} — ${t('held', 'ruka')} ${when(h.heldAt)}`,
  );
  return (
    t(`Held on payment (${list.length}):\n`, `Payment pe ruki enquiries (${list.length}):\n`) +
    lines.join('\n') +
    t('\n\nOnce the payment is cleared: "recall ORD-…" (or "recall 2").', '\n\nPayment clear hone ke baad: "recall ORD-…" (ya "recall 2") likhiye.')
  );
}

// ---------------------------------------------------------------- the report

function today(now = new Date()) {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: config.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const start = new Date(`${ymd}T00:00:00${config.tz === 'Asia/Kolkata' ? '+05:30' : 'Z'}`).getTime();
  return { ymd, start, end: start + 24 * 60 * 60 * 1000 };
}

// The orders RELEASED today after their payment (the accountant's OK, or a
// recall), so the day's picture has both sides.
function releasedToday(day) {
  return store
    .orders()
    .filter((o) => o && o.releasedAt && o.releasedAt >= day.start && o.releasedAt < day.end)
    .map((o) => ({ id: o.id, customer: (o.portalCustomer && o.portalCustomer.name) || '?', soNumber: o.soNumber || null, by: o.releasedBy || null }));
}

// -> { text, heldToday, pending, released }
function build(now = new Date()) {
  const day = today(now);
  const pending = held();
  const heldToday = pending.filter((h) => h.heldAt >= day.start && h.heldAt < day.end);
  const released = releasedToday(day);
  const out = [`📋 *Day-end pendency — ${day.ymd}*`, ''];

  // 1. What stalled today.
  const custToday = new Set(heldToday.map((h) => h.buyerId || h.customer)).size;
  out.push(`*1. Aaj payment na aane se ruke orders: ${heldToday.length}*${heldToday.length ? ` — ${custToday} customer(s), ${money(heldToday.reduce((s, h) => s + h.value, 0))}` : ''}`);
  for (const h of heldToday) out.push(`• ${h.id} — ${h.customer} — ${h.items} item(s)${h.value ? ', ' + money(h.value) : ''}${h.due ? ' — baaki ' + money(h.due) : ''} — ${h.agent.name}`);
  if (!heldToday.length) out.push('• koi nahi');
  if (released.length) out.push(`Payment aane ke baad aaj aage gaye: ${released.map((r) => r.id + (r.soNumber ? ' → SO ' + r.soNumber : '')).join(', ')}`);
  out.push('');

  // 2. Every held enquiry, agent by agent.
  out.push(`*2. Agent-wise customer pendency: ${pending.length} enquiry(s)*`);
  const byAgent = new Map();
  for (const h of pending) {
    const k = h.agent.name;
    if (!byAgent.has(k)) byAgent.set(k, []);
    byAgent.get(k).push(h);
  }
  for (const [agent, list] of [...byAgent.entries()].sort((a, b) => b[1].length - a[1].length)) {
    const customers = new Map();
    for (const h of list) customers.set(h.buyerId || h.customer, h);
    const due = [...customers.values()].reduce((s, h) => s + (h.due || 0), 0);
    out.push(`*${agent}* — ${customers.size} customer(s), ${list.length} enquiry(s)${due ? ', baaki ' + money(due) : ''}`);
    for (const h of list) out.push(`   • ${h.customer} — ${h.id}, ${h.items} item(s)${h.value ? ' ' + money(h.value) : ''}${h.due ? ', baaki ' + money(h.due) : ''}, ruka ${when(h.heldAt)}`);
  }
  if (!pending.length) out.push('• koi enquiry payment pe ruki nahi hai');
  out.push('', 'Payment clear hone ke baad agent bot ko likhe: "recall ORD-…"');

  // WhatsApp cuts a text at 4,096 characters; the long tail is counted, not lost.
  let text = out.join('\n');
  if (text.length > 3900) text = text.slice(0, 3800).replace(/\n[^\n]*$/, '') + `\n… (aur bhi — "pending enquiry" se poori list)`;
  return { text, heldToday, pending, released, ymd: day.ymd };
}

async function send(bot, now = new Date()) {
  const escalation = require('./escalation');
  const r = build(now);
  let sent = 0;
  for (const [phone, name] of Object.entries(config.pendencyReportTo || {})) {
    try {
      await escalation.ensureWindow(bot.transport, phone, 'Day-end pendency — details follow');
      await bot.transport.sendText(phone, r.text);
      sent++;
    } catch (e) {
      store.log('pendency', `day-end pendency to ${name} failed: ${String((e && e.message) || e).slice(0, 100)}`);
    }
  }
  store.log('pendency', `day-end pendency ${r.ymd} sent to ${sent}: ${r.heldToday.length} held today, ${r.pending.length} pending in all`);
  return { ...r, sent };
}

module.exports = { held, heldFor, find, view, agentOf, listText, build, send, today, money };
