'use strict';
// A big cart's stock check at "haan" goes in the list's smaller batches with its longer wait (founder, 12 Nov; ORD-1787).
process.env.DATA_DIR = require('path').join(require('os').tmpdir(), 'ct-confirm-patience-' + process.pid);
require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['DEALER_PORTAL_BASE_URL', 'WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL']) process.env[k] = '';
const config = require('../src/config');
const availability = require('../src/core/availability');
const patience = require('../src/core/patience');
const orders = require('../src/core/orders');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };
(async () => {
  config.dealerPortal.confirmEnabled = false; // stops after the check: nothing is punched
  const seen = [];
  const real = availability.resolve;
  availability.resolve = async (items) => { seen.push({ n: items.length, patient: patience.on(), batch: patience.batch(15), wait: patience.timeoutMs() }); return items.map((x) => ({ item: x.item, partNo: x.item, source: 'portal', available: 99, qty: x.qty })); };
  const mk = (n) => ({ id: 'ORD-T' + n, status: 'quoted', quotedAt: Date.now(), createdAt: Date.now(), portalCustomer: { buyerId: 1, name: 'Gams Auto' }, lines: Array.from({ length: n }, (_, i) => ({ partNo: 'P' + i, item: 'P' + i, qty: 1, source: 'portal', available: 5 })) });
  config.dealerPortal.confirmEnabled = true;
  const portal = require('../src/integrations/dealerPortal');
  portal.confirm = async () => ({ soNumber: 'SO1', placed: [{ soNumber: 'SO1' }] });
  await orders.confirm(mk(16)).catch(() => null);
  check('16 lines: checked in the list batches, with the longer wait', seen[0] && seen[0].patient && seen[0].batch === config.dealerPortal.listBatch && seen[0].wait === config.dealerPortal.listTimeoutMs, seen[0]);
  seen.length = 0;
  await orders.confirm(mk(3)).catch(() => null);
  check('3 lines: as before', seen[0] && !seen[0].patient && seen[0].batch === 15, seen[0]);
  availability.resolve = real;
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
