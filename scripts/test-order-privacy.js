#!/usr/bin/env node
'use strict';
// A CUSTOMER READS ONLY THEIR OWN ORDER (founder, 4 Nov). The real tools and lookups, with a made-up
// portal and made-up shops. No database, WhatsApp or model.
//
//   npm run test:order-privacy
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-order-privacy-test');
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
process.env.DATABASE_URL = '';
process.env.DEALER_PORTAL_BASE_URL = '';
process.env.DEALER_PORTAL_USERNAME = '';
process.env.DEALER_PORTAL_PASSWORD = '';
process.env.GEMINI_API_KEY = '';

const store = require('../src/store');
const portal = require('../src/integrations/dealerPortal');
const orderMap = require('../src/core/orderMap');
const customers = require('../src/core/customers');
const gc = require('../src/core/groupCustomer');
const parts = require('../src/core/parts');
const lookup = require('../src/core/customerLookup');
const { orderStatus, invoiceStatus } = require('../src/agent/tools/fulfilment');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}

const MINE = 'Sharma Auto';
const OTHER = 'Gupta Motors';
const LOOKALIKE = 'Sharma Auto Parts';
const PHONE = '919000090001';
const STAFF = '919000090003';
const NOBODY = '919000090009';
const GROUP = 'wag-120363000000000947@whapi';
const row = (order_id, name, o = {}) => ({ order_id, customer_name: name, buyer_name: name, buyer_phone: null, status: 'confirmed', do_status: 'confirmed', tracker_status: 'packed', odoo_so_name: String(230000 + order_id), order_date: '2026-11-03T10:00:00', total_amount: '5400.00', lines: [{ part_no: name === OTHER ? 'SECRETPART1' : 'MYPART1', quantity: 2 }], ...o });
const ROWS = { 700: row(700, OTHER), 100: row(100, MINE), 200: row(200, OTHER), 300: row(300, 'SHARMA  AUTO.'), 400: row(400, 'Renamed Shop', { buyer_phone: PHONE }), 500: row(500, 'Renamed Again') };
const cfg = (phone, chatId = phone + '@cloud') => ({ configurable: { chatId, thread_id: chatId, phone } });
let down = false;
let list = Object.values(ROWS);

async function main() {
  portal.order = async (id) => {
    if (down) throw new Error('HTTP 503');
    if (!ROWS[id]) throw Object.assign(new Error('HTTP 404'), { status: 404 });
    return ROWS[id];
  };
  portal.trackOrder = async (id) => {
    if (!ROWS[id]) throw Object.assign(new Error('HTTP 404'), { status: 404 });
    return { orders: [{ ...ROWS[id], line_count: 1 }], delivery_mode: 'Rider' };
  };
  portal.dispatchFor = async () => null;
  portal.invoiceStatus = async (id) => ({ invoiced: true, invoice_no: 'CT-' + id });
  portal.recentOrders = async () => list;
  parts.namesOf = async () => new Map();
  orderMap.byPortalId = async (id) => (String(id) === '500' ? { botOrderId: 'ORD-500', accountId: 77 } : String(id) === '700' ? { botOrderId: 'ORD-700', accountId: 88 } : null);
  orderMap.portalIdFor = async (t) => (/^ORD-/.test(t) ? { botOrderId: t, portalOrderId: null } : { botOrderId: null, portalOrderId: t });
  orderMap.openFor = () => [];
  customers.resolve = async (p) => (String(p).endsWith('90001') ? { found: true, name: MINE, buyerId: 77 } : String(p).endsWith('90003') ? { found: true, name: 'Staff', buyerId: 5 } : { found: false });
  gc.isStaffNumber = (p) => String(p).slice(-10) === STAFF.slice(-10);
  gc.get = (id) => (String(id) === GROUP ? { buyerId: 77, name: MINE, phone: PHONE } : null);
  store.orders = () => [
    { id: 'ORD-7', status: 'awaitingPayment', lines: [], portalCustomer: { buyerId: 77, name: MINE } },
    { id: 'ORD-8', status: 'awaitingPayment', lines: [], portalCustomer: { buyerId: 88, name: OTHER } },
    { id: 'ORD-9', chatId: NOBODY + '@cloud', status: 'awaitingPayment', lines: [] },
    { id: 'ORD-700', chatId: NOBODY + '@cloud', status: 'confirmed', soNumber: '700', lines: [], portalCustomer: { buyerId: 88, name: OTHER } },
  ];
  const ask = async (t, input, c) => JSON.parse(await t.invoke(input, c));

  console.log('\n[1] Asked by number');
  {
    let r = await ask(orderStatus, { orderId: '100' }, cfg(PHONE));
    check('their own order: answered', r.found === true && r.orderId === '100' && /MYPART1/.test(JSON.stringify(r)), r);
    r = await ask(orderStatus, { orderId: '200' }, cfg(PHONE));
    check("another shop's order: refused", r.notTheirs === true, r);
    check('...and nothing of it is in the answer', !/Gupta|SECRETPART1|5400|CT-200/.test(JSON.stringify(r)), r);
    r = await ask(invoiceStatus, { orderId: '200' }, cfg(PHONE));
    check("another shop's bill number: refused", r.notTheirs === true && !/CT-200/.test(JSON.stringify(r)), r);
    r = await ask(invoiceStatus, { orderId: '100' }, cfg(PHONE));
    check('their own bill number: answered', r.invoiceNo === 'CT-100', r);
    r = await ask(orderStatus, { orderId: '300' }, cfg(PHONE));
    check('the same name with other spacing is theirs', r.found === true, r);
    r = await ask(orderStatus, { orderId: '400' }, cfg(PHONE));
    check('the portal holds their number on it: theirs', r.found === true, r);
    r = await ask(orderStatus, { orderId: '500' }, cfg(PHONE));
    check('the bot placed it for their account: theirs', r.found === true, r);
    r = await ask(orderStatus, { orderId: '999' }, cfg(PHONE));
    check('no such order: says so, as before', r.found === false && !r.notTheirs, r);
    r = await ask(orderStatus, { orderId: '100' }, cfg(NOBODY));
    check('a number with no account gets no order', r.notTheirs === true, r);
    r = await ask(orderStatus, { orderId: '700' }, cfg(NOBODY));
    check('live 4 Nov: placed from this chat, no account on the number: still theirs', r.found === true, r);
    r = await ask(orderStatus, { orderId: '700' }, cfg(PHONE));
    check('...and no one else\'s', r.notTheirs === true, r);
    down = true;
    r = await ask(orderStatus, { orderId: '100' }, cfg(PHONE));
    down = false;
    check('portal down: checks nothing, gives nothing, a person is asked', Boolean(r.error) && r.askAPerson === true && !/MYPART1/.test(JSON.stringify(r)), r);
  }

  console.log("\n[2] The bot's own numbers");
  {
    let r = await ask(orderStatus, { orderId: 'ORD-7' }, cfg(PHONE));
    check('their held order: answered', r.botOrderId === 'ORD-7' && r.punched === false, r);
    r = await ask(orderStatus, { orderId: 'ORD-8' }, cfg(PHONE));
    check("another shop's held order: refused", r.notTheirs === true, r);
    r = await ask(orderStatus, { orderId: 'ORD-9' }, cfg(NOBODY));
    check('a new customer with no account: the order made in their own chat', r.botOrderId === 'ORD-9' && r.punched === false, r);
    r = await ask(orderStatus, { orderId: 'ORD-9' }, cfg(PHONE));
    check("...and nobody else's chat", r.notTheirs === true, r);
    r = await ask(orderStatus, { orderId: 'ORD-404' }, cfg(PHONE));
    check('one that does not exist: refused, gives nothing', r.notTheirs === true, r);
  }

  console.log('\n[3] In a customer group');
  {
    let r = await ask(orderStatus, { orderId: '100' }, cfg('919000090055', GROUP));
    check("another member of the customer's group: the group's own order", r.found === true, r);
    r = await ask(orderStatus, { orderId: '200' }, cfg('919000090055', GROUP));
    check("...but not another shop's", r.notTheirs === true, r);
  }

  console.log('\n[4] Our staff');
  {
    let r = await ask(orderStatus, { orderId: '200' }, cfg(STAFF));
    check('may read any order', r.found === true && /SECRETPART1/.test(JSON.stringify(r)), r);
    r = await ask(invoiceStatus, { orderId: '200' }, cfg(STAFF));
    check('...and any bill number', r.invoiceNo === 'CT-200', r);
    r = await ask(orderStatus, { orderId: '200' }, cfg(STAFF, GROUP));
    check('...in a customer group too', r.found === true, r);
    r = await ask(orderStatus, { orderId: 'ORD-8' }, cfg(STAFF));
    check("...and the bot's own number", r.botOrderId === 'ORD-8', r);
  }

  console.log('\n[5] Asked with no number: a shop with a similar name');
  {
    const t = (en) => en;
    list = [row(601, LOOKALIKE), row(602, LOOKALIKE)];
    let r = await ask(orderStatus, {}, cfg(PHONE));
    check('the model tool: none of theirs, none shown', Array.isArray(r.orders) && r.orders.length === 0, r);
    const plain = await lookup.ordersPlain({ name: MINE }, t);
    check('the short list a customer reads: none shown', !/601|602/.test(plain), plain);
    lookup.ownRow = async () => ({ name: MINE });
    const own = await lookup.ordersFor({ name: MINE }, t, { ownOnly: true });
    check('their own account question: none shown', !/601|602/.test(own), own);
    const billed = await lookup.answerOwn(PHONE, 'billed', t);
    check('what has been billed to them: none shown', !/601|602/.test(String(billed)), billed);
    const staffList = await lookup.orderListFacts({ name: MINE });
    check('the desk keeps its wider search for our people', staffList.orders.length === 2, staffList);
    const staffText = await lookup.ordersFor({ name: MINE }, t);
    check('...in both its views', /601|602/.test(staffText), staffText);
    r = await ask(orderStatus, {}, cfg(STAFF));
    check('...through the model tool too', r.orders.length === 2 || r.customer === 'Staff', r);
    list = [row(100, MINE), row(601, LOOKALIKE)];
    r = await ask(orderStatus, {}, cfg(PHONE));
    check('with their own among them: only theirs, as before', r.orders.length === 1 && r.orders[0].orderId === 100, r);
  }

  console.log(`\n${failures ? '❌ ' + failures + ' FAILED' : '✅ all passed'} (${passes} passed)`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
