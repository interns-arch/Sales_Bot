#!/usr/bin/env node
'use strict';
// THE 4-HOUR "LIST SO FAR" (founder, 5 Nov; live, Roshan: "why bot give random file and text"): quiet once the agent
// has moved on, never "Prateek Sir is confirming" when only the agent was asked, and a car maker alone on a line is a
// heading. Made-up names and numbers; nothing is sent. No database, WhatsApp, portal or model.
//
//   npm run test:list-so-far
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-list-so-far-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_URL', 'WHAPI_TOKEN', 'SENSIBOT_API_KEY']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const store = require('../src/store');
const listJob = require('../src/core/listJob');
const agentPick = require('../src/core/agentPick');
const { parseList } = require('../src/core/listParse');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}

const CHAT = '919000095001@cloud';
const HOURS = 60 * 60 * 1000;
const HIM = { buyerId: 220, name: 'Test Himalaya' };
const GAM = { buyerId: 167, name: 'Test Gams' };
const sent = [];
const bot = {
  key: 'customer',
  transport: {
    sendText: async (c, x) => (sent.push({ c, x }), 'id'),
    sendToChat: async (c, x) => (sent.push({ c, x }), 'id'),
    sendDocument: async (c, b, file) => (sent.push({ c, file }), 'id'),
  },
};
agentPick.isAgentChat = () => true;

const line = (n) => ({ partNo: n, item: n, qty: 1, available: 1, source: 'portal', partName: 'Part ' + n, mrp: 100 });
const order = (id, customer, status, lines, at = new Date().toISOString()) => ({ id, chatId: CHAT, customer, status, lines, createdAt: at, quotedAt: at });
function setUp(orders, { asked = true, lines = 31 } = {}) {
  sent.length = 0;
  store.orders().length = 0;
  store.orders().push(...orders);
  listJob._jobs.set(CHAT, {
    chatId: CHAT,
    phone: '919000095001',
    customer: HIM,
    list: Array.from({ length: lines }, (_, i) => ({ text: 'P' + i, qty: 1 })),
    received: lines,
    step: 'waiting',
    withPrateek: ['Cartrend horn'],
    startedAt: Date.now() - 5 * HOURS,
    waitingSince: Date.now() - 5 * HOURS,
  });
  if (asked) agentPick._picks.set(CHAT, { id: 'AP-1', items: [{ item: 'Cartrend horn', qty: 1 }], source: 'list' });
  else agentPick._picks.delete(CHAT);
}
const text = () => sent.filter((s) => s.x).map((s) => s.x).join('\n');
const oneHourAgo = () => new Date(Date.now() - HOURS).toISOString();

async function main() {
  console.log('[1] The agent has moved on');
  {
    setUp([order('ORD-1', HIM, 'parked', [line('A1')], oneHourAgo()), order('ORD-2', GAM, 'draft', [line('B1')])]);
    check('another customer in hand: nothing sent', (await listJob.overdue(bot)) === 0 && !sent.length, sent);
    check('...the list stays open', listJob._jobs.get(CHAT) && listJob._jobs.get(CHAT).step === 'waiting');
    check('...and it does not come later', (await listJob.overdue(bot)) === 0 && !sent.length);
    setUp([order('ORD-1', HIM, 'parked', [line('A1')], oneHourAgo()), order('ORD-3', GAM, 'awaitingPayment', [line('B1')])]);
    check('the cart parked, the other waiting for a payment (Roshan, 17:18): nothing sent', (await listJob.overdue(bot)) === 0 && !sent.length, sent);
    setUp([order('ORD-4', HIM, 'confirmed', [line('A1')], oneHourAgo())]);
    check('the order already placed: nothing sent', (await listJob.overdue(bot)) === 0 && !sent.length, sent);
  }

  console.log('\n[2] Still on this customer');
  {
    setUp([order('ORD-5', HIM, 'draft', [line('A1')])]);
    // 30 Nov (founder): the list goes as two cards — Order punch (in stock now) and Advance order (the rest).
    check('it goes, with the real cart', (await listJob.overdue(bot)) === 1 && /Order punch/.test(text()) && /\*A1\* × 1/.test(text()), text());
    check('no Excel file', !sent.some((s) => s.file), sent);
    check('only the agent was asked: Prateek Sir is not named', !/Prateek/.test(text()) && /Aapka jawab baaki hai/.test(text()), text());
    setUp([order('ORD-6', HIM, 'draft', [line('A1')])], { asked: false });
    check('the agent said "pata nahi", so he was asked: named as before', (await listJob.overdue(bot)) === 1 && /Prateek Sir is confirming/.test(text()), text());
    setUp([]);
    check('nothing found yet, no cart anywhere: it still goes, so nobody waits blind', (await listJob.overdue(bot)) === 1 && /koi part abhi apni branch mein stock mein nahi/.test(text()), text());
    const hit = listJob._jobs.get(CHAT);
    hit.lateSent = null;
    hit.waitingSince = Date.now() - HOURS;
    sent.length = 0;
    check('not yet 4 hours: nothing', (await listJob.overdue(bot)) === 0 && !sent.length);
  }

  console.log('\n[3] A heading in the list');
  {
    const p = parseList('Maruti - \n11193M74L00 - 1 pc\n17540M52TA1 - 1 pc\n45202M65M01 - 1 pc');
    check('"Maruti -" over part numbers is no part', p.items.length === 3 && !p.items.some((x) => /maruti/i.test(x.text)), p.items);
    check('...and is not counted as a line', p.received === 3, p.received);
    check('"Maruti Suzuki:" too', parseList('Maruti Suzuki:\n11193M74L00 - 1 pc\n17540M52TA1 - 1 pc').items.length === 2);
    const two = parseList('11193M74L00 - 1 pc\nHyundai\n58101C9A70 - 2 pc');
    check('a heading half way down', two.items.length === 2 && !two.items.some((x) => /hyundai/i.test(x.text)), two.items);
    check('a part with the maker in it stays', parseList('Maruti air filter 2 pcs\n11193M74L00 - 1 pc\n17540M52TA1 - 1 pc').items.some((x) => /air filter/i.test(x.text)));
    check('a name with no quantity stays', parseList('Cartrend horn\n11193M74L00 - 1 pc\n17540M52TA1 - 1 pc').items.some((x) => /horn/i.test(x.text)));
    check('the last line has nothing under it: it stays', parseList('11193M74L00 - 1 pc\n17540M52TA1 - 1 pc\nMaruti').items.length === 3);
    const sized = parseList('Tata\n14 number 2 pcs\n16 number 2 pcs');
    check('a heading with sizes under it works as before', sized.items.length === 2 && sized.items.every((x) => /tata/i.test(x.text)), sized.items);
  }

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
