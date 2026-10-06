'use strict';
// BACK IN STOCK — TOLD TO WHOEVER ASKED (founder, 6 Oct): "if customer does
// not wishes to wait, still bot saves that information so that once the part
// comes back in stock it should go to customer and remind ki 'sir aapne
// enquire kia tha ye part us samay humaare paas ni tha but ab aa gaya hai
// itne pieces, kuch Bill Karoon?'".
//
// Every enquiry is kept already (core/inquiries: the part, how many were
// asked, how many we had). Twice a day the parts that were short or not in
// stock in the last 30 days are asked of the portal again; where there is
// now more than there was, the chat that asked is told — once per part —
// unless they have ordered that part since. Their "haan" is answered in the
// chat like any other message.
const config = require('../config');
const store = require('../store');
const chatState = require('./chatState');

const DAY = 24 * 60 * 60 * 1000;
const LOOK_BACK_DAYS = Number(process.env.RESTOCK_LOOK_BACK_DAYS || 30);
const MAX_PER_RUN = Number(process.env.RESTOCK_MAX_PER_RUN || 60);
const told = chatState.slot('restock.told', { maxAgeMs: (LOOK_BACK_DAYS + 15) * DAY }); // "chatId|PARTNO" -> { at, inquiry }

const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const when = (iso) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: config.tz });

// The enquiries worth a "it has come": short or not in stock, recent, the
// latest per chat and part, not told yet, not ordered since.
function waiting(now = Date.now()) {
  const all = (store.load().inquiries || []).filter(
    (q) =>
      q &&
      q.chatId &&
      q.partNo &&
      now - Date.parse(q.at) < LOOK_BACK_DAYS * DAY &&
      (q.outcome === 'na' || q.outcome === 'partial' || Number(q.available) < Number(q.qty)),
  );
  const latest = new Map();
  for (const q of all) {
    const k = q.chatId + '|' + norm(q.partNo);
    const was = latest.get(k);
    if (!was || Date.parse(q.at) > Date.parse(was.at)) latest.set(k, q);
  }
  const orders = store.orders ? store.orders() : [];
  const orderedSince = (q) =>
    orders.some(
      (o) =>
        o &&
        (o.chatId === q.chatId || (q.customer && store.normPhone(o.customer || '') === q.customer)) &&
        Date.parse(o.createdAt || 0) > Date.parse(q.at) &&
        !/cancel|draft/i.test(String(o.status || '')) &&
        (o.lines || []).some((l) => norm(l.partNo || l.item) === norm(q.partNo)),
    );
  return [...latest.entries()]
    .filter(([k, q]) => {
      const t = told.get(k);
      return !(t && Date.parse(q.at) <= t.at) && !orderedSince(q);
    })
    .map(([k, q]) => ({ key: k, q }));
}

// What they read. A customer is told their quantity is there, or how many
// are; a number we hold beyond what they asked for is not theirs to know.
function message(q, have, t) {
  const want = Math.max(1, Number(q.qty) || 1);
  const before = Math.max(0, Number(q.available) || 0);
  const enough = have >= want;
  const name = q.item && norm(q.item) !== norm(q.partNo) ? ` (${String(q.item).slice(0, 60)})` : '';
  return t(
    `Namaste 🙏\n\nOn ${when(q.at)} you asked about *${q.partNo}*${name} — ${want} piece(s). At that time ${before ? `we had only ${before}` : 'it was not in stock'}.\n\nIt has come in: ${enough ? `all ${want} piece(s) you wanted are available now` : `${have} piece(s) are available now`}. Shall I bill it for you? (yes / no)`,
    `Namaste ji 🙏\n\nAapne ${when(q.at)} ko *${q.partNo}*${name} — ${want} piece ki enquiry ki thi. Us samay ${before ? `sirf ${before} piece the` : 'ye stock mein nahi tha'}.\n\nAb aa gaya hai: ${enough ? `aapke saare ${want} piece stock mein hain` : `${have} piece stock mein hain`}. Bill kar doon? (haan / nahi)`,
  );
}

async function run(bot, { now = Date.now(), dryRun = false, resolve = null } = {}) {
  const list = waiting(now).slice(0, MAX_PER_RUN * 3);
  if (!list.length) return { checked: 0, told: [] };
  const parts = [...new Set(list.map((x) => norm(x.q.partNo)))].slice(0, 150);
  const ask = resolve || ((lines) => require('./availability').resolve(lines, null));
  let lines = [];
  try {
    lines = await ask(parts.map((p) => ({ item: p, qty: 1 })));
  } catch (e) {
    store.log('restock', 'portal not reachable: ' + String((e && e.message) || e).slice(0, 80));
    return { checked: 0, told: [], error: true };
  }
  const stock = new Map();
  lines.forEach((l, i) => {
    if (l && l.source !== 'unidentified' && l.source !== 'unknown') stock.set(parts[i], Math.max(0, Math.floor(Number(l.available) || 0)));
  });

  const escalation = require('./escalation');
  const lang = require('./lang');
  const done = [];
  for (const { key, q } of list) {
    if (done.length >= MAX_PER_RUN) break;
    const have = stock.get(norm(q.partNo));
    if (!have || have <= (Number(q.available) || 0)) continue; // nothing more than when they asked
    const t = lang.for(q.chatId);
    const text = message(q, have, t);
    if (dryRun) {
      done.push({ chatId: q.chatId, partNo: q.partNo, have, text });
      continue;
    }
    try {
      const phone = q.customer || store.normPhone(String(q.chatId).split('@')[0]);
      // Outside their 24-hour window only a template gets through: its one
      // line carries the news on its own.
      if (phone) await escalation.ensureWindow(bot.transport, phone, `${q.partNo} is back in stock — details follow`, q.partNo);
      const id = await bot.transport.sendToChat(q.chatId, text);
      if (bot.recordOutgoing) bot.recordOutgoing(q.chatId, id, text);
      told.set(key, { at: Date.now(), inquiry: q.id, have });
      done.push({ chatId: q.chatId, partNo: q.partNo, have });
      store.log('restock', `${q.partNo}: back in stock (${have}) — told ${q.chatId}, who asked ${q.qty} on ${q.at.slice(0, 10)}`);
    } catch (e) {
      store.log('restock', `${q.partNo}: could not tell ${q.chatId}: ` + String((e && e.message) || e).slice(0, 80));
    }
  }
  store.log('restock', `${dryRun ? 'DRY RUN: would tell' : 'told'} ${done.length} chat(s); ${list.length} enquiry(ies) waiting, ${parts.length} part(s) checked`);
  return { checked: parts.length, told: done };
}

module.exports = { run, waiting, message, told };
