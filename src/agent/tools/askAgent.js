'use strict';
// A CUSTOMER'S ENQUIRY THAT NEEDS OUR SALES PERSON — SENT, NOT PROMISED
// (founder, 15 Oct; live, ENDLESS CAR-CREATION: "discount ka bata hai" was
// answered twice with "main sales team ko message daal deta hoon" and nothing
// went anywhere). Their own agent gets it in his chat with the customer's
// details and what the enquiry is for; with no agent on the account, Ronak
// does ("if no agent is selected send the details of the customer also to
// the agents ronak and also tag whats enquiry for").
const { tool } = require('langchain');
const { z } = require('zod');
const store = require('../../store');
const { contextFrom } = require('../context');

const ABOUT = { discount: 'Discount / better rate', wholesale: 'Wholesale terms', product: 'Product enquiry', order: 'Order help', callback: 'Wants a call back', other: 'Other' };

const askMyAgent = tool(
  async ({ about, theirWords }, config) => {
    const ctx = contextFrom(config);
    const bot = config && config.configurable && config.configurable.bot;
    if (!bot || !bot.transport || !ctx.chatId) return JSON.stringify({ sent: false, why: 'it cannot be sent from here' });
    const customer = ctx.customer || null;
    const phone = store.normPhone(ctx.phone || '');
    const customerAgent = require('../../core/customerAgent');
    const own = customer && customer.buyerId ? await customerAgent.agentFor(customer.buyerId, customer.name).catch(() => null) : null;
    const to = own && own.phone ? own : customerAgent.fallback();
    // Their details — the same card our agents get when they choose a customer.
    let card = null;
    if (customer && customer.buyerId) {
      const row = await require('../../integrations/dealerPortal').account(customer.buyerId).catch(() => null);
      if (row) card = await require('../../core/salesOrder').customerCard({ ...row, id: customer.buyerId }, (en, hi) => hi).catch(() => null);
    }
    try {
      // ENQ-…, followed to the end (core/enquiries; founder, 16 Oct).
      const { id: ref } = await require('../../core/enquiries').create(bot, {
        phone,
        customer: customer && customer.name,
        accountId: customer && customer.buyerId,
        about,
        aboutLabel: ABOUT[about] || ABOUT.other,
        words: theirWords ? String(theirWords).slice(0, 300) : null,
        agent: own && own.phone ? own : null,
        to,
        card,
      });
      store.log('agent', `${phone}: ${about} enquiry ${ref} sent to ${to.name} (${to.phone})${own ? '' : ' — no agent mapped'}`);
      return JSON.stringify({ sent: true, note: 'Sent to our sales team, who will speak to them. Tell them so warmly in one line: "Hamari sales team aapse jaldi baat karegi". Never name the person, and never quote a discount or rate yourself.' });
    } catch (e) {
      store.log('agent', `${phone}: enquiry not sent: ` + String((e && e.message) || e).slice(0, 80));
      return JSON.stringify({ sent: false, why: 'it could not be sent just now — say our team will contact them, and nothing more' });
    }
  },
  {
    name: 'ask_my_agent',
    description:
      'Send their enquiry to our sales person who looks after them — a discount or better rate, wholesale terms, a call back, anything only a person can agree. Call it BEFORE telling them someone will contact them; never promise that without this call. One call per enquiry.',
    schema: z.object({
      about: z.enum(['discount', 'wholesale', 'product', 'order', 'callback', 'other']).describe('what the enquiry is for'),
      theirWords: z.string().optional().describe('what they asked, in their words'),
    }),
  },
);

// ANYTHING ABOUT A CREDIT NOTE, TO THE CREDIT NOTE GROUP (core/cnGroup; founder, 11 Nov).
const creditNoteRequest = tool(
  async ({ theirWords }, config) => {
    const ctx = contextFrom(config);
    const c = (config && config.configurable) || {};
    const ok = await require('../../core/cnGroup')
      .post({ chatId: ctx.chatId, phone: store.normPhone(ctx.phone || ''), customer: ctx.customer || null, words: theirWords, message: c.message || null })
      .catch((e) => {
        store.log('credit-note', `${ctx.chatId}: ${String((e && e.message) || e).slice(0, 100)}`);
        return false;
      });
    return JSON.stringify(
      ok
        ? { sent: true, note: 'It is with our Accounts Team. Tell them so warmly in one line: "Credit note ki baat Accounts Team ko bhej di hai, wo dekh kar batayenge". Never name anyone, never promise a credit note, an amount or a date.' }
        : { sent: false, why: 'it could not be sent just now — say our team will contact them about it, and nothing more' },
    );
  },
  {
    name: 'credit_note_request',
    description:
      'ANYTHING about a credit note (CN): asking for one, asking where one is, what it is for, or a complaint that one has not come. Sends their words, and a photo they sent with it, to our credit note team. Call it BEFORE telling them it is passed on; never ask_my_agent for a credit note, and never promise one.',
    schema: z.object({
      theirWords: z.string().describe('what they said about the credit note, in their words, with the amount, bill or parts if they gave them'),
    }),
  },
);

module.exports = { TOOLS: [askMyAgent, creditNoteRequest], askMyAgent, creditNoteRequest };
