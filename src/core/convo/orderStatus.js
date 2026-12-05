'use strict';
// ORDER TRACKING, MODULE 7 (founder, 3 Nov). In shadow: when someone asks about an order, what the
// portal says now; and each time the bot says an order was punched, booked or billed, whether the
// portal agrees. Reads with GET only, sends nothing, and the bot's answers stay as they are.
//
// ONE WORD FOR EACH STAGE, NEVER MIXED. Without a portal row an order is what the bot holds it as: a
// cart, a draft, waiting for approval or payment. Only a row on the portal makes it punched. Only a
// bill number makes it billed. The bot's record saying "confirmed" proves nothing, and is marked when
// the portal differs (live: ORD-1630 confirmed, its order 3337 cancelled).
//
// THE PORTAL CANNOT TELL AN ADVANCE ORDER ONCE IT IS CONFIRMED. Both are kind SO; only "Unallocated"
// shows it. So advance means Unallocated, or the bot's own -ADV record. The portal's ids for an account
// are not ours (account 397 is buyer_dealer_id 4621), so whose it is goes by the exact name.
//
// A CUSTOMER SEES ONLY THEIR OWN. Asked by number and not theirs: `not_theirs`, and nothing of it is
// kept. Asked with a name that merely looks like theirs, no list. A loss approval is "being processed"
// to them. Portal not reached: `unverified`, never an old status, never "not found".
const config = require('../../config');
const store = require('../../store');

const NEWEST = 5;
const DETAILED = 3;
const WAIT_MS = 15000;
const ANSWER_MS = 30 * 60 * 1000;
const TOOL_SAME_MS = 2 * 60 * 1000;
const OUR_PEOPLE = ['admin', 'sales_head', 'agent', 'accounts', 'staff'];

const enabled = () => config.conversationEngine.orderStatus === 'shadow';

const BOT_STAGE = { draft: 'cart', awaitingPayment: 'payment_held', awaitingCredit: 'credit_held', queued: 'being_placed', approval: 'approval_pending', lossPortal: 'loss_approval_pending', lossQueued: 'loss_approval_pending', vendorShort: 'loss_approval_pending', lossCreditHold: 'loss_approval_pending', lossFailed: 'loss_approval_pending', 'eta-offered': 'advance_offered', cancelled: 'cancelled', expired: 'expired', rejected: 'rejected' };

const TEXT = {
  cart: 'a cart, not confirmed yet',
  draft_sent: 'a draft sent to you, not punched yet',
  advance_offered: 'on order, waiting for your OK on the date',
  advance_submitted: 'an advance order, booked and waiting for stock',
  approval_pending: 'waiting for approval',
  loss_approval_pending: 'waiting for approval',
  payment_held: 'held for payment',
  credit_held: 'held for credit',
  being_placed: 'being placed',
  punched: 'order placed',
  billed: 'billed',
  dispatched: 'dispatched',
  delivered: 'delivered',
  returned: 'returned',
  partly_cancelled: 'partly cancelled',
  cancelled: 'cancelled',
  expired: 'closed, not placed',
  rejected: 'rejected',
  not_on_portal: 'being checked',
};
const FOR_CUSTOMER = { loss_approval_pending: 'being processed', approval_pending: 'being processed', not_on_portal: 'being checked' };

let gate = Promise.resolve();
function oneAtATime(fn) {
  const run = () => Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error('timed out')), WAIT_MS))]);
  const out = gate.then(run, run);
  gate = out.catch(() => {});
  return out;
}

const defaults = () => {
  const portal = require('../../integrations/dealerPortal');
  return {
    available: () => portal.enabled(),
    order: (id) => oneAtATime(() => portal.order(id)),
    track: (id) => oneAtATime(() => portal.trackOrder(id)),
    invoice: (id) => oneAtATime(() => portal.invoiceStatus(id)),
    recent: (name) => oneAtATime(() => portal.recentOrders(name, { limit: 30 })),
    portalIdFor: (text) => require('../orderMap').portalIdFor(text),
    byPortalId: (id) => require('../orderMap').byPortalId(id),
    openFor: (q) => require('../orderMap').openFor(q),
    names: (nos) => require('../parts').namesOf(nos).catch(() => new Map()),
  };
};

const lookup = () => require('../customerLookup');
const isMissing = (e) => Boolean(e) && (e.status === 404 || /HTTP 404/.test(String(e.message || e)));

// The portal row -> one stage. A bill number, not a status word, makes it billed.
function stageFromPortal(o, invoiceNo = null) {
  const live = lookup()._liveStage(o).stage;
  const status = String(o.status || '').toLowerCase();
  if (live === 'cancelled' && status !== 'partial_cancelled') return 'cancelled';
  if (live === 'returned') return 'returned';
  if (live === 'delivered') return 'delivered';
  if (live === 'dispatched' || live === 'assigned') return 'dispatched';
  if (status === 'partial_cancelled') return 'partly_cancelled';
  if (o.invoice_no || invoiceNo) return 'billed';
  if (status === 'unallocated') return 'advance_submitted';
  return 'punched';
}

function stageFromBot(o) {
  if (o.status === 'draft' && (o.confirmAskedAt || o.draftAgreed)) return 'draft_sent';
  // The bot says it went, and the portal has no such order.
  if (o.status === 'confirmed') return 'not_on_portal';
  return BOT_STAGE[o.status] || 'being_placed';
}

const partsFromPortal = (o, names) =>
  (Array.isArray(o.lines) ? o.lines : []).map((l) => ({
    partNo: l.part_no,
    name: require('../orderMap').cleanName({ name: l.part_name || l.name || names.get(require('../parts/parse').normPartNo(l.part_no)) }),
    qty: Number(l.final_quantity) || Number(l.quantity) || Number(l.requested_qty) || null,
    price: Number(l.discounted_unit_price) || Number(l.price) || null,
  }));

function cardFromPortal(o, { names = new Map(), invoice = null, track = null, botId = null, botStatus = null } = {}) {
  const invoiceNo = o.invoice_no || (invoice && invoice.invoice_no) || null;
  const stage = stageFromPortal(o, invoiceNo);
  const row = track && Array.isArray(track.orders) ? track.orders.find((x) => String(x.order_id) === String(o.order_id)) : null;
  const payment = row && row.payment_status ? String(row.payment_status).toLowerCase() : null;
  const differs = botStatus === 'confirmed' && stage === 'cancelled' ? 'the bot still holds this as placed' : null;
  return {
    source: 'portal',
    orderNo: o.order_id,
    salesOrder: o.odoo_so_name || null,
    botId,
    type: String(o.status || '').toLowerCase() === 'unallocated' || /-ADV$/i.test(String(botId || '')) ? 'advance' : 'normal',
    stage,
    invoiceNo,
    payment,
    date: o.order_date || null,
    parts: partsFromPortal(o, names),
    ...(differs ? { botRecordDiffers: differs } : {}),
  };
}

function cardFromBot(o) {
  const cleanName = require('../orderMap').cleanName;
  return {
    source: "the bot's own record",
    orderNo: null,
    botId: o.id,
    type: o.advance ? 'advance' : 'normal',
    stage: stageFromBot(o),
    invoiceNo: null,
    payment: null,
    date: o.createdAt || null,
    parts: (o.lines || []).map((l) => ({ partNo: l.partNo || l.item, name: cleanName(l) || null, qty: l.qty, price: Number(l.rate) || Number(l.price) || null })),
  };
}

async function detailed(rows, deps) {
  const nos = [];
  for (const o of rows) for (const l of Array.isArray(o.lines) ? o.lines : []) if (!(l.part_name || l.name) && l.part_no) nos.push(l.part_no);
  const names = nos.length ? await deps.names(nos) : new Map();
  const out = [];
  for (const [i, o] of rows.entries()) {
    const near = i < DETAILED;
    const invoice = near && !o.invoice_no ? await deps.invoice(o.order_id).catch(() => null) : null;
    const track = near ? await deps.track(o.order_id).catch(() => null) : null;
    const pair = await deps.byPortalId(o.order_id).catch(() => null);
    const botId = (pair && pair.botOrderId) || null;
    const botOrder = botId ? store.orders().find((x) => x.id === botId) : null;
    out.push(cardFromPortal(o, { names, invoice, track, botId, botStatus: botOrder ? botOrder.status : null }));
  }
  return out;
}

const isOurs = (reader) => OUR_PEOPLE.includes(reader);
const owns = (o, who) => {
  const same = lookup()._internals.same;
  return Boolean(who.name) && (same(o.customer_name, who.name) || same(o.buyer_name, who.name));
};

// -> { result: found | not_found | not_theirs | no_account | unverified | none, orders, ref }
async function read(q, { reader, customerId = null, customerName = null, chatId = null } = {}, deps = defaults()) {
  if (deps.available && !deps.available()) return { result: 'unverified', ref: q.ref || null, orders: [], why: 'the portal is not set up here' };
  const who = { id: customerId, name: customerName };
  if (q.ref) {
    const m = await deps.portalIdFor(q.ref);
    if (m.botOrderId && !m.portalOrderId) {
      const own = store.orders().find((x) => x.id === m.botOrderId);
      if (!own) return { result: 'not_found', ref: q.ref, orders: [] };
      if (!isOurs(reader) && !(customerId && Number(own.portalCustomer && own.portalCustomer.buyerId) === Number(customerId))) return { result: 'not_theirs', ref: q.ref, orders: [] };
      return { result: 'found', ref: q.ref, orders: [cardFromBot(own)] };
    }
    let row;
    try {
      row = await deps.order(m.portalOrderId);
    } catch (e) {
      if (isMissing(e)) return { result: 'not_found', ref: q.ref, orders: [] };
      return { result: 'unverified', ref: q.ref, orders: [], why: 'the portal did not answer' };
    }
    if (!row) return { result: 'not_found', ref: q.ref, orders: [] };
    if (!isOurs(reader) && !owns(row, who)) {
      const pair = await deps.byPortalId(m.portalOrderId).catch(() => null);
      if (!(pair && customerId && Number(pair.accountId) === Number(customerId))) return { result: 'not_theirs', ref: q.ref, orders: [] };
    }
    return { result: 'found', ref: q.ref, orders: await detailed([row], deps) };
  }
  const name = (isOurs(reader) && q.customer) || customerName;
  if (!name) return { result: 'no_account', orders: [] };
  let rows;
  try {
    rows = (await deps.recent(name)) || [];
  } catch (_) {
    return { result: 'unverified', orders: [], why: 'the portal did not answer' };
  }
  // Exact name only: the portal's search also finds names that merely hold this one.
  const mine = rows.filter((o) => owns(o, { name })).sort((a, b) => String(b.order_date || '').localeCompare(String(a.order_date || ''))).slice(0, NEWEST);
  const held = deps.openFor({ buyerId: customerId, name, chatId }).map(cardFromBot);
  const orders = [...held, ...(await detailed(mine, deps))];
  return { result: orders.length ? 'found' : 'none', orders };
}

// What it would say, by who is reading. No cost, no margin, no staff name, nothing from the system.
function proposedText(res, reader) {
  if (res.result === 'not_theirs') return `I could not find order ${res.ref} on your account. Please check the number.`;
  if (res.result === 'not_found') return `I could not find order ${res.ref}. Please check the number.`;
  if (res.result === 'unverified') return 'I am checking this and will confirm shortly.';
  if (res.result === 'no_account') return 'Please share your order number or shop name so I can check.';
  if (res.result === 'none') return 'I could not find any recent order on your account.';
  const ours = isOurs(reader);
  return res.orders
    .map((c) => {
      const word = (!ours && FOR_CUSTOMER[c.stage]) || TEXT[c.stage] || 'being checked';
      const head = [c.orderNo ? `Order ${c.orderNo}` : ours ? c.botId : 'Your order', c.salesOrder ? `SO ${c.salesOrder}` : null].filter(Boolean).join(' · ');
      const extra = [c.type === 'advance' && c.stage !== 'advance_submitted' ? 'advance order' : null, c.invoiceNo ? `bill ${c.invoiceNo}` : null, c.payment === 'pending' ? 'payment pending' : null].filter(Boolean).join(', ');
      const parts = c.parts.slice(0, 12).map((p) => `• ${p.partNo}${p.name ? ' — ' + p.name : ''} × ${p.qty || '-'}${p.price ? ' @ ₹' + Math.round(p.price).toLocaleString('en-IN') : ''}`);
      return [`${head}: ${word}${extra ? ' (' + extra + ')' : ''}`, ...parts].join('\n');
    })
    .join('\n\n');
}

// Is someone asking about an order? The bot's own readings of it, no new ones.
function askedIn(text, reader) {
  const said = String(text || '').trim();
  if (!said) return null;
  const cl = lookup();
  const bot = require('../orderMap').botIdIn(said);
  if (bot) return { ref: bot };
  const bill = cl.parseBill(said);
  if (bill) return { ref: bill.orderId, about: 'bill' };
  const detail = cl.parseOrderDetail(said);
  if (detail) return { ref: detail.orderId };
  const own = cl.parseOwn(said);
  if (own && (own.intent === 'status' || own.intent === 'billed')) return { about: own.intent };
  if (isOurs(reader)) {
    const q = cl.parse(said);
    if (q && q.intent === 'status' && q.customer) return { customer: q.customer };
  }
  return null;
}

async function onIncoming(r, row, insight, { deps = null } = {}) {
  if (!enabled() || row.dir !== 'in') return null;
  const reader = (insight && insight.sender_role) || 'unknown';
  if (insight && insight.intent === 'cancellation') return null;
  const q = askedIn(row.text, reader);
  if (!q || row.is_caption) return null;
  const chatId = row.chat_key.startsWith('g:') ? `wag-${row.chat_key.slice(2)}@whapi` : row.chat_key.slice(2) + '@cloud';
  const res = await read(q, { reader, customerId: row.customer_id || null, customerName: row.customer_name || null, chatId }, deps || defaults());
  await r.insertOrderCheck({ msg_key: row.msg_key, chat_key: row.chat_key, customer_id: row.customer_id || null, at: row.at, kind: 'asked', ref: q.ref || q.customer || null, reader, result: res.result, orders: res.orders, proposed: proposedText(res, reader) });
  return res;
}

// THE LIVE MODEL ASKED THE PORTAL (4 Nov, on 6,247 past messages: the rules found 53 questions and
// missed "kab tak ayega", "delivery kab hogi?", "Order nahi mila"). No new regex: when the model calls
// its own order tools, someone asked. It adds no credit, and every real question gets compared.
async function onTool(r, { chatKey, chatId, customerId = null, customerName = null, reader, orderId = null, at }, { deps = null } = {}) {
  if (!enabled()) return null;
  const ref = orderId ? String(orderId) : null;
  const open = await r.openOrderChecks(chatKey, at - TOOL_SAME_MS);
  if (open.some((c) => (c.ref || null) === ref)) return null; // the rules saw this one
  const res = await read(ref ? { ref } : { about: 'status' }, { reader, customerId, customerName, chatId }, deps || defaults());
  await r.insertOrderCheck({ msg_key: `tool|${chatKey}|${at}`, chat_key: chatKey, customer_id: customerId, at, kind: 'asked', ref, reader, result: res.result, orders: res.orders, proposed: proposedText(res, reader) });
  return res;
}

// What the reply says of where an order is. Our own words, in the order they outrank each other.
const SAID = [
  ['cancelled', /\bcancel/i],
  ['delivered', /\bdeliver(ed| ho gaya)/i],
  ['dispatched', /\bdispatch(ed| ho gaya)\b|rider/i],
  ['billed', /\bbill(ed)?\b.*\b(ho gaya|ban gaya|no\.?|number)|\bCT-[A-Z]+-/i],
  ['advance_submitted', /advance mein book|advance order/i],
  ['punched', /\bpunch|pack(ed)?\b|packing|confirm hai/i],
];
const saidStage = (text) => (SAID.find(([, re]) => re.test(String(text || ''))) || [null])[0];

// Each time the bot says it happened: does the portal agree? An order number in our own wording.
const orderNoIn = (text) => (String(text || '').match(/\border\s*(?:no\.?\s*)?(\d{3,})\b/i) || [])[1] || null;
const CLAIMS = { punched_said: 'punched', advance_said: 'advance', billed_said: 'billed' };

async function checkClaim(claim, orderNo, deps) {
  let row;
  try {
    row = await deps.order(orderNo);
  } catch (e) {
    return isMissing(e) ? { verdict: 'not_on_portal', orders: [] } : { verdict: 'not_checked', orders: [] };
  }
  if (!row) return { verdict: 'not_on_portal', orders: [] };
  const invoice = claim === 'billed' && !row.invoice_no ? await deps.invoice(orderNo).catch(() => null) : null;
  const card = cardFromPortal(row, { invoice });
  if (card.stage === 'cancelled') return { verdict: 'said_but_cancelled', orders: [card] };
  if (claim === 'billed' && !card.invoiceNo) return { verdict: 'said_billed_no_bill', orders: [card] };
  return { verdict: 'portal_agrees', orders: [card] };
}

async function onOutgoing(r, row, { deps = null } = {}) {
  if (!enabled() || row.dir !== 'out' || row.sender_kind !== 'bot' || row.delivery === 'failed') return;
  const use = deps || defaults();
  const text = String(row.text || '');
  const open = await r.openOrderChecks(row.chat_key, row.at - ANSWER_MS);
  const said = saidStage(text);
  if (said) {
    for (const c of open) {
      const stages = (c.orders || []).map((o) => o.stage);
      await r.settleOrderCheck({ id: c.id, said, verdict: !stages.length ? 'said_without_a_verified_order' : stages.includes(said) ? 'agrees' : 'differs', at: row.at });
    }
  }
  const { STAGE_WORDS } = require('./tasks');
  const hit = STAGE_WORDS.find(([re]) => re.test(text));
  const claim = hit && CLAIMS[hit[1]];
  const no = claim ? orderNoIn(text) : null;
  if (!no) return;
  if (use.available && !use.available()) return;
  const res = await checkClaim(claim, no, use);
  await r.insertOrderCheck({ msg_key: row.msg_key, chat_key: row.chat_key, customer_id: row.customer_id || null, at: row.at, kind: 'claim', ref: no, reader: 'bot', result: claim, orders: res.orders, proposed: null, said: text.slice(0, 200), verdict: res.verdict, answered_at: row.at });
}

// "PUNCHED", IN THE BOT'S OWN WORDS. -> { orderNo } or null. Only the plain statement that it was done:
// a status list ("Order 3320 · SO 237842 (bill...)") or "abhi order punch nahi hua" is not one.
function punchedClaim(text) {
  const t = String(text || '');
  if (!/\bpunch(ed)?\b[^.\n]{0,40}\b(ho gaya|ho gya|kar diya|kar dia|done|confirm)|\border\s+punched\b/i.test(t) || /\b(nahi|nhi|not|na)\b[^.\n]{0,15}\b(hua|punch)/i.test(t) || /\bpunch\b[^.\n]{0,15}\b(nahi|nhi)\b/i.test(t) || /\?\s*(\(.*\))?\s*$/.test(t)) return null;
  return { orderNo: orderNoIn(t) };
}

// The portal, for a live check. -> 'portal_agrees' | 'not_on_portal' | 'said_but_cancelled' | 'not_checked'.
async function punchedOnPortal(orderNo, { deps = null } = {}) {
  const use = deps || defaults();
  if (use.available && !use.available()) return 'not_checked';
  return (await checkClaim('punched', orderNo, use)).verdict;
}

module.exports = { enabled, onIncoming, onOutgoing, onTool, read, askedIn, proposedText, stageFromPortal, stageFromBot, cardFromPortal, checkClaim, saidStage, punchedClaim, punchedOnPortal };
