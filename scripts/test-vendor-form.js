#!/usr/bin/env node
'use strict';
// A NEW VENDOR FROM CHAT (founder, 21 Nov): the form asks the brands, then each brand's discount on its own; it goes
// to Prateek Sir; his OK makes the vendor and maps + sets each brand's discount. Offline: portal mocked, GST stubbed,
// nothing sent.
//   node scripts/test-vendor-form.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-vendor-form-' + process.pid);
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
process.env.CREATION_TEAM_NUMBERS = '919000000002:Shubham';
process.env.VENDOR_APPROVER_NUMBERS = '919999492550:Prateek Sir';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};
let fail = 0;
let pass = 0;
const check = (name, ok, detail) => {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 600) : ''}`);
};
require('../src/core/replyReader').readFormReply = async () => null;
const gst = require('../src/integrations/gst');
gst.lookup = async (g) => ({ gstin: g, name: 'PARTAP SINGH AND SONS', status: 'Active', address: '1780/3 Rajiv Nagar, Gurgaon', city: 'Gurgaon', state: 'Haryana', pin: '122001' });
const portal = require('../src/integrations/dealerPortal');
const mock = portal._mockVendor();
mock.reset({
  dealers: [{ dealer_id: 9283, dealer_name: 'PARTAP SINGH AND SONS', is_active: true }],
  brands: ['HARISONS', 'MAHINDRA', 'BOSCH'],
});
let made = null;
portal.createVendor = async (f) => ((made = f), { accountId: 1, username: f.username, raw: { dealer_id: 9283 } });
const cc = require('../src/core/customerCreate');
const t = (en, hi) => hi || en;
const AG = '919000000002';
const CHAT = AG + '@cloud';
const say = async (text) => {
  const r = await cc.answer(CHAT, { from: AG, chatId: CHAT }, text, t);
  return r || {};
};

(async () => {
  const first = cc.start(CHAT, AG, t, { forSomeoneElse: true, vendor: true });
  check('vendor form opens with the vendor number', /naya vendor/.test(first) && /Vendor ka WhatsApp number/.test(first), first);
  let r = await say('9654748962');
  check('GST next', /GST/.test(r.reply), r.reply);
  r = await say('06AAAPS1234A1Z5');
  r = await say('haan');
  const asked = [];
  let guard = 0;
  // Answer whatever comes until the brands question.
  while (!/brand supply/.test(r.reply || '') && guard++ < 10) {
    asked.push((r.reply || '').split('\n').pop());
    const q = r.reply || '';
    r = await say(/Contact person ka naam/.test(q) ? 'Partap Singh' : /phone number/.test(q) ? 'same' : /Email/i.test(q) ? 'partap.sons@example.com' : 'skip');
  }
  check('no business type, shop photo, location, credit or DOB question', !asked.some((q) => /Business type|photo|location|Credit limit|collection|birth/i.test(q)), asked);
  check('then the brands', /brand supply/.test(r.reply), r.reply);
  r = await say('HARISON, bosch');
  check('HARISON is asked about, not taken', /HARISON" naam ka brand nahi mila/.test(r.reply) && /HARISONS/.test(r.reply), r.reply);
  r = await say('HARISONS, bosch');
  check('first brand discount asked on its own', /\*HARISONS\* pe vendor ka discount/.test(r.reply), r.reply);
  r = await say('40.32');
  check('then the second brand', /\*BOSCH\* pe vendor ka discount/.test(r.reply), r.reply);
  r = await say('abc');
  check('a non-number is asked again', /BOSCH pe discount % mein/.test(r.reply), r.reply);
  r = await say('12%');
  while (!r.done && guard++ < 16 && cc.pending(CHAT)) {
    const q = r.reply || '';
    if (/Naye vendor ki details/.test(q)) {
      check('the summary shows each brand with its discount', /HARISONS — 40.32%/.test(q) && /BOSCH — 12%/.test(q), q);
      r = await say('haan');
    } else r = await say('skip');
  }
  check('form complete as a vendor', r.done && r.form.answers.kind === 'vendor', r);
  const form = r.form;
  check('it goes to Prateek Sir', JSON.stringify(cc.accountApprovers(form)) === JSON.stringify(['919999492550']), cc.accountApprovers(form));
  cc.park(form);
  const sum = cc.summary(form, t);
  check('approver summary says New vendor with the brands', /New vendor/.test(sum) && /HARISONS — 40.32%/.test(sum) && !/Home branch/.test(sum), sum);

  // Prateek Sir's OK.
  const CustomerBot = require('../src/bots/customerBot');
  const told = [];
  const fake = { key: 'test', tellAccountAgent: async (req, f) => told.push(f((a, b) => b || a)) };
  let reply = '';
  await CustomerBot.prototype.decideNewVendor.call(fake, { from: '919999492550', chatId: '919999492550@cloud' }, cc.parked(form.answers.requestId), { yes: true, requestId: form.answers.requestId }, 'Prateek Sir', async (x) => ((reply = x), true), t);
  check('vendor created with its name, phone, GST, email', made && made.name === 'PARTAP SINGH AND SONS' && made.phone && made.gstNo === '06AAAPS1234A1Z5' && made.email === 'partap.sons@example.com', made);
  check('each brand: mapping first, then discount, exact names', JSON.stringify(mock.calls) === JSON.stringify([['mapping', 'PARTAP SINGH AND SONS', 'HARISONS'], ['discount', 'PARTAP SINGH AND SONS', 'HARISONS', 40.32], ['mapping', 'PARTAP SINGH AND SONS', 'BOSCH'], ['discount', 'PARTAP SINGH AND SONS', 'BOSCH', 12]]), mock.calls);
  check('Prateek Sir is told it is made with both brands', /Vendor \*PARTAP SINGH AND SONS\* ban gaya/.test(reply) && /✅ HARISONS — 40.32%/.test(reply) && /✅ BOSCH — 12%/.test(reply), reply);
  check('the agent hears the same', told.length === 1 && told[0] === reply, told);
  check('the request is closed', !cc.parked(form.answers.requestId));

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(SCRATCH, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.log('CRASH', e);
  process.exit(1);
});
