#!/usr/bin/env node
'use strict';
// A TEXT TO OUR PEOPLE REFUSED FOR THE 24 HOURS GOES AGAIN IN A TEMPLATE (founder, 10 Nov; live, Roshan Mishra:
// ENQ-0086 for Car Shoppe's ₹99 CN never reached him). Made-up sends; nothing leaves this test.
//
//   npm run test:window-resend
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-window-resend-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
process.env.WA_TEMPLATES = 'on'; // the template resend, kept behind WA_TEMPLATES=on since 30 Nov (no templates: test-held-messages)
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};
const STAFF = '919000000927';
require('../src/core/groupCustomer').isStaffNumber = (p) => String(p).endsWith('000927');
const wr = require('../src/core/windowResend');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}
const templates = [];
const bot = { transport: { sendTemplate: async (to, name, lang, comps) => (templates.push({ to, name, params: comps[0].parameters.map((p) => p.text) }), 'wamid.T') } };
const ENQ = '📩 *Customer enquiry* — ENQ-0086\nM/S Car Shoppe (+91 98910 55003)\nEnquiry: *Order help*\n\n"Requested on Friday to generate CN of 99, so as to make payment."\n\nAap le rahe ho?';

(async () => {
  wr.note('wamid.A', STAFF, ENQ);
  let r = await wr.onFailed(bot, { id: 'wamid.A', code: 131047 });
  const t = templates[0] || { params: [] };
  console.log('      | {{1}} ' + t.params[0] + '\n      | {{2}} ' + t.params[1]);
  check('refused for the 24 hours: sent again in the template', r === true && t.to === STAFF && t.name === 'order_update', templates);
  check('...{{1}} its first line, no stars', t.params[0] === '📩 Customer enquiry — ENQ-0086', t.params[0]);
  check('...{{2}} the rest on one line, the customer and their words in it', !/\n/.test(t.params[1]) && /M\/S Car Shoppe/.test(t.params[1]) && /CN of 99/.test(t.params[1]), t.params[1]);
  r = await wr.onFailed(bot, { id: 'wamid.A', code: 131047 });
  check('once only', r === false && templates.length === 1);

  wr.note('wamid.B', '919000000555', 'Aapka order punch ho gaya');
  check('a customer: no template this way', (await wr.onFailed(bot, { id: 'wamid.B', code: 131047 })) === false && templates.length === 1);
  wr.note('wamid.C', STAFF, 'x');
  check('another failure (not the 24 hours): nothing', (await wr.onFailed(bot, { id: 'wamid.C', code: 131026 })) === false && templates.length === 1);
  check('a message we never sent: nothing', (await wr.onFailed(bot, { id: 'wamid.Z', code: 131047 })) === false);
  const long = wr.squeeze('Head\n' + 'x'.repeat(3000));
  check('a long one is cut to fit (1000)', long.body.length === 1000 && long.body.endsWith('…'));

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
