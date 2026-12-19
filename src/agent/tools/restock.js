'use strict';
// BACK IN STOCK — THEIR YES OR NO (founder, 4 Dec: "Kya hum aapke liye available 9 Pcs ka order punch kar dein? …
// Customer ke Yes/No response ke according action lena hai"). core/restockWatch told them which parts they had asked
// about have come and how many pieces are there for them, and keeps that question open (restock.offer). Their yes puts
// exactly those pieces in the cart and sends the Draft SO — punched on their "haan" to it, as every order is. A no closes
// the question; nothing is asked again for that enquiry.
const { tool } = require('langchain');
const { z } = require('zod');

const restockWatch = require('../../core/restockWatch');
const { contextFrom } = require('../context');

const facts = (o) => ({ parts: o.parts.map((p) => ({ partNo: p.partNo, name: p.name, askedFor: p.asked, availableNow: p.qty, stillShort: Math.max(0, p.asked - p.qty) })) });

const restockOffer = tool(
  async ({ action }, config) => {
    const cfg = (config && config.configurable) || {};
    if (cfg.message && cfg.message._resumed && action === 'accept') {
      return JSON.stringify({ added: false, waitedMessage: true, note: 'Nothing was added: this message waited for our person. Ask them once, plainly, whether to punch the available pieces.' });
    }
    const ctx = contextFrom(config);
    const o = restockWatch.offerFor(ctx.chatId);
    if (!o) return JSON.stringify({ open: false, note: 'no back-in-stock question is waiting for this chat — nothing to accept or decline' });
    if (action === 'show') return JSON.stringify({ open: true, ...facts(o), note: 'Answer their question from these facts. To order, they say yes; then call restock_offer "accept".' });
    if (action === 'decline') {
      restockWatch.closeOffer(ctx.chatId);
      return JSON.stringify({ declined: true, note: 'Nothing was ordered. Say that is fine in a line; they can message whenever they need these parts.' });
    }
    // Their own words must say yes: a photo, a quantity or another part is a new request (agent/tools/advance saidYes).
    const yes = await require('./advance').saidYes(cfg.message, null, ctx, 'Shall we punch an order for the available pieces of these parts that have come back in stock? haan / nahi');
    if (!yes) return JSON.stringify({ added: false, notAYes: true, note: 'Nothing was added: their message is not a yes to the back-in-stock question. Answer what they asked now.' });
    restockWatch.closeOffer(ctx.chatId);
    const items = o.parts.filter((p) => p.qty > 0).map((p) => ({ partNumber: p.partNo, qty: p.qty }));
    const { addToOrder, confirmOrder } = require('./orders');
    const added = JSON.parse(await addToOrder.invoke({ items, confirmed: true }, { ...config, configurable: { ...(config && config.configurable), notAsked: true } }));
    if (!added || !added.addedToCart) return JSON.stringify({ added: false, cart: added, note: 'The parts could not be put in the cart: say so in a line and ask them to send the part numbers again.' });
    // The Draft SO with the price, as for every order; their "haan" to it punches.
    const draft = JSON.parse(await confirmOrder.invoke({}, config));
    // WHAT REALLY HAPPENED, said as it is (founder, 5 Dec; live, Nagender Kundu group: his "Yes" put the 2 parts in the
    // cart, no Draft SO went, yet the note said it had — the model showed the parts again and asked once more).
    const sent = Boolean(draft && draft.draftSent);
    require('../../store').log('restock', `${ctx.chatId}: yes to back in stock — ${items.map((i) => i.partNumber + ' x' + i.qty).join(', ')} in the cart; ${sent ? 'Draft SO sent' : 'no Draft SO: ' + JSON.stringify(draft).slice(0, 200)}`);
    if (!sent) return JSON.stringify({ added: true, draftSent: false, ...facts(o), draft, note: 'The available pieces are in the cart, but NO Draft SO went: do exactly what "draft" says (its formSays / why / note), nothing else. Never show the parts again and never ask "order punch kar dun?" yourself. It is NOT placed.' });
    return JSON.stringify({ added: true, draftSent: true, ...facts(o), draft, note: 'The available pieces are in the cart and the Draft SO (with the rate and total) has gone to them. Say in one line that the Draft SO is above for them to check, and that their "haan" punches it. Do not list the parts again. It is NOT placed yet.' });
  },
  {
    name: 'restock_offer',
    description:
      'Parts they had enquired about that have come back in stock: we asked whether to punch an order for the available pieces. "accept": they said yes / haan / ok / punch kar do — puts exactly those pieces in the cart and sends the Draft SO. "decline": they said no / nahi chahiye. "show": the parts and quantities, for a question about them. Only when a BACK IN STOCK question is open (it says so in your instructions). Never accept without their clear yes.',
    schema: z.object({ action: z.enum(['show', 'accept', 'decline']) }),
  },
);

module.exports = { restockOffer };
