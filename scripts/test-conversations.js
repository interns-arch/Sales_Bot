'use strict';
// LIVE MULTI-TURN CONVERSATIONS (QA review, 8 Oct) — the real model, the
// whole bot (routing, deterministic gates, agent, guards, rewrites, bubbles),
// against the MOCK dealer portal. Spends Gemini credit: ~25 customer turns.
//
//   node scripts/test-conversations.js            all conversations
//   node scripts/test-conversations.js 3          only conversation 3
//
// Everything live except Gemini is switched off: no portal, no Cloud API, no
// database, no Odoo — and a throwaway data folder, so nothing real is touched.
require('dotenv').config();
for (const k of [
  'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_TOKEN', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'DEALER_PORTAL_ADMIN_USERNAME',
  'DEALER_PORTAL_ADMIN_PASSWORD', 'DATABASE_URL', 'ODOO_URL', 'ODOO_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'WEBHOOK_RELAY_URL',
  'VAHAN_API_KEY', 'GST_API_KEY', 'SHOPIFY_STORE', 'SHOPIFY_ADMIN_TOKEN', 'CUSTOMER_BOT_NUMBER',
])
  process.env[k] = '';
process.env.CUSTOMER_TRANSPORT = 'linked';
process.env.ENABLE_EXTRA_BOTS = 'false';
process.env.ORDER_CONFIRM_ENABLED = 'true'; // mock portal only
process.env.OCR_FALLBACK = 'false';
process.env.BUBBLE_PACE = '0';
process.env.CUSTOMER_DMS = 'all';

const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('../src/config');
if (!config.gemini || !config.gemini.apiKey) {
  console.log('GEMINI_API_KEY is not set — nothing to run.');
  process.exit(0);
}
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoflow-convo-'));
config.sharedDir = path.join(config.dataDir, 'shared');
config.kb.databaseUrl = '';
config.agent.holdingAfterMs = 0; // no "ek minute" lines in the transcript
const portal = require('../src/integrations/dealerPortal');
portal.setMockStock([
  { part_no: '16510M65L10', name: 'Oil Filter | Swift / Dzire / Baleno | Petrol', quantity: 40, price: 210, mrp: 280, vendor: 'Maruti' },
  { part_no: '13780M68P01', name: 'Air Filter | Baleno / Swift / Dzire (1.2 K12) | Petrol', quantity: 0, price: 300, mrp: 390, vendor: 'Maruti' },
  { part_no: '55810M68P00', name: 'Brake Pad Front | Swift / Dzire / Baleno', quantity: 12, price: 1500, mrp: 1950, vendor: 'Maruti' },
  { part_no: '17700M68P00', name: 'Radiator | Baleno / Swift 3rd Gen / Dzire / Ignis | Petrol', quantity: 3, price: 5200, mrp: 6800, vendor: 'Maruti' },
  { part_no: '41800M79G00', name: 'Shocker | Rear | Maruti Alto (old) | All Variants', quantity: 8, price: 900, mrp: 1200, vendor: 'Maruti' },
  { part_no: '22400M66R00', name: 'Clutch Plate | Ignis / Swift 3rd Gen / Baleno / WagonR | Petrol', quantity: 6, price: 2100, mrp: 2750, vendor: 'Maruti' },
]);
// The mock portal has no name search; this one finds rows whose name holds a
// part word given (the live portal matches phrases and the bot filters — close
// enough to test the conversation, not the search).
portal.searchByName = async (q, limit = 60) => {
  const rows = [
    ['16510M65L10', 'Oil Filter | Swift / Dzire / Baleno | Petrol'],
    ['13780M68P01', 'Air Filter | Baleno / Swift / Dzire (1.2 K12) | Petrol'],
    ['55810M68P00', 'Brake Pad Front | Swift / Dzire / Baleno'],
    ['17700M68P00', 'Radiator | Baleno / Swift 3rd Gen / Dzire / Ignis | Petrol'],
    ['41800M79G00', 'Shocker | Rear | Maruti Alto (old) | All Variants'],
  ];
  const words = String(q || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !/^(ka|ki|ke|hai|chahiye|piece|pcs|set|swift|alto|dzire|baleno|front|rear|purani)$/.test(w));
  const top = rows.filter(([, n]) => words.length && words.every((w) => n.toLowerCase().includes(w))).map(([partNo, name]) => ({ partNo, name }));
  return { total: top.length, top: top.slice(0, limit) };
};
const CustomerBot = require('../src/bots/customerBot');
const bot = new CustomerBot();

// Each conversation: who, and what they say, turn by turn. `expect` is a
// light check on the bot's reply to that turn (the transcript is the real
// result — read it).
const MONEY = /₹\s?[\d,]+|Rs\.?\s?[\d,]+/;
const CONVOS = [
  {
    name: 'part number, price, quantity, then an order',
    from: '919800010001',
    turns: [
      { say: '16510M65L10 ka rate kya hai', expect: (r) => /16510M65L10/i.test(r) && MONEY.test(r), why: 'no price for a part number' },
      { say: '10 piece chahiye', expect: (r) => /10/.test(r), why: 'did not take the quantity' },
      { say: 'haan order laga do', expect: (r) => /order|SO-|lag/i.test(r), why: 'no order outcome' },
    ],
  },
  {
    name: 'a follow-up that names nothing ("iska", "aur 2")',
    from: '919800010002',
    turns: [
      { say: 'swift ka front brake pad', expect: (r) => /55810M68P00|brake/i.test(r), why: 'did not find the Swift pad' },
      { say: 'iska rate?', expect: (r) => MONEY.test(r), why: 'lost what "iska" meant' },
      { say: '2 set cart mein daal do', expect: (r) => /2/.test(r) && /cart|add|daal/i.test(r), why: 'did not add 2 to the cart' },
      { say: 'nahi 3 kar do', expect: (r) => /3/.test(r), why: 'did not change to 3' },
    ],
  },
  {
    name: 'English customer, out-of-stock part — answered in Hinglish (always Hinglish, 8 Oct)',
    from: '919800010003',
    turns: [
      { say: 'Do you have 13780M68P01 air filter?', expect: (r) => /\b(hai|hain|nahi|chahiye|aayega|jayega|ji)\b/i.test(r), why: 'answered in English, not Hinglish' },
      { say: 'When will it come?', expect: (r) => /din|day|eta|hafte/i.test(r) && /\b(ji|mein|jayega|aayega|hai)\b/i.test(r), why: 'no ETA, or not in Hinglish' },
    ],
  },
  {
    name: 'model code: "68p ka radiator"',
    from: '919800010004',
    turns: [{ say: '68p ka radiator hai?', expect: (r) => /17700M68P00|radiator/i.test(r) && !/kaun ?si gaadi|which car|registration/i.test(r), why: 'asked which car, or did not find it' }],
  },
  {
    name: 'credit days asked (deterministic answer)',
    from: '919800010005',
    turns: [{ say: 'credit days 30 kar do please', expect: (r) => /1/.test(r) && /change nahi|cannot be changed/i.test(r), why: 'credit-days rule not applied' }],
  },
  {
    name: 'a burst of three messages (as the relay now joins them)',
    from: '919800010006',
    turns: [{ say: 'rear shocker\nalto purani\n2 piece', expect: (r) => /41800M79G00|shocker/i.test(r), why: 'the burst was not understood as one question' }],
  },
  {
    name: 'small talk, then a policy question',
    from: '919800010007',
    turns: [
      { say: 'kaise ho bhai', expect: (r) => r.length > 0 && r.length < 300, why: 'no short friendly answer' },
      { say: 'tum bot ho kya?', expect: (r) => /assistant|digital|bot/i.test(r), why: 'not honest about being an assistant' },
      { say: 'return policy kya hai?', expect: (r) => !/\b\d+\s*(din|days)\b/i.test(r), why: 'invented a return window' },
    ],
  },
  {
    name: 'a part by its trade name and model code — web first, then the portal (8 Oct)',
    from: '919800010010',
    turns: [{ say: 'Disc plate 66r original', expect: (r) => /22400M66R/i.test(r) && !/TOYOTA|POLO|VENTO/i.test(r), why: 'did not find the M66R clutch plate, or showed other makes' }],
  },
  {
    name: 'a part we cannot find, then the customer keeps writing (one question to the specialist, not three)',
    from: '919800010009',
    turns: [
      { say: 'wagon r ka horn relay chahiye', expect: (r) => r.length > 0, why: 'no answer' },
      { say: 'kitna time lagega?', expect: (r) => r.length > 0, why: 'no answer' },
      { say: 'jaldi batao please', expect: (r) => r.length > 0, why: 'no answer' },
    ],
  },
  {
    name: 'a hi starts fresh, but the bot is still polite and remembers nothing wrong',
    from: '919800010008',
    turns: [
      { say: '16510M65L10 5 piece', expect: (r) => /16510M65L10/i.test(r), why: 'did not answer the part' },
      { say: 'hi', expect: (r) => r.length > 0, why: 'no greeting back' },
      { say: 'mera cart dikhao', expect: (r) => r.length > 0, why: 'no cart answer' },
    ],
  },
];

const only = Number(process.argv[2]) || null;
(async () => {
  await bot.start();
  let pass = 0;
  let fail = 0;
  const t0 = Date.now();
  for (const [i, c] of CONVOS.entries()) {
    if (only && only !== i + 1) continue;
    console.log(`\n=== ${i + 1}. ${c.name}  (+${c.from}) ===`);
    for (const turn of c.turns) {
      bot.transport.outbox.length = 0;
      const t = Date.now();
      await bot.transport.injectIncoming({ id: 'wamid.test-' + Math.random(), from: c.from, chatId: c.from + '@cloud', isGroup: false, body: turn.say, mediaType: 'text' });
      const replies = bot.transport.outbox.filter((o) => String(o.to).includes(c.from)).map((o) => o.text || '');
      const r = replies.join('\n---\n');
      const ok = turn.expect(r);
      ok ? pass++ : fail++;
      console.log(`  > ${turn.say.replace(/\n/g, ' / ')}`);
      for (const line of (replies.length ? replies : ['(no reply)'])) console.log('  < ' + line.replace(/\n/g, '\n    '));
      for (const o of bot.transport.outbox.filter((x) => !String(x.to).includes(c.from))) console.log(`    (to staff +${o.to}: ${String(o.text || '').replace(/\n/g, ' | ').slice(0, 140)})`);
      console.log(`    [${ok ? 'PASS' : 'FAIL: ' + turn.why}] ${((Date.now() - t) / 1000).toFixed(1)}s${replies.length > 1 ? ', ' + replies.length + ' messages' : ''}`);
    }
  }
  const m = require('../src/core/metrics').summary(1);
  console.log(`\n${pass} passed, ${fail} failed, ${((Date.now() - t0) / 1000).toFixed(0)}s. Agent turns: ${m.agentTurns.n}, outcomes ${JSON.stringify(m.agentTurns.outcomes)}, avg tools ${m.agentTurns.avgTools}`);
  process.exit(0);
})();
