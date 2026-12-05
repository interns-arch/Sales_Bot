#!/usr/bin/env node
'use strict';
// A CUSTOMER GROUP'S MORNING (founder, 7 Nov): at nine, the group's own greeting, the parts asked in the last 7 days
// that were not in stock then and are now, and the last ask on yesterday's cart. Made-up groups and stock; nothing
// is sent. No database, WhatsApp, portal or model.
//
//   npm run test:morning
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-morning-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
const NOW = Date.parse('2026-11-08T03:30:00Z'); // 9:00 in India, 8 Nov
const H = 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();
const G1 = 'wag-120363000000000901@whapi'; // greets "Jai Mata Di"
const G2 = 'wag-120363000000000902@whapi'; // no greeting seen
const DIRECT = '919000090003@cloud';
const inquiries = [
  { id: 'INQ-1', partNo: 'X100', item: 'X100', qty: 2, available: 0, outcome: 'na', chatId: G1, customer: '919000090001', at: iso(NOW - 2 * 24 * H) },
  { id: 'INQ-2', partNo: 'X200', item: 'X200', qty: 4, available: 1, outcome: 'partial', chatId: G1, customer: '919000090001', at: iso(NOW - 3 * 24 * H) },
  { id: 'INQ-3', partNo: 'X300', item: 'X300', qty: 1, available: 0, outcome: 'na', chatId: G1, customer: '919000090001', at: iso(NOW - 25 * 24 * H) }, // older than 20 days (founder, 4 Dec: 15–20 days)
  { id: 'INQ-4', partNo: 'X400', item: 'X400', qty: 1, available: 0, outcome: 'na', chatId: G1, customer: '919000090001', at: iso(NOW - 24 * H) }, // still not in
  { id: 'INQ-5', partNo: 'X500', item: 'X500', qty: 1, available: 0, outcome: 'na', chatId: DIRECT, customer: '919000090003', at: iso(NOW - 24 * H) },
];
const orders = [
  { id: 'ORD-9001', chatId: G2, status: 'draft', createdAt: iso(NOW - 20 * H), lines: [{ partNo: 'Y100', item: 'Y100', partName: 'BRAKE PAD', qty: 2, available: 5, source: 'portal', mrp: 1200 }] },
  { id: 'ORD-9002', chatId: G1, status: 'draft', createdAt: iso(NOW - 2 * H), lines: [{ partNo: 'Y200', item: 'Y200', qty: 1, available: 5, source: 'portal', mrp: 100 }] },
];
fs.writeFileSync(path.join(SCRATCH, 'state.json'), JSON.stringify({ inquiries, orders }));
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_URL', 'WHAPI_TOKEN', 'SENSIBOT_API_KEY']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const morning = require('../src/core/morningFollowup');
const nudge = require('../src/core/cartNudge');
// The reminder checks MRP and stock again first (test-nudge-fresh); here the portal says nothing, so the figures saved in the cart go.
require('../src/core/availability').resolve = async (lines) => lines.map(() => null);
require('../src/core/repeatOrder').dropRepeats = async () => null;

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}
const show = (s) => console.log(String(s).split('\n').map((l) => '      | ' + l).join('\n'));

const ROWS = {
  [G1]: [
    { dir: 'in', phone: '919000090001', sender: 'Mahesh', text: 'Jai mata di 🙏' },
    { dir: 'in', phone: '919000090001', sender: 'Mahesh', text: 'X100 2 pcs' },
    { dir: 'out', text: 'Namaste ji 🙏' },
    { dir: 'in', phone: '919000099999', sender: 'CarTrends Ronak', text: 'Good morning' },
  ],
  [G2]: [{ dir: 'in', phone: '919000090002', sender: 'Rakesh', text: 'Y100 2' }],
};

async function main() {
  console.log('[1] The greeting they use');
  check('"Jai mata di" → "Jai Mata Di 🙏" (our own person\'s "Good morning" not counted)', morning.greetingOf(G1, ROWS[G1]) === 'Jai Mata Di 🙏', morning.greetingOf(G1, ROWS[G1]));
  check('"hii" at nine → "Good morning ji 🙏"', morning.greetingOf('g', [{ dir: 'in', phone: '919000090007', text: 'hii sir' }]) === 'Good morning ji 🙏');
  check('"Ram Ram" → "Ram Ram ji 🙏"', morning.greetingOf('g', [{ dir: 'in', phone: '919000090007', text: 'ram ram bhai' }]) === 'Ram Ram ji 🙏');
  check('none seen → "Good morning ji 🙏"', morning.greetingOf(G2, ROWS[G2]) === 'Good morning ji 🙏');

  console.log('\n[2] Yesterday\'s cart: followed through its day, then the morning');
  nudge.arm(G2, 'ORD-9001', 'cart', NOW - 20 * H); // 13:00 yesterday
  nudge.arm(G1, 'ORD-9002', 'cart', NOW - 2 * H); // 07:00 today: today's, not the morning's
  const bot = { sent: [], transport: { sendToChat: async (c, x) => (bot.sent.push({ c, x }), 'id') } };
  const sentBefore = await nudge.tick(bot, NOW + 2 * 60 * 1000);
  check("the nudges leave yesterday's cart for the morning", !bot.sent.some((s) => s.c === G2), bot.sent);

  console.log('\n[3] Nine o\'clock');
  bot.sent.length = 0;
  const stock = { X100: 6, X200: 3, X300: 9, X400: 0, X500: 4 };
  const asked = [];
  const resolve = async (ls) => ls.map((l) => (asked.push(l.item), { item: l.item, partNo: l.item, available: stock[l.item] || 0, source: 'portal' }));
  const r = await morning.run(bot, { now: NOW, resolve, rows: (c) => ROWS[c] || [] });
  const g1 = bot.sent.filter((s) => s.c === G1).map((s) => s.x);
  const g2 = bot.sent.filter((s) => s.c === G2).map((s) => s.x);
  g1.forEach(show);
  g2.forEach(show);
  check('group 1: ONE message, opening with their greeting', g1.length === 1 && /^Jai Mata Di 🙏/.test(g1[0]), g1);
  check('...the parts not in stock then, in now: X100 and X200', /X100/.test(g1[0]) && /X200/.test(g1[0]), g1[0]);
  check('...not one asked 25 days ago, nor one still not in', !/X300/.test(g1[0]) && !/X400/.test(g1[0]), g1[0]);
  check('...and not today\'s cart', !/Y200/.test(g1.join('\n')));
  check('group 2: greeting, then "Kal aapne is part ka enquiry kiya tha", the part, and the ask', g2.length === 1 && /^Good morning ji 🙏\n\nKal aapne is part ka enquiry kiya tha:\n• \*Y100\* × 2/.test(g2[0]) && /Ek baar bata dijiye, kya ye chahiye\? \(haan \/ nahi\)$/.test(g2[0]), g2);
  check('a direct chat is not told at nine (its 11:00 run still does)', !bot.sent.some((s) => s.c === DIRECT) && !asked.includes('X500'), asked);
  check('the last ask: no more nudges for that cart', !nudge.get(G2) && require('../src/store').orders().find((o) => o.id === 'ORD-9001').status === 'draft');
  check('today\'s cart still nudged as before', Boolean(nudge.get(G1)));

  console.log('\n[4] The next morning');
  bot.sent.length = 0;
  await morning.run(bot, { now: NOW + 24 * H, resolve, rows: (c) => ROWS[c] || [] });
  check('nothing told twice', !bot.sent.some((s) => /X100|X200|Y100/.test(s.x)), bot.sent);

  console.log('\n[5] The 11:00 run leaves groups to the morning');
  const restock = require('../src/core/restockWatch');
  const dry = await restock.run(bot, { now: NOW + 2 * H, resolve, dryRun: true, only: (q) => !restock.isGroup(q.chatId) });
  check('only the direct chat', dry.told.length === 1 && dry.told[0].chatId === DIRECT, dry.told);

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
