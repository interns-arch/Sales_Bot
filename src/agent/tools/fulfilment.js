'use strict';
// AFTER THE ORDER: where is it, what was billed, what is short.
//
// Every one of these is a read against the dealer portal, and each returns
// what the portal said as FACTS — stage, dates, bill number, quantities. The
// agent writes the reply from them in the customer's language, and adds no
// date or status the facts do not carry.
const { tool } = require('langchain');
const { z } = require('zod');

const customerLookup = require('../../core/customerLookup');
const customers = require('../../core/customers');
const availability = require('../../core/availability');
// Named apart from the tools' own `config` argument (LangChain's run config).
const appConfig = require('../../config');
const { contextFrom } = require('../context');

const lookupCustomer = tool(
  async (_input, config) => {
    const ctx = contextFrom(config);
    if (!require('../context').accountPhone(ctx)) return JSON.stringify({ known: false });
    let who = null;
    try {
      who = await customers.resolve(require('../context').accountPhone(ctx));
    } catch (e) {
      return JSON.stringify({ known: false, why: 'the portal did not answer' });
    }
    if (!who || !who.found) {
      return JSON.stringify({
        known: false,
        note: 'this number is not registered with us. They can search parts and be quoted MRP, but nothing can go into a cart until their account is created - say so warmly the moment they want to order, and offer to create it (account_form "start"). Until then, do not bring up accounts.',
      });
    }
    // The account id itself is deliberately NOT returned: pricing already
    // happens against it inside the other tools, and a number in the
    // conversation is a number that can end up in a reply.
    return JSON.stringify({ known: true, name: who.name || null });
  },
  {
    name: 'lookup_customer',
    description:
      'Find out whether this number is a registered customer and what their name is. Useful for greeting them properly, and for knowing whether they get their own rate or only MRP. Reads only. You do not need to call this before quoting a price — pricing already uses their account automatically.',
    schema: z.object({}),
  },
);

// THESE RETURN FACTS, NEVER SENTENCES. The agent reads what the portal said
// and writes the reply itself, in the customer's language — the same
// customerLookup calls the template path turns into its own fixed texts.
// ONLY THEIR OWN ORDER (founder, 4 Nov). Asked by number, these tools read any order on the portal,
// with its customer, parts and total, so a customer who typed another shop's number could be told it.
// The signed bill alone checked. Our staff may read any. -> what to answer instead, or null to go on.
const NOT_THEIRS = JSON.stringify({ found: false, notTheirs: true, note: 'This order number is not on this customer\'s account. Say you could not find it on their account and offer to look up their own orders. Never say whose it is, or anything about it.' });
async function notTheirs(ctx, m) {
  const { isStaffNumber } = require('../../core/groupCustomer');
  if (isStaffNumber(ctx.phone)) return null;
  const account = require('../context').accountPhone(ctx);
  const who = await customers.resolve(account).catch(() => null);
  const known = Boolean(who && who.found);
  const mine = (id) => known && id != null && Number(id) === Number(who.buyerId);
  if (m.botOrderId && !m.portalOrderId) {
    // Not on the portal yet: made in this chat, or for their account. A new customer has no account yet.
    const own = require('../../store').orders().find((o) => String(o.id).toUpperCase() === String(m.botOrderId).toUpperCase());
    return own && ((ctx.chatId && own.chatId === ctx.chatId) || mine(own.portalCustomer && own.portalCustomer.buyerId)) ? null : NOT_THEIRS;
  }
  if (!m.portalOrderId) return known ? null : NOT_THEIRS;
  const pair = await require('../../core/orderMap').byPortalId(m.portalOrderId).catch(() => null);
  // The bot placed it from this very chat: they have seen it already, with or without an account on
  // this number (4 Nov, live check: 1 of 11 refused, ordered from a number not on any account).
  const made = pair && require('../../store').orders().find((o) => o.id === pair.botOrderId);
  if (made && ctx.chatId && made.chatId === ctx.chatId) return null;
  if (!known) return NOT_THEIRS;
  if (pair && mine(pair.accountId)) return null;
  let o;
  try {
    o = await require('../../integrations/dealerPortal').order(m.portalOrderId);
  } catch (e) {
    if (e && e.status === 404) return null; // no such order: nothing to give away, and the tool says so
    return JSON.stringify({ error: 'the portal did not answer', askAPerson: true });
  }
  if (!o) return null;
  const { same } = customerLookup._internals;
  const ten = (v) => String(v || '').replace(/\D/g, '').slice(-10);
  const phone = ten(o.buyer_phone);
  if (same(o.customer_name, who.name) || same(o.buyer_name, who.name) || (phone && (phone === ten(account) || phone === ten(ctx.phone)))) return null;
  return NOT_THEIRS;
}

// Module 7, in shadow: only a note that the model asked. It decides nothing here.
const noteOrderTool = (ctx, orderId) => {
  try {
    require('../../core/convo/engine').orderToolUsed({ chatId: ctx.chatId, phone: ctx.phone, orderId: orderId || null });
  } catch (_) {
    /* a record, never a gate */
  }
};

const orderStatus = tool(
  async ({ orderId }, config) => {
    const ctx = contextFrom(config);
    const id = String(orderId || '').trim();
    noteOrderTool(ctx, id);
    const orderMap = require('../../core/orderMap');
    try {
      if (id) {
        // "ORD-1101" is the bot's own number: its PORTAL order is looked up,
        // never portal order 1101 (somebody else's).
        const m = await orderMap.portalIdFor(id);
        const refused = await notTheirs(ctx, m);
        if (refused) return refused;
        if (m.botOrderId && !m.portalOrderId) {
          return JSON.stringify({ botOrderId: m.botOrderId, punched: false, status: m.status, note: 'This order has not been placed on the dealer portal yet (still a cart, held for payment, or waiting for approval) - say so; there is no portal order number yet.' });
        }
        const facts = await customerLookup.trackFacts(m.portalOrderId);
        return JSON.stringify({ ...facts, portalOrderId: m.portalOrderId, botOrderId: m.botOrderId || null, note: 'portalOrderId is THE order number to give them (bills, delivery and tracking go by it); botOrderId is our own reference for the same order.' });
      }
      const who = await customers.resolve(require('../context').accountPhone(ctx));
      if (!who || !who.found) return JSON.stringify({ orders: [], why: 'this number has no account, so there are no orders to show' });
      const list = await customerLookup.orderListFacts(who, { ownOnly: !require('../../core/groupCustomer').isStaffNumber(ctx.phone) });
      for (const o of (list && list.orders) || []) {
        const pair = await orderMap.byPortalId(o.orderId).catch(() => null);
        o.portalOrderId = o.orderId;
        if (pair) o.botOrderId = pair.botOrderId;
      }
      // Their orders not on the portal yet — held for payment, waiting for
      // their OK, a cart — with every line (founder, 7 Oct: they never
      // remember ORD-1083).
      const open = orderMap.openFor({ buyerId: who.buyerId, name: who.name, chatId: ctx.chatId }).map((o) => orderMap.ownOrderFacts(o));
      if (open.length) {
        list.notOnPortalYet = open;
        list.note = 'notOnPortalYet are their orders not placed on the dealer portal yet — tell them each one in full (parts, quantities, what it is waiting on); they have no portal order number yet.';
      }
      return JSON.stringify(list);
    } catch (e) {
      return JSON.stringify({ error: 'the portal did not answer', askAPerson: true });
    }
  },
  {
    name: 'order_status',
    description:
      'Where an order has got to, read LIVE from the portal — delivered, dispatched, packed, picking, cancelled. Call it every time they ask; never repeat a status from earlier in the chat. "Kab tak aayega / kitna time lagega": answer from whenItReaches (the portal transit days, and that a message comes on dispatch) — never a delivery time the tool did not give. Give the order number when the customer names one; leave it out to list their recent orders so they can say which one they mean. ' +
      'Returns the FACTS (stage, dates, bill number, transporter, proof of delivery, and each order\'s parts); you write the reply from them. Never invent a delivery date. ' +
      'A QUESTION ABOUT ONE CAR, BRAND OR PART ("VW ka part aaya?", "Mahindra wala bill"): answer about the order whose parts are that one — read each order\'s parts (their names carry the car) — never simply the latest. Never say an order or a bill is for a car or brand unless its parts show it; when none of the orders shows it, say you cannot find an order with it and ask which order or part they mean. Asked "ye X ka bill hai?": check the parts and answer truthfully, yes or no.',
    schema: z.object({ orderId: z.string().optional().describe('the order number the customer named, if any') }),
  },
);

const invoiceStatus = tool(
  async ({ orderId }, config) => {
    const ctx = contextFrom(config);
    noteOrderTool(ctx, String(orderId || '').trim());
    try {
      const m = await require('../../core/orderMap').portalIdFor(String(orderId).trim());
      const refused = await notTheirs(ctx, m);
      if (refused) return refused;
      if (m.botOrderId && !m.portalOrderId) return JSON.stringify({ botOrderId: m.botOrderId, punched: false, note: 'Not placed on the portal yet, so there is no bill.' });
      return JSON.stringify({ ...(await customerLookup.invoiceFacts(m.portalOrderId)), portalOrderId: m.portalOrderId, botOrderId: m.botOrderId || null });
    } catch (e) {
      return JSON.stringify({ error: 'the portal did not answer', askAPerson: true });
    }
  },
  {
    name: 'invoice_status',
    description: 'Whether an order has been invoiced, and its bill number. Needs the order number. Use for "bill bheja?", "invoice number kya hai". Returns the facts; you write the reply.',
    schema: z.object({ orderId: z.string().describe('the order number') }),
  },
);

// THE SIGNED BILL — the receiving copy of their own delivered order (founder,
// 3 Oct: "Signed copy of bill (recieving of product) should also come if ...
// customer wants for himself"). Only ever THEIR order: it carries their
// signature, address and amounts, so an order on another account is refused
// without saying whose it is.
const signedBill = tool(
  async ({ orderId: asked }, config) => {
    const ctx = contextFrom(config);
    // An ORD- number is the bot's: its portal order is the one signed for.
    const orderId = asked ? (await require('../../core/orderMap').portalIdFor(asked)).portalOrderId || asked : asked;
    const bot = config && config.configurable && config.configurable.bot;
    if (!bot || !ctx.chatId) return JSON.stringify({ sent: false, why: 'files cannot be sent in this chat' });
    const portal = require('../../integrations/dealerPortal');
    const last10 = (v) => String(v || '').replace(/\D/g, '').slice(-10);
    let who = null;
    try {
      who = await customers.resolve(require('../context').accountPhone(ctx));
    } catch (_) {
      who = null;
    }
    if (!who || !who.found) return JSON.stringify({ sent: false, why: 'this number has no account, so there are no orders and no signed bills' });
    const isTheirs = (o) => Boolean(o) && ((last10(o.buyer_phone) && last10(o.buyer_phone) === last10(ctx.phone)) || (who.name && String(o.customer_name || o.buyer_name || '').trim().toLowerCase() === String(who.name).trim().toLowerCase()));

    let id = String(orderId || '').replace(/[^0-9]/g, '');
    try {
      if (id) {
        const o = await portal.order(id).catch(() => null);
        if (!isTheirs(o)) return JSON.stringify({ sent: false, why: `order ${id} is not on their account — say so, and offer to look up their own orders` });
      } else {
        // Their newest order that has a signed bill.
        const rows = ((await portal.recentOrders(who.name, { limit: 10 })) || []).filter(isTheirs).sort((a, b) => String(b.order_date || '').localeCompare(String(a.order_date || '')));
        id = null;
        for (const o of rows.slice(0, 8)) {
          const pod = await portal.podFor(o.order_id).catch(() => null);
          if (pod && pod.found) {
            id = String(o.order_id);
            break;
          }
        }
        if (!id) return JSON.stringify({ sent: false, why: 'none of their recent orders has a signed bill uploaded yet — it is uploaded after delivery, once they sign' });
      }
    } catch (e) {
      return JSON.stringify({ sent: false, error: 'the portal did not answer', askAPerson: true });
    }
    let said = null;
    const sent = await customerLookup.sendPod(bot, { chatId: ctx.chatId, from: ctx.phone }, id, async (text) => {
      said = text;
      return false;
    }, (en) => en);
    if (sent === true) return JSON.stringify({ sent: true, orderId: id, note: 'The signed bill (PDF) is in the chat now, captioned with the order and bill number. Say so in a short line; do not describe it.' });
    return JSON.stringify({ sent: false, orderId: id, why: said || 'no signed bill for this order yet' });
  },
  {
    name: 'signed_bill',
    description:
      'Send the SIGNED copy of their bill — the receiving copy signed on delivery (POD) — for one of THEIR orders, as a PDF into the chat. Use for "signed bill", "receiving copy", "sign wala bill", "proof of delivery". ' +
      'Give the order number if they named one; leave it out for their latest delivered order. It refuses an order that is not on their account.',
    schema: z.object({ orderId: z.string().optional().describe('the order number they named, if any') }),
  },
);

const reportShortShipment = tool(
  async (_input, config) => {
    const ctx = contextFrom(config);
    try {
      const who = await customers.resolve(require('../context').accountPhone(ctx));
      if (!who || !who.found) return JSON.stringify({ error: 'this number has no account', askAPerson: true });
      return JSON.stringify(await customerLookup.shortageFacts(who.name));
    } catch (e) {
      return JSON.stringify({ error: 'the portal did not answer', askAPerson: true });
    }
  },
  {
    name: 'check_shortages',
    description:
      'What was ordered but not supplied in full — the open shortage list for this customer. Use for "maal kam aaya", "2 pieces missing", "short supply". ' +
      'If it comes back with nothing and the customer insists something is missing, call ask_a_person rather than arguing with them.',
    schema: z.object({}),
  },
);

// WHETHER THE PIECES HE NEEDS ARE THERE — yes or no, and nothing else.
//
// This used to hand the model the portal's part status: overall stock, and
// every purchase and sales order for the part across all customers — our
// internal volume, one sentence away from being repeated to a dealer. The
// founder, 24 Sep: never show internal stock; only whether the quantity the
// customer needs is available. So the portal is asked for exactly that
// quantity, and only the answer comes back.
const partStatus = tool(
  async ({ partNumber, qty }, config) => {
    const ctx = contextFrom(config);
    const partNo = String(partNumber || '').trim();
    if (!partNo) return JSON.stringify({ error: 'no part number was given' });
    const needed = Math.max(1, Math.floor(Number(qty)) || 1);
    let line = null;
    try {
      [line] = await availability.resolve([{ item: partNo, qty: needed }], ctx.customer);
    } catch (e) {
      return JSON.stringify({ error: 'the portal did not answer', askAPerson: true });
    }
    const src = (line && line.source) || 'unknown';
    if (src === 'unidentified') return JSON.stringify({ partNo, found: false, next: 'ask_a_person' });
    if (src === 'unknown') return JSON.stringify({ partNo, needed, available: null, why: 'not confirmed yet' });
    return JSON.stringify({
      partNo: (line && line.partNo) || partNo,
      needed,
      // The whole quantity, now. Never how many we have.
      available: src === 'available',
      // When it is not all there: when the rest arrives — never how many are short.
      etaDays: src === 'available' ? null : appConfig.onOrderEtaDays,
    });
  },
  {
    name: 'part_status',
    description:
      'Whether the pieces the customer needs of ONE part are available right now — the answer is yes or no, and when the rest arrives if not. It never tells you how many we have, and you never tell a customer a stock count. Use for "20 piece mil jayenge?", "itne hain?"; for the price, use check_stock_and_price.',
    schema: z.object({
      partNumber: z.string().describe('the part number they are asking about'),
      qty: z.number().optional().describe('how many pieces they need — ask them if they have not said'),
    }),
  },
);

module.exports = { lookupCustomer, orderStatus, invoiceStatus, signedBill, reportShortShipment, partStatus };
