#!/usr/bin/env node
'use strict';
// NONE AT HOME, SOME AT ANOTHER BRANCH (founder, 6 Nov; live, Ronak, Shiva Automobiles, 33400M68P21: "❌ Not
// available" above "Dusri branch mein: CT_CC 5" — the branch was CT_CM). Made-up parts; nothing is sent.
//
//   npm run test:other-branch
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-other-branch-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_URL', 'WHAPI_TOKEN', 'SENSIBOT_API_KEY']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};
const pc = require('../src/core/partCard');
const hi = (en, h) => h;
const en = (e) => e;

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 600) : ''}`);
}
// As the portal gave it (ORD-1690), with the name already a code, as the staff tools make it.
const coil = (x = {}) => ({ partNo: 'X9001', partName: 'Ignition Coil', brand: 'MARUTI', qty: 10, available: 0, source: 'unavailable', mrp: 1120, rate: 985.6, discountPercent: 12, pricedForCustomer: true, eta: 'on order — ETA = 7 days', otherBranches: [{ name: 'CT_CM', qty: 5, tatDays: 3 }], ...x });

console.log('[1] The code stays the code');
check('"CT_CM" stays CT_CM', pc.placeName('CT_CM') === 'CT_CM');
check('a vendor name still becomes its code', pc.placeName('Mohan Spares Parts Pvt. Ltd.') === 'CT_MSP');
check('our own warehouse keeps its name', pc.placeName('MAANSAROVAR WAREHOUSE') === 'MAANSAROVAR WAREHOUSE');

console.log('\n[2] None at home, 5 at another branch, 10 asked (Ronak, 11:27)');
let card = pc.render([coil()], hi, { staff: true });
check('one stock line: not at home, and where they are', /Stock: ❌ Apni branch mein nahi · 📍 Dusri branch mein: CT_CM 5 \(3 din\)/.test(card), card);
check('...and when the other 5 come', /baaki 5 lagbhag \d+ din mein/.test(card), card);
check('...no bare "Not available", no second branch line', !/Not available/.test(card) && (card.match(/Dusri branch/g) || []).length === 1, card);
check('...never CT_CC', !/CT_CC/.test(card), card);
card = pc.render([coil({ qty: 5 })], hi, { staff: true });
check('5 asked, 5 there: no "baaki"', /Dusri branch mein: CT_CM 5 \(3 din\)/.test(card) && !/baaki/.test(card), card);
card = pc.render([coil()], en, { staff: true });
check('in English', /Not at the home branch · 📍 Other branch: CT_CM 5 \(3 days\) · the other 5 in about \d+ days/.test(card), card);

console.log('\n[3] What stays as it was');
card = pc.render([coil({ available: 3, qtyKnown: true, source: 'portal', portalStatus: 'Partially Available' })], hi, { staff: true });
check('some at home: its count, and the other branch on its own line', /Stock: 🟡 10 mein se 3 pcs available/.test(card) && /\n  📍 Dusri branch mein: CT_CM 5/.test(card), card);
card = pc.render([coil()], hi, {});
check('a customer is never told about other branches', !/Dusri branch|CT_CM/.test(card), card);
card = pc.render([coil({ otherBranches: [] })], hi, { staff: true });
check('nowhere at all: not available, as before', /Not available/i.test(card) && !/Dusri/.test(card), card);
const many = Array.from({ length: 6 }, (_, i) => coil({ partNo: 'X90' + i }));
const list = pc.render(many, hi, { staff: true });
check('a long list, row by row: the same words', list.split('\n\n').every((l) => /Apni branch mein nahi · 📍 Dusri branch mein: CT_CM 5/.test(l) && (l.match(/Dusri branch/g) || []).length === 1), list);

console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
process.exit(failures ? 1 : 0);
