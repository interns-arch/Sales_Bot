'use strict';
// The held list (founder, 19 Nov, M/S Car Place: "always in well formated and new part which added always show on
// top"): card rows with blank lines, the part just asked for first, a part short of stock not "in stock" twice.
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-held-' + process.pid);
fs.mkdirSync(D, { recursive: true });
process.env.DATA_DIR = D;
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const o = require('../src/core/offeredParts');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : String(extra).slice(0, 600)); } };
const t = (en, hi) => hi;
const L = [
  { partNo: '71811M67LD0', partName: 'Bumper| Rear | WagonR 2nd Gen', qty: 1, available: 0, source: 'unavailable', mrp: 1100, rate: 935, pricedForCustomer: true, _new: true },
  { partNo: '17521M66T00', partName: 'Fan Belt| | Brezza', qty: 2, available: 1, source: 'portal', mrp: 350, rate: 298, pricedForCustomer: true },
  { partNo: '13780M81R10', partName: 'Air Filter| | Celerio', qty: 12, available: 40, source: 'portal', mrp: 300, rate: 254, pricedForCustomer: true },
];
const s = o.text(L, t);
check('the part just added comes first, marked new', s.indexOf('71811M67LD0') < s.indexOf('13780M81R10') && /🆕 \*Abhi add kiya:\*/.test(s) && s.indexOf('Abhi add kiya') < s.indexOf('rok rakha hai'), s);
check('every part is a card row with a blank line between', /\*2\. 17521M66T00\* × 1\n {3}Fan Belt/.test(s) && /\n\n\*3\. 13780M81R10\* × 12/.test(s), s);
check('a part short of stock: 1 in stock above, 1 as advance below, not "in stock" twice', /\*2\. 17521M66T00\* × 1[\s\S]*In stock \(1\)[\s\S]*advance order[\s\S]*\*4\. 17521M66T00\* × 1\n[\s\S]*?Not available/.test(s), s);
check('no run-on one-line bullets', !/^• \*/m.test(s), s);
check('the question comes last', /\(haan \/ nahi\)$/.test(s));
const none = o.text(L.map(({ _new, ...l }) => l), t);
check('nothing new: no "just added" block', !/Abhi add kiya/.test(none), none);
fs.rmSync(D, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
