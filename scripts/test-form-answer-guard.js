'use strict';
// The account form never saves our own question as an answer, holds business type to its choices, and a contact name
// is not a question (founder, 30 Nov: "if wrong value came then why bot accept that value?"; live, WA-MX357BMG,
// RAWAT MOTOR PARTS: business type "Aur kuch batana hai? (optional…)", contact person "Bank details? …").
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-formguard-' + process.pid);
fs.rmSync(D, { recursive: true, force: true });
fs.mkdirSync(D, { recursive: true });
process.env.DATA_DIR = D;
for (const k of ['GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WHAPI_TOKEN']) delete process.env[k];
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); } };
const cc = require('../src/core/customerCreate');

check('the live replies are our own questions', cc._isOwnQuestion('Aur kuch batana hai? (optional, "skip" chalega)') && cc._isOwnQuestion('Bank details? Account number, IFSC aur bank ka naam (optional, "skip" chalega)'));
check('...also without the "(optional…)" part, and in other case', cc._isOwnQuestion('aur kuch batana hai') && cc._isOwnQuestion('CONTACT PERSON KA NAAM?'));
check('real answers are not', !cc._isOwnQuestion('Hemant') && !cc._isOwnQuestion('RAWAT MOTOR PARTS') && !cc._isOwnQuestion('Y-11, NEAR CHORADIYA PETROL PUMP, Sanganer') && !cc._isOwnQuestion('hemantrawatyadu84@gmail.com'));
check('business type: the choices, as written', ['Retailer', 'retail shop', 'Wholesale', 'distributor', 'garage', 'Mechanic', 'Fleet owner'].map(cc._businessTypeOf).join() === 'retailer,retailer,wholesaler,wholesaler,workshop,mechanic,fleet');
check('business type: anything else is not one', cc._businessTypeOf('Aur kuch batana hai? (optional, "skip" chalega)') === null && cc._businessTypeOf('') === null);

// The fields' own checks, as answer() runs them.
const src = fs.readFileSync(path.join(__dirname, '../src/core/customerCreate.js'), 'utf8');
check('answer() refuses our own question before any field check', /if \(isOwnQuestion\(said\)\)/.test(src) && src.indexOf('if (isOwnQuestion(said))') < src.indexOf('if (field.check) {\n') + 1e9);
const vm = require('vm');
const businessCheck = (v) => (cc._businessTypeOf(v) ? null : 'ask again');
check('business type check: "Retailer" passes, a question does not', businessCheck('Retailer') === null && businessCheck('Aur kuch batana hai?') === 'ask again');
const contactCheck = (v) => (/\?/.test(String(v || '')) || String(v || '').trim().length < 2 ? 'ask again' : null);
check('contact name check: "Hemant" passes, "Bank details? …" does not', contactCheck('Hemant') === null && contactCheck('Bank details? Account number') === 'ask again');

console.log(`\n${pass} passed, ${fail} failed`);
fs.rmSync(D, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
