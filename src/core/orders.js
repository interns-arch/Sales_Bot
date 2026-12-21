'use strict';
// Sales Order lifecycle.
//   draft (held locally) -> customer modifies freely -> final "yes"
//   -> punched into the Dealer Portal via its confirm API -> done.
//
// There is no order split any more. The Dealer Portal owns everything after
// the punch: PO to the vendor, warehouse, transit, invoicing. This process
// only captures the order and reports status back to the customer.
const store = require('../store');
const availability = require('./availability');
const lang = require('./lang');
const appConfig = require('../config');
const portal = require('../integrations/dealerPortal');
const inquiries = require('./inquiries');

// A draft the customer walked away from days ago is not their current order.
// Reusing it silently mixes yesterday's items into today's photo — which is
// exactly how "Brake Pad x 5" appeared at the top of a 27-line order that
// never mentioned brake pads.
// chatId -> what we just closed, so it can be mentioned once and then forgotten
const chatState = require('./chatState');
const lastExpired = chatState.slot('orders.expiredNotice');

// Read AND clear. The customer hears about a retired cart exactly once; the
// next message is about their new order, not about old business.
function takeExpiredNotice(chatId) {
  const n = lastExpired.get(chatId);
  lastExpired.delete(chatId);
  // Survives a restart now, so a notice from yesterday is not news any more.
  if (!n || !n.items || (n.at && Date.now() - n.at > 24 * 60 * 60 * 1000)) return '';
  const t = lang.for(chatId);
  return t(
    `(Your previous order ${n.id} — ${n.items} item, ${n.hours}h old — has been closed. This is a new order. Tell me if you still want the old one.)`,
    `(Aapka pichhla order ${n.id} — ${n.items} item, ${n.hours}h purana — band kar diya hai. Ye naya order hai. Purana chahiye to bata dijiye.)`
  );
}

function findDraft(chatId) {
  const config = require('../config');
  const maxAgeMs = config.dealerPortal.quoteMaxAgeHours * 60 * 60 * 1000;
  const d = store.orders().find((o) => o.chatId === chatId && o.status === 'draft') || null;
  if (!d) return null;
  // TWO clocks, either one retires the draft:
  //   idle  — the customer stopped replying and came back much later
  //   total — the draft has simply been alive too long
  // The idle clock alone is not enough: quotedAt is bumped on every single
  // touch, so a cart poked once a day never ages out. That is exactly how a
  // 27-line order created four days earlier was still collecting today's
  // items, with a "Brake Pad x 5" nobody had mentioned since.
  const now = Date.now();
  const idleMs = now - new Date(d.quotedAt || d.createdAt).getTime();
  const totalMs = now - new Date(d.createdAt).getTime();
  const reason =
    idleMs > maxAgeMs
      ? `idle ${Math.round(idleMs / 3600000)}h`
      : totalMs > maxAgeMs
        ? `open ${Math.round(totalMs / 3600000)}h`
        : null;
  if (reason) {
    d.status = 'expired';
    store.save();
    store.log('orders', `${d.id} draft expired (${reason}) — starting fresh`);
    // Remember what was dropped so the customer can be TOLD. Closing their
    // cart silently means they look for it later, find it empty, and think we
    // lost their order — the same worry the bot exists to remove.
    // Parts they only searched, never said to order: nothing of theirs is lost.
    if (!d.fromSearch) lastExpired.set(chatId, { id: d.id, items: d.lines.length, hours: Math.round(totalMs / 3600000), at: Date.now() });
    return null;
  }
  lastExpired.delete(chatId);
  return d;
}

function getOrCreateDraft(chatId, customer) {
  let o = findDraft(chatId);
  if (!o) {
    o = {
      id: 'ORD-' + store.nextSeq('order'),
      chatId,
      customer: customer || chatId,
      lines: [], // resolved lines from availability.resolve()
      status: 'draft',
      soNumber: null,
      createdAt: new Date().toISOString(),
    };
    store.orders().push(o);
    store.save();
  }
  return o;
}

// Merge already-resolved lines into the draft. Re-asks the portal when a
// quantity changes, so availability always reflects the CURRENT quantity.
// `replace` is for PHOTO orders: re-sending the same picture means "read it
// again", not "double everything". Typed items still add up, because a
// customer listing more parts genuinely wants them added.
function addLines(order, resolvedLines, { replace = false } = {}) {
  // Anything the customer was asked about is now out of date: the ask was
  // about the old list, and a later "ok" must not punch a changed one.
  order.confirmAskedAt = null;
  for (let line of resolvedLines) {
    // A LINE IN BOXES whose box size we know is that many pieces (core/packs; founder, 7 Nov). Unknown: a box stays a box.
    if (line && line.unit === 'box') {
      const p = require('./packs').toPieces(line.qty, line.partNo || line.item);
      if (p) line = { ...line, qty: p.qty, unit: 'pcs', boxes: p.boxes, piecesPerBox: p.pcs };
    }
    // A row that came from the customer's own file identifies ITSELF (`key`),
    // so two identical rows stay two rows and ORDER 272's quantity can never
    // overwrite ORDER 179's. Only typed items merge by name, which is what a
    // customer listing more parts in chat actually means.
    // Match on the PART NUMBER the portal resolved, not only on the customer's
    // wording. The same label photographed twice can be read back as
    // "17521m52TOO" and "17521M52T00" — one character apart, the same part —
    // and the cart ended up holding both. Once the portal has named them, they
    // are the same line.
    const samePart = (a, b) =>
      a.partNo && b.partNo
        ? availability.normPart(a.partNo) === availability.normPart(b.partNo)
        : availability.sameItem(a.item, b.item);

    const existing = line.key
      ? order.lines.find((l) => l.key === line.key)
      : order.lines.find((l) => !l.key && samePart(l, line) && (l.ref || null) === (line.ref || null));
    if (existing) {
      existing.qty = replace ? line.qty : existing.qty + line.qty;
      Object.assign(existing, line, { qty: existing.qty, requested: existing.requested || line.item });
      existing.partial = existing.available > 0 && existing.available < existing.qty;
    } else {
      order.lines.push(line);
    }
  }
  order.quotedAt = new Date().toISOString();
  store.save();
  return order;
}

// PARTS THE PORTAL DID NOT ANSWER FOR (22 Oct, live, Ronak / Elegant Car
// Interiors: every portal call timed out, two arm rests went into the cart
// as "Name — / MRP — / Stock being confirmed" with "Order place kar dun?",
// and sent again they were shown the same, never checked again). Such a line
// is asked again whenever the cart is touched; until the portal answers, no
// order is offered.
const unchecked = (order) => ((order && order.lines) || []).filter((l) => l && l.source === 'unknown');

// A customer never hears of the portal (founder, 15 Oct).
const WAIT_TEXT = (n, staff = true) =>
  !staff
    ? `${n} part ki details (naam, MRP, stock) abhi check ho rahi hain. Details aate hi poora cart yahin bhej dunga, phir order place karenge.`
    : `Dealer Portal abhi jawab nahi de raha, isliye ${n} part ki details (naam, MRP, stock) nahi aa payi. Parts cart mein note hain — details aate hi poora cart yahin bhej dunga, phir order place karenge.`;

// -> { checked, still }: how many were priced now, how many are still waiting.
async function recheckUnchecked(order, customer) {
  const todo = unchecked(order);
  if (!todo.length) return { checked: 0, still: 0 };
  let fresh = [];
  try {
    fresh = await availability.resolve(
      todo.map((l) => ({ item: l.partNo || l.requested || l.item, qty: l.qty })),
      customer || order.portalCustomer || null,
    );
  } catch (_) {
    return { checked: 0, still: todo.length };
  }
  let checked = 0;
  todo.forEach((was, i) => {
    const f = fresh[i];
    if (!f || f.source === 'unknown') return;
    const keep = { qty: was.qty, requested: was.requested || was.item, ref: was.ref || null };
    if (was.key) keep.key = was.key;
    if (was.discountCap != null) keep.discountCap = was.discountCap;
    Object.assign(was, f, keep);
    was.partial = was.available > 0 && was.available < was.qty;
    checked += 1;
  });
  if (checked) {
    order.quotedAt = new Date().toISOString();
    store.save();
    store.log('orders', `${order.id}: ${checked} part(s) the portal had not answered for are priced now${todo.length - checked ? `, ${todo.length - checked} still waiting` : ''}`);
  }
  return { checked, still: todo.length - checked };
}

// A line answers to three names: the portal's ("DISC PAD"), the part number,
// and what the customer actually typed. removeItem learned this the hard way;
// setQty had the same blind spot, so "PART-4 ki qty 3 kr do" — and every
// line-number quantity edit — silently found nothing.
function lineNamed(l, item) {
  return (
    availability.sameItem(l.item, item) ||
    availability.sameItem(l.requested, item) ||
    (l.partNo && availability.normPart(l.partNo) === availability.normPart(item))
  );
}

async function setQty(order, item, qty) {
  const line = order.lines.find((l) => lineNamed(l, item));
  if (!line) return false;
  if (qty <= 0) {
    order.lines = order.lines.filter((l) => l !== line);
    store.save();
    return true;
  }
  // RE-PRICED AS THIS ORDER'S CUSTOMER (7 Oct, QA: "2 hi chahiye" turned a
  // line priced Rs.246 for their account into MRP Rs.280 — the re-check went
  // out with no customer, so the portal priced it for nobody).
  const who = (order.customer && typeof order.customer === 'object' ? order.customer : null) || order.portalCustomer || undefined;
  const fresh = await availability.resolveOne(line.partNo || line.item, qty, who);
  // The line keeps the name it was shown by ("Brake Pad"): the re-check is
  // asked by part number and would rename it to that.
  Object.assign(line, fresh, { item: line.item || fresh.item, requested: line.requested || line.item });
  store.save();
  return true;
}

// WHICH LINES A NAME MEANS (founder, 18 Dec: "if customer say any specfic part to remove then bot remove only that
// part"). lineNamed is loose ("CT001" is in "CT001 GREEN" and "CT001 RED"), and every line it fitted was taken out. The
// exact part number first, then the exact words, and only then the loose name.
function linesFor(order, item) {
  const lines = (order && order.lines) || [];
  const k = availability.normPart(item);
  const same = (v) => Boolean(k) && availability.normPart(v) === k;
  for (const fits of [(l) => l.partNo && same(l.partNo), (l) => same(l.item) || same(l.requested), (l) => lineNamed(l, item)]) {
    const hits = lines.filter(fits);
    if (hits.length) return hits;
  }
  return [];
}
// Different parts under one name: nothing is taken out, they are asked which.
const severalParts = (hits) => new Set(hits.map((l) => availability.normPart(l.partNo || l.item))).size > 1;

function removeItem(order, item) {
  // A line has three names: the portal's ("DISC PAD"), the part number, and
  // what the customer actually typed. Only the first was checked, so
  // "55810M75J30 hata do" never found its own line and the customer was told
  // the part was not in an order it was sitting in.
  const hits = linesFor(order, item);
  if (!hits.length || severalParts(hits)) return false;
  order.lines = order.lines.filter((l) => !hits.includes(l));
  store.save();
  return true;
}

// A PLACED ORDER, as a customer-behaviour fact (core/behavior): against the
// customer's number when they ordered themselves, against their portal account
// when an agent ordered for them.
function recordPlaced(order) {
  try {
    const behavior = require('./behavior');
    behavior.record('order_placed', behavior.orderFacts(order));
  } catch (_) {
    /* a record, never a gate */
  }
  // Inventory Intelligence demand event (off unless INVENTORY_DEMAND_CAPTURE_ENABLED; never throws).
  try {
    require('./inventoryIntelligence/events').onOrderConfirmed(order);
  } catch (_) {
    /* a record, never a gate */
  }
}

// `switching`: the cart made way for another customer's; nobody said cancel.
function cancel(order, { switching = false } = {}) {
  const wasCart = order.status === 'draft' || order.status === 'parked';
  order.status = 'cancelled';
  order.cancelledAt = new Date().toISOString(); // "recall ORD-…" brings it back the same day (customerBot.cancelledToday)
  if (order.chatId) require('./offeredParts').forget(order.chatId);
  // Their parts are kept in more places than the cart (core/cartClear). An order already waiting for an approval: only
  // its own parts; what they asked about since stays.
  if (order.chatId && !switching) {
    const buyer = (order.portalCustomer && order.portalCustomer.buyerId) || (order.customer && order.customer.buyerId) || null;
    if (wasCart) require('./cartClear').clear(order.chatId, buyer);
    else require('./enquirySession').remove(order.chatId, buyer, (order.lines || []).map((l) => l.partNo || l.item));
  }
  store.save();
  try {
    require('./inventoryIntelligence/events').onOrderCancelled(order);
  } catch (_) {
    /* a record, never a gate */
  }
}

// One line per item, the way a counter salesman answers: part, qty, what the
// customer actually gets. No decoration.
function lineText(l, t) {
  t = t || ((en) => en);
  const name = availability.displayName(l);
  // The money, on the same line as the stock. One rule, in
  // availability.priceOf: a customer the portal knows sees the rate it priced
  // for THEIR account; anyone else sees MRP and never the logged-in account's
  // negotiated discount.
  const price = availability.priceOf(l);
  if (l.source === 'unavailable')
    return `${name} x${l.qty}${price} - on order, ETA = ${appConfig.onOrderEtaDays} days`;
  if (l.source === 'unknown' || l.source === 'unidentified')
    return `${name} x${l.qty} - ` + t('checking', 'check kar raha hoon');
  if (l.partial)
    // Founder, 14 Sep: never "rest on order" - say what is there.
    return `${name} x${l.qty}${price} - ` + t(`only ${l.available} available`, `sirf ${l.available} available`);
  // How MUCH is on the shelf is our business, not the customer's. Founder's
  // call: they asked for a quantity, they are told they can have it. A stock
  // figure only invites "hold all ninety for me".
  return `${name} x${l.qty}${price} - ` + t('available', 'hai');
}

// Acknowledge ONLY what this message changed. Re-printing a 28-line cart after
// every single part is not how anyone on either side of this trade writes:
// the customer sends a part, the counter says what they can do with it. The
// full cart is available on demand and is always shown before a confirm.
// `pending` are items still being confirmed by a human. They belong with the
// other answers about this message, ABOVE the call to action — putting them
// after "YES = confirm" reads as if they were part of a different reply.
function ack(lines, order, pending) {
  const t = lang.for(order && order.chatId);
  const rows = lines.map((l) => lineText(l, t));
  for (const p of pending || [])
    rows.push(
      `${availability.displayName(p)} - ` + t('checking, will confirm shortly', 'check karke confirm karta hoon')
    );
  // NO "confirm?" here. A customer sending eight parts one after another was
  // asked to confirm eight times, which is not how anyone talks — the counter
  // man answers each part and asks once, at the end, when you stop. That ask
  // now comes from the bot after a pause (see customerBot's confirm nudge), so
  // this is only the answer to what they just sent.
  // ...and NO running total either. The customer knows what is in their own
  // order; printing "4 items in the order" after every part is the bot talking
  // about itself in the middle of a conversation. The count belongs in exactly
  // one place — the ask at the end, once they have stopped sending parts (see
  // customerBot's confirm nudge) — and in *LIST*, when they ask for it.
  return rows.join('\n');
}

function summary(order) {
  const t = lang.for(order && order.chatId);
  if (!order.lines.length) return t('Cart is empty.', 'Order khaali hai.');
  // When the file carried the customer's own order numbers, show the cart the
  // way THEY filed it. A flat list of 71 parts cannot be checked against the
  // four orders they actually sent.
  const refs = [...new Set(order.lines.map((l) => l.ref).filter(Boolean))];
  if (refs.length > 1) {
    return refs
      .map((ref) => {
        const g = order.lines.filter((l) => l.ref === ref);
        return `*ORDER ${ref}* (${g.length} item)\n` + g.map((l, i) => `${i + 1}. ${lineText(l, t)}`).join('\n');
      })
      .join('\n\n');
  }
  return order.lines
    .map((l, i) => {
      const name = availability.displayName(l);
      const price = availability.priceOf(l);
      const state =
        l.source === 'unavailable'
          ? `on order, ETA = ${appConfig.onOrderEtaDays} days`
          : l.source === 'unknown' || l.source === 'unidentified'
            ? t('checking', 'check kar raha hoon')
            : l.partial
              ? t(`only ${l.available} available`, `sirf ${l.available} available`)
              : t('available', 'hai');
      return `${i + 1}. ${name} x ${l.qty}${price} — ${state}`;
    })
    .join('\n');
}

// Quoted quantities go stale — another customer's order may take the same
// stock in between. So a confirm ALWAYS re-checks with the portal first.
//
// Returns one of:
//   { stale: true, ... }    quantities moved (or the draft aged out) — NOTHING
//                           was ordered; the caller must show the new figures
//                           and wait for a fresh yes. The order is never placed
//                           on the same message that refreshed the numbers, so
//                           the customer agrees to the figure they were shown.
//   { soNumber, backordered }  placed.
// ONE punch per order, even when two "yes" arrive at the same moment.
//
// Measured 12 Sep on the mock portal: two yes messages one after the other
// punch once (the draft is already confirmed by then), but two arriving
// together punch TWICE - a duplicate webhook, or a double tap, and the
// customer has two sales orders. The draft's own status cannot stop that,
// because both calls read it before either writes.
const inFlight = new Set();

// `opts.approvedBy`: a Sales Head said "OK ORD-…" to this order. That is the
// one thing that places it while ORDER_CONFIRM_ENABLED is off — the switch
// stays off for everything else — and it is placed as it stands now: stock is
// re-read and whatever is there is punched, without asking the customer again.
async function confirm(order, opts = {}) {
  if (!order.lines.length) throw new Error('nothing to confirm');

  // Already being punched by another message this second.
  if (inFlight.has(order.id)) {
    store.log('orders', order.id + ' confirm ignored - already being punched');
    return { busy: true };
  }
  inFlight.add(order.id);
  try {
    return await punch(order, opts);
  } finally {
    inFlight.delete(order.id);
  }
}

// The punch itself. Only ever called through confirm() above, which holds
// the lock for the whole of it.
async function punch(order, opts = {}) {

  const config = require('../config');

  // AN ORDER ALREADY PLACED IS NEVER SENT AGAIN (founder, 30 Nov: "test all the case where twice order not punch"):
  // whichever door a second "haan" / OK comes through, the portal order it has is the answer.
  if (order.soNumber && order.status === 'confirmed') {
    store.log('orders', `${order.id}: already placed as portal order ${order.soNumber} — not punched again`);
    return { soNumber: order.soNumber, unallocatedOrderId: null, odooSoName: null, placed: order.placed || [{ soNumber: order.soNumber }], backordered: [], skipped: [], short: [], punchedLines: [], alreadyPlaced: true };
  }

  // Refused BEFORE the portal is touched, so no stray "yes" during testing can
  // create an order a person then has to cancel by hand. Checked here rather
  // than at the call site because this is the only door to the confirm API.
  // AN ORDER IS FOR SOMEBODY. The customer the portal bills is
  // order.portalCustomer; a cart that only carries order.customer (the
  // agent's, before 25 Sep) takes it from there. Without one, the portal
  // makes an order with no buyer — no customer on it, no Odoo SO (portal order
  // 1214) — so nothing is sent at all.
  if (!(order.portalCustomer && order.portalCustomer.buyerId) && order.customer && typeof order.customer === 'object' && order.customer.buyerId) {
    order.portalCustomer = order.customer;
    store.save();
  }
  if (!(order.portalCustomer && order.portalCustomer.buyerId)) {
    store.log('orders', `${order.id} confirm REFUSED — no portal customer on the order`);
    return { noCustomer: true };
  }

  if (!config.dealerPortal.confirmEnabled && !opts.approvedBy) {
    store.log('orders', `${order.id} confirm BLOCKED — ORDER_CONFIRM_ENABLED is not true (testing mode)`);
    return { blocked: true, lines: order.lines.length };
  }
  const quotedAt = new Date(order.quotedAt || order.createdAt).getTime();
  const ageMin = (Date.now() - quotedAt) / 60000;

  // Too old to be worth refreshing — the intent is gone, not just the numbers.
  // `opts.released`: an order held on a payment, going on now it is paid -
  // the customer said yes long ago and has paid; it is not asked again.
  if (!opts.approvedBy && !opts.released && ageMin > config.dealerPortal.quoteMaxAgeHours * 60) {
    order.status = 'expired';
    store.save();
    return { stale: true, expired: true };
  }

  // Re-ask the portal for exactly what is in the draft.
  // A BIG CART IS CHECKED AS A LIST IS (founder, 12 Nov: "check shubham singh rajput msg log why his order no
  // punched?"; live, ORD-1787, Gams Auto, 16 lines: the list itself was checked 5 at a time with a 60-second wait,
  // but the check at his "hnn" went as 15 lines with 20 seconds, timed out four times, and the order was never
  // punched). More than the list batch: the same smaller batches and longer wait (core/patience).
  const recheck = () =>
    availability.resolve(
      order.lines.map((l) => ({ item: l.partNo || l.item, qty: l.qty })),
      order.portalCustomer || null
    );
  const fresh = order.lines.length > config.dealerPortal.listBatch ? await require('./patience').run(recheck) : await recheck();
  // THE PORTAL DID NOT ANSWER THE STOCK CHECK (26 Oct, live, Surender / S K
  // Auto Parts, ORD-1424: analyze failed with a 502 at his "haan", the part
  // came back unchecked, and he was told it was out of stock). Not "no
  // stock": the cart is kept as it was and the punch goes back as a portal
  // failure, so it waits in the queue and is placed when the portal answers.
  if (fresh.some((f, i) => f && f.source === 'unknown' && order.lines[i] && order.lines[i].source !== 'unknown')) {
    store.log('orders', `${order.id} confirm: the portal did not answer the stock check — cart kept, nothing punched`);
    const err = new Error('the Dealer Portal did not answer the stock check');
    err.portalDown = true;
    throw err;
  }
  const before = order.lines.map((l) => l.available || 0);
  order.lines = fresh.map((f, i) => {
    const was = order.lines[i];
    const line = { ...f, requested: was.requested || was.item, ref: was.ref || null }; // ref: the customer's own order number
    // THE AGENT'S LOWER DISCOUNT STAYS (19 Oct, live: Alam's "on MRP" orders
    // SO 2605, 2606, 2607 — reduce_discount set 0%, this fresh quote dropped
    // it, and they were punched at the full 40%). Kept on the line, and the
    // line priced by it, as the draft showed.
    if (was.discountCap != null && Number.isFinite(Number(was.discountCap))) {
      const cap = Number(was.discountCap);
      line.discountCap = cap;
      if (cap < (Number(line.discountPercent) || 0)) {
        line.discountPercent = cap;
        const mrp = Number(line.mrp) || 0;
        if (mrp) line.rate = line.price = Math.round(mrp * (1 - cap / 100) * 100) / 100;
      }
    }
    return line;
  });
  order.quotedAt = new Date().toISOString();
  store.save();

  const moved = fresh
    .map((f, i) => ({ line: f, was: before[i], now: f.available || 0 }))
    .filter((c) => c.now !== c.was);

  // Only interrupt when the change actually matters to the customer, or when
  // the quote had gone stale on time anyway.
  if (!opts.approvedBy && !opts.released && moved.length && ageMin > config.dealerPortal.quoteTtlMinutes) {
    store.log('orders', `${order.id} confirm: stock moved since the quote — asking again`);
    return { stale: true, moved, ageMin: Math.round(ageMin) };
  }

  // ONE SALES ORDER PER CUSTOMER ORDER NUMBER.
  //
  // A pending list carries several of the customer's own orders ("ORDER NO
  // 179", "260", ...). They track goods and expect their bills by those
  // numbers, so punching the lot as a single sales order would hand them one
  // invoice for four orders and no way to reconcile it. Each group goes in
  // separately, carrying its number as external_order_reference.
  // IN STOCK ONLY (founder, 14 Sep: "jo hai unka hi so punch hoga... punch avl
  // item ka hi hoga abhi"). A part with nothing in stock stays out of the SO; a
  // part with some stock is punched for what is there. 14 Sep, live: SO 687 was
  // sent ten lines, kept 4 pieces of one, and nine parts silently went nowhere.
  const inStock = (l) =>
    l.source !== 'unidentified' && l.source !== 'unknown' && l.source !== 'unavailable' && (Number(l.available) || 0) > 0;
  const toPunch = order.lines.filter(inStock).map((l) => ({ ...l, qty: Math.min(l.qty, Number(l.available) || 0) }));
  const skipped = order.lines.filter((l) => !inStock(l));
  const short = order.lines
    .filter((l) => inStock(l) && (Number(l.available) || 0) < l.qty)
    .map((l) => ({ item: l.requested || l.item, partNo: l.partNo || l.item, asked: l.qty, punched: Number(l.available) || 0 }));
  if (!toPunch.length) {
    store.log('orders', `${order.id} confirm: nothing in stock - no SO punched`);
    return { nothingInStock: true, skipped };
  }

  // LOSS BILLING (founder, 30 Sep): a line sold below our cost is not punched
  // until the loss approver (Prateek Sir) says OK - checked here, the one door
  // to the portal, so no path can punch a loss by going round it.
  if (!opts.lossApprovedBy) {
    const loss = await require('./lossBilling')
      .checkOrder(order, toPunch)
      .catch(() => null);
    if (loss) {
      order.loss = { ...loss, at: new Date().toISOString() };
      store.save();
      return { loss: order.loss, skipped, short };
    }
  }

  const groups = new Map();
  for (const l of toPunch) {
    const k = l.ref || '';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(l);
  }

  // A PUNCH CUT OFF BEFORE ITS ANSWER CAME BACK (founder, 30 Nov: "JAGDAMBE CAR SHINGAR why his today order punch twice";
  // live, ORD-2166: a restart cut the punch — the portal made order 4708, the bot never heard, asked Himanshu to send
  // "haan" again, and his second "haan" punched order 4718). The send is marked on the order, on disk, before the
  // portal is called; a punch that finds the mark with no order number looks for the portal's order first, and takes
  // it instead of punching again.
  if (order.punchSentAt && !order.soNumber && groups.size === 1 && Date.now() - order.punchSentAt < 24 * 60 * 60 * 1000) {
    let made = await portal.punchedAlready({ ...order, lines: toPunch }, order.punchSentAt - 60 * 1000).catch(() => null);
    // Never another of our orders: the same customer may have ordered the same parts a minute before.
    if (made && store.orders().some((x) => x !== order && x.id !== order.id && (String(x.soNumber || '') === String(made) || (x.placed || []).some((p) => String(p.soNumber) === String(made))))) {
      store.log('orders', `${order.id}: portal order ${made} has the same parts but is another order's — not taken`);
      made = null;
    }
    if (made) {
      store.log('orders', `${order.id}: an earlier punch was cut off, but the portal made order ${made} — taken, not punched again`);
      const placedAgo = [{ soNumber: made, unallocatedOrderId: null, portalLines: null, odooSoName: null, ref: null, lines: toPunch.length }];
      order.soNumber = made;
      order.placed = placedAgo;
      delete order.punchSentAt;
      delete order.punchRefused;
      order.status = 'confirmed';
      order.confirmedAt = new Date().toISOString();
      store.save();
      require('./orderMap').record(order).catch(() => false);
      recordPlaced(order);
      return { soNumber: made, unallocatedOrderId: null, odooSoName: null, placed: placedAgo, backordered: order.lines.filter((l) => l.source === 'unavailable' || l.partial), skipped, short, punchedLines: toPunch.map((l) => ({ partNo: l.partNo || l.item, qty: l.qty })), alreadyPunched: true };
    }
  }
  order.punchSentAt = Date.now();
  store.save();

  const placed = [];
  for (const [ref, lines] of groups) {
    let res;
    try {
      res = await portal.confirm({ ...order, lines, customerRef: ref || null });
    } catch (e) {
      // THE PORTAL REFUSED THE PUNCH (founder, 28 Sep: "if order punch reject
      // it also show that"). Kept on the order and logged once, here, where
      // every punch passes - the Sales Head's OK, the agent's confirm_order and
      // the desk alike - so the dashboard shows it whoever pressed the button.
      const full = String((e && e.message) || e);
      const why = /credit control/i.test(full) ? 'portal: customer on credit control' : 'portal refused: ' + full.slice(0, 160);
      // A refusal the portal SAID is no order: the mark goes. A timeout or a lost answer keeps it (the order may exist).
      if (e && e.status && e.status >= 400 && e.status < 500) delete order.punchSentAt;
      order.punchRefused = { at: new Date().toISOString(), why, by: opts.approvedBy || null };
      store.save();
      try {
        require('./approvalLog').record({ kind: 'order', id: order.id, event: 'failed', by: opts.approvedBy || null, customer: (order.portalCustomer && order.portalCustomer.name) || null, detail: why });
      } catch (_) {
        /* the refusal is on the order either way */
      }
      throw e;
    }
    const soNumber = res.soNumber;
    // A punch can make TWO portal orders - what is in stock, and what is on
    // order - and the draft SO review has to show both.
    placed.push({
      soNumber,
      unallocatedOrderId: res.unallocatedOrderId || null,
      portalLines: res.portalLines || null,
      odooSoName: res.odooSoName || null,
      ref: ref || null,
      lines: lines.length,
    });
    store.log(
      'orders',
      `${order.id}${ref ? ' [' + ref + ']' : ''} confirmed -> ${soNumber} (${lines.length} line(s))`
    );
  }

  order.soNumber = placed[0].soNumber;
  order.placed = placed;
  delete order.punchSentAt;
  delete order.punchRefused; // a later punch that went through
  order.status = 'confirmed';
  order.confirmedAt = new Date().toISOString();
  store.save();
  // The bot's number and the portal's, kept together (core/orderMap).
  require('./orderMap').record(order).catch(() => false);
  recordPlaced(order);
  // A priority customer's order: the admins are told (core/priorityCustomers, 17 Dec).
  require('./priorityCustomers').onOrder(order);
  // Its parts leave the chat's open enquiry, however it was punched (core/enquirySession.ordered).
  try {
    require('./enquirySession').ordered(order.chatId, order.portalCustomer && order.portalCustomer.buyerId, (order.lines || []).map((l) => l.partNo || l.item));
  } catch (_) {
    /* the order is placed either way */
  }

  const backordered = order.lines.filter((l) => l.source === 'unavailable' || l.partial);
  return {
    soNumber: placed[0].soNumber,
    unallocatedOrderId: placed[0].unallocatedOrderId || null,
    odooSoName: placed[0].odooSoName || null,
    placed,
    backordered,
    skipped,
    short,
    punchedLines: toPunch.map((l) => ({ partNo: l.partNo || l.item, qty: l.qty })),
  };
}

module.exports = { findDraft, takeExpiredNotice, getOrCreateDraft, addLines, setQty, removeItem, linesFor, severalParts, cancel, summary, ack, lineText, confirm, unchecked, recheckUnchecked, WAIT_TEXT };
