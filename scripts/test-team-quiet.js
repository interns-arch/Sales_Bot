#!/usr/bin/env node
'use strict';
// THE BOT STAYS QUIET WHILE OUR TEAM HANDLES A GROUP (founder, 11 Nov: "in group of car shoppe if sales team is talking
// then why bot also replying?"). Live, CARTRENDS🤝CAR SHOPPE, 11 Nov: cart reminders at 11:44, 12:00 and 12:25 while
// Ronak was on it; his photo "@… Sir please check bill kar de avl item ka" and his "… advance order punch krna hai en
// parts ka @…" both answered by the bot. Made-up numbers; nothing is sent. No database, WhatsApp, portal or model.
//
//   npm run test:team-quiet
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-team-quiet-' + process.pid);
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
Object.assign(process.env, { DATA_DIR: SCRATCH, SHARED_DIR: SCRATCH, DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WA_CLOUD_TOKEN: '', WA_PHONE_NUMBER_ID: '', WHAPI_SELF_IDS: '', CUSTOMER_TRANSPORT: 'linked' });
// The 4 Nov reminder schedule (5 min, 30 min, 3 h, 12 h, 7 days); the 7 Dec default is tested in test-cart-nudge.
process.env.CART_NUDGE_STEPS_MIN = '5,30,180,720';
process.env.CART_NUDGE_MAX_DAYS = '7';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const store = require('../src/store');
const gc = require('../src/core/groupCustomer');
const team = require('../src/core/teamActive');
const nudge = require('../src/core/cartNudge');

let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  if (ok) pass++;
  else fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 300) : ''}`);
};

(async () => {
  console.log('\n[1] A tag is for the one tagged');
  check('Ronak\'s photo caption to a colleague', gc.tagsSomeoneElse('@58196907561060 Sir please check bill kar de avl item ka'));
  check('his punch request to a colleague', gc.tagsSomeoneElse('* 17670M797D0 × 2\n* 33400M68P21 × 2\n\nSir advance order punch krna hai en parts ka @58196907561060'));
  check('no tag: the usual check', !gc.tagsSomeoneElse('17670M797D0 2 pcs punch karo'));
  check('the bot\'s own number tagged: for the bot', !gc.tagsSomeoneElse('35300M76T23 AVAILABILITY PLEASE @919217030421') && gc.addressedToBot('AVAILABILITY PLEASE @919217030421'));
  check('"bot" said with a tag: for the bot', !gc.tagsSomeoneElse('@58196907561060 bot ye parts check karo'));
  check('forBot: a tagged punch request is not for the bot (no model asked)', (await gc.forBot('Sir advance order punch krna hai en parts ka @58196907561060', 'Order punch kar dun? (haan / nahi)', '')) === false);

  console.log('\n[2] Cart reminders wait while our team talks');
  {
    const G = 'wag-120363000000000966@whapi';
    const MIN = 60000;
    const DAY = Date.parse('2026-11-04T04:30:00Z'); // 10:00 in India
    const sends = [];
    const bot = { transport: { sendToChat: async (to, text) => (sends.push(text), 'id') }, recordOutgoing: () => {} };
    store.orders().push({ id: 'ORD-T1', chatId: G, status: 'draft', lines: [{ partNo: 'A1', item: 'A1', qty: 1, available: 5, rate: 100, mrp: 120, source: 'portal' }], createdAt: new Date(DAY).toISOString(), portalCustomer: { name: 'Sample', buyerId: 1 } });
    nudge.arm(G, 'ORD-T1', 'cart', DAY);
    team.note(G, DAY + 2 * MIN);
    check('our person wrote 4 minutes ago: no reminder at 6 minutes', (await nudge.tick(bot, DAY + 6 * MIN)) === 0 && sends.length === 0, sends);
    check('...nor 40 minutes after they wrote', (await nudge.tick(bot, DAY + 42 * MIN)) === 0 && sends.length === 0, sends);
    check('an hour after they last wrote: the reminder goes', (await nudge.tick(bot, DAY + 63 * MIN)) === 1 && sends.length === 1, sends);
    check('kept with the bot\'s state', Number(team._slot.get(G)) === DAY + 2 * MIN);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.log('CRASH', e);
  process.exit(1);
});
