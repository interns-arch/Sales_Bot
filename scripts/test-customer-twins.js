#!/usr/bin/env node
'use strict';
// TWO ACCOUNTS, ONE NUMBER: ONLY THE ONE LINKED TO ODOO IS OFFERED (founder, 10 Nov; live, Goel Auto Spares: 182 and
// 6923 on 9350108021; ORD-1737 was punched on 182 and refused). The rows as the bot's search had them. Offline.
//
//   npm run test:customer-twins
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-customer-twins-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
const { _oneOfTwins } = require('../src/core/customerMatch');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 300) : ''}`);
}
const OLD = { id: 182, name: 'Goel  Auto Spares', phone: '9350108021', state: null };
const NEW = { id: 6923, name: 'Goel Auto Spares', phone: '+919350108021', odoo_partner_id: 49943 };
const OTHER = { id: 500, name: 'Goel Motors', phone: '9811111111' };

let out = _oneOfTwins([OLD, NEW]);
check('Goel Auto Spares: only 6923, the one linked to Odoo', out.length === 1 && out[0].id === 6923, out);
out = _oneOfTwins([OLD, NEW, OTHER]);
check('...and another shop with its own number stays', out.length === 2 && out.some((r) => r.id === 500), out);
out = _oneOfTwins([OLD, { ...NEW, odoo_partner_id: undefined }]);
check('neither linked: both shown, as before', out.length === 2);
out = _oneOfTwins([NEW, { ...NEW, id: 7000 }]);
check('both linked: both shown', out.length === 2);

console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
process.exit(failures ? 1 : 0);
