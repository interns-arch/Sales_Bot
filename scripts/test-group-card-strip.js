'use strict';
// Our account card never reaches a customer (founder, 11 Dec; live, Vinod Automobile Reg's group, 12:22 / 12:39:
// "Home branch", "Agent: Accounts Team", "Credit control: ✅ clear", "Discount: all MARUTI parts 15%").
// Offline, send-time filter only.   node scripts/test-group-card-strip.js
const path = require('path');
const os = require('os');
const fs = require('fs');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-card-strip-'));
config.sharedDir = path.join(config.dataDir, 'shared');
const tn = require('../src/core/teamNames');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra)); } };
const card = [
  '*Vinod Automobile Reg*', 'GST: 07AGPPK0451L1Z6', 'Phone: 9891503811', 'Contact: —', 'Location: Haryana, 110006, Delhi',
  'Home branch: BIJWASAN WAREHOUSE', 'Agent: Accounts Team', '⚠️ Credit control: BLOCKED — naya order portal nahi lega jab tak clear na ho',
  '• Rs.5,000 overdue 40 din', '• cheque 123456 Rs.2,000', 'Credit limit: Rs.1,00,000', 'Credit days: 30 · Collection days: 15', 'Due balance: Rs.9,000', 'Discount: all MARUTI parts 15%', '',
  '• *41601M78L10*', '   Name: Shocker| Eeco / Versa | Front Right | Maruti', '   Brand: MARUTI', '   MRP: ₹2,210', '   Discount: 15% → Rate: ₹1,878.50', '   Stock: ✅ In stock (1).', 'Order place kar dun?',
].join('\n');
const group = 'wag-120363412070802334@whapi';
const out = tn.forReader(card, group);
check('a customer\'s group: name, GST, phone, place kept', /\*Vinod Automobile Reg\*/.test(out) && /GST: 07AGPPK0451L1Z6/.test(out) && /Phone: 9891503811/.test(out) && /Location: Haryana/.test(out), out);
check('...no Contact, Home branch, Agent, Credit control, credit terms, Due, account discount', !/Contact:|Home branch|Agent:|Credit control|BLOCKED|Credit limit|Credit days|Due balance|Discount: all/.test(out), out);
check('...nor the overdue / cheque lines under the credit control line', !/overdue 40 din|cheque 123456/.test(out), out);
check('...the part card stays whole, its "Discount: 15% → Rate" too', /• \*41601M78L10\*/.test(out) && /Discount: 15% → Rate: ₹1,878.50/.test(out) && /Stock: ✅ In stock \(1\)\./.test(out) && /Order place kar dun\?$/.test(out), out);
const plain = '• *11610M67L00*\n  Name: Engine Mounting\n  Discount: 15% → Rate: ₹807.50\nKitne piece chahiye?';
check('a part card alone: unchanged', tn.forReader(plain, group) === plain, tn.forReader(plain, group));
check('a "Discount:" line in a message with no account card: unchanged', tn.withoutAccountCard('Discount: all MARUTI parts 15% laga diya', group) === 'Discount: all MARUTI parts 15% laga diya');
const internal = 'wag-' + config.internalGroups[0] + '@whapi';
check('one of our own groups: the full card as it was', tn.forReader(card, internal) === card);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
