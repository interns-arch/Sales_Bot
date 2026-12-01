#!/usr/bin/env node
'use strict';
// A LOSS ON A CUSTOMER'S OWN ORDER GOES TO PRATEEK SIR FIRST (founder, 4 Nov). The real approval path, with
// a fake transport and a stand-in portal request. An agent's order works as it does today. No WhatsApp,
// portal or model.
//
//   npm run test:loss-first
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-loss-first-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
// Since 1 Dec the portal request goes first; this test covers the switch that brings back the WhatsApp OK first.
process.env.LOSS_APPROVER_FIRST = 'on';
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'DEALER_PORTAL_TOKEN', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'ODOO_URL', 'WHAPI_TOKEN', 'WHAPI_URL']) process.env[k] = '';
process.env.CUSTOMER_TRANSPORT = 'linked';

const config = require('../src/config');
const store = require('../src/store');
const lossPortal = require('../src/core/lossPortal');
const orders = require('../src/core/orders');
const gc = require('../src/core/groupCustomer');
const payments = require('../src/core/payments');
const escalation = require('../src/core/escalation');
const CustomerBot = require('../src/bots/customerBot');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}

const PRATEEK = '919000096000';
const AGENT = '919000096003';
const CUST = '919000096001';
const G = 'wag-120363000000000997@whapi';
const LOSS = { lines: [{ partNo: 'SECRET1', qty: 2, sell: 118, sellEx: 100, cost: 777, loss: 400 }], total: 400 };
let n = 0;
const order = (o = {}) => {
  const x = { id: 'ORD-L' + ++n, chatId: G, status: 'draft', lines: [{ partNo: 'SECRET1', item: 'SECRET1', qty: 2, available: 5, rate: 118, source: 'portal' }], portalCustomer: { name: 'Sample Motors', buyerId: 7 }, createdAt: new Date().toISOString(), ...o };
  store.orders().push(x);
  return x;
};

async function main() {
  config.lossBilling = { ...(config.lossBilling || {}), approvers: { [PRATEEK]: 'Prateek Sir' } };
  gc.isStaffNumber = (p) => String(p || '').slice(-10) === AGENT.slice(-10);
  payments.dueOf = async () => ({ due: 0 });
  escalation.ensureWindow = async () => {};
  const cb = new CustomerBot();
  const out = [];
  const toApp = [];
  cb.transport = {
    sendText: async (to, text) => (out.push({ to, text }), 'id'),
    sendToChat: async (to, text) => (out.push({ to, text }), 'id'),
    sendDocument: async (to, b, file) => (out.push({ to, file }), 'id'),
  };
  cb.toApprovers = async (text, o, list) => (toApp.push({ text, list }), 1);
  cb.tellAgentLoss = () => {};
  cb.afterPlaced = cb.afterPlaced || (async () => {});
  let submits = [];
  let submitResult = { sent: true, requestNumber: 'REQ-9' };
  lossPortal.submit = async (bot, o, opts) => (submits.push({ id: o.id, opts }), typeof submitResult === 'function' ? submitResult(o) : submitResult);
  let confirms = 0;
  orders.confirm = async () => (confirms++, { soNumber: '5555', placed: [{}] });
  const replies = [];
  const reply = async (x) => (replies.push(x), true);
  const t = (en) => en;
  const fromP = { from: PRATEEK, chatId: PRATEEK + '@cloud' };

  console.log("\n[1] A customer's own order goes to Prateek Sir first");
  {
    const o = order();
    const sent = await cb.requestOrderApproval(o, { loss: LOSS });
    check('it is not sent to the portal', sent === 1 && submits.length === 0, submits);
    check('it waits for him', o.status === 'approval' && o.approvalKind === 'loss' && o.lossFirst === true, o.status);
    check('he gets the figures, on WhatsApp', /Loss billing approval/.test(toApp[0].text) && /SECRET1/.test(toApp[0].text) && /777/.test(toApp[0].text) && toApp[0].list.includes(PRATEEK), toApp[0]);
    check('and how to answer', new RegExp(`OK ${o.id}`).test(toApp[0].text) && new RegExp(`NO ${o.id}`).test(toApp[0].text) && /Dealer Portal/.test(toApp[0].text), toApp[0].text);
    check('the customer hears nothing of it from here', !out.some((x) => x.to === G), out);

    replies.length = 0;
    await cb.decideOrder(fromP, { yes: true, requestId: o.id }, reply, t);
    check('he approves: the bot sends the request to the portal', submits.length === 1 && submits[0].id === o.id && submits[0].opts.loss, submits);
    check('...not a punch', confirms === 0, confirms);
    check('...and he hears the request number', /REQ-9/.test(replies[0]) && /once it is approved there/.test(replies[0]), replies);
    check('...his approval is kept', o.lossApprovedBy === 'Prateek Sir', o.lossApprovedBy);
  }

  console.log('\n[2] He rejects');
  {
    submits = [];
    out.length = 0;
    replies.length = 0;
    const o = order();
    await cb.requestOrderApproval(o, { loss: LOSS });
    await cb.decideOrder(fromP, { yes: false, requestId: o.id, why: 'margin too low' }, reply, t);
    check('nothing goes to the portal', submits.length === 0 && confirms === 0, submits);
    check('the order is closed', o.status === 'rejected', o.status);
    const said = out.filter((x) => x.to === G).map((x) => x.text).join('\n');
    check('the customer hears sorry, and not punched', /sorry|maaf/i.test(said) && /punch/i.test(said), said);
    check('...and no reason', !/loss|cost|margin|approv|prateek|SECRET|777/i.test(said), said);
    check('he is told it is done', /Rejected/.test(replies[0]), replies);
  }

  // 17 Nov (founder: "when prateek sir approve the loss billing only then bot send it on dealer portal"): an agent's
  // order below cost goes to him first too.
  console.log("\n[3] An agent's order: to Prateek Sir first too");
  {
    submits = [];
    toApp.length = 0;
    const byName = order();
    await cb.requestOrderApproval(byName, { loss: LOSS, by: 'Agent Amit' });
    check('an order placed for a customer: to Prateek Sir, not the portal', submits.length === 0 && toApp.length === 1 && byName.lossFirst, { submits, toApp });
    submits = [];
    toApp.length = 0;
    const own = order({ chatId: AGENT + '@cloud' });
    await cb.requestOrderApproval(own, { loss: LOSS });
    check("from the agent's own chat: to Prateek Sir", submits.length === 0 && toApp.length === 1, toApp);
    submits = [];
    toApp.length = 0;
    const inGroup = order({ punchedBy: AGENT });
    await cb.requestOrderApproval(inGroup, { loss: LOSS });
    check('our agent in the customer group: to Prateek Sir', submits.length === 0 && toApp.length === 1, toApp);
    submits = [];
    toApp.length = 0;
    const custSaid = order({ punchedBy: CUST });
    await cb.requestOrderApproval(custSaid, { loss: LOSS });
    check('the customer in that group: to Prateek Sir', submits.length === 0 && toApp.length === 1, submits);
    // His OK on the agent's order: only now the portal request.
    submits = [];
    await cb.decideOrder(fromP, { yes: true, requestId: byName.id }, reply, t);
    check("his OK on the agent's order: the request goes to the portal now", submits.length === 1, submits);
  }

  console.log('\n[4] Only him, and once');
  {
    submits = [];
    replies.length = 0;
    const o = order();
    await cb.requestOrderApproval(o, { loss: LOSS });
    await cb.decideOrder({ from: AGENT, chatId: AGENT + '@cloud' }, { yes: true, requestId: o.id }, reply, t);
    check('an agent cannot approve it', submits.length === 0 && o.status === 'approval' && /only/i.test(replies[0]), replies);
    await cb.decideOrder({ from: CUST, chatId: G }, { yes: true, requestId: o.id }, reply, t);
    check('nor a customer', submits.length === 0 && o.status === 'approval', submits);
    submitResult = (x) => {
      x.status = 'lossPortal';
      return { sent: true, requestNumber: 'REQ-1' };
    };
    await cb.decideOrder(fromP, { yes: true, requestId: o.id }, reply, t);
    await cb.decideOrder(fromP, { yes: true, requestId: o.id }, reply, t);
    check('a second OK sends nothing again', submits.length === 1, submits.length);
  }

  console.log('\n[5] When the portal answers otherwise');
  {
    submits = [];
    replies.length = 0;
    let o = order();
    await cb.requestOrderApproval(o, { loss: LOSS });
    submitResult = { sent: false, why: 'the portal did not take the approval request: HTTP 500 {"detail":"x"}' };
    await cb.decideOrder(fromP, { yes: true, requestId: o.id }, reply, t);
    check('not taken: he can send OK again, and it stays waiting', o.status === 'approval' && new RegExp(`OK ${o.id}`).test(replies[0]), { s: o.status, r: replies });
    check('...in plain words', !/HTTP|json|detail|\{/.test(replies[0]), replies[0]);
    replies.length = 0;
    o = order();
    await cb.requestOrderApproval(o, { loss: LOSS });
    submitResult = { held: true, why: 'credit control: overdue' };
    await cb.decideOrder(fromP, { yes: true, requestId: o.id }, reply, t);
    check('held on credit: he is told', /held/.test(replies[0]), replies);
  }

  console.log('\n[6] Other ways in go the same way');
  {
    submits = [];
    toApp.length = 0;
    submitResult = { sent: true, requestNumber: 'REQ-2' };
    const o = order({ status: 'awaitingPayment' });
    const bad = Object.assign(new Error('loss'), { code: 'LOSS_BILLING_DETECTED', body: { detail: { details: [{ part_no: 'SECRET1', quantity: 2, sale_unit_price_gross: 118, base_price: 777 }] } } });
    orders.confirm = async () => {
      throw bad;
    };
    const was = lossPortal.lossFromRefusal;
    lossPortal.lossFromRefusal = () => LOSS;
    const went = await cb.releaseHeldOrder(o, {});
    lossPortal.lossFromRefusal = was;
    check('a released order the portal finds below cost: to him first', toApp.length === 1 && submits.length === 0, { toApp: toApp.length, submits });
    check('...the customer hears only a final check', /final check/.test(went.en) && !/loss|cost/i.test(went.en), went);
  }

  // 28 Nov (founder: "change all the old template for information and tell the truth what happen when prateek sir
  // approve loss billing, also prateek sir now see purchase cost mrp or everything which dealer portal show").
  console.log('\n[9] What he reads, and what everyone else reads, is true');
  {
    const fyi = require('../src/core/fyi');
    const copies = [];
    const realCopy = fyi.copy;
    fyi.copy = (tr, label, text) => copies.push(text);
    const portal = require('../src/integrations/dealerPortal');
    const realHas = portal.hasApprover;
    portal.hasApprover = () => true;
    toApp.length = 0;
    const FULL = { lines: [{ partNo: '4142132000', name: 'BEARING-CLUTCH RELEASE | HYUNDAI', mrp: 1347, branch: 'BIJWASAN WAREHOUSE', marginPct: 0.53, qty: 30, sell: 1185.36, sellEx: 1004.54, cost: 999.27, tax: 18, discount: 12, lossUnit: 0, loss: 0, floor: 1019.26 }], total: 0 };
    const o = order({ chatId: AGENT + '@cloud', portalCustomer: { name: 'Lakshmi Motor Co Ct', buyerId: 309, phone: '9971424058' } });
    require('../src/core/salesOrder').isSalesPerson = (p) => String(p || '').slice(-10) === AGENT.slice(-10);
    await cb.requestOrderApproval(o, { loss: FULL });
    const m = toApp[0].text;
    check('he sees MRP, discount, sale with and without GST, purchase cost, margin, minimum allowed', /MRP ₹1,347/.test(m) && /discount 12%/.test(m) && /₹1,185.36 incl\. GST/.test(m) && /₹1,004.54 ex-GST/.test(m) && /Purchase cost ₹999.27/.test(m) && /margin 0.53%/.test(m) && /Minimum allowed ₹1,019.26/.test(m) && /Bijwasan/.test(m), m);
    check('the shortfall is said truly, not "total loss ₹0"', /below the minimum margin by \*₹441.6\*/.test(m) && !/total loss \*₹0\*/.test(m), m);
    check("the agent's number is not shown as the customer's", /Customer: Lakshmi Motor Co Ct \(\+9971424058\)/.test(m) && /Placed by:/.test(m) && !new RegExp(AGENT.slice(-10)).test(m.split('Placed by')[0]), m);
    check('his OK says what it really does: approved on the portal with his login, the order placed', /approves it there with your login/.test(m) && /places the order/.test(m), m);
    check('the FYI copy has no "Reply OK" and says it is for information', copies.length && !/Reply \*OK/.test(copies[0]) && /Sirf jaankari/.test(copies[0]), copies[0]);
    // After his OK: no second "Reply OK" notice from the portal step.
    const realSubmit = lossPortal.submit;
    delete require.cache[require.resolve('../src/core/lossPortal')];
    const lp = require('../src/core/lossPortal');
    o.lossApprovedBy = 'Prateek Sir';
    o.lossPortal = { requestNumber: 'REQ-77' };
    out.length = 0;
    copies.length = 0;
    const said = [];
    const agentTold = [];
    const fakeBot = { transport: { sendText: async (to, text) => (said.push({ to, text }), 'id') }, tellAgentLossRequest: (x) => agentTold.push(x.id), askRestOnEta: () => {} };
    portal.requestLossApproval = async () => ({ request_id: 'REQ-77' });
    await lp.submit(fakeBot, o, { loss: FULL }).catch((e) => said.push({ err: e.message }));
    check('after his OK: no second "Reply OK" to him, no FYI copy of it', !said.some((x) => x.err) && agentTold.includes(o.id) && !said.some((x) => x.text && /Reply \*OK/.test(x.text)) && !copies.some((x) => /Reply \*OK/.test(x)), { said, copies });
    lossPortal.submit = realSubmit;
    // The agent hears it is approved, not "approve hote hi".
    const agentOut = [];
    const t2 = cb.transport;
    cb.transport = { ...t2, sendToChat: async (to, text) => (agentOut.push(text), 'id') };
    cb.afterReply = async (c, fn) => fn();
    o.lossNoticeAt = Date.now();
    o.lossReqToldAgent = null;
    cb.tellAgentLossRequest(o);
    await new Promise((r) => setTimeout(r, 20));
    check('the agent hears it is approved and the order number follows', agentOut.length === 1 && /approve kar diya|approved the loss billing/i.test(agentOut[0]) && /REQ-77/.test(agentOut[0]) && !/777|999\.27|cost/i.test(agentOut[0]), agentOut);
    cb.transport = t2;
    fyi.copy = realCopy;
    portal.hasApprover = realHas;
  }

  console.log(`\n${failures ? '❌ ' + failures + ' FAILED' : '✅ all passed'} (${passes} passed)`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
