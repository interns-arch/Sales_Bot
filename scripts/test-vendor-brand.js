#!/usr/bin/env node
'use strict';
// A vendor's brand discount from chat, the portal team's order (21 Nov) — offline, portal mocked.
//   node scripts/test-vendor-brand.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = path.join(os.tmpdir(), 'autoflow-vb-test-' + process.pid);
fs.mkdirSync(scratch, { recursive: true });
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
process.env.DATA_DIR = scratch;
process.env.SHARED_DIR = scratch;
process.env.DEALER_PORTAL_BASE_URL = '';
process.env.GEMINI_API_KEY = '';
process.env.DATABASE_URL = '';
process.env.ADMIN_NUMBERS = '919000000001';
process.env.DISCOUNT_APPROVER_NUMBERS = '919773900582:Arun Sir';

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : '')); }
};

const portal = require('../src/integrations/dealerPortal');
const vb = require('../src/core/vendorBrand');
const { vendorBrandDiscount } = require('../src/agent/tools/vendorBrand');
const mock = portal._mockVendor();
const seed = () => mock.reset({
  dealers: [
    { dealer_id: 9283, dealer_name: 'PARTAP SINGH AND SONS', dealer_address: 'Gurgaon', is_active: true },
    { dealer_id: 1267, dealer_name: 'Agarwal Motor Co.', is_active: true },
    { dealer_id: 5000, dealer_name: 'PARTAP AUTO', is_active: true },
  ],
  brands: ['HARISONS', 'MAHINDRA', 'BOSCH'],
  mappings: [{ dealer_id: 1267, dealer_name: 'Agarwal Motor Co.', vendor_group_id: 99, brand: 'Harisons' }],
  discounts: [{ dealer_id: 9283, vendor_name: 'PARTAP SINGH AND SONS', brand: 'HARISON', discount_percent: 40.32 }],
});
const run = async (args, phone = '919000000001') => JSON.parse(await vendorBrandDiscount.invoke(args, { configurable: { phone, chatId: phone + '@cloud' } }));

(async () => {
  seed();
  check('HARISON is not taken as HARISONS', vb.matchBrand('HARISON', mock.brands).near && !vb.matchBrand('HARISON', mock.brands).brand);
  check('case does not matter', vb.matchBrand('harisons', mock.brands).brand === 'HARISONS');

  let r = await run({ vendor: 'PARTAP SINGH AND SONS', brand: 'HARISON', discount: 40.32 });
  check('a near brand is asked about', r.done === false && (r.near || []).includes('HARISONS'), r);
  check('nothing uploaded for a near brand', mock.calls.length === 0, mock.calls);

  r = await run({ vendor: 'partap', brand: 'HARISONS', discount: 40.32 });
  check('a part name lists the vendors', (r.choose || []).length === 2, r);

  r = await run({ vendor: 'PARTAP SINGH AND SONS', brand: 'HARISONS', discount: 40.32 });
  check('preview first, nothing changed', r.preview === true && r.mappedNow === false && mock.calls.length === 0, r);

  r = await run({ dealerId: 9283, brand: 'HARISONS', discount: 40.32, send: true });
  check('done', r.done === true, r);
  check('mapping first, then discount, exact brand', JSON.stringify(mock.calls) === JSON.stringify([['mapping', 'PARTAP SINGH AND SONS', 'HARISONS'], ['discount', 'PARTAP SINGH AND SONS', 'HARISONS', 40.32]]), mock.calls);

  r = await run({ dealerId: 9283, brand: 'HARISONS', discount: 40.32, send: true });
  check('same again: nothing to change', r.already === true && mock.calls.length === 2, r);

  r = await run({ dealerId: 9283, brand: 'HARISONS', discount: 42, send: true });
  check('new % with mapping there: only the discount', r.done === true && mock.calls.length === 3 && mock.calls[2][0] === 'discount', mock.calls);

  seed();
  r = await run({ vendor: 'Agarwal Motor Co.', brand: 'harisons', discount: 30, send: true });
  check('already mapped: discount only', r.done === true && mock.calls.length === 1 && mock.calls[0][0] === 'discount', mock.calls);

  seed();
  mock.onMapping = function (n, b) { this.calls.push(['mapping', n, b]); return { status: 'success', inserted_rows: 1, failed_rows: 0, errors: [] }; };
  r = await run({ vendor: 'PARTAP SINGH AND SONS', brand: 'MAHINDRA', discount: 10, send: true });
  check('mapping not there after upload: stops before the discount', r.done === false && !mock.calls.some((c) => c[0] === 'discount'), { r, calls: mock.calls });
  delete mock.onMapping;

  seed();
  r = await run({ vendor: 'PARTAP SINGH AND SONS', brand: 'HARISONS', discount: 40.32, send: true }, '919888888888');
  check('a sales agent cannot set it', r.done === false && mock.calls.length === 0, r);

  r = await run({ vendor: 'PARTAP SINGH AND SONS', brand: 'HARISONS', discount: 140 });
  check('a % over 90 is refused', r.done === false && /0 to 90/.test(r.error), r);

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(scratch, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})();
