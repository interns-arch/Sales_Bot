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
  // NO CUSTOMER CHOSEN: stock only, no cart, no "which customer?" (founder, 12 Nov; live, Shubham Maurya's Maruti list).
  {
    const NC = '917000000099@cloud';
    const availability = require('../src/core/availability');
    const realResolve = availability.resolve;
    const asked = [];
    availability.resolve = async (wanted) => (asked.push(...wanted.map((w) => w.item)), wanted.map((w) => ({ item: w.item, partNo: w.item, name: 'Part ' + w.item, mrp: 100, available: 5, qty: w.qty })));
    const realActive = so.activeCustomer;
    so.activeCustomer = (chat) => (chat === NC ? null : realActive(chat));
    const startedBefore = started.length;
    const nc = JSON.parse(await staffOrders.takeList.invoke({ items: [] }, { configurable: { bot, chatId: NC, phone: '917000000099', message: { id: 'nc1', body: 'Maruti -\n11193M74L00 - 1 pc\n17540M52TA1 - 1 pc\n45202M65M01 - 2 pc' } } }));
    availability.resolve = realResolve;
    check('a list with no customer: stock for every number, no list job, no cart', nc.noCustomer === true && !nc.error && started.length === startedBefore && ['11193M74L00', '17540M52TA1', '45202M65M01'].every((p) => asked.includes(p)), { nc, asked });
    check('...and told not to ask which customer', /Do NOT ask which customer/.test(nc.note || ''), nc.note);
  }
  // CUSTOMER FIRST (founder, 12 Nov): in a staff turn with no customer chosen, nothing is searched.
  {
    const NC2 = '917000000098@cloud';
    const realActive2 = so.activeCustomer;
    so.activeCustomer = (chat) => (chat === NC2 ? null : realActive2(chat));
    const availability = require('../src/core/availability');
    const realResolve2 = availability.resolve;
    const asked2 = [];
    availability.resolve = async (wanted) => (asked2.push(...wanted.map((w) => w.item)), []);
    const staffCfg = (id, body) => ({ configurable: { bot, chatId: NC2, phone: '917000000098', staffTurn: true, message: { id, body } } });
    const startedBefore2 = started.length;
    const l2 = JSON.parse(await staffOrders.takeList.invoke({ items: [] }, staffCfg('cf1', '11193M74L00 - 1 pc\n17540M52TA1 - 1 pc\n45202M65M01 - 2 pc')));
    check('customer first: a staff list with no customer searches nothing and asks which customer', l2.nothingSearched === true && /Kis customer ke liye|Which customer/.test(l2.ask) && !asked2.length && started.length === startedBefore2, l2);
    const d2 = JSON.parse(await staffOrders.TOOLS.find((x) => x.name === 'part_details').invoke({ items: [{ partNumber: '11193M74L00' }] }, staffCfg('cf2', '11193M74L00')));
    check('...part_details too', d2.nothingSearched === true && !asked2.length, d2);
    const parts = require('../src/agent/tools/parts');
    const f2 = JSON.parse(await parts.findPart.invoke({ description: 'brake pad swift' }, staffCfg('cf3', 'brake pad swift')));
    check('...find_part too', f2.nothingSearched === true, f2);
    const fs2 = JSON.parse(await parts.findParts.invoke({ items: [{ description: 'brake pad swift' }] }, staffCfg('cf4', 'brake pad swift')));
    check('...find_parts too', fs2.nothingSearched === true, fs2);
    so.activeCustomer = (chat) => (chat === NC2 ? { buyerId: 7, name: 'Chosen Motors', branchId: 23 } : realActive2(chat));
    check('once a customer is chosen, the gate lets it through', staffOrders.customerFirst(staffCfg('cf5', 'x')) === null);
    so.activeCustomer = realActive2;
    availability.resolve = realResolve2;
    check("a customer's own turn is never held (no staff turn)", staffOrders.customerFirst({ configurable: { chatId: '919999000001@cloud', customer: { buyerId: 3 } } }) === null);
  }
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

    // A PHOTO OF A PART LIST (founder, 12 Nov; live, Orix: 14 Mahindra numbers in a photo, 2 answered).
    const photo = ['0102AW600651N', '0116CW600021N', '1701AW600901N', '2302AW600380N', '2302BW600080N'].map((item) => ({ item, qty: 1, qtyMissing: true }));
    started.length = 0;
    let p1 = JSON.parse(await checkStockAndPrice.invoke({ partNumbers: ['0102AW600651N'], quantities: [1] }, cc('p1', 'please confirm availability XUV 700', { _photoLines: photo })));
    check("a photo of 5 part numbers: a line-by-line tool does nothing and sends it to take_list", p1.useTakeList === true && !started.length, p1);
    p1 = JSON.parse(await wf.takeList.invoke({ items: [{ text: 'XUV 700', qty: 1 }] }, cc('p1', 'please confirm availability XUV 700', { _photoLines: photo })));
    check('...take_list takes every line read from the photo, not the caption', p1.started === true && started[0].list.length === 5 && started[0].list[0].text === '0102AW600651N' && started[0].list[4].text === '2302BW600080N' && !started[0].list.some((x) => /XUV/.test(x.text)), started[0]);
    check('a photo of 2 part numbers is not a list', (await wf.customerListFirst(cc('p2', 'rate?', { _photoLines: photo.slice(0, 2) }))) === null);
    check('...nor a photo list from our staff', (await wf.customerListFirst({ configurable: { ...cc('p3', '', { _photoLines: photo }).configurable, phone: '917303100510', customer: { buyerId: 1 } } })) === null);
  }

  // ---- 5 Nov, live, Ronak for Maa Motors
  {
    const CHAT2 = '919217030415@cloud';
    so.isSalesPerson = () => true;
    so.activeCustomer = () => ({ buyerId: 8043, name: 'Maa motors' });
    const options = require('../src/core/partOptions');
    const availabilityR = require('../src/core/availability');
    const dealer = require('../src/integrations/dealerPortal');
    const wasR = { resolve: availabilityR.resolve, search: dealer.searchByName };
    let reads = 0;
    availabilityR.resolve = async (lines) => (reads++, lines.map((l) => ({ partNo: l.item, item: l.item, name: 'Oil ' + l.item, available: 0, source: 'unavailable' })));
    dealer.searchByName = async () => ({ top: [] });
    const out = [];
    const botR = { transport: { sendToChat: async (c, t) => (out.push(t), 'id') }, recordOutgoing: () => {} };
    staffOrders._found.set(CHAT2, { chosen: true, at: Date.now(), rows: [] });
    options.markChoice(CHAT2, 'Cartrend semi synthetic 5W30 3.5 ltr', [{ partNo: 'CTEO5W30SS3500ML' }, { partNo: 'CT5W30SS5L' }]);
    const cfgR = { configurable: { bot: botR, chatId: CHAT2, phone: '919217030415', message: { id: 'r1', body: '30 cases coolant\n2 cases oil', receivedAt: Date.now() } } };
    const before = cartCalls.length;
    let h = JSON.parse(await staffOrders.addToOrder.invoke({ items: [{ partNumber: 'CTEO5W30SS3500ML', qty: 2 }, { partNumber: 'GOOD1', qty: 3 }] }, cfgR));
    check('a held part: the bot sends the options itself', out.length === 1 && /CTEO5W30SS3500ML/.test(out[0]) && /CT5W30SS5L/.test(out[0]) && h.optionsAlreadySent === true, h);
    check('...the part with no choice to make still goes in', cartCalls.length === before + 1 && cartCalls[before].items.map((i) => i.partNumber).join() === 'GOOD1', cartCalls[before]);
    const r0 = reads;
    h = JSON.parse(await staffOrders.addToOrder.invoke({ items: [{ partNumber: 'CTEO5W30SS3500ML', qty: 2 }] }, cfgR));
    check('...trying again on that message sends nothing and reads nothing', out.length === 1 && reads === r0 && h.optionsAlreadySent === true && /do not call add_to_order/.test(h.note), h);
    availabilityR.resolve = wasR.resolve;
    dealer.searchByName = wasR.search;

    const staff = require('../src/agent/staff');
    const ordersR = require('../src/core/orders');
    const wasDraft = ordersR.findDraft;
    const started = Date.now() - 1000;
    ordersR.findDraft = () => ({ id: 'ORD-1', chatId: CHAT2, lines: [{ partNo: 'GOOD1', item: 'GOOD1', qty: 3, available: 5 }], createdAt: new Date().toISOString() });
    const late = new Error('The operation was aborted due to timeout');
    const said = staff._afterStoppedTurn({ chatId: CHAT2, id: 'r1', body: 'x' }, started, late);
    check('a turn that timed out shows the cart and points to the options', /GOOD1/.test(said) && /(upar|above)/.test(said) && !/Samajh nahi/.test(said), said);
    ordersR.findDraft = () => null;
    const blank = staff._afterStoppedTurn({ chatId: '919000000111@cloud', id: 'n', body: 'x' }, Date.now(), late);
    check('...with nothing done, it says so and asks to send again', /(dobara|once more)/.test(blank) && !/abort|timeout/i.test(blank), blank);
    check('...another failure goes on to the desk as before', staff._afterStoppedTurn({ chatId: CHAT2, id: 'r1' }, started, new Error('model down')) === null);
    ordersR.findDraft = wasDraft;
    so.activeCustomer = () => ({ buyerId: 3978, name: 'Panwar Motor' });

    // The brand they named beats a web result
    const availabilityW = require('../src/core/availability');
    const wasW = { resolve: availabilityW.resolve, byName: availabilityW.byName };
    availabilityW.resolve = async () => [{ partNo: 'GMUNZZCL010', name: 'Coolant| Green 1 Ltr | All Cars | All Variants', brand: 'GOMECHANIC', source: 'portal', available: 56 }];
    const webText = 'GMUNZZCL010 confidence 95';
    const huntW = require('../src/core/partHunt');
    const internals = require('../src/agent/tools/web')._internals;
    const wasScored = internals.scoredNumbers;
    internals.scoredNumbers = () => [{ partNo: 'GMUNZZCL010', confidence: 95 }];
    const named = await huntW._webRound('q', async () => webText, null, 'Cartrend green coolant 1 ltr');
    check('a web result of another brand is not the part when they named Cartrends', named.confirmed.length === 0, named);
    availabilityW.resolve = async () => [{ partNo: 'CTCOOLANTGREEN1L', name: 'COOLANT GREEN| CARTRENDS | NEW', source: 'portal', available: 0 }];
    internals.scoredNumbers = () => [{ partNo: 'CTCOOLANTGREEN1L', confidence: 95 }];
    const ours = await huntW._webRound('q', async () => webText, null, 'Cartrend green coolant 1 ltr');
    check('...ours still is', ours.confirmed.length === 1, ours);
    availabilityW.resolve = async () => [{ partNo: 'GMUNZZCL010', name: 'Coolant| Green 1 Ltr | All Cars', brand: 'GOMECHANIC', source: 'portal', available: 56 }];
    internals.scoredNumbers = () => [{ partNo: 'GMUNZZCL010', confidence: 95 }];
    const noBrand = await huntW._webRound('q', async () => webText, null, 'green coolant 1 ltr');
    check('...and with no brand named, nothing changes', noBrand.confirmed.length === 1, noBrand);
    internals.scoredNumbers = wasScored;
    availabilityW.resolve = wasW.resolve;
  }

  // ---- 5 Nov, live, Car Shoppe: what they just wrote is at the end of a long group message
  {
    const v = require('../src/agent/verifier');
    const said = v._lastOf('earlier group talk '.repeat(300) + '16510M65L10 10pcs Oil Filter');
    check('the reply check sees what they just wrote, after long group talk', /16510M65L10 10pcs Oil Filter$/.test(said) && said.length <= 3000, said.slice(-60));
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
