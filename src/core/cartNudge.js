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
//
// AS A SALESPERSON FOLLOWS UP (founder, 7 Dec, "Fix 1–4", all-groups review): the 5-minute, 30-minute and 3-hour
// reminders, started again by every message, read as spam — SAI CAR DECOR, NAGPAL, RAHUL CAR SHINGAR heard
// "⏰ Aapke order mein ye item rok rakha hai" at 11:21, 11:52, 12:18 and 14:47; Technic heard it after "Rate galat
// hai". Now one reminder after 2 hours and one more 8 hours on (CART_NUDGE_STEPS_MIN, minutes; "5,30,180,720" is the
// 4 Nov schedule), for 3 days at most (CART_NUDGE_MAX_DAYS); and NONE while the customer's last message has had no
// answer from us — a question, a rate dispute, a word to our people: nobody nudges a customer they owe a reply.
const store = require('../store');
const config = require('../config');
const chatState = require('./chatState');

const MIN = 60 * 1000;
const steps = () => {
  const raw = String(process.env.CART_NUDGE_STEPS_MIN || '')
    .split(',')
    .map((x) => Number(x.trim()))
    .filter((n) => n > 0);
  return (raw.length ? raw : [120, 480]).map((n) => n * MIN);
};
const REPEAT = 720 * MIN;
const MAX_DAYS = () => Math.max(1, Number(process.env.CART_NUDGE_MAX_DAYS) || 3);
const FROM_HOUR = 9;
const TO_HOUR = 21;
const slot = chatState.slot('cartNudge', { maxAgeMs: 30 * 24 * 60 * MIN }); // chatId -> { orderId, kind, from, step, firstAt }
let timer = null;

const on = () => String(process.env.CART_NUDGES || 'true').toLowerCase() !== 'false';
const isGroup = (chatId) => /@whapi/.test(String(chatId || ''));

function arm(chatId, orderId, kind = 'cart', now = Date.now()) {
  if (!on() || !isGroup(chatId) || !orderId) return;
  const was = slot.get(chatId);
  // Armed as the bot shows the cart: we spoke last.
  slot.set(chatId, { orderId, kind, from: now, step: 0, firstAt: was && was.orderId === orderId ? was.firstAt : now, outAt: now });
}
const drop = (chatId) => slot.delete(chatId);
const get = (chatId) => slot.get(chatId) || null;

// Someone wrote in the group. A no ends it; anything else starts the count again. `customer`: the customer's side
// wrote (not our staff) — their message now waits for our answer.
function touch(chatId, text, now = Date.now(), { customer = false } = {}) {
  const row = slot.get(chatId);
  if (!row) return;
  if (require('./advanceOrders').readReply(text) === 'no') return void slot.delete(chatId);
  slot.set(chatId, { ...row, from: now, step: 0, ...(customer ? { inAt: now } : {}) });
}

// The bot posted in the group (wa/cloudTransport): whatever the customer said last has had an answer.
function spoke(chatId, now = Date.now()) {
  const row = slot.get(chatId);
  if (row) slot.set(chatId, { ...row, outAt: now });
}

// The customer wrote after our last message, and we have not answered it.
const owed = (row) => Boolean(row && row.inAt && !(Number(row.outAt) >= Number(row.inAt)));

function dueAfter(step) {
  const STEPS = steps();
  return step < STEPS.length ? STEPS[step] : STEPS[STEPS.length - 1] + REPEAT * (step - STEPS.length + 1);
}

// India's date, "2026-11-07".
const dayOf = (ms) => new Date(Number(ms) + 5.5 * 60 * MIN).toISOString().slice(0, 10);

function hourIn(now) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: config.tz, hour: '2-digit', hour12: false }).format(new Date(now))) % 24;
}

function textOf(order, kind, t) {
  // Card rows, newest first (founder, 19 Nov).
  const { heldRows } = require('./partCard');
  const list = [...(order.lines || [])].reverse().filter((l) => l.source !== 'unavailable' && Math.floor(Number(l.available) || 0) > 0);
  const rows = list.length ? [heldRows(list, t, (l) => Math.min(Math.max(1, Number(l.qty) || 1), Math.floor(Number(l.available))))] : [];
  if (kind === 'draft') {
    return [t('⏰ *Your Draft SO is waiting for your reply:*', '⏰ *Aapka Draft SO aapke jawab ka wait kar raha hai:*'), ...rows, t('Is it right? I punch the order on your yes. (yes / no)', 'Sahi hai? Aapke haan par order punch kar dunga. (haan / nahi)')].join('\n\n');
  }
  return [t('⏰ *These items are held in your order:*', '⏰ *Aapke order mein ye item rok rakha hai:*'), ...rows, t('Shall I punch the order? (yes / no)', 'Order punch kar dun? (haan / nahi)')].join('\n\n');
}

// EVERY REMINDER IS CHECKED AGAIN FIRST (founder, 12 Nov: "when bot send nudge msg always check mrp stock and show
// this customer if stock going sold highlight customer that this part now has only this much stock left according to
// customer qty ask"). The cart's lines are asked of the portal again, for this customer, just before the reminder:
// MRP and rate as they are now, and stock against what they asked for (their number, never how many we hold — 2 Nov).
// -> [{ line, was: { available, mrp }, checked }] | null when the portal did not answer (the saved figures go, as before).
async function freshen(order) {
  const lines = (order.lines || []).filter((l) => l && l.source !== 'unknown' && l.source !== 'unidentified');
  if (!lines.length) return null;
  const who = (order.customer && typeof order.customer === 'object' && order.customer.buyerId ? order.customer : null) || order.portalCustomer || null;
  let fresh;
  try {
    fresh = await require('./availability').resolve(
      lines.map((l) => ({ item: l.partNo || l.requested || l.item, qty: l.qty })),
      who,
    );
  } catch (_) {
    return null;
  }
  const out = lines.map((l, i) => {
    const was = { available: Math.max(0, Math.floor(Number(l.available) || 0)), mrp: Number(l.mrp) > 0 ? Number(l.mrp) : null };
    const f = fresh && fresh[i];
    if (!f || f.source === 'unknown') return { line: l, was, checked: false };
    const keep = { qty: l.qty, requested: l.requested || l.item, ref: l.ref || null };
    if (l.key) keep.key = l.key;
    if (l.discountCap != null) keep.discountCap = l.discountCap;
    Object.assign(l, f, keep);
    l.partial = Number(l.available) > 0 && Number(l.available) < Number(l.qty);
    return { line: l, was, checked: true };
  });
  if (!out.some((x) => x.checked)) return null;
  order.quotedAt = new Date().toISOString();
  store.save();
  return out;
}

// The reminder from what was just checked: each part as a card, a blank line between (founder, 11 Nov).
// -> { text, sellable } — sellable: how many parts are still in stock.
function freshText(rows, kind, t) {
  const partCard = require('./partCard');
  const rupees = (n) => '₹' + Math.round(Number(n)).toLocaleString('en-IN');
  const cards = [];
  let sellable = 0;
  for (const { line: l, was, checked } of rows) {
    const qty = Math.max(1, Math.floor(Number(l.qty) || 1));
    const have = Math.max(0, Math.floor(Number(l.available) || 0));
    const name = partCard.nameOf(l);
    const mrp = Number(l.mrp) > 0 ? Number(l.mrp) : null;
    const rate = l.pricedForCustomer && Number(l.rate) > 0 ? Number(l.rate) : null;
    const pc = qty > 1 ? '/pc' : '';
    // A PART IN STOCK IN FULL (founder, 12 Nov: "in available part mrp, discount, also show as brand name and in last
    // msg card of that part show final rate"): brand, MRP, discount, stock, and the final rate last.
    const pct = rate && mrp && rate < mrp ? (Number(l.discountPercent) > 0 ? Number(l.discountPercent) : Math.round((1 - rate / mrp) * 10000) / 100) : 0;
    const mrpNote = checked && was.mrp && mrp && Math.round(was.mrp) !== Math.round(mrp) ? t(` (MRP was ${rupees(was.mrp)})`, ` (MRP pehle ${rupees(was.mrp)} tha)`) : '';
    const price = mrp ? `MRP: ${rupees(mrp)}${pc}${mrpNote}` : null;
    const discount = mrp ? t(`Discount: ${pct > 0 ? pct + '%' : 'none'}`, `Discount: ${pct > 0 ? pct + '%' : 'nahi'}`) : null;
    const final = rate || mrp ? `*${t('Final rate', 'Final rate')}: ${rupees(rate || mrp)}${pc}*` : null;
    let stock;
    if (have <= 0) stock = t('❌ Not in stock any more', '❌ Ab stock mein nahi hai');
    else if (have < qty) stock = t(`⚠️ *Only ${have} left* — you asked for ${qty}`, `⚠️ *Sirf ${have} bache hain* — aapne ${qty} maange the`);
    else {
      stock = t(`✅ ${qty} pcs available`, `✅ ${qty} pcs available hain`);
      // Going fast: fewer than before, and not twice what they need. No count: only that it is going.
      if (checked && have < was.available && have < 2 * qty) stock += t(' · ⏳ stock is going fast — confirm soon', ' · ⏳ stock tezi se ja raha hai — jaldi confirm kar dijiye');
    }
    if (have > 0) sellable++;
    const head = `• *${l.partNo || l.item}*${qty > 1 ? ' × ' + qty : ''}${name ? ' — ' + name : ''}`;
    if (have <= 0) {
      cards.push([head, '   ' + stock].join('\n'));
      continue;
    }
    cards.push([head, l.brand ? '   ' + t('Brand', 'Brand') + ': ' + l.brand : null, price ? '   ' + price : null, discount ? '   ' + discount : null, '   ' + stock, final ? '   ' + final : null].filter(Boolean).join('\n'));
  }
  const body = cards.join('\n\n');
  if (!sellable) {
    return { sellable, text: [t('❌ *The items held in your order are no longer in stock:*', '❌ *Aapke order mein rakhe ye item ab stock mein nahi hain:*'), '', body, '', t('Tell me if you want anything else.', 'Kuch aur chahiye to bataiye.')].join('\n') };
  }
  const head = kind === 'draft' ? t('⏰ *Your Draft SO is waiting for your reply:*', '⏰ *Aapka Draft SO aapke jawab ka wait kar raha hai:*') : t('⏰ *These items are held in your order:*', '⏰ *Aapke order mein ye item rok rakha hai:*');
  const foot = kind === 'draft' ? t('Is it right? I punch the order on your yes. (yes / no)', 'Sahi hai? Aapke haan par order punch kar dunga. (haan / nahi)') : t('Shall I punch the order? (yes / no)', 'Order punch kar dun? (haan / nahi)');
  return { sellable, text: [head, '', body, '', foot].join('\n') };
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
    if (owed(row)) continue;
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
    if (row.step >= steps().length && row.lastAt && now - row.lastAt < REPEAT) continue;
    const hour = hourIn(now);
    if (hour < FROM_HOUR || hour >= TO_HOUR) continue;
    slot.set(chatId, { ...row, step: row.step + 1, lastAt: now });
    // A cart we are still asking about must not run out behind the question (core/orders).
    order.firstCreatedAt = order.firstCreatedAt || order.createdAt;
    order.createdAt = new Date(now).toISOString();
    order.quotedAt = new Date(now).toISOString();
    store.save();
    try {
      const t = require('./lang').for(chatId);
      const rows = await freshen(order).catch(() => null);
      const made = rows ? freshText(rows, row.kind, t) : null;
      const text = made ? made.text : textOf(order, row.kind, t);
      const id = await bot.transport.sendToChat(chatId, text);
      if (bot.recordOutgoing) bot.recordOutgoing(chatId, id, text);
      // Nothing of it left in stock: said once, and the reminders stop (the cart stays until they say).
      if (made && !made.sellable) {
        slot.delete(chatId);
        store.log('cart-nudge', `${order.id}: nothing held is in stock any more — told, no more reminders`);
      } else store.log('cart-nudge', `${order.id}: nudge ${row.step + 1} in ${chatId}${rows ? ' (MRP and stock checked again)' : ' (portal did not answer: the figures from before)'}`);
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

module.exports = {
  arm,
  drop,
  touch,
  spoke,
  owed,
  get,
  tick,
  start,
  textOf,
  freshText,
  freshen,
  dueAfter,
  dayOf,
  get STEPS() {
    return steps();
  },
  _slot: slot,
  MAX_DAYS,
};
