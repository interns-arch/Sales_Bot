#!/usr/bin/env node
'use strict';
// A LIST ALWAYS GOES THROUGH take_list, OFFLINE (founder, 4 Nov; live, Bhupendra's 8 lines for
// Panwar Motor: taken line by line, the horn known but never added, the reply said Prateek Sir
// had it, and the exact Motul oil was "nothing close").
//   node scripts/test-list-first.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = path.join(os.tmpdir(), 'autoflow-listfirst-' + process.pid);
fs.mkdirSync(scratch, { recursive: true });
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
Object.assign(process.env, { DATA_DIR: scratch, SHARED_DIR: scratch, DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHATSAPP_ACCESS_TOKEN: '', WHAPI_TOKEN: '' });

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

const BODY = '2 set 16 no cartrend wiper\n2 set 18 no cartrend wiper\n2 set 21 no cartrend wiper\n1 set 22 no cartrend wiper\n1 set 23 no cartrend wiper\n16 pcs 8000 perfomax motul 5w30 3.5L\n2 set horn cartrend\nOil treatment 350 ml abro 10 pcs\n\nPanwar Motor ka ye order punch hona hai';
const READ = [
  { text: 'Cartrend wiper blade 16 inch', qty: 2 },
  { text: 'Cartrend wiper blade 18 inch', qty: 2 },
  { text: 'Cartrend wiper blade 21 inch', qty: 2 },
  { text: 'Cartrend wiper blade 22 inch', qty: 1 },
  { text: 'Cartrend wiper blade 23 inch', qty: 1 },
  { text: 'Motul 8000 Perfomax 5W30 3.5L', qty: 16 },
  { text: 'Cartrend horn', qty: 2 },
  { text: 'Abro oil treatment 350 ml', qty: 10 },
];

(async () => {
  const CHAT = '917000000001@cloud';
  const so = require('../src/core/salesOrder');
  so.activeCustomer = () => ({ buyerId: 3978, name: 'Panwar Motor' });
  const listJob = require('../src/core/listJob');

  // ---- reading the list
  const asWords = listJob.readList(BODY, READ);
  check("the agent's reading is used on a short list", asWords.items.length === 8 && asWords.items[0].text === 'Cartrend wiper blade 16 inch' && asWords.received === 8, asWords);
  check('...so the line naming the customer is not searched as a part', !asWords.items.some((x) => /Panwar/.test(x.text)));
  check('...a line it dropped means the message itself is read', listJob.readList(BODY, READ.slice(0, 6)).items.length === 9);
  const madeUp = READ.map((x, i) => (i === 4 ? { text: 'CTWBSI26P-23', qty: 1 } : x));
  check('...and so does a part number nobody wrote', listJob.readList(BODY, madeUp).items.some((x) => x.text === '23 no cartrend wiper'));
  const long = Array.from({ length: 40 }, (_, i) => `2 pcs part name ${i}`).join('\n');
  check('...and so does a list too long to copy whole', listJob.readList(long, [{ text: 'only this', qty: 1 }]).items.length === 40);
  check('a list is three lines read as parts', listJob.readsAsList(BODY) && !listJob.readsAsList('2 pcs horn\n1 pc wiper'));

  // ---- the tools
  const started = [];
  listJob.start = (bot, a) => (started.push(a), { started: true, lines: a.received || a.list.length });
  const cartCalls = [];
  const cart = require('../src/agent/tools/orders');
  cart.addToOrder.invoke = async (i) => (cartCalls.push(i), JSON.stringify({ cart: [] }));
  const staffOrders = require('../src/agent/tools/staffOrders');
  staffOrders.addToOrder = staffOrders.TOOLS.find((x) => x.name === 'add_to_order');
  const fresh = () => staffOrders._found.set(CHAT, { chosen: true, at: Date.now(), rows: [] });
  fresh();
  const bot = { transport: { sendToChat: async () => 'id' }, recordOutgoing: () => {} };
  const cfg = (id, body, extra = {}) => ({ configurable: { bot, chatId: CHAT, phone: '917000000001', message: { id, body, ...extra } } });

  let r = JSON.parse(await staffOrders.addToOrder.invoke({ items: [{ partNumber: 'CTWBSI26P-16 Inch', qty: 2 }] }, cfg('m1', BODY)));
  check('add_to_order on a list adds nothing and sends it to take_list', r.useTakeList === true && !cartCalls.length && !started.length, r);
  r = JSON.parse(await staffOrders.takeList.invoke({ items: READ }, cfg('m1', BODY)));
  check('take_list then runs with their reading of every line', r.started === true && started.length === 1 && started[0].list.length === 8 && started[0].list[6].text === 'Cartrend horn', started[0]);
  r = JSON.parse(await staffOrders.addToOrder.invoke({ items: [{ partNumber: 'CTHNKAM889WP', qty: 2 }] }, cfg('m1', BODY)));
  check('...and a later call on that message touches nothing', r.listStarted === true && !cartCalls.length && started.length === 1, r);

  r = JSON.parse(await staffOrders.addToOrder.invoke({ items: [{ partNumber: 'A1', qty: 1 }] }, cfg('m2', BODY)));
  const r2 = JSON.parse(await staffOrders.addToOrder.invoke({ items: [{ partNumber: 'A2', qty: 1 }] }, cfg('m2', BODY)));
  check('two calls made together are one attempt', r.useTakeList && r2.useTakeList && started.length === 1);
  const now = Date.now;
  Date.now = () => now() + 5000;
  r = JSON.parse(await staffOrders.addToOrder.invoke({ items: [{ partNumber: 'A1', qty: 1 }] }, cfg('m2', BODY)));
  Date.now = now;
  check('if the agent tries again anyway, code starts the list from the message', r.started === true && started.length === 2 && !cartCalls.length, r);
  fresh();

  await staffOrders.addToOrder.invoke({ items: [{ partNumber: 'A3', qty: 1 }] }, cfg('m3', '2 pcs A3'));
  check('a short message still adds straight away', cartCalls.length === 1 && started.length === 2, cartCalls);
  await staffOrders.addToOrder.invoke({ items: [{ partNumber: 'A4', qty: 1 }] }, cfg('m4', BODY, { _followUp: true }));
  check("Prateek Sir's answer coming back is not a new list", cartCalls.length === 2);
  require('../src/core/agentPick')._picks.set(CHAT, { items: [], at: Date.now() });
  await staffOrders.addToOrder.invoke({ items: [{ partNumber: 'A5', qty: 1 }] }, cfg('m5', '1 pc A\n1 pc B\n1 pc C'));
  check('nor is an answer to a numbered question', cartCalls.length === 3);
  require('../src/core/agentPick')._picks.delete(CHAT);
  staffOrders._found.set(CHAT, { chosen: true, at: Date.now() - 3 * 3600000, rows: [] });
  check('a customer chosen hours ago is not given the list unasked', (await staffOrders.listFirst(cfg('m6', BODY))) === null);
  fresh();

  // ---- ask_a_person
  const escalation = require('../src/core/escalation');
  const asked = [];
  escalation.create = async (b, a) => (asked.push(a.item), a.item === 'horn cartrend' ? { knownAlready: true, partNo: 'CTHNKAM889WP' } : 612);
  escalation.openStaffGroup = () => {};
  escalation.askGroup = async () => {};
  const askPrateek = require('../src/agent/staff')._askPrateek;
  r = JSON.parse(await askPrateek.invoke({ items: [{ item: 'x wiper' }, { item: 'horn cartrend' }], toPrateek: true }, cfg('m7', BODY)));
  check('ask_a_person on a list asks nobody and sends it to take_list', r.useTakeList === true && !asked.length, r);
  r = JSON.parse(await askPrateek.invoke({ items: [{ item: 'x wiper' }, { item: 'horn cartrend' }], toPrateek: true }, cfg('m8', 'x wiper\nhorn cartrend')));
  check('a part already known is named as NOT with Prateek Sir, and to be added', r.askedItems.join() === 'x wiper' && r.alreadyKnown[0].partNo === 'CTHNKAM889WP' && /NOT asked/.test(r.knownNote), r);

  // ---- a customer's long list (5 Nov, live, AUTOPRTZ LLP)
  {
    const CUST = '917207711505@cloud';
    const long15 = "FRONT BUMPER - 86511-CC000\nFRONT BUMPER BRACKET  R/H - 86551-CC000\nFRONT BUMPER BRACKET  L/H - 86552-CC000 \nFRONT LOWER BUMPER - 86512-CC000 \nFRONT BUMPER CLIDING R/H - 87712-CC000 \nFOG LAMP COVER R/H - 86562-CC010 \nHEAD LIGHT ASSEMBLY R/H - 92102-CC000 \nHEAD LIGHT BRACKET R/H - 92154-CC000\nBONNET ASSEMBLY - 66400-CC010 \nBONNET HINGS R/H - 66910-CC000\nBONNET HINGS L/H - 66920-CC000 \nFENDER R/H  - 66321-CC050 \nREAR DOOR R/H - 77004-CC110 \nREAR DOOR CLIDING R/H - 87732-CC020 \nREAR FENDER LINING R/H - 86822-CC000";
    const wf = require('../src/agent/tools/workflows');
    started.length = 0;
    const cc = (id, body, extra = {}) => ({ configurable: { bot, chatId: CUST, phone: '917207711505', customer: { buyerId: 8612, name: 'AUTOPRTZ LLP', branchId: 23 }, message: { id, body, ...extra } } });
    const { checkStockAndPrice } = require('../src/agent/tools/commerce');
    let c1 = JSON.parse(await checkStockAndPrice.invoke({ partNumbers: ['X'], quantities: [1] }, cc('c1', long15)));
    check("check_stock_and_price on a customer's long list does nothing and sends it to take_list", c1.useTakeList === true && !started.length, c1);
    c1 = JSON.parse(await wf.takeList.invoke({ items: [] }, cc('c1', long15)));
    check('take_list reads every number from the message, the words beside them left out', c1.started === true && started[0].list.length === 15 && started[0].list[0].text === '86511-CC000' && started[0].list[14].text === '86822-CC000' && started[0].list.every((x) => x.qty === 1), started[0]);
    c1 = JSON.parse(await checkStockAndPrice.invoke({ partNumbers: ['X'], quantities: [1] }, cc('c1', long15)));
    check('...a later call on that message touches nothing', c1.listStarted === true && started.length === 1, c1);
    check('nine lines are not a long list for a customer', (await wf.customerListFirst(cc('c2', Array.from({ length: 9 }, (_, i) => `8651${i}-CC000`).join('\n')))) === null);
    so.isSalesPerson = (p) => String(p) === '917303100510';
    check('...nor is a list from our staff', (await wf.customerListFirst({ configurable: { ...cc('c3', long15).configurable, phone: '917303100510', customer: { buyerId: 1 } } })) === null);
    check('...nor one with no account', (await wf.customerListFirst({ configurable: { ...cc('c4', long15).configurable, customer: null } })) === null);
    check('...nor their answer to a question that came back', (await wf.customerListFirst(cc('c5', long15, { _followUp: true }))) === null);
  }

  // ---- the search: what the portal really answered on 4 Nov
  const availability = require('../src/core/availability');
  const OIL = { partNo: '5W30 3.5LTR MOTUL', name: 'PERFOMAX 5W30 8000 3.5 LTR | KWID/TRIBER/DUSTER | #5W30 3.5LTR MOTUL', available: 0 };
  const WRONG = { partNo: '8000 Perfomax 0W20', name: 'PERFOMAX 0W20 8000 | KWID/TRIBER/DUSTER | #8000 PERFOMAX 0W20 MOTUL', available: 6 };
  availability.byName = async (q) => ({ top: /^8000 perfomax/i.test(q) ? [WRONG] : /motul/i.test(q) ? [OIL] : [] });
  const hunt = require('../src/core/partHunt');
  const oil = await hunt.hunt({ chatId: CHAT, phrase: '8000 perfomax motul 5w30 3.5L', webSearch: null });
  check('the exact oil is found by asking again with one word left out', oil.candidates.some((c) => c.partNo === OIL.partNo), oil);
  check('...the wrong grade is not offered with it', !oil.candidates.some((c) => c.partNo === WRONG.partNo), oil.candidates);
  check('...it is shown to choose, never taken as the part', oil.status === 'options', oil.status);
  availability.byName = async () => ({ top: [{ partNo: 'CTWBSI26P-22INCH', name: 'Wiper Blade | 22 Inches | All Cars', available: 9 }] });
  const none = await hunt.hunt({ chatId: CHAT, phrase: 'Cartrend wiper 23 number size', webSearch: null });
  check('a size we do not make is not answered with another size', !none.candidates.some((c) => /every word/.test(String(c.how))), none.candidates);

  console.log(`\n${pass} passed, ${fail} failed`);
  try {
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch (_) {
    /* a temp folder */
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
