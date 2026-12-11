'use strict';
// "NOT found on portal" for an account made after the lookup (founder, 11 Dec: DECORA CAR ACCESSORIES, SAAJAN CAR
// DECORATOR — looked up while waiting, the miss kept 30 minutes, approved and made on the portal at 16:03).
// Offline: the portal lookup is stubbed.   node scripts/test-dashboard-portal-after-approval.js
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-dash-portal-'));
config.sharedDir = path.join(config.dataDir, 'shared');
const so = require('../src/core/salesOrder');
const dash = require('../src/core/dashboardData');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra)); } };
(async () => {
  let onPortal = false;
  let calls = 0;
  so.findByKey = async () => (calls++, onPortal ? [{ id: 8986, name: 'DECORA CAR ACCESSORIES' }] : []);
  const waiting = { phone: '918468846448', status: 'waiting for approval', decidedAt: null };
  await dash._portalCustomers([waiting]);
  check('while waiting: not on portal yet', waiting.portalStatus === 'not on portal yet' && calls === 1, waiting);
  onPortal = true; // approved, the account made
  const approved = { phone: '918468846448', status: 'created', decidedAt: new Date(Date.now() + 1000).toISOString() };
  await dash._portalCustomers([approved]);
  check('approved after that lookup: looked for again, on portal (8986)', approved.portalStatus === 'on portal' && approved.portal.account === 8986 && calls === 2, approved);
  const again = { phone: '918468846448', status: 'created', decidedAt: approved.decidedAt };
  await dash._portalCustomers([again]);
  check('found: kept, not looked up every time', again.portalStatus === 'on portal' && calls === 2, { calls });
  onPortal = false;
  const other = { phone: '919716060071', status: 'created', decidedAt: new Date(Date.now() - 60000).toISOString() };
  await dash._portalCustomers([other]);
  check('approved and really not on the portal: still says NOT found', other.portalStatus === 'NOT found on portal', other);
  const n = calls;
  await dash._portalCustomers([{ ...other }]);
  check('...and that miss (after the approval) is kept, not looked up every time', calls === n, { calls, n });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
