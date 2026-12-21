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
// 20 DAYS (founder, 4 Dec: "agar wahi part next 15–20 days ke andar stock mein available ho jata hai").
const LOOK_BACK_DAYS = Number(process.env.RESTOCK_LOOK_BACK_DAYS || 20);
const MAX_PER_RUN = Number(process.env.RESTOCK_MAX_PER_RUN || 60);
const told = chatState.slot('restock.told', { maxAgeMs: (LOOK_BACK_DAYS + 15) * DAY }); // "chatId|PARTNO" -> { at, inquiry }
// THE QUESTION THEY WERE ASKED (founder, 4 Dec: "Kya hum aapke liye available 9 Pcs ka order punch kar dein?"): the
// parts and the pieces offered, per chat, for their yes or no (agent/tools/restock). The latest message replaces it.
const offers = chatState.slot('restock.offer', { maxAgeMs: 7 * DAY }); // chatId -> { at, parts: [{ partNo, name, asked, qty }] }

const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const when = (iso) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: config.tz });

// The enquiries worth a "it has come": short or not in stock, recent, the
// latest per chat and part, not told yet, not ordered since.
// ONLY WHERE THE STOCK WAS READ (founder, 4 Dec; live, NOIDA BODY PARTS: "Sm wagan R 2019 odnary 20 set Cartrnd" was
// taken as CTWIPER20INCH ×20 while the portal did not answer, kept as outcome 'unknown' with 0 available, and at 9 the
// group was told "us samay ye stock mein nahi tha … ab aa gaya hai" for a part in stock all year that they never
// asked for). An 'unknown' enquiry never had a stock answer: nothing to say has come.
function waiting(now = Date.now(), days = LOOK_BACK_DAYS) {
  const all = (store.load().inquiries || []).filter(
    (q) =>
      q &&
      q.chatId &&
      q.partNo &&
      !q.countOnly && // kept for the reports only (core/inquiries.recordAsked)
      now - Date.parse(q.at) < days * DAY &&
      (q.outcome === 'na' || q.outcome === 'partial'),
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

// THE PART BY ITS NAME (founder, 4 Dec: "Customers do not understand Part Numbers … It should be: Sir ye 'Part Name'
// maanga tha aapne, aa gaya hai, kitne pieces billing kardoon?"). A customer reads the name only; an agent the number
// and the name, and which customer. No name known: what they typed, then the number.
const looksLikeNo = (v) => /\d/.test(String(v || '')) && !/\s/.test(String(v || '').trim());
function nameFor(q, partName) {
  const full = fullName(partName || q.partName);
  if (full && norm(full) !== norm(q.partNo)) return full.slice(0, 90);
  if (q.item && norm(q.item) !== norm(q.partNo) && !looksLikeNo(q.item)) return String(q.item).slice(0, 60);
  return q.partNo;
}

// WHAT THEY READ (founder, 4 Dec): the date they asked, the part number and name, how many they asked for and how many
// are there now for them (no "remaining" line — founder, 4 Dec) — then whether to punch the available pieces. Never more pieces
// than they asked for: a number we hold beyond that is not theirs to know.
const pcs = (n) => `${n} Pcs`;
const offered = (q, have) => Math.min(Math.max(1, Number(q.qty) || 1), Math.max(0, Number(have) || 0));
function block(q, have, t, partName, who) {
  const want = Math.max(1, Number(q.qty) || 1);
  const now = offered(q, have);
  const name = nameFor(q, partName);
  const rows = [
    t(`Part No.: ${q.partNo}`, `Part No.: ${q.partNo}`),
    norm(name) !== norm(q.partNo) ? t(`Part Name: ${name}`, `Part Name: ${name}`) : null,
    who ? t(`Customer: ${who}`, `Customer: ${who}`) : null,
    t(`Requested Qty: ${pcs(want)}`, `Original Requested Qty: ${pcs(want)}`),
    t(`Available now: ${pcs(now)}`, `Currently Available Qty: ${pcs(now)}`),
  ];
  return rows.filter(Boolean).join('\n');
}
const thenText = (q, t) =>
  q.outcome === 'partial' && Number(q.available) > 0
    ? t(`At that time we had only ${pcs(Number(q.available))} of it`, `Us time hamare stock mein iske sirf ${pcs(Number(q.available))} the`)
    : t('At that time it was not in our stock', 'Us time hamare stock mein ye part available nahi tha');
function message(q, have, t, forAgent = null, partName = null) {
  const now = offered(q, have);
  const who = forAgent && forAgent.customer;
  const ask = forAgent
    ? t(`Shall I punch the available ${pcs(now)}${who ? ` for ${who}` : ''}? (yes / no)`, `Kya available ${pcs(now)} ka order${who ? ` ${who} ke liye` : ''} punch kar dein? (haan / nahi)`)
    : t(`Shall we punch an order for the available ${pcs(now)} for you? (yes / no)`, `Kya hum aapke liye available ${pcs(now)} ka order punch kar dein? (haan / nahi)`);
  return t(
    `Namaste 🙏\n\nSir, you had enquired about this part on ${when(q.at)}. ${thenText(q, t)}, but it is available now.\n\n${block(q, have, t, (forAgent && forAgent.partName) || partName, who)}\n\n${ask}`,
    `Namaste ji 🙏\n\nSir, aapne ${when(q.at)} ko is part ki inquiry ki thi. ${thenText(q, t)}, lekin abhi ye available ho gaya hai.\n\n${block(q, have, t, (forAgent && forAgent.partName) || partName, who)}\n\n${ask}`,
  );
}

// Several parts for one chat: ONE message, a block each (6 Oct: staff chats
// had a hundred waiting enquiries each — a message per part is a flood).
function listMessage(items, t) {
  const shown = items.slice(0, 15);
  const one = (x) => t(`Enquired on ${when(x.q.at)}\n`, `Inquiry: ${when(x.q.at)}\n`) + block(x.q, x.have, t, (x.forAgent && x.forAgent.partName) || x.partName, x.forAgent && x.forAgent.customer);
  const more = items.length > shown.length ? t(`\n\n…and ${items.length - shown.length} more`, `\n\n…aur ${items.length - shown.length}`) : '';
  return t(
    `Namaste 🙏\n\nSir, you had enquired about these parts. At that time they were not in our stock, but they are available now:\n\n${shown.map(one).join('\n\n')}${more}\n\nShall we punch an order for the available pieces? (yes / no)`,
    `Namaste ji 🙏\n\nSir, aapne in parts ki inquiry ki thi. Us time ye hamare stock mein available nahi the, lekin abhi available ho gaye hain:\n\n${shown.map(one).join('\n\n')}${more}\n\nKya hum aapke liye available pieces ka order punch kar dein? (haan / nahi)`,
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

async function run(bot, { now = Date.now(), dryRun = false, resolve = null, only = null, days = LOOK_BACK_DAYS, lead = null, portalOrders = null } = {}) {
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

  // ORDERED ON THE PORTAL SINCE (founder, 4 Dec: "agar customer ne us part ka already Advance Order ya Normal Order place
  // kar diya hai, toh duplicate notification nahi bhejna hai") — an order punched by an agent or the portal, an advance
  // order: its parts, per account, with the date. The bot's own orders are left out already (waiting()).
  const portalOrdered = new Map(); // buyerId -> [{ part, at }]
  const ordersOf = portalOrders || ((name) => require('../integrations/dealerPortal').recentOrders(name, { limit: 30 }));
  {
    for (const ctx of new Set([...ctxOf.values()].filter((c) => c && c.name))) {
      if (portalOrdered.has(ctx.buyerId)) continue;
      try {
        const rows = await ordersOf(ctx.name);
        const same = (a) => norm(a) === norm(ctx.name);
        portalOrdered.set(
          ctx.buyerId,
          (rows || [])
            .filter((o) => o && (same(o.customer_name) || same(o.buyer_name)) && !/cancel/i.test(String(o.status || '')))
            .flatMap((o) => (Array.isArray(o.lines) ? o.lines : []).map((l) => ({ part: norm(l.part_no), at: Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(String(o.order_date || '')) ? o.order_date : String(o.order_date || '') + '+05:30') || 0 }))),
        );
      } catch (_) {
        portalOrdered.set(ctx.buyerId, []);
      }
    }
  }
  const orderedOnPortal = (q) => {
    const ctx = ctxOf.get(q.chatId);
    return Boolean(ctx && (portalOrdered.get(ctx.buyerId) || []).some((r) => r.part === norm(q.partNo) && r.at > Date.parse(q.at)));
  };

  // What has come in, per chat.
  const byChat = new Map();
  for (const x of list) {
    // Never in the Sales Invoice group (21 Dec): an old enquiry read there is not told of.
    if (require('./invoiceGroup').isIt(x.q.chatId)) continue;
    const have = stock.get(ctxKey(x.q.chatId) + '|' + norm(x.q.partNo));
    if (!have || have <= (Number(x.q.available) || 0)) continue; // nothing more than when they asked
    if (orderedOnPortal(x.q)) {
      told.set(x.key, { at: Date.now(), inquiry: x.q.id, have, ordered: true }); // never asked again for this enquiry
      continue;
    }
    if (!byChat.has(x.q.chatId)) byChat.set(x.q.chatId, []);
    byChat.get(x.q.chatId).push({ ...x, have, partName: names.get(norm(x.q.partNo)) || null, ...(isAgent(x.q) ? { forAgent: { partName: names.get(norm(x.q.partNo)) || null, customer: customerOf(x.q) } } : {}) });
  }

  const escalation = require('./escalation');
  const lang = require('./lang');
  const done = [];
  for (const [chatId, items] of byChat) {
    if (done.length >= MAX_PER_RUN) break;
    const t = lang.for(chatId);
    let text = items.length === 1 ? message(items[0].q, items[0].have, t, items[0].forAgent, items[0].partName) : listMessage(items, t);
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
      // The question stands for their yes or no — a customer's chat only (an agent picks the customer first).
      const forCustomer = items.filter((x) => !x.forAgent);
      if (forCustomer.length) offers.set(chatId, { at: Date.now(), parts: forCustomer.map((x) => ({ partNo: x.q.partNo, name: nameFor(x.q, x.partName), asked: Math.max(1, Number(x.q.qty) || 1), qty: offered(x.q, x.have), enquiredAt: x.q.at })) });
      done.push({ chatId, parts: items.map((x) => x.q.partNo) });
      store.log('restock', `${chatId}: told ${items.length} part(s) back in stock — ${items.map((x) => x.q.partNo + ' (' + x.have + ')').slice(0, 8).join(', ')}`);
    } catch (e) {
      store.log('restock', `${chatId}: could not tell: ` + String((e && e.message) || e).slice(0, 80));
    }
  }
  store.log('restock', `${dryRun ? 'DRY RUN: would tell' : 'told'} ${done.length} chat(s); ${list.length} enquiry(ies) waiting, ${parts.length} part(s) checked`);
  return { checked: parts.length, told: done };
}

// The open question for this chat, else null.
const offerFor = (chatId) => (chatId ? offers.get(chatId) || null : null);
const closeOffer = (chatId) => offers.delete(chatId);

module.exports = { run, waiting, message, listMessage, told, offers, offerFor, closeOffer, isGroup, LOOK_BACK_DAYS };
