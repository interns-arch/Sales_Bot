'use strict';
// THEIR YES OR NO TO THE ENQUIRY (founder, 4 Dec: "Yes: order only the available parts and quantities, mapped to the
// right parts. No: mark those parts declined. Never punch without the customer's confirmation"). core/enquirySession
// holds the parts asked in this chat with their serial numbers. A yes — after the part-by-part replies or after the
// summary — makes the cart exactly those parts, in serial order (what was in it before goes: Kalra Motors, 3 Dec,
// heard of parts they never asked for), at the quantity asked, and sends the Draft SO. Only what is in stock is
// punched, on their "haan" to the draft; the rest is offered as an advance order after the punch, booked only on
// their yes. Parts not found are never ordered.
const { tool } = require('langchain');
const { z } = require('zod');

const store = require('../../store');
const enquiry = require('../../core/enquirySession');
const { contextFrom } = require('../context');

const ABOUT = {
  flow: 'a stock enquiry: whether to punch the order for the available pieces of the parts they asked about',
  step: 'A yes or a no: punch the order for the available pieces of the parts asked in this chat (a no, or not wanting them now, is a no). A quantity ("2pc", "1set"), a part number, a photo or a question about parts is neither yes nor no: that is "new". value: "yes" or "no".',
};
const QUESTION = 'Kya hum available pieces ka order punch kar dein? (haan / nahi)';

const facts = (s) => ({
  parts: s.lines
    .filter((l) => l.state === 'open')
    .sort((a, b) => a.n - b.n)
    .map((l) => ({ serial: l.n, partNo: l.partNo, name: l.name, askedFor: l.qtyKnown === false ? null : l.asked, availableNow: l.status === 'notfound' ? null : l.available, status: l.status })),
});

async function answer({ action }, config, staff) {
  const cfg = (config && config.configurable) || {};
  if (cfg.message && cfg.message._resumed && action === 'accept') {
    return JSON.stringify({ added: false, waitedMessage: true, note: 'Nothing was added: this message waited for our person. Ask them once, plainly, whether to punch the available pieces.' });
  }
  const ctx = contextFrom(config);
  const chatId = ctx.chatId || cfg.chatId;
  const customer = staff ? require('../../core/salesOrder').activeCustomer(chatId) : ctx.customer;
  const s = (customer && enquiry.sessionFor(chatId, customer)) || (staff ? null : enquiry.openFor(chatId));
  if (!s || !s.lines.some((l) => l.state === 'open')) return JSON.stringify({ open: false, note: 'no stock enquiry is open in this chat — nothing to accept or decline' });
  if (action === 'show') return JSON.stringify({ open: true, ...facts(s), note: 'Answer their question from these facts. To order, they say yes; then enquiry_order "accept".' });
  if (action === 'decline') {
    const done = enquiry.close(chatId, s.buyerId, 'declined');
    store.log('enquiry', `${chatId}: declined ${done.map((l) => l.partNo).join(', ')}`);
    return JSON.stringify({ declined: true, note: 'Nothing was ordered. Say that is fine in a line; they can message whenever they need these parts.' });
  }
  if (!s.buyerId) return JSON.stringify({ added: false, noAccount: true, note: 'This number has no account with us yet, and an order needs one: say so warmly and offer to create it (account_form "start").' });
  // Their own words must say yes: a photo, a quantity or another part is a new request (agent/tools/advance saidYes).
  if (!staff) {
    const yes = await require('./advance').saidYes(cfg.message, null, ctx, QUESTION, ABOUT);
    if (!yes) return JSON.stringify({ added: false, notAYes: true, note: 'Nothing was added: their message is not a yes to ordering the enquiry. Answer what they asked now.' });
  }
  const noQty = s.lines.filter((l) => l.state === 'open' && l.status !== 'notfound' && l.qtyKnown === false);
  if (noQty.length) return JSON.stringify({ added: false, needsQuantity: noQty.map((l) => l.partNo), note: 'Nothing was added yet: ask in one short line how many pieces of these they need; with their number, check_stock_and_price again with quantities, then they say yes.' });
  const items = enquiry.orderItems(s);
  if (!items.some((i) => i.available > 0)) {
    return JSON.stringify({ added: false, nothingInStock: true, ...facts(s), note: 'None of these is in stock now, so there is nothing to punch. Say so in a line and ask if they want them as an advance order (expected in a few days).' });
  }
  if (staff) {
    const { addToOrder } = require('./staffOrders');
    const added = JSON.parse(await addToOrder.invoke({ items: items.map((i) => ({ partNumber: i.partNumber, qty: i.qty })), forThisCustomer: true }, { ...config, configurable: { ...(config && config.configurable), notAsked: true } }));
    enquiry.close(chatId, s.buyerId, 'ordered');
    return JSON.stringify({ ...added, enquiryOrdered: true, note: 'The enquiry\'s parts are in the cart (only what is in stock is punched). Paste "show" if there is one; then go on as for any order (place_order on their yes).' });
  }
  // THE CART IS THE ENQUIRY: nothing left over from before, nothing twice.
  const draft = require('../../core/orders').findDraft(chatId);
  if (draft && (draft.lines || []).length) {
    store.log('enquiry', `${chatId}: cart ${draft.id} emptied for the enquiry (had ${draft.lines.map((l) => l.partNo || l.item).join(', ')})`);
    draft.lines = [];
    store.save();
  }
  try {
    require('../../core/offeredParts').forget(chatId, []);
  } catch (_) {
    /* only a list of what was shown */
  }
  const { addToOrder, confirmOrder } = require('./orders');
  const added = JSON.parse(await addToOrder.invoke({ items: items.map((i) => ({ partNumber: i.partNumber, qty: i.qty })), confirmed: true }, { ...config, configurable: { ...(config && config.configurable), notAsked: true } }));
  if (!added || !added.addedToCart) return JSON.stringify({ added: false, cart: added, note: 'The parts could not be put in the cart: say so in a line and ask them to send the part numbers again.' });
  enquiry.close(chatId, s.buyerId, 'ordered');
  store.log('enquiry', `${chatId}: yes — ${items.map((i) => `#${i.n} ${i.partNumber} x${i.qty} (${i.available} in stock)`).join(', ')}`);
  // The Draft SO with the price, as for every order; their "haan" to it punches.
  const drafted = JSON.parse(await confirmOrder.invoke({}, config));
  return JSON.stringify({ added: true, ...facts(s), draft: drafted, note: 'The available pieces are in the cart and the Draft SO has gone to them. Say in one line that the draft is above for them to check, and that their "haan" punches it. It is NOT placed yet. The parts not in stock are offered as an advance order after the punch, by themselves.' });
}

const DESC =
  'The parts they asked about in this chat (a stock enquiry, answered part by part and summed up as Available / Not Available / Part Not Found). "accept": they said yes / haan / ok / punch kar do to ordering them — makes the cart exactly those parts and sends the Draft SO (only what is in stock is punched, on their "haan" to it). "decline": they said no / nahi chahiye. "show": the parts with their serial numbers, for a question about them. Never accept without their clear yes.';

const enquiryOrder = tool((input, config) => answer(input, config, false), { name: 'enquiry_order', description: DESC, schema: z.object({ action: z.enum(['show', 'accept', 'decline']) }) });
const enquiryOrderStaff = tool((input, config) => answer(input, config, true), {
  name: 'enquiry_order',
  description: DESC.replace('makes the cart exactly those parts and sends the Draft SO (only what is in stock is punched, on their "haan" to it)', 'puts those parts in the chosen customer\'s cart at the quantity asked'),
  schema: z.object({ action: z.enum(['show', 'accept', 'decline']) }),
});

module.exports = { enquiryOrder, enquiryOrderStaff };
