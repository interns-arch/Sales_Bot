#!/usr/bin/env node
'use strict';
// EVERY BILL TO THE "SALES INVOICE" GROUP (founder, 1 Dec). Portal and customer details are stubbed; nothing is sent.
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-inv-group-'));
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'SALES_INVOICE_GROUP']) process.env[k] = '';

const portal = require('../src/integrations/dealerPortal');
const cache = require('../src/core/portalOrderCache');
const ca = require('../src/core/customerAgent');
let pdfReady = true;
const today = new Date().toISOString();
portal.invoicePdf = async () => (pdfReady ? Buffer.from('%PDF-1.4 bill') : null);
portal.account = async (id) => ({ id, name: 'KUMUDA CHANDRA MANGARAJ', mobile: '9788200012', gst_no: '07ABCDE1234F1Z5', address: 'Shop 4, Main Road, Palam, New Delhi, 110045', state_name: 'Delhi (IN)', credit_limit: 50000 });
portal.homeBranchOf = async () => ({ id: 23, name: 'BIJWASAN WAREHOUSE' });
portal.accountIdForDealer = async () => 777;
cache.read = async (so) => ({ order_date: so === '100' ? '2026-01-01T10:00:00' : today });
ca.agentFor = async () => ({ name: 'Roshan Mishra', phone: '919000000001' });
const ig = require('../src/core/invoiceGroup');

let fails = 0;
const check = (n, ok, d) => { console.log((ok ? '  PASS ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(d).slice(0, 400))); if (!ok) fails++; };
const posts = [];
const bot = { transport: { sendDocument: async (to, buf, name, mime, caption) => { posts.push({ to, name, caption }); return 'id' + posts.length; } } };
const ev = (o) => ({ order_id: '4722', status: 'invoiced', invoice_no: 'CT-DL-26-27/4886', odoo_so_name: '238848', buyer_dealer_id: '111', at: today, ...o });

(async () => {
  check('the group is "Sales Invoice"', ig.groupId() === 'wag-120363430505171361@whapi', ig.groupId());
  check('invoiced: posted', (await ig.onEvent(bot, ev())) === true && posts.length === 1, posts);
  const c = posts[0].caption;
  console.log(c.split('\n').map((l) => '      | ' + l).join('\n'));
  check('to the group, as a PDF named for the bill', posts[0].to === 'wag-120363430505171361@whapi' && posts[0].name === 'Bill CT-DL-26-27 4886 - Order 4722.pdf', posts[0]);
  check('caption: bill, order, SO, customer', c.startsWith('🧾 *Bill CT-DL-26-27/4886* — Order 4722 · SO 238848\n*KUMUDA CHANDRA MANGARAJ*'), c);
  check('caption: phone, GST, short place, branch, agent, source', /Phone: 9788200012/.test(c) && /GST: 07ABCDE1234F1Z5/.test(c) && /Location: Palam, New Delhi, Delhi/.test(c) && /Branch: BIJWASAN WAREHOUSE/.test(c) && /Agent: Roshan Mishra/.test(c) && /Order by: Dealer Portal/.test(c), c);
  check('no credit terms in it', !/credit|due|limit/i.test(c), c);
  check('the same bill again (dispatched): not twice', (await ig.onEvent(bot, ev({ status: 'dispatched' }))) === false && posts.length === 1);
  check('confirmed only: nothing', (await ig.onEvent(bot, ev({ order_id: '4800', status: 'confirmed', invoice_no: null }))) === false && posts.length === 1);
  check('an old order sent again: nothing', (await ig.onEvent(bot, ev({ order_id: '100', invoice_no: 'X/1' }))) === false && posts.length === 1);
  check("the bot's own order says so", (await ig.onEvent(bot, ev({ order_id: '4759', invoice_no: 'CT/9' }), { mine: true })) && /Order by: WhatsApp bot/.test(posts[1].caption), posts[1]);
  // A back-order split off an old order (4 Dec, Khalsa 249800003 off 2498): its own bill, under its own id.
  const reqd = [];
  const pdf0 = portal.invoicePdf;
  portal.invoicePdf = async (so) => { reqd.push(so); return Buffer.from('%PDF-1.4 bill'); };
  check('split off an old order: posted as its own order', (await ig.onEvent(bot, ev({ order_id: '10000003', parent_order_id: '100', invoice_no: 'CT/4954' }))) === true && reqd[0] === '10000003' && /Order 10000003/.test(posts[2].name), { reqd, p: posts[2] });
  portal.invoicePdf = pdf0;
  posts.pop();
  // Account not known from the dealer id: found by its exact name; what is still unknown is left out, not "—".
  portal.accountIdForDealer = async () => null;
  portal.searchAccounts = async () => [{ id: 9, name: 'Venkat Venky' }];
  portal.account = async (id) => (id === 9 ? { id: 9, name: 'Venkat Venky', mobile: '9811112222' } : null);
  portal.homeBranchOf = async () => null;
  ca.agentFor = async () => null;
  await ig.onEvent(bot, ev({ order_id: '4760', invoice_no: null, customer_name: 'Venkat Venky' }));
  const v = (posts[2] || {}).caption || '';
  console.log(v.split('\n').map((l) => '      | ' + l).join('\n'));
  check('found by name, no "—" lines', /Phone: 9811112222/.test(v) && !/: —/.test(v) && !/GST|Agent/.test(v), v);
  pdfReady = false;
  check('PDF not made yet: not posted now (looked again later)', (await ig.onEvent(bot, ev({ order_id: '4801', invoice_no: 'CT/10' }))) === false && posts.length === 3);
  process.env.SALES_INVOICE_GROUP = 'off';
  check('SALES_INVOICE_GROUP=off: nothing', ig.groupId() === null && (await ig.onEvent(bot, ev({ order_id: '4802', invoice_no: 'CT/11' }))) === false);

  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(SCRATCH, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
