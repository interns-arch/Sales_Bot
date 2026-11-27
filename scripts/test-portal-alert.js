#!/usr/bin/env node
'use strict';
// THE PORTAL ALERT SAYS WHAT WAS REFUSED (founder, 6 Nov: "bot send prcise msg to admin not like this blamming all
// dealer portal"; live, 10:57: one part had no MRP, and the admins read that the whole portal refused). Made-up
// numbers; nothing is sent. No database, WhatsApp, portal or model.
//
//   npm run test:portal-alert
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-portal-alert-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_URL', 'WHAPI_TOKEN', 'SENSIBOT_API_KEY']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const config = require('../src/config');
const live = require('../src/core/convo/live');
const { portalWhy } = require('../src/core/portalWhy');
config.adminNumbers = ['919000097001', '919000097002'];
require('../src/core/escalation').ensureWindow = async () => true;
const told = [];
const bot = { transport: { sendText: async (n, t) => told.push([n, t]) } };

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}
const noMrp = (p) => new Error(`Dealer Portal POST /PUSH_ORDER/analyze -> HTTP 400 {"detail":"MRP missing or invalid in parts table for part_no=${p}"}`);
const backend = /HTTP|\b4\d\d\b|JSON|detail|parts table|part_no|PUSH_ORDER|\{|\}/;
const t0 = Date.parse('2026-11-06T05:27:00Z');
const MIN = 60000;

async function main() {
  console.log('[1] One part with no MRP (live, 10:57)');
  check('told at once, the first time', (await live.portalRefused({ now: t0, bot, error: noMrp('CT005000'), parts: ['CT005000'] })) === true && told.length === 2, told);
  const text = told[0] && told[0][1];
  check('...names the part', /\*CT005000\*/.test(text), text);
  check('...says what is wrong and what to do', /MRP Dealer Portal par nahi hai/.test(text) && /MRP daalwa dijiye/.test(text), text);
  check('...says only this part, not the whole portal', /sirf is part/.test(text) && !/mana kar raha hai/.test(text), text);
  check('...no backend words', !backend.test(text), text);
  told.length = 0;
  await live.portalRefused({ now: t0 + MIN, bot, error: noMrp('CT005000') });
  await live.portalRefused({ now: t0 + 2 * MIN, bot, error: noMrp('CT005000') });
  check('the same part again and again: told once in 6 hours', told.length === 0, told);
  check('...and it never becomes "the portal keeps refusing"', (await live.portalRefused({ now: t0 + 3 * MIN, bot, error: noMrp('CT005000') })) === false && told.length === 0);
  await live.portalRefused({ now: t0 + 4 * MIN, bot, error: noMrp('CT009999') });
  check('another part: told about that one', told.length === 2 && /\*CT009999\*/.test(told[0][1]), told);
  told.length = 0;
  await live.portalRefused({ now: t0 + 7 * 60 * MIN, bot, error: noMrp('CT005000') });
  check('after 6 hours, if still so: told again', told.length === 2, told);

  console.log('\n[2] Refusals that name no part');
  told.length = 0;
  const odd = new Error('Dealer Portal POST /PUSH_ORDER/analyze -> HTTP 422 {"detail":"Branch not configured"}');
  const t1 = t0 + 10 * 60 * MIN;
  await live.portalRefused({ now: t1, bot, error: odd, parts: ['11193M74L00'] });
  await live.portalRefused({ now: t1 + MIN, bot, error: odd, parts: ['11193M74L00'] });
  check('twice: nothing', told.length === 0);
  await live.portalRefused({ now: t1 + 2 * MIN, bot, error: odd, parts: ['17540M52TA1', '45202M65M01'] });
  const gen = told[0] && told[0][1];
  check('three in 15 minutes: told, with the count', told.length === 2 && /15 minute mein 3 baar/.test(gen), told);
  check("...the portal's own reason", /Wajah: portal ne kaha: "Branch not configured"/.test(gen), gen);
  check('...and the parts it was asked', /17540M52TA1, 45202M65M01/.test(gen), gen);
  check('...no codes', !/HTTP|422|PUSH_ORDER|\{/.test(gen), gen);
  told.length = 0;
  const t2 = t1 + 7 * 60 * MIN;
  for (let i = 0; i < 3; i++) await live.portalRefused({ now: t2 + i * MIN, bot, error: new Error('Dealer Portal POST /x -> HTTP 400'), parts: [] });
  check('no reason given: no "Wajah", no "error" word', told.length === 2 && !/Wajah|error/i.test(told[0][1]), told);

  console.log('\n[2b] Two ERP products for one part (live, 27 Nov)');
  told.length = 0;
  const dup = new Error('Dealer Portal POST /PUSH_ORDER/analyze -> HTTP 409 {"detail":"Duplicate active ERP products exist for part 28100M74L00. Consolidate their inventory before creating the order"}');
  const t3 = t2 + 7 * 60 * MIN;
  check('told at once, naming the part', (await live.portalRefused({ now: t3, bot, error: dup, parts: ['45202M79M10'] })) === true && /\*28100M74L00\*/.test((told[0] || [])[1]), told);
  check('...says duplicate and what to do, no backend words', /do baar hai/.test(told[0][1]) && /ek karwa dijiye/.test(told[0][1]) && !/pehle se hai|45202M79M10/.test(told[0][1]) && !backend.test(told[0][1]), told[0][1]);

  console.log('\n[3] The plain-words line elsewhere');
  check('"MRP missing" reads as a part with no MRP', portalWhy(noMrp('CT005000')).hi === 'portal par ek part ka MRP nahi hai');

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
