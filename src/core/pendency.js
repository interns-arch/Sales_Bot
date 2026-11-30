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
    placedBy: order.chatId ? store.normPhone(String(order.chatId).split('@')[0]) : null,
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
  // …and the salesman who placed it, asked to recall it once paid (askStaleHeld).
  return held().filter((h) => sees || store.normPhone(h.agent.phone) === p || h.placedBy === p);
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
// showDue: the amounts due, only where core/dueShare allows it (founder, 28 Nov).
function listText(list, t, { showDue = require('./dueShare').toAgents() } = {}) {
  if (!list.length) return t('No enquiry is held on a payment right now.', 'Abhi koi enquiry payment pe ruki nahi hai.');
  const lines = list.map(
    (h, i) => `${i + 1}. ${h.id} — ${h.customer} — ${h.items} item(s)${h.value ? ', ' + money(h.value) : ''}${h.due && showDue ? t(' — due ', ' — baaki ') + money(h.due) : ''} — ${t('held', 'ruka')} ${when(h.heldAt)}`,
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
  // The dues only with DUE_TO_ADMINS=on (core/dueShare; founder, 30 Nov).
  const showDue = require('./dueShare').toAdmins();

  // 1. What stalled today.
  const custToday = new Set(heldToday.map((h) => h.buyerId || h.customer)).size;
  out.push(`*1. Aaj payment na aane se ruke orders: ${heldToday.length}*${heldToday.length ? ` — ${custToday} customer(s), ${money(heldToday.reduce((s, h) => s + h.value, 0))}` : ''}`);
  for (const h of heldToday) out.push(`• ${h.id} — ${h.customer} — ${h.items} item(s)${h.value ? ', ' + money(h.value) : ''}${h.due && showDue ? ' — baaki ' + money(h.due) : ''} — ${h.agent.name}`);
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
    out.push(`*${agent}* — ${customers.size} customer(s), ${list.length} enquiry(s)${due && showDue ? ', baaki ' + money(due) : ''}`);
    for (const h of list) out.push(`   • ${h.customer} — ${h.id}, ${h.items} item(s)${h.value ? ' ' + money(h.value) : ''}${h.due && showDue ? ', baaki ' + money(h.due) : ''}, ruka ${when(h.heldAt)}`);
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
      const id = await bot.transport.sendText(phone, r.text);
      sent++;
      require('./reportLog').record('Day-end pendency', r.ymd, phone, name, 'sent', { ids: [id], detail: `${r.heldToday.length} held today, ${r.pending.length} pending` });
    } catch (e) {
      store.log('pendency', `day-end pendency to ${name} failed: ${String((e && e.message) || e).slice(0, 100)}`);
      require('./reportLog').record('Day-end pendency', r.ymd, phone, name, 'failed', { detail: String((e && e.message) || e).slice(0, 120) });
    }
  }
  store.log('pendency', `day-end pendency ${r.ymd} sent to ${sent}: ${r.heldToday.length} held today, ${r.pending.length} pending in all`);
  return { ...r, sent };
}

// ---------------------------------------------------------------- each agent

// Each agent's OWN day-end pendency (founder, 3 Oct: "read customer mapping of
// all the agent through dealer portal and map agent with there customers and
// Day end Summary of Agents Customer Pendency should be received, agent
// mapping jis bhi customer ke saath hai agent gets the data"). For every agent
// the portal maps customers to (core/agentMap, 31 agents on 3 Oct): their
// customers' orders held on a payment, and their customers' outstanding
// (Odoo, one call). -> [{ agent, phone, held: [...], due: { total, customers } }]
async function agentDigests(now = new Date(), { odooRows } = {}) {
  const agentMap = require('./agentMap');
  await agentMap.ensure();
  const by = new Map();
  const slot = (name, phone) => {
    if (!phone) return null;
    if (!by.has(phone)) by.set(phone, { agent: name, phone, held: [], due: { total: 0, customers: [] } });
    return by.get(phone);
  };
  for (const h of held()) {
    const s = slot(h.agent.name, h.agent.phone);
    if (s) s.held.push(h);
  }
  let rows = odooRows;
  if (!rows) {
    const odoo = require('../integrations/odoo');
    rows = odoo.enabled() ? await odoo._call('res.partner', 'search_read', [[['credit', '>', 0]]], { fields: ['id', 'name', 'credit'], limit: 20000 }).catch(() => []) : [];
  }
  for (const r of rows || []) {
    const amount = Number(r.credit) || 0;
    if (amount < 1) continue;
    const acct = agentMap.forPartner(r.id);
    if (!acct || !acct.agent) continue;
    const s = slot(acct.agent, acct.agentPhone);
    if (!s) continue;
    s.due.total += amount;
    s.due.customers.push({ name: acct.name || r.name, amount });
  }
  for (const s of by.values()) s.due.customers.sort((a, b) => b.amount - a.amount);
  return [...by.values()].filter((s) => s.held.length || s.due.total >= 1);
}

function agentText(d, now = new Date(), greetName = null) {
  const day = today(now);
  const heldToday = d.held.filter((h) => h.heldAt >= day.start && h.heldAt < day.end);
  const name = greetName || d.agent;
  const out = [`📋 *Aapki day-end pendency — ${day.ymd}*`, `Namaste ${name} ji, aapke customers ka aaj ka hisaab:`, ''];
  out.push(`*Payment pe ruke orders: ${d.held.length}*${heldToday.length ? ` (aaj ${heldToday.length})` : ''}`);
  // The agent hears no due unless DUE_TO_AGENTS=on (core/dueShare; founder, 28 Nov).
  const showDue = require('./dueShare').toAgents();
  for (const h of d.held) out.push(`• ${h.id} — ${h.customer} — ${h.items} item(s)${h.value ? ', ' + money(h.value) : ''}${h.due && showDue ? ' — baaki ' + money(h.due) : ''}${h.heldAt >= day.start ? ' — aaj' : ' — ' + when(h.heldAt)}`);
  if (!d.held.length) out.push('• koi nahi');
  else out.push('Payment clear ho jaye to: "recall ORD-…"');
  if (showDue) {
  out.push('');
  out.push(`*Aapke customers ka outstanding: ${money(d.due.total)}* — ${d.due.customers.length} customer(s)`);
  const top = d.due.customers.slice(0, 15);
  top.forEach((c, i) => out.push(`${i + 1}. ${c.name} — ${money(c.amount)}`));
  }
  if (showDue && d.due.customers.length > 15) out.push(`… aur ${d.due.customers.length - top.length} customer(s). Kisi ka bhi: "<naam> ka ledger"`);
  let s = out.join('\n');
  if (s.length > 3900) s = s.slice(0, 3800).replace(/\n[^\n]*$/, '') + '\n…';
  return s;
}

// The message an agent could not be sent (WhatsApp drops a text to anyone who
// has not written in 24 hours) waits for their next message, the same day.
const queued = require('./chatState').slot('agentDigest.queue');

async function sendAgents(bot, now = new Date(), opts = {}) {
  if (!config.agentPendency) return { sent: 0, queued: 0, agents: 0 };
  const escalation = require('./escalation');
  const digests = await agentDigests(now, opts);
  let sent = 0;
  let later = 0;
  for (const d of digests) {
    const to = (config.agentWhatsapp || {})[String(d.phone).slice(-10)] || d.phone;
    let greet = null;
    try {
      greet = require('./staffDirectory').whoIsSync(to).name || null;
    } catch (_) {
      greet = null;
    }
    const msg = agentText(d, now, greet);
    if (!escalation.windowOpen(to)) {
      queued.set(store.normPhone(to), { at: Date.now(), ymd: today(now).ymd, text: msg, agent: d.agent });
      later++;
      require('./reportLog').record('Agent pendency', today(now).ymd, to, greet || d.agent, 'queued', { detail: `agent ${d.agent} — WhatsApp window shut, sent when they next write` });
    }
    try {
      await escalation.ensureWindow(bot.transport, to, 'Day-end pendency — details follow');
      const id = await bot.transport.sendText(to, msg);
      sent++;
      require('./reportLog').record('Agent pendency', today(now).ymd, to, greet || d.agent, 'sent', { ids: [id], detail: `agent ${d.agent}` });
    } catch (e) {
      store.log('pendency', `agent pendency to ${d.agent} (${to}) failed: ${String((e && e.message) || e).slice(0, 100)}`);
      require('./reportLog').record('Agent pendency', today(now).ymd, to, greet || d.agent, 'failed', { detail: String((e && e.message) || e).slice(0, 120) });
    }
  }
  store.log('pendency', `agent day-end pendency: ${digests.length} agent(s), sent ${sent}, ${later} kept for when they next write`);
  return { sent, queued: later, agents: digests.length };
}

// An agent writing to the bot: the last evening's pendency that may not have
// reached them — until the next evening's replaces it (20 hours), so an agent
// who writes first thing in the morning still gets it.
function takeQueued(phone, now = new Date()) {
  const p = store.normPhone(phone);
  const q = p ? queued.get(p) : null;
  if (!q) return null;
  queued.delete(p);
  const fresh = now.getTime() - (q.at || 0) < 20 * 60 * 60 * 1000;
  if (fresh) require('./reportLog').record('Agent pendency', q.ymd, p, q.agent || null, 'delivered late', { detail: 'sent when they wrote' });
  return fresh ? q.text : null;
}

module.exports = { held, heldFor, find, view, agentOf, listText, build, send, today, money, agentDigests, agentText, sendAgents, takeQueued };
