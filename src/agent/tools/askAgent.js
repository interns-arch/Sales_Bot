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
    const text = [
      `📩 *Customer enquiry* — ${(customer && customer.name) || 'New number'} (+${phone})`,
      `Enquiry: *${ABOUT[about] || ABOUT.other}*${theirWords ? ' — "' + String(theirWords).slice(0, 300) + '"' : ''}`,
      own && own.phone ? null : '⚠️ Is customer pe koi agent mapped nahi hai — isliye aapko bheja gaya hai.',
      '',
      card || (customer ? `*${customer.name}*` : 'Account abhi nahi hai.'),
      '',
      'Kripya customer se baat kar lijiye.',
    ]
      .filter((x) => x !== null)
      .join('\n');
    try {
      const chat = store.normPhone(to.phone) + '@cloud';
      await require('../../core/escalation').ensureWindow(bot.transport, to.phone, 'Customer enquiry — details follow', (customer && customer.name) || phone).catch(() => {});
      const id = await bot.transport.sendToChat(chat, text);
      if (bot.recordOutgoing) bot.recordOutgoing(chat, id, text);
      store.log('agent', `${phone}: ${about} enquiry sent to ${to.name} (${to.phone})${own ? '' : ' — no agent mapped'}`);
      return JSON.stringify({ sent: true, to: to.name, note: `Sent to our sales person ${to.name}, who will speak to them. Tell them so warmly in one line, by name: "${to.name} ji aapse jaldi baat karenge". Never quote a discount or rate yourself.` });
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

module.exports = { TOOLS: [askMyAgent], askMyAgent };
