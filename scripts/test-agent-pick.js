#!/usr/bin/env node
'use strict';
// THE SALES AGENT PICKS THE PART (founder, 13 Oct: "agent always ask part
// which he not able to confirm the part to agent and if it has multiple
// option"), and an agent's file/photo list runs as a list. Offline.
//   node scripts/test-agent-pick.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = path.join(os.tmpdir(), 'autoflow-agentpick-' + process.pid);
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

const AGENT = '919000000555';
const CHAT = AGENT + '@cloud';
const so = require('../src/core/salesOrder');
so.isSalesPerson = (p) => String(p).replace(/@.*$/, '') === AGENT;
so.activeCustomer = () => ({ buyerId: 77, name: 'Pick Motors' });
const orders = require('../src/core/orders');
const store = require('../src/store');
const draft = { id: 'ORD-AP', chatId: CHAT, status: 'draft', lines: [] };
store.load().orders.push(draft);
orders.findDraft = () => draft;
const cart = require('../src/agent/tools/orders');
const added = [];
cart.addToOrder = {
  invoke: async ({ items }) => {
    for (const i of items) {
      added.push(i.partNumber + 'x' + i.qty);
      draft.lines.push({ partNo: i.partNumber, item: i.partNumber, qty: i.qty, available: 5, source: 'portal', partName: 'Part ' + i.partNumber });
    }
    return JSON.stringify({ cart: draft.lines });
  },
};
require('../src/agent/tools/parts').findParts = {
  invoke: async ({ items }) => JSON.stringify({ items: items.map((i) => (/wiper/i.test(i.description) ? { asked: i.description, qty: i.qty, result: 'options', parts: [{ partNo: 'CTWB-A', name: 'Wiper A' }, { partNo: 'CTWB-B', name: 'Wiper B' }] } : /flush/i.test(i.description) ? { asked: i.description, qty: i.qty, result: 'nothing', parts: [] } : { asked: i.description, qty: i.qty, result: 'found', parts: [{ partNo: 'OT1' }] })) }),
};
const escalation = require('../src/core/escalation');
const prateek = [];
escalation.create = async (b, a) => (prateek.push(a.item), 900 + prateek.length);
escalation.openStaffGroup = () => {};
escalation.askGroup = async () => null;
const sent = [];
const bot = { key: 'customer', transport: { sendToChat: async (c, t) => (sent.push({ c, t }), 'w'), sendDocument: async () => 'd' }, recordOutgoing() {} };

const agentPick = require('../src/core/agentPick');
const listJob = require('../src/core/listJob');
const t = (en, hi) => hi;

(async () => {
  // ---- the reply reader
  const rec0 = { items: [{ item: 'wiper', options: [{ partNo: 'A1' }, { partNo: 'B2' }] }, { item: 'flush', options: [] }, { item: 'horn', options: [] }] };
  check('"1b 2 16510M65L10 3 pata nahi" is read', JSON.stringify(agentPick.read(rec0, '1b 2 16510M65L10 3 pata nahi')) === JSON.stringify({ 1: 'B2', 2: '16510M65L10', 3: 'prateek' }), agentPick.read(rec0, '1b 2 16510M65L10 3 pata nahi'));
  check('...a sentence with numbers in it is not an answer list', agentPick.read(rec0, 'bhai 2 din mein customer ko 3 piece chahiye the') === null);
  check('...one part asked: a bare letter or part number is its answer', JSON.stringify(agentPick.read({ items: [rec0.items[0]] }, 'a')) === '{"1":"A1"}' && JSON.stringify(agentPick.read({ items: [rec0.items[1]] }, '55810M50S00')) === '{"1":"55810M50S00"}');

  // ---- an agent's list: the unsettled parts go to the AGENT, not Prateek Sir
  const r = listJob.start(bot, { chatId: CHAT, phone: AGENT, customer: { buyerId: 77, name: 'Pick Motors' }, list: [{ text: 'Cartrend wiper blade 14 inch', qty: 2 }, { text: 'ABRO motor flush', qty: 10 }, { text: 'ABRO oil treatment', qty: 5 }], received: 3 });
  check('the list starts', r.started === true, r);
  await new Promise((x) => setTimeout(x, 300));
  const q = sent.map((s) => s.t).find((x) => /confirm kar dijiye|Please confirm/.test(x)) || '';
  check("in an agent's chat the parts it could not confirm go to the agent, numbered, with options", /1\.\* "Cartrend wiper blade 14 inch" ×2/.test(q) && /a\) CTWB-A/.test(q) && /2\.\* "ABRO motor flush" ×10/.test(q) && /part no\. likhiye/.test(q), q);
  check('...and NOT to Prateek Sir', prateek.length === 0, prateek);
  check('...no list yet, no "with Prateek Sir" note', !sent.some((s) => /Complete list|being confirmed by Prateek Sir/.test(s.t)));

  // ---- their answer: picks in the cart, learned, ONE complete list
  const learned = [];
  require('../src/core/knowledge').learnAlias = (p, pn) => learned.push(p + '=' + pn);
  require('../src/core/parts').rememberPhrase = async () => true;
  sent.length = 0;
  const CB = require('../src/bots/customerBot');
  const self = Object.create(CB.prototype);
  self.key = 'customer';
  self.transport = bot.transport;
  self.recordOutgoing = () => {};
  const replies = [];
  const said = await self.answerAgentPick({ chatId: CHAT, from: AGENT, body: '1b 2 CTFLUSH1', isGroup: false }, async (x) => (replies.push(x), true), t);
  check('their "1b 2 CTFLUSH1" is taken', said === true);
  check('...the picks go in the cart at the list quantities', added.includes('CTWB-Bx2') && added.includes('CTFLUSH1x10'), added);
  check('...and are learned for next time', learned.includes('Cartrend wiper blade 14 inch=CTWB-B') && learned.includes('ABRO motor flush=CTFLUSH1'), learned);
  // 30 Nov (founder): the list goes as two cards — Order punch (in stock now) and Advance order (the rest).
  check('...then the list goes out once, as its cards', sent.filter((s) => /Order punch/.test(s.t)).length === 1 && sent.some((s) => /(Order punch|Advance order)/.test(s.t) && /CTWB-B/.test(s.t)), sent.map((s) => s.t.slice(0, 80)));
  check('...and the question is closed', !agentPick.get(CHAT));

  // ---- a single question from the staff agent; "pata nahi" goes on to Prateek Sir
  let toPrateek = null;
  require('../src/agent/staff')._askPrateek = { invoke: async (a) => ((toPrateek = a), '{}') };
  await agentPick.ask(bot, { chatId: CHAT, phone: AGENT, customer: { buyerId: 77, name: 'Pick Motors' }, items: [{ item: 'side mirror', qty: 1, options: [{ partNo: 'SM-L' }, { partNo: 'SM-R' }] }, { item: 'bumper clip', qty: 4, options: [] }], source: 'agent' });
  replies.length = 0;
  await self.answerAgentPick({ chatId: CHAT, from: AGENT, body: '1a', isGroup: false }, async (x) => (replies.push(x), true), t);
  check('a partial answer: told what is still open', /baaki: 2|Still waiting for: 2/.test(replies[0] || ''), replies);
  await self.answerAgentPick({ chatId: CHAT, from: AGENT, body: '2 pata nahi', isGroup: false }, async (x) => (replies.push(x), true), t);
  check('..."pata nahi" goes on to Prateek Sir, the pick goes in the cart', toPrateek && toPrateek.toPrateek === true && toPrateek.items[0].item === 'bumper clip' && added.includes('SM-Lx1'), toPrateek);

  // ---- a customer's own chat still goes to Prateek Sir
  const custChat = '918888800001@cloud';
  listJob.start(bot, { chatId: custChat, phone: '918888800001', customer: { buyerId: 78, name: 'Self Motors' }, list: [{ text: 'ABRO motor flush', qty: 1 }, { text: 'x wiper', qty: 1 }, { text: 'y oil', qty: 1 }], received: 3 });
  await new Promise((x) => setTimeout(x, 300));
  // Founder, 15 Oct (the rule before 12 Oct): the customer chooses the wiper; only the flush, not found, goes to Prateek Sir.
  check("a customer's own list: they choose between options; only what was not found goes to Prateek Sir", prateek.length === 1 && /flush/i.test(prateek[0]) && Boolean(agentPick.get(custChat)), prateek);
  replies.length = 0;
  await self.answerAgentPick({ chatId: custChat, from: '918888800001', body: '1b', isGroup: false }, async (x) => (replies.push(x), true), t);
  check("...their pick goes in, and the complete list waits for Prateek Sir's answer", added.includes('CTWB-Bx1') && /poori list yahin bhej dunga/.test(replies[0] || ''), { added, replies });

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
