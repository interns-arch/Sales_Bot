#!/usr/bin/env node
'use strict';
// A LONG LIST, END TO END, OFFLINE (founder, 13 Oct: "how agent handle part
// search efficiently even if he get list of 100+ part list").
// The list is read from the message by code, part numbers go to the cart in
// batches of 30, named items are searched, unsettled ones go to Prateek Sir
// as one list, and the complete list accounts for every line.
//   node scripts/test-long-list.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = path.join(os.tmpdir(), 'autoflow-longlist-' + process.pid);
fs.mkdirSync(scratch, { recursive: true });
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
Object.assign(process.env, { DATA_DIR: scratch, SHARED_DIR: scratch, DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '' });

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass++;
    console.log('  PASS ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail).slice(0, 400) : ''));
  }
};

const { parseList } = require('../src/core/listParse');

// Shubham's real 56-line list (13 Oct), plus 70 more part numbers and a
// duplicate, so the run is 120+ lines.
const shubham = `13780m76SA0 10 pcs
16510m65L10 50 pcs
22100m50U00 1 pcs
22400m50U00 1 pcs
22011m53m01.1 pcs
ABRO ka oil treatment 10 pcs
ABRO ka motor FLUSH 10 pcs
Cartend ka  Wiper blade
14 number 2 pcs
16 number 2 pcs
17 number 2 pcs
26 number 2 pcs
Cartend ka Horan 2 sit
22400M75T00 1 pcs`;
const extra = Array.from({ length: 110 }, (_, i) => `${17000 + i}M${String(10 + (i % 80)).padStart(2, '0')}K00 ${1 + (i % 4)} pcs`).join('\n');
const raw = shubham + '\n' + extra + '\n16510M65L10 5 pcs';

(async () => {
  // ---- phase 1: read by code
  const parsed = parseList(raw);
  check('a 125-line list is read by code, every line accounted for', parsed.received === 125 && parsed.items.length + parsed.unreadable.length >= 120, { received: parsed.received, items: parsed.items.length, unreadable: parsed.unreadable });
  check('...the wiper heading becomes one item per size', ['14', '16', '17', '26'].every((s) => parsed.items.some((i) => new RegExp('Wiper blade ' + s + ' inch', 'i').test(i.text) && i.qty === 2)), parsed.items.filter((i) => /wiper/i.test(i.text)));
  check('...a part listed twice is one line with the quantities added', parsed.items.filter((i) => /^16510M65L10$/i.test(i.text)).length === 1 && parsed.items.find((i) => /^16510M65L10$/i.test(i.text)).qty === 55);
  check('..."22011m53m01.1 pcs" is part 22011M53M01 x1', parsed.items.some((i) => /^22011m53m01$/i.test(i.text) && i.qty === 1));
  check('..."Cartend ka Horan 2 sit" is kept, qty 2', parsed.items.some((i) => /horan/i.test(i.text) && i.qty === 2));

  // ---- phases 1-2 in take_list, with the portal, search and Prateek Sir stubbed
  const so = require('../src/core/salesOrder');
  so.activeCustomer = () => ({ buyerId: 8454, name: 'Anil Auto Spare Part' });
  const orders = require('../src/core/orders');
  const store = require('../src/store');
  const draft = { id: 'ORD-LL', chatId: '917355374975@cloud', status: 'draft', lines: [] };
  store.load().orders.push(draft);
  orders.findDraft = () => draft;
  const cart = require('../src/agent/tools/orders');
  const batches = [];
  cart.addToOrder = {
    invoke: async ({ items }) => {
      batches.push(items.length);
      for (const i of items) draft.lines.push({ partNo: i.partNumber, item: i.partNumber, qty: i.qty, available: i.partNumber.endsWith('K00') ? 1 : 0, source: i.partNumber === '22400M75T00' ? 'unidentified' : 'portal', partName: 'Part ' + i.partNumber });
      return JSON.stringify({ cart: draft.lines });
    },
  };
  const parts = require('../src/agent/tools/parts');
  let searched = 0;
  parts.findParts = {
    invoke: async ({ items }) => {
      searched = items.length;
      return JSON.stringify({ items: items.map((i) => (/flush/i.test(i.description) ? { asked: i.description, qty: i.qty, result: 'nothing', parts: [] } : /wiper/i.test(i.description) ? { asked: i.description, qty: i.qty, result: 'options', parts: [{ partNo: 'CTWB-A' }, { partNo: 'CTWB-B' }] } : { asked: i.description, qty: i.qty, result: 'found', parts: [{ partNo: 'OT511300ML' }] })) });
    },
  };
  let toPrateek = null;
  require('../src/agent/staff')._askPrateek = { invoke: async (a) => ((toPrateek = a), '{}') };
  const sent = [];
  const bot = { transport: { sendToChat: async (c, t) => (sent.push(t), 'w') }, recordOutgoing: () => {} };
  const { takeList } = require('../src/agent/tools/staffOrders');
  const r = JSON.parse(await takeList.invoke({ items: [{ text: 'only what the model copied', qty: 1 }] }, { configurable: { chatId: '917355374975@cloud', phone: '917355374975', bot, message: { body: raw } } }));
  check('take_list answers at once', r.started === true, r);
  await new Promise((x) => setTimeout(x, 500));
  check('...the list comes from the message, not the model\'s short copy', batches.reduce((s, n) => s + n, 0) >= 110, batches);
  check('...part numbers go to the cart in batches of at most 30', batches.length >= 4 && batches.every((n) => n <= 30), batches);
  check('...every named item is searched, in one go', searched >= 7, searched);
  check('...Prateek Sir gets the unsettled ones as ONE list (wipers with options, the flush, the unknown number)', toPrateek && toPrateek.fromList && toPrateek.items.length === 6 && toPrateek.items.some((i) => i.item === '22400M75T00'), toPrateek && toPrateek.items.map((i) => i.item));
  const list = sent[0] || '';
  check('...the complete list says how many lines came in and where they went', /125 lines received/.test(list) && /in the cart/.test(list) && /with Prateek Sir/.test(list), list.slice(0, 300));
  check('...and names each part with its stock', /\*17000M10K00\* — Part 17000M10K00/.test(list) && /(in stock|partially available|not available)/.test(list));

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
