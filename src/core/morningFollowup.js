'use strict';
// A CUSTOMER GROUP'S MORNING (founder, 7 Nov: "in morning bot know 7 day data of customer ask for part which is
// available and not avialable part and send msg in group of customer in morning 9 am by sending part he ask for which
// is not available at that time but it now in stock saying with small greet according to how customer greet in group"
// and "suppose customer ask for part which is avialble and taking followup as bot doing right now for 24 hour and in
// last in after morning greet saying kal aapne ye part ka enquiry kiya tha ek baar bta do kya ye chaiye?").
//
// At nine, for each customer group, at most:
//   1. the greeting the group's customers use ("Jai Mata Di 🙏", "Namaste ji 🙏"; none found: "Good morning ji 🙏"),
//      with the parts they asked about in the last 7 days that were short or not in stock then and are in now
//      (core/restockWatch, which the 11:00 and 17:00 runs no longer send to groups);
//   2. the last ask on a cart from an earlier day that the day's nudges did not settle (core/cartNudge stops on it at
//      the day's end): "Kal aapne *X* ka enquiry kiya tha. Ek baar bata dijiye, kya ye chahiye? (haan / nahi)". The
//      cart stays open (only "hi", cancel or the order closes it); it is not nudged again.
// The greeting goes once, on the first of the two. Not in a group taken over by our person.
const config = require('../config');
const store = require('../store');

const DAY = 24 * 60 * 60 * 1000;
const LOOK_BACK_DAYS = 7;

// How the group's customers say hello, at the start of a message. Their words, tidied; "Hi" / "Hello" at nine is
// "Good morning ji".
const GREETS = [
  [/^(?:hi+|hii+|hey+|hello+|helo|hlo|good\s*morning|gd\s*mrng|gm)\b/i, () => 'Good morning ji'],
  [/^(?:namaste|namastey|namaskar|namaskaar|namashkar)\b/i, () => 'Namaste ji'],
  [/^ram\s*ram\b/i, () => 'Ram Ram ji'],
  [/^(?:jai\s*(?:shree|shri|sree|siya)\s*ram)\b/i, (m) => cap(m)],
  [/^(?:jai\s*(?:shree|shri)\s*krishna|radhe\s*radhe|jai\s*mata\s*di|jai\s*jinendra|sat\s*sri\s*akal|jai\s*bhole|har\s*har\s*mahadev)\b/i, (m) => cap(m)],
  [/^(?:shubh\s*prabhat)\b/i, () => 'Shubh prabhat ji'],
  [/^(?:salaam|salam|assalam[ou]?\s*alaikum)\b/i, (m) => cap(m)],
];
const cap = (s) => String(s).trim().replace(/\s+/g, ' ').split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');

function staffNumber(phone, name) {
  if (/car\s*tre?a?nds?/i.test(String(name || ''))) return true; // our own numbers, by their names
  const p = store.normPhone(phone || '');
  if (!p) return false;
  if (Object.keys((config.creation && config.creation.team) || {}).some((x) => store.normPhone(x) === p)) return true;
  try {
    if (require('./salesOrder').isSalesPerson(p)) return true;
  } catch (_) {
    /* not staff, then */
  }
  try {
    if (require('./admin').isAdmin(p)) return true;
  } catch (_) {
    /* not an admin, then */
  }
  return [config.escalationNumber, ...(config.adminNumbers || [])].filter(Boolean).some((x) => store.normPhone(x) === p);
}

// -> "Jai Mata Di 🙏". The latest greeting a customer (not our people) wrote in the group.
function greetingOf(chatId, rows = null) {
  let list = rows;
  if (!list) {
    try {
      list = require('./chatLog').messages(chatId, { limit: 2000 });
    } catch (_) {
      list = [];
    }
  }
  for (let i = list.length - 1; i >= 0; i--) {
    const r = list[i];
    if (!r || r.dir !== 'in' || staffNumber(r.phone, r.sender)) continue;
    const text = String(r.text || '').trim();
    for (const [re, say] of GREETS) {
      const m = text.match(re);
      if (m) return `${say(m[0])} 🙏`;
    }
  }
  return 'Good morning ji 🙏';
}

const isGroup = (chatId) => require('./restockWatch').isGroup(chatId);
const dayOf = (ms) => new Date(Number(ms) + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
const when = (ms) => new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: config.tz });

// The last ask on an earlier day's cart.
function cartAsk(order, kind, lead, since, now, t) {
  const { shortLine } = require('./partCard');
  const rows = (order.lines || [])
    .filter((l) => l.source !== 'unavailable' && Number(l.available) > 0)
    .map((l) => shortLine(l, t, Math.min(Math.max(1, Number(l.qty) || 1), Math.floor(Number(l.available)))));
  const yesterday = dayOf(since) === dayOf(now - DAY);
  const day = yesterday ? t('Yesterday', 'Kal') : t(`On ${when(since)}`, `${when(since)} ko`);
  const head =
    kind === 'draft'
      ? t(`${day} we sent you this Draft SO:`, `${day} aapko ye Draft SO bheja tha:`)
      : t(`${day} you asked about ${rows.length === 1 ? 'this part' : 'these parts'}:`, `${day} aapne ${rows.length === 1 ? 'is part' : 'in parts'} ka enquiry kiya tha:`);
  const ask = kind === 'draft' ? t('Is it right? I punch the order on your yes. (yes / no)', 'Sahi hai? Aapke haan par order punch kar dunga. (haan / nahi)') : t('Just tell me once, do you need it? (yes / no)', 'Ek baar bata dijiye, kya ye chahiye? (haan / nahi)');
  return [...(lead ? [lead, ''] : []), head, ...rows, '', ask].join('\n');
}

async function send(bot, chatId, text) {
  const id = await bot.transport.sendToChat(chatId, text);
  if (bot.recordOutgoing) bot.recordOutgoing(chatId, id, text);
}

async function run(bot, { now = Date.now(), dryRun = false, resolve = null, rows = null } = {}) {
  const takeover = require('./takeover');
  const greeted = new Set();
  const lead = (chatId) => {
    greeted.add(chatId);
    return greetingOf(chatId, rows && rows(chatId));
  };
  const out = { restock: [], carts: [] };

  // 1. Back in stock, the last 7 days, with the greeting.
  try {
    const r = await require('./restockWatch').run(bot, {
      now,
      dryRun,
      resolve,
      // Groups too hear of a part asked about in the last 20 days (founder, 4 Dec: "next 15–20 days ke andar").
      days: require('./restockWatch').LOOK_BACK_DAYS,
      only: (q) => isGroup(q.chatId) && !takeover.active(q.chatId),
      lead,
    });
    out.restock = r.told || [];
  } catch (e) {
    store.log('morning', 'back in stock not checked: ' + String((e && e.message) || e).slice(0, 100));
  }

  // 2. An earlier day's cart: the last ask.
  const nudge = require('./cartNudge');
  const lang = require('./lang');
  for (const [chatId, row] of nudge._slot.entries()) {
    if (!isGroup(chatId) || !row || dayOf(row.from) >= dayOf(now) || now - row.firstAt > nudge.MAX_DAYS() * DAY) continue;
    if (takeover.active(chatId)) continue;
    const order = store.orders().find((o) => o.id === row.orderId);
    const stocked = order && order.status === 'draft' && (order.lines || []).some((l) => l.source !== 'unavailable' && Number(l.available) > 0);
    if (!stocked) {
      if (!dryRun) nudge.drop(chatId);
      continue;
    }
    const t = lang.for(chatId);
    // Already ordered since: out of the cart, as at any nudge (core/repeatOrder).
    if (!dryRun) {
      const gone = await require('./repeatOrder').dropRepeats(order, chatId, t, now).catch(() => null);
      if (gone) {
        await send(bot, chatId, gone.text).catch(() => null);
        if (gone.empty) {
          order.status = 'cancelled';
          order.cancelledWhy = 'every part already in a recent order';
          store.save();
          require('./cartDraft').clear(chatId);
          nudge.drop(chatId);
          store.log('morning', `${order.id}: every part already ordered — cart closed`);
          continue;
        }
      }
    }
    const text = cartAsk(order, row.kind, greeted.has(chatId) ? null : lead(chatId), row.from, now, t);
    if (dryRun) {
      out.carts.push({ chatId, order: order.id, text });
      continue;
    }
    // A cart we are still asking about must not run out behind the question (core/orders).
    order.firstCreatedAt = order.firstCreatedAt || order.createdAt;
    order.createdAt = new Date(now).toISOString();
    order.quotedAt = new Date(now).toISOString();
    store.save();
    try {
      await send(bot, chatId, text);
      out.carts.push({ chatId, order: order.id });
      store.log('morning', `${order.id}: the last ask, after the morning greeting, in ${chatId}`);
    } catch (e) {
      store.log('morning', `${order.id}: not sent: ${String((e && e.message) || e).slice(0, 100)}`);
    }
    // The last one: the cart stays, the nudges end.
    nudge.drop(chatId);
  }
  store.log('morning', `${dryRun ? 'DRY RUN: ' : ''}${out.restock.length} group(s) told of parts in stock, ${out.carts.length} cart(s) asked`);
  return out;
}

module.exports = { run, greetingOf, cartAsk, GREETS };
