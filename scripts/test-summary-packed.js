'use strict';
// 6 pm summary (14 Dec): Happening order 3063, delivered 2 Nov, read as packed again on 29 Nov and listed every day.
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-sum-packed-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const store = require('../src/store');
const portal = require('../src/integrations/dealerPortal');
const ou = require('../src/core/orderUpdates');
const cache = require('../src/core/portalOrderCache');
const esc = require('../src/core/escalation');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };
(async () => {
  const A = '917355374975';
  const D = 86400000;
  esc.windowOpen = () => true;
  cache.read = async () => null;
  ou._seen.set('3063', { stage: 'packed', agent: A, customer: 'Happening', odoo: '237664', invoiceNo: 'CT-4205', firstSeen: Date.now() - 46 * D, changedAt: Date.now() - 42 * D, sent: { bill: 1, dispatched: 1, delivered: 1 } });
  ou._seen.set('4001', { stage: 'packed', agent: A, customer: 'Old Packed', firstSeen: Date.now() - 20 * D, changedAt: Date.now() - 20 * D, sent: { bill: 1 } });
  ou._seen.set('4002', { stage: 'packed', agent: A, customer: 'Fresh Motors', firstSeen: Date.now() - 2 * D, changedAt: Date.now() - 2 * D, sent: { bill: 1 } });
  const t = ou.summaryFor(A) || '';
  check('delivered order shown as packed is left out', !/Happening/.test(t), t);
  check('packed over 7 days ago is left out', !/Old Packed/.test(t), t);
  check('packed 2 days ago is listed', /Fresh Motors/.test(t), t);
  ou._seen.delete('4002');
  check('nothing left -> no summary at all', ou.summaryFor(A) === null, ou.summaryFor(A));

  // A delivered order the portal reports as packed again stays delivered.
  const now = new Date().toISOString();
  store.orders = () => [{ id: 'ORD-H', soNumber: '5003', status: 'confirmed', createdAt: now, punchedBy: A, portalCustomer: { name: 'Back Again', buyerId: 3, phone: '9810000003' }, chatId: A + '@cloud' }];
  ou._seen.set('5003', { stage: 'delivered', agent: A, at: Date.now(), firstSeen: Date.now() - D, firstStage: 'packed', sent: { bill: 1, dispatched: 1, delivered: 1 } });
  const out = [];
  const bot = { transport: { sendToChat: async (c, x) => { out.push({ c, x }); return 'i'; }, sendText: async (c, x) => { out.push({ c, x }); return 't'; }, sendImage: async () => 'i', sendDocument: async () => 'd' }, recordOutgoing: () => {} };
  portal._setMockLookups({ dispatches: [{ order_id: 5003, odoo_so_name: 'S5003', invoice_no: 'BILL-5003', status: 'packed' }], pods: {} });
  await ou.runOnce(bot);
  check('portal says packed again: stays delivered', ou._seen.get('5003').stage === 'delivered', ou._seen.get('5003'));
  check('...and nobody is told anything', !out.length, out);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
