'use strict';
// A SALES AGENT'S SHOP VISIT, FROM THE DEALER PORTAL (founder, 21 Dec: "I need to send this at time of customer visit.
// Based on checkOut msg we will send to customer appropriate msg to customer group. Give me API ... write a post api
// for dealer portal"). The portal's visit app posts "📍 CUSTOMER CHECK-IN" (agent, customer, number, time, distance,
// "Communication :- 1. Payment") to an internal group; now it also calls POST /api/portal/visit at check-in and at
// check-out. A check-in is only kept. At check-out the agent's own words about the visit ("No order", "Pament Monday
// ko", "Owner not available", "Order give on group") are read by the model and ONE short message goes to that
// customer's WhatsApp group: thanks for the visit, and what follows from it (the payment photo here on the day they
// said, the order list here). Never a staff name (core/teamNames rule), never an amount, a due or a credit term.
// A complaint, a credit issue, a cancelled order or anything unclear: nothing to the customer — the team handles it.
//
//   VISIT_MESSAGES   on (default) | dry (worked out and logged, nothing sent) | off (taken and kept, nothing sent)
//   VISIT_HOURS      IST hours a message may go, "9-21"; a check-out outside them is not sent (not held for later)
//   VISIT_MAX_AGE_H  a check-out older than this many hours is not sent (6)
const store = require('../store');
const chatState = require('./chatState');

const DAY = 24 * 60 * 60 * 1000;
const done = chatState.slot('visitNotice.done', { maxAgeMs: 30 * DAY }); // visit key -> { at, kind, sent }
const visits = chatState.slot('visitNotice.visits', { maxAgeMs: 30 * DAY }); // visit key -> the check-in as sent

const mode = () => {
  const v = String(process.env.VISIT_MESSAGES || 'on').trim().toLowerCase();
  return v === 'off' || v === 'dry' ? v : 'on';
};
function hours() {
  const m = String(process.env.VISIT_HOURS || '9-21').match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
  return m ? [Number(m[1]), Number(m[2])] : [9, 21];
}
const maxAgeMs = () => Math.max(1, Number(process.env.VISIT_MAX_AGE_H) || 6) * 60 * 60 * 1000;
const istHour = (ms) => new Date(ms + 5.5 * 60 * 60 * 1000).getUTCHours();
// "2026-12-16T12:17:00" is India time; a time with its own zone is taken as it is.
const istMs = (v) => {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v > 1e12 ? v : v * 1000;
  const s = String(v).trim();
  const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + '+05:30');
  return Number.isFinite(ms) ? ms : null;
};
const mobile10 = (v) => {
  const d = String(v == null ? '' : v).replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : null;
};

// The words the agent wrote about the visit, as one text: a string, or a list ("1. Payment", "2. No order").
function wordsOf(c) {
  const list = Array.isArray(c) ? c : c == null ? [] : String(c).split(/\r?\n/);
  return list
    .map((x) => String(x == null ? '' : x).replace(/^\s*\d+\s*[.)-]\s*/, '').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 600);
}

// -> { ev } | { error }
function check(body) {
  const b = body && typeof body === 'object' ? body : {};
  const event = String(b.event || b.type || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const ev = {
    event: event === 'checkin' ? 'check_in' : event === 'checkout' ? 'check_out' : event,
    visitId: b.visit_id == null ? null : String(b.visit_id).trim().slice(0, 60) || null,
    buyerId: Number(b.buyer_id || b.customer_id || b.account_id) || null,
    mobile: mobile10(b.customer_mobile || b.mobile),
    customer: String(b.customer_name || '').trim().slice(0, 120) || null,
    agent: String(b.agent_name || '').trim().slice(0, 80) || null,
    agentLogin: String(b.agent_login || b.agent || '').trim().slice(0, 60) || null,
    agentMobile: mobile10(b.agent_mobile),
    checkInAt: istMs(b.check_in_at),
    checkOutAt: istMs(b.check_out_at),
    words: wordsOf(b.communication != null ? b.communication : b.visit_output),
    autoClosed: b.auto_closed === true || String(b.auto_closed || '').toLowerCase() === 'true',
    distanceKm: b.distance_km == null || b.distance_km === '' ? null : Number(b.distance_km),
  };
  if (ev.event !== 'check_in' && ev.event !== 'check_out') return { error: '"event" must be "check_in" or "check_out"' };
  if (!ev.buyerId && !ev.mobile) return { error: 'send "buyer_id" (the customer account id) or "customer_mobile" (10 digits)' };
  if (ev.event === 'check_in' && !ev.checkInAt) return { error: '"check_in_at" is missing or not a date' };
  if (ev.event === 'check_out' && !ev.checkOutAt) return { error: '"check_out_at" is missing or not a date' };
  // One visit: its own id, else the customer and the check-in time.
  ev.key = ev.visitId ? 'v:' + ev.visitId : `c:${ev.buyerId || ev.mobile}:${ev.checkInAt || ev.checkOutAt}`;
  return { ev };
}
const already = (ev) => Boolean(done.get(ev.key));

// THE AGENT'S WORDS, READ (no word lists: the model reads them). -> { kinds: [..], when } | null (could not read)
const KINDS = ['payment_given', 'payment_later', 'order_coming', 'order_given', 'no_order', 'owner_absent', 'shop_closed', 'problem', 'unclear'];
async function readWords(words, deps = {}) {
  const ai = deps.ai || require('./ai');
  if (!(ai.modelAvailable() || (ai._stubbed && ai._stubbed()))) return null;
  try {
    const r = await ai._model(
      'A car-parts distributor\'s sales agent visited a shop (our customer) and wrote, in Hinglish and often misspelt, what came of the visit. Return ONLY JSON {"kinds": [...], "when": "..."}. kinds: every one that applies, from ' +
        KINDS.join(', ') +
        '. payment_given: the shop paid during the visit (cash, UPI, cheque given, "payment le liya"). payment_later: the shop will pay later ("payment Monday ko", "shaam ko denge", "kal payment") — put the day or time they said in "when", in their words, else "". order_coming: they will send or give an order ("order give on group", "list bhejenge"). order_given: they gave an order during the visit ("yes order", "order liya"). no_order: no order this time, or only "stock available" / stock talk. owner_absent: the owner or buyer was not there. shop_closed: the shop was closed. problem: a complaint, a credit or billing issue, a cancelled or late order, a return, anything the shop is unhappy about. unclear: nothing above can be told from the words. A bare topic word with nothing more ("Payment", "Order") is unclear about what happened: use unclear for it.',
      JSON.stringify({ visitNotes: String(words || '').slice(0, 600) }),
      { timeoutMs: 10000 },
    );
    const kinds = Array.isArray(r && r.kinds) ? r.kinds.map((k) => String(k).trim().toLowerCase()).filter((k) => KINDS.includes(k)) : [];
    if (!kinds.length) return null;
    return { kinds: [...new Set(kinds)], when: String((r && r.when) || '').trim().slice(0, 40) };
  } catch (e) {
    store.log('visit', 'visit notes not read: ' + String((e && e.message) || e).slice(0, 100));
    return null;
  }
}

// THE MESSAGE, from what was read. null = nothing goes to the customer (a problem, unclear, or nothing to say).
function messageFor(read) {
  if (!read) return null;
  const k = new Set(read.kinds);
  if (k.has('problem') || k.has('unclear')) return null;
  if (k.has('owner_absent') || k.has('shop_closed')) {
    return 'Namaste 🙏 Aaj hamari sales team aapke yahan aayi thi, lekin mulaqat nahi ho payi. Kisi bhi part, order ya kaam ke liye yahin message kar dijiye — turant jawab denge.';
  }
  const lines = ['Namaste 🙏 Aaj hamari sales team se milne ke liye dhanyawaad.'];
  if (k.has('payment_given')) lines.push('Aapka payment mil gaya hai — account mein update hote hi yahin bata denge.');
  else if (k.has('payment_later')) lines.push(`Aapne payment ${read.when ? '*' + read.when + '*' : 'jaldi'} ka bola hai — payment karke UPI / cheque ki photo yahin group mein bhej dijiye.`);
  if (k.has('order_coming')) lines.push('Order ki list (part number aur quantity) yahin group mein bhej dijiye — stock aur rate turant check karke bata denge.');
  else if (k.has('order_given')) lines.push('Aapka order note ho gaya hai — punch hote hi yahin bata denge.');
  else if (k.has('no_order') || lines.length === 1) lines.push('Jab bhi kisi part ki zarurat ho, part number ya photo yahin bhej dijiye — stock aur rate turant bata denge.');
  return lines.join('\n\n');
}

// The customer's WhatsApp group: by account id, else by their number's account.
async function groupOf(ev, deps = {}) {
  const gc = deps.groupCustomer || require('./groupCustomer');
  let id = ev.buyerId;
  if (!id && ev.mobile) {
    const c = await (deps.customers || require('./customers')).resolve('91' + ev.mobile).catch(() => null);
    id = c && c.found ? Number(c.buyerId) || null : null;
  }
  return { buyerId: id, chatId: id ? gc.groupFor(id) : null };
}

// After the answer to the portal. -> { sent, why, text? }
async function onEvent(bot, ev, deps = {}) {
  const now = deps.now || Date.now();
  if (ev.event === 'check_in') {
    visits.set(ev.key, { at: new Date(now).toISOString(), buyerId: ev.buyerId, mobile: ev.mobile, customer: ev.customer, agent: ev.agent, checkInAt: ev.checkInAt });
    store.log('visit', `check-in: ${ev.agent || 'an agent'} at ${ev.customer || ev.buyerId || ev.mobile} — kept, nothing sent`);
    return { sent: false, why: 'check-in: kept only' };
  }
  const say = (why, extra = {}) => {
    done.set(ev.key, { at: new Date(now).toISOString(), sent: false, why, ...extra });
    store.log('visit', `check-out: ${ev.agent || 'an agent'} at ${ev.customer || ev.buyerId || ev.mobile} ("${String(ev.words || '').replace(/\n/g, ' | ').slice(0, 120)}") — ${why}`);
    return { sent: false, why, ...extra };
  };
  if (already(ev)) return { sent: false, why: 'this visit was done before' };
  if (mode() === 'off') return say('VISIT_MESSAGES=off, nothing sent');
  if (ev.autoClosed) return say('closed by itself, nobody wrote what happened — nothing sent');
  if (!ev.words) return say('no visit notes — nothing sent');
  if (now - ev.checkOutAt > maxAgeMs()) return say('the check-out is too old — nothing sent');
  const [from, to] = hours();
  const h = istHour(now);
  if (h < from || h >= to) return say(`outside ${from}:00-${to}:00 India time — nothing sent`);
  const { buyerId, chatId } = await groupOf(ev, deps);
  if (!chatId) return say(buyerId ? `account ${buyerId} has no WhatsApp group — nothing sent` : 'no account for this customer — nothing sent');
  const read = await readWords(ev.words, deps);
  const text = messageFor(read);
  if (!text) return say(read ? `read as ${read.kinds.join(', ')} — nothing for the customer` : 'the notes could not be read — nothing sent', { kinds: read && read.kinds });
  if (mode() === 'dry') return say(`DRY — would send to ${chatId}: ${text.replace(/\n+/g, ' ').slice(0, 160)}`, { kinds: read.kinds, text });
  // Taken first: a second call for the same visit while this one is sending sends nothing.
  done.set(ev.key, { at: new Date(now).toISOString(), sent: true, kinds: read.kinds, chatId });
  const transport = bot && bot.transport;
  if (!transport || !transport.sendToChat) return say('the bot is not ready — nothing sent');
  const id = await transport.sendToChat(chatId, text).catch((e) => (store.log('visit', `${chatId}: not sent — ` + String((e && e.message) || e).slice(0, 100)), null));
  if (!id) {
    done.delete(ev.key);
    return { sent: false, why: 'WhatsApp did not take it' };
  }
  if (bot.recordOutgoing) bot.recordOutgoing(chatId, id, text);
  store.log('visit', `${chatId} ${ev.customer || buyerId}: visit message sent (${read.kinds.join(', ')}) after ${ev.agent || 'an agent'}'s check-out`);
  return { sent: true, chatId, kinds: read.kinds, text };
}

module.exports = { check, already, onEvent, messageFor, readWords, wordsOf, _done: done, _visits: visits };
