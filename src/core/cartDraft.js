'use strict';
// THE DRAFT SO BEFORE THE PUNCH (founder, 17 Oct: "after the confirmation of
// part in the cart you will send a draft so and let the agent or customer
// confirm the draft so then if agent say yes then you will confirm and punch
// the order or if the agent or customer says no then you will again ask what
// to change in the cart ... and if the agents says no you will also ask for to
// cancle the cart"; he chose the bot's own draft, nothing on the portal until
// "haan").
//
//   place_order            -> this draft PDF, made from the cart; "Sahi hai?"
//   "haan"                 -> punched AND confirmed in one step
//   first "nahi"           -> "kya badalna hai?"; the cart is changed, and the
//                             next place_order sends a new draft
//   a later "nahi"         -> "aur kuch badalna hai, ya cancel?"
//   "cancel"               -> the cart is cancelled; nothing was ever punched
//
// What the draft showed is remembered by a fingerprint of the cart, so "haan"
// punches exactly the cart that was seen; a cart changed since gets a new
// draft first.
const store = require('../store');
const chatState = require('./chatState');

const slot = chatState.slot('cartDraft', { maxAgeMs: 24 * 60 * 60 * 1000 }); // chatId -> { orderId, hash, round, at }

const inStock = (l) => Math.min(Number(l.qty) || 0, Number(l.available) || 0);

// The cart as it would be punched: what is in stock, at the cart's rates.
function linesOf(order) {
  const real = (order.lines || []).filter((l) => l.source !== 'unidentified' && l.source !== 'unknown');
  return {
    lines: real
      .filter((l) => inStock(l) > 0)
      .map((l) => ({
        partNo: l.partNo || l.item,
        name: l.partName || l.name || l.item || '',
        qty: inStock(l),
        mrp: Number(l.mrp) || null,
        discountPercent: Number(l.discountPercent) || 0,
        rate: Number(l.rate) || Number(l.price) || Number(l.mrp) || 0,
        taxPercent: Number(l.taxPercent) || null,
      })),
    notInStock: real.filter((l) => inStock(l) < (Number(l.qty) || 0)).map((l) => ({ partNo: l.partNo || l.item, qty: (Number(l.qty) || 0) - inStock(l) })),
  };
}

function hashOf(order) {
  return (order.lines || [])
    .map((l) => [l.partNo || l.item, Number(l.qty) || 0, inStock(l), Number(l.rate) || 0].join(':'))
    .sort()
    .join('|');
}

const get = (chatId) => slot.get(chatId) || null;
const clear = (chatId) => slot.delete(chatId);

// Was this exact cart shown as a draft in this chat?
function seen(chatId, order) {
  return Boolean(module.exports._testSkip) || shown(chatId, order); // scripts/smoke: the older checks punch on the first yes
}

// The draft really went out for this exact cart.
function shown(chatId, order) {
  const s = get(chatId);
  return Boolean(s && s.orderId === order.id && s.hash === hashOf(order));
}

// The draft PDF to this chat. -> { sent, total, lines } (sent false when the
// transport cannot send files; the caller still asks "Sahi hai?").
async function send(bot, chatId, order, { customer, by } = {}) {
  const { lines, notInStock } = linesOf(order);
  const was = get(chatId);
  const round = was && was.orderId === order.id ? was.round || 0 : 0;
  const again = Boolean(was && was.orderId === order.id && was.hash !== hashOf(order));
  slot.set(chatId, { orderId: order.id, hash: hashOf(order), round, at: Date.now(), again });
  let sent = false;
  try {
    const pc = order.portalCustomer || {};
    const raw = pc.raw || {};
    const buf = await require('./pdf').draftSoPdf({
      customer: { name: (customer && customer.name) || pc.name, phone: pc.phone || raw.mobile || raw.phone, gst: pc.gstNo || raw.gst_no, address: raw.address },
      by,
      lines,
      notInStock,
    });
    const tr = bot && bot.transport;
    if (tr && typeof tr.sendDocument === 'function') {
      const who = String((customer && customer.name) || pc.name || '').replace(/[\\/:*?"<>|]+/g, ' ').trim();
      const title = `Draft SO - ${who}${again ? ' (naya)' : ''}`;
      await tr.sendDocument(chatId, buf, title + '.pdf', 'application/pdf', title);
      sent = true;
    }
  } catch (e) {
    store.log('so', `${order.id}: draft SO PDF not sent: ${String((e && e.message) || e).slice(0, 120)}`);
  }
  store.log('so', `${order.id}: bot draft SO sent to ${chatId}${again ? ' (cart changed)' : ''} — nothing punched yet`);
  return { sent, again, lines, total: lines.reduce((s, l) => s + l.rate * l.qty, 0) };
}

// "nahi": the first asks what to change, a later one offers cancel.
function no(chatId) {
  const s = get(chatId);
  if (!s) return null;
  s.round = (s.round || 0) + 1;
  slot.set(chatId, s);
  return s.round;
}

// AFTER "HAAN": the punched SO is confirmed at once (allocation starts) and
// the confirmed SO PDF follows the reply. -> { confirmed, formSays }. One that
// will not confirm stays open for "haan" (core/soReview); a customer is told
// it is placed and the admins hear of the confirm.
async function afterPunch(bot, chatId, order, orderNumber, { who = '', customer = false, phone = null } = {}) {
  const soReview = require('./soReview');
  const portal = require('../integrations/dealerPortal');
  const ids = String(orderNumber || '').split(/[,\s]+/).filter(Boolean);
  const done = [];
  for (const id of ids) {
    try {
      await portal.confirmSO(id, order);
      done.push(id);
    } catch (e) {
      store.log('so', `${chatId}: Confirm SO ${id} FAILED after the punch: ` + String((e && e.message) || e).slice(0, 120));
    }
  }
  clear(chatId);
  const so = ids.join(', ');
  if (ids.length && done.length === ids.length) {
    if (bot && bot.afterReply) {
      const t = require('./lang').for(chatId);
      bot.afterReply(chatId, () => soReview._sendPdfs(bot, chatId, { orderIds: done, customerName: who }, t, 'confirmed').catch(() => 0));
    }
    return { confirmed: true, formSays: customer ? `✅ Aapka order punch aur confirm ho gaya — SO ${so}. Allocation shuru, dispatch jaldi.` : `✅ Order punch aur confirm ho gaya — SO ${so}, ${who}. Allocation shuru.` };
  }
  soReview.open(chatId, { sentAt: Date.now(), orderIds: ids, phone, customerName: who, lines: order.lines || [], portalCustomer: order.portalCustomer || null, fromAgent: !customer });
  if (customer) {
    const note = `⚠️ SO ${so} (${who || 'customer'}) is punched but not confirmed — please confirm it on the portal.`;
    for (const a of require('../config').adminNumbers || []) if (bot && bot.transport) await bot.transport.sendText(a, note).catch(() => null);
    return { confirmed: false, formSays: `✅ Aapka order punch ho gaya — SO ${so}.` };
  }
  return { confirmed: false, formSays: `Order punch ho gaya — SO ${so}, ${who}, par confirm nahi ho paaya. "haan" likhiye to dobara confirm kar dunga.` };
}

const TEXT = {
  draft: (again) =>
    again
      ? '📝 Naya draft SO — abhi punch nahi hua. Sahi hai? (haan / nahi)'
      : '📝 Draft SO bhej diya — abhi order punch nahi hua.\nCheck kar lijiye. Sahi hai? (haan / nahi)',
  whatToChange: 'Theek hai — kya badalna hai?\n(jaise: "2 hata do", "16 inch 20 pcs", ya naya part number)',
  changeOrCancel: 'Aur kuch badalna hai, ya poora cart cancel kar dun?\n(badlo / cancel)',
  cancelled: '❌ Cart cancel kar diya — koi order punch nahi hua. Naya order ho to customer ka naam bhejiye.',
  cancelledCustomer: '❌ Cart cancel kar diya — koi order punch nahi hua. Kuch aur chahiye to part number bhejiye.',
};

module.exports = { send, seen, shown, get, clear, no, afterPunch, hashOf, linesOf, TEXT };
