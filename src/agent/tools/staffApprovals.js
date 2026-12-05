'use strict';
// THE SALES HEAD'S DECISIONS, BY THE MODEL (founder, 9 Oct: "make the agent
// fully agentic no regex or deterministic code used") — slice 7.
//
// An approver answered a request in a dozen shapes, and the desk read each one
// with a pattern: "OK DSC-7F3K", "NO WA-… GST galat hai", a bare "ok" swiped
// onto the request, "1" or "Ok 1" or "no 2" under a numbered list, "okk",
// "theek hai". Here the model reads what they meant — which request, yes or
// no, and why — from what is waiting for them, and decide_request carries it
// out through the desk's own decisions (decideOrder, decideDiscount,
// decideNewCustomer), so who may decide what, the portal, the agent and the
// customer being told all stay exactly as they were. A button tap still goes
// to the desk: it carries its request id and needs no reading.
const { tool } = require('langchain');
const { z } = require('zod');

const store = require('../../store');

const cfgOf = (config) => (config && config.configurable) || {};
const t = (chatId) => require('../../core/lang').for(chatId);

// One line about a request, for the model to say back and to match against.
function summaryOf(id) {
  const customerCreate = require('../../core/customerCreate');
  const discountSetup = require('../../core/discountSetup');
  if (id.startsWith('WA-')) {
    const p = customerCreate.parked(id);
    const a = (p && p.answers) || {};
    return { requestId: id, kind: a.kind === 'gst-review' ? 'account without verified GST' : a.kind === 'board-review' ? 'shop with no board — OK to carry on the form' : 'new customer account', customer: a.name || (a.phone ? '+' + a.phone : null), by: (p && p.byName) || 'the customer' };
  }
  if (id.startsWith('DSB-')) {
    const b = require('../../core/bulkDiscount').get(id) || {};
    return { requestId: id, kind: 'bulk discount', customer: b.customer || null, what: `${(b.requestIds || []).length} rules from an Excel file`, by: b.by || null };
  }
  if (id.startsWith('DSC-')) {
    const r = discountSetup.find(id) || {};
    const rule = r.rule || {};
    return { requestId: id, kind: 'discount', customer: r.customer || null, what: r.type === 'change' ? `${rule.target || ''} ${r.oldValue}% → ${rule.value}%` : `${rule.kind || ''} ${rule.target || ''} ${rule.value}%`.trim(), by: r.by || null };
  }
  const o = store.orders().find((x) => String(x.id).toUpperCase() === id) || {};
  const pc = o.portalCustomer || {};
  return { requestId: id, kind: o.approvalKind === 'loss' ? 'order below cost (loss billing)' : 'order', customer: pc.name || null, items: (o.lines || []).length, by: o.requestedBy || null };
}

const pendingApprovals = tool(
  async (_input, config) => {
    const c = cfgOf(config);
    const bot = c.bot;
    if (!bot || !bot.openApprovals) return JSON.stringify({ error: 'approvals cannot be read from here' });
    const mine = bot.openApprovals().filter((id) => bot.mayDecide(id, c.phone));
    // Which one this message is ABOUT, when WhatsApp says: swiped onto it, or
    // the one last put in front of them.
    const m = c.message || {};
    let swiped = null;
    if (m.contextId) {
      swiped = require('../../core/customerCreate').requestForMessage(m.contextId) || null;
      if (!swiped) {
        const ref = String(require('../../core/deliveryWatch').refFor(m.contextId) || '');
        swiped = ref.startsWith('notice:') ? ref.slice(7) : ref || null;
      }
    }
    const last = require('../../core/deliveryWatch').lastRequestSentTo(c.phone);
    return JSON.stringify({
      waiting: mine.map(summaryOf),
      swipedOnto: swiped && mine.includes(String(swiped).toUpperCase()) ? String(swiped).toUpperCase() : null,
      lastSentToThem: last && mine.includes(String(last.ref).toUpperCase()) ? String(last.ref).toUpperCase() : null,
      note: mine.length ? 'decide_request with the one they mean' : 'nothing is waiting for their decision',
    });
  },
  {
    name: 'pending_approvals',
    description: 'What is waiting for this approver\'s decision — new accounts, discounts, orders — with which request their message was swiped onto, and which was last sent to them.',
    schema: z.object({}),
  },
);

const decideRequest = tool(
  async ({ requestId, approve, reason }, config) => {
    const c = cfgOf(config);
    const bot = c.bot;
    if (!bot || !bot.openApprovals) return JSON.stringify({ error: 'approvals cannot be decided from here' });
    const id = String(requestId || '').trim().toUpperCase();
    if (!bot.openApprovals().includes(id)) return JSON.stringify({ error: `${id} is not waiting for a decision — pending_approvals for what is` });
    if (!bot.mayDecide(id, c.phone)) return JSON.stringify({ error: `${id} is not theirs to decide` });
    const m = { ...(c.message || {}), chatId: c.chatId, from: c.phone };
    const d = { yes: Boolean(approve), requestId: id, ...(reason ? { why: String(reason).slice(0, 200) } : {}) };
    const said = [];
    const reply = async (x) => {
      if (x) said.push(String(x));
      return true;
    };
    const tt = t(c.chatId);
    if (id.startsWith('DSC-') || id.startsWith('DSB-')) await bot.decideDiscount(m, d, reply, tt);
    else if (id.startsWith('ORD-')) await bot.decideOrder(m, d, reply, tt);
    else await bot.decideNewCustomer(m, d, reply, tt);
    store.log('staff-tools', `${c.chatId}: decide_request ${id} -> ${d.yes ? 'OK' : 'NO'}${d.why ? ' (' + d.why.slice(0, 60) + ')' : ''}`);
    return JSON.stringify({ decided: true, requestId: id, decision: d.yes ? 'approved' : 'rejected', deskSaid: said });
  },
  {
    name: 'decide_request',
    description:
      'Approve or reject ONE request waiting for this approver (from pending_approvals). Use the request they named, swiped onto, or the one last sent to them; if it is not clear which, ask — never guess. approve:false with the reason when they give one. The desk carries it out and says what happened.',
    schema: z.object({
      requestId: z.string().describe('e.g. DSC-7F3K, ORD-1234, WA-MUXVJXXR'),
      approve: z.boolean(),
      reason: z.string().optional().describe('their reason, for a rejection'),
    }),
  },
);

module.exports = { TOOLS: [pendingApprovals, decideRequest], _summaryOf: summaryOf };
