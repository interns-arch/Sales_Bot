'use strict';
// Which branch an order is punched on when the customer has no phone (founder, 8 Dec: Shravan Enterprises, Gurgaon,
// mapped to Mansarovar on the portal, was punched on Bijwasan by the location rule — ORD-2460, SO 5113).
const os = require('os');
const path = require('path');
const fs = require('fs');
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'branchmap-'));
process.env.DATA_DIR = SCRATCH;
process.env.DEALER_PORTAL_URL = '';
const dpPath = require.resolve('../src/integrations/dealerPortal');
let mapping = { id: 1078, name: 'MAANSAROVAR WAREHOUSE' };
let asked = 0;
require.cache[dpPath] = { id: dpPath, filename: dpPath, loaded: true, exports: {
  homeBranchOf: async () => { asked++; if (mapping instanceof Error) throw mapping; return mapping; },
  lookupCustomer: async () => ({ found: false }),
} };
const so = require('../src/core/salesOrder');
let failures = 0;
const check = (name, ok, got) => { if (!ok) failures++; console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' — ' + String(JSON.stringify(got)).slice(0, 300)}`); };
const shravan = { id: 564, name: 'Shravan Enterprises', phone: null, mobile: null, state_name: 'Haryana (IN)', address: 'Plot No. 17/18, Pasco Road, GURGAON, Haryana (IN), 0' };

(async () => {
  let c = await so._enrich(so._ctxFor(shravan), shravan);
  check('no phone, mapped to Mansarovar on the portal -> Mansarovar', c.branchId === 1078 && c.branchFrom === 'mapping', c);

  mapping = null;
  c = await so._enrich(so._ctxFor(shravan), shravan);
  check('no mapping row -> the location rule (Haryana -> Bijwasan)', c.branchId === 23 && c.branchFrom === 'rule', c);

  mapping = new Error('HTTP 500');
  c = await so._enrich(so._ctxFor(shravan), shravan);
  check('mapping read fails -> the location rule, no throw', c.branchId === 23 && c.branchFrom === 'rule', c);

  mapping = { id: 1078 };
  asked = 0;
  const withBranch = { ...shravan, home_branch_dealer_id: 23 };
  c = await so._enrich(so._ctxFor(withBranch), withBranch);
  check("the account's own branch on its record is kept, mapping not asked", c.branchId === 23 && c.branchFrom === 'record' && asked === 0, { c, asked });

  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  fs.rmSync(SCRATCH, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})();
