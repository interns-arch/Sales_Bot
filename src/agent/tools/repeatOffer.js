'use strict';
// THEIR ANSWER TO "AAP YE PART AKSAR LETE HAIN — BHEJ DUN?" (founder, 7 Dec: "on customer haa it add in customer cart").
// core/repeatSuggest pitched one or two parts they usually buy, in stock now, and keeps the pitch open. Their yes puts
// exactly those parts, at the quantity they usually take, in the cart and sends the Draft SO — punched on their "haan"
// to it, as every order is. A no closes it; those parts rest 30 days. Their own words are read for the yes (no word list).
const { tool } = require('langchain');
const { z } = require('zod');

const repeat = require('../../core/repeatSuggest');
const { contextFrom } = require('../context');

// With the MRP and their rate when the pitch showed them (core/repeatSuggest.priced), for "rate kya hai?".
const facts = (o) => ({ parts: o.parts.map((p) => ({ partNo: p.partNo, name: p.name, usualQty: p.qty, inStock: p.stock > 10 ? 'more than 10' : p.stock, ...(p.mrp ? { mrp: p.mrp, discountPercent: p.discountPercent || 0, ratePerPiece: p.rate } : {}) })) });
const ABOUT = {
  flow: 'a pitch of parts this customer usually buys from us, in stock now: whether to send them',
  step: 'A yes or a no: send these parts (at the quantity they usually take). A no, or not needing them now, is a no. A different quantity ("5 pcs"), another part, a photo or a question is neither yes nor no: that is "new". value: "yes" or "no".',
};

const repeatOffer = tool(
  async ({ action }, config) => {
    const cfg = (config && config.configurable) || {};
    if (cfg.message && cfg.message._resumed && action === 'accept') {
      return JSON.stringify({ added: false, waitedMessage: true, note: 'Nothing was added: this message waited for our person. Ask them once, plainly, whether to send these parts.' });
    }
    const ctx = contextFrom(config);
    const o = repeat.offerFor(ctx.chatId);
    if (!o) return JSON.stringify({ open: false, note: 'no "you usually buy this" pitch is open in this chat — nothing to accept or decline' });
    if (action === 'show') return JSON.stringify({ open: true, ...facts(o), note: 'Answer their question from these facts. To order, they say yes; then repeat_offer "accept". A different quantity is a normal order: add_to_order with their quantity.' });
    if (action === 'decline') {
      repeat.closeOffer(ctx.chatId, 'declined');
      return JSON.stringify({ declined: true, note: 'Nothing was ordered. Say that is fine in one short line.' });
    }
    const question = `Sir, aap ${o.parts.map((p) => p.partNo).join(', ')} aksar humse lete hain — kya main aapke liye bhej dun? (haan / nahi)`;
    const yes = await require('./advance').saidYes(cfg.message, null, ctx, question, ABOUT);
    if (!yes) return JSON.stringify({ added: false, notAYes: true, note: 'Nothing was added: their message is not a yes to the pitch. Answer what they asked now (a quantity of their own is a normal order).' });
    repeat.closeOffer(ctx.chatId, 'accepted');
    const items = o.parts.map((p) => ({ partNumber: p.partNo, qty: p.qty }));
    const { addToOrder, confirmOrder } = require('./orders');
    // THEIR YES PUNCHES (founder, 14 Dec: "if send nudge customer reply bot should proceed and punch on their yes"): a
    // cart that holds only the pitched parts goes straight to the punch (the punch check still reads their yes; credit
    // and payment holds as for any order). A cart that already had other parts gets the Draft SO first, as before —
    // a yes to two pitched parts never punches parts they did not answer for.
    const before = require('../../core/orders').findDraft(ctx.chatId);
    const onlyPitch = !(before && (before.lines || []).length);
    const added = JSON.parse(await addToOrder.invoke({ items, confirmed: true }, config));
    if (!added || !added.addedToCart) return JSON.stringify({ added: false, cart: added, note: 'The parts could not be put in the cart: say so in a line and ask them to send the part numbers again.' });
    const draft = JSON.parse(await confirmOrder.invoke(onlyPitch ? { answer: 'yes' } : {}, onlyPitch ? { ...config, configurable: { ...cfg, pitchYes: true } } : config));
    if (draft && draft.placed) {
      require('../../store').log('repeat', `${ctx.chatId}: yes to the pitch — ${items.map((i) => i.partNumber + ' x' + i.qty).join(', ')} punched`);
      return JSON.stringify({ added: true, placed: true, ...facts(o), order: draft, note: 'Their yes punched it: the order is placed. Say what "order" says (its formSays, in their language if they do not write Hinglish) — nothing more.' });
    }
    const sent = Boolean(draft && draft.draftSent);
    require('../../store').log('repeat', `${ctx.chatId}: yes to the pitch — ${items.map((i) => i.partNumber + ' x' + i.qty).join(', ')} in the cart; ${sent ? 'Draft SO sent' : 'no Draft SO: ' + JSON.stringify(draft).slice(0, 200)}`);
    if (!sent) return JSON.stringify({ added: true, draftSent: false, ...facts(o), draft, note: 'The parts are in the cart, but NO Draft SO went: do exactly what "draft" says (its formSays / why / note), nothing else. Never show the parts again. It is NOT placed.' });
    return JSON.stringify({ added: true, draftSent: true, ...facts(o), draft, note: 'The parts are in the cart and the Draft SO (with the rate and total) has gone to them. Say in one line that the Draft SO is above for them to check, and that their "haan" punches it. It is NOT placed yet.' });
  },
  {
    name: 'repeat_offer',
    description:
      'We pitched one or two parts this customer usually buys from us ("aap ye part aksar lete hain — bhej dun?"). "accept": they said yes / haan / ok / bhej do — puts exactly those parts, at their usual quantity, in the cart and punches them (a cart that already had other parts gets the Draft SO first). "decline": no / nahi chahiye / abhi nahi. "show": the parts, for a question about them. Only when a USUAL-PARTS PITCH is open (it says so in your instructions). Never accept without their clear yes.',
    schema: z.object({ action: z.enum(['show', 'accept', 'decline']) }),
  },
);

module.exports = { repeatOffer };
