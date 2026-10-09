'use strict';
// THE STAFF ASSISTANT TAKES AN ORDER ITSELF (founder, 9 Oct: "make the agent
// fully agentic no regex or deterministic code used").
//
// Until now a salesman's order went through ONE tool, `desk`, which typed his
// words into the regex desk (bots/customerBot + core/salesOrder) — and the
// desk decided what "Final", "8 order krdo" or "haan" meant. 8 Oct, live,
// Bhupendra: "Final" became the same line again (x8 -> x16) and "8 order krdo"
// was read as nothing; he was told the order was punched and it never was.
//
// Here the MODEL decides — which customer, what goes in the cart, when he has
// said to place it — and these tools only DO: search the accounts, set the
// customer, change the cart, place the order. The cart tools are the
// customers' own (agent/tools/orders), run for the customer this salesman has
// chosen (core/salesOrder keeps who that is, exactly as the desk did), so the
// pricing, the payment hold, the approval route and the one-punch lock are the
// same code as before.
const { tool } = require('langchain');
const { z } = require('zod');

const store = require('../../store');
const orders = require('../../core/orders');
const salesOrder = require('../../core/salesOrder');
const chatState = require('../../core/chatState');
const cart = require('./orders');

// What find_customer last showed this chat: use_customer picks from it.
const found = chatState.slot('staffTools.found');

const cfgOf = (config) => (config && config.configurable) || {};
const chatOf = (config) => cfgOf(config).chatId || null;
const t = (chatId) => require('../../core/lang').for(chatId);

const shortRow = (r, i) => ({
  n: i + 1,
  accountId: Number(r.id),
  name: r.name || null,
  phone: r.phone || r.mobile || null,
  gst: r.gst_no || null,
  place: r.state_name || null,
});

const findCustomer = tool(
  async ({ phone, gst, name }, config) => {
    const chatId = chatOf(config);
    let rows = [];
    try {
      if (phone) rows = await salesOrder.findByKey({ phone: '91' + store.normPhone(phone).slice(-10) });
      else if (gst) rows = await salesOrder.findByKey({ gst: String(gst).trim().toUpperCase() });
      else if (name) rows = (await salesOrder.findCustomers(name)).top || [];
      else return JSON.stringify({ error: 'give a phone number, a GST number or a name' });
    } catch (e) {
      return JSON.stringify({ error: 'the customer list could not be read just now — try again in a minute' });
    }
    rows = (rows || []).slice(0, 8);
    if (chatId) found.set(chatId, { rows, at: Date.now() });
    store.log('staff-tools', `${chatId}: find_customer ${phone || gst || name} -> ${rows.length}`);
    if (!rows.length) return JSON.stringify({ found: 0, note: 'no account matches — ask for another spelling, the phone number or the GST number; or offer to open a new account' });
    return JSON.stringify({ found: rows.length, customers: rows.map(shortRow), next: rows.length === 1 ? 'confirm this is the customer with use_customer' : 'show the list numbered and ask which one; then use_customer with its accountId' });
  },
  {
    name: 'find_customer',
    description:
      'Find a customer account on the dealer portal by the phone number, the GST number or the name the staff member gave. Give ONE of the three. Returns the matching accounts; it chooses none of them.',
    schema: z.object({
      phone: z.string().optional().describe('a 10-digit mobile number, as written'),
      gst: z.string().optional().describe('a 15-character GSTIN'),
      name: z.string().optional().describe('the shop or customer name, as written'),
    }),
  },
);

const useCustomer = tool(
  async ({ accountId }, config) => {
    const chatId = chatOf(config);
    if (!chatId) return JSON.stringify({ error: 'no chat' });
    const last = found.get(chatId);
    const row = last && (last.rows || []).find((r) => Number(r.id) === Number(accountId));
    if (!row) return JSON.stringify({ error: 'that account was not in the last find_customer result — call find_customer first' });
    // The same two steps the desk takes when a salesman picks from its list.
    salesOrder.start(chatId, [row], null, 'order');
    const chosen = await salesOrder.choose(chatId, 0);
    if (!chosen || !chosen.customer) return JSON.stringify({ error: 'the account could not be opened — try again' });
    let card = null;
    try {
      card = await salesOrder.customerCard(row, t(chatId));
    } catch (_) {
      card = null;
    }
    store.log('staff-tools', `${chatId}: use_customer ${row.id} ${row.name}`);
    return JSON.stringify({
      customer: { accountId: chosen.customer.buyerId || Number(row.id), name: chosen.customer.name || row.name },
      card,
      next: 'the cart and the order are for this customer now; ask what to order',
    });
  },
  {
    name: 'use_customer',
    description: 'Work for this customer from now on: every cart and order tool acts for them. Pass the accountId from find_customer. Returns their details (balance, credit limit, collection days, agent) to show.',
    schema: z.object({ accountId: z.number().describe('the accountId from find_customer') }),
  },
);

// The customer's own cart tool, run for the customer this salesman has chosen.
function forChosen(base) {
  return tool(
    async (input, config) => {
      const c = cfgOf(config);
      const customer = c.chatId ? salesOrder.activeCustomer(c.chatId) : null;
      if (!customer) return JSON.stringify({ error: 'no customer is chosen yet — find_customer, then use_customer' });
      return base.invoke(input, { configurable: { ...c, customer } });
    },
    { name: base.name, description: 'For the customer chosen with use_customer. ' + base.description, schema: base.schema },
  );
}

const showCart = forChosen(cart.showCart);
const addToOrder = forChosen(cart.addToOrder);
const changeQuantity = forChosen(cart.changeQuantity);
const removeFromOrder = forChosen(cart.removeFromOrder);
const cancelOrder = forChosen(cart.cancelOrder);

// What the punch left out — not in stock, or the rest of a short line — read
// off the cart after it (core/orders keeps each line's stock on it).
function leftOut(order) {
  const real = (order.lines || []).filter((l) => l.source !== 'unidentified' && l.source !== 'unknown');
  return {
    skipped: real.filter((l) => !(Number(l.available) > 0)),
    short: real
      .filter((l) => Number(l.available) > 0 && Number(l.available) < Number(l.qty))
      .map((l) => ({ partNo: l.partNo || l.item, item: l.item, asked: Number(l.qty), punched: Number(l.available) })),
  };
}

const placeOrder = tool(
  async (_input, config) => {
    const c = cfgOf(config);
    const customer = c.chatId ? salesOrder.activeCustomer(c.chatId) : null;
    if (!customer) return JSON.stringify({ placed: false, error: 'no customer is chosen yet — find_customer, then use_customer' });
    const order = orders.findDraft(c.chatId);
    if (!order || !order.lines.length) return JSON.stringify({ placed: false, error: 'the cart is empty' });
    const out = JSON.parse(await cart.confirmOrder.invoke({}, { configurable: { ...c, customer } }));
    // The parts it could not punch go to the purchase bot for an ETA, as on
    // every other way an order is placed (core/etaAsk).
    const bot = c.bot;
    const nothingInStock = !out.placed && order.lines.every((l) => !(Number(l.available) > 0));
    if (bot && bot.offerEta && (out.placed || nothingInStock)) {
      const res = out.placed ? leftOut(order) : { skipped: order.lines, short: [] };
      if (res.skipped.length || res.short.length) {
        const asked = await bot.offerEta(order, res, out.orderNumber || null).catch(() => null);
        if (asked && asked.viaPurchase) out.etaAskedOfPurchase = { ref: require('../../core/etaAsk').ref(asked.ask), parts: asked.ask.lines.length, note: 'the purchase bot was asked when these come; its answer comes to this chat' };
      }
    }
    store.log('staff-tools', `${c.chatId}: place_order ${order.id} -> ${out.placed ? 'placed ' + (out.orderNumber || '') : JSON.stringify(out).slice(0, 120)}`);
    return JSON.stringify(out);
  },
  {
    name: 'place_order',
    description:
      'Place the order in the cart for the chosen customer — on the dealer portal, or to the Sales Head when it needs approval. THIS CANNOT BE UNDONE. Call it only when the staff member has clearly told you to place it after seeing the cart ("final", "punch karo", "order kar do", "8 order krdo" for the 8 in stock). Only what is in stock is punched; anything else goes to the purchase bot for an ETA by itself. Say "placed" only when it returns placed:true with an orderNumber.',
    schema: z.object({}),
  },
);

const TOOLS = [findCustomer, useCustomer, showCart, addToOrder, changeQuantity, removeFromOrder, cancelOrder, placeOrder];

module.exports = { TOOLS, findCustomer, useCustomer, placeOrder, _found: found, _leftOut: leftOut };
