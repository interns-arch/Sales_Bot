#!/usr/bin/env node
'use strict';
// MODULE 10, ALL MODULES TOGETHER (founder, 3 Nov). Every module on, one in-memory store, a made-up portal
// and made-up people, with the failures that really happened as scenarios. Nothing is sent: there is no
// transport here to send with. No database, WhatsApp or model.
//
//   npm run test:regression
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-regression-test');
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
process.env.DATABASE_URL = '';
process.env.DEALER_PORTAL_BASE_URL = '';
process.env.DEALER_PORTAL_USERNAME = '';
process.env.DEALER_PORTAL_PASSWORD = '';
process.env.GEMINI_API_KEY = '';
for (const f of ['ENGINE', 'INTELLIGENCE', 'TASKS', 'MEMORY', 'PART_SEARCH', 'HANDOVER', 'ORDER_STATUS', 'LOSS', 'DOC_LINKS']) process.env['CONVERSATION_' + f] = 'shadow';

const config = require('../src/config');
const store = require('../src/store');
const engine = require('../src/core/convo/engine');
const memRepo = require('../src/core/convo/memRepo');
const builder = require('../src/core/convo/contextBuilder');
const gc = require('../src/core/groupCustomer');
const dir = require('../src/core/staffDirectory');
const teamNames = require('../src/core/teamNames');
const salesOrder = require('../src/core/salesOrder');
const customers = require('../src/core/customers');
const takeover = require('../src/core/takeover');
const portal = require('../src/integrations/dealerPortal');
const parts = require('../src/core/parts');
const orderMap = require('../src/core/orderMap');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 700) : ''}`);
}

const GROUP = '120363000000000967';
const GROUP2 = '120363000000000968';
const OURS = '120363000000000969';
const NOLINK = '120363000000000970';
const WAG = `wag-${GROUP}@whapi`;
const CUST = '919000094001';
const CUST2 = '919000094002';
const AGENT = '919000094003';
const SOLO = '919000094009';
const ACCOUNT = 9407;
const NAME = 'Sample Motors';
const GKEY = `g:${GROUP}`;
let now = Date.parse('2026-11-04T06:00:00Z');
let seq = 0;
let repo;
let takenOver = new Set();

const inG = (from, body, x = {}, g = GROUP) => ({ from, chatId: `wag-${g}@whapi`, isGroup: true, whapiGroup: g, profileName: x.name || (from === AGENT ? 'Agent Amit' : from === CUST2 ? 'Sunil' : 'Ravi'), id: x.id || 'g' + ++seq, contextId: x.quote || null, body, hasMedia: Boolean(x.media), mediaType: x.media || 'text', type: x.media || 'text', fileName: x.file || null, voice: x.media === 'ptt' });
const in1 = (from, body, x = {}) => ({ from, chatId: from + '@cloud', isGroup: false, profileName: x.name || 'Solo', id: x.id || 'c' + ++seq, contextId: x.quote || null, body, hasMedia: Boolean(x.media), mediaType: x.media || 'text', type: x.media || 'text', fileName: x.file || null });
const fresh = () => {
  engine._reset();
  repo = memRepo.create();
  engine._useRepo(repo);
  engine._useClock(() => now);
  takenOver = new Set();
};
const say = async (m) => {
  engine.incoming(m);
  await engine.settled();
  now += 60000;
};
const out = async (to, text, x = {}) => {
  engine.outgoing({ to, text, wamid: x.wamid || 'OUT' + ++seq, ...x });
  await engine.settled();
  now += 60000;
};
const insight = async (id, chat = GKEY) => {
  const msgs = await repo.chatMessages(chat, 60);
  const m = msgs.find((x) => x.msg_id === id);
  return m ? (await repo.recentInsights(chat, 60)).find((i) => i.msg_key === m.msg_key) : null;
};
const tasks = () => [...repo._tasks.values()];
const P = (partNo, name, available, price = null) => ({ partNo, name, available, price, brand: 'MARUTI' });
const CATALOGUE = [P('33400M68P20', 'Clutch Wire | Maruti Swift', 3, 410), P('33400M68P21', 'Clutch Wire | Maruti Swift', 0), P('71821M55R00', 'Bumper | Maruti Baleno', 2, 800), P('71731M68P00', 'Bumper | Maruti Swift', 0), P('71711M68P00', 'Bumper | Maruti Swift', 4, 900), P('16510M68K20', 'Oil Filter | Swift', 5, 300), P('97552M77L00', 'Bracket | Ertiga', 1, 120), P('54500C7000', 'Arm | i20', 1, 700)];
const row = (order_id, o = {}) => ({ order_id, status: 'confirmed', do_status: 'confirmed', order_kind: 'SO', odoo_so_name: String(230000 + order_id), tracker_status: 'DO Confirmed', invoice_status: 'pending', invoice_no: null, dispatched_at: null, customer_name: NAME, buyer_name: NAME, order_date: '2026-11-03T10:00:00', workflow_stage: null, lines: [{ part_no: '16510M68K20', quantity: 2, price: 300, discounted_unit_price: '300.00', base_price: 999 }], ...o });
const ORDERS = { 3402: row(3402), 3403: row(3403, { invoice_no: 'CT-DL-26-27/4280', tracker_status: 'packed' }), 3174: row(3174, { status: 'Unallocated', do_status: 'pending', tracker_status: 'pending' }), 3337: row(3337, { status: 'cancelled', do_status: 'cancelled', tracker_status: 'cancelled' }), 9001: row(9001, { customer_name: 'Other Shop', buyer_name: 'Other Shop' }) };
const allSrc = () => fs.readdirSync(path.join(__dirname, '../src/core/convo')).filter((f) => f.endsWith('.js')).map((f) => [f, fs.readFileSync(path.join(__dirname, '../src/core/convo', f), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')]);

async function main() {
  gc.isStaffNumber = (p) => String(p).slice(-10) === AGENT.slice(-10);
  gc.isAgentNumber = gc.isStaffNumber;
  gc.get = (id) => (String(id).includes(GROUP) || String(id).includes(GROUP2) ? { buyerId: ACCOUNT, name: NAME, phone: CUST } : null);
  gc.isInternal = (id) => String(id).includes(OURS);
  salesOrder.activeCustomer = () => null;
  customers.known = () => null;
  dir.whoIsSync = (p) => ({ roles: String(p).slice(-10) === AGENT.slice(-10) ? ['sales team (takes orders for customers)'] : [], staff: false });
  teamNames.namesOurPerson = (t) => /prateek/i.test(String(t));
  takeover.active = (id) => takenOver.has(id);
  takeover.blocks = (id) => takenOver.has(id);
  portal.enabled = () => true;
  const n = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  portal.searchByName = async (q) => {
    const k = n(q);
    const words = String(q).toLowerCase().split(/\s+/);
    const rows = CATALOGUE.filter((p) => n(p.partNo).includes(k) || words.every((w) => p.name.toLowerCase().includes(w)));
    return { total: rows.length, top: rows };
  };
  parts.family = async (stem) => CATALOGUE.filter((p) => n(p.partNo).startsWith(n(stem))).map((p) => ({ partNo: p.partNo, name: p.name, brand: p.brand }));
  parts.nearNumbers = async (no) => (n(no) === '17821M55R00' ? [{ partNo: '71821M55R00', name: 'Bumper | Maruti Baleno', similarity: 0.5 }] : []);
  parts.namesOf = async () => new Map();
  portal.order = async (id) => {
    if (!ORDERS[id]) throw Object.assign(new Error('HTTP 404'), { status: 404 });
    return ORDERS[id];
  };
  portal.trackOrder = async () => null;
  portal.invoiceStatus = async () => ({ invoiced: false });
  portal.recentOrders = async () => Object.values(ORDERS);
  orderMap.portalIdFor = async (t) => (/^ORD-/.test(t) ? { botOrderId: t, portalOrderId: null, status: null } : { botOrderId: null, portalOrderId: t });
  orderMap.byPortalId = async () => null;
  orderMap.openFor = () => [];
  config.lossBilling = { ...(config.lossBilling || {}), approvers: { '919000094500': 'Prateek Sir' } };
  const held = { id: 'ORD-77', status: 'awaitingPayment', chatId: WAG, lines: [{ partNo: 'X1', qty: 1 }], portalCustomer: { buyerId: ACCOUNT, name: NAME } };
  store.orders = () => [held];

  console.log('\n[R1] Live: words on a photo read as an order confirmation');
  {
    fresh();
    await say(inG(CUST, 'Swift bumper chahiye', { id: 'C0' }));
    await out(WAG, 'Draft SO bhej diya. Sahi hai? (haan / nahi)', { wamid: 'B1' });
    await say(inG(CUST, 'haan', { id: 'C1', media: 'image' }));
    const i = await insight('C1');
    check('"haan" on a photo is not a yes', i.confirmation !== 'yes', i);
    await say(inG(CUST, 'haan', { id: 'C2' }));
    check('typed, it is', (await insight('C2')).confirmation === 'yes', await insight('C2'));
    await out(WAG, 'Draft SO bhej diya. Sahi hai? (haan / nahi)', { wamid: 'B2' });
    await say(inG(CUST, 'ok', { id: 'C3' }));
    check('"ok" is never an order confirmation', (await insight('C3')).confirmation !== 'yes', await insight('C3'));
  }

  console.log("\n[R2] Live: a staff ledger PDF got a reply from the bot");
  {
    fresh();
    await say(inG(AGENT, 'MS_Singh_Motors_DueDays_04Nov2026.pdf', { id: 'L1', media: 'document', file: 'MS_Singh_Motors_DueDays_04Nov2026.pdf' }));
    const i = await insight('L1');
    check('no reply is needed', i.needs_response === 'no' && i.sender_role === 'agent', i);
    check('nothing searched, nobody handling, no fact', repo._partSearches.length === 0 && repo._memory.size === 0 && repo._orderChecks.length === 0, repo._partSearches);
  }

  console.log('\n[R3] Live: a customer speaking to our employee, and the bot answering');
  {
    fresh();
    await say(inG(CUST, 'Prateek sir discount dekh lo', { id: 'E1' }));
    check('for the employee, no reply needed', (await insight('E1')).audience === 'employee' && (await insight('E1')).needs_response === 'no', await insight('E1'));
    check('it waits for that person', [...repo._handover.values()][0].state === 'addressed_person', [...repo._handover.values()]);
    await out(WAG, 'Ji sir bataiye');
    check('the bot speaking over them is caught', repo._handoverEvents.some((e) => e.event === 'bot_spoke_during_handover'), repo._handoverEvents);
    await say(inG(AGENT, 'Sir dekh raha hoon', { id: 'E2' }));
    const c = await builder.build(repo, { chatKey: GKEY });
    check('the staff reply is in the context, with what is covered', c.group.handling[0].staffReplies[0].text === 'Sir dekh raha hoon' && c.group.handling[0].repliedTo.length === 1, c.group.handling);
  }

  console.log('\n[R4] Live: payment details read as a part request');
  {
    fresh();
    await say(inG(CUST, 'Payment done 5000 UTR 416512345678', { id: 'P1' }));
    await say(inG(CUST, 'CMS123456AB bank ref payment done', { id: 'P2' }));
    check('it is a payment', (await insight('P1')).intent === 'payment' && (await insight('P2')).intent === 'payment', [await insight('P1'), await insight('P2')]);
    check('no part search', repo._partSearches.length === 0, repo._partSearches);
    check('no part remembered (live: Sea Hawk bank reference)', ![...repo._memory.values()].some((f) => f.kind === 'part_enquired'), [...repo._memory.values()]);
    check('a payment task, with no parts', tasks().every((t) => t.kind === 'payment' && !t.parts.length), tasks());
    fresh();
    await say(inG(AGENT, 'OK PAY-25ML', { id: 'P3' }, OURS));
    const i = await insight('P3', `g:${OURS}`);
    check('live: "OK PAY-UKU2" is a decision for the bot', i.audience === 'bot' && i.intent === 'instruction', i);
    check('and no part', repo._partSearches.length === 0);
  }

  console.log('\n[R5] Live: told an order was made when the portal refused it');
  {
    fresh();
    await out(WAG, '✅ Order punch aur confirm ho gaya — order no. 99999 · SO 23599999');
    check('said punched, no such order: caught', repo._orderChecks[0].verdict === 'not_on_portal', repo._orderChecks);
    await out(WAG, '✅ Order punch aur confirm ho gaya — order no. 3337 · SO 233337');
    check('said punched, cancelled: caught', repo._orderChecks[1].verdict === 'said_but_cancelled', repo._orderChecks);
    await out(WAG, '✅ Order punch aur confirm ho gaya — order no. 3402 · SO 233402');
    check('said punched, on the portal: agrees', repo._orderChecks[2].verdict === 'portal_agrees', repo._orderChecks);
    await say(inG(CUST, 'ORD-77 ka status', { id: 'H1' }));
    const a = repo._orderChecks.find((c) => c.kind === 'asked');
    check('a held order is held, never "placed"', a.orders[0].stage === 'payment_held' && !/placed|punch/i.test(a.proposed), a);
  }

  console.log('\n[R6] Live: several parts mixed up');
  {
    fresh();
    await say(inG(CUST, 'Honda City headlight chahiye', { id: 'M1' }));
    await say(inG(CUST, 'Swift bumper chahiye', { id: 'M2' }));
    const before = tasks().length;
    await say(inG(CUST, 'ye wala book kar do', { id: 'M3' }));
    const link = await repo.taskLink((await repo.chatMessages(GKEY, 5)).find((m) => m.msg_id === 'M3').msg_key);
    check('two open: which one is not guessed', before === 2 && link.decision === 'ask' && link.candidates.length === 2, link);
    await say(inG(CUST, 'Honda City projector wala', { id: 'M4' }));
    const l2 = await repo.taskLink((await repo.chatMessages(GKEY, 6)).find((m) => m.msg_id === 'M4').msg_key);
    const city = tasks().find((t) => t.vehicle === 'city');
    check('"projector wala" with the car goes with the headlight, not the bumper', l2.task_id === city.id, { l2, tasks: tasks() });
    check('each car has its own task', tasks().filter((t) => t.vehicle).length === 2);
    fresh();
    await say(inG(CUST, 'Swift bumper chahiye', { id: 'T1', name: 'Ravi' }));
    await say(inG(CUST2, 'Baleno mirror chahiye', { id: 'T2' }));
    await say(inG(AGENT, 'bumper 4500', { id: 'T3', quote: 'T1' }));
    const hand = [...repo._handover.values()].filter((s) => s.state !== 'bot');
    check('two customers, one group: the agent on one does not stop the other', hand.length === 1 && hand[0].replied_to.some((e) => e.msgId === 'T1') && !hand[0].pending.concat(hand[0].replied_to).some((e) => e.msgId === 'T2'), hand);
  }

  console.log('\n[R7] Live: billed by hand, and the bot not knowing');
  {
    fresh();
    await say(inG(CUST, 'order 3403 ka status', { id: 'B1' }));
    const a = repo._orderChecks[0];
    check('the portal says billed, whoever billed it', a.orders[0].stage === 'billed' && a.orders[0].invoiceNo === 'CT-DL-26-27/4280', a);
    await out(WAG, 'Order 3403 ki packing chal rahi hai');
    check('the bot saying otherwise is caught', repo._orderChecks[0].verdict === 'differs', repo._orderChecks[0]);
  }

  console.log('\n[R8] Live: a similar part offered as the exact one');
  {
    fresh();
    await say(inG(CUST, '17821M55R00 chahiye', { id: 'S1' }));
    const s = repo._partSearches[0];
    check('live Car Shoppe: a number nobody has is not found, and the close one is only that', s.search_case === 'not_found' && s.result.closeNumbers[0].partNo === '71821M55R00' && /not the one you wrote/.test(s.proposed), s);
    await out(WAG, '71821M55R00 available hai');
    check('the bot showing the close one is measured', repo._partSearches[0].verdict === 'bot_offered_close', repo._partSearches[0]);
    fresh();
    await say(inG(CUST, 'Bracket 71731M68P00', { id: 'S2' }));
    check('live Car Shoppe: a number on the portal is theirs, whatever word came with it; out of stock', repo._partSearches[0].search_case === 'exact_out_of_stock' && repo._partSearches[0].asked === '71731M68P00', repo._partSearches);
    check('...and what is near is marked: no fit claimed', repo._partSearches[0].result.related.every((r) => r.fitClaimed === false), repo._partSearches[0].result);
  }

  console.log('\n[R9] Live: duplicates');
  {
    fresh();
    await say(inG(CUST, '33400M68P20 chahiye', { id: 'D1' }));
    await say(inG(CUST, '33400M68P20 chahiye', { id: 'D1' }));
    check('one message delivered twice: one of everything', (await repo.chatMessages(GKEY, 9)).length === 1 && repo._partSearches.length === 1 && [...repo._memory.values()].every((f) => f.evidence_count === 1), [...repo._memory.values()]);
    fresh();
    await out(WAG, '[file] SO 233402 - Order 3402 - Sample Motors.pdf - x', { kind: 'document' });
    await out(WAG, '[file] Bill CT 1 - Order 3402.pdf - x', { kind: 'document' });
    await out(WAG, '[file] Bill CT 1 - Order 3402.pdf - x', { kind: 'document' });
    check('live order 3172: the same bill again is flagged', repo._docLinks[2].verdict === 'duplicate', repo._docLinks);
    const order = { id: 'ORD-5', chatId: WAG, portalCustomer: { name: NAME, buyerId: ACCOUNT } };
    const loss = { lines: [{ partNo: 'X1', qty: 1, sell: 10, sellEx: 8, cost: 12, loss: 4 }], total: 4 };
    engine.lossEvent('requested', { order, loss, requestNumber: 'REQ-1' });
    engine.lossEvent('requested', { order, loss, requestNumber: 'REQ-2' });
    await engine.settled();
    check('a second loss request for one order is caught', repo._lossEvents.some((e) => e.event === 'duplicate_request'), repo._lossEvents);
  }

  console.log('\n[10] Who is writing, and what they send');
  {
    fresh();
    await say(in1(SOLO, '16510M68K20 chahiye', { id: 'I1' }));
    const k = `c:${SOLO}`;
    check('a 1:1: for the bot, and searched like a group', (await insight('I1', k)).audience === 'bot' && repo._partSearches[0].search_case === 'exact_in_stock', repo._partSearches);
    check('no account: no memory (a similar name is never used)', repo._memory.size === 0, [...repo._memory.values()]);
    await say(inG(CUST, '16510M68K20 chahiye', { id: 'I2' }));
    check('a linked group: remembered on the account', [...repo._memory.values()].some((f) => f.customer_id === ACCOUNT && f.key === '16510M68K20'), [...repo._memory.values()]);
    await say(inG(CUST, '97552M77L00 chahiye', { id: 'I3' }, NOLINK));
    check('a group with no account: searched, nothing remembered', repo._partSearches.some((s) => s.asked === '97552M77L00') && ![...repo._memory.values()].some((f) => f.key === '97552M77L00'), [...repo._memory.values()]);
    fresh();
    await out(WAG, 'Sahi hai? (haan / nahi)');
    await say(inG(CUST2, 'haan', { id: 'O1' }));
    const o = await insight('O1');
    check('another member saying haan to a question they were not asked is not taken as an order', o.confirmation !== 'yes' || o.sender_role === 'customer', o);
    fresh();
    await say(inG(CUST, '', { id: 'V1', media: 'ptt' }));
    check('a voice note: known unread, nothing made up', ['voice_unread'].includes((await insight('V1')).attachment) && repo._partSearches.length === 0, await insight('V1'));
    await say(inG(CUST, '', { id: 'V2', media: 'image' }));
    const iv = await insight('V2');
    check('a photo with no words: known unread', /unread/.test(String(iv.attachment)), iv);
    await say(inG(CUST, '33400M68P20', { id: 'V3', media: 'image' }));
    check('a number written on a photo is still searched', repo._partSearches.some((s) => s.asked === '33400M68P20'), repo._partSearches);
    check('...but not remembered: words on a photo', ![...repo._memory.values()].some((f) => f.key === '33400M68P20'), [...repo._memory.values()]);
    await say(inG(AGENT, 'Sir ye check kar lijiye', { id: 'V4', media: 'image' }));
    check("our person's photo: no reply needed", (await insight('V4')).needs_response === 'no', await insight('V4'));
    fresh();
    await say(inG(AGENT, 'Sir aapka order ready hai 33400M68P20', { id: 'W1' }, OURS));
    check('our own group: nobody stored as a customer, nothing remembered', (await insight('W1', `g:${OURS}`)).sender_role !== 'customer' && repo._memory.size === 0 && repo._handover.size === 0, await insight('W1', `g:${OURS}`));
  }

  console.log('\n[11] A person takes over, and comes back');
  {
    fresh();
    await say(inG(CUST, 'Swift bumper chahiye', { id: 'K1' }));
    takenOver.add(WAG);
    await say(inG(CUST, 'kitne ka?', { id: 'K2' }));
    check('the reading says no reply', (await insight('K2')).needs_response === 'no', await insight('K2'));
    await out(WAG, 'PAY-25ML collection group ko bhej diya');
    check('collection passes on purpose, and is marked so', repo._handoverEvents.find((e) => e.event === 'bot_spoke_during_handover').detail.ourReference === true, repo._handoverEvents);
    takenOver.delete(WAG);
    await say(inG(CUST, 'hello?', { id: 'K3' }));
    const b = repo._handoverEvents.find((e) => e.event === 'handed_back');
    check('handed back: the plan has all that waited', b && b.detail.plan.action === 'answer' && b.detail.plan.catchUp.length >= 2, b);
  }

  console.log('\n[12] Part searches, and orders of both kinds');
  {
    fresh();
    await say(inG(CUST, '33400M68P20 chahiye', { id: 'Q1' }));
    let s = repo._partSearches[0];
    check('exact and in stock, with its revision (founder, 2 Nov)', s.search_case === 'exact_in_stock' && s.result.sameFamily[0].partNo === '33400M68P21', s);
    await say(inG(CUST, 'C7000 chahiye', { id: 'Q2' }));
    s = repo._partSearches[1];
    check('a piece of a number: every match', s.search_case === 'incomplete' && s.result.options[0].partNo === '54500C7000', s);
    await say(inG(CUST, 'order 3402 ka status', { id: 'Q3' }));
    await say(inG(CUST, 'order 3174 ka status', { id: 'Q4' }));
    const ask = repo._orderChecks.filter((c) => c.kind === 'asked');
    check('a normal order and an advance order, kept apart', ask[0].orders[0].type === 'normal' && ask[1].orders[0].type === 'advance' && ask[1].orders[0].stage === 'advance_submitted', ask);
    await say(inG(CUST, 'order 9001 ka status', { id: 'Q5' }));
    const not = repo._orderChecks.find((c) => c.ref === '9001');
    check("another shop's order: refused, nothing kept", not.result === 'not_theirs' && not.orders.length === 0 && !/Other Shop/.test(JSON.stringify(not)), not);
  }

  console.log('\n[13] Loss billing and documents');
  {
    fresh();
    const order = { id: 'ORD-6', chatId: WAG, requestedBy: 'Agent Amit', portalCustomer: { name: NAME, buyerId: ACCOUNT } };
    const loss = { lines: [{ partNo: 'SECRET1', qty: 1, sell: 10, sellEx: 8, cost: 777, loss: 4 }], total: 4 };
    engine.lossEvent('requested', { order, loss, requestNumber: 'REQ-1' });
    await engine.settled();
    check('live request: waits for approval in this lane, with his text kept', repo._lossCases.get('ORD-6').state === 'awaiting_approval' && /777/.test(repo._lossCases.get('ORD-6').proposed.approver), repo._lossCases.get('ORD-6'));
    await out(WAG, 'Aapka order process ho raha hai');
    check('a neutral message to the customer: no alarm', !repo._lossEvents.some((e) => e.event === 'disclosure'), repo._lossEvents);
    await out(WAG, 'Is order pe loss billing lag rahi hai');
    check('a loss word in the customer group: caught', repo._lossEvents.some((e) => e.event === 'disclosure'), repo._lossEvents);
    await out(WAG, '[file] SO 233402 - Order 3402 - Sample Motors.pdf - x', { kind: 'document' });
    await out(WAG, '[file] SO 233403 - Order 3403 - Sample Motors.pdf - x', { kind: 'document' });
    await out(WAG, '[file] Bill CT 1 - Order 3402.pdf - x', { kind: 'document' });
    const so = repo._docLinks.find((d) => d.order_id === '3402' && d.doc_type === 'so');
    check('two SOs: the bill replies to its own', repo._docLinks[2].verdict === 'would_reply' && repo._docLinks[2].plan.replyTo === so.message_id, repo._docLinks);
  }

  console.log('\n[14] The context, for one message');
  {
    fresh();
    await say(inG(CUST, 'Honda City bumper chahiye 16510M68K20', { id: 'X1' }));
    await say(inG(CUST, 'order 3402 ka status', { id: 'X2' }));
    const order = { id: 'ORD-8', chatId: WAG, portalCustomer: { name: NAME, buyerId: ACCOUNT } };
    engine.lossEvent('requested', { order, loss: { lines: [{ partNo: 'Z', qty: 1, sell: 10, sellEx: 8, cost: 777, loss: 4 }], total: 4 }, requestNumber: 'R' });
    await engine.settled();
    const c = await builder.build(repo, { chatKey: GKEY });
    check('who, what and what is remembered', c.latest.text === 'order 3402 ka status' && c.customer.id === ACCOUNT && c.customer.memory.partsAsked.length === 1, c.customer);
    check('the orders the portal was last read for, with when', c.customer.verifiedOrders[0].orders[0].orderNo === 3402 && c.customer.verifiedOrders[0].at > 0 && c.customer.verifiedOrders[0].source === 'the portal, when it was asked', c.customer.verifiedOrders);
    const said = builder.asPrompt(c);
    check('a model is given the stage, short', /Order 3402: /.test(said) && said.length <= 2500, said);
    const everything = JSON.stringify(c) + said;
    check('no cost, margin or loss anywhere in it', !/777|\b999\b|base_price|margin|lossPortal|\bcost\b/i.test(everything), everything.slice(0, 500));
    await say(in1(SOLO, 'order 3402 ka status', { id: 'X3' }));
    const other = await builder.build(repo, { chatKey: `c:${SOLO}` });
    check("someone else's context has nothing of this account's orders", !other.customer && !/3402.*billed/.test(JSON.stringify(other.group.recent.filter((m) => m.kind === 'bot'))), other.customer);
  }

  console.log('\n[15] All together, safely');
  {
    fresh();
    repo.insertPartSearch = async () => {
      throw new Error('boom');
    };
    repo.rememberFact = async () => {
      throw new Error('boom');
    };
    await say(inG(CUST, 'Prateek sir 33400M68P20 dekh lo', { id: 'F1' }));
    check('one module failing does not cost the others', Boolean(await insight('F1')) && repo._handover.size === 1, repo._handover.size);
    fresh();
    const was = {};
    for (const k of ['intelligence', 'tasks', 'memory', 'partSearch', 'handover', 'orderStatus', 'loss', 'docLinks']) {
      was[k] = config.conversationEngine[k];
      config.conversationEngine[k] = 'off';
    }
    await say(inG(CUST, '33400M68P20 chahiye', { id: 'Z1' }));
    await say(inG(CUST, 'order 3402 ka status', { id: 'Z2' }));
    await out(WAG, '✅ Order punch aur confirm ho gaya — order no. 3402');
    await out(WAG, '[file] SO 1 - Order 3402 - S.pdf - x', { kind: 'document' });
    check('all off: the messages only', (await repo.chatMessages(GKEY, 9)).length === 4 && !repo._partSearches.length && !repo._orderChecks.length && !repo._docLinks.length && !repo._handover.size && !tasks().length && !repo._memory.size, repo._orderChecks);
    Object.assign(config.conversationEngine, was);
    // live.js is the one that acts, and only when switched on: it has its own test (test:live-quiet).
    for (const [f, src] of allSrc().filter(([name]) => name !== 'live.js')) {
      check(`${f}: no way to send, punch, approve or submit`, !/transport\.|\.send(Text|ToChat|Document|Template)\(|sendToChat|\.confirm\(|confirmSO|cancelOrder|commercialAnalyze|requestLossApproval|advanceOrder\(|handleMessage|createPart|createCustomer|createDiscountRule/.test(src), f);
    }
    const flags = ['memory', 'partSearch', 'handover', 'orderStatus', 'loss', 'docLinks'];
    const off = String(require('child_process').execSync(`node -e "for(const k of Object.keys(process.env))if(k.startsWith('CONVERSATION_'))delete process.env[k];console.log(JSON.stringify(require('./src/config').conversationEngine))"`, { cwd: path.join(__dirname, '..'), env: { ...process.env, DATA_DIR: SCRATCH, SHARED_DIR: SCRATCH } }));
    const cfg = JSON.parse(off.trim().split('\n').pop());
    check('every module is off unless asked for', flags.every((f) => cfg[f] === 'off') && cfg.memoryEmbed === false, cfg);
    const mig = fs.readdirSync(path.join(__dirname, '../migrations')).filter((f) => /^01[1-9]_.*\.sql$/.test(f) && !f.includes('.down.'));
    check('migrations 011 to 019: all there, each with a way back', mig.length === 9 && mig.every((f) => fs.existsSync(path.join(__dirname, '../migrations', f.replace('.sql', '.down.sql')))), mig);
    check('...and none removes or changes an old table', mig.every((f) => !/\b(DROP|TRUNCATE|DELETE\s+FROM|UPDATE\s+bot_(?!conv|customer|part|handover|order|loss|doc))/i.test(fs.readFileSync(path.join(__dirname, '../migrations', f), 'utf8').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n'))), mig);
  }

  console.log(`\n${failures ? '❌ ' + failures + ' FAILED' : '✅ all passed'} (${passes} passed)`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
