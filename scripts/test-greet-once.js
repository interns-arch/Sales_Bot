#!/usr/bin/env node
'use strict';
// NAMASTE ONCE A DAY (founder, 7 Nov: "bot only say namaste when customer say hi 1st time ... not always saying
// nameste to same people over and over"). Made-up chats; nothing is sent. No database, WhatsApp, portal or model.
//
//   npm run test:greet-once
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-greet-once-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_URL', 'WHAPI_TOKEN', 'SENSIBOT_API_KEY']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};
const { once } = require('../src/core/greetOnce');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 300) : ''}`);
}
const DAY = Date.parse('2026-11-07T06:00:00Z'); // 11:30 in India
const H = 60 * 60 * 1000;

console.log('[1] One chat, one day (Ronak, 7 Nov)');
check('the first of the day keeps it', once('Namaste Ronak ji! Batayiye, aaj kis customer ke liye kaam karna hai?', '919000091001', DAY) === 'Namaste Ronak ji! Batayiye, aaj kis customer ke liye kaam karna hai?');
check('the next "hi": straight to the point', once('Namaste Ronak ji! Pichli baar Vinod Automobile ka order poora ho gaya tha ji.', '919000091001@cloud', DAY + H) === 'Pichli baar Vinod Automobile ka order poora ho gaya tha ji.');
check('"Namaste ji 🙏" in front of a fixed text: left off', once('Namaste ji 🙏 Aapne 5 Nov ko *X1* ki enquiry ki thi.', '919000091001', DAY + 2 * H) === 'Aapne 5 Nov ko *X1* ki enquiry ki thi.');
check('a greeting and nothing else: a short reply', once('Namaste Ronak ji! 🙏', '919000091001', DAY + 3 * H) === 'Ji, bataiye?');
check('"Namaste Shubham ji, kya…": the rest, capitalised', once('Namaste Shubham ji, kya check karna hai?', '919000091001', DAY + 4 * H) === 'Kya check karna hai?');
check('no greeting: as it is', once('Order punch ho gaya — Order 3600.', '919000091001', DAY + 5 * H) === 'Order punch ho gaya — Order 3600.');

console.log('\n[2] Each chat, each day');
check('another chat: its own first', once('Namaste ji! Bataiye', '919000091002', DAY + H) === 'Namaste ji! Bataiye');
check('a group: its own first', once('Namaste ji 🙏 Boliye', 'wag-120363000000000555@whapi', DAY + H) === 'Namaste ji 🙏 Boliye');
check('...and the group a second time: left off', once('Namaste ji 🙏 Boliye', 'wag-120363000000000555@whapi', DAY + 2 * H) === 'Boliye');
check('the next day: Namaste again', once('Namaste Ronak ji! Bataiye', '919000091001', DAY + 24 * H) === 'Namaste Ronak ji! Bataiye');
check('a greeting of their own faith is not touched', once('ॐ साईं राम जी 🙏 Boliye ji', '919000091001', DAY + 25 * H) === 'ॐ साईं राम जी 🙏 Boliye ji');

console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
process.exit(failures ? 1 : 0);
