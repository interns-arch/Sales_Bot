'use strict';
// THEY CANNOT PAY, AND STILL WANT THE ORDER (core/creditException; founder,
// 10 Oct). The order was held for being over the credit still free; the agent
// asked them, humbly, to pay the due or at least the amount over it; they
// said they cannot. The agent — not a pattern — decides that is what they
// said, and this sends the whole picture to Prateek Sir.
const { tool } = require('langchain');
const { z } = require('zod');
const store = require('../../store');

const cfgOf = (config) => (config && config.configurable) || {};

const askCreditException = tool(
  async ({ orderId, reason }, config) => {
    const c = cfgOf(config);
    const all = store.orders();
    const held = (o) => o && o.status === 'awaitingPayment' && o.creditHold && o.creditHold.room && o.creditHold.room.why === 'limit';
    const order = orderId
      ? all.find((o) => String(o.id).toUpperCase() === String(orderId).toUpperCase())
      : all.filter((o) => o.chatId === c.chatId && held(o)).sort((a, b) => (b.heldAt || 0) - (a.heldAt || 0))[0];
    if (!order) return JSON.stringify({ sent: false, why: 'no order of this chat is held for being over the credit limit' });
    if (!held(order)) return JSON.stringify({ sent: false, why: `${order.id} is not held for being over the credit limit (status ${order.status})` });
    let name = null;
    try {
      name = (require('../../core/staffDirectory').whoIsSync(c.phone) || {}).name || null;
    } catch (_) {
      name = null;
    }
    const r = await require('../../core/creditException').ask(c.bot, { order, reason, phone: c.phone, chatId: c.chatId, name });
    return JSON.stringify({
      ...r,
      orderId: order.id,
      note: r.error
        ? r.error
        : 'sent to Prateek Sir with every detail. Tell them in one humble line that Prateek Sir has been asked and they will hear here when he decides. It is NOT placed.',
    });
  },
  {
    name: 'ask_credit_exception',
    description:
      'An order held because it is more than the credit still free (place_order said so, with the amount over the limit): you asked them humbly to pay the due or at least the amount over it, and they say they cannot pay now but still want the order. Sends the full details — due, limit, free credit, the amount over, every part and quantity — to Prateek Sir, who may punch it manually. Never call it before they have said they cannot pay.',
    schema: z.object({
      orderId: z.string().optional().describe('the held order (ORD-…), when known'),
      reason: z.string().optional().describe('what they said, in their words'),
    }),
  },
);

module.exports = { askCreditException, TOOLS: [askCreditException] };
