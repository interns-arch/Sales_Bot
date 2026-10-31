'use strict';
// ADVANCE ORDERS THROUGH THE PURCHASE BOT (founder, 8 Oct: "for advance order
// send list of item in eta to +91 92170 30414 this bot number and ask for when
// or in how many day this item available and then send this to agent the reply
// of purchase bot to agent and when he agree with given day the product
// received to customer then punch advance order on dealer portal").
//
//   1. An order is placed and some parts are not in stock (advanceOrders.
//      notPunched). Their list goes to the purchase bot — ProcureHub, whose
//      WhatsApp is +91 92170 30414 — on its advance-order API
//      (integrations/procureHub). ProcureHub asks the vendors for each brand.
//   2. Every few minutes we read the order back. Once every line has an answer,
//      the agent gets it: each part, in how many days, by which date.
//   3. The agent's HAAN (swiped onto that message, or "HAAN ETA-12") books the
//      parts on the Dealer Portal as an advance order (dealerPortal.advanceOrder,
//      the unallocated order) and tells ProcureHub to order them from the
//      vendors. NAHI cancels it at ProcureHub; nothing is booked.
//
// The agent is the salesman who placed the order; for a customer's own order,
// the agent the portal maps the customer to (core/agentMap); with neither, the
// escalation number. Nothing here closes on a timer: an ask stays until the
// purchase bot answers and the agent decides.
const config = require('../config');
const store = require('../store');
const chatState = require('./chatState');
const advanceOrders = require('./advanceOrders');
const procureHub = require('../integrations/procureHub');

// ProcureHub order id -> the ask. No `at`: the chatState janitor ages entries
// by `at`, and an open ask is never dropped by age.
const asks = chatState.slot('advance.purchaseAsks');
// Our WhatsApp message id -> ProcureHub order id, so a swipe-reply names it.
const byMsg = chatState.slot('advance.purchaseAskMsgs', { maxAgeMs: 30 * 86400000 });

const EVERY_MS = 3 * 60 * 1000;
const PURCHASE_BOT = () => String(process.env.PURCHASE_BOT_NUMBER || '919217030414').replace(/\D/g, '');
const purchaseLabel = () => {
  const n = PURCHASE_BOT();
  return n.length === 12 ? `+${n.slice(0, 2)} ${n.slice(2, 7)} ${n.slice(7)}` : '+' + n;
};

// On unless ADVANCE_VIA_PURCHASE=false, and only with ProcureHub configured.
function enabled() {
  return String(process.env.ADVANCE_VIA_PURCHASE || 'true').toLowerCase() !== 'false' && procureHub.enabled();
}

const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: config.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const addDays = (dateStr, n) => {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const daysFrom = (today, dateStr) => Math.max(0, Math.round((new Date(dateStr + 'T00:00:00Z') - new Date(today + 'T00:00:00Z')) / 86400000));
const key = (p) => String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const phoneOf = (chat) => store.normPhone(String(chat || '').split('@')[0]);
const ref = (rec) => 'ETA-' + rec.id;
const partLabel = (l) => `${l.partNo}${l.item && l.item !== l.partNo ? ` (${String(l.item).split('|')[0].trim().slice(0, 40)})` : ''}`;

// Who decides: the salesman who placed it, else the customer's portal agent,
// else the escalation number.
function agentFor(order) {
  if (order.requestedBy && order.chatId) return { chat: order.chatId, name: order.requestedBy };
  const pc = order.portalCustomer || {};
  let mapped = null;
  try {
    mapped = pc.buyerId ? require('./agentMap').forAccount(pc.buyerId) : null;
  } catch (_) {
    mapped = null;
  }
  if (mapped && mapped.agentPhone) {
    const to = (config.agentWhatsapp || {})[String(mapped.agentPhone).slice(-10)] || mapped.agentPhone;
    return { chat: store.normPhone(to) + '@cloud', name: mapped.agent || null };
  }
  return { chat: store.normPhone(config.escalationNumber) + '@cloud', name: null };
}

async function tell(bot, chat, text) {
  const escalation = require('./escalation');
  const phone = phoneOf(chat);
  if (phone) await escalation.ensureWindow(bot.transport, phone, 'Advance order — purchase ETA', 'Advance order').catch(() => {});
  const id = await bot.transport.sendToChat(chat, text);
  if (bot.recordOutgoing) bot.recordOutgoing(chat, id, text);
  return id;
}

function logEvent(rec, event, detail) {
  try {
    require('./approvalLog').record({ kind: 'advance', id: rec.orderId, event, by: rec.agentName || null, customer: rec.customerName || null, detail: String(detail || '').slice(0, 240) });
  } catch (_) {
    /* the log is a record, not a gate */
  }
}

// ---------------------------------------------------------------- the words

function askedText(rec, t) {
  const rows = rec.lines.map((l) => `• ${partLabel(l)} × ${l.qty}`).join('\n');
  const who = rec.customerName || 'customer';
  return t(
    `📦 *${rec.orderId}* — ${rec.lines.length} part(s) for ${who} are not in stock:\n${rows}\n\nI have asked the purchase bot (${purchaseLabel()}) in how many days they will be available (${ref(rec)}). I will send you its answer here.`,
    `📦 *${rec.orderId}* — ${who} ke ${rec.lines.length} part stock mein nahi hain:\n${rows}\n\nPurchase bot (${purchaseLabel()}) se pooch liya hai ki kitne din mein milenge (${ref(rec)}). Jawab aate hi yahin bhejunga.`,
  );
}

function dayWord(n, t) {
  if (n === 0) return t('today', 'aaj');
  return t(`${n} day${n === 1 ? '' : 's'}`, `${n} din`);
}

function answerText(rec, t) {
  const pretty = advanceOrders.pretty;
  const rows = rec.lines.map((l) => {
    if (!l.available) return t(`• ${partLabel(l)} × ${l.qty} — ❌ not available with any vendor`, `• ${partLabel(l)} × ${l.qty} — ❌ kisi vendor ke paas nahi`);
    const when = l.etaDate ? ` (${pretty(l.etaDate)})` : '';
    const days = l.days != null ? dayWord(l.days, t) : t('date not given', 'din nahi bataye');
    const part = l.bookQty < l.qty ? t(` — only ${l.bookQty} of ${l.qty}`, ` — sirf ${l.bookQty}, ${l.qty} mein se`) : '';
    return `• ${partLabel(l)} × ${l.bookQty} — *${days}*${when}${part}`;
  });
  const dupes = (rec.recent || []).map((d) =>
    t(
      `⚠️ ${d.partNo}: this customer already has it on portal order ${d.orders.map((o) => `#${o.orderId} (${o.qty} pc, ${o.daysAgo} day(s) ago${o.status ? ', ' + o.status : ''})`).join(', ')}`,
      `⚠️ ${d.partNo}: ye customer pehle se portal order ${d.orders.map((o) => `#${o.orderId} (${o.qty} pc, ${o.daysAgo} din pehle${o.status ? ', ' + o.status : ''})`).join(', ')} mein le chuka hai`,
    ),
  );
  const who = rec.customerName || 'customer';
  return [
    t(`📦 *Purchase bot's answer — ${who}* (${rec.orderId}, ${ref(rec)})`, `📦 *Purchase bot ka jawab — ${who}* (${rec.orderId}, ${ref(rec)})`),
    ...rows,
    ...(dupes.length ? ['', ...dupes] : []),
    '',
    t(
      `Is this time fine for the customer? Swipe this message and reply *HAAN* — I will punch the advance order on the dealer portal and purchase will order it from the vendor. *NAHI* — nothing is booked. (Or type *HAAN ${ref(rec)}* / *NAHI ${ref(rec)}*.)`,
      `Customer ko ye din theek hain? Is message pe swipe karke *HAAN* likhiye — dealer portal pe advance order punch kar dunga aur purchase vendor se mangwa lega. *NAHI* — kuch book nahi hoga. (Ya *HAAN ${ref(rec)}* / *NAHI ${ref(rec)}* likhiye.)`,
    ),
  ].join('\n');
}

// ---------------------------------------------------------------- 1. ask

// The parts of `order` that were not punched -> ProcureHub, and the agent told.
// -> the ask, or null when nothing was left out.
async function ask(bot, { order, res, soNumber = null, customerChat = null }) {
  const lines = advanceOrders.notPunched(order, res);
  if (!lines.length) return null;
  const pc = order.portalCustomer || {};
  const agent = agentFor(order);
  const ph = await procureHub.createAdvanceOrder({
    external_ref: `${order.id}-ADV`,
    source: 'autoflow',
    customer: { portal_id: pc.buyerId || null, name: pc.name || null, phone: pc.phone || null },
    requested_by: agent.name || null,
    lines: lines.map((l) => ({ part_number: l.partNo, part_name: String(l.item || '').split('|')[0].trim().slice(0, 120) || null, qty: l.qty })),
  });
  if (!ph || ph.id == null) throw new Error('ProcureHub returned no order id');
  const rec = {
    id: String(ph.id),
    orderId: order.id,
    soNumber: soNumber || null,
    ctx: order.portalCustomer || null,
    actorUserId: order.actorUserId || null,
    punchedBy: order.punchedBy || null,
    customerName: pc.name || null,
    // Told once it is booked (founder, 8 Oct) — never asked.
    customerChat: customerChat || null,
    lines,
    agentChat: agent.chat,
    agentName: agent.name,
    stage: 'asking',
    askedAt: Date.now(),
  };
  asks.set(rec.id, rec);
  store.log('advance', `${order.id}: ${lines.length} part(s) not in stock — asked the purchase bot (ProcureHub ${rec.id}); answer goes to ${agent.name || phoneOf(agent.chat)}`);
  logEvent(rec, 'asked purchase', `${ref(rec)}: ${lines.map((l) => l.partNo + ' x' + l.qty).join(', ')}`);
  const t = require('./lang').for(rec.agentChat);
  try {
    await tell(bot, rec.agentChat, askedText(rec, t));
  } catch (e) {
    store.log('advance', `${ref(rec)}: could not tell ${rec.agentChat}: ${String((e && e.message) || e).slice(0, 80)}`);
  }
  // Already answered (ProcureHub had nothing to ask, or answered at once).
  if (answered(ph)) await settle(bot, rec, ph).catch(() => null);
  return rec;
}

// ---------------------------------------------------------------- 2. the answer

// ProcureHub's order -> our lines with each one's answer.
function readAnswer(rec, ph, now = new Date()) {
  const today = ymd(now);
  const byPart = new Map((ph.lines || []).map((x) => [key(x.part_number), x]));
  return rec.lines.map((l) => {
    const x = byPart.get(key(l.partNo)) || {};
    const available = x.status === 'available' || x.status === 'ordered';
    let etaDate = /^\d{4}-\d{2}-\d{2}/.test(String(x.eta_date || '')) ? String(x.eta_date).slice(0, 10) : null;
    if (!etaDate && available && x.tat_days != null) etaDate = addDays(today, Number(x.tat_days) || 0);
    const days = x.tat_days != null ? Number(x.tat_days) : etaDate ? daysFrom(today, etaDate) : null;
    const have = Number(x.available_qty) > 0 ? Math.min(Number(x.available_qty), l.qty) : l.qty;
    return { ...l, phLineId: x.id != null ? x.id : null, available, etaDate, days, bookQty: available ? have : 0 };
  });
}

async function settle(bot, rec, ph) {
  const t = require('./lang').for(rec.agentChat);
  if (ph.status === 'cancelled') {
    asks.delete(rec.id);
    logEvent(rec, 'purchase cancelled', ref(rec));
    await tell(bot, rec.agentChat, t(`${ref(rec)} (${rec.orderId}) was cancelled at purchase — nothing is booked.`, `${ref(rec)} (${rec.orderId}) purchase pe cancel ho gaya — kuch book nahi hua.`)).catch(() => null);
    return rec;
  }
  rec.lines = readAnswer(rec, ph);
  rec.answeredAt = Date.now();
  if (!rec.lines.some((l) => l.available)) {
    asks.delete(rec.id);
    logEvent(rec, 'no vendor', `${ref(rec)}: ${rec.lines.map((l) => l.partNo).join(', ')}`);
    store.log('advance', `${ref(rec)} (${rec.orderId}): no vendor has any of it — the agent told, nothing to book`);
    await tell(bot, rec.agentChat, answerTextNone(rec, t)).catch(() => null);
    return rec;
  }
  const portal = require('../integrations/dealerPortal');
  const avail = rec.lines.filter((l) => l.available).map((l) => ({ ...l, qty: l.bookQty }));
  rec.recent = rec.ctx && rec.ctx.buyerId ? await portal.advanceOrderAnalysis(rec.ctx.buyerId, avail).catch(() => []) : [];
  rec.stage = 'answered';
  asks.set(rec.id, rec);
  logEvent(rec, 'purchase answered', `${ref(rec)}: ${rec.lines.map((l) => `${l.partNo} ${l.available ? (l.days != null ? l.days + 'd' : '?') : 'NA'}`).join(', ')}`);
  // THE DRAFT ADVANCE ORDER before the HAAN question (founder, 29 Oct): what
  // HAAN would book — the parts a vendor has, at the quantity and date given.
  const draftLines = avail.filter((l) => l.qty > 0).map((l) => ({ partNo: l.partNo, item: l.item, qty: l.qty, price: l.price, etaDate: l.etaDate }));
  if (draftLines.length) await advanceOrders.sendPdf(bot, rec.agentChat, { ref: rec.orderId, customer: rec.customerName, by: rec.agentName, lines: draftLines, etaDate: draftLines.map((l) => l.etaDate).filter(Boolean).sort().pop() || null, draft: true });
  const id = await tell(bot, rec.agentChat, answerText(rec, t));
  rec.questionMsgId = id || null;
  asks.set(rec.id, rec);
  if (id) byMsg.set(id, { ref: rec.id, at: Date.now() });
  store.log('advance', `${ref(rec)} (${rec.orderId}): purchase answered — sent to ${rec.agentName || phoneOf(rec.agentChat)} for HAAN/NAHI`);
  return rec;
}

function answerTextNone(rec, t) {
  const rows = rec.lines.map((l) => `• ${partLabel(l)} × ${l.qty}`).join('\n');
  return t(
    `📦 *Purchase bot's answer* (${rec.orderId}, ${ref(rec)}): no vendor has these for ${rec.customerName || 'the customer'}:\n${rows}\n\nNo advance order can be booked.`,
    `📦 *Purchase bot ka jawab* (${rec.orderId}, ${ref(rec)}): ${rec.customerName || 'customer'} ke ye parts kisi vendor ke paas nahi hain:\n${rows}\n\nAdvance order nahi ban sakta.`,
  );
}

// ONLY A FINAL ANSWER IS AN ANSWER (31 Oct, live: ProcureHub put ETA-34 and
// ETA-35 at "awaiting_approval", their lines still "asking"; read as an
// answer, they came out "no vendor" within seconds, the agents were told so
// and the asks were dropped while the vendors were still being asked). Any
// other status — and any line still asking — is waited on.
const FINAL = new Set(['quoted', 'no_vendor', 'confirmed', 'cancelled']);
function answered(ph) {
  if (!ph || !FINAL.has(String(ph.status || '').toLowerCase())) return false;
  if (ph.status === 'cancelled') return true;
  return !(ph.lines || []).some((l) => String(l.status || '').toLowerCase() === 'asking');
}

// One look at every open ask. -> how many were answered.
async function poll(bot) {
  if (!procureHub.enabled()) return 0;
  let n = 0;
  for (const [id, rec] of asks.entries()) {
    if (!rec || rec.stage !== 'asking') continue;
    try {
      const ph = await procureHub.getAdvanceOrder(id);
      if (!answered(ph)) continue;
      await settle(bot, { ...rec, id: String(id) }, ph);
      n++;
    } catch (e) {
      store.log('advance', `ETA-${id}: ProcureHub read failed: ${String((e && e.message) || e).slice(0, 100)}`);
    }
  }
  return n;
}

// ASKS DROPPED BEFORE THEIR ANSWER CAME, put back (31 Oct: ETA-34 and ETA-35
// were read as "no vendor" while ProcureHub was still asking). Both were
// enquiries, closed once asked, so what the ask needs is written here from
// that day's log; the parts come from ProcureHub. Nobody is told anything
// again — the real answer goes to the agent when it comes.
const REOPEN = [
  { id: '34', orderId: 'INQ-MVVWV6VH', agentChat: '919999492550@cloud', agentName: null, customerChat: '919205806808@cloud', ctx: { buyerId: 7741, branchId: 23, name: 'Vinod Automobile Reg', phone: '919205806808' } },
  { id: '35', orderId: 'INQ-MVW47EYH', agentChat: '919312464667@cloud', agentName: 'Sunny', customerChat: '916204992523@cloud', ctx: { buyerId: 1483, branchId: 23, name: 'Amit (Sample)', phone: '916204992523' } },
];
async function reopenDropped() {
  for (const r of REOPEN) {
    const id = r.id;
    if (asks.get(id)) continue;
    try {
      const ph = await procureHub.getAdvanceOrder(id);
      if (!ph || answered(ph)) continue;
      const lines = (ph.lines || []).map((x) => ({ partNo: x.part_number, item: x.part_name || x.part_number, qty: Number(x.qty) || 1 }));
      asks.set(id, { id, orderId: r.orderId, soNumber: null, ctx: r.ctx, actorUserId: null, punchedBy: null, customerName: r.ctx.name, customerChat: r.customerChat, lines, agentChat: r.agentChat, agentName: r.agentName, stage: 'asking', askedAt: Date.now() });
      store.log('advance', `ETA-${id} (${r.orderId}): put back — ProcureHub is still asking (${ph.status}); the answer goes to ${r.agentName || phoneOf(r.agentChat)}`);
    } catch (e) {
      store.log('advance', `ETA-${id}: could not be put back: ${String((e && e.message) || e).slice(0, 100)}`);
    }
  }
}

let timer = null;
function start(bot) {
  if (timer) return;
  reopenDropped().catch(() => null);
  const run = () => poll(bot).catch((e) => store.log('advance', 'purchase ETA poll failed: ' + String((e && e.message) || e).slice(0, 100)));
  setTimeout(run, 45 * 1000).unref();
  timer = setInterval(run, EVERY_MS);
  if (timer.unref) timer.unref();
}

// ---------------------------------------------------------------- 3. the agent

// The answered asks waiting on this person's HAAN/NAHI.
function awaiting(phone) {
  const p = store.normPhone(phone);
  return [...asks.entries()].filter(([, r]) => r && r.stage === 'answered' && phoneOf(r.agentChat) === p).map(([id, r]) => ({ ...r, id: String(id) }));
}

// Which ask a reply is about: swiped onto its message, named ("ETA-12"), or —
// for a bare HAAN/NAHI — the one whose question is the last thing we sent them.
function pick(open, { text, contextId, lastOursId }) {
  if (!open.length) return null;
  const swiped = contextId ? byMsg.get(contextId) : null;
  if (swiped) return open.find((r) => r.id === String(swiped.ref)) || null;
  const named = String(text || '').match(/\bETA[\s-]?(\d+)\b/i);
  if (named) return open.find((r) => r.id === named[1]) || null;
  return (lastOursId && open.find((r) => r.questionMsgId === lastOursId)) || null;
}

// "haan" / "HAAN ETA-12" / "nahi" -> 'yes' | 'no' | null.
function readDecision(text) {
  return advanceOrders.readReply(String(text || '').replace(/\bETA[\s-]?\d+\b/gi, '').trim());
}

// The agent agreed (yes) or not. -> { booked, orderNo, rec, purchaseFailed } |
// { declined, rec } | { bookingFailed, rec, why } | { none }
async function decide(bot, id, yes) {
  const rec0 = asks.get(String(id));
  if (!rec0 || rec0.stage !== 'answered') return { none: true };
  const rec = { ...rec0, id: String(id) };
  if (!yes) {
    asks.delete(rec.id);
    try {
      await procureHub.cancelAdvanceOrder(rec.id);
    } catch (e) {
      store.log('advance', `${ref(rec)}: ProcureHub cancel failed: ${String((e && e.message) || e).slice(0, 100)}`);
    }
    logEvent(rec, 'declined', `${ref(rec)}: the agent said NAHI to the purchase ETA`);
    store.log('advance', `${ref(rec)} (${rec.orderId}): ${rec.agentName || 'agent'} said NAHI — cancelled at ProcureHub, nothing booked`);
    return { declined: true, rec };
  }
  // A DUE BALANCE BOOKS NOTHING (founder, 9 Oct: "if customer has due balance
  // it never punch order") — an advance order included. The ask stays open:
  // HAAN again once the balance is paid.
  const payments = require('./payments');
  const book = rec.lines.filter((l) => l.available && l.bookQty > 0).map((l) => ({ partNo: l.partNo, item: l.item, qty: l.bookQty, price: l.price, etaDate: l.etaDate, tatDays: l.days }));
  const due = rec.ctx ? await payments.dueOf(rec.ctx).catch(() => null) : null;
  if (due && !payments.settled(due.due)) {
    // The same credit rule as an order (founder, 10 Oct): credit days left on
    // the portal and it fits in the credit still free — booked.
    const value = book.reduce((s, l) => s + (Number(l.price) || 0) * (Number(l.qty) || 0), 0);
    const room = await payments.creditRoom(rec.ctx, value).catch(() => null);
    if (!(room && room.ok)) {
      store.log('advance', `${ref(rec)} (${rec.orderId}): ${rec.customerName || 'customer'} owes ${payments.money(due.due)}${room ? ' (' + room.why + ')' : ''} — advance order not booked`);
      return { bookingFailed: true, rec, why: `${rec.customerName || 'the customer'} has ${payments.money(due.due)} due${room && room.why === 'limit' ? ' and this is more than the credit still free' : room && room.why === 'credit days' ? ' and a bill is unpaid past its credit days' : ''} — nothing is booked until it is paid; send HAAN again after`, book: [], dueHeld: true };
    }
    store.log('advance', `${ref(rec)} (${rec.orderId}): ${rec.customerName || 'customer'} owes ${payments.money(due.due)} but ${payments.money(room.left)} credit stays free after it — booked`);
  }
  const etaDate = book.map((l) => l.etaDate).filter(Boolean).sort().pop() || null;
  const portal = require('../integrations/dealerPortal');
  let res;
  try {
    res = await portal.advanceOrder({
      id: rec.orderId,
      ctx: rec.ctx,
      lines: book,
      etaDate,
      actorUserId: rec.actorUserId,
      punchedBy: rec.punchedBy,
      remarks: `Advance order - purchase bot ETA${etaDate ? ' ' + etaDate : ''} agreed by ${rec.agentName || 'agent'} on WhatsApp (${rec.orderId}, ProcureHub ${rec.id})`,
    });
  } catch (e) {
    const why = String((e && e.message) || e).slice(0, 200);
    // The ask stays open: a person books it by hand, or HAAN again once the
    // portal takes it.
    store.log('advance', `${ref(rec)} (${rec.orderId}): the portal refused the advance order: ${why}`);
    logEvent(rec, 'booking failed', why);
    return { bookingFailed: true, rec, why, book, error: e };
  }
  const orderNo = res.unallocatedOrderId || res.soNumber;
  asks.delete(rec.id);
  let purchaseFailed = null;
  try {
    await procureHub.confirmAdvanceOrder(rec.id, rec.lines.filter((l) => l.available && l.phLineId != null).map((l) => l.phLineId));
  } catch (e) {
    purchaseFailed = String((e && e.message) || e).slice(0, 160);
    store.log('advance', `${ref(rec)}: booked on the portal (${orderNo}) but ProcureHub confirm failed: ${purchaseFailed}`);
  }
  logEvent(rec, 'booked', `advance order ${orderNo}, ${book.map((l) => `${l.partNo} x${l.qty}${l.etaDate ? ' by ' + l.etaDate : ''}`).join(', ')}${purchaseFailed ? ' — ProcureHub not confirmed' : ''}`);
  store.log('advance', `${ref(rec)} (${rec.orderId}): ${rec.agentName || 'agent'} said HAAN — advance order ${orderNo} on the portal${purchaseFailed ? '' : ', ProcureHub confirmed'}`);
  return { booked: true, orderNo, rec, book, etaDate, purchaseFailed };
}

function bookedText(r, t) {
  const rows = r.book.map((l) => `• ${l.partNo} × ${l.qty}${l.etaDate ? ' — ' + advanceOrders.pretty(l.etaDate) : ''}`).join('\n');
  const who = r.rec.customerName || 'customer';
  const told = r.customerTold ? t(' The customer has been told too.', ' Customer ko bhi bata diya.') : '';
  return t(
    `✅ Advance order punched on the dealer portal — order no. *${advanceOrders.soLabel(r.orderNo)}* for ${who} (${r.rec.orderId}):\n${rows}\n\n${r.purchaseFailed ? `⚠️ Purchase could not be told (${r.purchaseFailed}) — the Sales Head has been asked to pass it on.` : 'Purchase is ordering them from the vendor.'}${told}`,
    `✅ Dealer portal pe advance order punch ho gaya — order no. *${advanceOrders.soLabel(r.orderNo)}*, ${who} (${r.rec.orderId}):\n${rows}\n\n${r.purchaseFailed ? `⚠️ Purchase ko confirm nahi ho paya (${r.purchaseFailed}) — Sales Head ko bata diya hai.` : 'Purchase vendor se mangwa raha hai.'}${told}`,
  );
}

// THE CUSTOMER HEARS IT IS BOOKED (founder, 8 Oct): the parts, the order no.
// and the date — on their own number. -> true when sent.
async function tellCustomer(bot, r) {
  const chat = r.rec.customerChat;
  if (!chat) return false;
  const t = require('./lang').for(chat);
  const text = advanceOrders.bookedText({ lines: r.book, etaDate: r.etaDate || r.book.map((l) => l.etaDate).filter(Boolean).sort().pop() }, r.orderNo, t);
  try {
    await tell(bot, chat, text);
    return true;
  } catch (e) {
    store.log('advance', `${ref(r.rec)}: booked, but the customer (${chat}) could not be told: ${String((e && e.message) || e).slice(0, 80)}`);
    return false;
  }
}

module.exports = {
  enabled,
  ask,
  poll,
  start,
  settle,
  awaiting,
  pick,
  readDecision,
  decide,
  bookedText,
  tellCustomer,
  readAnswer,
  agentFor,
  purchaseLabel,
  ref,
  _asks: asks,
};
