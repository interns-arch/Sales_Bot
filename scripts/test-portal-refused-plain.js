#!/usr/bin/env node
'use strict';
// THE PORTAL'S REFUSAL IN PLAIN WORDS, TO OUR AGENT AND THE ADMINS (founder, 10 Nov; live, Rahul Sinha, Goel Auto
// Spares, ORD-1737: "Customer dealer mapping is ambiguous for account_id=182, odoo_partner_id=1651 ..." went to him
// as it came). Made-up cart; nothing leaves this test. No database, WhatsApp, portal or model.
//
//   npm run test:portal-refused
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-portal-refused-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
process.env.ADMIN_NUMBERS = '919000000001';
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}

const AGENT = '918210045690';
const CHAT = AGENT + '@cloud';
const so = require('../src/core/salesOrder');
so.isSalesPerson = (p) => String(p).replace(/@.*$/, '').endsWith('8210045690');
const store = require('../src/store');
const orders = require('../src/core/orders');
const customer = { buyerId: 182, name: 'Goel Auto Spares', branchId: 23 };
const order = { id: 'ORD-1737', chatId: CHAT, status: 'draft', createdAt: new Date().toISOString(), portalCustomer: customer, lines: [{ partNo: 'CT004 5W30 3.5LTR', item: 'CT004 5W30 3.5LTR', qty: 6, available: 6, rate: 1143, mrp: 2500, source: 'portal' }] };
store.load().orders.push(order);
orders.findDraft = () => order;
orders.recheckUnchecked = async () => ({ still: 0 });
const SAID = 'Customer dealer mapping is ambiguous for account_id=182, odoo_partner_id=1651. Correct the active dealer mapping and retry.';
orders.confirm = async () => {
  const e = new Error('Dealer Portal POST /purchase-orders/confirm -> HTTP 422');
  e.status = 422;
  e.body = { detail: SAID };
  throw e;
};
const sent = [];
const bot = { transport: { sendText: async (to, text) => (sent.push({ to, text }), 'wamid.X') } };

(async () => {
  const { confirmOrder } = require('../src/agent/tools/orders');
  const r = JSON.parse(await confirmOrder.invoke({}, { configurable: { chatId: CHAT, phone: AGENT, customer, bot, staffPlace: true } }));
  console.log('      | to the agent: ' + r.reason + '\n      | to the admin: ' + ((sent[0] || {}).text || '').replace(/\n/g, '\n      |               '));
  check('not placed, refused', r.placed === false && r.portalRefused === true, r);
  check('the agent hears it in plain words', r.reason === 'is customer ka account portal pe do baar juda hai — portal team ko mapping theek karni hogi', r.reason);
  check('...and never the portal\'s own', !JSON.stringify(r).includes('ambiguous') && !/account_id|odoo_partner/.test(JSON.stringify(r)), r);
  check('the admins are told, and the agent may say so', r.adminsTold === true && sent.length === 1 && sent[0].to === '919000000001', sent);
  check('...in plain words, with the customer and account', /Goel Auto Spares \(account 182\)/.test(sent[0].text) && /do baar juda hai/.test(sent[0].text) && !/ambiguous|odoo_partner/.test(sent[0].text), sent[0].text);

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
