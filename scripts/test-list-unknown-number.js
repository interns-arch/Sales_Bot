#!/usr/bin/env node
'use strict';
// A LIST'S PART NUMBER THAT IS NOT ON THE PORTAL, SHOWN AS FOR ONE PART (founder, 7 Nov; live, Ronak, Kalra Motors:
// 22400M76KC1, 54420M76M00 and 72321M81P00 got a card each, then "Ye 3 parts confirm kar dijiye", and 54420M76M00, a
// brake cable number, was offered a bonnet hinge). Made-up stock; nothing is sent. No database, WhatsApp, portal or model.
//
//   npm run test:list-unknown
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = path.join(os.tmpdir(), 'autoflow-list-unknown-' + process.pid);
fs.mkdirSync(scratch, { recursive: true });
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
Object.assign(process.env, { DATA_DIR: scratch, SHARED_DIR: scratch, DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WA_CLOUD_TOKEN: '', WHAPI_TOKEN: '' });
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) pass++;
  else fail++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'} ${name}${!cond && detail !== undefined ? '  -> ' + JSON.stringify(detail).slice(0, 600) : ''}`);
};

const AGENT = '919000000415';
const CHAT = AGENT + '@cloud';
const so = require('../src/core/salesOrder');
so.isSalesPerson = (p) => String(p).replace(/@.*$/, '') === AGENT;
so.activeCustomer = () => ({ buyerId: 77, name: 'Kalra Motors' });
const store = require('../src/store');
const orders = require('../src/core/orders');
const draft = { id: 'ORD-LU', chatId: CHAT, status: 'draft', lines: [] };
store.load().orders.push(draft);
orders.findDraft = () => draft;
const UNKNOWN = new Set(['22400M76KC1', '54420M76M00', '72321M81P00']);
require('../src/agent/tools/orders').addToOrder = {
  invoke: async ({ items }) => {
    for (const i of items) draft.lines.push({ partNo: i.partNumber, item: i.partNumber, qty: i.qty, available: 5, source: UNKNOWN.has(i.partNumber) ? 'unidentified' : 'portal' });
    return JSON.stringify({ cart: draft.lines });
  },
};
require('../src/integrations/dealerPortal').searchByName = async () => ({ top: [] });
require('../src/core/knowledge').lookupAlias = () => null;
// The portal's near numbers, as the live hunt found them.
const NEAR = {
  '22400M76KC1': ['22400M67KC1', '22400M76A11', '22400M76M01', '22400M76M21'],
  '54420M76M00': ['57420M76M00', '51220M76M00', '54401M76M00', '54402M76M00', '56220M76M00', '59720M76M00'],
  '72321M81P00': ['72321M81R00', '72321M82P00', '72321M68P00', '72321M83K00', '72321M84000'],
};
const NAMES = { '57420M76M00': 'Bonnet Hinge | Left Side', '54401M76M00': 'Hand Brake Wire', '54402M76M00': 'Parking Brake Cable', '22400M76M01': 'Clutch Plate | Celerio' };
const quietCalls = [];
require('../src/agent/tools/parts').findParts = {
  invoke: async ({ items }, cfg) => (
    quietCalls.push(Boolean(cfg && cfg.configurable && cfg.configurable.noCards)),
    JSON.stringify({ items: items.map((i) => (NEAR[i.description] ? { asked: i.description, qty: i.qty, result: 'options', parts: NEAR[i.description].map((p) => ({ partNo: p, name: NAMES[p] })) } : { asked: i.description, qty: i.qty, result: 'nothing', parts: [] })) })
  ),
};
require('../src/core/availability').resolve = async (ls) => ls.map((l) => ({ item: l.item, partNo: l.item, available: l.item === '22400M76A11' || /^72321/.test(l.item) ? 0 : 6, mrp: 369, source: 'portal' }));
const escalation = require('../src/core/escalation');
escalation.create = async () => 901;
escalation.openStaffGroup = () => {};
escalation.askGroup = async () => null;
const sent = [];
const bot = { key: 'customer', transport: { sendToChat: async (c, t) => (sent.push(t), 'w'), sendDocument: async () => 'd' }, recordOutgoing() {} };

(async () => {
  const listJob = require('../src/core/listJob');
  console.log('[1] The same kind of part');
  const kept = listJob._sameKind('54420M76M00', NEAR['54420M76M00'].map((p) => ({ partNo: p })));
  check('54420…: only 544… numbers (the brake cables), not the bonnet hinge 57420…', JSON.stringify(kept.map((o) => o.partNo)) === JSON.stringify(['54401M76M00', '54402M76M00']), kept);
  check('a number without the five-digit head keeps its options', listJob._sameKind('CTWBSI26P', [{ partNo: 'CTWB-A' }]).length === 1);

  console.log("\n[2] Ronak's list for Kalra Motors");
  const list = ['22400M76KC1', '22400M83K02', '23710M74L20', '54420M76M00', '72321M81P00'].map((p) => ({ text: p, qty: 1 }));
  listJob.start(bot, { chatId: CHAT, phone: AGENT, customer: { buyerId: 77, name: 'Kalra Motors' }, list, received: list.length });
  await new Promise((x) => setTimeout(x, 400));
  sent.forEach((m) => console.log(String(m).split('\n').map((l) => '      | ' + l).join('\n')));
  check('the search sends no card of its own', quietCalls.length > 0 && quietCalls.every(Boolean), quietCalls);
  const q = sent.filter((m) => /confirm kar dijiye/.test(m));
  check('ONE question for the two numbers with a close part in stock', q.length === 1 && /Ye 2 parts/.test(q[0] || '') && sent.filter((m) => /ke liye ye mile/.test(m)).length === 0, sent);
  const m = q[0] || '';
  check('"Aapne *22400M76KC1* likha tha. Ye number nahi mila; sabse milta-julta:"', /Aapne \*22400M76KC1\* likha tha\. Ye number nahi mila; sabse milta-julta:/.test(m), m);
  check('...with stock and MRP for each', /22400M76M01 — Clutch Plate \| Celerio · MRP ₹369 · ✅ 6 available/.test(m) && !/22400M76A11/.test(m) && !/stock nahi/.test(m), m);
  // ONLY PARTS IN STOCK ARE OFFERED (founder, 7 Dec): 72321M81P00's close parts are all out of stock — not asked, Not Available.
  check('72321M81P00: nothing close in stock — not in the question', !/72321/.test(m), m);
  const na = sent.find((x) => /^❌ \*Not Available:\*/.test(x)) || '';
  check('...said as Not Available beside the question', /• \*72321M81P00\* – Not Available/.test(na), sent);
  check('54420M76M00: the brake cables only, no bonnet hinge', /54401M76M00/.test(m) && /54402M76M00/.test(m) && !/57420M76M00|Bonnet/.test(m), m);

  console.log(`\n${pass} passed, ${fail} failed`);
  try {
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
