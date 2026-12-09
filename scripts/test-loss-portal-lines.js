'use strict';
// THE APPROVER AND THE AGENT READ THE LINES THE PORTAL REFUSED, not the bot's own pre-check (live 9 Dec, ORD-2493,
// REQ-20261209-371E9D: our check flagged SERVO ECSTAR 0W20 at 1.09% margin, the portal refused 16510M68K10 × 5 at
// ₹82.03 ex-GST vs cost ₹86.90 — the approval showed SERVO). Offline: the portal and payments are stubbed.
//   node scripts/test-loss-portal-lines.js
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'WA_CLOUD_TOKEN', 'DEALER_PORTAL_BASE_URL', 'FYI_NUMBERS']) process.env[k] = '';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-loss-lines-'));
process.env.DATA_DIR = tmp;
process.env.SHARED_DIR = tmp;
const config = require('../src/config');
config.dataDir = tmp;
config.sharedDir = tmp;
const dp = require('../src/integrations/dealerPortal');
let sentLines = null;
Object.assign(dp, {
  creditControl: async () => ({ allowed: true }),
  identityFor: async () => ({ as: 'sales', userId: 1 }),
  confirmPayload: async () => null,
  lossRequestFor: async () => null,
  hasApprover: () => false,
  requestLossApproval: async (x) => ((sentLines = x.lines), { message: 'Request sent to admin successfully', request_id: 'REQ-TEST-1' }),
});
require('../src/core/payments').creditRoom = async () => ({ ok: true });
const lossBilling = require('../src/core/lossBilling');
lossBilling.approvers = () => ({ '919000000111': 'Prateek Sir' });
const lp = require('../src/core/lossPortal');

let fails = 0;
const ok = (c, name, extra) => { console.log((c ? '  PASS ' : '  FAIL ') + name + (c ? '' : '  ' + String(extra === undefined ? '' : typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 500))); if (!c) fails++; };

(async () => {
  const sent = [];
  const bot = { transport: { sendText: async (to, text) => (sent.push({ to, text }), true) }, tellAgentLossRequest: () => {}, askRestOnEta: () => {} };
  const order = {
    id: 'ORD-T2493',
    chatId: '919000000333@cloud',
    portalCustomer: { buyerId: 8408, name: 'Surajmal Hanumansahay' },
    lines: [
      { partNo: 'SERVO ECSTAR 0W20_1824', name: 'Car Engine Oil', qty: 20, available: 20, mrp: 1824, rate: 1330.06, discountPercent: 27.08, taxPercent: 18 },
      { partNo: '16510M68K10', name: 'Oil Filter', qty: 5, available: 5, mrp: 132, rate: 96.8, discountPercent: 26.67, taxPercent: 18 },
    ],
  };
  store().orders().push(order);
  // Our pre-check: SERVO only, 2% margin short.
  const ours = { lines: [{ partNo: 'SERVO ECSTAR 0W20_1824', name: 'Car Engine Oil', qty: 20, sell: 1330.06, sellEx: 1127.17, cost: 1115.01, tax: 18, discount: 27.08, lossUnit: 0, loss: 0, floor: 1137.31 }], total: 0 };
  // The portal's refusal: 16510M68K10 only, below cost.
  const refusal = Object.assign(new Error('Loss Billing detected'), {
    code: 'LOSS_BILLING_DETECTED',
    body: { detail: { code: "LOSS_BILLING_DETECTED", details: [{ part_no: '16510M68K10', vendor_id: 1078, vendor_name: 'MAANSAROVAR WAREHOUSE', quantity: 5, sale_unit_price_gross: 96.8, sale_unit_price_ex_tax: 82.03, tax_percent: 18, purchase_unit_price_ex_tax: 86.9, minimum_allowed_unit_price_ex_tax: 88.64, margin_percent: -5.6 }] } },
  });
  ok(lp.lossFromRefusal(order, refusal), 'the refusal is read (test shape matches the portal)', refusal.body);
  const r = await lp.submit(bot, order, { loss: ours, refusal });
  ok(r && r.sent && r.requestNumber === 'REQ-TEST-1', 'the request is raised', r);
  const note = (sent.find((x) => x.to === '919000000111') || {}).text || '';
  ok(/16510M68K10/.test(note), 'the approver reads the part the portal refused', note);
  ok(!/SERVO/.test(note), '...and not the part only our check flagged', note);
  ok(/86\.9/.test(note) && /82\.03/.test(note) && /-5\.6%/.test(note), '...with the portal\'s cost, sale and margin', note);
  ok(/Loss below purchase cost: \*₹24\.35\*/.test(note), '...and the true loss (₹4.87 × 5 = ₹24.35)', note);
  ok(order.lossDetail && order.lossDetail.lines.length === 1 && order.lossDetail.lines[0].partNo === '16510M68K10', 'the agent\'s copy (lossDetail) is the portal\'s line too', order.lossDetail);
  ok(sentLines && sentLines.some((l) => /16510M68K10/.test(JSON.stringify(l))), 'the request itself carries the refused line', sentLines);
  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

function store() { return require('../src/store'); }
