'use strict';
// THE AGENT'S BEAT ROUTE (founder, 19 Oct: "on which day sales agent are going
// on field to meet the customer ... send a agent day wise customer information
// ... like his due amount ... you have to meet with this customer on this day.
// for now make beat route for only this four agent").
//
// The beats come from the agents' own Excel files (scripts/import-beats.js ->
// beats.json): for each agent, each customer and the day it is visited. Every
// morning at 9 (scheduler) each agent gets the day's customers, the ones with
// a due first, biggest first: name, phone, area, the due read live from the
// portal (a cheque given counts as paid, as everywhere) and a map link. The
// agent can ask again at any time ("aaj ka beat", the staff agent's tool).
//
// The customer is found on the portal by name, and only taken when one of the
// beat's phone numbers is on that account (or the name is the only match and
// the same name) — a beat customer the portal does not have is said so.
const config = require('../config');
const store = require('../store');
const chatState = require('./chatState');

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CHUNK = 3500; // WhatsApp's limit is 4096
const sent = chatState.slot('beat.sent', { maxAgeMs: 3 * 24 * 60 * 60 * 1000 }); // "phone|date" -> at
const accounts = chatState.slot('beat.accounts', { maxAgeMs: 14 * 24 * 60 * 60 * 1000 }); // "phone|name" -> accountId | 0

let beats = null;
function all() {
  if (!beats) {
    let base = {};
    try {
      base = require('./beats.json');
    } catch (_) {
      base = {};
    }
    // The beats set on the dashboard replace that agent's from the file (core/beatStore, founder, 19 Nov).
    let mine = {};
    try {
      mine = require('./beatStore').agents();
    } catch (_) {
      mine = {};
    }
    beats = { ...base, ...mine };
  }
  return beats;
}
const _reload = () => (beats = null);
const _set = (b) => (beats = b); // tests

const norm = (p) => String(p || '').replace(/\D/g, '');
const ten = (p) => norm(p).slice(-10);
const plainName = (s) => String(s || '').toUpperCase().replace(/\(.*?\)/g, ' ').replace(/\d{6,}/g, ' ').replace(/[^A-Z0-9]+/g, ' ').trim();
const money = (v) => '₹' + Math.round(Number(v) || 0).toLocaleString('en-IN');
const fmtPhone = (p) => (p ? `${p.slice(0, 5)} ${p.slice(5)}` : '');

// Today in the business's time zone -> { day: 0-6, date: 'YYYY-MM-DD', label: 'Monday, 19 Oct' }
function today(now = new Date()) {
  const ist = new Date(now.toLocaleString('en-US', { timeZone: config.tz || 'Asia/Kolkata' }));
  const date = `${ist.getFullYear()}-${String(ist.getMonth() + 1).padStart(2, '0')}-${String(ist.getDate()).padStart(2, '0')}`;
  return { day: ist.getDay(), date, label: `${DAY_NAMES[ist.getDay()]}, ${ist.getDate()} ${MONTHS[ist.getMonth()]}` };
}

const beatOf = (phone) => all()[norm(phone)] || null;
const agentsWithBeat = () => Object.keys(all());

// One beat customer on the portal -> { accountId, owed, due, chequeAmount } | { missing: true }
async function lookUp(agentPhone, c) {
  const portal = require('../integrations/dealerPortal');
  const key = norm(agentPhone) + '|' + c.name;
  const want = plainName(c.name);
  let rows = [];
  try {
    // Matched when it was set on the dashboard: that account itself.
    const own = c.accountId ? await portal.account(c.accountId).catch(() => null) : null;
    rows = own && own.id ? [own] : await portal.searchAccounts(c.name.replace(/\(.*?\)/g, ' ').replace(/\d{6,}/g, ' ').trim());
  } catch (e) {
    return { error: true };
  }
  const known = c.accountId || accounts.get(key);
  let row = known ? rows.find((r) => Number(r.id) === Number(known)) : null;
  if (!row) row = rows.find((r) => [r.phone, r.mobile].some((p) => c.phones.includes(ten(p))));
  if (!row && rows.length === 1 && plainName(rows[0].name) === want) row = rows[0];
  if (!row) return { missing: true };
  accounts.set(key, Number(row.id));
  const owed = Number(row.balance) || 0;
  const pos = owed > 0 ? await require('./cheques').positionOf(row.id, { fresh: true }).catch(() => null) : null;
  const cheque = (pos && pos.chequeAmount) || 0;
  return { accountId: Number(row.id), owed, chequeAmount: cheque, due: Math.max(0, owed - cheque) };
}

async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

// The day's message for one agent -> [chunks] (empty when nobody is on the beat that day).
async function message(agentPhone, { day = today().day, label = today().label } = {}) {
  const beat = beatOf(agentPhone);
  const list = beat ? beat.customers.filter((c) => c.day === day) : [];
  if (!list.length) return [];
  const facts = await mapLimit(list, 4, (c) => lookUp(agentPhone, c));
  const rows = list.map((c, i) => ({ c, f: facts[i] || {} }));
  // The ones with a due first, biggest first; then the rest; the ones not found last.
  const rank = (r) => (r.f.missing || r.f.error ? 2 : r.f.due >= 1 ? 0 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || (b.f.due || 0) - (a.f.due || 0));
  const who = (require('./staffDirectory').whoIsSync(agentPhone) || {}).name || '';
  const first = String(who).split(/\s+/)[0] || '';
  const lines = rows.map((r, i) => {
    const { c, f } = r;
    const out = [`${i + 1}. *${c.name}*${c.phones[0] ? ' · 📞 ' + fmtPhone(c.phones[0]) : ''}`];
    const where = c.area || c.address.split(/[;,]/).map((x) => x.trim()).filter(Boolean).slice(-3).join(', ');
    if (where) out.push(`   📍 ${where}`);
    if (f.missing) out.push('   ⚠️ portal pe account nahi mila');
    else if (f.error) out.push('   💰 baaki abhi padh nahi paya');
    // The amount only with DUE_TO_AGENTS=on (core/dueShare; founder, 28 Nov): otherwise only that a payment is pending.
    else if (f.due >= 1 && !require('./dueShare').toAgents()) out.push('   💰 Payment baaki hai');
    else if (f.due >= 1) out.push(`   💰 Baaki: ${money(f.due)}${f.chequeAmount ? ` (cheque ${money(f.chequeAmount)} mila, wo ghata ke)` : ''}`);
    else out.push(`   ✅ koi baaki nahi${f.chequeAmount ? ' (cheque se pura)' : ''}`);
    if (c.address) out.push(`   🗺️ https://maps.google.com/?q=${encodeURIComponent(c.address)}`);
    return out.join('\n');
  });
  const total = rows.reduce((s, r) => s + (r.f.due || 0), 0);
  const head = `🗓️ *Aaj ka beat — ${label}*\n${first ? first + ' ji, a' : 'A'}aj ye ${rows.length} customer milne hain:`;
  const foot = require('./dueShare').toAgents() ? `Total baaki aaj ke beat mein: *${money(total)}*\nCustomer se payment mile to yahin screenshot bhejiye.` : 'Customer se payment mile to yahin screenshot bhejiye.';
  // Split under WhatsApp's limit, never inside a customer.
  const chunks = [];
  let cur = head;
  for (const l of lines) {
    if ((cur + '\n\n' + l).length > CHUNK) {
      chunks.push(cur);
      cur = l;
    } else cur += '\n\n' + l;
  }
  if ((cur + '\n\n' + foot).length > CHUNK) {
    chunks.push(cur);
    cur = foot;
  } else cur += '\n\n' + foot;
  chunks.push(cur);
  return chunks;
}

// To one agent. OUTSIDE THEIR 24-HOUR WINDOW a text is refused (19 Oct, live:
// Jaibir and Ashok, 131047 — a template alone does not open the window until
// they answer it). So the order_update template tells them the beat is ready
// and asks them to write "beat"; the list is kept and goes the moment they
// write anything (deliverHeld).
const held = chatState.slot('beat.held', { maxAgeMs: 20 * 60 * 60 * 1000 }); // phone -> { date, chunks }
const justSent = chatState.slot('beat.justSent', { maxAgeMs: 10 * 60 * 1000 }); // phone -> at

async function sendTo(bot, agentPhone, opts = {}) {
  const chunks = await message(agentPhone, opts);
  if (!chunks.length || !bot || !bot.transport) return 0;
  const p = norm(agentPhone);
  const esc = require('./escalation');
  if (esc.windowOpen && !esc.windowOpen(p)) {
    const n = (chunks.join('\n').match(/^\d+\. /gm) || []).length;
    await esc.ensureWindow(bot.transport, p, `Aaj ka beat taiyar hai (${n} customer). List ke liye yahan "beat" likhiye.`, 'Beat route');
    held.set(p, { date: today().date, chunks });
    store.log('beat', `+${p}: outside the 24-hour window — template sent, the list goes when they write`);
    return -1;
  }
  for (const c of chunks) await bot.transport.sendText(p, c);
  justSent.set(p, Date.now());
  return chunks.length;
}

// They wrote: today's list kept for them goes now. -> true when it went.
async function deliverHeld(bot, chatId, from) {
  const p = norm(from);
  const h = p ? held.get(p) : null;
  if (!h) return false;
  held.delete(p);
  if (h.date !== today().date) return false; // yesterday's beat is no use today
  for (const c of h.chunks) {
    const id = await bot.transport.sendToChat(chatId, c).catch(() => null);
    if (bot.recordOutgoing) bot.recordOutgoing(chatId, id, c);
  }
  justSent.set(p, Date.now());
  store.log('beat', `+${p} wrote: today's beat sent (${h.chunks.length} message(s))`);
  return true;
}
const sentJustNow = (phone) => Boolean(justSent.get(norm(phone)));

// 9 am: every agent with a beat, once a day. `only`: just these numbers, sent again.
async function run(bot, { only = null } = {}) {
  const { date } = today();
  let n = 0;
  for (const phone of agentsWithBeat()) {
    const key = phone + '|' + date;
    if (only && !only.map(norm).includes(phone)) continue;
    if (sent.get(key) && !only) continue;
    try {
      const k = await sendTo(bot, phone);
      sent.set(key, Date.now());
      if (k) n++;
      if (k > 0) store.log('beat', `+${phone}: today's beat sent (${k} message(s))`);
    } catch (e) {
      store.log('beat', `+${phone}: today's beat NOT sent: ` + String((e && e.message) || e).slice(0, 120));
    }
  }
  return n;
}

module.exports = { run, sendTo, deliverHeld, sentJustNow, message, beatOf, agentsWithBeat, today, _set, _reload, _lookUp: lookUp };
