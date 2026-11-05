#!/usr/bin/env node
'use strict';
// MODULE 7, ORDER TRACKING. No database, WhatsApp, real portal or model: an in-memory store, a made-up
// portal and made-up orders, in the shapes read live on 4 Nov.
//
//   npm run test:order-status
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-order-status-test');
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
process.env.CONVERSATION_INTELLIGENCE = 'shadow';
process.env.CONVERSATION_ORDER_STATUS = 'shadow';

const config = require('../src/config');
const store = require('../src/store');
const engine = require('../src/core/convo/engine');
const os7 = require('../src/core/convo/orderStatus');
const memRepo = require('../src/core/convo/memRepo');
const gc = require('../src/core/groupCustomer');
const dir = require('../src/core/staffDirectory');
const teamNames = require('../src/core/teamNames');
const salesOrder = require('../src/core/salesOrder');
const customers = require('../src/core/customers');
const portal = require('../src/integrations/dealerPortal');
const orderMap = require('../src/core/orderMap');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 600) : ''}`);
}

const NAME = 'Sample Motors';
const line = (part_no, quantity, price, more = {}) => ({ part_no, quantity, price, discounted_unit_price: String(price), ...more });
const row = (order_id, o = {}) => ({ order_id, status: 'confirmed', do_status: 'confirmed', order_kind: 'SO', odoo_so_name: String(230000 + order_id), tracker_status: 'DO Confirmed', invoice_status: 'pending', invoice_no: null, dispatched_at: null, customer_name: NAME, buyer_name: NAME, order_date: `2026-11-0${(order_id % 4) + 1}T10:00:00`, workflow_stage: null, lines: [line('16510M68K20', 2, 410)], ...o });
const ROWS = {
  3402: row(3402),
  3403: row(3403, { tracker_status: 'packed', invoice_no: 'CT-DL-26-27/4280' }),
  3404: row(3404, { tracker_status: 'dispatched', dispatched_at: '2026-11-03T10:00:00', invoice_no: 'CT-DL-26-27/4281' }),
  3405: row(3405, { tracker_status: 'delivered', dispatched_at: '2026-11-02T10:00:00', invoice_no: 'CT-DL-26-27/4282' }),
  3406: row(3406, { status: 'cancelled', do_status: 'cancelled', tracker_status: 'cancelled' }),
  3407: row(3407, { status: 'partial_cancelled' }),
  3174: row(3174, { status: 'Unallocated', do_status: 'pending', tracker_status: 'pending', lines: [line('71711M55R005PK', 1, 1935), line('71712M55R00', 2, 900)] }),
  3101: row(3101),
  3337: row(3337, { status: 'cancelled', do_status: 'cancelled', tracker_status: 'cancelled' }),
  9001: row(9001, { customer_name: 'Other Shop', buyer_name: 'Other Shop' }),
};
const INV = { 3402: { invoiced: true, invoice_no: 'CT-DL-26-27/5000' } };
let reads = [];
let down = false;
const deps = {
  available: () => true,
  order: async (id) => {
    reads.push('order ' + id);
    if (down) throw new Error('HTTP 503');
    if (!ROWS[id]) throw Object.assign(new Error('HTTP 404'), { status: 404 });
    return ROWS[id];
  },
  track: async (id) => (id === 3403 ? { orders: [{ order_id: 3403, payment_status: 'Pending' }] } : null),
  invoice: async (id) => INV[id] || { invoiced: false },
  recent: async (name) => {
    if (down) throw new Error('HTTP 503');
    return Object.values(ROWS).concat([row(8000, { customer_name: name + ' Junior', buyer_name: name + ' Junior' })]);
  },
  portalIdFor: async (t) => {
    if (/^ORD-1/.test(t)) return { botOrderId: t, portalOrderId: t === 'ORD-1630' ? '3337' : t === 'ORD-1511-ADV' ? '3101' : null };
    return { portalOrderId: t, botOrderId: null };
  },
  byPortalId: async (id) => ({ 3337: { botOrderId: 'ORD-1630', accountId: 77 }, 3101: { botOrderId: 'ORD-1511-ADV', accountId: 77 } }[id] || null),
  openFor: () => [],
  names: async () => new Map([['16510M68K20', 'Oil Filter| Swift']]),
};
const asCustomer = { reader: 'customer', customerId: 77, customerName: NAME };
const asAgent = { reader: 'agent', customerId: null, customerName: null };
const bot = (o) => ({ chatId: '91@cloud', lines: [{ partNo: 'X1', qty: 2, rate: 100, name: 'Filter' }], portalCustomer: { buyerId: 77, name: NAME }, createdAt: '2026-11-04T06:00:00Z', ...o });

const GROUP = '120363000000000937';
const WAG = `wag-${GROUP}@whapi`;
const CUST = '919000089001';
const AGENT = '919000089003';
const ACCOUNT = 77;
let now = Date.parse('2026-11-04T06:00:00Z');
let seq = 0;
let repo;
const inGroup = (from, body, extra = {}) => ({ from, chatId: WAG, isGroup: true, whapiGroup: GROUP, profileName: extra.name || 'Ravi', id: extra.id || 'g' + ++seq, contextId: null, body, hasMedia: false, type: 'text' });
const fresh = () => {
  engine._reset();
  repo = memRepo.create();
  engine._useRepo(repo);
  engine._useClock(() => now);
};
const say = async (m) => {
  engine.incoming(m);
  await engine.settled();
  now += 60000;
};
const out = async (to, text, extra = {}) => {
  engine.outgoing({ to, text, wamid: 'OUT' + ++seq, ...extra });
  await engine.settled();
  now += 60000;
};
const checks = (kind) => repo._orderChecks.filter((c) => c.kind === kind);

async function main() {
  console.log('\n[1] One stage each, never mixed');
  {
    const st = (id, inv) => os7.stageFromPortal(ROWS[id], inv);
    check('on the portal: punched', st(3402) === 'punched');
    check('a bill number makes it billed; a status word does not', st(3403) === 'billed' && st(3402, 'CT-1') === 'billed' && os7.stageFromPortal(row(1, { invoice_status: 'confirmed' })) === 'punched');
    check('dispatched and delivered', st(3404) === 'dispatched' && st(3405) === 'delivered');
    check('cancelled, and partly cancelled apart', st(3406) === 'cancelled' && st(3407) === 'partly_cancelled');
    check('Unallocated is an advance order waiting', st(3174) === 'advance_submitted');
    const b = (o) => os7.stageFromBot(bot(o));
    check('a cart is not a draft', b({ status: 'draft' }) === 'cart' && b({ status: 'draft', confirmAskedAt: 1 }) === 'draft_sent');
    check('approval, payment and credit stay apart', b({ status: 'approval' }) === 'approval_pending' && b({ status: 'awaitingPayment' }) === 'payment_held' && b({ status: 'awaitingCredit' }) === 'credit_held');
    check('a loss request is its own', b({ status: 'lossPortal' }) === 'loss_approval_pending');
    check('an advance offer is not an advance order', b({ status: 'eta-offered' }) === 'advance_offered');
    check('held as confirmed with no portal order is never "punched"', b({ status: 'confirmed', soNumber: '1' }) === 'not_on_portal');
  }

  console.log('\n[2] Read fresh from the portal');
  {
    reads = [];
    let r = await os7.read({ ref: '3402' }, asCustomer, deps);
    check('asked by number: read now', r.result === 'found' && reads.includes('order 3402') && r.orders[0].source === 'portal', r);
    check('a bill found on the invoice route counts', r.orders[0].stage === 'billed' && r.orders[0].invoiceNo === 'CT-DL-26-27/5000', r.orders[0]);
    const p = r.orders[0].parts[0];
    check('the part number, name, quantity and price', p.partNo === '16510M68K20' && /Oil Filter/.test(p.name) && p.qty === 2 && p.price === 410, p);
    r = await os7.read({ ref: '3174' }, asCustomer, deps);
    check('an advance order says which parts', r.orders[0].type === 'advance' && r.orders[0].parts.map((x) => x.partNo).join() === '71711M55R005PK,71712M55R00', r.orders[0]);
    const text = os7.proposedText(r, 'customer');
    check('...in what it would say, with the order number and quantity', /Order 3174/.test(text) && /advance order, booked/.test(text) && /71712M55R00 × 2/.test(text), text);
    r = await os7.read({ ref: '3403' }, asCustomer, deps);
    check('payment pending, from the portal, beside the stage', r.orders[0].payment === 'pending' && /billed \(bill CT-DL-26-27\/4280, payment pending\)/.test(os7.proposedText(r, 'customer')), os7.proposedText(r, 'customer'));
    r = await os7.read({ ref: 'ORD-1511-ADV' }, asCustomer, deps);
    check('a confirmed advance order: known by the bot\'s own -ADV record', r.orders[0].type === 'advance' && r.orders[0].stage === 'punched', r.orders[0]);
    r = await os7.read({ ref: '99999' }, asCustomer, deps);
    check('a number nobody has: not found', r.result === 'not_found' && /could not find order 99999/.test(os7.proposedText(r, 'customer')), r);
    down = true;
    r = await os7.read({ ref: '3402' }, asCustomer, deps);
    const r2 = await os7.read({}, asCustomer, deps);
    down = false;
    check('portal down: unverified, never an old status or "not found"', r.result === 'unverified' && r2.result === 'unverified' && /checking/.test(os7.proposedText(r, 'customer')) && !/not find/.test(os7.proposedText(r, 'customer')), r);
  }

  console.log('\n[3] What the bot holds that is not on the portal');
  {
    store.orders = () => [bot({ id: 'ORD-1700', status: 'awaitingPayment' }), bot({ id: 'ORD-1701', status: 'lossPortal' }), bot({ id: 'ORD-1630', status: 'confirmed', soNumber: '3337' }), bot({ id: 'ORD-1702', status: 'draft', portalCustomer: { buyerId: 55, name: 'Other Shop' } })];
    let r = await os7.read({ ref: 'ORD-1700' }, asCustomer, deps);
    check('held for payment: from the bot\'s record, marked so', r.orders[0].stage === 'payment_held' && r.orders[0].source === "the bot's own record" && !r.orders[0].orderNo, r.orders[0]);
    check('...and never said to be punched', !/placed|punch/i.test(os7.proposedText(r, 'customer')), os7.proposedText(r, 'customer'));
    r = await os7.read({ ref: 'ORD-1701' }, asCustomer, deps);
    const c = os7.proposedText(r, 'customer');
    check('a loss approval to a customer: being processed, and no word of loss', /being processed/.test(c) && !/loss|margin|cost|approval/i.test(c), c);
    check('...to our agent: waiting for approval', /waiting for approval/.test(os7.proposedText(r, 'agent')), os7.proposedText(r, 'agent'));
    r = await os7.read({ ref: 'ORD-1630' }, asCustomer, deps);
    check('live ORD-1630: the bot says confirmed, the portal cancelled. The portal wins, and it is marked', r.orders[0].stage === 'cancelled' && Boolean(r.orders[0].botRecordDiffers), r.orders[0]);
    r = await os7.read({ ref: 'ORD-1702' }, asCustomer, deps);
    check('another customer\'s cart: not theirs', r.result === 'not_theirs' && r.orders.length === 0, r);
  }

  console.log('\n[4] A customer sees only their own');
  {
    let r = await os7.read({ ref: '9001' }, asCustomer, deps);
    check('another shop\'s order by number: refused, nothing of it kept', r.result === 'not_theirs' && r.orders.length === 0 && !/Other Shop|16510/.test(JSON.stringify(r) + os7.proposedText(r, 'customer')), r);
    r = await os7.read({ ref: '9001' }, asAgent, deps);
    check('our agent may read it', r.result === 'found' && r.orders[0].orderNo === 9001, r);
    r = await os7.read({ ref: '3402' }, { reader: 'unknown', customerId: null, customerName: null }, deps);
    check('someone with no account: not theirs', r.result === 'not_theirs', r);
    r = await os7.read({}, asCustomer, deps);
    check('their list: newest five, exact name only', r.orders.length === 5 && !r.orders.some((o) => o.orderNo === 8000 || o.orderNo === 9001), r.orders.map((o) => o.orderNo));
    r = await os7.read({}, { reader: 'customer' }, deps);
    check('no account and no number: asks', r.result === 'no_account' && /order number/.test(os7.proposedText(r, 'customer')), r);
    r = await os7.read({ customer: NAME }, asAgent, deps);
    check('our agent asking by customer name', r.result === 'found' && r.orders.length === 5);
    r = await os7.read({ customer: NAME }, { reader: 'customer', customerName: 'Other Shop' }, deps);
    check('a customer naming another shop still gets only their own', !r.orders.some((o) => o.orderNo === 3402), r.orders.map((o) => o.orderNo));
    const all = JSON.stringify(await os7.read({ ref: '3402' }, asCustomer, deps));
    check('no cost or margin anywhere', !/cost|margin/i.test(all), all);
  }

  console.log('\n[5] Is someone asking?');
  {
    const a = (t, who = 'customer') => os7.askedIn(t, who);
    check('"order 3402 ka status"', (a('order 3402 ka status') || {}).ref === '3402', a('order 3402 ka status'));
    check('"ORD-1630"', (a('ORD-1630 kya hua') || {}).ref === 'ORD-1630', a('ORD-1630 kya hua'));
    check('"mera order kahan hai"', (a('mera order kahan hai') || {}).about === 'status', a('mera order kahan hai'));
    check('a part enquiry is not', a('16510M68K20 chahiye') === null, a('16510M68K20 chahiye'));
    check('a payment reference is not', a('OK PAY-25ML') === null, a('OK PAY-25ML'));
    check('a ledger question is not this', a('mera balance kitna hai') === null, a('mera balance kitna hai'));
  }

  console.log('\n[6] What the bot said happened, against the portal');
  {
    let c = await os7.checkClaim('punched', '3402', deps);
    check('said punched, on the portal: agrees', c.verdict === 'portal_agrees');
    c = await os7.checkClaim('punched', '99999', deps);
    check('said punched, no such order: caught', c.verdict === 'not_on_portal');
    c = await os7.checkClaim('punched', '3406', deps);
    check('said punched, cancelled: caught', c.verdict === 'said_but_cancelled');
    c = await os7.checkClaim('billed', '3404', deps);
    check('said billed, with a bill: agrees', c.verdict === 'portal_agrees');
    c = await os7.checkClaim('billed', '3101', deps);
    check('said billed, no bill: caught', c.verdict === 'said_billed_no_bill');
    down = true;
    c = await os7.checkClaim('punched', '3402', deps);
    down = false;
    check('portal down: not checked, not a fault', c.verdict === 'not_checked');
    check('stage words in a reply', os7.saidStage('Aapka order dispatch ho gaya') === 'dispatched' && os7.saidStage('Order cancel ho gaya') === 'cancelled' && os7.saidStage('Namaste ji') === null);
  }

  console.log('\n[7] Through the engine');
  {
    gc.isStaffNumber = (p) => String(p).slice(-10) === AGENT.slice(-10);
    gc.isAgentNumber = gc.isStaffNumber;
    gc.get = (id) => (String(id).includes(GROUP) ? { buyerId: ACCOUNT, name: NAME, phone: CUST } : null);
    gc.isInternal = () => false;
    salesOrder.activeCustomer = () => null;
    customers.known = () => null;
    dir.whoIsSync = (p) => ({ roles: String(p).slice(-10) === AGENT.slice(-10) ? ['sales team (takes orders for customers)'] : [], staff: false });
    teamNames.namesOurPerson = () => false;
    portal.enabled = () => true;
    portal.order = deps.order;
    portal.trackOrder = deps.track;
    portal.invoiceStatus = deps.invoice;
    portal.recentOrders = deps.recent;
    orderMap.portalIdFor = deps.portalIdFor;
    orderMap.byPortalId = deps.byPortalId;

    fresh();
    await say(inGroup(CUST, 'order 3404 ka status', { id: 'A1' }));
    const a = checks('asked')[0];
    check('a question in a group is read and written down', a && a.result === 'found' && a.ref === '3404' && a.orders[0].stage === 'dispatched' && a.customer_id === ACCOUNT && a.reader === 'customer' && /dispatched/.test(a.proposed), repo._orderChecks);
    await out(WAG, 'Order 3404 dispatch ho gaya hai ji');
    check('the bot saying the same: agrees', checks('asked')[0].verdict === 'agrees' && checks('asked')[0].said === 'dispatched', checks('asked')[0]);

    fresh();
    await say(inGroup(CUST, 'order 3402 ka status', { id: 'B1' }));
    await out(WAG, 'Order 3402 deliver ho gaya hai');
    check('the bot saying otherwise: differs', checks('asked')[0].verdict === 'differs', checks('asked')[0]);

    fresh();
    await out(WAG, '✅ Order punch aur confirm ho gaya — order no. 99999 · SO 23599999');
    let c = checks('claim')[0];
    check('a false "punched" is caught from what the bot sent', c && c.verdict === 'not_on_portal' && c.ref === '99999' && c.result === 'punched', repo._orderChecks);
    await out(WAG, '✅ Advance mein book ho gaya — order no. 3174 · SO 233174');
    c = checks('claim')[1];
    check('an advance booking on the portal agrees', c && c.verdict === 'portal_agrees' && c.result === 'advance', repo._orderChecks);
    const n = checks('claim').length;
    await out(WAG, 'Order punch aur confirm ho gaya — order no. 3402', { notDelivered: '131042' });
    await out(WAG, 'Order punch aur confirm ho gaya — order no. 3402', { admin: 'Shop' });
    check('one that never went, or a person\'s, is not the bot saying it', checks('claim').length === n);

    fresh();
    await say(inGroup(CUST, 'kab tak ayega', { id: 'M1' }));
    check('the rules miss this one', repo._orderChecks.length === 0);
    engine.orderToolUsed({ chatId: WAG, phone: CUST, orderId: '3404' });
    await engine.settled();
    const m = checks('asked')[0];
    check('the live model calling its order tool is read as the question', m && m.ref === '3404' && m.reader === 'customer' && m.customer_id === ACCOUNT && m.orders[0].stage === 'dispatched' && m.msg_key.startsWith('tool|'), repo._orderChecks);
    await out(WAG, 'Aapka order dispatch ho gaya hai');
    check('...and the reply is compared', checks('asked')[0].verdict === 'agrees', checks('asked')[0]);

    fresh();
    engine.orderToolUsed({ chatId: WAG, phone: AGENT, orderId: '9001' });
    await engine.settled();
    check('an agent through the tool may read any order', checks('asked')[0].reader === 'staff' && checks('asked')[0].result === 'found', checks('asked')[0]);

    fresh();
    engine.orderToolUsed({ chatId: WAG, phone: CUST, orderId: '9001' });
    await engine.settled();
    check('a customer through the tool asking another shop\'s order: recorded as not theirs', checks('asked')[0].result === 'not_theirs' && checks('asked')[0].orders.length === 0, checks('asked')[0]);

    fresh();
    await say(inGroup(CUST, 'order 3404 ka status', { id: 'D1' }));
    engine.orderToolUsed({ chatId: WAG, phone: CUST, orderId: '3404' });
    await engine.settled();
    check('the rules and the tool on one question: one record', checks('asked').length === 1, repo._orderChecks);

    fresh();
    await say(inGroup(CUST, 'ORD-1630 cancel kar do', { id: 'X1' }));
    check('a cancellation is not a question about an order', repo._orderChecks.length === 0, repo._orderChecks);

    fresh();
    await say(inGroup(CUST, '16510M68K20 chahiye', { id: 'N1' }));
    check('other messages read nothing', repo._orderChecks.length === 0);

    const was = config.conversationEngine.orderStatus;
    config.conversationEngine.orderStatus = 'off';
    fresh();
    reads = [];
    await say(inGroup(CUST, 'order 3404 ka status', { id: 'F1' }));
    await out(WAG, 'Order punch aur confirm ho gaya — order no. 3402');
    engine.orderToolUsed({ chatId: WAG, phone: CUST, orderId: '3404' });
    await engine.settled();
    check('off: no read and no record', repo._orderChecks.length === 0 && reads.length === 0, reads);
    config.conversationEngine.orderStatus = was;

    fresh();
    portal.order = async () => {
      throw new Error('boom');
    };
    repo.insertOrderCheck = async () => {
      throw new Error('boom');
    };
    await say(inGroup(CUST, 'order 3404 ka status', { id: 'E1' }));
    check('a failure here costs only this record', (await repo.chatMessages(`g:${GROUP}`, 5)).length === 1);
    portal.order = deps.order;
  }

  console.log('\n[8] It only reads');
  {
    const src = fs.readFileSync(path.join(__dirname, '../src/core/convo/orderStatus.js'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    check('no way to send, order, cancel, approve or call a model', !/transport\.|\.send[A-Z(]|sendToChat|\.confirm\(|confirmSO|cancelOrder|advanceOrder\(|requestLossApproval|commercialAnalyze|analyze\(|ai\._model|classifyDesk/.test(src));
    check('never the live answers with their fallback', !/orderListFacts|trackFacts/.test(src));
    const mig = fs.readFileSync(path.join(__dirname, '../migrations/017_order_checks.sql'), 'utf8');
    check('migration only adds', !/\b(DROP|TRUNCATE|ALTER|DELETE|UPDATE)\b/i.test(mig));
    const down_ = fs.readFileSync(path.join(__dirname, '../migrations/017_order_checks.down.sql'), 'utf8').split('\n').filter((l) => /^\s*DROP/i.test(l));
    check('down script touches only its own table', down_.length === 1 && down_[0].includes('bot_order_checks'), down_);
  }

  console.log(`\n${failures ? '❌ ' + failures + ' FAILED' : '✅ all passed'} (${passes} passed)`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
