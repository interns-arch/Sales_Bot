'use strict';
// AN INQUIRY FOR A PART NOT IN STOCK -> AN ADVANCE ORDER ON THE DEALER
// PORTAL, ON THEIR YES (founder, 31 Oct: "sales bot from now only punch
// advance order on dealer portal ... and never call procurehub bot").
//
// An ORDER's missing parts are booked as an advance order on the yes to
// "advance order?" (core/etaConsent). Someone only ASKING about a part we do
// not have is asked, after the answer, whether to book it as an advance
// order; their yes books it on the portal the same way (bot.bookAdvanceNow).
// The same parts are not asked about twice in a day.
const store = require('../store');
const chatState = require('./chatState');

const asks = chatState.slot('etaInquiry', { maxAgeMs: 2 * 24 * 60 * 60 * 1000 }); // chatId -> { id, lines, ctx, customerChat, requestedBy, at }
const asked = chatState.slot('etaInquiry.asked', { maxAgeMs: 2 * 24 * 60 * 60 * 1000 }); // "chatId|PARTNO" -> at
const DAY = 24 * 60 * 60 * 1000;
const key = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const get = (chatId) => asks.get(chatId) || null;
const close = (chatId) => asks.delete(chatId);

// The parts of a stock answer worth asking about: known to the portal, and
// not in stock or short. -> [{ partNo, item, qty }] (qty = what is missing)
function missing(lines) {
  const out = [];
  for (const l of lines || []) {
    if (!l || !l.partNo || l.source === 'unidentified' || l.source === 'unknown') continue;
    const want = Math.max(1, Number(l.qty) || 1);
    const have = Math.max(0, Number(l.available) || 0);
    if (l.source !== 'unavailable' && have >= want) continue;
    // How soon: from our other branch when one holds it (founder, 14 Nov; agent/tools/partFacts etaFor).
    out.push({ partNo: String(l.partNo), item: String(l.item || l.name || l.partNo), qty: Math.max(1, want - have), eta: require('../agent/tools/partFacts').etaFor(l, Math.max(1, want - have)) });
  }
  return out;
}

function text(rec, t) {
  const rows = rec.lines.map((l) => `• ${l.partNo} × ${l.qty}`).join('\n');
  const days = Math.max(...rec.lines.map((l) => Number(l.eta) || require('../config').onOrderEtaDays));
  return t(
    `📦 Not in stock right now:\n${rows}\n\nShall I book them as an advance order? They come in about ${days} days and are sent as soon as they arrive. (yes / no)`,
    `📦 Abhi stock mein nahi hai:\n${rows}\n\nInhe advance order mein book kar dun? Lagbhag ${days} din mein aayenge, aate hi bhej denge. (haan / nahi)`,
  );
}

// After a stock answer: ask, once, whether to book the missing parts as an
// advance order. -> the question record, or null when there is nothing to ask.
function offer(bot, { chatId, customer, lines, requestedBy = null, customerChat = null }) {
  if (!bot || !bot.transport || !chatId) return null;
  if (!customer || !customer.buyerId) return null;
  if (!bot.bookAdvanceNow || !require('../config').advanceAskFirst) return null;
  // An order's own question is already waiting: that one is answered first.
  if (require('./etaConsent').get(chatId)) return null;
  const now = Date.now();
  const fresh = missing(lines).filter((l) => !(now - (asked.get(chatId + '|' + key(l.partNo)) || 0) < DAY));
  if (!fresh.length) return null;
  for (const l of fresh) asked.set(chatId + '|' + key(l.partNo), now);
  const rec = {
    id: 'INQ-' + now.toString(36).toUpperCase(),
    lines: fresh,
    ctx: { buyerId: customer.buyerId, name: customer.name || null, phone: customer.phone || null, branchId: customer.branchId || null },
    customerChat,
    requestedBy,
    at: now,
  };
  asks.set(chatId, rec);
  const send = async () => {
    try {
      const q = text(rec, require('./lang').for(chatId));
      const id = await bot.transport.sendToChat(chatId, q);
      if (bot.recordOutgoing) bot.recordOutgoing(chatId, id, q);
      store.log('advance', `${chatId}: asked whether to book ${fresh.length} part(s) as an advance order (${rec.id})`);
    } catch (e) {
      store.log('advance', `${chatId}: advance order question not sent: ` + String((e && e.message) || e).slice(0, 80));
    }
  };
  if (bot.afterReply) bot.afterReply(chatId, send);
  else send();
  return rec;
}

// IN THE ANSWER ITSELF (founder, 2 Nov: "this item is not present but you can
// order in advance, in one msg, brief short crisp; don't send two msg"). The
// question is written into the answer, so nothing is sent from here; the yes or
// no is read as ever (customerBot.answerEtaInquiry). Asked as often as they ask.
// -> the record, or null when it cannot be booked here.
function openInline({ chatId, customer, lines, bot, asker = null }) {
  if (!bot || !bot.bookAdvanceNow || !chatId || !customer || !customer.buyerId) return null;
  if (!require('../config').advanceAskFirst) return null;
  if (require('./etaConsent').get(chatId)) return null;
  const list = missing(lines);
  if (!list.length) return null;
  const now = Date.now();
  for (const l of list) asked.set(chatId + '|' + key(l.partNo), now);
  const rec = {
    id: 'INQ-' + now.toString(36).toUpperCase(),
    lines: list,
    ctx: { buyerId: customer.buyerId, name: customer.name || null, phone: customer.phone || null, branchId: customer.branchId || null },
    customerChat: null,
    requestedBy: null,
    asker: asker || null,
    at: now,
  };
  asks.set(chatId, rec);
  store.log('advance', `${chatId}: ${list.length} part(s) not in stock — advance order asked in the answer (${rec.id})`);
  return rec;
}

// The whole answer when nothing asked about is in stock.
function inlineText(lines, t) {
  const partCard = require('./partCard');
  const list = missing(lines);
  const byPart = new Map(list.map((l) => [key(l.partNo), l.qty]));
  const rows = (lines || []).filter((l) => l && byPart.has(key(l.partNo))).map((l) => partCard.shortLine(l, t, byPart.get(key(l.partNo)))).join('\n');
  const days = list.length ? Math.max(...list.map((l) => Number(l.eta) || require('../config').onOrderEtaDays)) : require('../config').onOrderEtaDays;
  const one = list.length === 1;
  // One line break, not a blank line: a blank line sends what follows as a second
  // message (customerBot.bubbles; live, 2 Nov, Vinod Automobile got two).
  return (
    rows +
    '\n' +
    t(
      `❌ Not in stock right now, but you can order ${one ? 'it' : 'them'} in advance — about ${days} days. Shall I book ${one ? 'it' : 'them'}? (yes / no)`,
      `❌ Abhi stock mein nahi ${one ? 'hai' : 'hain'}, par advance order ho sakta hai — lagbhag ${days} din mein aa ${one ? 'jayega' : 'jayenge'}. Book kar dun? (haan / nahi)`,
    )
  );
}

// SOME THERE, SOME NOT (founder, 2 Nov: "bot nudge to sell the part which is in
// stock, and after order punch ask for advance order of parts not present"): what
// is missing in one short list, then the nudge. The advance order question comes
// after the punch by itself (orders.confirm_order -> customerBot.offerEta).
function nudgeText(lines, t) {
  const partCard = require('./partCard');
  const list = missing(lines);
  const byPart = new Map(list.map((l) => [key(l.partNo), l.qty]));
  const rows = (lines || []).filter((l) => l && byPart.has(key(l.partNo))).map((l) => partCard.shortLine(l, t, byPart.get(key(l.partNo)))).join('\n');
  return t(
    `❌ Not in stock right now:\n${rows}\nShall I place the order for what is in stock? The rest can go as an advance order right after it. (yes / no)`,
    `❌ Abhi stock mein nahi:\n${rows}\nJo stock mein hai uska order laga dun? Baaki parts ka advance order uske turant baad ho jayega. (haan / nahi)`,
  );
}

// Their yes: the advance order, booked on the portal for that customer.
// -> bot.bookAdvanceNow's answer ({ booked, orderNo, offer } | { bookingFailed } …), or null.
async function accept(bot, chatId) {
  const rec = get(chatId);
  if (!rec) return null;
  close(chatId);
  const order = { id: rec.id, chatId, portalCustomer: rec.ctx, requestedBy: rec.requestedBy || null, lines: [] };
  return bot.bookAdvanceNow(order, { skipped: rec.lines.map((l) => ({ ...l, source: 'unavailable' })), short: [] }, null, rec.customerChat || null);
}

module.exports = { openInline, inlineText, nudgeText, offer, accept, get, close, text, missing, _asks: asks, _asked: asked };
