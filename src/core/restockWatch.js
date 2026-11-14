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
function waiting(now = Date.now(), days = LOOK_BACK_DAYS) {
  const all = (store.load().inquiries || []).filter(
    (q) =>
      q &&
      q.chatId &&
      q.partNo &&
      now - Date.parse(q.at) < days * DAY &&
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

// FOR AN AGENT: THE WHOLE NAME, AND WHICH CUSTOMER (founder, 3 Nov: "when bot send
// this to agent write the full part name also customer name he search for"). The
// customer they were on when they asked; an enquiry from before this was kept has
// only the orders of that chat to go by, the one with this part nearest the time.
const fullName = (n) => String(n || '').split('|').map((x) => x.trim()).filter((x) => x && !x.startsWith('#')).join(' | ');
function customerOf(q) {
  if (q.forCustomer) return q.forCustomer;
  const at = Date.parse(q.at);
  const near = (store.orders ? store.orders() : [])
    .filter((o) => o && o.chatId === q.chatId && o.portalCustomer && o.portalCustomer.name && (o.lines || []).some((l) => norm(l.partNo || l.item) === norm(q.partNo)) && Math.abs(Date.parse(o.createdAt || 0) - at) < DAY)
    .sort((a, b) => Math.abs(Date.parse(a.createdAt) - at) - Math.abs(Date.parse(b.createdAt) - at));
  return near[0] ? near[0].portalCustomer.name : null;
}
const isAgent = (q) => {
  try {
    return require('./salesOrder').isSalesPerson(q.customer || String(q.chatId).split('@')[0]);
  } catch (_) {
    return false;
  }
};

// What they read. A customer is told their quantity is there, or how many
// are; a number we hold beyond what they asked for is not theirs to know.
function message(q, have, t, forAgent = null) {
  const want = Math.max(1, Number(q.qty) || 1);
  const before = Math.max(0, Number(q.available) || 0);
  const enough = have >= want;
  const full = forAgent && fullName(forAgent.partName || q.partName);
  const name = full && norm(full) !== norm(q.partNo) ? ` — ${full}` : q.item && norm(q.item) !== norm(q.partNo) ? ` (${String(q.item).slice(0, 60)})` : '';
  const who = forAgent && forAgent.customer;
  return t(
    `Namaste 🙏\n\nOn ${when(q.at)} you asked${who ? ` for *${who}*` : ''} about *${q.partNo}*${name} — ${want} piece(s). At that time ${before ? `we had only ${before}` : 'it was not in stock'}.\n\nIt has come in: ${enough ? `all ${want} piece(s) you wanted are available now` : `${have} piece(s) are available now`}. Shall I bill it for you? (yes / no)`,
    `Namaste ji 🙏\n\nAapne ${when(q.at)} ko${who ? ` *${who}* ke liye` : ''} *${q.partNo}*${name} — ${want} piece ki enquiry ki thi. Us samay ${before ? `sirf ${before} piece the` : 'ye stock mein nahi tha'}.\n\nAb aa gaya hai: ${enough ? `aapke saare ${want} piece stock mein hain` : `${have} piece stock mein hain`}. Bill kar doon? (haan / nahi)`,
  );
}

// Several parts for one chat: ONE message, a line each (6 Oct: staff chats
// had a hundred waiting enquiries each — a message per part is a flood).
function listMessage(items, t) {
  const shown = items.slice(0, 15);
  const line = (x) => {
    const want = Math.max(1, Number(x.q.qty) || 1);
    const full = x.forAgent && fullName(x.forAgent.partName || x.q.partName);
    const name = full && norm(full) !== norm(x.q.partNo) ? ` — ${full}` : '';
    const who = x.forAgent && x.forAgent.customer;
    return t(
      `• *${x.q.partNo}*${name}${who ? ` — for *${who}*` : ''} — asked ${want} on ${when(x.q.at)}: ${x.have >= want ? 'all available now' : x.have + ' available now'}`,
      `• *${x.q.partNo}*${name}${who ? ` — *${who}* ke liye` : ''} — ${when(x.q.at)} ko ${want} pooche the: ${x.have >= want ? 'saare stock mein' : x.have + ' stock mein'}`,
    );
  };
  return t(
    `Namaste 🙏\n\nParts you asked about that were short or not in stock have come in:\n${shown.map(line).join('\n')}${items.length > shown.length ? `\n…and ${items.length - shown.length} more` : ''}\n\nShall I bill any of them? Tell me which.`,
    `Namaste ji 🙏\n\nAapne jo parts pooche the aur us samay stock mein nahi the / kam the, wo aa gaye hain:\n${shown.map(line).join('\n')}${items.length > shown.length ? `\n…aur ${items.length - shown.length}` : ''}\n\nInmein se kuch bill kar doon? Bataiye kaunse.`,
  );
}

// Not told: the helpers (they relay other people's questions), the admins, and the test
// numbers (CREATION_TEST_REQUESTERS — 917004130460 had 355 test enquiries on
// 6 Oct), plus any in RESTOCK_SKIP_NUMBERS.
function relayNumbers() {
  const list = (v) => String(v || '').split(/[,\s]+/).map((x) => x.split(':')[0]).filter(Boolean);
  // ADMINS TOO (7 Oct, founder: "why anik sir getting stock msg" — parts he
  // checked on 12 Sep came back as a "they have come in" alert).
  return [config.escalationNumber, config.voiceEscalationNumber, ...(config.adminNumbers || []), ...list(process.env.CREATION_TEST_REQUESTERS), ...list(process.env.RESTOCK_SKIP_NUMBERS)]
    .filter(Boolean)
    .map((p) => store.normPhone(p));
}

// A customer's GROUP hears it at nine, with the morning's greeting, for the last 7 days (core/morningFollowup;
// founder, 7 Nov). `only` picks the enquiries a run is for, `days` how far back, `lead(chatId)` the greeting.
const isGroup = (chatId) => /@whapi|@sensibot|@g\.us|^wag-|^sbg-/.test(String(chatId || ''));

async function run(bot, { now = Date.now(), dryRun = false, resolve = null, only = null, days = LOOK_BACK_DAYS, lead = null } = {}) {
  const relays = relayNumbers();
  const list = waiting(now, days).filter(({ q }) => !relays.includes(store.normPhone(q.customer || String(q.chatId).split('@')[0])) && (!only || only(q)));
  if (!list.length) return { checked: 0, told: [] };
  // THE CUSTOMER'S OWN BRANCH (founder, 14 Nov: "when bot say part is now avilable and customer say ok then again why
  // bot say advance order?"; live, Sea Hawk group: 11610M76M00 was "saare 1 piece stock mein hain" at 9 — the one piece
  // was at CT_MSP — and their "ok, please send" got "abhi stock mein nahi hai … advance order?"). Stock is asked for
  // each customer, so "it has come" means at the branch their order is billed from. A chat with no account known is
  // asked as before.
  const ctxOf = new Map(); // chatId -> { buyerId, name } | null
  for (const { q } of list) {
    if (ctxOf.has(q.chatId)) continue;
    let ctx = null;
    try {
      if (isGroup(q.chatId)) {
        const g = require('./groupCustomer').get(q.chatId);
        if (g && g.buyerId) ctx = { buyerId: Number(g.buyerId), name: g.name || null };
      } else if (!isAgent(q)) {
        const who = await require('./customers').resolve(q.customer || String(q.chatId).split('@')[0]).catch(() => null);
        if (who && who.found && who.buyerId) ctx = { buyerId: Number(who.buyerId), name: who.name || null };
      }
    } catch (_) {
      ctx = null;
    }
    ctxOf.set(q.chatId, ctx);
  }
  const ctxKey = (chatId) => (ctxOf.get(chatId) ? String(ctxOf.get(chatId).buyerId) : '-');
  // EVERY waiting part is asked about, 150 to a call, per customer.
  const groups = new Map(); // ctxKey -> { ctx, parts:Set }
  for (const { q } of list) {
    const k = ctxKey(q.chatId);
    if (!groups.has(k)) groups.set(k, { ctx: ctxOf.get(q.chatId) || null, parts: new Set() });
    groups.get(k).parts.add(norm(q.partNo));
  }
  const parts = [...new Set(list.map((x) => norm(x.q.partNo)))];
  const ask = resolve || ((lines, ctx) => require('./availability').resolve(lines, ctx || null));
  const stock = new Map(); // ctxKey|PARTNO -> pieces
  const names = new Map();
  let reached = false;
  for (const [k, { ctx, parts: set }] of groups) {
    const mine = [...set];
    for (let i = 0; i < mine.length; i += 150) {
      const chunk = mine.slice(i, i + 150);
      let lines = [];
      try {
        lines = await ask(chunk.map((p) => ({ item: p, qty: 1 })), ctx);
        reached = true;
      } catch (e) {
        store.log('restock', 'portal not reachable: ' + String((e && e.message) || e).slice(0, 80));
        if (!reached) return { checked: 0, told: [], error: true };
        break;
      }
      lines.forEach((l, j) => {
        if (l && l.source !== 'unidentified' && l.source !== 'unknown') {
          stock.set(k + '|' + chunk[j], Math.max(0, Math.floor(Number(l.available) || 0)));
          if (l.partName || l.name) names.set(chunk[j], l.partName || l.name);
        }
      });
    }
  }

  // What has come in, per chat.
  const byChat = new Map();
  for (const x of list) {
    const have = stock.get(ctxKey(x.q.chatId) + '|' + norm(x.q.partNo));
    if (!have || have <= (Number(x.q.available) || 0)) continue; // nothing more than when they asked
    if (!byChat.has(x.q.chatId)) byChat.set(x.q.chatId, []);
    byChat.get(x.q.chatId).push({ ...x, have, ...(isAgent(x.q) ? { forAgent: { partName: names.get(norm(x.q.partNo)) || null, customer: customerOf(x.q) } } : {}) });
  }

  const escalation = require('./escalation');
  const lang = require('./lang');
  const done = [];
  for (const [chatId, items] of byChat) {
    if (done.length >= MAX_PER_RUN) break;
    const t = lang.for(chatId);
    let text = items.length === 1 ? message(items[0].q, items[0].have, t, items[0].forAgent) : listMessage(items, t);
    if (lead) text = text.replace(/^Namaste(?: ji)? 🙏/, lead(chatId));
    if (dryRun) {
      done.push({ chatId, parts: items.map((x) => x.q.partNo), text });
      continue;
    }
    try {
      const q = items[0].q;
      const phone = q.customer || store.normPhone(String(chatId).split('@')[0]);
      // Outside their 24-hour window only a template gets through: its one
      // line carries the news on its own.
      // A group has no such window (Whapi).
      if (phone && !isGroup(chatId)) await escalation.ensureWindow(bot.transport, phone, `${items.length === 1 ? q.partNo + ' is' : items.length + ' parts are'} back in stock — details follow`, q.partNo);
      const id = await bot.transport.sendToChat(chatId, text);
      if (bot.recordOutgoing) bot.recordOutgoing(chatId, id, text);
      for (const x of items) told.set(x.key, { at: Date.now(), inquiry: x.q.id, have: x.have });
      done.push({ chatId, parts: items.map((x) => x.q.partNo) });
      store.log('restock', `${chatId}: told ${items.length} part(s) back in stock — ${items.map((x) => x.q.partNo + ' (' + x.have + ')').slice(0, 8).join(', ')}`);
    } catch (e) {
      store.log('restock', `${chatId}: could not tell: ` + String((e && e.message) || e).slice(0, 80));
    }
  }
  store.log('restock', `${dryRun ? 'DRY RUN: would tell' : 'told'} ${done.length} chat(s); ${list.length} enquiry(ies) waiting, ${parts.length} part(s) checked`);
  return { checked: parts.length, told: done };
}

module.exports = { run, waiting, message, listMessage, told, isGroup };
