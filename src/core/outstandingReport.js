'use strict';
// EVERY CUSTOMER'S OUTSTANDING, AGENT BY AGENT — each morning, to Prateek Sir
// and Arun Sir.
//
// Founder, 3 Oct: "Morning mei ... kitna customer ka outstanding hai ... and
// complete customer total to prateek sir and arun sir" — and, there being no
// beat routes recorded anywhere, "Every ledger should be fetched with Agent
// mapping Only".
//
// The amounts come from Odoo in ONE call (res.partner credit > 0 — 3 seconds,
// 722 customers on 3 Oct), the same receivable the portal shows as "balance"
// (checked on Kalra Motors, Arjun Motors and Farman Motors to the paisa). The
// agent is the portal's mapping (core/agentMap). WhatsApp gets the agent
// totals; the PDF has every customer under their agent.
const config = require('../config');
const store = require('../store');
const agentMap = require('./agentMap');

const money = (v) => 'Rs.' + Math.round(Number(v || 0)).toLocaleString('en-IN');

// -> { ymd, total, customers, agents: [{ agent, agentPhone, total, customers: [{ name, phone, amount }] }] }
async function build(now = new Date(), { odooRows } = {}) {
  await agentMap.ensure();
  let rows = odooRows;
  if (!rows) {
    const odoo = require('../integrations/odoo');
    if (!odoo.enabled()) throw new Error('Odoo is not configured — the outstanding cannot be read');
    rows = await odoo._call('res.partner', 'search_read', [[['credit', '>', 0]]], { fields: ['id', 'name', 'credit'], limit: 20000 });
  }
  const buckets = new Map();
  let total = 0;
  for (const r of rows || []) {
    const amount = Number(r.credit) || 0;
    if (amount < 1) continue;
    const acct = agentMap.forPartner(r.id);
    const key = acct ? (acct.agent ? 'a:' + acct.agent : 'n:' + (acct.group || 'no group')) : 'x';
    const label = acct ? acct.agent || `No agent mapped${acct.group ? ' (' + acct.group + ')' : ''}` : 'Not on the portal';
    if (!buckets.has(key)) buckets.set(key, { agent: label, agentPhone: (acct && acct.agentPhone) || null, mapped: Boolean(acct && acct.agent), total: 0, customers: [] });
    const b = buckets.get(key);
    b.total += amount;
    b.customers.push({ name: (acct && acct.name) || r.name, phone: (acct && acct.phone) || null, amount });
    total += amount;
  }
  const agents = [...buckets.values()].sort((a, b) => (b.mapped - a.mapped) || b.total - a.total);
  for (const a of agents) a.customers.sort((x, y) => y.amount - x.amount);
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: config.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  return { ymd, total, customers: agents.reduce((s, a) => s + a.customers.length, 0), agents };
}

function text(r) {
  const lines = [
    `🌅 *Outstanding — ${r.ymd} (morning)*`,
    `Total: *${money(r.total)}* — ${r.customers} customer(s)`,
    '',
    '*Agent-wise:*',
  ];
  r.agents.forEach((a, i) => lines.push(`${i + 1}. ${a.agent} — ${a.customers.length} customer(s) — ${money(a.total)}`));
  lines.push('', 'Har agent ke customers ki poori list PDF mein.');
  let s = lines.join('\n');
  if (s.length > 3900) s = s.slice(0, 3800).replace(/\n[^\n]*$/, '') + '\n… (poori list PDF mein)';
  return s;
}

async function send(bot, now = new Date(), opts = {}) {
  // The whole report is dues: sent only with DUE_TO_ADMINS=on (core/dueShare; founder, 30 Nov: "switch off for admin
  // and collection group also to see due balance").
  if (!require('./dueShare').toAdmins()) {
    store.log('outstanding', 'morning outstanding not sent — DUE_TO_ADMINS is off');
    return { sent: 0, skipped: 'DUE_TO_ADMINS off' };
  }
  const escalation = require('./escalation');
  const r = await build(now, opts);
  const msg = text(r);
  let pdf = null;
  try {
    pdf = await require('./pdf').outstandingPdf(r);
  } catch (e) {
    store.log('outstanding', 'outstanding PDF failed, sending the summary only: ' + String((e && e.message) || e).slice(0, 120));
  }
  let sent = 0;
  for (const [phone, name] of Object.entries(config.outstandingReportTo || {})) {
    try {
      await escalation.ensureWindow(bot.transport, phone, 'Morning outstanding — details follow');
      const id =
        pdf && bot.transport.sendDocument
          ? await bot.transport.sendDocument(phone, pdf, `Cartrends-outstanding-${r.ymd}.pdf`, 'application/pdf', msg)
          : await bot.transport.sendText(phone, msg);
      sent++;
      require('./reportLog').record('Morning outstanding', r.ymd, phone, name, 'sent', { ids: [id], detail: `${money(r.total)} · ${r.customers} customer(s)` });
    } catch (e) {
      store.log('outstanding', `morning outstanding to ${name} failed: ${String((e && e.message) || e).slice(0, 100)}`);
      require('./reportLog').record('Morning outstanding', r.ymd, phone, name, 'failed', { detail: String((e && e.message) || e).slice(0, 120) });
    }
  }
  store.log('outstanding', `morning outstanding ${r.ymd} sent to ${sent}: ${money(r.total)} across ${r.customers} customer(s), ${r.agents.length} group(s)`);
  return { ...r, sent };
}

module.exports = { build, text, send, money };
