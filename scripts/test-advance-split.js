'use strict';
// An advance booking the portal splits into two orders (live, 1 Dec, Ronak, BALAJI EXTRUSION MACHINES: order 4771 /
// SO 238862 took C1090737F + 415069710, order 4772 / SO 238863 took 6244093090; the bot said "4772 · SO 238862"
// with all three, and the 4772 PDF listed all three).
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-adv-split-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const portal = require('../src/integrations/dealerPortal');
const advanceOrders = require('../src/core/advanceOrders');

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };
const t = (en, hi) => hi || en;

(async () => {
  const res = portal._readConfirmResponse({
    primary_order: { order_id: 4771, odoo_so_name: '238862', lines: [{ part_no: 'C1090737F', quantity: 1 }, { part_no: '415069710', quantity: 1 }] },
    unallocated_order: { order_id: 4772, odoo_so_name: '238863', lines: [{ part_no: '6244093090', quantity: 1 }] },
  });
  check('each order keeps its own SO', res.odooSoName === '238862' && res.unallocatedSoName === '238863', res);
  const both = portal._recordSplit(res);
  check('the split is recorded under the number told (4772)', portal.splitOf('4772') === both && both.length === 2 && both[0].orderNo === '4771' && both[1].orderNo === '4772', both);

  const o = { lines: [{ partNo: 'C1090737F', qty: 1 }, { partNo: '415069710', qty: 1 }, { partNo: '6244093090', qty: 1 }], etaDate: '2026-12-08' };
  const text = advanceOrders.bookedText(o, '4772', t);
  check('the message names both orders', /portal ne 2 order banaye/.test(text) && /Order 4771/.test(text) && /Order 4772/.test(text), text);
  const sec = text.split('*Order ');
  check('...4771 has its two parts, 4772 its one', /^4771[\s\S]*C1090737F[\s\S]*415069710/.test(sec[1] || '') && !/6244093090/.test(sec[1] || '') && /^4772[\s\S]*6244093090/.test(sec[2] || '') && !/C1090737F/.test(sec[2] || ''), sec);

  const docs = [];
  const bot = { transport: { sendDocument: async (to, buf, name) => { docs.push(name); return 'id'; } } };
  require('../src/core/pdf').advanceOrderPdf = async (x) => { docs.push(x.lines.map((l) => l.partNo).join(',')); return Buffer.from('x'); };
  await advanceOrders.sendPdf(bot, '919289015770@cloud', { orderNo: '4772', ref: 'INQ-T', customer: 'BALAJI EXTRUSION MACHINES', lines: o.lines, etaDate: o.etaDate });
  check('one PDF per order, each with its own parts', docs.length === 4 && docs[0] === 'C1090737F,415069710' && /4771/.test(docs[1]) && docs[2] === '6244093090' && /4772/.test(docs[3]), docs);

  // One order: as before.
  const one = portal._readConfirmResponse({ primary_order: { order_id: 5000, lines: [{ part_no: 'X1', quantity: 2 }] } });
  check('one order: no split', portal._recordSplit(one) === null && portal.splitOf('5000') === null);
  check('...and the message as before', /order no\. 5000/.test(advanceOrders.bookedText({ lines: [{ partNo: 'X1', qty: 2 }], etaDate: '2026-12-08' }, '5000', t)));

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
