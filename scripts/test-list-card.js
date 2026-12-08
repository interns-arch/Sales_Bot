#!/usr/bin/env node
'use strict';
// A LONG LIST AS CLEAN CARDS (founder, 7 Nov: "i want to make long list result come very clean card which is very to
// easy to read about part detail"). Ronak's parts of 7 Nov, made-up prices; nothing is sent.
//
//   npm run test:list-card
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-list-card-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
const partCard = require('../src/core/partCard');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 400) : ''}`);
}
const t = (en, hi) => hi || en;
const P = (partNo, partName, mrp, qty, available, rate) => ({ partNo, partName, brand: 'MARUTI', mrp, qty, qtyKnown: true, available, source: 'portal', ...(rate ? { rate, discountPercent: 12, pricedForCustomer: true } : {}) });
const lines = [
  P('22400M83K02', 'Clutch Plate| Ritz / Swift / Swift Dzire | 1.3 petrol |', 1190, 3, 32, 1047.2),
  P('23710M74L20', 'Clutch Cable| | Maruti Swift 2nd Gen / Swift Dzire 2nd Gen / Ertiga 1st Gen | Petrol', 400, 2, 27),
  P('54401M76M00', 'Hand Brake Wire| | Celerio 1st Gen / Alto K10 / WagonR | Petrol / CNG', 369, 1, 1),
  P('17830M53M20', 'Radiator Hose| | Alto 800 | Petrol / CNG', 369, 1, 1),
  P('71732M55T00', 'Bumper Bracket | Front Left Side | Maruti Baleno 3rd Gen / Fronx | All Variants', 59, 5, 3, 52),
  P('11610M68P52', 'Engine Mounting | Front Right Side | Baleno (2015+) / Swift 3rd Gen / Dzire / Ignis | Petr', 2600, 1, 0, 2288),
];
const text = partCard.render(lines, t, { staff: true });
console.log(text.split('\n').map((l) => '      | ' + l).join('\n'));
const cards = text.split('\n\n');
check('a card a part, a blank line between', cards.length === lines.length, cards.length);
check('first line: number and quantity', cards[0].split('\n')[0] === '*1. 22400M83K02* × 3', cards[0]);
check('the name in short, no empty "| |" pieces', /^   Clutch Cable · Maruti Swift 2nd Gen/.test(cards[1].split('\n')[1]) && !/\|/.test(cards[1]), cards[1]);
check('price line: MRP, discount → rate, total', /MRP ₹1,190\/pc · 12% → ₹1,047\.20\/pc · Total ₹3,142/.test(cards[0]), cards[0]);
check('stock on its own line', /\n   ❌ /.test(cards[5]) && /\n   ✅ /.test(cards[0]), cards[5]);
check('no run-on line', text.split('\n').every((l) => l.length <= 100), text.split('\n').filter((l) => l.length > 100));
check('unpriced: no "—" piece', !/· —/.test(partCard.render(lines, t, { unpriced: '—' })));

console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
process.exit(failures ? 1 : 0);
