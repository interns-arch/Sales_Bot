'use strict';
// A CART IN A GROUP WAITS FOR A YES OR A NO (founder, 4 Nov: "in last customer not share any part and
// also not confirm to punch order then bot nudge in 5 min still no reply after 30 min still no reply
// after 3 hour still no reply 12 hour until customer confirm order or reject order").
//
// Counted from the last thing anyone wrote in the group: a customer or our staff still talking is not
// silence. It ends on a yes that punches, a no, a cancel, or the cart going. Not at night: what falls
// due then goes at nine. A taken-over group is left alone, and resumes when handed back. After 12 hours
// it goes on every 12 hours, up to CART_NUDGE_MAX_DAYS, because a group must not hear this for ever.
// Kept in chatState: a deploy does not lose the count.
const store = require('../store');
const config = require('../config');
const chatState = require('./chatState');

const MIN = 60 * 1000;
const STEPS = [5 * MIN, 30 * MIN, 180 * MIN, 720 * MIN];
const REPEAT = 720 * MIN;
const MAX_DAYS = () => Math.max(1, Number(process.env.CART_NUDGE_MAX_DAYS) || 7);
const FROM_HOUR = 9;
const TO_HOUR = 21;
const slot = chatState.slot('cartNudge', { maxAgeMs: 30 * 24 * 60 * MIN }); // chatId -> { orderId, kind, from, step, firstAt }
let timer = null;

const on = () => String(process.env.CART_NUDGES || 'true').toLowerCase() !== 'false';
const isGroup = (chatId) => /@whapi/.test(String(chatId || ''));

function arm(chatId, orderId, kind = 'cart', now = Date.now()) {
  if (!on() || !isGroup(chatId) || !orderId) return;
  const was = slot.get(chatId);
  slot.set(chatId, { orderId, kind, from: now, step: 0, firstAt: was && was.orderId === orderId ? was.firstAt : now });
}
const drop = (chatId) => slot.delete(chatId);
const get = (chatId) => slot.get(chatId) || null;

// Someone wrote in the group. A no ends it; anything else starts the count again.
function touch(chatId, text, now = Date.now()) {
  const row = slot.get(chatId);
  if (!row) return;
  if (require('./advanceOrders').readReply(text) === 'no') return void slot.delete(chatId);
  slot.set(chatId, { ...row, from: now, step: 0 });
}

function dueAfter(step) {
  return step < STEPS.length ? STEPS[step] : STEPS[STEPS.length - 1] + REPEAT * (step - STEPS.length + 1);
}

// India's date, "2026-11-07".
const dayOf = (ms) => new Date(Number(ms) + 5.5 * 60 * MIN).toISOString().slice(0, 10);

function hourIn(now) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: config.tz, hour: '2-digit', hour12: false }).format(new Date(now))) % 24;
}

function textOf(order, kind, t) {
  const { shortLine } = require('./partCard');
  const rows = (order.lines || [])
    .filter((l) => l.source !== 'unavailable' && Number(l.available) > 0)
    .map((l) => shortLine(l, t, Math.min(Math.max(1, Number(l.qty) || 1), Math.floor(Number(l.available)))));
  if (kind === 'draft') {
    return [t('⏰ *Your Draft SO is waiting for your reply:*', '⏰ *Aapka Draft SO aapke jawab ka wait kar raha hai:*'), ...rows, t('Is it right? I punch the order on your yes. (yes / no)', 'Sahi hai? Aapke haan par order punch kar dunga. (haan / nahi)')].join('\n');
  }
  return [t('⏰ *These items are held in your order:*', '⏰ *Aapke order mein ye item rok rakha hai:*'), ...rows, t('Shall I punch the order? (yes / no)', 'Order punch kar dun? (haan / nahi)')].join('\n');
}

// One look at every waiting group. -> how many were nudged.
async function tick(bot, now = Date.now()) {
  if (!on()) return 0;
  const takeover = require('./takeover');
  let sent = 0;
  for (const [chatId, row] of slot.entries()) {
    const order = store.orders().find((o) => o.id === row.orderId);
    const stocked = order && (order.lines || []).some((l) => l.source !== 'unavailable' && Number(l.available) > 0);
    if (!order || order.status !== 'draft' || !stocked || now - row.firstAt > MAX_DAYS() * 24 * 60 * MIN) {
      slot.delete(chatId);
      continue;
    }
    if (takeover.active(chatId)) continue;
    // OUR TEAM IS ON IT (founder, 11 Nov; live, Car Shoppe: three reminders while Ronak was talking to the customer):
    // nothing while one of our people wrote here in the last hour; the reminders go on after.
    if (require('./teamActive').active(chatId, now)) continue;
    // A CART FROM AN EARLIER DAY waits for the morning (founder, 7 Nov: followed for its day, then, after the
    // morning's greeting, "kal aapne ye part ka enquiry kiya tha ek baar bta do kya ye chaiye?" — core/morningFollowup).
    if (/^\d{1,2}:\d{2}$/.test(config.morningFollowupTime) && dayOf(row.from) < dayOf(now)) continue;
    if (now - row.from < dueAfter(row.step)) continue;
    // ALREADY ORDERED SINCE (founder, 7 Nov; live, Orix: ORD-1711 nudged about 24 cans that Alam had punched as SO
    // 237996): out of the cart, they are told, and with nothing left the nudges stop (core/repeatOrder).
    const gone = await require('./repeatOrder').dropRepeats(order, chatId, require('./lang').for(chatId), now).catch(() => null);
    if (gone) {
      try {
        const id = await bot.transport.sendToChat(chatId, gone.text);
        if (bot.recordOutgoing) bot.recordOutgoing(chatId, id, gone.text);
      } catch (_) {
        /* the cart is right either way */
      }
      if (gone.empty) {
        order.status = 'cancelled';
        order.cancelledWhy = 'every part already in a recent order';
        store.save();
        require('./cartDraft').clear(chatId);
        slot.delete(chatId);
        store.log('cart-nudge', `${order.id}: every part already ordered — cart closed, no more nudges`);
        continue;
      }
    }
    // Held back overnight: the next one still waits its 12 hours.
    if (row.step >= STEPS.length && row.lastAt && now - row.lastAt < REPEAT) continue;
    const hour = hourIn(now);
    if (hour < FROM_HOUR || hour >= TO_HOUR) continue;
    slot.set(chatId, { ...row, step: row.step + 1, lastAt: now });
    // A cart we are still asking about must not run out behind the question (core/orders).
    order.firstCreatedAt = order.firstCreatedAt || order.createdAt;
    order.createdAt = new Date(now).toISOString();
    order.quotedAt = new Date(now).toISOString();
    store.save();
    try {
      const text = textOf(order, row.kind, require('./lang').for(chatId));
      const id = await bot.transport.sendToChat(chatId, text);
      if (bot.recordOutgoing) bot.recordOutgoing(chatId, id, text);
      store.log('cart-nudge', `${order.id}: nudge ${row.step + 1} in ${chatId}`);
      sent++;
    } catch (e) {
      store.log('cart-nudge', `${order.id}: nudge not sent: ${String((e && e.message) || e).slice(0, 100)}`);
    }
  }
  return sent;
}

function start(bot) {
  if (timer) return;
  timer = setInterval(() => tick(bot).catch((e) => store.log('cart-nudge', String((e && e.message) || e).slice(0, 100))), MIN);
  if (timer.unref) timer.unref();
}

module.exports = { arm, drop, touch, get, tick, start, textOf, dueAfter, dayOf, STEPS, _slot: slot, MAX_DAYS };
