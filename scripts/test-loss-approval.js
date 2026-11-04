#!/usr/bin/env node
'use strict';
// MODULE 8, LOSS BILLING APPROVAL. No database, WhatsApp, portal or model: an in-memory store and
// made-up numbers. Nothing here can send or submit.
//
//   npm run test:loss
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-loss-test');
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
process.env.DATABASE_URL = '';
process.env.DEALER_PORTAL_BASE_URL = '';
process.env.DEALER_PORTAL_USERNAME = '';
process.env.DEALER_PORTAL_PASSWORD = '';
process.env.GEMINI_API_KEY = '';
process.env.CONVERSATION_ENGINE = 'shadow';
process.env.CONVERSATION_LOSS = 'shadow';

const config = require('../src/config');
const engine = require('../src/core/convo/engine');
const la = require('../src/core/convo/lossApproval');
const memRepo = require('../src/core/convo/memRepo');
const lossBilling = require('../src/core/lossBilling');
const gc = require('../src/core/groupCustomer');
const salesOrder = require('../src/core/salesOrder');
const customers = require('../src/core/customers');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}

const APPROVER = '919000091000';
const AGENT = '919000091003';
const CUST = '919000091001';
const LOSS = { lines: [{ partNo: '16510M68K20', qty: 2, sell: 118, sellEx: 100, cost: 150, loss: 100, discount: 0 }, { partNo: '71711M68P00', qty: 1, sell: 590, sellEx: 500, cost: 600, loss: 100, discount: 5 }], total: 200 };
const AT = Date.parse('2026-11-04T06:00:00Z');
const E = { orderId: 'ORD-1', customer: 'Sample Motors', chatId: CUST + '@cloud', requestedBy: 'Agent Amit', loss: LOSS };
const start = () => la.decide(null, { type: 'detected', ...E }).next;
const COST = /150|600|\bcost\b|\bloss\b|margin|below/i;

async function main() {
  config.lossBilling = { ...(config.lossBilling || {}), approvers: { [APPROVER]: 'Prateek Sir' } };

  console.log('\n[1] Detected: the customer is told nothing of it');
  {
    const d = la.decide(null, { type: 'detected', ...E });
    check('waits for his approval; nothing goes to the portal', d.next.state === 'awaiting_approval' && !d.actions.some((a) => a.type === 'submit_to_portal'), d);
    const told = d.actions.find((a) => a.type === 'tell_customer').text;
    check('the customer hears the neutral line', told[0] === 'Your order is being processed. We will update you shortly.', told);
    for (const k of Object.keys(la.CUSTOMER)) check(`no internal word in "${k}", either language`, !la.CUSTOMER[k].some((t) => COST.test(t) || /approv.*(loss|portal)|prateek/i.test(t)), la.CUSTOMER[k]);
    const ask = d.actions.find((a) => a.type === 'ask_approver');
    for (const want of ['Sample Motors', 'ORD-1', '16510M68K20', '× 2', '118', '150', '200', 'Reason', 'Agent Amit']) check(`his request has ${want}`, ask.text.includes(want), ask.text);
    check('with approve and reject', ask.buttons.join() === 'LOSS_APPROVE_ORD-1,LOSS_REJECT_ORD-1', ask.buttons);
  }

  console.log('\n[2] Who sees what');
  {
    const c = start();
    check('the approver: cost and loss', /150/.test(la.viewFor('approver', c)) && /Total below cost/.test(la.viewFor('approver', c)), la.viewFor('approver', c));
    const ag = la.viewFor('agent', c);
    check('our agent: parts and selling price, no cost (founder, 20 Oct)', /16510M68K20/.test(ag) && /118/.test(ag) && !COST.test(ag), ag);
    check('a customer: the neutral line, no figure at all', la.viewFor('customer', c) === la.CUSTOMER.processing[0]);
    check('anyone else counts as a customer', la.viewFor('someone', c) === la.CUSTOMER.processing[0]);
  }

  console.log('\n[3] Only the approver, by the number it came from');
  {
    const c = start();
    let d = la.decide(c, { type: 'approve', fromPhone: AGENT, at: AT });
    check('an agent cannot approve', d.refused === 'not an approver' && d.next.state === 'awaiting_approval' && d.actions.length === 0, d);
    d = la.decide(c, { type: 'approve', fromPhone: CUST, at: AT });
    check('nor a customer', Boolean(d.refused) && d.actions.length === 0);
    d = la.decide(c, { type: 'approve', fromPhone: null, by: 'Prateek Sir', at: AT });
    check('nor someone who only says they are him', Boolean(d.refused) && d.actions.length === 0);
    d = la.decide(c, { type: 'reject', fromPhone: AGENT, at: AT });
    check('and an agent cannot reject', Boolean(d.refused) && d.next.state === 'awaiting_approval');
    d = la.decide(null, { type: 'approve', fromPhone: APPROVER, at: AT });
    check('nothing to approve: refused', Boolean(d.refused));
    d = la.decide(c, { type: 'approve', fromPhone: APPROVER, at: AT });
    check('he can, and who, when and on what is recorded', d.next.state === 'approved' && d.next.approval.by === 'Prateek Sir' && d.next.approval.at === AT && d.next.approval.signature === c.signature, d.next.approval);
    check('only then does it go to the portal, with one key', d.actions.length === 1 && d.actions[0].type === 'submit_to_portal' && d.actions[0].idempotencyKey === `ORD-1:${c.signature}`, d.actions);
  }

  console.log('\n[4] No bypass');
  {
    const c = start();
    let d = la.decide(c, { type: 'submitted', requestNumber: 'REQ-1' });
    check('no submission without his approval', Boolean(d.refused) && d.next.state === 'awaiting_approval', d);
    d = la.decide(null, { type: 'submitted', requestNumber: 'REQ-1' });
    check('nor with no case', Boolean(d.refused));
    d = la.decide(c, { type: 'portal_approved' });
    check('the portal approving is not his approval', Boolean(d.refused) && d.next.state === 'awaiting_approval');
    const ok = la.decide(c, { type: 'approve', fromPhone: APPROVER, at: AT }).next;
    d = la.decide(ok, { type: 'portal_approved' });
    check('his approval is not the portal\'s: two steps', Boolean(d.refused) && d.next.state === 'approved', d);
    const stale = { ...ok, signature: 'other' };
    d = la.decide(stale, { type: 'submitted', requestNumber: 'REQ-1' });
    check('approved on other lines: nothing goes', Boolean(d.refused));
  }

  console.log('\n[5] Once only');
  {
    const c = start();
    let d = la.decide(c, { type: 'detected', ...E });
    check('the same loss again asks nothing again', d.event === 'duplicate_ignored' && d.actions.length === 0, d);
    const ok = la.decide(c, { type: 'approve', fromPhone: APPROVER, at: AT }).next;
    d = la.decide(ok, { type: 'approve', fromPhone: APPROVER, at: AT + 1 });
    check('a second approval submits nothing, and keeps the first', d.actions.length === 0 && d.next.approval.at === AT, d);
    d = la.decide(ok, { type: 'reject', fromPhone: APPROVER, at: AT + 1 });
    check('a reject after an approve changes nothing', d.next.state === 'approved' && d.actions.length === 0);
    const sent = la.decide(ok, { type: 'submitted', requestNumber: 'REQ-1' }).next;
    check('submitted, and he is told', sent.state === 'submitted' && sent.live.requestNumber === 'REQ-1');
    d = la.decide(sent, { type: 'submitted', requestNumber: 'REQ-2' });
    check('no second submission', Boolean(d.refused) && d.next.live.requestNumber === 'REQ-1', d);
  }

  console.log('\n[6] The order changes');
  {
    const c = start();
    const changed = { ...LOSS, lines: [{ ...LOSS.lines[0], qty: 5 }] };
    let d = la.decide(c, { type: 'detected', ...E, loss: changed });
    check('before his answer: asked again on the new lines', d.event === 'changed_asked_again' && d.next.signature !== c.signature && d.actions.some((a) => a.type === 'ask_approver'), d.event);
    d = la.decide(d.next, { type: 'approve', fromPhone: APPROVER, signature: c.signature, at: AT });
    check('his answer to the old request does not count', Boolean(d.refused) && d.next.state === 'awaiting_approval', d);
    const ok = la.decide(c, { type: 'approve', fromPhone: APPROVER, at: AT }).next;
    d = la.decide(ok, { type: 'detected', ...E, loss: changed });
    check('after his approval: asked again, the approval gone', d.next.state === 'awaiting_approval' && d.next.approval === null, d.next);
    d = la.decide(d.next, { type: 'submitted', requestNumber: 'REQ-9' });
    check('...and it cannot go on the old approval', Boolean(d.refused));
    check('the same parts in another order are the same lines', la.signatureOf({ lines: [...LOSS.lines].reverse() }) === la.signatureOf(LOSS));
    const rej = la.decide(c, { type: 'reject', fromPhone: APPROVER, at: AT }).next;
    d = la.decide(rej, { type: 'detected', ...E, loss: changed });
    check('a rejected order stays closed', d.event === 'already_closed' && d.next.state === 'rejected', d);
  }

  console.log('\n[7] To the end');
  {
    const c = start();
    let d = la.decide(c, { type: 'reject', fromPhone: APPROVER, at: AT });
    check('he rejects: not submitted, the team is told, the customer gets a neutral line', d.next.state === 'rejected' && d.actions.map((a) => a.type).join() === 'notify_team,tell_customer' && !COST.test(d.actions[1].text[0]), d.actions);
    const sent = la.decide(la.decide(c, { type: 'approve', fromPhone: APPROVER, at: AT }).next, { type: 'submitted', requestNumber: 'REQ-1' }).next;
    d = la.decide(sent, { type: 'portal_approved' });
    check('the portal approves: the customer hears approved, and the order goes on', d.next.state === 'portal_approved' && d.actions.map((a) => a.type).join() === 'tell_customer,continue_order' && d.actions[0].text[0] === la.CUSTOMER.approved[0], d.actions);
    d = la.decide(sent, { type: 'portal_rejected' });
    check('the portal rejects: team told, neutral to the customer', d.next.state === 'portal_rejected' && !COST.test(d.actions[1].text[0]), d.actions);
    d = la.decide(sent, { type: 'withdrawn' });
    check('cancelled with a request open: he is asked to reject it', d.next.state === 'withdrawn' && /reject/.test(d.actions[0].text), d.actions);
    d = la.decide(c, { type: 'withdrawn' });
    check('cancelled before that: nothing to ask', d.next.state === 'withdrawn' && d.actions.length === 0, d.actions);
  }

  console.log('\n[8] Beside what really happens');
  {
    const fresh = () => {
      engine._reset();
      const r = memRepo.create();
      engine._useRepo(r);
      engine._useClock(() => now);
      return r;
    };
    let now = AT;
    let r = fresh();
    const order = { id: 'ORD-5', chatId: CUST + '@cloud', requestedBy: 'Agent Amit', portalCustomer: { name: 'Sample Motors', buyerId: 7 } };
    engine.lossEvent('requested', { order, loss: LOSS, requestNumber: 'REQ-5' });
    await engine.settled();
    let c = r._lossCases.get('ORD-5');
    check('a real request: the case stays waiting for him, the live lane has it', c.state === 'awaiting_approval' && c.live.requestNumber === 'REQ-5' && c.live.requestedAt === AT, c);
    check('what would have been said is kept', /your approval is needed/.test(c.proposed.approver) && c.proposed.customer[0] === la.CUSTOMER.processing[0], c.proposed);
    check('it went without his approval, on record', r._lossEvents.some((e) => e.event === 'live_requested_without_approval') && r._lossEvents.some((e) => e.event === 'detected'), r._lossEvents);
    now += 5 * 3600000;
    engine.lossEvent('live_approved', { order });
    await engine.settled();
    c = r._lossCases.get('ORD-5');
    check('the portal approves: how long it took; still no approval of his made up', c.live.outcome === 'approved' && c.live.hours === 5 && c.state === 'awaiting_approval' && c.approval === null, c);
    engine.lossEvent('live_approved', { order });
    await engine.settled();
    check('read twice, counted once', r._lossEvents.filter((e) => e.event === 'live_approved').length === 1, r._lossEvents);
    engine.lossEvent('requested', { order, loss: LOSS, requestNumber: 'REQ-5B' });
    await engine.settled();
    check('a second request for one order is caught', r._lossEvents.some((e) => e.event === 'duplicate_request' && e.detail.second === 'REQ-5B'), r._lossEvents);

    r = fresh();
    engine.lossEvent('requested', { order, requestNumber: 'REQ-6' });
    await engine.settled();
    c = r._lossCases.get('ORD-5');
    check('a request with no figures is still recorded, with nothing made up', c.live.requestNumber === 'REQ-6' && c.loss.lines.length === 0, c);
    engine.lossEvent('live_rejected', { order, why: 'Too low' });
    await engine.settled();
    check('rejected, with why', r._lossCases.get('ORD-5').live.outcome === 'rejected' && r._lossEvents.find((e) => e.event === 'live_rejected').detail.why === 'Too low');

    r = fresh();
    engine.lossEvent('live_approved', { order });
    await engine.settled();
    check('one that began before this was on: nothing invented', r._lossCases.size === 0 && r._lossEvents.length === 0, r._lossEvents);

    r = fresh();
    r.lossCase = async () => {
      throw new Error('boom');
    };
    engine.lossEvent('requested', { order, loss: LOSS, requestNumber: 'REQ-7' });
    await engine.settled();
    check('a failure here costs only this record, and throws nothing back', engine.stats().errors >= 1);

    const was = config.conversationEngine.loss;
    config.conversationEngine.loss = 'off';
    r = fresh();
    engine.lossEvent('requested', { order, loss: LOSS, requestNumber: 'REQ-8' });
    await engine.settled();
    check('off: no record', r._lossCases.size === 0 && r._lossEvents.length === 0);
    config.conversationEngine.loss = was;
  }

  console.log('\n[9] A loss word in a customer chat');
  {
    gc.isStaffNumber = (p) => String(p).slice(-10) === AGENT.slice(-10);
    gc.isAgentNumber = gc.isStaffNumber;
    gc.get = () => null;
    gc.isInternal = (id) => String(id).includes('999');
    salesOrder.activeCustomer = () => null;
    customers.known = () => null;
    const now = AT;
    engine._reset();
    const r = memRepo.create();
    engine._useRepo(r);
    engine._useClock(() => now);
    const say = async (to, text, extra = {}) => {
      engine.outgoing({ to, text, wamid: 'W' + Math.random(), ...extra });
      await engine.settled();
    };
    const hits = () => r._lossEvents.filter((e) => e.event === 'disclosure');
    await say(CUST + '@cloud', 'Aapka order process ho raha hai.');
    check('a neutral message: nothing', hits().length === 0);
    await say(CUST + '@cloud', 'Loss billing sent to the portal for approval');
    check('"loss billing" to a customer: caught', hits().length === 1 && hits()[0].chat_key === 'c:' + CUST, r._lossEvents);
    await say(CUST + '@cloud', 'This sells below cost, ghata hai');
    check('...in other words too', hits().length === 2);
    await say(AGENT + '@cloud', 'Loss billing sent to the portal for approval');
    check('to our own agent: allowed', hits().length === 2, hits());
    await say('wag-120363000000999@whapi', 'Loss billing sent');
    check('in our own group: allowed', hits().length === 2, hits());
    await say(CUST + '@cloud', 'Loss billing', { notDelivered: '131042' });
    check('one that never arrived reached nobody', hits().length === 2);
    await say(CUST + '@cloud', 'Sir loss billing dekhiye', { admin: 'Shop' });
    check('a person writing it counts too: it reached the customer', hits().length === 3 && hits()[2].actor === 'admin', hits());
    check('a word inside another is not it', la.discloses('Glossy finish, gloss black') === false);
  }

  console.log('\n[10] It only keeps');
  {
    const src = fs.readFileSync(path.join(__dirname, '../src/core/convo/lossApproval.js'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    check('no way to send, submit, order or call a model', !/transport\.|\.send[A-Z(]|sendToChat|requestLossApproval|orders\.|portal\.|dealerPortal|ai\._model|handleMessage|lossPortal/.test(src));
    const live = fs.readFileSync(path.join(__dirname, '../src/core/lossPortal.js'), 'utf8');
    check('the live flow only gains notes', (live.match(/noteShadow\(/g) || []).length === 4);
    const mig = fs.readFileSync(path.join(__dirname, '../migrations/018_loss_approvals.sql'), 'utf8');
    check('migration only adds', !/\b(DROP|TRUNCATE|ALTER|DELETE|UPDATE)\b/i.test(mig));
    const down = fs.readFileSync(path.join(__dirname, '../migrations/018_loss_approvals.down.sql'), 'utf8').split('\n').filter((l) => /^\s*DROP/i.test(l));
    check('down script touches only its own tables', down.length === 2 && down.every((l) => l.includes('bot_loss_')), down);
    check('off by default', !process.argv.includes('--x') && String(require('child_process').execSync('node -e "process.env.CONVERSATION_LOSS=\'\';console.log(require(\'./src/config\').conversationEngine.loss)"', { cwd: path.join(__dirname, '..'), env: { ...process.env, DATA_DIR: SCRATCH, SHARED_DIR: SCRATCH } })).includes('off'));
    check('the approver list is the live one', lossBilling.isApprover(APPROVER) && !lossBilling.isApprover(AGENT));
  }

  console.log(`\n${failures ? '❌ ' + failures + ' FAILED' : '✅ all passed'} (${passes} passed)`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
