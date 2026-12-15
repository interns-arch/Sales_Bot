'use strict';
// LOSS BILLING GOES TO THE DEALER PORTAL FOR APPROVAL (founder, 10 Oct: "in
// loss billing order prateek sir get only notification and loss billing goes
// to dealer portal for approval"; 12 Oct: "implement this api for loss
// billing request in dealer portal" — POST /finance/approval-requests, with
// dealer_id = the customer's account and user_id = the user the order is
// punched as).
//
//   1. The order is put to the portal (orders.confirm). The portal is the
//      judge: if it does not see a loss, the order is simply placed.
//   2. It refuses with LOSS_BILLING_DETECTED and lists the lines below its
//      margin, each with its own sale price: those go to the portal as an
//      approval request — the portal's numbers, so its own margin check agrees
//      ("No line is below the required 2% FIFO margin" is what our quoted
//      prices got, 10 Oct).
//   3. Prateek Sir is TOLD (no button, no OK); the agent hears it went for
//      approval on the portal.
//   4. Watched every few minutes: approved -> punched, the agent gets the
//      order number; rejected -> the agent is told, politely.
// Anything that does not work here returns { sent: false } and the caller
// falls back to the WhatsApp loss approval, so no order is ever left nowhere.
const config = require('../config');
const store = require('../store');

const EVERY_MS = 10 * 60 * 1000;
const TOO_OLD_MS = 48 * 60 * 60 * 1000;
let timer = null;

const money = (v) => 'Rs.' + Math.round(Number(v) || 0).toLocaleString('en-IN');
// Module 8, in shadow: only a note of what happened here. It decides nothing.
const noteShadow = (kind, data) => {
  try {
    require('./convo/engine').lossEvent(kind, data);
  } catch (_) {
    /* a record, never a gate */
  }
};

// The loss lines the portal named, and a price field from them. Which one the
// approval route compares against is not documented: the first that is there,
// in this order, and the next one if the portal says nothing is below margin.
// The price WITH GST: the portal takes unit_price as GST-inclusive and takes
// the 18% off itself (17 Oct, REQ-20261017-400B7F: the bot sent the ex-GST
// ₹3,169.49, the portal took GST off again and showed ₹2,686.01; Ronak's own
// request at ₹3,740 showed the right ₹3,169.49). The earlier "not below the
// 2% margin" refusal was the missing vendor_id, not the price.
const PRICE_FIELDS = ['sale_unit_price_gross', 'sale_unit_price'];
function lossLinesOf(err) {
  const d = err && err.body && (err.body.detail || err.body);
  const rows = (d && Array.isArray(d.details) && d.details) || [];
  return rows.filter((r) => r && r.part_no);
}
// The portal's refusal as the bot's own loss figures (lossBilling.lossRows),
// so whoever placed it is told WHICH parts and by how much (13 Oct, live:
// Alam heard only "Loss Billing detected"). -> { lines, total, fromPortal } | null
function lossFromRefusal(order, err) {
  const rows = lossLinesOf(err);
  if (!rows.length) return null;
  const num = (r, re) => {
    const k = Object.keys(r).find((x) => re.test(x) && Number(r[x]) > 0);
    return k ? Number(r[k]) : null;
  };
  const byPart = new Map((order.lines || []).map((l) => [String(l.partNo || l.item).toUpperCase(), l]));
  const round2 = (v) => Math.round(v * 100) / 100;
  const lines = rows.map((r) => {
    const l = byPart.get(String(r.part_no).toUpperCase()) || {};
    const qty = Number(r.quantity) || Number(l.qty) || 1;
    const tax = Number(l.taxPercent) || 18;
    const gross = num(r, /^sale_unit_price_gr/) || num(r, /^sale_unit_price$/) || Number(l.rate) || null;
    const net = num(r, /^sale_unit_price_net|^sale_unit_price_ex/) || (gross ? round2(gross / (1 + tax / 100)) : null);
    const cost = num(r, /purchase_unit_price|fifo|unit_cost|cost/);
    const floor = num(r, /minimum_allowed|min_allowed|floor/) || (cost ? round2(cost * 1.02) : null);
    const lossUnit = cost && net ? Math.max(0, round2(cost - net)) : 0;
    return { partNo: r.part_no, name: l.name || null, mrp: Number(l.mrp) || null, branch: r.vendor_name || null, marginPct: r.margin_percent != null ? Number(r.margin_percent) : null, qty, sell: gross, sellEx: net, cost, tax, discount: Number(l.discountPercent) || 0, lossUnit, loss: round2(lossUnit * qty), floor, raw: r };
  });
  return { lines, total: round2(lines.reduce((s, x) => s + (x.loss || 0), 0)), fromPortal: true, at: Date.now() };
}

function linesFor(order, rows, field) {
  const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
  const byPart = new Map((order.lines || []).map((l) => [String(l.partNo || l.item).toUpperCase(), l]));
  const parts = new Map();
  for (const r of rows) {
    const k = String(r.part_no).toUpperCase();
    if (!parts.has(k)) parts.set(k, []);
    parts.get(k).push(r);
  }
  // THE WHOLE LINE, ONE PER WAREHOUSE (4 Nov, live, ORD-1657: 4 of 300 were in loss,
  // on the last lot. Asked about those 4, the portal priced them on its oldest lot,
  // found no loss, and refused the request every time).
  return [...parts.values()].flatMap((partRows) => {
    const r = partRows[0];
    const l = byPart.get(String(r.part_no).toUpperCase()) || {};
    // With GST always: an ex-GST figure is grossed up, never sent as it is.
    const priceOf = (x) => {
      const tax = Number(x.tax_percent) || Number(l.taxPercent) || 18;
      const ex = Number(x.sale_unit_price_ex_tax) || Number(x.sale_unit_price_net) || 0;
      return x[field] != null ? x[field] : ex ? ex * (1 + tax / 100) : Number(l.rate) || null;
    };
    const raw = l._raw || {};
    const allocs = (raw.allocations || raw.dealers || []).filter((a) => Number(a.qty) > 0);
    const vendors = new Map(); // vendor id (0 = not known) -> { qty, price }
    const at = (id) => {
      if (!vendors.has(id)) vendors.set(id, { allocated: 0, flagged: 0, price: null });
      return vendors.get(id);
    };
    for (const a of allocs) {
      const v = at(Number(a.dealer_id) > 0 ? Number(a.dealer_id) : 0);
      v.allocated += Number(a.qty);
      if (v.price == null && Number(a.price) > 0) v.price = Number(a.price);
    }
    for (const x of partRows) {
      const v = at(Number(x.vendor_id) > 0 ? Number(x.vendor_id) : 0);
      v.flagged += Number(x.quantity) || 0;
      v.price = priceOf(x);
    }
    const inStock = Math.min(Number(l.qty) || 0, Number(l.available) || Number(l.qty) || 0);
    const name = String(r.part_name || l.name || l.partName || r.part_no).split('|')[0].trim().slice(0, 200);
    return [...vendors.entries()].map(([id, v]) => ({
      part_no: r.part_no,
      part_name: name,
      quantity: Math.max(v.allocated, v.flagged, allocs.length ? 0 : inStock) || 1,
      unit_price: round2(v.price),
      // The stock the portal priced the loss on: without it the request was
      // checked against another lot and read "no line below the 2% margin"
      // (17 Oct, ORD-1270, vendor 23 Bijwasan).
      ...(id > 0 ? { vendor_id: id } : {}),
      ...(Number(l.mrp) > 0 ? { mrp: Number(l.mrp) } : {}),
    }));
  });
}

// ONLY THE LOSS PART(S) GO FOR APPROVAL; THE REST WAITS (founder, 20 Oct: "if
// one part are in loss billing then send only that part and after the approval
// bot punch all other remaining part with loss billing order — if loss billing
// rejected by super admin all part order cancelled"). ORD-1316, M/S Car Place:
// the approval created portal order 2653 with the one loss part; the other two
// were never punched.
const normPart = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const inStock = (l) => Math.min(Number(l.qty) || 0, Number(l.available) || 0) > 0;
function splitLoss(order, lossParts) {
  const set = new Set((lossParts || []).map(normPart));
  const all = (order.lines || []).filter((l) => l.source !== 'unidentified' && l.source !== 'unknown');
  return {
    loss: all.filter((l) => set.has(normPart(l.partNo || l.item))),
    rest: all.filter((l) => !set.has(normPart(l.partNo || l.item)) && inStock(l)),
  };
}

// THE WHOLE ORDER IN ONE REQUEST, AS THE PORTAL ITSELF DOES (founder, 20 Oct:
// "in dealer portal order punched under one order id where it has loss
// billing part + part with no loss billing"). The portal's own punch screen
// sends every part of the order as the request's lines — one per warehouse
// allocation: part_no, part_name, quantity, unit_price, mrp, vendor_id — and
// the complete order as order_payload; "Approve & Create Order" then creates
// ONE order with all of them. The loss lines keep the portal's own loss
// prices; the other parts are added here from their allocations.
function otherLines(order, lossParts) {
  const round2 = (v) => Math.round(Number(v) * 100) / 100;
  return splitLoss(order, lossParts).rest.flatMap((l) => {
    const raw = l._raw || {};
    const name = String(raw.part_name || l.partName || l.name || l.partNo).split('|')[0].trim().slice(0, 200);
    const allocs = (raw.allocations || raw.dealers || []).filter((a) => Number(a.qty) > 0);
    if (allocs.length) {
      return allocs.map((a) => ({
        part_no: l.partNo || l.item,
        part_name: name,
        quantity: Number(a.qty),
        unit_price: round2(Number(a.price) || Number(l.rate) || 0),
        ...(Number(a.mrp || l.mrp) > 0 ? { mrp: Number(a.mrp || l.mrp) } : {}),
        ...(Number(a.dealer_id) > 0 ? { vendor_id: Number(a.dealer_id) } : {}),
      }));
    }
    return [{ part_no: l.partNo || l.item, part_name: name, quantity: Math.min(Number(l.qty) || 0, Number(l.available) || Number(l.qty) || 0) || 1, unit_price: round2(Number(l.rate) || 0), ...(Number(l.mrp) > 0 ? { mrp: Number(l.mrp) } : {}) }];
  });
}

// THE LAST WORD TO THE ADMINS, WITH THE REASON (founder, 4 Nov: ORD-1657's message said
// only "check the portal" and the reason was in the log). In plain words, no codes.
function failedText(order, tries, why) {
  const cust = (order.portalCustomer && order.portalCustomer.name) || 'customer';
  const said = why ? require('./portalWhy').plainWhy(why).hi : null;
  return `⚠️ *Loss billing — ${order.id}* · ${cust}\nYe loss billing request Dealer Portal pe approval ke liye nahi ja paayi (${tries} baar try kiya).${said ? `\nWajah: ${said}.` : ''}\nOrder place nahi hua hai — kripya portal pe check kijiye.`;
}

// -> { sent: true, requestNumber } | { placed: true, res } | { sent: false, why }
async function submit(bot, order, opts = {}) {
  if (String(process.env.LOSS_PORTAL || 'true').toLowerCase() === 'false') return { sent: false, why: 'switched off' };
  const portal = require('../integrations/dealerPortal');
  const orders = require('./orders');
  const pc = order.portalCustomer || {};
  if (!pc.buyerId) return { sent: false, why: 'no customer account on the order' };
  // 1. The portal judges the loss itself — unless it already has (a punch it
  // refused with LOSS_BILLING_DETECTED is handed in as opts.refusal).
  let refusal = opts.refusal && opts.refusal.code === 'LOSS_BILLING_DETECTED' ? opts.refusal : null;
  if (!refusal) try {
    // An advance order (customerBot.advanceLoss) is booked as one, not punched.
    const res = order.advance ? await bookAdvance(bot, order) : await orders.confirm(order, { approvedBy: 'portal loss check', lossApprovedBy: 'portal loss check' });
    if (res && (res.soNumber || (res.placed && res.placed.length))) {
      store.log('loss', `${order.id}: the portal took it with no loss approval — placed ${res.soNumber || ''}`);
      return { placed: true, res };
    }
    return { sent: false, why: 'the portal neither placed nor refused it: ' + JSON.stringify(res || {}).slice(0, 120) };
  } catch (e) {
    if (e && e.code === 'LOSS_BILLING_DETECTED') refusal = e;
    else return { sent: false, why: String((e && e.message) || e).slice(0, 200) };
  }
  const rows = lossLinesOf(refusal);
  store.log('loss', `${order.id}: portal LOSS_BILLING_DETECTED — ${JSON.stringify(rows).slice(0, 1500)}`);
  if (!rows.length) return { sent: false, why: 'the portal named no loss lines' };
  // 1b. CREDIT CONTROL FIRST, THE REQUEST HELD (founder, 19 Oct: "before loss
  // billing request goes first check customer credit control and hold the
  // request" — JYOTI LUBRICANTS ORD-1290 / ORD-1294: the portal checks the
  // loss before the credit, so the request went, was approved, and the punch
  // was then refused by credit control). A customer the punch would be
  // refused for is not sent for loss approval: the caller holds the order
  // and tells the agent the credit position (its "credit control" path).
  if (!opts.skipCredit) {
    const cc = await portal.creditControl(pc.buyerId).catch(() => null);
    // Only what is punched counts: a part not in stock (available 0, or "unavailable") is not in the order (live,
    // 30 Nov, ORD-2177 Mahavir automobiles: ₹56,997 to punch, but the ₹48,002 oil not in stock was counted too —
    // "over the credit limit (order Rs.1,04,999, credit free Rs.1,00,000)" — and the approved loss request was held).
    const punched = (l) => {
      const q = Number(l.qty) || 0;
      if (l.source === 'unavailable') return 0;
      if (l.available === undefined || l.available === null || l.available === '') return q;
      return Math.min(q, Math.max(0, Math.floor(Number(l.available) || 0)));
    };
    const value = (order.lines || []).reduce((s, l) => s + (Number(l.rate) || Number(l.price) || 0) * punched(l), 0);
    const room = await require('./payments').creditRoom({ buyerId: pc.buyerId, name: pc.name }, value).catch(() => null);
    const blocked = (cc && cc.allowed === false) || (room && room.ok === false && ['limit', 'credit days', 'advance'].includes(room.why));
    if (blocked) {
      const reasons = cc && cc.allowed === false ? require('./creditBlock').explain(cc) : room && room.why === 'advance' ? [require('./payments').roomText(room, (en) => en)] : [];
      store.log('loss', `${order.id}: credit control would refuse the punch (${room && room.why ? room.why : (cc && (cc.block_reasons || []).join(', ')) || 'credit'}) — loss request held, not sent`);
      return { sent: false, held: true, why: 'credit control: ' + (reasons.join(' ') || (room && room.why === 'limit' ? `over the credit limit (order ${money(value)}, credit free ${money(room.available)})` : 'overdue past the credit days')) };
    }
  }
  // 2. The approval request, with the portal's own prices.
  // ON THE ORDERING AGENT'S OWN LOGIN (founder, 20 Oct: every request showed
  // "By shubhamMaurya" — the shared sales login). An agent whose login the bot
  // does not hold, or a customer's own order, goes on the sales login as before.
  const on = await portal.identityFor(order).catch(() => ({ as: 'sales', userId: null }));
  const as = on && on.as ? on.as : 'sales';
  const userId = Number((on && on.userId) || order.punchUserId || (config.dealerPortal && config.dealerPortal.userId) || 0) || undefined;
  // THE PORTAL'S LINES, NOT OUR PRE-CHECK (live 9 Dec, ORD-2493 REQ-20261209-371E9D: our check flagged SERVO ECSTAR
  // 0W20 as 0.9% under the 2% margin, the portal refused 16510M68K10 × 5 at ₹4.87/pc below cost — and the approver
  // and the agent were shown SERVO, the line the portal never named). What the portal refused is what they read.
  const portalLoss = lossFromRefusal(order, refusal);
  const loss = portalLoss || opts.loss || order.loss || null;
  if (portalLoss) {
    order.lossDetail = { lines: portalLoss.lines.map(({ raw, ...x }) => x), total: portalLoss.total };
    const ours = ((opts.loss || order.loss || {}).lines || []).map((x) => String(x.partNo).toUpperCase()).sort().join(',');
    const theirs = portalLoss.lines.map((x) => String(x.partNo).toUpperCase()).sort().join(',');
    if (ours && ours !== theirs) store.log('loss', `${order.id}: our check named ${ours}, the portal named ${theirs} — the portal's lines are shown`);
  }
  const remarks = `Loss billing on ${order.id} (WhatsApp bot${order.requestedBy ? ', by ' + order.requestedBy : ''}): Loss Billing detected http=400 endpoint=/api/v1/purchase-orders/confirm${loss && loss.total ? ` · bot's figure ${money(loss.total)} below cost` : ''}`;
  let resp = null;
  let lastErr = null;
  const tried = new Set();
  // NO SECOND REQUEST (core/portalQueue): one an earlier try made is found by the order id in its remarks.
  if (order.lossTriedAt) {
    const had = await portal.lossRequestFor(order.id, as).catch(() => null);
    if (had) resp = { request_id: had };
  }
  order.lossTriedAt = order.lossTriedAt || Date.now();
  // The order itself goes with the request, so "Approve & Create Order" creates it.
  const orderPayload = resp ? null : await portal.confirmPayload(order).catch((e) => (store.log('loss', `${order.id}: order payload not built: ` + String((e && e.message) || e).slice(0, 100)), null));
  for (const field of resp ? [] : PRICE_FIELDS) {
    const lines = [...linesFor(order, rows, field), ...otherLines(order, rows.map((r) => r.part_no))];
    const sig = JSON.stringify(lines.map((l) => l.unit_price));
    if (tried.has(sig)) continue;
    tried.add(sig);
    try {
      try {
        resp = await portal.requestLossApproval({ dealerId: Number(pc.buyerId), userId, reason: 'Loss Billing detected', remarks, lines, as, orderPayload });
      } catch (e) {
        // The order attached refused as malformed: the request without it, as before.
        if (orderPayload && e && e.status === 422) {
          store.log('loss', `${order.id}: the portal would not take the order with the request (422) — sent without it`);
          resp = await portal.requestLossApproval({ dealerId: Number(pc.buyerId), userId, reason: 'Loss Billing detected', remarks, lines, as });
          order.lossNoPayload = true;
          break;
        }
        // The agent's login not allowed to ask: the sales login, as before.
        if (as === 'sales' || !(e && (e.status === 401 || e.status === 403))) throw e;
        store.log('loss', `${order.id}: ${as} may not raise the request (${e.status}) — sent on the sales login`);
        resp = await portal.requestLossApproval({ dealerId: Number(pc.buyerId), userId: Number(order.punchUserId || (config.dealerPortal && config.dealerPortal.userId) || 0) || undefined, reason: 'Loss Billing detected', remarks, lines, as: 'sales', orderPayload });
        order.lossAs = 'sales';
      }
      store.log('loss', `${order.id}: approval request accepted with ${field} prices — ${JSON.stringify(resp).slice(0, 400)}`);
      break;
    } catch (e) {
      lastErr = e;
      const msg = String((e && e.message) || e);
      store.log('loss', `${order.id}: approval request refused with ${field} prices — ${msg.slice(0, 200)}`);
      if (!/margin/i.test(msg)) break; // only a price question is worth another try
    }
  }
  if (!resp) return { sent: false, why: 'the portal did not take the approval request: ' + String((lastErr && lastErr.message) || lastErr).slice(0, 200) };
  const data = (resp && (resp.data || resp.request || resp)) || {};
  // The portal answers {message, request_id: 'REQ-…'} (17 Oct, ORD-1270).
  const requestNumber = data.request_number || data.requestNumber || data.request_id || resp.request_id || data.id || resp.request_number || null;
  order.status = 'lossPortal';
  order.approvalKind = 'loss';
  order.lossPortal = { requestNumber, at: Date.now(), lines: rows.map((r) => r.part_no), as: order.lossAs || as, withPayload: Boolean(orderPayload) && !order.lossNoPayload };
  delete order.lossAs;
  delete order.lossNoPayload;
  store.save();
  noteShadow('requested', { order, loss, requestNumber });
  require('./approvalLog').record({ kind: 'order', id: order.id, event: 'requested', by: order.requestedBy ? order.requestedBy + ' (sales team)' : 'bot', customer: pc.name || null, detail: `loss billing — dealer portal approval ${requestNumber || ''}`, amount: loss && loss.total ? Math.round(loss.total) : undefined });
  // 3. Prateek Sir is told; the agent hears where it went.
  const lossBilling = require('./lossBilling');
  const lossRows = loss ? lossBilling.lossRows(loss) : rows.map((r) => `• ${r.part_no} × ${r.quantity}`);
  // ALREADY DECIDED BY HIM ON WHATSAPP (founder, 28 Nov: "tell the truth what happen when prateek sir approve loss
  // billing"): with the Super Admin login the bot approves it on the portal now (customerBot.decideOrder ->
  // decide), and he hears that outcome — not a second "Reply OK" for something he has already approved.
  const okBy = order.lossApprovedBy || null;
  if (okBy && require('../integrations/dealerPortal').hasApprover()) {
    if (bot && bot.tellAgentLossRequest) bot.tellAgentLossRequest(order);
    start(bot);
    if (bot && bot.askRestOnEta) bot.askRestOnEta(order);
    return { sent: true, requestNumber };
  }
  const note = [
    okBy
      ? `🔻 *Loss billing — approved by ${okBy} on WhatsApp; now waiting on the Dealer Portal* (${requestNumber || 'request'})`
      : `🔻 *Loss billing — sent to the Dealer Portal for approval* (${requestNumber || 'request'})`,
    `${order.id} · ${pc.name || 'customer'}${order.requestedBy ? ` · by ${order.requestedBy}` : ''}`,
    '',
    ...lossRows,
    loss ? lossBilling.lossTotal(loss) : null,
    '',
    okBy
      ? `Approve ${requestNumber || 'it'} on the Dealer Portal — the portal then places the order, and the agent gets its number here.`
      : require('../integrations/dealerPortal').hasApprover()
        ? `Press ✅ Approve or ❌ Reject (or reply *OK ${order.id}*) — the bot approves it on the Dealer Portal with your login, the portal places the order, and the agent gets its number. *NO ${order.id} reason* rejects it there. Or decide it on the portal yourself.`
        : 'Approve or reject it on the Dealer Portal; the portal places the order once it is approved, and the agent gets its number.',
  ]
    .filter((x) => x !== null)
    .join('\n');
  // FOR INFORMATION ONLY to the FYI list: the same, without the line meant for the approver (founder, 28 Nov).
  const fyiNote = note.split('\n').slice(0, -1).concat(['Sirf jaankari ke liye — approve / reject Prateek Sir ya Dealer Portal pe hoga.']).join('\n');
  for (const p of Object.keys(lossBilling.approvers(order))) {
    try {
      await require('./escalation').ensureWindow(bot.transport, p, 'Loss billing — details follow', order.id).catch(() => {});
      // WITH ✅ APPROVE / ❌ REJECT BUTTONS (founder, 1 Dec: "why it does not has approve and reject button"):
      // they send "OK ORD-…" / "NO ORD-…", the same as typing it. Only when his OK can be pressed on the portal.
      const buttons = !okBy && require('../integrations/dealerPortal').hasApprover() && typeof bot.transport.sendApproval === 'function';
      if (buttons) await bot.transport.sendApproval(p, note, order.id);
      else await bot.transport.sendText(p, note);
    } catch (e) {
      store.log('loss', `${order.id}: could not tell ${p}: ${String((e && e.message) || e).slice(0, 80)}`);
    }
  }
  require('./fyi').copy(bot.transport, 'Loss billing', fyiNote);
  // An agent told of the loss before it came here hears its request number now.
  if (bot && bot.tellAgentLossRequest) bot.tellAgentLossRequest(order);
  start(bot);
  // The parts not in stock are asked about as an advance order, now — not
  // after the approval (founder, 30 Oct; customerBot.askRestOnEta).
  if (bot && bot.askRestOnEta) bot.askRestOnEta(order);
  return { sent: true, requestNumber };
}

// The request as the portal has it now -> 'APPROVED' | 'REJECTED' | 'PENDING' | null.
// An advance order below cost, tried again (core/portalQueue lossSubmit): booked as an
// advance order. Placed -> the same shape as a punch ({ soNumber }).
async function bookAdvance(bot, order) {
  const portal = require('../integrations/dealerPortal');
  const res = await portal.advanceOrder(portal.advanceOf(order));
  const so = res && (res.unallocatedOrderId || res.soNumber);
  if (so) {
    order.status = 'confirmed';
    order.soNumber = String(so);
    store.save();
    if (order.chatId) await sendAdvancePdf(bot, order, order.chatId, so).catch(() => {});
    if (order.advance && order.advance.customerChat) await tellCustomerBooked(bot, order, so).catch(() => {});
  }
  return so ? { soNumber: so } : res;
}

// The advance order as a PDF (the same one a booking sends), to one chat.
async function sendAdvancePdf(bot, order, chatId, orderNo) {
  if (!chatId) return false;
  const a = order.advance || {};
  return require('./advanceOrders').sendPdf(bot, chatId, { orderNo, ref: a.of || order.id, customer: (order.portalCustomer || {}).name || null, by: order.requestedBy || null, lines: order.lines, etaDate: a.etaDate || null });
}

// The customer's own chat for an advance order: the one it was offered in,
// else — an agent's order (founder, 29 Oct: ORD-1497 / ORD-1505, placed by
// Shubham Maurya, booked with no word to Happening or Mohit Automobile) — the
// account's own number, as for every agent order (bot.customerChatOf).
const customerChatFor = (bot, order) => order.advance.customerChat || (bot && bot.customerChatOf ? bot.customerChatOf(order) : null);

async function tellCustomerBooked(bot, order, orderNo) {
  const advanceOrders = require('./advanceOrders');
  const chat = customerChatFor(bot, order);
  if (!chat) return;
  const o = { orderId: order.advance.of, customerName: (order.portalCustomer || {}).name || null, lines: order.lines, etaDate: order.advance.etaDate };
  await require('./escalation').ensureWindow(bot.transport, String(chat).split('@')[0], 'Advance order booked', o.customerName || 'Order').catch(() => {});
  await require('../integrations/dealerPortal').odooSoOf(orderNo, 2).catch(() => null);
  const text = advanceOrders.bookedText(o, orderNo, require('./lang').for(chat));
  const id = await bot.transport.sendToChat(chat, text);
  if (bot.recordOutgoing) bot.recordOutgoing(chat, id, text);
  await sendAdvancePdf(bot, order, chat, orderNo);
}

async function statusOf(requestNumber, as = 'sales') {
  const portal = require('../integrations/dealerPortal');
  const r = await portal.lossApprovalStatus(requestNumber, as).catch(() => null);
  return r;
}

// forCustomer: [en, hi] for a customer's own chat or group, which never hears of the loss; null: they
// hear nothing. Left out: the words are fit for anyone.
async function tell(bot, chatId, en, hi, forCustomer) {
  if (!chatId) return;
  try {
    let words = [en, hi];
    if (forCustomer !== undefined && !require('./teamNames').isOurs(chatId)) {
      if (!forCustomer) return;
      words = forCustomer;
    }
    const text = require('./lang').for(chatId)(words[0], words[1]);
    const id = await bot.transport.sendToChat(chatId, text);
    if (bot.recordOutgoing) bot.recordOutgoing(chatId, id, text);
  } catch (_) {
    /* told next time they write */
  }
}

// 4. Every order waiting on the portal: approved -> punched; rejected -> told.
// CANCELLED WHILE THE PORTAL HOLDS ITS REQUEST (founder, 3 Nov, Seema Pandey, ORD-1629:
// "cancle kar dgye" got "cart cancel kar diya", and REQ-20261103-FE46C4 stayed open, so an
// approval would have made the order). We cannot withdraw a request on the portal: the
// approvers are told to reject it, and if it is approved anyway the order it makes is taken
// back. Watched for a week.
const WITHDRAWN_WATCH_MS = 7 * 24 * 60 * 60 * 1000;

async function toApprovers(bot, order, text) {
  for (const p of Object.keys(require('./lossBilling').approvers(order))) {
    try {
      await require('./escalation').ensureWindow(bot.transport, p, 'Loss billing — details follow', order.id).catch(() => {});
      await bot.transport.sendText(p, text);
    } catch (e) {
      store.log('loss', `${order.id}: could not tell ${p}: ${String((e && e.message) || e).slice(0, 80)}`);
    }
  }
  require('./fyi').copy(bot.transport, 'Loss billing', text);
}

async function withdraw(bot, order, by) {
  const pc = order.portalCustomer || {};
  require('./orders').cancel(order);
  order.lossPortal.withdrawn = { at: Date.now(), by: by || null };
  noteShadow('live_withdrawn', { order });
  store.save();
  store.log('loss', `${order.id}: cancelled by ${by || 'them'} while ${order.lossPortal.requestNumber || 'its request'} is open on the portal`);
  require('./approvalLog').record({ kind: 'order', id: order.id, event: 'cancelled', by: by || 'bot', customer: pc.name || null, detail: 'loss billing request open on the portal' });
  await toApprovers(bot, order, `🚫 *Loss billing — order cancelled, please reject the request* (${order.lossPortal.requestNumber || 'request'})\n${order.id} · ${pc.name || 'customer'}${by ? ` · cancelled by ${by}` : ''}\n\nReject it on the Dealer Portal. If it is approved, the bot cancels the order it makes.`);
  start(bot);
}

async function pollWithdrawn(bot) {
  const portal = require('../integrations/dealerPortal');
  const list = store.orders().filter((o) => o.status === 'cancelled' && o.lossPortal && o.lossPortal.withdrawn && !o.lossPortal.withdrawn.closed);
  for (const order of list) {
    const lp = order.lossPortal;
    const close = () => {
      lp.withdrawn.closed = Date.now();
      store.save();
    };
    if (Date.now() - lp.withdrawn.at > WITHDRAWN_WATCH_MS) {
      close();
      continue;
    }
    if (!lp.requestNumber) {
      lp.requestNumber = (await portal.lossRequestFor(order.id, lp.as || 'sales').catch(() => null)) || null;
      if (!lp.requestNumber) continue;
      store.save();
    }
    const st = await statusOf(lp.requestNumber, lp.as || 'sales');
    if (!st || st.status === 'PENDING') continue;
    if (st.status === 'REJECTED' || st.status === 'CANCELLED') {
      store.log('loss', `${order.id}: cancelled, and ${lp.requestNumber} was ${st.status === 'CANCELLED' ? 'cancelled on the portal' : 'rejected'}: nothing more to do`);
      close();
      continue;
    }
    // Approved: the order the portal made, never one the bot placed for someone since.
    const made = await portal.punchedAlready(order, (lp.at || Date.now()) - 5 * 60 * 1000).catch(() => null);
    if (!made || store.orders().some((o) => o.id !== order.id && String(o.soNumber || '') === made)) continue;
    const pc = order.portalCustomer || {};
    try {
      await portal.cancelOrder(made, order);
      store.log('loss', `${order.id}: cancelled, ${lp.requestNumber} approved anyway: portal order ${made} taken back`);
      close();
      await toApprovers(bot, order, `🚫 ${order.id} · ${pc.name || 'customer'}: it was cancelled, and ${lp.requestNumber} was approved after that. The bot cancelled portal order ${made}.`);
      await tell(bot, order.chatId, `${order.id} (${pc.name || ''}): the request was approved after you cancelled, so the order it made (${made}) was cancelled too. Nothing is ordered.`, `${order.id} (${pc.name || ''}): aapke cancel ke baad request approve ho gayi thi, isliye uska order (${made}) bhi cancel kar diya. Koi order nahi laga.`);
    } catch (e) {
      store.log('loss', `${order.id}: portal order ${made} could not be taken back: ${String((e && e.message) || e).slice(0, 120)}`);
      close();
      await toApprovers(bot, order, `⚠️ ${order.id} · ${pc.name || 'customer'}: it was cancelled, but ${lp.requestNumber} was approved and made portal order ${made}, which the bot could not cancel. Please cancel order ${made} on the Dealer Portal.`);
    }
  }
}

async function poll(bot) {
  await pollWithdrawn(bot).catch((e) => store.log('loss', 'cancelled requests not read: ' + String((e && e.message) || e).slice(0, 120)));
  // A request sent before its number was read (17 Oct, ORD-1270): found on
  // the portal by the order id in its remarks, and kept.
  for (const o of store.orders().filter((x) => x.status === 'lossPortal' && x.lossPortal && !x.lossPortal.requestNumber)) {
    const found = await require('../integrations/dealerPortal').lossRequestFor(o.id, o.lossPortal.as || 'sales').catch(() => null);
    if (found) {
      o.lossPortal.requestNumber = found;
      store.save();
      store.log('loss', `${o.id}: portal request ${found} found by its remarks`);
    }
  }
  const waiting = store.orders().filter((o) => o.status === 'lossPortal' && o.lossPortal && o.lossPortal.requestNumber);
  let moved = 0;
  for (const order of waiting) {
    const st = await statusOf(order.lossPortal.requestNumber, order.lossPortal.as || 'sales');
    if (!st || st.status === 'PENDING') continue;
    const pc = order.portalCustomer || {};
    if (st.status === 'REJECTED') {
      noteShadow('live_rejected', { order, why: st.why });
      // The whole order goes — the loss part(s) and every part held with them.
      order.status = 'rejected';
      store.save();
      require('./approvalLog').record({ kind: 'order', id: order.id, event: 'rejected', by: 'Dealer Portal (loss billing)', customer: pc.name || null });
      const req = order.lossPortal.requestNumber || '';
      require('./lossBilling').tellDecision(bot.transport, order, `❌ Loss billing rejected on the Dealer Portal — ${order.id} · ${pc.name || 'customer'}${req ? ' (' + req + ')' : ''}${st.why ? ': ' + st.why : ''}. Nothing was placed.`);
      await tell(bot, order.chatId, `❌ Loss billing ${req} was rejected on the Dealer Portal${st.why ? ': ' + st.why : ''} — the whole ${pc.name || ''} order (every part) is cancelled; nothing was placed.`, `❌ Loss billing ${req} Dealer Portal pe reject ho gaya${st.why ? ': ' + st.why : ''} — ${pc.name || ''} ka poora order (saare parts) cancel kar diya; kuch punch nahi hua.`, ['Your order could not be placed just now — our team will talk to you about it.', 'Aapka order abhi place nahi ho paya — hamari team aapse baat karegi.']);
      moved++;
      continue;
    }
    // AN OLD REQUEST IS LEFT ALONE (founder, 3 Nov: "don't order older order"; live, ORD-1309
    // of 20 Oct still tried to punch its other parts every 10 minutes): nothing punched,
    // nobody messaged. Whoever wants it orders it afresh.
    if (Date.now() - (order.lossPortal.at || 0) > TOO_OLD_MS) continue;
    // CANCELLED ON THE PORTAL IS NOT APPROVED (founder, 12 Nov: "customer testing advance order was cancelled on
    // dealer portal and but bot show approve"; live, ORD-1778-ADV: the portal closed REQ-20261112-FB1DAF itself as a
    // false loss and made order 3705, and the agent heard "loss billing approve ho gaya"). The order the portal made,
    // if any, is found and confirmed as for an approval, and they hear that there was no loss and the order is placed;
    // none after half an hour: the order is closed and they hear nothing was placed. The bot never books one itself.
    const closed = st.status === 'CANCELLED';
    if (st.status === 'APPROVED' || closed) {
      if (!closed) noteShadow('live_approved', { order });
      else if (!order.lossPortal.closedSeen) store.log('loss', `${order.id}: ${order.lossPortal.requestNumber} cancelled on the portal${st.why ? ' (' + String(st.why).slice(0, 100) + ')' : ''} — looking for the order it made`);
      if (closed) order.lossPortal.closedSeen = order.lossPortal.closedSeen || Date.now();
      // APPROVED: THE PORTAL CREATES THE ORDER ("Approve & Create Order", from
      // the request's order_payload). The bot finds it — a punch of its own is
      // always taken for a new loss (20 Oct, ORD-1316) — confirms it and tells
      // the agent with its order and SO numbers.
      const portal = require('../integrations/dealerPortal');
      order.lossPortal.approvedAt = order.lossPortal.approvedAt || Date.now();
      const parts = splitLoss(order, order.lossPortal.lines);
      // The order the portal created holds the loss part(s): matched on those.
      const since = (order.lossPortal.at || Date.now()) - 5 * 60 * 1000;
      // One order with every part (the request carried them all), as the portal makes it.
      if (!order.lossPortal.lossOrder && parts.rest.length) {
        const whole = await portal.punchedAlready(order, since).catch(() => null);
        if (whole) {
          order.lossPortal.lossOrder = whole;
          order.lossPortal.restOrder = 'in ' + whole; // nothing left to punch
          store.save();
          await portal.confirmSO(whole, order).catch(() => null);
          store.log('loss', `${order.id}: approved — the portal created order ${whole} with every part`);
        }
      }
      let made = order.lossPortal.lossOrder || (await portal.punchedAlready({ ...order, lines: parts.loss }, since).catch(() => null));
      // AN ADVANCE ORDER ALREADY ON THE PORTAL FOR THIS ORDER, made before the
      // request (founder, 29 Oct, live: ORD-1497-ADV approved at 17:55 while
      // portal order 3080, remarks "… on WhatsApp (ORD-1497)", was made at
      // 17:42 — too early for the time match, and the bot was about to book a
      // second one). Found by its own order id in the remarks, never booked twice.
      if (!made && order.advance) {
        const ids = [order.id, order.advance.of].filter(Boolean);
        const rows = await portal.recentOrders(pc.name || '', { limit: 10 }).catch(() => []);
        const hit = (rows || []).find((r) => ids.some((id) => new RegExp('\\(' + id.replace(/[-]/g, '\\-') + '\\)').test(String(r.remarks || ''))) && !/cancel/i.test(String(r.status || '')));
        if (hit) {
          made = String(hit.order_id);
          order.lossPortal.lossOrder = made;
          order.lossPortal.restOrder = 'in ' + made;
          store.save();
          store.log('loss', `${order.id}: approved — advance order ${made} is already on the portal (remarks name ${ids.join(' / ')}), not booked again`);
        }
      }
      // AN ADVANCE ORDER MUST BE PUNCHED ONCE APPROVED (founder, 29 Oct). The
      // portal makes it from the request; when it has not (no order attached,
      // or none after half an hour), the bot books it itself, once.
      if (!made && !closed && order.advance && !order.lossPortal.selfBooked && (!order.lossPortal.withPayload || Date.now() - order.lossPortal.approvedAt >= 30 * 60 * 1000)) {
        order.lossPortal.selfBooked = Date.now();
        store.save();
        try {
          const res = await portal.advanceOrder(portal.advanceOf(order));
          made = res && (res.unallocatedOrderId || res.soNumber) ? String(res.unallocatedOrderId || res.soNumber) : null;
          if (made) {
            order.lossPortal.lossOrder = made;
            order.lossPortal.restOrder = 'in ' + made; // every part in it
            store.save();
            store.log('loss', `${order.id}: approved — the portal made no order, the bot booked advance order ${made}`);
          }
        } catch (e) {
          store.log('loss', `${order.id}: approved, but the bot's own advance booking was refused: ` + String((e && e.message) || e).slice(0, 160));
        }
      }
      if (made) {
        if (!order.lossPortal.lossOrder) {
          order.lossPortal.lossOrder = made;
          store.save();
          await portal.confirmSO(made, order).catch(() => null); // already confirmed by the portal is fine
          store.log('loss', closed ? `${order.id}: cancelled on the portal as no loss — the portal created order ${made}` : `${order.id}: approved on the portal — the portal created order ${made} for the loss part(s)`);
        }
        // THE REST OF THE ORDER, punched now on the agent's login (once).
        let restSo = order.lossPortal.restOrder || null;
        if (parts.rest.length && !restSo) {
          try {
            const res = order.advance ? await portal.advanceOrder(portal.advanceOf(order, parts.rest)) : await portal.confirm({ ...order, lines: parts.rest });
            if (order.advance && res) res.soNumber = res.unallocatedOrderId || res.soNumber;
            restSo = res && (res.soNumber || ((res.placed || [])[0] || {}).soNumber);
            if (restSo) {
              order.lossPortal.restOrder = String(restSo);
              store.save();
              await portal.confirmSO(restSo, order).catch(() => null);
              store.log('loss', `${order.id}: the other ${parts.rest.length} part(s) punched as order ${restSo}`);
            }
          } catch (e) {
            // Tried again next round; the approvers and the agent hear once.
            store.log('loss', `${order.id}: the other parts not punched yet: ` + String((e && e.message) || e).slice(0, 160));
            if (!order.lossPortal.toldRest) {
              order.lossPortal.toldRest = true;
              store.save();
              const why = require('./portalWhy').plainWhy(e).en;
              const lb = require('./lossBilling');
              const partly = `⚠️ ${order.id} (${pc.name || ''}) — loss part approved and placed (order ${made}), but the other ${parts.rest.length} part(s) could not be punched yet: ${why}. The bot keeps trying.`;
              for (const p of Object.keys(lb.approvers())) await bot.transport.sendText(p, partly).catch(() => {});
              require('./fyi').copy(bot.transport, 'Loss billing', partly);
            }
            continue;
          }
        }
        if (String(restSo || '').startsWith('in ')) restSo = null; // all in one order
        order.status = 'confirmed';
        order.soNumber = [made, restSo].filter(Boolean).join(',');
        store.save();
        const lossLabel = await require('./cartDraft').labelOf([made]).catch(() => 'Order ' + made);
        const restLabel = restSo ? await require('./cartDraft').labelOf([restSo]).catch(() => 'Order ' + restSo) : null;
        const oneOrder = !restSo && parts.rest.length > 0;
        require('./lossBilling').tellDecision(bot.transport, order, closed ? `✅ ${order.id} · ${pc.name || 'customer'}: no loss after all — the portal closed the loss request and placed order ${order.soNumber}.` : `✅ Loss billing approved on the Dealer Portal — ${order.id} · ${pc.name || 'customer'}, order ${order.soNumber} placed.`);
        require('./approvalLog').record({ kind: 'order', id: order.id, event: closed ? 'placed' : 'approved', by: closed ? 'Dealer Portal (loss request cancelled, order made)' : 'Dealer Portal (loss billing)', customer: pc.name || null });
        // An advance order: its PDF to the agent who placed it; the customer
        // hears it is booked (with the PDF) - never the loss.
        if (order.advance) await sendAdvancePdf(bot, order, order.chatId, order.soNumber).catch(() => {});
        // They said no while it waited (core/advanceNo): a person decides, and they are not told it is booked.
        const saidNo = order.advance && order.advance.customerNo;
        if (saidNo) await toApprovers(bot, order, `⚠️ ${order.id} · ${pc.name || 'customer'}: approved, and the portal made order ${order.soNumber}. But ${saidNo.by || 'the customer'} wrote "${saidNo.said}" while it waited, so they have NOT been told it is booked. Please keep it or cancel it.`).catch(() => {});
        else if (order.advance && customerChatFor(bot, order)) await tellCustomerBooked(bot, order, order.soNumber).catch(() => {});
        const reqNo = order.lossPortal.requestNumber || '';
        if (closed)
          await tell(
            bot,
            order.chatId,
            `✅ No loss after all — the Dealer Portal closed loss request ${reqNo} itself, and ${pc.name || ''}'s order is placed: ${[lossLabel, restLabel].filter(Boolean).join(', ')}.`,
            `✅ Loss nahi tha — Dealer Portal ne loss request ${reqNo} khud band kar di, aur ${pc.name || ''} ka order place ho gaya: ${[lossLabel, restLabel].filter(Boolean).join(', ')}.`,
            order.advance ? null : [`✅ Your order is placed: ${[lossLabel, restLabel].filter(Boolean).join(', ')}.`, `✅ Aapka order place ho gaya: ${[lossLabel, restLabel].filter(Boolean).join(', ')}.`],
          );
        else await tell(
          bot,
          order.chatId,
          oneOrder ? `✅ Loss billing approved on the Dealer Portal — ${pc.name || ''} order placed with every part: ${lossLabel}.` : `✅ Loss billing approved on the Dealer Portal — ${pc.name || ''} order placed:\n• ${lossLabel} (loss billing part)${restLabel ? '\n• ' + restLabel + ' (the other ' + parts.rest.length + ' part' + (parts.rest.length === 1 ? '' : 's') + ')' : ''}`,
          oneOrder ? `✅ Dealer Portal pe loss billing approve ho gaya — ${pc.name || ''} ka poora order (saare parts) ek hi order mein place ho gaya: ${lossLabel}.` : `✅ Dealer Portal pe loss billing approve ho gaya — ${pc.name || ''} ka order place ho gaya:\n• ${lossLabel} (loss billing wala part)${restLabel ? '\n• ' + restLabel + ' (baaki ' + parts.rest.length + ' part)' : ''}`,
          order.advance ? null : [`✅ Your order is placed: ${[lossLabel, restLabel].filter(Boolean).join(', ')}.`, `✅ Aapka order place ho gaya: ${[lossLabel, restLabel].filter(Boolean).join(', ')}.`],
        );
        // THE CONFIRMED SO PDF, as any punched order gets it (founder, 31 Oct:
        // "the order agent punch his so pdf not sent why ?" — Rahul Sinha's
        // Mangla Motors order 3172 came through loss billing and only the
        // words above went). To the agent's chat, and on to the customer's
        // group / the customer and their agent (soReview → customerDocs).
        if (!order.advance && order.chatId) {
          await require('./soReview')
            ._sendPdfs(bot, order.chatId, { orderIds: [made, restSo].filter(Boolean), customerName: pc.name || '', portalCustomer: pc }, require('./lang').for(order.chatId), 'confirmed')
            .catch((e) => store.log('loss', `${order.id}: SO PDF not sent: ` + String((e && e.message) || e).slice(0, 120)));
        }
        moved++;
        continue;
      }
      // Not there yet: given half an hour (when the order went with the
      // request); then the approvers and the agent are told plainly.
      store.save();
      if (closed) {
        if (Date.now() - order.lossPortal.closedSeen < 30 * 60 * 1000) continue;
        const reqNo = order.lossPortal.requestNumber || '';
        order.status = 'cancelled';
        store.save();
        require('./approvalLog').record({ kind: 'order', id: order.id, event: 'cancelled', by: 'Dealer Portal (loss request cancelled)', customer: pc.name || null });
        store.log('loss', `${order.id}: ${reqNo} cancelled on the portal and no order made — closed`);
        const lb = require('./lossBilling');
        const words = `⚠️ ${order.id} (${pc.name || ''}) — loss request ${reqNo} was cancelled on the Dealer Portal${st.why ? ': ' + String(st.why).slice(0, 160) : ''}. No order was placed.`;
        for (const p of Object.keys(lb.approvers())) await bot.transport.sendText(p, words).catch(() => {});
        require('./fyi').copy(bot.transport, 'Loss billing', words);
        await tell(bot, order.chatId, `${order.id} (${pc.name || ''}): the loss request ${reqNo} was cancelled on the Dealer Portal — no order was placed. Send the parts again if they still want them.`, `${order.id} (${pc.name || ''}): loss request ${reqNo} Dealer Portal pe cancel ho gayi — koi order place nahi hua. Parts abhi bhi chahiye to dobara bhejiye.`, null);
        moved++;
        continue;
      }
      if (order.lossPortal.withPayload && Date.now() - order.lossPortal.approvedAt < 30 * 60 * 1000) continue;
      if (!order.lossPortal.toldStuck) {
        order.lossPortal.toldStuck = true;
        store.save();
        const lb = require('./lossBilling');
        const noOrder = `⚠️ ${order.id} (${pc.name || ''}) — loss billing is approved on the portal (${order.lossPortal.requestNumber}), but no order was created from it. Please create the order on the Dealer Portal.`;
        for (const p of Object.keys(lb.approvers())) await bot.transport.sendText(p, noOrder).catch(() => {});
        require('./fyi').copy(bot.transport, 'Loss billing', noOrder);
        await tell(bot, order.chatId, `${order.id} (${pc.name || ''}): loss billing is approved on the Dealer Portal, but the order is not created there yet — Prateek Sir has been told.`, `${order.id} (${pc.name || ''}): Dealer Portal pe loss billing approve ho gaya, par order abhi wahan bana nahi — Prateek Sir ko bata diya hai.`, null);
      }
      continue;
    }
  }
  return moved;
}

// PRATEEK SIR'S YES OR NO, CARRIED OUT ON THE PORTAL (founder, 28 Nov: "if i give bot super admin login of prateek sir
// and as prateek sir approve loss billing … using super admin login bot do the task"). He answers on WhatsApp ("OK
// ORD-…", "NO ORD-… rate galat hai", or in his own words through decide_request); the bot presses the portal's own
// Approve or Reject on the Super Admin login. What follows is what a portal approval always brings (poll): the order
// the portal made is found and confirmed, or the rejection is told. -> { done, en, hi } for the approver.
async function decide(bot, order, { yes, why = '', who = '' } = {}) {
  const portal = require('../integrations/dealerPortal');
  const req = order && order.lossPortal && order.lossPortal.requestNumber;
  const pc = (order && order.portalCustomer) || {};
  if (!req) return { done: false, en: `${order.id}: its Dealer Portal request number is not known yet — please decide it on the portal.`, hi: `${order.id}: Dealer Portal request number abhi pata nahi — portal pe hi decide kar dijiye.` };
  if (!portal.hasApprover()) return { done: false, en: `${order.id} (${req}) can be decided only on the Dealer Portal for now.`, hi: `${order.id} (${req}) abhi sirf Dealer Portal pe hi approve/reject ho sakta hai.` };
  try {
    await portal.reviewLossRequest(req, yes ? 'approve' : 'reject', why);
  } catch (e) {
    const msg = String((e && e.message) || e);
    store.log('loss', `${order.id}: ${req} not ${yes ? 'approved' : 'rejected'} on the portal for ${who || 'the approver'}: ${msg.slice(0, 200)}`);
    // Already decided there (by hand, or a second "OK"): the watch reads where it stands.
    // AN ERROR REPLY IS NOT A NO (founder, 28 Nov: "check loss billing approval is it punch direct?"; live, ORD-2153,
    // REQ-20261128-983FEC: approve answered HTTP 500, yet the portal had approved it and made order 4675 / SO 238795 —
    // and Prateek Sir was told "approve nahi ho paya"). The request is read back: what the portal shows decides.
    const want0 = yes ? 'APPROVED' : 'REJECTED';
    const back = await portal.lossApprovalStatus(req, 'approver').catch(() => null);
    if (back && back.status === want0) {
      store.log('loss', `${order.id}: ${req} — the portal answered an error but shows ${back.status}: taken as done`);
      return finish(bot, order, { yes, why, who, req, pc, st: back });
    }
    if (/already processed/i.test(msg)) {
      poll(bot).catch(() => {});
      return { done: false, en: `${order.id} (${req}) is already decided on the Dealer Portal.`, hi: `${order.id} (${req}) Dealer Portal pe pehle hi decide ho chuka hai.` };
    }
    poll(bot).catch(() => {});
    return { done: false, en: `${order.id} (${req}) could not be ${yes ? 'approved' : 'rejected'} on the Dealer Portal just now — please do it there.`, hi: `${order.id} (${req}) abhi Dealer Portal pe ${yes ? 'approve' : 'reject'} nahi ho paya — portal pe kar dijiye.` };
  }
  // ONLY WHAT THE PORTAL SHOWS (founder, 28 Nov: "fix everything for loss billing also" — a discount answered OK on the
  // portal yet stayed PENDING, and the bot said "live"): the request is read back before he is told it is done.
  const want = yes ? 'APPROVED' : 'REJECTED';
  const st = await portal.lossApprovalStatus(req, 'approver').catch(() => null);
  return finish(bot, order, { yes, why, who, req, pc, st, want });
}

// What follows a decision the portal shows: recorded, the order read at once, and the approver told.
async function finish(bot, order, { yes, why = '', who = '', req, pc, st, want = yes ? 'APPROVED' : 'REJECTED' }) {
  if (!st || (st.status !== want && st.status !== 'CANCELLED')) {
    store.log('loss', `${order.id}: ${req} ${yes ? 'approve' : 'reject'} sent for ${who || 'the approver'}, but the portal shows ${st ? st.status : 'nothing'} — not taken as done`);
    poll(bot).catch(() => {});
    return {
      done: false,
      en: `${order.id} (${req}): the Dealer Portal did not confirm it as ${yes ? 'approved' : 'rejected'} — please ${yes ? 'approve' : 'reject'} it there.`,
      hi: `${order.id} (${req}): Dealer Portal ne abhi ${yes ? 'approve' : 'reject'} confirm nahi kiya — portal pe ${yes ? 'approve' : 'reject'} kar dijiye.`,
    };
  }
  // Approved, but the portal could not make the order from it (execution_error): said plainly, nothing backend.
  const failed = yes && st.raw && (st.raw.execution_error || /FAIL|ERROR/i.test(String(st.raw.execution_status || '')));
  order.lossPortal.decidedBy = who || null;
  order.lossPortal.decidedAt = Date.now();
  store.save();
  store.log('loss', `${order.id}: ${req} ${yes ? 'approved' : 'rejected'} on the portal for ${who || 'the approver'} — confirmed ${st.status}${failed ? ', but no order made: ' + String(st.raw.execution_error || st.raw.execution_status).slice(0, 160) : ''}${why ? ' (' + why.slice(0, 80) + ')' : ''}`);
  if (failed) {
    setTimeout(() => poll(bot).catch(() => {}), 15 * 1000).unref?.();
    return {
      done: true,
      en: `✅ ${order.id} (${req}) approved on the Dealer Portal, but the portal could not create the order from it — please create it there.`,
      hi: `✅ ${order.id} (${req}) Dealer Portal pe approve ho gaya, par portal order nahi bana paya — wahan order bana dijiye.`,
    };
  }
  require('./approvalLog').record({ kind: 'order', id: order.id, event: yes ? 'approved' : 'rejected', by: `${who || 'approver'} (WhatsApp → Dealer Portal)`, customer: pc.name || null, detail: `loss billing ${req}` });
  // The portal makes the order now: read it straight away, not in ten minutes.
  setTimeout(() => poll(bot).catch((e) => store.log('loss', 'watch after a decision failed: ' + String((e && e.message) || e).slice(0, 120))), 15 * 1000).unref?.();
  return yes
    ? { done: true, en: `✅ ${order.id} (${req}) approved on the Dealer Portal — ${pc.name || 'the customer'}'s order is being placed; the agent gets its number.`, hi: `✅ ${order.id} (${req}) Dealer Portal pe approve kar diya — ${pc.name || 'customer'} ka order place ho raha hai; agent ko number mil jayega.` }
    : { done: true, en: `❌ ${order.id} (${req}) rejected on the Dealer Portal — nothing is placed; the agent is told.`, hi: `❌ ${order.id} (${req}) Dealer Portal pe reject kar diya — kuch place nahi hoga; agent ko bata diya jayega.` };
}

function start(bot) {
  if (timer || process.env.NODE_ENV === 'test') return;
  timer = setInterval(() => poll(bot).catch((e) => store.log('loss', 'poll failed: ' + String((e && e.message) || e).slice(0, 100))), EVERY_MS);
  if (timer.unref) timer.unref();
}

module.exports = { failedText, submit, poll, start, statusOf, withdraw, decide, lossFromRefusal, _lossLinesOf: lossLinesOf, _linesFor: linesFor };
