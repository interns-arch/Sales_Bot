'use strict';
// The Dealer Portal tells the bot an order's status (founder, 20 Nov: "create a api for bot … they call that api and
// order status", "also for pod"): POST /api/portal/order-status. Nothing real is sent: fake transport, portal blanked.
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-portal-status-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'ORDER_UPDATES_PORTAL']) process.env[k] = '';
process.env.PORTAL_STATUS_API_KEY = 'test-key-123';
const config = require('../src/config');
for (const k of ['baseUrl', 'token', 'username', 'password']) config.dealerPortal[k] = '';
const express = require('express');
const store = require('../src/store');
const portal = require('../src/integrations/dealerPortal');
const ou = require('../src/core/orderUpdates');
const cache = require('../src/core/portalOrderCache');
const gc = require('../src/core/groupCustomer');
const esc = require('../src/core/escalation');
const ca = require('../src/core/customerAgent');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const now = new Date().toISOString();
  const Z = '919811122222';
  store.orders = () => [
    { id: 'ORD-G', soNumber: '6001', status: 'confirmed', createdAt: now, punchedBy: '919217030415', portalCustomer: { name: 'Group Motors', buyerId: 1, phone: '9810000001' }, chatId: '919217030415@cloud' },
    { id: 'ORD-OLD', soNumber: '3101', status: 'confirmed', createdAt: new Date(Date.now() - 20 * 86400000).toISOString(), punchedBy: '919217030415', portalCustomer: { name: 'Old Auto', buyerId: 3, phone: '9810000003' }, chatId: '919217030415@cloud' },
    { id: 'ORD-N', soNumber: '6002', status: 'confirmed', createdAt: now, punchedBy: '919217030415', portalCustomer: { name: 'ABC Auto', buyerId: 2, phone: '9810000002' }, chatId: '919217030415@cloud' },
  ];
  const GROUP = 'wag-120363400000000010@whapi';
  gc.groupFor = (id) => (Number(id) === 1 || Number(id) === 7 ? GROUP : null);
  ca.agentFor = async () => ({ name: 'Z Agent', phone: Z });
  esc.windowOpen = () => true;
  // The portal's own order dates (one punched on the portal is read for its date).
  const dates = { 7001: now.slice(0, 19), 7002: now.slice(0, 19), 7003: now.slice(0, 19), 7004: now.slice(0, 19), 7020: '2026-09-15T10:00:00', 7030: now.slice(0, 19), 7031: '2026-09-15T10:00:00' };
  const interBranch = {};
  cache.read = async (so) => (interBranch[so] ? { order_date: dates[so] || new Date().toISOString(), is_inter_branch: true, buyer_dealer_id: 23 } : dates[so] ? { order_date: dates[so] } : null);
  cache.invoiceStatus = async () => null;
  let pods = {};
  portal.podFor = async (so) => pods[so] || { found: false };
  portal.invoicePdf = async () => Buffer.from('%PDF');
  const out = [];
  const bot = { transport: {
    sendToChat: async (chat, text) => { out.push({ chat, text }); return 'id' + out.length; },
    sendImage: async (chat, buf, mime, caption) => { out.push({ chat, image: mime, caption }); return 'img'; },
    sendDocument: async (chat, buf, name, mime, caption) => { out.push({ chat, doc: name, text: caption || '' }); return 'doc'; },
    sendText: async (to, text) => { out.push({ to, text }); return 'txt'; },
    sendTemplate: async (to, name) => { out.push({ to, template: name }); return 'tpl'; },
  }, recordOutgoing: () => {} };

  const app = express();
  require('../src/console/server')._mountNotify(app, { customer: bot });
  const srv = app.listen(0);
  const url = `http://127.0.0.1:${srv.address().port}/api/portal/order-status`;
  const post = async (body, key = 'test-key-123') => {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key }, body: JSON.stringify(body) });
    return { code: r.status, body: await r.json() };
  };

  let r = await post({ order_id: 6002, status: 'dispatched' }, 'wrong');
  check('wrong key: 401', r.code === 401, r);
  r = await post({ status: 'dispatched' });
  check('no order_id: 400', r.code === 400 && /order_id/.test(r.body.error), r);
  r = await post({ order_id: 6002, status: 'flying' });
  check('unknown status: 400', r.code === 400 && /status/.test(r.body.error), r);

  // Invoiced: the bill PDF to the customer (first heard of — not taken as a silent first sight).
  r = await post({ order_id: 6002, status: 'invoiced', invoice_no: 'INV-6002', odoo_so_name: 'S6002' });
  await wait(200);
  check('invoiced: 200, a bot order', r.code === 200 && r.body.results[0].accepted && r.body.results[0].order === 'bot', r);
  check('...the bill PDF goes', out.some((x) => x.doc && /INV-6002/.test(x.doc)), out);

  // Dispatched, no group: customer and agent.
  out.length = 0;
  await post({ order_id: 6002, status: 'dispatched', transporter: 'Kuldeep', dispatched_at: now.slice(0, 19) });
  await wait(200);
  check('dispatched: the customer is told, with the transporter', out.some((x) => /9810000002/.test(x.to || x.chat || '') && /dispatch ho gaya/.test(x.text) && /Kuldeep/.test(x.text)), out);
  check('...and the agent', out.some((x) => x.to === Z && /ABC Auto · Order 6002/.test(x.text)), out);
  out.length = 0;
  await post({ order_id: 6002, status: 'dispatched' });
  await wait(200);
  check('the same call again: nothing sent twice', !out.length, out);

  // Group order: delivered before the signed bill is up → nothing; then the POD call → delivered + signed bill.
  out.length = 0;
  await post({ order_id: 6001, status: 'delivered', invoice_no: 'INV-6001' });
  await wait(200);
  check('group, delivered, no signed bill yet: nothing in the group', !out.some((x) => x.chat === GROUP && /deliver/.test(x.text || '')), out);
  pods = { 6001: { found: true, orderId: 6001, buffer: Buffer.from('x'), mime: 'image/jpeg', invoiceNo: 'INV-6001', outcome: 'delivered' } };
  out.length = 0;
  await post({ order_id: 6001, status: 'pod_uploaded', invoice_no: 'INV-6001' });
  await wait(200);
  check('pod_uploaded: delivered message in the group', out.some((x) => x.chat === GROUP && /deliver ho gaya/.test(x.text || '')), out);
  check('...with the signed bill', out.some((x) => x.chat === GROUP && x.image), out);
  out.length = 0;
  await post({ order_id: 6001, status: 'pod_uploaded' });
  await wait(200);
  check('POD again: not sent twice', !out.length, out);

  // Punched on the portal itself: off unless ORDER_UPDATES_PORTAL.
  out.length = 0;
  r = await post({ order_id: 7001, status: 'dispatched', buyer_id: 7 });
  await wait(200);
  check('portal order, updates off: accepted, nothing sent', r.body.results[0].order === 'portal' && !out.length, { r, out });
  process.env.ORDER_UPDATES_PORTAL = 'true';
  await post({ order_id: 7002, status: 'dispatched', buyer_id: 7, customer_name: 'Seven Motors', dispatched_at: now.slice(0, 19) });
  await wait(200);
  check('portal order, updates on: posted in the account\'s group', out.some((x) => x.chat === GROUP && /Order 7002/.test(x.text || '')), out);
  // Between our own branches (23 Nov, 4127 Maansarovar → Bijwasan for Five Star): nobody told, from the call or the order.
  out.length = 0;
  await post({ order_id: 7012, parent_order_id: 7002, status: 'dispatched', buyer_id: 7, buyer_dealer_id: 23, customer_name: 'Seven Motors', invoice_no: 'CT-MS-26-27/1074', dispatched_at: now.slice(0, 19) });
  await wait(200);
  check('a branch-to-branch leg (buyer is our warehouse): nobody told', !out.length, out);
  out.length = 0;
  interBranch['7013'] = true;
  await post({ order_id: 7013, parent_order_id: 7002, status: 'invoiced', buyer_id: 7, customer_name: 'Seven Motors', invoice_no: 'CT-MS-26-27/1075' });
  await wait(200);
  check('...and one the portal marks inter-branch, the call silent on it: nobody told', !out.length, out);
  out.length = 0;
  await post({ order_id: 7003, status: 'dispatched' });
  await wait(200);
  check('portal order with no account: nobody is told', !out.length, out);
  out.length = 0;
  await post({ order_id: 7004, status: 'dispatched', buyer_id: 7, dispatched_at: '2026-11-01T10:00:00' });
  await wait(200);
  check('an old event (backfill): noted only', !out.length, out);

  // Old orders loaded by the portal (20 Nov, live: bills went out for 3101 and 3174, weeks old).
  out.length = 0;
  await post({ order_id: 3101, status: 'invoiced', invoice_no: 'CT-OLD-1' });
  await wait(200);
  check('a bot order over 14 days old, no date: nothing sent', !out.length, out);
  ou._seen.set('6003', { stage: 'packed', at: Date.now(), sent: {} });
  out.length = 0;
  await post({ order_id: 7010, status: 'invoiced', buyer_id: 7, invoice_no: 'CT-OLD-2', invoiced_at: '2026-10-01T10:00:00' });
  await post({ order_id: 7011, status: 'dispatched', buyer_id: 7 });
  await wait(200);
  check('an old dated event, or a never-seen portal order with no date: nothing sent', !out.length, out);
  await post({ order_id: 3101, status: 'delivered' });
  await wait(200);
  check('...and later calls for the old order send nothing either', !out.length, out);

  // 2965 (20 Nov, live): an old portal order re-sent with today's date is still old — the order's own date decides.
  out.length = 0;
  await post({ order_id: 7020, status: 'pod_uploaded', buyer_id: 7, pod_uploaded_at: now.slice(0, 19), invoice_no: 'CT-OLD-3' });
  await post({ order_id: 7021, status: 'delivered', buyer_id: 7, delivered_at: now.slice(0, 19) }); // its date cannot be read
  await wait(200);
  check('an old portal order dated today, or one whose date cannot be read: nothing sent', !out.length, out);

  // Order punched on the portal: its SO PDF (founder, 20 Nov; live: 4235 Surya Auto Parts).
  out.length = 0;
  r = await post({ order_id: 7030, status: 'confirmed', buyer_id: 7, odoo_so_name: '238484', customer_name: 'Surya Auto Parts' });
  await wait(300);
  check('confirmed: accepted', r.code === 200 && r.body.results[0].accepted, r);
  check('...the SO PDF goes to the customer group', out.some((x) => x.chat === GROUP && x.doc && /SO 238484/.test(x.doc) && /7030/.test(x.doc)), out);
  out.length = 0;
  await post({ order_id: 7030, status: 'punched', buyer_id: 7, odoo_so_name: '238484' });
  await wait(300);
  check('...the same order again: not sent twice', !out.length, out);
  await post({ order_id: 7031, status: 'confirmed', buyer_id: 7, odoo_so_name: '200001' });
  await wait(300);
  check('...an old order confirmed: nothing sent', !out.length, out);

  // Several in one call.
  r = await post({ events: [{ order_id: 6002, status: 'delivered' }, { order_id: 'x', status: 'delivered' }] });
  await wait(200);
  check('events list: each answered, the bad one says why', r.code === 200 && r.body.results[0].accepted && !r.body.results[1].accepted, r);

  srv.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
