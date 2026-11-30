'use strict';
// A PART THE CUSTOMER ORDERED A LITTLE WHILE AGO (founder, 3 Nov: the Dealer Portal
// warns of a double order on its own screen; "i want only for customer"). When a
// customer orders for themselves and a part in the cart is in one of their recent
// orders on the portal, whoever placed it, they are asked once before the draft SO.
// OUR STAFF TOO, TOLD WHO (founder, 3 Nov, SIYA RAM: Rajeev's 3288 and Shubham's 3289,
// six minutes apart: "bot can show ... this part for this customer order by this
// agent? can i repeat the order?"). Portal down: no question, the order goes on.
const DAYS = () => Number(process.env.REPEAT_ORDER_DAYS || 7);
const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// AN ORDER NOT ON THE PORTAL YET COUNTS TOO (founder, 3 Nov: Siya Ram's ORD-1567 sat on
// a payment; "take confirmation to who try to punch order again"), and the one held
// is not punched by itself if someone ordered that part meanwhile (since, below).
const HELD = new Set(['awaitingPayment', 'awaitingCredit', 'queued', 'lossPortal', 'lossQueued', 'lossCreditHold', 'approval']);
// WITH THE TIME, AND HOW LONG AGO (founder, 30 Nov: "if agent or customer punch order same order again after some
// time or instantly then bot warn ... with time"): "30 Nov, 1:51 pm (2 ghante pehle)".
function when(ms, now = Date.now()) {
  const tz = require('../config').tz;
  const day = new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: tz });
  const time = new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: tz }).replace(/\s+/g, ' ');
  const min = Math.max(0, Math.round((now - ms) / 60000));
  const ago = min < 1 ? 'abhi abhi' : min < 60 ? `${min} min pehle` : min < 48 * 60 ? `${Math.round(min / 60)} ghante pehle` : `${Math.round(min / 1440)} din pehle`;
  return `${day}, ${time} (${ago})`;
}

// -> [{ partNo, qty, orderId, at }], newest first, one per part of the cart.
async function find(order, now = Date.now(), customer = null) {
  const pc = (order && order.portalCustomer) || customer || {};
  if (!pc.name) return [];
  const wanted = new Set((order.lines || []).filter((l) => Math.min(Number(l.qty) || 0, Number(l.available) || 0) > 0).map((l) => norm(l.partNo || l.item)));
  if (!wanted.size) return [];
  let rows = [];
  try {
    rows = (await require('../integrations/dealerPortal').recentOrders(pc.name, { limit: 50 })) || [];
  } catch (_) {
    rows = [];
  }
  const found = new Map();
  const buyer = Number(pc.buyerId) || null;
  for (const o of require('../store').orders() || []) {
    if (!o || o.id === order.id || !HELD.has(o.status) || !buyer || Number(o.portalCustomer && o.portalCustomer.buyerId) !== buyer) continue;
    const at = Number(o.heldAt) || Date.parse(o.queuedAt || o.createdAt || 0);
    if (!(now - at < DAYS() * 24 * 60 * 60 * 1000)) continue;
    for (const l of o.lines || []) {
      const k = norm(l.partNo || l.item);
      if (wanted.has(k) && !(found.get(k) && found.get(k).at >= at)) found.set(k, { partNo: l.partNo || l.item, qty: Number(l.qty) || null, orderId: o.id, at, held: o.status });
    }
  }
  // JUST PLACED BY THE BOT (founder, 30 Nov: "or instantly"): our own placed orders count at once — the portal's list
  // may not show an order made a moment ago.
  for (const o of require('../store').orders() || []) {
    if (!o || o.id === order.id || o.status !== 'confirmed' || !o.soNumber || !buyer || Number(o.portalCustomer && o.portalCustomer.buyerId) !== buyer) continue;
    const at = Date.parse(o.confirmedAt || o.createdAt || 0);
    if (!(now - at < DAYS() * 24 * 60 * 60 * 1000)) continue;
    for (const l of o.lines || []) {
      const k = norm(l.partNo || l.item);
      if (wanted.has(k) && !(found.get(k) && found.get(k).at >= at)) found.set(k, { partNo: l.partNo || l.item, qty: Number(l.qty) || null, orderId: String(o.soNumber).split(/[,\s]+/)[0], at });
    }
  }
  for (const r of rows) {
    // The search is by name: only this very customer's.
    if (norm(r.customer_name) !== norm(pc.name) || /cancel/i.test(`${r.status} ${r.do_status}`)) continue;
    const at = Date.parse(String(r.order_date || '').replace(/(\.\d{3})\d*$/, '$1') + '+05:30'); // the portal's times are IST, with no zone
    if (!(now - at < DAYS() * 24 * 60 * 60 * 1000)) continue;
    for (const l of r.lines || []) {
      const k = norm(l.part_no);
      if (!wanted.has(k) || (found.get(k) && found.get(k).at >= at)) continue;
      found.set(k, { partNo: l.part_no, qty: Number(l.quantity) || null, orderId: r.order_id, at, userId: r.user_id || null });
    }
  }
  return [...found.values()].sort((a, b) => b.at - a.at);
}

// Who placed it, as our staff are told. The bot's own record first; a punch on the
// portal's screen by the agent's login. -> { me } | { customer } | { name } | {}
function placedBy(x, me) {
  const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);
  const store = require('../store');
  const staff = require('./staffDirectory');
  const mine = (store.orders ? store.orders() : []).find((o) => o && (o.id === x.orderId || String(o.soNumber || '').split(/[,\s]+/).includes(String(x.orderId))));
  if (mine) {
    const phone = mine.punchedBy || String(mine.chatId || '').split('@')[0];
    if (me && ten(phone) === ten(me)) return { me: true };
    if (ten(phone).length === 10) {
      const who = staff.whoIsSync('91' + ten(phone));
      if (who.staff || require('./salesAgents').everAgent(ten(phone))) return { name: who.name || '+91' + ten(phone) };
      return { customer: true };
    }
  }
  const logins = (require('../config').dealerPortal || {}).staffLogins || {};
  const login = Object.entries(logins).find(([, l]) => l && x.userId && Number(l.userId) === Number(x.userId));
  if (login) {
    if (me && ten(login[0]) === ten(me)) return { me: true };
    const who = staff.whoIsSync('91' + ten(login[0]));
    return { name: who.name || login[1].username };
  }
  return {};
}

// For our staff: the customer, each part, and who ordered it.
function agentText(list, customerName, t, me) {
  const rows = list.slice(0, 10).map((x) => {
    const by = placedBy(x, me);
    return t(
      `• *${x.partNo}*${x.qty ? ' × ' + x.qty : ''} — order ${x.orderId}, ${when(x.at)}${by.me ? ' — by you' : by.customer ? ' — by the customer' : by.name ? ' — by ' + by.name : ''}${x.held === 'awaitingPayment' ? ' (waiting for payment; goes in once paid)' : x.held ? ' (not punched yet)' : ''}`,
      `• *${x.partNo}*${x.qty ? ' × ' + x.qty : ''} — order ${x.orderId}, ${when(x.at)}${by.me ? ' — aapne lagaya' : by.customer ? ' — customer ne khud lagaya' : by.name ? ' — ' + by.name + ' ne lagaya' : ''}${x.held === 'awaitingPayment' ? ' (payment pe ruka hai; pay hote hi lagega)' : x.held ? ' (abhi punch nahi hua)' : ''}`,
    );
  });
  return t(
    `⚠️ *${customerName}* already has an order for ${list.length === 1 ? 'this part' : 'these parts'}:\n${rows.join('\n')}\n\nRepeat the order? (yes / no)`,
    `⚠️ *${customerName}* ka order pehle se hai:\n${rows.join('\n')}\n\nOrder repeat karna hai? (haan / nahi)`,
  );
}

function text(list, t) {
  const rows = list.slice(0, 10).map((x) => `• *${x.partNo}*${x.qty ? ' × ' + x.qty : ''} — ${t('order', 'order')} ${x.orderId}, ${when(x.at)}${x.held ? t(' (being processed)', ' (process mein hai)') : ''}`);
  return t(
    `⚠️ You ordered ${list.length === 1 ? 'this part' : 'these parts'} recently:\n${rows.join('\n')}\n\nDo you want to order ${list.length === 1 ? 'it' : 'them'} again? (yes / no)`,
    `⚠️ Ye ${list.length === 1 ? 'part' : 'parts'} aapne abhi haal mein order ${list.length === 1 ? 'kiya' : 'kiye'} hai:\n${rows.join('\n')}\n\nPhir se order karna hai? (haan / nahi)`,
  );
}

// The question for this cart, or null: asked already, or nothing to ask. Once per cart.
// `agent`: { phone, customer } when our staff are ordering.
async function question(order, t, agent = null) {
  const hash = require('./cartDraft').hashOf(order);
  if (order.repeatAsked === hash) return null;
  const list = await find(order, Date.now(), agent && agent.customer);
  if (!list.length) return null;
  order.repeatAsked = hash;
  require('../store').save();
  require('../store').log('orders', `${order.id}: repeat of a recent order — ${list.map((x) => x.partNo + ' in ' + x.orderId).slice(0, 5).join(', ')} — ${agent ? 'the agent' : 'the customer'} is asked`);
  if (agent) return agentText(list, (order.portalCustomer && order.portalCustomer.name) || (agent.customer && agent.customer.name) || '', t, agent.phone);
  return text(list, t);
}

// A HELD ORDER, ABOUT TO GO IN BY ITSELF: is one of its parts on a portal order made
// since it was held? Then it is asked about, never punched as a double.
async function since(order, now = Date.now()) {
  const from = Number(order.heldAt) || Date.parse(order.createdAt || 0) || 0;
  const own = String(order.soNumber || '').split(/[,\s]+/);
  return (await find(order, now)).filter((x) => !x.held && x.at > from && !own.includes(String(x.orderId)));
}

// ALREADY ORDERED: OUT OF THE CART (founder, 7 Nov: "if part is already ordered then bot don't show in cart remove
// that part in cart"; live, Orix: Alam had punched Rakesh's 3 boxes of 5W30 as SO 237996, and the bot still drafted
// ORD-1711 for the same 24 cans and kept nudging about it). A customer's cart only: a part in one of their recent
// orders is taken out and they are told where it is; with nothing left the cart is closed. Added again after they
// were told, it stays: they want it twice. Our staff are still asked (question, above). -> null, or
// { removed: [...], text, empty }
const told = require('./chatState').slot('repeatOrder.removed', { maxAgeMs: 24 * 60 * 60 * 1000 }); // chatId -> { PART: at }
async function dropRepeats(order, chatId, t, now = Date.now()) {
  if (!order || !(order.lines || []).length) return null;
  const before = (chatId && told.get(chatId)) || {};
  // On the portal only: a cart still held on a payment is not an order yet.
  const list = (await find(order, now)).filter((x) => !x.held && !before[norm(x.partNo)]);
  if (!list.length) return null;
  const gone = new Set(list.map((x) => norm(x.partNo)));
  order.lines = (order.lines || []).filter((l) => !gone.has(norm(l.partNo || l.item)));
  const empty = !order.lines.length;
  if (chatId) told.set(chatId, { ...before, ...Object.fromEntries([...gone].map((k) => [k, now])) });
  require('../store').save();
  require('../store').log('orders', `${order.id}: ${list.length} part(s) already in a recent order taken out of the cart — ${list.map((x) => x.partNo + ' in ' + x.orderId).slice(0, 5).join(', ')}${empty ? '; nothing left' : ''}`);
  const rows = list.slice(0, 10).map((x) => `• *${x.partNo}*${x.qty ? ' × ' + x.qty : ''} — ${t('order', 'order')} ${x.orderId}, ${when(x.at)}${x.held ? t(' (being processed)', ' (process mein hai)') : ''}`);
  const one = list.length === 1;
  const text = [
    t(`ℹ️ ${one ? 'This part is' : 'These parts are'} already in your order, so ${one ? 'it is' : 'they are'} out of the cart:`, `ℹ️ ${one ? 'Ye part aapke order mein pehle se hai' : 'Ye parts aapke order mein pehle se hain'}, isliye cart se hata ${one ? 'diya' : 'diye'}:`),
    ...rows,
    '',
    empty ? t('Nothing is left in the cart. If you want it again, just say so.', 'Cart mein ab kuch nahi bacha. Dobara chahiye to bata dijiye.') : t('If you want it again, just say so.', 'Dobara chahiye to bata dijiye.'),
  ].join('\n');
  return { removed: list, text, empty };
}

module.exports = { HELD, find, since, text, agentText, placedBy, question, dropRepeats };
