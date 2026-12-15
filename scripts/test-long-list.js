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
  // The Prateek Sir path; an agent's own chat asks the agent (scripts/test-agent-pick.js).
  so.isSalesPerson = () => false;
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
  // Prateek Sir: escalation stubbed — each question gets an id, the group is
  // opened, and ONE numbered message is asked.
  const escalation = require('../src/core/escalation');
  let nextId = 900;
  const created = [];
  let group = null;
  let askedGroup = null;
  escalation.create = async (b, a) => (created.push(a), nextId++);
  escalation.openStaffGroup = (id, g) => (group = { id, ...g });
  escalation.askGroup = async (b, ids) => (askedGroup = ids);
  const sent = [];
  const docs = [];
  const bot = { transport: { sendToChat: async (c, t) => (sent.push(t), 'w'), sendDocument: async (c, buf, name, mime, caption) => (docs.push({ c, buf, name, caption }), 'd') }, recordOutgoing: () => {} };
  const { takeList } = require('../src/agent/tools/staffOrders');
  const r = JSON.parse(await takeList.invoke({ items: [{ text: 'only what the model copied', qty: 1 }] }, { configurable: { chatId: '917355374975@cloud', phone: '917355374975', bot, message: { body: raw } } }));
  check('take_list answers at once', r.started === true, r);
  await new Promise((x) => setTimeout(x, 500));
  check('...the list comes from the message, not the model\'s short copy', batches.reduce((s, n) => s + n, 0) >= 110, batches);
  check('...part numbers go to the cart in batches of at most 30', batches.length >= 4 && batches.every((n) => n <= 30), batches);
  check('...every named item is searched, in one go', searched >= 7, searched);
  // Founder, 15 Oct (the rule before 12 Oct): where several parts fit, the chat chooses; only parts not found go to Prateek Sir.
  check('...the wipers with options are put to the chat to choose; only the parts not found go to Prateek Sir, as ONE list', created.length === 2 && created.every((a) => a.quiet && a.staffGroup) && created.some((a) => a.item === '22400M75T00') && askedGroup && askedGroup.length === 2 && group && group.source === 'take_list' && sent.some((x) => /Inme se kaunsa chahiye/.test(x)), created.map((a) => a.item));
  // phase 4: a progress line, then the list
  check('phase 4: a long list gets a progress line after the part numbers', /part numbers? checked/.test(sent[0] || ''), sent[0]);
  // ONE LIST, ONLY WHEN EVERY PART IS SETTLED: while Prateek Sir has parts,
  // a one-line note and no list
  check('while parts are being settled: the parts not found named once, no list yet', sent.some((x) => /nahi mil rahe — team se confirm/.test(x)) && !sent.some((x) => /Complete list|List checked/.test(x)) && docs.length === 0, sent.map((x) => x.slice(0, 80)));
  const listJob = require('../src/core/listJob');
  check('phase 5: the job is saved, waiting for Prateek Sir', (listJob._jobs.get('917355374975@cloud') || {}).step === 'waiting');

  // ---- the complete list, once Prateek Sir has answered everything
  sent.length = 0;
  docs.length = 0;
  const answers = Object.fromEntries(group.items.map((it, i) => [it, i === 0 ? 'not available' : 'CTWB-A']));
  await listJob.finish({ bot, chatId: group.chatId, phone: group.phone, items: group.items, answers });
  const list = sent[0] || (docs[0] && docs[0].caption) || '';
  check('the complete list goes out once he answers — every line accounted for', /Complete list/.test(list) && /125 lines received/.test(list) && /in the cart/.test(list) && /Not available \(Prateek Sir\)/.test(list) && !/with Prateek Sir/.test(list), list.slice(0, 300));
  check('...and names each part in full: number, name, MRP, discount, stock (founder, 14 Oct)', /\*17000M10K00\* · Part 17000M10K00 · MRP /.test(list) && /(In stock|Partially available|Not available)/.test(list), list.slice(300, 700));
  check('no Excel file: the list is text only (founder, 11 Nov)', docs.length === 0, docs.map((d) => d.name));
  check('...and the job is closed', !listJob._jobs.get('917355374975@cloud'));

  // ---- Prateek Sir silent for 4 hours: the list so far goes out once
  sent.length = 0;
  docs.length = 0;
  listJob._jobs.set('919999900009@cloud', { chatId: '919999900009@cloud', customer: { buyerId: 1, name: 'Late Motors' }, list: [{ text: 'x', qty: 1 }], received: 1, withPrateek: ['Horn'], step: 'waiting', waitingSince: Date.now() - 5 * 3600000, startedAt: Date.now() - 5 * 3600000 });
  check('Prateek Sir silent 4 hours: the list so far goes out, once', (await listJob.overdue(bot)) === 1 && /List so far/.test(sent[0] || (docs[0] && docs[0].caption) || '') && (await listJob.overdue(bot)) === 0);
  listJob._jobs.delete('919999900009@cloud');

  // ---- phase 5: a restart in the middle picks up at the batch it stopped at
  const chat2 = '919999900001@cloud';
  batches.length = 0;
  sent.length = 0;
  const nums = Array.from({ length: 70 }, (_, i) => ({ text: `18${String(i).padStart(3, '0')}M10K00`, qty: 1 }));
  listJob._jobs.set(chat2, { chatId: chat2, phone: '919999900001', customer: { buyerId: 1, name: 'Restart Motors' }, list: nums, received: 70, unreadable: [], asker: 'x', step: 'numbers', nextBatch: 2, startedAt: Date.now() });
  check('phase 5: resume() picks up a job that had not finished', listJob.resume(bot) === 1);
  await new Promise((x) => setTimeout(x, 300));
  check('...from batch 3 — the first 60 part numbers are not searched again', batches.length === 1 && batches[0] === 10, batches);
  check('...and its list is sent', (sent.some((x) => /Complete list/.test(x)) || docs.some((d) => /Complete list/.test(d.caption || ''))) && !listJob._jobs.get(chat2));
  listJob._jobs.set('919999900002@cloud', { chatId: '919999900002@cloud', customer: { buyerId: 1 }, list: [], step: 'numbers', startedAt: Date.now() - 2 * 86400000 });
  check('...a day-old job is let go, not run', listJob.resume(bot) === 0 && !listJob._jobs.get('919999900002@cloud'));

  // ---- phase 6: a customer's own list, through the customer agent's take_list
  batches.length = 0;
  sent.length = 0;
  created.length = 0;
  const { takeList: custTakeList } = require('../src/agent/tools/workflows');
  const chat3 = '918888800003@cloud';
  const cr = JSON.parse(await custTakeList.invoke({ items: [] }, { configurable: { chatId: chat3, phone: '918888800003', bot, customer: { buyerId: 77, name: 'Customer Self Motors' }, message: { body: raw } } }));
  await new Promise((x) => setTimeout(x, 500));
  check("phase 6: a customer's list runs the same way — read from the message, all lines", cr.started === true && cr.lines === 125 && batches.reduce((a, n) => a + n, 0) >= 110, cr);
  check("...its parts not found go to Prateek Sir under the customer's name", created.length >= 1 && created.every((a) => a.customerName === 'Customer Self Motors' && a.chatId === chat3), created.map((a) => a.customerName));
  check("...and the customer chooses the rest, and gets the list so far now, the rest once settled (7 Dec)", sent.some((x) => /Inme se kaunsa chahiye/.test(x)) && sent.some((x) => /poori list yahin bhej dunga|updated list yahin bhej dunga/.test(x)));
  check("...the list so far goes at once as a PDF, open parts under \"Being confirmed\" (7 Dec)", docs.some((d) => d.c === chat3 && /^List so far/.test(d.name)), docs.map((d) => d.name));
  const nc = JSON.parse(await custTakeList.invoke({ items: [{ text: 'a' }, { text: 'b' }, { text: 'c' }] }, { configurable: { chatId: '91777@cloud', bot, customer: null } }));
  check('...a number with no portal account is not started', Boolean(nc.error));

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
