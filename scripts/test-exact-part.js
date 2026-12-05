#!/usr/bin/env node
'use strict';
// THE EXACT NUMBER FIRST, OFFLINE (founder, 5 Nov): 41800M67L02 in stock, only it; not in stock, the same
// item under another vendor code with its real count; neither, not available.
//   node scripts/test-exact-part.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = path.join(os.tmpdir(), 'autoflow-exactpart-' + process.pid);
fs.mkdirSync(scratch, { recursive: true });
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
Object.assign(process.env, { DATA_DIR: scratch, SHARED_DIR: scratch, DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WA_CLOUD_TOKEN: '', WHAPI_TOKEN: '' });
require('dotenv').config = () => ({});

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass++;
    console.log('  PASS ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail).slice(0, 600) : ''));
  }
};

// The catalogue: number -> stock at the home branch.
const stock = {};
const row = (partNo) => ({ partNo, name: 'Shocker| Rear | WagonR', brand: 'MARUTI' });
(async () => {
  const parts = require('../src/core/parts');
  parts.family = async () => Object.keys(stock).map(row);
  const availability = require('../src/core/availability');
  availability.resolve = async (lines) => lines.map((l) => (l.item in stock ? { item: l.item, partNo: l.item, qty: l.qty, name: 'Shocker| Rear | WagonR', brand: 'MARUTI', mrp: 1330, rate: 1130.5, price: 1130.5, discountPercent: 15, available: Math.min(l.qty, stock[l.item]), source: stock[l.item] > 0 ? 'portal' : 'unavailable' } : { item: l.item, source: 'unidentified' }));
  const portal = require('../src/integrations/dealerPortal');
  portal.searchByName = async (q) => ({ top: q in stock ? [{ ...row(q), dealers: [{ dealerId: 23, qty: stock[q] }, { dealerId: 99, qty: 500 }] }] : [] });
  const hunt = require('../src/core/partHunt');
  const hunted = [];
  hunt.hunt = async ({ phrase }) => (hunted.push(phrase), { status: 'nothing', candidates: [], rounds: [], webCandidates: [] });
  require('../src/agent/tools/web').sendProductImages = async () => null;
  const { checkStockAndPrice } = require('../src/agent/tools/commerce');
  const fam = require('../src/core/partFamily');
  const customer = { buyerId: 7741, name: 'Test Motors', branchId: 23 };
  let n = 0;
  const ask = async (partNumbers, quantities) => {
    fam._reset();
    n++;
    const chatId = `91900000${String(n).padStart(4, '0')}@cloud`;
    const r = JSON.parse(await checkStockAndPrice.invoke({ partNumbers, ...(quantities ? { quantities } : {}) }, { configurable: { chatId, phone: chatId.split('@')[0], customer, message: { id: 'm' + n, body: partNumbers.join(' ') } } }));
    return String(r.show || '');
  };
  const set = (o) => { for (const k of Object.keys(stock)) delete stock[k]; Object.assign(stock, o); };

  // 1. In stock: only it.
  set({ '41800M67L02': 6, '41800M67L01': 2, '41800M67L32': 9 });
  let s = await ask(['41800M67L02'], [3]);
  check('1. in stock: only the part they asked for', /41800M67L02/.test(s) && !/41800M67L01|41800M67L32/.test(s), s);
  check('...with the quantity they asked for', /3 pcs available/.test(s), s);
  s = await ask(['41800M67L02']);
  check('...no quantity said: how many there are, at their branch', /6 pcs available/.test(s) && !/500/.test(s), s);

  // 2-3. Not in stock, another vendor code is.
  set({ '41800M67L02': 0, '41800M67L01': 2, '41800M67L32': 0 });
  s = await ask(['41800M67L02'], [3]);
  check('2-3. not in stock: both shown, with the real count', /\*41800M67L02\*.*Not Available/.test(s) && /\*41800M67L01\* – 2 PCS Available/.test(s), s);
  check('...an alternative not in stock is not shown', !/41800M67L32/.test(s), s);
  check('...and it says so', /doosre vendor code|another vendor code/.test(s), s);

  // The number is not on the portal at all, its family is.
  set({ '41800M67L01': 4 });
  hunted.length = 0;
  s = await ask(['41800M67L02']);
  check('not on the portal: still named, not available, with the family in stock', /\*41800M67L02\*.*Not Available/.test(s) && /\*41800M67L01\* – 4 PCS Available/.test(s), s);
  check('...and not searched on the web as well', !hunted.length, hunted);

  // 4. More asked than there is.
  set({ '41800M67L02': 2, '41800M67L01': 9 });
  s = await ask(['41800M67L02'], [5]);
  check('4. more asked than there is: only what there is', /2 pcs available/.test(s) && !/chahiye: 5|Qty 5/.test(s) && (!/Partially/.test(s) || /Requested: 5 Pcs · Available: 2 Pcs \(Partially Available\) · Remaining: 3 Pcs/.test(s)) && /Qty 2 = /.test(s) && !/41800M67L01/.test(s), s);

  // 5. Nothing anywhere.
  set({ '41800M67L02': 0, '41800M67L01': 0 });
  s = await ask(['41800M67L02'], [3]);
  check('5. neither: the number they asked for, not available', /\*41800M67L02\*.*Not Available/.test(s) && !/41800M67L01/.test(s) && !/vendor code/.test(s), s);

  // Another maker's numbers are not a family.
  check('the family stays what comes before the last digits', fam.stemOf('41800M67L02') === '41800M67L' && fam.stemOf('77220M82P005PK') === null);

  console.log(`\n${pass} passed, ${fail} failed`);
  try {
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch (_) {
    /* a temp folder */
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
