'use strict';
// ORDER UPDATES, SENT BY THEMSELVES (founder, 20 Oct: automatic status
// updates — the customer on dispatch and on delivery, the agent once a day).
//
//   - Every 15 minutes (founder, 29 Oct; ORDER_UPDATES_EVERY_MIN) the bot's own punched orders of the last 14 days are
//     read from the Dealer Portal's live tracker (customerLookup.liveStage).
//   - The BILL (founder, 29 Oct): once the confirmed invoice is made, its PDF
//     goes to the customer by itself, once — or, outside their 24-hour
//     window, the template says it is ready and the PDF goes when they write.
//   - The CUSTOMER hears two things per order, once each: dispatched (with
//     the bill and the transporter) and delivered. Packing and picking are not
//     sent — they change all day.
//   - Inside the customer's 24-hour window it is a plain text (free); outside
//     it, the approved order_update template carries the update itself
//     ("Update on your order {{1}} :{{2}}") — a text after a template would
//     be refused (131047), so the template IS the message.
//   - An order seen for the first time is only noted: orders already
//     delivered before this ran are never announced.
//   - The AGENT who punched it gets one summary at 6 pm (scheduler): what was
//     dispatched and delivered today, and what is packed and waiting.
const config = require('../config');
const store = require('../store');
const chatState = require('./chatState');

// Every 15 minutes (founder, 29 Oct: "bot check dealer portal in 15 min for invoice of customer"); was 30.
const EVERY_MS = Math.max(5, Number(process.env.ORDER_UPDATES_EVERY_MIN) || 15) * 60 * 1000;
const WINDOW_DAYS = 14;
const seen = chatState.slot('orderUpdates.seen', { maxAgeMs: 30 * 24 * 60 * 60 * 1000 }); // soNumber -> { stage, at, sent: { dispatched, delivered }, orderId, agent, customer, invoiceNo, on }
const heldForAgent = chatState.slot('orderUpdates.held', { maxAgeMs: 20 * 60 * 60 * 1000 }); // agent phone -> [text]
// THE BILL, TO THE CUSTOMER, BY ITSELF (founder, 29 Oct: "bot always send
// invoice to customer order when it made"). Bills a customer could not be
// sent (their 24-hour window shut) wait here until they write.
const billsHeld = chatState.slot('orderUpdates.bills', { maxAgeMs: 14 * 24 * 60 * 60 * 1000 }); // customer phone (10) -> [{ so, invoiceNo, odoo }]

// The confirmed bill as a PDF to the customer's chat. -> true when sent.
async function sendBill(bot, phone, b, chat) {
  const pdf = await require('../integrations/dealerPortal').invoicePdf(b.so, { confirmedOnly: true }).catch(() => null);
  if (!pdf || !bot.transport.sendDocument) return false;
  const title = ['Bill', b.invoiceNo, '- Order', b.so].filter(Boolean).join(' ').replace(/[\\/:*?"<>|]+/g, ' ');
  const id = await bot.transport.sendDocument(chat || phone + '@cloud', pdf, title + '.pdf', 'application/pdf', `🧾 Aapka bill ${b.invoiceNo || ''} — Order ${b.so}${b.odoo ? ' · SO ' + b.odoo : ''}`.replace(/\s+/g, ' '));
  // A GROUP THAT REFUSED IT (30 Oct, live: Whapi "trial version limit exceeded",
  // HTTP 402) answers nothing: not sent, so tellBill goes on to the customer's
  // own number instead of marking the bill sent.
  if (chat && !id) {
    store.log('order-updates', `SO ${b.so}: bill NOT posted in the group ${chat} — the group number refused it`);
    return false;
  }
  store.log('order-updates', `SO ${b.so}: bill ${b.invoiceNo || ''} sent to ${chat ? 'the group ' + chat : '+' + phone}`);
  return true;
}

// The bill is made: inside their 24-hour window the PDF goes now; outside it
// the order_update template says it is ready and the PDF waits until they
// write (a file outside the window is refused). -> true when told either way.
const billRetrying = new Set(); // orders whose bill waits for a retry in the group
async function tellBill(bot, phone, b) {
  return require('./takeover').asOrderDocs(() => tellBillNow(bot, phone, b));
}
async function tellBillNow(bot, phone, b) {
  if (!bot || !bot.transport) return false;
  // THE CUSTOMER'S OWN GROUP, WHEN THEY HAVE ONE (founder, 29 Oct: "bot send
  // invoice pdf too"): the group number posts a file at any hour, so the PDF
  // itself goes there — no 24-hour window, no template — and nothing more is
  // sent 1:1.
  const group = b.buyerId ? require('./groupCustomer').groupFor(b.buyerId) : null;
  if (group) {
    // One try at a time per order: a retry already waiting answers for this call too.
    if (!b._tries && billRetrying.has(String(b.so))) return false;
    try {
      if (await sendBill(bot, '', b, group)) {
        billRetrying.delete(String(b.so));
        // Sent by a retry: marked on the order, so the next stage does not post it again.
        const rec = b._tries ? seen.get(String(b.so)) : null;
        if (rec) seen.set(String(b.so), { ...rec, sent: { ...(rec.sent || {}), bill: Date.now() } });
        return true;
      }
    } catch (e) {
      store.log('order-updates', `SO ${b.so}: bill NOT posted in the group ${group}: ` + String((e && e.message) || e).slice(0, 120));
    }
    // A CUSTOMER WITH A GROUP HEARS ONLY THERE (founder, 23 Nov: "if customer has group and bot send update everything
    // there then why it also send on customer personal number" — live: M/S Car Shoppe's bill for 4033 and Five Star's
    // for 4126: the portal had no bill PDF yet (502), so the group post failed and the bill went 1:1 as a template).
    // Not sent now: tried again in the group after 2, 10 and 30 minutes, and never 1:1.
    const tries = (b._tries || 0) + 1;
    const wait = [2, 10, 30][tries - 1];
    if (wait) {
      billRetrying.add(String(b.so));
      const t = setTimeout(() => tellBill(bot, phone, { ...b, _tries: tries }).catch(() => false), wait * 60 * 1000);
      if (t.unref) t.unref();
      store.log('order-updates', `SO ${b.so}: bill not posted in the group yet — tried again there in ${wait} min, nothing sent 1:1`);
    } else {
      billRetrying.delete(String(b.so));
      // Kept and sent once the group number works again (core/groupRetry, 14 Dec).
      if (!b._retry) {
        store.log('order-updates', `SO ${b.so}: bill still not posted in the group after 3 tries — nothing sent 1:1, kept to post when the group number works`);
        const { _tries, _retry, ...keep } = b;
        require('./groupRetry').add('bill:' + b.so, 'bill', { phone, b: keep }, `SO ${b.so}: bill ${b.invoiceNo || ''} to ${group}`);
      }
    }
    return false;
  }
  // NO GROUP: THEIR AGENT GETS THE BILL TOO (founder, 30 Oct: "if customer has
  // no any group send him in personal msg and his agent"). Once (core/customerDocs);
  // the customer's own copy goes below, as before.
  if (b.buyerId) {
    await require('./customerDocs')
      .share(bot, { key: 'bill:' + b.so, buyerId: b.buyerId, firm: b.firm || '', make: { kind: 'bill', so: b.so, invoiceNo: b.invoiceNo, odoo: b.odoo }, label: `Bill ${b.invoiceNo || ''} (Order ${b.so})`.replace(/\s+/g, ' '), have: [phone], noGroup: true })
      .catch((e) => store.log('order-updates', `SO ${b.so}: bill not sent to the agent: ` + String((e && e.message) || e).slice(0, 100)));
  }
  if (!phone) return false;
  const esc = require('./escalation');
  try {
    if (esc.windowOpen && esc.windowOpen(phone)) return await sendBill(bot, phone, b);
    // OUTSIDE THE WINDOW, THE PDF IN A TEMPLATE (founder, 29 Oct: "send invoice
    // too"): BILL_TEMPLATE (default "invoice_pdf", a DOCUMENT header and the body
    // "Your bill {{1}} for order {{2}} is attached."). Until Meta approves it the
    // send fails and the old way follows: the notice now, the PDF when they write.
    const tpl = String(process.env.BILL_TEMPLATE || 'invoice_pdf').trim();
    if (tpl && bot.transport.sendDocumentTemplate) {
      const pdf = await require('../integrations/dealerPortal').invoicePdf(b.so, { confirmedOnly: true }).catch(() => null);
      if (pdf) {
        try {
          const title = ['Bill', b.invoiceNo, '- Order', b.so].filter(Boolean).join(' ').replace(/[\\/:*?"<>|]+/g, ' ');
          await bot.transport.sendDocumentTemplate(phone, tpl, 'en', pdf, title + '.pdf', [b.invoiceNo || '-', String(b.so)]);
          store.log('order-updates', `SO ${b.so}: bill ${b.invoiceNo || ''} sent to +${phone} in the ${tpl} template`);
          return true;
        } catch (e) {
          store.log('order-updates', `SO ${b.so}: ${tpl} template not sent (${String((e && e.message) || e).slice(0, 100)}) — the notice instead`);
        }
      }
    }
    const label = `Order ${b.so}${b.odoo ? ' · SO ' + b.odoo : ''}`;
    if (!bot.transport.sendTemplate) return false;
    await bot.transport.sendTemplate(phone, (process.env.ESCALATION_TEMPLATE || 'order_update').trim(), 'en', [
      { type: 'body', parameters: [{ type: 'text', text: label.slice(0, 60) }, { type: 'text', text: `bill ${b.invoiceNo || ''} ban gaya. Bill ki PDF ke liye yahan koi bhi message bhejiye`.replace(/\s+/g, ' ') }] },
    ]);
    const k = ten(phone);
    billsHeld.set(k, [...(billsHeld.get(k) || []).filter((x) => x.so !== b.so), b]);
    store.log('order-updates', `SO ${b.so}: bill ${b.invoiceNo || ''} — template sent to +${phone}, PDF kept until they write`);
    return true;
  } catch (e) {
    store.log('order-updates', `SO ${b.so}: bill NOT sent to +${phone}: ` + String((e && e.message) || e).slice(0, 120));
    return false;
  }
}
let timer = null;
let running = false;

const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const phoneOfCustomer = (order) => {
  const pc = order.portalCustomer || {};
  const raw = pc.raw || {};
  const p = ten(pc.phone || raw.mobile || raw.phone);
  if (p.length === 10) return '91' + p;
  // A customer who ordered from their own number.
  const own = ten(String(order.chatId || '').split('@')[0].replace(/^sim-/, ''));
  return own.length === 10 && !require('./salesOrder').isSalesPerson('91' + own) ? '91' + own : null;
};
const isAgent = (phone) => {
  try {
    return require('./salesOrder').isSalesPerson(phone);
  } catch (_) {
    return false;
  }
};

// The bot's punched orders worth watching: confirmed, an SO number, recent.
function watched() {
  const since = Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000;
  return (store.orders() || []).filter((o) => o && o.soNumber && /confirmed/i.test(String(o.status || '')) && (Date.parse(o.createdAt || o.quotedAt || 0) || 0) >= since);
}

// ORDERS PUNCHED ON THE DEALER PORTAL ITSELF, not by the bot (founder, 18 Nov: "i want bot send all order status done
// on dealer portal like it send for order punch by bot"). Read off the warehouse dispatch list the round reads anyway:
// every order on it from the last WINDOW_DAYS that is not one of the bot's, to a customer — never one of our own
// warehouses (a branch transfer). Each becomes an order like the bot's and gets the same dispatched / delivered / bill
// updates, to the customer's group, else their own number on the portal account, and their agent. OFF unless
// ORDER_UPDATES_PORTAL=true (19 Nov: switched off after it sent other customers' updates — see accountIdForDealer).
const OUR_DEALERS = new Set([23, 1078, 460, 1079].map(String));
// A LEG BETWEEN OUR OWN BRANCHES IS NEVER THE CUSTOMER'S (founder, 23 Nov; live: 4127, Maansarovar → Bijwasan, the
// oil short on M/S Five Star's 4125 — its bill CT-MS-26-27/1074, Rajasthan branch to Delhi branch, went to the
// customer and "Aapka Order 4126 · SO 238407 dispatch ho gaya" to their group). Bought by one of our warehouses, marked
// inter-branch or internal by the portal, or bought and sold by the same dealer: nobody is told anything about it.
function branchLeg(x) {
  if (!x) return false;
  const yes = (v) => v === true || /^(true|1|yes)$/i.test(String(v == null ? '' : v));
  const buyer = x.buyer_dealer_id != null ? String(x.buyer_dealer_id) : '';
  return yes(x.is_inter_branch) || yes(x.is_internal_transfer) || (buyer && OUR_DEALERS.has(buyer)) || (buyer && String(x.seller_dealer_id) === buyer) || /warehouse|branch/i.test(String(x.buyer_name || ''));
}
function portalWatched(list, botOrders) {
  if (String(process.env.ORDER_UPDATES_PORTAL || 'false').toLowerCase() === 'false') return [];
  const mine = new Set();
  for (const o of botOrders || []) for (const so of String(o.soNumber || '').split(/[,\s]+/).filter(Boolean)) mine.add(so);
  const since = Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const out = new Map();
  for (const d of list || []) {
    if (!d || d.order_id == null) continue;
    const so = String(d.parent_order_id != null ? d.parent_order_id : d.order_id);
    if (mine.has(so) || mine.has(String(d.order_id)) || out.has(so)) continue;
    const at = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(String(d.created_at || '')) ? d.created_at : String(d.created_at || '') + '+05:30') || 0;
    if (at < since) continue;
    const buyer = d.buyer_dealer_id != null ? String(d.buyer_dealer_id) : '';
    if (!buyer || OUR_DEALERS.has(buyer) || String(d.seller_dealer_id) === buyer || /warehouse/i.test(String(d.customer_name || ''))) continue;
    // buyer_dealer_id is the portal's DEALER id, not the account id the bot's groups, numbers and agents are kept by:
    // it is turned into the account in runOnce (accountIdForDealer), and an order it cannot place is told to nobody.
    out.set(so, { id: 'PORTAL-' + so, soNumber: so, status: 'confirmed', createdAt: new Date(at).toISOString(), portalCustomer: { buyerId: null, dealerId: Number(buyer), name: d.customer_name || null, phone: null }, chatId: null, punchedBy: null, fromPortal: true });
  }
  return [...out.values()];
}

// The update for one stage, in one line (a template parameter may not carry a new line).
function lineFor(stage, s, extra = {}) {
  const bill = s.invoiceNo ? `, bill ${s.invoiceNo}` : '';
  if (stage === 'dispatched') return `dispatch ho gaya${s.on ? ' ' + s.on : ''}${bill}${extra.transporter ? ', transporter ' + extra.transporter : ''}`;
  return `deliver ho gaya${bill}. Signed bill chahiye to yahan likhiye`;
}

// THE BILL GOES WITH THE DISPATCH MESSAGE (founder, 17 Dec: "now bot send bill with dispatch status"): the bill PDF with
// the dispatch line as its caption, one message; no bill on the portal yet -> null, and the line goes as text.
async function dispatchPdf(so, s) {
  if (!s || !s.invoiceNo) return null;
  return require('../integrations/dealerPortal').invoicePdf(so, { confirmedOnly: true }).catch(() => null);
}
const billFile = (so, s) => ['Bill', s.invoiceNo, '- Order', so].filter(Boolean).join(' ').replace(/[\\/:*?"<>|]+/g, ' ') + '.pdf';

// To the customer: text inside 24 hours, otherwise the template carrying it. -> true when sent.
// extra.firm: to the customer's AGENT — the line names the customer, and asks nothing of him.
async function tellCustomer(bot, phone, so, stage, s, extra) {
  if (!bot || !bot.transport || !phone) return false;
  const forAgent = Boolean(extra && extra.firm);
  const label = `${forAgent ? extra.firm + ' · ' : ''}Order ${so}${extra && extra.odoo ? ' · SO ' + extra.odoo : ''}`; // both numbers (founder, 20 Oct)
  const line = forAgent && stage !== 'dispatched' ? `deliver ho gaya${s.invoiceNo ? ', bill ' + s.invoiceNo : ''}` : lineFor(stage, s, extra);
  const esc = require('./escalation');
  try {
    if (esc.windowOpen && esc.windowOpen(phone)) {
      const text = (stage === 'dispatched' ? '🚚 ' : '✅ ') + (forAgent ? `${label} ${line}.` : `Aapka ${label} ${line}.`);
      const pdf = stage === 'dispatched' && !forAgent && bot.transport.sendDocument ? await dispatchPdf(so, s) : null;
      const sentDoc = pdf ? await bot.transport.sendDocument(store.normPhone(phone) + '@cloud', pdf, billFile(so, s), 'application/pdf', text).catch(() => null) : null;
      if (!sentDoc) await bot.transport.sendText(phone, text);
      else store.log('order-updates', `SO ${so}: dispatched sent with the bill ${s.invoiceNo}`);
    } else if (bot.transport.sendTemplate) {
      await bot.transport.sendTemplate(phone, (process.env.ESCALATION_TEMPLATE || 'order_update').trim(), 'en', [
        { type: 'body', parameters: [{ type: 'text', text: label.slice(0, 60) }, { type: 'text', text: line.slice(0, 900) }] },
      ]);
    } else return false;
    store.log('order-updates', `SO ${so}: ${stage} told to +${phone}`);
    return true;
  } catch (e) {
    store.log('order-updates', `SO ${so}: ${stage} NOT told to +${phone}: ` + String((e && e.message) || e).slice(0, 120));
    return false;
  }
}

// ---- THE DISPATCH LIST, ONE CALL A ROUND (founder, 17 Nov) ----
// Each order's row on the warehouse's list: the delivered one with its signed bill first, else the newest.
function dispatchRows(list) {
  const by = new Map();
  const rank = (d) => (/delivered/i.test(String(d.status || '')) && d.pod_id ? 2 : 1);
  for (const d of list || []) {
    if (branchLeg(d)) continue; // a transfer between our branches is no customer's order's stage
    for (const id of [d.order_id, d.parent_order_id].filter((x) => x != null).map(String)) {
      const was = by.get(id);
      if (!was || rank(d) > rank(was) || (rank(d) === rank(was) && String(d.updated_at || '') > String(was.updated_at || ''))) by.set(id, d);
    }
  }
  return by;
}
// Where the order is, read off its dispatch row — or null when the row cannot tell (not dispatched, no bill yet):
// then the order itself is read, as before.
function stageFromDispatch(d) {
  if (!d) return null;
  const st = String(d.status || d.tracker_status || '').toLowerCase();
  const on = d.dispatched_at ? require('./customerLookup')._internals.day(d.dispatched_at) : null;
  const invoiceNo = d.invoice_no || null;
  if (/cancel/.test(st)) return { stage: 'cancelled' };
  if (/return/.test(st)) return { stage: 'returned' };
  if (st === 'delivered') return { stage: 'delivered', on, invoiceNo };
  if (d.dispatched_at) return { stage: 'dispatched', on, invoiceNo };
  if (invoiceNo) return { stage: 'packed', invoiceNo };
  return null;
}
// "17 Nov, 11:44 am" — the portal writes India time with no zone.
function whenIst(iso) {
  const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(String(iso || '')) ? iso : String(iso || '') + '+05:30');
  if (!ms) return null;
  const d = new Date(ms);
  const dayPart = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).replace(/\s?(AM|PM)$/i, (x) => ' ' + x.trim().toLowerCase());
  return `${dayPart}, ${time}`;
}
// THE DELIVERED MESSAGE IN THE CUSTOMER'S GROUP (founder, 17 Nov: "only this msg goes to customer group. as order
// delivered with cumpolsury with signed bill"). The lines, then the signed bill itself. A rider or vehicle the
// warehouse did not fill in is left out.
function deliveredText(so, d, odoo) {
  return [
    '✅ *Aapka order deliver ho gaya*',
    `Order ${so}${odoo || (d && d.odoo_so_name) ? ' · SO ' + (odoo || d.odoo_so_name) : ''}`,
    d && d.invoice_no ? `🧾 Bill no.: ${d.invoice_no}` : null,
    d && whenIst(d.delivered_at || d.pod_uploaded_at) ? `📅 Delivered: ${whenIst(d.delivered_at || d.pod_uploaded_at)}` : null,
    d && String(d.transporter || '').trim() ? `👤 Delivered by: ${String(d.transporter).trim()}` : null,
    d && String(d.planned_vehicle_no || '').trim() ? `🚐 Vehicle no.: ${String(d.planned_vehicle_no).trim()}` : null,
    '📎 Signed bill neeche hai 👇',
  ]
    .filter(Boolean)
    .join('\n');
}
// -> true when the message and the signed bill went; false to try again next round (no signed bill yet, or refused).
// DISPATCHED, IN THE CUSTOMER'S GROUP (founder, 17 Nov: "if he has group then all update goes only in group"). The
// group number posts at any hour. -> true when posted.
async function tellGroupDispatched(bot, group, so, s, extra = {}) {
  if (!bot || !bot.transport || !group) return false;
  const text = `🚚 Aapka Order ${so}${extra.odoo ? ' · SO ' + extra.odoo : ''} ${lineFor('dispatched', s, extra)}.`;
  // An order document, so it passes a group taken over, as the bill and the SO do (founder, 7 Dec / 17 Dec).
  const docs = (fn) => require('./takeover').asOrderDocs(fn);
  const pdf = bot.transport.sendDocument ? await dispatchPdf(so, s) : null;
  let id = pdf ? await docs(() => bot.transport.sendDocument(group, pdf, billFile(so, s), 'application/pdf', text)).catch(() => null) : null;
  if (id) store.log('order-updates', `SO ${so}: dispatched sent with the bill ${s.invoiceNo}`);
  if (!id) id = await docs(() => bot.transport.sendToChat(group, text)).catch(() => null);
  if (!id) {
    store.log('order-updates', `SO ${so}: dispatched NOT posted in the group ${group} — kept to post when the group number works`);
    require('./groupRetry').add('dispatched:' + so, 'dispatched', { group, so, s, extra }, `SO ${so}: dispatched message to ${group}`);
    return false;
  }
  if (bot.recordOutgoing) bot.recordOutgoing(group, id, text);
  store.log('order-updates', `SO ${so}: dispatched posted in the group ${group}`);
  return true;
}

// NO GROUP: THE CUSTOMER'S AGENT HEARS IT TOO (founder, 17 Nov: "i want customer and his agent get order status if
// he has no group"). The agent the Dealer Portal maps to the account (core/customerAgent) — not whoever punched it,
// who has his 6 pm summary. Never one of our own bot numbers, never the customer's own number. -> true when told.
async function tellAgentToo(bot, buyerId, firm, customerPhone, so, stage, s, extra) {
  if (!buyerId) return false;
  const agent = await require('./customerAgent').agentFor(buyerId, firm).catch(() => null);
  const p = agent && agent.phone ? store.normPhone(agent.phone) : '';
  if (!p || ten(p) === ten(customerPhone)) return false;
  try {
    if (require('./agentMap').ourOwn(p)) return false;
  } catch (_) {
    /* the check is a guard only */
  }
  return tellCustomer(bot, p, so, stage, s, { ...(extra || {}), firm: firm || 'Customer' });
}

async function tellGroupDelivered(bot, group, so, d, odoo) {
  return require('./takeover').asOrderDocs(() => tellGroupDeliveredNow(bot, group, so, d, odoo));
}
async function tellGroupDeliveredNow(bot, group, so, d, odoo) {
  if (!bot || !bot.transport || !group) return false;
  const portal = require('../integrations/dealerPortal');
  // The signed bill is a must: without it nothing is sent, and it is looked for again next round.
  const pod = await portal.podFor(so).catch((e) => {
    store.log('order-updates', `SO ${so}: signed bill not read: ` + String((e && e.message) || e).slice(0, 100));
    return null;
  });
  if (!pod || !pod.found || (pod.outcome && !/deliver/i.test(String(pod.outcome)))) {
    store.log('order-updates', `SO ${so}: delivered, signed bill not on the portal yet — the group is told once it is`);
    return false;
  }
  const id = await bot.transport.sendToChat(group, deliveredText(so, d, odoo)).catch(() => null);
  if (!id) {
    store.log('order-updates', `SO ${so}: delivered message NOT posted in the group ${group} — kept to post when the group number works`);
    require('./groupRetry').add('delivered:' + so, 'delivered', { group, so, d, odoo }, `SO ${so}: delivered message + signed bill to ${group}`);
    return false;
  }
  if (bot.recordOutgoing) bot.recordOutgoing(group, id, deliveredText(so, d, odoo));
  const bill = (d && d.invoice_no) || pod.invoiceNo || '';
  const firm = (d && d.customer_name) || pod.customer || '';
  const caption = `Signed bill — ${bill || 'Order ' + so}${require('./signedBillName').tag(firm)}`;
  try {
    if (pod.mime === 'application/pdf' && bot.transport.sendDocument) {
      const file = require('./signedBillName').file(bill || 'Order ' + so, firm);
      await bot.transport.sendDocument(group, pod.buffer, file, 'application/pdf', caption);
    } else if (bot.transport.sendImage) {
      await bot.transport.sendImage(group, pod.buffer, pod.mime, caption);
    }
  } catch (e) {
    store.log('order-updates', `SO ${so}: signed bill file NOT posted in the group: ` + String((e && e.message) || e).slice(0, 100));
  }
  store.log('order-updates', `SO ${so}: delivered with the signed bill posted in the group ${group}`);
  return true;
}

// ONE ORDER'S ROUND: where it is, and what is told — from the 15-minute read (runOnce) or the portal's own call
// (onPortalEvent). -> how many were told. Run one at a time per order (withSo), so the two never both send.
async function processOne(bot, order, so, row, opts = {}) {
  let told = 0;
  const portal = require('../integrations/dealerPortal');
  const { _liveStage: liveStage } = require('./customerLookup');
  const cache = require('./portalOrderCache');
  let before = seen.get(so);
  // FROM THE PORTAL'S OWN CALL (opts.push): the event IS the change, so an order the bot has not seen yet is not
  // taken as a first sight (told nothing). An old event never gets here (onPortalEvent notes it only).
  if (opts.push && !before) {
    before = { stage: 'pending', firstStage: 'pending', at: Date.now(), firstSeen: Date.now(), orderId: order.id, agent: null, customer: (order.portalCustomer && order.portalCustomer.name) || '', invoiceNo: null, sent: {} };
    seen.set(so, before);
  }
  if (!opts.push && cache.finished(so) && before && ['delivered', 'cancelled', 'returned'].includes(before.stage)) return told;
  const fromRow = stageFromDispatch(row);
  // One punched on the portal: only what its dispatch row says — it is not read on its own every round.
  // Seen once already, though, so its dispatch later is told (not taken as a first sight).
  if (order.fromPortal && !fromRow) {
    if (!before) seen.set(so, { stage: 'pending', firstStage: 'pending', at: Date.now(), firstSeen: Date.now(), orderId: order.id, agent: null, customer: order.portalCustomer.name || '', invoiceNo: null, sent: {} });
    return told;
  }
  // A portal order the bot cannot place on an account: nobody is told (never a guess at whose it is).
  if (order.fromPortal && !order.portalCustomer.buyerId) {
    if (!before) seen.set(so, { stage: fromRow.stage, firstStage: fromRow.stage, at: Date.now(), firstSeen: Date.now(), orderId: order.id, agent: null, customer: order.portalCustomer.name || '', invoiceNo: fromRow.invoiceNo || null, sent: { bill: Date.now() }, noAccount: true });
    return told;
  }
  const o = fromRow ? { odoo_so_name: row.odoo_so_name || null, invoice_status: row.invoice_no ? 'confirmed' : null } : await cache.read(so, { order }).catch(() => null);
  if (!o) return told;
  const s = fromRow || liveStage(o);
  // THE BILL NUMBER WHEN THE ORDER DOES NOT CARRY IT (founder, 29 Oct:
  // "why this customer +91 98110 39067 invoice not sent?" — order 3071
  // answered invoice_status "confirmed" with invoice_no null, so no bill
  // was ever seen). Read from the invoice route, as "bill bana?" is.
  // Read once: a bill number already found is kept (it was asked again on every pass, ~290 calls an hour).
  if (!s.invoiceNo && before && before.invoiceNo) s.invoiceNo = before.invoiceNo;
  if (!s.invoiceNo && /confirm|posted|invoiced/i.test(String(o.invoice_status || ''))) {
    const inv = await cache.invoiceStatus(so).catch(() => null);
    if (inv && inv.invoice_no) s.invoiceNo = inv.invoice_no;
  }
  const was = seen.get(so);
  // NEVER BACK TO PACKED (founder, 14 Dec: Happening order 3063, delivered 2 Nov, read as packed again on 29 Nov and listed
  // in Shubham's 6 pm summary every day since). An order dispatched or delivered stays so; cancelled / returned still count.
  const DONE = ['dispatched', 'delivered'];
  if (was && ['pending', 'packed'].includes(s.stage) && (DONE.includes(was.stage) || (was.sent && (was.sent.dispatched || was.sent.delivered)))) {
    s.stage = DONE.includes(was.stage) ? was.stage : was.sent.delivered ? 'delivered' : 'dispatched';
  }
  const rec = { ...(was || {}), stage: s.stage, at: Date.now(), orderId: order.id, agent: order.punchedBy && isAgent(order.punchedBy) ? order.punchedBy : (was && was.agent) || null, customer: (order.portalCustomer && order.portalCustomer.name) || '', invoiceNo: s.invoiceNo || null, on: s.on || null, odoo: o.odoo_so_name || (was && was.odoo) || null, sent: (was && was.sent) || {} };
  if (!was) {
    // First sight: noted only — nothing already delivered is announced,
    // and a bill already made then is not sent now.
    rec.firstSeen = Date.now();
    rec.firstStage = s.stage;
    if (s.invoiceNo) rec.sent.bill = Date.now();
    seen.set(so, rec);
    return told;
  }
  // A PORTAL ORDER IS TOLD ONLY WHAT CHANGED SINCE THE BOT FIRST SAW IT (19 Nov, live: on the second round every
  // order already dispatched or delivered when first seen was announced — up to 14 days old). The stage it had
  // then counts as told.
  if (order.fromPortal) {
    const first = was.firstStage || was.stage;
    if (first === 'dispatched' || first === 'delivered') rec.sent.dispatched = rec.sent.dispatched || was.firstSeen || Date.now();
    if (first === 'delivered') rec.sent.delivered = rec.sent.delivered || was.firstSeen || Date.now();
    rec.firstStage = first;
  }
  if (was.stage !== s.stage) rec.changedAt = Date.now();
  // No number kept on the order (chosen by name): the account's own on the Dealer Portal (18 Nov, SO 4051).
  const phone = phoneOfCustomer(order) || (await require('./customerDocs').accountPhone(order.portalCustomer && order.portalCustomer.buyerId).catch(() => null));
  // THE BILL IS MADE: its PDF to the customer, once (founder, 29 Oct).
  const buyerId = (order.portalCustomer && order.portalCustomer.buyerId) || null;
  if (s.invoiceNo && !rec.sent.bill && (phone || buyerId)) {
    if (await tellBill(bot, phone, { so, invoiceNo: s.invoiceNo, odoo: o.odoo_so_name || null, buyerId, firm: rec.customer })) {
      rec.sent.bill = Date.now();
      told++;
    }
  }
  // A CUSTOMER WITH A GROUP: only the delivered message, with the signed bill, in the group (founder, 17 Nov).
  const group = buyerId ? require('./groupCustomer').groupFor(buyerId) : null;
  if (s.stage === 'delivered' && !rec.sent.delivered && group) {
    if (await tellGroupDelivered(bot, group, so, row || (await portal.dispatchFor(so).catch(() => null)), o.odoo_so_name || null)) {
      rec.sent.delivered = Date.now();
      rec.sent.dispatched = rec.sent.dispatched || Date.now();
      told++;
    }
  } else if (s.stage === 'dispatched' && !rec.sent.dispatched && group) {
    // A group: dispatched there too, and nothing to the customer's own number (17 Nov).
    const disp = row || await portal.dispatchFor(so, config.dealerPortal.sourceBranchDealerId || null).catch(() => null);
    if (await tellGroupDispatched(bot, group, so, s, { transporter: (disp && disp.transporter) || null, odoo: o.odoo_so_name || null })) {
      rec.sent.dispatched = Date.now();
      told++;
    }
  } else if (s.stage === 'delivered' && !rec.sent.delivered) {
    const c = await tellCustomer(bot, phone, so, 'delivered', s, { odoo: o.odoo_so_name || null });
    const a = await tellAgentToo(bot, buyerId, rec.customer, phone, so, 'delivered', s, { odoo: o.odoo_so_name || null });
    if (c || a) {
      rec.sent.delivered = Date.now();
      rec.sent.dispatched = rec.sent.dispatched || Date.now(); // one message, not two
      told++;
    }
  } else if (s.stage === 'dispatched' && !rec.sent.dispatched) {
    const disp = row || await portal.dispatchFor(so, config.dealerPortal.sourceBranchDealerId || null).catch(() => null);
    const extra = { transporter: (disp && disp.transporter) || null, odoo: o.odoo_so_name || null };
    const c = await tellCustomer(bot, phone, so, 'dispatched', s, extra);
    const a = await tellAgentToo(bot, buyerId, rec.customer, phone, so, 'dispatched', s, extra);
    if (c || a) {
      rec.sent.dispatched = Date.now();
      told++;
    }
  }
  seen.set(so, rec);
  return told;
}

const locks = new Map();
function withSo(so, fn) {
  const next = (locks.get(so) || Promise.resolve()).then(fn);
  const tail = next.catch(() => 0);
  locks.set(so, tail);
  tail.then(() => {
    if (locks.get(so) === tail) locks.delete(so);
  });
  return next;
}

// ---- THE DEALER PORTAL'S OWN CALL (founder, 20 Nov: "create a api for bot … they call that api and order status",
// "also for pod") — POST /api/portal/order-status (console/server). Each event becomes the order's dispatch row, and the
// order goes through the same round as every 15 minutes: the bill PDF, dispatched, delivered with the signed bill
// (POD) in a group, the customer and their agent — each once. An order punched on the portal itself is told only while
// ORDER_UPDATES_PORTAL is on, to the account the portal names (buyer_id), never one guessed.
const STATUSES = { confirmed: 'confirmed', confirm: 'confirmed', punched: 'confirmed', order_punched: 'confirmed', so_created: 'confirmed', so_confirmed: 'confirmed', invoiced: 'invoiced', invoice: 'invoiced', billed: 'invoiced', packed: 'invoiced', dispatched: 'dispatched', shipped: 'dispatched', delivered: 'delivered', pod_uploaded: 'pod', pod: 'pod', cancelled: 'cancelled', canceled: 'cancelled', returned: 'returned' };
const OLD_MS = 48 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const str = (v, n = 120) => (v == null ? null : String(v).trim().slice(0, n) || null);
const idOf = (v) => (v == null || !/^\d{1,12}$/.test(String(v).trim()) ? null : String(v).trim());
function checkPortalEvent(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return { error: 'an event must be an object' };
  const order_id = idOf(e.order_id);
  if (!order_id) return { error: 'order_id must be the portal order number' };
  const status = STATUSES[String(e.status || '').trim().toLowerCase().replace(/[\s-]+/g, '_')];
  if (!status) return { error: 'status must be one of: confirmed, invoiced, dispatched, delivered, pod_uploaded, cancelled, returned' };
  return {
    ev: {
      order_id,
      parent_order_id: idOf(e.parent_order_id),
      status,
      buyer_id: idOf(e.buyer_id),
      buyer_dealer_id: idOf(e.buyer_dealer_id),
      seller_dealer_id: idOf(e.seller_dealer_id),
      buyer_name: str(e.buyer_name, 80),
      is_inter_branch: e.is_inter_branch === true || /^(true|1)$/i.test(String(e.is_inter_branch || '')) || undefined,
      is_internal_transfer: e.is_internal_transfer === true || /^(true|1)$/i.test(String(e.is_internal_transfer || '')) || undefined,
      customer_name: str(e.customer_name, 80),
      invoice_no: str(e.invoice_no, 40),
      odoo_so_name: str(e.odoo_so_name, 40),
      transporter: str(e.transporter, 80),
      vehicle_no: str(e.vehicle_no, 30),
      pod_id: str(e.pod_id, 40),
      at: str(e.pod_uploaded_at || e.delivered_at || e.dispatched_at || e.invoiced_at || e.at, 40),
      dispatched_at: str(e.dispatched_at, 40),
      delivered_at: str(e.delivered_at, 40),
      pod_uploaded_at: str(e.pod_uploaded_at, 40),
    },
  };
}
// The bot's own order this event is about, else null (one punched on the portal itself).
function botOrderFor(ev) {
  const ids = new Set([ev.order_id, ev.parent_order_id].filter(Boolean));
  return (store.orders() || []).find((o) => o && o.soNumber && /confirmed/i.test(String(o.status || '')) && String(o.soNumber).split(/[,\s]+/).some((x) => ids.has(x))) || null;
}
const whoseOrder = (ev) => (botOrderFor(ev) ? 'bot' : 'portal');
const istMs = (iso) => Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(String(iso || '')) ? iso : String(iso || '') + '+05:30') || 0;
// When a portal order was made (ms), 0 when not read.
async function madeAt(id) {
  const o = await require('./portalOrderCache').read(String(id)).catch(() => null);
  const d = o && (o.order_date || o.created_at || (o.order && (o.order.order_date || o.order.created_at)));
  return d ? istMs(d) : 0;
}

// The SO PDF for an order just punched. Odoo often has no SO yet at that moment: looked for again after 2 and 10
// minutes, then left. -> 1 when it went somewhere, else 0.
const SO_RETRY_MS = [2 * 60 * 1000, 10 * 60 * 1000];
async function sendSoPdf(bot, order, so, ev, attempt) {
  return require('./takeover').asOrderDocs(() => sendSoPdfNow(bot, order, so, ev, attempt));
}
async function sendSoPdfNow(bot, order, so, ev, attempt) {
  const pc = order.portalCustomer || {};
  const firm = pc.name || ev.customer_name || '';
  const to = await require('./customerDocs').share(bot, {
    key: 'so:' + so,
    buyerId: pc.buyerId || null,
    firm,
    customerPhone: phoneOfCustomer(order) || null,
    make: { kind: 'so', orderId: so, odooSoName: ev.odoo_so_name || null, firm },
    label: `SO ${ev.odoo_so_name || ''} (Order ${so})`.replace(/\s+/g, ' '),
  });
  if (to.length) {
    store.log('order-status-api', `order ${so} confirmed: SO PDF sent to ${to.length} chat(s)`);
    return 1;
  }
  const wait = SO_RETRY_MS[attempt];
  if (wait) {
    const t = setTimeout(() => sendSoPdf(bot, order, so, ev, attempt + 1).catch(() => 0), wait);
    if (t.unref) t.unref();
    store.log('order-status-api', `order ${so} confirmed: SO PDF not sent yet (not made, or already sent, or nobody to send to) — looked at again in ${wait / 60000} min`);
  }
  return 0;
}

async function onPortalEvent(bot, ev) {
  // Between our own branches: told to nobody, its signed bill not read for returns either.
  // The call may not say so: then the order itself, as the portal keeps it (is_inter_branch, its buyer).
  let leg = branchLeg(ev);
  if (!leg && ev && ev.order_id) {
    const o = await require('./portalOrderCache').read(String(ev.order_id)).catch(() => null);
    leg = branchLeg(o && (o.order || o));
  }
  if (leg) {
    store.log('order-status-api', `order ${ev.order_id} ${ev.status}: a transfer between our branches (buyer dealer ${ev.buyer_dealer_id || '?'}) — nobody told`);
    return 0;
  }
  // A SIGNED BILL IS UP: read it for a return written on it (core/billReturns, founder 23 Nov) — for every order, the
  // bot's or the portal's, whether or not order updates are on. Not waited for.
  if (ev && ev.status === 'pod') {
    require('./billReturns')
      .check(bot, { so: ev.parent_order_id || ev.order_id, podOrder: ev.order_id, podId: ev.pod_id, customer: ev.customer_name, buyerId: ev.buyer_id, dealerId: ev.buyer_dealer_id, invoiceNo: ev.invoice_no, at: ev.pod_uploaded_at || ev.at })
      .catch((e) => store.log('bill-returns', 'check failed: ' + String((e && e.message) || e).slice(0, 120)));
  }
  // EVERY BILL TO THE "SALES INVOICE" GROUP (core/invoiceGroup, founder 1 Dec) — the bot's orders and the portal's,
  // whether or not order updates are on. Not waited for.
  if (ev && ev.order_id) {
    require('./invoiceGroup')
      .onEvent(bot, ev, { mine: Boolean(botOrderFor(ev)) })
      .catch((e) => store.log('invoice-group', 'failed: ' + String((e && e.message) || e).slice(0, 120)));
  }
  if (String(process.env.ORDER_UPDATES || 'true').toLowerCase() === 'false') return 0;
  const mine = botOrderFor(ev);
  // The order the bot keeps it under: the bot's own SO when it is one of the bot's, else the parent order (one row per order).
  let so = mine ? String(mine.soNumber).split(/[,\s]+/).find((x) => x === ev.order_id || x === ev.parent_order_id) : ev.parent_order_id || ev.order_id;
  // A BACK-ORDER SPLIT OFF AN OLD ORDER IS ITS OWN ORDER (4 Dec, live: Khalsa Motors' 249800003 of 2 Dec, split off
  // order 2498 of October, and Happening's 380800001/2 off 3808 of 14 Nov — invoiced 3 Dec, read by the old parent's
  // date as "an old event", no bill went). When the split is recent and its parent is not, it is kept under its own id.
  if (!mine && ev.parent_order_id && ev.order_id && String(ev.order_id) !== String(ev.parent_order_id)) {
    const [pMs, cMs] = await Promise.all([madeAt(ev.parent_order_id), madeAt(ev.order_id)]);
    const recent = (ms) => ms && Date.now() - ms <= WINDOW_DAYS * DAY_MS;
    if (recent(cMs) && !recent(pMs)) so = String(ev.order_id);
  }
  let order = mine;
  if (!order) {
    if (String(process.env.ORDER_UPDATES_PORTAL || 'false').toLowerCase() === 'false') {
      store.log('order-status-api', `order ${so} ${ev.status}: punched on the portal — not told (portal order updates are off)`);
      return 0;
    }
    const buyerId = ev.buyer_id || (ev.buyer_dealer_id ? await require('../integrations/dealerPortal').accountIdForDealer(ev.buyer_dealer_id).catch(() => null) : null);
    order = { id: 'PORTAL-' + so, soNumber: so, status: 'confirmed', createdAt: new Date().toISOString(), portalCustomer: { buyerId: buyerId ? Number(buyerId) : null, dealerId: ev.buyer_dealer_id ? Number(ev.buyer_dealer_id) : null, name: ev.customer_name, phone: null }, chatId: null, punchedBy: null, fromPortal: true };
  }
  // The event as the warehouse's dispatch row (stageFromDispatch reads it as it reads the list).
  const now = new Date().toISOString();
  const row = { order_id: ev.order_id, parent_order_id: ev.parent_order_id, odoo_so_name: ev.odoo_so_name, invoice_no: ev.invoice_no, transporter: ev.transporter, planned_vehicle_no: ev.vehicle_no, customer_name: ev.customer_name, updated_at: now };
  if (ev.status === 'cancelled' || ev.status === 'returned') row.status = ev.status;
  if (ev.status === 'dispatched') Object.assign(row, { status: 'dispatched', dispatched_at: ev.dispatched_at || ev.at || now });
  if (ev.status === 'delivered' || ev.status === 'pod') Object.assign(row, { status: 'delivered', dispatched_at: ev.dispatched_at || ev.at || now, delivered_at: ev.delivered_at || ev.at || now });
  if (ev.status === 'pod') Object.assign(row, { pod_id: ev.pod_id || 'pod', pod_uploaded_at: ev.pod_uploaded_at || ev.at || now });
  // AN OLD EVENT IS NEVER TOLD (20 Nov, live: the portal loaded its old orders through this — bills went out for 3101
  // and 3174, and "dispatched" for 3511, weeks after). Old = the call dated over 48 hours ago, or the ORDER older than
  // WINDOW_DAYS (14 days), or its date not known. Only noted: its stage, and every message up to that stage counted as sent, so nothing about it
  // goes later either — from this call or the 15-minute read.
  // THE ORDER'S OWN DATE DECIDES, NOT THE CALL'S (20 Nov, live: re-sending old orders, the portal dated each call
  // "now" — 2965, 3161, 800, 548 … weeks or months old, were told). The bot's own order: when it was punched; one
  // punched on the portal: read from the portal (its order_date). Not known — the read failed — counts as old.
  const before = seen.get(so);
  const evMs = ev.at ? istMs(ev.at) : 0;
  let madeMs = mine ? Date.parse(mine.createdAt || mine.quotedAt || 0) || 0 : 0;
  if (!mine) {
    const o = await require('./portalOrderCache').read(so).catch(() => null);
    const d = o && (o.order_date || o.created_at || (o.order && (o.order.order_date || o.order.created_at)));
    madeMs = d ? istMs(d) : 0;
  }
  const old = (evMs && Date.now() - evMs > OLD_MS) || !madeMs || Date.now() - madeMs > WINDOW_DAYS * DAY_MS;
  if (old) {
    const st = stageFromDispatch(row);
    const stage = st ? st.stage : (before && before.stage) || 'pending';
    const sent = { ...((before && before.sent) || {}) };
    const t = Date.now();
    if ((st && st.invoiceNo) || ['dispatched', 'delivered'].includes(stage)) sent.bill = sent.bill || t;
    if (['dispatched', 'delivered'].includes(stage)) sent.dispatched = sent.dispatched || t;
    if (stage === 'delivered') sent.delivered = sent.delivered || t;
    seen.set(so, { ...(before || {}), stage, firstStage: (before && before.firstStage) || stage, firstSeen: (before && before.firstSeen) || t, at: t, orderId: order.id, customer: (before && before.customer) || (order.portalCustomer && order.portalCustomer.name) || '', invoiceNo: (st && st.invoiceNo) || (before && before.invoiceNo) || null, odoo: ev.odoo_so_name || (before && before.odoo) || null, sent });
    store.log('order-status-api', `order ${so} ${ev.status} (${mine ? 'bot order' : 'portal order'}): an old event — noted only, nobody told`);
    return 0;
  }
  // ORDER PUNCHED: THE SO PDF (founder, 20 Nov: "i want portal send so pdf as order punch by dealer portal"; live:
  // 4235 for Surya Auto Parts, punched on the portal at 18:15, SO 238484 — nothing went to the customer until the bill).
  // The SO PDF to the customer's group, else the customer and their agent (core/customerDocs) — once per order, under
  // the same key the bot's own Confirm SO uses ('so:<order>'), so an order the bot punched is not sent it twice.
  if (ev.status === 'confirmed') {
    if (!seen.get(so)) seen.set(so, { stage: 'pending', firstStage: 'pending', at: Date.now(), firstSeen: Date.now(), orderId: order.id, agent: null, customer: (order.portalCustomer && order.portalCustomer.name) || '', invoiceNo: null, odoo: ev.odoo_so_name || null, sent: {} });
    return sendSoPdf(bot, order, so, ev, 0);
  }
  const told = await withSo(so, () => processOne(bot, order, so, row, { push: true }));
  const after = seen.get(so);
  store.log('order-status-api', `order ${so} ${ev.status} (${mine ? 'bot order' : 'portal order'}): ${told ? 'told' : 'nothing new to tell'}${after && after.noAccount ? ' — no account for it' : ''}${!before ? ' (first heard of)' : ''}`);
  return told;
}

async function runOnce(bot) {
  if (running || String(process.env.ORDER_UPDATES || 'true').toLowerCase() === 'false') return 0;
  running = true;
  let told = 0;
  try {
    const portal = require('../integrations/dealerPortal');
    // One read of the warehouse's whole dispatch list for this round: every order on it is answered from its row, and
    // only an order not on it yet (or one the row cannot place) is read on its own.
    const portalOn = String(process.env.ORDER_UPDATES_PORTAL || 'false').toLowerCase() !== 'false';
    const list = watched().length || portalOn ? await portal.dispatchList().catch((e) => {
      store.log('order-updates', 'dispatch list not read — orders read one by one: ' + String((e && e.message) || e).slice(0, 100));
      return null;
    }) : null;
    const rows = list ? dispatchRows(list) : new Map();
    const fromPortal = portalWatched(list, store.orders() || []);
    // Each one's ACCOUNT, from its dealer id (19 Nov). Not found: kept with no account, so nobody is told.
    for (const o of fromPortal) {
      const acc = await portal.accountIdForDealer(o.portalCustomer.dealerId).catch(() => null);
      o.portalCustomer.buyerId = acc || null;
    }
    for (const order of [...watched(), ...fromPortal]) {
      for (const so of String(order.soNumber).split(/[,\s]+/).filter(Boolean)) {
        told += await withSo(so, () => processOne(bot, order, so, rows.get(String(so)) || null));
      }
    }
  } finally {
    running = false;
  }
  return told;
}

const WAITING_DAYS = Number(process.env.ORDER_SUMMARY_PACKED_DAYS || 7);
// 6 pm: each agent's orders — dispatched and delivered today, packed and waiting.
function summaryFor(agentPhone) {
  const dayOf = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: config.tz || 'Asia/Kolkata' });
  const todayIs = dayOf(Date.now());
  const mine = [...seen.entries()].filter(([, r]) => r && ten(r.agent) === ten(agentPhone));
  const today = mine.filter(([, r]) => ['dispatched', 'delivered'].includes(r.stage) && r.changedAt && dayOf(r.changedAt) === todayIs);
  // Packed and waiting: not one already dispatched / delivered, and not one packed over 7 days ago (14 Dec: 206 such).
  const waiting = mine.filter(([, r]) => r.stage === 'packed' && !(r.sent && (r.sent.dispatched || r.sent.delivered)) && Date.now() - (r.changedAt || r.firstSeen || r.at || 0) <= WAITING_DAYS * DAY_MS);
  if (!today.length && !waiting.length) return null;
  const who = (require('./staffDirectory').whoIsSync(agentPhone) || {}).name || '';
  const lines = [
    `📦 *Aaj ke order updates${who ? ' — ' + who.split(/\s+/)[0] + ' ji' : ''}*`,
    ...today.map(([so, r]) => `• ${r.customer || 'Customer'} — Order ${so}${r.odoo ? ' · SO ' + r.odoo : ''} ${r.stage === 'delivered' ? 'deliver ✅' : 'dispatch 🚚'}`),
    ...(waiting.length ? ['', '*Pack hai, dispatch baaki:*', ...waiting.map(([so, r]) => `• ${r.customer || 'Customer'} — Order ${so}${r.odoo ? ' · SO ' + r.odoo : ''}${r.invoiceNo ? ' (bill ' + r.invoiceNo + ')' : ''}`)] : []),
  ];
  return lines.join('\n');
}

async function agentSummaries(bot) {
  if (!bot || !bot.transport) return 0;
  const agents = new Set([...seen.values()].map((r) => r && r.agent).filter(Boolean).map((p) => '91' + ten(p)));
  const esc = require('./escalation');
  let n = 0;
  for (const phone of agents) {
    const text = summaryFor(phone);
    if (!text) continue;
    try {
      if (esc.windowOpen && esc.windowOpen(phone)) await bot.transport.sendText(phone, text);
      else {
        // Outside the window: the template says it is ready; the list goes when they write.
        await esc.ensureWindow(bot.transport, phone, 'Aaj ke order updates taiyar hain. Dekhne ke liye yahan "updates" likhiye.', 'Order updates');
        heldForAgent.set(ten(phone), text);
      }
      n++;
      store.log('order-updates', `+${phone}: day summary ${esc.windowOpen && esc.windowOpen(phone) ? 'sent' : 'kept until they write'}`);
    } catch (e) {
      store.log('order-updates', `+${phone}: day summary NOT sent: ` + String((e && e.message) || e).slice(0, 120));
    }
  }
  return n;
}

// They wrote: the day's summary kept for them goes now — and any bill kept
// for a customer whose window was shut when it was made.
async function deliverHeld(bot, chatId, from) {
  const k = ten(from);
  const bills = k ? billsHeld.get(k) : null;
  if (bills && bills.length) {
    billsHeld.delete(k);
    for (const b of bills) await sendBill(bot, '91' + k, b).catch((e) => store.log('order-updates', `SO ${b.so}: kept bill NOT sent to +91${k}: ` + String((e && e.message) || e).slice(0, 100)));
  }
  const text = k ? heldForAgent.get(k) : null;
  if (!text) return Boolean(bills && bills.length);
  heldForAgent.delete(k);
  const id = await bot.transport.sendToChat(chatId, text).catch(() => null);
  if (bot.recordOutgoing) bot.recordOutgoing(chatId, id, text);
  return true;
}

// THE REFUSED GROUP POSTS, SENT AGAIN BY core/groupRetry (14 Dec). Each marks the order as the first send would have;
// one already sent some other way since (a later stage, a person) is done.
function markSent(so, part) {
  const rec = seen.get(String(so));
  if (rec) seen.set(String(so), { ...rec, sent: { ...(rec.sent || {}), [part]: Date.now(), ...(part === 'delivered' ? { dispatched: (rec.sent && rec.sent.dispatched) || Date.now() } : {}) } });
}
const sentAlready = (so, part) => Boolean(((seen.get(String(so)) || {}).sent || {})[part]);
const groupRetry = require('./groupRetry');
groupRetry.handle('bill', async (bot, { phone, b }) => sentAlready(b.so, 'bill') || tellBill(bot, phone, { ...b, _tries: 3, _retry: true }));
groupRetry.handle('dispatched', async (bot, { group, so, s, extra }) => {
  if (sentAlready(so, 'dispatched')) return true;
  const ok = await tellGroupDispatched(bot, group, so, s, extra);
  if (ok) markSent(so, 'dispatched');
  return ok;
});
groupRetry.handle('delivered', async (bot, { group, so, d, odoo }) => {
  if (sentAlready(so, 'delivered')) return true;
  const ok = await tellGroupDelivered(bot, group, so, d, odoo);
  if (ok) markSent(so, 'delivered');
  return ok;
});

function start(bot) {
  if (timer || process.env.NODE_ENV === 'test') return;
  // Refused group posts (core/groupRetry), whatever the 15-minute read below: their modules loaded so each kind is known.
  require('./invoiceGroup');
  require('./customerDocs');
  groupRetry.start(bot);
  // THE 15-MINUTE READ CAN BE SWITCHED OFF (founder, 20 Nov: "the bot asks the portal every 15 minutes … stop this
  // now"): the Dealer Portal now tells the bot itself (POST /api/portal/order-status, onPortalEvent), so the bot does
  // not ask. ORDER_UPDATES_POLL=off in .env; anything else (or unset) keeps the read.
  if (/^(off|false|0|no)$/i.test(String(process.env.ORDER_UPDATES_POLL || '').trim())) {
    store.log('order-updates', 'the 15-minute read of the Dealer Portal is off (ORDER_UPDATES_POLL=off) — order updates come from the portal itself');
    return;
  }
  timer = setInterval(() => runOnce(bot).catch((e) => store.log('order-updates', 'run failed: ' + String((e && e.message) || e).slice(0, 100))), EVERY_MS);
  if (timer.unref) timer.unref();
  setTimeout(() => runOnce(bot).catch(() => 0), 60 * 1000).unref?.();
}

module.exports = { onPortalEvent, checkPortalEvent, whoseOrder, _portalWatched: portalWatched, start, runOnce, agentSummaries, summaryFor, deliverHeld, _seen: seen, _lineFor: lineFor, _tellBill: tellBill, _tellGroupDispatched: tellGroupDispatched, _tellGroupDelivered: tellGroupDelivered, _deliveredText: deliveredText, _stageFromDispatch: stageFromDispatch, _whenIst: whenIst };
