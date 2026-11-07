#!/usr/bin/env node
'use strict';
// SEVERAL PARTS FIT: STOCK AND MRP, ALWAYS (founder, 5 Nov; live, "cartrend horn": CTHNKAM889WP with 637,
// CTHORNWINDTONE with none, shown as two bare numbers). Made-up rates; nothing is sent. No database, WhatsApp,
// portal or model.
//
//   npm run test:option-card
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-option-card-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_URL', 'WHAPI_TOKEN', 'SENSIBOT_API_KEY']) process.env[k] = '';
process.env.CONVERSATION_LIVE = 'optioncard';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const card = require('../src/core/optionCard');
const partOptions = require('../src/core/partOptions');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}
const t = (en, hi) => hi || en;
const ROWS = {
  CTHNKAM889WP: { partNo: 'CTHNKAM889WP', item: 'CTHNKAM889WP', partName: 'Horn | Windtone | All Cars | All Variants', mrp: 1050, source: 'portal', available: 1, qty: 1, status: 'in_stock' },
  CTHORNWINDTONE: { partNo: 'CTHORNWINDTONE', item: 'CTHORNWINDTONE', partName: 'Horn | Universal | Windtone | Waterproof | #CTHNKAM889WP| CARTRENDS | NEW #CTHORNWINDTONE', mrp: 1050, source: 'unavailable', available: 0, qty: 1 },
};
const COUNT = { CTHNKAM889WP: 637, CTHORNWINDTONE: 0 };
const deps = (over = {}) => ({
  t,
  availability: { resolve: async (ls) => ls.map((l) => ({ ...ROWS[l.item] })) },
  portal: { searchByName: async (no) => ({ top: [{ partNo: no, available: COUNT[no], dealers: [] }] }) },
  ...over,
});
const fakeBot = () => {
  const b = { sent: [], transport: { sendToChat: async (c, x) => (b.sent.push(x), 'id1') } };
  return b;
};
// The dead number first, as the search gave them.
const PARTS = [{ partNo: 'CTHORNWINDTONE' }, { partNo: 'CTHNKAM889WP' }];

async function main() {
  console.log('[1] The horn, for our agent');
  {
    const b = fakeBot();
    const r = await card.send({ bot: b, chatId: 'sim-1', parts: PARTS, staff: true, asked: 'cartrend horn', deps: deps() });
    const text = b.sent[0] || '';
    console.log(text.split('\n').map((l) => '      | ' + l).join('\n'));
    check('sent by the bot, once', b.sent.length === 1 && Boolean(r));
    check('in stock comes first, whatever order the search gave', r.parts[0].partNo === 'CTHNKAM889WP' && r.parts[0].sno === 1 && text.indexOf('CTHNKAM889WP') < text.indexOf('*CTHORNWINDTONE*'), r.parts);
    check('the true count', /637 available/.test(text), text);
    check('MRP on both', (text.match(/MRP: ₹1,050/g) || []).length === 2, text);
    check('the empty one says so', /Not available|Stock mein nahi/.test(text), text);
    check('names on both, never a bare number', !/Name: —/.test(text), text);
    check('both shown: duplicates are not merged', /CTHORNWINDTONE/.test(text));
    check('it asks which', /Kaunsa chahiye\? Serial number bhejiye/.test(text));
    check('serial 1 is the one in stock', partOptions.pick('sim-1', 1) === 'CTHNKAM889WP');
  }

  console.log('\n[2] A customer');
  {
    const b = fakeBot();
    const lines = { resolve: async (ls) => ls.map((l) => ({ ...ROWS[l.item], ...(l.item === 'CTHNKAM889WP' ? { pricedForCustomer: true, rate: 500, discountPercent: 52 } : {}) })) };
    let asked = 0;
    const portal = { searchByName: async () => (asked++, { top: [] }) };
    const r = await card.send({ bot: b, chatId: 'sim-2', parts: PARTS, staff: false, customer: { buyerId: 9, name: 'Test Motors' }, deps: deps({ availability: lines, portal }) });
    const text = b.sent[0] || '';
    check('MRP and their own rate', /MRP: ₹1,050/.test(text) && /₹500/.test(text), text);
    check('the count is not shown, only whether it is there', !/637/.test(text) && r.parts[0].inStock, text);
    check('no count asked for', asked === 0);
  }

  console.log('\n[3] When it should not act');
  {
    const b = fakeBot();
    const failing = { availability: { resolve: async () => { throw new Error('down'); } } };
    check('the portal down: nothing sent, the model goes on', (await card.send({ bot: b, chatId: 'sim-3', parts: PARTS, deps: deps(failing) })) === null && !b.sent.length);
    const partly = { availability: { resolve: async (ls) => ls.map((l, i) => ({ ...ROWS[l.item], source: i ? 'unknown' : 'portal' })) } };
    check('one line unanswered: never "no stock" for it, nothing sent', (await card.send({ bot: b, chatId: 'sim-3', parts: PARTS, deps: deps(partly) })) === null && !b.sent.length);
    // 7 Nov (founder): one close part gets the card too, with "Yehi chahiye?" (scripts/test-one-option.js).
    const one = await card.send({ bot: b, chatId: 'sim-3', parts: [PARTS[0]], deps: deps() });
    check('one part only: its card, asking if it is the one', one && one.parts.length === 1 && /Yehi chahiye/.test(b.sent[b.sent.length - 1]), b.sent[b.sent.length - 1]);
    const dup = await card.send({ bot: b, chatId: 'sim-3', parts: [{ partNo: 'CTHNKAM889WP' }, { partNo: 'CTHNKAM889WP' }], deps: deps() });
    check('the same number twice: one card, not a list of two', dup && dup.parts.length === 1, dup);
    const blocked = { transport: { sendToChat: async () => null } };
    check('a send that did not go (a takeover): the model is not told it went', (await card.send({ bot: blocked, chatId: 'sim-3', parts: PARTS, deps: deps() })) === null);
    process.env.CONVERSATION_LIVE = '';
    b.sent.length = 0;
    check('switched off: nothing', (await card.send({ bot: b, chatId: 'sim-3', parts: PARTS, deps: deps() })) === null && !b.sent.length);
    process.env.CONVERSATION_LIVE = 'optioncard';
  }

  console.log('\n[4] A long list');
  {
    const many = Array.from({ length: 7 }, (_, i) => `CT00${i}`);
    const availability = { resolve: async (ls) => ls.map((l, i) => ({ partNo: l.item, item: l.item, partName: 'Coolant ' + i, mrp: 100 + i, source: i % 2 ? 'portal' : 'unavailable', available: i % 2 ? 1 : 0, qty: 1 })) };
    const b = fakeBot();
    const r = await card.send({ bot: b, chatId: 'sim-4', parts: many, staff: false, deps: deps({ availability }) });
    const text = b.sent[0] || '';
    check('every part, a line each, stock and MRP on each', many.every((p) => text.includes(p)) && (text.match(/MRP ₹/g) || []).length === 7, text);
    check('numbered straight through, in stock first', /\n1\. \*CT001\*/.test(text) && /\n4\. \*CT000\*/.test(text) && r.parts[3].partNo === 'CT000', text);
  }

  console.log('\n[5] Through find_part');
  {
    const hunt = require('../src/core/partHunt');
    const real = hunt.hunt;
    hunt.hunt = async () => ({ status: 'found', candidates: [{ partNo: 'CTHORNWINDTONE', name: 'x', how: 'taught by our team' }, { partNo: 'CTHNKAM889WP', name: 'y', how: 'taught by our team' }], rounds: [], webCandidates: [] });
    const availability = require('../src/core/availability');
    const rr = availability.resolve;
    availability.resolve = async (ls) => ls.map((l) => ({ ...ROWS[l.item] }));
    const tool = require('../src/agent').TOOLS.find((x) => x.name === 'find_part');
    const b = fakeBot();
    const res = JSON.parse(await tool.invoke({ description: 'cartrend horn', carUnknown: true }, { configurable: { chatId: 'sim-5', phone: '919000092001', bot: b } }));
    check('the bot sent it, and the model is told not to', res.optionsAlreadySent === true && /no reply/.test(res.nextStep) && b.sent.length === 1, res);
    process.env.CONVERSATION_LIVE = '';
    const off = JSON.parse(await tool.invoke({ description: 'cartrend horn', carUnknown: true }, { configurable: { chatId: 'sim-6', phone: '919000092001', bot: b } }));
    check('switched off: as before', off.result === 'options' && !off.optionsAlreadySent && b.sent.length === 1, off);
    process.env.CONVERSATION_LIVE = 'optioncard';
    hunt.hunt = real;
    availability.resolve = rr;
  }

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
