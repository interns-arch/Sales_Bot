'use strict';
// End-to-end smoke test of the SALES BOT in simulation mode, against the
// MOCK Dealer Portal. Run with: npm run smoke
// Uses a throwaway data dir — never touches data/.
// Hermetic: force SIMULATION + mock portal no matter what the real .env says.
process.env.CUSTOMER_BOT_NUMBER = '';
process.env.ENABLE_EXTRA_BOTS = 'false';
process.env.CUSTOMER_TRANSPORT = 'linked'; // never the live Cloud API
process.env.GREETING_NUDGE_SEC = '3'; // 75s live; the suite cannot wait that long
process.env.CONFIRM_NUDGE_SEC = '5'; // 40s live
process.env.WA_CLOUD_TOKEN = '';
process.env.WA_PHONE_NUMBER_ID = '';
process.env.WEBHOOK_RELAY_URL = '';
process.env.DEALER_PORTAL_BASE_URL = ''; // force mock portal
process.env.DEALER_PORTAL_TOKEN = '';
process.env.DEALER_PORTAL_USERNAME = '';
process.env.DEALER_PORTAL_PASSWORD = '';
// Number-plate lookups run against data/mock-vehicles.json, never Cashfree:
// the live API is IP-whitelisted and would fail here for a reason that has
// nothing to do with the code under test.
process.env.VAHAN_API_KEY = '';
// GSTIN lookups are metered (a live key spends a credit per call) and the
// register is a third party we must not depend on to pass. Blanked here; the
// prefill path is tested below against a stub instead.
process.env.GST_API_KEY = '';
// The house account used to read portal MRP for an unregistered customer.
// Blanked with the rest of the portal settings: the rate tests below stub
// Odoo and assert the fallback, and a real value in .env would quietly send
// them down the portal path instead.
process.env.DEALER_PORTAL_ACCOUNT_ID = '';
process.env.GEMINI_API_KEY = ''; // deterministic parsers only
process.env.ODOO_URL = ''; // no live ERP either - MRP and ledgers are stubbed below
process.env.ODOO_DB = '';
process.env.ODOO_USERNAME = '';
process.env.ODOO_API_KEY = '';
process.env.GEMINI_API_KEY = ''; // voice notes are not transcribed in the suite
// No live Shopify either: the .env holds the real app's client ID and secret,
// and a test must never mint a token on the store. The tests that need
// Shopify set a fake store and a fake fetch themselves.
process.env.SHOPIFY_STORE = '';
process.env.SHOPIFY_CLIENT_ID = '';
process.env.SHOPIFY_CLIENT_SECRET = '';
process.env.SHOPIFY_ADMIN_TOKEN = '';
// The older sections test the ETA offer; the "advance order?" question is
// switched on where it is tested.
process.env.ADVANCE_ASK_FIRST = 'false';
// The photo tests have no reader: both AI keys are blanked above and the
// local character recogniser is gone (it was Windows-only and never ran in
// production). So parseOrderImage is stood in for where a photo has to be
// read — exactly as section [48] already did — with what the old reader
// actually returned for scripts/fixtures/test_order.png. The suite is about
// what the bot does with the lines, not about who read them off the picture.
process.env.ORDER_CONFIRM_ENABLED = 'true'; // mock portal — safe to punch here
process.env.PHOTO_ALBUM_WAIT_MS = '0';
// This suite tests replies in both languages; the live default — always
// Hinglish (founder, 8 Oct) — is tested in its own section.
process.env.ALWAYS_HINGLISH = 'false'; // each photo answered at once; the album has its own test

const path = require('path');
const fs = require('fs');
const os = require('os');

const config = require('../src/config');
// Most of this suite finds customers by name and GSTIN; the mobile-only
// search (the default since 26 Sep) has its own section, [74].
config.customerSearchBy = 'any';
// This suite is about the DESK: the staff agent in front of it has its own
// check with the real model (npm run test:staff). Some sections below set a
// stand-in Gemini key, and the staff agent must not try it.
config.agent.staffEnabled = false;
config.etaOffers = true; // off live for now (29 Sep); the offer flow is still tested
// Set per test below (29 Sep): who approves a new customer, who hears of a
// customer decision or a discount setup.
config.creation.accountApprovers = {};
config.creation.accountDecisionNotify = {};
config.creation.discountSetupNotify = {};
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoflow-smoke-'));
// The shared folder too (approvals.jsonl, the chat log): it followed DATA_DIR
// only through the environment, so every run wrote into the project's data/shared.
config.sharedDir = path.join(config.dataDir, 'shared');
// The local photo reader (core/ocr) is not started by these tests: it would
// fetch its language data. Its reading is tested on text it produced ([78]).
process.env.OCR_FALLBACK = 'false';
config.customerDms = ['919899555001'];
config.adminNumbers = ['919800000009'];
config.escalationNumber = '917004130460';
config.groupDefaultMembers = ['919800000777']; // a Cartrends staff member sitting in every group

const store = require('../src/store');
const portal = require('../src/integrations/dealerPortal');
const knowledge = require('../src/core/knowledge');
const inquiries = require('../src/core/inquiries');
const orders = require('../src/core/orders');
const availability = require('../src/core/availability');
const CustomerBot = require('../src/bots/customerBot');

let failures = 0;
function check(name, cond) {
  console.log((cond ? '  PASS ' : '  FAIL ') + name);
  if (!cond) failures++;
}
const lastOut = (bot) => (bot.transport.outbox[bot.transport.outbox.length - 1] || {}).text || '';
const sent = (bot) => bot.transport.outbox.map((o) => o.text).join('\n---\n');

// The bot asks "Confirm karun?" once the customer stops adding - a timer
// these tests switch off (CONFIRM_NUDGE_SEC=3600). This marks the ask the
// way that nudge would, so a yes can place the order. Without an ask the
// bot asks instead of ordering, which is the rule SO 626 cost us.
// The draft SO step (core/cartDraft) is checked on its own below; the older
// checks punch on the first yes, as before it.
require('../src/core/cartDraft')._testSkip = true;
// Asked AND already shown as a draft SO: the next yes punches (core/cartDraft).
const markDrafted = async (chatId) => {
  markAsked(chatId);
  const o = require('../src/core/orders').findDraft(chatId);
  if (o) await require('../src/core/cartDraft').send(null, chatId, o);
};
const markAsked = (chatId) => {
  const o = require('../src/core/orders').findDraft(chatId);
  if (o) {
    o.confirmAskedAt = new Date().toISOString();
    require('../src/store').save();
  }
};

async function dm(bot, from, body) {
  await bot.transport.injectIncoming({
    from,
    chatId: 'sim-' + from,
    chatName: '',
    isGroup: false,
    body,
    hasMedia: false,
    mediaType: 'chat',
  });
}
async function group(bot, from, body) {
  await bot.transport.injectIncoming({
    from,
    chatId: 'simgroup-delhi dealers',
    chatName: 'Delhi Dealers',
    isGroup: true,
    body,
    hasMedia: false,
    mediaType: 'chat',
  });
}

async function main() {
  console.log('\n--- Cartrends AutoFlow smoke test: SALES BOT + mock Dealer Portal ---\n');

  // The mock portal's "stock" — stands in for DP's analyze API.
  portal.setMockStock([
    { part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'Northend' },
    { part_no: 'OF-2002', name: 'Oil Filter', quantity: 3, price: 210, mrp: 280, vendor: 'Mohan' },
    { part_no: '22400M74L00', name: 'Clutch Plate Swift', quantity: 12, price: 1850, mrp: 2400, vendor: 'Northend' },
    // KNOWN to the portal but ZERO stock — the founder's AC-gas case. This is
    // a sale loss, NOT a question for a human.
    { part_no: 'ACG-R134', name: 'AC Gas', quantity: 0, price: 0, mrp: 0, vendor: '' },
  ]);

  // The bot only speaks in groups IT created, so register the test group the
  // same way a real one would be — no whitelist involved.
  require('../src/core/groups').record({
    groupId: 'simgroup-delhi dealers',
    subject: 'Delhi Dealers',
    customer: '919899000888',
  });

  // SEVERAL PHOTOS ARE ONE MESSAGE (29 Sep, live: four screenshots, four
  // replies, one only "senior se confirm karke batata hoon").
  {
    process.env.PHOTO_ALBUM_WAIT_MS = '60';
    const ab = new CustomerBot();
    const asked = [];
    ab.answerRead = async (m, text, att) => (asked.push({ chat: m.chatId, att }), true);
    const mm = (n) => ({ chatId: 'sim-album', from: '919811100077', id: 'p' + n });
    const photo = (lines) => ({ kind: 'photo', lines });
    ab.collectPhoto(mm(1), '', photo([{ item: '22100M83K40', qty: 1 }, { item: '22400M83K02', qty: 1 }]), async () => true, (en) => en);
    ab.collectPhoto(mm(2), '', photo([{ item: '29938434', qty: 5 }]), async () => true, (en) => en);
    ab.collectPhoto(mm(3), '', photo([]), async () => true, (en) => en);
    await new Promise((r) => setTimeout(r, 150));
    const one = asked[0] && asked[0].att;
    check('photos sent together are answered once, every line in one message', asked.length === 1 && one.album === 3 && one.unread === 1 && one.lines.map((l) => l.item).join(',') === '22100M83K40,22400M83K02,29938434');
    check('...and the agent is told to answer them as one list', /Sent 3 PHOTOS together — answer them as ONE list/.test(require('../src/agent/incoming').describeAttachment(one)) && /3\. 29938434 x 5/.test(require('../src/agent/incoming').describeAttachment(one)));
    ab.collectPhoto(mm(4), '', photo([{ item: '37995M79M02', qty: 10 }]), async () => true, (en) => en);
    await new Promise((r) => setTimeout(r, 150));
    check('...a single photo is still answered on its own', asked.length === 2 && !asked[1].att.album && asked[1].att.lines[0].item === '37995M79M02');
    process.env.PHOTO_ALBUM_WAIT_MS = '0';
  }

  // A CHEQUE GIVEN AND NOT YET IN ODOO COUNTS AS PAID ONCE RECEIVED (29 Sep).
  {
    const ch = require('../src/core/cheques');
    portal.setMockCustomers([{ id: 9001, name: 'Cheque Motors', phone: '919811100009', balance: '10000.00', credit_limit: '50000', credit_days: 7 }]);
    portal.setMockPdc({
      balance: { 9001: { balance: '10000.00', customer_outstanding: '10000.00', pdc_amount: '6000.00', balance_is_live: true } },
      cheques: [
        { txn_id: 1, acc_id: 9001, pdc_number: '004512', pdc_amount: '6000.00', cheque_date: '2026-10-02', status: 'deposited', bank_name: 'HDFC' },
        { txn_id: 2, acc_id: 9001, pdc_number: '004499', pdc_amount: '3000.00', cheque_date: '2026-09-01', status: 'rejected', bank_name: 'HDFC' },
        { txn_id: 3, acc_id: 9001, pdc_number: '004400', pdc_amount: '5000.00', cheque_date: '2026-08-01', status: 'cleared', bank_name: 'HDFC' },
      ],
    });
    const pos = await ch.positionOf(9001, { fresh: true });
    check('cheques: a deposited cheque counts, a rejected or cleared one does not', pos.owed === 10000 && pos.chequeAmount === 6000 && pos.afterCheques === 4000 && pos.cheques.length === 1 && pos.failed.length === 1);
    const due = await require('../src/core/payments').dueOf({ buyerId: 9001, name: 'Cheque Motors' });
    check('...what they still owe is Odoo less the cheque', due && due.due === 4000 && due.owed === 10000 && due.chequeAmount === 6000);
    const said = await require('../src/core/customerLookup')._ledgerFor({ id: 9001, name: 'Cheque Motors', balance: '10000.00' }, (en, hi) => hi);
    check('...and the ledger answer says so, cheque by cheque', /baaki ₹4,000/.test(said) && /004512 · ₹6,000/.test(said) && !/004499/.test(said), said);
    // THE HOLD SPELLS IT OUT (29 Sep): total due, the cheque, what is left.
    const pay = require('../src/core/payments');
    const bd = pay.breakdown(due, (en, hi) => en);
    check('...the breakdown says total, cheque and what is still to pay', /Total due: Rs\.10,000/.test(bd) && /Cheque received: Rs\.6,000 \(no\. 004512/.test(bd) && /Still to pay: Rs\.4,000/.test(bd), bd);
    const cb = new CustomerBot();
    const heldOrder = { id: 'ORD-CHQ1', chatId: 'sim-919800000301', lines: [] };
    const hold = await cb.holdForPayment(heldOrder, { buyerId: 9001, name: 'Cheque Motors' }, { customerPhone: '919811100009', agent: 'Krishna Kumar' });
    const toCust = cb.transport.outbox.map((o) => o.text || '').join('\n');
    check('...short of the due: the order is held for the rest only', hold && hold.due === 4000 && hold.owed === 10000 && hold.chequeAmount === 6000 && heldOrder.status === 'awaitingPayment');
    check('...and the customer is shown the cheque was counted and what is left', /cheque mil gaya/i.test(toCust) && /Total baaki: Rs\.10,000/.test(toCust) && /Abhi dena hai: Rs\.4,000/.test(toCust), toCust);
    portal.setMockPdc({
      balance: { 9001: { balance: '10000.00', customer_outstanding: '10000.00', balance_is_live: true } },
      cheques: [{ txn_id: 1, acc_id: 9001, pdc_number: '004512', pdc_amount: '10000.00', cheque_date: '2026-10-02', status: 'verified' }],
    });
    const freeOrder = { id: 'ORD-CHQ2', chatId: 'sim-919800000301', lines: [] };
    const none = await cb.holdForPayment(freeOrder, { buyerId: 9001, name: 'Cheque Motors' });
    check('...covered by the cheque: not held, and the order carries why', none === null && freeOrder.chequeCovered && freeOrder.chequeCovered.chequeAmount === 10000);
    check('...which the news of the order says', /covered by the cheque/.test(cb.chequeCoveredNote(freeOrder, (en) => en)) && /Still to pay: nil/.test(cb.chequeCoveredNote(freeOrder, (en) => en)));

    // The watch first sees the rejected cheque that was already there.
    portal.setMockPdc({ balance: {}, cheques: [{ txn_id: 2, acc_id: 9001, status: 'rejected', pdc_amount: '3000.00' }] });
    const told = [];
    const fakeBot = { transport: { sendText: async (to, text) => told.push([to, text]) } };
    const watch = require('../src/core/chequeWatch');
    check('...a bounce already there when the watch starts is not announced', (await watch.checkOnce(fakeBot)).length === 0 && told.length === 0);
    portal.setMockPdc({ balance: {}, cheques: [{ txn_id: 1, acc_id: 9001, dealer_name: 'Cheque Motors', pdc_number: '004512', pdc_amount: '6000.00', status: 'bounced' }, { txn_id: 2, acc_id: 9001, status: 'rejected', pdc_amount: '3000.00' }] });
    const fresh = await watch.checkOnce(fakeBot);
    check('...a new bounce is told to the staff, once', fresh.length === 1 && told.length >= 1 && /Cheque bounced/.test(told[0][1]) && /004512/.test(told[0][1]) && (await watch.checkOnce(fakeBot)).length === 0);
    portal.setMockPdc({});
    portal.setMockCustomers([]);
  }

  // ONE CONVERSATION PER CUSTOMER IN A GROUP (29 Sep): their own key, sent
  // back to the group, addressed to them.
  {
    const gc = require('../src/core/groupChat');
    const k = gc.memberKey('simgroup-delhi dealers', '919811100001');
    check('group: a member key carries the group', gc.groupOf(k) === 'simgroup-delhi dealers' && gc.groupOf('sim-919811100001') === null && gc.groupOf('919811100001@cloud') === null);
    const got = [];
    const wrapped = gc.wrapTransport({ sendToChat: async (id, text) => got.push([id, text]), other: 1 });
    gc.noteName(k, 'Kalra Motors');
    await wrapped.sendToChat(k, 'BP-1001 stock mein hai');
    await wrapped.sendToChat(k, 'Kalra Motors ji, order ho gaya');
    await wrapped.sendToChat('sim-919811100001', 'a DM');
    check('...a send to it goes to the group, addressed to the customer', got[0][0] === 'simgroup-delhi dealers' && got[0][1] === '*Kalra Motors* — BP-1001 stock mein hai');
    check('...not twice when the reply already names them, and a DM is untouched', got[1][1] === 'Kalra Motors ji, order ho gaya' && got[2][0] === 'sim-919811100001' && got[2][1] === 'a DM' && wrapped.other === 1);
    const route = require('../src/pipeline/route');
    const g = { isGroup: true, chatId: 'some-other-group', from: '919811100001' };
    check('...a group the bot did not create is not answered by default', !route.listensTo(g));
    config.groupsAnswerAll = true;
    check('...unless GROUPS_ANSWER_ALL', route.listensTo(g));
    config.groupsAnswerAll = false;
  }

  const customer = new CustomerBot();
  // THE FLOWS BELOW ARE STAFF TOOLING NOW.
  //
  // A customer's message goes to the agent and nothing else — every reply is
  // written by the model from what its tools return (bots/customerBot,
  // answerCustomer). The command flows this suite drives — orders punched from a
  // list, close matches offered one by one, quantity asks, the account form,
  // approvals, rates — are what STAFF use: the sales team asking for a
  // customer, salesmen punching an SO, the Sales Head approving. So the sim
  // numbers here are treated as staff, and every check below keeps testing
  // that tooling exactly as it was. Section [70] at the end restores the real
  // split and tests the customer path itself: the agent, and only the agent.
  const realIsOperator = customer.isOperator.bind(customer);
  customer.isOperator = () => true;
  const bots = { customer };
  require('../src/core/admin').attach(bots);
  const escalation = require('../src/core/escalation');
  escalation.attach(bots);
  await customer.start();

  const CUST = '919899555001';

  // ---- 1. availability from the portal ----
  console.log('[1] availability check');
  await dm(customer, CUST, 'brake pad available?');
  check('quotes availability from the portal', /available/i.test(lastOut(customer)));
  check('no local stock table is used', store.load().internalStock === undefined);

  // ---- 2. order -> draft ----
  console.log('\n[2] order capture');
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'Brake Pad - 5\nOil Filter - 10');
  const draftMsg = lastOut(customer);
  check('draft created and shown', /Brake Pad x ?5/i.test(draftMsg));
  check('partial line flagged (only 3 of 10 oil filters)', /only 3 available/i.test(draftMsg) && !/rest on order/i.test(draftMsg));

  // ---- 3. modification ----
  console.log('\n[3] in-chat modification');
  await dm(customer, CUST, 'Brake Pad to 8');
  check('quantity updated', /Brake Pad x ?8/i.test(lastOut(customer)));
  await dm(customer, CUST, 'remove oil filter');
  check('line removed', !/Oil Filter/i.test(lastOut(customer)));

  // ---- 4. sale-loss logging ----
  console.log('\n[4] sale loss (the founder\'s AC-gas problem)');
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'AC Gas - 4');
  const lost = inquiries.lostSales(1);
  check('unavailable item recorded as sale loss', lost.some((r) => /ac gas/i.test(r.item)));
  check('customer told it is on order ~1 week', /1 week|on order/i.test(sent(customer)));

  // ---- 5. confirm -> SO punched ----
  console.log('\n[5] confirmation punches the sales order');
  require('../src/core/cartDraft')._testSkip = false;
  customer.transport.outbox.length = 0;
  markAsked('sim-' + CUST);
  await dm(customer, CUST, 'yes');
  // The yes to the cart brings the bot's draft SO first: nothing on the
  // portal until the "haan" to that draft (founder, 17 Oct).
  check('the yes to the cart brings the draft SO first — nothing punched', /Draft SO bhej diya/.test(sent(customer)) && !store.orders().some((o) => o.status === 'confirmed'), sent(customer));
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'yes');
  const confirmMsg = sent(customer);
  check('SO number returned to the customer', /SO-\d+/.test(confirmMsg));
  check('...punched and confirmed in one step', /punch aur confirm ho gaya/i.test(confirmMsg), confirmMsg);
  const order = store.orders().find((o) => o.status === 'confirmed');
  check('order marked confirmed with an SO number', Boolean(order && order.soNumber));
  // Founder, 14 Sep: only what is in stock is punched; the rest is said, never "reserved".
  check('the punch message says nothing about what stayed out', !/reserved|reserve hai|not in stock|stock mein nahi|jitna stock|in the SO for what/i.test(confirmMsg));

  // ---- 5b. stale quote: stock moved between the check and the YES ----
  console.log('\n[5b] stale quote — stock moved before confirm');
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'Brake Pad - 4');
  const draft = orders.findDraft('sim-' + CUST);
  // pretend the quote was given 2 hours ago, and the shelf emptied since
  draft.quotedAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  store.save();
  portal.setMockStock([
    { part_no: 'BP-1001', name: 'Brake Pad', quantity: 1, price: 450, mrp: 600, vendor: 'Northend' },
  ]);
  customer.transport.outbox.length = 0;
  markAsked('sim-' + CUST);
  await dm(customer, CUST, 'yes');
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'yes');
  const staleMsg = lastOut(customer);
  check('customer is told the stock changed', /stock changed/i.test(staleMsg));
  check('new quantity shown', /only 1 available/i.test(staleMsg) && !/rest on order/i.test(staleMsg));
  check('order NOT placed on the refresh message', !/Sales Order number/i.test(staleMsg));
  check('draft still open for a fresh yes', orders.findDraft('sim-' + CUST) !== null);
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'yes'); // now they agree to the figure they were shown
  check('second YES brings a new draft SO of the new figure', /draft so/i.test(sent(customer)));
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'yes');
  check('...and its haan places it', /punch aur confirm ho gaya/i.test(sent(customer)), sent(customer));

  // ---- 5b-ii. No ask, no order ----
  // 12 Sep: the "Confirm karun?" lived in a setTimeout, a deploy restarted
  // the bot, the question never went out, and the customer next "Ok" -
  // meaning "ok, noted" - punched SO 626.
  // ---- 5b-iii. a confirm while another question is open ----
  // 12 Sep: the bot asked "4 items in the order. Confirm sir?", the
  // customer sent a photo, the bot asked "Kaunsi gaadi?" about it, and the
  // customer swipe-replied "Yes confirm" - which was read as the name of a
  // car. The order never went in.
  // ---- 5b-iv. a label read as "number + name" ----
  // 12 Sep: a photo of a Maruti box was read as "11610M55RA1 MOUNTING COMP
  // ENG RH". The name search found 33 matches and the bot asked "Kaunsi
  // gaadi?" - about a part the portal knows perfectly well.
  // ---- 5b-v. the confirm question shows the list ----
  // 12 Sep: "11 items in the order. Confirm sir?" hid four items left over
  // from a list started 19 minutes earlier. The yes bought them (SO 632).
  console.log('\n[5b-v] the confirm question shows what will be ordered');
  await dm(customer, CUST, 'Brake Pad - 2');
  customer.transport.outbox.length = 0;
  await customer.askToConfirmNow({ chatId: 'sim-' + CUST, from: CUST, isGroup: false });
  const askText5 = lastOut(customer);
  check('the question lists the parts, not just a count', /Brake Pad/i.test(askText5) && /confirm/i.test(askText5));
  check('...no bare item count stands in for the list', !/\d+ items? in the order/i.test(askText5));
  check('...and asking is what lets a yes place it', Boolean(orders.findDraft('sim-' + CUST).confirmAskedAt));

  console.log('\n[5b-iv] a label that carries the number AND the name');
  check('the part number is picked out of a longer line', require('../src/core/ai').partNumberIn('11610M55RA1 MOUNTING COMP ENG RH') === '11610M55RA1');
  check('a plain name has none', require('../src/core/ai').partNumberIn('brake pad for swift') === null);
  check('a quantity with its unit is not a part number', require('../src/core/ai').partNumberIn('40pcs') === null);
  customer.transport.outbox.length = 0;
  portal.setMockStock([{ part_no: '16510M65L10', name: 'Oil Filter', quantity: 12, price: 105, mrp: 130, vendor: 'Northend' }]);
  await dm(customer, CUST, '16510M65L10 OIL FILTER ASSY 2');
  check('a label line is priced by its part number', /16510M65L10/i.test(sent(customer)));
  check('...and nobody is asked "Kaunsi gaadi?" about it', !/kaunsi gaadi|which vehicle/i.test(sent(customer)));
  portal.setMockStock([{ part_no: 'BP-1001', name: 'Brake Pad', quantity: 1, price: 450, mrp: 600, vendor: 'Northend' }]);

  console.log('\n[5b-iii] a confirm while Kaunsi gaadi is open');
  const clarify5 = require('../src/core/clarify');
  clarify5.ask('sim-' + CUST, { base: 'brake pad', qty: 1 }, { text: 'Kaunsi gaadi?', key: 'vehicle' });
  check('"wagonr" is read as the answer to it', clarify5.isAnswerTo('sim-' + CUST, 'wagonr'));
  check('"Yes confirm" is NOT', !clarify5.isAnswerTo('sim-' + CUST, 'Yes confirm'));
  check('"haan" is NOT', !clarify5.isAnswerTo('sim-' + CUST, 'haan'));
  check('"cancel" is NOT', !clarify5.isAnswerTo('sim-' + CUST, 'cancel'));
  check('but "haan wagonr" still is', clarify5.isAnswerTo('sim-' + CUST, 'haan wagonr'));
  clarify5.clear('sim-' + CUST);

  console.log('\n[5b-ii] a yes nobody was asked for');
  await dm(customer, CUST, 'Brake Pad - 1');
  const unasked = orders.findDraft('sim-' + CUST);
  check('a fresh draft carries no ask', !unasked.confirmAskedAt);
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'ok');
  check('an unasked ok does NOT place the order', !/Sales Order number/i.test(sent(customer)));
  check('...the bot shows the list and asks instead', /place this order|punch kar dun/i.test(lastOut(customer)));
  check('...and the ask is written on the draft, so a restart cannot lose it', Boolean(orders.findDraft('sim-' + CUST).confirmAskedAt));
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'ok');
  check('the ok AFTER the question places it', /draft so/i.test(sent(customer)));
  await dm(customer, CUST, 'yes');

  // ---- 5b-vi. the draft SO: check it, correct it, confirm it ----
  // Founder, 12 Sep: "maine yes bola to draft SO bhejna tha, phir confirm
  // krvana tha". The order sits on the portal as pending - nothing
  // allocated - until it is called right. A line cannot be taken out of a
  // punched order (PUT is ignored by the portal, tried on 632 and 633), so
  // the order is cancelled and the rest punched again.
  console.log('\n[5b-vi] the draft SO is checked before anything is allocated');
  const soReview6 = require('../src/core/soReview');
  const REV = '919000000266';
  portal.setMockStock([
    { part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'Northend' },
    { part_no: 'OF-2002', name: 'Oil Filter', quantity: 40, price: 210, mrp: 280, vendor: 'Mohan' },
  ]);
  const docs6 = [];
  const hadDoc6 = customer.transport.sendDocument;
  customer.transport.sendDocument = async (chatId, buf, name) => { docs6.push(name); };
  await dm(customer, REV, 'Brake Pad - 2\nOil Filter - 1');
  markAsked('sim-' + REV);
  customer.transport.outbox.length = 0;
  await dm(customer, REV, 'yes');
  check('the yes brings the draft SO of the cart, nothing punched', /Draft SO bhej diya/.test(sent(customer)) && !!orders.findDraft('sim-' + REV), sent(customer));
  check('...as the bot draft PDF', docs6.length === 1 && /^Draft SO /.test(docs6[0]), docs6.join());
  customer.transport.outbox.length = 0;
  await dm(customer, REV, 'nahi');
  check('...the first nahi asks what to change', /kya badalna hai/.test(sent(customer)), sent(customer));
  customer.transport.outbox.length = 0;
  await dm(customer, REV, 'haan');
  check('...haan punches and confirms it in one step', /punch aur confirm ho gaya/.test(sent(customer)), sent(customer));
  await customer.flushAfterReply('sim-' + REV);
  check('...and the confirmed SO document follows', docs6.length === 2 && /^SO /.test(docs6[1]), docs6.join());
  // An SO that would not confirm stays with the old review (core/soReview).
  const punched6 = store.orders().filter((o) => o.soNumber).pop();
  soReview6.open('sim-' + REV, { sentAt: Date.now(), orderIds: String(punched6.soNumber).split(/[,\s]+/), phone: REV, lines: punched6.lines, portalCustomer: punched6.portalCustomer });
  const rev6 = soReview6.get('sim-' + REV);
  check('...and the lines it was punched from are kept, to punch again if needed', !!rev6 && rev6.lines.length === 2);
  // Asked for by name: sent again, and never handed to a person.
  customer.transport.outbox.length = 0;
  await dm(customer, REV, 'pdf mai bhejo');
  check('a PDF asked for is the PDF sent again', docs6.length === 3 && /sahi hai|all good/i.test(sent(customer)));
  check('...and it never becomes a question for a person', !/team ko bata|note kar liya/i.test(sent(customer)));
  const realPdf6 = portal.soPdf;
  portal.soPdf = async () => null;
  customer.transport.outbox.length = 0;
  await dm(customer, REV, 'pdf bhej do');
  // The Odoo SO print only exists once the order reaches billing (order 641,
  // 12 Sep: confirmed, no SO for ten minutes). Until then the bill is the
  // document, if there is one.
  check('with no SO print, the bill goes instead', docs6.length === 4 && /^Bill /.test(docs6[3]) && /bill hai|that is the bill/i.test(sent(customer)));
  const realBill6 = portal.invoicePdf;
  portal.invoicePdf = async () => null;
  customer.transport.outbox.length = 0;
  await dm(customer, REV, 'pdf bhej do');
  check('with neither, it says what is true and sends nothing', /billing tak pahunchne par|reaches billing/i.test(sent(customer)) && docs6.length === 4);
  portal.invoicePdf = realBill6;
  portal.soPdf = realPdf6;
  const first6 = rev6.orderIds[0];
  portal._setMockOrderLines(String(first6).replace(/[^0-9]/g, ''), [
    { part_no: 'BP-1001', quantity: 2, dealer_id: 23, price: 450, tat_days: 0 },
    { part_no: 'OF-2002', quantity: 1, dealer_id: 23, price: 210, tat_days: 0 },
  ]);
  customer.transport.outbox.length = 0;
  await dm(customer, REV, '2 hata do');
  check('an item named by its number is taken out', /OF-2002/.test(sent(customer)));
  const rev6b = soReview6.get('sim-' + REV);
  check('...the punched order is replaced, not edited', !!rev6b && rev6b.orderIds[0] !== first6);
  check('...and only what is left is punched again', !!rev6b && rev6b.lines.length === 1 && /BP-1001/i.test(rev6b.lines[0].partNo || rev6b.lines[0].item));
  check('...with a fresh draft SO to check', /draft so/i.test(sent(customer)) && docs6.length === 5);
  customer.transport.outbox.length = 0;
  await dm(customer, REV, 'haan');
  check('the yes on the draft SO confirms it', /confirm ho gaya|confirmed/i.test(sent(customer)));
  check('...and the CONFIRMED SO document follows it', docs6.length === 6 && /^SO /.test(docs6[5]));
  check('...and the draft is closed', !soReview6.get('sim-' + REV));

  // A draft the customer turns down is taken back, not left on the portal.
  portal._setMockOrderLines('701', [{ part_no: 'BP-1001', quantity: 1, dealer_id: 23, price: 450, tat_days: 0 }]);
  soReview6.open('sim-' + REV, { orderIds: ['701'], phone: REV });
  customer.transport.outbox.length = 0;
  await dm(customer, REV, 'cancel');
  // 30 Sep, live, Ronak: a "Nhi" meant for "aur kuch chahiye?" deleted SO
  // 1630 from the portal. A cancel is asked once, naming the SO.
  check('a cancel is asked before the order is deleted, naming the SO', /SO 701 portal se cancel kar dun|Cancel SO 701\?/.test(sent(customer)) && !!soReview6.get('sim-' + REV), sent(customer));
  customer.transport.outbox.length = 0;
  await dm(customer, REV, 'haan');
  check('...and "haan" takes the order back', /cancel kar diya|cancelled/i.test(sent(customer)), sent(customer));
  check('...and closes the draft', !soReview6.get('sim-' + REV));
  // A bare "nahi", then "nahi" to the cancel question: the SO stays.
  soReview6.open('sim-' + REV, { orderIds: ['702'], phone: REV, customerName: 'Mehta Auto Store' });
  customer.transport.outbox.length = 0;
  await dm(customer, REV, 'Nhi');
  await dm(customer, REV, 'nahi');
  check('"Nhi" alone deletes nothing; "nahi" to "cancel kar dun?" keeps SO 702', !!soReview6.get('sim-' + REV) && !/cancel kar diya/i.test(sent(customer)) && /waise hi rahega|stays as it is/.test(sent(customer)), sent(customer));
  soReview6.clear('sim-' + REV);
  customer.transport.sendDocument = hadDoc6;
  portal.setMockStock([{ part_no: 'BP-1001', name: 'Brake Pad', quantity: 1, price: 450, mrp: 600, vendor: 'Northend' }]);

  // ---- 5b-vii. the portal refusing to punch ----
  // A credit hold is not a breakdown: the customer hears what it is, and
  // the people who can clear it are actually told (core/punchRefused).
  console.log('\n[5b-vii] an order the portal refuses on credit');
  require('../src/core/cartDraft')._testSkip = true;
  const BLOCKED = '919000000267';
  const realConfirm7 = portal.confirm;
  portal.confirm = async () => {
    const e = new Error('Dealer Portal POST /purchase-orders/confirm -> HTTP 409');
    e.status = 409;
    e.body = {
      detail: {
        message: 'Customer credit control blocked order confirmation.',
        credit_control: { allowed: false, block_reasons: ['ONE_DAY_OPEN_EXPOSURE'], account_id: 8191, account_name: 'Mock Customer' },
      },
    };
    throw e;
  };
  // Account 8191 on 12 Sep: blocked, and yet nothing owed - one order was
  // already open on a 1-day credit term. The portal is asked, not guessed.
  portal._setMockCredit({
    allowed: false,
    block_reasons: ['ONE_DAY_OPEN_EXPOSURE'],
    account_id: 8191, account_name: 'Mock Customer',
    credit_days: 1, credit_limit: 100000,
    open_invoice_residual: 0, net_receivable_amount: 0, uncovered_overdue_amount: 0,
    pending_invoices: [], overdue_invoices: [],
    pipeline_order_amount: 1688.58,
    pipeline_orders: [{ portal_order_id: 633, odoo_so_name: '235954', amount: 1688.58 }],
    available_credit_after_pdc: 98311.42,
    configuration_blocked: false, credit_days_blocked: false, single_order_blocked: true, credit_limit_blocked: false,
  });
  const alerts7 = [];
  const hadText7 = customer.transport.sendText;
  customer.transport.sendText = async (to, text) => { alerts7.push({ to, text }); };
  await dm(customer, BLOCKED, 'Brake Pad - 1');
  await markDrafted('sim-' + BLOCKED);
  customer.transport.outbox.length = 0;
  await dm(customer, BLOCKED, 'yes');
  check('the customer hears one short line, and no reason at all', /system order accept nahi|system is not taking/i.test(sent(customer)) && !/credit/i.test(sent(customer)));
  check('...no SO number is invented', !/SO-/.test(sent(customer)));
  check('...the admins are really told, with the reason', alerts7.length === config.adminNumbers.length && /already open/i.test(alerts7[0].text));
  check('...and that nothing is owed, so nobody chases the customer for money', /Owed: nothing/.test(alerts7[0].text) && /633 . SO 235954/.test(alerts7[0].text));
  check('...and it only says the team is on it because the team was', /team dekh rahi|team is on it/i.test(sent(customer)));
  check('...and it never asks a customer who owes nothing to clear a payment', !/pending|clear/i.test(sent(customer)));
  check('...the draft is kept, so a yes after it is cleared still works', !!orders.findDraft('sim-' + BLOCKED));
  // The other kind: money really is pending. Then it IS the customer to
  // ask - the same thing the team says on the phone.
  alerts7.length = 0;
  portal._setMockCredit({
    allowed: false,
    block_reasons: ['OVERDUE_INVOICES'],
    account_id: 8191, account_name: 'Mock Customer',
    credit_days: 1, credit_limit: 100000,
    open_invoice_residual: 43500, net_receivable_amount: 43500, uncovered_overdue_amount: 43500,
    pending_invoices: [{ name: 'CT-1' }], overdue_invoices: [{ name: 'CT-1', amount: 43500 }],
    pipeline_order_amount: 0, pipeline_orders: [],
    available_credit_after_pdc: 56500,
    configuration_blocked: false, credit_days_blocked: false, single_order_blocked: false, credit_limit_blocked: true,
  });
  customer.transport.outbox.length = 0;
  await markDrafted('sim-' + BLOCKED);
  await dm(customer, BLOCKED, 'yes');
  check('a customer who really owes money is told so, plainly', /pichhla payment.*pending|payment is still pending/i.test(sent(customer)));
  check('...with what happens next, and no lecture', /clear hote hi laga dunga|place it right away/i.test(sent(customer)));
  check('...and the admins get the figure', /43,500/.test(alerts7[0].text) && /payment pending/i.test(alerts7[0].text));
  alerts7.length = 0;
  portal._setMockCredit(null);
  portal.confirm = async () => { throw new Error('Dealer Portal POST /purchase-orders/confirm -> HTTP 500 upstream'); };
  customer.transport.outbox.length = 0;
  await markDrafted('sim-' + BLOCKED);
  await dm(customer, BLOCKED, 'yes');
  check('any other refusal reads the same to the customer, and still reaches a person', /system order accept nahi|system is not taking/i.test(sent(customer)) && alerts7.length > 0);
  // 28 Sep, founder: "if order punch reject it also show that" - on the
  // dashboard, whichever path punched it (this one: straight from the chat,
  // so the order stays a draft).
  {
    const draft7 = orders.findDraft('sim-' + BLOCKED);
    check('a refused punch is kept on the order, with why', draft7 && draft7.punchRefused && /portal refused/.test(draft7.punchRefused.why), JSON.stringify(draft7 && draft7.punchRefused));
    const dash7 = await require('../src/core/dashboardData').buildLive().catch((e) => ({ error: String(e.message) }));
    const row7 = ((dash7 && dash7.orders) || []).find((o) => draft7 && o.id === draft7.id);
    check('...and the dashboard shows it as refused by portal, with the reason', row7 && row7.status === 'refused by portal' && /portal refused/.test(row7.note || ''), JSON.stringify(row7 || dash7.error));
    check('...counted on the Orders card', dash7.summary && dash7.summary.orders.refused >= 1, JSON.stringify(dash7.summary && dash7.summary.orders));
  }
  customer.transport.sendText = hadText7;
  portal.confirm = realConfirm7;

  // 29 Sep, founder: "whatever agent do for customer and it get approved or
  // decline send msg to both that agent and customer".
  console.log('\n[5b-vii-b] an agent\'s order or account declined: agent AND customer told');
  {
    const AG = '919000000281';
    const CU = '919000000282';
    const o9 = orders.getOrCreateDraft('sim-' + AG, 'Decline Test');
    o9.lines = [{ item: '16510M65L10', partNo: '16510M65L10', qty: 1, source: 'available', available: 5 }];
    o9.status = 'approval';
    o9.requestedBy = AG;
    o9.portalCustomer = { buyerId: 1, name: 'Decline Test Motors', phone: CU };
    require('../src/store').save();
    const chatOfWas9 = customer.customerChatOf;
    customer.customerChatOf = () => 'sim-' + CU;
    customer.transport.outbox.length = 0;
    try {
      await customer.decideOrder({ from: '919999492550', chatId: 'sim-919999492550' }, { yes: false, requestId: String(o9.id).toUpperCase() }, async () => true, (en, hi) => hi);
      const toAg = customer.transport.outbox.filter((o) => String(o.to).includes(AG)).map((o) => o.text).join('\n');
      const toCu = customer.transport.outbox.filter((o) => String(o.to).includes(CU)).map((o) => o.text).join('\n');
      check('an agent\'s order declined: the agent is told', /approve nahi kiya|not approved/i.test(toAg), toAg);
      check('...and the customer too, kindly', /approve nahi ho paya|could not be approved/i.test(toCu) && /(maaf|sorry)/i.test(toCu), toCu);
    } finally {
      customer.customerChatOf = chatOfWas9;
    }
    // An account an agent opened, declined.
    const cc9 = require('../src/core/customerCreate');
    const form9 = { chatId: 'sim-' + AG, byName: 'Shubham', answers: { requestId: 'WA-DECL9', phone: CU, name: 'DECLINE TEST MOTORS', businessType: 'retailer' } };
    cc9.park(form9);
    customer.transport.outbox.length = 0;
    await customer.decideNewCustomer({ from: '919999492550', chatId: 'sim-919999492550' }, { yes: false, requestId: 'WA-DECL9' }, async () => true, (en, hi) => hi);
    const toAg9 = customer.transport.outbox.filter((o) => String(o.to).includes(AG)).map((o) => o.text).join('\n');
    const toCu9 = customer.transport.outbox.filter((o) => String(o.to).includes(CU)).map((o) => o.text || '').join('\n');
    check('an agent\'s account request declined: the agent is told', /approve nahi kiya|not approved/i.test(toAg9) && /WA-DECL9/.test(toAg9), toAg9);
    check('...and the customer too', /jaankari chahiye|more information/i.test(toCu9), toCu9);
  }

  // 29 Sep, founder: an agent's customer whose approval never reached Arun
  // Sir (no message from him in 24 h) shows as pending on the dashboard and
  // goes to him when he writes; a created account's details go to Tez Expert.
  console.log('\n[5b-vii-c] an account approval that never reached the approver; the new customer to Tez Expert');
  {
    const cfgC = require('../src/config').creation;
    const apprWasC = cfgC.accountApprovers;
    const ARUN = '919773900582';
    cfgC.accountApprovers = { [ARUN]: 'Arun Sir' };
    const cc = require('../src/core/customerCreate');
    const dw = require('../src/core/deliveryWatch');
    const formC = { chatId: 'sim-919000000291', byName: 'Nirmal', answers: { requestId: 'WA-UNDEL1', phone: '919000000292', name: 'UNDELIVERED MOTORS', businessType: 'retailer', gstNo: '08AAPCR8256F1ZU', city: 'Jaipur', state: 'Rajasthan', address: 'Mansarovar' } };
    cc.park(formC);
    // As finishNewCustomer records it when the form goes for approval.
    require('../src/core/approvalLog').record({ kind: 'account', id: 'WA-UNDEL1', event: 'requested', by: 'Nirmal', ...require('../src/core/approvalLog').accountFacts(formC.answers) });
    try {
      dw.markUndelivered('WA-UNDEL1', ARUN, 'no message from the approver in 24 hours');
      const rowC = require('../src/core/dashboardData').build().customers.find((c) => c.id === 'WA-UNDEL1');
      check('the dashboard shows it pending, and that it never reached Arun Sir', rowC && rowC.status === 'waiting for approval' && rowC.approvalNotDelivered === 'Arun Sir' && /not delivered to Arun Sir/.test(rowC.note || ''), JSON.stringify(rowC));
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ id: 'wamid.arun-hi', from: ARUN, chatId: 'sim-' + ARUN, isGroup: false, body: 'Hi', mediaType: 'chat' });
      const toArun = customer.transport.outbox.filter((o) => String(o.to).includes(ARUN)).map((o) => o.text || '').join('\n');
      check('when Arun Sir writes, the request that never reached him is sent to him', /UNDELIVERED MOTORS|WA-UNDEL1/.test(toArun) && /pehle pahunch nahi paya|could not be delivered earlier/i.test(toArun), toArun.slice(0, 300));
      const rowC2 = require('../src/core/dashboardData').build().customers.find((c) => c.id === 'WA-UNDEL1');
      check('...and the dashboard no longer says it never reached him', rowC2 && !rowC2.approvalNotDelivered, JSON.stringify(rowC2));
      customer.transport.outbox.length = 0;
      const told = await customer.tellAccountCreatedTeam(formC, { username: 'undelivered_motors' }, 'Arun Sir');
      const toAlam = customer.transport.outbox.filter((o) => String(o.to).includes('919217030408')).map((o) => o.text || '').join('\n');
      const toShubham = customer.transport.outbox.filter((o) => String(o.to).includes('919122781913')).map((o) => o.text || '').join('\n');
      check('a created customer\'s details go to Alam ji and Shubham Kumar', told === 2 && /New customer created/.test(toAlam) && /New customer created/.test(toShubham), JSON.stringify(customer.transport.outbox.map((o) => o.to)));
      check('...with the details: name, GSTIN, address, portal login, who opened and who approved', /UNDELIVERED MOTORS/.test(toAlam) && /08AAPCR8256F1ZU/.test(toAlam) && /Jaipur/.test(toAlam) && /undelivered_motors/.test(toAlam) && /Nirmal/.test(toAlam) && /Arun Sir/.test(toAlam), toAlam);
      // 29 Sep, live: WhatsApp refused Alam ji's copy (no window, no billing).
      const alamMsg = customer.transport.outbox.find((o) => String(o.to).includes('919217030408') && /New customer created/.test(o.text || ''));
      // Founder, 5 Oct: a bold heading saying what to do with it, and who opened it.
      check('...headed in bold "CREATE THIS CUSTOMER ON TEZ ERP", with who opened it', Boolean(alamMsg) && /^\*CREATE THIS CUSTOMER ON TEZ ERP\*/.test(alamMsg.text) && /Agent name: /.test(alamMsg.text), alamMsg && alamMsg.text);
      await dw.onFailed(customer, { id: alamMsg && (alamMsg.id || alamMsg.wamid), to: '919217030408', code: 131047, why: 'Re-engagement message' });
      check('a notice WhatsApp refused is kept for that person', dw.undeliveredFor('notice:WA-UNDEL1').includes('919217030408'), JSON.stringify(dw.allUndelivered()));
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ id: 'wamid.alam-hi', from: '919217030408', chatId: 'sim-919217030408', isGroup: false, body: 'Hi', mediaType: 'chat' });
      const again = customer.transport.outbox.filter((o) => String(o.to).includes('919217030408')).map((o) => o.text || '').join('\n');
      check('...and sent to them the moment they write', /New customer created/.test(again) && /UNDELIVERED MOTORS/.test(again) && /(pahunch nahi paya|could not deliver)/i.test(again), again.slice(0, 200));
      check('...only once', !dw.undeliveredFor('notice:WA-UNDEL1').includes('919217030408'));
    } finally {
      cc.unpark('WA-UNDEL1');
      dw.delivered('WA-UNDEL1', ARUN);
      cfgC.accountApprovers = apprWasC;
    }
  }

  // 28 Sep, founder: an order punched and then CANCELLED on the portal (by the
  // Super Admin) - the customer and the salesman are told, and the dashboard
  // shows it.
  console.log('\n[5b-viii] an order cancelled on the portal after the punch');
  {
    const cw = require('../src/core/cancelWatch');
    const AGENT8 = '919000000268';
    const CUSTP8 = '919000000269';
    const mk = (chat, hoursAgo, so, byAgent) => {
      const o = orders.getOrCreateDraft(chat, 'Cancel Test');
      o.lines = [{ item: '16510M65L10', partNo: '16510M65L10', qty: 2, source: 'available', available: 5 }];
      o.status = 'confirmed';
      o.soNumber = so;
      o.placed = [{ soNumber: so }];
      o.confirmedAt = new Date(Date.now() - hoursAgo * 3600e3).toISOString();
      o.portalCustomer = { buyerId: 1, name: 'Cancel Test Motors', phone: CUSTP8 };
      if (byAgent) o.requestedBy = AGENT8;
      require('../src/store').save();
      return o;
    };
    const fresh8 = mk('sim-' + AGENT8, 1, '9901', true);
    const old8 = mk('sim-919000000270', 24 * 5, '9902', false);
    const orderWas8 = portal.order;
    const chatOfWas8 = customer.customerChatOf;
    customer.customerChatOf = (o) => (o.requestedBy ? 'sim-' + CUSTP8 : null);
    portal.order = async (id) => ({ order_id: id, status: 'cancelled', do_status: 'cancelled' });
    customer.transport.outbox.length = 0;
    try {
      const found8 = await cw.checkOnce(customer);
      check('an order cancelled on the portal after the punch is found and marked', fresh8.portalCancelled && fresh8.portalCancelled.so === '9901' && found8.some((f) => f.id === fresh8.id), JSON.stringify(found8));
      const toAgent8 = customer.transport.outbox.filter((o) => String(o.to).includes(AGENT8)).map((o) => o.text).join('\n');
      const toCust8 = customer.transport.outbox.filter((o) => String(o.to).includes(CUSTP8)).map((o) => o.text).join('\n');
      check('...the salesman is told it will not be supplied', /cancel/i.test(toAgent8) && /9901/.test(toAgent8), toAgent8);
      check('...and so is the customer, warmly, with the parts', /cancel/i.test(toCust8) && /16510M65L10/.test(toCust8) && /(maaf|sorry)/i.test(toCust8), toCust8);
      check('an older one is marked for the dashboard, but nobody is messaged about it', old8.portalCancelled && old8.portalCancelled.told === 0 && !customer.transport.outbox.some((o) => String(o.to).includes('919000000270')));
      customer.transport.outbox.length = 0;
      check('...and nobody is told twice', (await cw.checkOnce(customer)).length === 0 && customer.transport.outbox.length === 0);
      const dash8 = require('../src/core/dashboardData').build();
      const row8 = dash8.orders.find((o) => o.id === fresh8.id);
      check('the dashboard shows it as cancelled on portal, not placed', row8 && row8.status === 'cancelled on portal' && dash8.summary.orders.cancelled >= 2, JSON.stringify(row8));
    } finally {
      portal.order = orderWas8;
      customer.customerChatOf = chatOfWas8;
      orders.cancel(fresh8);
      orders.cancel(old8);
    }
  }

  // ---- 5c. GROUP safety: only the customer's unmistakable YES orders ----
  console.log('\n[5c] group — staff are not customers, filler words do not confirm');
  const STAFF = '919800000777';
  const GCUST = '919899000888';
  customer.transport.outbox.length = 0;
  await group(customer, STAFF, 'Brake Pad - 5');
  check('staff message in group is ignored (no draft, no reply)', customer.transport.outbox.length === 0);
  await group(customer, GCUST, 'Brake Pad - 5');
  check('customer message in group creates a draft', /Brake Pad x ?5/i.test(lastOut(customer)));
  customer.transport.outbox.length = 0;
  await group(customer, STAFF, 'yes');
  check('staff "yes" does NOT confirm the customer\'s order', !/Sales Order number/i.test(sent(customer)));
  await group(customer, GCUST, 'ok');
  check('customer "ok" (filler) does NOT confirm in a group', !/Sales Order number/i.test(sent(customer)));
  await group(customer, GCUST, 'thik hai');
  check('customer "thik hai" does NOT confirm in a group', !/Sales Order number/i.test(sent(customer)));
  await group(customer, GCUST, 'yes');
  // In a group the bot never nudges, so the first yes brings the question.
  check('a group yes brings the question first', /place this order|punch kar dun/i.test(lastOut(customer)));
  customer.transport.outbox.length = 0;
  await group(customer, GCUST, 'yes');
  check('customer explicit "yes" DOES place it in a group', /punch aur confirm ho gaya|SO-\d+/i.test(sent(customer)));

  // ---- 5c. REAL customer message formats ----
  // Har line seedhe Kalra Motor / Car Place Noida / Lagan Motors ki
  // WhatsApp chat se uthayi hui hai. Yeh regression guard hai — customer
  // aise hi likhte hain, aur parser inhe todna nahi chahiye.
  console.log('\n[5c] asli chats ke message formats');
  const ai = require('../src/core/ai');
  const formats = [
    ['57611M68P00 1', [['57611M68P00', 1]]],
    ['43401m68p01 2', [['43401m68p01', 2]]],                       // lowercase
    ['10pcs timing seal 16141M68K00', [['16141M68K00', 10]]],      // qty pehle
    ['10pcs dicky latch dzire 82500M75L00', [['82500M75L00', 10]]],
    ['Bill no. 2565', []],                                          // bill, order nahi
    ['Send 4pc', []],
    ['Jai mata di ram ram ji', []],                                 // greeting
  ];
  // Conversation must NEVER become a part lookup. This exact message once
  // made the bot search the portal for "nhi ye batao".
  const chat = await ai.parseCustomerMessage('Available hai ki nhi ye batao', []);
  check('plain conversation is not looked up as a part', chat.noPart === true && (chat.items || []).length === 0);
  let fmtOk = 0;
  for (const [msg, want] of formats) {
    const p = await ai.parseCustomerMessage(msg, []);
    const got = [...(p.lines || []), ...(p.items || []).map((i) => ({ item: i, qty: 1 }))];
    const norm = (x) => String(x).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const ok =
      got.length === want.length &&
      want.every(([part, q], i) => norm(got[i].item) === norm(part) && got[i].qty === q);
    if (ok) fmtOk++;
    else console.log(`      MISMATCH ${JSON.stringify(msg)} -> ${JSON.stringify(got)}`);
  }
  check(`real chat formats parsed correctly (${fmtOk}/${formats.length})`, fmtOk === formats.length);

  // ---- 5d. photo caption carries the quantity ----
  // Kalra Motor chat: customer sends a picture of the part, caption is just
  // "2pc" / "3pise". The part is in the image, the number in the caption.
  console.log('\n[5d] photo + caption');
  const png = fs.readFileSync(path.join(__dirname, 'fixtures', 'test_order.png')).toString('base64');
  // What the reader gives back for THIS fixture, recorded from the real thing
  // while it still existed: "Brake Pad - 5 / Oil Filter - 10 / Air Filter - 2".
  // Vision reads the same picture in production; here it is pinned so the
  // result cannot depend on a key, a network, or which machine this runs on.
  const ai5d = require('../src/core/ai');
  const readWas5d = ai5d.parseOrderImage;
  ai5d.parseOrderImage = async () => [
    { item: 'Brake Pad', qty: 5 },
    { item: 'Oil Filter', qty: 10 },
    { item: 'Air Filter', qty: 2 },
  ];
  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({
    from: CUST, chatId: 'sim-' + CUST, chatName: '', isGroup: false,
    body: '3pise', hasMedia: true, mediaType: 'image',
    mediaBase64: png, mediaMime: 'image/png',
  });
  const photoMsg = lastOut(customer);
  check('photo read into an order', /Your order from the photo/i.test(photoMsg));
  // This fixture's image ALREADY carries quantities ("Brake Pad - 5"), so the
  // caption must NOT overwrite them — a number the customer wrote inside the
  // picture beats a loose one in the caption.
  check('image quantities win over the caption', /Brake Pad x ?5/i.test(photoMsg) || /Brake Pad\n\s*Qty 5/i.test(photoMsg));
  ai5d.parseOrderImage = readWas5d;
  // And the caption-only path is unit-tested directly:
  check('bare caption quantities parsed', ai.bareQty('3pise') === 3 && ai.bareQty('2pc') === 2 && ai.bareQty('Ye hai ji') === null);

  // ---- 6. two-status rule ----
  console.log('\n[6] status replies (founder: only TWO statuses)');
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'order kahan hai');
  const st = lastOut(customer);
  check('no vendor-leg detail leaks to the customer', !/vendor|invoiced|in_transit|billed/i.test(st));
  // Later sections added more orders to this same chat, and orderStatus
  // reports the LATEST non-cancelled one — so mark exactly that.
  const latest = [...store.orders()].reverse().find((o) => o.chatId === 'sim-' + CUST && o.status !== 'cancelled');
  latest.status = 'packed';
  store.save();
  await dm(customer, CUST, 'status');
  check(
    'packed status reported',
    /packed and ready for dispatch|pack ho gaya hai, dispatch ke liye taiyar/i.test(lastOut(customer))
  );

  // ---- 7. escalation learns permanently ----
  console.log('\n[7] escalation is asked ONCE, then learned forever');
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'clutch set dzire petrol - 2');
  const askedText = sent(customer);
  check('helper was asked', askedText.includes('Question *#'));
  // read the real escalation id rather than assuming it is E1
  const eid = (askedText.match(/\*#(\d+)\*/) || [])[1];
  check('escalation id captured', Boolean(eid));
  // helper answers with the real part number
  await dm(customer, '917004130460', `E${eid} 22400M74L00`);
  check('answer learned permanently', knowledge.lookupAlias('clutch set dzire petrol') === '22400M74L00');

  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'clutch set dzire petrol - 3');
  check('same question NOT escalated again', !sent(customer).includes('Question *#'));
  check('answered straight from memory', /Clutch Plate Swift|confirm/i.test(sent(customer)));

  // The customer must never be left staring at an empty chat. A message whose
  // every line went to a human used to produce no reply at all — the helper
  // was being asked in the background and the customer saw nothing.
  console.log('\n[7b] a customer is never left in silence');
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'gadi ka wo wala part - 1');
  check('unresolvable item still gets an answer', customer.transport.outbox.length > 0);
  check('name lookup is attempted before giving up', availability.isNameQuery('brake pad') === true);
  check('a part number is not sent to the name search', availability.isNameQuery('13780M68P01') === false);

  // ---- 6c. the master switch actually stops a real order ----
  // Every stray "yes" during live testing created an order someone had to
  // cancel by hand. The switch is checked before the portal is touched, so
  // there is no path from a customer message to a real order while it is off.
  console.log('\n[6c] ORDER_CONFIRM_ENABLED master switch');
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'Brake Pad - 2');
  const switchDraft = orders.findDraft('sim-' + CUST);
  config.dealerPortal.confirmEnabled = false;
  const blocked = await orders.confirm(switchDraft);
  check('confirm is refused while the switch is off', blocked.blocked === true);
  check('the draft is kept, not cancelled', orders.findDraft('sim-' + CUST) !== null);
  check('no SO number was issued', !switchDraft.soNumber);
  customer.transport.outbox.length = 0;
  await markDrafted('sim-' + CUST);
  await dm(customer, CUST, 'yes');
  check(
    'customer gets an acknowledgement, not an SO',
    !/SO-\d+/.test(lastOut(customer)) && /noted your order|order note kar liya/i.test(lastOut(customer))
  );
  config.dealerPortal.confirmEnabled = true; // back on for the rest of the run

  // ---- 6b. the confirm response is read the way the portal actually sends it ----
  // The portal replies {primary_order:{order_id}}. Reading only top-level
  // so_number/order_number/id found nothing and threw, so the customer was told
  // "our system did not accept it" for orders that had in fact been created —
  // three of them existed in the portal before this was caught.
  console.log('\n[6b] confirm response shape');
  const readConfirm = require('../src/integrations/dealerPortal')._readConfirmResponse;
  check(
    'order number is read from primary_order.order_id',
    readConfirm({ primary_order: { order_id: 20800001, status: 'confirmed' } }).soNumber === '20800001'
  );
  check(
    'falls back to a top-level order number',
    readConfirm({ so_number: 'SO-123' }).soNumber === 'SO-123'
  );
  check(
    'the unallocated order is reported too',
    readConfirm({ primary_order: { order_id: 1 }, unallocated_order: { order_id: 2 } }).unallocatedOrderId === 2
  );
  check('odoo sync status is carried back', readConfirm({ primary_order: { order_id: 1 }, odoo_sync_status: 'linked' }).odooSyncStatus === 'linked');
  let threw = '';
  try {
    readConfirm({ weird: 1, shape: 2 });
  } catch (e) {
    threw = e.message;
  }
  check('an unrecognised response names its own keys', /weird,shape/.test(threw));

  // ---- 7g. the part number written INSIDE the description ----
  // Customers write "wiper bottel pipe 38402M72R00". Sending that whole phrase
  // to the portal as a part number found nothing, so 60 of 74 escalations in
  // one replay were questions a person had no reason to be asked.
  console.log('\n[7g] part numbers embedded in the customer\'s words');
  check('number is taken out of the description', availability.extractPartNo('wiper bottel pipe 38402M72R00') === '38402M72R00');
  check('a trailing pack suffix is kept', availability.extractPartNo('hendal 82802M81A60-5pk') === '82802M81A60-5pk');
  check('a model year is not mistaken for a part', availability.extractPartNo('rear shocker swift 2025 model 41800m75t00') === '41800m75t00');
  check('a quantity prefix does not confuse it', availability.extractPartNo('10pcs dicky latch dzire 82500M75L00') === '82500M75L00');
  check('a pure description yields nothing', availability.extractPartNo('xuv 300 parts') === null);
  check('a plain name yields nothing', availability.extractPartNo('brake pad') === null);

  // ---- 7f. the four things that made it read like a machine ----
  console.log('\n[7f] conversation quality');
  const clarify2 = require('../src/core/clarify');

  // (a) the same label read twice, one character apart, must not put
  //     two lines in the cart once the portal has named them the same part.
  const dupOrder = { id: 'ORD-DUP', lines: [] };
  orders.addLines(dupOrder, [{ item: '17521m52TOO', partNo: '17521M52T00', qty: 10, source: 'unavailable', available: 0 }], { replace: true });
  orders.addLines(dupOrder, [{ item: '17521M52T00', partNo: '17521M52T00', qty: 10, source: 'unavailable', available: 0 }], { replace: true });
  check('the same part read two ways stays ONE line', dupOrder.lines.length === 1);

  // (b) eight unidentified items must be one message, not eight.
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'zzz alpha bracket - 1\nzzz beta bracket - 1\nzzz gamma bracket - 1');
  const beforeFlood = customer.transport.outbox.length;
  await new Promise((r) => setTimeout(r, 1800));
  const floodMsgs = customer.transport.outbox.slice(beforeFlood).filter((o) => /confirm nahi ho paye?/i.test(o.text || ''));
  check('unidentified items are answered in ONE message', floodMsgs.length <= 1);

  // (c) the same question is never asked twice in a row.
  clarify2.ask('sim-q', { base: 'brake pad' }, { facet: 2, text: 'Thoda aur detail bata dijiye?' });
  check('a repeated question is recognised', clarify2.alreadyAsked('sim-q', 'Thoda aur detail bata dijiye?') === true);
  check('a different question is not', clarify2.alreadyAsked('sim-q', 'Kaunsi gaadi?') === false);

  // (d) an item the portal could not resolve is not put in the cart, because
  //     the customer cannot buy it — that is how one cart reached 14 items.
  const cartBefore = (orders.findDraft('sim-' + CUST) || { lines: [] }).lines.length;
  await dm(customer, CUST, 'zzz delta bracket - 1');
  const cartAfter = (orders.findDraft('sim-' + CUST) || { lines: [] }).lines.length;
  check('unresolvable items never enter the cart', cartAfter === cartBefore);

  // ---- 7d. helper answers by REPLYING, with several questions open ----
  // This is how the sales desk actually answers: swipe-to-reply on the bot's
  // question and type just the part number. No "E7" prefix, and two or three
  // questions open at once — which the prefix-only parser could not resolve.
  console.log('\n[7d] helper replies by quoting, no E-prefix');
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, '68P clatch wier - 5');
  await dm(customer, CUST, '74L clutch wier - 5');
  const asks = customer.transport.outbox.filter((o) => (o.text || '').includes('Question *#'));
  check('two questions are open at once', asks.length === 2);

  const askA = asks[0];
  const askB = asks[1];
  const idA = (askA.text.match(/\*#(\d+)\*/) || [])[1];
  const idB = (askB.text.match(/\*#(\d+)\*/) || [])[1];

  // answer the SECOND one first, by quoting it — order must not matter
  await customer.transport.injectIncoming({
    from: config.escalationNumber,
    chatId: 'sim-' + config.escalationNumber,
    isGroup: false,
    body: '23710M74L00',
    contextId: askB.id,
    mediaType: 'chat',
  });
  check('quoted reply is matched to the right question', knowledge.lookupAlias('74L clutch wier') === '23710M74L00');
  check('the other question is untouched', knowledge.lookupAlias('68P clatch wier') === null);

  await customer.transport.injectIncoming({
    from: config.escalationNumber,
    chatId: 'sim-' + config.escalationNumber,
    isGroup: false,
    body: '23710M68P21',
    contextId: askA.id,
    mediaType: 'chat',
  });
  check('second quoted reply is matched too', knowledge.lookupAlias('68P clatch wier') === '23710M68P21');
  check('both escalations were distinct', idA !== idB);

  // ---- 7e. a LATE answer is still learned ----
  // The helper often answers well after the customer has been told we could
  // not confirm in time. Dropping the question at the timeout threw that
  // answer away, so the same part went to a human again the next day — the
  // exact opposite of "ask once, know forever".
  console.log('\n[7e] a late helper answer is still learned');
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'rear bumper bracket baleno - 2');
  const lateAsk = customer.transport.outbox.find((o) => (o.text || '').includes('Question *#'));
  check('helper was asked', Boolean(lateAsk));
  const lateId = (lateAsk.text.match(/\*#(\d+)\*/) || [])[1];

  // the 5-minute fallback fires: customer is told, question stays open
  await escalation._testTimeout(Number(lateId));
  // the fallback is batched for a moment so eight items become one message
  await new Promise((r) => setTimeout(r, 1800));
  check('customer is told we could not confirm in time', /could not confirm/i.test(lastOut(customer)));
  check('the question is still open for the helper', escalation.hasPending() === true);

  await customer.transport.injectIncoming({
    from: config.escalationNumber,
    chatId: 'sim-' + config.escalationNumber,
    isGroup: false,
    body: `E${lateId} 71811M74L00`,
    mediaType: 'chat',
  });
  check('the late answer is learned anyway', knowledge.lookupAlias('rear bumper bracket baleno') === '71811M74L00');


  // ---- 7h. the question the helper actually reads ----
  // One wording for every situation made the reader work out which situation
  // they were in before they could start. These are three different jobs.
  console.log('\n[7h] escalation message says WHO, WHAT and WHY');
  customer.transport.outbox.length = 0;
  await escalation.create(customer, {
    chatId: 'sim-919891989965', customerPhone: '919891989965',
    item: 'COIL ASSY IGNITION 33400 M 68K31', partNo: '33400M68K31',
    reason: 'NOT_IN_CATALOGUE', qty: 3, kind: 'order',
  });
  const askMsg = customer.transport.outbox.map((o) => o.text).join('\n');
  check('the customer number is on the question', /\+91 98919 89965/.test(askMsg));
  // The reader needs the number the bot extracted, not the raw line it
  // came from — doing that extraction again is the bot's job, not theirs.
  check('the extracted part number is shown', /33400M68K31/.test(askMsg));
  check('the raw wording is shown too, for a misread digit', /COIL ASSY IGNITION/.test(askMsg));
  check('quantity is shown when it is not 1', /qty 3/.test(askMsg));
  check('it says the part is not in the catalogue', /not in the portal catalogue/.test(askMsg));

  customer.transport.outbox.length = 0;
  await escalation.create(customer, {
    chatId: 'sim-918770490145', customerPhone: '918770490145',
    item: 'front bumper bracket balini', reason: 'NO_PART_NUMBER', qty: 1, kind: 'order',
  });
  const nameAsk = customer.transport.outbox.map((o) => o.text).join('\n');
  check('a name-only request asks for the part number', /confirm part no/.test(nameAsk));
  check('the two situations do not read the same', !/not in the portal catalogue/.test(nameAsk));

  // ---- 7i. the helper hears back ----
  // Answering used to send a part number into silence: no way to know it had
  // landed, reached the right customer, or been remembered.
  console.log('\n[7i] the helper is told what their answer did');
  const openIds = [...customer.transport.outbox.map((o) => o.text).join('\n').matchAll(/\*#(\d+)\*/g)].map((x) => x[1]);
  const answerId = openIds[openIds.length - 1];
  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({
    from: config.escalationNumber, chatId: 'sim-' + config.escalationNumber,
    isGroup: false, body: '#' + answerId + ' 22400M74L00', mediaType: 'chat',
  });
  const backToHelper = customer.transport.outbox.filter((o) => o.to === config.escalationNumber).map((o) => o.text).join('\n');
  check('the helper gets a confirmation', /done/.test(backToHelper));
  check('it names the customer the answer went to', /\+91 87704 90145/.test(backToHelper));
  check('it names the part that was sent on', /22400M74L00/.test(backToHelper));

  // "pending" must answer even when nothing is open — silence reads as broken.
  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({
    from: config.escalationNumber, chatId: 'sim-' + config.escalationNumber,
    isGroup: false, body: 'pending', mediaType: 'chat',
  });
  const pendingReply = customer.transport.outbox.filter((o) => o.to === config.escalationNumber).map((o) => o.text).join('\n');
  check('"pending" is always answered', pendingReply.length > 0);


  // ---- 7j. the customer's own language ----
  // "the customer who speaks in Hindi, send message in Hindi; and tomorrow
  // speaks in English, English." The hard part is that MOST messages carry no
  // signal at all — a bare part number is neither — so the language is sticky
  // and only a message that actually says something can change it.
  console.log('\n[7j] the reply follows the customer, not the bot');
  const lang = require('../src/core/lang');
  check('Hinglish is recognised', lang.detect('rate bhej dijiye') === 'hi');
  check('Devanagari is recognised', lang.detect('कीमत भेजिए') === 'hi');
  check('English is recognised', lang.detect('please share the price') === 'en');
  check('a bare part number says nothing', lang.detect('16510M65L10 10') === null);
  check('a part number with qty says nothing', lang.detect('43401M68P01 2') === null);
  check('an unmarked English sentence still reads as English', lang.detect('bumper bracket front left') === 'en');

  const LANGCUST = '919898001122';
  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({
    from: LANGCUST, chatId: 'sim-' + LANGCUST, isGroup: false,
    body: 'bhai 16510M65L10 ka rate bhej dijiye', mediaType: 'chat',
  });
  check('a Hindi customer is answered in Hindi', /bhej|kar|hai|dijiye/i.test(sent(customer)));

  // A bare part number must NOT flip them back to English.
  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({
    from: LANGCUST, chatId: 'sim-' + LANGCUST, isGroup: false,
    body: 'list', mediaType: 'chat',
  });
  check('language survives a message with no signal', lang.of('sim-' + LANGCUST) === 'hi');

  // ...but an English sentence does.
  await customer.transport.injectIncoming({
    from: LANGCUST, chatId: 'sim-' + LANGCUST, isGroup: false,
    body: 'please send the price for this part', mediaType: 'chat',
  });
  check('switching to English switches the replies', lang.of('sim-' + LANGCUST) === 'en');

  // A customer who has said nothing either way is answered in HINGLISH: on
  // this line that is the likelier guess, and the first English word they
  // write still flips the whole chat over (the check above proves it).
  check('Hinglish is the default', lang.of('sim-919000000001') === 'hi');


  // ---- 7k. a part number with no quantity is a QUESTION ----
  // Founder: "customer bina qty ke sirf part number bhejta hai to quantity
  // poochh lo." Before this the bot invented qty 1, put it in the cart and
  // printed "*YES* = confirm" under a message where the customer had only
  // asked whether we carry the part.
  console.log('\n[7k] no quantity -> ask, do not order');
  const askQty = require('../src/core/askQty');
  const QCUST = '919845007700';
  const QCHAT = 'sim-' + QCUST;

  // The parser has to keep the fact that the quantity was OURS, not theirs.
  const noQtyLines = ai.parseLinesBlock('58330M85L00 - \n59333M85L00 -');
  check('two bare part numbers are both read', noQtyLines.length === 2);
  check('a quantity we invented is marked', noQtyLines.every((l) => l.qtyMissing === true));
  const withQtyLines = ai.parseLinesBlock('58330M85L00 2\n59333M85L00 5');
  check('a quantity the customer gave is not marked', withQtyLines.every((l) => !l.qtyMissing));

  // A list of NAMES with no quantities used to lose every line but the last.
  const nameList = ai.parseLinesBlock('Oil filter\nAir filter\nAc filter\nCoolant\nSpark plug 4pcs');
  check('a name list keeps every line', nameList.length === 5);
  check('the one stated quantity survives', nameList[4].qty === 4 && !nameList[4].qtyMissing);
  check('the rest are marked as missing', nameList.slice(0, 4).every((l) => l.qtyMissing));

  // ...but a printed LABEL is not a list: one part, described over four lines.
  const labelBlock = ai.parseLinesBlock('43401 M 68R00\nF.FLOOR HUB ASSY,FRONT WHEEL\nQTY 1\nMRP 3380.00 (Incl. of all Taxes)');
  check('a label is still one part, not four', labelBlock.length === 1);

  // A quantity on its own line belongs to the part above it.
  const trailing = ai.parseLinesBlock('57300M55R03\n2pc');
  check('a quantity on the next line is picked up', trailing.length === 1 && trailing[0].qty === 2);

  portal.setMockStock([
    { part_no: '58330M85L00', name: 'EXTENSION, FENDER APRON RH', quantity: 40, price: 450, mrp: 600, vendor: 'N' },
    { part_no: '59333M85L00', name: 'EXTENSION, COWL UPPER RH', quantity: 30, price: 450, mrp: 600, vendor: 'N' },
  ]);

  customer.transport.outbox.length = 0;
  await dm(customer, QCUST, '58330M85L00 - \n59333M85L00 -');
  const asked = lastOut(customer);
  check('availability is still answered', /58330M85L00/.test(asked) && /59333M85L00/.test(asked));
  check('the bot asks how many', /how many|kitni quantity/i.test(asked));
  check('no confirm prompt under a question', !/confirm\?|Confirm sir/i.test(asked));
  check('nothing went into the cart', !orders.findDraft(QCHAT));

  // The answer is a bare number, which is not an order line and used to be
  // met with silence.
  customer.transport.outbox.length = 0;
  await dm(customer, QCUST, '2');
  const nowOrdered = orders.findDraft(QCHAT);
  check('the quantity answer creates the order', Boolean(nowOrdered) && nowOrdered.lines.length === 2);
  check('it applies to every item asked about', (nowOrdered.lines || []).every((l) => l.qty === 2));
  check('the quantity answer is acted on', /58330M85L00 x2/.test(lastOut(customer)));
  check('nothing is left waiting', askQty.get(QCHAT) === null);

  // "All one pcs each" — a real reply from the live chats.
  check('"All one pcs each" is read', String(askQty.readAnswer('All one pcs each', 3)) === '1,1,1');
  check('"2 pcs each" is read', String(askQty.readAnswer('2 pcs each', 2)) === '2,2');
  check('one number per item is read', String(askQty.readAnswer('2,3,1', 3)) === '2,3,1');
  check('a part number is not a quantity', askQty.readAnswer('16510M65L10', 2) === null);
  check('a sentence is not a quantity', askQty.readAnswer('kab tak milega', 2) === null);


  // ---- 7l. an unreadable photo goes to a PERSON, with the photo ----
  // Customers photograph the part itself, a blurry label, another dealer's
  // screen. Telling them to type a part number they do not have is how a live
  // sale ends. A person can read it in two seconds — so they get the picture.
  console.log('\n[7l] unreadable photo -> the helper, with the photo attached');
  const PCUST = '919845008800';
  const PCHAT = 'sim-' + PCUST;
  // 1x1 png. No reader and no AI key in this suite, so this is unreadable by
  // definition — exactly the case being tested.
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  ).toString('base64');
  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({
    from: PCUST, chatId: PCHAT, isGroup: false, body: '3pise',
    mediaType: 'image', mediaMime: 'image/png', mediaBase64: tinyPng,
  });
  const toHelper = customer.transport.outbox.filter((o) => o.to === config.escalationNumber);
  check('the helper is asked about the photo', toHelper.length === 1);
  check('the PHOTO itself is sent, not just words', Boolean(toHelper[0] && toHelper[0].photo));
  check('the question says it is about a photo', /Could not read the part number from this photo/.test((toHelper[0] || {}).text || ''));
  check('the caption quantity is carried over', /qty 3/.test((toHelper[0] || {}).text || ''));
  check(
    'a bare quantity is not used as the part name',
    !/#\d+ 3pise/.test(toHelper.map((o) => o.text).join(''))
  );
  const toCust = customer.transport.outbox.filter((o) => o.to === PCHAT || o.chatId === PCHAT);
  check(
    'the customer is told we are checking, not told to retype',
    /check this photo|photo check/i.test(toCust.map((o) => o.text).join(' '))
  );
  check('an unreadable photo creates no order', !orders.findDraft(PCHAT));

  // A photo of a label carries no quantity — the same question follows.
  check(
    'a photo line with no quantity is marked, not assumed',
    ai._internals.isPartToken('58330M85L00') &&
      ai.parseLinesBlock('58330M85L00').every((l) => l.qtyMissing === true)
  );


  // ---- 7m. a photographed Maruti box label ----
  // Real case, from production: the founder photographed a Maruti box and the
  // bot answered "Which vehicle?" — about a part number printed on the label
  // it had just read correctly. Vision returns the number SPACED, the way the
  // label prints it ("33400 M 68K31 COIL ASSY, IGNITION"). Nothing joined it,
  // so it did not look like a part number, so it was searched as a NAME, which
  // matched every ignition coil in the catalogue.
  console.log('\n[7m] a photographed box label is a part number, not a name');
  const visionLine = ai._internals.sanitizeOrderLines(
    [{ item: '33400 M 68K31 COIL ASSY, IGNITION', qty: 1 }],
    null
  );
  check('a spaced label number is joined', visionLine[0].item.startsWith('33400M68K31'));
  check('the part number is found inside the label text', availability.extractPartNo(visionLine[0].item) === '33400M68K31');
  check('it is NOT searched as a name', availability.isNameQuery(visionLine[0].item) === false);
  check('the label quantity is kept', visionLine[0].qty === 1 && !visionLine[0].qtyMissing);
  // ...and a real name is still a name.
  check('a real part name is still searched by name', availability.isNameQuery('front bumper bracket baleno') === true);
  // The extractor must not fire on short codes inside a product name, or every
  // name would stop being searched as a name.
  check('a 4-character code is not read as a part number', availability.extractPartNo('ac gas r134') === null);
  check('a model year is not read as a part number', availability.extractPartNo('brake pad swift 2020') === null);
  check('an oil grade is not read as a part number', availability.extractPartNo('ecstar 0w20 engine oil') === null);


  // ---- 7n. conversation memory and the chat layer ----
  // The bot used to answer every message in isolation, which is what makes a
  // bot feel like a bot: "pakka?" arrives with no idea what it refers to. And
  // "pakka?" was worse than that — it matched the CONFIRM words and placed the
  // order.
  console.log('\n[7n] context, and what a question mark means');
  const conversation = require('../src/core/conversation');
  const smallTalk = require('../src/core/smallTalk');

  check('a question mark is not a confirmation', (await ai.parseCustomerMessage('pakka?', [])).intent !== 'confirm');
  check('"ok?" is not a confirmation', (await ai.parseCustomerMessage('ok?', [])).intent !== 'confirm');
  check('a plain yes still confirms', (await ai.parseCustomerMessage('yes', [])).intent === 'confirm');
  check('"cancel?" does not cancel', (await ai.parseCustomerMessage('cancel?', [])).intent !== 'cancel');
  check('"kitna time lagega" is a status question', (await ai.parseCustomerMessage('kitna time lagega', [])).intent === 'status');

  const CCHAT = 'sim-919845009900';
  conversation.clear(CCHAT);
  conversation.record(CCHAT, 'customer', '16510M65L10 2');
  conversation.record(CCHAT, 'us', '16510M65L10 x2 - 90 pcs available');
  conversation.record(CCHAT, 'customer', 'pakka?');
  const hist = conversation.recent(CCHAT);
  check('both sides of the thread are kept', /Customer: 16510M65L10 2/.test(hist) && /Us: 16510M65L10/.test(hist));
  check('the thread is in order', hist.indexOf('16510M65L10 2') < hist.indexOf('pakka?'));
  conversation.record(CCHAT, 'customer', 'x'.repeat(5000));
  check('one message cannot flood the memory (1500 a turn — a whole list fits, a novel does not)', conversation.turns(CCHAT).every((t) => t.text.length <= 1500));
  for (let i = 0; i < 40; i++) conversation.record(CCHAT, 'customer', 'line ' + i);
  check('the memory is capped', conversation.turns(CCHAT).length <= conversation.MAX);

  check('a casual customer is read as casual', conversation.styleOf(CCHAT, 'bhai ye kya scene hai 😂').formality === 'casual');
  check('a formal customer is read as formal', conversation.styleOf(CCHAT, 'Sir please share the process').formality === 'formal');

  // The fences on the one place a model writes to a customer. They may only
  // ever REJECT — a tripped fence means silence, which is what the bot did
  // before the layer existed.
  const ctx = 'Customer: 16510M65L10 2\nUs: 16510M65L10 x2 - 90 pcs available';
  check('a plain reply passes', smallTalk.fenceFails('Haan sir, check karke batata hoon.', ctx) === null);
  check('a repeated part number passes', smallTalk.fenceFails('16510M65L10 ka bata deta hoon', ctx) === null);
  check('an INVENTED part number is refused', /invented/.test(smallTalk.fenceFails('43401M68P01 le lijiye', ctx) || ''));
  check('a price is refused', /money/.test(smallTalk.fenceFails('Rate 450 rupees hai', ctx) || ''));
  check('a stock claim is refused', /stock/.test(smallTalk.fenceFails('Ye item stock hai sir', ctx) || ''));
  check('an order promise is refused', /promises/.test(smallTalk.fenceFails('Your order is confirmed', ctx) || ''));
  check('a delivery promise is refused', /promises/.test(smallTalk.fenceFails('Kal bhej denge', ctx) || ''));
  check('assistant boilerplate is refused', /boilerplate/.test(smallTalk.fenceFails("Certainly! I'd be happy to help.", ctx) || ''));
  check('an essay is refused', /too long/.test(smallTalk.fenceFails('x'.repeat(240), ctx) || ''));
  check('three lines are refused', /two lines/.test(smallTalk.fenceFails('a\nb\nc', ctx) || ''));

  // With no API key in this suite the layer must simply do nothing.
  // A part number in the message means it is NOT conversation, whatever the
  // parser decided. Live case: "43430-0K021 another part no" was handed to a
  // person as "not a parts question", with the part number sitting in it.
  const notChat = await smallTalk.respond(CCHAT, '43430-0K021 another part no');
  check('a message with a part number never reaches the chat layer', notChat === null);
  const notChat2 = await smallTalk.respond(CCHAT, 'ye bhi chahiye 16510M65L10');
  check('...even when it reads conversational', notChat2 === null);

  const quiet = await smallTalk.respond(CCHAT, 'Please collect cheque tomorrow');
  check('no API key means no chat layer, not a crash', quiet === null);


  // ---- 7o. how the close reads, and who never gets a cart ----
  console.log('\n[7o] "Confirm sir?", no stock counts, inquiry-only numbers');

  // Every way a dealer says yes. "hn" and "ji" used to be met with silence.
  for (const yes of ['yes', 'ok', 'okay', 'haan', 'hn', 'ji', 'ji haan', 'theek hai', 'sahi hai', 'kar do', 'bhej do', 'bilkul', 'done']) {
    check('"' + yes + '" is a yes', (await ai.parseCustomerMessage(yes, [])).intent === 'confirm');
  }

  // The shelf figure is ours, not the customer's.
  const stocked = { item: "BP-1001", partNo: 'BP-1001', qty: 2, source: 'portal', available: 90, requested: 'BP-1001' };
  const oneLine = orders.lineText(stocked);
  check('the line says available', /available/i.test(oneLine));
  check('the line does NOT leak the stock count', !/90/.test(oneLine));

  // The close is a question a person would ask, not machine syntax.
  const ackText = orders.ack([stocked], { chatId: "sim-x", lines: [stocked] });
  check('the line is answered plainly', /BP-1001 x2/.test(ackText));
  check('no "*YES* = confirm" machine syntax', !/\*YES\* = confirm/.test(ackText));
  // Asking after every single part is what made it read like a machine. The
  // ask comes once, after the customer stops adding.
  check('no confirm prompt on every line', !/confirm/i.test(ackText));

  // Numbers that only ever ask: answered, but never given a cart.
  console.log('  (inquiry-only)');
  const ASKER = '919845112233';
  config.inquiryOnlyNumbers.push(ASKER);
  portal.setMockStock([{ part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'N' }]);
  customer.transport.outbox.length = 0;
  await dm(customer, ASKER, 'BP-1001 5');
  const askerReply = lastOut(customer);
  check('an inquiry-only number still gets an answer', /BP-1001/.test(askerReply));
  check('...but is never asked to confirm', !/confirm/i.test(askerReply));
  check('...and no cart is built for them', !orders.findDraft('sim-' + ASKER));
  config.inquiryOnlyNumbers.pop();

  // A normal customer is unaffected.
  customer.transport.outbox.length = 0;
  await dm(customer, '919845112244', 'BP-1001 5');
  check('a normal customer still gets a cart', Boolean(orders.findDraft('sim-919845112244')));
  check('...and the line is answered', /BP-1001/.test(lastOut(customer)));


  // ---- 7p. PDFs, voice notes, and no more folded hands ----
  console.log('\n[7p] documents');
  const documents = require('../src/core/documents');

  // Our OWN paperwork comes back at us constantly — the sales order, the
  // invoice, the challan, the ledger. Read as an order list they are a
  // disaster: a GSTIN becomes a part number and its digits a quantity. Every
  // PDF in the Kalra export produced exactly that before this guard.
  check('a tax invoice is not an order', documents.isOurPaperwork('TAX INVOICE ... HSN ... CGST') === true);
  check('a sales order is not an order', documents.isOurPaperwork('SalesOrderDC-CT-2627 Authorised Signatory') === true);
  check('a ledger is not an order', documents.isOurPaperwork('Ledger for Kalra Motors') === true);
  check('a credit note is not an order', documents.isOurPaperwork('Credit Note CN-CT-26-27') === true);
  check('a plain parts list IS an order', documents.isOurPaperwork('KALRA MOTORS PARTS REQUIREMENT\n16510M65L10 10') === false);

  check(
    'a real invoice yields no order lines',
    (await documents.orderLinesFrom({ how: 'text', text: 'TAX INVOICE\nGST 06CIYPK2053H1ZZ\nHSN 8708\nCGST', tables: [] })).length === 0
  );
  const pdfOrder = await documents.orderLinesFrom({
    how: 'text',
    text: 'PARTS REQUIREMENT\n16510M65L10 10\n55810M75J30 5\n13780M76SA0 20',
    tables: [],
  });
  check('a customer order PDF yields its lines', pdfOrder.length === 3);
  // CREDIT DAYS AND CREDIT LIMIT DECIDE AN ORDER (founder, 10 Oct); collection
  // days only decide reminders. Over the free credit: asked humbly, and
  // Prateek Sir decides when they cannot pay (core/creditException).
  {
    const payments0 = require('../src/core/payments');
    const portal0 = require('../src/integrations/dealerPortal');
    const realCc = portal0.creditControl;
    const was = config.payments.creditRoom;
    config.payments.creditRoom = true;
    const cc = (o) => (portal0.creditControl = async () => ({ credit_limit: 50000, available_credit_after_pdc: 40000, credit_days: 1, collection_days: 30, uncovered_overdue_amount: 0, ...o }));
    // No agent mapped: the portal treats the account as advance-only (2 Nov).
    const asked0 = [];
    portal0.creditControl = async (id, amount) => (asked0.push(amount), { credit_policy: 'ADVANCE_ONLY', sales_agent_mapping_source: 'UNMAPPED', credit_limit: 50000, available_credit_after_pdc: 48592, credit_days: 8, uncovered_overdue_amount: 0, advance_payment_blocked: amount > 0, advance_shortfall: amount || 0, block_reasons: amount > 0 ? ['ADVANCE_PAYMENT_REQUIRED'] : [], allowed: !(amount > 0) });
    const adv0 = await payments0.creditRoom({ buyerId: 1 }, 7296);
    check('advance-only: asked with the real order amount, and held with what it needs', asked0[0] === 7296 && adv0.ok === false && adv0.why === 'advance' && adv0.shortfall === 7296 && adv0.noAgent === true, adv0);
    check('...staff hear that paying the due alone will not do', /no sales agent is mapped/.test(payments0.roomText(adv0, (en) => en)) && /even after the due is paid/.test(payments0.roomText(adv0, (en) => en)));
    check('...the reason names the mapping', /Super Admin mapping its agent/.test(require('../src/core/creditBlock').explain(await portal0.creditControl(1, 7296)).join(' ')));
    cc({ credit_policy: 'ADVANCE_ONLY', advance_shortfall: 0, unused_advance_amount: 20000 });
    check('...an order the advance covers goes ahead', (await payments0.creditRoom({ buyerId: 1 }, 12000)).ok === true);
    cc({ collection_overdue_amount: 9000 });
    check('credit: fits the free credit, only collection-overdue -> punched', (await payments0.creditRoom({ buyerId: 1 }, 12000)).ok === true);
    cc({ uncovered_overdue_amount: 3000 });
    check('credit: a bill unpaid past its credit days -> held', (await payments0.creditRoom({ buyerId: 1 }, 12000)).why === 'credit days');
    cc({ credit_days: 0 });
    check('credit: no credit days on the account -> held', (await payments0.creditRoom({ buyerId: 1 }, 12000)).why === 'no credit days');
    cc({ available_credit_after_pdc: 5000 });
    const over = await payments0.creditRoom({ buyerId: 1 }, 12000);
    check('credit: over the free credit -> held, with the amount over', over.why === 'limit' && over.excess === 7000, over);
    check('...asked humbly for the due or at least the amount over', /Rs\.8,506/.test(payments0.roomText(over, (en) => en, 8506)) && /at least Rs\.7,000/.test(payments0.roomText(over, (en) => en, 8506)));
    const crx0 = require('../src/core/creditException');
    const said = [];
    const fakeBot = { transport: { sendText: async (p, x) => (said.push([p, x]), 'w') }, sendForApproval: async (p, x, id, titles) => (said.push([p, x, id, titles]), 'w') };
    const heldOrder = { id: 'ORD-CRX1', chatId: '919217030415@cloud', status: 'awaitingPayment', heldAt: Date.now(), portalCustomer: { name: 'Test Motors' }, lines: [{ partNo: 'P1', qty: 4, available: 9, rate: 3000, source: 'portal' }], creditHold: { due: 8506, room: over } };
    store.orders().push(heldOrder);
    const asked = await crx0.ask(fakeBot, { order: heldOrder, reason: 'payment nahi ho payega', phone: '919217030415', chatId: '919217030415@cloud', name: 'Ronak' });
    const toPrateek = said.find((x) => x[2] === asked.id);
    check('credit: cannot pay -> Prateek Sir gets every detail with Done / Reject', toPrateek && /Rs\.7,000 over/.test(toPrateek[1]) && /P1 × 4/.test(toPrateek[1]) && /Done/.test(toPrateek[3][0]), toPrateek);
    const reply0 = await crx0.decide(fakeBot, { from: crx0.deciders()[0].phone, buttonId: 'OK ' + asked.id, body: 'OK ' + asked.id });
    check('...his Done tells the agent it was placed manually', /manually/.test(reply0) && said.some((x) => x[0] === '919217030415' && /manual/.test(x[1])) && heldOrder.status === 'manual');
    check('...only Prateek Sir decides it', (await crx0.decide(fakeBot, { from: '919217030415', body: 'OK ' + asked.id })) === null);
    portal0.creditControl = realCc;
    config.payments.creditRoom = was;
  }
  check('...with the right quantities', pdfOrder.map((l) => l.qty).join(',') === '10,5,20');
  // THE MODEL DECIDES WHAT A PDF IS (10 Oct, live: Pratik's DELPO…pdf, a
  // customer's purchase order with HSN and GST columns, was thrown out as
  // "our own paperwork"). Stand-in model: a purchase order is an order.
  {
    const ai0 = require('../src/core/ai');
    const seen = [];
    ai0._setModel(async (system, user) => {
      seen.push(String(user));
      return /PURCHASE ORDER/.test(String(user))
        ? { kind: 'order', lines: [{ partNo: '16510M65L10', description: 'Oil filter', qty: 10 }, { partNo: null, description: 'Wiper blade 18 inch', qty: 4 }], buyer: { name: 'Delhi Fleet', gstin: null }, summary: 'PO' }
        : { kind: 'our_paperwork', lines: [], buyer: null, summary: 'invoice' };
    });
    const po = await documents.orderLinesFrom({ how: 'text', text: 'PURCHASE ORDER DELPO0810262955\nHSN 8421 CGST 9%\n16510M65L10 Oil filter 10\nWiper blade 18 inch 4', tables: [] }, 'DELPO0810262955.pdf');
    check('a purchase order with HSN/GST is read as an order (model decides)', po.length === 2 && po[0].item === '16510M65L10' && po[0].qty === 10, po);
    check('...a line with no part number keeps its description', po[1] && po[1].item === 'Wiper blade 18 inch' && po[1].qty === 4, po);
    check('...and the model was given the file name and text', seen.some((u) => u.includes('DELPO0810262955.pdf') && u.includes('16510M65L10')));
    const inv = await documents.orderLinesFrom({ how: 'text', text: 'TAX INVOICE CT-26-27/1234', tables: [] });
    check('our own invoice gives no order lines (model decides)', inv.length === 0);
    ai0._setModel(null);
  }

  // Both readers are optional. With Python missing they must return null and
  // leave the bot exactly as it was, not throw.
  check('PDF reading can be switched off', config.documents.pdf === true || config.documents.pdf === false);
  // Voice notes go to a person, always. Nothing transcribes them: measured at
  // 46s a clip on this box, returning Devanagari.
  check('there is no transcription path left', !fs.existsSync(__dirname + '/voice/transcribe.py'));

  // Read receipt + "typing...", the moment a message lands — before the portal
  // call or the photo read, which are what make the customer wait.
  customer.transport.typed = 0;
  await customer.transport.injectIncoming({
    from: '919845550011', chatId: 'sim-919845550011', isGroup: false,
    body: 'hello', mediaType: 'chat', id: 'wamid.SMOKE1',
  });
  check('the customer sees typing straight away', customer.transport.typed === 1);
  check('...against their own message', customer.transport.lastTypedFor === 'wamid.SMOKE1');
  customer.transport.typed = 0;
  await customer.transport.injectIncoming({
    from: '919845550011', chatId: 'sim-919845550011', isGroup: false,
    body: 'hello', mediaType: 'chat',
  });
  check('no message id means no typing call, not a crash', customer.transport.typed === 0);

  // The chat layer must have FACTS, not just prohibitions — with only rules
  // it deflected "order kr skta hoon?" to a person. These are the things it is
  // allowed to state, and they have to stay in the brief.
  const brief = smallTalk.SYSTEM;
  check('the brief names the business', /CARTRENDS/.test(brief));
  check('it knows orders can be placed here', /takes orders|can order here/i.test(brief));
  check('it knows who "our team" is', /sales team/i.test(brief));
  check('it still forbids quoting a rate', /[Nn]ever state a price/.test(brief));
  check('it still forbids claiming stock', /[Nn]ever say whether/.test(brief));
  check('it only hands over money and order problems', /MONEY or a specific existing order/.test(brief));

  // A greeting is the commonest opening message there is, and the bot answered
  // two of them on the live line with silence — the chat layer had read "hi"
  // as the same kind of nothing as "ok". It is deterministic now.
  // A greeting is answered with the SAME greeting — "hi ka hi, jai shree ram
  // ka jai shree ram". Not a sales pitch.
  const HIC = '919845330011';
  const mirrors = [
    ['hi', 'Hi'],
    ['hello', 'Hello'],
    ['namaste', 'Namaste'],
    ['Ram Ram', 'Ram Ram'],
    ['jai shree ram', 'Jai Shree Ram'],
    ['good morning', 'Good morning'],
    ['hello ji', 'Hello ji'],
    ['RADHE RADHE', 'Radhe Radhe'],
  ];
  for (const [said, back] of mirrors) {
    customer.transport.outbox.length = 0;
    await dm(customer, HIC, said);
    // (Everyone is staff in these tests - line 249 - and staff get a fresh-start
    // line under the greeting since 30 Sep; the greeting itself is mirrored.)
    check('"' + said + '" is answered with "' + back + '"', lastOut(customer).split('\n')[0] === back);
  }
  check('the greeting is not a sales pitch', !/part number/i.test(lastOut(customer)));

  // ...and the offer to help follows ONLY if they then go quiet. Any message
  // from them cancels it, because whatever they said next IS the conversation.
  const QUIET = '919845330022';
  customer.transport.outbox.length = 0;
  await dm(customer, QUIET, 'hi');
  check('nothing but the greeting at first', customer.transport.outbox.length === 1);
  await new Promise((r) => setTimeout(r, 3400)); // GREETING_NUDGE_SEC=3 in this suite
  check(
    'a customer who goes quiet is offered help',
    customer.transport.outbox.map((o) => o.text).join(' ').includes('part number'),
  );

  const BUSY = '919845330033';
  customer.transport.outbox.length = 0;
  await dm(customer, BUSY, 'hi');
  await dm(customer, BUSY, 'kuch chahiye tha');
  await new Promise((r) => setTimeout(r, 3400));
  check(
    'a customer who keeps talking is NOT nudged',
    !customer.transport.outbox
      .filter((o) => o.to === 'sim-' + BUSY)
      .map((o) => o.text)
      .join(' ')
      .includes('part number and quantity'),
  );
  // A customer greeting in a group is answered too (founder, 13 Sep: every
  // change for everyone - team, admin, new numbers, groups). No nudge follows
  // in a group: the Cartrends people there carry the conversation on.
  customer.transport.outbox.length = 0;
  await group(customer, '919899000888', 'good morning');
  check('a customer greeting in a group is answered', customer.transport.outbox.length === 1);

  // A voice note or a bill must never TEACH the bot anything. Learning that
  // "voice note" means 55810M75J30 would resolve the next voice note from
  // anyone to that part, without a person ever seeing it.
  customer.transport.outbox.length = 0;
  const vId = await escalation.create(customer, {
    chatId: 'sim-919845220011', customerPhone: '919845220011',
    item: 'voice note', qty: 1, kind: 'order', reason: 'VOICE',
    audio: { base64: Buffer.from('x').toString('base64'), mime: 'audio/ogg' },
  });
  check('a voice note reaches the helper', Boolean(vId));
  await customer.transport.injectIncoming({
    from: config.escalationNumber, chatId: 'sim-' + config.escalationNumber,
    isGroup: false, body: '#' + vId + ' 55810M75J30', mediaType: 'chat',
  });
  check('answering it does NOT teach "voice note"', knowledge.lookupAlias('voice note') === null);
  const dId = await escalation.create(customer, {
    chatId: 'sim-919845220012', customerPhone: '919845220012',
    item: 'a bill', qty: 1, kind: 'inquiry', reason: 'DOCUMENT', docName: 'a bill',
  });
  await customer.transport.injectIncoming({
    from: config.escalationNumber, chatId: 'sim-' + config.escalationNumber,
    isGroup: false, body: '#' + dId + ' 55810M75J30', mediaType: 'chat',
  });
  check('answering a bill does NOT teach "a bill"', knowledge.lookupAlias('a bill') === null);

  // Nothing the customer reads carries folded hands any more.
  const botSrc = fs.readFileSync(__dirname + '/../src/bots/customerBot.js', 'utf8');
  const escSrc = fs.readFileSync(__dirname + '/../src/core/escalation.js', 'utf8');
  check('no folded-hands emoji in the customer messages', !botSrc.includes('\u{1F64F}'));
  check('none in the escalation messages either', !escSrc.includes('\u{1F64F}'));


  // ---- 7q. what people say in the MIDDLE of an order ----
  // A live conversation is not a sequence of part numbers. Every one of these
  // came out of the real Kalra chat or a replay of it, and each one used to go
  // wrong in a way that cost something.
  console.log('\n[7q] mid-order conversation');

  // "order laga do" means PLACE IT. It reached a person as a support ticket
  // because the model called it "other".
  for (const yes of ['order laga do', 'order kar do', 'laga do', 'punch kar do', 'order bana do']) {
    check('"' + yes + '" places the order', (await ai.parseCustomerMessage(yes, [])).intent === 'confirm');
  }

  // "rehne do" binned a two-item cart with no confirmation. It asks now.
  for (const soft of ['rehne do', 'abhi rehne do', 'nahi chahiye', 'chhod do']) {
    check('"' + soft + '" only ASKS about cancelling', (await ai.parseCustomerMessage(soft, [])).intent === 'maybe_cancel');
  }
  check('"cancel" still cancels outright', (await ai.parseCustomerMessage('cancel', [])).intent === 'cancel');

  // Hindi puts the verb last, and the verb-first pattern missed all of it.
  const rmTail = await ai.parseCustomerMessage('55810M75J30 hata do', []);
  check('"<part> hata do" is a removal', rmTail.intent === 'remove' && rmTail.item === '55810M75J30');
  check('"nikal do" too', (await ai.parseCustomerMessage('ye wala nikal do', [])).intent === 'remove');

  // Rates never go over WhatsApp, so say that instead of asking for a part.
  for (const r of ['rate kya hai', 'price batao', 'mrp kya hai', 'rate bhejo', 'kitne ka hai', 'kitni ki hai', 'how much', 'discount milega']) {
    check('"' + r + '" is a rate question', (await ai.parseCustomerMessage(r, [])).intent === 'rate');
  }

  // End to end: a soft cancel asks, and the yes that follows cancels rather
  // than placing the order.
  portal.setMockStock([
    { part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'N' },
    { part_no: 'OF-2002', name: 'Oil Filter', quantity: 9, price: 210, mrp: 280, vendor: 'M' },
  ]);
  const MID = '919845440011';
  const MIDCHAT = 'sim-' + MID;
  await dm(customer, MID, 'BP-1001 5');
  await dm(customer, MID, 'OF-2002 2');
  check('the cart has both items', (orders.findDraft(MIDCHAT) || { lines: [] }).lines.length === 2);

  customer.transport.outbox.length = 0;
  await dm(customer, MID, 'rehne do');
  check('a soft cancel asks first', /cancel/i.test(lastOut(customer)));
  check('...and the cart is still there', (orders.findDraft(MIDCHAT) || { lines: [] }).lines.length === 2);

  customer.transport.outbox.length = 0;
  await dm(customer, MID, 'haan');
  check('the yes cancels, it does not place the order', !orders.findDraft(MIDCHAT));
  check('...and says so', /cancel/i.test(lastOut(customer)));

  // Removing by part number finds the line even after the portal renamed it.
  const MID2 = '919845440022';
  await dm(customer, MID2, 'BP-1001 5');
  await dm(customer, MID2, 'OF-2002 2');
  customer.transport.outbox.length = 0;
  await dm(customer, MID2, 'OF-2002 hata do');
  check('removal by part number works', (orders.findDraft('sim-' + MID2) || { lines: [] }).lines.length === 1);
  check('...and it is the right one left', orders.findDraft('sim-' + MID2).lines[0].partNo === 'BP-1001');

  customer.transport.outbox.length = 0;
  await dm(customer, MID2, 'rate kya hai');
  check('a rate question names the part it will price', /BP-1001/i.test(lastOut(customer)));
  // Since 12 Sep the rate is ANSWERED, from the figures the portal
  // already gave when the list was priced (commercial-analyze).
  check('...and the rate itself comes back, not a promise to ask someone', /MRP|rate/i.test(lastOut(customer)));
  check('...without troubling a person', !customer.transport.outbox.some((o) => o.to === config.escalationNumber && /RATE/.test(o.text || '')));
  check('...and our purchase price is never in it', !/450/.test(lastOut(customer)));
  // ...and it must not ask for a part number the customer already gave.
  customer.transport.outbox.length = 0;
  await dm(customer, MID2, 'BP-1001 ka rate kya hai');
  check('it does not ask again for a part it was given', !/which part/i.test(lastOut(customer)));

  // The confirm ask comes ONCE, after they stop — not after every line.
  const PAUSE = '919845440033';
  customer.transport.outbox.length = 0;
  await dm(customer, PAUSE, 'BP-1001 5');
  check('an order line is answered without a confirm prompt', !/confirm/i.test(lastOut(customer)));
  await dm(customer, PAUSE, 'OF-2002 2');
  check('...and the second one too', !/confirm/i.test(lastOut(customer)));
  customer.transport.outbox.length = 0;
  await new Promise((r) => setTimeout(r, 5400)); // CONFIRM_NUDGE_SEC=5 in this suite
  check(
    'the ask arrives once they go quiet',
    customer.transport.outbox.map((o) => o.text).join(' ').match(/confirm/i) !== null,
  );
  // Rates ARE quoted now (founder, 23 Sep: the price must go out with the
  // stock, without the customer asking). What must never happen is quoting a
  // rate that is not this customer's — the portal prices against an ACCOUNT,
  // and the rate for a number it does not know belongs to whoever the bot is
  // logged in as. The mock portal prices for the asking customer, so their
  // own rate is expected here.
  check('...and the price goes out with the stock', /rs\.?\s*\d/i.test(customer.transport.outbox.filter((o) => String(o.to).includes(PAUSE)).map((o) => o.text || '').join(' ')));
  check(
    '...but a rate that is NOT theirs is never quoted',
    (() => {
      const l = { source: 'portal', item: 'BP-1001', qty: 1, available: 1, rate: 528, mrp: 600, pricedForCustomer: false };
      const out = require('../src/core/orders').lineText(l, (en) => en);
      return /MRP\s*Rs\.\s*600/i.test(out) && !/528/.test(out);
    })(),
  );

  // ---- 7bb. a retired cart is announced, not silently dropped ----
  console.log('\n[7bb] stale cart is closed WITH a word to the customer');
  // earlier sections emptied the shelf; put it back so both items resolve
  portal.setMockStock([
    { part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'Northend' },
    { part_no: 'OF-2002', name: 'Oil Filter', quantity: 30, price: 210, mrp: 280, vendor: 'Mohan' },
  ]);
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'Brake Pad - 3');
  const oldDraft = orders.findDraft('sim-' + CUST);
  const oldId = oldDraft.id;
  // age it past the cutoff on BOTH clocks
  const longAgo = new Date(Date.now() - 40 * 60 * 60 * 1000).toISOString();
  oldDraft.createdAt = longAgo;
  oldDraft.quotedAt = longAgo;
  store.save();
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'Oil Filter - 2');
  const afterExpiry = lastOut(customer);
  check('customer is told the old order was closed', new RegExp(oldId).test(afterExpiry));
  check('the new order does not carry the old items', !/Brake Pad/i.test(afterExpiry));
  check('a fresh draft was started', orders.findDraft('sim-' + CUST).id !== oldId);
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'AC Gas - 1');
  check('the notice is said once, not every message', !new RegExp(oldId).test(lastOut(customer)));

  // ---- 7c. narrowing a loose name, one question at a time ----
  console.log('\n[7c] follow-up questions, not a list dump');
  const clarify = require('../src/core/clarify');
  const many = [
    { partNo: 'A1', name: 'BRAKE PAD | ALTO K10 | FRONT' },
    { partNo: 'A2', name: 'BRAKE PAD | ALTO K10 | REAR' },
    { partNo: 'A3', name: 'BRAKE PAD | SWIFT | FRONT' },
    { partNo: 'A4', name: 'BRAKE PAD | SWIFT | REAR' },
    { partNo: 'A5', name: 'BRAKE PAD | INNOVA | FRONT' },
    { partNo: 'A6', name: 'BRAKE PAD | SCORPIO | FRONT' },
    { partNo: 'A7', name: 'BRAKE PAD | BOLERO | REAR' },
  ];
  // With a handful of cars it offers them by name; with hundreds it just asks
  // "kaunsi gaadi?". Either way it asks about the CAR and never dumps parts.
  const q1 = clarify.nextQuestion(many);
  check('asks about the car, does not list parts', Boolean(q1) && !/A[1-7]/.test(q1.text) && /gaadi|alto|swift/i.test(q1.text));

  const manyCars = Array.from({ length: 40 }, (_, i) => ({ partNo: 'C' + i, name: `BRAKE PAD | CAR${i} | FRONT` }));
  const q1b = clarify.nextQuestion(manyCars);
  check('asks an open question when there are too many cars to list', Boolean(q1b) && /which vehicle|kaunsi gaadi/i.test(q1b.text));

  const frontRear = many.filter((x) => /ALTO/.test(x.name));
  check('short list needs no question at all', clarify.nextQuestion(frontRear) === null);

  const positions = [
    { partNo: 'B1', name: 'BRAKE PAD | ALTO | FRONT' },
    { partNo: 'B2', name: 'BRAKE PAD | ALTO | REAR' },
    { partNo: 'B3', name: 'BRAKE PAD | ALTO | FRONT' },
    { partNo: 'B4', name: 'BRAKE PAD | ALTO | REAR' },
    { partNo: 'B5', name: 'BRAKE PAD | ALTO | FRONT' },
    { partNo: 'B6', name: 'BRAKE PAD | ALTO | REAR' },
    { partNo: 'B7', name: 'BRAKE PAD | ALTO | FRONT' },
  ];
  const q2 = clarify.nextQuestion(positions, [1]);
  check('asks front or rear when only that differs', Boolean(q2) && /front (or|ya) rear/i.test(q2.text));

  // The same question must never come round twice — that is what makes a bot
  // feel like a machine.
  clarify.ask('sim-c', { base: 'brake pad' }, { facet: 1, text: 'Kaunsi gaadi?' });
  const p1 = clarify.refine('sim-c', 'alto');
  clarify.ask('sim-c', p1, { facet: 2, text: 'Front ya Rear?' });
  check('answered facets are remembered', clarify.get('sim-c').asked.join(',') === '1,2');
  check('the answer is added to the question', clarify.get('sim-c').base === 'brake pad alto');
  check('a short reply counts as an answer', clarify.isAnswerTo('sim-c', 'front') === true);
  check('a part number is not treated as an answer', clarify.isAnswerTo('sim-c', '13780M68P01') === false);
  clarify.clear('sim-c');
  check('no pending question after clearing', clarify.get('sim-c') === null);

  check('options list is capped and asks, without rates', !/@|Rs\./.test(clarify.options(many)) && /Which one do you need|Kaunsa chahiye/.test(clarify.options(many)));

  // The CRM team never quotes a rate on WhatsApp; neither may the bot.
  check('no price anywhere in what the customer was sent', !/@\d|Rs\.\s*\d/.test(sent(customer)));

  // ---- 8. group safety ----
  console.log('\n[8] safety');
  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({
    from: '919899000777',
    chatId: 'simgroup-random',
    chatName: 'Some Other Group',
    isGroup: true,
    body: 'Brake Pad - 5',
    hasMedia: false,
    mediaType: 'chat',
  });
  check('silent in non-whitelisted groups', customer.transport.outbox.length === 0);
  await group(customer, '919899000888', 'good morning');
  check('a greeting in a bot group is answered like a DM', customer.transport.outbox.length === 1);

  // ---- 9. admin ----
  console.log('\n[9] admin over WhatsApp');
  customer.transport.outbox.length = 0;
  await dm(customer, '919800000009', 'LOSS 1');
  check('sale-loss report available to admin', /Sale loss/i.test(lastOut(customer)));
  await dm(customer, '919800000009', 'LEARN ac gas r134 = ACG-R134');
  check('admin can teach a part', knowledge.lookupAlias('ac gas r134') === 'ACG-R134');

  // [9b] Maruti Genuine Parts labels. Customers photograph the box label and
  // put the quantity in the caption; the label prints the part number spaced.
  console.log('\n[9b] printed part labels');
  const label = ai.parseLinesBlock('43401 M 68R00\nF.FLOOR HUB ASSY,FRONT WHEEL\nQTY 1\nMRP 3380.00 (Incl. of all Taxes)');
  check('label: spaced part number is joined', label.length === 1 && label[0].item === '43401M68R00');
  check('label: leading digits are not read as a quantity', label.length === 1 && label[0].qty === 1);
  const label2 = ai.parseLinesBlock('17522 M 92TA0\nBELT,GENERATOR\nBATCH: AA');
  check('label: second label reads too', label2.length === 1 && label2[0].item === '17522M92TA0');
  const typedSpaced = ai.parseLinesBlock('43401 M 68R00 5');
  check('label: customer typing the spaced form works', typedSpaced.length === 1 && typedSpaced[0].qty === 5);

  // [10] Spreadsheet orders. Customers forward their own pending-list export,
  // so every one of these shapes is a real file layout, not a hypothetical.
  console.log('\n[10] spreadsheet order lists');
  const sheet = require('../src/core/sheet');
  const XLSX = require('xlsx');
  const asBuf = (rows) => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'S1');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  };

  const plain = sheet.parseOrderSheet(
    asBuf([
      ['Part Number', 'Description', 'QTY'],
      ['13780M68P01', 'Air Filter', 5],
      ['16510M65L10', 'Oil Filter', 50],
    ])
  );
  check('sheet: reads part and quantity', plain.length === 2 && plain[0].qty === 5 && plain[1].qty === 50);

  // The header sits below the customer's letterhead, and column A opens with
  // "Order No:" — which used to win the quantity vote and blank out every qty.
  const meta = sheet.parseOrderSheet(
    asBuf([
      ['Customer: Metro Motors', '', ''],
      ['Order No: SO-2026-003', '', ''],
      ['Order Date: 10-Aug-2026', '', ''],
      ['SKU', 'Item Name', 'QTY'],
      ['13780M76SA0', 'Radiator Hose', 7],
    ])
  );
  check('sheet: header below letterhead still found', meta.length === 1 && meta[0].qty === 7);

  // A price column reads exactly like a quantity column.
  const priced = sheet.parseOrderSheet(
    asBuf([
      ['Part Number', 'Part Name', 'Price'],
      ['13780M81R10', 'Engine Mount', 4500],
    ])
  );
  check('sheet: price is never read as quantity', priced.length === 1 && priced[0].qty === 1 && priced[0].qtyMissing === true);

  const both = sheet.parseOrderSheet(
    asBuf([
      ['PartNo', 'Name', 'Amount', 'Price'],
      ['16510M65L10', 'Clutch Cable', 5, 250],
    ])
  );
  check('sheet: quantity wins over price when both present', both.length === 1 && both[0].qty === 5);

  // A pending list is several of the customer's own orders in one sheet. The
  // boundary is what their bills are cut on, so nothing may be added up and
  // nothing may be dropped — the file IS the order.
  const stacked = sheet.parseOrderSheet(
    asBuf([
      ['ORDER NO 179', '', ''],
      ['S.NO.', 'PART NO', 'QTY'],
      [1, 'XS6Z8100A', 300],
      [2, 'CYFS12N', 110],
      ['ORDER NO 260', '', ''],
      ['S.NO.', 'PART NO', 'QTY'],
      [1, 'XS6Z8100A', 333],
      [2, 'XS6Z8100A', 7],
    ])
  );
  check('sheet: every row survives, nothing merged', stacked.length === 4);
  check('sheet: customer order numbers are kept', stacked.map((l) => l.ref).join(',') === '179,179,260,260');
  check(
    'sheet: same part in two orders stays two lines',
    stacked.filter((l) => l.item === 'XS6Z8100A').map((l) => l.qty).join('+') === '300+333+7'
  );
  check('sheet: identical rows get distinct keys', new Set(stacked.map((l) => l.key)).size === 4);

  const replyBuf = sheet.buildReplySheet({
    lines: stacked.map((l) => ({ ...l, partNo: l.item, source: 'portal', available: l.qty, requested: l.item })),
  });
  const replyRows = XLSX.utils.sheet_to_json(XLSX.read(replyBuf, { type: 'buffer' }).Sheets.Availability, { header: 1 });
  check('sheet: reply file has a row per order line', replyRows.filter((r) => typeof r[0] === 'number').length === stacked.length);
  check('sheet: reply file is sectioned by order number', replyRows[0][0] === 'ORDER NO 179' && replyRows.some((r) => r[0] === 'ORDER NO 260'));

  check('sheet: xlsx recognised by filename', sheet.isSheet('', 'FORD PENDING LIST 1-09.xlsx'));
  check('sheet: a photo is not a spreadsheet', !sheet.isSheet('image/jpeg', 'indent.jpg'));
  // XLSX is lenient — it reads arbitrary bytes as a one-cell CSV rather than
  // throwing, so junk comes back as "no order in it", not as unreadable.
  check('sheet: junk file yields no order lines', (sheet.parseOrderSheet(Buffer.from('not a spreadsheet')) || []).length === 0);

  // ---- 11. Data Entry request mails -> portal accounts ----
  // Fields, username and password come from the real approved mail for
  // CUST-260905-150010-F6D, so this fails the day that template changes.
  console.log('\n[11] customer creation requests from email');
  const cr = require('../src/core/dataEntryRequests');
  const sampleMail = [
    '<table>',
    '<tr><td>Associate Sales Person</td><td>ashok KUMAR</td></tr>',
    '<tr><td>Customer / Firm Name</td><td>SUCHA SINGH AUTOMOBILES</td></tr>',
    '<tr><td>Business Type</td><td>Wholesaler / Distributor</td></tr>',
    '<tr><td>Customer Category</td><td>-</td></tr>',
    '<tr><td>GSTIN</td><td>07BRFPS1632H1ZS</td></tr>',
    '<tr><td>PAN</td><td>BRFPS1632H</td></tr>',
    '<tr><td>Contact Person</td><td>Baljinder Singh</td></tr>',
    '<tr><td>Mobile</td><td>9899197179</td></tr>',
    '<tr><td>Email</td><td>baljindersachdeva89@yahoo.com</td></tr>',
    '<tr><td>Address</td><td>202/36, Near Gurudwara, Sadar Bazar</td></tr>',
    '<tr><td>City</td><td>New Delhi</td></tr>',
    '<tr><td>State</td><td>Delhi</td></tr>',
    '<tr><td>PIN Code</td><td>110010</td></tr>',
    '<tr><td>Credit Period (Days)</td><td>30</td></tr>',
    '<tr><td>Credit Limit</td><td>100000</td></tr>',
    '<tr><td>Payment Terms</td><td>-</td></tr>',
    '</table>',
  ].join('');
  const req = cr.parseRequest('[Data Entry] Customer Creation Request - CUST-260905-150010-F6D', sampleMail);
  const acct = cr.buildAccount(req, 2026);

  check('request id is read from the subject', req.requestId === 'CUST-260905-150010-F6D');
  check('firm name is read', acct.name === 'SUCHA SINGH AUTOMOBILES');
  check('username is the firm name in small letters, spaces as underscores', acct.username === 'sucha_singh_automobiles');
  check('password is the contact first name in small letters + @123', acct.password === 'baljinder@123');

  // ---- 11b. the fields the MAIL never carries ----
  // The web form marks Home Branch Dealer and Role as required; the API does
  // not, so accounts the bot created had neither. Both are worked out here.
  console.log('\\n[11b] home branch, role, and the vendor tick');

  // Ids read from the live portal, not invented.
  check('Bijwasan is 23', cr.BRANCH_BIJWASAN === 23);

  // The out-of-stock line reads as a date, not a squiggle. Founder's wording:
  // "ETA = 7 days", never "~1 week".
  const etaLine = orders.lineText({ item: 'BP-1', partNo: 'BP-1', qty: 2, source: 'unavailable', requested: 'BP-1' });
  check('an out-of-stock line says ETA in days', /ETA = \d+ days/.test(etaLine));
  check('no tilde in the customer wording', !etaLine.includes('~'));
  check('the ETA is one configurable number', config.onOrderEtaDays === 7);
  const etaAvail = availability.describe({ source: 'unavailable', item: 'BP-1', requested: 'BP-1' });
  check('the inquiry line says it too', /ETA = \d+ days/.test(etaAvail) && !etaAvail.includes('~'));
  check('Mansarovar is 1078', cr.BRANCH_MANSAROVAR === 1078);

  // Rajasthan out of Mansarovar; everything else Bijwasan.
  check('Rajasthan by state', cr.branchFor({ state: 'Rajasthan', city: 'Jaipur' }) === cr.BRANCH_MANSAROVAR);
  check('Delhi by state', cr.branchFor({ state: 'Delhi', city: 'New Delhi' }) === cr.BRANCH_BIJWASAN);
  check('Haryana by state', cr.branchFor({ state: 'Haryana', city: 'Gurugram' }) === cr.BRANCH_BIJWASAN);
  // State is sometimes "-", so the city has to carry it.
  check('Rajasthan by city when the state is blank', cr.branchFor({ state: '-', city: 'Jodhpur' }) === cr.BRANCH_MANSAROVAR);
  // ...and when both are blank, the address usually still says it.
  check(
    'Rajasthan out of the address as a last resort',
    cr.branchFor({ address: '12, Mansarovar Flyover, Jaipur, Rajasthan, 302029' }) === cr.BRANCH_MANSAROVAR,
  );
  check('a Delhi address is not Rajasthan', cr.branchFor({ address: 'Karol Bagh, New Delhi 110005' }) === cr.BRANCH_BIJWASAN);
  check('nothing at all falls back to Bijwasan', cr.branchFor({}) === cr.BRANCH_BIJWASAN);

  // The API defaults BOTH to "dealer". A customer is not a dealer.
  check('a customer account is a dealer too (12 Sep)', cr.userTypeFor('customer') === 'dealer');
  check('a vendor account is a dealer', cr.userTypeFor('vendor') === 'dealer');

  // The vendor tick makes a duplicate account and a separate Odoo partner, so
  // it is never inferred — only when the mail says so.
  check('an ordinary customer is NOT also a vendor', cr.isBoth({ businessType: 'Wholesaler / Distributor' }) === false);
  check('"Customer and Vendor" is', cr.isBoth({ businessType: 'Customer and Vendor' }) === true);
  check('"Both Customer & Vendor" is', cr.isBoth({ businessType: 'Both Customer & Vendor' }) === true);
  check('a remark saying so is', cr.isBoth({ remarks: 'also a vendor' }) === true);
  check('a plain vendor is not both', cr.isBoth({ businessType: 'Vendor' }) === false);

  // End to end, on the real approved mail already parsed above.
  check('the sample Delhi customer gets Bijwasan', acct.branchId === cr.BRANCH_BIJWASAN);
  check('...with the dealer role', acct.userType === 'dealer');
  check('...and no vendor duplicate', acct.alsoVendor === false);

  const rajMail = sampleMail.replace('<td>Delhi</td>', '<td>Rajasthan</td>').replace('<td>New Delhi</td>', '<td>Jaipur</td>');
  const rajAcct = cr.buildAccount(cr.parseRequest('[Data Entry] Customer Creation Request - CUST-TEST-RAJ', rajMail), 2026);
  check('the same mail in Rajasthan gets Mansarovar', rajAcct.branchId === cr.BRANCH_MANSAROVAR);

  // A vendor has no home branch on the portal at all — the field does not
  // exist on that schema.
  const vendAcct = cr.buildAccount({ kind: 'vendor', name: 'Krishna Trading', contactPerson: 'Ram', state: 'Rajasthan' }, 2026);
  check('a vendor gets no home branch', vendAcct.branchId === null);
  check('...and the dealer role', vendAcct.userType === 'dealer');


  check('mobile is normalised', acct.phone === '9899197179');
  check('credit terms are numbers, not text', acct.creditDays === 30 && acct.creditLimit === 100000);
  check('city, state and PIN are folded into the address', /New Delhi, Delhi, 110010/.test(acct.address));
  check('a dash is treated as empty, not as a value', !acct.category && !acct.paymentTerms);
  check('nothing blocks this request', cr.validate(acct).length === 0);
  check('PAN is reported as unstorable', cr.droppedFields(acct).some((d) => /^pan=/.test(d)));

  const badMail = '<table><tr><td>Firm Name</td><td>Test</td></tr><tr><td>Mobile</td><td>123</td></tr><tr><td>GSTIN</td><td>NOTAGST</td></tr></table>';
  const badProblems = cr.validate(cr.buildAccount(cr.parseRequest('[Data Entry] Customer Creation Request - CUST-260905-153425-52B', badMail), 2026));
  check('a short mobile is refused', badProblems.some((p) => /mobile/i.test(p)));
  check('a malformed GSTIN is refused', badProblems.some((p) => /GSTIN/i.test(p)));
  check('a missing request id is refused', cr.validate(cr.buildAccount(cr.parseRequest('no id in this subject', badMail), 2026)).some((p) => /request id/i.test(p)));
  // A VEND- request must reach the vendor endpoint. Both kinds parse the same
  // and would have looked fine in a dry run, while the live call created the
  // wrong kind of account under the right name.
  const vendMail = '<table><tr><td>Firm Name</td><td>ABC AUTO PARTS</td></tr><tr><td>Contact Person</td><td>Ramesh Kumar</td></tr><tr><td>Mobile</td><td>9876543210</td></tr></table>';
  const vend = cr.buildAccount(cr.parseRequest('[Data Entry] Vendor Creation Request - VEND-260905-150010-A11', vendMail), 2026);
  check('a VEND- request is recognised as a vendor', vend.kind === 'vendor');
  check('a CUST- request is recognised as a customer', acct.kind === 'customer');
  check('vendor username follows the same rule', vend.username === 'abc_auto_parts');
  check('vendor password follows the same rule', vend.password === 'ramesh@123');
  // Inventory Creation. Fields come from the real approved mail for
  // REQ-260903-164617-616.
  const invMail = [
    '<table>',
    '<tr><td>Requested By</td><td>RAJKUMAR</td></tr>',
    '<tr><td>Part No</td><td>P001045</td></tr>',
    '<tr><td>Part Name</td><td>4100 ECOMILE 5W30 (4 X 3.5 LTR)#P001045</td></tr>',
    '<tr><td>Brand Name</td><td>motul</td></tr>',
    '<tr><td>MRP (Rs)</td><td>2221</td></tr>',
    '<tr><td>HSN Code</td><td>27101979</td></tr>',
    '<tr><td>Tax Rate</td><td>18%</td></tr>',
    '<tr><td>Bulk Rows Parsed</td><td>N/A</td></tr>',
    '</table>',
  ].join('');
  const inv = cr.buildAccount(cr.parseRequest('[Data Entry] Inventory Creation Request - REQ-260903-164617-616', invMail), 2026);
  check('a REQ- request is recognised as inventory', inv.kind === 'inventory');
  check('part number is read', inv.partNo === 'P001045');
  check('brand is read', inv.brand === 'motul');
  check('"18%" becomes the number 18', inv.gstPercent === 18);
  check('MRP becomes a number', inv.mrpValue === 2221);
  check('a part needs no login', !inv.username && !inv.password);
  check('nothing blocks this part', cr.validate(inv).length === 0);

  // A bulk request shows ONE row in the mail; creating just that row would
  // silently drop the rest of the spreadsheet.
  const bulk = cr.buildAccount(cr.parseRequest('[Data Entry] Inventory Creation Request - REQ-260903-164618-617', invMail.replace('N/A', '48')), 2026);
  check('a bulk inventory request is refused', cr.validate(bulk).some((p) => /bulk/i.test(p)));

  // MRP and discount changes have no API that can write them, so they must be
  // refused rather than guessed at — the mails say "Affects Active Orders: Yes".
  const mrpReq = cr.buildAccount(cr.parseRequest('[Data Entry] MRP Change Request - MRP-260821-150358-97C', '<table><tr><td>Part Number</td><td>SP36SILVER</td></tr><tr><td>New MRP</td><td>245</td></tr></table>'), 2026);
  check('an MRP change is recognised', mrpReq.kind === 'mrp');
  check('an MRP change is refused, not attempted', cr.validate(mrpReq).some((p) => /super admin/i.test(p)));
  // Four bugs the LIVE mailbox found that no invented sample would have.
  const vendorMail = [
    '<table>',
    '<tr><td>Vendor Name</td><td>Yadubashi Automobiles</td></tr>',
    '<tr><td>Contact Person</td><td>Akash</td></tr>',
    '<tr><td>Mobile</td><td>8745004004</td></tr>',
    '<tr><td>Bank Name</td><td>Bank of Baroda</td></tr>',
    '<tr><td>Account Number</td><td>30290500000011</td></tr>',
    '<tr><td>IFSC</td><td>BARB0DLFGUR</td></tr>',
    '</table>',
  ].join('');
  const realVendor = cr.buildAccount(cr.parseRequest('[Data Entry] Vendor Creation Request - VEND-260907-105557-6B9', vendorMail), 2026);
  // Vendor mails say "Vendor Name", not "Firm Name" — every vendor request
  // parsed with no name at all until this was added.
  check('a vendor mail\'s name label is read', realVendor.name === 'Yadubashi Automobiles');
  check('bank details are reported as unstorable', cr.droppedFields(realVendor).some((d) => /^ifsc=/.test(d)));

  // Requesters put the phone number in the Contact Person box, which produced
  // the password "9540979093@2026".
  const phoneAsContact = cr.buildAccount(
    cr.parseRequest('[Data Entry] Customer Creation Request - CUST-260907-183229-5F8',
      '<table><tr><td>Customer / Firm Name</td><td>Krishna Motors Faridabad</td></tr><tr><td>Contact Person</td><td>9540979093</td></tr><tr><td>Mobile</td><td>9540979093</td></tr></table>'), 2026);
  check('a numeric contact person falls back to the firm name', phoneAsContact.password === 'krishna@123');




  // ---- 12. Ordering by line number off a list we sent ----
  // Every string here is one Kalra Motor actually typed, spelling and all.
  console.log('\n[12] ordering by line number');
  const lists = require('../src/core/lists');
  const edit = (t) => JSON.stringify(lists.parseEdit(t));

  check('"Leave 9no. Item" drops line 9', edit('Leave 9no. Item') === '{"drop":[9],"setQty":{}}');
  check('"Leave 2nd no. Item" drops line 2', edit('Leave 2nd no. Item') === '{"drop":[2],"setQty":{}}');
  check('"4th. No. Item 3pc" sets line 4 to 3', edit('4th. No. Item 3pc') === '{"drop":[],"setQty":{"4":3}}');
  check('"8no. Item 2pc" sets line 8 to 2', edit('8no. Item 2pc') === '{"drop":[],"setQty":{"8":2}}');
  check('"Leave 5th no. Item also" drops line 5', edit('Leave 5th no. Item also') === '{"drop":[5],"setQty":{}}');
  // The trap: the "9 no." is a LINE, not a quantity of nine.
  check(
    '"LEAVE 6no. Item 9 no. 1pc" drops 6 and sets 9 to 1',
    edit('LEAVE 6no. Item 9 no. 1pc') === '{"drop":[6],"setQty":{"9":1}}',
  );
  check(
    'a dash-joined run removes every number in it',
    edit('2-9-14-16-21-24-25-43-44-46-74 ye no saman hata do') ===
      '{"drop":[2,9,14,16,21,24,25,43,44,46,74],"setQty":{}}',
  );
  // Typed "2ni-14-..." — a stray letter must not lose the whole line.
  check(
    'a typo in the run does not lose it',
    edit('2ni-14-16-25-44-46-47 Ye saman hata do') === '{"drop":[2,14,16,25,44,46,47],"setQty":{}}',
  );

  // The other half of the job: NOT firing. A real part number in the message
  // means it is an order, whatever else the sentence says.
  for (const safe of [
    '16510M65L10 5',
    '55810M75J30 hata do',
    '2pise',
    'Add 2pc',
    'rehne do',
    'hello',
    '6pc needed',
    '58330M85L00 - 59333M85L00',
  ]) {
    check(`"${safe}" is not read as a line-number edit`, lists.parseEdit(safe) === null);
  }

  // A quote-reply only counts against the list it quoted.
  lists.clear('sim-919000000012');
  lists.remember('sim-919000000012', 'wamid-A', [
    { item: 'PART-1', partNo: 'PART-1', qty: 1 },
    { item: 'PART-2', partNo: 'PART-2', qty: 1 },
  ]);
  check('a reply to our list finds it', !!lists.forReply('sim-919000000012', 'wamid-A'));
  check('a reply to some other message does not', lists.forReply('sim-919000000012', 'wamid-B') === null);
  check('no quote falls back to the last list', !!lists.forReply('sim-919000000012', null));
  check('a chat with no list has none', lists.forReply('sim-919000000099', null) === null);

  // End to end, against a real cart.
  portal.setMockStock([
    { part_no: 'LN-1', name: 'Line One', quantity: 50, price: 1, mrp: 1, vendor: 'K' },
    { part_no: 'LN-2', name: 'Line Two', quantity: 50, price: 1, mrp: 1, vendor: 'K' },
    { part_no: 'LN-3', name: 'Line Three', quantity: 50, price: 1, mrp: 1, vendor: 'K' },
  ]);
  const LN = '919000000013';
  await dm(customer, LN, 'LN-1 1\nLN-2 1\nLN-3 1');
  customer.transport.outbox.length = 0;
  await dm(customer, LN, 'list');
  const listWamid = (customer.transport.outbox[customer.transport.outbox.length - 1] || {}).id;
  check('the LIST reply is remembered as a numbered list', !!lists.forReply('sim-' + LN, listWamid));

  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({
    from: LN, chatId: 'sim-' + LN, isGroup: false, body: 'Leave 3no. Item', mediaType: 'chat', contextId: listWamid,
  });
  const cart = orders.findDraft('sim-' + LN);
  check('"Leave 3no. Item" removed the third line', cart.lines.length === 2 && !cart.lines.some((l) => (l.partNo || l.item) === 'LN-3'));
  check('and said so', /Removed|Hata diya/i.test(sent(customer)));

  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({
    from: LN, chatId: 'sim-' + LN, isGroup: false, body: '2nd no. Item 4pc', mediaType: 'chat', contextId: listWamid,
  });
  check('"2nd no. Item 4pc" set the second line to 4', (orders.findDraft('sim-' + LN).lines.find((l) => (l.partNo || l.item) === 'LN-2') || {}).qty === 4);

  // Asking again for a line already taken out must say so, not "not found".
  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({
    from: LN, chatId: 'sim-' + LN, isGroup: false, body: 'Leave 3no. Item', mediaType: 'chat', contextId: listWamid,
  });
  check('a line already removed is named, not shrugged at', /not in the order any more|pehle hi hat chuka/i.test(sent(customer)));

  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({
    from: LN, chatId: 'sim-' + LN, isGroup: false, body: 'Leave 9no. Item', mediaType: 'chat', contextId: listWamid,
  });
  check('a line the list never had is named too', /no item 9|item 9 tha hi nahi/i.test(sent(customer)));

  // A voice note recorded ON the list carries the list to the helper.
  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({
    from: LN, chatId: 'sim-' + LN, isGroup: false, body: '', mediaType: 'ptt',
    mediaBase64: 'AAAA', mediaMime: 'audio/ogg', contextId: listWamid,
  });
  check('a voice note on a list reaches the helper with the list', /reply to this list/i.test(sent(customer)));
  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({
    from: LN, chatId: 'sim-' + LN, isGroup: false, body: '', mediaType: 'ptt',
    mediaBase64: 'AAAA', mediaMime: 'audio/ogg',
  });
  check('a voice note with no quote invents no list', !/reply to this list/i.test(sent(customer)));


  // ---- 13. Per-customer style, and the fence around it ----
  // A profile may change tone, length and what the bot leads with. It may
  // never change price, stock, ETA or the confirm flow. These checks are the
  // fence, not a description of it.
  console.log('\n[13] per-customer style');
  const profiles = require('../src/core/profiles');
  const KALRA = '919910561996';
  const STRANGER = '919812345678';

  check('a customer with no profile is left alone', profiles.forPhone(STRANGER) === profiles.DEFAULT);
  check('Kalra has one', profiles.has(KALRA) && profiles.forPhone(KALRA).terse === true);
  check('both Kalra numbers are the same firm', profiles.forPhone('919540354506').name === 'Kalra Motor');

  const quote = '16510M65L10 x2 pcs — on order, ETA = 7 days.\n\nConfirm sir? \u{1F64F}';
  const forStranger = profiles.polish(STRANGER, quote);
  const forKalra = profiles.polish(KALRA, quote);
  check('an unprofiled customer gets the message untouched', forStranger === quote);
  check('Kalra loses the honorific', !/\bsir\b/i.test(forKalra));
  check('Kalra loses the emoji', !/\u{1F64F}/u.test(forKalra));
  check('Kalra gets their own word for pieces', /2 pise/.test(forKalra));

  // THE POINT. Style changed; not one figure did.
  check('the part number is untouched', forKalra.includes('16510M65L10'));
  check('the ETA is untouched', /ETA = 7 days/.test(forKalra));
  check('the confirm is still asked', /Confirm\?/.test(forKalra));
  check('every number survives styling', profiles.facts(forKalra) === profiles.facts(quote));

  // The guard is real: change a figure and facts() must notice.
  check('facts() catches a changed ETA', profiles.facts('ETA = 7 days') !== profiles.facts('ETA = 5 days'));
  check('facts() catches a changed part no.', profiles.facts('16510M65L10') !== profiles.facts('16510M65L11'));
  check('facts() ignores mere wording', profiles.facts('Confirm sir?') === profiles.facts('Confirm?'));

  // Honorifics come in pairs and at the start of a line.
  check('"Ji sir, ready hai." keeps its sentence', profiles.polish(KALRA, 'Ji sir, ready hai.') === 'Ready hai.');
  check('"Sir ji, X available." keeps the part', profiles.polish(KALRA, 'Sir ji, 55810M75J30 available.') === '55810M75J30 available.');

  // A profile may not carry a figure — that is the only way a per-customer
  // ETA or discount could ever be substituted into a message.
  const refused = (k, v) => {
    try {
      profiles.auditValue('91test', k, v);
      return false;
    } catch {
      return true;
    }
  };
  check('a profile cannot carry a number', refused('terse', 5));
  check('a profile cannot carry an object', refused('note', { eta: 3 }));
  check('busyHours must be real hours', refused('busyHours', [99]));
  check('busyHours of 11 and 4 are fine', !refused('busyHours', [11, 16]));
  check('a sentence about them is fine', !refused('note', 'they never write sir'));

  // The brief the model gets says who they are and says it may not move a figure.
  const kalraBrief = profiles.briefFor(KALRA);
  check('the brief names them', /Kalra Motor/.test(kalraBrief));
  check('the brief forbids changing the terms', /same for every customer/i.test(kalraBrief));
  check('an unprofiled customer adds nothing to the brief', profiles.briefFor(STRANGER) === '');

  // ---- 14. Voice notes -> text for the helper ----
  console.log('\n[14] voice transcription');
  const speech = require('../src/integrations/speech');
  check('transcription is on exactly when a key is set', speech.enabled() === !!config.speech.apiKey);
  // No network call here: empty audio short-circuits before the API, and
  // that is the only branch safe to exercise once a real key is present.
  check('empty audio transcribes to nothing', (await speech.transcribe('', 'audio/ogg')) === null);
  // WhatsApp sends "audio/ogg; codecs=opus"; Gemini wants the bare type.
  check('the codec parameter is stripped', speech.mimeOf('audio/ogg; codecs=opus') === 'audio/ogg');
  check('a missing mime falls back to ogg', speech.mimeOf('') === 'audio/ogg');
  check('a non-audio mime is not passed through', speech.mimeOf('application/x-weird') === 'audio/ogg');
  // The transcript is for the reader, not the parser.
  check('the prompt asks for Roman letters, not Devanagari', /Hinglish/.test(speech.PROMPT));
  check('the prompt refuses to guess unclear words', /\[unclear\]/.test(speech.PROMPT));


  // ---- 15. Voice notes that become orders ----
  // A transcript is not a message: "16510M65L10" and "16510M65L70" sound the
  // same down a phone in a workshop. Nothing heard reaches the cart without
  // the customer reading it back and saying yes.
  console.log('\n[15] voice notes as orders');
  const voiceOrder = require('../src/core/voiceOrder');

  for (const yes of ['haan', 'yes', 'ok', 'hn', 'sahi hai', 'theek hai', 'correct', 'ji haan', 'Y']) {
    check(`"${yes}" is a yes`, voiceOrder.readAnswer(yes) === 'yes');
  }
  for (const no of ['nahi', 'no', 'galat', 'nhi', 'wrong']) {
    check(`"${no}" is a no`, voiceOrder.readAnswer(no) === 'no');
  }
  // "sahi hai?" is the customer asking US, not agreeing.
  check('a question mark is not agreement', voiceOrder.readAnswer('sahi hai?') === null);
  check('a part number is not an answer', voiceOrder.readAnswer('16510M65L10') === null);
  check('a sentence is not an answer', voiceOrder.readAnswer('kal bhej dena please') === null);

  voiceOrder.clear('sim-919000000021');
  voiceOrder.remember('sim-919000000021', [{ item: 'BP-1001', qty: 2 }], 'BP-1001 2 pise');
  check('what we heard is held, not ordered', (voiceOrder.get('sim-919000000021') || {}).lines.length === 1);
  check('taking it clears it', !!voiceOrder.take('sim-919000000021') && voiceOrder.get('sim-919000000021') === null);

  // Voice notes go to their own person; everything else is untouched.
  const esc = require('../src/core/escalation');
  check('a voice note goes to the voice helper', esc.helperFor({ reason: 'VOICE' }) === config.voiceEscalationNumber);
  for (const r of ['RATE', 'DOCUMENT', 'NOT_A_PART', 'NOT_IN_CATALOGUE', 'UNREADABLE']) {
    check(`a ${r} question still goes to the usual helper`, esc.helperFor({ reason: r }) === config.escalationNumber);
  }
  check('both helpers can answer', esc.helperNumbers().includes(config.escalationNumber) && esc.helperNumbers().includes(config.voiceEscalationNumber));

  // End to end, with transcription stubbed so the path below it runs for real.
  const speechMod = require('../src/integrations/speech');
  const realTranscribe = speechMod.transcribe;
  let heardNext = null;
  speechMod.transcribe = async () => heardNext;

  portal.setMockStock([
    { part_no: 'VN-1001', name: 'Voice Part', quantity: 50, price: 1, mrp: 1, vendor: 'K' },
  ]);
  const VN = '919000000022';
  const vChat = 'sim-' + VN;
  const asVoice = async (transcript, extra) => {
    heardNext = transcript;
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming(
      Object.assign(
        { from: VN, chatId: vChat, isGroup: false, body: '', mediaType: 'ptt', mediaBase64: 'AAAA', mediaMime: 'audio/ogg' },
        extra,
      ),
    );
  };

  await asVoice('VN-1001 2 pise bhej do');
  check('a heard part is read back, not ordered', /VN-1001/.test(sent(customer)) && !orders.findDraft(vChat));
  check('and the customer is asked', /^(?:right|sahi hai)\?$/im.test(sent(customer)));

  customer.transport.outbox.length = 0;
  await dm(customer, VN, 'haan');
  check('a yes turns it into a real order', !!orders.findDraft(vChat) && orders.findDraft(vChat).lines.length === 1);

  // A part the catalogue has never heard of is what a mis-heard digit
  // produces. It must reach a person, never be read back as though it were real.
  await asVoice('99999X99X99 2 pise');
  check('an unknown part is not read back', !/^(?:right|sahi hai)\?$/im.test(sent(customer)));
  // It reaches a person NAMING the part number, with the recording under it,
  // because the number is a machine's guess.
  check('an unknown part reaches a person', /Question \*#[\s\S]*99999X99X99/.test(sent(customer)));
  check('...and the recording goes with it', customer.transport.outbox.some((o) => o.audio));

  // A no is the case a person most needs to see.
  await asVoice('VN-1001 5 pise');
  check('a second voice note is read back too', /^(?:right|sahi hai)\?$/im.test(sent(customer)));
  customer.transport.outbox.length = 0;
  await dm(customer, VN, 'nahi');
  check('a no goes to a person with what we thought we heard', /VN-1001 5 pise/.test(sent(customer)));
  check('and the customer is told', /(heard that wrong|galat samjha)/i.test(sent(customer)));
  check('a rejected voice note adds nothing', orders.findDraft(vChat).lines.length === 1);

  // ANYTHING ELSE THEY SAID is a message they spoke instead of typing. 21 Sep,
  // live: "Maruti Suzuki Swift Dzire ka bumper price" was transcribed word for
  // word and still went to a person, because the only two things a transcript
  // could do was edit a list or carry a part number. Typed, that sentence gets
  // an answer; spoken, it must get the same one.
  customer.transport.outbox.length = 0;
  await asVoice('mera order ka kya hua');
  check('a spoken question is answered, not handed over', /(item|confirm)/i.test(sent(customer)));
  check('...and nobody was asked about it', !/Question \*#/.test(sent(customer)));

  // Only a note we could NOT read goes straight to a person, with the audio.
  customer.transport.outbox.length = 0;
  await asVoice(null);
  check('an unreadable voice note still reaches a person', /voice note/i.test(sent(customer)));
  check('and the customer is told someone is listening', /(listening|sun kar)/i.test(sent(customer)));

  // A transcript we DID read still reaches the helper above the recording
  // whenever the text path ends up asking them.
  customer.transport.outbox.length = 0;
  await asVoice('zzz omega bracket - 2');
  check('with the transcript above it', /Heard in their voice note:/.test(sent(customer)));
  check('...and the recording goes with it', customer.transport.outbox.some((o) => o.audio));

  // A PART NAMED IN WORDS, spoken. 21 Sep, live: "Maruti Suzuki Swift Dzire ka
  // bumper price" was transcribed word for word, and the customer was told
  // "check karke batata hoon" — no part number, no stock, and nobody checking.
  // The portal's analyze only understands part NUMBERS, so an inquiry by name
  // has to go through the catalogue search first, exactly as an order line
  // does. The mock portal does not search, so it is stubbed here.
  const realSearch = portal.searchByName;
  portal.searchByName = async (q) => {
    const rows = [
      { partNo: '71711M74L00', name: 'BUMPER FRONT | MARUTI SWIFT', available: 4, price: 3150, dealers: [] },
      { partNo: '71811M74L00', name: 'BUMPER REAR | MARUTI SWIFT', available: 2, price: 2990, dealers: [] },
    ].filter((r) => {
      const words = String(q).toLowerCase().split(/\s+/).filter((w) => /^(front|rear)$/.test(w));
      return words.every((w) => r.name.toLowerCase().includes(w));
    });
    return { total: rows.length, top: rows };
  };

  const VNAME = '919000000023';
  const nChat = 'sim-' + VNAME;
  customer.transport.outbox.length = 0;
  heardNext = 'Maruti Suzuki Swift ka bumper chahiye';
  await customer.transport.injectIncoming({
    from: VNAME, chatId: nChat, isGroup: false, body: '',
    mediaType: 'ptt', mediaBase64: 'AAAA', mediaMime: 'audio/ogg',
  });
  check('a part named in a voice note is searched in the catalogue', /71711M74L00/.test(sent(customer)));
  check('...and nobody is asked about it', !/Question \*#/.test(sent(customer)));

  // The list ends in "Kaunsa chahiye?" — so the answer to it has to work.
  // Showing options used to keep no state, and "front" came back as "no order
  // pending", which ends the sale on the message after the bot got it right.
  customer.transport.outbox.length = 0;
  await dm(customer, VNAME, 'front');
  check('and their answer to it picks the part', /71711M74L00/.test(sent(customer)));
  check('...not the other one', !/71811M74L00/.test(sent(customer)));
  portal.searchByName = realSearch;

  // The catalogue is searched on the PART words, with the car words used to
  // narrow — part names read "BUMPER FRONT | MARUTI SWIFT". Searching on the
  // leading words assumed the part comes first, which is how people type and
  // not how they speak ("Maruti Suzuki ka bumper chahiye").
  const partish = require('../src/core/partish');
  check('a maker is a car word', partish.isCarWord('maruti') && partish.isCarWord('suzuki'));
  check('...so is a model', partish.isCarWord('swift') && partish.isCarWord('baleno'));
  check('...and a part is not', !partish.isCarWord('bumper') && !partish.isCarWord('brake'));

  speechMod.transcribe = realTranscribe;


  // ---- 16. Sales team: numbers that ask, never order ----
  // Nine salespeople ask the bot on a customer's behalf. They must get the
  // answer and nothing else: no cart, no "confirm?", and no "how many do you
  // need?" — they are not buying. The number is pushed into config here
  // rather than read from .env, so this test does not depend on who is on
  // the team this month.
  console.log('');
  console.log('[16] sales team — inquiry-only numbers');
  const SALES16 = '919000000031';
  config.inquiryOnlyNumbers.push(SALES16);
  // Real hyphenated formats (Hyundai, Toyota), not made-up ones. "SL-1001"
  // reads as the name SL with a quantity of 1001 -- the same rule that makes
  // "Brake Pad - 5" work -- and no real catalogue number has only digits
  // after its hyphen.
  portal.setMockStock([
    { part_no: '58101-1RA00', name: 'Sales Part', quantity: 50, price: 1, mrp: 1, vendor: 'K' },
    { part_no: '04465-0K290', name: 'Gone Part', quantity: 0, price: 1, mrp: 1, vendor: 'K' },
  ]);
  const said16 = [];
  const ask16 = async (body, extra) => {
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming(
      Object.assign({ from: SALES16, chatId: 'sim-' + SALES16, isGroup: false, body, mediaType: 'chat' }, extra || {}),
    );
    const out = sent(customer);
    said16.push(out);
    return out;
  };

  const withQty = await ask16('58101-1RA00 2');
  check('sales team: a part with a quantity is answered', /58101-1RA00/.test(withQty));
  // The quantity asked is answered (founder, 6 Oct: "I have this much Qty and
  // this much I will procure"), but nothing is put in a cart or confirmed.
  check('sales team: the answer is no cart and no "confirm?"', !/confirm|cart|punch karun|sahi hai\?/i.test(withQty), withQty);

  const bare = await ask16('58101-1RA00');
  check('sales team: a bare part number is answered', /58101-1RA00/.test(bare));
  check('sales team: never asked "how many do you need"', !/how many|kitni quantity/i.test(bare));

  const gone = await ask16('04465-0K290 1');
  check('sales team: out of stock still gets the ETA line', /ETA = [0-9]+ days|ETA [0-9]+ (days|din)/.test(gone));

  // Voice goes through read-back and "haan" — the one path that ends in
  // processOrderLines from a stored confirmation rather than a typed message.
  const speech16 = require('../src/integrations/speech');
  const realT16 = speech16.transcribe;
  speech16.transcribe = async () => '58101-1RA00 3 pise';
  await ask16('', { mediaType: 'ptt', mediaBase64: 'AAAA', mediaMime: 'audio/ogg' });
  await ask16('haan');
  speech16.transcribe = realT16;

  check('sales team: no draft, on any kind of message', !orders.findDraft('sim-' + SALES16));
  check(
    'sales team: never shown a confirm prompt',
    !said16.some((t) => /(confirm sir[?]|confirm karun|confirm[?])/i.test(t)),
  );
  config.inquiryOnlyNumbers.splice(config.inquiryOnlyNumbers.indexOf(SALES16), 1);


  // ---- 17. What a helper's answer turns into ----
  // Every helper reply in this suite used to be a part number, which is why
  // this stayed hidden: a WORDED reply to a voice note went into the
  // customer's cart as an order line, and the sales team got a cart and a
  // "Reply YES" whenever a helper answered them.
  console.log('');
  console.log('[17] helper replies: words, parts, and the sales team');
  const speech17 = require('../src/integrations/speech');
  const realT17 = speech17.transcribe;
  speech17.transcribe = async () => null;
  portal.setMockStock([
    { part_no: '16510M65L10', name: 'Oil Filter', quantity: 50, price: 1, mrp: 1, vendor: 'K' },
  ]);
  const HELP17 = config.voiceEscalationNumber;
  const voiceThenReply17 = async (phone, helperWrites) => {
    const chat = 'sim-' + phone;
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({
      from: phone, chatId: chat, isGroup: false, body: '', mediaType: 'ptt', mediaBase64: 'AAAA', mediaMime: 'audio/ogg',
    });
    const q = customer.transport.outbox.find((o) => (o.text || '').includes('Question *#'));
    if (!q) return { raised: false, said: '', cart: [] };
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({
      from: HELP17, chatId: 'sim-' + HELP17, isGroup: false, body: helperWrites, contextId: q.id, mediaType: 'chat',
    });
    const said = customer.transport.outbox
      .filter((o) => !o.to || String(o.to).includes(phone) || o.chatId === chat)
      .map((o) => o.text || '')
      .join(' | ');
    const d = orders.findDraft(chat);
    return { raised: true, said, cart: d && d.lines ? d.lines.map((l) => l.requested || l.item) : [] };
  };

  const w17 = await voiceThenReply17('919800000171', 'Sir kal tak aa jayega');
  check('voice, helper replies in words: the customer is sent the words', w17.raised && /kal tak aa jayega/i.test(w17.said));
  check('voice, helper replies in words: the words are NOT a cart line', !w17.cart.some((c) => /kal tak/i.test(c)));
  check('voice, helper replies in words: no "Reply YES"', !/reply [*]?yes/i.test(w17.said));

  const n17 = await voiceThenReply17('919800000172', 'nahi hai abhi, kal aayega');
  check(
    'voice, "nahi..." is relayed, not "voice note is not available"',
    /kal aayega/i.test(n17.said) && !/voice note.{0,5} is not available/i.test(n17.said),
  );

  const p17 = await voiceThenReply17('919800000173', '16510M65L10');
  check('voice, a part-number reply is still looked up', /16510M65L10/.test(p17.said));
  check('voice, a part-number reply lands in the cart', p17.cart.length === 1);
  check('no "Reply YES" under a helper answer any more', !/reply [*]?yes/i.test(p17.said));

  // The sales team, through the same doors.
  const SALES17 = '919000000174';
  config.inquiryOnlyNumbers.push(SALES17);
  const s17 = await voiceThenReply17(SALES17, '16510M65L10');
  check('sales team, voice answered with a part: they are told', /16510M65L10/.test(s17.said));
  check('sales team, voice answered with a part: no cart', s17.cart.length === 0);

  const askPart17 = async (phone, body) => {
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({ from: phone, chatId: 'sim-' + phone, isGroup: false, body, mediaType: 'chat' });
    return customer.transport.outbox.find((o) => (o.text || '').includes('Question *#'));
  };
  const helperWrites17 = async (q, body) => {
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({
      from: config.escalationNumber, chatId: 'sim-' + config.escalationNumber, isGroup: false, body, contextId: q.id, mediaType: 'chat',
    });
    return customer.transport.outbox
      .filter((o) => String(o.to || '') !== config.escalationNumber)
      .map((o) => o.text || '')
      .join(' | ');
  };

  const qS17 = await askPart17(SALES17, '71717K71K71 2');
  const aS17 = qS17 ? await helperWrites17(qS17, '16510M65L10') : '';
  check('sales team, unknown part answered by the helper: no cart', !!qS17 && !orders.findDraft('sim-' + SALES17));
  check('sales team: never told to reply YES or place the order', !/reply [*]?yes|place the order/i.test(aS17));

  // Now learned. The next ask is answered from memory, with no helper — the
  // path that used to build a cart without anyone noticing.
  await dm(customer, SALES17, '71717K71K71 1');
  check('sales team, a part answered from memory: still no cart', !orders.findDraft('sim-' + SALES17));

  const qC17 = await askPart17(SALES17, '72727K72K72 1');
  const aC17 = qC17 ? await helperWrites17(qC17, 'correct') : '';
  check('sales team, helper says "correct": told it is on order', !!qC17 && /on order/i.test(aC17));
  check('sales team, helper says "correct": no "confirm and reserve"', !/reserve|confirm/i.test(aC17));

  config.inquiryOnlyNumbers.splice(config.inquiryOnlyNumbers.indexOf(SALES17), 1);
  speech17.transcribe = realT17;


  // ---- 18. The Maan Motors case, as it happened on 11 Sep ----
  // A customer asked for the selling price and the MRP of a coolant. The
  // helper answered both correctly, in words. The bot put the first answer in
  // the customer cart as an order line, LEARNED it as the coolant part number,
  // and turned the second into a stock check of a sentence. Section 17 covers
  // voice notes; these are the part and rate questions that actually broke.
  console.log('');
  console.log('[18] the Maan Motors case: worded answers to part and rate questions');
  const HELP18 = config.escalationNumber;
  const ITEM18 = 'Car Trends Antifreeze Radiator Coolant 1L';
  const ask18 = async (phone, reason, kind) => {
    customer.transport.outbox.length = 0;
    await escalation.create(customer, { chatId: 'sim-' + phone, customerPhone: phone, item: ITEM18, qty: 1, kind, reason });
    return customer.transport.outbox.find((o) => (o.text || '').includes('Question *#'));
  };
  const answer18 = async (q, words, phone) => {
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({
      from: HELP18, chatId: 'sim-' + HELP18, isGroup: false, body: words, contextId: q.id, mediaType: 'chat',
    });
    return customer.transport.outbox
      .filter((o) => !o.to || String(o.to).indexOf(phone) !== -1)
      .map((o) => o.text || '')
      .join(' | ');
  };

  const q18a = await ask18('919000000181', 'NOT_IN_CATALOGUE', 'order');
  const a18a = q18a ? await answer18(q18a, 'Its a Cartrends Coolant Green Color, Selling Price to Retailers is Rs 88', '919000000181') : '';
  check('part question, worded answer: the customer gets the words', a18a.indexOf('Selling Price to Retailers is Rs 88') !== -1);
  check('part question, worded answer: not dressed up as a confirmed order', a18a.indexOf('Confirm') === -1);
  check('part question, worded answer: nothing in the cart', !orders.findDraft('sim-919000000181'));
  check('part question, worded answer: the sentence is NOT learned as a part number', !knowledge.lookupAlias(ITEM18));

  const q18b = await ask18('919000000182', 'RATE', 'inquiry');
  const a18b = q18b ? await answer18(q18b, 'The MRP of this Product is Rs 320', '919000000182') : '';
  check('rate question, worded answer: the customer gets the words', a18b.indexOf('The MRP of this Product is Rs 320') !== -1);
  check('rate question, worded answer: no stock check of a sentence', a18b.indexOf('Stock check') === -1);

  // ---- 19. What es ki, iska, ye point at ----
  // M/S Maan Motors, 11 Sep: asked about a coolant, then wrote "Es ki MRP
  // kya h" and got "Kis part ka?" back. A pointer means the part we just
  // discussed; with nothing discussed the bot still asks rather than guess.
  console.log('');
  console.log('[19] follow-ups that point back at the part we just discussed');
  const focus19 = require('../src/core/focus');
  portal.setMockStock([
    { part_no: '16510M65L10', name: 'Oil Filter', quantity: 50, price: 1, mrp: 1, vendor: 'K' },
    { part_no: '13780M68P01', name: 'Air Filter', quantity: 50, price: 1, mrp: 1, vendor: 'K' },
  ]);
  const said19 = async (phone, body) => {
    customer.transport.outbox.length = 0;
    await dm(customer, phone, body);
    const toThem = customer.transport.outbox
      .filter((o) => !o.to || String(o.to).indexOf(phone) !== -1)
      .map((o) => o.text || '')
      .join(' | ');
    const q = customer.transport.outbox.find((o) => o.to === config.escalationNumber && (o.text || '').includes('Question *#'));
    return { said: toThem, q: q ? q.text : '' };
  };
  const F1 = '919000000191';
  await said19(F1, '99999X99X99 1');
  const f1 = await said19(F1, 'Es ki MRP kya h');
  check('"Es ki MRP kya h" is not answered with "Kis part ka?"', !/kis part ka|which part/i.test(f1.said));
  check('...and the rate question names the part we were discussing', f1.q.indexOf('99999X99X99') !== -1);
  const F2 = '919000000192';
  await said19(F2, '16510M65L10 2');
  const f2 = await said19(F2, 'iska stock hai?');
  check('"iska stock hai?" is answered about the part just discussed', f2.said.indexOf('16510M65L10') !== -1);
  check('...and "iska" is never looked up as a part', !/iska/i.test(f2.said) && !/iska/i.test(f2.q));
  const f3 = await said19(F2, '13780M68P01 ka rate kya hai');
  check('a part named in the message beats the one discussed', f3.said.indexOf('13780M68P01') !== -1 && f3.said.indexOf('16510M65L10') === -1);
  const F3 = '919000000193';
  const f4 = await said19(F3, 'Es ki MRP kya h');
  check('with nothing discussed, it still asks which part and asks no one', /kis part ka|which part/i.test(f4.said) && !f4.q);
  check('pointer words are recognised', focus19.pointsBack('Es ki MRP kya h') && focus19.pointsBack('iska rate') && focus19.pointsBack('ye kitna hai'));
  check('an ordinary English "is" is not a pointer', !focus19.pointsBack('Is the shop open today?'));
  check('"iska" and "Eski saleing" are not part names', focus19.isOnlyPointer('iska') && focus19.isOnlyPointer('Eski saleing'));
  check('a real part number is not a pointer', !focus19.isOnlyPointer('16510M65L10'));

  // ---- 20. Rate questions the parser used to read as orders ----
  // "13780M68P01 ka rate" had the rate word LAST, which RATE_RE never looked
  // for, so the part number made it an order and the customer asking a price
  // was asked how many. "oil filter ka rate" named the part by what it is and
  // got "Kis part ka?". The other half is as important: orders stay orders.
  console.log('');
  console.log('[20] rate questions: part number first, and part names');
  for (const r of ['13780M68P01 ka rate', '13780M68P01 rate', 'oil filter ki MRP', 'brake pad ke daam']) {
    check(r + ' is a rate question', (await ai.parseCustomerMessage(r, [])).intent === 'rate');
  }
  for (const r of ['16510M65L10 2', '16510M65L10 5 pise', '13780M68P01', 'same rate pe 5 bhej do']) {
    check(r + ' is still not a rate question', (await ai.parseCustomerMessage(r, [])).intent !== 'rate');
  }
  portal.setMockStock([
    { part_no: '16510M65L10', name: 'Oil Filter', quantity: 50, price: 1, mrp: 1, vendor: 'K' },
    { part_no: '13780M68P01', name: 'Air Filter', quantity: 50, price: 1, mrp: 1, vendor: 'K' },
  ]);
  // The mock portal has no name search; the live one does (11 Sep: 294 matches
  // for oil filter). Stand in for it, and put the real one back afterwards.
  const realSearch20 = portal.searchByName;
  portal.searchByName = async (q) => {
    const rows = [['16510M65L10', 'Oil Filter'], ['13780M68P01', 'Air Filter']].filter(
      ([, n]) => n.toLowerCase().indexOf(String(q).toLowerCase()) !== -1,
    );
    return { total: rows.length, top: rows.map(([partNo, name]) => ({ partNo, name })) };
  };
  const rate20 = async (phone, body) => {
    customer.transport.outbox.length = 0;
    await dm(customer, phone, body);
    const q = customer.transport.outbox.find((o) => o.to === config.escalationNumber && (o.text || '').includes('Question *#'));
    return { said: sent(customer), q: q ? q.text : '' };
  };
  const r20a = await rate20('919000000201', '13780M68P01 ka rate');
  check('13780M68P01 ka rate is not asked how many', !/how many|kitni quantity/i.test(r20a.said));
  check('...its answer names the part', r20a.said.indexOf('13780M68P01') !== -1);
  check('...and nothing went into the cart', !orders.findDraft('sim-919000000201'));
  const r20b = await rate20('919000000202', 'oil filter ka rate kya hai');
  check('oil filter ka rate kya hai finds the part by its name', r20b.said.indexOf('16510M65L10') !== -1);
  const r20c = await rate20('919000000203', 'aaj ka rate kya hai');
  check('aaj ka rate kya hai still asks which part, and asks no one', /kis part ka|which part/i.test(r20c.said) && !r20c.q);

  // 22 Sep, live: a voice note transcribed as "Maruti Suzuki Swift Dzire ka
  // front bumper kitne ka hai?" went to a person as "our team will send it".
  // The catalogue had the part and the portal had its price.
  portal.setMockStock([
    { part_no: '71711M79M00', name: 'BUMPER FRONT | MARUTI SWIFT DZIRE', quantity: 4, price: 2100, mrp: 2500, vendor: 'K' },
    { part_no: '71811M79M00', name: 'BUMPER REAR | MARUTI SWIFT DZIRE', quantity: 2, price: 2300, mrp: 2700, vendor: 'K' },
  ]);
  const bumpers20 = [['71711M79M00', 'BUMPER FRONT | MARUTI SWIFT DZIRE'], ['71811M79M00', 'BUMPER REAR | MARUTI SWIFT DZIRE']];
  portal.searchByName = async (q) => {
    const s = String(q).toLowerCase();
    if (!/bumper/.test(s)) return { total: 0, top: [] };
    const rows = bumpers20.filter(([, n]) => !/front|rear/.test(s) || n.toLowerCase().includes(s.match(/front|rear/)[0]));
    return { total: rows.length, top: rows.map(([partNo, name]) => ({ partNo, name, available: 3 })) };
  };
  const r20d = await rate20('919000000204', 'Maruti Suzuki Swift Dzire ka front bumper kitne ka hai?');
  check('a spoken part name with its price asked finds the part', r20d.said.includes('71711M79M00'));
  check('...gives its price', /₹/.test(r20d.said));
  check('...asks how many, to take the order', /how many|kitne piece/i.test(r20d.said));
  check('...and asks no one', !r20d.q && !/team/i.test(r20d.said));
  check('...nothing went into the cart', !orders.findDraft('sim-919000000204'));
  const r20e = await rate20('919000000205', 'Swift Dzire ka bumper kitne ka hai');
  check('a name that fits two parts asks which', /front|rear|kaunsa|which/i.test(r20e.said) && !r20e.q);
  const r20f = await rate20('919000000205', 'front');
  check('...and the pick is answered with its price', r20f.said.includes('71711M79M00') && /₹/.test(r20f.said));
  check('...not put in the cart', !orders.findDraft('sim-919000000205'));
  const r20g = await rate20('919000000206', 'Swift Dzire ka bumper kitne ka hai');
  check('the list is numbered and priced', /1\. 71711M79M00/.test(r20g.said) && /2\. 71811M79M00/.test(r20g.said) && /MRP ₹/.test(r20g.said));
  const r20h = await rate20('919000000206', '2');
  check('"2" picks the second part and prices it', r20h.said.includes('71811M79M00') && /kitne piece|how many/i.test(r20h.said));
  check('...not as a quantity', !orders.findDraft('sim-919000000206'));

  // 22 Sep, live, one chat: the car named once is the car for the next
  // question; "price kitna hai" and "account bna do" are not answers to
  // "Kaunsi gaadi?"; and "Create a customer" crashed on a stray variable.
  const seen20 = [];
  const searchWas20 = portal.searchByName;
  portal.searchByName = async (q) => { seen20.push(String(q)); return searchWas20(q); };
  await rate20('919000000207', 'Swift Dzire bumper price');
  const r20i = await rate20('919000000207', 'mera gaadi ka rear bumper kitne ka hai');
  check('the car named before is searched with the next part', seen20.some((q) => /rear bumper/i.test(q) && /dzire/i.test(q)));
  check('...and answers with that car\'s part', r20i.said.includes('71811M79M00'));
  portal.searchByName = searchWas20;
  const clar20 = require('../src/core/clarify');
  clar20.ask('sim-919000000208', { base: 'bumper', qty: 1 }, { facet: 1, text: 'Kaunsi gaadi?' });
  const r20j = await rate20('919000000208', 'Price kitna hai');
  check('"Price kitna hai" is not taken as the car', !clar20.get('sim-919000000208') && !/kaunsi gaadi/i.test(r20j.said));
  check('"Account bna do mera" opens an account', require('../src/core/customerCreate').wantsToStart('Account bna do mera'));
  const cust20 = require('../src/core/customers');
  const resolveWas20 = cust20.resolve;
  cust20.resolve = async (p) => (String(p).includes('919000000209') ? { found: false } : resolveWas20(p));
  const r20k = await rate20('919000000209', 'Create a customer');
  cust20.resolve = resolveWas20;
  check('"Create a customer" from a new number answers, and does not crash', /GST/i.test(r20k.said));
  require('../src/core/customerCreate').cancel('sim-919000000209');
  check('a model year is never a part word', require('../src/core/partish').isYear('2018') && !require('../src/core/partish').isYear('16510'));

  // 22 Sep, live: eighteen part numbers the portal did not know went to a
  // person and came back as eighteen "abhi confirm nahi ho paya" - while the
  // portal had sixteen of them as <number>5PK. Offer the close match, one at a
  // time, Haan / Nahi, then the whole order priced.
  portal.setMockStock([
    { part_no: '16510M65L10', name: 'Oil Filter', quantity: 50, price: 100, mrp: 120, vendor: 'K' },
    { part_no: '71761M67LA05PK', name: 'Bumper| Front Side | WagonR', quantity: 30, price: 50, mrp: 60, vendor: 'K' },
    { part_no: '71791M85S005PK', name: 'BUMPER | ERTIGA/SWIFT | FRONT LOWER', quantity: 26, price: 500, mrp: 560, vendor: 'K' },
  ]);
  const cat20 = [['71761M67LA05PK', 'Bumper| Front Side | WagonR', 30], ['71791M85S005PK', 'BUMPER | ERTIGA/SWIFT | FRONT LOWER', 26]];
  portal.searchByName = async (q) => {
    const w = String(q).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const rows = cat20.filter(([p]) => p.startsWith(w));
    return { total: rows.length, top: rows.map(([partNo, name, available]) => ({ partNo, name, available })) };
  };
  const near20 = await rate20('919000000210', '16510M65L10 2 pcs\n71761m67LA0 4 pcs\n71791m85S00 4 pcs\n71799Z99Z99 2 pcs');
  const asks20 = customer.transport.outbox.filter((o) => o.to === config.escalationNumber && /Question \*#/.test(o.text || ''));
  const asked20 = asks20.map((o) => o.text).join('\n');
  check('close matches are offered, not sent to a person', asks20.length === 1 && /71761M67LA05PK/.test(near20.said) && /\(1\/2\)/.test(near20.said));
  // A number with NO match goes to a person - with who is asking and the
  // whole list it came in - and the customer hears it is being checked.
  check('...a number with no match goes to a person', /71799Z99Z99/.test(asked20) && /Checking 71799Z99Z99|71799Z99Z99 check kar raha/i.test(near20.said));
  check('...who sees the customer\'s name and the whole list', /Mock Customer/.test(asked20) && /_Their message:_[\s\S]*71761m67LA0 4 pcs/.test(asked20));
  check('...and the part that WAS found is already in the order', (orders.findDraft('sim-919000000210') || { lines: [] }).lines.length === 1);
  check(
    '...asked as a plain question — no "Reply Yes or No" under it',
    !/Reply Yes or No|Haan ya Nahi likhiye/i.test(near20.said),
  );
  const near20b = await rate20('919000000210', 'haan');
  check('"haan" adds the close match with the quantity asked', (orders.findDraft('sim-919000000210').lines.find((l) => /71761M67LA05PK/.test(l.partNo || l.item)) || {}).qty === 4);
  check('...and the next one is asked', /\(2\/2\)/.test(near20b.said) && /71791M85S005PK/.test(near20b.said));
  const near20c = await rate20('919000000210', 'nahi');
  check('"nahi" says sorry, not available', /Sorry, 71791m85S00 available nahi hai/i.test(near20c.said));
  check('...and the last answer brings the whole order priced, with pieces', /16510M65L10 x2/.test(near20c.said) && /71761M67LA05PK x4/.test(near20c.said) && /total/i.test(near20c.said) && /confirm/i.test(near20c.said));
  check('...with the refused part left out', !orders.findDraft('sim-919000000210').lines.some((l) => /71791M85S0/.test(l.partNo || l.item)));
  check('a pack part says so in the question', /71761M67LA05PK\* \(5 ka pack\)|71761M67LA05PK\* \(pack of 5\)/.test(near20.said) && /4 pcs/.test(near20.said));
  orders.clearDraft && orders.clearDraft('sim-919000000210');

  // The founder's example, 22 Sep: "cartrend wiper blade 16 number 10 pcs"
  // is not on the portal. It goes to the helper with who is asking and what
  // they sent; the helper's words go to the customer AND are kept, so the next
  // customer asking the same thing gets them without anyone being asked.
  {
    const k20 = require('../src/core/knowledge');
    customer.transport.outbox.length = 0;
    await dm(customer, '919000000292', 'cartrend wiper blade 16 number 10 pcs');
    const wq = customer.transport.outbox.find((o) => o.to === config.escalationNumber && /Question \*#/.test(o.text || '') && /wiper/i.test(o.text || ''));
    check('a part the portal does not have goes to the helper, with who is asking', Boolean(wq) && /Mock Customer/.test(wq.text));
    // The founder's instruction, word for word. The portal spells one size
    // with a space ("CTWBSI26P-16 Inch") and the rest without.
    const sizes20 = ['12', '14', '16', '17', '18', '19', '20', '21', '22', '24', '26'];
    const spell20 = (n) => (n === '16' ? 'CTWBSI26P-16 Inch' : `CTWBSI26P-${n}INCH`);
    portal.setMockStock(sizes20.map((n) => ({ part_no: spell20(n), name: `Wiper Blade | ${n} Inches | All Cars`, quantity: 100, price: 40, mrp: 60, vendor: 'K' })));
    const searchMock20 = portal.searchByName;
    portal.searchByName = async (q) => {
      const w = String(q).toUpperCase().replace(/[^A-Z0-9]/g, '');
      const rows = sizes20.map(spell20).filter((p) => p.toUpperCase().replace(/[^A-Z0-9]/g, '').startsWith(w));
      return { total: rows.length, top: rows.map((p) => ({ partNo: p, name: 'Wiper Blade | ' + p, available: 100 })) };
    };
    const TEACH20 =
      'Whenever any customer ask for Wiper Blade for Cartrends then it has sizes. 12 INCHES PART NUMBER: CTWBSI26P-12INCH, 14 INCHES PART NUMBER: CTWBSI26P-14INCH,  16 INCHES PART NUMBER: CTWBSI26P-16 Inch, 17 INCHES PART NUMBER: CTWBSI26P-17INCH, 18 INCHES PART NUMBER: CTWBSI26P-18INCH, 19 INCHES PART NUMBER: CTWBSI26P-19INCH, 20 INCHES PART NUMBER: CTWBSI26P-20INCH, 21 INCHES PART NUMBER: CTWBSI26P-21INCH, 22 INCHES PART NUMBER: CTWBSI26P-22INCH, 24 INCHES PART NUMBER: CTWBSI26P-24INCH, 26 INCHES PART NUMBER: CTWBSI26P-26INCH';
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({
      from: config.escalationNumber, chatId: 'sim-' + config.escalationNumber, isGroup: false, body: TEACH20, contextId: wq && wq.id, mediaType: 'chat',
    });
    const toCust20 = customer.transport.outbox.filter((o) => String(o.to).indexOf('919000000292') >= 0).map((o) => o.text || '').join('\n');
    check('...the instruction is NOT forwarded to the customer', !/Whenever any customer/i.test(toCust20));
    check('...the customer gets the portal\'s answer for the 16 inch', /CTWBSI26P-16 Inch/.test(toCust20) && (orders.findDraft('sim-919000000292') || { lines: [] }).lines.some((l) => l.partNo === 'CTWBSI26P-16 Inch' && l.qty === 10));
    check('...and the helper is told what was learned', customer.transport.outbox.some((o) => o.to === config.escalationNumber && /11 sizes/.test(o.text || '')));
    check('...the whole range is learned', k20.lookupAlias('cartrend wiper blade 18 number') === 'CTWBSI26P-18INCH' && k20.lookupAlias('Cartrends wiper blade 16 inch') === 'CTWBSI26P-16 Inch');
    customer.transport.outbox.length = 0;
    await dm(customer, '919000000293', 'Cartrend wiper blade 18 number 5 pcs');
    check('the next customer asking for another size gets it from the portal', (orders.findDraft('sim-919000000293') || { lines: [] }).lines.some((l) => l.partNo === 'CTWBSI26P-18INCH' && l.qty === 5));
    check('...and nobody is asked again', !customer.transport.outbox.some((o) => o.to === config.escalationNumber && /Question \*#/.test(o.text || '')));
    check('another brand\'s blade is not answered from this range', k20.lookupAlias('bosch wiper blade 16') === null);
    portal.searchByName = searchMock20;
    portal.setMockStock([
      { part_no: '16510M65L10', name: 'Oil Filter', quantity: 50, price: 100, mrp: 120, vendor: 'K' },
      { part_no: '71761M67LA05PK', name: 'Bumper| Front Side | WagonR', quantity: 30, price: 50, mrp: 60, vendor: 'K' },
      { part_no: '71791M85S005PK', name: 'BUMPER | ERTIGA/SWIFT | FRONT LOWER', quantity: 26, price: 500, mrp: 560, vendor: 'K' },
    ]);
  }

  // DISCOUNT RULES (founder, 22 Sep). Every rule - set up by the agent for a
  // new account, or a change to one that exists - goes to the Sales Head as
  // "OK DSC-…" first; the portal is only touched once it is approved. A
  // part-wise rule is set in %, with the portal's MRP shown (29 Sep).
  {
    const cc20 = require('../src/core/customerCreate');
    const ds20 = require('../src/core/discountSetup');
    const cr20 = require('../src/config').creation;
    const apprWas20 = cr20.approvers;
    const dpCfg20 = require('../src/config').dealerPortal;
    const listWas20 = dpCfg20.listPriceAccountId;
    dpCfg20.listPriceAccountId = 3822; // the house account MRPs are read from, as live
    cr20.approvers = { 919999492550: 'Prateek Sir', 919800000666: 'Shad' };
    // 29 Sep: a new customer is approved only by the customer approver (Arun
    // Sir live; the approver above here), and Prateek Sir hears of every
    // customer decision and every discount setup (a stand-in number here).
    const PRATEEK20 = '919800000555';
    cr20.accountApprovers = { 919999492550: 'Arun Sir' };
    cr20.accountDecisionNotify = { [PRATEEK20]: 'Prateek Sir' };
    cr20.discountSetupNotify = { [PRATEEK20]: 'Prateek Sir' };
    // 30 Sep: Arun Sir approves every discount on WhatsApp first (a stand-in).
    const ARUN20 = '919800000444';
    const discApprWas20 = cr20.discountApprovers;
    cr20.discountApprovers = { [ARUN20]: 'Arun Sir' };
    const toArun20 = (out) => out.filter((o) => String(o.to).indexOf(ARUN20) >= 0).map((o) => o.text || '').join(String.fromCharCode(10));
    const toPrateek20 = (out) => out.filter((o) => String(o.to).indexOf(PRATEEK20) >= 0).map((o) => o.text || '').join(String.fromCharCode(10));
    const APPR20 = '919999492550';
    const AGENT20 = '919000000301';
    const agentChat20 = 'sim-' + AGENT20;
    const tt20 = (en, hi) => hi;
    const say20 = async (from, body, buttonId) => {
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ from, chatId: 'sim-' + from, isGroup: false, body, buttonId: buttonId || null, mediaType: 'chat' });
      return customer.transport.outbox;
    };
    const text20 = (out) => out.map((o) => o.text || '').join('\n');
    const dscIn20 = (out) => ((text20(out).match(/DSC-[A-Z0-9]{4}/) || [])[0]);
    const discountSetup20 = () => require('../src/core/discountSetup').get(agentChat20);
    const discountSetup20Cancel = () => require('../src/core/discountSetup').cancel(agentChat20);
    try {
      // ---- a new account: the agent's brand rule ----
      const form20 = {
        chatId: agentChat20,
        byName: 'Shubham',
        answers: { requestId: 'WA-DSC20', phone: '919000000302', name: 'KALRA MOTORS', businessType: 'retailer', contactPerson: 'Kalra', email: 'k@example.com', gstNo: '06CIYPK2053H1ZZ', city: 'Gurgaon', state: 'Haryana', pin: '122001', address: 'Shop G2' },
      };
      cc20.park(form20);
      customer.transport.outbox.length = 0;
      await customer.startDiscountSetup({ chatId: agentChat20, from: AGENT20 }, form20, (text) => customer.askDiscount({ chatId: agentChat20, from: AGENT20 }, text), tt20);
      check('the agent is asked for the discount: brand or part', /Brand wise ya Part wise/.test(text20(customer.transport.outbox)));
      await say20(AGENT20, 'Brand wise', 'DSC_BRAND');
      check('the brand is written as the portal writes it', /CARTRENDS — kitna discount/.test(text20(await say20(AGENT20, 'cartrend'))));
      await say20(AGENT20, '12');
      for (let i = 0; i < 4; i++) await say20(AGENT20, 'skip');
      const sum20 = text20(await say20(AGENT20, '3 mahine'));
      check('the rule is named customer + brand + discount', /KALRA MOTORS CARTRENDS 12%/.test(sum20) && /Min qty: 1/.test(sum20) && /3 months/.test(sum20));
      // 30 Sep, founder: ARUN SIR approves a discount on WhatsApp first; his
      // decision goes to Prateek Sir, who approves the rule as Super Admin.
      const sent20 = await say20(AGENT20, 'Haan', 'DSC_YES');
      const id20 = dscIn20(sent20) || ((toArun20(sent20).match(/DSC-[A-Z0-9]{4}/) || [])[0]);
      check('the discount goes to Arun Sir for approval, with OK / NO', /OK DSC-/.test(toArun20(sent20)) && /KALRA MOTORS/.test(toArun20(sent20)), toArun20(sent20));
      // Founder, 9 Oct: "when msg send for approval add button of done and rejected".
      const btn20 = sent20.find((o) => String(o.to).indexOf(ARUN20) >= 0 && o.buttons);
      check('...with ✅ Done / ❌ Rejected buttons that answer OK / NO', btn20 && btn20.buttons[0] === 'OK ' + id20 && btn20.buttons[1] === 'NO ' + id20, JSON.stringify(btn20 && btn20.buttons));
      check('...not to the Sales Head, and nothing to Prateek Sir yet', !sent20.some((o) => o.to === APPR20) && !toPrateek20(sent20));
      check('...the agent is told it is with Arun Sir', /Arun Sir ko approval ke liye bhej diya/.test(text20(sent20)), text20(sent20));
      await say20(AGENT20, 'Bas itna', 'DSC_MORE_NO');
      check('someone else cannot decide it', /sirf Arun Sir/.test(text20(await say20(APPR20, 'OK ' + id20))));
      // A TAP on ✅ Done, as the Cloud webhook delivers it (mediaType "interactive").
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ from: ARUN20, chatId: 'sim-' + ARUN20, isGroup: false, body: 'OK ' + id20, buttonId: 'OK ' + id20, mediaType: 'interactive' });
      const ok20d = customer.transport.outbox;
      const note20 = toPrateek20(ok20d);
      check('Arun Sir\'s OK is told to Prateek Sir: approved by Arun Sir, who set it, for whom, what', /Approved by Arun Sir/.test(note20) && /Discount setup\* by Shubham/.test(note20) && /KALRA MOTORS/.test(note20) && /Brand CARTRENDS — \*12%\*/.test(note20) && /new account WA-DSC20 is approved/.test(note20), note20);
      check('...and the agent is told Arun Sir approved it', customer.transport.outbox.some((o) => String(o.to).indexOf(AGENT20) >= 0 && /Arun Sir ne .* approve kar diya/.test(o.text || '')));
      const before20 = (await portal.listDiscountRules()).length;
      // the account is approved: the rule goes to the portal with it
      // Only the customer approver decides a new customer.
      customer.transport.outbox.length = 0;
      const shad20 = text20(await say20('919800000666', 'OK WA-DSC20'));
      check('another approver cannot approve a new customer', /Naye customer ka approval ab Arun Sir karte hain/.test(shad20) && require('../src/core/customerCreate').parked('WA-DSC20'), shad20);
      customer.transport.outbox.length = 0;
      await customer.decideNewCustomer({ chatId: 'sim-' + APPR20, from: APPR20 }, { yes: true, requestId: 'WA-DSC20' }, async () => true, tt20);
      const ok20 = toPrateek20(customer.transport.outbox);
      check('an approved customer is told to Prateek Sir, with who opened it', /New customer: KALRA MOTORS/.test(ok20) && /Approved by: (Prateek Sir|Arun Sir)/.test(ok20) && /Opened by: Shubham/.test(ok20), ok20);
      check('...and to the customer', customer.transport.outbox.some((o) => String(o.to).indexOf('919000000302') >= 0 && /account khul gaya/i.test(o.text || '')));
      const rules20 = await portal.listDiscountRules();
      const made20 = rules20[rules20.length - 1] || {};
      check('when the account opens the rule is written to the portal', rules20.length === before20 + 1 && made20.rule_type === 'BRAND' && made20.brand === 'CARTRENDS' && made20.discount_value === 12);
      check('...as PENDING, for the Super Admin to approve there', made20.approval_status === 'PENDING', made20.approval_status);
      const watch20 = require('../src/core/discountWatch');
      check('...and it is watched for that approval', watch20.pending().some((w) => String(w.ruleId) === String(made20.rule_id || made20.id)));
      check('...for the customer as the portal has them, for 3 months from today', made20.dealer_id === 1 && /^Mock Customer CARTRENDS 12%/.test(made20.rule_name) && Date.parse(made20.valid_to) - Date.parse(made20.valid_from) > 85 * 864e5, made20.rule_name);
      // Founder, 8 Oct: "show agent name who request for discount in dealer portal".
      check('...its name on the portal says which agent asked for it', / \(by [^)]+\)$/.test(made20.rule_name), made20.rule_name);
      check('a customer registering themselves is not asked for a discount', !ds20.pending('sim-919000000302'));

      // ---- a part-wise rule, set in % ----
      portal.setMockStock([{ part_no: '16510M65L10', name: 'Oil Filter', quantity: 50, price: 90, mrp: 200, vendor: 'K' }]);
      const form21 = { chatId: agentChat20, byName: 'Shubham', answers: { ...form20.answers, requestId: 'WA-DSC21', phone: '919000000303' } };
      cc20.park(form21);
      await customer.startDiscountSetup({ chatId: agentChat20, from: AGENT20 }, form21, (text) => customer.askDiscount({ chatId: agentChat20, from: AGENT20 }, text), tt20);
      await say20(AGENT20, 'Part wise', 'DSC_PART');
      const mrp21 = text20(await say20(AGENT20, '16510M65L10'));
      // 8 Oct, founder: "give agent an option … in sale rate or in percentage".
      check('part-wise: the portal MRP is shown and the agent asked HOW — percentage or sale rate', /MRP ₹200/.test(mrp21) && /Discount kaise set karna hai/.test(mrp21) && /Percentage \(%\)/.test(mrp21) && /Sale rate \(₹\)/.test(mrp21), mrp21);
      check('...percentage: the discount asked in %', /Kitna discount \(%\)/.test(text20(await say20(AGENT20, '1'))));
      check('...and the price it sells at is shown', /MRP ₹200 pe 15% discount: ₹170 mein bikega/.test(text20(await say20(AGENT20, '15'))));
      for (let i = 0; i < 4; i++) await say20(AGENT20, 'skip');
      await say20(AGENT20, '30 din');
      const sent21 = await say20(AGENT20, 'Haan', 'DSC_YES');
      check('...and nothing about it goes to the Sales Head', !sent21.some((o) => o.to === APPR20));
      await say20(AGENT20, 'Bas itna', 'DSC_MORE_NO');

      // ---- the SALE RATE way (8 Oct): ₹170 on MRP ₹200 is set as 15% ----
      const form21b = { chatId: agentChat20, byName: 'Shubham', answers: { ...form20.answers, requestId: 'WA-DSC21B', phone: '919000000305' } };
      cc20.park(form21b);
      await customer.startDiscountSetup({ chatId: agentChat20, from: AGENT20 }, form21b, (text) => customer.askDiscount({ chatId: agentChat20, from: AGENT20 }, text), tt20);
      await say20(AGENT20, 'Part wise', 'DSC_PART');
      await say20(AGENT20, '16510M65L10');
      check('...sale rate: the rate is asked, below the MRP', /Sale rate kitna \(₹\)\? \(MRP ₹200 se kam\)/.test(text20(await say20(AGENT20, '2'))));
      check('...a rate at or above the MRP is asked again', /MRP \(₹200\) se kam sale rate/.test(text20(await say20(AGENT20, '250'))));
      const rate21 = text20(await say20(AGENT20, '170'));
      check('...₹170 on MRP ₹200 is worked out as 15% — the discount is set in %', /₹170 \/ MRP ₹200 = 15% discount/.test(rate21) && discountSetup20().draft.value === 15, rate21);
      discountSetup20Cancel();
      const form21c = { chatId: agentChat20, byName: 'Shubham', answers: { ...form20.answers, requestId: 'WA-DSC21C', phone: '919000000306' } };
      cc20.park(form21c);
      await customer.startDiscountSetup({ chatId: agentChat20, from: AGENT20 }, form21c, (text) => customer.askDiscount({ chatId: agentChat20, from: AGENT20 }, text), tt20);
      await say20(AGENT20, 'Part wise', 'DSC_PART');
      await say20(AGENT20, '16510M65L10');
      check('..."₹150" given at the how-question is the sale rate at once (25%)', /₹150 \/ MRP ₹200 = 25% discount/.test(text20(await say20(AGENT20, '₹150'))));
      discountSetup20Cancel();
      cc20.unpark('WA-DSC21B');
      cc20.unpark('WA-DSC21C');
      // rejected with the account: the rule goes with it
      const waiting21 = ds20.forAccount('WA-DSC21').map((r) => r.id);
      customer.transport.outbox.length = 0;
      await customer.decideNewCustomer({ chatId: 'sim-' + APPR20, from: APPR20 }, { yes: false, requestId: 'WA-DSC21' }, async () => true, tt20);
      const no21 = toPrateek20(customer.transport.outbox);
      check('a rejected customer is told to Prateek Sir, the agent and the customer', /rejected by/.test(no21) && customer.transport.outbox.some((o) => String(o.to).indexOf('919000000303') >= 0) && customer.transport.outbox.some((o) => o.to === agentChat20 || String(o.to).indexOf(AGENT20) >= 0), no21 + ' | ' + JSON.stringify(customer.transport.outbox.map((o) => o.to)));
      check('a rejected account takes its discount rules with it', waiting21.length === 1 && !ds20.find(waiting21[0]));

      // ---- an AGENT changes an EXISTING customer's discount ----
      // Only the sales team sets discounts (founder, 25 Sep): the agent names
      // the customer by phone, is shown the account, and says yes first.
      portal._setMockDiscountRules([
        { id: 501, rule_id: 501, rule_type: 'BRAND', brand: 'CARTRENDS', dealer_id: 1, discount_mode: 'PERCENT', discount_value: 12, is_active: true, approval_status: 'APPROVED', rule_name: 'Mock Customer CARTRENDS 12%' },
        { id: 502, rule_id: 502, rule_type: 'BRAND', brand: 'BOSCH', dealer_id: 999, discount_mode: 'PERCENT', discount_value: 5, is_active: true, approval_status: 'APPROVED', rule_name: 'Other BOSCH 5%' },
      ]);
      portal.setMockCustomers([{ id: 1, name: 'Mock Customer', phone: '919000000304', gst_no: '07AAAAA0000A1Z5', address: 'Karol Bagh, Delhi', credit_limit: '50000.00', credit_days: 7, balance: '1200' }]);
      const teamWas22 = cr20.team;
      cr20.team = { ...(teamWas22 || {}), [AGENT20]: 'Shubham' };
      const CUST22 = '919000000304';
      check('a customer asking is not given a discount setup', !/Kis customer ka discount|discount rules/i.test(text20(await say20(CUST22, 'mera discount change karna hai'))));
      check('an agent is asked for the customer by phone or GST', /phone number ya GST number/i.test(text20(await say20(AGENT20, 'discount change karna hai'))));
      const card22 = text20(await say20(AGENT20, '9000000304'));
      check('...shown the customer in full before anything starts', /\*Mock Customer\*/.test(card22) && /GST: 07AAAAA0000A1Z5/.test(card22) && /Isi customer ka discount setup karein/.test(card22));
      const list22 = text20(await say20(AGENT20, 'haan'));
      check('...then shown their rules only', /1\. Mock Customer CARTRENDS 12% — 12%/.test(list22) && !/BOSCH/.test(list22));
      check('...and asked the new %', /Abhi 12% hai\. Naya discount %/.test(text20(await say20(AGENT20, '1'))));
      // The new % sends it: there is no "Send for approval?" any more (25 Sep,
      // live — the next message was read as a no and the change was lost).
      const sent22 = await say20(AGENT20, '15');
      check('...shown the change as it is sent', /12% → 15%/.test(text20(sent22)));
      check('the change goes to Arun Sir, and the portal is not touched yet', /DSC-/.test(toArun20(sent22)) && (await portal.listDiscountRules())[0].discount_value === 12, toArun20(sent22));
      const id22 = (toArun20(sent22).match(/DSC-[A-Z0-9]{4}/) || [])[0];
      const ok22d = await say20(ARUN20, 'OK ' + id22);
      const note22 = toPrateek20(ok22d);
      check('Arun Sir\'s OK: Prateek Sir is told and asked to approve rule #501 on Super Admin', /Approved by Arun Sir/.test(note22) && /Discount change\* by Shubham/.test(note22) && /12% → \*15%\*/.test(note22) && /approve or reject rule #501 on the Dealer Portal \(Super Admin\)/.test(note22), note22);
      check('...with a short brief about the customer (what the portal knows, and discounts now)', /Customer: \*Mock Customer\*\n/.test(note22) && /Discounts now: /.test(note22), note22);
      const rule22 = (await portal.listDiscountRules())[0];
      check('...and the change is on the portal now, only the discount changed', rule22.discount_value === 15 && rule22.brand === 'CARTRENDS' && rule22.rule_name === 'Mock Customer CARTRENDS 15% (by Shubham)', JSON.stringify(rule22));
      check('...waiting for the Super Admin again, as the portal puts any change', rule22.approval_status === 'PENDING', rule22.approval_status);
      check('...and the agent is told it waits for the Super Admin', ok22d.some((o) => String(o.to).indexOf(AGENT20) >= 0 && /Dealer Portal pe approval ke liye bhej diya/.test(o.text || '') && /rule #501/.test(o.text || '')), text20(ok22d));
      // The Super Admin approves it on the portal: the agent hears it.
      rule22.approval_status = 'APPROVED';
      customer.transport.outbox.length = 0;
      const told22 = await require('../src/core/discountWatch').checkOnce(customer);
      check('once approved on the portal, the agent is told orders get it from now', told22.some((x) => String(x.ruleId) === '501' && x.status === 'APPROVED') && customer.transport.outbox.some((o) => String(o.to).indexOf(AGENT20) >= 0 && /approve ho gaya — ab se order pe discount lagega/.test(o.text || '')), text20(customer.transport.outbox));
      // 29 Sep, founder: "the approved msg goes to agent but not to customer".
      const toCust22 = customer.transport.outbox.filter((o) => String(o.to).indexOf(CUST22) >= 0).map((o) => o.text || '').join('\n');
      check('...and the CUSTOMER is told too, on their own number, with the discount', /discount set ho gaya|discount is now set/i.test(toCust22) && /15%/.test(toCust22), toCust22 || JSON.stringify(customer.transport.outbox.map((o) => o.to)));
      check('...and the agent hears that the customer was told', customer.transport.outbox.some((o) => String(o.to).indexOf(AGENT20) >= 0 && /Customer ko bhi bata diya/.test(o.text || '')));
      check('...and is told only once', (await require('../src/core/discountWatch').checkOnce(customer)).length === 0);
      // 30 Sep, founder: a discount set up for a customer, then "order karna
      // hai" is that customer's order - "bot didn't ask for which customer";
      // after a "hi" it asks.
      // Every agent is on the sales team as well (30 Sep: "all the sales agent
      // can create customer, discount, order").
      config.salesTeamNumbers.push(AGENT20);
      const ord22 = text20(await say20(AGENT20, 'order karna hai'));
      check('after a discount for Mock Customer, "order karna hai" is their order - not "which customer?"', /Mock Customer/.test(ord22) && !/Kis customer|Which customer/i.test(ord22), ord22);
      await say20(AGENT20, 'hi');
      const ord22b = text20(await say20(AGENT20, 'I want to order'));
      check('...and after "hi" the same ask is "which customer?"', /Kis customer|Which customer/i.test(ord22b) && !/Mock Customer/.test(ord22b), ord22b);
      config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(AGENT20), 1);
      require('../src/core/salesOrder').clear(agentChat20);
      if (orders.findDraft(agentChat20)) orders.cancel(orders.findDraft(agentChat20));
      // ARUN SIR REJECTS: nothing on the portal; Prateek Sir, the agent and
      // the customer are told.
      await say20(AGENT20, 'discount change karna hai');
      await say20(AGENT20, '9000000304');
      await say20(AGENT20, 'haan');
      await say20(AGENT20, '1');
      const sent23 = await say20(AGENT20, '20');
      const id23 = (toArun20(sent23).match(/DSC-[A-Z0-9]{4}/) || [])[0];
      const no23 = await say20(ARUN20, 'NO ' + id23);
      check('Arun Sir\'s NO: nothing changes on the portal', (await portal.listDiscountRules())[0].discount_value === 15);
      check('...Prateek Sir is told it was rejected by Arun Sir', /Rejected by Arun Sir/.test(toPrateek20(no23)) && /Nothing was set on the Dealer Portal/.test(toPrateek20(no23)), toPrateek20(no23));
      // Founder, 8 Oct: a discount is shown only once the Super Admin
      // approves it — a rejected one reaches the agent, never the customer.
      check('...and the agent is told — not the customer', no23.some((o) => String(o.to).indexOf(AGENT20) >= 0 && /approve nahi kiya/.test(o.text || '')) && !no23.some((o) => String(o.to).indexOf(CUST22) >= 0), JSON.stringify(no23.map((o) => o.to)));
      cr20.team = teamWas22;

      // ---- a yes typed any way at all (29 Sep, live: a sales agent) ----
      // "Hnnn", "Hn", "Ofcourse", "Haaaaan" were each answered with the same
      // question again. The model reads the reply against the question; with
      // no model, the fallback still reads a stretched word as its short self.
      const rr25 = require('../src/core/replyReader');
      check('fallback: the six live yeses are yes', ['Hnnn', 'Hnnn', 'Hn', 'Ofcourse', 'Haaaaan', 'Hn'].every((x) => rr25._fallback(x) === 'yes'));
      check('fallback: a no, and a message of its own, are not yes', rr25._fallback('nhi rehne do') === 'no' && rr25._fallback('Maruti ka headlight kitne ka hai') === 'other' && rr25._fallback('16510M68K00 2') === 'other');
      const ai25 = require('../src/core/ai');
      const keyWas25 = require('../src/config').gemini.apiKey;
      const asked25 = [];
      require('../src/config').gemini.apiKey = 'test-key';
      ai25._setModel(async (system, user) => {
        if (!/^You are reading one WhatsApp reply from a member of the Cartrends sales team/.test(system)) return { intent: 'other' };
        asked25.push(user);
        return { answer: /jhakaas/.test(user) ? 'yes' : 'unclear', why: 'stub', say: 'Matlab bhej doon, sir?' };
      });
      try {
        portal.setMockCustomers([{ id: 1, name: 'Mock Customer', phone: '919000000304', gst_no: '07AAAAA0000A1Z5', address: 'Karol Bagh, Delhi', credit_limit: '50000.00', credit_days: 7, balance: '1200' }]);
        cr20.team = { ...(cr20.team || {}), [AGENT20]: 'Shubham' };
        await say20(AGENT20, 'discount change karna hai');
        await say20(AGENT20, '9000000304');
        const on25 = text20(await say20(AGENT20, 'jhakaas'));
        check('model: a yes no list knows goes on to the rules', /discount rules/i.test(on25) && /1\. Mock Customer CARTRENDS/.test(on25), on25);
        check('...read with the question that was asked', asked25.some((u) => /Mock Customer ka discount setup karein\?/.test(u) && /Their reply:\njhakaas/.test(u)));
      } finally {
        ai25._setModel(null);
        require('../src/config').gemini.apiKey = keyWas25;
        cr20.team = teamWas22;
        ds20.cancel(agentChat20);
      }

      // ---- "Costamber creat karni h" (29 Sep, live: Nirmal) ----
      // Spelt past the word list: Gemini reads it, and the form opens.
      {
        const ai26 = require('../src/core/ai');
        const cfg26 = require('../src/config');
        const keyWas26 = cfg26.gemini.apiKey;
        const teamWas26 = cr20.team;
        cr20.team = { ...(teamWas26 || {}), 919800000401: 'Nirmal' };
        cfg26.gemini.apiKey = 'test-key';
        ai26._setModel(async (system) => (/^A member of the Cartrends sales team/.test(system) ? { newAccount: true, why: 'stub' } : { intent: 'other' }));
        try {
          const out26 = text20(await say20('919800000401', 'Costamber creat karni h'));
          check('an agent asking for a customer account in any spelling gets the form', /Kiska account banana hai/.test(out26) && require('../src/core/customerCreate').pending('sim-919800000401'), out26);
        } finally {
          ai26._setModel(null);
          cfg26.gemini.apiKey = keyWas26;
          require('../src/core/customerCreate').cancel('sim-919800000401');
          cr20.team = teamWas26;
        }
        check('...and "Hi" never asks Gemini', (await require('../src/core/replyReader').wantsNewAccount('Hi')) === false);
      }

      // ---- the same flow with NOTHING TAPPED ----
      // The bot sends no buttons any more, so every step above has to work
      // typed. No buttonId anywhere below.
      const AGENT24 = '919000000303';
      const form24 = {
        chatId: 'sim-' + AGENT24,
        byName: 'Shubham',
        answers: { requestId: 'WA-DSC24', phone: '919000000304', name: 'SHARMA AUTO', businessType: 'retailer', contactPerson: 'Sharma', email: 's@example.com', gstNo: '06CIYPK2053H1ZZ', city: 'Gurgaon', state: 'Haryana', pin: '122001', address: 'Shop 4' },
      };
      cc20.park(form24);
      customer.transport.outbox.length = 0;
      await customer.startDiscountSetup({ chatId: form24.chatId, from: AGENT24 }, form24, (text) => customer.askDiscount({ chatId: form24.chatId, from: AGENT24 }, text), tt20);
      const ask24 = text20(customer.transport.outbox);
      check('typed only: the question is a question, with no menu of bullets under it', /Brand wise ya Part wise/.test(ask24) && !/•/.test(ask24));
      await say20(AGENT24, 'Brand wise');
      // Only a "Brand wise" that was understood makes the next word a brand.
      check('...typed "Brand wise" is understood', /CARTRENDS — kitna discount/.test(text20(await say20(AGENT24, 'cartrend'))));
      await say20(AGENT24, '10');
      for (let i = 0; i < 4; i++) await say20(AGENT24, 'skip');
      await say20(AGENT24, '3 mahine');
      const sent24 = await say20(AGENT24, 'haan');
      check('...typed "haan" sends it for approval', /Dealer Portal/.test(text20(sent24)), text20(sent24));
      const done24 = text20(await say20(AGENT24, 'done'));
      check(
        '...and typed "done" at "another rule?" FINISHES — it does not start another',
        /Ho gaya|Done —/.test(done24) && !/Brand wise ya Part wise/.test(done24),
        done24.slice(0, 120),
      );
    } finally {
      cr20.approvers = apprWas20;
      cr20.discountApprovers = discApprWas20;
      cr20.accountApprovers = {};
      cr20.accountDecisionNotify = {};
      cr20.discountSetupNotify = {};
      dpCfg20.listPriceAccountId = listWas20;
      portal._setMockDiscountRules([]);
      portal.setMockStock([
        { part_no: '16510M65L10', name: 'Oil Filter', quantity: 50, price: 100, mrp: 120, vendor: 'K' },
        { part_no: '71761M67LA05PK', name: 'Bumper| Front Side | WagonR', quantity: 30, price: 50, mrp: 60, vendor: 'K' },
        { part_no: '71791M85S005PK', name: 'BUMPER | ERTIGA/SWIFT | FRONT LOWER', quantity: 26, price: 500, mrp: 560, vendor: 'K' },
      ]);
    }
  }

  // ---- [20c] no buttons: asked in words, answered in words ----
  // The bot talks like the man at the counter. It sends no WhatsApp buttons,
  // so a question that used to carry them has to understand a typed answer —
  // and must not steal a "haan" that belongs to something else.
  console.log('\n[20c] no buttons: asked in words, answered in words');
  {
    const { CloudTransport } = require('../src/wa/cloudTransport');
    check(
      'no transport can send a WhatsApp button',
      typeof customer.transport.sendButtons === 'undefined' && typeof CloudTransport.prototype.sendButtons === 'undefined',
    );
    const cc20c = require('../src/core/customerCreate');
    const say20c = async (from, body) => {
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ from, chatId: 'sim-' + from, isGroup: false, body, mediaType: 'chat' });
      return customer.transport.outbox.map((o) => o.text || '').join('\n');
    };
    // The mock portal knows every number, so each of these is "already a
    // customer" — exactly the branch that used to send two buttons.
    const U1 = '919000000401';
    const q1 = await say20c(U1, 'create customer');
    check(
      'an existing customer asking for an account is asked in words',
      /for someone else\?|Kisi aur ke liye banana hai\?/.test(q1) && !/•|likh dijiye|Reply "/.test(q1),
      q1.slice(0, 120),
    );
    const no1 = await say20c(U1, 'nahi');
    check('..."nahi" typed back is read as the answer to it', /part number whenever|Jab bhi koi part chahiye/.test(no1), no1.slice(0, 120));
    await say20c(U1, 'create customer');
    const yes1 = await say20c(U1, 'haan');
    check('..."haan" typed back opens one for someone else', /Whose account|Kiska account/.test(yes1), yes1.slice(0, 120));
    cc20c.cancel('sim-' + U1);

    // They asked, then moved on. A "haan" later belongs to something else.
    const U2 = '919000000402';
    await say20c(U2, 'create customer');
    await say20c(U2, 'kya aap sunday ko khule hain');
    const late2 = await say20c(U2, 'haan');
    check('...once they move on, a later "haan" does not open an account', !/Whose account|Kiska account/.test(late2), late2.slice(0, 120));
    cc20c.cancel('sim-' + U2);
  }

  // "2 box" is two boxes, whatever each holds; "4 pcs" is four pieces.
  const box20 = await rate20('919000000291', '71791m85S00 2 box');
  check('"2 box" is asked about as 2 box', /Yahi chahiye, 2 box\?|2 box of this one\?/.test(box20.said) && /\(5 ka pack\)|\(pack of 5\)/.test(box20.said));
  const box20b = await rate20('919000000291', 'haan');
  check('...ordered as 2 box', (orders.findDraft('sim-919000000291').lines[0] || {}).unit === 'box' && orders.findDraft('sim-919000000291').lines[0].qty === 2);
  check('...and the priced list says box, not pcs', /71791M85S005PK x2 box/.test(box20b.said) && /Total[^\n]*2 box/.test(box20b.said) && !/2 pcs/.test(box20b.said));
  orders.clearDraft && orders.clearDraft('sim-919000000291');
  portal.searchByName = realSearch20;

  // ---- 21. A salesman ordering FOR a customer ----
  // Sir, 11 Sep: "Kalra Motors ka SO bana do" -> which customer -> parts ->
  // draft SO -> haan -> punch -> Confirm SO. The mock portal calls EVERY
  // number "Mock Customer" (buyer 1) - the same trap as Agent Hajra being
  // saved as M/S Maan Motors - so the buyer must be the customer PICKED.
  console.log('');
  console.log('[21] a salesman ordering for a customer');
  config.dealerPortal.selfConfirm = false; // this section tests the Sales Head approval mode (ORDER_SELF_CONFIRM=false)
  const salesOrder21 = require('../src/core/salesOrder');
  const SALES21 = '919000000211';
  config.salesTeamNumbers.push(SALES21);
  portal.setMockStock([
    { part_no: '16510M65L10', name: 'Oil Filter', quantity: 50, price: 1, mrp: 1, vendor: 'K' },
    { part_no: '13780M68P01', name: 'Air Filter', quantity: 50, price: 1, mrp: 1, vendor: 'K' },
  ]);
  portal.setMockCustomers([
    { id: 265, name: 'Kalra Motors', home_branch_dealer: 23, address: 'Karol Bagh, Delhi (IN)', group_name: 'Agent Seema- 9289015775' },
    { id: 7059, name: 'anuj', home_branch_dealer: 23, address: 'Gurugram, Haryana (IN)', group_name: '' },
    { id: 8191, name: 'Anuj', home_branch_dealer: 1078, address: 'Jaipur, Rajasthan (IN)', group_name: '' },
    { id: 5623, name: 'Tanuj R', home_branch_dealer: 23, address: '', group_name: '' },
    { id: 345, name: 'M/S Maan Motors', home_branch_dealer: 23, address: 'Babarpur, Haryana (IN)', group_name: 'Agent Seema- 9289015775' },
  ]);
  salesOrder21._resetDirectory();
  // Smoke runs with punching ON (line 19). The first flow below is the
  // punching-OFF one, so switch it off here and put back what it was after.
  const wasOn21 = config.dealerPortal.confirmEnabled;
  config.dealerPortal.confirmEnabled = false;

  check('Kalra Motors ka SO bana do names the customer', salesOrder21.parseOrderFor('Kalra Motors ka SO bana do').customer === 'Kalra Motors');
  check('Kalra ka order kab aayega is a status question', salesOrder21.parseOrderFor('Kalra ka order kab aayega') === null);
  check('a part number is never read as a customer', salesOrder21.parseOrderFor('16510M65L10 ka order') === null);
  const anuj21 = await salesOrder21.findCustomers('Anuj');
  check('Anuj finds anuj and Anuj', anuj21.top.map((r) => r.id).sort().join(',') === '7059,8191');
  check('Anuj never finds Tanuj', !anuj21.top.some((r) => r.id === 5623));

  const say21 = async (phone, body) => {
    customer.transport.outbox.length = 0;
    await dm(customer, phone, body);
    return sent(customer);
  };
  const maan21a = await say21(SALES21, 'Maan Motors ka SO bana do');
  check('the salesman is asked whether it is this customer, by name', /Maan Motors/.test(maan21a) && /this one|yahi wale|isi customer ke liye/i.test(maan21a));
  await say21(SALES21, 'haan');
  await say21(SALES21, '16510M65L10 2');
  const draft21a = orders.findDraft('sim-' + SALES21);
  check('the draft is for the customer picked (buyer 345), not the salesman number', !!draft21a && !!draft21a.portalCustomer && draft21a.portalCustomer.buyerId === 345);
  markAsked('sim-' + SALES21);
  const maan21b = await say21(SALES21, 'haan');
  // Punching off: a salesman's order goes to the Sales Heads for approval (26 Sep).
  check('with punching off, the salesman order goes to the Sales Head for approval', /Sales Head ko approval ke liye bhej diya|gone to the Sales Head/i.test(maan21b));

  const anuj21a = await say21(SALES21, 'Anuj ka SO: 13780M68P01 5');
  check('two Anujs are listed, and Tanuj is not', /1\. anuj/.test(anuj21a) && /2\. Anuj/.test(anuj21a) && !/Tanuj/.test(anuj21a));
  const anuj21b = await say21(SALES21, 'haan');
  check('a bare haan with two candidates asks which one', /1 or 2|1 ya 2/.test(anuj21b));
  await say21(SALES21, '2');
  const draft21b = orders.findDraft('sim-' + SALES21);
  check('picking 2 orders for Anuj (buyer 8191), with the parts sent earlier', !!draft21b && draft21b.portalCustomer.buyerId === 8191 && draft21b.lines.length === 1);

  const cust21 = await say21('919000000212', 'Kalra Motors ka order');
  check('a customer writing X ka order gets no customer picker', !/this one\?|yahi wale\?|Which one\?|Kaunsa wala\?/i.test(cust21));

  config.dealerPortal.confirmEnabled = true;
  await say21(SALES21, 'Kalra Motors ka SO bana do' + String.fromCharCode(10) + '16510M65L10 1');
  await say21(SALES21, 'haan');
  markAsked('sim-' + SALES21);
  // Sir sees the draft SO document first and the confirmed one after
  // Confirm SO (founder, 12 Sep: "pehle draft ka fir confirm ke baad
  // confirm vala") - the file the team used to download by hand.
  const docs21 = [];
  const hadDoc21 = customer.transport.sendDocument;
  customer.transport.sendDocument = async (chatId, buf, name, mime) => { docs21.push({ name, mime, head: buf.slice(0, 5).toString('latin1') }); };
  // Since 17 Oct the draft is the bot's own, BEFORE the punch (core/cartDraft):
  // the yes brings it, the haan punches and confirms, the confirmed SO follows.
  require('../src/core/cartDraft')._testSkip = false;
  const draft21 = await say21(SALES21, 'haan');
  check('the yes brings the DRAFT SO document first, nothing punched', docs21.length === 1 && /^Draft SO /.test(docs21[0].name) && /Kalra Motors/.test(docs21[0].name) && /Sahi hai/.test(draft21), draft21);
  const punch21a = await say21(SALES21, 'haan');
  check('punching on: the SO is punched for the customer picked', /punch/i.test(punch21a) && /Kalra Motors/.test(punch21a));
  check('...in the salesman message, not the customer one with its cross-sell', !/Ye bhi lag sakta|You may also need/i.test(punch21a));
  check('...punched and confirmed in one step', /punch aur confirm ho gaya/i.test(punch21a), punch21a);
  await customer.flushAfterReply('sim-' + SALES21);
  check('...and the CONFIRMED SO document follows it', docs21.length === 2 && docs21[1].mime === 'application/pdf' && docs21[1].head === '%PDF-' && /^SO /.test(docs21[1].name) && /Kalra Motors/.test(docs21[1].name), docs21.map((d) => d.name).join());
  const realPdf21 = portal.soPdf;
  portal.soPdf = async () => null;
  await say21(SALES21, 'Kalra Motors ka SO bana do' + String.fromCharCode(10) + '13780M68P01 1');
  await say21(SALES21, 'haan');
  markAsked('sim-' + SALES21);
  const nodraft21 = await say21(SALES21, 'haan');
  check('no Odoo SO needed for the draft: the bot makes its own', docs21.length === 3 && /draft so/i.test(nodraft21), nodraft21);
  const nopdf21 = await say21(SALES21, 'haan');
  await customer.flushAfterReply('sim-' + SALES21);
  check('...and it still confirms, with no SO file when Odoo has none', docs21.length === 3 && /confirm ho gaya/i.test(nopdf21), nopdf21);
  require('../src/core/cartDraft')._testSkip = true;
  portal.soPdf = realPdf21;
  customer.transport.sendDocument = hadDoc21;
  // The name search gives no home branch. The portal record by phone is used
  // only if it is the SAME account (the mock says every phone is buyer 1 -
  // the Hajra case - so here it is not), else the company rule.
  config.dealerPortal.confirmEnabled = false;
  portal.setMockCustomers([
    { id: 2046, name: 'Bp Motors', address: 'Sanganer, Jaipur, Rajasthan (IN)', state_name: 'Rajasthan (IN)', mobile: '+91 90000 00828' },
    { id: 532, name: 'Samrat Motors', address: 'Sector 5, Gurugram, Haryana (IN)', state_name: 'Haryana (IN)' },
  ]);
  await say21(SALES21, 'Bp Motors ka SO: 16510M65L10 1');
  await say21(SALES21, 'haan');
  const bp21 = orders.findDraft('sim-' + SALES21);
  check('a Rajasthan customer with no branch on record is served from Mansarovar (1078)', !!bp21 && bp21.portalCustomer.branchId === 1078);
  check('...by the rule, because the phone belongs to another account', !!bp21 && bp21.portalCustomer.branchFrom === 'rule' && bp21.portalCustomer.buyerId === 2046);
  await say21(SALES21, 'Samrat Motors ka SO: 16510M65L10 1');
  await say21(SALES21, 'haan');
  const sm21 = orders.findDraft('sim-' + SALES21);
  check('a Haryana customer with no branch on record is served from Bijwasan (23)', !!sm21 && sm21.portalCustomer.branchId === 23 && sm21.portalCustomer.buyerId === 532);
  // Parts from a salesman who has NOT said who they are for: a stock answer,
  // never a cart - their SIM may be saved on some customer's account.
  salesOrder21.clear('sim-' + SALES21);
  const open21 = orders.findDraft('sim-' + SALES21);
  if (open21) orders.cancel(open21);
  const bare21 = await say21(SALES21, '13780M68P01 3');
  check('a salesman with no customer picked still gets the stock answer', /13780M68P01/.test(bare21));
  check('...and no cart is built for whoever owns the SIM', !orders.findDraft('sim-' + SALES21));
  config.dealerPortal.confirmEnabled = wasOn21;
  config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(SALES21), 1);

  // ---- 22. Catalogue names for new inventory ----
  // 11 Sep: two Skoda parts reached the portal named just "windshield". Every
  // part is named "Part | Position | Car | Variant | #PartNo", and that one
  // string goes into part_name AND attribute_desc, with quantity 1 / India.
  console.log('');
  config.dealerPortal.selfConfirm = true; // back to the default (founder, 7 Oct)
  console.log('[22] catalogue names for new inventory');
  const naming22 = require('../src/core/partNaming');
  const listed22 = await naming22.nameFor({ partNo: '41800M79G00', partName: 'shocker', brand: 'MARUTI' });
  check('a part in the reference list keeps its list name verbatim', listed22.source === 'list' && listed22.name === 'Shocker| Rear | Maruti Alto (old, 2000-2012) | All Variants | #41800M79G00');
  const sib22 = await naming22.nameFor({ partNo: '41800m79g99', partName: 'shock absorber', brand: 'maruti' }, { useModel: false });
  check('a new Alto rear shocker is named exactly like its siblings, part no in capitals', sib22.source === 'learned' && sib22.name === 'Shocker| Rear | Maruti Alto (old, 2000-2012) | All Variants | #41800M79G99');
  const side22 = await naming22.nameFor({ partNo: '41602M51U09', partName: 'shocker', brand: 'maruti' }, { useModel: false });
  check('...and a side shocker in its own family format', side22.name === 'Shocker | Left Side | Maruti XL6 | All Variants | #41602M51U09');
  const af22 = await naming22.nameFor({ partNo: '13780M62B07', partName: 'air filter', brand: 'maruti' }, { useModel: false });
  check('a new air filter keeps the blank position section', af22.name === 'Air Filter|  | Maruti S-Presso | Petrol | #13780M62B07');
  check('list names, and sibling names in a family the list proves, are created', naming22.safeToCreate(listed22) && naming22.safeToCreate(sib22) && naming22.safeToCreate(side22));
  // Air filters (8 of 17) and front-right shockers (110 of 117) do not come out
  // exactly when hidden from the list, so their siblings' name is only a suggestion.
  const fr22 = await naming22.nameFor({ partNo: '41601M51U09', partName: 'shocker', brand: 'maruti' }, { useModel: false });
  check('...but an air filter or front-right shocker named from siblings is held', !naming22.safeToCreate(af22) && !naming22.safeToCreate(fr22));
  const trusted22 = naming22._internals.book().trusted;
  check('the list proves rear and left-side shockers only', trusted22.has('41800') && trusted22.has('41602') && !trusted22.has('41601') && !trusted22.has('13780'));
  // M792 is an Omni filter in 13780M79250 and an 800/Alto one in 13780M79201.
  const split22 = await naming22.nameFor({ partNo: '13780M79299', partName: 'air filter', brand: 'maruti' }, { useModel: false });
  check('siblings that disagree on the car teach nothing, and the part is held', split22.source !== 'learned' && !naming22.safeToCreate(split22));
  const sk22 = await naming22.nameFor({ partNo: '3V5845049RNVB', partName: 'windshield', brand: 'skoda' }, { useModel: false });
  check('an unknown part gets the basic shape and is held for a person', sk22.source === 'basic' && sk22.check && !naming22.safeToCreate(sk22) && sk22.name === 'Windshield |  | Skoda |  | #3V5845049RNVB');
  const body22 = portal._partBody({ partNo: '3v5845049rnvb', partName: 'windshield', brand: 'skoda', standardName: sk22.name });
  check('create-part gets the same name in part_name and attribute_desc', body22.part_name === sk22.name && body22.attribute_desc === sk22.name);
  check('...with quantity 1, country India and the part no in capitals', body22.attribute_quantity === '1' && body22.attribute_country_origin === 'India' && body22.part_no === '3V5845049RNVB');
  check('a request with no worked-out name still sends the mail name', portal._partBody({ partNo: 'X1', partName: 'bolt', brand: 'b' }).part_name === 'bolt');

  // ---- 23. "Naam ye rakhun?" — the data-entry desk's OK on WhatsApp ----
  // A name the list cannot confirm is asked first. OK creates the part with
  // it; otherwise the bot asks for the right name, creates the part with that,
  // and remembers it for the next time.
  console.log('');
  console.log('[23] a part name confirmed or corrected on WhatsApp');
  const approvals23 = require('../src/core/partApprovals');
  const fs23 = require('fs');
  const path23 = require('path');
  const wasShared23 = config.sharedDir;
  config.sharedDir = path23.join(config.dataDir, 'shared-smoke-23');
  fs23.rmSync(config.sharedDir, { recursive: true, force: true });
  naming22._internals.useExamples(null);
  const DESK23 = '919000000231';
  config.dataEntryAlertNumbers.push(DESK23);
  const made23 = [];
  const realCreate23 = portal.createPart;
  portal.createPart = async (f) => {
    made23.push(f);
    return { partNo: String(f.partNo).toUpperCase() };
  };
  const ask23 = {
    requestId: 'REQ-TEST-231',
    fields: { partNo: '3V5845049RNVB', partName: 'windshield', brand: 'skoda', hsnCode: '70071100' },
    hsnFound: true,
    suggested: 'Windshield | Front | Skoda Superb 3rd Gen | All Variants | #3V5845049RNVB',
  };
  const q23 = approvals23.askText(ask23);
  check('the question names the part, the mail word and the suggestion', /3V5845049RNVB/.test(q23) && /windshield/.test(q23) && /Naam ye rakhun\?/.test(q23) && q23.includes(ask23.suggested));
  approvals23.add(ask23);
  customer.transport.outbox.length = 0;
  await dm(customer, DESK23, 'haan');
  check('OK creates the part with the suggested name', made23.length === 1 && made23[0].standardName === ask23.suggested);
  check('...tells the desk it is done', /Bana diya/.test(sent(customer)));
  check('...and closes the question', approvals23.all().length === 0);
  const again23 = await naming22.nameFor({ partNo: '3V5845049RNVB', partName: 'windshield', brand: 'skoda' }, { useModel: false });
  check('the OK name is remembered and used next time without asking', again23.source === 'confirmed' && again23.name === ask23.suggested && naming22.safeToCreate(again23));

  approvals23.add({ requestId: 'REQ-TEST-232', fields: { partNo: '3V0845011AHNVB', partName: 'windshield', brand: 'skoda' }, suggested: 'Windshield |  | Skoda |  | #3V0845011AHNVB' });
  customer.transport.outbox.length = 0;
  await dm(customer, DESK23, 'nahi');
  check('not OK asks for the right name and creates nothing', /sahi naam/i.test(sent(customer)) && made23.length === 1);
  customer.transport.outbox.length = 0;
  await dm(customer, DESK23, 'Windshield | Rear | Skoda Octavia 3rd Gen | All Variants');
  check('the typed name creates the part, with the part number added', made23.length === 2 && made23[1].standardName === 'Windshield | Rear | Skoda Octavia 3rd Gen | All Variants | #3V0845011AHNVB');
  check('...and is remembered for next time', (await naming22.nameFor({ partNo: '3V0845011AHNVB' }, { useModel: false })).source === 'confirmed');
  const idle23 = await approvals23.handle(customer, { from: DESK23, chatId: 'sim-' + DESK23, isGroup: false }, 'haan', async () => true);
  check('with no question open, the desk chats like anyone else', idle23 === false);

  portal.createPart = realCreate23;
  config.dataEntryAlertNumbers.splice(config.dataEntryAlertNumbers.indexOf(DESK23), 1);
  fs23.rmSync(config.sharedDir, { recursive: true, force: true });
  config.sharedDir = wasShared23;
  naming22._internals.useExamples(null);

  // ---- 24. Asking ABOUT a customer: orders, ledger, credit notes ----
  // Sir, 11 Sep: "Kalra ka order kab aayega" used to be answered with the
  // SALESMAN own draft. It must answer with that customer real orders.
  console.log('');
  console.log('[24] a salesman asking about a customer');
  const lookup24 = require('../src/core/customerLookup');
  const odoo24 = require('../src/integrations/odoo');
  const SALES24 = SALES21;
  config.salesTeamNumbers.push(SALES24);
  portal.setMockCustomers([
    { id: 265, name: 'Kalra Motors', address: 'Karol Bagh, Delhi (IN)', balance: '76931.84', pdc_amount: '56385.00', credit_limit: '100000.00', credit_days: 1, odoo_partner_id: 1734 },
    { id: 264, name: 'Kalra Car Decor', address: 'Rohini, Delhi (IN)', balance: '0.00', odoo_partner_id: 1735 },
  ]);
  const realOdoo24 = { enabled: odoo24.enabled, ledger: odoo24.ledger, creditNotes: odoo24.creditNotes };
  odoo24.enabled = () => true;
  odoo24.ledger = async () => ({
    name: 'Kalra Motors',
    due: 76931.84,
    overdue: 0,
    documents: [
      { kind: 'invoice', name: 'CT-DL-26-27/3202', date: '2026-09-11', total: 13920, pending: 13920, paid: false },
      { kind: 'invoice', name: 'CT-DL-26-27/3168', date: '2026-09-09', total: 3491.68, pending: 0, paid: true },
    ],
  });
  odoo24.creditNotes = async () => [{ name: 'CN-CT-26-27/704', date: '2026-09-04', total: 1047.2, pending: 1047.2, used: false }];

  check('a status question is not read as an order', lookup24.parse('Kalra ka order kab aayega').intent === 'status' && salesOrder21.parseOrderFor('Kalra ka order kab aayega') === null);
  check('...and "X ka SO bana do" is still an order, not a question', lookup24.parse('Kalra Motors ka SO bana do') === null);

  const st24 = await say21(SALES24, 'Kalra Motors ka order kab aayega');
  check('the salesman gets that customer real orders', /512/.test(st24) && /235866/.test(st24) && /Kalra Motors/.test(st24));
  check('...not his own draft', !/ORD-/.test(st24));
  check('...with how far each order has come', /allocate|allocated|dispatch|confirm/i.test(st24));

  const led24 = await say21(SALES24, 'Kalra Motors ka ledger');
  check('the ledger shows the balance, PDC and limit', /76,932/.test(led24) && /56,385/.test(led24) && /1,00,000/.test(led24));
  check('...and the bills behind it', led24.indexOf('CT-DL-26-27/3202') >= 0 && /13,920/.test(led24));

  const cn24 = await say21(SALES24, 'Kalra Motors ke credit note');
  check('credit notes are listed with what is left on them', cn24.indexOf('CN-CT-26-27/704') >= 0 && /1,047/.test(cn24));

  const amb24 = await say21(SALES24, 'Kalra ka ledger');
  check('two Kalras: it asks which one, the same way as for an order', /Kaunsa wala|Which one/i.test(amb24) && amb24.indexOf('1. Kalra') >= 0);
  const pick24 = await say21(SALES24, '1');
  check('...and the answer follows the pick', /76,932/.test(pick24));
  check('...the picker is closed afterwards', !salesOrder21.activeCustomer('sim-' + SALES24));

  odoo24.enabled = realOdoo24.enabled;
  odoo24.ledger = realOdoo24.ledger;
  odoo24.creditNotes = realOdoo24.creditNotes;
  config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(SALES24), 1);

  // ---- 25. The bill for one order, as the portal PDF ----
  // 12 Sep: /warehouse/orders/{id}/confirmed-invoice returns the real bill
  // (order 486: 97 KB). Odoo own ledger PDF is not reachable with the API
  // key, so only this one is sent as a file.
  console.log('');
  console.log('[25] the bill for an order');
  config.salesTeamNumbers.push(SALES21);
  const bills25 = [];
  const hadDoc25 = customer.transport.sendDocument;
  customer.transport.sendDocument = async (chatId, buf, name, mime, caption) => {
    bills25.push({ name, mime, caption, head: buf.slice(0, 5).toString('latin1') });
  };
  await say21(SALES21, '486 ka bill');
  check('the bill comes back as a PDF file', bills25.length === 1 && bills25[0].mime === 'application/pdf' && bills25[0].head === '%PDF-');
  check('...named by the bill number and the customer', bills25[0].name.indexOf('CT-TEST-1') >= 0 && bills25[0].name.indexOf('Mock Customer') >= 0);
  const nobill25 = await say21(SALES21, '999 ka bill');
  check('an order with no bill says so, and sends no file', bills25.length === 1 && /bill abhi nahi bana|has no bill yet/i.test(nobill25));
  check('a part number is never read as a bill request', require('../src/core/customerLookup').parseBill('16510M65L10 ka order') === null);
  customer.transport.sendDocument = hadDoc25;
  config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(SALES21), 1);

  // ---- 26. The inbox behind the console ----
  // Every message in and out is recorded (core/chatLog), so the founder can
  // see who wrote to the line and what the bot answered.
  console.log('');
  console.log('[26] every message lands in the inbox');
  const chatLog26 = require('../src/core/chatLog');
  const INBOX26 = '919000000261';
  await dm(customer, INBOX26, 'hello');
  const mine26 = chatLog26.chats({ limit: 80 }).find((c) => c.phone === INBOX26);
  check('the message that came in is in the inbox', !!mine26 && mine26.inCount >= 1);
  const msgs26 = chatLog26.messages(INBOX26, { limit: 30 });
  check('...with the text exactly as it arrived', msgs26.some((m) => m.dir === 'in' && m.text === 'hello'));
  check('...and what the bot answered', msgs26.some((m) => m.dir === 'out' && m.text));
  check('...newest conversation first', chatLog26.chats({ limit: 5 })[0].at >= mine26.at);

  // ---- 27. what the Kalra Motor replay found (12 Sep) ----
  // Three weeks of a real customer, fed back at the bot one message at a time.
  // Every check here is a thing that went wrong on that run.
  console.log('\n[27] the Kalra Motor replay');
  const ai27 = require('../src/core/ai');

  // "No" is how this customer writes "number". The token came out as
  // "No81830m73rb3", the portal knew nothing by that name, and the bot said
  // NOTHING - five times in three weeks.
  check('a part number does not carry "No" on its front', ai27.partNumberIn('2pise No81830m73rb3') === '81830m73rb3');
  check('...nor "no." with a dot', ai27.partNumberIn('1pise no.72390m68p00') === '72390m68p00');
  check('...and a real part number is untouched', ai27.partNumberIn('11610M55RA1 MOUNTING COMP ENG RH') === '11610M55RA1');
  check('..."Nozzle 16510M68K00" is not mistaken for a prefix', ai27.partNumberIn('Nozzle 16510M68K00') === '16510M68K00');

  // "Dedo ji" is this customer saying yes. It sat unanswered while the desk
  // replied "ok sir".
  const say27 = async (text) => (await ai27.parseCustomerMessage(text, [])).intent;
  check('"Dedo ji" is a yes', (await say27('Dedo ji')) === 'confirm');
  check('"de do" is a yes', (await say27('de do')) === 'confirm');
  check('"send it" is a yes', (await say27('send it')) === 'confirm');
  check('...but a question is still not', (await say27('de dun?')) !== 'confirm');

  // A customer asking about their OWN account. Until now every one of these
  // went to a person while the desk answered with a ledger and a figure.
  const lookup27 = require('../src/core/customerLookup');
  check('"8502 OUTSTANDING AMOUNT" asks for their ledger', (lookup27.parseOwn('8502 OUTSTANDING AMOUNT') || {}).intent === 'ledger');
  check('"Billed or not?" asks what is billed', (lookup27.parseOwn('Billed or not?') || {}).intent === 'billed');
  check('"Send credit of returned items" asks for credit notes', (lookup27.parseOwn('Send credit of returned items') || {}).intent === 'credit');
  check('"credit limit" is not a credit note', (lookup27.parseOwn('mera credit limit kya hai') || {}).intent === 'ledger');
  check('"Baki bill kardo" is an instruction, not a balance question', lookup27.parseOwn('Baki bill kardo') === null);
  check('"Kalra ka ledger" still belongs to the salesman flow', lookup27.parseOwn('Kalra ka ledger') === null);

  // A rate comes from the DEALER PORTAL and nowhere else. Odoo's list_price
  // used to be the fallback and the two disagree (23820M79J20 is 3,599 on
  // the portal, 3,489 in Odoo), so an Odoo figure is a price the customer
  // will not be charged — the order is punched against the portal. The
  // portal's `price` is our PURCHASE price and is never quoted either.
  const rates27 = require('../src/core/rates');
  const cfg27 = require('../src/config').dealerPortal;
  const hadListAcct27 = cfg27.listPriceAccountId;
  // Pinned here rather than inherited from whichever section ran last: the
  // mock portal prices from this table, so the rate tests own it.
  portal.setMockStock([{ part_no: '16510M65L10', name: 'Oil Filter', quantity: 12, price: 105, mrp: 130, vendor: 'Northend' }]);

  // A customer the portal knows: their own account's MRP, discount and net.
  const known27 = await rates27.quote(
    ['16510M65L10'],
    { name: 'Mock Customer', ctx: { accountId: 1, branchId: 23 }, lines: [] },
    (en) => en,
  );
  check('a registered customer gets the portal MRP', /16510M65L10 - MRP ₹130/.test(known27) && /GST/.test(known27));
  check('...with their own discount and net rate', /₹114.4/.test(known27) && /12% off/.test(known27));
  check('...and our purchase price is nowhere in it', !/105/.test(known27));

  // Nobody the portal knows, and no house account configured: no price at
  // all rather than a guess — the question goes to a person.
  cfg27.listPriceAccountId = null;
  check('an unregistered customer with no house account is not quoted', (await rates27.quote(['16510M65L10'], null, (en) => en)) === null);

  // House account configured: the portal MRP, and ONLY the MRP. That
  // account's discount is ours, not theirs, and must never be quoted as
  // their rate.
  cfg27.listPriceAccountId = 1;
  const houseOnly27 = await rates27.quote(['16510M65L10'], null, (en) => en);
  check('an unregistered customer gets the portal MRP', /16510M65L10 - MRP ₹130/.test(houseOnly27));
  check('...but never the house account discount as their rate', !/114.4/.test(houseOnly27) && !/12% off/.test(houseOnly27));

  // Lower case: the portal catalogue is case-sensitive and the quote
  // upper-cases before asking. 13 Sep this cost a rate.
  check('a part typed in lowercase is still priced', /MRP ₹130/.test(await rates27.quote(['16510m65l10'], null, (en) => en)));

  check('a part the portal cannot price is not quoted at all', (await rates27.quote(['ZZZZ9999'], null, (en) => en)) === null);
  cfg27.listPriceAccountId = hadListAcct27;


  // ---- 28. the same thing happening twice ----
  // A webhook Meta believes was not acknowledged is sent again; a customer
  // double-taps; two events arrive in the same tick. Measured 12 Sep: two
  // "yes" together punched the order TWICE.
  console.log('\n[28] a message that arrives twice');
  const seen28 = require('../src/core/seen');
  check('the first time a message id is seen, it is new', seen28.firstTime('customer', 'wamid.TEST28') === true);
  check('...the second time it is not', seen28.firstTime('customer', 'wamid.TEST28') === false);
  check('...a different bot has its own record of it', seen28.firstTime('dataentry', 'wamid.TEST28') === true);
  check('...and a message with no id is never dropped', seen28.firstTime('customer', null) === true && seen28.firstTime('customer', null) === true);
  check('...the record survives in state.json, not only in memory', Boolean(store.load().seenMessages['customer:wamid.TEST28']));

  // Two "yes" in the same tick: one punch, and the second is told to wait.
  const DUP28 = '919000000928';
  portal.setMockStock([{ part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'N' }]);
  await dm(customer, DUP28, 'Brake Pad - 5');
  markAsked('sim-' + DUP28);
  let punches28 = 0;
  const realConfirm28 = portal.confirm;
  portal.confirm = async (...a) => {
    punches28++;
    await new Promise((r) => setTimeout(r, 40)); // the portal takes a moment
    return realConfirm28.apply(portal, a);
  };
  customer.transport.outbox.length = 0;
  await Promise.all([dm(customer, DUP28, 'yes'), dm(customer, DUP28, 'yes')]);
  portal.confirm = realConfirm28;
  check('two yes in the same tick punch the order ONCE', punches28 === 1);
  check('...and the second one is answered, not ignored', /ek minute|one moment|draft so/i.test(sent(customer)));

  // The webhook signature. Meta signs the raw bytes with the app secret.
  const sig28 = require('../src/wa/signature');
  const crypto28 = require('crypto');
  const body28 = '{"object":"whatsapp_business_account","entry":[]}';
  const good28 = 'sha256=' + crypto28.createHmac('sha256', 'top-secret').update(body28).digest('hex');
  check('a correctly signed body passes', sig28.valid(body28, good28, 'top-secret') === true);
  check('a forged body does not', sig28.valid('{"object":"forged"}', good28, 'top-secret') === false);
  check('a missing signature does not', sig28.valid(body28, '', 'top-secret') === false);
  check('a signature of the wrong shape does not', sig28.valid(body28, 'sha1=deadbeef', 'top-secret') === false);
  check('with no secret configured, nothing is rejected', sig28.valid(body28, '', '') === true);


  // ---- 29. a caption over a photo that already has quantities ----
  // "quantity 1" and "no quantity at all" are different things. Reading
  // qty===1 as missing let a caption meant for the unpriced lines overwrite a
  // line the photo really did say "x1" about.
  console.log('\n[29] the caption fills only what the photo left blank');
  const ai29 = require('../src/core/ai');
  const PHOTO29 = '919000000929';
  portal.setMockStock([
    { part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'N' },
    { part_no: 'OF-2002', name: 'Oil Filter', quantity: 40, price: 210, mrp: 280, vendor: 'M' },
  ]);
  const realImage29 = ai29.parseOrderImage;
  // The photo: one line with a real quantity, one the reader could not place.
  ai29.parseOrderImage = async () => [
    { item: 'BP-1001', qty: 1, price: null },
    { item: 'OF-2002', qty: 1, price: null, qtyMissing: true },
  ];
  await customer.transport.injectIncoming({
    from: PHOTO29,
    chatId: 'sim-' + PHOTO29,
    chatName: '',
    isGroup: false,
    body: '10 pcs',
    hasMedia: true,
    mediaType: 'image',
    mediaMime: 'image/jpeg',
    mediaBase64: Buffer.from('not really a photo').toString('base64'),
  });
  const cart29 = orders.findDraft('sim-' + PHOTO29);
  const qty29 = (p) => ((cart29.lines.find((l) => (l.partNo || l.item) === p) || {}).qty);
  check('the line the photo priced keeps its own quantity', qty29('BP-1001') === 1);
  check('...and the caption fills the line that had none', qty29('OF-2002') === 10);
  ai29.parseOrderImage = realImage29;

  // The voice helper is staff. The console role list knew it; the bot did not,
  // so in a group their reply was read as a customer's.
  check('the voice helper counts as staff', customer.isStaff(config.voiceEscalationNumber) === true);
  check('...and an ordinary number still does not', customer.isStaff('919899555001') === false);


  // ---- 30. the commercial answer, and keeping it ----
  // Anik, 12 Sep: "Do not drop other information". `PUSH_ORDER/analyze` says
  // only whether an order can be punched; `PUSH_ORDER/commercial-analyze`
  // returns MRP, this customer's discount, tax, the net rate and the TAT -
  // and it was never called. Live for Kalra (account 265): 16510M65L10 ->
  // mrp 105, discount 12%, tax 18%, price 92.4.
  console.log('\n[30] stock AND what it costs, in one answer');
  const CA30 = '919000000930';
  portal.setMockStock([
    { part_no: 'BP-1001', name: 'Brake Pad', quantity: 4, price: 450, mrp: 600, vendor: 'N' },
    { part_no: 'OF-2002', name: 'Oil Filter', quantity: 0, price: 210, mrp: 280, vendor: 'M' },
  ]);
  const priced30 = await availability.resolve(
    [
      { item: 'BP-1001', qty: 2 },
      { item: 'BP-1001', qty: 99 }, // the same part again, asked bigger
      { item: 'OF-2002', qty: 1 },  // known, no stock
      { item: 'ZZZZ9999', qty: 1 }, // not a part at all
    ],
    { found: true, buyerId: 265, branchId: 23, name: 'Mock Customer' },
  );
  const p30 = (i) => priced30[i];
  check('the rate for this customer comes back with the stock', p30(0).rate === 528 && p30(0).mrp === 600);
  check('...with the discount and the tax that made it', p30(0).discountPercent === 12 && p30(0).taxPercent === 18);
  check('...and how long it takes', p30(0).tatDays === 1);
  check('the same part asked twice gets its OWN answer', p30(0).available === 2 && p30(1).available === 4);
  check('...the bigger ask is marked short, not available', p30(1).portalStatus === 'Partially Available' && p30(1).shortfall === 95);
  check('a part with no stock still carries a rate', p30(2).source === 'unavailable' && p30(2).rate === 246.4);
  check('a part number that is not a part is still unidentified', p30(3).source === 'unidentified');
  check('our purchase cost never lands on a line', !Object.keys(p30(0)).some((k) => /base_?price|cost/i.test(k)));

  // The next question is answered from what we already have, with no new call.
  const rates30 = require('../src/core/rates');
  const realCA30 = portal.commercialAnalyze;
  let calls30 = 0;
  portal.commercialAnalyze = async (...a) => { calls30++; return realCA30.apply(portal, a); };
  const fromContext30 = await rates30.quote(['BP-1001'], { lines: priced30 }, (en) => en);
  check('a rate question is answered from the list already on screen', /MRP ₹600/.test(fromContext30) && /528/.test(fromContext30));
  check('...and the portal is not asked again for it', calls30 === 0);
  check('...GST is stated once, not twice', (fromContext30.match(/GST/g) || []).length === 1);
  const fromPortal30 = await rates30.quote(['OF-2002'], { ctx: { buyerId: 265, branchId: 23 } }, (en) => en);
  check('a part nobody has priced yet is fetched for that customer', /246.4/.test(fromPortal30) && calls30 === 1);
  portal.commercialAnalyze = realCA30;


  // ---- 31. is this a PART at all? ----
  // The same wrong answer kept coming back in different clothes: a question,
  // a car or a spaced label turned into a part number and went to the portal.
  // One rule now decides it (core/partish), and this is that rule.
  console.log('\n[31] a question is not a part, and neither is a car');
  const partish31 = require('../src/core/partish');
  const say31 = (s) => partish31.classify(s);

  // part numbers, in every shape a customer actually sends
  check('a bare part number is a number', say31('16510M65L10') === 'number');
  check('a spaced Maruti label is joined and read whole', partish31.partNumber('33400 M 68K31') === '33400M68K31');
  check('a hyphenated number is a number', say31('41341-M68P00') === 'number');
  check('"No" stuck to the front does not hide it', partish31.partNumber('2pise No81830m73rb3') === '81830m73rb3');
  check('a number inside a label line is found', partish31.partNumber('11610M55RA1 MOUNTING COMP ENG RH') === '11610M55RA1');

  // questions - the live failure: "GST kitna lagega" came back as 633100B210B0
  check('"GST kitna lagega" is a question', say31('GST kitna lagega') === 'question');
  check('"rate kya hai" is a question', say31('rate kya hai') === 'question');
  check('"kab aayega" is a question', say31('kab aayega') === 'question');
  check('"available hai kya" is a question', say31('available hai kya') === 'question');
  check('...and none of them carries a part number', !partish31.partNumber('GST kitna lagega') && !partish31.partNumber('kab aayega'));

  // cars - a year is not a quantity and a model is not a part
  check('"2025 Swift" is a vehicle', say31('2025 Swift') === 'vehicle');
  check('"Swift 2020" is a vehicle', say31('Swift 2020') === 'vehicle');
  check('"Creta 2019" is a vehicle', say31('Creta 2019') === 'vehicle');
  check('"i20 1.2" is a vehicle', say31('i20 1.2') === 'vehicle');
  check('"alto 800" is a vehicle', say31('alto 800') === 'vehicle');
  check('"wagonr vxi" is a vehicle', say31('wagonr vxi') === 'vehicle');
  check('...and a car never becomes a part number', !partish31.isPartNumber('2025 Swift') && !partish31.isPartNumber('alto 800'));

  // names still work - a component named with its car is a catalogue search
  check('"brake pad" is a name to search', say31('brake pad') === 'name');
  check('"clutch plate swift" is a name, not a car', say31('clutch plate swift') === 'name');
  check('a part number with a car beside it is still the number', partish31.partNumber('clutch plate swift 22400M83K02') === '22400M83K02');

  // and the doors that used to let these through
  check('availability agrees: a car is not a part number', availability.looksLikePartNumber('2025 Swift') === false);
  check('...nor is "wiper blade 18 inch"', availability.looksLikePartNumber('wiper blade 18 inch') === false);
  check('...and a question is never searched by name', availability.isNameQuery('GST kitna lagega') === false);
  const searched31 = await availability.byName('GST kitna lagega');
  check('...so the catalogue is not asked about it at all', searched31.total === 0 && searched31.top.length === 0);


  // ---- 32. whose sale is it? ----
  // Anik, 12 Sep: "jab sales order jo agent apne number se bhejega, toh usi
  // agent ke naam pe sale hogi na?" Every bot order carried only the bot's own
  // portal user, so all of them looked like one person's work. The portal has
  // `actor_user_id` for this, and it knows the mobile→user mapping itself.
  console.log('\n[32] the order carries the salesman who punched it');
  const ACTOR32 = '919217030418';
  portal._setMockUser(ACTOR32, { userId: 1208, username: 'amit_kumar', dealerId: null, dealerName: null });
  const who32 = await portal.userForMobile(ACTOR32);
  check('a mobile resolves to the portal user behind it', who32 && who32.userId === 1208 && who32.username === 'amit_kumar');
  check('a mobile nobody has mapped resolves to nothing', (await portal.userForMobile('919999000111')) === null);
  check('rubbish is never looked up', (await portal.userForMobile('12')) === null);

  const body32 = portal._confirmBody({
    id: 'ORD-TEST32',
    actorUserId: 1208,
    portalCustomer: { buyerId: 265, branchId: 23 },
    lines: [{ partNo: 'BP-1001', item: 'Brake Pad', qty: 2, source: 'portal', available: 2, vendors: [{ name: 'N', dealerId: 23, qty: 2 }] }],
  });
  check('the punch says who did it', body32.actor_user_id === 1208);
  check('...and still says who it is FOR', body32.selected_buyer_id === 265);
  check('...and marks itself as the bot, so portal-typed orders stay separate', body32.client_source === 'whatsapp-bot');

  const body32b = portal._confirmBody({
    id: 'ORD-TEST32B',
    portalCustomer: { buyerId: 265, branchId: 23 },
    lines: [{ partNo: 'BP-1001', item: 'Brake Pad', qty: 1, source: 'portal', available: 1, vendors: [{ name: 'N', dealerId: 23, qty: 1 }] }],
  });
  check('with no known user, no actor is invented', body32b.actor_user_id === undefined);


  // ---- 33. the 13 Sep conversation, as the founder typed it ----
  console.log('\n[33] a helper message is not an answer unless it is one');
  const esc33 = require('../src/core/escalation');
  const HELPER33 = config.escalationNumber;
  const VOICEHELPER33 = '919800000333';
  const hadVoice33 = config.voiceEscalationNumber;
  config.voiceEscalationNumber = VOICEHELPER33;
  const CUST33 = '919000000933';
  portal.setMockStock([{ part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'N' }]);
  customer.transport.outbox.length = 0;
  await dm(customer, CUST33, 'zzz sigma bracket - 2');
  const q33 = customer.transport.outbox.find((o) => o.to === HELPER33 && (o.text || '').includes('Question *#'));
  check('an unknown part opens a question for the helper', Boolean(q33) && esc33.hasPending());

  // The live leak: a sentence from the OTHER helper's number, no reply-to.
  customer.transport.outbox.length = 0;
  await dm(customer, VOICEHELPER33, 'Kalara mortor discount');
  check('a sentence from a helper it was NOT sent to never reaches the customer', !customer.transport.outbox.some((o) => o.to === CUST33 || o.to === 'sim-' + CUST33));
  // ...and not from the right helper either, without a swipe-reply
  customer.transport.outbox.length = 0;
  await dm(customer, HELPER33, 'ye wala party ka discount check karo');
  check('a bare sentence from the right helper is not relayed either', !customer.transport.outbox.some((o) => String(o.to).indexOf(CUST33) >= 0));
  check('...and the question is still open', esc33.hasPending());
  // a swipe-reply with words IS the answer
  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({
    from: HELPER33, chatId: 'sim-' + HELPER33, isGroup: false, body: 'ye part discontinued hai', contextId: q33.id, mediaType: 'chat',
  });
  // Words are an instruction, read - never forwarded as an instruction. A
  // short "discontinued" is a plain not-available for the customer.
  check('a swipe-reply in words answers the customer', customer.transport.outbox.some((o) => String(o.to).indexOf(CUST33) >= 0 && /(not available|available nahi|discontinued)/i.test(o.text || '')));
  config.voiceEscalationNumber = hadVoice33;

  console.log('\n[33b] a typo someone once corrected does not rewrite a right number');
  knowledge.learnAlias('26510m65l10', '16510M65L10', 'helper');
  check('the typo itself still finds the right part', knowledge.lookupAlias('26510m65l10') === '16510M65L10');
  check('the RIGHT number is not claimed by the typo', knowledge.lookupAlias('16510M65L10') === null);
  check('...nor a sentence carrying it', knowledge.lookupAlias('16510M65L10 analyze for kalra motors') === null);
  check('the typo is never offered to the parser as a known item', !availability.catalogNames().includes('26510m65l10'));
  check('names still match inside a longer sentence, on whole words', knowledge.lookupAlias('clutch set dzire petrol please') === '22400M74L00');

  console.log('\n[33c] "Mrp of this? And gst ?" is about the part just discussed');
  const partish33 = require('../src/core/partish');
  check('"and gst" is a question, not a part name', partish33.classify('and gst') === 'question');
  check('"give me pending" is a question', partish33.classify('give me pending') === 'question');

  console.log('\n[33d] a salesman asking about a named customer, in English');
  const sales33 = require('../src/core/salesOrder');
  const pa = (x) => sales33.parseAbout(x);
  check('"kalra motor give me pending" asks for Kalra\'s ledger', pa('kalra motor give me pending').customer === 'kalra motor' && pa('kalra motor give me pending').intent === 'ledger');
  check('"Kalara mortor discount" asks for a discount', pa('Kalara mortor discount').intent === 'discount' && pa('Kalara mortor discount').customer === 'Kalara mortor');
  const an33 = pa('16510M65L10   10 pcs kalara motors give me detailed analysis');
  check('a part, a quantity and a name make an analysis for that customer', an33.intent === 'analysis' && an33.part === '16510M65L10' && an33.qty === 10 && an33.customer === 'kalara motors');
  check('"16510M65L10 analyze for kalra motors" names the customer', pa('16510M65L10 analyze for kalra motors').customer === 'kalra motors');
  check('a plain part order from a salesman is not a question about anyone', pa('16510M65L10 5') === null);
  check('"swift ka rate" is a car, not a customer', pa('BP-1001 swift') === null);

  const SALES33 = '919000000334';
  config.salesTeamNumbers.push(SALES33);
  portal.setMockCustomers([
    { id: 265, name: 'Kalra Motors', home_branch_dealer: 23, address: 'Gurgaon, Haryana (IN)', group_name: '' },
    { id: 264, name: 'Kalra Car Decor', home_branch_dealer: 23, address: 'Kota, Rajasthan (IN)', group_name: '' },
  ]);
  sales33._resetDirectory();
  portal.setMockStock([{ part_no: '16510M65L10', name: 'Oil Filter', quantity: 50, price: 70, mrp: 105, vendor: 'N' }]);
  customer.transport.outbox.length = 0;
  await dm(customer, SALES33, '16510M65L10 10 pcs kalra motors give me detailed analysis');
  const det33 = sent(customer);
  check('the analysis is for Kalra Motors, not the salesman', /Kalra Motors - 16510M65L10 x10/.test(det33));
  check('...with stock, MRP, the discount, the rate and GST', /Stock: 10 available/.test(det33) && /MRP ₹105/.test(det33) && /12% off/.test(det33) && /92\.4/.test(det33) && /18% GST/.test(det33));
  check('...and the total for the quantity asked', /Total ₹924/.test(det33));
  check('...and our purchase price is nowhere in it', !/\b70\b/.test(det33));
  customer.transport.outbox.length = 0;
  await dm(customer, SALES33, 'Mrp of this? And gst ?');
  const follow33 = sent(customer);
  check('the follow-up is priced for the same customer, named', /Kalra Motors:/.test(follow33) && /16510M65L10/.test(follow33) && /MRP ₹105/.test(follow33));
  check('...and nobody is asked for the rate of "and gst"', !/and gst/i.test(follow33));


  // ---- 34. nothing lost on the way in (Phase 0, 13 Sep) ----
  console.log('\n[34a] a message is recorded as seen only after it was handled');
  const seen34 = require('../src/core/seen');
  check('the first copy is ours to handle', seen34.begin('customer', 'wamid.P0-1') === true);
  check('a copy arriving WHILE it is handled is stopped', seen34.begin('customer', 'wamid.P0-1') === false);
  check('...and it is not yet on disk, so a restart now would not lose it', !store.load().seenMessages['customer:wamid.P0-1']);
  seen34.done('customer', 'wamid.P0-1');
  check('once handled it is on disk', Boolean(store.load().seenMessages['customer:wamid.P0-1']));
  check('...and a later copy is dropped', seen34.begin('customer', 'wamid.P0-1') === false);

  console.log('\n[34b] the relay lends messages until they are acknowledged');
  process.env.RELAY_LEASE_MS = '60';
  process.env.RELAY_SECRET = 'relay-test-secret';
  delete require.cache[require.resolve('../relay/server.js')];
  const relay34 = require('../relay/server.js');
  await new Promise((r) => relay34.server.listen(0, r));
  const base34 = 'http://127.0.0.1:' + relay34.server.address().port;
  const auth34 = { Authorization: 'Bearer relay-test-secret' };
  const post34 = (body) => fetch(base34 + '/webhook/wa', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  const pull34 = async (lease) => (await fetch(base34 + '/pull' + (lease ? '?lease=1' : ''), { headers: auth34 })).json();
  await post34({ object: 'whatsapp_business_account', entry: [{ n: 1 }] });
  const first34 = await pull34(true);
  check('a leased pull hands the message over with an id and its raw bytes', first34.length === 1 && first34[0].id > 0 && typeof first34[0].raw === 'string');
  check('...and keeps it: a second pull straight away does not see it again', (await pull34(true)).length === 0);
  await new Promise((r) => setTimeout(r, 90));
  const again34 = await pull34(true);
  check('never acknowledged, it is offered again after the lease', again34.length === 1 && again34[0].id === first34[0].id);
  const ack34 = await (await fetch(base34 + '/ack', { method: 'POST', headers: { ...auth34, 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [first34[0].id] }) })).json();
  await new Promise((r) => setTimeout(r, 90));
  check('acknowledged, it is gone for good', ack34.acked === 1 && (await pull34(true)).length === 0);
  await post34({ object: 'whatsapp_business_account', entry: [{ n: 2 }] });
  check('an old poller (no lease) still gets the old behaviour', (await pull34(false)).length === 1 && (await pull34(false)).length === 0);
  check('the wrong secret is refused', (await fetch(base34 + '/pull?lease=1', { headers: { Authorization: 'Bearer nope' } })).status === 403);
  await new Promise((r) => relay34.server.close(r));

  console.log('\n[34c] the bot checks the signature on the relay path too');
  const poller34 = require('../src/wa/relayPoller');
  const hadSecret34 = config.cloud.appSecret;
  const raw34 = '{"object":"whatsapp_business_account","entry":[]}';
  const sig34 = 'sha256=' + require('crypto').createHmac('sha256', 'app-secret-34').update(raw34).digest('hex');
  config.cloud.appSecret = '';
  check('with no secret set, nothing is rejected', poller34._verify({ raw: raw34, sig: 'sha256=forged' }) === true);
  config.cloud.appSecret = 'app-secret-34';
  check('a genuine event passes', poller34._verify({ raw: raw34, sig: sig34 }) === true);
  check('a forged one does not', poller34._verify({ raw: raw34.replace('entry', 'entri'), sig: sig34 }) === false);
  check('an old relay that sends no raw body cannot be checked, and says so', poller34._verify({ body: {}, sig: sig34 }) === null);
  config.cloud.appSecret = hadSecret34;

  console.log('\n[34d] an open helper question survives a restart');
  const esc34 = require('../src/core/escalation');
  const CUST34 = '919000000934';
  portal.setMockStock([{ part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'N' }]);
  customer.transport.outbox.length = 0;
  await dm(customer, CUST34, 'zzz rho bracket - 3');
  const q34 = customer.transport.outbox.find((o) => o.to === config.escalationNumber && (o.text || '').includes('Question *#'));
  const idMatch34 = q34 && /Question \*#(\d+)\*/.exec(q34.text);
  const qid34 = idMatch34 ? Number(idMatch34[1]) : 0;
  const snap34 = store.load().escalationsOpen && store.load().escalationsOpen[qid34];
  check('the question is written to disk with who it went to and the message id', Boolean(snap34) && snap34.sentTo === config.escalationNumber && snap34.wamid === q34.id);
  check('...and without the photo or the recording', snap34 && snap34.photo === undefined && snap34.audio === undefined);
  esc34._forgetInMemory();
  check('a restart forgets memory...', !esc34.hasPending());
  esc34._rehydrate({ customer });
  check('...and the question comes back from disk', esc34.hasPending());
  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({
    from: config.escalationNumber, chatId: 'sim-' + config.escalationNumber, isGroup: false, body: 'BP-1001', contextId: q34.id, mediaType: 'chat',
  });
  check('the helper\'s swipe-reply after the restart still answers the customer', customer.transport.outbox.some((o) => String(o.to).indexOf(CUST34) >= 0));
  await dm(customer, '919000000935', 'zzz tau bracket - 1');
  const next34 = customer.transport.outbox.find((o) => o.to === config.escalationNumber && /Question \*#(\d+)\*/.test(o.text || '') && (o.text || '').indexOf('zzz tau bracket') >= 0);
  const nextId34 = next34 ? Number(/Question \*#(\d+)\*/.exec(next34.text)[1]) : 0;
  check('...and numbering carries on instead of starting again at #1', nextId34 > qid34);


  // ---- 35. a restart in the middle of a conversation loses nothing ----
  // Phase 1 (13 Sep): the per-chat memory that decides what "haan", "2" or
  // "iska rate" mean moved from in-process Maps onto core/chatState. Each check
  // writes something, simulates a restart (flush to disk, drop the in-memory
  // copy, read the file back), and reads it through the module itself.
  console.log('\n[35] a restart mid-conversation loses nothing');
  const chat35 = require('../src/core/chatState');
  const restart35 = () => {
    store._flushNow();
    store._reload();
  };
  const C35 = 'sim-919000000935';

  const focus35 = require('../src/core/focus');
  focus35.remember(C35, [{ item: 'oil filter', partNo: '16510M65L10' }]);
  const voice35 = require('../src/core/voiceOrder');
  voice35.remember(C35, [{ item: '16510M65L10', qty: 2 }], 'solah paanch sau das');
  const clarify35 = require('../src/core/clarify');
  clarify35.ask(C35, { base: 'brake pad', qty: 3 }, { text: 'Kaunsi gaadi?', facet: 'vehicle' });
  const sales35 = require('../src/core/salesOrder');
  chat35.slot('sales.session').set(C35, { stage: 'active', customer: { found: true, buyerId: 265, name: 'Kalra Motors' }, at: Date.now() });
  chat35.slot('sales.discussing').set(C35, { ctx: { found: true, buyerId: 265, name: 'Kalra Motors' }, at: Date.now() });
  chat35.slot('cancelAsk').set(C35, Date.now());

  restart35();

  check('what we were just discussing is still known', (focus35.names(C35) || []).includes('16510M65L10'));
  check('the voice note we read back is still waiting for its yes', Boolean(voice35.get(C35)) && voice35.get(C35).lines[0].qty === 2);
  check('"Kaunsi gaadi?" is still the open question', Boolean(clarify35.get(C35)) && clarify35.get(C35).base === 'brake pad');
  check('the customer a salesman picked is still picked', (sales35.activeCustomer(C35) || {}).name === 'Kalra Motors');
  check('...and the one he was asking about', (sales35.discussing(C35) || {}).name === 'Kalra Motors');
  check('"cancel the whole order?" is still asked', chat35.slot('cancelAsk').has(C35));

  // In-place changes are written too.
  clarify35.refine(C35, 'alto', { facet: 'vehicle' });
  restart35();
  check('an answer added to the open question survives', clarify35.get(C35).base === 'brake pad alto');

  // Ages still apply after a restart, exactly as before.
  chat35.slot('focus').set('sim-919000000936', { at: Date.now() - 31 * 60 * 1000, items: [{ item: 'x', partNo: 'OLD1234567' }] });
  restart35();
  check('a discussion older than its window is not brought back', focus35.names('sim-919000000936').length === 0);

  // Nothing that cannot be written can poison the file.
  const circular35 = { at: Date.now() };
  circular35.self = circular35;
  chat35.slot('test35').set('c', circular35);
  check('a value that is not plain data is kept in memory, not written', chat35.slot('test35').get('c') === circular35 && !store.load().chatState.test35.c);
  chat35.slot('test35').set('ok', { at: Date.now(), v: 1 });
  restart35();
  check('...and everything else still saves', store.load().chatState.test35.ok.v === 1);

  // The janitor retires chats that never came back.
  chat35.slot('test35b').set('gone', { at: Date.now() - 25 * 60 * 60 * 1000 });
  chat35.slot('test35b').set('kept', { at: Date.now() });
  restart35();
  const janitor35 = require('../src/core/chatState').slot('test35b');
  check('a chat untouched for over a day is dropped', !janitor35.has('gone') && janitor35.has('kept'));

  console.log('\n[36] the shadow model watches, and never answers anyone');
  const shadow36 = require('../src/pipeline/shadow');
  const understand36 = require('../src/pipeline/understand');
  const conv36 = require('../src/core/conversation');
  const ai36 = require('../src/core/ai');
  const sharedWas36 = config.sharedDir;
  config.sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoflow-shadow-'));
  const rows36 = () => {
    try {
      return fs.readFileSync(shadow36._file(), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch (e) {
      return [];
    }
  };
  const C36 = 'sim-919899555036';
  const m36 = { id: 'wamid.s36', from: '919899555001', chatId: C36, isGroup: false, body: '16510M65L10 pakka?' };

  check('off unless AI_SHADOW is set: the handler just runs', (await shadow36.around(null, m36, async () => 'plain')) === 'plain' && rows36().length === 0);

  config.ai.shadow = true;
  let seen36 = '';
  understand36._setModel(async (system, user) => {
    seen36 = user;
    return { intent: 'confirm', lines: [{ item: '16510M65L10', qty: 2 }, { item: '99999M99X99', qty: 1 }], confidence: 0.9 };
  });
  require('../src/core/chatState').slot('askQty.pending').set(C36, { items: [{ item: 'oil filter', partNo: '16510M65L10' }], at: Date.now() });
  conv36.record(C36, 'us', 'Kitne chahiye 16510M65L10?');
  const got36 = await shadow36.around(null, m36, async () => {
    await ai36.parseCustomerMessage(m36.body, []);
    conv36.record(C36, 'us', 'Haan, stock hai.');
    return true;
  });
  await shadow36._flush();
  const row36 = rows36().pop() || {};
  check('the handler result comes back untouched', got36 === true);
  check('one line per message in shadow.jsonl', rows36().length === 1);
  check('what the gates decided is logged', (row36.gate || {}).intents.length === 1);
  check('...and what they actually said', (row36.gate.replies || []).includes('Haan, stock hai.'));
  check('the model sees the open question and the chat', seen36.includes('we asked how many of: 16510M65L10') && seen36.includes('Kitne chahiye'));
  check('a question is never a confirm, whatever the model says', row36.model.intent === 'chat' && row36.model.guards.some((g) => /question/.test(g)));
  check('a part number the model made up is dropped', !row36.model.lines.some((l) => l.item === '99999M99X99') && row36.model.lines.some((l) => l.item === '16510M65L10'));

  understand36._setModel(async () => {
    throw new Error('model down');
  });
  const down36 = await shadow36.around(null, { ...m36, id: 'wamid.s36b', body: 'brake pad 2' }, async () => 'still answered');
  await shadow36._flush();
  check('a failed model call changes nothing for the customer', down36 === 'still answered' && /model down/.test(rows36().pop().model.error));

  let threw36 = null;
  try {
    await shadow36.around(null, { ...m36, id: 'wamid.s36c' }, async () => {
      throw new Error('handler broke');
    });
  } catch (e) {
    threw36 = e;
  }
  await shadow36._flush();
  check('a handler error still reaches the caller as it did', threw36 && threw36.message === 'handler broke');

  const before36 = rows36().length;
  // A group the bot did not create: never its conversation, whatever the DM setting.
  await shadow36.around(null, { ...m36, id: 'wamid.s36d', from: '919812340000', chatId: '120363000000000036@g.us', isGroup: true }, async () => false);
  await shadow36._flush();
  check('a chat the bot does not listen to is not sent to the model', rows36().length === before36);

  config.ai.shadow = false;
  understand36._setModel(null);
  require('../src/core/chatState').slot('askQty.pending').delete(C36);
  try {
    fs.rmSync(config.sharedDir, { recursive: true, force: true });
  } catch {}
  config.sharedDir = sharedWas36;

  // 13 Sep, live, 919310664076. The shadow model understood all three; the
  // bot got one wrong and went silent on two. These replay what the live
  // model did, with the model stubbed.
  console.log('\n[37] "16510m65l10 -5", "5 p", "Kya hua" - understood in the bot itself');
  const ai37 = require('../src/core/ai');
  const chatState37 = require('../src/core/chatState');
  const conv37 = require('../src/core/conversation');
  const C37 = 'sim-' + CUST;
  const P37 = '22400M74L00';
  // Earlier sections replace the mock catalogue; put the parts these use back.
  portal.setMockStock([
    { part_no: '22400M74L00', name: 'Clutch Plate Swift', quantity: 12, price: 1850, mrp: 2400, vendor: 'Northend' },
    { part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'Northend' },
  ]);
  const reset37 = () => {
    for (const o of store.orders()) if (o.chatId === C37 && o.status === 'draft') o.status = 'cancelled';
    for (const s of ['askQty.pending', 'askQty.recent', 'clarify.pending', 'clarify.lastAsked', 'focus', 'voiceOrder', 'cancelAsk', 'sales.session', 'sales.discussing']) {
      chatState37.slot(s).delete(C37);
    }
    const st37 = store.load();
    if (st37.soReview) delete st37.soReview[C37];
    conv37.clear(C37);
    store.save();
    customer.transport.outbox.length = 0;
  };
  const qtyOf37 = (partNo, chatId = C37) => {
    const d = orders.findDraft(chatId);
    const l = d && d.lines.find((x) => String(x.partNo || x.item).toUpperCase() === partNo);
    return l ? l.qty : 0;
  };
  const discuss37 = (items, chatId = C37) => chatState37.slot('focus').set(chatId, { at: Date.now(), items });

  // The live model, as it behaved: every call goes through ai._model.
  const keyWas37 = config.gemini.apiKey;
  config.gemini.apiKey = 'test-key';
  const live37 = { parse: null, chat: null, understand: null };
  ai37._setModel(async (system, user) => {
    if (/^You parse WhatsApp messages/.test(system)) return live37.parse ? live37.parse(user) : { intent: 'other' };
    if (/^You answer WhatsApp messages for CARTRENDS/.test(system)) return live37.chat ? live37.chat(user) : { action: 'silent' };
    if (/^You are the counter person/.test(system)) return live37.understand ? live37.understand(user) : { intent: 'chat' };
    return {};
  });

  // 1. A part number and its quantity, whatever the model thinks.
  live37.parse = () => ({ intent: 'inquiry', items: ['22400m74l00 -5'] });
  for (const msg of ['22400m74l00 -5', '22400M74L00 - 5', '22400M74L00 x5', '22400m74l00 -5pcs']) {
    reset37();
    await dm(customer, CUST, msg);
    check(`"${msg}" puts ${P37} x5 in the order`, qtyOf37(P37) === 5);
    check(`...and does not ask for a quantity it was given ("${msg}")`, !/quantity ke saath|kitni quantity|how many/i.test(sent(customer)));
  }
  reset37();
  await dm(customer, CUST, '43430-0K021');
  check('a hyphenated part number on its own is not read as a quantity', !orders.findDraft(C37) || !orders.findDraft(C37).lines.some((l) => l.qty === 21 || l.qty === 1021));

  // 2. "5 p" after we answered about one part.
  reset37();
  live37.parse = () => ({ intent: 'inquiry', items: [P37] });
  await dm(customer, CUST, P37 + ' stock hai');
  check('the stock answer leaves the part in focus', (chatState37.slot('focus').get(C37) || { items: [] }).items.some((i) => i.partNo === P37));
  customer.transport.outbox.length = 0;
  live37.parse = () => ({ intent: 'other' });
  await dm(customer, CUST, '5 p');
  check('"5 p" orders 5 of the part just discussed', qtyOf37(P37) === 5);
  check('...and the customer hears about it', customer.transport.outbox.length > 0 && new RegExp(P37.slice(0, 5) + '|Clutch', 'i').test(sent(customer)));

  // Two parts in the discussion: never guess.
  reset37();
  discuss37([{ item: P37, partNo: P37 }, { item: 'BP-1001', partNo: 'BP-1001' }]);
  await dm(customer, CUST, '5 p');
  check('two parts discussed: "5 p" orders nothing', !orders.findDraft(C37));
  check('...and asks which one, naming both', new RegExp(P37).test(lastOut(customer)) && /BP-1001/.test(lastOut(customer)));

  // A name, not a part number: never guess either.
  reset37();
  discuss37([{ item: 'brake pad', partNo: 'brake pad' }]);
  await dm(customer, CUST, '5 p');
  check('only a name discussed: "5 p" orders nothing', !orders.findDraft(C37));
  check('...and asks for the part number', /part number/i.test(lastOut(customer)));

  // 3. "Kya hua" - never silence, never a made-up order.
  live37.chat = () => ({ action: 'reply', text: 'Order note ho gaya sir, quantity 5. Rate aur billing ke liye team call karegi.' });
  reset37();
  discuss37([{ item: P37, partNo: P37 }]);
  await dm(customer, CUST, 'Kya hua');
  check('"Kya hua" gets an answer', customer.transport.outbox.length === 1);
  check('...that does not claim an order exists', !/note ho gaya|order (ho|ban) gaya|placed|confirmed/i.test(lastOut(customer)) && !orders.findDraft(C37));
  check('...and moves it on: how many of the part we discussed', new RegExp(P37).test(lastOut(customer)) && /kitne|kitni|how many/i.test(lastOut(customer)));
  await dm(customer, CUST, '4');
  check('...and the next "4" is that quantity', qtyOf37(P37) === 4);

  reset37();
  await dm(customer, CUST, P37 + ' 2');
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'kya hua');
  check('"kya hua" with an open order shows it and asks to confirm', /22400M74L00|clutch/i.test(lastOut(customer)) && /confirm/i.test(lastOut(customer)));

  reset37();
  await dm(customer, CUST, 'kya hua');
  check('"kya hua" with nothing going on still gets a useful line', customer.transport.outbox.length === 1 && /part number/i.test(lastOut(customer)));

  // A chat reply the fences refuse is replaced, not dropped.
  reset37();
  live37.chat = () => ({ action: 'reply', text: 'Rate 450 hai sir' });
  await dm(customer, CUST, 'acha bhai sunno');
  check('a refused chat reply still leaves the customer with an answer', customer.transport.outbox.length === 1 && !/450/.test(lastOut(customer)));
  live37.chat = () => ({ action: 'silent' });

  // The model's understanding, used - behind a read-back.
  reset37();
  discuss37([{ item: P37, partNo: P37 }]);
  live37.understand = () => ({ intent: 'order', lines: [{ item: P37, qty: 3 }], confidence: 0.8 });
  await dm(customer, CUST, 'same wala 3 aur bhej do');
  check('an order only the model understood is read back first', !orders.findDraft(C37) && new RegExp(P37 + ' x3').test(lastOut(customer)));
  await dm(customer, CUST, 'haan');
  check('...and placed after the yes', qtyOf37(P37) === 3);

  reset37();
  discuss37([{ item: P37, partNo: P37 }]);
  live37.understand = () => ({ intent: 'order', lines: [{ item: '99999M99X99', qty: 3 }], confidence: 0.9 });
  await dm(customer, CUST, 'wo dusra wala 3 bhej do');
  check('a part number the model made up is never read back or ordered', !orders.findDraft(C37) && !/99999M99X99/.test(sent(customer)));
  check('...and the customer still gets an answer', customer.transport.outbox.length >= 1);

  reset37();
  discuss37([{ item: P37, partNo: P37 }]);
  live37.understand = () => ({ intent: 'order', lines: [{ item: P37, qty: 3 }] });
  await dm(customer, CUST, 'same wala 3 aur bhej do');
  await dm(customer, CUST, 'nahi');
  check('a "nahi" to a typed read-back adds nothing and says so', !orders.findDraft(C37) && /nahi joda|not added/i.test(lastOut(customer)));
  live37.understand = null;

  // Groups are left exactly as they were.
  const G37 = 'simgroup-delhi dealers';
  const groupQtyBefore37 = qtyOf37(P37, G37);
  discuss37([{ item: P37, partNo: P37 }], G37);
  await group(customer, '919899000888', '5 p');
  check('in a group "5 p" orders the part just discussed too', qtyOf37(P37, G37) === groupQtyBefore37 + 5);
  chatState37.slot('focus').delete(G37);

  ai37._setModel(null);
  config.gemini.apiKey = keyWas37;
  reset37();

  // 13 Sep, live, after the fix: "Thik hai.. mt kro" was taken as a yes, "Ok
  // order bna do" was answered in English, and the same not-registered
  // paragraph went out three times. And the founder: every change for
  // everyone - team, admin, new numbers, groups.
  console.log('\n[38] a yes that says no, the language, no repeats, and groups get the same bot');
  const C38 = 'sim-' + CUST;

  const INTENTS38 = [
    ['Thik hai.. mt kro', 'maybe_cancel'],
    ['ok rehne do', 'maybe_cancel'],
    ['haan mat karo', 'maybe_cancel'],
    ['nahi rehne do', 'maybe_cancel'],
    ['mt kro', 'maybe_cancel'],
    ['ok wait', 'other'],
    ['thik hai ruko', 'other'],
    ['Ok order bna do', 'confirm'],
    ['haan', 'confirm'],
    ['Hn', 'confirm'],
    ['ok nahi chahiye', 'maybe_cancel'],
    ['nahi chahiye', 'maybe_cancel'],
  ];
  // Real messages carrying "nahi" that are about stock, never a no to an order.
  for (const msg of ['Ye vala hai ki  nhi', 'Avl nhi hai sir', 'dono available nahi hai.', 'Available hai ki nhi ye batao', 'koi baat nahi']) {
    const r = await ai37.parseCustomerMessage(msg, []);
    check(`"${msg}" is not read as a no to the order`, r.intent !== 'maybe_cancel' && r.intent !== 'cancel');
  }
  for (const [msg, want] of INTENTS38) {
    const r = await ai37.parseCustomerMessage(msg, []);
    check(`"${msg}" reads as ${want}`, r.intent === want);
  }
  // ...and the model cannot turn them back into a yes.
  config.gemini.apiKey = 'test-key';
  ai37._setModel(async () => ({ intent: 'confirm' }));
  for (const [msg, want] of INTENTS38.filter(([, w]) => w !== 'confirm')) {
    const r = await ai37.parseCustomerMessage(msg, []);
    check(`with the model saying yes, "${msg}" still reads as ${want}`, r.intent === want);
  }
  ai37._setModel(null);
  config.gemini.apiKey = keyWas37;

  reset37();
  await dm(customer, CUST, P37 + ' 2');
  markAsked(C38);
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'Thik hai.. mt kro');
  check('"Thik hai.. mt kro" on an open order asks, and punches nothing', /cancel/i.test(lastOut(customer)) && !/draft so|sales order/i.test(sent(customer)) && Boolean(orders.findDraft(C38)));

  reset37();
  require('../src/core/lang').set(C38, 'en');
  await dm(customer, CUST, 'Ok order bna do');
  check('"Ok order bna do" is Hinglish', require('../src/core/lang').of(C38) === 'hi');

  reset37();
  const cust38 = require('../src/core/customers');
  const resolveWas38 = cust38.resolve;
  cust38.resolve = async () => ({ found: false });
  try {
    await dm(customer, CUST, P37 + ' 2');
    markAsked(C38);
    customer.transport.outbox.length = 0;
    await dm(customer, CUST, 'haan');
    const first38 = lastOut(customer);
    // Waiting for a call-back is how an order dies, so the account is opened
    // here instead: the paper form, asked one question at a time.
    check('a number not on the portal is told why the order cannot go', /regist/i.test(first38));
    // The form now opens on the GSTIN, which answers five of its own questions.
    check('...and the form starts there and then', /GST/i.test(first38));
    check('...with a form actually open for that chat', Boolean(require('../src/core/customerCreate').pending(C38)));

    // Every message now belongs to the form, so there has to be a way out.
    await dm(customer, CUST, 'rehne do');
    check('...that the customer can back out of', require('../src/core/customerCreate').pending(C38) === null);
    check('...and backing out does not touch their list', (orders.findDraft(C38) || { lines: [] }).lines.length > 0);

    // 22 Sep, live: the portal answered HTTP 500 (its connection pool was
    // exhausted) and EVERY number looked unregistered. Asking a customer who
    // already has an account for twelve answers - and then failing to create
    // it, because the same portal is down - is the worst of both.
    cust38.resolve = async () => ({ found: null });
    customer.transport.outbox.length = 0;
    await dm(customer, CUST, 'create customer');
    check('the portal being down is not treated as "no account"', /respond nahi kar raha|isn.t responding/i.test(lastOut(customer)));
    check('...so no form is opened we could not finish', require('../src/core/customerCreate').pending(C38) === null);
  } finally {
    cust38.resolve = resolveWas38;
    require('../src/core/customerCreate').cancel(C38);
  }

  // A customer in a group: the same bot as in a DM.
  const G38 = 'simgroup-delhi dealers';
  const GC38 = '919899000888';
  const resetG38 = () => {
    for (const o of store.orders()) if (o.chatId === G38 && o.status === 'draft') o.status = 'cancelled';
    for (const s of ['askQty.pending', 'askQty.recent', 'focus', 'voiceOrder', 'clarify.pending', 'cancelAsk']) chatState37.slot(s).delete(G38);
    conv37.clear(G38);
    store.save();
    customer.transport.outbox.length = 0;
  };
  resetG38();
  discuss37([{ item: P37, partNo: P37 }], G38);
  await group(customer, GC38, '5 p');
  check('group customer: "5 p" orders the part just discussed', qtyOf37(P37, G38) === 5);

  resetG38();
  discuss37([{ item: P37, partNo: P37 }], G38);
  await group(customer, GC38, 'kya hua');
  check('group customer: "kya hua" is answered', customer.transport.outbox.length === 1 && /kitne|how many/i.test(lastOut(customer)));

  resetG38();
  await group(customer, GC38, P37);
  check('group customer: a part number with no quantity gets an answer that asks for one', customer.transport.outbox.length === 1 && /quantit|kitni|how many/i.test(lastOut(customer)));

  resetG38();
  config.gemini.apiKey = 'test-key';
  ai37._setModel(async (system) => (/^You answer WhatsApp messages for CARTRENDS/.test(system) ? { action: 'reply', text: 'Rate 450 hai sir' } : { intent: 'other' }));
  await group(customer, GC38, 'acha bhai sunno');
  check('group customer: a refused chat reply is not silence', customer.transport.outbox.length === 1 && !/450/.test(lastOut(customer)));
  ai37._setModel(null);
  config.gemini.apiKey = keyWas37;

  // Unchanged until the founder decides: a Cartrends person in a group is a
  // person talking to the customer, not the customer.
  resetG38();
  discuss37([{ item: P37, partNo: P37 }], G38);
  await group(customer, '919800000777', '5 p');
  check('a Cartrends staff "5 p" in a group is still not an order', customer.transport.outbox.length === 0 && qtyOf37(P37, G38) === 0);
  resetG38();

  // 13 Sep, founder, with screenshots of a chat on top of the portal API:
  // "kalra motor give me pending" -> "16510M65L10 analyze for kalra motors" ->
  // "give me discount as well for this part. all details." -> "16510M65L10 10
  // pcs kalara motors give me detailed analysis" -> "punch this order for kalra
  // motors and give me order id". "commands exact same nhi but output aisa aana
  // chahiye ... admin, salesman koi bhi pooche to milna chahiye". A sandbox run
  // on the live portal answered the first, second and fourth, lost the
  // customer on the third, and went silent on the fifth.
  console.log('\n[39] what the desk asks about a customer, answered in full');
  const S39 = '919000000339';
  config.salesTeamNumbers.push(S39);
  const C39 = 'sim-' + S39;
  portal.setMockCustomers([
    { id: 265, name: 'Kalra Motors', home_branch_dealer: 23, address: 'Gurgaon, Haryana (IN)', group_name: '' },
    { id: 264, name: 'Kalra Car Decor', home_branch_dealer: 23, address: 'Kota, Rajasthan (IN)', group_name: '' },
  ]);
  portal.setMockStock([{ part_no: '16510M65L10', name: 'Oil Filter - Maruti Suzuki Alto', quantity: 50, price: 70, mrp: 105, vendor: 'BIJWASAN WAREHOUSE' }]);
  sales33._resetDirectory();
  for (const o of store.orders()) if (o.chatId === C39 && o.status === 'draft') o.status = 'cancelled';
  store.save();

  customer.transport.outbox.length = 0;
  await dm(customer, S39, '16510m65l10 10 pcs kalara motors give me detailed analysis');
  const det39 = sent(customer);
  check('a lowercase part number and a misspelt name are analysed for Kalra', /Kalra Motors - 16510M65L10 x10/.test(det39));
  check('...naming the part', /Oil Filter - Maruti Suzuki Alto/.test(det39));
  check('...the warehouse it comes from', /BIJWASAN WAREHOUSE/.test(det39));
  check('...how many were allocated and how many are short', /allocated 10/i.test(det39) && /short(fall)? 0/i.test(det39));
  // The rate ALREADY includes GST: Odoo bill CT-DL-26-27/3227 for this very
  // line is 10 x 105 at 12% = ₹924 total (untaxed 783.05, tax 140.95, tax
  // "price_include"). Until 13 Sep the bot said "₹924 + GST ₹166.32 =
  // ₹1,090.32" - 18% more than the bill.
  check('...the total is the bill total, GST included, with the taxable value and the GST inside it', /Total ₹924\b/.test(det39) && /taxable ₹783\.05/i.test(det39) && /GST ₹140\.95/.test(det39));
  check('...and GST is never added on top', !/1,090/.test(det39) && !/\+ 18% GST/.test(det39) && !/\+ GST/.test(det39));
  check('...and still never our purchase price', !/\b70\b/.test(det39));

  customer.transport.outbox.length = 0;
  await dm(customer, S39, 'give me discount as well for this part. all details.');
  const fol39 = sent(customer);
  check('"give me discount as well for this part" needs no customer name again', /Kalra Motors/.test(fol39) && !/No customer called/i.test(fol39));
  check('...and gives the discount with every other detail, for the same quantity', /12% off/.test(fol39) && /16510M65L10 x10/.test(fol39) && /Total ₹924\b/.test(fol39) && !/1,090|\+ 18% GST/.test(fol39));
  // Live 13 Sep: the reply was the analysis again, word for word. The thing
  // asked for comes first.
  check('...and the discount is the first thing said', /^(Discount 12%|Kalra Motors ka discount 12%)/.test(lastOut(customer)));

  customer.transport.outbox.length = 0;
  await dm(customer, S39, 'punch this order for kalra motors and give me order id');
  const pun39 = sent(customer);
  check('"punch this order for kalra motors" is an order for Kalra', /Kalra Motors/.test(pun39));
  check('...made of the part and quantity just analysed', qtyOf37('16510M65L10', C39) === 10);
  check('...with one check before punching: warehouse, rate, total with GST, and the question', /BIJWASAN WAREHOUSE/.test(pun39) && /₹92\.4\/pc incl\. 18% GST/.test(pun39) && /Total ₹924\b/.test(pun39) && !/1,090|\+ 18% GST/.test(pun39) && /(punch kar dun|shall i punch it)\?/i.test(pun39));
  check('...and nothing is punched before the yes', !/SO-\d+|draft so/i.test(pun39));
  // Live 13 Sep it came as two messages, the first ("16510M65L10 x10 -
  // available") saying half of the second.
  check('...in one message', customer.transport.outbox.length === 1);
  customer.transport.outbox.length = 0;
  await dm(customer, S39, 'haan');
  check('the yes punches it and gives the SO number back', /SO-\d+/.test(sent(customer)));

  // 13 Sep, live, Lagan Motors: "punch this order" with no name went to the
  // chat model, which made up "We're still testing, so I haven't punched
  // Lagan Motors's SO"; "Send draft so" got another made-up line.
  sales33._resetDirectory();
  for (const o of store.orders()) if (o.chatId === C39 && o.status === 'draft') o.status = 'cancelled';
  require('../src/core/soReview').clear(C39);
  store.save();
  await dm(customer, S39, '16510M65L10 analyze for kalra motors');
  customer.transport.outbox.length = 0;
  await dm(customer, S39, 'punch this order');
  const noName39 = sent(customer);
  check('"punch this order" with no name is for the customer just analysed', /Kalra Motors/.test(noName39) && qtyOf37('16510M65L10', C39) === 1);
  check('...with the same one-message check before punching', customer.transport.outbox.length === 1 && /(shall i punch it|punch kar dun)\?/i.test(noName39));
  customer.transport.outbox.length = 0;
  await dm(customer, S39, 'Send draft so');
  check('"Send draft so" before a punch shows that same check - not a guess', customer.transport.outbox.length === 1 && /16510M65L10 x1/.test(lastOut(customer)) && /(shall i punch it|punch kar dun)\?/i.test(lastOut(customer)));

  const EMPTY39 = '919000000399';
  config.salesTeamNumbers.push(EMPTY39);
  customer.transport.outbox.length = 0;
  await dm(customer, EMPTY39, 'Send draft so');
  check('"Send draft so" with nothing going on says there is no draft yet', customer.transport.outbox.length === 1 && /no draft|koi draft nahi/i.test(lastOut(customer)));
  customer.transport.outbox.length = 0;
  await dm(customer, EMPTY39, 'punch this order');
  check('"punch this order" with nothing analysed asks which customer, and is not silent', customer.transport.outbox.length === 1 && /customer/i.test(lastOut(customer)));

  // The punching-off line reads like a person wrote it.
  const blocked39 = sales33.whenBlocked(C39, orders.findDraft(C39), (en) => en) || '';
  check('the punching-off line names the customer without "Motors\'s"', /Kalra Motors/.test(blocked39) && !/Motors's/.test(blocked39) && /haven.t punched/i.test(blocked39));

  // The live portal's own name for the part, as it came back on 13 Sep.
  check('the portal\'s "OIL FILTER | MARUTI SUZUKI ALTO | #16510M65L10" reads as "Oil Filter - Maruti Suzuki Alto"', sales33.prettyPartName('OIL FILTER | MARUTI SUZUKI ALTO | #16510M65L10') === 'Oil Filter - Maruti Suzuki Alto');

  // 13 Sep, live: "Give me pending of anuj" -> a list of five -> "1." answered
  // for Anuj; then "2", a swiped "3." and "4." became 16510M65L10 x2/x3/x4 in
  // an open cart (the list was forgotten after the first pick, and a bare
  // number on the part last discussed is a quantity). "Pending for anuj
  // (Haryana)" and "Pending of Anuj Kumar Ph-3 (HARYANA, Haryana)" - the
  // bot's own labels typed back - found nobody.
  console.log('\n[40] picking from a customer list, more than once');
  const S40 = '919000000340';
  config.salesTeamNumbers.push(S40);
  const C40 = 'sim-' + S40;
  portal.setMockCustomers([
    { id: 501, name: 'Anuj', address: 'Cartrends', group_name: '' },
    { id: 502, name: 'anuj', address: 'Haryana (IN)', group_name: '' },
    { id: 503, name: 'ANUJ GOSAIN', address: 'HOUSE NO - 311, SECTOR - 15 VASUNDHRA, Uttar Pradesh (IN)', group_name: '' },
    { id: 504, name: 'Anuj Kumar Ph-3', address: 'HARYANA, Haryana (IN)', group_name: '' },
  ]);
  sales33._resetDirectory();
  discuss37([{ item: '16510M65L10', partNo: '16510M65L10' }], C40);
  const said40 = async (body, extra = {}) => {
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({ from: S40, chatId: C40, chatName: '', isGroup: false, body, hasMedia: false, mediaType: 'chat', ...extra });
    return sent(customer);
  };
  const list40 = await said40('Give me pending of anuj');
  check('"pending of anuj" lists the four', /Which one\?|Kaunsa wala\?/.test(list40) && /Anuj Kumar Ph-3/.test(list40));
  check('"1." answers for the first', /^Anuj - /m.test(await said40('1.')));
  const two40 = await said40('2');
  check('"2" right after is the second customer on the same list', /^anuj - /m.test(two40));
  check('...and never a quantity of the part discussed earlier', qtyOf37('16510M65L10', C40) === 0 && !/16510M65L10 x2/.test(two40));
  check('a swiped "3." is the third', /^ANUJ GOSAIN - /m.test(await said40('3.', { contextId: 'wamid.list40' })));
  check('"Pending for anuj (Haryana)" - the list\'s own label - is that customer', /^anuj - /m.test(await said40('Pending for anuj (Haryana)')));
  check('"Pending of Anuj Kumar Ph-3 (HARYANA, Haryana)" is that customer', /^Anuj Kumar Ph-3 - /m.test(await said40('Pending of Anuj Kumar Ph-3 (HARYANA, Haryana)')));
  check('...and nothing went into a cart along the way', qtyOf37('16510M65L10', C40) === 0);
  sales33._resetDirectory();
  const fresh40 = await said40('Pending of Anuj Kumar Ph-3 (HARYANA, Haryana)');
  check('with no list open, a name with a number and a place in brackets is still found', /^Anuj Kumar Ph-3 - /m.test(fresh40) && !/No customer called/.test(fresh40));

  // 13 Sep, live, admin chat 10:40-10:47 UTC (chats.jsonl):
  //   "26300-02752 40 pcs" -> "checking" and later "exact part number bhejiye";
  //     the portal has it as 2630002752 (checked read-only), and the repair
  //     only ever tried hyphen->M, and only for tokens with a letter in them.
  //   "Nhi" -> "Poora order cancel kar dun?" -> "Poora" showed the cart,
  //     "Poora kr do cancel" got "Thoda aur detail bata dijiye?".
  //   A swiped "3." on an old list became 16510M65L10 x3.
  //   "Hai kya?" swiped on their own list of parts -> "Samajh nahi paya".
  console.log('\n[41] a hyphen the portal does not print, cancelling, old swipes, quoted lists');

  // Hyphen: the live portal is strict, the mock is not - so the portal calls
  // are stubbed to behave like the live one did.
  const avail41 = require('../src/core/availability');
  const was41 = { analyze: portal.analyze, commercialAnalyze: portal.commercialAnalyze, searchByName: portal.searchByName };
  const strict41 = (lines, withRate) =>
    lines.map((l) => {
      const p = String(l.partNo || l.item).toUpperCase();
      return p === '2630002752'
        ? { item: p, partNo: p, qty: l.qty, source: 'unavailable', available: 0, vendors: [], ...(withRate ? { rate: 103.04, mrp: 112, taxPercent: 18 } : {}) }
        : { item: l.item, partNo: l.partNo || l.item, qty: l.qty, source: 'unidentified', available: 0, vendors: [] };
    });
  portal.analyze = async (lines) => strict41(lines, false);
  portal.commercialAnalyze = async (lines) => strict41(lines, true);
  portal.searchByName = async (q) => (String(q).toUpperCase() === '2630002752' ? { total: 1, top: [{ partNo: '2630002752', name: 'FILTER ASSY-ENGINE OIL | HYUNDAI' }] } : { total: 0, top: [] });
  try {
    const h41 = (await avail41.resolve([{ item: '26300-02752', qty: 40 }], null))[0] || {};
    check('"26300-02752" is found as the portal\'s 2630002752', String(h41.partNo).toUpperCase() === '2630002752' && h41.source !== 'unidentified');
    const hc41 = (await avail41.resolve([{ item: '26300-02752', qty: 40 }], { found: true, accountId: 265, branchId: 23, name: 'Kalra Motors' }))[0] || {};
    check('...and for a known customer the retry still brings their rate', hc41.rate === 103.04);
    const still41 = (await avail41.resolve([{ item: '99999-99999', qty: 1 }], null))[0] || {};
    check('a hyphenated number the catalogue does not have stays unknown', still41.source === 'unidentified');
  } finally {
    Object.assign(portal, was41);
  }

  // Cancelling the whole order after "Poora order cancel kar dun?".
  portal.setMockStock([{ part_no: '16510M65L10', name: 'Oil Filter', quantity: 500, price: 70, mrp: 105, vendor: 'BIJWASAN WAREHOUSE' }]);
  for (const [answer, whole] of [['Poora', true], ['Poora kr do cancel', true], ['haan', true], ['sab cancel', true], ['nahi', false], ['bas ek part hatana hai', false]]) {
    reset37();
    await dm(customer, CUST, '16510M65L10 5');
    await dm(customer, CUST, 'nahi chahiye');
    const asked41 = /Poora order cancel|Cancel the whole order/i.test(lastOut(customer));
    customer.transport.outbox.length = 0;
    await dm(customer, CUST, answer);
    const open41 = orders.findDraft(C37);
    if (whole) {
      check(`"${answer}" to "cancel the whole order?" cancels it`, asked41 && !open41 && /cancel/i.test(lastOut(customer)));
    } else {
      check(`"${answer}" to "cancel the whole order?" keeps the order and says so`, asked41 && Boolean(open41) && customer.transport.outbox.length === 1 && !/Order ORD-\d+:/.test(lastOut(customer)));
    }
  }
  reset37();
  await dm(customer, CUST, '16510M65L10 5');
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'poora order cancel kar do');
  check('"poora order cancel kar do" cancels without being asked first', !orders.findDraft(C37) && /cancel/i.test(lastOut(customer)));

  // A number swiped onto an OLD message is not a quantity for today's part.
  reset37();
  discuss37([{ item: '16510M65L10', partNo: '16510M65L10' }]);
  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({ from: CUST, chatId: C37, chatName: '', isGroup: false, body: '3.', hasMedia: false, mediaType: 'chat', contextId: 'wamid.an-old-customer-list' });
  check('a "3." swiped onto an old message is not ordered as a quantity', qtyOf37('16510M65L10') === 0);
  check('...and it is still answered', customer.transport.outbox.length >= 1);

  // "Hai kya?" swiped onto the customer's own list of parts.
  reset37();
  // With a hyphenated number in it: live, the answer named the other parts and
  // left 26300-02752 out, because the quoted text was read for letter+digit
  // tokens only.
  await customer.transport.injectIncoming({ id: 'wamid.own-list-41', from: CUST, chatId: C37, chatName: '', isGroup: false, body: '26300-02752 40 pcs\n16510M65L10 100 pcs', hasMedia: false, mediaType: 'chat' });
  // The cart and the conversation go; only the quoted message is left to
  // say which parts "Hai kya?" is about.
  reset37();
  await customer.transport.injectIncoming({ id: 'wamid.q41', from: CUST, chatId: C37, chatName: '', isGroup: false, body: 'Hai kya?', hasMedia: false, mediaType: 'chat', contextId: 'wamid.own-list-41' });
  const q41 = sent(customer);
  check('"Hai kya?" swiped onto their own list answers for the parts in it', /16510M65L10/.test(q41) && !/Samajh nahi|didn't get that/i.test(q41));
  check('...including the hyphenated one', /26300-02752|2630002752/.test(q41));

  // 13 Sep, founder: "Kai parts ek saath chahiye ... bna do" - the portal chat
  // answered a list of parts for one customer in one table; the bot did one
  // part per message. And "daam mein shaamil -> yahan included bolega na".
  console.log('\n[42] several parts analysed for one customer at once');
  const S42 = '919000000342';
  config.salesTeamNumbers.push(S42);
  const C42 = 'sim-' + S42;
  portal.setMockCustomers([{ id: 265, name: 'Kalra Motors', home_branch_dealer: 23, address: 'Gurgaon, Haryana (IN)', group_name: '' }]);
  portal.setMockStock([
    { part_no: '2630002752', name: 'FILTER ASSY-ENGINE OIL | HYUNDAI', quantity: 0, price: 80, mrp: 112, vendor: 'BIJWASAN WAREHOUSE' },
    { part_no: '16510M65L10', name: 'OIL FILTER | MARUTI SUZUKI ALTO | #16510M65L10', quantity: 500, price: 70, mrp: 105, vendor: 'BIJWASAN WAREHOUSE' },
    { part_no: '13780M76SA0', name: 'ELEMENT, AIR CLEANER', quantity: 10, price: 150, mrp: 300, vendor: 'BIJWASAN WAREHOUSE' },
  ]);
  sales33._resetDirectory();
  for (const o of store.orders()) if (o.chatId === C42 && o.status === 'draft') o.status = 'cancelled';
  store.save();

  customer.transport.outbox.length = 0;
  await dm(customer, S42, '26300-02752 40 pcs\n16510m65L10 100 pcs\n13780m76SA0 25 pcs\nkalra motors analysis');
  const m42 = sent(customer);
  check('three parts and a customer name come back as ONE analysis', customer.transport.outbox.length === 1 && /Kalra Motors - 3 parts/.test(m42));
  check('...with every part and its own quantity', /16510M65L10 x100/.test(m42) && /13780M76SA0 x25/.test(m42) && /2630002752.*x40|x40/.test(m42));
  check('...each at its rate, GST included', /₹92\.4\/pc incl\. 18% GST/.test(m42));
  check('...allocated and short per part', /Allocated 10 · shortfall 15/.test(m42) && /Allocated 100 · shortfall 0/.test(m42));
  check('...the part names', /Oil Filter - Maruti Suzuki Alto/.test(m42));
  check('...one total with the taxable value and GST inside it', /Total ₹[\d,.]+ \(taxable ₹[\d,.]+, GST ₹[\d,.]+\)/.test(m42) && !/\+ 18% GST|\+ GST/.test(m42));
  check('...how many are fully in stock', /1 of 3 fully in stock|3 mein se 1 poore stock mein/.test(m42));
  check('...and never our purchase price', !/₹70\b|₹150\b|₹80\b/.test(m42));

  customer.transport.outbox.length = 0;
  await dm(customer, S42, '16510M65L10 10\n13780M76SA0 5\nkalra motors detail');
  const one42 = sent(customer);
  check('"detail" asks for the analysis as well as "analysis" does', /Kalra Motors - 2 parts/.test(one42) && /16510M65L10 x10/.test(one42) && /13780M76SA0 x5/.test(one42));

  customer.transport.outbox.length = 0;
  await dm(customer, S42, 'punch this order');
  const p42 = sent(customer);
  check('"punch this order" after it takes every part just analysed', qtyOf37('16510M65L10', C42) === 10 && qtyOf37('13780M76SA0', C42) === 5 && /(shall i punch it|punch kar dun)\?/i.test(p42));

  // No customer named: what it always was - availability only.
  const fresh42 = () => {
    for (const o of store.orders()) if (o.chatId === C42 && o.status === 'draft') o.status = 'cancelled';
    sales33._resetDirectory();
    store.save();
    customer.transport.outbox.length = 0;
  };
  fresh42();
  await dm(customer, S42, '16510m65L10 100 pcs\n13780m76SA0 25 pcs');
  check('the same parts with no customer named get availability only', /16510M65L10/.test(sent(customer)) && !/Kalra Motors|taxable|incl\. 18% GST/.test(sent(customer)));

  // Founder, 13 Sep: the full analysis only when asked for - "analyse",
  // "analysis" or "detail" - and several parts only one per LINE, not by comma.
  fresh42();
  await dm(customer, S42, '16510M65L10 10 kalra motors');
  check('a part and a customer name without "analysis" get availability only', /16510M65L10/.test(sent(customer)) && !/Kalra Motors -|taxable|incl\. 18% GST/.test(sent(customer)));
  fresh42();
  await dm(customer, S42, '16510M65L10 10\n13780M76SA0 5\nkalra motors');
  check('several lines and a name without "analysis" get availability only', /16510M65L10/.test(sent(customer)) && !/Kalra Motors -|taxable|incl\. 18% GST/.test(sent(customer)));
  fresh42();
  await dm(customer, S42, '16510M65L10 10, 13780M76SA0 5 kalra motors analysis');
  check('parts separated by commas are not a several-part analysis', !/Kalra Motors - 2 parts/.test(sent(customer)));

  // "GST shaamil hai" -> "GST included", in Hinglish as well.
  reset37();
  await dm(customer, CUST, '16510M65L10 5');
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'GST kitna lagega');
  check('the GST answer says "GST included", never "shaamil"', /GST included/.test(lastOut(customer)) && !/shaamil/i.test(lastOut(customer)));

  // 13 Sep, live, admin chat 11:11-11:13 UTC:
  //   "16510m65L10 100 pcs / 13780m76SA0 25 pcs" -> availability, then
  //   "Detail analysis for kalra motors" -> handed to the helper as "not a
  //   parts question" (E3), because it carried no part number itself.
  //   A swiped "1." onto the older Anuj list -> "Which one? All Variants /
  //   With Yellow" - a "Kaunsi gaadi?" left open since 10:41, kept alive by
  //   "Poora kr do cancel" and "1." being read as answers to it.
  console.log('\n[43] an analysis asked for after the parts, old lists swiped, a stale "kaunsi gaadi"');
  const S43 = '919000000343';
  config.salesTeamNumbers.push(S43);
  const C43 = 'sim-' + S43;
  portal.setMockCustomers([
    { id: 265, name: 'Kalra Motors', home_branch_dealer: 23, address: 'Gurgaon, Haryana (IN)', group_name: '' },
    { id: 501, name: 'Anuj', address: 'Cartrends', group_name: '' },
    { id: 502, name: 'anuj', address: 'Haryana (IN)', group_name: '' },
    { id: 503, name: 'ANUJ GOSAIN', address: 'SECTOR - 15 VASUNDHRA, Uttar Pradesh (IN)', group_name: '' },
  ]);
  portal.setMockStock([
    { part_no: '16510M65L10', name: 'OIL FILTER | MARUTI SUZUKI ALTO', quantity: 500, price: 70, mrp: 105, vendor: 'BIJWASAN WAREHOUSE' },
    { part_no: '13780M76SA0', name: 'ELEMENT, AIR CLEANER', quantity: 10, price: 150, mrp: 300, vendor: 'BIJWASAN WAREHOUSE' },
  ]);
  sales33._resetDirectory();
  let n43 = 0;
  const said43 = async (from, body, extra = {}) => {
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({ id: 'wamid.s43-' + ++n43, from, chatId: 'sim-' + from, chatName: '', isGroup: false, body, hasMedia: false, mediaType: 'chat', ...extra });
    return sent(customer);
  };
  const toHelper43 = () => customer.transport.outbox.some((o) => o.to === config.escalationNumber);

  await said43(S43, '16510m65L10 100 pcs\n13780m76SA0 25 pcs');
  const a43 = await said43(S43, 'Detail analysis for kalra motors');
  check('"Detail analysis for kalra motors" analyses the parts just sent, for Kalra', /Kalra Motors - 2 parts/.test(a43) && /16510M65L10 x100/.test(a43) && /13780M76SA0 x25/.test(a43));
  check('...and nothing is handed to the helper', !toHelper43() && !/Passing this to our team/i.test(a43));
  await said43(S43, '16510M65L10 10');
  check('one part just sent: "analysis for kalra motors" is that part', /Kalra Motors - 16510M65L10 x10/.test(await said43(S43, 'analysis for kalra motors')));

  const S43B = '919000000344';
  config.salesTeamNumbers.push(S43B);
  const none43 = await said43(S43B, 'detail analysis for kalra motors');
  check('with no parts sent yet it asks for them, and passes nothing to the helper', customer.transport.outbox.length === 1 && /part/i.test(none43) && !toHelper43());

  // An older customer list, swiped after other messages came in between.
  sales33._resetDirectory();
  await said43(S43, 'Give me pending of anuj');
  const list43 = customer.transport.outbox.find((o) => /Which one\?|Kaunsa wala\?/.test(o.text || ''));
  await said43(S43, '1.');
  await said43(S43, '16510M65L10 5');
  const re43 = await said43(S43, '3.', { contextId: list43 && list43.id });
  check('a "3." swiped onto that older list picks the third customer on it', Boolean(list43) && /^ANUJ GOSAIN - /m.test(re43));

  // "Kaunsi gaadi?" is answered by a car, not by "1." or a cancel.
  const clarify43 = require('../src/core/clarify');
  reset37();
  clarify43.ask(C37, { base: 'brake pad', qty: 1 }, { text: 'Kaunsi gaadi?', facet: 'vehicle' });
  await dm(customer, CUST, 'Poora kr do cancel');
  await dm(customer, CUST, '1.');
  const cl43 = clarify43.get(C37);
  check('"Poora kr do cancel" and "1." are not answers to "Kaunsi gaadi?"', !cl43 || cl43.base === 'brake pad');
  check('...and no "Which one?" is made out of them', !/Which one\? All|Kaunsa\? All/.test(sent(customer)));
  chatState37.slot('clarify.pending').set(C37, { base: 'brake pad', qty: 1, asked: ['vehicle'], at: Date.now() - 25 * 60 * 1000 });
  clarify43.refine(C37, 'alto');
  const aged43 = clarify43.get(C37);
  check('an answer does not restart the clock on the question', Boolean(aged43) && Date.now() - aged43.at >= 25 * 60 * 1000);
  reset37();

  // 13 Sep, live, admin chat 16:49-16:56: "Inka mrp batana" got a catalogue
  // search for the word "inka" (PV A30 480 YELLOW tape...); "Mrp kya hai inka"
  // swiped onto the cart list went to the helper as a part called "inka";
  // "Mrp of these parts" showed no MRP when the discount was 0 and was headed
  // with a customer name that did not say what it was for; "Analysis this"
  // swiped onto the list got "Sorry, didn't get that".
  console.log('\n[44] "inka", MRP always shown, and "Analysis this" on a list');
  const rates44 = require('../src/core/rates');
  const S44 = '919000000345';
  config.salesTeamNumbers.push(S44);
  portal.setMockCustomers([{ id: 265, name: 'Kalra Motors', home_branch_dealer: 23, address: 'Gurgaon, Haryana (IN)', group_name: '' }]);
  portal.setMockStock([
    { part_no: '16510M65L10', name: 'OIL FILTER | MARUTI SUZUKI ALTO', quantity: 500, price: 70, mrp: 105, vendor: 'BIJWASAN WAREHOUSE' },
    { part_no: '13780M76SA0', name: 'ELEMENT, AIR CLEANER', quantity: 10, price: 150, mrp: 300, vendor: 'BIJWASAN WAREHOUSE' },
  ]);

  reset37();
  await dm(customer, CUST, '16510M65L10 5\n13780M76SA0 2');
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'Inka mrp batana');
  const inka44 = sent(customer);
  check('"Inka mrp batana" prices the parts just discussed', /16510M65L10/.test(inka44) && /13780M76SA0/.test(inka44) && /MRP ₹105/.test(inka44));
  check('...and "inka" is never searched or asked about as a part', !/Question \*#/.test(inka44) && !customer.transport.outbox.some((o) => o.to === config.escalationNumber) && !/"inka"/i.test(inka44));

  reset37();
  await dm(customer, CUST, '16510M65L10 5');
  const ack44 = customer.transport.outbox[customer.transport.outbox.length - 1];
  discuss37([{ item: 'BP-1001', partNo: 'BP-1001' }]); // something else discussed since
  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({ id: 'wamid.inka44', from: CUST, chatId: C37, chatName: '', isGroup: false, body: 'Mrp kya hai inka', hasMedia: false, mediaType: 'chat', contextId: ack44 && ack44.id });
  const sw44 = sent(customer);
  check('"Mrp kya hai inka" swiped onto a message prices the parts in THAT message', /16510M65L10/.test(sw44) && /MRP ₹105/.test(sw44) && !customer.transport.outbox.some((o) => o.to === config.escalationNumber));

  const zero44 = await rates44.quote(['71731M69R00'], { name: null, ctx: null, lines: [{ partNo: '71731M69R00', rate: 64, mrp: 64, discountPercent: 0, taxPercent: 18 }] }, (en) => en);
  check('with no discount the MRP is still said', /MRP ₹64/.test(zero44 || ''));
  const label44 = await rates44.quote(['16510M65L10'], { name: 'Kalra Motors', ctx: null, label: 'Kalra Motors', lines: [{ partNo: '16510M65L10', rate: 92.4, mrp: 105, discountPercent: 12, taxPercent: 18 }] }, (en) => en);
  check('a rate for a customer says who it is for', /^For Kalra Motors:/.test(label44 || ''));

  // "Analysis this", swiped onto a list of parts.
  const said44 = async (body, extra = {}) => {
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({ id: 'wamid.s44-' + Math.random(), from: S44, chatId: 'sim-' + S44, chatName: '', isGroup: false, body, hasMedia: false, mediaType: 'chat', ...extra });
    return sent(customer);
  };
  sales33._resetDirectory();
  await said44('16510M65L10 100 pcs\n13780M76SA0 25 pcs');
  const avail44 = customer.transport.outbox[customer.transport.outbox.length - 1];
  const who44 = await said44('Analysis this', { contextId: avail44 && avail44.id });
  check('"Analysis this" with no customer named or discussed asks which customer', /customer/i.test(who44) && !/didn't get that|Samajh nahi/i.test(who44));
  const kal44 = await said44('Analysis this for kalra motors', { contextId: avail44 && avail44.id });
  check('"Analysis this for kalra motors" swiped onto the list analyses those parts for Kalra', /Kalra Motors - 2 parts/.test(kal44) && /16510M65L10 x100/.test(kal44) && /13780M76SA0 x25/.test(kal44));
  const again44 = await said44('Analysis this', { contextId: avail44 && avail44.id });
  check('...and once Kalra is being discussed, "Analysis this" is for Kalra', /Kalra Motors - 2 parts/.test(again44));
  sales33._resetDirectory();
  const num44 = await said44('1. 16510M65L10 x1\n2. 13780M76SA0 x5\nAnalysis this for kalra motors');
  check('a copied numbered list with "analysis for kalra motors" is analysed as those parts', /Kalra Motors - 2 parts/.test(num44) && /16510M65L10 x1\b/.test(num44) && /13780M76SA0 x5/.test(num44));
  reset37();

  // 13 Sep, founder: "part no. only numerical bhi ho skte hai". Hyundai and
  // Toyota numbers are digits only (2630002752, 9091510003), and every part
  // rule needed a letter: "2630002752 40 pcs" was read as nothing, and in a
  // list with a Maruti number the digits-only line simply vanished. The shape
  // of the message decides that it MAY be a part; the portal decides that it
  // IS one. Phone numbers, bill numbers and amounts stay what they are.
  console.log('\n[45] part numbers that are digits only');
  portal.setMockStock([
    { part_no: '2630002752', name: 'FILTER ASSY-ENGINE OIL | HYUNDAI', quantity: 50, price: 80, mrp: 112, vendor: 'BIJWASAN WAREHOUSE' },
    { part_no: '9091510003', name: 'FILTER, OIL | TOYOTA', quantity: 30, price: 200, mrp: 420, vendor: 'BIJWASAN WAREHOUSE' },
    { part_no: '16510M65L10', name: 'OIL FILTER | MARUTI SUZUKI ALTO', quantity: 500, price: 70, mrp: 105, vendor: 'BIJWASAN WAREHOUSE' },
  ]);
  const helper45 = () => customer.transport.outbox.some((o) => o.to === config.escalationNumber);

  reset37();
  await dm(customer, CUST, '2630002752 40 pcs');
  check('"2630002752 40 pcs" is an order for 40', qtyOf37('2630002752') === 40);
  reset37();
  await dm(customer, CUST, '9091510003 2');
  check('"9091510003 2" is an order for 2', qtyOf37('9091510003') === 2);
  reset37();
  await dm(customer, CUST, '2630002752 4 pcs\n16510M65L10 2');
  check('a digits-only line in a list is kept next to a Maruti number', qtyOf37('2630002752') === 4 && qtyOf37('16510M65L10') === 2);
  reset37();
  await dm(customer, CUST, '2630002752 hai kya?');
  check('"2630002752 hai kya?" is answered about that part', /2630002752/.test(lastOut(customer)));

  reset37();
  await dm(customer, CUST, '1234567890 5 pcs');
  check('digits the portal does not know are not ordered', !orders.findDraft(C37));
  check('...not asked of the helper as a part', !helper45());
  check('...and the customer is told it was not found', /nahi mila|not found|not on the portal/i.test(sent(customer)));

  for (const notPart of ['9876543210', 'call me 9876543210', 'Bill no 2565', 'payment 25000 done']) {
    reset37();
    await dm(customer, CUST, notPart);
    check(`"${notPart}" is not a part`, !orders.findDraft(C37) && !helper45() && !/1234567890|9876543210 x|x25000/.test(sent(customer)));
  }

  const S45 = '919000000346';
  config.salesTeamNumbers.push(S45);
  portal.setMockCustomers([{ id: 265, name: 'Kalra Motors', home_branch_dealer: 23, address: 'Gurgaon, Haryana (IN)', group_name: '' }]);
  sales33._resetDirectory();
  customer.transport.outbox.length = 0;
  await dm(customer, S45, '2630002752 10\n16510M65L10 5\nkalra motors analysis');
  const an45 = sent(customer);
  check('a digits-only part is analysed for a customer next to a Maruti one', /Kalra Motors - 2 parts/.test(an45) && /2630002752 x10/.test(an45) && /16510M65L10 x5/.test(an45));

  reset37();
  await customer.transport.injectIncoming({ id: 'wamid.own45', from: CUST, chatId: C37, chatName: '', isGroup: false, body: '2630002752 40 pcs\n16510M65L10 2', hasMedia: false, mediaType: 'chat' });
  reset37();
  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({ id: 'wamid.q45', from: CUST, chatId: C37, chatName: '', isGroup: false, body: 'Hai kya?', hasMedia: false, mediaType: 'chat', contextId: 'wamid.own45' });
  check('"Hai kya?" swiped onto a list with a digits-only part answers for it too', /2630002752/.test(sent(customer)) && /16510M65L10/.test(sent(customer)));
  reset37();

  // "Aapne 16510m65l10 chhote akshar mein likha tha, isliye Odoo mein nahi
  // mila" -> "to isko shi kro auto capital".
  const cfg39 = require('../src/config').dealerPortal;
  const listAcctWas39 = cfg39.listPriceAccountId;
  cfg39.listPriceAccountId = 1; // a house account, so an unregistered number still gets MRP
  portal.setMockStock([{ part_no: '16510M65L10', name: 'Oil Filter', quantity: 50, price: 70, mrp: 105, vendor: 'N' }]);
  try {
    const q39 = await require('../src/core/rates').quote(['16510m65l10'], { name: null, ctx: null, lines: [] }, (en) => en);
    check('a part typed in lowercase still finds its MRP on the portal', /MRP ₹105/.test(q39 || ''));
    // MRP is the price with GST in it; "GST extra" told the customer to add 18% to it.
    check('an MRP quote says GST is included, never extra', /incl\. GST/i.test(q39 || '') && !/GST extra|GST alag/i.test(q39 || ''));
    const priced39 = await require('../src/core/rates').quote(['16510M65L10'], { name: null, ctx: null, lines: [{ partNo: '16510M65L10', rate: 92.4, mrp: 105, discountPercent: 12, taxPercent: 18 }] }, (en) => en);
    check('a customer rate is quoted with GST inside it', /₹92\.4/.test(priced39 || '') && /incl\. 18% GST/.test(priced39 || '') && !/\+ 18% GST|GST extra/.test(priced39 || ''));
  } finally {
    cfg39.listPriceAccountId = listAcctWas39;
  }

  // 13 Sep, founder, after marking the replay: where the gates would hand a
  // message to a person and the Understand model says it is conversation, the
  // model is followed (31 right, 2 wrong); where the gates drop an order the
  // model read, it is read back and added only after a yes (10 right, 0
  // wrong). "aur silent kbhi na ho bot."
  console.log('\n[46] the model decides chat vs a person, and catches the orders the gates drop');
  const ai46 = require('../src/core/ai');
  const shadow46 = require('../src/pipeline/shadow');
  portal.setMockStock([
    { part_no: '22400M74L00', name: 'Clutch Plate Swift', quantity: 12, price: 1850, mrp: 2400, vendor: 'Northend' },
    { part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'Northend' },
  ]);
  const keyWas46 = config.gemini.apiKey;
  config.gemini.apiKey = 'test-key';
  const live46 = { parse: null, chat: null, understand: null, calls: 0 };
  ai46._setModel(async (system, user) => {
    if (/^You parse WhatsApp messages/.test(system)) return live46.parse ? live46.parse(user) : { intent: 'other' };
    if (/^You answer WhatsApp messages for CARTRENDS/.test(system)) return live46.chat ? live46.chat(system, user) : { action: 'silent' };
    if (/^You are the counter person/.test(system)) {
      live46.calls++;
      if (live46.understand === 'down') throw new Error('model down');
      return live46.understand ? live46.understand(user) : { intent: 'chat' };
    }
    return {};
  });
  const team46 = () => customer.transport.outbox.some((o) => o.to === config.escalationNumber);
  const said46 = (chatId = C37) => customer.transport.outbox.filter((o) => o.to === chatId);
  // The chat model hands money talk to a person unless it is told nobody is being asked.
  const handsOver46 = (system) => (/NOT going to a person/.test(system) ? { action: 'reply', text: 'Theek hai sir.' } : { action: 'human' });

  // 1. The chat layer wants a person, the model says it is conversation.
  // In a group, where Cartrends people read every message (the replay's Kalra group).
  resetG38();
  live46.chat = handsOver46;
  live46.understand = () => ({ intent: 'chat', why: 'payment remark' });
  await group(customer, GC38, 'Please collect cheque tomorrow');
  check('group, model says chat: "Please collect cheque tomorrow" is not handed to a person', !team46());
  check('...and the customer gets a reply in words', said46(G38).length === 1 && /Theek hai sir/.test(lastOut(customer)));
  check('...never "passing this to our team" when nobody was told', !/team ko bata diya|passing this to our team/i.test(sent(customer)));

  resetG38();
  for (const promise of ['Sir, sales team hi arrange karti hai, wahi contact karenge aapse.', 'Sir, is baare mein aapko hamari sales team call karke confirm kar degi.', 'Billing wo dekh lenge sir.']) {
    resetG38();
    live46.chat = (system) => (/NOT going to a person/.test(system) ? { action: 'reply', text: promise } : { action: 'human' });
    await group(customer, GC38, 'Please collect cheque tomorrow');
    check(`a promise nobody was asked to keep is not sent ("${promise.slice(0, 40)}")`, said46(G38).length === 1 && lastOut(customer) !== promise && /Theek hai sir|Okay sir/.test(lastOut(customer)) && !team46());
  }
  live46.chat = handsOver46;

  // Group, "Baki bill kardo": 13 Sep sandbox, nothing at all was sent.
  resetG38();
  live46.parse = null;
  live46.understand = () => ({ intent: 'chat' });
  live46.chat = (system) => (/NOT going to a person/.test(system) ? { action: 'reply', text: 'Theek hai sir.' } : { action: 'human' });
  await group(customer, GC38, 'Baki bill kardo');
  check('group: "Baki bill kardo" is never met with silence', said46(G38).length === 1);
  live46.chat = handsOver46;

  // In a DM nobody else reads it.
  reset37();
  await dm(customer, CUST, 'Please collect cheque tomorrow');
  check('DM: money talk still reaches a person, even when the model calls it chat', team46());

  reset37();
  live46.understand = () => ({ intent: 'handoff', handoffReason: 'NOT_A_PART' });
  await dm(customer, CUST, 'Please collect cheque tomorrow');
  check('model says handoff: it still goes to a person, as before', team46() && /team ko bata diya|passing this to our team/i.test(sent(customer)));

  reset37();
  live46.understand = 'down';
  await dm(customer, CUST, 'Please collect cheque tomorrow');
  check('model down: the old way stands - a person is asked', team46());

  // Same in a group, for a customer.
  resetG38();
  live46.understand = () => ({ intent: 'chat' });
  live46.chat = (system) => (/NOT going to a person/.test(system) ? { action: 'silent' } : { action: 'human' });
  await group(customer, GC38, '@Ronak ?');
  check('group customer: "@Ronak ?" the model calls chat is not handed over', !team46());
  check('...and is not met with silence', said46(G38).length === 1);

  // 2. A stock question with no part in it, which the model calls chat: no
  // catalogue list, no "which vehicle", no person.
  reset37();
  live46.parse = () => ({ intent: 'inquiry', items: ['rane'] });
  live46.chat = (system) => (/NOT going to a person/.test(system) ? { action: 'reply', text: 'Haan sir, Rane bhi rakhte hain. Part number bhej dijiye.' } : { action: 'human' });
  live46.understand = () => ({ intent: 'chat' });
  await dm(customer, CUST, 'You deal in rane also?');
  check('"You deal in rane also?" the model calls chat is answered in words', said46().length === 1 && /Rane bhi/.test(lastOut(customer)) && !team46());

  reset37();
  live46.understand = () => ({ intent: 'inquiry', lines: [{ item: 'rane', qtyMissing: true }] });
  await dm(customer, CUST, 'You deal in rane also?');
  check('...and when the model reads a stock question, the gates answer as before', !/Rane bhi/.test(sent(customer)) && said46().length >= 1);

  // 3. A quantity with no part to put it on.
  reset37();
  live46.parse = () => ({ intent: 'set_qty', item: 'pc', qty: 2 });
  live46.chat = () => ({ action: 'silent' });
  live46.understand = () => ({ intent: 'chat', why: 'no item to attach 2pc to' });
  await dm(customer, CUST, '2pc');
  check('"2pc" with nothing to put it on is not "checking this part"', !/checking this part|check kar raha hoon/i.test(sent(customer)));
  check('...nobody is asked about a part called "pc"', !team46());
  check('...and the customer is told what is missing', said46().length === 1 && /part number/i.test(lastOut(customer)));

  // 4. The order the gates dropped: "Need 5pc" after one part was discussed.
  // As in the replay: nothing held in focus, the part only in what was said.
  reset37();
  conv37.record(C37, 'us', P37 + ' - available. Kitne chahiye?');
  live46.parse = () => ({ intent: 'order', lines: [{ item: 'Need', qty: 5 }] });
  live46.understand = () => ({ intent: 'order', lines: [{ item: P37, qty: 5 }] });
  await dm(customer, CUST, 'Need 5pc');
  check('"Need 5pc" the model reads as an order is read back first', !orders.findDraft(C37) && new RegExp(P37 + ' x5').test(lastOut(customer)) && !team46());
  await dm(customer, CUST, 'haan');
  check('...and added only after the yes', qtyOf37(P37) === 5);

  reset37();
  discuss37([{ item: P37, partNo: P37 }]);
  live46.parse = () => ({ intent: 'order', lines: [{ item: 'Brake pad', qty: 5 }] });
  live46.understand = () => ({ intent: 'order', lines: [{ item: 'Brake pad', qty: 5 }] });
  await dm(customer, CUST, 'Brake pad 5');
  check('a name the model cannot pin to a part number still goes the old way (catalogue)', /BP-1001|brake pad/i.test(sent(customer)) && !/order mein daal doon/.test(sent(customer)));

  // 5. A part number with no quantity that only the model placed: ask how many.
  reset37();
  discuss37([{ item: P37, partNo: P37 }]);
  live46.parse = () => ({ intent: 'other' });
  live46.understand = () => ({ intent: 'order', lines: [{ item: P37, qty: null, qtyMissing: true }] });
  await dm(customer, CUST, 'ye bhi chahiye wo wala');
  check('an order with no quantity is asked "how many", not "didn\'t get that"', !/didn't get that|Samajh nahi/i.test(sent(customer)) && /kitni|kitne|how many/i.test(sent(customer)) && !orders.findDraft(C37));

  // 6. Never silent: "??" the chat model chose to leave unanswered.
  reset37();
  live46.understand = () => ({ intent: 'chat' });
  live46.chat = () => ({ action: 'silent' });
  await dm(customer, CUST, '??');
  check('"??" is answered', said46().length === 1);
  reset37();
  await dm(customer, CUST, 'achha');
  check('...a plain "achha" still needs nothing', said46().length === 0);

  reset37();
  require('../src/core/clarify').ask(C37, { base: 'brake pad', qty: 1 }, { text: 'Kaunsi gaadi?', facet: 'vehicle' });
  await dm(customer, CUST, '1.');
  check('with "Kaunsi gaadi?" open, "1." asks it again - not "nothing pending"', said46().length === 1 && /Kaunsi gaadi\?/.test(lastOut(customer)) && !/pending nahi|Nothing pending/i.test(lastOut(customer)));
  reset37();

  customer.transport.outbox.length = 0;
  await dm(customer, config.escalationNumber, 'ye wala party ka discount check karo');
  check('a stray line from the helper is not answered with "send the part number"', !customer.transport.outbox.some((o) => o.to === 'sim-' + config.escalationNumber && /pending nahi|Nothing pending/i.test(o.text)));

  // One model call per message, shared by the bot and the shadow log.
  const sharedWas46 = config.sharedDir;
  config.sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoflow-shadow46-'));
  config.ai.shadow = true;
  reset37();
  live46.chat = handsOver46;
  live46.understand = () => ({ intent: 'chat' });
  live46.calls = 0;
  await dm(customer, CUST, 'MAKING CHEQUE');
  await shadow46._flush();
  check('the bot and the shadow log share one model call', live46.calls === 1);
  config.ai.shadow = false;
  try {
    fs.rmSync(config.sharedDir, { recursive: true, force: true });
  } catch {}
  config.sharedDir = sharedWas46;

  ai46._setModel(null);
  config.gemini.apiKey = keyWas46;
  reset37();
  resetG38();

  // 13 Sep, founder, before confirm goes to the model: tell it which confirm
  // step the chat is on (the same steps for everyone); "order status check
  // krke ans dena"; and an admin or salesman asking money things is answered,
  // not sent to the team.
  console.log('\n[47] confirm steps for the model, order status from the portal, own team not escalated');
  const shadow47 = require('../src/pipeline/shadow');
  const understand47 = require('../src/pipeline/understand');
  check('the model has an orderStatus intent', understand47.INTENTS.includes('orderStatus'));

  reset37();
  await dm(customer, CUST, P37 + ' 2');
  markAsked(C37);
  const snap47 = shadow47._snapshot({ chatId: C37, from: CUST, body: 'ok', isGroup: false });
  check('the model is told we showed the list and asked to confirm', snap47.open.some((o) => o.kind === 'confirmAsk' && /Confirm karun/.test(o.about)));
  reset37();
  store.load().soReview = store.load().soReview || {};
  store.load().soReview[C37] = { at: new Date().toISOString(), orderIds: ['633'], customerName: 'Kalra Motors', lines: [] };
  store.save();
  const snap47b = shadow47._snapshot({ chatId: C37, from: CUST, body: 'ok', isGroup: false });
  check('...and when a draft SO went out with "Sahi hai?"', snap47b.open.some((o) => o.kind === 'soReview' && /draft SO 633/.test(o.about) && /Sahi hai/.test(o.about)));
  check('...and the prompt carries both steps', /soReview/.test(understand47._prompt(snap47b)));

  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'order kahan hai');
  check('with a draft SO waiting, "order kahan hai" says it is waiting for their check', /633/.test(sent(customer)));
  reset37();

  // The real status, from the portal.
  portal.setMockCustomers([{ id: 1, name: 'Mock Customer', home_branch_dealer: 23 }]);
  portal._setMockOrderHistory([
    { order_id: 701, order_date: '2026-09-13T10:00:00', customer_name: 'Mock Customer', status: 'confirmed', do_status: 'confirmed', invoice_no: 'CT-DL-26-27/3301', dispatched_at: '2026-09-13T12:00:00', lines: [{ part_no: P37 }] },
    { order_id: 702, order_date: '2026-09-13T11:00:00', customer_name: 'Mock Customer', status: 'Unallocated', do_status: 'pending', lines: [{ part_no: 'BP-1001' }] },
  ]);
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'order kahan hai');
  const st47 = sent(customer);
  check('"order kahan hai" is answered from the portal', /701/.test(st47) && /dispatch/i.test(st47) && /702/.test(st47) && /allocate|confirm hona baaki|waiting to be confirmed|packing chal rahi/i.test(st47));

  const keyWas47 = config.gemini.apiKey;
  config.gemini.apiKey = 'test-key';
  const ai47 = require('../src/core/ai');
  const live47 = {
    understand: () => ({ intent: 'orderStatus' }),
    chat: (system) => (/NOT going to a person/.test(system) ? { action: 'reply', text: 'Theek hai sir.' } : { action: 'human' }),
  };
  ai47._setModel(async (system, user) => {
    if (/^You parse WhatsApp messages/.test(system)) return { intent: 'other' };
    if (/^You answer WhatsApp messages for CARTRENDS/.test(system)) return live47.chat(system, user);
    if (/^You are the counter person/.test(system)) return live47.understand(user);
    return {};
  });
  reset37();
  await dm(customer, CUST, 'So bn gya?');
  check('"So bn gya?" the model reads as a status question gets the real status, not a person', /701/.test(sent(customer)) && !team46());

  // Admins and the sales team are the team.
  live47.understand = () => ({ intent: 'chat' });
  const S47 = '919000000347';
  config.salesTeamNumbers.push(S47);
  customer.transport.outbox.length = 0;
  await dm(customer, S47, 'Please collect cheque tomorrow');
  check('salesman: money talk is answered, not handed to a person', !team46() && customer.transport.outbox.some((o) => o.to === 'sim-' + S47));
  const A47 = '919000000348';
  config.adminNumbers.push(A47);
  customer.transport.outbox.length = 0;
  await dm(customer, A47, 'Please collect cheque tomorrow');
  check('admin: money talk is answered, not handed to a person', !team46() && customer.transport.outbox.some((o) => o.to === 'sim-' + A47));
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'Please collect cheque tomorrow');
  check('...a customer DM still reaches a person', team46());

  ai47._setModel(null);
  config.gemini.apiKey = keyWas47;
  portal._setMockOrderHistory(null);
  reset37();

  // 13 Sep, 21:27, live, the founder: a photo of a 30-part list captioned
  // "analyze this order for kalra motors. I need all details." came back as
  // "📷 Your order from the photo" - a stock check and a cart on his own
  // account, and a confirm nudge after it. "analysis vala saara kaam achhe se
  // hona chahiye... admin and salesman. kuch bhi wrong ya escalate nhi".
  console.log('\n[48] a photo, PDF or sheet with "analyse for <customer>" from the desk');
  const ai48 = require('../src/core/ai');
  const S48 = '919000000349';
  const C48 = 'sim-' + S48;
  config.salesTeamNumbers.push(S48);
  portal.setMockCustomers([{ id: 265, name: 'Kalra Motors', home_branch_dealer: 23, address: 'Gurgaon, Haryana (IN)', group_name: '' }]);
  portal.setMockStock([
    { part_no: '16510M65L10', name: 'OIL FILTER | MARUTI SUZUKI ALTO', quantity: 500, price: 70, mrp: 105, vendor: 'BIJWASAN WAREHOUSE' },
    { part_no: '13780M76SA0', name: 'ELEMENT, AIR CLEANER', quantity: 10, price: 150, mrp: 300, vendor: 'BIJWASAN WAREHOUSE' },
    { part_no: '71751M69R005PK', name: 'CLIP', quantity: 2, price: 5, mrp: 12, vendor: 'BIJWASAN WAREHOUSE' },
  ]);
  const readWas48 = ai48.parseOrderImage;
  ai48.parseOrderImage = async () => [
    { item: '16510M65L10', qty: 203 },
    { item: '13780M76SA0', qty: 50 },
    { item: '71751M69R005PK', qty: 5 },
  ];
  const photo48 = async (caption, from = S48) => {
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({
      id: 'wamid.p48-' + Math.random(), from, chatId: 'sim-' + from, isGroup: false,
      body: caption, hasMedia: true, mediaType: 'image', mediaBase64: 'iVBORw0KGgo=', mediaMime: 'image/png',
    });
    return sent(customer);
  };
  try {
    sales33._resetDirectory();
    const an48 = await photo48('analyze this order for kalra motors. I need all details.');
    check('a photo captioned "analyze this order for kalra motors" is analysed for Kalra', /Kalra Motors - 3 parts/.test(an48));
    check('...every part, with its quantity from the photo', /16510M65L10 x203/.test(an48) && /13780M76SA0 x50/.test(an48) && /71751M69R005PK x5/.test(an48));
    check('...with the money in it', /MRP ₹/.test(an48) && /Total ₹/.test(an48));
    check('...and not a stock check, a cart, or a question to a person', !/Your order from the photo|Photo se aapka order/.test(an48) && !orders.findDraft(C48) && !team46());

    sales33._resetDirectory();
    const short48 = await photo48('analyze for kalra motors');
    check('"analyze for kalra motors" under a photo works the same', /Kalra Motors - 3 parts/.test(short48));

    sales33._resetDirectory();
    const who48 = await photo48('analysis');
    check('a photo captioned only "analysis" asks which customer', /kis customer|which customer/i.test(who48) && !team46() && !orders.findDraft(C48));
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({ id: 'wamid.p48b', from: S48, chatId: C48, isGroup: false, body: 'Analysis this for kalra motors', hasMedia: false, mediaType: 'chat' });
    check('...and "Analysis this for kalra motors" next analyses the parts from that photo', /Kalra Motors - 3 parts/.test(sent(customer)));

    // A customer's photo is still their order.
    const cust48 = await photo48('analysis', '919899555048');
    check('a customer photo with "analysis" is still read as their order', /Your order from the photo|Photo se aapka order/.test(cust48));
  } finally {
    ai48.parseOrderImage = readWas48;
  }

  // WhatsApp takes 4096 characters; a long analysis goes as several messages.
  const pieces48 = require('../src/wa/cloudTransport')._pieces;
  const long48 = Array.from({ length: 400 }, (_, i) => (i + 1) + '. 16510M65L10 x10 · Allocated 10 · shortfall 0').join('\n');
  const cut48 = pieces48(long48);
  check('a long message is cut into pieces WhatsApp accepts', cut48.length > 1 && cut48.every((p) => p.length <= 4096));
  check('...between lines, with nothing lost', cut48.join('\n') === long48);
  check('a short message is one piece', pieces48('hello').length === 1);
  reset37();

  // 13 Sep, founder, on what "inquiry-only" would have meant for admins:
  // "punch hona chahiye..hn bolne se..agr customer ka naam le kr bole tb bhi
  // aur agr na bole to jo no. hai admin ke naam se". An admin orders - for a
  // named customer, or else on his own number's account - and is never sent
  // to the helper.
  console.log('\n[49] admins order: for a named customer, or on their own account');
  const A49 = '919000000350';
  const C49 = 'sim-' + A49;
  config.adminNumbers.push(A49);
  const said49 = [];
  const ask49 = async (body) => {
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({ id: 'wamid.a49-' + Math.random(), from: A49, chatId: C49, isGroup: false, body, hasMedia: false, mediaType: 'chat' });
    const out = sent(customer);
    said49.push(out);
    return out;
  };
  await ask49('16510M65L10 2');
  check('admin: parts with no customer named go into a cart on their own account', qtyOf37('16510M65L10', C49) === 2);
  markAsked(C49);
  const punchWas49 = portal.confirm;
  let punched49 = false;
  portal.confirm = async () => {
    punched49 = true;
    return { soNumber: '9049' };
  };
  try {
    const haan49 = await ask49('haan');
    check('admin: "haan" on it goes to the punch', punched49 || /note kar liya|noted your order|testing|draft so/i.test(haan49));
  } finally {
    portal.confirm = punchWas49;
  }
  { const d = orders.findDraft(C49); if (d) orders.cancel(d); }

  // For a named customer.
  sales33._resetDirectory();
  portal.setMockCustomers([{ id: 265, name: 'Kalra Motors', home_branch_dealer: 23, address: 'Gurgaon, Haryana (IN)', group_name: '' }]);
  await ask49('Kalra Motors ka SO bana do');
  await ask49('haan'); // "Kalra Motors (Gurgaon, Haryana) - yahi wale?"
  await ask49('16510M65L10 2');
  const d49 = orders.findDraft(C49);
  check('admin: after picking Kalra Motors, parts go into Kalra\'s order', Boolean(d49 && d49.portalCustomer && /Kalra/i.test(d49.portalCustomer.name || '') && d49.lines.some((l) => String(l.partNo || l.item).toUpperCase() === '16510M65L10')));
  if (d49) orders.cancel(d49);
  require('../src/core/salesOrder').clear(C49);

  // A part the portal does not have: told, with the closest numbers - never a helper question.
  customer.transport.outbox.length = 0;
  portal.setMockStock([{ part_no: '71751M69R005PK', name: 'FOG LAMP COVER', quantity: 4, price: 30, mrp: 42, vendor: 'BIJWASAN WAREHOUSE' }]);
  // The mock portal has no catalogue search; the live one answered this search with that part.
  const searchWas49 = portal.searchByName;
  portal.searchByName = async (q) => (/71751M69R00/i.test(q) ? { total: 1, top: [{ partNo: '71751M69R005PK', name: 'FOG LAMP COVER' }] } : { total: 0, top: [] });
  const unk49 = await ask49('71751M69R00 5').finally(() => {
    portal.searchByName = searchWas49;
  });
  check('admin: an unknown part is not sent to the helper', !team46());
  check('admin: ...the reply says it is not on the portal and offers the closest part', /nahi mila|not on the portal/i.test(unk49) && /71751M69R005PK/.test(unk49));
  check('admin: ...with the closest part\'s stock for the quantity asked (5 asked, 4 there)', /71751M69R005PK \((only|sirf) 4 available\)/.test(unk49));
  { const d = orders.findDraft(C49); if (d) orders.cancel(d); }
  config.adminNumbers.splice(config.adminNumbers.indexOf(A49), 1);
  reset37();

  // 13 Sep, 21:49, live. A photo with "analyze this order for lagan motors":
  // the customer search failed (401 SESSION_INACTIVE) and the founder was told
  // "No customer called lagan motors found ... the 22 parts are kept"; his
  // "lagan motors" next got "part number bhej dijiye". And a 22-part photo
  // with no caption repeated its whole list 40 s later.
  console.log('\n[50] file analysis: a failed search, the name sent on its own, one ask per photo');
  const S50 = '919000000351';
  const C50 = 'sim-' + S50;
  config.salesTeamNumbers.push(S50);
  const ai50 = require('../src/core/ai');
  const readWas50 = ai50.parseOrderImage;
  portal.setMockStock([
    { part_no: '16510M65L10', name: 'OIL FILTER | MARUTI SUZUKI ALTO', quantity: 500, price: 70, mrp: 105, vendor: 'BIJWASAN WAREHOUSE' },
    { part_no: '13780M76SA0', name: 'ELEMENT, AIR CLEANER', quantity: 10, price: 150, mrp: 300, vendor: 'BIJWASAN WAREHOUSE' },
    { part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'Northend' },
  ]);
  ai50.parseOrderImage = async () => [{ item: '16510M65L10', qty: 10 }, { item: '13780M76SA0', qty: 2 }, { item: 'BP-1001', qty: 4 }];
  const photo50 = async (caption, from = S50) => {
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({ id: 'wamid.p50-' + Math.random(), from, chatId: 'sim-' + from, isGroup: false, body: caption, hasMedia: true, mediaType: 'image', mediaBase64: 'iVBORw0KGgo=', mediaMime: 'image/png' });
    return sent(customer);
  };
  const say50 = async (body) => {
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({ id: 'wamid.s50-' + Math.random(), from: S50, chatId: C50, isGroup: false, body, hasMedia: false, mediaType: 'chat' });
    return sent(customer);
  };
  const searchWas50 = portal.searchAccounts;
  try {
    sales33._resetDirectory();
    portal.searchAccounts = async () => {
      throw Object.assign(new Error('Dealer Portal GET /accounts/search -> HTTP 401 SESSION_INACTIVE'), { status: 401 });
    };
    const fail50 = await photo50('analyze this order for kalra motors');
    check('a failed customer search is not told as "no such customer"', !/naam ka customer nahi mila|No customer called/i.test(fail50) && /khul nahi|can't open/i.test(fail50));
    portal.searchAccounts = searchWas50;
    sales33._resetDirectory();
    const name50 = await say50('kalra motors');
    check('...and the name sent again on its own analyses the kept parts', /Kalra Motors - 3 parts/.test(name50));

    sales33._resetDirectory();
    const who50 = await photo50('analysis');
    check('"analysis" alone under a photo asks for the customer', /kis customer|which customer/i.test(who50));
    const name50b = await say50('Kalra Motors');
    check('...and a bare "Kalra Motors" next is that customer', /Kalra Motors - 3 parts/.test(name50b));
  } finally {
    portal.searchAccounts = searchWas50;
  }

  // A part on the list the portal does not have: the analysis names the closest.
  sales33._resetDirectory();
  ai50.parseOrderImage = async () => [{ item: '71751M69R00', qty: 5 }, { item: '16510M65L10', qty: 2 }];
  const searchNameWas50 = portal.searchByName;
  portal.searchByName = async (q) => (/71751M69R00/i.test(q) ? { total: 1, top: [{ partNo: '71751M69R005PK', name: 'FOG LAMP COVER' }] } : { total: 0, top: [] });
  try {
    const near50 = await photo50('analyze for kalra motors');
    check('an analysis names the closest catalogue part for one it does not have', /71751M69R00 x5 - (not in the catalogue; closest|catalogue mein nahi mila; milta-julta): 71751M69R005PK/.test(near50) && !team46());
  } finally {
    portal.searchByName = searchNameWas50;
    ai50.parseOrderImage = async () => [{ item: '16510M65L10', qty: 10 }, { item: '13780M76SA0', qty: 2 }, { item: 'BP-1001', qty: 4 }];
  }

  // One ask per photo: the list with "Confirm sir?" is the ask.
  const PC50 = '919899555050';
  const pc50 = await photo50('', PC50);
  const draft50 = orders.findDraft('sim-' + PC50);
  check('a customer photo of 3+ parts shows the list and asks once', /Confirm/i.test(pc50) && Boolean(draft50 && draft50.confirmAskedAt));
  if (draft50) orders.cancel(draft50);
  ai50.parseOrderImage = readWas50;
  reset37();

  // 13 Sep, founder, a coil box: printed "33400 M", "68P10" written after it by
  // hand. Vision read "33400M" twice and it went to a person. "ye handwritten
  // photo kyon nhi pd rha..AI lagaya hi isliye hai".
  console.log('\n[51] a label finished by hand: "33400 M" + "68P10"');
  const ai51 = require('../src/core/ai');
  const keyWas51 = config.gemini.apiKey;
  config.gemini.apiKey = 'test-key';
  const calls51 = [];
  ai51._setModel(async (system, user) => {
    if (!Array.isArray(user)) return { intent: 'other' };
    const text = (user.find((u) => u.type === 'text') || {}).text || '';
    calls51.push({ system, text });
    return /incomplete/.test(text) ? { doc: 'part', lines: [{ item: '33400M68P10' }] } : { doc: 'part', lines: [{ item: '33400M COIL ASSY IGNITION' }] };
  });
  try {
    const got51 = await ai51.parseOrderImage('iVBORw0KGgo=', 'image/jpeg');
    const sys51 = (calls51[0] || {}).system || '';
    check('the photo prompt says handwriting finishes a printed number', /HANDWRITING COUNTS/.test(sys51) && /33400M68P10/.test(sys51) && /1364/.test(sys51));
    check('a photo that gives only "33400M" is looked at once more', calls51.filter((c) => /incomplete/.test(c.text)).length === 1);
    check('...and the whole number is used', (got51 || []).some((l) => /33400M68P10/.test(String(l.item || l.partNo || ''))));

    calls51.length = 0;
    ai51._setModel(async (system, user) => (Array.isArray(user) ? (calls51.push(1), { doc: 'order', lines: [{ item: '16510M65L10', qty: 5 }] }) : { intent: 'other' }));
    await ai51.parseOrderImage('iVBORw0KGgo=', 'image/jpeg');
    check('a whole number is not looked at twice', calls51.length === 1);
  } finally {
    ai51._setModel(null);
    config.gemini.apiKey = keyWas51;
  }

  // 13 Sep, 22:26-22:30, live, the founder testing as admin:
  //   * "pending of Libra Motors\npending of Bhagwati Motors" got Kalra
  //     Motors' order list (the customer discussed earlier)
  //   * "bhagwati motors discount" -> "send me a part number"; then a bare
  //     "83401M82P11" got nothing at all
  //   * "No discount set for Bhagwati Motors on 83401M82P11." and no price
  console.log('\n[52] several questions in one message, the part asked for, no discount still priced');
  const S52 = '919000000352';
  const C52 = 'sim-' + S52;
  config.salesTeamNumbers.push(S52);
  portal.setMockCustomers([
    { id: 265, name: 'Kalra Motors', home_branch_dealer: 23, address: 'Gurgaon, Haryana (IN)', group_name: '', balance: 5000 },
    { id: 301, name: 'Libra Motors', home_branch_dealer: 23, address: 'Delhi (IN)', group_name: '', balance: 75243 },
    { id: 302, name: 'Bhagwati Motors', home_branch_dealer: 23, address: 'Delhi (IN)', group_name: '', balance: 0 },
  ]);
  portal.setMockStock([{ part_no: '83401M82P11', name: 'REGULATOR ASSY, FRONT WINDOW RH', quantity: 0, price: 400, mrp: 585, vendor: 'BIJWASAN WAREHOUSE' }]);
  const say52 = async (body, from = S52) => {
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({ id: 'wamid.s52-' + Math.random(), from, chatId: 'sim-' + from, isGroup: false, body, hasMedia: false, mediaType: 'chat' });
    return sent(customer);
  };
  sales33._resetDirectory();
  await say52('Kalra Motors ka order kab aayega'); // Kalra is now being discussed
  const two52 = await say52('pending of Libra Motors\npending of Bhagwati Motors');
  check('two "pending of X" lines are both answered, each for its customer', /Libra Motors/.test(two52) && /Bhagwati Motors/.test(two52) && !/Kalra Motors/.test(two52));

  sales33._resetDirectory();
  portal._setMockOrderHistory([]);
  const ask52 = await say52('bhagwati motors discount');
  check('"bhagwati motors discount" with no part asks for one', /part number/i.test(ask52));
  const disc52 = await say52('83401M82P11');
  check('...and the bare part number next is answered for Bhagwati', /Bhagwati Motors/.test(disc52) && /83401M82P11/.test(disc52));
  check('...and no discount still says the price', /MRP ₹585/.test(disc52));
  portal._setMockOrderHistory(null);

  // An admin who is also the voice helper still gets answers.
  const voiceWas52 = config.voiceEscalationNumber;
  const A52 = '919000000353';
  config.adminNumbers.push(A52);
  config.voiceEscalationNumber = A52;
  try {
    const bare52 = await say52('83401M82P11', A52);
    check('an admin who is also a helper is answered, not left in silence', customer.transport.outbox.some((o) => o.to === 'sim-' + A52));
  } finally {
    config.voiceEscalationNumber = voiceWas52;
    config.adminNumbers.splice(config.adminNumbers.indexOf(A52), 1);
    { const d = orders.findDraft('sim-' + A52); if (d) orders.cancel(d); }
  }

  // A photo read as "83401M82P11 REGULATOR ASSY, FRONT WINDOW RH" is analysed as the part number.
  const ai52 = require('../src/core/ai');
  const readWas52 = ai52.parseOrderImage;
  ai52.parseOrderImage = async () => [{ item: '83401M82P11 REGULATOR ASSY, FRONT WINDOW RH' }];
  try {
    sales33._resetDirectory();
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({ id: 'wamid.p52', from: S52, chatId: C52, isGroup: false, body: 'analyze for libra motors', hasMedia: true, mediaType: 'image', mediaBase64: 'iVBORw0KGgo=', mediaMime: 'image/png' });
    check('the analysis of a photo shows the part number once, not the whole label in brackets', /Libra Motors - 1 parts/.test(sent(customer)) && !/\(83401M82P11 REGULATOR/.test(sent(customer)));
  } finally {
    ai52.parseOrderImage = readWas52;
  }
  reset37();

  // 13 Sep, 22:42, live: "cancel orde" and "cancel order" from the founder,
  // with ORD-1040 already cancelled and Kalra Motors picked for an order -
  // silence, twice.
  console.log('\n[53] cancel, remove and yes with nothing open are still answered');
  const A53 = '919000000354';
  const C53 = 'sim-' + A53;
  config.adminNumbers.push(A53);
  const say53 = async (body) => {
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({ id: 'wamid.s53-' + Math.random(), from: A53, chatId: C53, isGroup: false, body, hasMedia: false, mediaType: 'chat' });
    return customer.transport.outbox.filter((o) => o.to === C53).map((o) => o.text).join('\n');
  };
  sales33._resetDirectory();
  portal.setMockCustomers([{ id: 265, name: 'Kalra Motors', home_branch_dealer: 23, address: 'Gurgaon, Haryana (IN)', group_name: '' }]);
  await say53('Kalra Motors ka SO bana do');
  await say53('haan');
  check('(Kalra Motors is picked)', Boolean(require('../src/core/salesOrder').activeCustomer(C53)));
  const close53 = await say53('cancel order');
  check('"cancel order" with a customer picked and no parts closes that order, and says so', /Kalra Motors/.test(close53) && !require('../src/core/salesOrder').activeCustomer(C53));
  const none53 = await say53('cancel order');
  check('"cancel order" with nothing open says there is nothing to cancel', /no open order|koi open order nahi/i.test(none53));
  const rem53 = await say53('remove 16510M65L10');
  check('"remove X" with nothing open is answered', rem53.length > 0);
  const yes53 = await say53('yes');
  check('a bare "yes" with nothing open is answered', yes53.length > 0);

  // 13 Sep, 22:51, live: "ORD-1036 aur ORD-1037 bhi cancel kar do" from the
  // founder - carts on other chats - got "Abhi koi open order nahi hai".
  console.log('\n[54] cancelling orders by their number');
  const other54a = orders.getOrCreateDraft('sim-919000000355', '919000000355');
  orders.addLines(other54a, [{ item: 'BP-1001', partNo: 'BP-1001', qty: 2, source: 'portal', available: 2 }]);
  const other54b = orders.getOrCreateDraft('sim-919000000356', '919000000356');
  orders.addLines(other54b, [{ item: 'BP-1001', partNo: 'BP-1001', qty: 1, source: 'portal', available: 1 }]);
  store.save();
  const byNo54 = await say53(`${other54a.id} aur ${other54b.id} bhi cancel kar do`);
  check('an admin cancels open carts on other chats by their numbers', other54a.status === 'cancelled' && other54b.status === 'cancelled');
  check('...and is told, for each', new RegExp(other54a.id).test(byNo54) && new RegExp(other54b.id).test(byNo54) && /cancel kar diya|cancelled/i.test(byNo54));
  const again54 = await say53(`${other54a.id} cancel`);
  check('an order already cancelled is said to be so', /pehle se cancelled|already cancelled/i.test(again54));
  check('an order number that does not exist is said to be not found', /nahi mila|not found/i.test(await say53('ORD-99999 cancel kar do')));
  config.adminNumbers.splice(config.adminNumbers.indexOf(A53), 1);

  // Not an admin: only their own chat's cart.
  const other54c = orders.getOrCreateDraft('sim-919000000357', '919000000357');
  orders.addLines(other54c, [{ item: 'BP-1001', partNo: 'BP-1001', qty: 1, source: 'portal', available: 1 }]);
  store.save();
  customer.transport.outbox.length = 0;
  await customer.transport.injectIncoming({ id: 'wamid.s54c', from: CUST, chatId: C37, isGroup: false, body: `${other54c.id} cancel kar do`, hasMedia: false, mediaType: 'chat' });
  check('a customer cannot cancel a cart on someone else\'s chat', other54c.status === 'draft' && /is chat ka order nahi|not an order on this chat/i.test(sent(customer)));
  orders.cancel(other54c);
  reset37();

  // 14 Sep, 14:05, live, punching ON: "yes only 6" on a six-line list punched
  // all six as SO 686; and "detail of order 686" got Bhagwati Motors' analysis.
  console.log('\n[55] "yes only 6", and an order looked up by its number');
  portal.setMockStock([
    { part_no: '22400M74L00', name: 'Clutch Plate Swift', quantity: 12, price: 1850, mrp: 2400, vendor: 'Northend' },
    { part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'Northend' },
  ]);
  reset37();
  await dm(customer, CUST, P37 + ' 2\nBP-1001 3');
  markAsked(C37);
  const punchWas55 = portal.confirm;
  let punched55 = 0;
  portal.confirm = async () => {
    punched55++;
    return { soNumber: '9055' };
  };
  try {
    customer.transport.outbox.length = 0;
    await dm(customer, CUST, 'yes only 2');
    const d55 = orders.findDraft(C37);
    check('"yes only 2" punches nothing', punched55 === 0);
    check('...keeps only line 2 in the order', Boolean(d55) && d55.lines.length === 1 && String(d55.lines[0].partNo || d55.lines[0].item).toUpperCase() === 'BP-1001');
    check('...and shows it and asks again', /BP-1001/.test(lastOut(customer)) && /punch kar dun|place this order/i.test(lastOut(customer)) && !new RegExp(P37).test(lastOut(customer)));
    await dm(customer, CUST, 'haan');
    check('...the next yes places just that line', punched55 === 1);
  } finally {
    portal.confirm = punchWas55;
  }
  reset37();

  const S55 = '919000000358';
  config.salesTeamNumbers.push(S55);
  sales33._resetDirectory();
  const say55 = async (body) => {
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({ id: 'wamid.s55-' + Math.random(), from: S55, chatId: 'sim-' + S55, isGroup: false, body, hasMedia: false, mediaType: 'chat' });
    return sent(customer);
  };
  await say55('bhagwati motors discount'); // someone else is being discussed
  const det55 = await say55('detail of order 512');
  check('"detail of order 512" answers with that portal order, not an analysis', /Order 512/.test(det55) && /BP-1001 x1/.test(det55) && !/parts:/.test(det55));
  const orderWas55 = portal.order;
  portal.order = async () => {
    throw Object.assign(new Error('Dealer Portal GET /orders/686 -> HTTP 404 {"detail":"Order not found"}'), { status: 404 });
  };
  try {
    const gone55 = await say55('detail of order 686');
    check('an order the portal no longer has is said to be cancelled or a wrong number', /nahi mila|not on the portal/i.test(gone55) && /686/.test(gone55));
  } finally {
    portal.order = orderWas55;
  }
  check('"486 ka bill" is still the bill, not the order detail', require('../src/core/customerLookup').parseOrderDetail('486 ka bill') === null);
  check('"Kalra ka order kab aayega" is still a status question', require('../src/core/customerLookup').parseOrderDetail('Kalra ka order kab aayega') === null);
  reset37();

  // 14 Sep, 14:09-14:23, live, punching ON: the list was asked; "only 10" (no
  // yes) was looked up as a part; "what happen" got a chat promise; then "ok"
  // - answering those - punched all ten lines as SO 687.
  console.log('\n[56] "only N" on its own, "what happen", and a yes after the ask was overtaken');
  const punchWas56 = portal.confirm;
  let punched56 = 0;
  portal.confirm = async () => {
    punched56++;
    return { soNumber: '9056' };
  };
  try {
    reset37();
    await dm(customer, CUST, P37 + ' 2\nBP-1001 3');
    markAsked(C37);
    customer.transport.outbox.length = 0;
    await dm(customer, CUST, 'only 2');
    const d56 = orders.findDraft(C37);
    check('"only 2" on its own keeps line 2 and asks again', Boolean(d56) && d56.lines.length === 1 && /BP-1001/.test(lastOut(customer)) && /punch kar dun|place this order/i.test(lastOut(customer)));
    check('...and is never looked up as a part called "only"', !team46() && !/checking this part/i.test(sent(customer)) && punched56 === 0);

    customer.transport.outbox.length = 0;
    await dm(customer, CUST, 'what happen');
    check('"what happen" says where things stand, from the order', /BP-1001/.test(sent(customer)) && !/process ho raha/i.test(sent(customer)) && punched56 === 0);

    // The ask, then something else from the bot, then "ok".
    reset37();
    await dm(customer, CUST, P37 + ' 2\nBP-1001 3');
    markAsked(C37);
    await new Promise((r) => setTimeout(r, 5200));
    await dm(customer, CUST, 'BP-1001 hai kya?'); // the bot answers something else
    customer.transport.outbox.length = 0;
    await dm(customer, CUST, 'ok');
    check('an "ok" after the bot said other things since the ask punches nothing', punched56 === 0);
    check('...it shows the list and asks again', new RegExp(P37).test(lastOut(customer)) && /punch kar dun|place this order/i.test(lastOut(customer)));
    await dm(customer, CUST, 'haan');
    check('...and the yes to THAT ask places it', punched56 === 1);
  } finally {
    portal.confirm = punchWas56;
  }
  reset37();

  // 14 Sep, 14:28, live: "71771M76T10\n71721M74T00" (no quantity) got "Stock
  // check: ... confirming the exact part, will get back to you" - a promise
  // nobody keeps - while the same parts from a photo had the closest numbers.
  console.log('\n[57] a stock question about parts the portal does not have: closest parts, with stock');
  portal.setMockStock([{ part_no: '71771M76T10ZSC', name: 'GARNISH', quantity: 7, price: 100, mrp: 150, vendor: 'BIJWASAN WAREHOUSE' }]);
  const searchWas57 = portal.searchByName;
  portal.searchByName = async (q) =>
    /71771M76T10/i.test(q) ? { total: 1, top: [{ partNo: '71771M76T10ZSC', name: 'GARNISH' }] } : { total: 0, top: [] };
  try {
    const inq57 = await customer.answerInquiry(['71771M76T10', '71721M74T00'], { chatId: 'sim-919000000359', from: '919000000359' });
    check('no "will get back to you" for a part nobody is asked about', !/get back to you|confirm karke batata/i.test(inq57));
    check('the unknown part names the closest one, with its stock', /71771M76T10 - (not on the portal; closest|portal pe nahi mila; milta-julta): 71771M76T10ZSC \((available|only \d+ available|sirf \d+ available)\)/.test(inq57));
    check('an unknown part with nothing close goes to the team', /71721M74T00 - (checking with the team|team se check karke batata hoon)/.test(inq57));
  } finally {
    portal.searchByName = searchWas57;
  }
  reset37();

  // 14 Sep, 14:37, live: "ORD-1043" and "details of ORD-1043" (cancelled at
  // 14:34) were both answered with the draft SO waiting on the chat.
  console.log('\n[58] a bot order looked up by its ORD number');
  portal.setMockStock([{ part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'Northend' }]);
  reset37();
  await dm(customer, CUST, 'BP-1001 3');
  const ord58 = orders.findDraft(C37);
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, ord58.id);
  check('"ORD-NNNN" on its own shows that order, open, with its lines', new RegExp(ord58.id).test(lastOut(customer)) && /khula|open/i.test(lastOut(customer)) && /BP-1001/.test(lastOut(customer)));
  orders.cancel(ord58);
  store.load().soReview = store.load().soReview || {};
  store.load().soReview[C37] = { at: new Date().toISOString(), orderIds: ['687'], lines: [] };
  store.save();
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'details of ' + ord58.id);
  check('"details of ORD-NNNN" says it was cancelled - not the draft SO waiting on the chat', /cancelled/i.test(lastOut(customer)) && !/Draft SO 687/.test(lastOut(customer)));
  customer.transport.outbox.length = 0;
  await dm(customer, CUST, 'ORD-99998');
  check('an ORD number that does not exist is said to be not found', /nahi mila|not found/i.test(lastOut(customer)));
  reset37();

  // 14 Sep, live, SO 687: ten lines punched, the portal kept 4 pieces of one
  // part. Nine on-order lines went as {"allocations":[]} with no part number,
  // include_unallocated was never sent, and the customer was told all of them
  // were "reserved, coming on order".
  console.log('\n[59] on-order lines are sent whole, and only what the portal took is called ordered');
  const body59 = portal._confirmBody({
    id: 'ORD-T59',
    portalCustomer: { buyerId: 265, branchId: 23 },
    lines: [
      { item: '71821M55T00', partNo: '71821M55T00', qty: 10, source: 'unavailable', _raw: { allocations: [] } },
      { item: '71732M55T00', partNo: '71732M55T00', qty: 10, source: 'portal', _raw: { part_no: '71732M55T00', requested_qty: 10, status: 'Partially Available', shortfall: 6, allocations: [{ dealer_id: 23, qty: 4, tat_days: 1 }] } },
    ],
  });
  check('the punch never asks the portal for an unallocated order', !('include_unallocated' in body59) && !('allow_empty_dealers' in body59));
  check('every line carries its part number and the quantity being punched', body59.lines.every((l) => l.part_no && l.requested_qty) && body59.lines[0].part_no === '71821M55T00' && body59.lines[0].requested_qty === 10);
  check('...and the allocations the analysis gave, as dealers', Array.isArray(body59.lines[1].dealers) && body59.lines[1].dealers[0].qty === 4);

  const read59 = portal._readConfirmResponse({
    primary_order: { order_id: 687, lines: [{ part_no: '71732M55T00', quantity: 4 }] },
    unallocated_order: { order_id: 688, lines: [{ part_no: '71821M55T00', quantity: 10 }, { part_no: '71732M55T00', quantity: 6 }] },
  });
  check('the confirm response says what each order took', String(read59.unallocatedOrderId) === '688' && read59.portalLines.length === 3 && read59.portalLines.filter((l) => l.onOrder).length === 2);

  // The reply: a part the portal did not take is said to be NOT ordered.
  portal.setMockStock([
    { part_no: '22400M74L00', name: 'Clutch Plate Swift', quantity: 12, price: 1850, mrp: 2400, vendor: 'Northend' },
    { part_no: 'BP-1001', name: 'Brake Pad', quantity: 0, price: 450, mrp: 600, vendor: 'Northend' },
  ]);
  reset37();
  await dm(customer, CUST, P37 + ' 2\nBP-1001 3');
  markAsked(C37);
  const punchWas59 = portal.confirm;
  let sent59 = null;
  let took59 = null;
  portal.confirm = async (o) => {
    sent59 = o.lines.map((l) => String(l.partNo || l.item).toUpperCase() + ' x' + l.qty);
    return { soNumber: '9059', portalLines: took59 };
  };
  try {
    // A part with no stock stays out of the SO.
    took59 = [{ partNo: P37, qty: 2, onOrder: false }];
    customer.transport.outbox.length = 0;
    await dm(customer, CUST, 'haan');
    const punched59 = sent(customer);
    check('only the part in stock is sent to the portal', Array.isArray(sent59) && sent59.length === 1 && sent59[0] === P37 + ' x2');
    check('...and the message says nothing about what stayed out, reserved or on order', !/reserve hai|Reserved for you|coming on order|stock mein nahi|not in stock|jitna stock/i.test(punched59));

    // Some in stock: punched for what is there.
    portal.setMockStock([{ part_no: 'BP-1001', name: 'Brake Pad', quantity: 1, price: 450, mrp: 600, vendor: 'Northend' }]);
    reset37();
    await dm(customer, CUST, 'BP-1001 3');
    markAsked(C37);
    took59 = [{ partNo: 'BP-1001', qty: 1, onOrder: false }];
    sent59 = null;
    customer.transport.outbox.length = 0;
    await dm(customer, CUST, 'haan');
    check('a part with 1 of 3 in stock is punched for 1', Array.isArray(sent59) && sent59[0] === 'BP-1001 x1');
    check('...and the message does not spell out "3 mein se 1"', !/3 mein se 1|1 of 3|jitna stock/i.test(sent(customer)));

    // The portal took less than was sent: said plainly.
    reset37();
    await dm(customer, CUST, 'BP-1001 1');
    markAsked(C37);
    took59 = [];
    customer.transport.outbox.length = 0;
    await dm(customer, CUST, 'haan');
    check('a part the portal did not take is told as NOT ordered', /BP-1001 - (order NAHI hua|NOT ordered)/.test(sent(customer)));

    // Nothing in stock: no SO.
    portal.setMockStock([{ part_no: 'BP-1001', name: 'Brake Pad', quantity: 0, price: 450, mrp: 600, vendor: 'Northend' }]);
    reset37();
    await dm(customer, CUST, 'BP-1001 2');
    markAsked(C37);
    sent59 = null;
    customer.transport.outbox.length = 0;
    await dm(customer, CUST, 'haan');
    check('with nothing in stock no SO is punched, and the customer is told', sent59 === null && /SO nahi banaya|no SO was made/i.test(sent(customer)));
  } finally {
    portal.confirm = punchWas59;
  }
  reset37();

  // 14 Sep, 15:03-15:05, live, the founder as admin ordering for Kalra Motors:
  //   "71732M55T00 x4" (no stock), "71732M55U00" (a stock question), then "2"
  //   changed T00 to x2 instead of U00; "1 kr do" got "Ye part check kar raha
  //   hoon"; and "so bna do" said "1 item poora stock mein nahi".
  console.log('\n[60] a quantity for the part just asked about, "1 kr do", and a plain pre-check');
  const A60 = '919000000360';
  const C60 = 'sim-' + A60;
  config.adminNumbers.push(A60);
  const say60 = async (body) => {
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({ id: 'wamid.s60-' + Math.random(), from: A60, chatId: C60, isGroup: false, body, hasMedia: false, mediaType: 'chat' });
    return customer.transport.outbox.filter((o) => o.to === C60).map((o) => o.text).join('\n---\n');
  };
  const qty60 = (p) => {
    const d = orders.findDraft(C60);
    const l = d && d.lines.find((x) => String(x.partNo || x.item).toUpperCase() === p);
    return l ? l.qty : 0;
  };
  portal.setMockCustomers([{ id: 265, name: 'Kalra Motors', home_branch_dealer: 23, address: 'Gurgaon, Haryana (IN)', group_name: '' }]);
  portal.setMockStock([
    { part_no: '71732M55T00', name: 'HOLDER BUMPER LH', quantity: 0, price: 40, mrp: 59, vendor: 'BIJWASAN WAREHOUSE' },
    { part_no: '71732M55U00', name: 'HOLDER BUMPER', quantity: 5, price: 40, mrp: 60, vendor: 'BIJWASAN WAREHOUSE' },
  ]);
  sales33._resetDirectory();
  await say60('kalra motors ka so bna do\n71732M55T00 x4');
  await say60('yes');
  check('(Kalra picked, 71732M55T00 x4 in the order)', qty60('71732M55T00') === 4);
  // Live, this was answered as a stock question ("Stock check: ... hai"), which asks no quantity.
  await say60('71732M55U00 hai kya?');
  const two60 = await say60('2');
  check('"2" after asking about 71732M55U00 is for 71732M55U00, not the part before it', qty60('71732M55T00') === 4 && qty60('71732M55U00') === 2);
  const one60 = await say60('1 kr do');
  check('"1 kr do" is never "Ye part check kar raha hoon"', !/check kar raha hoon|checking this part/i.test(one60));
  check('...it makes the part just discussed 1', qty60('71732M55U00') === 1);
  const pre60 = await say60('so bna do');
  check('the pre-check says nothing like "1 item poora stock mein nahi"', !/poora stock mein nahi|not fully in stock/i.test(pre60));
  check('...and lists only what will be punched (the part with no stock is not in it)', /71732M55U00/.test(pre60) && !/71732M55T00/.test(pre60));
  { const d = orders.findDraft(C60); if (d) orders.cancel(d); }
  require('../src/core/salesOrder').clear(C60);
  config.adminNumbers.splice(config.adminNumbers.indexOf(A60), 1);
  reset37();

  // 14 Sep, founder: "ye bhi kr do" - the desk asks on WhatsApp what it would
  // otherwise open the portal for: where an order is, its challan, bill made or
  // not, the shortage list, one part's history, goods coming in.
  console.log('\n[61] desk lookups: track, challan, bill made, shortage, part status, incoming');
  const lookup61 = require('../src/core/customerLookup');
  portal._setMockLookups({
    track: { '639': { input_order_id: 639, delivery_mode: 'Rider', transporter: 'Rahul Thakur', orders: [{ order_id: 639, status: 'confirmed', tracker_status: 'dispatched', payment_status: 'Pending', customer_name: 'Kalra Motors', line_count: 2, total_qty: 5, total_amount: 5406.6 }], lines: [] } },
    dispatches: [{ order_id: 639, transporter: 'Rahul Thakur', status: 'confirmed', tracker_status: 'dispatched', dispatched_at: '2026-09-14T07:09:51', updated_at: '2026-09-14T15:14:11', invoice_no: 'CT-DL-26-27/3225', pod_id: null, pod_outcome_type: null }],
    invoiceStatus: {
      '639': { success: true, order_id: 639, invoice_status: 'confirmed', invoiced: true, invoice_no: 'CT-DL-26-27/3225', odoo_invoice_state: 'posted' },
      '640': { success: true, order_id: 640, invoice_status: 'pending', invoiced: false, invoice_no: null },
    },
    challans: { '639': true },
    shortages: [
      { customer_name: 'Kalra Motors', part_no: '71821M55T00', requested_qty: 10, available_qty: 0, shortfall: 10, created_at: '2026-09-14T09:00:00' },
      { customer_name: 'Libra Motors', part_no: 'BP-1001', requested_qty: 4, available_qty: 1, shortfall: 3, created_at: '2026-09-13T09:00:00' },
      { customer_name: 'Kalra Motors', part_no: '95850M68P00', requested_qty: 1, available_qty: 1, shortfall: 0, created_at: '2026-09-14T10:00:00' },
    ],
    partStatus: { '16510M65L10': { part_no: '16510M65L10', purchase_orders: [{ po_date: '2026-09-01T01:00:00', po_qty: 100 }], sales_orders: [{ so_date: '2026-09-02T01:00:00', so_qty: 60 }], stock: { in_qty: 0, out_qty: 0, bal_qty: 908 } } },
    incoming: [{ po_id: 'PO-GRP-2026-376', po_no: 'PO-GRP-2026-376', supplier: 'M/S Kashliwal Auto Pvt. ', eta: null, item_count: 891, status: 'in-transit' }],
  });
  const S61 = '919000000361';
  config.salesTeamNumbers.push(S61);
  const docs61 = [];
  const sendDocWas61 = customer.transport.sendDocument;
  customer.transport.sendDocument = async (chatId, buffer, filename) => {
    docs61.push({ chatId, filename, size: buffer.length });
    return 'sim-doc';
  };
  const say61 = async (body) => {
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({ id: 'wamid.s61-' + Math.random(), from: S61, chatId: 'sim-' + S61, isGroup: false, body, hasMedia: false, mediaType: 'chat' });
    return sent(customer);
  };
  try {
    sales33._resetDirectory();
    const tr61 = await say61('639 kahan hai');
    check('"639 kahan hai" tells where the order is: dispatched, by whom, the bill, POD', /dispatch/i.test(tr61) && /Rahul Thakur/.test(tr61) && /CT-DL-26-27\/3225/.test(tr61) && /POD/.test(tr61));
    check('"track 639" is the same question', /Rahul Thakur/.test(await say61('track 639')));
    await say61('639 ka challan');
    check('"639 ka challan" sends the challan PDF', docs61.some((d) => /Challan 639\.pdf/.test(d.filename)));
    check('an order with no challan is said so', /challan abhi nahi|No delivery challan/i.test(await say61('640 ka challan')));
    const bill61 = await say61('639 ka bill bana?');
    check('"639 ka bill bana?" answers billed or not, with the bill number', /bill ban gaya|is billed/i.test(bill61) && /CT-DL-26-27\/3225/.test(bill61));
    check('...and "640 ka bill bana?" says not yet', /abhi nahi bana|not billed yet/i.test(await say61('640 ka bill bana?')));
    const all61 = await say61('shortage list');
    check('"shortage list" lists the latest shortages', /71821M55T00/.test(all61) && /BP-1001/.test(all61));
    const kalra61 = await say61('Kalra ki shortage');
    check('"Kalra ki shortage" lists only Kalra\'s', /71821M55T00/.test(kalra61) && !/BP-1001/.test(kalra61));
    check('...and not a line that was filled in full (shortfall 0)', !/95850M68P00/.test(kalra61) && !/95850M68P00/.test(all61));
    const ps61 = await say61('16510M65L10 ka status');
    check('"16510M65L10 ka status" gives stock, purchases and sales', /908/.test(ps61) && /PO/.test(ps61) && /SO/.test(ps61));
    const inc61 = await say61('aane wala maal');
    check('"aane wala maal" lists incoming shipments', /PO-GRP-2026-376/.test(inc61) && /891/.test(inc61));
    check('"486 ka bill" is still the bill PDF, not a lookup', lookup61.parseDesk('486 ka bill') === null);
    check('"Kalra ka order kab aayega" is still the customer status question', lookup61.parseDesk('Kalra ka order kab aayega') === null);

    // The founder's "nahi chalega" phrasings (14 Sep) now match without the model.
    const kinds61 = [
      ['639 wala order kidhar gaya', 'track'],
      ['639 ki delivery slip', 'challan'],
      ['bill hua kya 639', 'billStatus'],
      ['kya kya kam pada', 'shortage'],
      ['16510M65L10 kitna bika', 'partStatus'],
      ['kya stock aa raha hai', 'incoming'],
    ];
    for (const [msg, kind] of kinds61) check(`"${msg}" is read as ${kind}`, (lookup61.parseDesk(msg) || {}).kind === kind);

    // Anything else that sounds like a desk question goes to the model - and a
    // number the model names must really be in the message.
    const keyWas61 = config.gemini.apiKey;
    config.gemini.apiKey = 'test-key';
    const ai61 = require('../src/core/ai');
    let answer61 = null;
    ai61._setModel(async (system) => (/^You sort one WhatsApp message from the Cartrends sales desk/.test(system) ? answer61 : { intent: 'other' }));
    try {
      answer61 = { kind: 'track', orderId: '639' };
      const byModel61 = await say61('order number 639 ka delivery ka kya scene hai');
      check('a desk question no pattern knows is sorted by the model and answered', /Rahul Thakur/.test(byModel61));
      answer61 = { kind: 'track', orderId: '999' };
      check('...but an order number the model made up is never looked up', (await lookup61.classifyDesk('kal wala order kidhar hai bhai')) === null);
      answer61 = { kind: 'track', orderId: '639' };
      check('...and a message with no desk word never reaches the model', (await lookup61.classifyDesk('16510M65L10 50 pcs')) === null);
    } finally {
      ai61._setModel(null);
      config.gemini.apiKey = keyWas61;
    }
  } finally {
    customer.transport.sendDocument = sendDocWas61;
    portal._setMockLookups({});
  }
  reset37();

  // 14 Sep, founder, a salesman's list as it was typed in a customer group:
  // "26300_02752 40 pcs" and "16510m68k10.48 pcs". "order aise bhi bhej skte
  // hai... 1:1 mai thik kr do" - and the same in a group.
  console.log('\n[62] "26300_02752 40 pcs" and "16510m68k10.48 pcs", in a DM and in a group');
  const ai62 = require('../src/core/ai');
  check('an underscore between two digit groups joins them', ai62.normalizeOrderText('26300_02752 40 pcs') === '2630002752 40 pcs');
  check('an underscore in a part with letters reads as its hyphen', ai62.normalizeOrderText('43430_0K021 2') === '43430-0K021 2');
  check('a full stop between a part and its quantity reads as a space', ai62.normalizeOrderText('16510m68k10.48 pcs') === '16510m68k10 48 pcs');
  check('amounts and bill numbers are left alone', ai62.normalizeOrderText('₹52.8 and 1100.10 and Bill no 2565') === '₹52.8 and 1100.10 and Bill no 2565');
  portal.setMockStock([
    { part_no: '2630002752', name: 'FILTER ASSY-ENGINE OIL | HYUNDAI', quantity: 50, price: 80, mrp: 112, vendor: 'BIJWASAN WAREHOUSE' },
    { part_no: '16510M68K10', name: 'OIL FILTER', quantity: 60, price: 70, mrp: 105, vendor: 'BIJWASAN WAREHOUSE' },
  ]);
  reset37();
  await dm(customer, CUST, '16510m68k10.48 pcs');
  check('DM: "16510m68k10.48 pcs" is 48 of 16510M68K10', qtyOf37('16510M68K10') === 48);
  await dm(customer, CUST, '26300_02752 40 pcs');
  check('DM: "26300_02752 40 pcs" is 40 of 2630002752', qtyOf37('2630002752') === 40);
  reset37();
  resetG38();
  await group(customer, GC38, '16510m68k10.48 pcs');
  await group(customer, GC38, '26300_02752 40 pcs');
  check('group: the same two lines are 48 and 40', qtyOf37('16510M68K10', G38) === 48 && qtyOf37('2630002752', G38) === 40);
  resetG38();
  reset37();


  // ---- 63. a number plate is a CAR, not a part ----
  // "DL7CW1692" satisfies every test for a part number — letters, digits,
  // nine characters — so before integrations/vahan existed it went to the
  // portal, found nothing, and reached a person as an unknown part.
  console.log('\n[63] a number plate names the car, and the car narrows the search');
  const vahan63 = require('../src/integrations/vahan');
  const vehicle63 = require('../src/core/vehicle');
  const partish63 = require('../src/core/partish');
  vahan63.setMockVehicles({
    DL7CW1692: { maker: 'MARUTI SUZUKI INDIA LTD', model: 'INVICTO ZETA PLUS 7S', fuel: 'PETROL/HYBRID', year: '2024' },
    HR26DQ5551: { maker: 'MARUTI SUZUKI INDIA LTD', model: 'SWIFT VXI', fuel: 'PETROL', year: '2018' },
  });

  check('a plate is read however it is typed',
    vahan63.plateIn('DL7CW1692') === 'DL7CW1692' &&
    vahan63.plateIn('DL 7 CW 1692') === 'DL7CW1692' &&
    vahan63.plateIn('dl-7-cw-1692') === 'DL7CW1692' &&
    vahan63.plateIn('22BH1234AA') === '22BH1234AA');
  check('...and found inside a sentence', vahan63.plateIn('is gaadi ka bumper chahiye DL7CW1692') === 'DL7CW1692');
  check('...but only the bare plate counts as "this is my car"',
    vahan63.isOnlyPlate('DL7CW1692') === true && vahan63.isOnlyPlate('is gaadi ka bumper DL7CW1692') === false);

  // THE REGRESSION THIS EXISTS FOR, both ways round.
  check('a part number is never read as a plate',
    ['23820M79J20', '16510M65L10', '92402C4000', '72421M68P01', 'BP-1001', 'ACG-R134']
      .every((p) => vahan63.plateIn(p) === null));
  check('a plate is never read as a part number',
    ['DL7CW1692', 'HR26DQ5551', 'MH12AB1234'].every((p) => partish63.isPartNumber(p) === false));
  check('...and real part numbers still are',
    ['23820M79J20', '16510M65L10', '41800M79G00'].every((p) => partish63.isPartNumber(p) === true));

  const car63 = await vahan63.lookup('DL 7 CW 1692');
  check('the plate resolves to a car', Boolean(car63) && /INVICTO/i.test(car63.model) && car63.plate === 'DL7CW1692');
  check('...described for a human, not shouted from the registry', vahan63.describe(car63) === 'Maruti Suzuki Invicto Zeta Plus 7S (2024, Petrol/Hybrid)');
  check('an unknown plate is not invented', (await vahan63.lookup('MH12AB1234')) === null);

  vehicle63.remember('sim-car63', car63);
  check('the car is remembered for the chat', (vehicle63.get('sim-car63') || {}).model === 'INVICTO ZETA PLUS 7S');
  // Brand and nameplate only: part names carry "MARUTI ... INVICTO", never
  // "ZETA PLUS 7S", and the portal search requires EVERY extra word.
  check('the search is narrowed to the brand and nameplate', vehicle63.narrow('sim-car63', 'bumper') === 'bumper MARUTI INVICTO');
  check('...the car is not named twice', vehicle63.narrow('sim-car63', 'invicto bumper') === 'invicto bumper MARUTI');
  check('...and another chat gets nothing added', vehicle63.narrow('sim-car63-other', 'bumper') === 'bumper');
  // Only the car is kept. An RC record carries the owner's name and address
  // and none of it belongs in state.json.
  check('no owner details are stored', Object.keys(vehicle63.get('sim-car63')).sort().join(',') === 'fuel,maker,model,plate,variant,year');
  vehicle63.clear('sim-car63');


  // ---- 64. opening an account, one question at a time ----
  // The paper form says "filled by the sales person, goes to Sales Head for
  // approval". This is that form asked in chat — and the approval stays,
  // because the fields it gates are credit and discount.
  console.log('\n[64] a new customer, asked for one question at a time');
  process.env.NO_GST_EARLY_APPROVAL = 'true'; // this section tests the OLD no-GST flow (an early approval)
  const cc64 = require('../src/core/customerCreate');
  const cfg64 = require('../src/config').creation;
  const hadAppr64 = cfg64.approvers;
  cfg64.approvers = { 919999492550: 'Prateek Sir' };
  const t64 = (en, hi) => hi || en;
  const CH64 = 'sim-create64';

  // Asking for it in words. "Create coustomer" was searched in the
  // catalogue and answered with sixty headlight restorers, because nothing
  // knew the phrase meant anything. Spellings are loose because that is how
  // it arrives.
  check('the form can be asked for, however it is spelt',
    ['Create coustomer', 'create customer', 'account bana do', 'naya account chahiye', 'customer banana hai', 'khata khol do']
      .every((s) => cc64.wantsToStart(s)));
  check('...but a question ABOUT an account does not open one',
    ['account balance kitna hai', 'mera khata dekho', 'account statement bhejo', 'customer ka bakaya']
      .every((s) => cc64.wantsToStart(s) === false));
  check('...and a part is never mistaken for it',
    ['16510M65L10', 'headlight restorer', 'bumper chahiye', '2 pcs brake pad'].every((s) => cc64.wantsToStart(s) === false));

  // The register is STUBBED for the whole section: a live lookup is metered
  // and gstinapi.in being reachable must never decide whether the suite
  // passes.
  const gst64 = require('../src/integrations/gst');
  const lookupWas64 = gst64.lookup;
  const enabledWas64 = gst64.enabled;
  const FIRM64 = {
    gstin: '33AAACC1206D1ZN', name: 'CENTRAL WAREHOUSING CORPORATION', legalName: 'CENTRAL WAREHOUSING CORPORATION',
    status: 'Active', address: 'No.4, North Avenue, Saidapet', city: 'Chennai', state: 'Tamil Nadu', pin: '600015',
    businessType: 'Government Department',
  };
  let a64;
  try {
    gst64.enabled = () => true;
    gst64.lookup = async (g) => (cc64._internals.GSTIN_RE.test(String(g)) ? FIRM64 : { error: 'shape' });

    cc64.cancel(CH64);
    const open64 = cc64.start(CH64, '917355374975', t64);
    // GSTIN FIRST, and it is now the CONDITION for opening an account here,
    // not a shortcut: it is the only field that proves the firm exists.
    check('the form opens on the GST number', /GST/i.test(open64) && Boolean(cc64.pending(CH64)));

    const say64 = (txt, extra) => cc64.answer(CH64, extra || {}, txt, t64);
    check('a verified GSTIN is taken', /CENTRAL WAREHOUSING/.test((await say64('33AAACC1206D1ZN')).reply));

    const pre64 = cc64.pending(CH64).answers;
    check('...and the firm, address, city, state and PIN come from the register',
      pre64.name === FIRM64.name && pre64.city === 'Chennai' && pre64.state === 'Tamil Nadu'
      && pre64.pin === '600015' && /Saidapet/.test(pre64.address));
    // Characters 3-12 of a GSTIN ARE the PAN. Reading it is not a guess.
    check('...the PAN is read off the GSTIN, never asked', pre64.panNo === 'AAACC1206D');
    check('...and it is marked verified', pre64.gstVerified === true);
    // "Government Department" is a legal constitution, NOT the
    // retailer/wholesaler/garage/fleet the sales desk means. Filling the
    // trade channel with it would put a wrong word on every account.
    check('...but the GST constitution is never used as the business type',
      pre64.businessType === undefined && pre64.constitution === 'Government Department');

    check('the first question asked is the one GST cannot answer', /Business type/i.test(cc64.FIELDS[cc64.pending(CH64).idx].ask[1]));
    await say64('retailer');
    check('the contact person is followed by their phone', /phone number/i.test((await say64('Rakesh Sharma')).reply));
    check('...which must be a real mobile', /mobile number nahi/i.test((await say64('12').reply || '')) || /mobile number nahi/i.test((await say64('12')).reply));
    // "same" is the common case: the owner is the contact.
    check('..."same" means the number they are writing from', /[Ee]mail/.test((await say64('same')).reply)
      && cc64.pending(CH64).answers.contactPhone === '917355374975');
    // The email is NOT optional any more: every invoice goes to it.
    check('the email cannot be skipped', /Email/i.test((await say64('skip')).reply));
    check('...and must look like one', /theek nahi/i.test((await say64('rakesh at gmail')).reply));
    check('...and is lower-cased', /[Pp]hoto/.test((await say64('Rakesh@Sharma.COM')).reply)
      && cc64.pending(CH64).answers.email === 'rakesh@sharma.com');

    // THE PHOTO IS ASKED BEFORE THE PIN, because it may answer it.
    // THE PHOTO AND THE PIN ARE REQUIRED (founder, 25 Sep): "no photo" is
    // answered with why, and the form waits for one.
    check('a photo is required, words will not do', /zaroori/i.test((await say64('koi photo nahi hai')).reply) && cc64.pending(CH64).answers.shopPhoto === undefined);
    check('...and a plain photo still leaves the pin to ask for',
      /location bhej/i.test((await say64('', { mediaBase64: 'QUJD', mediaMime: 'image/jpeg' })).reply));
    check('the pin is required too', /zaroori/i.test((await say64('location nahi hai')).reply));
    // Typed coordinates are how a shop ends up in the sea.
    check('typed coordinates are refused, the pin is asked for', /Location attach/i.test((await say64('28.6139, 77.2090')).reply));

    const done64 = await say64('', { location: { lat: 28.61, lng: 77.2 } });
    // Then the optional ones: owner DOB, bank details, remarks — each skippable.
    let final64 = done64;
    for (let i = 0; i < 4 && !final64.done; i++) final64 = await say64('skip');
    check('the form completes', final64.done === true);
    // Six fields the customer never typed: firm, address, city, state, PIN
    // and PAN were all answered by the GSTIN.
    check('...and the customer was never asked what the register knows',
      final64.form.fromGst.length === 6);

    a64 = final64.form.answers;
    check('the commercial terms are NOT asked of the customer', a64.creditDays === cfg64.defaultCreditDays && a64.creditLimit === cfg64.defaultCreditLimit);
    check('...and the mobile is the number they wrote from', a64.phone === '917355374975');
    const sum64 = cc64.summary(final64.form, t64);
    check('the approver sees the whole form', /CENTRAL WAREHOUSING/.test(sum64) && /33AAACC1206D1ZN \(verified\)/.test(sum64) && /28\.61/.test(sum64));
    check('...and is not shown a contact phone that is just the same number', /Contact phone/.test(sum64) === false);
    check('...and is told how to answer', /OK WA-/.test(sum64));

    // Only a Sales Head may say yes.
    check('an approver is recognised', cc64.isApprover('919999492550') === true);
    check('...and anyone else is not', cc64.isApprover('919888888888') === false);
    const dec64 = cc64.readDecision('OK ' + a64.requestId);
    check('a decision is read', Boolean(dec64) && dec64.yes === true && dec64.requestId === a64.requestId);
    check('...and a rejection too', cc64.readDecision('NO ' + a64.requestId).yes === false);
    check('...while a bare part number is not a decision', cc64.readDecision('16510M65L10') === null);

    cc64.park(final64.form);
    check('a parked request can be found by its id', Boolean(cc64.parked(a64.requestId)));
    check('...and is no longer an open form', cc64.pending(CH64) === null);

    const acct64 = require('../src/core/dataEntryRequests').buildAccount({ ...a64, kind: 'customer' });
    check('the username follows the house rule', acct64.username === 'central_warehousing_corporation');
    check('...and the password does too', acct64.password === 'rakesh@123');

    // ---- a GSTIN that will not verify ----
    // The account is NOT opened and the customer is NOT left on the form.
    // It goes to the Sales Heads, who decide whether a person opens it.
    gst64.lookup = async () => ({ error: 'notfound' });
    const CHBAD = 'sim-create64-bad';
    cc64.cancel(CHBAD);
    cc64.start(CHBAD, '917355374975', t64);
    const bad1 = await cc64.answer(CHBAD, {}, '07AABCU9603R1ZM', t64);
    check('a GSTIN not on the register is refused', /nahi mila/i.test(bad1.reply) && bad1.review !== true);
    check('...and the customer is told how many tries are left', /2 koshish/i.test(bad1.reply));
    check('...and the bad number is not kept', cc64.pending(CHBAD).answers.gstNo === undefined);
    await cc64.answer(CHBAD, {}, '07AABCU9603R1ZM', t64);
    const bad3 = await cc64.answer(CHBAD, {}, '07AABCU9603R1ZM', t64);
    check('the third failure stops the form', bad3.review === true && cc64.pending(CHBAD) === null);
    check('...and nothing is created', bad3.form.answers.kind === 'gst-review');
    const rev64 = cc64.summary(bad3.form, t64);
    check('the Sales Heads are told what went wrong', /GST not verified/.test(rev64) && /not on the GST database/.test(rev64));
    check('...and which numbers were tried', /07AABCU9603R1ZM/.test(rev64));
    check('...and how to answer', /OK WA-/.test(rev64) && /NO WA-/.test(rev64));

    // A wrong SHAPE never reaches the register, so it never costs a credit.
    gst64.lookup = lookupWas64;
    const CHSHAPE = 'sim-create64-shape';
    cc64.cancel(CHSHAPE);
    cc64.start(CHSHAPE, '917355374975', t64);
    const shape64 = await cc64.answer(CHSHAPE, {}, '12345', t64);
    check('a malformed GSTIN is refused without a lookup', /15 character/i.test(shape64.reply));

    // A cancelled registration is not a typo. There is nothing to try
    // again, so it goes to a person at once.
    gst64.lookup = async () => ({ ...FIRM64, status: 'Cancelled' });
    const CHDEAD = 'sim-create64-dead';
    cc64.cancel(CHDEAD);
    cc64.start(CHDEAD, '917355374975', t64);
    const dead64 = await cc64.answer(CHDEAD, {}, '33AAACC1206D1ZN', t64);
    check('a cancelled GSTIN stops the form on the first try', dead64.review === true);
    check('...and says so to the approver', /Cancelled/.test(cc64.summary(dead64.form, t64)));
    check('...and the dead number is never stored', dead64.form.answers.gstNo === undefined);

    // "I have no GST." Not an argument to have with a customer.
    const CHNONE = 'sim-create64-none';
    cc64.cancel(CHNONE);
    cc64.start(CHNONE, '917355374975', t64);
    await cc64.answer(CHNONE, {}, 'skip', t64); // firm name and address are asked first (7 Oct)
    await cc64.answer(CHNONE, {}, 'None Motors', t64);
    const none64 = await cc64.answer(CHNONE, {}, 'Shop 1, Main Road, Jaipur', t64);
    check('a customer with no GST is handed to a person, not refused', none64.review === true && none64.form.answers.gstProblem === 'no-gst');

    // The register being down is OUR problem. The account still cannot be
    // opened unverified, but the customer does not argue with a form.
    gst64.lookup = async () => null;
    const CHDOWN = 'sim-create64-down';
    cc64.cancel(CHDOWN);
    cc64.start(CHDOWN, '917355374975', t64);
    const down64 = await cc64.answer(CHDOWN, {}, '33AAACC1206D1ZN', t64);
    check('the register being unreachable goes straight to a person', down64.review === true && down64.form.answers.gstProblem === 'unavailable');

    // ---- the Sales Head waives it ----
    cc64.park(down64.form);
    const waived64 = cc64.resumeWithoutGst(cc64.parked(down64.form.answers.requestId), t64);
    check('a waiver reopens the form in the customer chat', Boolean(cc64.pending(CHDOWN)));
    check('...at the firm name, since GST answered nothing', /naam/i.test(waived64));
    check('...and the account is marked NOT verified', cc64.pending(CHDOWN).answers.gstVerified === false);
    check('...with the waiver it was opened under', cc64.pending(CHDOWN).answers.gstWaiver === down64.form.answers.requestId);
    cc64.unpark(down64.form.answers.requestId);

    [CHBAD, CHSHAPE, CHDEAD, CHNONE, CHDOWN].forEach((c) => cc64.cancel(c));
  } finally {
    gst64.lookup = lookupWas64;
    gst64.enabled = enabledWas64;
  }
  // ---- the Sales Head swipes "already created" onto the summary ----
  // 22 Sep, live: "Ye toh already created hai" was neither OK nor NO, got
  // "koi order pending nahi hai", and the customer never heard a word.
  {
    const RID = 'WA-SMOKE64X';
    cc64.park({ chatId: 'sim-create64-dup', answers: { requestId: RID, phone: '917355374975', name: 'KALRA MOTORS' } });
    cc64.noteSummary('wamid.smoke64dup', RID);
    const sentDup = [];
    const botDup = Object.create(customer);
    botDup.transport = { sendText: async (to, text) => { sentDup.push({ to, text }); return 'wamid.x'; } };
    const replyDup = async (text) => { sentDup.push({ to: 'approver', text }); return true; };
    const tDup = (en, hi) => hi;
    const mDup = { chatId: '919999492550@c.us', from: '919999492550', contextId: 'wamid.smoke64dup', body: 'Ye toh already created hai' };
    const rid = cc64.requestForMessage(mDup.contextId);
    check('a swipe onto the summary finds its request', rid === RID);
    await botDup.noteOnNewCustomer(mDup, rid, mDup.body, replyDup, tDup);
    check('..."already created" closes it', cc64.parked(RID) === null);
    check('...the customer is told they already have an account', sentDup.some((x) => x.to === '917355374975' && /pehle se/.test(x.text)));
    check('...and the approver is told it was done', sentDup.some((x) => x.to === 'approver' && /band kar diya/.test(x.text)));

    cc64.park({ chatId: 'sim-create64-dup', answers: { requestId: RID, phone: '917355374975', name: 'KALRA MOTORS' } });
    sentDup.length = 0;
    await botDup.noteOnNewCustomer(mDup, RID, 'ek baar call karke dekho', replyDup, tDup);
    check('any other note leaves the request waiting', Boolean(cc64.parked(RID)));
    check('...is not passed to the customer', sentDup.every((x) => x.to === 'approver'));
    check('...and asks the approver for OK / NO', sentDup.some((x) => /OK WA-SMOKE64X/.test(x.text)));
    check('an id typed in the text is found too', cc64.requestIdIn('wa-smoke64x pehle se hai') === RID);
    cc64.unpark(RID);
  }
  cc64.unpark(a64.requestId);
  cfg64.approvers = hadAppr64;


  // ---- 65. a photo of the CAR, not of a part ----
  // 21 Sep, live: a customer photographed their car. Vision found no part
  // number, so the picture went to the helper as "could not read the part
  // number" — a person was sent a photo of a car and asked to find a part
  // nobody had named. The registration plate in it is the answer.
  delete process.env.NO_GST_EARLY_APPROVAL; // back to the default after the old no-GST flow above
  console.log('\n[65] a photo with a number plate is a car, not an unreadable part');
  const media65 = require('../src/pipeline/media');
  const ai65 = require('../src/core/ai');
  const vahan65 = require('../src/integrations/vahan');
  const vehicle65 = require('../src/core/vehicle');
  vahan65.setMockVehicles({ DL7CW1692: { maker: 'MARUTI SUZUKI INDIA LTD', model: 'INVICTO ZETA PLUS 7S', fuel: 'PETROL', year: '2024' } });

  const parseWas65 = ai65.parseOrderImage;
  const CH65 = 'sim-919000006500';
  const sent65 = [];
  const bot65 = {
    key: 'customer',
    transport: { sendText: async (to, text) => sent65.push({ to, text }) },
    processOrderLines: async () => true,
  };
  const reply65 = async (text) => { sent65.push({ to: CH65, text }); return true; };
  const m65 = { chatId: CH65, from: '919000006500', body: '', mediaType: 'image', mediaBase64: 'QUJD', mediaMime: 'image/jpeg' };

  try {
    // Vision reads no part, but does read the plate off the car.
    const withPlate = [];
    withPlate.plate = 'DL7CW1692';
    ai65.parseOrderImage = async () => withPlate;
    sent65.length = 0;
    await media65.handleMedia(bot65, m65, reply65, (en) => en);
    check('the car is named back to the customer', /INVICTO/i.test(sent65.map((x) => x.text).join(' ')));
    check('...nothing is sent to the helper', sent65.every((x) => x.to === CH65));
    check('...and the car is remembered for the next question', (vehicle65.get(CH65) || {}).model === 'INVICTO ZETA PLUS 7S');
    check('...so "bumper" searches that car', vehicle65.narrow(CH65, 'bumper') === 'bumper MARUTI INVICTO');

    // A plate we cannot resolve is still not a question for a person.
    vehicle65.clear(CH65);
    const unknownPlate = [];
    unknownPlate.plate = 'HR26DQ5551';
    ai65.parseOrderImage = async () => unknownPlate;
    sent65.length = 0;
    await media65.handleMedia(bot65, m65, reply65, (en) => en);
    check('an unresolvable plate is read back, not escalated',
      /HR26DQ5551/.test(sent65.map((x) => x.text).join(' ')) && sent65.every((x) => x.to === CH65));
  } finally {
    ai65.parseOrderImage = parseWas65;
    vehicle65.clear(CH65);
  }



  // ---- 66. what the form must not let through ----
  // Everything in this section was asked for on 22 Sep after the first
  // real accounts were opened: a duplicate is refused by the portal at the
  // create, which is far too late; a photo of a car is not a shop; and the
  // person typing is not always the person being registered.
  console.log('\n[66] duplicates, the camera, and opening an account for somebody else');
  const cc66 = require('../src/core/customerCreate');
  const gst66 = require('../src/integrations/gst');
  const portal66 = require('../src/integrations/dealerPortal');
  const ai66 = require('../src/core/ai');
  const cfg66 = require('../src/config').creation;
  const t66 = (en, hi) => hi || en;
  const FIRM66 = {
    gstin: '33AAACC1206D1ZN', name: 'CENTRAL WAREHOUSING CORPORATION', legalName: 'CENTRAL WAREHOUSING CORPORATION',
    status: 'Active', address: 'No.4, North Avenue, Saidapet', city: 'Chennai', state: 'Tamil Nadu', pin: '600015',
  };
  const gstWas66 = gst66.lookup;
  const enabledWas66 = gst66.enabled;
  const shopWas66 = ai66.readShopPhoto;
  const teamWas66 = cfg66.team;
  try {
    gst66.enabled = () => true;
    gst66.lookup = async () => FIRM66;
    ai66.readShopPhoto = async () => null; // no vision model: nobody looked

    // ---- a GSTIN the portal already holds ----
    // The portal refuses a duplicate at the create - after the customer has
    // answered everything and a Sales Head has approved it. Asking here
    // turns a dead end into "send a different one".
    portal66._setMockDuplicates([{ gstNo: '33AAACC1206D1ZN', name: 'Existing Traders' }]);
    const CHD = 'sim-create66-dup';
    cc66.cancel(CHD);
    cc66.start(CHD, '917355374975', t66);
    let paid66 = 0;
    const countWas66 = gst66.lookup;
    gst66.lookup = async (g) => { paid66++; return countWas66(g); };
    const dup66 = await cc66.answer(CHD, {}, '33AAACC1206D1ZN', t66);
    gst66.lookup = countWas66;
    check('a GSTIN already on the portal costs no paid GST lookup', paid66 === 0);
    // A CUSTOMER typing another firm's GSTIN is NOT that firm (founder, 28
    // Sep): told it is registered elsewhere, asked for their OWN, and never
    // offered an order on it - nor told whose it is.
    check('a GSTIN already on the portal: the customer is told it belongs to another account', /pehle se kisi aur account pe registered/i.test(dup66.reply), dup66.reply);
    check('...and asked for their OWN valid GST number', /apna khud ka sahi 15 character ka GST number/i.test(dup66.reply));
    check('...never offered an order on it', !/order laga|part number aur quantity/i.test(dup66.reply));
    check('...without saying whose it is', !/Existing Traders/.test(dup66.reply));
    check('...and the form stays open at the GST question', Boolean(cc66.pending(CHD)) && !cc66.pending(CHD).answers.gstNo);
    cc66.cancel(CHD);

    // A SALES AGENT is told whose it is, so they take the order there.
    cfg66.team = { ...(teamWas66 || {}), 919811100066: 'Shubham' };
    const CHDA = 'sim-create66-dup-agent';
    cc66.cancel(CHDA);
    cc66.start(CHDA, '919811100066', t66, { forSomeoneElse: false });
    // An agent is always opening it for a customer: the customer's number first.
    await cc66.answer(CHDA, {}, '9811100099', t66);
    const dupA66 = await cc66.answer(CHDA, {}, '33AAACC1206D1ZN', t66);
    check('an agent entering a registered GSTIN is told whose it is', /Existing Traders ke naam se/.test(dupA66.reply));
    check('...and no new account is opened', /Naya account nahi banega/.test(dupA66.reply) && !cc66.pending(CHDA));
    cfg66.team = teamWas66;

    // 22 Sep, live: with the form open, a photo of two parts, "Ye dono part
    // kitne ka hai" and "Cancel customer creation..." were all read as GST
    // numbers - and the third "try" sent a review to both Sales Heads.
    const CHX = 'sim-create66-aside';
    cc66.cancel(CHX);
    cc66.start(CHX, '917355374975', t66);
    check('a part photo is not a GST number', (await cc66.answer(CHX, { mediaType: 'image', mediaBase64: 'QUJD', mediaMime: 'image/jpeg' }, '', t66)) === null);
    check('"Ye dono part kitne ka hai" is not a GST number', (await cc66.answer(CHX, {}, 'Ye dono part kitne ka hai', t66)) === null);
    check('...and neither costs a try: the form still waits', Boolean(cc66.pending(CHX)) && !cc66.pending(CHX).answers.gstNo);
    const quit66 = await cc66.answer(CHX, {}, 'Cancel kardo customer creation', t66);
    check('"Cancel kardo customer creation" closes the form', quit66 && quit66.quit === true && !cc66.pending(CHX));
    cc66.start(CHX, '917355374975', t66);
    const quit66b = await cc66.answer(CHX, {}, 'Cancel customer creation. Now tell about the parts price', t66);
    check('...and so does it said in a sentence', quit66b && quit66b.quit === true && !cc66.pending(CHX));

    // Every GST lookup is a paid credit. The same GSTIN asked twice in a day
    // is answered from the first lookup.
    {
      const gcfg = require('../src/config').gst;
      const keyWas = gcfg.apiKey;
      const fetchWas = global.fetch;
      let calls = 0;
      gcfg.apiKey = 'smoke';
      global.fetch = async () => {
        calls++;
        return { ok: true, status: 200, json: async () => ({ success: true, data: { gstin: '27AAPFU0939F1ZV', trade_name: 'CACHE TEST MOTORS', status: 'Active' } }) };
      };
      try {
        const a = await gstWas66('27AAPFU0939F1ZV');
        const b = await gstWas66('27AAPFU0939F1ZV');
        check('a GSTIN looked up twice is paid for once', calls === 1 && a && b && b.name === 'CACHE TEST MOTORS');
      } finally {
        gcfg.apiKey = keyWas;
        global.fetch = fetchWas;
      }
    }

    // ---- email: mandatory, and unverifiable ----
    // There is no route on the portal that takes an email and no email in
    // the customer list, so it CANNOT be checked. That is recorded rather
    // than passed off as clear.
    portal66._setMockDuplicates([]);
    const CHE = 'sim-create66-email';
    cc66.cancel(CHE);
    cc66.start(CHE, '917355374975', t66);
    await cc66.answer(CHE, {}, '33AAACC1206D1ZN', t66);
    await cc66.answer(CHE, {}, 'retailer', t66);
    await cc66.answer(CHE, {}, 'Rakesh Sharma', t66);
    await cc66.answer(CHE, {}, 'same', t66);
    const skipped66 = await cc66.answer(CHE, {}, 'skip', t66);
    check('the email cannot be skipped', /Email/i.test(skipped66.reply) && cc66.pending(CHE).answers.email === undefined);
    await cc66.answer(CHE, {}, 'shop@example.com', t66);
    check('...and the approver is told it could not be checked',
      (cc66.pending(CHE).notChecked || []).includes('email'));

    // ---- a contact number that is not theirs ----
    const CHC = 'sim-create66-contact';
    cc66.cancel(CHC);
    cc66.start(CHC, '917355374975', t66);
    await cc66.answer(CHC, {}, '33AAACC1206D1ZN', t66);
    await cc66.answer(CHC, {}, 'retailer', t66);
    await cc66.answer(CHC, {}, 'Rakesh Sharma', t66);
    portal66._setMockDuplicates([{ phone: '919876543210', name: 'Someone Else' }]);
    const cdup66 = await cc66.answer(CHC, {}, '9876543210', t66);
    check('a contact number already on the portal is refused', /pehle se hamare paas registered/i.test(cdup66.reply));
    portal66._setMockDuplicates([]);
    await cc66.answer(CHC, {}, '9811122233', t66);
    check('...and a free one is taken, with the 91 put on', cc66.pending(CHC).answers.contactPhone === '919811122233');

    // ---- the photograph ----
    // A selfie is not a shop and a shop with no board cannot be tied to the
    // name on the GST certificate. Asked once more, then accepted anyway:
    // an account must not die on a camera angle.
    const CHP = 'sim-create66-photo';
    const toPhoto = async (ch) => {
      cc66.cancel(ch);
      cc66.start(ch, '917355374975', t66);
      await cc66.answer(ch, {}, '33AAACC1206D1ZN', t66);
      await cc66.answer(ch, {}, 'retailer', t66);
      await cc66.answer(ch, {}, 'Rakesh Sharma', t66);
      await cc66.answer(ch, {}, 'same', t66);
      await cc66.answer(ch, {}, 'shop@example.com', t66);
    };
    ai66.readShopPhoto = async () => ({ isShop: false, hasBanner: false, bannerText: null, why: 'a person indoors' });
    await toPhoto(CHP);
    const notShop = await cc66.answer(CHP, { mediaBase64: 'QUJD', mediaMime: 'image/jpeg' }, '', t66);
    check('a photo that is not a shop is sent back', /shop ki photo nahi/i.test(notShop.reply));
    const notShop2 = await cc66.answer(CHP, { mediaBase64: 'QUJD', mediaMime: 'image/jpeg' }, '', t66);
    // 23 Oct (founder): no shop photo, no account — asked again every time.
    check('...and again the second time: the form never goes on without a shop photo', /shop ki photo nahi/i.test(notShop2.reply) && /account nahi khul sakta/.test(notShop2.reply) && !cc66.pending(CHP).answers.shopPhoto, notShop2.reply);

    ai66.readShopPhoto = async () => ({ isShop: true, hasBanner: false, bannerText: null, why: 'no board' });
    await toPhoto(CHP);
    check('a shop with no visible board is sent back',
      /[Bb]oard nahi dikh raha/.test((await cc66.answer(CHP, { mediaBase64: 'QUJD', mediaMime: 'image/jpeg' }, '', t66)).reply));

    ai66.readShopPhoto = async () => ({ isShop: true, hasBanner: true, bannerText: 'SHARMA AUTO PARTS', why: 'board reads' });
    await toPhoto(CHP);
    const good66 = await cc66.answer(CHP, { mediaBase64: 'QUJD', mediaMime: 'image/jpeg' }, '', t66);
    check('a shop with its board is taken', /location bhej/i.test(good66.reply));
    check('...and what the board says is kept for the approver',
      cc66.pending(CHP).answers.bannerText === 'SHARMA AUTO PARTS');

    // ---- the camera answering the question after it ----
    // A photo taken at the shop often carries the camera's GPS fix. When it
    // does, asking for a pin as well is asking for something we hold.
    // (Usually it does NOT: WhatsApp strips EXIF from anything sent as a
    // photo. It survives when the picture is sent as a document.)
    const gpsJpeg = makeGpsJpeg(28.6139, 77.209, 'N', 'E').toString('base64');
    await toPhoto(CHP);
    const fromExif = await cc66.answer(CHP, { mediaBase64: gpsJpeg, mediaMime: 'image/jpeg' }, '', t66);
    check('a GPS-tagged photo answers the location too', /[Pp]hoto se hi location/.test(fromExif.reply));
    const exifAns = (cc66.pending(CHP) || { answers: fromExif.form.answers }).answers;
    check('...with the fix off the camera', Math.abs(exifAns.lat - 28.6139) < 0.001 && Math.abs(exifAns.lng - 77.209) < 0.001);
    check('...noted as coming from the photo, not a dropped pin', exifAns.locationFrom === 'photo');
    check('...and the pin is never asked for', /location bhej/i.test(fromExif.reply) === false);

    // ---- a GPS stamp PRINTED on the photo ----
    // 22 Sep, live: GPS Map Camera prints "Lat 28.530972° Long 77.053152°" and
    // the address on the picture itself. WhatsApp strips EXIF, never pixels.
    const STAMP66 = { lat: 28.530972, lng: 77.053152, address: '2, Carterpuri Rd, Bijwasan, New Delhi 110061' };
    ai66.readShopPhoto = async () => ({ isShop: true, hasBanner: true, bannerText: 'SHARMA AUTO PARTS', why: 'board reads', gps: STAMP66 });
    await toPhoto(CHP);
    const stamp66 = await cc66.answer(CHP, { mediaBase64: 'QUJD', mediaMime: 'image/jpeg' }, '', t66);
    const stampAns = (cc66.pending(CHP) || { answers: stamp66.form.answers }).answers;
    check('a photo with a printed GPS stamp answers the location', stampAns.lat === 28.530972 && stampAns.lng === 77.053152 && stampAns.locationFrom === 'stamp');
    check('...the pin is not asked for', !/location bhej/i.test(stamp66.reply) && /location hai/i.test(stamp66.reply));
    check('...and the approver reads where it came from', /GPS stamp/.test(cc66.summary(stamp66.form, t66)));

    // A stamped selfie with no board: the board is asked for again, but the
    // location it carried is already kept.
    ai66.readShopPhoto = async () => ({ isShop: true, hasBanner: false, bannerText: null, why: 'selfie at a gate', gps: STAMP66 });
    await toPhoto(CHP);
    const stampNoBoard = await cc66.answer(CHP, { mediaBase64: 'QUJD', mediaMime: 'image/jpeg' }, '', t66);
    check('a stamped photo with no board still keeps its location', /[Bb]oard nahi dikh raha/.test(stampNoBoard.reply) && cc66.pending(CHP).answers.lat === 28.530972);

    // At the location question itself: a stamped photo is as good as a pin;
    // a photo with no location on it is not, and the pin is still asked.
    ai66.readShopPhoto = async () => ({ isShop: true, hasBanner: true, bannerText: 'SHARMA AUTO PARTS', why: 'board reads' });
    await toPhoto(CHP);
    await cc66.answer(CHP, { mediaBase64: 'QUJD', mediaMime: 'image/jpeg' }, '', t66);
    const noLoc66 = await cc66.answer(CHP, { mediaType: 'image', mediaBase64: 'QUJD', mediaMime: 'image/jpeg' }, '', t66);
    check('a photo with no location, at the location question, still asks for the pin', /location nahi hai/i.test(noLoc66.reply) && cc66.pending(CHP).answers.lat === undefined);
    ai66.readShopPhoto = async () => ({ isShop: true, hasBanner: false, bannerText: null, why: 'selfie', gps: STAMP66 });
    await cc66.answer(CHP, { mediaType: 'image', mediaBase64: 'QUJD', mediaMime: 'image/jpeg' }, '', t66);
    check('...and a stamped photo there answers it', ((cc66.pending(CHP) || {}).answers || stampAns).locationFrom === 'stamp');
    ai66.readShopPhoto = async () => null;

    // ---- an account for somebody else ----
    cfg66.team = { 919873261929: 'Shubham' };
    check('the button and the words both open it',
      cc66.wantsSomeoneElse('CREATE_FOR_OTHER') && cc66.wantsSomeoneElse('kisi aur ka'));
    check('...and a part number does not', cc66.wantsSomeoneElse('16510M65L10') === false);
    check('a colleague on the creation team is known by name', cc66.agentName('919873261929') === 'Shubham');
    check('...and a customer is not', cc66.agentName('917355374975') === null);

    const CHO = 'sim-create66-other';
    cc66.cancel(CHO);
    const openOther = cc66.start(CHO, '919873261929', t66, { forSomeoneElse: true });
    check('opening one for someone else asks whose it is first', /[Kk]iska account/.test(openOther));
    portal66._setMockDuplicates([{ phone: '919999888777', name: 'Already Here' }]);
    // 8 Oct, live (Alam): an agent giving a number that is already a customer
    // wants that customer's order, not "send a different one" — the form closes.
    const dupStep = await cc66.answer(CHO, {}, '9999888777', t66);
    check('...and a number already on the portal is that customer: no new account, the form closes, the customer is handed on',
      /Already Here pehle se hamara customer hai/i.test(dupStep.reply) && dupStep.closed === true && dupStep.existing && dupStep.existing.phone === '919999888777' && !cc66.pending(CHO), JSON.stringify(dupStep && { r: dupStep.reply, e: dupStep.existing }));
    portal66._setMockDuplicates([]);
    cc66.start(CHO, '919873261929', t66, { forSomeoneElse: true });
    const afterNum = await cc66.answer(CHO, {}, '9812345678', t66);
    check('...then it carries on to the GST number', /GST number/i.test(afterNum.reply));
    const oAns = cc66.pending(CHO).answers;
    check('...the account belongs to THAT number, not the agent', oAns.phone === '919812345678');
    check('...and the portal is told which agent opened it', oAns.createdByName === 'Shubham');

    // A customer registering themselves has no agent, and their own name
    // must not be written into the portal's sales-representative field.
    const CHS = 'sim-create66-self';
    cc66.cancel(CHS);
    cc66.start(CHS, '917355374975', t66);
    check('a customer registering themselves has no agent on the account',
      cc66.pending(CHS).answers.createdByName === undefined);

    [CHD, CHE, CHC, CHP, CHO, CHS].forEach((c) => cc66.cancel(c));
  } finally {
    gst66.lookup = gstWas66;
    gst66.enabled = enabledWas66;
    ai66.readShopPhoto = shopWas66;
    cfg66.team = teamWas66;
    portal66._setMockDuplicates([]);
  }

  // ---- [70] THE CUSTOMER PATH: the agent, and only the agent ----
  //
  // Everything above drove the staff tooling. Here the real split is back: a
  // customer's message — typed, a photo, a greeting, a reaction — goes to the
  // agent, and what the customer receives is the agent's own words and
  // nothing else. The agent is a stand-in: this suite has no model key, and
  // what is being tested is the routing, not the model's judgement.
  console.log('\n[70] customers: the agent writes every reply — no template path');
  {
    customer.isOperator = realIsOperator;
    const agent70 = require('../src/agent');
    const ai70 = require('../src/core/ai');
    const handleWas70 = agent70.handle;
    const enabledWas70 = agent70.enabled;
    const readWas70 = ai70.parseOrderImage;
    const got70 = [];
    agent70.enabled = () => true;
    agent70.handle = async (a) => {
      got70.push(a);
      return { handled: true, reply: 'AGENT WROTE THIS #' + got70.length };
    };
    const C70 = '919000000701';
    // The bot listens only to whitelisted DMs in this suite.
    const dmsWas70 = config.customerDms.slice();
    config.customerDms.push(C70, ...(config.adminNumbers || []).slice(0, 1));
    const say70 = async (msg) => {
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ from: C70, chatId: 'sim-' + C70, isGroup: false, mediaType: 'chat', ...msg });
      return customer.transport.outbox.map((o) => o.text || '');
    };
    try {
      check('a customer is not staff', !customer.isOperator({ from: C70 }));

      const hi = await say70({ body: 'hi' });
      check('a greeting goes to the agent — not the mirrored template', got70.length === 1 && /hi/.test(got70[0].text));
      check('...and the customer receives exactly what the agent wrote', hi.length === 1 && hi[0] === 'AGENT WROTE THIS #1', JSON.stringify(hi));

      const typed = await say70({ body: '13780M68P01 10 pcs' });
      check('an order typed by a customer goes to the agent, not the order parser', got70.length === 2 && /13780M68P01/.test(got70[1].text));
      check('...with nothing else sent alongside it', typed.length === 1 && /^AGENT WROTE THIS/.test(typed[0]), JSON.stringify(typed));

      ai70.parseOrderImage = async () => [{ item: '72371M56R00', qty: 20 }, { item: '13780M68P01', qty: 5 }];
      const photo = await say70({ body: '', hasMedia: true, mediaType: 'image', mediaBase64: 'iVBORw0KGgo=', mediaMime: 'image/png' });
      const seen = got70[got70.length - 1];
      check('a photo is READ, and what it says goes to the agent as facts', /Sent a PHOTO\. It reads as 2 order line/.test(seen.text) && /72371M56R00 x 20/.test(seen.text), seen.text);
      check('...and no "part(s) found and added" template reaches the customer', photo.length === 1 && !/found and added|did not match exactly/i.test(photo.join('\n')), JSON.stringify(photo));
      check('the message itself goes with it, for the tools that need a photo or a pin', seen.message && seen.message.mediaBase64 === 'iVBORw0KGgo=');

      const react = await say70({ body: '', mediaType: 'reaction', reaction: { messageId: 'wamid.X', emoji: '👍' } });
      check('a reaction reaches the agent too', /Reacted 👍/.test(got70[got70.length - 1].text) && react.length === 1);

      // Founder's goal, 2 Nov: the same long answer twice in a row goes once.
      {
        const LONG = '• *ABC123* — Sample Part | Swift | Front\n MRP: ₹600\n Stock: ✅ In stock\nOrder place kar dun? (haan / nahi) and some more words here';
        const wasH = agent70.handle;
        let next = LONG;
        agent70.handle = async () => ({ handled: true, reply: next });
        const one = await say70({ body: 'part ABC123' });
        const two = await say70({ body: 'part ABC123 please' });
        check('the same long answer again at once is not sent twice', one.length === 1 && two.length === 0, JSON.stringify([one, two]));
        next = LONG + ' changed';
        check('...a different one is', (await say70({ body: 'aur?' })).length === 1);
        next = 'Ji, theek hai.';
        const s1 = await say70({ body: 'ok' });
        const s2 = await say70({ body: 'ok ji' });
        check('...and a short line may repeat', s1.length === 1 && s2.length === 1, JSON.stringify([s1, s2]));
        agent70.handle = wasH;
      }
      // THE ONE FIXED LINE: the model could not run. A person is asked.
      agent70.handle = async () => ({ handled: false, reply: null });
      const down = await say70({ body: 'clutch plate swift chahiye' });
      const toHelper70 = down.length;
      check('with the agent down, the customer gets one plain line — not the old template path', down.filter((x) => x).length >= 1 && /check|Ek minute/i.test(down.join('\n')) && !/available|MRP|Rs\./i.test(down.join('\n')), JSON.stringify(down));
      check('...and the message is handed to a person', toHelper70 >= 2 || customer.transport.outbox.some((o) => o.to === require('../src/store').normPhone(config.escalationNumber)), JSON.stringify(customer.transport.outbox.map((o) => o.to)));

      // STAFF NEVER REACH THE CUSTOMER AGENT.
      const before70 = got70.length;
      agent70.handle = async (a) => {
        got70.push(a);
        return { handled: true, reply: 'AGENT' };
      };
      if (config.adminNumbers && config.adminNumbers[0]) {
        customer.transport.outbox.length = 0;
        await customer.transport.injectIncoming({ from: config.adminNumbers[0], chatId: 'sim-' + config.adminNumbers[0], isGroup: false, body: 'pending', mediaType: 'chat' });
        check('an admin\'s message goes to the staff tooling, not the customer agent', got70.length === before70);
      }
    } finally {
      agent70.handle = handleWas70;
      agent70.enabled = enabledWas70;
      ai70.parseOrderImage = readWas70;
      customer.isOperator = () => true;
      config.customerDms = dmsWas70;
    }
  }

  // 26 Sep, live: Shubham asked "Only avl item punch Krna hai" five ways, and
  // ORD-1069 still reached Prateek sir with all 58 lines.
  console.log('\n[71] "only available items": the cart and the approval carry only what is in stock');
  config.dealerPortal.selfConfirm = false; // this section tests the Sales Head approval mode (ORDER_SELF_CONFIRM=false)
  {
    const S71 = '919000000711';
    const C71 = 'sim-' + S71;
    config.salesTeamNumbers.push(S71);
    const d71 = orders.getOrCreateDraft(C71, S71);
    orders.addLines(d71, [
      { item: 'AA-1', partNo: 'AA-1', qty: 4, source: 'portal', available: 10, mrp: 100 },
      { item: 'BB-2', partNo: 'BB-2', qty: 5, source: 'portal', available: 2, mrp: 200 },
      { item: 'CC-3', partNo: 'CC-3', qty: 3, source: 'unavailable', available: 0, mrp: 300 },
      { item: 'DD-4', partNo: 'DD-4', qty: 1, source: 'portal', available: 0, mrp: 400 },
    ]);
    d71.portalCustomer = { buyerId: 345, name: 'Houseneed Test' };
    d71.confirmAskedAt = new Date().toISOString();
    try {
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ id: 'wamid.s71', from: S71, chatId: C71, isGroup: false, body: 'Only avl item punch Krna hai', hasMedia: false, mediaType: 'chat' });
      const said71 = customer.transport.outbox.filter((o) => o.to === C71).map((o) => o.text).join('\n');
      check('"only avl item" keeps the two in-stock lines', d71.lines.map((l) => l.partNo).join(',') === 'AA-1,BB-2', d71.lines.map((l) => l.partNo).join(','));
      check('...cuts the short one to what is in stock', d71.lines[1] && d71.lines[1].qty === 2);
      check('...and says so, asking before sending', /2 item|Removed 2/i.test(said71) && /approval/i.test(said71), said71);

      // The other ways he said it, live - with no list just asked about.
      for (const say of ['Sirf available part btao', 'Only avl item do', 'Send request of only available parts', 'sirf stock wale items bhejo']) {
        orders.addLines(d71, [{ item: 'CC-3', partNo: 'CC-3', qty: 3, source: 'unavailable', available: 0, mrp: 300 }]);
        d71.confirmAskedAt = null;
        customer.transport.outbox.length = 0;
        await customer.transport.injectIncoming({ id: 'wamid.s71-' + Math.random(), from: S71, chatId: C71, isGroup: false, body: say, hasMedia: false, mediaType: 'chat' });
        check(`"${say}" drops the line on order`, d71.lines.map((l) => l.partNo).join(',') === 'AA-1,BB-2', d71.lines.map((l) => l.partNo).join(','));
      }

      // The approval lists only what will be punched.
      const d71b = orders.getOrCreateDraft('sim-919000000712', '919000000712');
      orders.addLines(d71b, [
        { item: 'AA-1', partNo: 'AA-1', qty: 4, source: 'portal', available: 10, mrp: 100 },
        { item: 'CC-3', partNo: 'CC-3', qty: 3, source: 'unavailable', available: 0, mrp: 300 },
      ]);
      d71b.portalCustomer = { buyerId: 345, name: 'Houseneed Test' };
      let appr71 = '';
      const toWas71 = customer.toApprovers;
      customer.toApprovers = async (text) => {
        appr71 = text;
        return 1;
      };
      try {
        await customer.requestOrderApproval(d71b, { by: 'Test Agent' });
      } finally {
        customer.toApprovers = toWas71;
      }
      check('the approval lists the in-stock line', /AA-1 × 4/.test(appr71), appr71);
      check('...and not the one on order, only a count of it', !/CC-3/.test(appr71) && /1 other item/.test(appr71), appr71);

      // Approved: the agent AND the customer hear what was punched and what not.
      d71b.portalCustomer.phone = '9000000799';
      d71b.leftOut = ['EE-5 × 2'];
      d71b.leftOutLines = [{ partNo: 'EE-5', item: 'EE-5', qty: 2, price: 50 }];
      const confWas71 = orders.confirm;
      const opWas71 = customer.isOperator;
      customer.isOperator = realIsOperator;
      orders.confirm = async () => ({ soNumber: 'SO-71', placed: [{ soNumber: 'SO-71' }], punchedLines: [{ partNo: 'AA-1', qty: 4 }], skipped: [{ partNo: 'CC-3', qty: 3 }], short: [] });
      customer.transport.outbox.length = 0;
      try {
        await customer.decideOrder({ from: '919999492550', chatId: 'sim-919999492550' }, { requestId: d71b.id, yes: true }, async () => {}, (en) => en);
      } finally {
        orders.confirm = confWas71;
        customer.isOperator = opWas71;
      }
      const toCust71 = customer.transport.outbox.filter((o) => /9000000799/.test(o.to || '')).map((o) => o.text || '').join('\n');
      const toAgent71 = customer.transport.outbox.filter((o) => o.to === 'sim-919000000712').map((o) => o.text || '').join('\n');
      check('the customer is told on their own number', /SO-71/.test(toCust71) && /AA-1 × 4/.test(toCust71), JSON.stringify(customer.transport.outbox.map((o) => o.to)));
      check('...with the parts that could not be punched, including ones the agent took out', /CC-3 × 3/.test(toCust71) && /EE-5 × 2/.test(toCust71), toCust71);
      check('the agent gets the same breakdown', /CC-3 × 3/.test(toAgent71) && /AA-1 × 4/.test(toAgent71), toAgent71);

      // ETA FIRST (founder, 26 Sep): the parts on order are offered to the
      // customer with the ETA explained; booked on the portal only on a yes.
      const adv71 = require('../src/core/advanceOrders');
      const CUST71 = '919000000799@cloud';
      check('the customer is offered the parts on order with the ETA explained', /ETA/.test(toCust71) && /estimated time of arrival/i.test(toCust71) && /CC-3/.test(toCust71) && /(HAAN|YES)/.test(toCust71), toCust71);
      check('...including the part the agent took out before approval', /EE-5 × 2 — ETA/.test(toCust71), toCust71);
      check('...and nothing is booked before they answer', portal._mockAdvance().length === 0);
      check('the agent is told the customer was asked', /asked to accept the ETA|ETA .*poocha/i.test(toAgent71), toAgent71);
      check('the offer is standing on the customer chat', Boolean(adv71.pending(CUST71)));

      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ id: 'wamid.s71-yes', from: '919000000799', chatId: CUST71, isGroup: false, body: 'haan', hasMedia: false, mediaType: 'chat' });
      const booked71 = portal._mockAdvance()[0];
      check('"haan" books an advance order on the portal', Boolean(booked71), JSON.stringify(customer.transport.outbox.map((o) => o.text)));
      check('...for that customer, unallocated, the on-order part with its whole quantity short', booked71 && booked71.selected_buyer_id === 345 && booked71.include_unallocated === true && booked71.allow_empty_dealers === true && booked71.lines.length === 2 && booked71.lines[0].part_no === 'CC-3' && booked71.lines[0].shortfall === 3 && booked71.lines[1].part_no === 'EE-5' && booked71.lines.every((l) => l.dealers.length === 0), JSON.stringify(booked71));
      const after71 = customer.transport.outbox.map((o) => `${o.to}: ${o.text || ''}`).join('\n');
      check('...the customer is told it is booked, with the date', /Advance mein book|Booked in advance/.test(after71), after71);
      check('...and the agent is told', customer.transport.outbox.some((o) => o.to === 'sim-919000000712' && /advance order/i.test(o.text || '')), after71);
      check('...and the offer is closed', !adv71.pending(CUST71));

      // A "no" books nothing.
      const d71c = orders.getOrCreateDraft('sim-919000000713', '919000000713');
      orders.addLines(d71c, [{ item: 'FF-6', partNo: 'FF-6', qty: 2, source: 'unavailable', available: 0, mrp: 100 }]);
      d71c.portalCustomer = { buyerId: 346, name: 'Nahi Motors', phone: '9000000798' };
      await customer.requestOrderApproval(d71c, { by: 'Test Agent' }).catch(() => {});
      d71c.status = 'approval';
      const confWas71c = orders.confirm;
      orders.confirm = async () => ({ nothingInStock: true, skipped: d71c.lines });
      customer.isOperator = realIsOperator;
      let decided71 = '';
      try {
        await customer.decideOrder({ from: '919999492550', chatId: 'sim-919999492550' }, { requestId: d71c.id, yes: true }, async (x) => { decided71 = x; }, (en) => en);
      } finally {
        orders.confirm = confWas71c;
        customer.isOperator = opWas71;
      }
      check('with nothing in stock, the approver hears the customer was asked about the ETA', /asked to accept an ETA/.test(decided71), decided71);
      check('...and the offer is standing', Boolean(adv71.pending('919000000798@cloud')));
      const n71 = portal._mockAdvance().length;
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ id: 'wamid.s71-no', from: '919000000798', chatId: '919000000798@cloud', isGroup: false, body: 'nahi', hasMedia: false, mediaType: 'chat' });
      check('"nahi" books nothing, and says so', portal._mockAdvance().length === n71 && /kuch book nahi|nothing has been booked/i.test(customer.transport.outbox.map((o) => o.text || '').join('\n')));
      orders.cancel(d71c);

      // The portal's own ETA date wins over the standard one when it has one.
      portal._setMockEta('GG-7', [{ partNo: 'GG-7', eta: '2099-01-15' }]);
      const eta71 = await adv71.withEta([{ partNo: 'GG-7', qty: 1 }, { partNo: 'HH-8', qty: 1 }]);
      check('ETA: the portal date when it has one, the standard days otherwise', eta71.lines[0].etaDate === '2099-01-15' && eta71.lines[1].etaFromPortal === false && eta71.etaDate === '2099-01-15');
      orders.cancel(d71b);


      // 26 Sep, live: DSC-NH2X reached Prateek sir only - WhatsApp refused
      // Arun sir's and Shad's (131042 template, then 131047) - and the agent
      // was told "Sent for approval" regardless.
      console.log('\n[72] an approval WhatsApp would not deliver is reported to whoever asked');
      const dw72 = require('../src/core/deliveryWatch');
      const cr72 = require('../src/config').creation;
      const apprWas72 = cr72.approvers;
      cr72.approvers = { 919999492550: 'Prateek Sir', 919773900582: 'Arun Sir', 916388059016: 'Shad' };
      try {
        customer.transport.outbox.length = 0;
        await customer.toApprovers('*Discount rule* — DSC-T72', { ref: 'DSC-T72', requesterChat: 'sim-919000000721' });
        const ids72 = Object.fromEntries(customer.transport.outbox.filter((o) => /DSC-T72/.test(o.text)).map((o) => [o.to, o.id]));
        check('(the request went to all three)', Object.keys(ids72).length === 3, JSON.stringify(ids72));
        customer.transport.outbox.length = 0;
        // Shad: the template fails first (not tracked), then the request itself.
        await customer.transport.injectFailure({ id: 'wamid.template-x', to: '916388059016', code: 131042, why: 'Business eligibility payment issue' });
        await customer.transport.injectFailure({ id: ids72['916388059016'], to: '916388059016', code: 131047, why: 'Re-engagement message' });
        await customer.transport.injectFailure({ id: ids72['919773900582'], to: '919773900582', code: 131047, why: 'Re-engagement message' });
        await customer.transport.injectFailure({ id: ids72['919773900582'], to: '919773900582', code: 131047, why: 'Re-engagement message' }); // a repeat
        check('nothing is said while the failures are still coming in', customer.transport.outbox.length === 0);
        await dw72._flushAll(customer);
        const toAgent72 = customer.transport.outbox.filter((o) => /919000000721/.test(o.to || '')).map((o) => o.text);
        const toPrateek72 = customer.transport.outbox.filter((o) => o.to === '919999492550').map((o) => o.text);
        check('the agent who asked gets ONE note naming both who did not get it', toAgent72.length === 1 && /DSC-T72/.test(toAgent72[0]) && /Shad/.test(toAgent72[0]) && /Arun Sir/.test(toAgent72[0]), JSON.stringify(toAgent72));
        check('...saying Prateek sir got it and can approve it - nothing to do', /Prateek Sir/.test(toAgent72[0] || '') && /approve/i.test(toAgent72[0] || '') && /nothing to do|kuch karne ki zaroorat nahi/i.test(toAgent72[0] || ''), toAgent72[0]);
        check('...with the reason: Meta billing, and "Hi" for the 24h window', /currency|payment method/i.test(toAgent72[0] || '') && /Hi/.test(toAgent72[0] || ''), toAgent72[0]);
        check('the Sales Head who got it is not bothered with it', toPrateek72.length === 0, JSON.stringify(toPrateek72));
        check('...and nothing is sent to the ones it could not reach', !customer.transport.outbox.some((o) => o.to === '916388059016' || o.to === '919773900582'));

        // It reached NOBODY: that is the alarm.
        dw72._reset();
        customer.transport.outbox.length = 0;
        await customer.toApprovers('*Discount rule* — DSC-U72', { ref: 'DSC-U72', requesterChat: 'sim-919000000721' });
        const idsU72 = Object.fromEntries(customer.transport.outbox.filter((o) => /DSC-U72/.test(o.text)).map((o) => [o.to, o.id]));
        customer.transport.outbox.length = 0;
        for (const [to, id] of Object.entries(idsU72)) await customer.transport.injectFailure({ id, to, code: 131047, why: 'Re-engagement message' });
        await dw72._flushAll(customer);
        const alarm72 = customer.transport.outbox.filter((o) => /919000000721/.test(o.to || '')).map((o) => o.text).join('\n');
        check('when no Sales Head got it, the agent is warned it must be sent again', /⚠️/.test(alarm72) && /dobara|sent again/i.test(alarm72), alarm72);
        customer.transport.outbox.length = 0;
        await customer.transport.injectFailure({ id: 'wamid.unrelated', to: '919000000999', code: 131047, why: '' });
        await dw72._flushAll(customer);
        check('a failure of any other message warns nobody', customer.transport.outbox.length === 0);
      } finally {
        cr72.approvers = apprWas72;
        dw72._reset();
      }

      // 26 Sep, live: Shad answered DSC-OCDJ with just "ok'" and was told
      // "koi order pending nahi hai"; the discount sat there.
      console.log('\n[73] a Sales Head\'s bare "ok" decides the one request open');
      const cr73 = require('../src/config').creation;
      const apprWas73 = cr73.approvers;
      cr73.approvers = { 916388059016: 'Shad' };
      const d73 = orders.getOrCreateDraft('sim-919000000731', '919000000731');
      orders.addLines(d73, [{ item: 'AA-1', partNo: 'AA-1', qty: 1, source: 'portal', available: 5, mrp: 100 }]);
      d73.portalCustomer = { buyerId: 345, name: 'Bare OK Motors' };
      d73.status = 'approval';
      d73.approvalAskedAt = new Date().toISOString();
      const old73 = orders.getOrCreateDraft('sim-919000000732', '919000000732');
      old73.status = 'approval';
      old73.approvalAskedAt = new Date(Date.now() - 5 * 86400000).toISOString();
      const openWas73 = customer.openApprovals;
      const opWas73 = customer.isOperator;
      const confWas73 = orders.confirm;
      customer.isOperator = realIsOperator;
      try {
        const open73 = customer.openApprovals();
        check('open requests: a fresh order waiting is one', open73.includes(d73.id), JSON.stringify(open73));
        check('...one left unanswered five days ago is not', !open73.includes(old73.id));
        customer.openApprovals = () => [d73.id];
        let punched73 = 0;
        orders.confirm = async () => {
          punched73++;
          return { soNumber: 'SO-73', placed: [{ soNumber: 'SO-73' }], punchedLines: [{ partNo: 'AA-1', qty: 1 }], skipped: [], short: [] };
        };
        customer.transport.outbox.length = 0;
        await customer.transport.injectIncoming({ id: 'wamid.s73', from: '916388059016', chatId: '916388059016@cloud', isGroup: false, body: "ok'", hasMedia: false, mediaType: 'chat' });
        const said73 = customer.transport.outbox.filter((o) => /6388059016/.test(o.to || '')).map((o) => o.text).join('\n');
        check('"ok\'" with one request open approves it', punched73 === 1 && /SO-73/.test(said73), said73);
        check('...and is never answered "no order pending"', !/pending nahi|no order/i.test(said73), said73);

        // A discount is Arun Sir's alone (30 Sep), so it is not among Shad's.
        customer.openApprovals = () => ['DSC-AAAA', 'ORD-9998', 'ORD-9999'];
        customer.transport.outbox.length = 0;
        await customer.transport.injectIncoming({ id: 'wamid.s73b', from: '916388059016', chatId: '916388059016@cloud', isGroup: false, body: 'ok', hasMedia: false, mediaType: 'chat' });
        const ask73 = customer.transport.outbox.filter((o) => /6388059016/.test(o.to || '')).map((o) => o.text).join('\n');
        check('with two open, a bare "ok" decides nothing and asks which', punched73 === 1 && /OK ORD-9998/.test(ask73) && /OK ORD-9999/.test(ask73), ask73);
        check('...and a discount, not his to decide, is not offered to him', !/DSC-AAAA/.test(ask73), ask73);
      } finally {
        customer.openApprovals = openWas73;
        customer.isOperator = opWas73;
        orders.confirm = confWas73;
        cr73.approvers = apprWas73;
        orders.cancel(d73);
        orders.cancel(old73);
      }

      // 26 Sep, founder: "make customer search using only mobile no. not gst
      // or name".
      console.log('\n[74] customers are searched by mobile number only');
      const so74 = require('../src/core/salesOrder');
      const S74 = '919000000741';
      const C74 = 'sim-' + S74;
      config.salesTeamNumbers.push(S74);
      config.customerSearchBy = 'mobile';
      portal.setMockCustomers([
        { id: 265, name: 'Kalra Motors', home_branch_dealer: 23, address: 'Gurgaon, Haryana (IN)', group_name: '', gst_no: '06AABCK1234L1Z5', phone: '9811122233' },
      ]);
      const say74 = async (body) => {
        customer.transport.outbox.length = 0;
        await customer.transport.injectIncoming({ id: 'wamid.s74-' + Math.random(), from: S74, chatId: C74, isGroup: false, body, hasMedia: false, mediaType: 'chat' });
        return customer.transport.outbox.filter((o) => /919000000741/.test(o.to || '')).map((o) => o.text || '').join('\n');
      };
      try {
        so74._resetDirectory();
        check('a GSTIN is not a customer key', so74.readCustomerKey('06AABCK1234L1Z5') === null);
        check('a mobile number is', JSON.stringify(so74.readCustomerKey('9811122233')) === JSON.stringify({ phone: '919811122233' }));
        const byName74 = await say74('search Kalra Motors');
        check('"search Kalra Motors" asks for the mobile number, and finds nobody by name', /mobile number/i.test(byName74) && !/Kalra Motors/.test(byName74.replace(/search Kalra Motors/g, '')), byName74);
        so74._resetDirectory();
        const so74a = await say74('Kalra Motors ka SO bana do');
        check('"Kalra Motors ka SO bana do" asks for the mobile number', /mobile number/i.test(so74a) && !/Which one|Kaunsa/.test(so74a), so74a);
        const gst74 = await say74('06AABCK1234L1Z5');
        check('a GSTIN on its own asks for the mobile number instead', /mobile number/i.test(gst74), gst74);
        so74._resetDirectory();
        const ledger74 = await say74('Kalra Motors ka ledger');
        check('"Kalra Motors ka ledger" asks for the mobile number', /mobile number/i.test(ledger74), ledger74);
        so74._resetDirectory();
        const phone74 = await say74('9811122233');
        check('the mobile number finds the customer and shows the card', /Kalra Motors/.test(phone74), phone74);
      } finally {
        config.customerSearchBy = 'any';
        config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(S74), 1);
        so74._resetDirectory();
      }

      // 28 Sep, founder: "agent say order karna hai 8800556388 so bot understand
      // the msg and start taking order for that customer - not 'ok send
      // customer no.'"; and a customer already known is not asked for again.
      console.log('\n[74a] the desk names the customer in the order itself');
      config.salesTeamNumbers.push(S74);
      try {
        so74._resetDirectory();
        if (orders.findDraft(C74)) orders.cancel(orders.findDraft(C74));
        const o74 = await say74('order karna hai 9811122233');
        check('"order karna hai <number>" does not ask for the number', !/number bhejiye|send the customer/i.test(o74), o74);
        check('...it asks only which of that number\'s accounts', /order kiske liye/i.test(o74) && /Kalra Motors/.test(o74), o74);
        const pick74 = (o74.match(/(\d)\. Kalra Motors/) || [])[1] || '2';
        const p74 = await say74(pick74);
        check('...and the pick starts the order for them, asking for the parts', /Kalra Motors ka order — parts bataiye/.test(p74), p74);
        check('...with Kalra Motors as the customer being ordered for', (so74.activeCustomer(C74) || {}).name === 'Kalra Motors');
        so74._resetDirectory();
        const op74 = await say74('9811122233 ka order punch karo 16510M65L10 2');
        const pp74 = await say74((op74.match(/(\d)\. Kalra Motors/) || [])[1] || '2');
        check('parts in the same message are checked for that customer, not asked for again', /16510M65L10/.test(pp74) && !/parts bataiye/i.test(pp74), pp74);
        if (orders.findDraft(C74)) orders.cancel(orders.findDraft(C74));
        // Just looked up: "order punch karna hai" is for them.
        so74._resetDirectory();
        so74.rememberLookedUp(C74, { id: 265, name: 'Kalra Motors', phone: '9811122233' });
        const k74 = await say74('order punch karna hai');
        check('"order punch karna hai" right after a customer is for that customer — no number asked', /Kalra Motors/.test(k74) && /parts bataiye/.test(k74) && !/number bhejiye\b(?!.*Kisi aur)/.test(k74.replace(/\(Kisi aur[^)]*\)/g, '')), k74);
        so74._resetDirectory();
        const n74 = await say74('order karna hai');
        check('...and with no customer known, whose is asked', /Kis customer ke liye/.test(n74), n74);
        so74._resetDirectory();
        // The same for a discount and for a new account.
        const ds74 = require('../src/core/discountSetup');
        ds74.cancel(C74);
        const d74 = await say74('discount create karna hai 9811122233');
        check('"discount create karna hai <number>" does not ask whose', !/Kis customer ka discount/.test(d74) && /Kalra Motors/.test(d74), d74);
        ds74.cancel(C74);
        require('../src/core/customerCreate').cancel(C74);
        const c74 = await say74('customer bana do 9812345670');
        check('"customer bana do <number>" opens the form for that number, not asking it again', /9812345670 ka account bana rahe hain/.test(c74) && !/WhatsApp number bhejiye/i.test(c74), c74);
        require('../src/core/customerCreate').cancel(C74);
        // 29 Sep, live (Nirmal): a number with no account is ASKED about, and
        // "Ha" opens the account for it.
        so74._resetDirectory();
        const lookupWas74 = portal.lookupCustomer;
        portal.lookupCustomer = async (mob) => (String(mob).endsWith('9812345671') ? { found: false } : lookupWas74.call(portal, mob));
        const q74 = await say74('9812345671').finally(() => (portal.lookupCustomer = lookupWas74));
        check('a number with no account: "open one?" is asked, not "type customer bana do"', /Iska naya account khol dun\? \(haan \/ nahi\)/.test(q74) && !/likhiye/.test(q74), q74);
        const h74 = await say74('Ha');
        check('...and "Ha" opens it for that number', /9812345671 ka account bana rahe hain/.test(h74) && require('../src/core/customerCreate').pending(C74), h74);
        require('../src/core/customerCreate').cancel(C74);
      } finally {
        config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(S74), 1);
        so74._resetDirectory();
        if (orders.findDraft(C74)) orders.cancel(orders.findDraft(C74));
      }

      // 28 Sep, live (7355374975): invoices of a customer, then "ledger" -
      // and the bot asked for the mobile number again.
      console.log('\n[74b] a ledger right after an invoice is for the same customer');
      config.salesTeamNumbers.push(S74);
      try {
        so74._resetDirectory();
        // The mock has two accounts on this number: the desk picks Kalra.
        const which74 = await say74('9811122233 ka invoice');
        const kalra74 = (which74.match(/(\d)\. Kalra Motors/) || [])[1] || '2';
        const inv74 = await say74(kalra74);
        check('the invoice is looked up for Kalra Motors', /Kalra Motors/.test(inv74), which74 + ' || ' + inv74);
        const led74 = await say74('ledger');
        check('"ledger" next is Kalra Motors\' ledger - not "whose ledger?"', /Kalra Motors/.test(led74) && !/Whose ledger|Kiska ledger|mobile number/i.test(led74), led74);
        const inv74b = await say74('invoice bhejo');
        check('...and "invoice bhejo" after that is theirs too', /Kalra Motors/.test(inv74b) && !/Whose invoice|Kiska invoice/i.test(inv74b), inv74b);
        so74._resetDirectory();
        const cold74 = await say74('ledger');
        check('with nobody asked about, "ledger" still asks whose', /Whose ledger|Kiska ledger/i.test(cold74), cold74);
        // Same day, same number: "9122781913. Is customer ke liye".
        const k74 = (x) => JSON.stringify(so74.readCustomerKey(x));
        check('"9811122233. Is customer ke liye" names the customer', k74('9811122233. Is customer ke liye') === JSON.stringify({ phone: '919811122233' }));
        check('..."9811122233 ke liye" and "9811122233 for this customer" too', k74('9811122233 ke liye') === k74('9811122233') && k74('9811122233 for this customer') === k74('9811122233'));
        check('..."9811122233 ka ledger" is not just a number', so74.readCustomerKey('9811122233 ka ledger') === null);
        // "Kiska invoice?" left open, then an order: the number is the order's.
        so74._resetDirectory();
        await say74('invoice dedo');
        so74.holdItems(C74, [{ partNo: '16510M68K00', qty: 1 }]);
        so74.orderAsked(C74);
        const ord74 = await say74('9811122233');
        check('after the desk moved on to an order, the number is not taken as the invoice ask', !/latest invoices|linked to Odoo|invoice/i.test(ord74), ord74);
      } finally {
        config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(S74), 1);
        so74._resetDirectory();
      }

      // 26 Sep, live: Houseneed (ACCOUNT 227) had its discount rule written to
      // DEALER 227 - Dhakad Car Decor. Houseneed's dealer is 3340.
      console.log('\n[75] discount rules go to the customer\'s DEALER id, never its account id');
      {
        portal._resetDealerCache();
        portal._setMockDealerFor(227, { dealerId: 3340, dealerName: 'Houseneed Doorstep Services Private Limited', odooPartnerId: 1696, accountId: 227, accountName: 'Houseneed Doorstep Services Private Limited' });
        portal._setMockDealerFor(9999, { dealerId: null, accountId: 9999, why: 'no dealer record carries Odoo partner 4242' });
        portal._setMockDiscountRules([
          { rule_id: 1, rule_type: 'BRAND', brand: 'MARUTI', dealer_id: 227, discount_mode: 'PERCENT', discount_value: 12, approval_status: 'APPROVED', is_active: true, rule_name: 'Dhakad MARUTI 12%' },
          { rule_id: 2, rule_type: 'BRAND', brand: 'TATA', dealer_id: 3340, discount_mode: 'PERCENT', discount_value: 7, approval_status: 'APPROVED', is_active: true, rule_name: 'Houseneed TATA 7%' },
        ]);
        const disc75 = await portal.activeDiscounts(227);
        check("a customer's discounts are the ones on its DEALER (3340), not on dealer 227", disc75.length === 1 && /TATA/i.test(JSON.stringify(disc75)), JSON.stringify(disc75));

        const made75 = await customer.createDiscountFor({ id: 'DSC-T75', rule: { kind: 'brand', target: 'MARUTI SUZUKI', value: 15, minQty: 1, days: 30, ruleName: 'x' }, customer: 'Houseneed Doorstep Services Private Limited', dealerId: 227, by: 'Shubham' });
        const rule75 = (await portal.listDiscountRules()).find((r) => r.rule_metadata && r.rule_metadata.requestId === 'DSC-T75');
        check('a request filed with the account id in dealerId (before the fix) is created on dealer 3340', made75.ok && rule75 && rule75.dealer_id === 3340, JSON.stringify(rule75));
        check('...and the rule says which account and Odoo partner it was resolved from', rule75 && rule75.rule_metadata.account_id === 227 && rule75.rule_metadata.odoo_partner_id === 1696);

        const made75b = await customer.createDiscountFor({ id: 'DSC-T75B', rule: { kind: 'brand', target: 'MARUTI', value: 10, minQty: 1, days: 30, ruleName: 'y' }, customer: 'Nolink Motors', accountId: 9999, odooPartnerId: null, by: 'Shubham' });
        check('an account with no single dealer gets no rule at all, and says why', !made75b.ok && /no dealer record/.test(made75b.why || ''), JSON.stringify(made75b));

        const card75 = await require('../src/core/salesOrder').customerCard({ id: 227, name: 'Houseneed Doorstep Services Private Limited', credit_limit: 100000 }, (en) => en);
        check('the card shows no account or dealer id (founder, 15 Oct)', !/Account id|Dealer id/.test(card75), card75);
        const ds75 = require('../src/core/discountSetup');
        const rej75 = ds75.activeRules([{ rule_id: 9, rule_type: 'BRAND', brand: 'MARUTI', dealer_id: 227, discount_mode: 'PERCENT', discount_value: 15, approval_status: 'REJECTED', is_active: true, rule_metadata: { source: 'whatsapp-bot' } }], 227);
        check("a bot rule REJECTED on the portal gives no discount", rej75.length === 0, JSON.stringify(rej75));
        portal._resetDealerCache();
        portal._setMockDiscountRules([]);
      }

      // 30 Sep, founder: "order punch direct when customer has no due balance
      // ... due balance ... gentle remainder ... hold the order until payment
      // received ... loss billing ... approval to prateek sir ... only then punch".
      console.log('\n[76] no due: punched directly; loss billing waits for Prateek Sir; held orders go on once paid');
      {
        const loss = require('../src/core/lossBilling');
        const payments = require('../src/core/payments');
        const cfgLB = config.lossBilling;
        const lbWas = { approvers: cfgLB.approvers, inc: cfgLB.costIncludesGst };
        const apprWas76 = config.creation.approvers;
        const onWas76 = config.dealerPortal.confirmEnabled;
        const PRATEEK76 = '919800000761';
        const SHAD76 = '919800000762';
        cfgLB.approvers = { [PRATEEK76]: 'Prateek Sir' };
        cfgLB.costIncludesGst = false;
        config.creation.approvers = { [SHAD76]: 'Shad', [PRATEEK76]: 'Prateek Sir' };
        config.dealerPortal.confirmEnabled = true;
        const toNum76 = (n) => customer.transport.outbox.filter((o) => String(o.to || '').indexOf(n) >= 0).map((o) => o.text || o.caption || '').join('\n---\n');
        try {
          // The rule itself: ex-GST selling price against our cost.
          const l1 = { partNo: 'X1', qty: 2, rate: 118, taxPercent: 18, _raw: { price: 118, allocations: [{ qty: 2, base_price: 120 }] } };
          const l2 = { partNo: 'X2', qty: 1, rate: 236, taxPercent: 18, _raw: { price: 236, allocations: [{ qty: 1, base_price: 150 }] } };
          const c76 = loss.check([l1, l2]);
          check('a line selling at ₹100 ex-GST against a ₹120 cost is a loss of ₹20 a piece; one above cost is not', c76 && c76.lines.length === 1 && c76.lines[0].partNo === 'X1' && c76.lines[0].lossUnit === 20 && c76.total === 40, JSON.stringify(c76));
          check('a line with no cost from the portal is never called a loss', loss.check([{ partNo: 'X3', qty: 1, rate: 10, _raw: { price: 10 } }]) === null);
          cfgLB.costIncludesGst = true;
          check('LOSS_COST_INCLUDES_GST compares incl. GST (₹118 vs ₹120 is still a loss)', loss.check([l1]) && loss.check([l1]).lines[0].lossUnit === 2);
          cfgLB.costIncludesGst = false;

          // A stock row whose cost is above what this customer pays.
          portal.setMockStock([
            { part_no: 'LOSS-76', name: 'Loss Part', quantity: 10, price: 900, mrp: 1000, cost: 900, vendor: 'Northend' },
            { part_no: 'GAIN-76', name: 'Gain Part', quantity: 10, price: 300, mrp: 1000, cost: 300, vendor: 'Northend' },
          ]);
          portal.setMockCustomers([{ id: 7601, name: 'Loss Motors', phone: '9000007601', balance: 0 }, { id: 7602, name: 'Due Motors', phone: '9000007602', balance: 5000 }]);
          const mkOrder = (id, part, pc, chat) => {
            const o = { id, chatId: chat, status: 'draft', lines: [{ item: part, partNo: part, requested: part, qty: 2, available: 2, source: 'stock' }], portalCustomer: pc, createdAt: new Date().toISOString(), quotedAt: new Date().toISOString() };
            store.orders().push(o);
            store.save();
            return o;
          };
          const LM = { buyerId: 7601, name: 'Loss Motors', phone: '9000007601' };

          const gain = mkOrder('ORD-7601', 'GAIN-76', LM, '919000007601@cloud');
          const rg = await orders.confirm(gain);
          check('no due and no loss: the order is punched straight away, no approval asked', !!rg.soNumber && gain.status === 'confirmed' && !toNum76(PRATEEK76) && !toNum76(SHAD76), JSON.stringify(rg));

          customer.transport.outbox.length = 0;
          const lo = mkOrder('ORD-7602', 'LOSS-76', LM, '919000007601@cloud');
          const rl = await orders.confirm(lo);
          check('a line sold below our cost is NOT punched: confirm answers loss', !!rl.loss && !rl.soNumber && lo.status === 'draft' && rl.loss.lines[0].partNo === 'LOSS-76', JSON.stringify(rl));
          // Founder, 12 Oct: loss billing goes to the Dealer Portal for approval
          // (core/lossPortal) — the portal's own loss lines and prices, Prateek
          // Sir only told — and is punched once the portal approves it.
          {
            const lp76 = require('../src/core/lossPortal');
            const confirmWas76 = orders.confirm, reqWas76 = portal.requestLossApproval, stWas76 = portal.lossApprovalStatus;
            const lpo = mkOrder('ORD-7610', 'LOSS-76', LM, '919000007601@cloud');
            let n76 = 0;
            orders.confirm = async (o) => {
              if (++n76 === 1) throw Object.assign(new Error('HTTP 400 LOSS_BILLING_DETECTED'), { code: 'LOSS_BILLING_DETECTED', body: { detail: { details: [{ part_no: 'LOSS-76', quantity: 2, sale_unit_price_gross: 880, sale_unit_price_net: 745.76 }] } } });
              o.soNumber = 'SO-LP76';
              return { soNumber: 'SO-LP76' };
            };
            const asked76 = [];
            portal.requestLossApproval = async (b) => (asked76.push(b), { request_number: 'APR-76' });
            let st76 = 'PENDING';
            portal.lossApprovalStatus = async () => ({ status: st76 });
            customer.transport.outbox.length = 0;
            const sentP = await customer.requestOrderApproval(lpo, { loss: rl.loss, by: 'Ronak' });
            const prP = toNum76(PRATEEK76);
            check('loss billing: the portal\'s own loss lines go to POST /finance/approval-requests for that customer', sentP === 1 && asked76[0] && asked76[0].dealerId === 7601 && asked76[0].lines[0].part_no === 'LOSS-76' && asked76[0].lines[0].unit_price === 880 && lpo.status === 'lossPortal', JSON.stringify(asked76));
            check('...Prateek Sir is only told (no OK asked)', /sent to the Dealer Portal for approval/.test(prP) && /APR-76/.test(prP) && !/OK ORD-7610/.test(prP), prP);
            check('...whoever placed it hears where it went', /Finance Department/.test(customer.lossSaid(lpo, (en) => en)));
            check('the request carries the order itself (order_payload), so the portal can create it', asked76[0] && asked76[0].orderPayload && asked76[0].orderPayload.mock === true, JSON.stringify(asked76[0] && asked76[0].orderPayload));
            // Founder, 30 Oct: the in-stock part goes for loss billing, and the part with
            // no stock is offered as an advance order at once — once, never for an -ADV order.
            {
              const offWas = customer.offerEta; const offered = []; const cfWas = orders.confirm;
              orders.confirm = async () => { throw Object.assign(new Error('HTTP 400 LOSS_BILLING_DETECTED'), { code: 'LOSS_BILLING_DETECTED', body: { detail: { details: [{ part_no: 'LOSS-76', quantity: 2, sale_unit_price_gross: 880, sale_unit_price_net: 745.76 }] } } }); };
              customer.offerEta = async (o, res) => (offered.push({ id: o.id, parts: require('../src/core/advanceOrders').notPunched(o, res).map((l) => l.partNo + 'x' + l.qty) }), { consentAsked: true });
              const mix = mkOrder('ORD-7620', 'LOSS-76', LM, '919000007601@cloud');
              mix.lines.push({ item: 'NOSTK-76', partNo: 'NOSTK-76', requested: 'NOSTK-76', qty: 3, available: 0, source: 'unavailable' });
              await customer.requestOrderApproval(mix, { loss: rl.loss, by: 'Ronak' });
              await customer.requestOrderApproval(mix, { loss: rl.loss, by: 'Ronak' });
              const adv = mkOrder('ORD-7621-ADV', 'LOSS-76', LM, '919000007601@cloud'); adv.advance = { of: 'ORD-7621' };
              adv.lines.push({ item: 'NOSTK-77', partNo: 'NOSTK-77', qty: 1, available: 0, source: 'unavailable' });
              await customer.requestOrderApproval(adv, { loss: rl.loss, by: 'Ronak' });
              customer.offerEta = offWas; orders.confirm = cfWas;
              for (const id of ['ORD-7620', 'ORD-7621-ADV']) { const i = store.orders().findIndex((x) => x.id === id); if (i >= 0) store.orders().splice(i, 1); }
              store.save();
            {
              // Founder, 30 Oct: an email the portal would refuse is caught when it is given, with the fix in one line.
              const em = require('../src/core/customerCreate').emailProblem;
              // Founder, 30 Oct: the Super Admin edits a waiting customer request; the approver's message ends with the edit, in plain text.
              {
                const cc = require('../src/core/customerCreate');
                cc.park({ chatId: '919000000099@cloud', byName: 'Dinesh', answers: { requestId: 'WA-EDIT99', kind: 'customer', name: 'EDIT FIRM', phone: '919990000099', email: 'edit.@gmail.com', city: 'Noida', pin: '201301', creditLimit: 50000, collectionDays: 15 } });
                const bad = cc.editFields('WA-EDIT99', { email: 'edit.@gmail.com2' }, 'Super Admin');
                const bad2 = cc.editFields('WA-EDIT99', { phone: '919990000011' }, 'Super Admin');
                const ok = cc.editFields('WA-EDIT99', { email: 'edit@gmail.com', creditLimit: '75,000' }, 'Super Admin');
                const txt = cc.summary(cc.parked('WA-EDIT99'), (en) => en);
                check('super admin edit: a bad email or an identity field is refused; a good change is kept and listed at the end, not in bold', bad.ok === false && bad2.ok === false && ok.ok === true && cc.parked('WA-EDIT99').answers.creditLimit === 75000 && /Edited info[\s\S]*Email: edit\.@gmail\.com → edit@gmail\.com[\s\S]*Credit limit: 50000 → 75000\s*$/.test(txt) && !/\*[^*\n]*Edited info/.test(txt), JSON.stringify({ bad, bad2, ok, tail: txt.slice(-220) }));
                check('...and putting a value back removes it from the list', cc.editFields('WA-EDIT99', { creditLimit: '50000' }, 'x').ok === true && !/Credit limit: 50000 →/.test(cc.summary(cc.parked('WA-EDIT99'), (en) => en)));
                cc.unpark('WA-EDIT99');
              }
              // Founder, 30 Oct: the dashboard sends ONE open approval again (customer.resendOne).
              const r1 = await customer.resendOne('ORD-1');
              const r2 = await customer.resendOne('WA-NOSUCH99');
              check('resend one approval: only a creation/discount request that is still open can be sent again', r1.ok === false && /customer-creation or discount/.test(r1.why) && r2.ok === false && /not waiting/.test(r2.why), JSON.stringify([r1, r2]));
              check('email check: a dot before the @ is refused with the fixed address; a good email passes', /carigariautomobil@gmail.com/.test(em('carigariautomobil.@gmail.com') || '') && /gmail.com/.test(em('abc@gmial.com') || '') && /@/.test(em('abc.gmail.com') || '') && em('ok.name+1@gmail.com') === null && em('sales@car-trends.co.in') === null, JSON.stringify([em('carigariautomobil.@gmail.com'), em('abc@gmial.com')]));
            }
              check('loss billing with a part not in stock: that part is offered as an advance order at once, once only, never for an advance order', offered.length === 1 && offered[0].id === 'ORD-7620' && offered[0].parts.join() === 'NOSTK-76x3' && mix.status === 'lossPortal', JSON.stringify({ offered, st: mix.status }));
            }
            st76 = 'APPROVED';
            const realMade76 = portal.punchedAlready;
            let n76p = 0;
            portal.punchedAlready = async () => (++n76p === 1 ? null : '7610');
            await lp76.poll(customer);
            check('approved, the order not on the portal yet: waited for, never punched by the bot', lpo.status === 'lossPortal' && !lpo.soNumber && n76 === 1);
            await lp76.poll(customer);
            portal.punchedAlready = realMade76;
            check('...then the order the portal created is taken, and the customer told its number, never the loss', lpo.soNumber === '7610' && lpo.status === 'confirmed' && /order place ho gaya|order is placed/i.test(toNum76('919000007601')) && /Order 7610/.test(toNum76('919000007601')) && !/loss billing/i.test(toNum76('919000007601')), toNum76('919000007601'));
            // 19 Oct (founder): credit control is checked BEFORE the loss request
            // goes; a customer the punch would be refused for is held, not sent.
            {
              const lph = mkOrder('ORD-7611', 'LOSS-76', LM, '919000007601@cloud');
              n76 = 0;
              asked76.length = 0;
              portal._setMockCredit({ allowed: false, block_reasons: ['CREDIT_LIMIT_EXCEEDED'], credit_limit: 100000, available_credit_after_pdc: 2000, credit_limit_blocked: true, credit_days: 1 });
              const rh = await lp76.submit(customer, lph, { loss: rl.loss });
              check('credit control would refuse the punch: the loss request is held, not sent', rh.held === true && rh.sent === false && asked76.length === 0 && /credit control/.test(rh.why) && /credit limit/i.test(rh.why), JSON.stringify(rh));
              portal._setMockCredit(null);
            }
            orders.confirm = confirmWas76;
            portal.requestLossApproval = reqWas76;
            portal.lossApprovalStatus = stWas76;
          }
          // The WhatsApp approval stays as the fallback when the portal will not take it.
          process.env.LOSS_PORTAL = 'false';
          const sentL = await customer.requestOrderApproval(lo, { loss: rl.loss });
          const pr76 = toNum76(PRATEEK76);
          check('...it goes to Prateek Sir only, as a loss billing approval with the loss spelt out', sentL === 1 && /Loss billing approval\* — ORD-7602/.test(pr76) && /LOSS-76 × 2/.test(pr76) && /vs cost ₹900/.test(pr76) && /total loss/.test(pr76) && /OK ORD-7602/.test(pr76) && !toNum76(SHAD76), pr76);

          const say76 = async (from, body) => {
            customer.transport.outbox.length = 0;
            await customer.transport.injectIncoming({ from, chatId: from + '@cloud', isGroup: false, body, hasMedia: false, mediaType: 'text' });
            return toNum76(from);
          };
          const shad76 = await say76(SHAD76, 'OK ORD-7602');
          check('a Sales Head who is not the loss approver cannot pass it', /only Prateek Sir|sirf Prateek Sir/.test(shad76) && lo.status === 'approval', shad76);
          const ok76 = await say76(PRATEEK76, 'OK ORD-7602');
          check("Prateek Sir's OK punches it on the portal", lo.status === 'confirmed' && !!lo.soNumber && /Placed|Place ho gaya/.test(ok76), ok76);

          const lo2 = mkOrder('ORD-7603', 'LOSS-76', LM, '919000007601@cloud');
          const rl2 = await orders.confirm(lo2);
          await customer.requestOrderApproval(lo2, { loss: rl2.loss });
          customer.transport.outbox.length = 0;
          await customer.transport.injectIncoming({ from: PRATEEK76, chatId: PRATEEK76 + '@cloud', isGroup: false, body: 'NO ORD-7603', hasMedia: false, mediaType: 'text' });
          const toCust76 = toNum76('919000007601');
          check('his NO: nothing is punched, and the customer is told', lo2.status === 'rejected' && !lo2.soNumber && /not approved|approve nahi/.test(toCust76), toCust76);
          check('...and never hears about cost or loss', !/cost|loss|margin/i.test(toCust76), toCust76);
          delete process.env.LOSS_PORTAL;

          // A DUE: held, a gentle reminder, released once the portal shows it paid.
          const DM = { buyerId: 7602, name: 'Due Motors', phone: '9000007602' };
          const due76 = mkOrder('ORD-7604', 'GAIN-76', DM, '919000007602@cloud');
          const hold76 = await customer.holdForPayment(due76, DM);
          check('a customer who owes Rs.5,000 has the order held, not punched', !!hold76 && due76.status === 'awaitingPayment' && !due76.soNumber);
          const gentle76 = customer.gentleDueText(DM, hold76, (en) => en);
          check('...with a gentle reminder: thanks first, the amount, and that the order goes ahead once paid', /Thank you for your order/.test(gentle76) && /gentle reminder/.test(gentle76) && /Rs\.5,000/.test(gentle76) && /goes ahead the moment the payment is received/.test(gentle76), gentle76);
          const agentHold76 = mkOrder('ORD-7605', 'GAIN-76', DM, '919000000999@cloud');
          customer.transport.outbox.length = 0;
          await customer.holdForPayment(agentHold76, DM, { customerPhone: '919000007602', agent: 'Rohit' });
          const toDue76 = toNum76('919000007602');
          check("on an agent's order the customer gets the gentle reminder too", /gentle reminder|vinamra yaad-dihani/.test(toDue76) && /Rohit/.test(toDue76), toDue76);
          check('the payment request lives a month, not the day other chat state gets', payments.find(due76.paymentId) && require('../src/core/chatState').MAX_AGE_MS < 30 * 86400000);

          check('still owing: the watcher keeps it held', (await customer.checkHeldOrders()) === 0 && due76.status === 'awaitingPayment');
          portal.setMockCustomers([{ id: 7601, name: 'Loss Motors', phone: '9000007601', balance: 0 }, { id: 7602, name: 'Due Motors', phone: '9000007602', balance: 0 }]);
          // Held for two days: paid late, it still goes on (not "quote expired").
          due76.quotedAt = new Date(Date.now() - 2 * 86400000).toISOString();
          agentHold76.status = 'cancelled';
          customer.transport.outbox.length = 0;
          const rel76 = await customer.checkHeldOrders();
          const relMsg76 = toNum76('919000007602');
          check('paid on the portal: the held order is punched by itself, even two days later', rel76 === 1 && due76.status === 'confirmed' && !!due76.soNumber, JSON.stringify({ rel76, status: due76.status }));
          check('...and the customer is thanked and given the order number', /payment is received|payment mil gaya/.test(relMsg76) && /order no\./.test(relMsg76), relMsg76);
          check('...and the payment request is marked settled', payments.find(due76.paymentId).status === 'settled');
          // 30 Sep, founder: an agent done with one customer says hi to start on
          // another - "context refresh start with no previous context" (Ujjwal's
          // log: after "Hii", "Ledger" still sent ujjwal test 1's).
          console.log('\n[77] a staff member saying hi starts fresh; a named customer wins; English orders and "2 quantity"');
          {
            const S77 = '919000000771';
            const C77 = 'sim-' + S77;
            const so77 = require('../src/core/salesOrder');
            const cs77 = require('../src/core/chatState');
            const staff77 = require('../src/agent/staff');
            const searchWas77 = config.customerSearchBy;
            config.salesTeamNumbers.push(S77);
            config.customerSearchBy = 'any';
            portal.setMockCustomers([
              { id: 265, name: 'Kalra Motors', home_branch_dealer: 23, address: 'Gurgaon, Haryana (IN)', gst_no: '06AABCK1234L1Z5', phone: '9811122233', balance: 0 },
              { id: 777, name: 'Old Motors', home_branch_dealer: 23, address: 'Delhi (IN)', phone: '9811100077', balance: 0 },
            ]);
            const say77 = async (body) => {
              customer.transport.outbox.length = 0;
              await customer.transport.injectIncoming({ id: 'wamid.s77-' + Math.random(), from: S77, chatId: C77, isGroup: false, body, hasMedia: false, mediaType: 'text' });
              return customer.transport.outbox.filter((o) => String(o.to || '').indexOf(S77) >= 0).map((o) => o.text || o.caption || '').join('\n');
            };
            const onOld77 = () => cs77.slot('sales.session').set(C77, { stage: 'active', customer: { buyerId: 777, name: 'Old Motors' }, at: Date.now() });
            try {
              onOld77();
              cs77.slot('askQty.pending').set(C77, { items: [{ item: '8906105000797' }], at: Date.now() });
              const cart77 = { id: 'ORD-7701', chatId: C77, status: 'draft', lines: [{ item: 'BP-1001', partNo: 'BP-1001', qty: 1 }], portalCustomer: { buyerId: 777, name: 'Old Motors' }, createdAt: new Date().toISOString() };
              store.orders().push(cart77);
              const thread77 = staff77.threadOf(C77);
              const rev77 = require('../src/core/soReview');
              rev77.open(C77, { orderIds: ['1630'], phone: S77, customerName: 'Mehta Auto Store' });
              require('../src/core/creditNotes').saveForm(C77, { step: 'bill', customer: { name: 'Old Motors' }, bill: null, reason: null, amount: null, options: null });
              const hi77 = await say77('Hii');
              check('...a credit note request in progress is closed by the hi too, and named', !require('../src/core/creditNotes').formFor(C77) && /credit note request for Old Motors/.test(hi77), hi77);
              // Founder, 30 Sep and again 5 Oct: "on hi bot start fresh with fresh context".
              check('"Hii" from an agent: greeted, told what was closed, asked which customer now', /Old Motors/.test(hi77) && /cart of 1 item/.test(hi77) && /Naya shuru karte hain|Starting fresh/.test(hi77), hi77);
              check('...and a draft SO waiting on "Sahi hai?" is left as punched, its question closed', !rev77.get(C77) && /SO 1630 left as punched/.test(hi77), hi77);
              // Ronak, 30 Sep: SO 1630 waiting, another customer picked, then "Nhi".
              rev77.open(C77, { orderIds: ['1631'], phone: S77, customerName: 'Mehta Auto Store' });
              cs77.slot('sales.session').set(C77, { stage: 'active', customer: { buyerId: 8366, name: 'Customer Testing' }, at: Date.now() });
              const nhi77 = await say77('Nhi');
              check('with another customer in hand, "Nhi" is not an answer to the old draft SO - nothing is cancelled', !!rev77.get(C77) && !/cancel/i.test(nhi77), nhi77);
              rev77.clear(C77);
              cs77.slot('sales.session').delete(C77);
              check('...the customer in hand, the pending quantity ask and the cart are gone', !so77.activeCustomer(C77) && !cs77.slot('askQty.pending').get(C77) && cart77.status === 'cancelled');
              check("...and the staff agent's conversation starts a new thread", staff77.threadOf(C77) !== thread77 && /#\d+$/.test(staff77.threadOf(C77)), staff77.threadOf(C77));
              const led77 = await say77('Ledger');
              check('after hi, "Ledger" asks whose - not the old customer\'s', /Whose ledger|Kiska ledger/i.test(led77) && !/Old Motors/.test(led77), led77);

              onOld77();
              const named77 = await say77('Give me ledger of Kalra Motors');
              check('"Give me ledger of Kalra Motors" is Kalra\'s, though Old Motors was in hand', /Kalra Motors/.test(named77) && !/Old Motors/.test(named77), named77);
              // 29 Sep, live, Krishna Kumar: "Khanna Motors ⏎ Ledger" sent the
              // ledger of the customer looked at a minute before.
              onOld77();
              const lines77 = await say77('Kalra Motors\nLedger');
              check('"Kalra Motors ⏎ Ledger" (name on its own line) is Kalra\'s, not the one in hand', /Kalra Motors/.test(lines77) && !/Old Motors/.test(lines77), lines77);
              onOld77();
              const plain77 = await say77('Kalra Motors ledger');
              check('"Kalra Motors ledger" (no "ka") is Kalra\'s', /Kalra Motors/.test(plain77) && !/Old Motors/.test(plain77), plain77);
              onOld77();
              const none77 = await say77('Khanna Motors ledger');
              check('a named customer who is not found is asked about - the one in hand gets nothing', !/Old Motors/.test(none77) && /Khanna Motors/.test(none77) && /Whose ledger|Kiska ledger/i.test(none77), none77);
              // 29 Sep, live: four Rakesh Motors listed, "ledger" sent Raju Motors'.
              onOld77();
              cs77.slot('sales.session').set(C77, {
                stage: 'choose',
                candidates: [
                  { id: 265, name: 'Kalra Motors', phone: '9811122233' },
                  { id: 778, name: 'Kalra Motors Two', phone: '9811100078' },
                ],
                items: null,
                at: Date.now(),
              });
              const pick77 = await say77('ledger');
              check('"ledger" with a "which one?" list open asks which one again - nobody\'s ledger is sent', /Which one|Kaunsa wala/i.test(pick77) && !/— ledger|Old Motors/.test(pick77), pick77);
              const picked77 = await say77('1');
              check('...and the pick then gets that customer\'s ledger', /Kalra Motors - owes|Kalra Motors.*ledger/i.test(picked77) && !/Old Motors|Which one/i.test(picked77), picked77);
              cs77.slot('sales.session').delete(C77);
              cs77.slot('sales.session').delete(C77);
              cs77.slot('sales.lookedUp').delete(C77);
              const eng77 = await say77('I want to order');
              check('"I want to order" asks which customer - it is not looked up as a part', /Which customer|Kis customer/i.test(eng77) && !/Stock check/i.test(eng77), eng77);

              // 30 Sep, live, Shubham Maurya (with Gemini down, the desk alone):
              // "Ladger of M/S Kumar Moters", "Kalra motor", "Lucky autospare".
              portal.setMockCustomers([
                { id: 265, name: 'Kalra Motors', home_branch_dealer: 23, address: 'Gurgaon, Haryana (IN)', gst_no: '06AABCK1234L1Z5', phone: '9811122233', balance: 0 },
                { id: 778, name: 'Lucky Auto Spare Parts', home_branch_dealer: 23, address: 'Delhi (IN)', phone: '9811100078', balance: 0 },
              ]);
              await say77('hi');
              const lad77 = await say77('Ladger of Kalra Motors');
              check('"Ladger of Kalra Motors" (misspelt) is Kalra\'s ledger, not "didn\'t get that"', /Kalra Motors/.test(lad77) && !/didn't get that|samajh nahi/i.test(lad77), lad77);
              await say77('hi');
              const bare77 = await say77('Kalra motor');
              check('"Kalra motor" on its own finds Kalra Motors', /Kalra Motors/.test(bare77) && !/didn't get that/i.test(bare77), bare77);
              await say77('hi');
              const lucky77 = await say77('Lucky autospare');
              check('"Lucky autospare" finds Lucky Auto Spare Parts', /Lucky Auto Spare Parts/.test(lucky77), lucky77);
              await say77('hi');
              const bal77 = await say77('check balance');
              check('"check balance" with nobody in hand asks whose - not "no customer called balance"', !/called "balance"|naam se koi/i.test(bal77) && /Whose ledger|Kiska ledger/i.test(bal77), bal77);
              const vo77 = require('../src/core/voiceOrder');
              check('"Haaaaan", "Hnnn", "Ofcourse", "okkk" are a yes; "nahiii" a no', ['Haaaaan', 'Hnnn', 'Ofcourse', 'okkk'].every((x) => vo77.readAnswer(x) === 'yes') && vo77.readAnswer('nahiii') === 'no');
              await say77('hi');
              await say77('customer create karna hai');
              const form77 = await say77('9811122233 iska discount setup karna hai');
              check('a discount asked for while the account form waits sets the form aside (kept) - not "already registered"', !require('../src/core/customerCreate').pending(C77) && Boolean(require('../src/core/customerCreate').paused(C77)) && !/pehle se hamare paas registered|already registered/i.test(form77), form77);
              require('../src/core/discountSetup').cancel(C77);
              const back77 = await say77('rehne do');
              check('...and once the discount is done or dropped, the form comes back at the question it stopped on', Boolean(require('../src/core/customerCreate').pending(C77)) && /form phir se chalu|Back to the new customer form/.test(back77), back77);
              require('../src/core/customerCreate').cancel(C77);

              // Every ledger PDF showed twice in the chat log (30 Sep, live).
              {
                const cl77 = require('../src/core/chatLog');
                const outWas77 = cl77.outgoing;
                let logged77 = 0;
                cl77.outgoing = () => { logged77++; };
                try {
                  const bot77 = { transport: require('../src/wa/transport')._watched({ async sendDocument() { return 'wamid.x'; } }, 'customer') };
                  staff77._tapFiles(bot77);
                  await bot77.transport.sendDocument('x@cloud', Buffer.from('a'), 'Ledger.pdf', 'application/pdf', 'cap');
                  check('a file sent through the staff tap is logged once, and still counted as sent', logged77 === 1 && bot77._filesSent.get('x@cloud').length === 1, String(logged77));
                } finally {
                  cl77.outgoing = outWas77;
                }
              }

              // 30 Sep, founder: "change credit day with collection days".
              {
                const mockWas77 = portal._setMockCredit;
                portal._setMockCredit({ account_id: 265, credit_days: 1, collection_days: 15, credit_limit: 100000 });
                const card77 = await so77.customerCard({ id: 265, name: 'Kalra Motors', credit_limit: 100000, credit_days: 1 }, (en) => en);
                const brief77 = await so77.customerBrief({ id: 265, name: 'Kalra Motors', credit_limit: 100000, credit_days: 1 });
                const led77b = await require('../src/core/customerLookup')._ledgerFor({ id: 265, name: 'Kalra Motors', balance: 0, credit_limit: 100000, credit_days: 1 }, (en) => en).catch((e) => 'ERR ' + e.message);
                check('the card, the brief and the ledger summary show COLLECTION days, not "1 day(s)"', /Credit limit: ₹1,00,000/.test(card77) && /Collection days: 15/.test(card77) && /Credit ₹1,00,000 \/ collection 15 days/.test(brief77) && /collection 15 days/.test(led77b) && !/1 day\(s\)|\/ 1 day\b/.test(card77 + brief77 + led77b), card77 + ' || ' + brief77 + ' || ' + led77b);
                portal._setMockCredit(null);
                void mockWas77;
              }

              const q77 = require('../src/core/askQty');
              check('"2 quantity", "Quantity 2" and "Then 1 quantity" are quantities', JSON.stringify([q77.readAnswer('2 quantity', 1), q77.readAnswer('Quantity 2', 1), q77.readAnswer('Then 1 quantity', 1)]) === '[[2],[2],[1]]');
              const ai77 = require('../src/core/ai');
              check('a barcode part number with "Quantity 2" under it is that part x2', JSON.stringify(ai77.parseLinesBlock('8906105000797\n\nQuantity 2')) === JSON.stringify([{ item: '8906105000797', qty: 2, price: null }]));
              check('...but a mobile number with a number under it is not a part', ai77.parseLinesBlock('9811122233\n2').length === 0);
            } finally {
              config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(S77), 1);
              config.customerSearchBy = searchWas77;
              cs77.slot('sales.session').delete(C77);
            }
          }
          // 30 Sep, founder: "bot unable to take parts from photo" - Gemini at
          // 402 (credit used up), and nothing behind it. The text the local
          // reader got from Shubham Maurya's two photos, as it came out.
          console.log('\n[78] with Gemini down, a photo is read on this machine: a stock sheet and a Maruti label');
          {
            const ocr78 = require('../src/core/ocr');
            const sheet78 = [
              'PART NO Name ~ [stock |~',
              '13780M72R00 Air Filter| | Maruti 144',
              '13780M68P01 Air Filter| | Maruti 125',
              '13780M82PS0 Air Filter| | Maruti 16',
              '13780M68PAD Air Filter | | Marut 1',
              '13780M50R00 Air Filter| | Maruti 10°',
            ].join('\n');
            const s78 = ocr78.linesFrom(sheet78);
            check('a stock sheet: every part number, and the STOCK column is not taken as a quantity', s78.length === 5 && s78.every((l) => l.qty === 1 && l.qtyMissing) && s78[0].item === '13780M72R00' && s78[4].item === '13780M50R00', JSON.stringify(s78));
            const label78 = [
              '§ S$ maruT Suzy | I\'S', 'GENUINE PARTS & ACCESSO ]', 'Cd 13700 m 7280p = N\\', '| G.FLOOR CLEANER ASSY, AIR =', '| 4 ary 4 Unit MED. on 09 2925 [of',
              'MRP : 7 445 gg (Incl. of aj Taxes)', 'es BATCH: AE', '. 2 : 2509M0620001549p3pp', 'ry NELSON spel Li rr KUN, NEW DELHI410070', 'Customer Care: Name and address as above Te. 18001021800', '13700M72R00', 'OTY 1 Numha',
            ].join('\n');
            const l78 = ocr78.linesFrom(label78);
            check('a Maruti label: only the part number (not the batch code, pincode or a half-read line), with its QTY', l78.length === 1 && l78[0].item === '13700M72R00' && l78[0].qty === 1 && !l78[0].qtyMissing, JSON.stringify(l78));
            check('a typed-looking list keeps its quantities', JSON.stringify(ocr78.linesFrom('16510M65L10 2\n57300M55R03').map((l) => [l.item, l.qty])) === JSON.stringify([['16510M65L10', 2], ['57300M55R03', 1]]));
            portal.setMockStock([
              { part_no: '13780M82P50', name: 'Air Filter', quantity: 16, price: 300, mrp: 400, vendor: 'Northend' },
              { part_no: '13780M72R00', name: 'Air Filter', quantity: 144, price: 300, mrp: 400, vendor: 'Northend' },
            ]);
            const fx78 = await ocr78.fixMisreads([{ item: '13780M82PS0', qty: 1 }, { item: '13780M72R00', qty: 1 }]);
            check('a one-character misread ("PS0") is corrected to the number the portal knows (P50); a known one is left alone', fx78[0].item === '13780M82P50' && fx78[1].item === '13780M72R00', JSON.stringify(fx78));
          }
        } finally {
          cfgLB.approvers = lbWas.approvers;
          cfgLB.costIncludesGst = lbWas.inc;
          config.creation.approvers = apprWas76;
          config.dealerPortal.confirmEnabled = onWas76;
        }
      }
    } finally {
      config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(S71), 1);
      if (orders.findDraft(C71)) orders.cancel(orders.findDraft(C71));
    }
  }


  // 30 Sep, founder: "when agent ronak punch order then access his account and
  // punch order only for order request come from his number". An order from a
  // number with its own portal login goes in on THAT login, by that user;
  // everyone else's still goes in on the bot's shared sales account.
  config.dealerPortal.selfConfirm = true; // back to the default (founder, 7 Oct)
  console.log('\n[79] an agent with his own portal login punches on it, and nobody else does');
  {
    const logins79 = config.dealerPortal.staffLogins;
    const was79 = { ...logins79 };
    try {
      for (const k of Object.keys(logins79)) delete logins79[k];
      logins79['9217030415'] = { username: 'ronak_sales', password: 'x', userId: 1512 };
      check('the login is found however the number is written', Boolean(portal.loginFor('+91 92170 30415')) && portal.loginFor('919217030415@c.us').username === 'ronak_sales');
      check('a number without one has no login of its own', portal.loginFor('919810238966') === null);
      const his = await portal._punchIdentity({ id: 'ORD-79', punchedBy: '919217030415@c.us' });
      check("Ronak's order is punched as Ronak, by his portal user", his.as === 'staff:ronak_sales' && his.userId === 1512, JSON.stringify(his));
      check('and the confirm body carries HIS user id, not the bot\'s', portal._confirmBody({ id: 'ORD-79', punchUserId: his.userId, lines: [{ partNo: '43401M68P01', qty: 2 }], portalCustomer: { buyerId: 8510 } }).user_id === 1512);
      const other = await portal._punchIdentity({ id: 'ORD-79b', punchedBy: '919810238966' });
      check('everyone else still goes in on the shared sales account', other.as === 'sales' && other.userId === null, JSON.stringify(other));
      // No portal user id to be had: the order still goes in, on the shared
      // account. An order under the wrong name is a bookkeeping fix; an order
      // that never reaches the portal is a lost sale.
      logins79['9217030415'] = { username: 'ronak_sales', password: 'x', userId: null };
      const noId = await portal._punchIdentity({ id: 'ORD-79c', punchedBy: '919217030415' });
      check('with no user id for him, the punch falls back to the sales account rather than failing', noId.as === 'sales', JSON.stringify(noId));
    } finally {
      for (const k of Object.keys(logins79)) delete logins79[k];
      Object.assign(logins79, was79);
    }
  }

  // 1-3 Oct, live, GUPTA MOTOR PARTS: the customer filled in the whole form,
  // WA-MUPHU0RV reached no approver, expired out of chatState a day later, and
  // when Arun Sir answered his own stalled form forty hours on he was told
  // "Account ban gaya hai sir" for a customer who was never created.
  console.log('\n[80] an account request waits until a person decides it, and nothing says "account ban gaya" until one exists');
  {
    const cc80 = require('../src/core/customerCreate');
    const dw80 = require('../src/core/deliveryWatch');
    const cs80 = require('../src/core/chatState');
    const cfg80 = require('../src/config').creation;
    const apprWas80 = cfg80.accountApprovers;
    const ARUN80 = '919773900582';
    const CHAT80 = 'sim-' + ARUN80;
    const nowWas80 = Date.now;
    try {
      cfg80.accountApprovers = { [ARUN80]: 'Arun Sir' };

      // ---- a parked request outlives the one-day janitor ----
      cc80.park({ chatId: CHAT80, byName: 'Arun Sir', answers: { requestId: 'WA-GUPTA80', name: 'GUPTA MOTOR PARTS', phone: '919039686814', gst: '23BMAPM9644M1ZO', businessType: 'wholesaler' } });
      const control80 = cs80.slot('smoke.dayOld');
      control80.set('k', { at: Date.now() });
      Date.now = () => nowWas80() + 48 * 60 * 60 * 1000; // two days on
      const stillThere80 = cc80.parked('WA-GUPTA80');
      const controlGone80 = !control80.has('k');
      Date.now = nowWas80;
      check('a request nobody has answered is still waiting two days later', Boolean(stillThere80) && stillThere80.answers.name === 'GUPTA MOTOR PARTS', JSON.stringify(stillThere80 && stillThere80.answers && stillThere80.answers.requestId));
      check('...while a one-day slot is still swept as before', controlGone80);

      // ---- an approval that reached nobody: alarm, kept, told truthfully ----
      // Founder, 5 Oct: an account an AGENT opened goes to Arun Sir only; one the
      // customer opened themselves to Prateek Sir only.
      {
        const ccA = require('../src/core/customerCreate');
        const PRATEEK80 = '919999492550';
        const apprWas = config.creation.accountApprovers;
        const selfWas = config.creation.selfAccountApprovers;
        config.creation.accountApprovers = { [ARUN80]: 'Arun Sir' };
        config.creation.selfAccountApprovers = { [PRATEEK80]: 'Prateek Sir' };
        const byAgent = ccA.accountApprovers({ byName: 'Nirmal' });
        const bySelf = ccA.accountApprovers({ byName: null });
        check('an account an agent opened is approved by Arun Sir only', byAgent.length === 1 && byAgent[0] === ARUN80, JSON.stringify(byAgent));
        check('...one the customer opened themselves by Prateek Sir only', bySelf.length === 1 && bySelf[0] === PRATEEK80, JSON.stringify(bySelf));
        check('...and neither may decide the other kind', !ccA.isAccountApprover(ARUN80, { byName: null }) && !ccA.isAccountApprover(PRATEEK80, { byName: 'Nirmal' }));
        const sentWas = customer.transport.outbox.length;
        customer.transport.outbox.length = 0;
        await customer.finishNewCustomer({ chatId: 'sim-919000000809', from: '919000000809' }, { chatId: 'sim-919000000809', byName: null, answers: { requestId: 'WA-SELF80', name: 'SELF MOTORS', phone: '919000000809', gst: '23BMAPM9644M1ZO', businessType: 'retailer' } }, async () => true, require('../src/core/lang').for('sim-919000000809'));
        const toPr = customer.transport.outbox.filter((o) => String(o.to).includes(PRATEEK80) && /WA-SELF80/.test(o.text || '')).length;
        const toAr = customer.transport.outbox.filter((o) => String(o.to).includes(ARUN80) && /WA-SELF80/.test(o.text || '')).length;
        check('...a customer\'s own form is sent to Prateek Sir, not Arun Sir', toPr >= 1 && toAr === 0, JSON.stringify(customer.transport.outbox.map((o) => o.to)));
        ccA.unpark('WA-SELF80');
        config.creation.accountApprovers = apprWas;
        config.creation.selfAccountApprovers = selfWas;
        void sentWas;
      }
      // (a customer's own account: its approver is the one this test refuses)
      const selfWas80 = config.creation.selfAccountApprovers;
      config.creation.selfAccountApprovers = { [ARUN80]: 'Arun Sir' };
      const form80 = { chatId: CHAT80, byName: null, answers: { requestId: 'WA-NOSEND80', name: 'NOSEND MOTORS', phone: '919000000801', gst: '23BMAPM9644M1ZO', businessType: 'retailer' } };
      const sendWas80 = customer.transport.sendText;
      customer.transport.outbox.length = 0;
      let said80 = '';
      const apprWas80 = customer.transport.sendApproval;
      customer.transport.sendText = async (to, text) => {
        if (String(to).includes(ARUN80)) throw new Error('simulated: WhatsApp refused it');
        return sendWas80.call(customer.transport, to, text);
      };
      customer.transport.sendApproval = async (to, text, rid) => {
        if (String(to).includes(ARUN80)) throw new Error('simulated: WhatsApp refused it');
        return apprWas80.call(customer.transport, to, text, rid);
      };
      try {
        await customer.finishNewCustomer({ chatId: CHAT80, from: '919000000801' }, form80, async (text) => { said80 = text; return true; }, require('../src/core/lang').for(CHAT80));
      } finally {
        customer.transport.sendText = sendWas80;
        customer.transport.sendApproval = apprWas80;
      }
      check('the customer is told it is NOT approved or created yet, never "sent for approval"', /NAHI hai|NOT approved/i.test(said80) && !/approval ke liye bhej diya/i.test(said80), said80.slice(0, 160));
      check('...the request is kept, not lost', Boolean(cc80.parked('WA-NOSEND80')));
      check('...marked undelivered, so it goes out when that approver next writes', dw80.undeliveredFor('WA-NOSEND80').includes(ARUN80), JSON.stringify(dw80.undeliveredFor('WA-NOSEND80')));
      config.creation.selfAccountApprovers = selfWas80;
      const admins80 = customer.transport.outbox.filter((o) => (config.adminNumbers || []).some((n) => String(o.to).includes(String(n).slice(-10)))).map((o) => o.text || '').join('\n');
      check('...and the admins are told, with the request id and the firm', /reached NO approver/i.test(admins80) && /WA-NOSEND80/.test(admins80) && /NOSEND MOTORS/.test(admins80), admins80.slice(0, 200));

      // ---- a form that ran out of time is remembered, and the late answer gets the truth ----
      cc80.start(CHAT80, ARUN80, require('../src/core/lang').for(CHAT80));
      Date.now = () => nowWas80() + 40 * 60 * 60 * 1000; // forty hours later
      const kept80 = cc80.pending(CHAT80);
      Date.now = nowWas80;
      // Founder, 5 Oct: a form stays until it is cancelled or finished - a week.
      check('a form left for forty hours is still open', Boolean(kept80));
      Date.now = () => nowWas80() + 8 * 24 * 60 * 60 * 1000; // he answers eight days later
      const gone80 = cc80.pending(CHAT80); // the sweep runs here
      Date.now = nowWas80;
      check('a form left for eight days is gone, but remembered', gone80 === null && Boolean(cc80.lapsedFor(CHAT80)), JSON.stringify(cc80.lapsedFor(CHAT80)));

      // ---- "Account ban gaya" is not sayable without an account ----
      const ag80 = require('../src/agent');
      check('"Account ban gaya hai sir" is read as a claim that one exists', ag80._claimsAccountCreated('Account ban gaya hai sir. Aaj ke order ke liye part numbers bhej dijiye.'));
      check('...and so is "the account has been created"', ag80._claimsAccountCreated('Your account has been created, sir.'));
      check('...while "approval ke baad account ban jayega" is the future, and passes', !ag80._claimsAccountCreated('Approval ke baad account ban jayega, sir.'));
      const st80 = require('../src/agent/staff');
      check('the staff agent will not say it when the desk never did', !st80._deskOpenedAnAccount(['Kaunsa customer?', 'Unka balance Rs 2,000 hai.']));
      check('...and will when the desk did', st80._deskOpenedAnAccount(['🆕 *New customer created* — NOSEND MOTORS']));
    } finally {
      Date.now = nowWas80;
      cc80.unpark('WA-GUPTA80');
      cc80.unpark('WA-NOSEND80');
      dw80.delivered('WA-NOSEND80', ARUN80);
      cc80.cancel(CHAT80);
      cc80.forgetLapsed(CHAT80);
      cfg80.accountApprovers = apprWas80;
    }
  }

  // 3 Oct, founder: "If any field sales person or customer identify a MRP
  // issue then they can message in WhatsApp bot and then it should go to
  // Shubham kumar, Alam Sir, ujjwal to check and fix MRP".
  console.log('\n[81] a wrong MRP, reported on WhatsApp, goes to the MRP team and comes back fixed');
  {
    const mi81 = require('../src/core/mrpIssues');
    const esc81 = require('../src/core/escalation');
    const cr81 = require('../src/config').creation;
    const teamWas81 = cr81.mrpTeam;
    const SHUBHAM = '919122781913', ALAM = '919217030408', UJJWAL = '918178412512', LATE = '919000000819';
    const CUST81 = '919000000811';
    const ob = () => customer.transport.outbox;
    const to = (n) => ob().filter((o) => String(o.to).includes(n)).map((o) => o.text || o.caption || '').join('\n');
    const say81 = (from, body, extra = {}) => customer.transport.injectIncoming({ id: 'wamid.mrp81-' + Math.random().toString(36).slice(2), from, chatId: 'sim-' + from, isGroup: false, body, mediaType: 'text', ...extra });
    try {
      cr81.mrpTeam = { [SHUBHAM]: 'Shubham Kumar', [ALAM]: 'Alam Sir', [UJJWAL]: 'Ujjwal' };
      for (const n of [SHUBHAM, ALAM, UJJWAL]) esc81.noteInbound(n); // they have written today

      check('"MRP galat hai" is a report', mi81.looksLikeReport('16510M65L10 ka MRP galat hai'));
      check('...and so is "MRP wrong on portal"', mi81.looksLikeReport('MRP wrong on portal for this part'));
      check('...but "MRP kya hai?" is a price question', !mi81.looksLikeReport('16510M65L10 ka MRP kya hai?'));
      check('...and "discount MRP pe change hoga?" is a question too', !mi81.looksLikeReport('discount MRP pe change hoga?'));

      // ---- a customer reports one, with the part number ----
      ob().length = 0;
      await say81(CUST81, '16510M65L10 ka MRP galat hai, box pe 445 likha hai');
      const ack81 = to(CUST81);
      const id81 = mi81.idIn(ack81);
      check('the customer gets a report number and is told the team will check it', Boolean(id81) && /note kar liya|noted as/i.test(ack81) && /Shubham Kumar/.test(ack81), ack81.slice(0, 200));
      check('all three of the team get it — the part, their words, how to close it', [SHUBHAM, ALAM, UJJWAL].every((n) => new RegExp(id81).test(to(n)) && /16510M65L10/.test(to(n)) && /box pe 445/.test(to(n)) && /done/.test(to(n))), to(ALAM).slice(0, 300));
      check('the bot did not answer the MRP question itself', !/MRP sahi hai|MRP is correct/i.test(ack81));

      // ---- Alam fixes it ----
      ob().length = 0;
      await say81(ALAM, `${id81} done MRP 445`);
      check('the customer is told it is corrected, with the new MRP', /theek kar diya|has been corrected/i.test(to(CUST81)) && /445/.test(to(CUST81)), to(CUST81));
      check('the rest of the team are told Alam closed it', /Alam Sir ne close/.test(to(SHUBHAM)) && /Alam Sir ne close/.test(to(UJJWAL)), to(SHUBHAM));
      check('Alam gets a confirmation', new RegExp(id81 + ' close').test(to(ALAM)), to(ALAM));
      ob().length = 0;
      await say81(SHUBHAM, `${id81} done`);
      check('a second "done" is told it was already closed, and by whom', /pehle hi Alam Sir/.test(to(SHUBHAM)) && !to(CUST81), to(SHUBHAM));

      // ---- "done" alone: the new MRP is read from the portal (founder, 5 Oct:
      // "when send done then update that agent with new mrp") ----
      const dp81 = require('../src/config').dealerPortal;
      const listWas81 = dp81.listPriceAccountId;
      dp81.listPriceAccountId = 3822; // the house account MRPs are read from, as live
      portal.setMockStock([{ part_no: '41800M79G00', name: 'Clutch Plate', quantity: 3, price: 250, mrp: 310, vendor: 'Northend' }]);
      ob().length = 0;
      await say81(CUST81, '41800M79G00 ka MRP galat hai');
      const id81n = mi81.idIn(to(CUST81));
      check('the portal MRP at the time of the report is kept', mi81.get(id81n) && Number(mi81.get(id81n).portalMrp) === 310, JSON.stringify(mi81.get(id81n)));
      portal.setMockStock([{ part_no: '41800M79G00', name: 'Clutch Plate', quantity: 3, price: 250, mrp: 330, vendor: 'Northend' }]);
      ob().length = 0;
      await say81(ALAM, `${id81n} done`);
      check('a plain "done" tells the reporter the new MRP, read from the portal, and the old one', /Naya MRP: ₹330|New MRP: ₹330/.test(to(CUST81)) && /310/.test(to(CUST81)), to(CUST81));
      check('...and the team member sees the new MRP in the confirmation', /naya MRP ₹330/.test(to(ALAM)), to(ALAM));
      ob().length = 0;
      await say81(CUST81, '41800M79G00 MRP wrong hai');
      const id81m = mi81.idIn(to(CUST81));
      ob().length = 0;
      await say81(ALAM, `${id81m} done MRP 999`);
      check('a figure the portal does not show: the reporter hears what the portal shows, and the team is warned', /₹330/.test(to(CUST81)) && !/999/.test(to(CUST81)) && /portal pe abhi ₹330/.test(to(ALAM)), to(CUST81) + ' || ' + to(ALAM));
      {
        // Founder, 5 Oct: "bot check the new mrp and update new mrp on
        // dashboard and if same/increase/decrease remark".
        const mrpRow = (id) => require('../src/core/dashboardData').build().mrp.find((x) => x.id === id);
        const r1 = mrpRow(id81n);
        check('the dashboard shows the new MRP read from the portal, with "increased by" and how much', r1 && Number(r1.oldMrp) === 310 && Number(r1.newMrp) === 330 && r1.change === 'increased' && r1.remark === 'increased by ₹20 (6.5%)' && r1.mrpReadAt, JSON.stringify(r1));
        // decreased
        ob().length = 0;
        await say81(CUST81, '41800M79G00 ka MRP zyada hai');
        const idD = mi81.idIn(to(CUST81));
        portal.setMockStock([{ part_no: '41800M79G00', name: 'Clutch Plate', quantity: 3, price: 250, mrp: 300, vendor: 'Northend' }]);
        ob().length = 0;
        await say81(ALAM, `${idD} done`);
        const r2 = mrpRow(idD);
        check('...a lowered MRP: "decreased by", and the team confirmation says so', r2 && r2.change === 'decreased' && r2.remark === 'decreased by ₹30 (9.1%)' && /pehle ₹330, ghata ₹30/.test(to(ALAM)) && /Naya MRP: ₹300 \(pehle ₹330 tha\)/.test(to(CUST81)), JSON.stringify(r2) + ' || ' + to(ALAM));
        // "done", but the portal shows what it showed at the report
        ob().length = 0;
        await say81(CUST81, '41800M79G00 MRP galat hai');
        const idS = mi81.idIn(to(CUST81));
        ob().length = 0;
        await say81(ALAM, `${idS} done`);
        const r3 = mrpRow(idS);
        check('..."done" with the portal unchanged: remark "same", and the team member is told it has not changed', r3 && r3.change === 'same' && r3.remark === 'same' && /abhi bhi ₹300/.test(to(ALAM)), JSON.stringify(r3) + ' || ' + to(ALAM));
        // "sahi hai": the portal is read too
        ob().length = 0;
        await say81(CUST81, '41800M79G00 ka MRP check karo galat hai');
        const idC = mi81.idIn(to(CUST81));
        ob().length = 0;
        await say81(ALAM, `${idC} sahi hai`);
        const r4 = mrpRow(idC);
        check('..."sahi hai": already correct, and the portal MRP recorded the same', r4 && r4.status === 'already correct' && r4.change === 'same' && Number(r4.newMrp) === 300, JSON.stringify(r4));
      }
      dp81.listPriceAccountId = listWas81;

      // ---- no part number: asked once, and the next message is filed with it ----
      ob().length = 0;
      await say81(CUST81, 'ek part ka MRP galat aa raha hai');
      check('a report with no part number asks which part', /Kaunse part|Which part/i.test(to(CUST81)) && !to(ALAM), to(CUST81));
      ob().length = 0;
      await say81(CUST81, '57300M55R03');
      const id81b = mi81.idIn(to(CUST81));
      check('...and the part sent next is filed with their first words', Boolean(id81b) && /57300M55R03/.test(to(ALAM)) && /ek part ka MRP galat/.test(to(ALAM)), to(ALAM).slice(0, 300));

      // ---- Ujjwal swipe-replies "sahi hai" to his copy ----
      const copy81 = customer.transport.outbox.find((o) => String(o.to).includes(UJJWAL) && new RegExp(id81b).test(o.text || ''));
      ob().length = 0;
      await say81(UJJWAL, 'sahi hai', { contextId: copy81 && (copy81.id || copy81.wamid) });
      check('a swipe-reply "sahi hai" closes it as checked, without the number typed', mi81.get(id81b).status === 'checked' && /kuch badla nahi|nothing was changed/i.test(to(CUST81)), to(CUST81));

      // ---- a team member whose window is shut gets it when they write ----
      cr81.mrpTeam = { ...cr81.mrpTeam, [LATE]: 'Late Member' };
      ob().length = 0;
      await say81(CUST81, '13780M68P01 MRP wrong hai');
      const id81c = mi81.idIn(to(CUST81));
      check('a team member who has not written today is kept for later', mi81.get(id81c).pendingTo.includes(LATE), JSON.stringify(mi81.get(id81c).pendingTo));
      ob().length = 0;
      await say81(LATE, 'hi');
      check('...and gets it the moment they write', new RegExp(id81c).test(to(LATE)) && /pahunch nahi paya/.test(to(LATE)) && !mi81.get(id81c).pendingTo.includes(LATE), to(LATE).slice(0, 200));

      // ---- a field sales person reports one ----
      const SALES81 = '919000000818';
      config.salesTeamNumbers.push(SALES81);
      try {
        ob().length = 0;
        await say81(SALES81, '43401M68P01 ka MRP portal pe galat hai');
        const id81d = mi81.idIn(to(SALES81));
        check('a field sales person reporting one is filed the same way, marked as our sales team', Boolean(id81d) && mi81.get(id81d).staff === true && /our sales team/.test(to(ALAM)) && /43401M68P01/.test(to(ALAM)), to(ALAM).slice(0, 200));
      } finally {
        config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(SALES81), 1);
      }

      // ---- anyone else asking after a number ----
      ob().length = 0;
      await say81(CUST81, `${id81} ka kya hua`);
      check('the reporter asking after a number is told where it stands', /ho gaya|is done/i.test(to(CUST81)), to(CUST81));
    } finally {
      cr81.mrpTeam = teamWas81;
    }
  }

  // 3 Oct, founder: "It should fetch the Products Photograph from website, so
  // that Products are recognized Properly" — and from the Shopify app being
  // built. Every outside call here is faked: no website, no Shopify, and the
  // model is a stand-in (GEMINI_API_KEY is blank in this suite).
  console.log('\n[82] a photo of a bare part is recognised from our website\'s product photos');
  {
    const sc82 = require('../src/integrations/siteCatalog');
    const pm82 = require('../src/core/photoMatch');
    const ai82 = require('../src/core/ai');
    const web82 = require('../src/agent/tools/web');
    const inc82 = require('../src/agent/incoming');
    const siteWas82 = { ...config.site };
    const JPEG82 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
    const res82 = (body, { status = 200, type = 'application/json' } = {}) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => type },
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
      json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
      arrayBuffer: async () => JPEG82.buffer.slice(JPEG82.byteOffset, JPEG82.byteOffset + JPEG82.length),
    });
    try {
      config.site.enabled = true;
      config.site.photoMatchAi = true;
      config.site.shopifyStore = '';
      config.site.shopifyToken = '';

      // ---- reading the website's listings ----
      check('a listing title gives the part number, name and car', JSON.stringify(sc82.readTitle('SHOCK ABSORBER | CHEVROLET/BEAT | 1 | #J95259950')) === JSON.stringify({ partNo: 'J95259950', name: 'SHOCK ABSORBER', vehicle: 'CHEVROLET/BEAT' }));
      const xml82 = `<urlset><url><loc>https://cartrends.in/products/shock-absorber-beat-j95259950</loc><image:image><image:loc>https://cdn.shopify.com/s/a.jpg?v=1</image:loc><image:title>SHOCK ABSORBER | CHEVROLET/BEAT | 1 | #J95259950</image:title><image:caption>CarTrends Chevrolet Beat rear shock absorber</image:caption></image:image></url>
        <url><loc>https://cartrends.in/products/filter-assembly-oil-chevrolet-enjoy-j9025229</loc><image:image><image:loc>https://cdn.shopify.com/s/b.jpg</image:loc><image:title>FILTER &amp; OIL</image:title></image:image></url>
        <url><loc>https://cartrends.in/products/strip-polo-6jm854949a9b9</loc></url></urlset>`;
      const p82 = sc82.parseSitemap(xml82);
      check('a sitemap gives each product with its photo; the part number from the handle when the title has none', p82.length === 3 && p82[0].partNo === 'J95259950' && p82[0].images[0].includes('a.jpg') && p82[1].partNo === 'J9025229' && p82[1].name === 'FILTER & OIL' && p82[2].images.length === 0, JSON.stringify(p82));

      // ---- the crawl, from the sitemaps ----
      const pages82 = {
        'https://cartrends.in/sitemap.xml': '<sitemapindex><sitemap><loc>https://cartrends.in/sitemap_products_1.xml?from=1&amp;to=2</loc></sitemap><sitemap><loc>https://cartrends.in/sitemap_pages_1.xml</loc></sitemap></sitemapindex>',
        'https://cartrends.in/sitemap_products_1.xml?from=1&to=2': xml82,
      };
      const r82 = await sc82.refresh({ delayMs: 0, fetchImpl: async (u) => (pages82[u] ? res82(pages82[u], { type: 'text/xml' }) : res82('', { status: 404 })) });
      check('the sitemap crawl keeps only the photographed products', r82.source === 'sitemaps' && r82.products === 3 && r82.photographed === 2, JSON.stringify(r82));
      check('...and a part number finds its photo, however it is written', (sc82.byPart('j95259950') || {}).image === 'https://cdn.shopify.com/s/a.jpg?v=1');

      // ---- the crawl, from the Shopify app (one bulk operation) ----
      config.site.shopifyStore = 'cartrends.myshopify.com';
      config.site.shopifyToken = 'shpat_test';
      check('a store and token switch it to the Shopify app', sc82.shopifyReady());
      const bulk82 = [
        // a child line before its parent: Shopify does not promise the order
        { url: 'https://cdn.shopify.com/s/files/rear-shock-beat.jpg', altText: 'Chevrolet Beat rear shock absorber', __parentId: 'gid://shopify/Product/1' },
        { id: 'gid://shopify/Product/1', title: 'SHOCK ABSORBER | REAR | CHEVROLET BEAT | #J95259950', handle: 'shock-absorber-rear-beat' },
        { sku: 'J95259950', __parentId: 'gid://shopify/Product/1' },
        { id: 'gid://shopify/Product/2', title: 'SHOCK ABSORBER | FRONT | SWIFT 2018 | #41601M68P00', handle: 'shock-front-swift' },
        { sku: '41601M68P00', __parentId: 'gid://shopify/Product/2' },
        { url: 'https://cdn.shopify.com/s/files/front-shock-swift.jpg', altText: 'Maruti Swift front shock absorber strut', __parentId: 'gid://shopify/Product/2' },
        { id: 'gid://shopify/Product/3', title: 'GARNISH | FOG LAMP | HONDA AMAZE | #71109TSVK10', handle: 'garnish-amaze' },
        { sku: '71109TSVK10', __parentId: 'gid://shopify/Product/3' },
        { url: 'https://cdn.shopify.com/s/files/garnish-amaze.jpg', __parentId: 'gid://shopify/Product/3' },
        { id: 'gid://shopify/Product/4', title: 'STRIP | POLO | #6JM854949A9B9', handle: 'strip-polo' },
        { sku: '6JM854949A9B9', __parentId: 'gid://shopify/Product/4' },
      ]
        .map((o) => JSON.stringify(o))
        .join('\n');
      const asked82 = [];
      const fetchShop82 = async (u, opts) => {
        if (/graphql\.json$/.test(u)) {
          const body = JSON.parse(opts.body);
          asked82.push({ q: body.query, token: opts.headers['X-Shopify-Access-Token'] });
          if (/bulkOperationRunQuery/.test(body.query)) return res82({ data: { bulkOperationRunQuery: { bulkOperation: { id: 'gid://shopify/BulkOperation/9', status: 'CREATED' }, userErrors: [] } } });
          const n = asked82.filter((a) => /BulkOperation \{/.test(a.q)).length;
          return res82({ data: { node: n < 2 ? { id: 'gid://shopify/BulkOperation/9', status: 'RUNNING' } : { id: 'gid://shopify/BulkOperation/9', status: 'COMPLETED', objectCount: '11', url: 'https://storage.shopify.test/bulk.jsonl' } } });
        }
        if (u === 'https://storage.shopify.test/bulk.jsonl') return res82(bulk82, { type: 'application/jsonl' });
        return res82('', { status: 404 });
      };
      const r82b = await sc82.refresh({ fetchImpl: fetchShop82, pollMs: 1 });
      check('the Shopify app is asked with its token, through a bulk operation that is waited for', asked82[0].token === 'shpat_test' && /bulkOperationRunQuery/.test(asked82[0].q) && asked82.length >= 3, JSON.stringify(asked82.map((a) => a.q.slice(0, 40))));
      check('...and the bulk file becomes the catalogue: SKUs with their photos, the unphotographed left out', r82b.source === 'shopify' && r82b.products === 4 && r82b.photographed === 3 && !sc82.byPart('6JM854949A9B9') && (sc82.byPart('41601M68P00') || {}).caption === 'Maruti Swift front shock absorber strut', JSON.stringify(r82b));
      // A restart in the middle of a bulk read (3 Oct, a deploy): Shopify
      // refuses a second one, so the one already running is taken over — and
      // its file is read as a stream, a line at a time.
      const adopt82 = [];
      const r82c = await sc82.refresh({
        pollMs: 1,
        fetchImpl: async (u, opts) => {
          if (/graphql\.json$/.test(u)) {
            const q = JSON.parse(opts.body).query;
            adopt82.push(q.replace(/\s+/g, ' ').slice(0, 40));
            if (/bulkOperationRunQuery/.test(q)) return res82({ data: { bulkOperationRunQuery: { bulkOperation: null, userErrors: [{ field: null, message: 'A bulk query operation for this app and shop is already in progress: gid://shopify/BulkOperation/77.' }] } } });
            if (/currentBulkOperation/.test(q)) return res82({ data: { currentBulkOperation: { id: 'gid://shopify/BulkOperation/77', status: 'RUNNING' } } });
            return res82({ data: { node: { id: 'gid://shopify/BulkOperation/77', status: 'COMPLETED', objectCount: '11', url: 'https://storage.shopify.test/77.jsonl' } } });
          }
          if (/77\.jsonl$/.test(u)) {
            // Delivered in uneven chunks that split lines, as a network does.
            const bytes = Buffer.from(bulk82);
            const cuts = [0, 37, 200, 201, 650, bytes.length];
            const stream = new ReadableStream({
              start(c) {
                for (let i = 1; i < cuts.length; i++) c.enqueue(bytes.subarray(cuts[i - 1], cuts[i]));
                c.close();
              },
            });
            return { ok: true, status: 200, headers: { get: () => 'application/jsonl' }, body: stream, text: async () => { throw new Error('the bulk file must be streamed, not read whole'); } };
          }
          return res82('', { status: 404 });
        },
      });
      check('a bulk read already running is taken over, not refused', adopt82.some((q) => /currentBulkOperation/.test(q)) && r82c.source === 'shopify', JSON.stringify(adopt82));
      check('...and its file is read as a stream, lines split across chunks and all', r82c.photographed === 3 && (sc82.byPart('71109TSVK10') || {}).name === 'GARNISH', JSON.stringify(r82c));

      check('a search for a kind of part on a car finds that one first', (sc82.search({ words: 'rear shocker', vehicle: 'Beat' })[0] || {}).partNo === 'J95259950', JSON.stringify(sc82.search({ words: 'rear shocker', vehicle: 'Beat' })));
      check('...and a car it does not fit is not offered', !sc82.search({ words: 'shock absorber', vehicle: 'Beat' }).some((c) => c.partNo === '41601M68P00'));

      // The website photos, already on disk, so nothing below fetches.
      for (const pn of ['J95259950', '41601M68P00', '71109TSVK10']) {
        fs.mkdirSync(path.join(config.dataDir, 'site-photos'), { recursive: true });
        fs.writeFileSync(path.join(config.dataDir, 'site-photos', sc82.key(pn) + '.jpg'), JPEG82);
      }

      // ---- recognising a bare-part photo (the model is a stand-in) ----
      const calls82 = [];
      let compareSays82 = { match: 1, sure: 'high', why: 'same mounting eye and spring seat' };
      ai82._setModel(async (system, user) => {
        const imgs = (Array.isArray(user) ? user : []).filter((b) => b && b.type === 'image').length;
        const refs = (Array.isArray(user) ? user : []).filter((b) => b && b.type === 'text' && /^REFERENCE \d/.test(b.text)).map((b) => b.text);
        calls82.push({ kind: /compare a customer/i.test(system) ? 'compare' : /Say WHAT the component is/i.test(system) ? 'describe' : 'other', imgs, refs });
        if (/Say WHAT the component is/i.test(system)) return { what: 'rear shock absorber', car: 'Chevrolet Beat', words: ['shocker'] };
        if (/compare a customer/i.test(system)) return compareSays82;
        return { lines: [] };
      });
      const CUSTPHOTO82 = Buffer.from('customer photo of a shocker').toString('base64');
      const id82 = await pm82.identify({ base64: CUSTPHOTO82, mime: 'image/jpeg', chatId: 'sim-919000000821', caption: 'iska rate?' });
      const cmp82 = calls82.find((c) => c.kind === 'compare');
      check('the model says what the part is, then compares it with our website photos of that kind of part on that car', calls82.map((c) => c.kind).join(',') === 'describe,compare' && cmp82.imgs >= 2 && cmp82.refs.some((r) => /J95259950/.test(r)) && !cmp82.refs.some((r) => /41601M68P00/.test(r)), JSON.stringify(calls82));
      check('...and the match it is sure of comes back as the likely part', id82 && id82.match && id82.match.partNo === 'J95259950' && id82.sure === 'high', JSON.stringify(id82 && { m: id82.match, s: id82.sure }));
      compareSays82 = { match: 1, sure: 'low', why: 'could be' };
      const low82 = await pm82.identify({ base64: CUSTPHOTO82, mime: 'image/jpeg', chatId: 'sim-919000000821' });
      check('a match the model is NOT sure of is not offered as the one — only the shortlist', low82 && !low82.match && low82.candidates.length >= 1, JSON.stringify(low82 && { m: low82.match, c: low82.candidates.length }));
      compareSays82 = { match: 1, sure: 'high' };

      // ---- the agent's tool: our website first ----
      const CHAT82 = 'sim-919000000822';
      inc82.holdPhoto(CHAT82, { base64: CUSTPHOTO82, mime: 'image/jpeg' });
      const out82 = JSON.parse(await web82.identifyPartFromPhoto.invoke({ hint: 'iska rate?', vehicle: 'Beat' }, { configurable: { chatId: CHAT82, bot: customer } }));
      check('identify_part_from_photo answers from our website, with the likely part and how to confirm it', out82.found && /our own website/.test(out82.source) && out82.likely && out82.likely.partNumber === 'J95259950' && /shopify_image/.test(out82.nextStep) && /NOT confirmed/.test(out82.nextStep), JSON.stringify(out82).slice(0, 300));

      // ---- shopify_image: the product photo, live from the store ----
      // A fake store behind a fake fetch: a token from the client ID and
      // secret, then the product found by its SKU. "sku:J95259950" also
      // finds J95259950A, as Shopify's search does — only the exact one counts.
      Object.assign(config.site, { shopifyStore: 'musclerag.myshopify.com', shopifyToken: '', shopifyClientId: 'cid82', shopifyClientSecret: 'csecret82' });
      const fetchWas82 = global.fetch;
      const tokens82 = [];
      const gql82 = [];
      global.fetch = async (u, opts = {}) => {
        if (/musclerag\.myshopify\.com\/admin\/oauth\/access_token$/.test(u)) {
          tokens82.push(String(opts.body));
          return res82({ access_token: 'shpat_fresh_' + tokens82.length, expires_in: 86399 });
        }
        if (/musclerag\.myshopify\.com\/admin\/api\/.+\/graphql\.json$/.test(u)) {
          const b = JSON.parse(opts.body);
          gql82.push(opts.headers['X-Shopify-Access-Token']);
          if (/productVariants/.test(b.query) && b.variables.q === 'sku:J95259950') {
            return res82({ data: { productVariants: { nodes: [
              { sku: 'J95259950A', product: { title: 'WRONG PART', featuredMedia: { preview: { image: { url: 'https://cdn.shopify.com/s/wrong.jpg' } } } } },
              // Three photos: the featured one (listed again in media — sent once), a
              // video (no image — skipped), a side view and the box.
              { sku: 'J95259950', product: { title: 'SHOCK ABSORBER | CHEVROLET BEAT | #J95259950', featuredMedia: { preview: { image: { url: 'https://cdn.shopify.com/s/beat-shock.jpg', altText: 'rear shock' } } }, media: { nodes: [{ image: { url: 'https://cdn.shopify.com/s/beat-shock.jpg?v=2' } }, {}, { image: { url: 'https://cdn.shopify.com/s/beat-shock-side.jpg' } }, { image: { url: 'https://cdn.shopify.com/s/beat-shock-box.jpg' } }] } } },
            ] } } });
          }
          if (/productVariants/.test(b.query)) return res82({ data: { productVariants: { nodes: [] } } });
          return res82({ data: { products: { nodes: [] } } });
        }
        if (/^https:\/\/cdn\.shopify\.com\/s\/beat-shock(-side|-box)?\.jpg/.test(u)) return res82('', { type: 'image/jpeg' });
        return res82('', { status: 404 });
      };
      try {
        const cfg82 = (chatId) => ({ configurable: { chatId, bot: customer } });
        customer.transport.outbox.length = 0;
        const shown82 = JSON.parse(await web82.shopifyImage.invoke({ partNumbers: ['J95259950', 'NOSUCHPART1'] }, cfg82(CHAT82)));
        const sent82 = customer.transport.outbox.filter((o) => String(o.to).includes('919000000822'));
        check('shopify_image mints a token from the client ID and secret (client-credentials grant)', tokens82.length === 1 && /grant_type=client_credentials/.test(tokens82[0]) && /client_id=cid82/.test(tokens82[0]) && gql82.every((t) => t === 'shpat_fresh_1'), JSON.stringify(tokens82));
        check('...finds the product by its exact SKU and sends ALL its photos, the first captioned with the part number', JSON.stringify(shown82.shown) === '["J95259950"]' && sent82.length === 3 && /^J95259950 — SHOCK ABSORBER.*\(1\/3\)$/.test(sent82[0].text) && sent82[1].text === 'J95259950 (2/3)' && sent82[2].text === 'J95259950 (3/3)' && !/WRONG PART/.test(JSON.stringify(sent82)), JSON.stringify(sent82.map((o) => o.text)));
        check('...each photo once — the featured one listed again is not repeated, and a video is skipped', sent82.length === 3);
        check('...and says plainly which part has no photo', JSON.stringify(shown82.noImage) === '["NOSUCHPART1"]');
        customer.transport.outbox.length = 0;
        const again82 = JSON.parse(await web82.shopifyImage.invoke({ partNumbers: ['J95259950'] }, cfg82(CHAT82)));
        // Photos go only when asked (founder, 5 Oct), so asking again is asking: sent again.
        check('asked for again, the photo is sent again', JSON.stringify(again82.shown) === '["J95259950"]' && customer.transport.outbox.length === 3 && tokens82.length === 2);
        const other82 = JSON.parse(await web82.shopifyImage.invoke({ partNumbers: ['J95259950'] }, cfg82('sim-919000000824')));
        check('a NEW token is minted for every call', tokens82.length === 3 && JSON.stringify(other82.shown) === '["J95259950"]' && gql82[gql82.length - 1] === 'shpat_fresh_3', JSON.stringify(tokens82.length));
        customer.transport.outbox.length = 0;
        const fallback82 = JSON.parse(await web82.shopifyImage.invoke({ partNumbers: ['71109TSVK10'] }, cfg82('sim-919000000825')));
        check('a part the store has no photo of is shown from our website copy instead', JSON.stringify(fallback82.shown) === '["71109TSVK10"]' && /71109TSVK10/.test(JSON.stringify(customer.transport.outbox)));

        // ---- NESTED: the portal lookup sends the photo itself ----
        // Founder, 3 Oct: "when bot is searching for the product in dealer
        // portal it should call the nested image checking tool and give the
        // image along with product". No model involved: the tool does it.
        const commerce82 = require('../src/agent/tools/commerce');
        portal.setMockStock([
          { part_no: 'J95259950', name: 'Shock Absorber', quantity: 4, price: 1800, mrp: 2200, vendor: 'Northend' },
          { part_no: '16510M65L10', name: 'Oil Filter', quantity: 40, price: 250, mrp: 310, vendor: 'Northend' },
          { part_no: '13780M68P01', name: 'Air Filter', quantity: 9, price: 300, mrp: 400, vendor: 'Northend' },
          { part_no: '57300M55R03', name: 'Pump', quantity: 2, price: 900, mrp: 1100, vendor: 'Northend' },
        ]);
        customer.transport.outbox.length = 0;
        const stock82 = JSON.parse(await commerce82.checkStockAndPrice.invoke({ partNumbers: ['J95259950'] }, cfg82('sim-919000000826')));
        const pics82 = customer.transport.outbox.filter((o) => String(o.to).includes('919000000826'));
        // Founder, 5 Oct: "i want bot send image only when it agent/customer ask for".
        check('check_stock_and_price sends NO photo by itself — only when asked', !stock82.productPhotosSent && pics82.length === 0 && stock82.parts.length === 1, JSON.stringify(stock82).slice(0, 300));
        process.env.AUTO_PRODUCT_PHOTOS = 'true';
        customer.transport.outbox.length = 0;
        const auto82 = JSON.parse(await commerce82.checkStockAndPrice.invoke({ partNumbers: ['J95259950'] }, cfg82('sim-919000000828')));
        delete process.env.AUTO_PRODUCT_PHOTOS;
        const autoPics82 = customer.transport.outbox.filter((o) => String(o.to).includes('919000000828'));
        check('...AUTO_PRODUCT_PHOTOS=true brings the automatic photos back, and tells the model they are there', JSON.stringify(auto82.productPhotosSent) === '["J95259950"]' && autoPics82.length === 3 && /already in the chat/.test(auto82.photoNote || ''), JSON.stringify(auto82).slice(0, 300));
        customer.transport.outbox.length = 0;
        const list82 = JSON.parse(await commerce82.checkStockAndPrice.invoke({ partNumbers: ['J95259950', '16510M65L10', '13780M68P01', '57300M55R03'] }, cfg82('sim-919000000827')));
        check('a list of four or more parts is answered as a list — no photos', !list82.productPhotosSent && !customer.transport.outbox.filter((o) => String(o.to).includes('919000000827')).length && list82.parts.length === 4);
      } finally {
        global.fetch = fetchWas82;
        Object.assign(config.site, { shopifyStore: '', shopifyClientId: '', shopifyClientSecret: '' });
      }

      // ---- the model switched off: still candidates, from their words ----
      config.site.photoMatchAi = false;
      calls82.length = 0;
      const noAi82 = await pm82.identify({ base64: CUSTPHOTO82, mime: 'image/jpeg', chatId: 'sim-919000000823', caption: 'Amaze fog lamp garnish' });
      check('with PHOTO_MATCH_AI off no model is asked, and their words still find the website candidates', calls82.length === 0 && noAi82 && (noAi82.candidates[0] || {}).partNo === '71109TSVK10' && !noAi82.match, JSON.stringify(noAi82 && noAi82.candidates.map((c) => c.partNo)));
    } finally {
      ai82._setModel(null);
      Object.assign(config.site, siteWas82);
    }
  }

  // 3 Oct, live, Shubham Maurya (staff): "03C103935C9B9" came back "Rs.302
  // (available)" with no photo, and "image" got "team se bolkar iski photo
  // mangwata hoon". Staff go through the desk, not the customer agent's tools.
  console.log('\n[83] on the sales desk too: the product photo with the portal answer, and "image" sends it');
  {
    const S83 = '919000000831';
    const site83 = { ...config.site };
    const fetchWas83 = global.fetch;
    const JPEG83 = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const r83 = (body, type = 'application/json', status = 200) => ({
      ok: status < 300,
      status,
      headers: { get: () => type },
      json: async () => body,
      text: async () => JSON.stringify(body),
      arrayBuffer: async () => JPEG83.buffer.slice(JPEG83.byteOffset, JPEG83.byteOffset + JPEG83.length),
    });
    global.fetch = async (u, opts = {}) => {
      if (/\/admin\/oauth\/access_token$/.test(u)) return r83({ access_token: 'shpat_desk', expires_in: 86399 });
      if (/graphql\.json$/.test(u)) {
        const b = JSON.parse(opts.body);
        if (/productVariants/.test(b.query) && b.variables.q === 'sku:03C103935C9B9') {
          return r83({ data: { productVariants: { nodes: [{ sku: '03C103935C9B9', product: { title: 'GASKET | VW POLO | #03C103935C9B9', featuredMedia: { preview: { image: { url: 'https://cdn.shopify.com/s/gasket.jpg' } } } } }] } } });
        }
        if (/productVariants/.test(b.query)) return r83({ data: { productVariants: { nodes: [] } } });
        return r83({ data: { products: { nodes: [] } } });
      }
      if (/cdn\.shopify\.com\/s\/gasket\.jpg/.test(u)) return r83('', 'image/jpeg');
      return r83('', 'text/plain', 404);
    };
    Object.assign(config.site, { shopifyStore: 'musclerag.myshopify.com', shopifyToken: '', shopifyClientId: 'cid83', shopifyClientSecret: 'cs83' });
    config.salesTeamNumbers.push(S83);
    const say83 = (body) => customer.transport.injectIncoming({ id: 'wamid.d83-' + Math.random().toString(36).slice(2), from: S83, chatId: 'sim-' + S83, isGroup: false, body, mediaType: 'text' });
    const toS83 = () => customer.transport.outbox.filter((o) => String(o.to).includes(S83));
    // The simulator keeps a photo as { photo: true, text: <caption> }.
    const photoTo = () => toS83().filter((o) => o.photo && /^03C103935C9B9 —/.test(String(o.text || '')));
    try {
      portal.setMockStock([{ part_no: '03C103935C9B9', name: 'Gasket', quantity: 6, price: 302, mrp: 350, vendor: 'Northend' }]);
      customer.transport.outbox.length = 0;
      await say83('03C103935C9B9 1');
      check('a staff member sending a part gets the portal answer and no photo nobody asked for', photoTo().length === 0 && toS83().length > 0, JSON.stringify(toS83()).slice(0, 400));
      customer.transport.outbox.length = 0;
      await say83('image');
      check('"image" sends the photo of the part being discussed', photoTo().length === 1 && /Photo bhej di|Photo sent/.test(JSON.stringify(toS83())), JSON.stringify(toS83()).slice(0, 400));
      check('...and never promises that a person will send it', !/mangwata|team se/i.test(JSON.stringify(toS83())));
      customer.transport.outbox.length = 0;
      await say83('image 57300M55R03');
      check('a part with no photo on the store is said plainly', /57300M55R03 ki photo hamare store|57300M55R03 has no photo/.test(JSON.stringify(toS83())), JSON.stringify(toS83()).slice(0, 300));
    } finally {
      global.fetch = fetchWas83;
      Object.assign(config.site, site83);
      config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(S83), 1);
    }
  }

  // 3 Oct, founder: "it should search the part by itself (max 3 turns it should
  // enable the web search if the bot is not able to understand ... (if the bot
  // is not confident in first search it can skip the further searches)) it
  // should ask the expert in the end ... if the user is not satisfy with the
  // result". The web here is a stand-in; no Gemini is called.
  console.log('\n[84] the bot hunts for a part itself — three rounds at most — and the expert is the last step');
  {
    const ph84 = require('../src/core/partHunt');
    const conv84 = require('../src/core/conversation');
    portal.setMockStock([{ part_no: '95860M55T00', name: 'Cabin Filter', quantity: 5, price: 400, mrp: 520, vendor: 'Northend' }]);
    const nothingOurs = async () => ({ confidence: 'none', candidates: [] });
    const waits = [];
    const sleep84 = async (ms) => { waits.push(ms); };
    const webSays = (answers) => {
      const asked = [];
      const fn = async (q) => { asked.push(q); return answers[asked.length - 1] || ''; };
      fn.asked = asked;
      return fn;
    };

    // ---- a part asked by NAME: the web first (founder, 8 Oct); with nothing
    // from the web, our own catalogue places it ----
    const w1 = webSays([]);
    const h1 = await ph84.hunt({ chatId: 'sim-919000000841', phrase: 'cabin filter brezza', ours: async () => ({ confidence: 'high', candidates: [{ partNo: '95860M55T00', name: 'Cabin Filter', how: 'portal catalogue' }] }), webSearch: w1, sleep: sleep84 });
    check('a part asked by name goes to the web first — the open web, then Boodmo; with nothing there, our own catalogue places it', h1.status === 'found' && w1.asked.length === 2 && /boodmo/i.test(w1.asked[1]) && h1.rounds[0].source === 'web' && h1.rounds[h1.rounds.length - 1].source === 'our catalogue', JSON.stringify(h1.rounds));

    // ---- ours cannot understand it: the web, its number confirmed on the portal ----
    waits.length = 0;
    const w2 = webSays(['PART: 95860-M55T00 | Cabin filter, Brezza 2019 | 95% | boodmo.com']);
    const h2 = await ph84.hunt({ chatId: 'sim-919000000842', phrase: 'brezza 2019 ka AC jaali', ours: nothingOurs, webSearch: w2, sleep: sleep84 });
    check('a part asked by name: the web finds the number, the portal has it and its name matches ("AC jaali" is the Cabin Filter) — shown', h2.status === 'found' && h2.candidates[0].partNo === '95860M55T00' && h2.rounds.length === 1 && w2.asked.length === 1, JSON.stringify(h2));
    check('...with no wait before the first web search', JSON.stringify(waits) === '[]', JSON.stringify(waits));

    // ---- the first web search has nothing at all: Boodmo is still asked
    // (founder, 31 Oct), and then the rest is skipped ----
    waits.length = 0;
    const w3 = webSays(['I could not find anything about this.', 'should never be asked']);
    const h3 = await ph84.hunt({ chatId: 'sim-919000000843', phrase: 'woh gol wala purza', ours: nothingOurs, webSearch: w3, sleep: sleep84 });
    check('a web round with no lead at all still asks Boodmo, then skips the further searches', h3.status === 'nothing' && w3.asked.length === 2 && /boodmo/i.test(w3.asked[1]) && h3.rounds.filter((r) => r.source === 'web').length === 2, JSON.stringify(h3.rounds));

    // ---- leads the portal does not know: one more round, then stop — three at most ----
    waits.length = 0;
    const w4 = webSays(['Try 12345X99Z01.', 'Also seen as 12345X99Z02.', 'a fourth round must never happen']);
    const h4 = await ph84.hunt({ chatId: 'sim-919000000844', phrase: 'some rare bracket', ours: nothingOurs, webSearch: w4, sleep: sleep84 });
    check('weak leads earn one more round, never more than three in all', h4.status === 'nothing' && h4.rounds.filter((r) => r.source === 'web').length === 2 && w4.asked.length === 2 && w4.asked[0] !== w4.asked[1], JSON.stringify(h4.rounds));
    check('...with a wait before the second', JSON.stringify(waits) === '[1000]', JSON.stringify(waits));
    check('...and the web leads kept for the expert', h4.webCandidates.includes('12345X99Z01') && h4.webCandidates.includes('12345X99Z02'), JSON.stringify(h4.webCandidates));

    // ---- nothing from the web or our catalogue: the portal's RELATED parts
    // are shown, every one (founder, 31 Oct: "never show not found on dealer
    // portal or nothing related match found") ----
    {
      const av84 = require('../src/core/availability');
      const byNameWas84 = av84.byName;
      const rows84 = Array.from({ length: 12 }, (_, k) => ({ partNo: 'BRK' + String(k).padStart(3, '0'), name: 'SIDE MIRROR BRACKET ' + k }));
      av84.byName = async (q) => (/bracket/i.test(q) ? { total: rows84.length, top: [...rows84, { partNo: 'HRN001', name: 'HORN 12V' }] } : { total: 0, top: [] });
      try {
        const w5 = webSays([]);
        const h5 = await ph84.hunt({ chatId: 'sim-919000000845', phrase: 'side mirror bracket xyz-model', ours: async () => ({ confidence: 'none', candidates: [], close: [] }), webSearch: w5, sleep: sleep84 });
        check('nothing from the web or our catalogue: the related parts on the portal are offered, not "nothing"', h5.status === 'options' && h5.candidates.every((c) => /^BRK/.test(c.partNo)) && h5.rounds.some((r) => /related/.test(r.source)), JSON.stringify(h5).slice(0, 300));
        check('...all of them up to ten, not five', h5.candidates.length === ph84.OPTIONS_MAX && ph84.OPTIONS_MAX === 10, String(h5.candidates.length));
        const h6 = await ph84.hunt({ chatId: 'sim-919000000846', phrase: '12345X99Z77', ours: async () => ({ confidence: 'none', candidates: [], close: [] }), webSearch: webSays([]), sleep: sleep84 });
        check('...but a part number they typed is never "related" to other products', h6.status === 'nothing', JSON.stringify(h6.candidates));
      } finally {
        av84.byName = byNameWas84;
      }
    }

    // ---- the gate: the expert is the last step ----
    check('no search yet: the expert is held back — search first', !ph84.mayEscalate('sim-919000000849').ok && /find_part/.test(ph84.mayEscalate('sim-919000000849').why));
    check('the search found nothing: the expert may be asked', ph84.mayEscalate('sim-919000000843').ok);
    check('the search found something: held back until the customer has seen it', !ph84.mayEscalate('sim-919000000842').ok && /check_stock_and_price/.test(ph84.mayEscalate('sim-919000000842').why));
    // A real reply comes after the search, never in the same millisecond; the
    // gate counts only what comes after (a "nahi" in the very message that
    // started the search is not a rejection of its result).
    await new Promise((r) => setTimeout(r, 5));
    conv84.record('sim-919000000842', 'customer', 'kitne ka hai?');
    check('...a reply that is not a "no" does not open the way', !ph84.mayEscalate('sim-919000000842').ok);
    conv84.record('sim-919000000842', 'customer', 'nahi ye wala nahi hai, dusra chahiye');
    check('...and the customer saying it is not theirs does', ph84.mayEscalate('sim-919000000842').ok);

    // ---- ask_a_person itself refuses a part question with no search ----
    const esc84 = require('../src/agent/tools/escalation');
    const refused84 = JSON.parse(await esc84.askAPerson.invoke({ item: 'brake wala pipe', reason: 'not_in_catalogue', tellCustomer: 'checking' }, { configurable: { chatId: 'sim-919000000848', bot: customer } }));
    check('ask_a_person refuses a part question the bot has not searched for itself', refused84.asked === false && refused84.refused === 'search_first', JSON.stringify(refused84));
  }

  // 3 Oct, founder: the orders that stalled today for payment, enquiries kept
  // and recalled once the payment is cleared, and the agent-wise pendency to
  // Arun Sir and Prateek Sir.
  console.log('\n[85] enquiries held on a payment: kept, recalled, and in the day-end pendency');
  {
    const pend85 = require('../src/core/pendency');
    const pay85 = require('../src/core/payments');
    const AGENT85 = '919000000851';
    const CHAT85 = 'sim-' + AGENT85;
    const teamWas85 = { ...config.creation.team };
    const dueWas85 = pay85.dueOf;
    let due85 = 5000;
    pay85.dueOf = async () => ({ due: due85, owed: due85, chequeAmount: 0, cheques: [] });
    config.creation.team[AGENT85] = 'Ronak Test';
    config.salesTeamNumbers.push(AGENT85);
    const req85 = pay85.open({ chatId: CHAT85, phone: AGENT85, customer: 'Mehta Auto Store', buyerId: 7, due: 5000, orderId: 'ORD-T851' });
    const order85 = {
      id: 'ORD-T851', chatId: CHAT85, status: 'awaitingPayment', paymentId: req85.id, punchedBy: AGENT85, heldAt: Date.now(), createdAt: new Date().toISOString(),
      portalCustomer: { name: 'Mehta Auto Store', buyerId: 7 },
      lines: [{ item: '16510M65L10', partNo: '16510M65L10', qty: 2, price: 250, available: 40, source: 'portal' }],
    };
    store.orders().push(order85);
    portal.setMockStock([{ part_no: '16510M65L10', name: 'Oil Filter', quantity: 40, price: 250, mrp: 310, vendor: 'Northend' }]);
    const say85 = (body) => customer.transport.injectIncoming({ id: 'wamid.p85-' + Math.random().toString(36).slice(2), from: AGENT85, chatId: CHAT85, isGroup: false, body, mediaType: 'text' });
    const to85 = () => customer.transport.outbox.filter((o) => String(o.to).includes(AGENT85)).map((o) => o.text || '').join('\n');
    try {
      // ---- the day-end pendency ----
      const r85 = pend85.build();
      check('the day-end summary lists today\'s orders that stalled for payment', /Aaj payment na aane se ruke orders: 1/.test(r85.text) && /ORD-T851 — Mehta Auto Store/.test(r85.text), r85.text.slice(0, 300));
      check('...and the pendency agent by agent, with the customer and what they owe', /\*Ronak Test\* — 1 customer\(s\), 1 enquiry\(s\), baaki Rs\.5,000/.test(r85.text) && /Mehta Auto Store — ORD-T851/.test(r85.text), r85.text);
      customer.transport.outbox.length = 0;
      const sent85 = await pend85.send(customer);
      const toArun = customer.transport.outbox.filter((o) => String(o.to).includes('919773900582')).map((o) => o.text || '').join('\n');
      const toPrateek = customer.transport.outbox.filter((o) => String(o.to).includes('919999492550')).map((o) => o.text || '').join('\n');
      check('...and it goes to Arun Sir and Prateek Sir', sent85.sent === 2 && /Day-end pendency/.test(toArun) && /Day-end pendency/.test(toPrateek), JSON.stringify(customer.transport.outbox.map((o) => o.to)));

      // ---- enquiry storage: the agent lists and recalls ----
      customer.transport.outbox.length = 0;
      await say85('pending enquiry');
      check('"pending enquiry" shows the agent\'s held enquiries, numbered', /1\. ORD-T851 — Mehta Auto Store/.test(to85()) && /recall/.test(to85()), to85().slice(0, 300));
      customer.transport.outbox.length = 0;
      await say85('recall 1');
      check('a recall while the customer still owes keeps it saved, and says how much', /abhi bhi Rs\.5,000 baaki|still owes Rs\.5,000/.test(to85()) && order85.status === 'awaitingPayment', to85().slice(0, 200));
      due85 = 0;
      customer.transport.outbox.length = 0;
      await say85('recall ORD-T851');
      check('once the balance is clear, the recall shows today\'s stock and price and asks before punching', /balance (is )?clear/.test(to85()) && /16510M65L10 x2 — available/.test(to85()) && /Punch karun|Punch it/.test(to85()) && order85.status === 'awaitingPayment', to85().slice(0, 300));
      customer.transport.outbox.length = 0;
      await say85('haan');
      check('"haan" punches the same enquiry — it leaves the held list', order85.status !== 'awaitingPayment' && Boolean(order85.releasedAt) && order85.releasedBy === 'Ronak Test', JSON.stringify({ s: order85.status, so: order85.soNumber, by: order85.releasedBy }));
      check('...and the payment it waited on is closed, on the agent\'s word', pay85.find(req85.id).status === 'settled' && pay85.find(req85.id).settledBy === 'Ronak Test');
      check('...and the day-end summary counts it as gone ahead today', /aaj aage gaye:.*ORD-T851 → SO/.test(pend85.build().text));
    } finally {
      pay85.dueOf = dueWas85;
      config.creation.team = teamWas85;
      config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(AGENT85), 1);
    }
  }

  // Founder, 5 Oct: "if agent send any customer chaque then forward that
  // chaque image to anurag with customer detail and agent name and when anurag
  // update the pdc then bot send msg to agent and customer that chaque rs
  // submitted and if he still due balance show them if not then send his
  // order recall which is waiting show and when agent or customer confirm the
  // order order get punch and then send msg".
  console.log('\n[85b] a cheque photo from an agent: to Anurag, then — once the PDC is on the portal — to the agent and the customer, and the held order punched on "haan"');
  {
    const chq = require('../src/core/chequeSubmissions');
    const pay = require('../src/core/payments');
    const esc = require('../src/core/escalation');
    const AG = '919000000855';
    const CUST = '919811000077';
    const ANURAG = '919971194578';
    const teamWas = { ...config.creation.team };
    const accWas = { ...config.payments.accountants };
    const dueWas = pay.dueOf;
    let due = 59200;
    pay.dueOf = async () => ({ due, owed: due, chequeAmount: 0, cheques: [] });
    config.creation.team[AG] = 'Cheque Agent';
    config.payments.accountants = { [ANURAG]: 'Anurag' };
    config.salesTeamNumbers.push(AG);
    for (const n of [AG, CUST, ANURAG]) esc.noteInbound(n);
    portal.setMockCustomers([{ id: 8194, name: 'Jyoti Lubricants', phone: '9811000077', mobile: '9811000077' }]);
    portal.setMockPdc({ balance: {}, cheques: [{ txn_id: 1001, acc_id: 8194, status: 'cleared', pdc_number: '111111', pdc_amount: '5000.00' }] });
    portal.setMockStock([{ part_no: '16510M65L10', name: 'Oil Filter', quantity: 40, price: 250, mrp: 310, vendor: 'Northend' }]);
    const req = pay.open({ chatId: 'sim-' + AG, phone: AG, customer: 'Jyoti Lubricants', buyerId: 8194, due: 59200, orderId: 'ORD-CHQ1' });
    const order = {
      id: 'ORD-CHQ1', chatId: 'sim-' + AG, status: 'awaitingPayment', paymentId: req.id, punchedBy: AG, heldAt: Date.now(), createdAt: new Date().toISOString(),
      portalCustomer: { name: 'Jyoti Lubricants', buyerId: 8194, phone: CUST },
      lines: [{ item: '16510M65L10', partNo: '16510M65L10', qty: 2, price: 250, available: 40, source: 'portal' }],
    };
    store.orders().push(order);
    const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
    const say = (from, body, extra = {}) => customer.transport.injectIncoming({ id: 'wamid.q85b-' + Math.random().toString(36).slice(2), from, chatId: 'sim-' + from, isGroup: false, body, mediaType: 'text', ...extra });
    const out = () => customer.transport.outbox;
    const to = (n) => out().filter((o) => String(o.to).includes(n)).map((o) => o.text || '').join('\n');
    try {
      // ---- the photo, with no customer named: asked whose ----
      out().length = 0;
      await say(AG, 'cheque', { hasMedia: true, mediaType: 'image', mediaBase64: JPEG, mediaMime: 'image/jpeg' });
      check('a cheque photo with no customer: the agent is asked whose it is', /kis customer ka|Whose cheque/i.test(to(AG)) && !to(ANURAG), to(AG));
      out().length = 0;
      await say(AG, '9811000077');
      // (The test portal answers two accounts for any number; the live one maps it to one.)
      check('...a number with two accounts on it: the agent picks', /Kaunsa|Which one/.test(to(AG)) && /Jyoti Lubricants/.test(to(AG)), to(AG));
      out().length = 0;
      await say(AG, '2');
      const id = chq.idIn(to(AG));
      const toAnurag = out().filter((o) => String(o.to).includes(ANURAG));
      check('...the mobile number files it and the photo goes to Anurag', Boolean(id) && toAnurag.length === 1 && toAnurag[0].photo === true, JSON.stringify(toAnurag).slice(0, 300));
      check('...with the customer, the agent, what is due and how to close it', /Jyoti Lubricants/.test(to(ANURAG)) && /Sent by agent: Cheque Agent/.test(to(ANURAG)) && /Due now: Rs\.59,200/.test(to(ANURAG)) && new RegExp('done ' + id).test(to(ANURAG)), to(ANURAG));
      check('...the agent is told it went, and that they and the customer hear when it is entered', new RegExp(id).test(to(AG)) && /Anurag/.test(to(AG)), to(AG));

      // ---- nothing on the portal yet ----
      out().length = 0;
      await say(ANURAG, `done ${id}`);
      check('"done" before the PDC is on the portal: Anurag is told it is not there yet', /abhi nahi dikha|not .*yet/i.test(to(ANURAG)) && chq.get(id).status === 'with accounts', to(ANURAG));

      // ---- Anurag enters it; the cheque covers the due ----
      portal.setMockPdc({ balance: {}, cheques: [{ txn_id: 1001, acc_id: 8194, status: 'cleared', pdc_number: '111111', pdc_amount: '5000.00' }, { txn_id: 1376, acc_id: 8194, status: 'collected', pdc_number: '298753', pdc_amount: '59200.00', bank_name: 'Canara Bank', created_user_name: 'Anurag' }] });
      due = 0;
      out().length = 0;
      const found = await customer.checkChequeSub(chq.get(id));
      check('the watcher finds the new PDC on the customer\'s account', found === true && chq.get(id).status === 'entered' && chq.get(id).entered.txnId === 1376);
      check('...the agent and the customer are told the cheque amount was submitted', /Rs\.59,200/.test(to(AG)) && /298753/.test(to(AG)) && /submit/i.test(to(AG)) && /Rs\.59,200/.test(to(CUST)) && /submit/i.test(to(CUST)), to(AG) + ' || ' + to(CUST));
      check('...nothing due: the order that waited is shown with today\'s stock and price, and they are asked to punch it', /ORD-CHQ1/.test(to(AG)) && /16510M65L10 x2 — available/.test(to(AG)) && /Punch karun|Punch it/.test(to(AG)) && /ORD-CHQ1/.test(to(CUST)), to(AG));

      // ---- the customer says "haan" ----
      out().length = 0;
      await say(CUST, 'haan');
      check('the customer\'s "haan" punches the held order', order.status !== 'awaitingPayment' && Boolean(order.releasedAt), JSON.stringify({ s: order.status }));
      check('...the customer hears the result, and the agent is told who confirmed it', /ORD-CHQ1/.test(to(CUST)) && /ORD-CHQ1/.test(to(AG)) && /confirm/i.test(to(AG)), to(CUST) + ' || ' + to(AG));
      check('...the payment it waited on is closed', pay.find(req.id).status === 'settled');
      out().length = 0;
      await say(AG, 'haan');
      check('...and a second "haan" from the agent punches nothing twice', !/ORD-CHQ1: /.test(to(AG)), to(AG));

      // ---- still due: shown, nothing offered ----
      out().length = 0;
      await say(AG, 'cheque 9811000077', { hasMedia: true, mediaType: 'image', mediaBase64: JPEG, mediaMime: 'image/jpeg' });
      check('a cheque photo with the mobile number in its caption goes straight to the accounts on that number', /Kis customer ka|Which customer/.test(to(AG)) && /Jyoti Lubricants/.test(to(AG)), to(AG));
      out().length = 0;
      await say(AG, '2');
      const id2 = chq.idIn(to(AG));
      check('...and is filed', Boolean(id2) && id2 !== id, to(AG));
      portal.setMockPdc({ balance: {}, cheques: [{ txn_id: 1376, acc_id: 8194, status: 'collected', pdc_number: '298753', pdc_amount: '59200.00' }, { txn_id: 1390, acc_id: 8194, status: 'collected', pdc_number: '300001', pdc_amount: '10000.00' }] });
      due = 4000;
      out().length = 0;
      await customer.checkChequeSub(chq.get(id2));
      check('...a cheque that leaves a balance: both are told what is still due, and no order is offered', /Rs\.10,000/.test(to(AG)) && /Rs\.4,000/.test(to(AG)) && /Rs\.4,000/.test(to(CUST)) && !/Punch/.test(to(AG)), to(AG));

      // ---- the dashboard ----
      const row = require('../src/core/dashboardData').build().cheques.find((x) => x.id === id);
      check('the dashboard shows it: sent by the agent, entered, order punched — with who and when', row && row.agent === 'Cheque Agent' && row.status === 'order punched' && row.amount === 59200 && row.steps.length >= 3, JSON.stringify(row || null).slice(0, 500));
    } finally {
      pay.dueOf = dueWas;
      config.creation.team = teamWas;
      config.payments.accountants = accWas;
      config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(AG), 1);
      portal.setMockPdc({ balance: {}, cheques: [] });
      portal.setMockCustomers([]);
    }
  }

  // 5 Oct, live, Nirmal (opening Shiv Hardware and Fitting House): every
  // photo he sent — before the form and during it — was answered "Couldn't
  // read part numbers"; "Hardware and electrical" turned his chat to English;
  // and "30000" (the credit limit) got an old line about the shop photo back
  // instead of the form's next question.
  console.log('\n[66n] an agent opening an account: his photos go with the form, his language stays, and the form asks its own next question');
  {
    const cc = require('../src/core/customerCreate');
    const ai = require('../src/core/ai');
    const lang = require('../src/core/lang');
    const staffAgent = require('../src/agent/staff');
    const AG = '919000000661';
    const CH = 'sim-' + AG;
    const teamWas = { ...config.creation.team };
    const shopWas = ai.readShopPhoto;
    const handleWas = staffAgent.handle;
    config.creation.team[AG] = 'Nirmal Test';
    config.salesTeamNumbers.push(AG);
    const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
    const say = (body, extra = {}) => customer.transport.injectIncoming({ id: 'wamid.n66-' + Math.random().toString(36).slice(2), from: AG, chatId: CH, isGroup: false, body, mediaType: 'text', ...extra });
    const photo = () => say('', { hasMedia: true, mediaType: 'image', mediaBase64: JPEG, mediaMime: 'image/jpeg' });
    const to = () => customer.transport.outbox.filter((o) => String(o.to).includes(AG)).map((o) => o.text || '').join('\n');
    try {
      cc.cancel(CH);
      lang.set(CH, 'hi');
      // ---- a photo before "new party create" ----
      ai.readShopPhoto = async () => ({ isShop: true, hasBanner: true, bannerText: 'SHIV HARDWARE', why: 'board reads' });
      customer.transport.outbox.length = 0;
      await photo();
      check('an agent\'s shop photo is not asked about part numbers: "naya customer (party) bana dun?"', /shop ki photo lag rahi hai/.test(to()) && /naya customer \(party\) bana dun/.test(to()) && !/part number/i.test(to()), to());
      customer.transport.outbox.length = 0;
      await say('haan');
      check('...his "haan" opens the account form, with that photo as the shop photo', Boolean(cc.pending(CH)) && Boolean(cc.pending(CH).answers.shopPhoto) && /form ke saath|with this form/.test(to()), to());
      // "New party creat" opens it too, and a photo that is not a shop gets no demand for part numbers
      cc.cancel(CH);
      ai.readShopPhoto = async () => ({ isShop: false, hasBanner: false, bannerText: null, why: 'not a shop' });
      customer.transport.outbox.length = 0;
      await photo();
      check('a photo that is not a shop: he is asked if it is for a new party, not told to send a clearer photo', /new party create/.test(to()) && !/saaf photo bhejiye|Couldn't read part numbers/.test(to()), to());
      customer.transport.outbox.length = 0;
      await say('New party creat');
      check('"New party creat" opens the account form, and the photo goes with it', Boolean(cc.pending(CH)) && /form ke saath|with this form/.test(to()), to());

      // ---- a photo while the form waits on another question: kept, never a parts list ----
      ai.readShopPhoto = async () => ({ isShop: false, hasBanner: false, bannerText: null, why: 'a visiting card' });
      customer.transport.outbox.length = 0;
      await photo();
      check('a photo during the form (a visiting card) is kept for the approver, in Hinglish, and the question is asked again', /form ke saath rakh li/.test(to()) && !/part number/i.test(to()) && (cc.pending(CH)._extra || []).length === 2, to());

      // ---- a form answer with an English word does not turn the chat English ----
      await say('Hardware and electrical');
      check('"Hardware and electrical" as a form answer leaves the chat in Hinglish', lang.of(CH) === 'hi', lang.of(CH));

      // ---- the form moved on: its own next question goes out, not the agent's stale words ----
      cc.cancel(CH);
      cc.start(CH, AG, (en, hi) => hi || en, { forSomeoneElse: true });
      const idx0 = cc.pending(CH).idx;
      staffAgent.handle = async (bot, m) => {
        const step = await cc.answer(CH, m, String(m.body || ''), (en, hi) => hi || en);
        return { handled: true, reply: 'Sir, shop ki photo ke bina naya account create nahi ho payega.', deskCalls: 1, deskSaid: [step ? step.reply : '(the desk said nothing)'] };
      };
      customer.transport.outbox.length = 0;
      await customer.askStaffAgent({ id: 'wamid.n66-x', from: AG, chatId: CH, isGroup: false, body: '7062076762', mediaType: 'text' });
      check('when the form moves on, the form\'s own next question goes out — not the agent\'s old line', cc.pending(CH).idx !== idx0 && !/shop ki photo ke bina/.test(to()) && to().length > 0, to());
    } finally {
      staffAgent.handle = handleWas;
      ai.readShopPhoto = shopWas;
      cc.cancel(CH);
      config.creation.team = teamWas;
      config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(AG), 1);
    }
  }

  // 3 Oct, founder: "Morning mei ... kitna customer ka outstanding hai ...
  // complete customer total to prateek sir and arun sir" — "Every ledger
  // should be fetched with Agent mapping Only". Odoo's rows are handed in.
  console.log('\n[86] the morning outstanding, agent by agent, to Prateek Sir and Arun Sir');
  {
    const am86 = require('../src/core/agentMap');
    const or86 = require('../src/core/outstandingReport');
    am86.fromRows([
      { id: 265, name: 'Kalra Motors', mobile: '9811000001', odoo_partner_id: 101, group_name: 'Agent Seema- 9289015775' },
      { id: 266, name: 'Farman Motors', mobile: '9811000002', odoo_partner_id: 102, group_name: 'Agent Seema- 9289015775' },
      { id: 267, name: 'Arjun Motors', mobile: '9811000003', odoo_partner_id: 103, group_name: 'Agent Roshan Mishra- 9953943927' },
      { id: 268, name: 'Unmapped Co', mobile: '9811000004', odoo_partner_id: 104, group_name: 'Sundry Debtors' },
      { id: 269, name: 'Paid Up Motors', mobile: '9811000005', odoo_partner_id: 105, group_name: 'Agent Seema- 9289015775' },
    ]);
    const rows86 = [
      { id: 101, name: 'Kalra Motors', credit: 56031.24 },
      { id: 102, name: 'Farman Motors', credit: 6856 },
      { id: 103, name: 'Arjun Motors', credit: 289487.24 },
      { id: 104, name: 'Unmapped Co', credit: 500 },
      { id: 999, name: 'Only In Odoo', credit: 100 },
      { id: 105, name: 'Paid Up Motors', credit: 0.4 },
    ];
    const r86 = await or86.build(new Date(), { odooRows: rows86 });
    const names86 = r86.agents.map((a) => a.agent);
    check('every outstanding customer is grouped under the agent the portal maps them to', names86[0] === 'Roshan Mishra' && names86[1] === 'Seema' && r86.agents[1].customers.length === 2 && r86.agents[1].customers[0].name === 'Kalra Motors', JSON.stringify(names86));
    check('...an account with no agent, and one only in Odoo, are shown apart — never folded into an agent', names86.includes('No agent mapped (Sundry Debtors)') && names86.includes('Not on the portal'), JSON.stringify(names86));
    check('...the complete total is every customer\'s outstanding, under a rupee left out', Math.round(r86.total) === Math.round(56031.24 + 6856 + 289487.24 + 500 + 100) && r86.customers === 5, String(r86.total));
    const t86 = or86.text(r86);
    check('the WhatsApp summary gives the total and each agent\'s customers and amount', /Total: \*Rs\.3,52,974\* — 5 customer\(s\)/.test(t86) && /1\. Roshan Mishra — 1 customer\(s\) — Rs\.2,89,487/.test(t86) && /2\. Seema — 2 customer\(s\) — Rs\.62,887/.test(t86), t86);
    const pdf86 = await require('../src/core/pdf').outstandingPdf(r86);
    check('...and the PDF with every customer under their agent is a real PDF', Buffer.isBuffer(pdf86) && pdf86.slice(0, 5).toString() === '%PDF-' && pdf86.length > 1500, String(pdf86 && pdf86.length));
    customer.transport.outbox.length = 0;
    const s86 = await or86.send(customer, new Date(), { odooRows: rows86 });
    const got86 = customer.transport.outbox.map((o) => String(o.to)).join(',');
    check('it goes to Prateek Sir and Arun Sir', s86.sent === 2 && got86.includes('919999492550') && got86.includes('919773900582'), got86);
    const pend86 = require('../src/core/pendency');
    check('the day-end pendency now names the PORTAL\'s agent for a mapped customer', pend86.agentOf({ portalCustomer: { name: 'Kalra Motors', buyerId: 265 }, punchedBy: '919000000851' }).name === 'Seema');
    // A five-account "customer list" left behind would make every later
    // fixture account look archived (agentMap.listed).
    fs.rmSync(path.join(config.dataDir, 'agent-map.json'), { force: true });
    am86._reset();
  }

  // 3 Oct, founder: "Signed copy of bill (recieving of product) should also
  // come if any agent wants for its customer and customer wants for himself."
  console.log('\n[87] the signed bill (receiving copy): to an agent for their customer, to a customer for their own order');
  {
    const SIGNED = Buffer.from('%PDF-1.7\n% signed receiving copy\n');
    portal._setMockLookups({
      pods: {
        1689: { found: true, orderId: 1689, podId: 594, buffer: SIGNED, mime: 'application/pdf', filename: 'SO_236711_delivered.pdf', uploadedAt: '2026-10-02T17:54:07+05:30', invoiceNo: 'CT-DL-26-27/3634', outcome: 'delivered' },
        1700: { found: false, status: 'dispatched' },
      },
    });
    const AG87 = '919000000871';
    config.salesTeamNumbers.push(AG87);
    const say87 = (body) => customer.transport.injectIncoming({ id: 'wamid.s87-' + Math.random().toString(36).slice(2), from: AG87, chatId: 'sim-' + AG87, isGroup: false, body, mediaType: 'text' });
    const to87 = () => customer.transport.outbox.filter((o) => String(o.to).includes(AG87));
    const orderWas87 = portal.order;
    try {
      // ---- the agent ----
      customer.transport.outbox.length = 0;
      await say87('1689 ka signed bill');
      const doc87 = to87().find((o) => o.document);
      check('an agent asking "1689 ka signed bill" gets the signed PDF, named and captioned with the bill', Boolean(doc87) && doc87.mime === 'application/pdf' && /CT-DL-26-27-3634/.test(doc87.filename) && /Signed bill — order 1689 · CT-DL-26-27\/3634/.test(doc87.text), JSON.stringify(to87()).slice(0, 300));
      customer.transport.outbox.length = 0;
      await say87('1700 ka signed bill');
      check('...an order not signed for yet says where it is, and sends nothing', !to87().some((o) => o.document) && /abhi upload nahi hua|no signed bill yet/.test(to87().map((o) => o.text).join(' ')) && /dispatched/.test(to87().map((o) => o.text).join(' ')), JSON.stringify(to87().map((o) => o.text)));
      customer.transport.outbox.length = 0;
      await say87('1689 ka bill');
      check('...while "1689 ka bill" is still the ordinary invoice, not the signed copy', !to87().some((o) => o.document && /Signed bill/.test(o.text)));

      // ---- 3 Oct, live (7355374975): a customer looked up, the desk asks
      // "Order isi customer ke liye hai?", and "Signed copy" got that question
      // back instead of the bill.
      portal.setMockCustomers([{ id: 265, name: 'Kalra Motors', phone: '9910561996', mobile: '9910561996' }]);
      portal.recentOrders = ((was) => {
        const fn = async () => [{ order_id: 1689, customer_name: 'Kalra Motors', order_date: '2026-10-02T10:00:00' }];
        fn.was = was;
        return fn;
      })(portal.recentOrders);
      customer.transport.outbox.length = 0;
      await say87('9910561996');
      // Two accounts answer here: "Signed copy" first asks which, not a name search.
      await say87('Signed copy');
      check('...with two customers shown, a desk request asks which one first — it is not searched as a name', !/No customer called/.test(to87().map((o) => o.text).join(' ')) && /kaunsa customer|Which customer first/i.test(to87().map((o) => o.text).join(' ')), JSON.stringify(to87().map((o) => o.text)).slice(0, 300));
      // Shubham's own steps: a fresh start, the customer looked up by name, the
      // card with "Order isi customer ke liye hai?", then "Signed copy".
      await say87('hi');
      customer.transport.outbox.length = 0;
      await say87('check customer Kalra Motors');
      const asked87 = to87().map((o) => o.text).join(' ');
      customer.transport.outbox.length = 0;
      await say87('Signed copy');
      const sc87 = to87().find((o) => o.document);
      check('with the customer card and its question waiting, "Signed copy" sends the signed bill of the customer on the card', /kya kaam karna hai|What do you want to do/.test(asked87) && Boolean(sc87) && /order 1689/.test(sc87.text), JSON.stringify(to87().map((o) => o.text)).slice(0, 400));
      portal.recentOrders = portal.recentOrders.was;

      // ---- the customer, their own order only ----
      portal.order = async (id) => (String(id) === '1689' ? { order_id: 1689, customer_name: 'Mock Customer', buyer_phone: '9000000872' } : { order_id: Number(id), customer_name: 'Someone Else', buyer_phone: '9999999999' });
      const fulfil87 = require('../src/agent/tools/fulfilment');
      const cfg87 = { configurable: { chatId: 'sim-919000000872', phone: '919000000872', bot: customer } };
      customer.transport.outbox.length = 0;
      const own87 = JSON.parse(await fulfil87.signedBill.invoke({ orderId: '1689' }, cfg87));
      const cdoc87 = customer.transport.outbox.find((o) => String(o.to).includes('919000000872') && o.document);
      check('a customer asking for the signed bill of their own order gets the PDF', own87.sent === true && Boolean(cdoc87) && /order 1689/.test(cdoc87.text), JSON.stringify(own87));
      customer.transport.outbox.length = 0;
      const other87 = JSON.parse(await fulfil87.signedBill.invoke({ orderId: '1650' }, cfg87));
      check('...but never the signed bill of an order on another account — nothing is sent, and whose it is is not said', other87.sent === false && /not on their account/.test(other87.why) && !/Someone Else/.test(JSON.stringify(other87)) && !customer.transport.outbox.some((o) => o.document), JSON.stringify(other87));
    } finally {
      portal.order = orderWas87;
      portal._setMockLookups({});
      config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(AG87), 1);
    }
  }

  // 3 Oct, founder: "read customer mapping of all the agent through dealer
  // portal and map agent with there customers and Day end Summary of Agents
  // Customer Pendency should be received, agent mapping jis bhi customer ke
  // saath hai agent gets the data".
  console.log('\n[88] each agent gets their own customers\' day-end pendency');
  {
    const am88 = require('../src/core/agentMap');
    const pend88 = require('../src/core/pendency');
    const esc88 = require('../src/core/escalation');
    am88.fromRows([
      { id: 501, name: 'Kalra Motors', mobile: '9811000001', odoo_partner_id: 1501, group_name: 'Agent Seema- 9289015775' },
      { id: 502, name: 'Farman Motors', mobile: '9811000002', odoo_partner_id: 1502, group_name: 'Agent Seema- 9289015775' },
      { id: 503, name: 'Arjun Motors', mobile: '9811000003', odoo_partner_id: 1503, group_name: 'Agent Roshan Mishra- 9953943927' },
      { id: 504, name: 'Sundry Shop', mobile: '9811000004', odoo_partner_id: 1504, group_name: 'Sundry Debtors' },
    ]);
    const rows88 = [{ id: 1501, credit: 56031 }, { id: 1502, credit: 6856 }, { id: 1503, credit: 289487 }, { id: 1504, credit: 900 }];
    const held88 = { id: 'ORD-88001', chatId: 'sim-919289015775', status: 'awaitingPayment', heldAt: Date.now(), createdAt: new Date().toISOString(), portalCustomer: { name: 'Kalra Motors', buyerId: 501 }, lines: [{ partNo: '16510M65L10', item: '16510M65L10', qty: 2, price: 250 }] };
    store.orders().push(held88);
    try {
      const d88 = await pend88.agentDigests(new Date(), { odooRows: rows88 });
      const seema = d88.find((d) => d.phone === '919289015775');
      const roshan = d88.find((d) => d.phone === '919953943927');
      check('every agent the portal maps customers to gets a summary of THEIR customers only', d88.length === 2 && seema && roshan && seema.due.customers.length === 2 && roshan.due.customers.length === 1 && Math.round(seema.due.total) === 62887, JSON.stringify(d88.map((d) => [d.agent, d.due.total, d.held.length])));
      check('...a customer in no agent\'s group goes to nobody', !d88.some((d) => d.due.customers.some((c) => c.name === 'Sundry Shop')));
      check('...and the held orders of their customers are in it', seema.held.length === 1 && seema.held[0].id === 'ORD-88001' && roshan.held.length === 0);
      const t88 = pend88.agentText(seema, new Date());
      check('the message names the held order, how to recall it, and their customers\' outstanding', /Payment pe ruke orders: 1\* \(aaj 1\)/.test(t88) && /ORD-88001 — Kalra Motors/.test(t88) && /recall ORD-/.test(t88) && /Aapke customers ka outstanding: Rs\.62,887\* — 2 customer\(s\)/.test(t88) && /1\. Kalra Motors — Rs\.56,031/.test(t88), t88);

      // Seema has written today; Roshan has not.
      esc88.noteInbound('919289015775');
      customer.transport.outbox.length = 0;
      const s88 = await pend88.sendAgents(customer, new Date(), { odooRows: rows88 });
      const toSeema = customer.transport.outbox.filter((o) => String(o.to).includes('919289015775'));
      check('each agent is sent their own', s88.agents === 2 && toSeema.length === 1 && /Namaste Seema ji/.test(toSeema[0].text) && !/Arjun Motors/.test(toSeema[0].text), JSON.stringify(s88));
      check('...one whose WhatsApp window is shut is kept for when they next write', s88.queued === 1);
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ id: 'wamid.r88', from: '919953943927', chatId: 'sim-919953943927', isGroup: false, body: 'hi', mediaType: 'text' });
      const toRoshan = customer.transport.outbox.filter((o) => String(o.to).includes('919953943927')).map((o) => o.text || '').join('\n');
      check('...and gets it the moment they do', /Aapki day-end pendency/.test(toRoshan) && /Arjun Motors — Rs\.2,89,487/.test(toRoshan), toRoshan.slice(0, 200));
    } finally {
      held88.status = 'cancelled';
      fs.rmSync(path.join(config.dataDir, 'agent-map.json'), { force: true });
      am88._reset();
    }
  }

  // 3 Oct, founder: "Credit Note Request done by agent should be there which
  // should come to prateek sir, arun sir, accounts Team."
  console.log('\n[89] a credit note asked for by an agent: to Prateek Sir, Arun Sir and accounts, and back');
  {
    const cn89 = require('../src/core/creditNotes');
    const esc89 = require('../src/core/escalation');
    const AG89 = '919000000891';
    const PRATEEK = '919999492550', ARUN = '919773900582', ANURAG = '919971194578';
    const teamWas89 = { ...config.creation.team };
    // CREDIT_NOTE_APPROVERS set: the approval step this section tests. By
    // default nobody approves (founder, 5 Oct) — see [89b].
    const apprWas89 = config.creditNoteApprovers;
    const whWas89 = config.creditNoteWarehouse;
    config.creditNoteApprovers = { [PRATEEK]: 'Prateek Sir', [ARUN]: 'Arun Sir' };
    config.creation.team[AG89] = 'Ronak Test';
    config.salesTeamNumbers.push(AG89);
    for (const n of [AG89, PRATEEK, ARUN, ANURAG]) esc89.noteInbound(n);
    const from89 = (who, body) => customer.transport.injectIncoming({ id: 'wamid.c89-' + Math.random().toString(36).slice(2), from: who, chatId: 'sim-' + who, isGroup: false, body, mediaType: 'text' });
    const to89 = (n) => customer.transport.outbox.filter((o) => String(o.to).includes(n)).map((o) => o.text || '').join('\n');
    try {
      check('"credit note request" is a request; "credit note bhejo" is not', cn89.looksLikeAsk('credit note request Kalra Motors') && cn89.looksLikeAsk('CN chahiye 9811000001 ke liye') && !cn89.looksLikeAsk('Kalra ka credit note bhejo'));
      customer.transport.outbox.length = 0;
      await from89(AG89, 'credit note request 9811000001');
      check('the agent is asked one thing at a time — first the bill', /Kis bill ya order ka|Which bill or order/.test(to89(AG89)), to89(AG89));
      await from89(AG89, '1689');
      check('...then the reason, with the choices', /Wajah|Why/.test(to89(AG89)) && /Short supply/.test(to89(AG89)));
      await from89(AG89, '3');
      await from89(AG89, '16510M65L10 x2, Rs 500');
      check('...then a summary to confirm', /Short supply/.test(to89(AG89)) && /1689/.test(to89(AG89)) && /bhej dun|Send it/i.test(to89(AG89)), to89(AG89).slice(-400));
      customer.transport.outbox.length = 0;
      await from89(AG89, 'haan');
      const id89 = cn89.idIn(to89(AG89));
      check('on "haan" it is filed as a CNR- number and the agent is told who has it', Boolean(id89) && /Prateek Sir/.test(to89(AG89)) && /Arun Sir/.test(to89(AG89)), to89(AG89));
      check('...and Prateek Sir, Arun Sir and the accounts team each get the request', [PRATEEK, ARUN, ANURAG].every((n) => new RegExp(id89).test(to89(n)) && /Short supply/.test(to89(n)) && /Ronak Test/.test(to89(n))), JSON.stringify(customer.transport.outbox.map((o) => o.to)));

      // accounts cannot mark it done before an approver has said OK
      customer.transport.outbox.length = 0;
      await from89(ANURAG, `done ${id89} CN/26-27/0412`);
      check('accounts cannot mark it done before Prateek Sir or Arun Sir approves', /approve nahi hua|not approved yet/.test(to89(ANURAG)) && cn89.get(id89).status === 'requested');

      customer.transport.outbox.length = 0;
      await from89(PRATEEK, `OK ${id89}`);
      check('Prateek Sir\'s OK: the agent is told, and accounts are asked to make it with the exact reply', cn89.get(id89).status === 'approved' && /approve kar diya/.test(to89(AG89)) && new RegExp('done ' + id89).test(to89(ANURAG)), to89(ANURAG));
      customer.transport.outbox.length = 0;
      await from89(ARUN, `NO ${id89} rate sahi tha`);
      check('...a second decision is told it was already decided, and by whom', /pehle hi approved|already approved/.test(to89(ARUN)) && /Prateek Sir/.test(to89(ARUN)) && cn89.get(id89).status === 'approved');

      customer.transport.outbox.length = 0;
      await from89(ANURAG, `done ${id89} CN/26-27/0412`);
      check('accounts\' "done" with the CN number: the agent hears it was made, with the number', cn89.get(id89).status === 'issued' && cn89.get(id89).cnNumber === 'CN/26-27/0412' && /CN\/26-27\/0412/.test(to89(AG89)), to89(AG89));
      check('...and Prateek Sir and Arun Sir are told too', /credit note bana diya/.test(to89(PRATEEK)) && /credit note bana diya/.test(to89(ARUN)));

      // a customer cannot raise one here
      const before89 = cn89.all().length;
      customer.transport.outbox.length = 0;
      await from89('919000000899', 'credit note request chahiye');
      check('a customer writing "credit note request" does not file one', cn89.all().length === before89);
    } finally {
      config.creditNoteApprovers = apprWas89;
      config.creditNoteWarehouse = whWas89;
      config.creation.team = teamWas89;
      config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(AG89), 1);
    }
  }

  // Founder, 5 Oct: "agent credit note request can be send by in any form
  // voice note, text. and this note send to warehouse person (Thakur Das,
  // Rahul sinha) and account team (Anurag, Sunny) ... if agent send in voice
  // note forward same voice note ... with summary of credit note".
  console.log('\n[89b] a credit note request in one message or a voice note: the report and the exact request to approvers, accounts and the warehouse');
  {
    const cn = require('../src/core/creditNotes');
    const esc = require('../src/core/escalation');
    const speech = require('../src/integrations/speech');
    const AG = '919000000893';
    const PRATEEK = '919999492550', ARUN = '919773900582', ANURAG = '919971194578', SUNNY = '919312464667', THAKUR = '919250940977', RAHUL = '918210045690';
    const ALL = [ANURAG, SUNNY, THAKUR, RAHUL];
    const teamWas = { ...config.creation.team };
    const accWas = { ...config.payments.accountants };
    config.creditNoteApprovers = {}; // the default since 5 Oct
    const transcribeWas = speech.transcribe;
    config.creation.team[AG] = 'Voice Agent';
    config.payments.accountants = { [ANURAG]: 'Anurag' };
    config.salesTeamNumbers.push(AG);
    for (const n of [AG, ...ALL]) esc.noteInbound(n);
    const say = (body, extra = {}) => customer.transport.injectIncoming({ id: 'wamid.c89b-' + Math.random().toString(36).slice(2), from: AG, chatId: 'sim-' + AG, isGroup: false, body, mediaType: 'text', ...extra });
    const out = () => customer.transport.outbox;
    const to = (n) => out().filter((o) => String(o.to).includes(n)).map((o) => o.text || '').join('\n');
    try {
      check('the warehouse (Thakur Das, Rahul Sinha) and the accounts team (Anurag, Sunny) are the recipients', ALL.every((n) => cn.recipients().some((r) => r.phone === n)), JSON.stringify(cn.recipients()));
      check('...and Prateek Sir and Arun Sir are not (founder, 5 Oct)', !cn.recipients().some((r) => r.phone === PRATEEK || r.phone === ARUN) && !cn.needsApproval(), JSON.stringify(cn.recipients()));

      // ---- one typed message with the whole request ----
      out().length = 0;
      const typed = 'credit note request 9811000001 2 piece toote aaye bill 1689 Rs 900';
      await say(typed);
      check('a request with its details in one message is not asked step by step — it is shown back to confirm', !/Kis bill ya order ka|Which bill or order/.test(to(AG)) && /2 piece toote aaye bill 1689 Rs 900/.test(to(AG)) && /bhej dun|Send it/i.test(to(AG)), to(AG));
      out().length = 0;
      await say('haan');
      const idT = cn.idIn(to(AG));
      check('on "haan" it is filed and the agent is told who has it', Boolean(idT) && /Thakur Das/.test(to(AG)) && /Sunny/.test(to(AG)), to(AG));
      check('...everyone gets the report — customer, agent, time — and the request in the agent\'s exact words', ALL.every((n) => new RegExp(idT).test(to(n)) && /Customer: \*/.test(to(n)) && /Requested by agent: Voice Agent/.test(to(n)) && /When: /.test(to(n)) && to(n).includes('"' + typed + '"')), ALL.map((n) => n + ': ' + to(n).slice(0, 120)).join(' || '));
      check('...the warehouse is told it is for their information; accounts how to close it, with no approval to wait for', /For your information/.test(to(THAKUR)) && new RegExp('done ' + idT).test(to(SUNNY)) && !/approve/i.test(to(SUNNY)));
      check('...Prateek Sir and Arun Sir get nothing', !new RegExp(idT).test(to(PRATEEK)) && !new RegExp(idT).test(to(ARUN)));
      out().length = 0;
      await customer.transport.injectIncoming({ id: 'wamid.c89b-done', from: SUNNY, chatId: 'sim-' + SUNNY, isGroup: false, body: `done ${idT} CN/26-27/0500`, mediaType: 'text' });
      {
        const row = require('../src/core/dashboardData').build().creditNotes.find((x) => x.id === idT);
        const stepNames = row ? row.steps.map((x) => x.step) : [];
        check('the dashboard shows it: asked by the agent by message, sent to each of the four, done by Sunny with the CN number', row && row.via === 'message' && row.requestedBy === 'Voice Agent' && row.sentTo.length === 4 && row.sentTo.every((x) => x.status === 'sent') && row.status === 'issued' && row.issuedBy === 'Sunny' && row.cnNumber === 'CN/26-27/0500' && row.issuedAt, JSON.stringify(row).slice(0, 600));
        check('...with every step in order: requested, sent, done', stepNames[0] === 'requested' && stepNames.filter((x) => x === 'sent').length === 4 && stepNames[stepNames.length - 1] === 'done' && /Voice Agent/.test(row.steps[0].who) && /Sunny/.test(row.steps[row.steps.length - 1].who), JSON.stringify(row && row.steps));
      }
      check('accounts mark it done straight away; the agent hears the CN number and the warehouse is told', cn.get(idT).status === 'issued' && /CN\/26-27\/0500/.test(to(AG)) && /credit note bana diya/.test(to(THAKUR)) && !to(PRATEEK), to(AG) + ' || ' + to(SUNNY));

      // ---- a voice note ----
      let calls = 0;
      speech.transcribe = async () => {
        calls++;
        return 'Kalra Motors ka credit note banana hai number 9811000001 do piece toote aaye the';
      };
      const LATE = '919000000894';
      const whWas = config.creditNoteWarehouse;
      config.creditNoteWarehouse = { ...whWas, [LATE]: 'Late Warehouse' };
      out().length = 0;
      await say('', { hasMedia: true, mediaType: 'ptt', mediaBase64: Buffer.from('OggS-voice').toString('base64'), mediaMime: 'audio/ogg' });
      check('a voice note about a credit note is taken as the request, and shown back with what it says', /voice note waise hi jayega|voice note goes as it is/i.test(to(AG)) && /do piece toote/.test(to(AG)), to(AG));
      out().length = 0;
      await say('haan');
      const idV = cn.idIn(to(AG));
      const audioTo = (n) => out().filter((o) => o.audio && String(o.to).includes(n)).length;
      check('...filed, and every recipient gets the report with what the voice note says', Boolean(idV) && ALL.every((n) => new RegExp(idV).test(to(n)) && /voice note from the agent/.test(to(n)) && /do piece toote/.test(to(n))), to(ARUN).slice(0, 300));
      check('...and the SAME voice note, forwarded to each of them', ALL.every((n) => audioTo(n) === 1), JSON.stringify(ALL.map(audioTo)));
      {
        const row = require('../src/core/dashboardData').build().creditNotes.find((x) => x.id === idV);
        const late = row && row.sentTo.find((x) => x.phone === LATE);
        check('the dashboard: by voice note, and the one who has not written today is waiting for them to write', row && row.via === 'voice note' && late && late.status === 'waiting for them to write' && row.status === 'waiting for accounts', JSON.stringify(row && row.sentTo));
      }
      check('...the recording is kept for whoever has not had it yet', Boolean(cn.get(idV).voice));
      out().length = 0;
      await customer.transport.injectIncoming({ id: 'wamid.c89b-late', from: LATE, chatId: 'sim-' + LATE, isGroup: false, body: 'hi', mediaType: 'text' });
      check('...they get the report and the voice note when they write', new RegExp(idV).test(to(LATE)) && audioTo(LATE) === 1, to(LATE).slice(0, 200));
      {
        const row = require('../src/core/dashboardData').build().creditNotes.find((x) => x.id === idV);
        const late = row && row.sentTo.find((x) => x.phone === LATE);
        check('...and the dashboard shows it delivered late, as a step of its own', late && late.status === 'delivered late' && row.steps.some((x) => x.step === 'delivered late' && /Late Warehouse/.test(x.who)), JSON.stringify(row && row.steps));
      }
      config.creditNoteWarehouse = whWas;
      check('the voice note was read once', calls === 1, String(calls));

      // ---- a staff voice note about something else is left alone, and read only once ----
      calls = 0;
      speech.transcribe = async () => {
        calls++;
        return 'bhai 16510M65L10 ka rate bata do';
      };
      const before = cn.all().length;
      out().length = 0;
      await say('', { hasMedia: true, mediaType: 'ptt', mediaBase64: Buffer.from('OggS-other').toString('base64'), mediaMime: 'audio/ogg' });
      check('a voice note that is not about a credit note files nothing', cn.all().length === before && !/bhej dun/.test(to(AG)));
      check('...and is transcribed only once on its way through', calls <= 1, String(calls));
    } finally {
      speech.transcribe = transcribeWas;
      config.creation.team = teamWas;
      config.payments.accountants = accWas;
      config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(AG), 1);
    }
  }

  // 3 Oct, founder: "when agent search any customer bot not directly ask for
  // order bot firstly confirm customer and then ask inka kya kaam karna hai
  // with option like discount, ladger, invoice order in msg".
  console.log('\n[90] a customer looked up: the card, then "inka kya kaam karna hai?" — order, ledger, invoice, discount, signed bill, credit note');
  {
    const AG90 = '919000000901';
    config.salesTeamNumbers.push(AG90);
    const teamWas90 = { ...config.creation.team };
    config.creation.team[AG90] = 'Menu Test';
    portal.setMockCustomers([{ id: 265, name: 'Kalra Motors', phone: '9910561996', mobile: '9910561996' }]);
    const say90 = (body) => customer.transport.injectIncoming({ id: 'wamid.m90-' + Math.random().toString(36).slice(2), from: AG90, chatId: 'sim-' + AG90, isGroup: false, body, mediaType: 'text' });
    const to90 = () => customer.transport.outbox.filter((o) => String(o.to).includes(AG90)).map((o) => o.text || '').join('\n');
    const lookup90 = async () => {
      await say90('hi');
      customer.transport.outbox.length = 0;
      await say90('check customer Kalra Motors');
    };
    try {
      await lookup90();
      check('looking a customer up shows the card and asks what to do — not "order isi customer ke liye hai?"', /Kalra Motors — kya kaam karna hai|What do you want to do for Kalra Motors/.test(to90()) && /1\. Order/.test(to90()) && /2\. Ledger/.test(to90()) && /4\. Discount/.test(to90()) && /6\. Credit note/.test(to90()) && !/Order isi customer ke liye hai|Is the order for this customer/.test(to90()), to90().slice(-300));
      customer.transport.outbox.length = 0;
      await say90('1');
      check('"1" (or "order") starts their order', /Kalra Motors/.test(to90()) && /parts|part number/i.test(to90()), to90());

      await lookup90();
      customer.transport.outbox.length = 0;
      await say90('ledger');
      check('"ledger" answers with their ledger', /ledger|Ledger|baaki|Baaki|balance/i.test(to90()) && !/kya kaam karna hai/.test(to90()), to90().slice(0, 200));

      await lookup90();
      customer.transport.outbox.length = 0;
      await say90('4');
      // (The test portal answers two accounts for any number, so the discount
      // setup asks which; the live portal maps the number to Kalra alone.)
      check('"4" (or "discount") opens their discount setup', /discount|Kaunsa account|Which account/i.test(to90()) && /Kalra Motors/.test(to90()), to90().slice(0, 300));
      await say90('cancel');

      await lookup90();
      customer.transport.outbox.length = 0;
      await say90('6');
      check('"6" (or "credit note") opens the credit note request for them', /Kis bill ya order ka|Which bill or order/.test(to90()), to90().slice(0, 200));
      await say90('cancel');

      await lookup90();
      customer.transport.outbox.length = 0;
      await say90('haan');
      check('the old "haan" still means order, so nobody\'s habit breaks', /parts|part number/i.test(to90()) && /Kalra Motors/.test(to90()), to90());

      customer.transport.outbox.length = 0;
      await say90('hi');
      await say90('order karna hai Kalra Motors');
      check('an agent who asked to ORDER is not asked the menu', !/kya kaam karna hai|What do you want to do/.test(to90()), to90().slice(-200));
    } finally {
      config.creation.team = teamWas90;
      config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(AG90), 1);
    }
  }

  // Founder, 5 Oct: "make sure all feature tracking are on dashboard". What
  // the sections above did — MRP reports, credit notes, questions to a person
  // — is on the dashboard, and so is every scheduled report, with the ones
  // WhatsApp refused shown as not delivered.
  console.log('\n[92] every feature is tracked on the dashboard');
  {
    const dd92 = require('../src/core/dashboardData');
    const rl92 = require('../src/core/reportLog');
    const dw92 = require('../src/core/deliveryWatch');
    rl92.record('Morning outstanding', '2026-10-05', '919000000921', 'Head One', 'sent', { ids: ['wamid.r92a'] });
    rl92.record('Morning outstanding', '2026-10-05', '919000000922', 'Head Two', 'sent', { ids: ['wamid.r92b'] });
    await dw92.onFailed(customer, { id: 'wamid.r92b', to: '919000000922', code: 131047, why: 're-engagement' });
    rl92.record('Agent pendency', '2026-10-05', '919000000923', 'Agent Three', 'queued');
    const d92 = dd92.build();
    check('MRP reports are on it, with the old and the new MRP', d92.mrp.some((x) => x.status === 'fixed' && Number(x.newMrp) === 330 && Number(x.oldMrp) === 310), JSON.stringify(d92.mrp).slice(0, 300));
    check('...and an open one counts as open', d92.summary.mrp.total === d92.mrp.length);
    check('credit note requests are on it, with who asked and where each stands', d92.creditNotes.length > 0 && d92.creditNotes.every((x) => x.id && /^CNR-/.test(x.id) && x.status), JSON.stringify(d92.creditNotes).slice(0, 300));
    check('questions put to a person are on it', d92.experts.length > 0 && d92.experts.some((x) => x.status === 'answered' && x.answer), JSON.stringify(d92.experts.slice(0, 2)).slice(0, 300));
    const rep92 = (who) => d92.reports.find((r) => r.phone === who);
    check('a report that arrived shows as sent', rep92('919000000921') && rep92('919000000921').status === 'sent');
    check('...one WhatsApp refused shows as not delivered, and says why', rep92('919000000922') && rep92('919000000922').status === 'not delivered' && /24 hours/.test(rep92('919000000922').note || ''), JSON.stringify(rep92('919000000922')));
    check('...one kept for when they write says so', rep92('919000000923') && rep92('919000000923').status === 'waiting for them to write');
    check('the summary counts every tab', ['creditNotes', 'mrp', 'advance', 'experts', 'reports'].every((k) => d92.summary[k] && typeof d92.summary[k].total === 'number'));
  }

  // Founder, 5 Oct: "one customer has multiple number to order the part and
  // bot recognize all number in that customer as customer secondary number
  // and able to punch order or anything they want for that customer ...
  // admin can search any customer and dashboard show his profile and there has
  // option to add multiple secondary number which is also deletable".
  console.log('\n[93] POC: a customer\'s secondary numbers, kept on the dashboard, are that customer to the bot');
  {
    const http93 = require('http');
    const book93 = require('../src/core/pocBook');
    const cust93 = require('../src/core/customers');
    const keyWas93 = config.dashboardKey;
    const portWas93 = config.dashboardPort;
    const dbUrlWas93 = config.kb.databaseUrl;
    config.kb.databaseUrl = ''; // this section: no database, the file
    book93._reset();
    config.dashboardKey = 'poc-test-key';
    config.dashboardPort = 39000 + Math.floor(Math.random() * 900);
    const SEC = '919811000555';
    portal.setMockCustomers([{ id: 4321, name: 'Sharma Spares', phone: '9811000444', mobile: '9811000444', gst_no: '07AAAAA0000A1Z5', home_branch_dealer: 23, group_name: 'Agent Seema- 9289015775', balance: '1500' }]);
    const call = (method, url, body, withKey = true) =>
      new Promise((resolve) => {
        const data = body ? JSON.stringify(body) : null;
        const req = http93.request({ host: '127.0.0.1', port: config.dashboardPort, path: url, method, headers: { ...(withKey ? { 'x-dashboard-key': 'poc-test-key' } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
          let b = '';
          res.on('data', (c) => (b += c));
          res.on('end', () => resolve({ status: res.statusCode, json: (() => { try { return JSON.parse(b); } catch (_) { return null; } })() }));
        });
        req.on('error', () => resolve({ status: 0, json: null }));
        if (data) req.write(data);
        req.end();
      });
    // The test portal says every number is "Mock Customer"; the live one says
    // an unknown number is not found — as it is here for the secondary number.
    const lookupWas93 = portal.lookupCustomer;
    portal.lookupCustomer = async (m) => (require('../src/core/pocBook').accountFor(m) || store.normPhone(m) !== SEC ? lookupWas93.call(portal, m) : { found: false });
    portal.setMockStock([{ part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'Northend' }]);
    const srv93 = require('../src/console/server')._startDashboard();
    await new Promise((r) => setTimeout(r, 150));
    try {
      check('the POC API refuses anyone without the dashboard key', (await call('GET', '/api/poc/search?q=Sharma', null, false)).status === 401);
      const found = await call('GET', '/api/poc/search?q=Sharma');
      check('an admin searches a customer by name and finds them', found.status === 200 && found.json.rows.length === 1 && found.json.rows[0].id === 4321 && found.json.rows[0].agent === 'Seema', JSON.stringify(found.json));
      const prof = await call('GET', '/api/poc/account/4321');
      check('...opens their profile: name, mobile, GSTIN, agent, and no secondary numbers yet', prof.status === 200 && prof.json.profile.name === 'Sharma Spares' && prof.json.profile.gst === '07AAAAA0000A1Z5' && prof.json.numbers.length === 0, JSON.stringify(prof.json));
      const added = await call('POST', '/api/poc/account/4321/numbers', { phone: '98110 00555', label: 'Ramesh — shop manager' });
      check('...adds a secondary number with a name', added.status === 200 && added.json.numbers.length === 1 && added.json.numbers[0].phone === SEC && added.json.numbers[0].label === 'Ramesh — shop manager', JSON.stringify(added.json));
      check('...the same number twice is refused', (await call('POST', '/api/poc/account/4321/numbers', { phone: '9811000555' })).status === 400);
      const own = await call('POST', '/api/poc/account/4321/numbers', { phone: '9811000444' });
      check("...the customer's own number is refused as a secondary", own.status === 400 && /own number/.test(own.json.error), JSON.stringify(own.json));
      const staff = await call('POST', '/api/poc/account/4321/numbers', { phone: config.salesTeamNumbers[0] || '919217030418' });
      check('...one of our own staff numbers is refused', staff.status === 400 && /staff/.test(staff.json.error), JSON.stringify(staff.json));
      check('...and so is something that is not a mobile number', (await call('POST', '/api/poc/account/4321/numbers', { phone: '12345' })).status === 400);

      // ---- the bot: the secondary number IS the customer ----
      cust93.forget(SEC);
      const who = await cust93.resolve(SEC);
      check('the bot resolves the secondary number to that customer\'s account', who.found === true && Number(who.buyerId) === 4321 && who.name === 'Sharma Spares' && who.poc && who.poc.label === 'Ramesh — shop manager', JSON.stringify(who));
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ id: 'wamid.p93-' + Math.random(), from: SEC, chatId: 'sim-' + SEC, isGroup: false, body: 'BP-1001 2', mediaType: 'text' });
      const draft93 = require('../src/core/orders').findDraft('sim-' + SEC);
      check('...an order from it is that customer\'s order', Boolean(draft93) && draft93.portalCustomer && Number(draft93.portalCustomer.buyerId) === 4321, JSON.stringify(draft93 && draft93.portalCustomer));
      if (draft93) require('../src/core/orders').cancel(draft93);
      const byMobile = await call('GET', '/api/poc/search?q=9811000555');
      check('searching the secondary number finds the customer too', byMobile.status === 200 && byMobile.json.rows.some((r) => r.id === 4321), JSON.stringify(byMobile.json));

      // ---- deleted: no longer that customer ----
      const del = await call('DELETE', '/api/poc/account/4321/numbers/919811000555');
      check('a secondary number can be deleted', del.status === 200 && del.json.numbers.length === 0, JSON.stringify(del.json));
      const after = await cust93.resolve(SEC);
      check('...and the bot no longer treats it as that customer', Number(after.buyerId) !== 4321, JSON.stringify(after));
      const log93 = require('../src/core/approvalLog').between('2000-01-01', '2100-01-01').filter((e) => e.kind === 'poc');
      check('every add and removal is recorded, with the number', log93.some((e) => e.event === 'number added' && e.phone === SEC) && log93.some((e) => e.event === 'number removed' && e.phone === SEC));
    } finally {
      await new Promise((r) => (srv93 ? srv93.close(r) : r()));
      portal.lookupCustomer = lookupWas93;
      config.dashboardKey = keyWas93;
      config.dashboardPort = portWas93;
      config.kb.databaseUrl = dbUrlWas93;
      book93._reset();
      portal.setMockCustomers([]);
    }
  }

  // Founder, 5 Oct: "POC secondary number not stored on database make it store
  // the secondary database". Against a stand-in Postgres that keeps the table.
  console.log('\n[93b] POC numbers are stored in the database table bot_poc_numbers, and read back from it');
  {
    const book = require('../src/core/pocBook');
    const kbdb = require('../src/core/kb/db');
    const cust = require('../src/core/customers');
    const dbUrlWas = config.kb.databaseUrl;
    const table = new Map(); // phone -> row
    const sqlSeen = [];
    const fakePool = {
      async query(text, params) {
        const q = String(text).replace(/\s+/g, ' ').trim();
        sqlSeen.push(q.slice(0, 40));
        if (/^CREATE TABLE/i.test(q)) return { rows: [] };
        if (/^INSERT INTO bot_poc_numbers/i.test(q)) {
          const [phone, account_id, account_name, account_phone, branch_id, gst_no, label, added_at, added_by] = params;
          if (!table.has(phone)) table.set(phone, { phone, account_id, account_name, account_phone, branch_id, gst_no, label, added_at: added_at || new Date().toISOString(), added_by });
          return { rows: [], rowCount: 1 };
        }
        if (/^UPDATE bot_poc_numbers/i.test(q)) {
          for (const r of table.values()) if (Number(r.account_id) === Number(params[0])) Object.assign(r, { account_name: params[1], account_phone: params[2], branch_id: params[3], gst_no: params[4] });
          return { rows: [] };
        }
        if (/^SELECT \* FROM bot_poc_numbers/i.test(q)) return { rows: [...table.values()] };
        if (/^DELETE FROM bot_poc_numbers/i.test(q)) {
          const had = table.delete(params[0]);
          return { rows: [], rowCount: had ? 1 : 0 };
        }
        return { rows: [] };
      },
      on() {},
    };
    // A number kept in the old file before this change.
    const fs93b = require('fs');
    const path93b = require('path');
    fs93b.mkdirSync(config.sharedDir, { recursive: true });
    fs93b.writeFileSync(path93b.join(config.sharedDir, 'poc-numbers.json'), JSON.stringify({ accounts: { 434: { accountId: 434, name: 'Orix Corporation India Limited', phone: '919820982614', numbers: [{ phone: '919997796792', label: 'Lalit', addedAt: '2026-10-05T11:29:47.581Z', addedBy: 'dashboard' }] } } }));
    try {
      config.kb.databaseUrl = 'postgres://stand-in/test';
      kbdb._setPoolForTests(fakePool);
      book._reset();
      await book.ready();
      check('the table is created by the bot itself, and the numbers kept in the old file are moved into it', sqlSeen.some((x) => /^CREATE TABLE/i.test(x)) && table.has('919997796792') && table.get('919997796792').label === 'Lalit' && !fs93b.existsSync(path93b.join(config.sharedDir, 'poc-numbers.json')), JSON.stringify([...table.keys()]));
      const out = await book.add({ accountId: 434, name: 'Orix Corporation India Limited', phone: '9820982614' }, '8860101644', { label: 'Rakesh', by: 'dashboard' });
      check('a number added on the dashboard is a row in bot_poc_numbers', out.ok && table.has('918860101644') && Number(table.get('918860101644').account_id) === 434 && table.get('918860101644').label === 'Rakesh', JSON.stringify(out));
      // A row put in the database by hand is picked up.
      table.set('919811177777', { phone: '919811177777', account_id: 434, account_name: 'Orix Corporation India Limited', account_phone: '919820982614', label: 'added by hand', added_at: new Date().toISOString(), added_by: 'sql' });
      await book.reload();
      cust.forget('919811177777');
      const who = await cust.resolve('919811177777');
      check('...and a number in the table is recognised as that customer when it writes', who.found === true && Number(who.buyerId) === 434 && who.poc && who.poc.label === 'added by hand', JSON.stringify(who));
      const gone = await book.remove(434, '918860101644', { by: 'dashboard' });
      check('a number deleted on the dashboard is deleted from the table', gone.ok && !table.has('918860101644'));
      kbdb._setPoolForTests({ async query() { throw new Error('connection refused'); }, on() {} });
      const down = await book.add({ accountId: 434, name: 'Orix', phone: '9820982614' }, '9811188888', { label: 'x' });
      check('with the database down, the dashboard is told the number was NOT saved', Boolean(down.error) && /NOT saved/.test(down.error), JSON.stringify(down));
    } finally {
      kbdb._setPoolForTests(null);
      config.kb.databaseUrl = dbUrlWas;
      book._reset();
      try { fs93b.unlinkSync(path93b.join(config.sharedDir, 'poc-numbers.json.moved-to-database')); } catch (_) {}
    }
  }

  // Founder, 6 Oct: "when customer get payment remainder bot aske them to send
  // payment screenshot and this screen shot send to anurag with customer summary".
  // Founder, 2 Nov: part answers against the quantity needed; not in stock in one
  // short message; a mixed list sells what is there; a due is asked for humbly and
  // the order is punched and its SO sent once it is nil.
  console.log('\n[93b] the answer to a part search, a mixed list, and a due');
  {
    const commerce = require('../src/agent/tools/commerce');
    const ordersTool = require('../src/agent/tools/orders');
    const inq = require('../src/core/etaInquiry');
    const pay = require('../src/core/payments');
    const askWas93 = config.advanceAskFirst;
    config.advanceAskFirst = true; // on in live; the suite starts with it off
    const ACC = { found: true, buyerId: 9350, name: 'Goal Motors', phone: '919000009350' };
    const cfgOf = (chatId) => ({ configurable: { chatId, phone: chatId.replace(/\D/g, ''), bot: customer, customer: ACC } });
    portal.setMockStock([
      { part_no: 'GOAL-IN', name: 'Brake Pad | Swift | Front', quantity: 10, price: 500, mrp: 600, vendor: 'Northend' },
      { part_no: 'GOAL-FEW', name: 'Oil Seal | Swift', quantity: 2, price: 100, mrp: 150, vendor: 'Northend' },
      { part_no: 'GOAL-OUT', name: 'Side Mirror | Swift | Left', quantity: 0, price: 900, mrp: 1100, vendor: 'Northend' },
    ]);
    const after = async (chat) => {
      await customer.flushAfterReply(chat);
      return customer.transport.outbox.filter((o) => String(o.to).includes(chat.replace(/\D/g, '')));
    };
    const ask = async (chat, partNumbers, quantities) => {
      customer.transport.outbox.length = 0;
      inq.close(chat);
      return JSON.parse(await commerce.checkStockAndPrice.invoke({ partNumbers, ...(quantities ? { quantities } : {}) }, cfgOf(chat)));
    };

    let r = await ask('sim-919000009351', ['GOAL-IN'], [5]);
    check('all in stock, quantity known: in the cart, and asked to order, in the same message', r.compiled === true && orders.findDraft('sim-919000009351').lines.length === 1 && /Order punch kar dun\? \(haan \/ nahi\)|Shall I punch the order\?/.test(r.show) && require('../src/bots/customerBot')._bubbles(r.show).length === 1, JSON.stringify(require('../src/bots/customerBot')._bubbles(r.show)));
    {
      const noAcc = await commerce.checkStockAndPrice.invoke({ partNumbers: ['GOAL-IN'], quantities: [1] }, { configurable: { chatId: 'sim-919000009350', phone: '919000009350', bot: customer, customer: null } });
      check('...no account: not asked, and no cart', !/Order punch kar dun|Shall I punch/.test(JSON.parse(noAcc).show || '') && !orders.findDraft('sim-919000009350'), noAcc.slice(0, 200));
      const GQ = 'wag-120363000000093501@whapi';
      const inG = JSON.parse(await commerce.checkStockAndPrice.invoke({ partNumbers: ['GOAL-IN'], quantities: [1] }, { configurable: { chatId: GQ, phone: '919000009358', bot: customer, customer: ACC, message: { from: '919000009358', isGroup: true, whapiGroup: '120363000000093501', chatId: GQ } } }));
      check('...in a group too', inG.compiled === true && /Order punch kar dun|Shall I punch/.test(inG.show), inG.show);
    }
    check('a part with a quantity: what they need and that it is there, never what we hold', /chahiye: 5 pcs|You need: 5 pcs/.test(r.show) && /5 pcs available/.test(r.show) && /MRP/.test(r.show) && !/\b10\b/.test(r.show), r.show);
    r = await ask('sim-919000009352', ['GOAL-IN']);
    check('...no quantity said: in stock, no count, how many is asked, nothing in the cart', /Stock mein hai|In stock/.test(r.show) && !/pcs available|\(1\)/.test(r.show) && r.askQuantity === true && !r.compiled && !orders.findDraft('sim-919000009352'), r.show);
    r = await ask('sim-919000009353', ['GOAL-FEW'], [5]);
    check('...short of what they need: how many now, and the rest', /2 of 5/.test(r.show) || /5 mein se 2/.test(r.show), r.show);

    const OUT = 'sim-919000009354';
    r = await ask(OUT, ['GOAL-OUT'], [2]);
    let sent = await after(OUT);
    check('not in stock: one short message that says so and offers the advance order', /stock mein nahi|Not in stock/i.test(r.show) && /advance order/i.test(r.show) && /GOAL-OUT/.test(r.show) && r.show.length < 320 && r.advanceAsked === true, r.show);
    check('...the name, how many and the price are in it', /Side Mirror/.test(r.show) && /× 2/.test(r.show) && /₹/.test(r.show), r.show);
    check('...no second message follows it, and no photo', sent.length === 0, JSON.stringify(sent.map((o) => o.text)));
    check('...their yes can be answered', Boolean(inq.get(OUT)) && inq.get(OUT).lines[0].partNo === 'GOAL-OUT' && inq.get(OUT).lines[0].qty === 2, JSON.stringify(inq.get(OUT)));

    // In a group: the same one message; the yes only from whoever asked.
    {
      const GRP = 'wag-120363000000093500@whapi';
      const cfgG = { configurable: { chatId: GRP, phone: '919000009358', bot: customer, customer: ACC, message: { from: '919000009358', isGroup: true, whapiGroup: '120363000000093500', chatId: GRP } } };
      inq.close(GRP);
      const g = JSON.parse(await commerce.checkStockAndPrice.invoke({ partNumbers: ['GOAL-OUT'], quantities: [1] }, cfgG));
      check('in a customer group too: one short message with the advance order in it', g.advanceAsked === true && /advance order/i.test(g.show) && inq.get(GRP) && inq.get(GRP).asker === '919000009358', g.show);
      const said = [];
      const other = await customer.answerEtaInquiry({ isGroup: true, from: '919000009359', chatId: GRP, body: 'haan' }, async (x) => (said.push(x), true), (en) => en);
      check('...someone else saying "haan" in the group books nothing', other === false && Boolean(inq.get(GRP)), JSON.stringify(said));
      inq.close(GRP);
    }

    const bub = require('../src/bots/customerBot')._bubbles;
    check('...and it really is one message: nothing splits it', bub(r.show).length === 1, JSON.stringify(bub(r.show)));
    const MIX = 'sim-919000009355';
    r = await ask(MIX, ['GOAL-IN', 'GOAL-OUT'], [3, 2]);
    sent = await after(MIX);
    check('a mixed list: the part in stock in full and in the cart, the missing one short, and asked to order', /GOAL-IN/.test(r.show) && /3 pcs available/.test(r.show) && /GOAL-OUT/.test(r.show) && /order punch kar dun|punch the order/i.test(r.show) && r.compiled === true && JSON.stringify(r.addThese) === JSON.stringify([{ partNumber: 'GOAL-OUT', qty: 2 }]), r.show);
    check('...the advance order is not asked yet, and nothing else is sent', !inq.get(MIX) && sent.length === 0, JSON.stringify(sent.map((o) => o.text)));
    check('...the whole answer is one message', bub(r.show).length === 1, JSON.stringify(bub(r.show)));
    await ordersTool.addToOrder.invoke({ items: r.addThese }, cfgOf(MIX));
    const cart = orders.findDraft(MIX);
    check('...both parts go in the cart', cart && cart.lines.length === 2, JSON.stringify(cart && cart.lines.map((l) => l.partNo)));
    if (cart) {
      const res = await orders.confirm(cart, { approvedBy: 'test' });
      check('...only the part in stock is punched', Boolean(res.soNumber) && (res.punchedLines || []).map((l) => l.partNo).join() === 'GOAL-IN' && (res.skipped || []).length === 1, JSON.stringify(res).slice(0, 200));
      customer.transport.outbox.length = 0;
      await customer.offerEta(cart, res, res.soNumber);
      await customer.flushAfterReply(MIX);
      check('...and after the punch the advance order is asked for the missing part', require('../src/core/etaConsent').get(MIX) && /advance order/i.test(customer.transport.outbox.map((o) => o.text || '').join('\n')) && /GOAL-OUT/.test(customer.transport.outbox.map((o) => o.text || '').join('\n')), JSON.stringify(customer.transport.outbox.map((o) => o.text)));
      require('../src/core/etaConsent').close(MIX);
    }

    // Founder, 3 Nov: what is in stock goes in the cart as they send it, and every answer shows
    // the cart and asks to punch. Their "haan" makes the draft SO; the punch waits for its yes.
    {
      const offered = require('../src/core/offeredParts');
      const C1 = 'sim-919000009371';
      const bub3 = require('../src/bots/customerBot')._bubbles;
      const cartOf = (chat) => ((orders.findDraft(chat) || {}).lines || []).map((l) => `${l.partNo}x${l.qty}`).join();
      let a = await ask(C1, ['GOAL-IN'], [3]);
      check('the first part: in the cart, shown as the cart, asked to punch', cartOf(C1) === 'GOAL-INx3' && /Aapka cart|Your cart/.test(a.show) && /Order punch kar dun|Shall I punch/.test(a.show) && a.addThese.length === 0, a.show);
      a = await ask(C1, ['GOAL-FEW'], [2]);
      check('the second: both in the cart, both shown, one question', cartOf(C1) === 'GOAL-INx3,GOAL-FEWx2' && /\*GOAL-IN\* × 3/.test(a.show) && /\*GOAL-FEW\* × 2/.test(a.show) && (a.show.match(/punch/gi) || []).length === 1, a.show);
      check('...one message', bub3(a.show).length === 1, JSON.stringify(bub3(a.show)));
      a = await ask(C1, ['GOAL-OUT'], [2]);
      check('a part not in stock: not in the cart, listed apart, no separate advance question', cartOf(C1) === 'GOAL-INx3,GOAL-FEWx2' && a.compiled === true && !a.advanceAsked && !inq.get(C1) && /\*GOAL-OUT\* × 2/.test(a.show) && JSON.stringify(a.addThese) === JSON.stringify([{ partNumber: 'GOAL-OUT', qty: 2 }]), a.show);
      a = await ask(C1, ['GOAL-IN'], [3]);
      check('the same part at the same count: not added twice', cartOf(C1) === 'GOAL-INx3,GOAL-FEWx2' && a.compiled === true && (a.show.match(/\*GOAL-IN\* × 3/g) || []).length === 1, a.show);
      a = await ask(C1, ['GOAL-IN'], [4]);
      check('the same part at another count: they are asked, the cart waits', cartOf(C1) === 'GOAL-INx3,GOAL-FEWx2' && a.needsAnswer === true && !a.compiled && /total 7/.test(JSON.stringify(a.doubts)), JSON.stringify(a).slice(0, 300));
      await commerce.forgetOfferedParts.invoke({ partNumbers: ['GOAL-OUT'] }, cfgOf(C1));
      a = await ask(C1, ['GOAL-FEW'], [2]);
      check('a part they do not want is left out next time', !/GOAL-OUT/.test(a.show) && /GOAL-IN/.test(a.show), a.show);
      await ordersTool.removeFromOrder.invoke({ partNumber: 'GOAL-FEW' }, cfgOf(C1));
      a = await ask(C1, ['GOAL-IN'], [3]);
      check('a part taken out of the cart does not come back by itself', cartOf(C1) === 'GOAL-INx3' && !/GOAL-FEW/.test(a.show), a.show);
      // The whole cart goes to the draft, and "haan" to the question punches nothing.
      await ask(C1, ['GOAL-FEW'], [1]);
      customer.transport.outbox.length = 0;
      const d1 = JSON.parse(await ordersTool.confirmOrder.invoke({}, cfgOf(C1)));
      check('their yes: a draft SO of the whole cart, nothing punched', d1.placed === false && Boolean(d1.formSays) && cartOf(C1) === 'GOAL-INx3,GOAL-FEWx1', JSON.stringify(d1).slice(0, 300));
      const was = orders.findDraft(C1);
      was.createdAt = new Date(Date.now() - 48 * 3600000).toISOString();
      was.quotedAt = was.createdAt;
      check('a cart of searched parts closes after a day without a word', orders.findDraft(C1) === null && orders.takeExpiredNotice(C1) === '');
      offered.forget(C1);
      // Their own add_to_order makes it their order: told if it closes.
      const C6 = 'sim-919000009376';
      await ask(C6, ['GOAL-IN'], [1]);
      await ordersTool.addToOrder.invoke({ items: [{ partNumber: 'GOAL-FEW', qty: 1 }] }, cfgOf(C6));
      const c6 = orders.findDraft(C6);
      check('...one they asked for is not silent', !c6.fromSearch);
      if (c6) orders.cancel(c6);
      a = await ask(C6, ['GOAL-FEW'], [1]);
      check('a cancelled cart ends the list', cartOf(C6) === 'GOAL-FEWx1' && !/GOAL-IN/.test(a.show), a.show);
      orders.cancel(orders.findDraft(C6));
      offered.forget(C6);
      // No quantity, another chat, nothing in stock anywhere.
      const C3 = 'sim-919000009373';
      await ask(C3, ['GOAL-IN'], [2]);
      a = await ask(C3, ['GOAL-FEW']);
      check('no quantity said: how many first, and it waits', a.askQuantity === true && !a.compiled && cartOf(C3) === 'GOAL-INx2', JSON.stringify(a).slice(0, 200));
      a = await ask('sim-919000009374', ['GOAL-FEW'], [1]);
      check("another chat's parts are not in it", !/GOAL-IN/.test(a.show), a.show);
      offered.forget('sim-919000009374');
      offered.forget(C3);
      const C5 = 'sim-919000009375';
      a = await ask(C5, ['GOAL-OUT'], [1]);
      check('nothing in stock: no cart and no order question', a.advanceAsked === true && !a.compiled && !orders.findDraft(C5), JSON.stringify(a).slice(0, 240));
      inq.close(C5);
      offered.forget(C5);

      // Kalra, 3 Nov: the message they swiped on reaches the agent whole, and "(no reply)" never goes out.
      const inc3 = require('../src/agent/incoming');
      const long3 = 'x'.repeat(400) + ' 22100M83K40';
      check('a swipe-reply carries the whole message', /22100M83K40/.test(inc3.forAgent({ contextId: 'q1', body: 'Already arranged', chatId: 'sim-919000009377' }, { text: 'Already arranged', quoted: () => ({ dir: 'us', text: long3 }) })));
      const said3 = /^[\s*_~(]*no reply[\s*_~).]*$/i;
      check('"(no reply)" in bold is silence too', said3.test('*(no reply)*') && said3.test('(no reply)') && !said3.test('no reply aaya abhi tak'));
      check('...both agents read it that way', ['../src/agent/index.js', '../src/agent/staff.js'].every((f) => require('fs').readFileSync(require('path').join(__dirname, f), 'utf8').includes(said3.source)));
    }

    // An agent's order held for a due: the customer hears it, their screenshot clears it.
    {
      const AGENT = 'sim-919000009361';
      const CUSTN = '919000009362';
      const pay2 = require('../src/core/payments');
      const was = { due: pay2.dueOf, room: pay2.creditRoom, qr: pay2.qr, pdf: portal.soPdf };
      let owed2 = 7000;
      pay2.dueOf = async () => ({ due: owed2, owed: owed2, chequeAmount: 0, cheques: [] });
      pay2.creditRoom = async () => ({ ok: false, why: 'credit days', limit: 100, available: 0, creditDays: 1, overdue: owed2 });
      pay2.qr = async () => ({ buffer: Buffer.from('qr'), mime: 'image/png' });
      const pdfs2 = [];
      portal.soPdf = async (id) => (pdfs2.push(String(id)), { name: 'S' + id, buffer: Buffer.from('%PDF') });
      const cust2 = { buyerId: 9360, name: 'Agent Order Motors', raw: { mobile: CUSTN.slice(2) } };
      const o2 = { id: 'ORD-GOAL4B', chatId: AGENT, status: 'draft', lines: [{ item: 'GOAL-IN', partNo: 'GOAL-IN', requested: 'GOAL-IN', qty: 1, available: 1, source: 'stock', rate: 500, mrp: 600 }], portalCustomer: cust2, createdAt: new Date().toISOString(), quotedAt: Date.now() };
      store.orders().push(o2);
      customer.transport.outbox.length = 0;
      try {
        const h2 = await customer.holdForPayment(o2, cust2, { alsoCustomer: true });
        const toC = customer.transport.outbox.filter((x) => String(x.to).includes(CUSTN));
        check("an agent's order held: the customer gets the amount, the screenshot request and the QR", Boolean(h2) && toC.some((x) => /7,?000/.test(x.text || '') && /screenshot/i.test(x.text || '')) && toC.length >= 2, JSON.stringify(toC.map((x) => x.text)));
        const r2 = pay2.find(o2.paymentId);
        const viaCust = pay2.forBuyer(9360);
        check("...a payment from the customer's chat clears the same order", viaCust && viaCust.id === r2.id && viaCust.orderId === 'ORD-GOAL4B');
        owed2 = 0;
        customer.transport.outbox.length = 0;
        await customer.decidePayment({ from: '919000000001', chatId: 'sim-x', _by: 'Anurag' }, { yes: true, requestId: r2.id, amount: null }, async () => true, (en) => en);
        await customer.flushAfterReply(AGENT);
        const toC2 = customer.transport.outbox.filter((x) => String(x.to).includes(CUSTN));
        const toA2 = customer.transport.outbox.filter((x) => String(x.to).includes('919000009361'));
        check('...due nil: punched, the customer told and sent the SO, the agent told', o2.status === 'confirmed' && toC2.some((x) => /placed|place ho gaya/i.test(x.text || '')) && toC2.some((x) => /\.pdf/i.test(String(x.filename || x.text || ''))) && toA2.some((x) => /settle|pay kar diya|has paid/i.test(x.text || '')), JSON.stringify({ st: o2.status, c: toC2.map((x) => String(x.text).slice(0, 50)), a: toA2.map((x) => String(x.text).slice(0, 50)) }));
      } finally {
        pay2.dueOf = was.due;
        pay2.creditRoom = was.room;
        pay2.qr = was.qr;
        portal.soPdf = was.pdf;
      }
    }

    // The due.
    const DUE = 'sim-919000009356';
    const PHONE = '919000009356';
    const dueWas = pay.dueOf, roomWas = pay.creditRoom, opWas = customer.isOperator, qrWas = { ...config.payments }, soPdfWas = portal.soPdf, accWas = { ...config.payments.accountants }, cgWas = config.payments.collectionGroup;
    let owed = 4500;
    pay.dueOf = async () => ({ due: owed, owed, chequeAmount: 0, cheques: [] });
    pay.creditRoom = async () => ({ ok: false, why: 'credit days', limit: 100, available: 0, creditDays: 1, overdue: owed });
    const QRWAS = pay.qr;
    pay.qr = async () => ({ buffer: Buffer.from('qr'), mime: 'image/png' });
    const pdfs = [];
    portal.soPdf = async (id) => (pdfs.push(String(id)), { name: 'S' + id, buffer: Buffer.from('%PDF') });
    customer.isOperator = () => false;
    const ANU = '919000009357';
    config.payments.accountants = { [ANU]: 'Anurag' };
    config.payments.collectionGroup = '';
    try {
      customer.transport.outbox.length = 0;
      const o = { id: 'ORD-GOAL4', chatId: DUE, status: 'draft', lines: [{ item: 'GOAL-IN', partNo: 'GOAL-IN', requested: 'GOAL-IN', qty: 1, available: 1, source: 'stock', rate: 500, mrp: 600 }], portalCustomer: { buyerId: 9350, name: 'Goal Motors' }, createdAt: new Date().toISOString(), quotedAt: Date.now() };
      store.orders().push(o);
      const hold = await customer.holdForPayment(o, { buyerId: 9350, name: 'Goal Motors' }, {});
      const t = (en) => en;
      const said = customer.gentleDueText({ name: 'Goal Motors' }, hold, t);
      check('a due: the order waits, the amount is said gently, and the screenshot is asked for', Boolean(hold) && o.status === 'awaitingPayment' && /4,?500/.test(said) && /screenshot/i.test(said) && /thank/i.test(said) && !/credit limit|portal/i.test(said), said);
      check('...the QR goes with the amount, and asks for the screenshot itself', hold.qrSent === true && customer.transport.outbox.some((x) => String(x.to).includes(PHONE) && /4,?500/.test(x.text || '') && /screenshot/i.test(x.text || '')), JSON.stringify(customer.transport.outbox.map((x) => [x.to, x.text])));

      // A plain photo, nothing said with it: the payment asked for.
      const ai = require('../src/core/ai');
      const readWas = ai.parseOrderImage;
      ai.parseOrderImage = async () => Object.assign([], { docType: null });
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ id: 'wamid.goal4', from: PHONE, chatId: DUE, isGroup: false, body: '', hasMedia: true, mediaType: 'image', mediaBase64: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64'), mediaMime: 'image/jpeg' });
      ai.parseOrderImage = readWas;
      const toAnu = customer.transport.outbox.filter((x) => String(x.to).includes(ANU));
      check('...their screenshot goes for checking, with who it is and what is due', toAnu.length >= 1 && /Goal Motors|Mock Customer/.test(toAnu.map((x) => x.text).join('\n')) && /PAY-/.test(toAnu.map((x) => x.text).join('\n')), JSON.stringify(customer.transport.outbox.map((x) => [x.to, String(x.text).slice(0, 60)])));

      // Part paid: still due, nothing punched.
      const req = pay.find(o.paymentId);
      owed = 1500;
      customer.transport.outbox.length = 0;
      await customer.decidePayment({ from: ANU, chatId: 'sim-' + ANU, _by: 'Anurag' }, { yes: true, requestId: req.id, amount: 3000 }, async () => true, t);
      check('...part paid: they hear what is left, and the order still waits', o.status === 'awaitingPayment' && /1,?500/.test(customer.transport.outbox.filter((x) => String(x.to).includes(PHONE)).map((x) => x.text).join('\n')), JSON.stringify(customer.transport.outbox.map((x) => [x.to, String(x.text).slice(0, 80)])));

      // Nil: punched, and the SO sent.
      owed = 0;
      customer.transport.outbox.length = 0;
      await customer.decidePayment({ from: ANU, chatId: 'sim-' + ANU, _by: 'Anurag' }, { yes: true, requestId: req.id, amount: null }, async () => true, t);
      await customer.flushAfterReply(DUE);
      const toCust = customer.transport.outbox.filter((x) => String(x.to).includes(PHONE));
      check('...due nil: the order is punched and they are told its number', o.status === 'confirmed' && Boolean(o.soNumber) && toCust.some((x) => new RegExp(String(o.soNumber)).test(x.text || '')), JSON.stringify({ st: o.status, so: o.soNumber, msgs: toCust.map((x) => String(x.text).slice(0, 90)) }));
      check('...and the SO PDF is sent to them', pdfs.includes(String(o.soNumber)) && toCust.some((x) => /\.pdf/i.test(String(x.filename || x.text || ''))), JSON.stringify({ pdfs, msgs: toCust.map((x) => [x.filename, String(x.text).slice(0, 60)]) }));
    } finally {
      pay.dueOf = dueWas;
      pay.creditRoom = roomWas;
      pay.qr = QRWAS;
      portal.soPdf = soPdfWas;
      customer.isOperator = opWas;
      config.payments.accountants = accWas;
      config.payments.collectionGroup = cgWas;
      void qrWas;
      config.advanceAskFirst = askWas93;
    }
  }

  // Founder, 2 Nov: "CarTrends Sales Order" stood linked to Gams Auto since a staff member picked it once.
  console.log('\n[93c] picking a customer in a group does not make the group that customer');
  {
    const gc93 = require('../src/core/groupCustomer');
    const G93 = 'wag-120363000000093600@whapi';
    gc93.set(G93, { buyerId: 167, name: 'Gams Auto' }, 'staff');
    gc93.set('wag-120363000000093601@whapi', { buyerId: 168, name: 'Real Customer' }, 'account opened');
    const dropped = gc93.dropStaffLinks();
    check('a link that came only from staff picking a customer is dropped at boot', dropped === 1 && !gc93.get(G93));
    check('...a customer group the bot opened stays linked', Boolean(gc93.get('wag-120363000000093601@whapi')) && gc93.dropStaffLinks() === 0);
    const src93 = require('fs').readFileSync(require('path').join(__dirname, '../src/bots/customerBot.js'), 'utf8');
    check('...and staff picking a customer makes no link any more', !/gc\.set\(m\.chatId, salesOrder\.activeCustomer/.test(src93));
    // Founder, 2 Nov: an incomplete name is confirmed; the answer goes back on the photo.
    {
      const gp = require('../src/core/groupPayment');
      const am = require('../src/core/agentMap');
      const was = am.load;
      am.load = () => ({ byAccount: {
        1: { id: 1, name: 'Sidhi Auto Parts', agentPhone: '919217030422' },
        2: { id: 2, name: 'Jyoti Lubricants', agentPhone: '919217030422' },
        3: { id: 3, name: 'Jyoti Motors', agentPhone: '919217030422' },
        4: { id: 4, name: 'Khan Automobile', agentPhone: '919217030422' },
      } });
      const M = (w) => gp.matchForAgent(w, '919217030422', 'Ashok');
      check('a full name is clear', M('Jyoti Lubricants ( Moti Nagar)').exact && M('Jyoti Lubricants ( Moti Nagar)').exact.id === 2);
      check('...an incomplete name with one match is confirmed, not taken', !M('Sidhi Auto').exact && M('Sidhi Auto').options.length === 1 && M('Sidhi Auto').options[0].id === 1);
      check('...part of a word counts', !M('Khan auto').exact && M('Khan auto').options[0].id === 4);
      check('...a name several fit lists them', !M('Jyoti').exact && M('Jyoti').options.length === 2);
      check('...nothing related: nothing to ask', !M('Delta').exact && M('Delta').options.length === 0);
      const resWas = customer.resolveCreditNoteCustomer;
      const row = { id: 4763, name: 'Sai-Car Accessories', agentPhone: '919711539878' };
      am.load = () => ({ byAccount: { 4763: row } });
      customer.resolveCreditNoteCustomer = async () => ({ customer: { name: 'SAI CAR ACCESSORIES', accountId: 8400, found: true } });
      const twoOf = await customer.findPayerForAgent('Sai car accessories', '919711539878');
      check('a full name under the agent, but another account on the portal fits: the agent is asked', !twoOf.c && twoOf.options.length === 2 && twoOf.options[0].accountId === 4763 && twoOf.options[1].accountId === 8400, JSON.stringify(twoOf));
      customer.resolveCreditNoteCustomer = async () => ({ customer: { name: 'Sai-Car Accessories', accountId: 4763, found: true } });
      const oneOf = await customer.findPayerForAgent('Sai car accessories', '919711539878');
      check('...the same account everywhere: it goes at once', oneOf.c && oneOf.c.accountId === 4763, JSON.stringify(oneOf));
      // Live, 2 Nov: #8227 R.S.M. BATTERY & INVERTOR, written differently, under another agent.
      {
        const rows = [
          { id: 8227, name: 'R.S.M. BATTERY & INVERTOR', agentPhone: '919000000001' },
          { id: 8228, name: 'Paschim Vihar Motors', agentPhone: '919000000001' },
          { id: 8229, name: 'Delhi Battery House', agentPhone: '919000000001' },
        ];
        const RSM = 'R.S.M Battery & Inverter ( Paschim vihar)';
        const hit = gp.closeNames(RSM, rows);
        check('a name written differently, with a place added: the close one is found', hit.length >= 1 && hit[0].id === 8227, JSON.stringify(hit));
        check('...a name sharing one word is not', !gp.closeNames('Delhi Motors Traders', [{ id: 1, name: 'Sharma Motors' }]).length && !gp.closeNames('Sharma Traders', [{ id: 2, name: 'Sharma Auto Parts' }]).length);
        check('...nor one without its first word', !gp.closeNames('Battery Inverter', [{ id: 3, name: 'RSM Battery Inverter' }]).length);
        check('...one letter off counts, a short word must be exact', gp.closeNames('Jyoti Lubricant', [{ id: 4, name: 'Jyoti Lubricants' }]).length === 1 && !gp.closeNames('Sai Bar', [{ id: 5, name: 'Sai Car' }]).length);
        check('...the same account twice is offered once', gp.closeNames(RSM, [rows[0], { id: 8227, name: rows[0].name }]).length === 1);
        am.load = () => ({ byAccount: { 8227: rows[0], 8229: rows[2] } });
        const saW = portal.searchAccounts;
        const asked = [];
        portal.searchAccounts = async (q) => (asked.push(q), []);
        customer.resolveCreditNoteCustomer = async (w) => ({ customer: { name: w, accountId: null, phone: null, found: false } });
        const got = await customer.findPayerForAgent(RSM, '919217030422');
        check('...under another agent: the agent is asked, with that account', !got.c && got.options && got.options.length === 1 && got.options[0].accountId === 8227, JSON.stringify(got));
        const none = await customer.findPayerForAgent('Nobody Known At All', '919217030422');
        check('...nothing close: nothing to ask', !none.options && !none.c, JSON.stringify(none));
        portal.searchAccounts = saW;
      }
      customer.resolveCreditNoteCustomer = resWas;
      am.load = was;
      const one = gp.confirmText(null, [{ name: 'Sidhi Auto Parts', phone: '9310343231.0', address: 'Karol Bagh, New Delhi', agent: 'Ashok' }]);
      check('the question names the customer, with phone, address and agent', /kya ye \*Sidhi Auto Parts\* ka hai\?/.test(one) && /\+91 9310343231(?!\.)/.test(one) && /Karol Bagh/.test(one) && /Agent: Ashok/.test(one) && /haan \/ nahi/.test(one), one);
      const many = gp.confirmText(null, [{ name: 'Sai-Car Accessories', phone: '9811111111', address: 'Delhi', agent: 'Jagdish' }, { name: 'SAI CAR ACCESSORIES', phone: null, address: null, agent: null }]);
      check('...several: each numbered with theirs, and what is missing is left out', /1\. \*Sai-Car Accessories\*/.test(many) && /2\. \*SAI CAR ACCESSORIES\*/.test(many) && /Agent: Jagdish/.test(many) && /Agent: koi nahi/.test(many) && !/null|undefined/.test(many) && /Number bhejiye/.test(many), many);
      const amd = require('../src/core/agentMap');
      const faWas = amd.forAccount, saWas = portal.searchAccounts;
      amd.forAccount = (id) => (Number(id) === 4763 ? { agent: 'Jagdish', phone: '9810000000' } : null);
      portal.searchAccounts = async () => [{ id: 4763, address: '12 Ring Road, Delhi', mobile: '9811111111' }];
      const det = await customer.payerDetails([{ name: 'Sai-Car Accessories', accountId: 4763 }, { name: 'Other', accountId: 8400 }]);
      amd.forAccount = faWas;
      portal.searchAccounts = saWas;
      check('...the details are read from the portal and its agent mapping', det[0].address === '12 Ring Road, Delhi' && det[0].agent === 'Jagdish' && det[0].phone === '9811111111' && det[1].agent === null && det[1].address === null, JSON.stringify(det));
      // The answer on the photo.
      const whapi = require('../src/integrations/whapi');
      const pay = require('../src/core/payments');
      const G = '120363000000093900';
      const chat = 'wag-' + G + '@whapi';
      const dueW = pay.dueOf, qW = whapi.replyTo;
      const quoted = [];
      whapi.replyTo = (g, id) => quoted.push([g, id]);
      pay.dueOf = async () => ({ due: 0, owed: 0, chequeAmount: 0, cheques: [] });
      const req = pay.open({ chatId: chat, phone: null, customer: 'Pawan Motor', buyerId: 9393, due: 594, orderId: null });
      Object.assign(req, { photoId: 'wamid-photo-1', byAgent: true, status: 'checking' });
      pay.save(req);
      customer.transport.outbox.length = 0;
      await customer.decidePayment({ from: '919000000001', chatId: 'sim-x', _by: 'Anurag' }, { yes: true, requestId: req.id, amount: 594 }, async () => true, (en) => en);
      const said = customer.transport.outbox.filter((x) => String(x.to).includes(G)).map((x) => x.text).join(' | ');
      check('approved: the agent group gets the answer on the original photo', quoted.some((q) => q[0] === G && q[1] === 'wamid-photo-1') && /Payment mil gaya/.test(said) && /594/.test(said) && /Pawan Motor/.test(said), said);
      check('...and is not told "aapka balance settle ho gaya"', !/balance settle|balance is settled/i.test(said), said);
      pay.dueOf = dueW;
      whapi.replyTo = qW;
    }
    // Founder, 2 Nov: what stays on the account after this payment, not "Due: Rs.0".
    {
      const pa = require('../src/core/payments');
      const shot = (d, amount) => pa.screenshotText({ id: 'PAY-T', customer: 'Sai-Car', buyerId: 1, ocr: { kind: 'cheque', amount, number: '00149' } }, { detail: d });
      const same = shot({ due: 70150, owed: 70150, chequeAmount: 0, cheques: [] }, 70150);
      check('a cheque of the whole due: the due, then nothing stays', /Due: Rs\.70,150/.test(same) && /After this payment: nothing stays due/.test(same), same);
      const part = shot({ due: 100000, owed: 100000, chequeAmount: 0, cheques: [] }, 70150);
      check('...part of it: what stays', /\*Rs\.29,850\* stays due/.test(part), part);
      const none = shot({ due: 0, owed: 0, chequeAmount: 0, cheques: [] }, 70150);
      check('...nothing due on the portal: no "Due: Rs.0", it says what stays extra, and to check the customer', !/Due: Rs\.0/.test(none) && /\*Rs\.70,150\* stays extra/.test(none) && /right customer/.test(none), none);
      const counted = shot({ due: 5000, owed: 75150, chequeAmount: 70150, cheques: [{ number: '00149', amount: 70150 }] }, 70150);
      check('...a cheque the due already counts is not taken off twice', /\*Rs\.5,000\* stays due/.test(counted), counted);
      check('...and for the agent, in words', pa.afterWords(29850) === 'Iske baad Rs.29,850 baaki rahega' && pa.afterWords(0) === 'Iske baad kuch baaki nahi' && pa.afterWords(-500) === 'Iske baad Rs.500 extra account mein rahega' && pa.afterWords(null) === '');
    }
    // Founder, 2 Nov: a reaction in a group reaches the bot; on an order question it is asked back once.
    {
      const wh = require('../src/integrations/whapi');
      const cd = require('../src/core/cartDraft');
      const was = { g: process.env.WHAPI_GROUP_ID, t: process.env.WHAPI_TOKEN };
      process.env.WHAPI_GROUP_ID = '120363000000095000';
      process.env.WHAPI_TOKEN = 'smoke';
      const body = (emoji) => ({ messages: [{ id: 'act1', from: '919000009501', from_name: 'N Kalra', chat_id: '120363000000095000@g.us', type: 'action', action: { type: 'reaction', target: 'ourMsg1', emoji } }] });
      const got = wh.messagesOf(body('👍'));
      const gone = wh.messagesOf(body(''));
      process.env.WHAPI_GROUP_ID = was.g === undefined ? '' : was.g;
      process.env.WHAPI_TOKEN = was.t === undefined ? '' : was.t;
      check("Whapi's reaction comes through, with the message it is on", got.length === 1 && got[0].reaction.messageId === 'ourMsg1' && got[0].reaction.emoji === '👍' && got[0].sender === '919000009501', JSON.stringify(got));
      check('...a reaction taken back does not', gone.length === 0);
      const o = { lines: [{ partNo: 'A1', qty: 2 }] };
      const r = (emoji) => ({ reaction: { messageId: 'x', emoji } });
      check('a typed yes is never asked back', cd.askAfterReaction(o, { body: 'haan' }) === null && !o.reactionAsked);
      const first = cd.askAfterReaction(o, r('👍'), 1000);
      check('the first reaction on an order question is asked back, with their emoji', /Aapne 👍 react kiya/.test(first) && /order place kar du\?/.test(first), first);
      check('...their next reaction goes on', cd.askAfterReaction(o, r('❤️'), 2000) === null);
      check('...half an hour later it is asked again', Boolean(cd.askAfterReaction(o, r('👍'), 2000 + 31 * 60 * 1000)));
      o.lines[0].qty = 3;
      check('...and when the cart changed', Boolean(cd.askAfterReaction(o, r('👍'), 2000 + 32 * 60 * 1000)));
      check('no pressed-hands in the question', !/🙏/.test(cd.TEXT.reactionAsk('👍')));
      // Through the bot, in a group: a customer's reaction on what the bot wrote reaches the agent.
      const ag = require('../src/agent');
      const gcr = require('../src/core/groupCustomer');
      const G5 = '120363000000095001';
      const chat5 = 'wag-' + G5 + '@whapi';
      const wasA = { handle: ag.handle, enabled: ag.enabled, op: customer.isOperator };
      customer.isOperator = realIsOperator;
      const seen5 = [];
      ag.enabled = () => true;
      ag.handle = async (a) => (seen5.push(a), { handled: true, reply: 'ok' });
      const ours = 'ourReactMsg5';
      customer.recordOutgoing(chat5, ours, 'Order place kar du? (haan / nahi)');
      const react5 = (id, from) => ({ from, chatId: chat5, chatName: 'Kalra Motors', isGroup: true, whapiGroup: G5, profileName: 'N Kalra', id: 'act-' + id, contextId: null, body: '', mediaType: 'text', hasMedia: false, reaction: { messageId: id, emoji: '👍' } });
      const C5 = '919812345671';
      check('(the sender here is not staff)', !customer.isOperator({ from: C5 }));
      gcr.set(chat5, { name: 'Kalra Motors', buyerId: 265, found: true }, null, C5);
      try {
        await customer.handleMessage(react5('someoneElsesMsg', C5));
        check('a reaction on a message that is not ours is left alone', seen5.length === 0);
        await customer.handleMessage(react5(ours, config.salesTeamNumbers[0]));
        check("...and our own staff's", seen5.length === 0);
        await customer.handleMessage(react5(ours, C5));
        check('a customer\'s reaction on what the bot wrote reaches the agent, naming that message', seen5.length === 1 && /Reacted 👍/.test(seen5[0].text) && /Order place kar du/.test(seen5[0].text) && Boolean(seen5[0].message.reaction), JSON.stringify(seen5.map((x) => x.text)));
      } finally {
        ag.handle = wasA.handle;
        ag.enabled = wasA.enabled;
        customer.isOperator = wasA.op;
      }
    }
    // Founder, 2 Nov: cash an agent writes in a group goes to the collection group, and on the dashboard.
    {
      const gp = require('../src/core/groupPayment');
      const ai = require('../src/core/ai');
      const pay = require('../src/core/payments');
      const dash = require('../src/core/dashboardData');
      const am = require('../src/core/agentMap');
      const G = '120363000000094000';
      const chat = 'wag-' + G + '@whapi';
      const STAFF = config.salesTeamNumbers[0];
      const was = { due: pay.dueOf, load: am.load, res: customer.resolveCreditNoteCustomer, cg: config.payments.collectionGroup, acc: { ...config.payments.accountants } };
      const seen = [];
      ai._setModel(async (sys, body) => {
        if (!/ONLY JSON \{"received"/.test(sys)) return { forBot: false };
        const said = JSON.parse(body).message;
        seen.push(said);
        if (/lena hai/.test(said)) return { received: false, amount: null, customer: null, date: null };
        return { received: true, amount: Number((said.match(/\d{3,}/) || [])[0]) || 6357, customer: /R\.S\.M/.test(said) ? 'R.S.M Battery & Inverter' : /Sai/.test(said) ? 'Sai Car' : /Solo/.test(said) ? 'Solo Motors' : null, date: null };
      });
      pay.dueOf = async () => ({ due: 0, owed: 0, chequeAmount: 0, cheques: [] });
      am.load = () => ({ byAccount: { 77: { id: 77, name: 'R.S.M Battery & Inverter', agentPhone: store.normPhone(STAFF), agent: 'Fixture', phone: '9811000077' } } });
      customer.resolveCreditNoteCustomer = async (w) => (/Solo/.test(w) ? { customer: { found: false }, options: [{ name: 'Solo Motors', accountId: 91, phone: '9811000091' }] } : /Sai/.test(w) ? { customer: { found: false }, options: [{ name: 'Sai Car One', accountId: 81, phone: '9811000081' }, { name: 'Sai Car Two', accountId: 82, phone: '9811000082' }] } : { customer: { name: 'R.S.M Battery & Inverter', accountId: 77, found: true } });
      config.payments.collectionGroup = '';
      config.payments.accountants = { '919000009401': 'Anurag' };
      require('../src/core/escalation').noteInbound('919000009401');
      const msg = (body) => ({ from: STAFF, chatId: chat, chatName: 'Sales', isGroup: true, whapiGroup: G, profileName: 'Fixture', id: 'c-' + Math.random(), contextId: null, body, mediaType: 'chat' });
      try {
        customer.transport.outbox.length = 0;
        await customer.handleMessage(msg('kal cash lena hai R.S.M se'));
        check('cash still to come is not a collection', !customer.transport.outbox.some((x) => String(x.to).includes('919000009401')) && seen.length === 1);
        await customer.handleMessage(msg('hello team'));
        check('...and a message with no word of cash does not go to the model for it', seen.length === 1);
        const T = 'R.S.M Battery & Inverter ( Paschim vihar) Rs 6357 Cash Received';
        customer.transport.outbox.length = 0;
        await customer.handleMessage(msg(T));
        const toA = customer.transport.outbox.filter((x) => String(x.to).includes('919000009401')).map((x) => x.text).join(' ');
        check('cash collected goes for checking: the agent, the customer, the amount and their words', /Cash collected/.test(toA) && /6,?357/.test(toA) && /R\.S\.M Battery/.test(toA) && /account 77/.test(toA) && /Sent by agent/.test(toA) && /Agent wrote/.test(toA), toA);
        check('...the agent is told', customer.transport.outbox.some((x) => String(x.to).includes(G) && /collection group ko bhej diya/.test(x.text || '')), customer.transport.outbox.map((x) => x.text).join(' | '));
        customer.transport.outbox.length = 0;
        await customer.handleMessage(msg(T));
        check('...the same words again are not a second collection', !customer.transport.outbox.length, customer.transport.outbox.map((x) => x.text).join(' | '));
        const row = dash.build().cash.find((c) => c.customer === 'R.S.M Battery & Inverter');
        check('it is on the dashboard: agent, phone, customer, amount, date, waiting', row && row.amount === 6357 && row.agentPhone === store.normPhone(STAFF) && row.status === 'waiting for accounts' && Boolean(row.at), JSON.stringify(row));
        const req = pay.find(row.id);
        await customer.collectionDecision({ from: '919000009401', chatId: 'sim-x', profileName: 'Anurag', body: 'OK ' + req.id, tapped: true });
        const after = dash.build().cash.find((c) => c.id === row.id);
        check('...approved in the collection group: it says so, and who', after.status === 'approved' && Boolean(after.decidedBy) && after.note === T, JSON.stringify(after));
        // Unclear whose: asked as for a photo, with who they are.
        customer.transport.outbox.length = 0;
        await customer.handleMessage(msg('Sai Car 900 cash received'));
        const asked = customer.transport.outbox.map((x) => x.text).join(' | ');
        check('cash, unclear whose: the agent chooses, with phone and agent', /💵/.test(asked) && /1\. \*Sai Car One\*/.test(asked) && /2\. \*Sai Car Two\*/.test(asked) && /9811000081/.test(asked) && !customer.transport.outbox.some((x) => String(x.to).includes('919000009401')), asked);
        customer.transport.outbox.length = 0;
        await customer.handleMessage(msg('2'));
        const chosen = dash.build().cash.find((c) => c.accountId === 82);
        check('...their answer files it under that customer', chosen && chosen.customer === 'Sai Car Two' && customer.transport.outbox.some((x) => String(x.to).includes('919000009401') && /Cash collected/.test(x.text || '')), JSON.stringify(chosen));
        // No customer named at all: still noted, marked to ask the agent.
        const anon = dash.build().cash.length;
        await customer.handleMessage(msg('Rs 500 cash received today'));
        const un = dash.build().cash.length > anon ? dash.build().cash.find((c) => /Rs 500/.test(c.note || '')) : null;
        check('...no customer named: it still goes, with no account on it', un && un.customer === 'Customer not named' && !un.accountId, JSON.stringify(un));
        // Founder, 3 Nov: the same cash in a later report, in another group, is not filed again.
        const count = () => dash.build().cash.length;
        const n0 = count();
        customer.transport.outbox.length = 0;
        const REPORT = 'Today Visit...\n1.Kapoor Oils\nCollection - R.S.M Battery & Inverter - Cash -6357 Rs..';
        await customer.handleMessage({ ...msg(REPORT), chatId: 'wag-120363000000094009@whapi', whapiGroup: '120363000000094009' });
        const said1 = customer.transport.outbox.map((x) => x.text || '').join(' | ');
        check('the same cash in a later report, in another group: not filed again, and they are told which', count() === n0 && /pehle hi/.test(said1) && new RegExp(row.id).test(said1) && !customer.transport.outbox.some((x) => String(x.to).includes('919000009401')), said1);
        await customer.handleMessage(msg('R.S.M Battery & Inverter Rs 7000 Cash Received'));
        check('...another amount is new cash', count() === n0 + 1);
        const OTHER = config.salesTeamNumbers[1] || '919000009499';
        customer.transport.outbox.length = 0;
        await customer.handleMessage({ ...msg('R.S.M Battery & Inverter Rs 6357 cash from the other agent'), from: OTHER });
        const said2 = customer.transport.outbox.map((x) => x.text || '').join(' | ');
        check('...and so is another agent', !/pehle hi/.test(said2) && /Cash Rs 6,357/.test(said2), said2);
        gp.drop(gp.keyOf(chat, OTHER));
        pay.find(row.id).decided = { yes: false, by: 'Anurag', at: Date.now() };
        await customer.handleMessage(msg('Again R.S.M Battery & Inverter Rs 6357 Cash Received'));
        check('...a note accounts rejected can be sent again', count() === n0 + 2);
        pay.find(row.id).decided = { yes: true, by: 'Anurag', at: Date.now() };
        check('close spelling is the same customer, another shop is not', gp.sameName('R.S.M Battery & Inverter', 'R.S.M. BATTERY & INVERTOR ( Paschim vihar)') && !gp.sameName('R.S.M Battery & Inverter', 'Sharma Battery House'));
        // Their 👍 on the question.
        const n1 = count();
        customer.transport.outbox.length = 0;
        await customer.handleMessage(msg('Solo Motors 800 cash received'));
        const key5 = gp.keyOf(chat, STAFF);
        const qId = (gp.get(key5).ourIds || [])[0];
        await customer.handleMessage({ ...msg(''), reaction: { messageId: 'another-message', emoji: '👍' } });
        check("a reaction on another message does not answer the question", Boolean(gp.get(key5)) && count() === n1);
        await customer.handleMessage({ ...msg(''), reaction: { messageId: qId, emoji: '😂' } });
        check('...nor a reaction that is not a yes', Boolean(gp.get(key5)) && count() === n1);
        await customer.handleMessage({ ...msg(''), reaction: { messageId: qId, emoji: '👍🏽' } });
        const solo = dash.build().cash.find((c) => c.accountId === 91);
        check('their 👍 on the question files it under that customer', Boolean(qId) && solo && solo.customer === 'Solo Motors' && !gp.get(key5), JSON.stringify(solo));
        // A note marked as the same cash is not counted.
        require('../src/core/approvalLog').record({ kind: 'cash', id: solo.id, event: 'duplicate', of: row.id });
        check('a note marked as the same cash leaves the tab', !dash.build().cash.some((c) => c.id === solo.id));
      } finally {
        ai._setModel(null);
        pay.dueOf = was.due;
        am.load = was.load;
        customer.resolveCreditNoteCustomer = was.res;
        config.payments.collectionGroup = was.cg;
        config.payments.accountants = was.acc;
      }
    }
    // Founder, 2 Nov: a staff number that is also a portal account never links a group.
    {
      const staffNo = String(config.salesTeamNumbers[0]);
      const GS = 'wag-120363000000093800@whapi';
      check('a staff number that is also an account does not make a group that customer', gc93.set(GS, { buyerId: 1483, name: 'Amit (Sample)', phone: staffNo }, null, staffNo) === false && gc93.get(GS) === null);
      const st93 = store.load();
      st93.groupCustomers[GS] = { customer: { buyerId: 1483, name: 'Amit (Sample)', phone: staffNo }, by: null, at: new Date().toISOString() };
      const G2 = 'wag-120363000000093801@whapi';
      gc93.set(G2, { buyerId: 500, name: 'Real Motors', phone: '919000009381' }, null, '919000009381');
      // One removed on the dashboard still works from that number (live: Amit Kumar).
      const sa93 = require('../src/core/salesAgents');
      const wasEver = sa93.everAgent;
      sa93.everAgent = (p) => String(p).endsWith('9000009382');
      check('...an agent removed on the dashboard does not link a group either', gc93.set('wag-120363000000093802@whapi', { buyerId: 1483, name: 'Removed Agent (Sample)', phone: '919000009382' }, null, '919000009382') === false);
      sa93.everAgent = wasEver;
      check('...one already made is dropped at boot, a real customer\'s stays', gc93.dropStaffLinks() >= 1 && gc93.get(GS) === null && Boolean(gc93.get(G2)), JSON.stringify(gc93.get(G2)));
    }
    // Founder, 2 Nov: our own group, customers' payment photos in it. Live: two copies of
    // a photo, then the name in the next message; one sender's number is also an account.
    {
      const GI = '120363000000093700';
      const chatI = `wag-${GI}@whapi`;
      config.internalGroups.push(GI);
      const ai93 = require('../src/core/ai');
      const pay93 = require('../src/core/payments');
      const was93 = { read: ai93.readPaymentPhoto, parse: ai93.parseOrderImage, send: customer.sendPaymentToAccounts, due: pay93.dueOf };
      const filed93 = [];
      ai93.parseOrderImage = async () => Object.assign([], { docType: 'payment' });
      ai93.readPaymentPhoto = async () => ({ kind: 'cheque', amount: 25000, number: '004512', bank: 'HDFC', date: null });
      customer.sendPaymentToAccounts = async (m, c, photos, opts) => (filed93.push({ c, photos, opts }), { sent: true, req: { id: 'PAY-I93' + filed93.length } });
      pay93.dueOf = async () => ({ due: 0 });
      const STAFF93 = config.salesTeamNumbers[0];
      const msg93 = (from, body, extra = {}) => ({ from, chatId: chatI, chatName: 'Sales Order', isGroup: true, whapiGroup: GI, profileName: 'X', id: 'i93-' + Math.random(), contextId: null, body, mediaType: 'chat', ...extra });
      const pic93 = (from, b64) => msg93(from, '', { hasMedia: true, mediaType: 'image', mediaBase64: Buffer.from(b64).toString('base64'), mediaMime: 'image/jpeg' });
      try {
        check('our own group is never one customer: a link there does not count, and none is made', gc93.isInternal(chatI) && gc93.set(chatI, { buyerId: 167, name: 'Gams Auto' }, 'staff') === false && gc93.get(chatI) === null);
        customer.transport.outbox.length = 0;
        await customer.handleMessage(pic93(STAFF93, 'jyoti-cheque'));
        await customer.handleMessage(pic93(STAFF93, 'jyoti-cheque'));
        check('a cheque photo there is read, and nobody is asked whose it is', filed93.length === 0 && !/kis customer ka/i.test(customer.transport.outbox.map((x) => x.text || '').join(' ')), customer.transport.outbox.map((x) => x.text).join(' | '));
        await customer.handleMessage(msg93(STAFF93, 'Jyoti Lubricants ( Moti Nagar)'));
        check('...the name in the next message files it, once, for the collection group', filed93.length === 1 && /Jyoti Lubricants/.test(filed93[0].c.name) && !filed93[0].c.buyerId, JSON.stringify(filed93.map((f) => f.c)));
        const DIN93 = '919000009370';
        const res93 = require('../src/core/customers').resolve;
        require('../src/core/customers').resolve = async (p) => (String(p).includes('9000009370') ? { found: true, buyerId: 8456, name: 'Mohsin Quality Motors', phone: DIN93 } : res93(p));
        const opWas93 = customer.isOperator;
        customer.isOperator = (m) => (m && m.from === DIN93 ? false : opWas93.call(customer, m));
        try {
          await customer.handleMessage(pic93(DIN93, 'someone-else-cheque'));
          check('...a sender whose number is also an account: the photo is not filed under that account', !filed93.some((f) => f.c.buyerId === 8456) && gc93.get(chatI) === null, JSON.stringify(filed93.map((f) => f.c)));
          await customer.handleMessage(msg93(DIN93, 'Delta Motors'));
          // No words at all: it goes by itself, for the collection group to ask the agent.
          await customer.handleMessage(pic93(STAFF93, 'no-words-cheque'));
          const held93 = require('../src/core/groupPayment').get(require('../src/core/groupPayment').keyOf(chatI, STAFF93));
          check('a photo with no words waits a moment, nothing asked', Boolean(held93) && filed93.length === 2 && !/kis customer ka/i.test(customer.transport.outbox.map((x) => x.text || '').join(' ')));
          await customer.flushGroupPayment(msg93(STAFF93, ''), async () => true);
          check('...then goes anyway, marked to connect with the agent', filed93.length === 3 && filed93[2].opts.connectAgent === true && filed93[2].c.buyerId == null, JSON.stringify(filed93[2] && filed93[2].opts));
          // What the collection group reads.
          const rd = require('../src/core/payments').screenshotText({ id: 'PAY-X', customer: 'Customer not named', claim: null, buyerId: null }, { sentBy: 'Ashok Kumar (+919217030422)', connectAgent: true });
          check('...the collection group reads the agent, their number, and to connect with them', /Sent by agent: \*Ashok Kumar \(\+919217030422\)\*/.test(rd) && /Agent wrote nothing/.test(rd) && /Customer: not named/.test(rd) && /connect with the agent/.test(rd), rd);
          const rd2 = require('../src/core/payments').screenshotText({ id: 'PAY-Y', customer: 'Jyoti Lubricants', claim: 'Jyoti Lubricants ( Moti Nagar)', buyerId: 77 }, { sentBy: 'Ashok Kumar (+919217030422)' });
          check('...and with the customer found: their account, the agent and the words', /Customer: \*Jyoti Lubricants\* · account 77/.test(rd2) && /Agent wrote: "Jyoti Lubricants \( Moti Nagar\)"/.test(rd2) && !/connect with the agent/.test(rd2), rd2);
          // The customer among those mapped to this agent.
          const am93 = require('../src/core/agentMap');
          const loadWas93 = am93.load;
          am93.load = () => ({ byAccount: { 1: { id: 1, name: 'Jyoti Lubricants', agent: 'Ashok', agentPhone: '919217030422', phone: '9811111111' }, 2: { id: 2, name: 'Jyoti Motors', agent: 'Ashok', agentPhone: '919217030422' }, 3: { id: 3, name: 'Delta Motors', agent: 'Ronak', agentPhone: '919217030415' } } });
          const gpm = require('../src/core/groupPayment');
          check('the customer their words name, among that agent\'s own', (gpm.customerOfAgent('Jyoti Lubricants ( Moti Nagar)', '919217030422', 'Ashok Kumar') || {}).id === 1);
          check('...another agent\'s customer is not theirs', gpm.customerOfAgent('Delta Motors', '919217030422', 'Ashok Kumar') === null);
          check('...a word that fits two is nobody', gpm.customerOfAgent('Jyoti', '919217030422', 'Ashok Kumar') === null);
          am93.load = loadWas93;
          check('...it goes under the name they write, and the group stays unlinked', /Delta Motors/.test(filed93[1].c.name) && gc93.get(chatI) === null, JSON.stringify(filed93.map((f) => f.c)));
        } finally {
          require('../src/core/customers').resolve = res93;
          customer.isOperator = opWas93;
        }
      } finally {
        ai93.readPaymentPhoto = was93.read;
        ai93.parseOrderImage = was93.parse;
        customer.sendPaymentToAccounts = was93.send;
        pay93.dueOf = was93.due;
        config.internalGroups.pop();
      }
    }
  }

  console.log('\n[94] a payment reminder asks for the screenshot; the screenshot goes to Anurag with the customer summary');
  {
    const pay = require('../src/core/payments');
    const rem = require('../src/core/collectionReminders');
    const esc = require('../src/core/escalation');
    const ai94 = require('../src/core/ai');
    const cust94 = require('../src/core/customers');
    const CUST = '919811000094';
    const OTHER = '919811000095';
    const ANURAG = '919971194578';
    const accWas = { ...config.payments.accountants };
    const dueWas = pay.dueOf;
    const readWas = ai94.parseOrderImage;
    const opWas = customer.isOperator;
    customer.isOperator = realIsOperator; // the real split: these numbers are customers
    let due = 22000;
    pay.dueOf = async () => ({ due, owed: due, chequeAmount: 0, cheques: [] });
    config.payments.accountants = { [ANURAG]: 'Anurag' };
    for (const n of [CUST, OTHER, ANURAG]) esc.noteInbound(n);
    const noLines = (docType) => Object.assign([], { docType });
    const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
    const out = () => customer.transport.outbox;
    const to = (n) => out().filter((o) => String(o.to).includes(n)).map((o) => o.text || '').join('\n');
    const photosTo = (n) => out().filter((o) => String(o.to).includes(n) && o.photo === true).length;
    const photo = (from, body = '') =>
      customer.transport.injectIncoming({ id: 'wamid.q94-' + Math.random().toString(36).slice(2), from, chatId: 'sim-' + from, isGroup: false, body, hasMedia: true, mediaType: 'image', mediaBase64: JPEG, mediaMime: 'image/jpeg' });
    try {
      const t = (en) => en;
      const msg = rem.message({ name: 'Sharma Auto', invoices: [{ name: 'INV/26-27/0101', date: '2026-09-23', pending: 22000 }], dueAmount: 22000, collectDate: '2026-10-08', chequeAmount: 0, totalDue: 22000 }, t);
      check('the reminder asks for the payment screenshot', /payment screenshot/i.test(msg), msg);

      // (The test portal answers every number as Mock Customer, account 1.)
      cust94.forget(CUST);
      rem.byPhone.set(CUST, { name: 'Sharma Auto', accountId: 9401, dueAmount: 22000, totalDue: 22000, collectDate: '2026-10-08', invoices: ['INV/26-27/0101'], at: Date.now() });

      // A plain photo, no caption, from a number reminded this week.
      ai94.parseOrderImage = async () => noLines(null);
      out().length = 0;
      await photo(CUST);
      const req = pay.forChat('sim-' + CUST);
      check('the screenshot goes to Anurag as a photo, once', photosTo(ANURAG) === 1, JSON.stringify(out().map((o) => ({ to: o.to, photo: o.photo }))));
      check('...with the customer summary: name, account, the reminder, what is due, and how to answer', /Mock Customer/.test(to(ANURAG)) && /account 1\b/.test(to(ANURAG)) && /INV\/26-27\/0101/.test(to(ANURAG)) && /Rs\.22,000/.test(to(ANURAG)) && Boolean(req) && new RegExp('OK ' + req.id).test(to(ANURAG)), to(ANURAG));
      check('...and the customer is thanked, and told accounts are checking', /accounts team|accounts team ko/i.test(to(CUST)) && !/confirm(ed)? (ho gaya|kar diya)/i.test(to(CUST)), to(CUST));

      // "payment kar diya" right after: the same payment, not sent again.
      out().length = 0;
      const again = await customer.paymentClaimed('sim-' + CUST, CUST, { name: 'Sharma Auto', buyerId: 9401 }, 'payment kar diya');
      check('"payment kar diya" after the screenshot does not send it to Anurag twice', again.sent && !to(ANURAG), to(ANURAG));

      // Anurag confirms: the customer hears it settled.
      due = 0;
      out().length = 0;
      await customer.transport.injectIncoming({ id: 'wamid.q94-ok', from: ANURAG, chatId: 'sim-' + ANURAG, isGroup: false, body: `OK ${req.id} 22000`, mediaType: 'text' });
      check('Anurag\'s "OK PAY-…" settles it as before', pay.find(req.id).status === 'settled', JSON.stringify(pay.find(req.id)));

      // A photo of parts from a reminded number is still an order, not a payment.
      due = 22000;
      ai94.parseOrderImage = async () => [{ item: '16510M65L10', qty: 2 }];
      out().length = 0;
      await photo(CUST);
      check('a parts photo from a reminded customer is not sent to Anurag', !photosTo(ANURAG), to(ANURAG));

      // Not reminded: only a photo that reads as a payment goes.
      cust94.forget(OTHER);
      ai94.parseOrderImage = async () => noLines('shop');
      out().length = 0;
      await photo(OTHER);
      check('an unreminded customer\'s shop photo is not taken as a payment', !photosTo(ANURAG), to(ANURAG));
      ai94.parseOrderImage = async () => noLines('payment');
      out().length = 0;
      await photo(OTHER, 'done');
      check('...but a photo read as a UPI screenshot goes to Anurag with their summary', photosTo(ANURAG) === 1 && /\+919811000095/.test(to(ANURAG)) && !/Reminder sent/.test(to(ANURAG)), to(ANURAG));
    } finally {
      pay.dueOf = dueWas;
      ai94.parseOrderImage = readWas;
      config.payments.accountants = accWas;
      customer.isOperator = opWas;
    }
  }

  // 6 Oct, live, Ronak: "09C0YPS3661H1Z1" (a zero for the O of the PAN) was
  // refused twice as "ye GST number theek nahi lag raha".
  console.log('\n[95] a GSTIN typed with a 0 for an O is read as the GSTIN it is');
  {
    const gst95 = require('../src/integrations/gst');
    const cc95 = require('../src/core/customerCreate');
    check('the check digit holds for real GSTINs', gst95.checksumOk('09COYPS3661H1Z1') && gst95.checksumOk('06CIYPK2053H1ZZ'));
    check('"09C0YPS3661H1Z1" is put right to 09COYPS3661H1Z1', gst95.repair('09C0YPS3661H1Z1') === '09COYPS3661H1Z1');
    check('...but nothing is guessed when the check digit disagrees', gst95.repair('09C0YPS3661H1Z2') === null);
    const lookupWas = gst95.lookup;
    let asked = null;
    gst95.lookup = async (g) => {
      asked = g;
      return { error: 'notfound' };
    };
    try {
      const CH = 'sim-create95';
      const t95 = (en, hi) => hi || en;
      cc95.cancel(CH);
      cc95.start(CH, '919811100095', t95);
      const r = await cc95.answer(CH, {}, '09C0YPS3661H1Z1', t95);
      check('in the account form, it is looked up as 09COYPS3661H1Z1 — not refused as "not a GST number"', asked === '09COYPS3661H1Z1' && !/nahi lag raha/.test((r && r.reply) || ''), JSON.stringify({ asked, r: r && r.reply }));
      cc95.cancel(CH);
    } finally {
      gst95.lookup = lookupWas;
    }
  }

  // Founder, 6 Oct: "agent search web search if part no. exactly not match".
  // A part number not on the portal exactly used to stop at the catalogue's
  // look-alikes; it now goes to the web. The web here is a stand-in.
  console.log('\n[96] a part number the portal does not have exactly is searched on the web');
  {
    const ph96 = require('../src/core/partHunt');
    const web96 = require('../src/agent/tools/web');
    portal.setMockStock([{ part_no: '13780M68P01', name: 'Air Filter | Swift', quantity: 8, price: 300, mrp: 410, vendor: 'Northend' }]);
    const sleep96 = async () => {};
    const webSays = (answers) => {
      const asked = [];
      const fn = async (q) => { asked.push(q); return answers[asked.length - 1] || ''; };
      fn.asked = asked;
      return fn;
    };
    check('a part number is told apart from a description or a car', ph96.isNumberQuery('13780M68P0') && ph96.isNumberQuery('26300-02752') && !ph96.isNumberQuery('Swift 2018') && !ph96.isNumberQuery('Brezza 2019 cabin filter') && !ph96.isNumberQuery('DL7CW1692'));
    check('the web is asked about the number itself, of any maker — not "Maruti Suzuki genuine part number for"', web96._internals.queriesFor('26300-02752').every((q) => /26300-02752/.test(q) && !/Maruti/.test(q)));

    const w1 = webSays(['PART: 13780-M68P01 | Air filter, Swift (replaces 13780M68P0) | 94% | boodmo.com']);
    const h1 = await ph96.hunt({ chatId: 'sim-919000000961', phrase: '13780M68P0', webSearch: w1, sleep: sleep96 });
    check('a number not on the portal exactly goes to the web, and the number the web gives is confirmed on the portal', h1.status === 'found' && h1.candidates[0].partNo === '13780M68P01' && w1.asked.length === 1 && h1.rounds[0].confidence === 'none', JSON.stringify(h1));

    // The portal's literal name search (the mock one finds nothing by name).
    const searchWas96 = portal.searchByName;
    portal.searchByName = async (q) => (/^13780M/i.test(String(q)) ? { total: 2, top: [{ partNo: '13780M68P01', name: 'Air Filter | Swift' }, { partNo: '13780M74L00', name: 'Air Filter | Wagon R' }] } : { total: 0, top: [] });
    try {
    const w2 = webSays(['Nothing found for this number.']);
    const h2 = await ph96.hunt({ chatId: 'sim-919000000962', phrase: '13780M68P0', webSearch: w2, sleep: sleep96 });
    check('the web has nothing: the portal number one character away is offered, never picked', h2.status === 'options' && h2.candidates.some((c) => c.partNo === '13780M68P01'), JSON.stringify(h2));

    const commerce96 = require('../src/agent/tools/commerce');
    const tool96 = commerce96.checkStockAndPrice || Object.values(commerce96).find((t) => t && t.name === 'check_stock_and_price');
    const out96 = JSON.parse(await tool96.invoke({ partNumbers: ['13780M68P0'], quantities: [2] }, { configurable: { chatId: 'sim-919000000963', bot: customer } }));
    const p96 = out96.parts && out96.parts[0];
    check('the stock check searches further by itself for a number the portal does not know, and says what it found', p96 && p96.status === 'not_recognised_by_portal' && p96.searched && p96.searched.parts.some((c) => c.partNo === '13780M68P01') && /check_stock_and_price/.test(p96.searchedNote || ''), JSON.stringify(out96).slice(0, 400));
    } finally {
      portal.searchByName = searchWas96;
    }
  }

  // Founder, 6 Oct: web numbers only at 90%+ confidence go to the portal; the
  // car is asked first (registration number, else make, model, year).
  console.log('\n[97] the web number needs 90% confidence; the car is asked before a part in words');
  {
    const ph97 = require('../src/core/partHunt');
    const cars97 = require('../src/core/vehicle');
    const vahan97 = require('../src/integrations/vahan');
    const parts97 = require('../src/agent/tools/parts');
    const wf97 = require('../src/agent/tools/workflows');
    portal.setMockStock([{ part_no: '13780M68P01', name: 'Air Filter | Swift', quantity: 8, price: 300, mrp: 410, vendor: 'Northend' }]);
    const once = (text) => async () => text;
    const h1 = await ph97.hunt({ chatId: 'sim-919000000971', phrase: '13780M68P0', webSearch: once('PART: 13780-M68P01 | Air filter, Swift | 70% | some forum'), sleep: async () => {} });
    check('a web number below 90% is never taken to the portal or offered', h1.status !== 'found' && !h1.candidates.some((c) => c.partNo === '13780M68P01') && h1.webCandidates.includes('13780M68P01'), JSON.stringify(h1));
    const h2 = await ph97.hunt({ chatId: 'sim-919000000972', phrase: '13780M68P0', webSearch: once('PART: 13780-M68P01 | Air filter, Swift | 92% | boodmo.com'), sleep: async () => {} });
    check('...at 90% or more it is checked on the portal and offered, with how sure the web was', h2.status === 'found' && h2.candidates[0].partNo === '13780M68P01' && /92%/.test(h2.candidates[0].how), JSON.stringify(h2));

    const cfg = (chatId) => ({ configurable: { chatId, bot: customer } });
    const plateWas97 = vahan97.enabled;
    vahan97.enabled = () => true;
    const ask = JSON.parse(await parts97.findPart.invoke({ description: 'brake pad front' }, cfg('sim-919000000973')));
    vahan97.enabled = plateWas97;
    check('a part in words with no car known: the registration number is asked first, then make, model, year', ask.result === 'need_vehicle' && /REGISTRATION NUMBER/.test(ask.nextStep) && /MAKE, MODEL and YEAR/.test(ask.nextStep), JSON.stringify(ask));
    const ask2 = JSON.parse(await parts97.findPart.invoke({ description: 'brake pad front' }, cfg('sim-919000000979')));
    check('...without the registry configured, make, model and year are asked directly', ask2.result === 'need_vehicle' && !/REGISTRATION/.test(ask2.nextStep) && /MAKE, MODEL and YEAR/.test(ask2.nextStep), JSON.stringify(ask2));
    const horn = JSON.parse(await parts97.findPart.invoke({ description: 'cartrends horn' }, cfg('sim-919000000974')));
    check('a part that fits any car (a horn) is searched without asking the car', horn.result !== 'need_vehicle', JSON.stringify(horn));
    const named = JSON.parse(await parts97.findPart.invoke({ description: 'swift ka brake pad' }, cfg('sim-919000000975')));
    check('a car already in their words is not asked again', named.result !== 'need_vehicle', JSON.stringify(named));
    const dunno = JSON.parse(await parts97.findPart.invoke({ description: 'brake pad front', carUnknown: true }, cfg('sim-919000000976')));
    check('a customer who does not know the car is searched for anyway', dunno.result !== 'need_vehicle', JSON.stringify(dunno));
    await parts97.findPart.invoke({ description: 'brake pad front', vehicle: 'Hyundai Creta 2020 diesel' }, cfg('sim-919000000977'));
    const kept = cars97.get('sim-919000000977');
    check('make, model and year they gave are remembered for the chat', kept && /Creta/i.test(kept.model) && kept.year === 2020 && kept.fuel === 'DIESEL', JSON.stringify(kept));
    const again = JSON.parse(await parts97.findPart.invoke({ description: 'headlight' }, cfg('sim-919000000977')));
    check('...so the next part in that chat is not asked about the car again', again.result !== 'need_vehicle', JSON.stringify(again));
    if (vahan97.setMockVehicles) {
      vahan97.setMockVehicles({ DL7CW1692: { maker: 'MARUTI SUZUKI INDIA LTD', model: 'SWIFT VXI', fuel: 'PETROL', year: 2018 } });
      const enabledWas = vahan97.enabled;
      vahan97.enabled = () => true;
      try {
        const car = JSON.parse(await wf97.lookupVehicle.invoke({ plate: 'DL7CW1692' }, cfg('sim-919000000978')));
        check('a registration number gives the car, and it is remembered for the chat', car.found && cars97.get('sim-919000000978') && /SWIFT/i.test(cars97.get('sim-919000000978').model), JSON.stringify(car));
      } finally {
        vahan97.enabled = enabledWas;
      }
    }
  }

  // Founder, 6 Oct: "only send remainder whos chat with bot in 24 hour" — free
  // inside WhatsApp's window, and no paid template for a reminder.
  console.log('\n[98] payment reminders go only to customers who wrote in the last 24 hours — no template');
  {
    const rem98 = require('../src/core/collectionReminders');
    const esc98 = require('../src/core/escalation');
    const odoo98 = require('../src/integrations/odoo');
    const enabledWas = odoo98.enabled;
    odoo98.enabled = () => true;
    const TALKED = '919811000981';
    const QUIET = '919811000982';
    esc98.noteInbound(TALKED);
    const sent98 = [];
    const bot98 = {
      transport: {
        sendTemplate: async (to) => { sent98.push({ to, template: true }); },
        sendToChat: async (to, text) => { sent98.push({ to, text }); return 'wamid.r98'; },
        sendText: async (to, text) => { sent98.push({ to, text }); return 'wamid.r98a'; },
        sendImage: async () => 'wamid.r98i',
      },
    };
    const row = (name, phone, inv) => ({ name, phone, accountId: 1, collectionDays: 15, collectDate: '2026-10-08', invoices: [{ name: inv, date: '2026-09-23', pending: 1000 }], dueAmount: 1000, chequeAmount: 0, totalDue: 1000 });
    try {
      const out = await rem98.run(bot98, { list: [row('Talked Motors', TALKED, 'INV/98/1'), row('Quiet Motors', QUIET, 'INV/98/2')] });
      check('a customer who wrote in the last 24 hours gets the reminder', out.sent.some((r) => r.phone === TALKED) && sent98.some((x) => String(x.to).includes(TALKED) && /yaad|reminder/i.test(x.text || '')), JSON.stringify(out.sent.map((r) => r.name)));
      check('...one who did not is skipped, and no paid template goes to anyone for it', out.skipped.some((r) => r.phone === QUIET && /24h/.test(r.why)) && !sent98.some((x) => String(x.to).includes(QUIET)) && !sent98.some((x) => x.template && (String(x.to).includes(TALKED) || String(x.to).includes(QUIET))), JSON.stringify(sent98.map((x) => x.to)));
    } finally {
      odoo98.enabled = enabledWas;
    }
  }

  // 6 Oct, live: three discount requests nobody had decided were dropped after
  // a day by the chat-state janitor.
  console.log('\n[99] a discount request waits for its approver, however long');
  {
    const ds99 = require('../src/core/discountSetup');
    const cs99 = require('../src/core/chatState');
    cs99.slot('discountRequests').set('DSC-OLD99', { id: 'DSC-OLD99', status: 'pending', at: Date.now() - 3 * 24 * 60 * 60 * 1000 });
    check('a pending discount request three days old is still there to approve', Boolean(ds99.find('DSC-OLD99')) && ds99.find('DSC-OLD99').status === 'pending');
  }

  // 6 Oct, live: accounts opened without GST reached the portal with no sales
  // representative — the waiver reopened the form without the agent's name.
  console.log('\n[100] an account opened without GST still carries the agent who opened it');
  {
    const cc100 = require('../src/core/customerCreate');
    const req = { chatId: 'sim-919217030415', byName: 'Ronak', answers: { phone: '919868039134', requestId: 'WA-T100', createdByName: 'Ronak', createdByPhone: '919217030415', openedFor: 'someone else' } };
    cc100.resumeWithoutGst(req, (en, hi) => hi || en);
    const form = require('../src/core/chatState').slot('customerCreate').get('sim-919217030415');
    const a = (form && form.answers) || {};
    check('the GST waiver keeps "opened by Ronak" on the form, so the portal gets him as sales representative', a.createdByName === 'Ronak' && a.createdByPhone === '919217030415' && a.gstVerified === false, JSON.stringify(a));
    cc100.cancel('sim-919217030415');
  }

  // 6 Oct, live, Surender: "gst number not available" at the GST question was
  // searched as a part; "gst number nahi hai customer ke pas" opened a menu.
  console.log('\n[101] "GST nahi hai", however it is said, goes to the no-GST step');
  process.env.NO_GST_EARLY_APPROVAL = 'true'; // this section tests the OLD no-GST flow (an early approval)
  {
    const cc101 = require('../src/core/customerCreate');
    const t101 = (en, hi) => hi || en;
    const teamWas = { ...config.creation.team };
    config.creation.team['918741835695'] = 'Surender';
    try {
      for (const said of ['gst number not available', 'gst number nahi hai customer ke pas', 'not available', 'bina gst kar do']) {
        const CH = 'sim-918741835695-' + said.length;
        cc101.cancel(CH);
        cc101.start(CH, '918741835695', t101, { forSomeoneElse: true });
        await cc101.answer(CH, {}, '8955215170', t101);
        const r = await cc101.answer(CH, {}, said, t101);
        check(`"${said}" at the GST question is taken as no GST (goes for the GST review)`, Boolean(r) && (r.review === true || /verify|bina GST/i.test(r.reply || '')), JSON.stringify(r && { reply: r.reply, review: r.review }));
        cc101.cancel(CH);
      }
      {
        const CH3 = 'sim-918741835695-w';
        cc101.cancel(CH3);
        cc101.start(CH3, '918741835695', t101, { forSomeoneElse: true });
        await cc101.answer(CH3, {}, '8955215170', t101);
        await cc101.answer(CH3, {}, 'gst number nahi hai', t101); // firm name and address first (7 Oct)
        await cc101.answer(CH3, {}, 'Waiver Test Motors', t101);
        const r3 = await cc101.answer(CH3, {}, 'Shop 4, Station Road, Kota', t101);
        check('the agent is told it went to the approver for the no-GST OK — not "GST number verify nahi ho paya"', /Bina GST ke account ke liye .+ ka OK chahiye/.test(r3.reply) && !/the Sales Head/.test(r3.reply) && /OK aate hi/.test(r3.reply) && !/verify nahi ho paya|aapko call aayega/.test(r3.reply), r3.reply);
        cc101.cancel(CH3);
      }
      const CH2 = 'sim-918741835695-x';
      cc101.cancel(CH2);
      cc101.start(CH2, '918741835695', t101, { forSomeoneElse: true });
      await cc101.answer(CH2, {}, '8955215170', t101);
      check('a real question at the GST step is still left aside ("brake pad available hai kya")', (await cc101.answer(CH2, {}, 'brake pad available hai kya', t101)) === null);
      cc101.cancel(CH2);
    } finally {
      config.creation.team = teamWas;
    }
  }

  // Founder, 6 Oct: staff are told the stock numbers at once, and whoever asked
  // for a part we were short of is told when it comes in.
  delete process.env.NO_GST_EARLY_APPROVAL; // back to the default after the old no-GST flow above
  console.log('\n[102] stock numbers for staff; a part back in stock is told to whoever asked');
  {
    const av102 = require('../src/core/availability');
    const line = av102.describe({ partNo: '12623M68PA0', item: '12623M68PA0', source: 'partial', partial: true, available: 8, qty: 20, mrp: 135 }, 'sim-919217030421');
    check('a short part tells staff how many we have and how many are to come', /\b8\b/.test(line) && /\b12\b/.test(line) && /7/.test(line), line);
    check('a part in stock shows the stock count to staff', /stock: 45/.test(av102.describe({ partNo: 'P1', item: 'P1', source: 'portal', available: 45, qty: 20, mrp: 100 }, 'sim-x')));

    const rw = require('../src/core/restockWatch');
    const inq = require('../src/core/inquiries');
    const CH = 'sim-919811001021';
    inq.record({ item: '12623M68PA0', partNo: '12623M68PA0', qty: 20, customer: '919811001021', chatId: CH, outcome: 'partial', available: 8 });
    inq.record({ item: 'NOSTOCK1', partNo: 'NOSTOCK1', qty: 2, customer: '919811001021', chatId: CH, outcome: 'na', available: 0 });
    const sent102 = [];
    const bot102 = { transport: { sendToChat: async (to, text) => { sent102.push({ to, text }); return 'wamid.r102'; } } };
    const stub = async (lines) => lines.map((l) => (l.item === '12623M68PA0' ? { source: 'portal', available: 30 } : { source: 'unavailable', available: 0 }));
    const r1 = await rw.run(bot102, { resolve: stub });
    const msg = (sent102[0] || {}).text || '';
    check('a part that has come in since is told to the chat that asked, with their quantity', sent102.length === 1 && sent102[0].to === CH && /12623M68PA0/.test(msg) && /20/.test(msg) && /Bill kar doon|bill it/i.test(msg), JSON.stringify(sent102));
    check('...a part still not in stock is not', !sent102.some((x) => /NOSTOCK1/.test(x.text)));
    check('...and the customer is not told how many we hold beyond what they asked', !/\b30\b/.test(msg), msg);
    await rw.run(bot102, { resolve: stub });
    check('they are told once, not at every run', sent102.length === 1, String(sent102.length));
    check('the run reports what it did', r1.told.length === 1);
    // Several parts for one chat: one message, not one per part.
    const CH2 = 'sim-919811001022';
    for (const pn of ['MULTI1', 'MULTI2', 'MULTI3']) inq.record({ item: pn, partNo: pn, qty: 2, customer: '919811001022', chatId: CH2, outcome: 'na', available: 0 });
    sent102.length = 0;
    await rw.run(bot102, { resolve: async (lines) => lines.map((l) => (/^MULTI/.test(l.item) ? { source: 'portal', available: 5 } : { source: 'unavailable', available: 0 })) });
    const toCh2 = sent102.filter((x) => x.to === CH2);
    check('several parts back for one chat go in ONE message, a line each', toCh2.length === 1 && ['MULTI1', 'MULTI2', 'MULTI3'].every((pn) => toCh2[0].text.includes(pn)), JSON.stringify(sent102));
  }

  // 6 Oct, live: Arun Sir's bare "ok" under the request just sent to him got
  // "6 requests are waiting — which one?" and nothing was approved.
  console.log('\n[103] a bare "ok" answers the request last put in front of the approver; "2" picks from the list');
  {
    const dw = require('../src/core/deliveryWatch');
    const APPR = '919000000103';
    const opWas = customer.openApprovals;
    const mayWas = customer.mayDecide;
    const isApprWas = require('../src/core/customerCreate').isApprover;
    const decided = [];
    const decWas = customer.decideDiscount;
    let open = ['DSC-A103', 'DSC-B103', 'DSC-C103'];
    customer.openApprovals = () => open.slice();
    customer.mayDecide = () => true;
    require('../src/core/customerCreate').isApprover = (p) => store.normPhone(p) === APPR || isApprWas(p);
    customer.decideDiscount = async (m, d, reply) => { decided.push(d.requestId + (d.yes ? ':ok' : ':no')); open = open.filter((x) => x !== d.requestId); return reply('done ' + d.requestId); };
    const say = (body) => customer.transport.injectIncoming({ id: 'wamid.q103-' + Math.random().toString(36).slice(2), from: APPR, chatId: 'sim-' + APPR, isGroup: false, body, mediaType: 'text' });
    try {
      dw.track('wamid.x103', { ref: 'DSC-B103', to: APPR });
      customer.transport.outbox.length = 0;
      await say('ok');
      check('"ok" with three waiting decides the one last sent to them', decided[0] === 'DSC-B103:ok', JSON.stringify(decided));
      check('...and the next one waiting is shown to them straight away', customer.transport.outbox.some((o) => /Agla|Next/.test(o.text || '')), JSON.stringify(customer.transport.outbox.map((o) => (o.text || '').slice(0, 40))));
      // The next one shown is now the last sent: "ok" again decides it.
      await say('ok');
      check('"ok" again decides the one just shown', decided.length === 2 && decided[1] !== 'DSC-B103:ok', JSON.stringify(decided));
      // With nothing recently sent, the list is numbered and "1" picks.
      open = ['DSC-D103', 'DSC-E103'];
      require('../src/core/chatState').slot('delivery.lastRequestSent').delete(APPR);
      customer.transport.outbox.length = 0;
      await say('ok');
      check('nothing sent recently: the list is numbered', /1\. .*DSC-D103/.test(customer.transport.outbox.map((o) => o.text || '').join('\n')), customer.transport.outbox.map((o) => o.text || '').join('\n'));
      await say('2');
      check('..."2" decides the second one', decided.includes('DSC-E103:ok'), JSON.stringify(decided));
    } finally {
      customer.openApprovals = opWas;
      customer.mayDecide = mayWas;
      customer.decideDiscount = decWas;
      require('../src/core/customerCreate').isApprover = isApprWas;
    }
  }

  // Founder, 6 Oct: the Tez ERP message carries the credit days, the agent's name and number.
  console.log('\n[104] the Tez ERP message has the credit days, the agent name and the agent number');
  {
    customer.transport.outbox.length = 0;
    const teamWas104 = config.creation.accountCreatedTeam;
    config.creation.accountCreatedTeam = { 919217030408: 'Alam ji' };
    try {
      await customer.tellAccountCreatedTeam({ byName: 'Ronak', answers: { name: 'Test Tez Motors', phone: '919811001040', createdByName: 'Ronak', createdByPhone: '919217030415', collectionDays: 15, creditLimit: 100000, city: 'Delhi' } }, { username: 'test_tez_motors' }, 'Arun Sir');
      const msg = customer.transport.outbox.map((o) => o.text || '').join('\n');
      check('agent name, agent number, credit days and credit limit are in it', /Agent name: Ronak/.test(msg) && /Agent number: \+919217030415/.test(msg) && /Credit days: 15 days/.test(msg) && /Credit limit: Rs\.1,00,000/.test(msg), msg);
    } finally {
      config.creation.accountCreatedTeam = teamWas104;
    }
  }

  // 6 Oct, live: "Take off 4T eco 20w40 900ml" stopped at the catalogue's near
  // matches (a car-care kit, Veedol oils) — the web was never asked.
  console.log('\n[105] near matches that do not fit the words send the search to the web; lines carry the part name');
  {
    const ph = require('../src/core/partHunt');
    const partsIdx = require('../src/core/parts');
    const enWas = partsIdx.enabled;
    const findWas = partsIdx.find;
    const recallWas = partsIdx.recall;
    partsIdx.enabled = () => true;
    partsIdx.recall = async () => null;
    partsIdx.find = async () => ({ partNo: null, candidates: [{ part_no: 'CT00CS204', name: 'Car Care Kit' }, { part_no: '21636P6P00', name: 'VEEDOL 20W50 1L' }] });
    portal.setMockStock([{ part_no: 'TOF4T2040900', name: 'TAKEOFF 4T ECO 20W40 900ML', quantity: 12, price: 300, mrp: 380, vendor: 'Northend' }]);
    try {
      const web = async () => 'PART: TOF4T2040900 | Takeoff 4T Eco 20W40 900ml engine oil | 95% | boodmo.com';
      const h = await ph.hunt({ chatId: 'sim-919000001051', phrase: 'Take off 4T eco 20w40 900ml', webSearch: web, sleep: async () => {} });
      check('near matches whose names do not fit the words do not stop the search: the web finds the part', h.status === 'found' && h.candidates[0].partNo === 'TOF4T2040900', JSON.stringify(h));
      const h2 = await ph.hunt({ chatId: 'sim-919000001052', phrase: 'Take off 4T eco 20w40 900ml', webSearch: async () => 'NOT FOUND', sleep: async () => {} });
      // Search repair, 9 Oct: a near match has to name the product asked — a
      // car-care kit and a 20W50 oil are not "Take off 4T eco 20w40", and
      // offering them is a guess (live: "car part" got five random parts).
      check('...and with nothing from the web, near matches that are another product are NOT offered', h2.status === 'nothing' && !h2.candidates.length, JSON.stringify(h2));
      partsIdx.find = async () => ({ partNo: null, candidates: [{ part_no: 'TOF4T2040900', name: 'TAKEOFF 4T ECO 20W40 900ML' }, { part_no: 'X1', name: 'Something else' }] });
      const h3 = await ph.hunt({ chatId: 'sim-919000001053', phrase: 'Take off 4T eco 20w40 900ml', webSearch: async () => { throw new Error('web must not be asked'); }, sleep: async () => {} });
      check('near matches that fit are offered at once, without the web', h3.status === 'options' && h3.candidates.length === 1 && h3.candidates[0].partNo === 'TOF4T2040900', JSON.stringify(h3));
    } finally {
      partsIdx.enabled = enWas;
      partsIdx.find = findWas;
      partsIdx.recall = recallWas;
    }
    const line = require('../src/core/availability').describe({ partNo: '21636P6P00', item: '21636P6P00', name: 'VEEDOL TAKE OFF 4T 20W40 900ML', source: 'portal', available: 5, qty: 1, mrp: 483 }, 'sim-x');
    check('a stock line carries the part name with its number', /21636P6P00/.test(line) && /VEEDOL TAKE OFF 4T 20W40 900ML/.test(line), line);
    const staffSays = require('../src/agent/staff')._inventedFigure('21636P6P00 — Veedol', ['{"result":"options","parts":[{"partNo":"21636P6P00"}]}'], 'eco 20w40');
    check('a part number the staff assistant got from its part search is not refused as invented', !staffSays, String(staffSays));
  }

  // 6 Oct, live: "Ok wa-muwbcug3" (for WA-MUWBCUGE) was "not found"; "OK
  // DSC-3TRP" got "409 Conflicting discount rule exists — try again" twice.
  console.log('\n[106] a request id one character off is read as the open one; a clashing discount changes the rule that is there');
  {
    const opWas = customer.openApprovals;
    const mayWas = customer.mayDecide;
    customer.openApprovals = () => ['WA-MUWBCUGE', 'DSC-3TRP'];
    customer.mayDecide = () => true;
    try {
      check('"WA-MUWBCUG3" is read as WA-MUWBCUGE', customer.closestOpenId('WA-MUWBCUG3', '919773900582') === 'WA-MUWBCUGE');
      check('...but an id two characters off, or of another kind, is left as typed', customer.closestOpenId('WA-MUWBCXG3', '919773900582') === 'WA-MUWBCXG3' && customer.closestOpenId('DSC-MUWBCUGE', '919773900582') === 'DSC-MUWBCUGE');
    } finally {
      customer.openApprovals = opWas;
      customer.mayDecide = mayWas;
    }

    const ds106 = require('../src/core/discountSetup');
    const createWas = customer.createDiscountFor;
    const listWas = portal.listDiscountRules;
    const updWas = portal.updateDiscountRule;
    const updated = [];
    customer.createDiscountFor = async () => ({ ok: false, why: 'Dealer Portal POST /discount-rules/ -> HTTP 409 {"detail":"Conflicting discount rule exists for part"}' });
    portal.listDiscountRules = async () => [{ rule_id: 777, dealer_id: 5106, rule_type: 'ITEM', part_no: '990J0M55TPX010', discount_value: 15, approval_status: 'APPROVED', discount_mode: 'percent' }];
    portal.updateDiscountRule = async (id, body) => { updated.push({ id, value: body.discount_value }); return { approval_status: 'PENDING' }; };
    try {
      const req = { id: 'DSC-T106', type: 'new', dealerId: 5106, customer: 'Rajasthan Car Decor', rule: { kind: 'part', target: '990J0M55TPX010', value: 20 }, status: 'pending', at: Date.now() };
      ds106.requests.set(req.id, req);
      const sent = await customer.discountToPortal(req, 'Arun Sir');
      check('a 409 "rule exists" changes that rule to the approved % instead of failing', sent.ok === true && updated.length === 1 && updated[0].id === 777 && updated[0].value === 20, JSON.stringify({ sent, updated }));
    } finally {
      customer.createDiscountFor = createWas;
      portal.listDiscountRules = listWas;
      portal.updateDiscountRule = updWas;
    }
  }

  // Founder, 6 Oct: "skip" at the discount question after a new account ends it;
  // the question says so.
  console.log('\n[107] "skip" at the new account\'s discount question ends the discount setup');
  {
    const ds107 = require('../src/core/discountSetup');
    const AG = '919000001070';
    const t107 = (en, hi) => hi || en;
    const asked = [];
    await customer.startDiscountSetup({ chatId: 'sim-' + AG, from: AG }, { byName: 'Ronak', answers: { requestId: 'WA-T107', phone: '919811001070', name: 'Skip Motors' } }, async (x) => asked.push(x), t107);
    check('the discount question says "skip" if none is to be set', /skip/i.test(asked.join('\n')), asked.join('\n'));
    for (const said of ['skip', 'SKip all', 'baad main krte hai']) {
      ds107.save('sim-' + AG, { mode: 'new', accountRequestId: 'WA-T107', phone: '919811001070', customer: 'Skip Motors', setBy: 'Ronak', step: 'type', draft: {}, count: 0 });
      const out = [];
      await customer.answerDiscount({ chatId: 'sim-' + AG, from: AG, body: said }, said, async (x) => out.push(x), t107);
      check(`"${said}" ends it: no discount, nothing asked again`, !ds107.pending('sim-' + AG) && /koi discount rule nahi|No discount rule/i.test(out.join('\n')), out.join('\n'));
    }
  }

  // Founder, 6 Oct: a Tez Expert's "done" is shown on the dashboard, and the
  // other Tez Experts are told who made it on Tez ERP.
  console.log('\n[108] a Tez Expert\'s "done": on the dashboard, and the other Tez Experts told');
  {
    const al = require('../src/core/approvalLog');
    const ALAM = '919217030408';
    const SHUBHAMK = '919122781913';
    const teamWas = config.creation.accountCreatedTeam;
    config.creation.accountCreatedTeam = { [ALAM]: 'Alam ji', [SHUBHAMK]: 'Shubham Kumar' };
    al.record({ kind: 'account', id: 'WA-TEZ108A', event: 'requested', by: 'Ronak', customer: 'Tez One Motors', phone: '919811001081' });
    al.record({ kind: 'account', id: 'WA-TEZ108A', event: 'approved', by: 'Arun Sir', customer: 'Tez One Motors', phone: '919811001081', username: 'tez_one_motors' });
    const say = (from, body, extra = {}) => customer.transport.injectIncoming({ id: 'wamid.q108-' + Math.random().toString(36).slice(2), from, chatId: 'sim-' + from, isGroup: false, body, mediaType: 'text', ...extra });
    const out = () => customer.transport.outbox;
    const to = (n) => out().filter((o) => String(o.to).includes(n)).map((o) => o.text || '').join('\n');
    try {
      out().length = 0;
      await say(ALAM, 'done WA-TEZ108A');
      check('"done WA-…" from a Tez Expert is noted, and they are told so', /Tez ERP pe ban gaya|is on Tez ERP/.test(to(ALAM)), to(ALAM));
      check('...the other Tez Expert hears who made it', /Tez One Motors/.test(to(SHUBHAMK)) && /Alam ji/.test(to(SHUBHAMK)), to(SHUBHAMK));
      const row = require('../src/core/dashboardData').build().customers.find((c) => c.id === 'WA-TEZ108A');
      check('...and the dashboard shows it made on Tez ERP, by whom', row && row.tezCreatedBy === 'Alam ji' && row.tezStatus === 'on Tez ERP', JSON.stringify(row && { by: row.tezCreatedBy, st: row.tezStatus }));
      out().length = 0;
      await say(SHUBHAMK, 'done WA-TEZ108A');
      check('a second "done" for it says it was already made, and by whom', /pehle hi Alam ji|already marked .* by Alam ji/.test(to(SHUBHAMK)), to(SHUBHAMK));

      // 6 Oct, live: "Javed ko chor ke sare tez erp pe create kar diye hai".
      for (const [id, nm] of [['WA-TEZ108B', 'JAVED AUTOMOBILE'], ['WA-TEZ108C', 'KUMAR HARDWARE']]) {
        al.record({ kind: 'account', id, event: 'requested', by: 'Ronak', customer: nm, phone: '919811001082' });
        al.record({ kind: 'account', id, event: 'approved', by: 'Arun Sir', customer: nm, phone: '919811001082', username: nm.toLowerCase().replace(/ /g, '_') });
      }
      check('a Tez Expert is staff, never answered as a customer', customer.isOperator({ from: SHUBHAMK }) === true);
      out().length = 0;
      await say(SHUBHAMK, 'Javed ko chor ke sare tez erp pe create kar diye hai');
      const rows = require('../src/core/dashboardData').build().customers;
      const rowOf = (id) => rows.find((c) => c.id === id) || {};
      check('"Javed ko chor ke sare … create kar diye" marks all but Javed made on Tez ERP', rowOf('WA-TEZ108C').tezCreatedBy === 'Shubham Kumar' && !rowOf('WA-TEZ108B').tezCreatedBy, JSON.stringify([rowOf('WA-TEZ108B').tezCreatedBy, rowOf('WA-TEZ108C').tezCreatedBy]));
      check('...he is told what was noted and what is still to do, and the other Tez Expert hears it', /KUMAR HARDWARE/.test(to(SHUBHAMK)) && /baaki: JAVED AUTOMOBILE|Still to do: JAVED AUTOMOBILE/.test(to(SHUBHAMK)) && /KUMAR HARDWARE/.test(to(ALAM)), to(SHUBHAMK) + ' || ' + to(ALAM));
      check('...and nothing went to a person as a question', !out().some((o) => /Question \*#/.test(o.text || '')), JSON.stringify(out().map((o) => (o.text || '').slice(0, 50))));
    } finally {
      config.creation.accountCreatedTeam = teamWas;
    }
  }

  // Founder, 6 Oct: "prateek sir only get technical question through bot ...
  // bot response customer with itself".
  console.log('\n[109] only technical questions reach the specialist; the bot answers the rest itself');
  {
    const esc109 = require('../src/core/escalation');
    const createWas = esc109.create;
    const asked = [];
    esc109.create = async (bot, e) => { asked.push(e.item); return { id: 'E109' }; };
    try {
      for (const said of ['Q', 'Nhi', 'Mera naam kya h', 'Mujhe kuch nhi chahiye mujhe mera account dlt kar do']) {
        const out = [];
        await customer.agentUnavailable({ chatId: 'sim-919811001091', from: '919811001091', body: said }, said, async (x) => out.push(x), (en, hi) => hi || en, null);
        check(`"${said}" (not technical) is answered by the bot, not sent to the specialist`, !asked.includes(said) && out.length === 1 && !/kisi se check/.test(out[0]), out.join(' | '));
      }
      for (const said of ['68p ka radiator', 'brake pad swift', '13780M68P01', 'eco 20w40 900ml']) {
        const out = [];
        await customer.agentUnavailable({ chatId: 'sim-919811001092', from: '919811001092', body: said }, said, async (x) => out.push(x), (en, hi) => hi || en, null);
        check(`"${said}" (a parts question) still goes to the specialist`, asked.includes(said), JSON.stringify(asked));
      }
      const tool = require('../src/agent/tools/escalation').askAPerson || Object.values(require('../src/agent/tools/escalation')).find((x) => x && x.name === 'ask_a_person');
      const res = JSON.parse(await tool.invoke({ item: 'please delete my account from the portal', reason: 'business_question' }, { configurable: { chatId: 'sim-919811001093', phone: '919811001093', bot: customer } }));
      check('the AI\'s "ask a person" for a non-parts question sends nothing to the specialist', res.asked === false && res.refused === 'not_technical' && !asked.some((x) => /delete my account/.test(x)), JSON.stringify(res));

      // 6 Oct, live: "Rakesh motor order payment pe ruka hai" went to Prateek Sir.
      const ANURAG = '919971194578';
      const accWas = config.payments.accountants;
      config.payments.accountants = { [ANURAG]: 'Anurag' };
      try {
        customer.transport.outbox.length = 0;
        const res2 = JSON.parse(await tool.invoke({ item: 'Rakesh motor order payment pe ruka hai', reason: 'business_question', whatYouTried: 'Checked account balance' }, { configurable: { chatId: 'sim-916204992523', phone: '916204992523', bot: customer } }));
        const toAnurag = customer.transport.outbox.filter((o) => String(o.to).includes(ANURAG)).map((o) => o.text || '').join('\n');
        check('an accounts question goes to Anurag (with who asked and what), not to the specialist', res2.asked === true && /Anurag/.test(res2.sentTo) && /Rakesh motor order payment pe ruka hai/.test(toAnurag) && /916204992523/.test(toAnurag) && !asked.some((x) => /Rakesh/.test(x)), JSON.stringify(res2) + ' || ' + toAnurag);
        customer.transport.outbox.length = 0;
        const out2 = [];
        await customer.agentUnavailable({ chatId: 'sim-916204992524', from: '916204992524', body: 'mera ledger bhejo' }, 'mera ledger bhejo', async (x) => out2.push(x), (en, hi) => hi || en, null);
        check('...and with the AI down too', customer.transport.outbox.some((o) => String(o.to).includes(ANURAG) && /mera ledger bhejo/.test(o.text || '')) && /accounts team/.test(out2.join(' ')), out2.join(' '));
      } finally {
        config.payments.accountants = accWas;
      }
    } finally {
      esc109.create = createWas;
    }
  }

  // Founder, 7 Oct: keep only the shop photo, cheque photo, payment screenshot
  // and credit-note voice note — not ledgers, invoices, order lists, order voice notes.
  console.log('\n[110] only the kinds worth keeping are stored on disk');
  {
    const cl = require('../src/core/chatLog');
    const fs110 = require('fs');
    const count = () => { try { return fs110.readdirSync(cl._mediaDir()).length; } catch (_) { return 0; } };
    const before = count();
    const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
    const order = { id: 'wamid.k110a', from: '919811001100', chatId: 'sim-919811001100', mediaBase64: JPG, mediaMime: 'image/jpeg', mediaType: 'image', body: 'order list' };
    cl.incoming('customer', order);
    cl.outgoing('customer', '919811001100', '[file] ledger.pdf', 'file', 'wamid.k110b', { buffer: Buffer.from('%PDF-1.4'), mime: 'application/pdf' });
    check('an order-list photo coming in and a ledger PDF going out are not stored', count() === before, String(count() - before));
    const shop = { id: 'wamid.k110c', from: '919811001100', chatId: 'sim-919811001100', mediaBase64: JPG, mediaMime: 'image/jpeg', mediaType: 'image', body: '' };
    cl.incoming('customer', shop);
    cl.keepMedia(shop, 'shop photo');
    cl.keepMedia(shop, 'shop photo');
    check('a shop photo is stored, once', count() === before + 1, String(count() - before));
    const msgs = cl.messages('919811001100');
    const row = msgs.find((e) => e.id === 'wamid.k110c');
    check('...and shown on the message it came with, labelled', row && row.media && row.keptFor === 'shop photo' && !msgs.some((e) => e.keptFor && e.ref === 'wamid.k110c' && e !== row), JSON.stringify(row));
  }

  // Founder, 7 Oct: "bot must store on order punch bot order id and dealer
  // portal order id both are mapped. and give dealer portal order id when
  // customer/agent ask for".
  console.log('\n[94] the bot\'s order number and the portal\'s, kept together, and the portal\'s given when asked');
  {
    const om = require('../src/core/orderMap');
    const kbdb = require('../src/core/kb/db');
    const AG = '919000000941';
    const CUST = '919000000942';
    config.salesTeamNumbers.push(AG);
    const teamWas = { ...config.creation.team };
    config.creation.team[AG] = 'Map Agent';
    const dbUrlWas = config.kb.databaseUrl;
    const rows = [];
    try {
      // ---- the punch writes the pair, to the database too ----
      config.kb.databaseUrl = 'postgres://stand-in/test';
      kbdb._setPoolForTests({
        async query(text, params) {
          if (/^\s*INSERT INTO bot_order_map/i.test(text)) rows.push(params);
          return { rows: [] };
        },
        on() {},
      });
      portal.setMockStock([{ part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'Northend' }]);
      const order = {
        id: 'ORD-T941', chatId: 'sim-' + CUST, status: 'draft', createdAt: new Date().toISOString(),
        portalCustomer: { buyerId: 1, branchId: 23, name: 'Mock Customer', canConfirm: true, canAnalyze: true },
        lines: [{ item: 'BP-1001', partNo: 'BP-1001', qty: 1, available: 40, source: 'portal', price: 450, vendors: [{ name: 'Northend', dealerId: 23, qty: 40, price: 450, mrp: 600 }] }],
      };
      store.orders().push(order);
      const res = await require('../src/core/orders').confirm(order);
      await new Promise((r) => setTimeout(r, 20));
      check('a punched order keeps both numbers: ORD-T941 and the portal\'s', Boolean(res.soNumber) && order.soNumber === res.soNumber, JSON.stringify(res).slice(0, 200));
      check('...and the pair is written to the database table bot_order_map', rows.some((p) => p[0] === 'ORD-T941' && p[1] === String(res.soNumber)), JSON.stringify(rows));
      kbdb._setPoolForTests(null);
      config.kb.databaseUrl = '';
      const portalId = String(order.soNumber);

      const byBot = await om.portalIdFor('ORD-T941');
      check('"ORD-T941" means its portal order, never portal order 941', byBot.portalOrderId === portalId && byBot.botOrderId === 'ORD-T941', JSON.stringify(byBot));
      const byPortal = await om.portalIdFor(portalId);
      check('...and the portal number finds the bot\'s', byPortal.botOrderId === 'ORD-T941', JSON.stringify(byPortal));

      // ---- an agent asks ----
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ id: 'wamid.m94-' + Math.random(), from: AG, chatId: 'sim-' + AG, isGroup: false, body: 'ORD-T941', mediaType: 'text' });
      const toAg = customer.transport.outbox.filter((o) => String(o.to).includes(AG)).map((o) => o.text || '').join('\n');
      check('an agent asking "ORD-T941" gets the portal order number and the order', new RegExp('ORD-T941 = portal order \\*' + portalId + '\\*').test(toAg), toAg.slice(0, 300));
      store.orders().push({ id: 'ORD-T942', chatId: 'sim-' + CUST, status: 'awaitingPayment', lines: [], createdAt: new Date().toISOString() });
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ id: 'wamid.m94-' + Math.random(), from: AG, chatId: 'sim-' + AG, isGroup: false, body: 'ORD-T942 ka status', mediaType: 'text' });
      const toAg2 = customer.transport.outbox.filter((o) => String(o.to).includes(AG)).map((o) => o.text || '').join('\n');
      check('...one not punched yet is said to have no portal number yet', /punch nahi hua|not on the dealer portal yet/.test(toAg2) && /payment ke liye ruka hai|held for payment/.test(toAg2), toAg2);

      // ---- the customer asks (the agent's tool) ----
      const ful = require('../src/agent/tools/fulfilment');
      const facts = JSON.parse(await ful.orderStatus.invoke({ orderId: 'ORD-T941' }, { configurable: { chatId: 'sim-' + CUST, phone: CUST, bot: customer } }));
      check('the customer\'s order status for "ORD-T941" is the portal order\'s, with both numbers', facts.portalOrderId === portalId && facts.botOrderId === 'ORD-T941' && String(facts.orderId) === portalId, JSON.stringify(facts).slice(0, 300));
      const notYet = JSON.parse(await ful.orderStatus.invoke({ orderId: 'ORD-T942' }, { configurable: { chatId: 'sim-' + CUST, phone: CUST, bot: customer } }));
      check('...and an order not on the portal yet says so, with no number made up', notYet.punched === false && !notYet.portalOrderId, JSON.stringify(notYet));
    } finally {
      kbdb._setPoolForTests(null);
      config.kb.databaseUrl = dbUrlWas;
      config.creation.team = teamWas;
      config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(AG), 1);
    }
  }

  // Founder, 7 Oct: "when you send for approval first send order detail with
  // customer/agent with (part no. part name, quantity everything) and when
  // customer/agent(of customer) reply ok then punch order and send him with
  // dealer portal order id".
  console.log('\n[95] an order that would go for approval goes to the customer/agent in full; their OK punches it');
  {
    const CUST = '919000000951';
    const make = (id) => {
      const o = {
        id, chatId: 'sim-' + CUST, status: 'draft', createdAt: new Date().toISOString(),
        portalCustomer: { buyerId: 1, branchId: 23, name: 'Confirm Motors', canConfirm: true, canAnalyze: true },
        lines: [{ item: 'BP-1001', partNo: 'BP-1001', name: 'Brake Pad', qty: 2, available: 40, source: 'portal', price: 450, rate: 450, vendors: [{ name: 'Northend', dealerId: 23, qty: 40, price: 450, mrp: 600 }] }],
      };
      store.orders().push(o);
      return o;
    };
    portal.setMockStock([{ part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'Northend' }]);
    const say = (body) => customer.transport.injectIncoming({ id: 'wamid.c95-' + Math.random(), from: CUST, chatId: 'sim-' + CUST, isGroup: false, body, mediaType: 'text' });
    const to = (n) => customer.transport.outbox.filter((o) => String(o.to).includes(n)).map((o) => o.text || '').join('\n');
    const o1 = make('ORD-T951');
    customer.transport.outbox.length = 0;
    const sent = await customer.requestOrderApproval(o1);
    const msg = to(CUST);
    check('the full order goes to the customer: part no., name, quantity, rate, line total, total', sent >= 1 && /BP-1001 — Brake Pad × 2 @ ₹450 = ₹900/.test(msg) && /Total: ₹900/.test(msg) && /OK/.test(msg), msg);
    check('...and not to the Sales Heads', !customer.transport.outbox.some((o) => /919999492550|919773900582/.test(String(o.to)) && /ORD-T951/.test(o.text || '')));
    check('...the order waits on their confirmation', o1.status === 'approval' && o1.approvalKind === 'self');
    customer.transport.outbox.length = 0;
    await say('ok');
    check('their OK punches it, and they get the dealer portal order number', o1.status === 'confirmed' && Boolean(o1.soNumber) && new RegExp(String(o1.soNumber)).test(to(CUST)), JSON.stringify({ s: o1.status, so: o1.soNumber }) + ' || ' + to(CUST));
    const o2 = make('ORD-T952');
    await customer.requestOrderApproval(o2);
    customer.transport.outbox.length = 0;
    await say('nahi');
    check('their NO cancels it, and nothing is punched', o2.status === 'cancelled' && !o2.soNumber && /cancel/i.test(to(CUST)), to(CUST));
  }

  // Founder, 7 Oct: "agent or customer dont remember ORD-1083 code so if he
  // want the detail bot must told them about the order with full information".
  console.log('\n[96] a customer\'s orders, in full, without the order number');
  {
    const lookup96 = require('../src/core/customerLookup');
    const CUST = '919000000961';
    const held = {
      id: 'ORD-T961', chatId: 'sim-' + CUST, status: 'awaitingPayment', createdAt: new Date().toISOString(), requestedBy: 'Ronak',
      portalCustomer: { buyerId: 1, name: 'Mock Customer' },
      lines: [
        { item: '13780M75T00', partNo: '13780M75T00', qty: 5, available: 5, rate: 272.8, source: 'portal', _raw: { part_name: 'Air Filter| | Maruti Swift 4th Gen' } },
        { item: '13780M81R10', partNo: '13780M81R10', qty: 5, available: 0, rate: 263.12, source: 'portal' },
      ],
    };
    store.orders().push(held);
    const desk = await lookup96.ordersFor({ id: 1, name: 'Mock Customer' }, (en, hi) => hi || en);
    check('the agent asking a customer\'s orders sees one not on the portal yet, in full: number, what it waits on, who, every part', /ORD-T961/.test(desk) && /payment ke liye ruka hai/.test(desk) && /Ronak/.test(desk) && /13780M75T00 — Air Filter, Maruti Swift 4th Gen × 5 @ ₹273 \(stock mein\)/.test(desk) && /13780M81R10 × 5 @ ₹263 \(on order\)/.test(desk), desk);
    check('...and the portal\'s orders with their parts', /\(portal\)/.test(desk) && /– /.test(desk), desk);
    const ful = require('../src/agent/tools/fulfilment');
    const facts = JSON.parse(await ful.orderStatus.invoke({}, { configurable: { chatId: 'sim-' + CUST, phone: CUST, bot: customer } }));
    const mineOpen = (facts.notOnPortalYet || []).find((o) => o.botOrderId === 'ORD-T961');
    check('the customer asking "mera order" gets it too, with every line, without giving the number', mineOpen && mineOpen.lines.length === 2 && mineOpen.lines[0].name === 'Air Filter, Maruti Swift 4th Gen' && /payment/.test(mineOpen.waitingOn), JSON.stringify(facts).slice(0, 500));
    held.status = 'cancelled';
    store.save();
  }

  // 7 Oct, live: Arun Sir's OK on Ronak's no-GST request (WA-MUWPYC61) sent
  // the form's next question to the CUSTOMER's number; Ronak heard nothing.
  console.log('\n[97] a no-GST request approved: the next question goes to the agent who opened the form');
  {
    const cc = require('../src/core/customerCreate');
    const AG = '919000000971';
    const CUSTN = '919000000972';
    cc.park({ chatId: 'sim-' + AG, byName: 'Waiver Agent', answers: { requestId: 'WA-GSTW97', kind: 'gst-review', phone: CUSTN, name: 'Waiver Motors', createdByName: 'Waiver Agent', createdByPhone: AG } });
    customer.transport.outbox.length = 0;
    let said = '';
    await customer.decideNewCustomer({ from: '919773900582', chatId: 'sim-919773900582' }, { yes: true, requestId: 'WA-GSTW97' }, async (x) => { said = x; return true; }, (en, hi) => hi || en);
    const toAgent = customer.transport.outbox.filter((o) => String(o.to).includes(AG)).map((o) => o.text || '').join('\n');
    const toCust = customer.transport.outbox.filter((o) => String(o.to).includes(CUSTN)).map((o) => o.text || '').join('\n');
    check('the agent is told the OK came and gets the next question of the form', /bina GST ke kholne ka OK|said OK to opening/.test(toAgent) && /Waiver Motors/.test(toAgent) && Boolean(cc.pending('sim-' + AG)), toAgent);
    check('...and the customer is sent nothing', !toCust, toCust);
    check('...the approver is told who has the next question', /Waiver Agent/.test(said), said);
    cc.cancel('sim-' + AG);
  }

  // QA, 7 Oct — the founder: "why bot not respond if arun sir approve
  // anything . test as a QA engineer all the process". Arun Sir's own ways of
  // answering, as live WhatsApp sends them (mediaType "text", never the
  // simulator's "chat"), each must be answered and must decide what he meant.
  console.log('\n[98] QA: every way the account approver answers is answered, and decides the request he meant');
  {
    const cc = require('../src/core/customerCreate');
    const ARUN = '919773900582';
    const AG = '919000000981';
    const apprWas = config.creation.accountApprovers;
    config.creation.accountApprovers = { [ARUN]: 'Arun Sir' };
    const teamWas = { ...config.creation.team };
    config.creation.team[AG] = 'QA Agent';
    config.salesTeamNumbers.push(AG);
    require('../src/core/escalation').noteInbound(ARUN);
    require('../src/core/escalation').noteInbound(AG);
    // Requests left waiting by earlier sections are set aside, so "Next" and
    // the numbered list hold only this section's own.
    const stashed = cc.parkedIds().map((id) => cc.parked(id)).filter(Boolean);
    for (const r of stashed) cc.unpark(r.answers.requestId);
    const say = (body) => customer.transport.injectIncoming({ id: 'wamid.qa98-' + Math.random(), from: ARUN, chatId: ARUN + '@cloud', isGroup: false, body, mediaType: 'text' });
    const toArun = () => customer.transport.outbox.filter((o) => String(o.to).includes(ARUN)).map((o) => o.text || '').join('\n');
    const toAg = () => customer.transport.outbox.filter((o) => String(o.to).includes(AG)).map((o) => o.text || '').join('\n');
    const form = (n, extra = {}) => ({ chatId: 'sim-' + AG, byName: 'QA Agent', answers: { requestId: 'WA-QA98' + n, name: 'QA Motors ' + n, phone: '91900000099' + n, gstNo: '07AAAAA000' + n + 'A1Z5', businessType: 'retailer', contactPerson: 'QA', email: 'qa' + n + '@example.com', address: 'Shop ' + n, city: 'Delhi', state: 'Delhi', pin: '110001', createdByName: 'QA Agent', createdByPhone: AG, ...extra } });
    const sendFor = async (n) => customer.finishNewCustomer({ chatId: 'sim-' + AG, from: AG }, form(n), async () => true, (en, hi) => hi || en);
    try {
      // ---- a bare "Ok" under the request just sent ----
      await sendFor(1);
      await sendFor(2);
      customer.transport.outbox.length = 0;
      await say('Ok');
      check('QA: a bare "Ok" decides the request just sent to him, and he gets an answer', !cc.parked('WA-QA982') && toArun().length > 0, toArun().slice(0, 300));
      check('...the agent hears the account is open', /khul gaya|is open|account ban gaya|approve/i.test(toAg()), toAg().slice(0, 300));
      // ---- "1" under the "Next" that follows ----
      check('...and the next one waiting is put in front of him', /Agla|Next/.test(toArun()) && /WA-QA981/.test(toArun()), toArun().slice(-300));
      customer.transport.outbox.length = 0;
      await say('1');
      check('QA: "1" under that "Next" decides it — not a question about a customer', !cc.parked('WA-QA981') && !/mobile number ya poora naam|Kis customer/i.test(toArun()), toArun().slice(0, 300));
      // ---- "ok" then "Ok  1", each under the one just put in front of him ----
      cc.park(form(3));
      cc.park(form(4));
      customer.transport.outbox.length = 0;
      await say('ok');
      const shown = toArun();
      const nextId = (shown.match(/(?:Agla|Next)[^\n]*\n[\s\S]*?((?:WA|DSC|ORD)-[A-Z0-9]+)/) || [])[1];
      check('QA: "ok" decides one and puts the next in front of him', shown.length > 0 && Boolean(nextId), shown.slice(0, 300));
      customer.transport.outbox.length = 0;
      await say('Ok  1');
      const gone = nextId && (/^WA-/.test(nextId) ? !cc.parked(nextId) : !customer.openApprovals().includes(nextId));
      check('QA: "Ok  1" under it decides that one — never "pick the customer first"', gone && toArun().length > 0 && !/pick the customer first|customer chuniye/i.test(toArun()), nextId + ' || ' + toArun().slice(0, 300));
      // ---- lower-case id ----
      const left = cc.parked('WA-QA983') ? 'wa-qa983' : cc.parked('WA-QA984') ? 'wa-qa984' : (cc.park(form(4)), 'wa-qa984');
      customer.transport.outbox.length = 0;
      await say('ok ' + left);
      check('QA: "ok wa-…" in lower case is decided and answered', !cc.parked(left.toUpperCase()) && toArun().length > 0, toArun().slice(0, 300));
      // ---- NO with a reason ----
      cc.park(form(5));
      customer.transport.outbox.length = 0;
      await say('NO WA-QA985 GST galat hai');
      check('QA: "NO WA-… <reason>" rejects it, answers him, and tells the agent', !cc.parked('WA-QA985') && toArun().length > 0 && /WA-QA985|QA Motors 5/.test(toAg()) && /GST galat hai/.test(toAg()), toArun().slice(0, 200) + ' || ' + toAg().slice(0, 200));
      // ---- a no-GST request ----
      cc.park({ chatId: 'sim-' + AG, byName: 'QA Agent', answers: { requestId: 'WA-QA986', kind: 'gst-review', phone: '919000000996', name: 'QA Motors 6', createdByName: 'QA Agent', createdByPhone: AG } });
      customer.transport.outbox.length = 0;
      await say('OK WA-QA986');
      check('QA: a no-GST OK — he is answered, and the AGENT gets the next question', toArun().length > 0 && /bina GST ke kholne ka OK|said OK to opening/.test(toAg()), toArun().slice(0, 200) + ' || ' + toAg().slice(0, 200));
      cc.cancel('sim-' + AG);
      // ---- nothing waiting ----
      customer.transport.outbox.length = 0;
      await say('Ok');
      check('QA: "Ok" with nothing waiting is still answered', toArun().length > 0, toArun());
    } finally {
      for (const id of cc.parkedIds()) if (/^WA-QA98/.test(id)) cc.unpark(id);
      for (const r of stashed) cc.park(r);
      config.creation.accountApprovers = apprWas;
      config.creation.team = teamWas;
      config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(AG), 1);
    }
  }

  // 7 Oct, founder: no GST — ask the basics (firm name, address) first, send
  // them to Arun Sir with the agent and the customer's number, and his OK
  // swiped onto that message decides that request.
  console.log('\n[99] no GST: firm name and address first, then to Arun Sir; his swiped "ok" decides that one');
  process.env.NO_GST_EARLY_APPROVAL = 'true'; // this section tests the OLD no-GST flow (an early approval)
  {
    const cc = require('../src/core/customerCreate');
    const ARUN = '919773900582';
    const AG = '919000000991';
    const CH = 'sim-' + AG;
    const tt = (en, hi) => hi || en;
    const apprWas = config.creation.accountApprovers;
    config.creation.accountApprovers = { [ARUN]: 'Arun Sir' };
    const teamWas = { ...config.creation.team };
    config.creation.team[AG] = 'Nogst Agent';
    require('../src/core/escalation').noteInbound(ARUN);
    require('../src/core/escalation').noteInbound(AG);
    const toArun = () => customer.transport.outbox.filter((o) => String(o.to).includes(ARUN));
    const toAg = () => customer.transport.outbox.filter((o) => String(o.to).includes(AG)).map((o) => o.text || '').join('\n');
    const ans = (s) => cc.answer(CH, { from: AG, chatId: CH, body: s, mediaType: 'text' }, s, tt);
    try {
      cc.cancel(CH);
      cc.start(CH, AG, tt, { forSomeoneElse: true });
      await ans('9000000992');
      const s1 = await ans('gst nahi hai');
      check('no GST: the firm name is asked first — nothing sent for approval yet', /Firm ya shop ka naam/.test(s1.reply) && !s1.review && /Arun Sir/.test(s1.reply), s1.reply);
      const s2 = await ans('Nogst Auto Parts');
      check('...then the full address', /pura address/i.test(s2.reply) && !s2.review, s2.reply);
      const short = await ans('Delhi');
      check('...a one-word address is asked again', /Pura address/.test(short.reply) && !short.review, short.reply);
      const s3 = await ans('Shop 12, Karol Bagh, New Delhi');
      check('...then it goes for approval', s3.review === true && Boolean(s3.form.answers.requestId), JSON.stringify(s3.reply));
      const rid = s3.form.answers.requestId;
      customer.transport.outbox.length = 0;
      await customer.reviewNewCustomer({ from: AG, chatId: CH }, s3, async () => true, tt);
      const sent = toArun().find((o) => (o.text || '').includes(rid));
      const body = (sent && sent.text) || '';
      check('Arun Sir reads firm, address, agent and customer number', /Firm: Nogst Auto Parts/.test(body) && /Address: Shop 12, Karol Bagh/.test(body) && /Agent: Nogst Agent/.test(body) && /Customer number: \+919000000992/.test(body) && /swipe/i.test(body), body);
      // another request sent after it, so "the last one sent" is not this one
      cc.park({ chatId: 'sim-919000000993', byName: 'Other', answers: { requestId: 'WA-NOGST2', kind: 'gst-review', phone: '919000000994', name: 'Other Motors', gstProblem: 'no-gst' } });
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ id: 'wamid.n99-ok', from: ARUN, chatId: ARUN + '@cloud', isGroup: false, body: 'ok', mediaType: 'text', contextId: sent && sent.id });
      check('his "ok" swiped onto that message decides THAT request', !cc.parked(rid) && Boolean(cc.parked('WA-NOGST2')), cc.parkedIds().join(','));
      check('...the agent gets the next question — not the firm name or address again', /Nogst Auto Parts/.test(toAg()) && /Business type/i.test(toAg()) && !/Firm ya shop ka naam|pura address/i.test(toAg()), toAg());
      check('...and the form carries the name and address', cc.pending(CH) && cc.pending(CH).answers.name === 'Nogst Auto Parts' && /Karol Bagh/.test(cc.pending(CH).answers.address), JSON.stringify(cc.pending(CH) && cc.pending(CH).answers));
    } finally {
      cc.unpark('WA-NOGST2');
      cc.cancel(CH);
      config.creation.accountApprovers = apprWas;
      config.creation.team = teamWas;
    }
  }

  // 7 Oct, founder: "if customer/agent give exact part no. then dont ask for
  // car name model or registration number" — and Anik Sir (an admin) got a
  // back-in-stock alert for parts he had checked.
  delete process.env.NO_GST_EARLY_APPROVAL; // back to the default after the old no-GST flow above
  console.log('\n[104] a part number never brings "which car?"; admins get no back-in-stock alerts');
  {
    const { findPart } = require('../src/agent/tools/parts');
    const hunt104 = require('../src/core/partHunt');
    const huntWas = hunt104.hunt;
    hunt104.hunt = async () => ({ status: 'nothing', rounds: [], candidates: [], webCandidates: [] });
    try {
      for (const d of ['CTWBSI26P-16 Inch - 10 Set', '16510M65L10', '26310-2F011 oil filter housing']) {
        const out = JSON.parse(await findPart.invoke({ description: d }, { configurable: { chatId: 'sim-919000001041' } }));
        check(`"${d}" is searched, not met with "which car?"`, out.result !== 'need_vehicle', JSON.stringify(out).slice(0, 160));
      }
      const words = JSON.parse(await findPart.invoke({ description: 'brake pad' }, { configurable: { chatId: 'sim-919000001042' } }));
      check('...a part in words with no car still asks which car', words.result === 'need_vehicle', JSON.stringify(words).slice(0, 160));
    } finally {
      hunt104.hunt = huntWas;
    }

    const rw = require('../src/core/restockWatch');
    const inq = require('../src/core/inquiries');
    const ADMIN = '919000001043';
    const adminsWas = config.adminNumbers;
    config.adminNumbers = [...(config.adminNumbers || []), ADMIN];
    try {
      inq.record({ item: 'ADMINPART1', partNo: 'ADMINPART1', qty: 2, customer: ADMIN, chatId: 'sim-' + ADMIN, outcome: 'na', available: 0 });
      const sent = [];
      await rw.run({ transport: { sendToChat: async (to, text) => { sent.push({ to, text }); return 'wamid.r104'; } } }, { resolve: async (lines) => lines.map(() => ({ source: 'portal', available: 9 })) });
      check('an admin is not sent "the parts you asked about have come in"', !sent.some((x) => String(x.to).includes(ADMIN)), JSON.stringify(sent).slice(0, 200));
    } finally {
      config.adminNumbers = adminsWas;
    }
  }

  // 7 Oct, founder: "Make the WhatsApp bot capable of understanding and
  // remembering useful behavioral patterns about individual customers … Only
  // store behavior that can be supported by actual conversation/order events."
  console.log('\n[105] customer behaviour: objective events, a profile counted from them, no labels');
  {
    const behavior = require('../src/core/behavior');
    const B = behavior.profile;
    behavior._reset();
    const CUST = '919000001051';
    const STAFF = '919000001052';
    const teamWas = { ...config.creation.team };
    config.creation.team[STAFF] = 'Behaviour Agent';
    try {
      // ---- what is recorded, and for whom
      const ev = (text, extra = {}) => behavior.message({ id: 'wamid.b105-' + Math.random(), from: CUST, chatId: CUST + '@cloud', body: text, mediaType: 'text', ...extra });
      const r1 = ev('43401M68P01 2 rate kya hai');
      check('a customer message is recorded: kind, language, part number, price asked', r1 && r1.data.kind === 'text' && r1.data.hasPartNo === true && r1.data.asks.price === true && r1.data.lang, JSON.stringify(r1));
      const voice = behavior.message({ id: 'wamid.b105-v', from: CUST, chatId: CUST + '@cloud', body: '', mediaType: 'ptt' });
      check('...a voice note is recorded as voice', voice && voice.data.kind === 'voice');
      check('...the same message id is counted once', behavior.message({ id: 'wamid.b105-v', from: CUST, chatId: CUST + '@cloud', body: '', mediaType: 'ptt' }) === null);
      check('a staff number is never the subject of a message event', behavior.message({ id: 'wamid.b105-s', from: STAFF, chatId: STAFF + '@cloud', body: 'Kumar Moters ka ledger', mediaType: 'text' }) === null);
      const agentOrder = behavior.record('order_placed', { phone: STAFF, accountId: 8051, orderId: 'ORD-B1', via: 'agent', lines: [{ partNo: 'P1', qty: 2 }], value: 500 });
      check("an agent's order is recorded against the customer's account, not the agent", agentOrder && agentOrder.phone === null && agentOrder.accountId === 8051);
      check('an unknown event type is refused', behavior.record('personality', { phone: CUST, label: 'x' }) === null);

      // ---- through the bot itself
      const inq = require('../src/core/inquiries');
      inq.record({ item: 'B105PART', partNo: 'B105PART', qty: 3, customer: CUST, chatId: CUST + '@cloud', outcome: 'available', available: 9 });
      await customer.transport.injectIncoming({ id: 'wamid.b105-live', from: CUST, chatId: CUST + '@cloud', isGroup: false, body: 'stock hai kya 16510M65L10', mediaType: 'text' });
      await behavior.flush();
      const listed = await behavior.list({ phone: CUST });
      check('a part enquiry from the bot is an event', listed.some((e) => e.type === 'part_enquiry' && e.data.partNo === 'B105PART' && e.data.qty === 3));
      check('a live WhatsApp message through the bot is an event, with stock asked', listed.some((e) => e.type === 'message' && e.data.asks && e.data.asks.stock));
      check('with no database the events are kept in the file, not lost', require('fs').existsSync(behavior._fallbackFile()));

      // ---- alternatives: taken, or a person asked for instead
      behavior.optionsOffered('chat-b105', CUST, ['OPTA1', 'OPTB2']);
      const took = behavior.tookPart('chat-b105', CUST, 'optb2');
      check('taking one of the offered options is an accepted alternative', took && took.type === 'alternative_accepted' && took.data.partNo === 'OPTB2');
      behavior.optionsOffered('chat-b105', CUST, ['OPTC1', 'OPTD2']);
      const no = behavior.turnedDown('chat-b105', CUST, 'asked for a person');
      check('asking for a person after options is a turned-down alternative', no && no.type === 'alternative_rejected');
      check('...and without options shown first, a hand-off is not a rejection', behavior.turnedDown('chat-b105', CUST, 'asked for a person') === null);

      // ---- the profile: counted, with thresholds
      const at = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString();
      const E = [];
      const msg = (d, data) => E.push({ type: 'message', at: at(d), data: { kind: 'text', lang: 'hi', chars: 14, hasPartNo: true, asks: {}, ...data } });
      for (let i = 0; i < 8; i++) msg(i, { asks: i < 4 ? { price: true } : {} });
      msg(9, { asks: { discount: true } });
      msg(10, { asks: { discount: true } });
      msg(11, { kind: 'photo', chars: 0, hasPartNo: false });
      for (const [d, so] of [[2, 'SO1'], [9, 'SO2'], [16, 'SO3'], [23, 'SO4']])
        E.push({ type: 'order_placed', at: at(d), data: { orderId: 'ORD-' + so, so, via: 'self', lines: [{ partNo: '16510M65L10', qty: 5, disc: 12 }, { partNo: 'X' + d, qty: 2 }], value: 4000 } });
      E.push({ type: 'alternative_accepted', at: at(3), data: { partNo: 'OPTB2' } });
      E.push({ type: 'alternative_rejected', at: at(4), data: {} });
      E.push({ type: 'vehicle', at: at(5), data: { maker: 'Maruti', model: 'Swift' } });
      E.push({ type: 'vehicle', at: at(6), data: { maker: 'Maruti', model: 'Swift' } });
      E.sort((a, b) => b.at.localeCompare(a.at));
      const p = B.build(E, { brands: new Map([['16510M65L10', 'Maruti Genuine']]) });
      const keys = p.traits.map((t) => t.key);
      const text = p.traits.map((t) => t.text).join(' | ');
      for (const k of ['language', 'orderingMethod', 'shortMessages', 'givesPartNumbers', 'priceFirst', 'discountAsks', 'topBought', 'repeatPurchases', 'brands', 'typicalQty', 'typicalOrderValue', 'orderFrequency', 'lastOrder', 'alternatives', 'vehicles', 'discountOnOrders'])
        check(`profile trait "${k}" is counted from the events`, keys.includes(k), text);
      check('every trait says how many events it rests on', p.traits.every((t) => Number.isFinite(t.evidence) && t.evidence > 0));
      check('repeat purchases name the part bought in several orders', /16510M65L10 \(4 orders\)/.test(text), text);
      check('order frequency is the real gap between orders (7 days)', /every 7 days/.test(text), text);
      check('no label is ever a judgement of the customer', !B.FORBIDDEN.test(text) && !/cheap|difficult|rude|lazy|bad customer/i.test(text), text);
      const few = B.build(E.filter((e) => e.type === 'message').slice(0, 2));
      check('two messages are too few to say anything about language or style', !few.traits.some((t) => ['language', 'shortMessages', 'priceFirst'].includes(t.key)), JSON.stringify(few.traits));
      const note = B.note(p);
      check("the agent's note says it is background and never to be told to the customer", /OBSERVED HABITS/.test(note) && /never mention it/.test(note) && /keep the reply short/.test(note) && /put the price first/.test(note), note);
      check('no events, no note', B.note(B.build([])) === '');

      // ---- warmed, then read in the prompt
      const warmed = await B.warm({ phone: CUST });
      check('the profile is built for a customer from their recorded events', warmed && warmed.events >= 4 && B.cached({ phone: CUST }) === warmed, JSON.stringify(warmed && warmed.counts));

      // ---- with a database: one INSERT per event, read back by phone or account
      const kbdb = require('../src/core/kb/db');
      const urlWas = config.kb.databaseUrl;
      const sqls = [];
      config.kb.databaseUrl = 'postgres://stand-in/test';
      kbdb._setPoolForTests({ async query(sql, params) { sqls.push({ sql, params }); return /SELECT/.test(sql) ? { rows: [] } : { rows: [], rowCount: 1 }; }, on() {} });
      behavior._reset();
      try {
        behavior.record('escalation', { phone: CUST, chatId: CUST + '@cloud', reason: 'not_in_catalogue' });
        await behavior.flush();
        check('with the database up, the event is one INSERT into bot_customer_events', sqls.some((q) => /CREATE TABLE IF NOT EXISTS bot_customer_events/.test(q.sql)) && sqls.some((q) => /INSERT INTO bot_customer_events/.test(q.sql) && q.params[0] === CUST && q.params[2] === 'escalation'), JSON.stringify(sqls.map((q) => q.sql.slice(0, 50))));
        await behavior.list({ phone: CUST, accountId: 8051 });
        check('...and read back by phone or portal account', sqls.some((q) => /SELECT phone, account_id, type/.test(q.sql) && q.params[0] === CUST && q.params[1] === 8051));
      } finally {
        kbdb._setPoolForTests(null);
        config.kb.databaseUrl = urlWas;
        behavior._reset();
      }
    } finally {
      config.creation.team = teamWas;
    }
  }

  // 7 Oct, QA review: bugs found by calling every tool and reading the guards.
  console.log('\n[106] QA: a change is not a yes, a changed quantity keeps their price, "order placed" is checked');
  {
    // ---- an order waiting for the customer's own OK: only a plain yes / no decides it
    const CUST = '919000001061';
    const make = (id) => {
      const o = {
        id, chatId: 'sim-' + CUST, status: 'draft', createdAt: new Date().toISOString(),
        portalCustomer: { buyerId: 1, branchId: 23, name: 'QA Confirm Motors', canConfirm: true, canAnalyze: true },
        lines: [{ item: 'BP-1001', partNo: 'BP-1001', name: 'Brake Pad', qty: 2, available: 40, source: 'portal', price: 450, rate: 450, vendors: [{ name: 'Northend', dealerId: 23, qty: 40, price: 450, mrp: 600 }] }],
      };
      store.orders().push(o);
      return o;
    };
    portal.setMockStock([{ part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'Northend' }]);
    const say = (body) => customer.transport.injectIncoming({ id: 'wamid.q106-' + Math.random(), from: CUST, chatId: 'sim-' + CUST, isGroup: false, body, mediaType: 'text' });
    const o = make('ORD-T1061');
    await customer.requestOrderApproval(o);
    await say('ok 5 piece aur add karo');
    check('"ok 5 piece aur add karo" does NOT punch the order waiting for their OK', o.status === 'approval' && !o.soNumber, o.status);
    await say('no 2nd wala hatao');
    check('"no 2nd wala hatao" does NOT cancel it either', o.status === 'approval', o.status);
    await say('haan sahi hai');
    check('a plain "haan sahi hai" punches it', o.status === 'confirmed' && Boolean(o.soNumber), o.status);
    const o2 = make('ORD-T1062');
    await customer.requestOrderApproval(o2);
    await say('nahi nahi');
    check('a plain "nahi nahi" cancels it', o2.status === 'cancelled' && !o2.soNumber, o2.status);

    // ---- "make it 6" keeps the price their account gets
    const availability106 = require('../src/core/availability');
    const acct = { found: true, buyerId: 1, branchId: 23, name: 'QA Price Motors', canAnalyze: true, canConfirm: true };
    const draft = orders.getOrCreateDraft('sim-919000001062', acct);
    orders.addLines(draft, await availability106.resolve([{ item: 'BP-1001', qty: 2 }], acct));
    const before = Number(draft.lines[0].rate || draft.lines[0].price);
    await orders.setQty(draft, 'BP-1001', 6);
    const after = Number(draft.lines[0].rate || draft.lines[0].price);
    check('changing the quantity keeps the rate priced for their account (not MRP)', before > 0 && after === before && draft.lines[0].qty === 6 && before < 600, JSON.stringify({ before, after }));
    check('...and the line keeps the name it was shown by', draft.lines[0].item === 'BP-1001' || /brake/i.test(draft.lines[0].item), draft.lines[0].item);
    orders.cancel(draft);

    // ---- "order placed" needs an order the tools placed, not any stock check
    const agentQa = require('../src/agent');
    const tool = (content) => ({ getType: () => 'tool', content });
    check('a stock check is not proof an order was placed', !agentQa._orderPlacedInContext([tool('{"parts":[{"partNo":"BP-1001","status":"in_stock"}]}')]));
    check('...a placed order is', agentQa._orderPlacedInContext([tool('{"placed":true,"orderNumber":"SO-20001"}')]));
    check('...and an order read back from the portal is', agentQa._orderPlacedInContext([tool('{"customer":"X","orders":[{"orderId":512,"salesOrder":"235866"}]}')]));
  }

  // 7 Oct, founder: "credit billing day/credit day is always 1 for all
  // customers no one can change or ask for change … only collection day and
  // credit limit set by agent and update".
  console.log('\n[107] credit days are always 1: never created otherwise, never changed, and asking gets the same answer');
  {
    const ct = require('../src/core/creditTerms');
    const made = await portal.createCustomer({ name: 'Credit Test Motors', phone: '9000001071', username: 'credit_test_motors', password: 'x', creditDays: 30, creditLimit: 50000 });
    check('an account is created with credit days 1, whatever the request said', made.creditDays === 1, JSON.stringify(made));
    check("...a request's credit period becomes its collection days", made.collectionDays === 30, JSON.stringify(made));
    const kept = await portal.createCustomer({ name: 'Credit Test 2', phone: '9000001072', username: 'credit_test_2', password: 'x', creditDays: 7, collectionDays: 15 });
    check('...and collection days the agent gave are kept as given', kept.creditDays === 1 && kept.collectionDays === 15, JSON.stringify(kept));
    const upd = await portal.updateCustomer(1071, { credit_days: 45, credit_limit: 80000 });
    check('an update can never change credit days', upd.fields.credit_days === 1 && upd.fields.credit_limit === 80000, JSON.stringify(upd));

    const ASK = '919000001073';
    const say = (body, from = ASK) => customer.transport.injectIncoming({ id: 'wamid.c107-' + Math.random(), from, chatId: 'sim-' + from, isGroup: false, body, mediaType: 'text' });
    const toAsk = () => customer.transport.outbox.filter((o) => String(o.to).includes(ASK)).map((o) => o.text || '').join('\n');
    for (const ask of ['credit days 30 kar do', 'credit period badhao please', '15 din ka credit chahiye']) {
      customer.transport.outbox.length = 0;
      await say(ask);
      check(`"${ask}" is told credit days are always 1 and cannot be changed`, /hamesha 1|always 1|1 hi fix|fixed at 1/i.test(toAsk()) && /change nahi|cannot be changed|can.t be changed/i.test(toAsk()), toAsk());
    }
    check("...and staff hear that they set collection days and the credit limit", /collection days/i.test(toAsk()) && /credit limit/i.test(toAsk()), toAsk());
    customer.transport.outbox.length = 0;
    await say('credit limit 50000 kar do');
    check('a credit LIMIT request is not answered with the credit-days line', !/hamesha 1|always 1|1 hi fix/i.test(toAsk()), toAsk());
    check('a customer hears it politely, sent to their sales agent', /sales agent|sales team/i.test(ct.answer((en, hi) => hi || en)), ct.answer((en, hi) => hi || en));
  }

  // 7 Oct, Phase 1 of the QA review: safety and reliability.
  console.log('\n[108] Phase 1: a cap on parallel turns, a deadline, one rewrite after a guard, no silent crash, saved under load');
  {
    // ---- only N at once, the rest wait their turn
    const limiter = require('../src/core/limiter');
    let now = 0;
    let peak = 0;
    const done = [];
    await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        limiter.run('qa108', 2, async () => {
          now++;
          peak = Math.max(peak, now);
          await new Promise((r) => setTimeout(r, 30));
          now--;
          done.push(i);
        }),
      ),
    );
    check('no more than the limit run at once, and every one runs, in order', peak === 2 && done.join(',') === '1,2,3,4,5', JSON.stringify({ peak, done }));

    // ---- the agent: a rewrite after a guard, and a deadline
    const agent108 = require('../src/agent');
    const msg = (type, content, extra = {}) => ({ getType: () => type, content, ...extra });
    const calls = [];
    const scripted = (replies) => ({
      async invoke(input, cfg) {
        calls.push({ input, cfg });
        const said = input && input.messages ? input.messages[0].content : '';
        const r = replies.shift();
        return { messages: [msg('human', 'rate batao 16510M65L10'), msg('tool', '{"parts":[{"partNo":"16510M65L10","price":"Rs.246"}]}', { name: 'check_stock_and_price' }), ...(said.startsWith(agent108.REPAIR_MARK) ? [msg('ai', 'old'), msg('human', said)] : []), msg('ai', r)] };
      },
    });
    const who = { bot: customer, chatId: 'sim-919000001081', phone: '919000001081', customer: null };
    agent108._setAgentForTests(scripted(['16510M65L10 — 5 pc ka total ₹9,999 hoga ji', '16510M65L10 — ₹246 per piece ji, kitne chahiye?']));
    const fixed = await agent108._run(who, { messages: [{ role: 'user', content: 'rate batao 16510M65L10' }] }, 'turn');
    check('a reply with a price no tool gave is NOT sent — the model rewrites it once, told why', fixed.handled === true && /₹246/.test(fixed.reply || '') && !/9,999/.test(fixed.reply || ''), JSON.stringify(fixed));
    check('...the rewrite note names the problem and is not the customer speaking', calls.length === 2 && String(calls[1].input.messages[0].content).startsWith(agent108.REPAIR_MARK) && /9,?999/.test(calls[1].input.messages[0].content));
    calls.length = 0;
    agent108._setAgentForTests(scripted(['total ₹9,999 ji', 'phir bhi total ₹8,888 ji']));
    const twice = await agent108._run(who, { messages: [{ role: 'user', content: 'rate batao' }] }, 'turn');
    check('a rewrite that is still wrong is not sent either — one rewrite only, then the fallback', twice.handled === false && calls.length === 2);
    const wasTimeout = config.agent.turnTimeoutMs;
    config.agent.turnTimeoutMs = 60;
    agent108._setAgentForTests({ invoke: (input, cfg) => new Promise((ok, no) => cfg.signal.addEventListener('abort', () => no(new Error('This operation was aborted')))) });
    const t0 = Date.now();
    const slow = await agent108._run(who, { messages: [{ role: 'user', content: 'hello' }] }, 'turn');
    check('a turn past its deadline is stopped, not left hanging', slow.handled === false && Date.now() - t0 < 2000, String(Date.now() - t0) + 'ms');
    config.agent.turnTimeoutMs = wasTimeout;
    agent108._setAgentForTests(null);
    const m108 = require('../src/core/metrics').summary(1);
    check('every turn is measured: replied, guarded, timed out', m108.agentTurns.n >= 4 && m108.agentTurns.outcomes.timeout >= 1 && m108.agentTurns.outcomes['guard:invented_money'] >= 2 && m108.agentTurns.outcomes.replied >= 1, JSON.stringify(m108.agentTurns));

    // ---- a message the bot crashes on is never silence
    const { CloudTransport } = require('../src/wa/cloudTransport');
    const ct = new CloudTransport('customer', 'Customer Bot');
    const sent108 = [];
    ct.sendText = async (to, text) => {
      sent108.push({ to, text });
      return 'wamid.c108';
    };
    const adminsWas = config.adminNumbers;
    config.adminNumbers = ['919000001089'];
    await ct._crashed({ from: '919000001082', chatId: '919000001082@cloud' }, new Error('boom'));
    await ct._crashed({ from: '919000001083', chatId: '919000001083@cloud' }, new Error('boom again'));
    config.adminNumbers = adminsWas;
    check('a message the bot failed on gets an honest line back', sent108.some((s) => s.to === '919000001082' && /technical dikkat/.test(s.text)), JSON.stringify(sent108));
    check('...and the admins are told — once, in plain words, with no raw error', sent108.filter((s) => s.to === '919000001089').length === 1 && !/boom/.test(sent108.find((s) => s.to === '919000001089').text) && /process nahi kar paya/.test(sent108.find((s) => s.to === '919000001089').text));

    // ---- saved even while changes keep coming
    const stateFile = require('path').join(config.dataDir, 'state.json');
    try {
      require('fs').unlinkSync(stateFile);
    } catch (_) {
      /* not there yet */
    }
    for (let i = 0; i < 50; i++) {
      store.load().seq.qa108 = i;
      store.save();
      await new Promise((r) => setTimeout(r, 50));
    }
    check('state.json is written within seconds even when changes never pause', require('fs').existsSync(stateFile) && JSON.parse(require('fs').readFileSync(stateFile, 'utf8')).seq.qa108 >= 1);
    check('...and the log goes to a daily file too', require('fs').existsSync(require('path').join(config.dataDir, 'logs')));

    // ---- the 24-hour window survives a restart
    require('../src/core/escalation').noteInbound('919000001084');
    check('who wrote to us, and when, is kept in saved state — not lost on a restart', Boolean(require('../src/core/chatState').slot('wa.lastInbound').get('919000001084')));
  }

  // 7 Oct, Phase 2 of the QA review: part search.
  console.log('\n[109] Phase 2: model codes, spec words, trade names, typos anywhere, the most specific taught phrase, "galat" unlearns');
  {
    const words109 = require('../src/core/partWords');
    const partsIdx = require('../src/core/parts');
    const avail109 = require('../src/core/availability');
    const hunt109 = require('../src/core/partHunt');
    const know109 = require('../src/core/knowledge');
    const saved = { enabled: partsIdx.enabled, byModelCode: partsIdx.byModelCode, recall: partsIdx.recall, find: partsIdx.find, nearNumbers: partsIdx.nearNumbers, byName: avail109.byName };
    try {
      // ---- spec words are sizes, not part numbers
      check('"eco 20w40 900ml" holds no part number', require('../src/core/ai').partNumberIn('eco 20w40 900ml') === null && require('../src/core/partish').isNameQuery('eco 20w40 900ml'));
      check('...and is searched as words, not as a number', !hunt109.isNumberQuery('eco 20w40 900ml'));
      check('a real part number is still one', require('../src/core/ai').partNumberIn('16510M65L10 5') === '16510M65L10');

      // ---- "68p ka radiator"
      check('"68p" is read as the model code M68P; "12v" and "10 pcs" are not codes', words109.modelCodeIn('68p ka radiator') === 'M68P' && !words109.modelCodeIn('12v bulb') && !words109.modelCodeIn('10 pcs radiator'));
      check('a model code names the car — no "which car?"', require('../src/core/vehicle').namesACar('68p ka radiator'));
      // 8 Oct, live: "Disc plate 66r original" was offered Toyota and VW plates.
      check('"disc plate" is the catalogue name "clutch plate"', words109.inCatalogueWords('Disc plate 66r original') === 'clutch plate 66r original');
      partsIdx.enabled = () => true;
      partsIdx.recall = async () => null;
      partsIdx.find = async () => null;
      partsIdx.nearNumbers = async () => null;
      avail109.byName = async () => ({ total: 0, top: [] });
      partsIdx.byModelCode = async (p) => (/radiator/.test(p) ? [{ partNo: '17700M68P00', name: 'Radiator| | Baleno / Swift' }, { partNo: '17700M68P20', name: 'Radiator| | Baleno / Swift' }] : []);
      const h1 = await hunt109.hunt({ phrase: '68p ka radiator', webSearch: null });
      check('"68p ka radiator" finds the M68P radiators from the catalogue', h1.status === 'options' && h1.candidates.map((c) => c.partNo).join(',') === '17700M68P00,17700M68P20', JSON.stringify(h1.candidates));
      const fp = JSON.parse(await require('../src/agent/tools/parts').findPart.invoke({ description: '68p ka radiator' }, { configurable: { chatId: 'sim-919000001091' } }));
      check('...and find_part searches it without asking which car', fp.result !== 'need_vehicle', JSON.stringify(fp).slice(0, 120));

      // ---- the ranking inside byModelCode, on a stand-in database
      partsIdx.byModelCode = saved.byModelCode;
      partsIdx.enabled = saved.enabled;
      const kbdb109 = require('../src/core/kb/db');
      const urlWas = config.kb.databaseUrl;
      config.kb.databaseUrl = 'postgres://stand-in/test';
      partsIdx._resetTrigram();
      kbdb109._setPoolForTests({
        async query(sql) {
          if (/CREATE/.test(sql)) return { rows: [] };
          return {
            rows: [
              { part_no: '17511M68PA0', name: 'Radiator / Cooling / Belt| | Baleno' },
              { part_no: '17700M68P00', name: 'Radiator|  | Baleno' },
              { part_no: '16100M68K00', name: 'Oil Cooler / Filter| | A-Star' },
            ],
          };
        },
        on() {},
      });
      try {
        const ranked = await partsIdx.byModelCode('68p ka radiator');
        check('the radiator itself ranks above the catalogue\'s "Radiator / Cooling / Belt" rows', ranked && ranked.length === 1 && ranked[0].partNo === '17700M68P00', JSON.stringify(ranked));
      } finally {
        kbdb109._setPoolForTests(null);
        config.kb.databaseUrl = urlWas;
        partsIdx._resetTrigram();
      }
      partsIdx.enabled = () => true;
      partsIdx.byModelCode = async () => null;

      // ---- trade names: "shocker" is the catalogue's "absorber"; a second search in its words
      check('"rear shocker" fits "Absorber Assembly Rear Shock"', avail109.matchTrustworthy('rear shocker', { partNo: '41800M79G99', name: 'Absorber Assembly Rear Shock | Maruti' }));
      check('"68p radiator" fits 17700M68P00 and not 17700M79G00', avail109.matchTrustworthy('68p radiator', { partNo: '17700M68P00', name: 'Radiator' }) && !avail109.matchTrustworthy('68p radiator', { partNo: '17700M79G00', name: 'Radiator' }));
      const asked109 = [];
      avail109.byName = async (q) => {
        asked109.push(q);
        return /back door/.test(q) ? { total: 1, top: [{ partNo: '81850M68P00', name: 'Back Door Absorber | Swift' }] } : { total: 0, top: [] };
      };
      const h2 = await hunt109.hunt({ phrase: 'dikki ka shocker', webSearch: null });
      check('"dikki ka shocker" is searched again as "back door … absorber" and found', h2.status === 'found' && h2.candidates[0].partNo === '81850M68P00' && asked109.some((q) => /back door/.test(q)), JSON.stringify({ asked109, h2: h2.candidates }));

      // ---- a part number with a typo in the middle
      avail109.byName = async () => ({ total: 0, top: [] });
      partsIdx.nearNumbers = async () => [{ partNo: '16510M65L10', name: 'Oil Filter', similarity: 0.7 }];
      const h3 = await hunt109.hunt({ phrase: '16510M66L10', webSearch: null });
      check('a number with a typo in the middle still finds the right one to offer', h3.status === 'options' && h3.candidates.some((c) => c.partNo === '16510M65L10'), JSON.stringify(h3));

      // ---- the most specific taught phrase; a car not named is not assumed
      know109.learnAlias('qa109 brake pad swift', '55810M68P00', 'test');
      know109.learnAlias('qa109 brake pad', '55810MAAAAA', 'test');
      check('the longest taught phrase wins', know109.lookupAlias('qa109 brake pad swift 2 set') === '55810M68P00');
      check('a car in the question that the taught phrase does not name is not assumed', know109.lookupAlias('creta qa109 brake pad') === null);

      // ---- "galat": twice wrong, no longer given
      const CH109 = 'sim-919000001092';
      know109.learnAlias('qa109 wiper motor', 'WM-1', 'test');
      for (let i = 0; i < 2; i++) {
        await hunt109.hunt({ chatId: CH109, phrase: 'qa109 wiper motor', webSearch: null });
        await new Promise((r) => setTimeout(r, 5));
        require('../src/core/conversation').record(CH109, 'customer', 'galat hai ye wala nahi');
        hunt109.mayEscalate(CH109);
      }
      check('a taught answer said "galat" twice is not given for those words again', know109.lookupAlias('qa109 wiper motor') === null);
      know109.learnAlias('qa109 wiper motor', 'WM-1', 'test');
      check('...until someone teaches it afresh', know109.lookupAlias('qa109 wiper motor') === 'WM-1');

      // ---- the portal is asked once for the same words
      avail109.byName = saved.byName;
      const searchWas = portal.searchByName;
      // The cache is for the live portal only; look like one for this check.
      const mockDesc = Object.getOwnPropertyDescriptor(portal, 'isMock');
      Object.defineProperty(portal, 'isMock', { get: () => false, configurable: true });
      let calls109 = 0;
      portal.searchByName = async () => {
        calls109++;
        return { total: 1, top: [{ partNo: 'QA109', name: 'QA 109 part' }] };
      };
      await avail109.byName('qa109 cache words');
      await avail109.byName('QA109  cache words');
      portal.searchByName = searchWas;
      Object.defineProperty(portal, 'isMock', mockDesc);
      check('the same name search within two minutes is asked of the portal once', calls109 === 1, String(calls109));

      // ---- the web is asked about the right maker
      const q109 = require('../src/agent/tools/web')._internals.queriesFor('creta brake pad');
      check('a Creta part is searched on the web as Hyundai, not Maruti', /^Hyundai/.test(q109[0]) && !/Maruti/.test(q109[0]), q109[0]);
    } finally {
      Object.assign(partsIdx, { enabled: saved.enabled, byModelCode: saved.byModelCode, recall: saved.recall, find: saved.find, nearNumbers: saved.nearNumbers });
      avail109.byName = saved.byName;
    }
  }

  // 7 Oct, Phase 3 of the QA review: the human feel.
  console.log('\n[110] Phase 3: a burst is one message, who they are survives "hi", replies come as short messages, lessons stay private');
  {
    // ---- a customer's quick messages, answered once (wa/relayPoller)
    const poller = require('../src/wa/relayPoller');
    const relayWas = { ...config.relay };
    const fetchWas = global.fetch;
    const evt = (id, from, body, extra = {}) => ({
      id,
      body: { entry: [{ changes: [{ value: { metadata: {}, contacts: [{ wa_id: from }], messages: [{ id: 'wamid.' + id, from, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body }, ...extra }] } }] }] },
    });
    const polls = [
      [evt('b1', '919000001101', 'brake pad'), evt('b2', '919000001101', 'swift ka')],
      [evt('b3', '919000001101', '2 set'), evt('s1', '919773900582', 'OK WA-QA1101')],
      [],
      [],
      [],
    ];
    const acked = [];
    global.fetch = async (url, opts) => {
      if (/\/pull/.test(url)) return { ok: true, json: async () => polls.shift() || [] };
      if (/\/ack/.test(url)) {
        acked.push(...JSON.parse(opts.body).ids);
        return { ok: true, json: async () => ({}) };
      }
      return fetchWas(url, opts);
    };
    const handled = [];
    const fakeCloud = { mode: 'CLOUD', handleWebhook: async (body) => handled.push(body.entry[0].changes[0].value.messages[0]) };
    Object.assign(config.relay, { url: 'http://relay.test', secret: 'x', pollMs: 2000, burstMs: 2200, burstMaxMs: 6000 });
    const run110 = poller.start({ customer: { transport: fakeCloud } });
    await new Promise((r) => setTimeout(r, 9500));
    run110.stop();
    global.fetch = fetchWas;
    Object.assign(config.relay, relayWas);
    const cust = handled.filter((m) => m.from === '919000001101');
    check('three quick messages from a customer reach the bot as ONE, lines in order', cust.length === 1 && cust[0].text.body === 'brake pad\nswift ka\n2 set', JSON.stringify(handled.map((m) => m.text && m.text.body)));
    check('...under the last message\'s id, and every one of them is acknowledged', cust[0] && cust[0].id === 'wamid.b3' && ['b1', 'b2', 'b3'].every((id) => acked.includes(id)), JSON.stringify(acked));
    check('a staff member\'s message is never held or joined', handled.some((m) => m.from === '919773900582' && m.text.body === 'OK WA-QA1101'));

    // ---- who they are outlives a "hi"
    const mem110 = require('../src/agent/memory');
    mem110._keepNotes('919000001102@cloud', 'Runs Sharma Auto, Karol Bagh. Mostly Swift parts.');
    check('the notes about who a customer is are kept beyond the conversation', /Sharma Auto/.test(mem110._notesFor('919000001102@cloud')) && mem110._notesFor('919000001103@cloud') === '');

    // ---- replies as a person texts them
    const bubbles = require('../src/bots/customerBot')._bubbles;
    check('an answer and a question go as two messages', JSON.stringify(bubbles('16510M65L10 stock mein hai ji.\n\nKitne piece chahiye?')) === JSON.stringify(['16510M65L10 stock mein hai ji.', 'Kitne piece chahiye?']));
    check('...a list stays with the line that introduces it', bubbles('Yeh options hain:\n\n1. 13780M68P00\n2. 13780M68PA0\n\nKaunsa chahiye?').length === 2 && /options hain:\n\n1\./.test(bubbles('Yeh options hain:\n\n1. 13780M68P00\n2. 13780M68PA0\n\nKaunsa chahiye?')[0]));
    check('...and one part, or more than three, is sent as written', bubbles('Ek hi line').length === 1 && bubbles('a\n\nb\n\nc\n\nd').length === 1);
    const agentMod110 = require('../src/agent');
    const handleWas = agentMod110.handle;
    agentMod110.handle = async () => ({ handled: true, reply: 'Ji, 16510M65L10 stock mein hai.\n\nKitne piece chahiye?' });
    const sent110 = [];
    await customer.askAgent({ id: 'wamid.c110', from: '919000001104', chatId: '919000001104@cloud', body: 'oil filter hai?', mediaType: 'text' }, 'oil filter hai?', async (x) => sent110.push(x), (en, hi) => hi || en);
    agentMod110.handle = handleWas;
    check('the customer gets them as two separate messages, in order', sent110.length === 2 && /stock mein hai/.test(sent110[0]) && /Kitne piece/.test(sent110[1]), JSON.stringify(sent110));

    // ---- lessons: the rule for everyone, the example only where it happened
    const lessons110 = require('../src/agent/lessons');
    lessons110.record('invented_money', '919000001105@cloud', 'Sharma ji, total ₹9,999 hoga', 'no tool gave 9999');
    check('another chat gets the rule but not that customer\'s words', /Write only prices/.test(lessons110.note('919000001106@cloud')) && !/Sharma/.test(lessons110.note('919000001106@cloud')));
    check('...the chat it happened in sees its own example', /Sharma ji/.test(lessons110.note('919000001105@cloud')));
    lessons110.record('account_created', '919000001105@cloud', 'Account ban gaya hai', 'none created');
    check('a false "account created" is kept as a lesson too (it was dropped)', /account is created \/ open ONLY/.test(lessons110.note('919000001107@cloud')));

    // ---- one persona: what the main prompt welcomes, small talk may say
    const st110 = require('../src/core/smallTalk');
    check('small talk may say "kripya" and "of course", as the main prompt does', st110.fenceFails('Ji kripya part number bhej dijiye') === null && st110.fenceFails('Of course sir, send the part number.') === null, String(st110.fenceFails('Ji kripya part number bhej dijiye')));
    check('...and no longer says rates come from the team', !/rate aur billing wahi dekhte/.test(st110.SYSTEM) && /never from you/.test(st110.SYSTEM));
  }

  // 8 Oct, Phase 4 of the QA review: closed orders leave state.json.
  console.log('\n[111] Phase 4: closed orders older than a month move to the archive, the dashboard still shows them');
  {
    const arch = require('../src/core/orderArchive');
    const old = new Date(Date.now() - 45 * 86400000).toISOString();
    const recent = new Date(Date.now() - 2 * 86400000).toISOString();
    store.orders().push(
      { id: 'ORD-A1111', chatId: 'sim-919000001111', status: 'confirmed', createdAt: old, confirmedAt: old, soNumber: 'SO-A1111', portalCustomer: { buyerId: 1, name: 'Archive Motors' }, lines: [{ item: 'BP-1001', partNo: 'BP-1001', qty: 2, rate: 450 }] },
      { id: 'ORD-A1112', chatId: 'sim-919000001111', status: 'cancelled', createdAt: old },
      { id: 'ORD-A1113', chatId: 'sim-919000001111', status: 'confirmed', createdAt: recent, confirmedAt: recent, soNumber: 'SO-A1113' },
      { id: 'ORD-A1114', chatId: 'sim-919000001111', status: 'approval', createdAt: old, approvalKind: 'self' },
    );
    store.save();
    const r111 = await arch.run();
    const liveIds = store.orders().map((o) => o.id);
    check('closed orders older than a month leave the live state', r111.moved >= 2 && !liveIds.includes('ORD-A1111') && !liveIds.includes('ORD-A1112'), JSON.stringify(r111));
    check('...recent ones and anything still open stay', liveIds.includes('ORD-A1113') && liveIds.includes('ORD-A1114'));
    check('...and with no database they are kept in the archive file, not lost', require('fs').existsSync(require('path').join(config.dataDir, 'orders-archive.jsonl')));
    const back = await arch.find('ORD-A1111');
    check('an archived order is still found by its number', back && back.soNumber === 'SO-A1111' && back.portalCustomer.name === 'Archive Motors');
    const listed = await arch.list();
    check('...and listed for the dashboard', listed.some((o) => o.id === 'ORD-A1111'));
    const dash = await require('../src/core/dashboardData').buildLive();
    check('the dashboard still shows the archived placed order', (dash.orders || []).some((o) => o.id === 'ORD-A1111' && o.status === 'placed'), JSON.stringify((dash.orders || []).map((o) => o.id).slice(0, 12)));
    const again = await arch.run();
    check('running it again moves nothing twice', again.moved === 0);
  }

  // 8 Oct, founder: "bot always talk in hinglish".
  console.log('\n[112] always Hinglish: every reply in Hinglish, whatever they wrote in');
  {
    const was112 = process.env.ALWAYS_HINGLISH;
    process.env.ALWAYS_HINGLISH = 'true';
    try {
      const lang112 = require('../src/core/lang');
      lang112.note('sim-919000001121', 'Please send me the price of this part');
      check('an English-writing chat still gets the Hinglish side of every fixed reply', lang112.of('sim-919000001121') === 'hi' && lang112.for('sim-919000001121')('Removed.', 'Hata diya.') === 'Hata diya.');
      const ASK = '919000001122';
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ id: 'wamid.h112', from: ASK, chatId: 'sim-' + ASK, isGroup: false, body: 'Please increase my credit days to 30', mediaType: 'text' });
      const got = customer.transport.outbox.filter((o) => String(o.to).includes(ASK)).map((o) => o.text || '').join('\n');
      check('...an English question is answered in Hinglish', /hamesha 1|1 hi fix/.test(got) && !/cannot be changed/.test(got), got);
      // The prompt, built at load, under the default.
      delete require.cache[require.resolve('../src/agent/prompt')];
      const p112 = require('../src/agent/prompt');
      check("the agent's instructions say Hinglish always, never English or Devanagari", /ALWAYS HINGLISH/.test(p112.SYSTEM) && /Never a reply wholly in English, never Devanagari/.test(p112.SYSTEM) && !/your reply is entirely in English/.test(p112.SYSTEM));
    } finally {
      if (was112 === undefined) delete process.env.ALWAYS_HINGLISH;
      else process.env.ALWAYS_HINGLISH = was112;
      delete require.cache[require.resolve('../src/agent/prompt')];
    }
  }

  // 8 Oct, live: "Disc plate 66r original" — the web timed out once and the
  // hunt stopped; the web was asked without the maker or what "66r" means.
  console.log('\n[113] a web round that fails is retried; the web is asked about a model code properly; meaning only when sure');
  {
    const hunt113 = require('../src/core/partHunt');
    const p113 = require('../src/core/parts');
    const av113 = require('../src/core/availability');
    const saved = { enabled: p113.enabled, byModelCode: p113.byModelCode, recall: p113.recall, find: p113.find, nearNumbers: p113.nearNumbers, byName: av113.byName, resolve: av113.resolve };
    try {
      p113.enabled = () => false;
      av113.byName = async () => ({ total: 0, top: [] });
      av113.resolve = async (lines) => lines.map((l) => ({ ...l, partNo: l.item, source: 'portal', name: 'Clutch Plate' }));
      let calls = 0;
      const web = async () => {
        calls++;
        if (calls === 1) throw new Error('The operation was aborted due to timeout');
        return 'PART: 22400M66R00 | clutch plate, Maruti K-series | 96% | boodmo.com';
      };
      const h = await hunt113.hunt({ phrase: 'qa113 disc plate 66r original', webSearch: web, sleep: async () => {} });
      check('a web round that times out is not "found nothing": the next one is asked, and finds it', calls === 2 && h.status === 'found' && h.candidates[0].partNo === '22400M66R00', JSON.stringify({ calls, status: h.status, rounds: h.rounds }));
      const q = require('../src/agent/tools/web')._internals.queriesFor('Disc plate 66r original');
      check('the web is asked about a Maruti clutch plate with model code M66R', /Maruti Suzuki/.test(q[0]) && /clutch plate/.test(q[0]) && /M66R/.test(q[0]) && !/original/i.test(q[0]), q[0]);
      check('the default bar for "nearest in meaning" is high (0.68)', config.parts.codeMeaningThreshold >= 0.68);
    } finally {
      Object.assign(p113, { enabled: saved.enabled, byModelCode: saved.byModelCode, recall: saved.recall, find: saved.find, nearNumbers: saved.nearNumbers });
      av113.byName = saved.byName;
      av113.resolve = saved.resolve;
    }
  }

  // 8 Oct, founder: "first search on web when part name come … then search
  // that part in dealer portal if it find the same part with name match and
  // score 90+ then show".
  console.log('\n[114] a part by name: web first, then the portal — shown only with the same name and 90%+');
  {
    const hunt114 = require('../src/core/partHunt');
    const av114 = require('../src/core/availability');
    const p114 = require('../src/core/parts');
    const saved = { resolve: av114.resolve, byName: av114.byName, enabled: p114.enabled };
    try {
      p114.enabled = () => false;
      av114.byName = async () => ({ total: 0, top: [] });
      av114.resolve = async (lines) => lines.map((l) => ({ ...l, partNo: l.item, source: 'portal', name: l.item === '22400M66R00' ? 'Clutch Plate | Ignis / Swift' : 'Radiator | Swift' }));
      const right = await hunt114.hunt({ phrase: 'Disc plate 66r original', webSearch: async () => 'PART: 22400M66R00 | clutch plate | 95% | boodmo.com', sleep: async () => {} });
      check('"Disc plate 66r original": the web\'s number, on the portal as "Clutch Plate", is shown', right.status === 'found' && right.candidates[0].partNo === '22400M66R00' && right.rounds[0].source === 'web', JSON.stringify(right.rounds));
      const wrongName = await hunt114.hunt({ phrase: 'qa114b disc plate 66r', webSearch: async () => 'PART: 17700M66R00 | clutch plate | 97% | boodmo.com', sleep: async () => {} });
      check('...a web number the portal knows as a different part (Radiator) is NOT shown', !(wrongName.candidates || []).some((c) => c.partNo === '17700M66R00'), JSON.stringify(wrongName.candidates));
      const unsure = await hunt114.hunt({ phrase: 'qa114c disc plate 66r', webSearch: async () => 'PART: 22400M66R00 | clutch plate | 80% | boodmo.com', sleep: async () => {} });
      check('...nor one the web is under 90% sure of', !(unsure.candidates || []).some((c) => /web/.test(String(c.how))), JSON.stringify(unsure.candidates));
      const typed = await hunt114.hunt({ phrase: '22400M66R00', webSearch: async () => { throw new Error('the web must not be asked first for a typed number'); }, sleep: async () => {} });
      check('a typed part number still goes to the portal first', typed.rounds[0].source === 'our catalogue', JSON.stringify(typed.rounds));
    } finally {
      av114.resolve = saved.resolve;
      av114.byName = saved.byName;
      p114.enabled = saved.enabled;
    }
  }

  // 8 Oct, founder: "if customer has no gst no. then bot firstly ask each and
  // every question … and when form complete then send for approval dont send
  // for approval before … in no gst form approval msg are highligted that this
  // customer has no gst … along with this give all info of customer, photo,
  // and location".
  console.log('\n[115] no GST: the whole form first, then ONE approval marked NO GST, with every detail, the photo and the location');
  {
    const cc = require('../src/core/customerCreate');
    const AG = '919000001151';
    const CH = 'sim-' + AG;
    const tt = (en, hi) => hi || en;
    const teamWas = { ...config.creation.team };
    config.creation.team[AG] = 'NoGst Agent';
    try {
      cc.cancel(CH);
      cc.start(CH, AG, tt, { forSomeoneElse: true });
      await cc.answer(CH, {}, '9000001152', tt);
      const s1 = await cc.answer(CH, {}, 'gst nahi hai', tt);
      check('"GST nahi hai": nothing goes for approval — the form carries on', !s1.review && !s1.done && /Baaki form bhar lete hain/.test(s1.reply) && /Firm ya shop ka naam/.test(s1.reply) && !cc.parkedIds().some((id) => (cc.parked(id).answers || {}).phone === '919000001152'), s1.reply);
      // every question, in turn, until the form asks for the photo
      const answersFor = { name: 'QA NoGst Motors', businessType: 'retailer', contactPerson: 'Ramesh', contactPhone: 'same', panNo: 'skip', email: 'qa115@example.com', address: 'Shop 5, Main Road, Karol Bagh', city: 'Delhi', state: 'Delhi', pin: '110005', creditLimit: '50000', collectionDays: '15' };
      let step = null;
      for (let i = 0; i < 20; i++) {
        const f = cc.waitingFor(CH);
        if (!f || f.type === 'photo' || f.type === 'location') break;
        step = await cc.answer(CH, {}, answersFor[f.key] || 'skip', tt);
      }
      const f = cc.waitingFor(CH);
      check('...every question is asked — the PAN too, which a GSTIN would have answered — up to the shop photo', f && f.type === 'photo' && cc.pending(CH).answers.name === 'QA NoGst Motors' && cc.pending(CH).answers.email === 'qa115@example.com', JSON.stringify(f));
      // the photo with a GPS stamp, then done
      const form = cc.pending(CH);
      form.answers.shopPhoto = { mime: 'image/jpeg' };
      form._photo = 'iVBORw0KGgo=';
      form.answers.lat = 28.6519;
      form.answers.lng = 77.1909;
      form.answers.locationFrom = 'stamp';
      Object.assign(form.answers, require('../src/core/customerCreate')._internals.commercialDefaults(form), { kind: 'customer', requestId: 'WA-QA115' });
      const text = cc.summary(form, tt);
      check('the approval says NO GST first, and that they want an account without it', /^\*⚠️ NO GST — QA NoGst Motors wants to become a customer WITHOUT GST\*/.test(text) && /Why: the customer has no GST number/.test(text), text.slice(0, 200));
      check('...with every detail: firm, contact, email, address, PIN, credit terms, who opened it', ['Firm: QA NoGst Motors', 'Contact: Ramesh', 'Email: qa115@example.com', 'Address: Shop 5, Main Road, Karol Bagh', 'PIN: 110005', 'Collection days: 15', 'GSTIN: NONE'].every((x) => text.includes(x)), text);
      check('...and the location as a map link', /maps\.google\.com\/\?q=28\.6519,77\.1909/.test(text));
      const sentTo = [];
      const sendImageWas = customer.transport.sendImage;
      customer.transport.sendImage = async (to, buf, mime, caption) => {
        sentTo.push({ to, caption, photo: true });
        return 'wamid.p115';
      };
      const apprWas = config.creation.accountApprovers;
      config.creation.accountApprovers = { '919773900582': 'Arun Sir' };
      try {
        await customer.finishNewCustomer({ chatId: CH, from: AG }, form, async () => true, tt);
      } finally {
        customer.transport.sendImage = sendImageWas;
        config.creation.accountApprovers = apprWas;
      }
      check('ONE approval goes, at the end — with the shop photo and the NO GST summary on it', sentTo.some((s) => s.photo && String(s.to).includes('919773900582') && /NO GST/.test(s.caption)), JSON.stringify(sentTo.map((s) => [s.to, String(s.caption).slice(0, 60)])));
      cc.unpark('WA-QA115');

      // a customer WITH a GSTIN: unchanged
      cc.start('sim-919000001153', '919000001153', tt);
      const withGst = cc.summary({ answers: { requestId: 'WA-QA115B', name: 'GST Motors', gstNo: '07AABCU9603R1ZM', gstVerified: true, phone: '919000001153', kind: 'customer' }, phone: '919000001153' }, tt);
      check('a customer with a verified GSTIN: the approval is the usual one, no NO GST flag', /^\*New customer\* — WA-QA115B/.test(withGst) && !/NO GST/.test(withGst));
      cc.cancel('sim-919000001153');
    } finally {
      cc.cancel(CH);
      config.creation.team = teamWas;
    }
  }

  console.log('\n[116] several parts in one find_part are sent back one by one; a web-found part carries the portal name');
  {
    const split = require('../src/agent/tools/parts')._partsInList;
    const many = split('Need alloys for fronks,Grand vitara,baleno and scorpio classic Oe and maruti steering and parcel trays can qoute price');
    check('the alloy list is three parts: alloys (with its four cars), steering, parcel trays', Array.isArray(many) && many.length === 3 && /fronks.*Grand vitara.*baleno.*scorpio/i.test(many[0]) && /steering/i.test(many[1]) && /parcel/i.test(many[2]));
    check('one part for several cars stays one search', split('alloys for Fronx, Baleno and Scorpio') === null);
    check('"front and rear bumper" stays one part', split('front and rear bumper') === null);
    check('"brake pad and shoe" is two', JSON.stringify(split('brake pad and shoe')) === '["brake pad","shoe"]');
    check('a single part is not split', split('Disc plate 66r original') === null);
    const portal = require('../src/integrations/dealerPortal');
    portal.setMockStock([{ part_no: '43210M74T60QC8', name: 'ALLOY WHEEL | FRONX', quantity: 4, price: 7800, mrp: 9800 }]);
    const l = (await require('../src/core/availability').resolve([{ item: '43210M74T60QC8', qty: 1 }], null))[0];
    check('the resolved line carries the portal\'s part name', l && l.partName === 'ALLOY WHEEL | FRONX');
    portal.setMockStock([]);
  }
  // Founder, 8 Oct: "if credit of gemini end bot show try again. we are down".
  console.log('\n[117] Gemini out of credit: customers and staff are told the system is down, try again — nothing goes to a person');
  {
    const ag117 = require('../src/agent');
    const esc117 = require('../src/core/escalation');
    const createWas = esc117.create;
    const alertWas = customer.alertModelDown;
    const asked = [];
    esc117.create = async (bot, e) => { asked.push(e.item); return { id: 'E117' }; };
    customer.alertModelDown = async () => {};
    try {
      ag117.noteFailure('Gemini API HTTP 402 {"error":{"code":402,"message":"Your prepayment credits are depleted"}}');
      check('a 402 marks the model as down', ag117.modelDown());
      for (const said of ['Hi', '22400M66R00 ka rate', 'mera ledger bhejo']) {
        const out = [];
        await customer.agentUnavailable({ chatId: 'sim-919811001170', from: '919811001170', body: said }, said, async (x) => out.push(x), (en, hi) => hi || en, null);
        check(`"${said}" -> system down, try again`, out.length === 1 && /system down/.test(out[0]) && /try kariye/.test(out[0]), JSON.stringify(out));
      }
      check('...and nothing was sent to a person', asked.length === 0, JSON.stringify(asked));
      ag117.noteFailure('The operation was aborted due to timeout');
      check('one timed-out turn is not "down"', !ag117.modelDown());
      ag117.noteSuccess();
      check('a turn that runs clears it', !ag117.modelDown());
    } finally {
      esc117.create = createWas;
      customer.alertModelDown = alertWas;
      ag117.noteSuccess();
    }
  }
  // Founder, 8 Oct: "if user give incomplete part no. then bot also web search
  // and find actual part no." (live: Mukesh's list — "C7000 ARM", "2857 clutch set").
  console.log('\n[118] an incomplete part number with the part name: the whole number from our catalogue, else the web, on the portal');
  {
    const ph = require('../src/core/partHunt');
    const partsIdx = require('../src/core/parts');
    const portal = require('../src/integrations/dealerPortal');
    check('"C7000 ARM" is a piece + a name', JSON.stringify(ph.fragmentIn('C7000 ARM')) === '{"fragment":"C7000","words":"ARM"}');
    check('"2857 clutch set" is a piece + a name', ph.fragmentIn('2857 clutch set') && ph.fragmentIn('2857 clutch set').fragment === '2857');
    check('a whole number, a model code, a size, a year are not pieces', !ph.fragmentIn('22400M66R00') && !ph.fragmentIn('Disc plate 66r original') && !ph.fragmentIn('12v bulb') && !ph.fragmentIn('swift 2018 bumper'));
    const containingWas = partsIdx.containing;
    partsIdx.containing = async (f) => [
      { partNo: '54500C7000', name: 'SUSPENSION ARM | I20 ELITE | FRONT' },
      { partNo: '28113C7000', name: 'Air Filter | I 20 Elite | Petrol' },
      { partNo: '54650C7000', name: 'SHOCKER | I20 ELITE | FRONT LH' },
    ].filter((r) => r.partNo.includes(f));
    portal.setMockStock([{ part_no: '54500C7000', name: 'SUSPENSION ARM | I20 ELITE | FRONT', quantity: 3, price: 900, mrp: 1000 }, { part_no: '97133C7100', name: 'AIR FILTER | I20 ACTIVE', quantity: 2, price: 300, mrp: 350 }]);
    try {
      const a = await ph.completeNumber({ text: 'C7000 ARM', webSearch: null });
      check('"C7000 ARM" -> 54500C7000 from the catalogue, on the portal', a && a.status === 'found' && a.candidates[0].partNo === '54500C7000', JSON.stringify(a));
      const web = async () => 'PART: 97133C7100 | AIR FILTER I20 ACTIVE | 95% | hyundai\n';
      const b = await ph.completeNumber({ text: 'C7100 air filter', webSearch: web });
      check('"C7100 air filter" not in our catalogue -> the web\'s 97133C7100, which the portal knows', b && b.status === 'found' && b.candidates[0].partNo === '97133C7100', JSON.stringify(b));
      const c = await ph.completeNumber({ text: 'C9999 arm', webSearch: async () => 'PART: 54500C7000 | ARM | 95%\n' });
      check('a web number that does not contain the piece is not taken', c && c.status === 'nothing', JSON.stringify(c));
      const h = await ph.hunt({ phrase: 'C7000 ARM', webSearch: null });
      check('find_part\'s hunt does the same', h.status === 'found' && h.candidates[0].partNo === '54500C7000', JSON.stringify(h.candidates));
    } finally {
      partsIdx.containing = containingWas;
      portal.setMockStock([]);
    }
  }
  // 8 Oct, live, Mukesh Bhagat: "order karna hai National trading company",
  // then a photo of parts — no customer was picked, and the parts were
  // answered as his own enquiry.
  console.log('\n[119] staff: "order karna hai <customer>" picks the customer, and the parts after it are that customer\'s order');
  {
    const so119 = require('../src/core/salesOrder');
    check('"order karna hai National trading company" names the customer', so119.parseOrderFor('order karna hai National trading company').customer === 'National trading company' && !so119.parseOrderFor('order karna hai National trading company').weak);
    check('"order karna hai brake pad" is not taken as a customer', so119.parseOrderFor('order karna hai brake pad').weak === true);
    check('"X ka order karna hai" carries no "karna hai" as parts', so119.parseOrderFor('National trading company ka order karna hai').items === null);
    check('a cart quantity "x4" from the tool is not an invented figure (13 Oct, Shubham)', require('../src/agent/staff')._inventedFigure('57711M53M02 x4 — 🟡 Partially available — 2 of 4 in stock now', ['{"partNo":"57711M53M02","qty":4}'], '10 piece') === null);
    check('...but a quantity no tool gave still is', require('../src/agent/staff')._inventedFigure('57711M53M02 x40', ['{"partNo":"57711M53M02","qty":4}'], 'x') === '40');
    check('"Customer ka 10-digit mobile number" is not an invented figure', require('../src/agent/staff')._inventedFigure('Customer ka 10-digit mobile number bhejiye', [], 'x') === null);
    const S119 = '919000000219';
    config.salesTeamNumbers.push(S119);
    const selfWas = config.dealerPortal.selfConfirm;
    portal.setMockStock([{ part_no: '54500C7000', name: 'SUSPENSION ARM | I20 ELITE', quantity: 5, price: 900, mrp: 1000, vendor: 'K' }]);
    portal.setMockCustomers([{ id: 9119, name: 'National Trading Company', home_branch_dealer: 23, address: 'Delhi (IN)', group_name: '' }]);
    so119._resetDirectory();
    const say = async (body) => {
      customer.transport.outbox.length = 0;
      await dm(customer, S119, body);
      return sent(customer);
    };
    try {
      const a = await say('order karna hai National trading company');
      check('...the salesman is shown National Trading Company and asked to confirm', /National Trading Company/.test(a) && /isi customer ke liye|this customer/i.test(a), a);
      await say('haan');
      await say('54500C7000 2');
      const d = orders.findDraft('sim-' + S119);
      check('...the parts become National Trading Company\'s draft (buyer 9119), not his own number', !!d && !!d.portalCustomer && d.portalCustomer.buyerId === 9119, JSON.stringify(d && d.portalCustomer));
    } finally {
      orders.clearDraft && orders.clearDraft('sim-' + S119);
      config.dealerPortal.selfConfirm = selfWas;
      portal.setMockStock([]);
      portal.setMockCustomers([]);
    }
  }
  // Founder, 8 Oct: "some of product are on dealer portal but not able to find
  // fix this use web search or give related product" (Mukesh's list:
  // "73M90-Clutch", "83402M69R00" -> "portal pe nahi mila").
  console.log('\n[120] a list line the portal does not know is searched: the whole number, or the close ones to choose from');
  {
    const ph120 = require('../src/core/partHunt');
    const huntWas = ph120.hunt;
    const completeWas = ph120.completeNumber;
    const asked = [];
    ph120.completeNumber = async ({ text }) => (asked.push('piece:' + text), /73M90 Clutch/.test(text) ? { status: 'found', candidates: [{ partNo: '22400M73M90', name: 'Clutch Plate' }], rounds: [] } : { status: 'nothing', candidates: [], rounds: [] });
    ph120.hunt = async ({ phrase }) => (asked.push('hunt:' + phrase), /83402M69R00/.test(phrase) ? { status: 'options', candidates: [{ partNo: '83402M69R10', name: 'Door Glass | Rear Side | WagonR' }, { partNo: '43402M69R00', name: 'Wheel Hub / Bearing | Front' }], rounds: [] } : { status: 'nothing', candidates: [], rounds: [] });
    portal.setMockStock([
      { part_no: '22400M73M90', name: 'Clutch Plate', quantity: 4, price: 2000, mrp: 2400, vendor: 'K' },
      { part_no: '83402M69R10', name: 'Door Glass | Rear Side | WagonR', quantity: 2, price: 900, mrp: 1000, vendor: 'K' },
      { part_no: '43402M69R00', name: 'Wheel Hub / Bearing | Front', quantity: 2, price: 700, mrp: 800, vendor: 'K' },
    ]);
    try {
      customer.transport.outbox.length = 0;
      await dm(customer, '919000001201', '73M90-Clutch 1' + String.fromCharCode(10) + '83402M69R00 2');
      const out = sent(customer);
      check('"73M90-Clutch" is looked for as the piece 73M90 with "Clutch"', asked.includes('piece:73M90 Clutch'), JSON.stringify(asked));
      check('"83402M69R00" goes to the full part search', asked.includes('hunt:83402M69R00'), JSON.stringify(asked));
      // Founder, 12 Oct: options go to Prateek Sir however short the list,
      // and the whole order waits for him (10 Oct) — the clutch line is
      // answered with the rest once he picks.
      check('...the clutch line is never "nahi mila"; the order waits for Prateek Sir', !/73M90-Clutch - portal pe nahi mila/.test(out) && /Prateek Sir/.test(out), out);
      check('...and the close numbers for 83402M69R00 are offered to choose from', /83402M69R10/.test(out) && /43402M69R00/.test(out), out);
    } finally {
      ph120.hunt = huntWas;
      ph120.completeNumber = completeWas;
      portal.setMockStock([]);
    }
  }
  // Founder, 8 Oct: "reply msg of bot always in format" — the grouped list.
  console.log('\n[121] a list of parts is answered as one grouped list: available, on order, not on the portal');
  {
    const av121 = require('../src/core/availability');
    const g = av121.groupedList(
      [
        { partNo: '22400M73M90', partName: 'Clutch Plate', qty: 1, available: 4, rate: 2112, mrp: 2400, discountPercent: 12, pricedForCustomer: true, source: 'portal' },
        { partNo: '548304V000', qty: 6, mrp: 900, source: 'unavailable' },
      ],
      'sim-919000001211',
      { notFound: [{ asked: '79MA1-Gear', near: [] }] },
    ).text;
    check('it opens with how many parts were checked', /^📋 \*3 parts/.test(g), g);
    check('available: numbered, number in bold with its name, then qty, MRP, discount and the price', /✅ \*Available\*\n1\. \*22400M73M90\* — Clutch Plate\n   Qty 1 · MRP ₹2,400 · 12% off → \*₹2,112\* · stock 4/.test(g), g);
    check('on order under its own heading, numbered on', /⏳ \*On order — ETA \d+ (days|din)\*\n2\. \*548304V000\*/.test(g), g);
    check('not on the portal last', /❌ \*(Not on the portal|Portal pe nahi mila)\*\n3\. 79MA1-Gear/.test(g), g);
  }
  // 8 Oct, live (Shubham Maurya, a 23-line photo): four lines with several
  // matches vanished, and the founder wants each group as its own message.
  console.log('\n[122] every line of a list is shown: in stock, on order, to choose, not on the portal — one message each');
  {
    const av122 = require('../src/core/availability');
    const g = av122.groupedList(
      [
        { partNo: '12911M74L00', partName: 'Piston Ring', qty: 8, available: 8, mrp: 160, source: 'portal' },
        { partNo: '45201M76T01', partName: 'Tie Rod End', qty: 1, mrp: 2170, source: 'unavailable' },
      ],
      'sim-919000001221',
      { choose: [{ asked: '76G-Disc Rotor', qty: 2, top: [{ partNo: '55311M76G31', name: 'Brake Disc|  | Alto 800 / Alto K10 | #55311M76G31' }, { partNo: '55311M76G21', name: 'Brake Disc' }] }], notFound: [{ asked: '83402M82P', near: [] }] },
    );
    check('four groups, four messages', g.blocks.map((b) => b.kind).join(',') === 'available,onOrder,choose,notFound', JSON.stringify(g.blocks.map((b) => b.kind)));
    check('the in-stock message names the part', /12911M74L00\* — Piston Ring/.test(g.blocks[0].text));
    check('the on-order message names the part', /45201M76T01\* — Tie Rod End/.test(g.blocks[1].text));
    check('the line with several matches is shown with every option', /76G-Disc Rotor x2/.test(g.blocks[2].text) && /55311M76G31/.test(g.blocks[2].text) && /55311M76G21/.test(g.blocks[2].text), g.blocks[2].text);
    check('the numbering runs on, and "9 no." maps to the lines shown', /^4\. 83402M82P/m.test(g.blocks[3].text) && g.numbered.map((l) => l.partNo).join(',') === '12911M74L00,45201M76T01');
    const ph122 = require('../src/core/partHunt');
    const h = await ph122.hunt({ phrase: '74L Rear Drum', webSearch: null, ours: async () => ({ confidence: 'medium', candidates: [{ partNo: 'J96682912', name: 'Brake Drum' }, { partNo: '43511M74L00', name: 'Brake Drum | Rear' }] }) });
    check('a part offered for "74L Rear Drum" must carry M74L', h.candidates.map((c) => c.partNo).join(',') === '43511M74L00', JSON.stringify(h.candidates));
  }
  // Founder, 8 Oct: "in multiple part available bot ask agent/customer which
  // one one by one and then give final draft of available part cart".
  console.log('\n[123] lines the bot cannot decide go to Prateek Sir with buttons; his pick is carted and learned');
  {
    const ph123 = require('../src/core/partHunt');
    const cq = require('../src/core/choiceQueue');
    const huntWas = ph123.hunt;
    const completeWas = ph123.completeNumber;
    ph123.completeNumber = async () => ({ status: 'nothing', candidates: [], rounds: [] });
    ph123.hunt = async ({ phrase }) =>
      /76G Disc/.test(phrase)
        ? { status: 'options', candidates: [{ partNo: '55311M76G31', name: 'Brake Disc | Alto' }, { partNo: '55311M76G21', name: 'Brake Disc | Alto K10' }], rounds: [] }
        : /12620M86J20/.test(phrase)
          ? { status: 'options', candidates: [{ partNo: '12620M86J30', name: 'Flywheel' }, { partNo: '12620M86J10', name: 'Flywheel' }], rounds: [] }
          : { status: 'nothing', candidates: [], rounds: [] };
    portal.setMockStock([
      { part_no: '12911M74L00', name: 'Piston Ring', quantity: 9, price: 144, mrp: 160, vendor: 'K' },
      { part_no: '55311M76G21', name: 'Brake Disc | Alto K10', quantity: 4, price: 900, mrp: 1000, vendor: 'K' },
      { part_no: '55311M76G31', name: 'Brake Disc | Alto', quantity: 4, price: 900, mrp: 1000, vendor: 'K' },
      { part_no: '12620M86J30', name: 'Flywheel', quantity: 2, price: 1800, mrp: 2000, vendor: 'K' },
    ]);
    const P = '919000001231';
    const say = async (body) => {
      customer.transport.outbox.length = 0;
      await dm(customer, P, body);
      return sent(customer);
    };
    try {
      // Founder, 10 Oct: a line the bot cannot decide goes to Prateek Sir with
      // its options to tap — "Prateek only" — and his pick is carted and learned.
      // Founder, 13 Oct: two or more unclear lines of one order go to him in
      // ONE message (26 questions in 35 seconds had flooded him), answered in
      // one reply — "1b 2 no"; the order waits for all of it.
      const a = await say('12911M74L00 8\n76G-Disc Rotor 2\n12620M86J20 1');
      check('the list says the unclear lines went to Prateek Sir', /Prateek Sir/.test(a) && /76G-Disc Rotor x2/.test(a) && /12620M86J20/.test(a), a);
      const toHim = customer.transport.outbox.filter((o) => o.to === store.normPhone(config.escalationNumber) || o.to === config.escalationNumber);
      const grouped = toHim.filter((o) => /parts to confirm/.test(o.text || ''));
      check('...as ONE message to him with both lines and their options', grouped.length === 1 && /76G-Disc Rotor/.test(grouped[0].text) && /12620M86J20/.test(grouped[0].text) && /a\) 55311M76G31/.test(grouped[0].text) && /b\) 55311M76G21/.test(grouped[0].text) && !toHim.some((o) => o.choices), JSON.stringify(toHim.map((o) => (o.text || '').slice(0, 60))));
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ from: config.escalationNumber, chatId: 'sim-' + config.escalationNumber, isGroup: false, body: '1b 2 no', mediaType: 'chat' });
      const result = customer.transport.outbox.filter((o) => o.to === 'sim-' + P || o.to === P).map((o) => o.text || '').join('\n');
      const d = orders.findDraft('sim-' + P);
      check('his one reply "1b 2 no" brings the whole order, searched again: his pick in the cart', d && d.lines.some((l) => l.partNo === '55311M76G21') && d.lines.some((l) => l.partNo === '12911M74L00'), JSON.stringify(d && d.lines.map((l) => l.partNo)));
      check('...said in their chat with what he said is not available', /55311M76G21/.test(result) && /Not available|Available nahi/.test(result) && /12620M86J20/.test(result), result);
      check('...and is learned for next time', knowledge.lookupAlias('76G-Disc Rotor') === '55311M76G21');
      check('the one-by-one queue is not used any more', !cq.get('sim-' + P));
      check('"sab 1st" takes the first option for all the rest', (cq.start('x123', [{ asked: 'a', top: [{ partNo: 'A1' }, { partNo: 'A2' }] }, { asked: 'b', top: [{ partNo: 'B1' }] }]), cq.settle('x123', cq.read('x123', 'sab 1st')).map((p) => p.partNo).join(',') === 'A1,B1'));
    } finally {
      ph123.hunt = huntWas;
      ph123.completeNumber = completeWas;
      orders.clearDraft && orders.clearDraft('sim-' + P);
      cq.clear('sim-' + P);
      cq.clear('x123');
      portal.setMockStock([]);
    }
  }
  // 8 Oct, live, Alam: "544569100110C7 x10 — Rs.1202" read as ten for 1202.
  console.log('\n[124] more than one piece: the price per piece and the line total');
  {
    const av = require('../src/core/availability');
    check('x10 at Rs.1202 says /pc and the total', av.priceOf({ qty: 10, rate: 1202, mrp: 1500, discountPercent: 20, pricedForCustomer: true }) === ' — Rs.1202/pc (MRP Rs.1500 - 20% discount) · 10 pcs = Rs.12,020');
    check('one piece is unchanged', av.priceOf({ qty: 1, rate: 1202, mrp: 1500, discountPercent: 20, pricedForCustomer: true }) === ' — Rs.1202 (MRP Rs.1500 - 20% discount)');
    check('MRP only, x3: per piece and total', av.priceOf({ qty: 3, mrp: 500 }) === ' — MRP Rs.500/pc · 3 pcs = Rs.1,500');
    check('the grouped list shows the total too', /→ \*₹1,202\*\/pc · total \*₹12,020\*/.test(av.groupedList([{ partNo: 'X1', qty: 10, rate: 1202, mrp: 1500, discountPercent: 20, pricedForCustomer: true, source: 'portal' }], 'x').text));
    check('the staff agent may repeat the desk\'s total', require('../src/agent/staff')._inventedFigure('544569100110C7 x10 — Rs.1202/pc · 10 pcs = Rs.12,020', ['544569100110C7 x10 — Rs.1202/pc (MRP Rs.1500 - 20% discount) · 10 pcs = Rs.12,020 - hai'], 'x') === null);
  }
  // 8 Oct, live (Alam): an open account form ate his "YES" to the parts he had
  // just sent, and refused SAI CAR ACCESSORIES' number four times.
  console.log('\n[125] an open account form never holds an agent\'s order hostage');
  {
    const cc = require('../src/core/customerCreate');
    const vo = require('../src/core/voiceOrder');
    const S = '919000001251';
    config.salesTeamNumbers.push(S);
    const chat = 'sim-' + S;
    cc.cancel(chat);
    cc.start(chat, S, (en, hi) => hi || en, { forSomeoneElse: true });
    portal.setMockStock([{ part_no: '544569100110C7', name: 'Cover', quantity: 20, price: 1202, mrp: 1500, vendor: 'K' }]);
    portal.setMockCustomers([{ id: 7712, name: 'SAI CAR ACCESSORIES', phone: '9899657278', home_branch_dealer: 23 }]);
    portal._setMockDuplicates([{ phone: '919899657278', name: 'SAI CAR ACCESSORIES' }]);
    const say = async (body) => {
      customer.transport.outbox.length = 0;
      await dm(customer, S, body);
      return sent(customer);
    };
    try {
      check('the form is open, asking for the customer\'s number', Boolean(cc.pending(chat)));
      const a = await say('9899657278');
      check('the customer\'s number that is already a customer closes the form', !cc.pending(chat), a);
      check('...says so, and the agent is now ordering for SAI CAR ACCESSORIES', /SAI CAR ACCESSORIES pehle se hamara customer hai/.test(a) && /Ab order \*SAI CAR ACCESSORIES\* ke liye/.test(a), a);
      check('...which is the customer picked for the order', ((require('../src/core/salesOrder').activeCustomer(chat) || {}).name || '') === 'SAI CAR ACCESSORIES');
      // A yes waiting on parts, with a form open, goes to the parts.
      require('../src/core/salesOrder').clear(chat);
      cc.start(chat, S, (en, hi) => hi || en, { forSomeoneElse: true });
      vo.remember(chat, [{ item: '544569100110C7', qty: 10 }], '544569100110C7 10', 'text');
      const waiting = Boolean(vo.get(chat));
      if (waiting) {
        await say('YES');
        check('with parts waiting for a yes, "YES" is not taken by the form', Boolean(cc.pending(chat)) && !vo.get(chat));
      } else {
        check('voiceOrder can hold lines for the test', false, 'no vo.hold');
      }
    } finally {
      cc.cancel(chat);
      vo.clear && vo.clear(chat);
      portal._setMockDuplicates([]);
      portal.setMockStock([]);
      portal.setMockCustomers([]);
    }
  }
  // 8 Oct, live (Ronak): his "yes" to "Ye do parts order mein add karne
  // hain?" for Samrat Motors was taken as the OK for ORD-1104 (Puneet Motors),
  // asked 15 hours earlier.
  console.log('\n[126] a bare yes confirms a waiting order only when that is the question on screen');
  {
    const CUST = '919000001261';
    const chat = 'sim-' + CUST;
    const make = (id) => {
      const o = {
        id, chatId: chat, status: 'draft', createdAt: new Date().toISOString(),
        portalCustomer: { buyerId: 1, branchId: 23, name: 'Puneet Test', canConfirm: true, canAnalyze: true },
        lines: [{ item: 'BP-1001', partNo: 'BP-1001', name: 'Brake Pad', qty: 2, available: 40, source: 'portal', price: 450, rate: 450, vendors: [{ name: 'Northend', dealerId: 23, qty: 40, price: 450, mrp: 600 }] }],
      };
      store.orders().push(o);
      return o;
    };
    portal.setMockStock([{ part_no: 'BP-1001', name: 'Brake Pad', quantity: 40, price: 450, mrp: 600, vendor: 'Northend' }]);
    const say = (body, extra = {}) => customer.transport.injectIncoming({ id: 'wamid.c126-' + Math.random(), from: CUST, chatId: chat, isGroup: false, body, mediaType: 'text', ...extra });
    const o1 = make('ORD-T1261');
    await customer.requestOrderApproval(o1);
    const askId = (customer.transport.outbox.filter((o) => String(o.to).includes(CUST)).slice(-1)[0] || {}).id || null;
    // The bot says something else in this chat after asking.
    require('../src/core/conversation').record(chat, 'us', 'Ye do parts order mein add karne hain? 41601M76M00 x1');
    { const tt = require('../src/core/conversation').turns(chat); tt[tt.length - 1].at = Date.now() + 60000; }
    await say('yes');
    check('a "yes" after the bot has asked something else is not the OK for the waiting order', o1.status === 'approval' && !o1.soNumber, JSON.stringify({ s: o1.status }));
    if (askId) {
      await say('ok', { contextId: askId });
      check('...a swipe-reply onto the confirmation still confirms it', o1.status === 'confirmed' && Boolean(o1.soNumber), JSON.stringify({ s: o1.status }));
    }
    require('../src/core/conversation').clear(chat);
    const o2 = make('ORD-T1262');
    await customer.requestOrderApproval(o2);
    await say('ok');
    check('a plain "ok" right after the confirmation still punches it', o2.status === 'confirmed' && Boolean(o2.soNumber), JSON.stringify({ s: o2.status }));
    portal.setMockStock([]);
  }
  // 8 Oct, live (Bhupendra): "CT001 GREEN" was cut to "CT001" — 35 other parts.
  console.log('\n[127] a catalogue number with a space in it is used whole');
  {
    const idx = require('../src/core/parts');
    const was = idx.exactNumbers;
    idx.exactNumbers = async (xs) => new Map((xs || []).filter((x) => /CT001\s*GREEN/i.test(x)).map(() => ['CT001GREEN', 'CT001 GREEN']));
    portal.setMockStock([
      { part_no: 'CT001 GREEN', name: 'Coolant | Green 1 Ltr', quantity: 30, price: 180, mrp: 250, vendor: 'K' },
      { part_no: 'CT001000', name: 'ACTUATOR ASSEMBLY CLUTCH', quantity: 2, price: 900, mrp: 1000, vendor: 'K' },
    ]);
    try {
      const l = (await require('../src/core/availability').resolve([{ item: 'CT001 GREEN', qty: 1 }], null))[0];
      check('"CT001 GREEN" is checked as CT001 GREEN, and found', l && l.partNo === 'CT001 GREEN' && l.source !== 'unidentified', JSON.stringify(l && { p: l.partNo, s: l.source }));
      customer.transport.outbox.length = 0;
      await dm(customer, '919000001271', 'CT001 GREEN 2\n16510M65L10 1\nCT001000 1');
      const out = sent(customer);
      check('...in a list too: not cut to CT001', /CT001 GREEN/.test(out) && !/1\. \*CT001\*/.test(out), out);
    } finally {
      idx.exactNumbers = was;
      portal.setMockStock([]);
    }
  }
  // Founder, 8 Oct: "measure the cost of LLM calls and the number of LLM calls
  // ... use the litellm library ... make function in python".
  console.log('\n[128] every LLM call is counted and priced (LiteLLM, in Python)');
  {
    const u = require('../src/core/llmUsage');
    const pong = await u.ping();
    check('the Python cost helper answers', pong && pong.ok === true, JSON.stringify(pong));
    const p = await u.price('gemini-3.5-flash-lite', 10000, 500);
    check('a call is priced: 10,000 tokens in + 500 out, by LiteLLM or the LLM_PRICES table', p.costUsd > 0 && /litellm|fallback/.test(p.pricedBy), JSON.stringify(p));
    const t = await u.countTokens('gemini-3.5-flash-lite', 'You are Prateek, the Cartrends sales assistant.');
    check('tokens of a text are counted', t.tokens > 5, JSON.stringify(t));
    const rows = [];
    u._setSinkForTests((r) => rows.push(r));
    try {
      u.record({ feature: 'web search', model: 'gemini-3.5-flash-lite', ...u.fromGemini({ usageMetadata: { promptTokenCount: 812, candidatesTokenCount: 40, thoughtsTokenCount: 10 } }), ms: 900 });
      const cb = u.langchainCallback('customer agent', 'gemini-3.5-flash-lite');
      cb.handleChatModelStart({}, [], 'run1');
      cb.handleLLMEnd({ generations: [[{ message: { usage_metadata: { input_tokens: 9100, output_tokens: 120 } } }]] }, 'run1');
      check('a direct Gemini call is recorded with Google\'s token counts', rows[0] && rows[0].feature === 'web search' && rows[0].inputTokens === 812 && rows[0].outputTokens === 50);
      check('an agent model call is recorded through the LangChain callback', rows[1] && rows[1].feature === 'customer agent' && rows[1].inputTokens === 9100 && rows[1].outputTokens === 120);
      const agg = u._aggregate([{ at: new Date().toISOString(), feature: 'a', inputTokens: 10, outputTokens: 2, costUsd: 0.5, ok: true }, { at: new Date().toISOString(), feature: 'a', inputTokens: 5, outputTokens: 1, costUsd: 0.25, ok: false }]);
      check('the report counts calls, failures, tokens and cost', agg.totals.calls === 2 && agg.totals.failed === 1 && agg.totals.inputTokens === 15 && agg.totals.costUsd === 0.75 && agg.byFeature[0].calls === 2);
    } finally {
      u._setSinkForTests(null);
    }
    const ps = await u.promptSizes();
    check('the system prompts are measured in tokens', ps.prompts.length >= 3 && ps.prompts[0].tokens > 1000 && ps.totalTokens > 5000, JSON.stringify(ps.prompts.map((x) => [x.name, x.tokens])));
  }
  // Founder, 8 Oct: "if discount created by ronak then why it say discount
  // created by admin_bot on dealer portal ... i want agent name".
  console.log('\n[129] a discount rule is created on the agent\'s own portal login');
  {
    const dp129 = config.dealerPortal;
    const was = dp129.staffLogins;
    dp129.staffLogins = { ...(was || {}), 9217030415: { username: 'ronak_sales', password: 'x', userId: 1227 } };
    try {
      const made = await portal.createDiscountRule({ rule_type: 'BRAND', brand: 'MARUTI', discount_mode: 'percent', discount_value: 10, rule_name: 'T129' }, { by: '919217030415' });
      check('a rule Ronak set up goes in on ronak_sales, not admin_bot', made && made.requested_by_username === 'ronak_sales', JSON.stringify(made));
      const other = await portal.createDiscountRule({ rule_type: 'BRAND', brand: 'MARUTI', discount_mode: 'percent', discount_value: 10, rule_name: 'T129b' }, { by: '919000000000' });
      check('an agent with no portal login of his own: the admin login, as before', other && !other.requested_by_username);
    } finally {
      dp129.staffLogins = was;
    }
  }
  // 8 Oct, live (Surendra): Suraj Mal Hanuman Sahai's discount was refused —
  // "2 dealer records share Odoo partner 2115 (7441, 7442)" — the same shop twice.
  console.log('\n[130] two dealer records that are one shop are one customer for a discount');
  {
    const one = portal._oneShop;
    const shop = [
      { dealer_id: '7442', dealer_name: 'Surajmal Hanumansahay', dealer_contact: '9352646831', dealer_address: 'H-42, Budhsingh Pura Pratap Nagar, Jaipur' },
      { dealer_id: '7441', dealer_name: 'Suraj Mal Hanuman Sahai', dealer_contact: '9352646831', dealer_address: 'H-42, Budhsingh Pura Pratap Nagar, Jaipur' },
    ];
    check('same phone, same address: one shop, the record named as the account (7441)', (one(shop, 'Suraj Mal Hanuman Sahai') || {}).dealer_id === '7441');
    check('...but no record named as the account: still refused, never guessed', one(shop, 'Someone Else') === null);
    check('two different shops on one partner are still refused', one([{ dealer_id: '1', dealer_contact: '9000000001', dealer_address: 'Karol Bagh' }, { dealer_id: '2', dealer_contact: '9000000002', dealer_address: 'Jaipur' }], 'x') === null);
  }
  // 8 Oct, live (Ronak): "Brand wise ya Part wise?" answered "MARUTI
  // ACCESSORIES - 30%" was asked again, four times.
  console.log('\n[131] "brand wise or part wise?" answered with the brand (and %) moves on');
  {
    const ds = require('../src/core/discountSetup');
    const cc = require('../src/core/customerCreate');
    const AG = '919000001311';
    const chat = 'sim-' + AG;
    portal._setMockBrands(['MARUTI ACCESSORIES', 'MARUTI', 'CARTRENDS']);
    const say = async (body) => {
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming({ from: AG, chatId: chat, isGroup: false, body, mediaType: 'chat' });
      return customer.transport.outbox.map((o) => o.text || '').join('\n');
    };
    const begin = async () => {
      ds.cancel(chat);
      const form = { chatId: chat, byName: 'Ronak', answers: { requestId: 'WA-D131', phone: '919000001312', name: 'MOTO SPEED', businessType: 'retailer', contactPerson: 'Iqbal', email: 'm@example.com', gstNo: '06CIYPK2053H1ZZ', city: 'Delhi', state: 'Delhi', pin: '110005', address: 'Karol Bagh' } };
      cc.park(form);
      await customer.startDiscountSetup({ chatId: chat, from: AG }, form, (text) => customer.askDiscount({ chatId: chat, from: AG }, text), (en, hi) => hi);
    };
    try {
      await begin();
      const a = await say('MARUTI ACCESSORIES - 30%');
      const st = ds.get(chat);
      check('"MARUTI ACCESSORIES - 30%": brand-wise, that brand, 30%, on to the minimum quantity', st && st.draft.kind === 'brand' && st.draft.target === 'MARUTI ACCESSORIES' && st.draft.value === 30 && /Minimum quantity/.test(a), a + ' || ' + JSON.stringify(st && st.draft));
      await begin();
      const b = await say('Brand - MARUTI ACCESSORIES');
      check('"Brand - MARUTI ACCESSORIES": the brand is kept, the % is asked', ds.get(chat).draft.target === 'MARUTI ACCESSORIES' && /kitna discount|how much discount/.test(b), b);
      await begin();
      const c = await say('Brand wise');
      check('"Brand wise" alone still asks which brand', /Kaunsa brand|Which brand/.test(c), c);
    } finally {
      ds.cancel(chat);
      portal._setMockBrands([]);
    }
  }
  // 8 Oct, live (Ronak): Chaudhary Motors is two portal accounts, 7980 and
  // 7981, same name and phone. 7981 is archived; the name search still gave
  // it, he picked it, and the punch was refused ("missing, inactive, or
  // archived"). Founder: "hide archived accounts".
  console.log('\n[131] an archived / inactive account is not offered to the agent');
  {
    const am131 = require('../src/core/agentMap');
    const so131 = require('../src/core/salesOrder');
    am131.fromRows([
      { id: 7980, name: 'Chaudhary Motors', mobile: '9560492690', odoo_partner_id: 51325, group_name: null },
      { id: 8000, name: 'Listed Motors', mobile: '9000000130', odoo_partner_id: 52000, group_name: null },
    ]);
    portal.setMockCustomers([
      { id: 7980, name: 'Chaudhary Motors', phone: '9560492690' },
      { id: 7981, name: 'Chaudhary Motors', phone: '9560492690' },
      { id: 8500, name: 'Chaudhary Motors Loni', phone: '9000000131' },
    ]);
    try {
      const f = await so131.findCustomers('Chaudhary Motors');
      const ids = f.top.map((r) => r.id).sort().join(',');
      check('the archived duplicate (not on the customer list) is not offered; the live account is', ids.includes('7980') && !ids.includes('7981'), ids);
      check('...an account opened after the list was read is still offered', ids.includes('8500'), ids);
      check('...and the hidden one is named', (f.hidden || []).map((r) => r.id).join(',') === '7981', JSON.stringify(f.hidden));
      portal.setMockCustomers([{ id: 7981, name: 'Chaudhary Motors', phone: '9560492690' }]);
      const g = await so131.findCustomers('Chaudhary Motors');
      check('only the archived one: nothing offered, and it is known why', g.total === 0 && (g.hidden || []).length === 1);
      fs.rmSync(path.join(config.dataDir, 'agent-map.json'), { force: true });
      am131._reset();
      check('no customer list read yet: nothing is hidden', am131.listed(7981) === null);
      // 9 Oct, live (Rajeev): "Gurukripa automobiles" / "Guru kripa
      // automobiles" found nobody — the portal has "Guru Kirpa Automobiles".
      portal.setMockCustomers([
        { id: 9100, name: 'Guru Kirpa Automobiles', phone: '9310691135' },
        { id: 9101, name: 'Guru Kripa Motors', phone: '9000000132' },
        { id: 9102, name: 'Guru Nanak Auto Parts', phone: '9000000133' },
      ]);
      const gk1 = await so131.findCustomers('Guru kripa automobiles');
      check('a swapped pair of letters ("kripa" for "Kirpa") still finds the customer', gk1.top.length === 1 && gk1.top[0].id === 9100, JSON.stringify(gk1.top));
      const gk2 = await so131.findCustomers('Gurukripa automobiles');
      check('...and the words run together offer the close names to pick from', gk2.top.some((r) => r.id === 9100) && !gk2.top.some((r) => r.id === 9102), JSON.stringify(gk2.top));
    } finally {
      portal.setMockCustomers([]);
      fs.rmSync(path.join(config.dataDir, 'agent-map.json'), { force: true });
      am131._reset();
    }
  }
  // 8 Oct, live (Shubham Maurya): a salesman's order with only an ETA part —
  // "SO nahi banaya" — and nothing went to the purchase bot.
  console.log('\n[132] a salesman\'s order with nothing in stock goes to the purchase bot for an ETA');
  {
    const so = require('../src/core/salesOrder');
    // Nothing goes to ProcureHub any more (founder, 31 Oct); no call is ever recorded.
    const calls = [];
    const askFirstWas = config.advanceAskFirst;
    config.advanceAskFirst = true;
    const S = '919000001321';
    config.salesTeamNumbers.push(S);
    const wasOn = config.dealerPortal.confirmEnabled;
    const selfWas = config.dealerPortal.selfConfirm;
    config.dealerPortal.confirmEnabled = true;
    portal.setMockStock([{ part_no: '45201M76T01', name: 'Tie Rod End', quantity: 0, price: 1953, mrp: 2170, vendor: 'K' }]);
    portal.setMockCustomers([{ id: 8366, name: 'Testwala Motors', phone: '9122781913', home_branch_dealer: 23 }]);
    so._resetDirectory();
    const say = async (body) => {
      customer.transport.outbox.length = 0;
      await dm(customer, S, body);
      return sent(customer);
    };
    try {
      await say('Testwala Motors ka SO bana do' + String.fromCharCode(10) + '45201M76T01 1');
      await say('haan');
      markAsked('sim-' + S);
      const asked = await say('haan');
      check('the salesman is asked separately whether to book the out-of-stock part as an advance order', /Advance order\?/.test(asked) && /45201M76T01/.test(asked) && !calls.some((c) => c.method === 'POST' && c.p === '/api/advance-orders'), asked);
      const nAdv = portal._mockAdvance().length;
      const out = await say('haan');
      // Founder, 13 Oct: an ORDER's missing parts are punched as an advance order on their yes — no vendor round.
      check('his "haan" punches the advance order on the portal at once', portal._mockAdvance().length === nAdv + 1 && /ADV-/.test(out) && !calls.some((c) => c.method === 'POST' && c.p === '/api/advance-orders'), out);
      check('...in HIS chat, not the escalation number', /Advance mein book|Booked in advance/.test(out) && !customer.transport.outbox.some((o) => /917004130460/.test(String(o.to)) && /Purchase bot/i.test(o.text || '')), out);
    } finally {
      config.advanceAskFirst = askFirstWas;
      config.dealerPortal.confirmEnabled = wasOn;
      config.dealerPortal.selfConfirm = selfWas;
      portal.setMockStock([]);
      portal.setMockCustomers([]);
    }
  }
  // 8 Oct, live (Ronak): Moto Speed's "MARUTI ACCESSORIES 30% — 30%" (rule
  // #3855, REJECTED by the Super Admin) was listed among their discount rules
  // as if they had it.
  console.log('\n[133] a rule rejected on the portal is not listed as the customer\'s discount');
  {
    const C133 = 'sim-919000001331';
    portal._setMockDiscountRules([
      { rule_id: 3855, dealer_id: 256, rule_type: 'BRAND', brand: 'MARUTI ACCESSORIES', discount_value: 30, discount_mode: 'PERCENT', approval_status: 'REJECTED', is_active: true, rule_name: 'Moto Speed MARUTI ACCESSORIES 30%' },
      { rule_id: 3856, dealer_id: 256, rule_type: 'ITEM', part_no: '990J0M999GR210', discount_value: 50.59, discount_mode: 'PERCENT', approval_status: 'PENDING', is_active: true, rule_name: 'Moto Speed 990J0M999GR210 50.59%' },
      { rule_id: 3001, dealer_id: 256, rule_type: 'BRAND', brand: 'BOSCH', discount_value: 10, discount_mode: 'PERCENT', approval_status: 'APPROVED', is_active: true, rule_name: 'Moto Speed BOSCH 10%' },
    ]);
    const ds133 = require('../src/core/discountSetup');
    try {
      let said = '';
      const st = { dealerId: 256, customer: 'Moto Speed Car Seat Covers' };
      await customer.showDiscountRules({ chatId: C133, from: '919000001331' }, st, async (x) => { said = x; }, (en, hi) => hi);
      // Founder, 8 Oct: "discount only show when it approve by super admin".
      check('the rejected 30% is shown nowhere in their rules', !/MARUTI ACCESSORIES|30%/.test(said) && st.rules.every((r) => r.id !== 3855), said);
      check('...nor the one still waiting for the Super Admin', !/990J0M999GR210|50\.59/.test(said) && st.rules.every((r) => r.id !== 3856), said);
      check('...only the approved one', st.rules.length === 1 && /1\. Moto Speed BOSCH 10% — 10%$/m.test(said), said);
    } finally {
      ds133.cancel(C133);
      portal._setMockDiscountRules([]);
    }
  }
  // Founder, 8 Oct: "if in portal discount rejected then discount not shown
  // in anywhere, discount only show when it approve by super admin". Live:
  // Moto Speed was WhatsApped about its rejected request, and the day's report
  // said "Discounts approved: 3" counting one the Super Admin had rejected.
  console.log('\n[134] a discount the Super Admin rejects reaches the agent, never the customer; the day counts only his approvals');
  {
    const dw134 = require('../src/core/discountWatch');
    const rep134 = require('../src/core/dailyApprovalReport');
    const al134 = require('../src/core/approvalLog');
    const AG134 = 'sim-919000001341';
    const CU134 = '919000001342';
    const sharedWas134 = config.sharedDir;
    config.sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoflow-134-'));
    dw134._clear();
    portal._setMockDiscountRules([
      { rule_id: 7001, dealer_id: 9, rule_type: 'BRAND', brand: 'BOSCH', discount_value: 20, discount_mode: 'PERCENT', approval_status: 'REJECTED', is_active: true, rule_name: 'Rej Motors BOSCH 20% (by Ronak)' },
      { rule_id: 7002, dealer_id: 9, rule_type: 'BRAND', brand: 'MINDA', discount_value: 5, discount_mode: 'PERCENT', approval_status: 'APPROVED', is_active: true, rule_name: 'Rej Motors MINDA 5% (by Ronak)' },
    ]);
    try {
      for (const [id, rule] of [['DSC-T134', 7001], ['DSC-T13B', 7002], ['DSC-T13C', 7003]]) al134.record({ kind: 'discount', id, event: 'approved', by: 'Arun Sir', customer: 'Rej Motors', detail: `approved on WhatsApp; rule #${rule} on the portal for the Super Admin` });
      dw134.watch(7001, { chatId: AG134, name: 'Rej Motors BOSCH 20% (by Ronak)', customerPhone: CU134, customerName: 'Rej Motors', requestId: 'DSC-T134' });
      dw134.watch(7002, { chatId: AG134, name: 'Rej Motors MINDA 5% (by Ronak)', customerPhone: CU134, customerName: 'Rej Motors', requestId: 'DSC-T13B' });
      customer.transport.outbox.length = 0;
      await dw134.checkOnce(customer);
      const toCust = customer.transport.outbox.filter((o) => String(o.to).includes(CU134)).map((o) => o.text || '').join('\n');
      const toAgent = customer.transport.outbox.filter((o) => o.to === AG134).map((o) => o.text || '').join('\n');
      check('the Super Admin\'s rejection reaches the agent', /reject/i.test(toAgent) && /BOSCH 20%/.test(toAgent), toAgent);
      check('...and never the customer, who hears only of the approved one', !/BOSCH|20%|approve nahi|could not be approved/i.test(toCust) && /MINDA/.test(toCust) && /5%/.test(toCust), toCust);
      const r134 = rep134.build();
      check('the day\'s report counts only what the Super Admin approved', /Discounts approved by the Super Admin: 1, rejected 1, waiting for the Super Admin 1/.test(r134.summary), r134.summary);
    } finally {
      dw134._clear();
      portal._setMockDiscountRules([]);
      config.sharedDir = sharedWas134;
    }
  }
  // 8 Oct, live (Bhupendra, Kwality Motors): "Final" reached the desk as the
  // same line again (P001061 x8 became x16); "8 order krdo" under "Ye order
  // punch kar dun?" was read as nothing, and the chat layer said "8 pieces ka
  // order punch kar diya hai" — nothing was punched (ORD-1124).
  console.log('\n[135] an order is only ever said to be punched when it was; "8 order krdo" punches the 8');
  {
    const st135 = require('../src/core/smallTalk');
    check('small talk may not say an order was punched', /done/.test(st135.fenceFails('Theek hai Bhupendra ji, 8 pieces ka order punch kar diya hai.', 'x') || ''));
    check('...nor booked, placed or cancelled', ['Order place ho gaya hai', 'I have placed your order', 'order cancel kar diya', 'booking ho gayi'].every((s) => st135.fenceFails(s, 'x')));
    check('...but may ask about it', st135.fenceFails('Kya main ye order punch kar dun?', 'x') === null && st135.fenceFails('Ji Bhupendra ji, aur koi kaam ho toh batayiye!', 'x') === null);
    check('"order krdo" / "kr do" is a yes like "kar do"', ['order krdo', 'punch kr do', 'krdo'].every((s) => ai.CONFIRM_RE.test(s)));

    const C135 = '919000001351';
    const chat135 = 'sim-' + C135;
    portal.setMockStock([{ part_no: 'P001061', name: 'Test Part', quantity: 8, price: 195, mrp: 200, vendor: 'K' }]);
    const said135 = [];
    const desk135 = (body) => customer.handleMessage({ id: 'wamid.d135-' + Math.random(), from: C135, chatId: chat135, isGroup: false, body, hasMedia: false, mediaType: 'chat', _desk: true, _capture: (x) => said135.push(x) });
    try {
      await desk135('P001061 8');
      const d1 = orders.findDraft(chat135);
      check('(the line is in the cart)', d1 && d1.lines.length === 1 && d1.lines[0].qty === 8, JSON.stringify(d1 && d1.lines.map((l) => [l.partNo, l.qty])));
      said135.length = 0;
      await desk135('P001061 8');
      const d2 = orders.findDraft(chat135);
      check('the staff assistant sending the same line again does not double it', d2.lines[0].qty === 8, String(d2.lines[0].qty));
      check('...the cart is shown and the punch asked', /punch kar dun|place this order/i.test(said135.join('\n')), said135.join(' || '));

      // 16 asked, 8 in stock, the punch asked: "5 order krdo" is a change, "8 order krdo" a yes.
      d2.lines[0].qty = 16;
      d2.lines[0].available = 8;
      d2.lines[0].source = 'portal';
      d2.portalCustomer = { buyerId: 1, name: 'Kwality Test', branchId: 23 };
      d2.confirmAskedAt = new Date().toISOString();
      store.save();
      const confWas135 = orders.confirm;
      let punched135 = 0;
      orders.confirm = async () => {
        punched135++;
        return { soNumber: 'SO-135', placed: [{ soNumber: 'SO-135' }], punchedLines: [{ partNo: 'P001061', qty: 8 }], skipped: [], short: [{ partNo: 'P001061', asked: 16, punched: 8 }] };
      };
      try {
        await dm(customer, C135, '5 order krdo');
        check('"5 order krdo" (not what the punch would send) does not punch', punched135 === 0);
        orders.findDraft(chat135).confirmAskedAt = new Date().toISOString();
        customer.transport.outbox.length = 0;
        await dm(customer, C135, '8 order krdo');
        const out135 = customer.transport.outbox.filter((o) => o.to === chat135).map((o) => o.text || '').join('\n');
        check('"8 order krdo" under the ask punches the 8 in stock', punched135 === 1 && /SO-135/.test(out135), out135);
      } finally {
        orders.confirm = confWas135;
      }
    } finally {
      const left = orders.findDraft(chat135);
      if (left) orders.cancel(left);
      portal.setMockStock([]);
    }
  }
  // 8 Oct, live (Shubham Maurya): "order cancel karna hai ya koi part
  // hatana hai?", the cart rebuilt, "Order finalize karein?" — his "Ha"
  // cancelled ORD-1135.
  console.log('\n[133] a cancel question overtaken by later messages does not take a later "Ha"');
  {
    const C = '919000001331';
    const chat = 'sim-' + C;
    portal.setMockStock([{ part_no: '16510M65L10', name: 'Oil Filter', quantity: 20, price: 100, mrp: 120, vendor: 'K' }]);
    const say = async (body) => {
      customer.transport.outbox.length = 0;
      await dm(customer, C, body);
      return sent(customer);
    };
    try {
      await say('16510M65L10 2');
      const q = await say('rehne do');
      check('the cancel question is asked', /Poora order cancel kar dun|Cancel the whole order/.test(q), q);
      // The bot says something else in this chat afterwards.
      require('../src/core/conversation').record(chat, 'us', 'Order finalize karein?');
      { const tt = require('../src/core/conversation').turns(chat); tt[tt.length - 1].at = Date.now() + 60000; }
      await say('Ha');
      const d = orders.findDraft(chat);
      check('...a later "Ha" does not cancel the order', Boolean(d) && d.status !== 'cancelled', JSON.stringify(d && d.status));
      require('../src/core/conversation').clear(chat);
      await say('16510M65L10 2');
      const q2 = await say('rehne do');
      const r2 = await say('haan');
      check('...while it IS the question on screen, "haan" still cancels', /cancel kar diya|cancelled/.test(r2) && !orders.findDraft(chat), q2 + ' || ' + r2);
    } finally {
      const d = orders.findDraft(chat);
      if (d) orders.cancel(d);
      portal.setMockStock([]);
    }
  }
  // 8 Oct, live (Shubham Maurya): "phirse cart bnao" was answered "cart clear
  // kar di hai" and nothing was cleared — the next part went onto the old line.
  console.log('\n[134] "phirse cart bnao" really clears the cart');
  {
    const C = '919000001341';
    const chat = 'sim-' + C;
    portal.setMockStock([{ part_no: '16510M65L10', name: 'Oil Filter', quantity: 20, price: 100, mrp: 120, vendor: 'K' }]);
    const say = async (body) => {
      customer.transport.outbox.length = 0;
      await dm(customer, C, body);
      return sent(customer);
    };
    try {
      await say('16510M65L10 1');
      const old = orders.findDraft(chat);
      const r = await say('phirse cart bnao');
      check('the old cart is cleared, and said so with its number', old && old.status === 'cancelled' && !orders.findDraft(chat) && new RegExp(old.id).test(r), r);
      await say('16510M65L10 1');
      const d = orders.findDraft(chat);
      check('...the part sent next is x1 in a new cart, not x2 on the old one', d && d.id !== old.id && d.lines.length === 1 && d.lines[0].qty === 1, JSON.stringify(d && d.lines.map((l) => l.qty)));
    } finally {
      const d = orders.findDraft(chat);
      if (d) orders.cancel(d);
      portal.setMockStock([]);
    }
  }
  // Founder, 9 Oct: "make the agent fully agentic no regex or deterministic
  // code used". A salesman's order is taken by the staff assistant's own tools
  // (agent/tools/staffOrders): the model decides, the tools only do. Called
  // here the way the model calls them, without a model.
  console.log('\n[136] the staff assistant takes an order with its own tools');
  {
    const so136 = require('../src/core/salesOrder');
    const st136 = require('../src/agent/staff');
    const tools136 = require('../src/agent/tools/staffOrders');
    const envWas136 = process.env.STAFF_AGENT_TOOLS;
    process.env.STAFF_AGENT_TOOLS = '9000001360,9000001369';
    check('the order tools are on only for the numbers named', st136._orderToolsFor('919000001360') === true && st136._orderToolsFor('919000001361') === false);
    process.env.STAFF_AGENT_TOOLS = 'true';
    check('...or for everyone', st136._orderToolsFor('919000001361') === true);
    process.env.STAFF_AGENT_TOOLS = envWas136 === undefined ? '' : envWas136;

    const S136 = '919000001360';
    const chat136 = 'sim-' + S136;
    portal.setMockCustomers([{ id: 1361, name: 'Tool Motors', phone: '9000001361', gst_no: '07AAAAA1361A1Z5', address: 'Delhi', credit_limit: '50000.00', credit_days: 1, balance: '0' }]);
    portal.setMockStock([{ part_no: 'P001061', name: 'Test Part', quantity: 8, price: 195, mrp: 200, vendor: 'K' }]);
    so136.clear(chat136);
    const etaWas136 = customer.offerEta;
    const holdWas136 = customer.holdForPayment;
    const confWas136 = orders.confirm;
    let etaArgs136 = null;
    customer.offerEta = async (order, res, so) => {
      etaArgs136 = { res, so };
      return null;
    };
    customer.holdForPayment = async () => null;
    orders.confirm = async (order) => {
      order.status = 'confirmed';
      order.soNumber = 'SO-136';
      return { soNumber: 'SO-136', placed: [{ soNumber: 'SO-136' }], skipped: [], short: [{ partNo: 'P001061', asked: 16, punched: 8 }], punchedLines: [{ partNo: 'P001061', qty: 8 }] };
    };
    const cfg136 = { configurable: { chatId: chat136, phone: S136, bot: customer } };
    const call = async (tl, input) => JSON.parse(await tl.invoke(input, cfg136));
    const byName = (n) => tools136.TOOLS.find((x) => x.name === n) || (tools136._retired || []).find((x) => x.name === n);
    try {
      const noOne = await call(byName('add_to_order'), { items: [{ partNumber: 'P001061', qty: 1 }] });
      check('nothing goes in a cart before a customer is chosen', /no customer is chosen/.test(noOne.error || ''), JSON.stringify(noOne));
      const f = await call(byName('find_customer'), { name: 'Tool Motors' });
      check('find_customer finds the account and chooses nothing', f.found === 1 && f.customers[0].accountId === 1361 && !so136.activeCustomer(chat136), JSON.stringify(f));
      const u = await call(byName('use_customer'), { accountId: 1361 });
      check('use_customer makes it the customer the cart is for', u.customer && u.customer.accountId === 1361 && Boolean(so136.activeCustomer(chat136)), JSON.stringify(u).slice(0, 200));
      check('...an account not in the last search is refused', /find_customer first/.test((await call(byName('use_customer'), { accountId: 999 })).error || ''));
      const a = await call(byName('add_to_order'), { items: [{ partNumber: 'P001061', qty: 16 }] });
      const d136 = orders.findDraft(chat136);
      check('add_to_order puts it in the cart, priced for that customer', d136 && d136.lines.length === 1 && d136.lines[0].qty === 16 && d136.portalCustomer && Number(d136.portalCustomer.buyerId) === 1361, JSON.stringify(a).slice(0, 200));
      let docs136 = 0;
      const sdWas136 = customer.transport.sendDocument;
      customer.transport.sendDocument = async () => { docs136++; return 'doc'; };
      const confSoWas136 = portal.confirmSO;
      let confSo136 = [];
      portal.confirmSO = async (id) => { confSo136.push(id); return { ok: true }; };
      require('../src/core/cartDraft')._testSkip = false;
      const dr = await call(byName('place_order'), {});
      check('place_order first sends the draft SO PDF — nothing punched', dr.placed === false && dr.draftSent === true && docs136 === 1 && d136.status !== 'confirmed' && String(dr.formSays).includes('Sahi hai? (haan / nahi)'), JSON.stringify(dr));
      const n1 = await call(byName('place_order'), { answer: 'no' });
      check('...the first nahi asks what to change', n1.placed === false && /kya badalna hai/.test(n1.formSays), JSON.stringify(n1));
      const n2 = await call(byName('place_order'), { answer: 'no' });
      check('...a second nahi offers badlo / cancel', String(n2.formSays).includes('badlo / cancel'), JSON.stringify(n2));
      d136.lines[0].qty = 15;
      const blind = await call(byName('place_order'), { answer: 'yes' });
      check('...haan to a cart changed since the draft sends a new draft, punches nothing', blind.placed === false && docs136 === 2 && /Naya draft/.test(blind.formSays), JSON.stringify(blind));
      d136.lines[0].qty = 16;
      await call(byName('place_order'), {});
      const p = await call(byName('place_order'), { answer: 'yes' });
      check('...haan punches AND confirms it in one step', p.confirmed === true && confSo136.join() === 'SO-136' && /punch aur confirm ho gaya/.test(p.formSays), JSON.stringify(p));
      customer.transport.sendDocument = sdWas136;
      require('../src/core/cartDraft')._testSkip = true;
      portal.confirmSO = confSoWas136;
            check('place_order places it and says so only with the order number', p.placed === true && p.orderNumber === 'SO-136', JSON.stringify(p));
      check('...the 8 not in stock go to the purchase bot for an ETA', etaArgs136 && etaArgs136.so === 'SO-136' && etaArgs136.res.short.length === 1 && etaArgs136.res.short[0].asked === 16 && etaArgs136.res.short[0].punched === 8, JSON.stringify(etaArgs136));
      check('...punched on the salesman\'s own number', d136.punchedBy === S136, d136.punchedBy);

      // Slice 2: the chosen customer's documents, by their own tools.
      const noLedger = await call(byName('send_ledger'), {});
      check('send_ledger with no ledger to send says so — never "sent"', noLedger.sent === false && noLedger.why, JSON.stringify(noLedger));
      const ledWas136 = so136.sendLedgerPdf;
      let ledgerFor136 = null;
      so136.sendLedgerPdf = async (bot, m, row) => {
        ledgerFor136 = { chat: m.chatId, account: Number(row.id) };
        return true;
      };
      try {
        const led = await call(byName('send_ledger'), {});
        check('send_ledger sends the chosen customer\'s ledger into the salesman\'s chat', led.sent === true && ledgerFor136 && ledgerFor136.chat === chat136 && ledgerFor136.account === 1361, JSON.stringify(ledgerFor136));
      } finally {
        so136.sendLedgerPdf = ledWas136;
      }
      const inv136 = await call(byName('list_invoices'), {});
      check('list_invoices says why when it cannot read them', Array.isArray(inv136.invoices) && inv136.invoices.length === 0 && inv136.why, JSON.stringify(inv136));
      const pod136 = await call(byName('send_signed_bill'), { orderId: '999136' });
      check('send_signed_bill with no signed bill says so — never "sent"', pod136.sent === false && pod136.why, JSON.stringify(pod136));
      // Slice 3: a discount for the chosen customer, checked, previewed, sent.
      portal._setMockBrands(['MARUTI SUZUKI', 'MARUTI ACCESSORIES', 'BOSCH']);
      portal._setMockDiscountRules([]);
      const toApprWas136 = customer.discountToApprover;
      let filed136 = null;
      customer.discountToApprover = async (req) => {
        filed136 = req;
        return { ok: true, approvers: 'Arun Sir' };
      };
      try {
        const amb = await call(byName('request_discount'), { kind: 'brand', target: 'maruti', percent: 10, send: false });
        check('a brand that is several on the portal is asked about, not guessed', amb.needsChoice === 'brand' && amb.options.length >= 2 && !filed136, JSON.stringify(amb));
        const needs = await call(byName('request_discount'), { kind: 'brand', target: 'BOSCH', send: false });
        check('...with no % it asks for one', /how much/.test(needs.needs || ''), JSON.stringify(needs));
        const prev = await call(byName('request_discount'), { kind: 'brand', target: 'bosch', percent: 12, send: false });
        check('send:false previews the rule and sends nothing', /BOSCH/.test(prev.preview || '') && /12%/.test(prev.preview || '') && !filed136, JSON.stringify(prev));
        const sent = await call(byName('request_discount'), { kind: 'brand', target: 'bosch', percent: 12, send: true });
        check('send:true files it and sends it for approval — for the chosen customer', sent.sent === true && filed136 && filed136.customer === 'Tool Motors' && filed136.accountId === 1361 && filed136.rule.target === 'BOSCH' && filed136.rule.value === 12 && filed136.type === 'new', JSON.stringify(filed136 && { c: filed136.customer, a: filed136.accountId, r: filed136.rule }));
        check('...and says it is requested, not set', /not applied yet/.test(sent.note || ''), JSON.stringify(sent));
        portal._setMockDiscountRules([{ rule_id: 9136, dealer_id: 1361, rule_type: 'BRAND', brand: 'BOSCH', discount_mode: 'PERCENT', discount_value: 8, approval_status: 'APPROVED', is_active: true, rule_name: 'Tool Motors BOSCH 8%' }]);
        filed136 = null;
        const chg = await call(byName('request_discount'), { kind: 'brand', target: 'BOSCH', percent: 15, send: false });
        check('an existing rule for it is shown as a change (8% → 15%)', chg.changesExistingRule && chg.changesExistingRule.rule === 9136 && chg.changesExistingRule.from === '8%', JSON.stringify(chg));
      } finally {
        customer.discountToApprover = toApprWas136;
        portal._setMockBrands([]);
        portal._setMockDiscountRules([]);
      }

      // Slice 4: a credit note request, the reason chosen by the model.
      const cnBad = await call(byName('request_credit_note'), { reason: 'return', send: false });
      check('a credit note with no amount asks for it', /amount/.test(cnBad.needs || ''), JSON.stringify(cnBad));
      const cnPrev = await call(byName('request_credit_note'), { reason: 'damaged', note: '2 pcs tute aaye', bill: 'CT-DL-1', amount: '2 x P001061', send: false });
      check('send:false shows it and sends nothing', /Damaged/.test(cnPrev.preview || '') && /Tool Motors/.test(cnPrev.preview || ''), JSON.stringify(cnPrev));
      const subWas136 = customer.submitCreditNote;
      let cnForm136 = null;
      customer.submitCreditNote = async (m, f, reply) => {
        cnForm136 = { chat: m.chatId, f };
        require('../src/core/creditNotes').file(f, { phone: store.normPhone(m.from), name: 'Test', chatId: m.chatId });
        return reply('CNR sent');
      };
      try {
        const cnSent = await call(byName('request_credit_note'), { reason: 'damaged', note: '2 pcs tute aaye', bill: 'CT-DL-1', amount: '2 x P001061', send: true });
        check('send:true files it for the chosen customer, the reason as chosen', cnSent.sent === true && /^CNR-/.test(cnSent.requestId || '') && cnForm136 && cnForm136.f.customer.accountId === 1361 && cnForm136.f.reason.code === 'damaged' && cnForm136.chat === chat136, JSON.stringify(cnSent));
      } finally {
        customer.submitCreditNote = subWas136;
      }

      // Slice 5: an order held for payment, listed and recalled by the model's choice.
      const held136 = orders.getOrCreateDraft('sim-919000001368', '919000001368');
      orders.addLines(held136, [{ item: 'P001061', partNo: 'P001061', qty: 2, source: 'portal', available: 8, price: 195 }]);
      held136.portalCustomer = { buyerId: 1361, name: 'Tool Motors', branchId: 23 };
      held136.punchedBy = S136;
      held136.status = 'awaitingPayment';
      store.save();
      config.salesTeamNumbers.push(S136);
      let pend136;
      try {
        pend136 = await call(byName('pending_enquiries'), {});
      } finally {
        config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(S136), 1);
      }
      check('pending_enquiries lists the salesman\'s held order', (pend136.held || []).some((h) => h.order === held136.id), JSON.stringify(pend136));
      const rc0 = await call(byName('recall_enquiry'), { order: held136.id, punch: false });
      check('recall_enquiry punch:false shows today\'s stock and punches nothing', rc0.balanceClear === true && rc0.lines.length === 1 && held136.status === 'awaitingPayment', JSON.stringify(rc0));
      const prWas136 = customer.punchRecalled;
      customer.punchRecalled = async (m, id, reply) => {
        const o = store.orders().find((x) => x.id === id);
        o.status = 'confirmed';
        o.soNumber = 'SO-136R';
        return reply(id + ' placed');
      };
      try {
        const rc1 = await call(byName('recall_enquiry'), { order: held136.id, punch: true });
        check('...punch:true places it and says so with the order number', rc1.placed === true && rc1.orderNumber === 'SO-136R', JSON.stringify(rc1));
      } finally {
        customer.punchRecalled = prWas136;
      }
      check('a part\'s photo is the staff assistant\'s own tool too', Boolean(byName('shopify_image')));

      // Slice 6: a new account, the form driven by the model.
      config.salesTeamNumbers.push(S136);
      try {
        const na0 = await call(byName('new_account'), { action: 'start' });
        check('new_account starts the form and gives its first question', na0.started === true && na0.nextQuestion, JSON.stringify(na0));
        const na1 = await call(byName('new_account'), { action: 'answer', answer: '9811136000' });
        check('...each answer goes to the form, which asks the next thing', na1.inProgress === true && (na1.formSays || na1.formAsks), JSON.stringify(na1).slice(0, 200));
        const na2 = await call(byName('new_account'), { action: 'status' });
        check('...nothing is sent for approval mid-form', na2.inProgress === true && na2.sentForApproval === false, JSON.stringify(na2));
        const na3 = await call(byName('new_account'), { action: 'cancel' });
        check('...and "cancel" drops it', na3.cancelled === true && !require('../src/core/customerCreate').pending(chat136));
      } finally {
        config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(S136), 1);
      }

      // Slice 7: an approver's decision, read by the model, carried out by the desk.
      const appr136 = require('../src/agent/tools/staffApprovals');
      const aByName = (n) => appr136.TOOLS.find((x) => x.name === n);
      const openWas136 = customer.openApprovals;
      const mayWas136 = customer.mayDecide;
      const decWas136 = customer.decideDiscount;
      let decided136 = null;
      customer.openApprovals = () => ['DSC-T136', 'ORD-T136'];
      customer.mayDecide = (id) => id === 'DSC-T136';
      customer.decideDiscount = async (m, d, reply) => {
        decided136 = d;
        return reply('done ' + d.requestId);
      };
      require('../src/core/discountSetup').requests.set('DSC-T136', { id: 'DSC-T136', customer: 'Tool Motors', type: 'new', rule: { kind: 'brand', target: 'BOSCH', value: 12 }, by: 'Test Agent', at: Date.now(), status: 'pending' });
      try {
        const pa = JSON.parse(await aByName('pending_approvals').invoke({}, cfg136));
        check('pending_approvals shows only what is theirs to decide, in words', pa.waiting.length === 1 && pa.waiting[0].requestId === 'DSC-T136' && /BOSCH 12%/.test(pa.waiting[0].what), JSON.stringify(pa));
        const notMine = JSON.parse(await aByName('decide_request').invoke({ requestId: 'ORD-T136', approve: true }, cfg136));
        check('...one that is not theirs is refused', /not theirs/.test(notMine.error || '') && !decided136, JSON.stringify(notMine));
        const no = JSON.parse(await aByName('decide_request').invoke({ requestId: 'dsc-t136', approve: false, reason: 'margin kam hai' }, cfg136));
        check('decide_request carries out their NO, with the reason, through the desk', no.decided === true && decided136 && decided136.yes === false && decided136.requestId === 'DSC-T136' && decided136.why === 'margin kam hai', JSON.stringify(decided136));
      } finally {
        customer.openApprovals = openWas136;
        customer.mayDecide = mayWas136;
        customer.decideDiscount = decWas136;
        require('../src/core/discountSetup').requests.delete('DSC-T136');
      }

      so136.clear(chat136);
      check('...and nothing is sent for nobody once no customer is chosen', /no customer is chosen/.test((await call(byName('send_ledger'), {})).error || ''));
    } finally {
      customer.offerEta = etaWas136;
      customer.holdForPayment = holdWas136;
      orders.confirm = confWas136;
      const left = orders.findDraft(chat136);
      if (left) orders.cancel(left);
      so136.clear(chat136);
      portal.setMockStock([]);
      portal.setMockCustomers([]);
    }
  }
  // Founder, 9 Oct: "make the agent fully agentic". A customer's OK on an
  // order sent to them to check, and a wrong-MRP report, go to the customer
  // agent's own tools (agent/tools/customerChecks) for the customers
  // CUSTOMER_AGENT_DECIDES names — not to a pattern first.
  console.log('\n[137] the customer agent reads the order-check answer and MRP reports itself');
  {
    const ag137 = require('../src/core/agentic');
    const ck137 = require('../src/agent/tools/customerChecks');
    const C137 = '919000001370';
    const chat137 = C137 + '@cloud';
    const envWas137 = process.env.CUSTOMER_AGENT_DECIDES;
    process.env.CUSTOMER_AGENT_DECIDES = '9000001370';
    const cfg137 = { configurable: { chatId: chat137, phone: C137, bot: customer, message: { chatId: chat137, from: C137, body: 'ok' } } };
    const o137 = orders.getOrCreateDraft(chat137, C137);
    orders.addLines(o137, [{ item: 'P001061', partNo: 'P001061', qty: 2, source: 'portal', available: 8, price: 195 }]);
    o137.status = 'approval';
    o137.approvalKind = 'self';
    store.save();
    const confs137 = require('../src/core/chatState').slot('orders.selfConfirm', { maxAgeMs: 7 * 24 * 60 * 60 * 1000 });
    confs137.set(C137, { orderId: o137.id, at: Date.now(), phones: [C137], msgId: null });
    const opWas137 = customer.isOperator;
    customer.isOperator = realIsOperator;
    const decWas137 = customer.decideOrder;
    let decided137 = null;
    customer.decideOrder = async (m, d, reply) => {
      decided137 = d;
      o137.status = 'confirmed';
      o137.soNumber = 'SO-137';
      store.save();
      return reply('placed SO-137');
    };
    try {
      check('the switch names the customers the model decides for', ag137.customerDecides('919000001370') === true && ag137.customerDecides('919000001371') === false);
      const gate = await customer.handleOrderSelfConfirm({ chatId: chat137, from: C137, body: 'ok' }, async () => true, (en) => en);
      check('their "ok" is not read by the pattern for them', gate === false && !decided137 && o137.status === 'approval');
      const ans = JSON.parse(await ck137.answerOrderCheck.invoke({ yes: true }, cfg137));
      check('answer_order_check carries out their yes — placed, with the order number', ans.placed === true && ans.orderNumber === 'SO-137' && decided137 && decided137.requestId === o137.id, JSON.stringify(ans));
      const none = JSON.parse(await ck137.answerOrderCheck.invoke({ yes: true }, cfg137));
      check('...and with nothing waiting it says so, placing nothing', none.waiting === false, JSON.stringify(none));

      const mrpGate = await customer.handleMrp({ chatId: chat137, from: C137, body: 'P001061 ka MRP galat hai, box pe 210 likha hai' }, async () => true, (en) => en);
      check('a wrong-MRP report is not caught by the pattern for them', mrpGate === false);
      const rep = JSON.parse(await ck137.reportWrongMrp.invoke({ partNumber: 'P001061', whatTheySaid: 'P001061 ka MRP galat hai, box pe 210 likha hai' }, cfg137));
      check('report_wrong_mrp files it with the MRP team', rep.reported === true && /^MRP-/.test(rep.reportId || ''), JSON.stringify(rep));
      const st137 = JSON.parse(await ck137.mrpReportStatus.invoke({}, cfg137));
      check('mrp_report_status says where it stands', st137.reportId === rep.reportId && /being checked/.test(st137.status), JSON.stringify(st137));
    } finally {
      customer.decideOrder = decWas137;
      customer.isOperator = opWas137;
      process.env.CUSTOMER_AGENT_DECIDES = envWas137 === undefined ? '' : envWas137;
      confs137.delete(C137);
    }
  }
  // Founder, 9 Oct: "AI checks replies" — a second model call checks each reply
  // against what the tools did (agent/verifier); the patterns are the backup.
  console.log('\n[138] the reply check is a model call, with the patterns as backup');
  {
    const ai138 = require('../src/core/ai');
    const vf138 = require('../src/agent/verifier');
    const ag138 = require('../src/agent');
    const envWas138 = process.env.CUSTOMER_AGENT_DECIDES;
    process.env.CUSTOMER_AGENT_DECIDES = '9000001380';
    const seen138 = [];
    ai138._setModel(async (system, user) => {
      seen138.push(system === vf138.SYSTEM ? 'check' : 'other');
      const u = JSON.parse(user);
      if (system === vf138.SYSTEM) {
        const placed = (u.toolResults || []).some((x) => /"placed":true/.test(x));
        return /punch ho gaya/.test(u.reply) && !placed ? { ok: false, problem: 'it says the order is placed, and no tool placed it' } : { ok: true };
      }
      return { reply: 'Order abhi place nahi hua — "haan" bolein to punch kar dun?' };
    });
    const msg = (type, content) => ({ getType: () => type, content });
    try {
      const bad = await vf138.check('Order punch ho gaya hai ji 👍', { theyWrote: 'final', toolResults: ['{"placed":false,"why":"stock changed"}'] });
      check('a reply claiming what no tool did is stopped by the check', bad && bad.ok === false && /placed/.test(bad.problem), JSON.stringify(bad));
      const good = await vf138.check('Order punch ho gaya hai ji — SO-1', { theyWrote: 'final', toolResults: ['{"placed":true,"orderNumber":"SO-1"}'] });
      check('...and one the tools support goes', good && good.ok === true);
      const again = await vf138.rewrite('Order punch ho gaya hai ji', 'it says placed', { toolResults: ['{"placed":false}'] });
      check('a stopped reply is written again from the same facts', /nahi hua/.test(again || ''), again);
      const who138 = { chatId: '919000001380@cloud', phone: '919000001380' };
      const v1 = await ag138._checkReply('Order punch ho gaya hai ji', [msg('human', 'final'), msg('tool', '{"placed":false}')], who138);
      check('the customer agent uses the model check for the customers on the agentic path', v1 && v1.kind === 'ai_check' && seen138.includes('check'), JSON.stringify(v1));
      ai138._setModel(null);
      const v2 = await ag138._checkReply('Order place ho gaya hai ji', [msg('human', 'final'), msg('tool', '{"placed":false}')], who138);
      check('...and the patterns when no model can check', v2 && v2.kind === 'false_order', JSON.stringify(v2));
    } finally {
      ai138._setModel(null);
      process.env.CUSTOMER_AGENT_DECIDES = envWas138 === undefined ? '' : envWas138;
    }
  }
  // Founder, 9 Oct: "bulk discount setup using bot where agent select brand
  // wise or part wise and then they give excel file which has multiple
  // partwise or brand wise with discount or sale rate with minimum and max.
  // credit or quantity".
  console.log('\n[139] bulk discount from an Excel file: read, checked, one approval, one message each');
  {
    const XLSX139 = require('xlsx');
    const bd139 = require('../src/core/bulkDiscount');
    const ds139 = require('../src/core/discountSetup');
    const dw139 = require('../src/core/discountWatch');
    const A139 = '919000001391';
    const chat139 = 'sim-' + A139;
    const ARUN139 = Object.keys(config.creation.discountApprovers || {})[0] || '919773900582';
    const sheetOf = (rows) => {
      const wb = XLSX139.utils.book_new();
      XLSX139.utils.book_append_sheet(wb, XLSX139.utils.aoa_to_sheet(rows), 'S');
      return XLSX139.write(wb, { type: 'buffer', bookType: 'xlsx' }).toString('base64');
    };
    const sendFile = (b64, name) => customer.transport.injectIncoming({ id: 'wamid.f139-' + Math.random(), from: A139, chatId: chat139, isGroup: false, body: '', hasMedia: true, mediaBase64: b64, mediaMime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', fileName: name, mediaType: 'document' });
    const say139 = (from, chat, body) => customer.transport.injectIncoming({ id: 'wamid.t139-' + Math.random(), from, chatId: chat, isGroup: false, body, hasMedia: false, mediaType: 'chat' });
    const outTo = (pred) => customer.transport.outbox.filter((o) => pred(String(o.to))).map((o) => o.text || '').join('\n');
    config.salesTeamNumbers.push(A139);
    const opWas139 = customer.isOperator;
    customer.isOperator = realIsOperator;
    portal._setMockBrands(['BOSCH', 'MINDA', 'MARUTI SUZUKI']);
    portal._setMockDiscountRules([]);
    dw139._clear();
    try {
      // The setup at the brand question, for Bulk Motors (account 1391).
      ds139.save(chat139, { mode: 'change', step: 'target', draft: { kind: 'brand' }, count: 0, setBy: 'Test Agent', customer: 'Bulk Motors', accountId: 1391, dealerId: 1391, odooPartnerId: null, lookedUpRow: { id: 1391, name: 'Bulk Motors', phone: '9000001392' } });
      customer.transport.outbox.length = 0;
      await say139(A139, chat139, 'format');
      check('"format" sends the template', customer.transport.outbox.some((o) => String(o.to).includes(A139) && /Discount template/.test(String(o.filename || ''))), JSON.stringify(customer.transport.outbox.map((o) => o.filename || o.text || '').slice(0, 3)));

      customer.transport.outbox.length = 0;
      await sendFile(sheetOf([['Brand', 'Discount %', 'Min Qty', 'Max Qty', 'Min Amount', 'Max Amount', 'Valid Days'], ['BOSCH', 12, 1, '', '', '', ''], ['MINDA', 8, 5, 100, '', '', 90], ['NOTABRAND', 5, '', '', '', '', ''], ['BOSCH', 10, '', '', '', '', '']]), 'disc.xlsx');
      const sum = outTo((to) => to === chat139);
      const st139 = ds139.get(chat139);
      check('the file is read and every row checked: 2 ready', st139 && st139.step === 'bulkConfirm' && st139.bulk.ok.length === 2, sum);
      check('...a brand not on the portal and a repeated row are shown as NOT taken, with why', /NOTABRAND/.test(sum) && /not a brand/.test(sum) && /already in this sheet/.test(sum), sum);
      check('...MINDA with its min qty, max qty and days', st139.bulk.ok.some((x) => x.d.target === 'MINDA' && x.d.value === 8 && x.d.minQty === 5 && x.d.maxQty === 100 && x.d.days === 90));
      check('...and nothing is sent before the yes', !outTo((to) => to.includes(ARUN139)), outTo((to) => to.includes(ARUN139)));

      customer.transport.outbox.length = 0;
      await say139(A139, chat139, 'haan');
      const toArun = outTo((to) => to.includes(ARUN139));
      const dsb = (toArun.match(/DSB-[A-Z0-9]{4}/) || [])[0];
      check('the yes sends ONE bulk approval to the approver', Boolean(dsb) && (toArun.match(/Bulk discount/g) || []).length === 1 && /BOSCH — 12%/.test(toArun) && /MINDA — 8%/.test(toArun), toArun);
      const batch139 = bd139.get(dsb);
      check('...two discount requests are filed under that batch', batch139 && batch139.requestIds.length === 2 && batch139.requestIds.every((id) => (ds139.find(id) || {}).batchId === dsb));
      const open139 = customer.openApprovals();
      check('...waiting as one decision, not two', open139.includes(dsb) && !batch139.requestIds.some((id) => open139.includes(id)), JSON.stringify(open139));

      customer.transport.outbox.length = 0;
      await say139(ARUN139, 'sim-' + ARUN139, 'OK ' + dsb);
      const rules139 = await portal.listDiscountRules();
      const mine139 = rules139.filter((r) => Number(r.dealer_id) === 1391);
      check('"OK DSB-…" puts every rule on the portal for the Super Admin, named with the agent', mine139.length === 2 && mine139.every((r) => r.approval_status === 'PENDING' && / \(by Test Agent\)$/.test(r.rule_name)), JSON.stringify(mine139.map((r) => [r.brand, r.discount_value, r.approval_status, r.rule_name])));
      const toAgent = outTo((to) => to === chat139);
      check('...the agent gets ONE message for the batch', (toAgent.match(new RegExp(dsb, 'g')) || []).length === 1 && /2 rule/.test(toAgent), toAgent);
      check('...and the batch is decided', bd139.get(dsb).status === 'approved' && !customer.openApprovals().includes(dsb));

      // The Super Admin approves both: one message to the agent, one to the customer.
      for (const r of mine139) r.approval_status = 'APPROVED';
      customer.transport.outbox.length = 0;
      await dw139.checkOnce(customer);
      const agentMsgs = customer.transport.outbox.filter((o) => o.to === chat139);
      const custMsgs = customer.transport.outbox.filter((o) => String(o.to).includes('9000001392'));
      check('when the Super Admin approves them, the agent gets one message for the batch', agentMsgs.length === 1 && /2 (approved|Dealer Portal pe approve)/.test(agentMsgs[0].text), JSON.stringify(agentMsgs.map((o) => o.text)));
      check('...and the customer one message listing them', custMsgs.length === 1 && /BOSCH/.test(custMsgs[0].text) && /MINDA/.test(custMsgs[0].text), JSON.stringify(custMsgs.map((o) => o.text)));

      // THE MODEL reads a sheet that is not our template (headers of its own).
      const ai139 = require('../src/core/ai');
      ai139._setModel(async (system, user) => {
        if (system !== bd139.SYSTEM) return {};
        const u = JSON.parse(user);
        const rows = u.rows.slice(1);
        return { rules: rows.map((r) => ({ row: r.row, kind: 'brand', target: r.cells[0], percent: Number(String(r.cells[1]).replace('%', '')), minQty: r.cells[2] ? Number(r.cells[2]) : null })), skipped: [] };
      });
      try {
        const table = bd139.tableOf(Buffer.from(sheetOf([['Company', 'Disc', 'MOQ'], ['BOSCH', '15%', 3]]), 'base64'));
        const read = await bd139.readRules(table, 'brand');
        check('a sheet with its own headers is read by the model', read.by === 'model' && read.rules.length === 1 && read.rules[0].target === 'BOSCH' && read.rules[0].percent === 15 && read.rules[0].minQty === 3, JSON.stringify(read));
      } finally {
        ai139._setModel(null);
      }
    } finally {
      customer.isOperator = opWas139;
      config.salesTeamNumbers.splice(config.salesTeamNumbers.indexOf(A139), 1);
      ds139.cancel(chat139);
      portal._setMockBrands([]);
      portal._setMockDiscountRules([]);
      dw139._clear();
    }
  }
  // 9 Oct, live (Pratik): "3" under three Sea Hawk accounts reached the desk
  // as "9811122233" — the example number in the staff assistant's own
  // instructions — and he was told no such customer exists.
  console.log('\n[140] a number picked from the list goes to the desk as it is; no made-up number reaches it');
  {
    const st140 = require('../src/agent/staff');
    const conv140 = require('../src/core/conversation');
    const chat140 = 'sim-919000001401';
    conv140.record(chat140, 'us', 'Sea Hawk ke multiple accounts hain. Kaunsa?\n\n1. Sea Hawk Branch (Delhi)\n2. Sea Hawk Travels Hyderabad\n3. Sea Hawk Travels Gurgaon');
    check('"3" under a 3-line list is a pick, for the desk', st140._pickFromList(chat140, '3') === true && st140._pickFromList(chat140, '3.') === true);
    check('...a number beyond the list, or text, is not', st140._pickFromList(chat140, '7') === false && st140._pickFromList(chat140, 'Sea hawk ke lie hai') === false);
    check('the staff assistant\'s instructions carry no example mobile number', !/9811122233/.test(st140._desk.description));
    const out = JSON.parse(await st140._desk.invoke({ say: '9811122233' }, { configurable: { bot: customer, message: { chatId: chat140, from: '919000001401', body: '3' } } }));
    check('a mobile number they never gave is not passed to the desk', out.done === false && /not a number they gave/.test(out.error || ''), JSON.stringify(out));
  }
  // 19 Oct, live: WA-MVCDKX6G (Amit Auto Service Centre, state "New Delhi")
  // failed 797 times over two days while the portal punched orders, and the
  // approver was told "Dealer Portal abhi jawab nahi de raha".
  console.log('\n[141] a request the portal will not take, while it works, is not "portal down"');
  {
    const pq141 = require('../src/core/portalQueue');
    const alerts141 = [];
    const chats141 = [];
    const bot141 = { transport: { sendText: async (to, text) => alerts141.push({ to, text }), sendToChat: async (chat, text) => chats141.push(text) }, recordOutgoing: () => {} };
    let tries141 = 0;
    pq141.register('test141', async () => {
      tries141++;
      const e = new Error('Dealer Portal POST /users/customer/create -> HTTP 502');
      e.portalDown = true;
      throw e;
    });
    pq141.add({ kind: 'test141', key: 'create:WA-TEST141', chatId: 'sim-919000001411', label: 'WA-TEST141', data: { name: 'Amit Auto Service Centre' } });
    await pq141.runOnce(bot141, { force: true });
    await pq141.runOnce(bot141, { force: true });
    check('two failures while the portal works: kept, nobody told yet', tries141 === 2 && pq141.list().some((x) => x.key === 'create:WA-TEST141') && !alerts141.length);
    await pq141.runOnce(bot141, { force: true });
    check('the third: dropped, and the admins are told in plain words', !pq141.list().some((x) => x.key === 'create:WA-TEST141') && alerts141.length === config.adminNumbers.length && /Dealer Portal is working, but it will not take/.test((alerts141[0] || {}).text || ''), JSON.stringify(alerts141[0]));
    check('...with no code in it, and never "portal down"', !/502|HTTP|POST|\/users/.test((alerts141[0] || {}).text || '') && !/jawab nahi de raha/.test(chats141.join(' ')));
    check('...and whoever approved hears it plainly', /Amit Auto Service Centre.{0,2}: Dealer Portal chal raha hai, par ye request nahi le raha/.test(chats141.join(' ')), chats141.join(' | '));
  }
  // 19 Oct (founder): "queue and backoff the requests ... polling the health of
  // the dealer portal ... if the message is really important and out of the 24
  // hour then send the whatsapp template ... clear the task once it is done".
  console.log('\n[142] the task queue: health, backoff, no doubles, the result in or out of 24 hours');
  {
    const pq142 = require('../src/core/portalQueue');
    const esc142 = require('../src/core/escalation');
    const out142 = [];
    const bot142 = {
      transport: {
        sendText: async (to, text) => out142.push({ to, text }),
        sendToChat: async (chat, text) => out142.push({ chat, text }),
        sendTemplate: async (to, name) => out142.push({ to, template: name }),
      },
      recordOutgoing: () => {},
    };
    let runs142 = 0;
    let fail142 = null;
    pq142.register('test142', async () => {
      runs142++;
      if (fail142) throw fail142;
    });
    // Backoff: a job just queued waits its first minute.
    pq142.add({ kind: 'test142', key: 'test:142a', chatId: 'sim-919000001421', label: 'T-142A', data: {} });
    await pq142.runOnce(bot142);
    check('a job just queued is not sent again at once (backoff)', runs142 === 0 && pq142.list().some((x) => x.key === 'test:142a'));
    check('...the gaps grow: 1, 2, 4, 8, 15, then 30 minutes', [1, 2, 3, 4, 5, 6, 9].map((t) => pq142._backoffMs(t) / 60000).join() === '1,2,4,8,15,30,30');
    // Health: the portal down, nothing is sent; back up, the job runs and is cleared.
    const realSearch142 = portal.searchByName;
    portal.searchByName = async () => ({ error: 'down' });
    await pq142.runOnce(bot142, { force: true });
    check('the portal down (health check): nothing is sent', runs142 === 0 && pq142._health.up === false);
    portal.searchByName = realSearch142;
    await pq142.runOnce(bot142);
    check('back up: every waiting job is due at once, runs, and is cleared from the queue', runs142 === 1 && !pq142.list().some((x) => x.key === 'test:142a'));
    // The portal going down in the middle of a job: kept, with a later try.
    fail142 = Object.assign(new Error('HTTP 503'), { portalDown: true });
    pq142.add({ kind: 'test142', key: 'test:142b', chatId: 'sim-919000001421', label: 'T-142B', data: {} });
    portal.searchByName = async () => ({ error: 'down' });
    await pq142.runOnce(bot142, { force: true });
    portal.searchByName = realSearch142;
    const b142 = pq142.list().find((x) => x.key === 'test:142b');
    check('down in the middle of a job: kept, tried again later', !!b142 && b142.nextAt > Date.now() && !b142.upFails, JSON.stringify(b142));
    pq142.list().splice(pq142.list().indexOf(b142), 1);
    fail142 = null;
    // The result outside 24 hours: an important one after the template, a small one kept.
    out142.length = 0;
    const far142 = { key: 'test:142c', chatId: 'sim-919000001422', label: 'ORD-142', important: true };
    await pq142.say(bot142, far142, '✅ Aapka order punch aur confirm ho gaya — SO 2612.');
    check('outside 24 hours an important result goes after the order_update template', out142.length === 2 && out142[0].template === 'order_update' && /SO 2612/.test(out142[1].text || ''), JSON.stringify(out142));
    out142.length = 0;
    await pq142.say(bot142, { ...far142, key: 'test:142d', chatId: 'sim-919000001423' }, 'Agent mapping ho gaya.', { important: false });
    check('...a small one is kept, not sent', out142.length === 0);
    await pq142.deliverHeld(bot142, 'sim-919000001423', '919000001423');
    check('...and goes when they write', out142.length === 1 && /Agent mapping/.test(out142[0].text));
    esc142.noteInbound('919000001424');
    out142.length = 0;
    await pq142.say(bot142, { ...far142, chatId: 'sim-919000001424' }, 'Done.');
    check('inside 24 hours: the text alone, no template', out142.length === 1 && !out142[0].template);
    // No double punch: an order already on the portal is not punched again.
    const realRecent142 = portal.recentOrders;
    portal.recentOrders = async () => [{ order_id: 2611, order_date: new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().replace('Z', '123'), lines: [{ part_no: 'BP-1001' }] }];
    const o142 = { portalCustomer: { name: 'Lucky Auto Spare Parts' }, lines: [{ partNo: 'BP-1001', qty: 2, available: 5 }] };
    check('an order punched by a try whose answer was lost is found, not punched again', (await portal.punchedAlready(o142, Date.now() - 60000)) === '2611');
    {
      const was142 = portal.recentOrders;
      const line142 = (part_no, quantity) => ({ part_no, quantity });
      const when142 = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().replace('Z', '');
      const o142b = { portalCustomer: { name: 'Split Lots' }, lines: [{ partNo: 'AA-1', qty: 16, available: 16 }, { partNo: 'BB-1', qty: 2, available: 2 }] };
      portal.recentOrders = async () => [{ order_id: 3299, order_date: when142, status: 'confirmed', do_status: 'confirmed', lines: [line142('AA-1', 5), line142('AA-1', 11), line142('BB-1', 2)] }];
      check('a part on two lines of the order (two stock lots) is still found', (await portal.punchedAlready(o142b, Date.now() - 60000)) === '3299');
      portal.recentOrders = async () => [{ order_id: 3300, order_date: when142, status: 'cancelled', do_status: 'cancelled', lines: [line142('AA-1', 16), line142('BB-1', 2)] }];
      check('...a cancelled order is not taken for it', (await portal.punchedAlready(o142b, Date.now() - 60000)) === null);
      portal.recentOrders = async () => [{ order_id: 3301, order_date: when142, status: 'confirmed', do_status: 'confirmed', lines: [line142('AA-1', 16)] }];
      check('...and an order with only some of the parts is not', (await portal.punchedAlready(o142b, Date.now() - 60000)) === null);
      portal.recentOrders = was142;
    }
    check('...an older order with the same parts is not mistaken for it', (await portal.punchedAlready(o142, Date.now() + 10 * 60000)) === null);
    portal.recentOrders = realRecent142;
  }
  // 19 Oct (founder): each field agent's beat — the day's customers, with dues.
  console.log('\n[143] the beat route: the day\'s customers to the agent, dues first');
  {
    const beat143 = require('../src/core/beatRoute');
    const AG143 = '919000001431';
    const real143 = require('../src/core/beats.json');
    check('the four agents\' beats are loaded (Jaibir, Rajeev, Ashok, Bhupendra)', ['918100441316', '919217030413', '919217030422', '917303100510'].every((ph) => real143[ph] && real143[ph].customers.length > 30) && real143['917303100510'].customers.length === 145);
    check('..."On Call" and no-day rows are left out of the visits', real143['918100441316'].customers.length === 89 && real143['919217030413'].customers.length === 41);
    portal.setMockCustomers([
      { id: 14301, name: 'Shivani Motors', phone: '9911994298', balance: '55991' },
      { id: 14302, name: 'Hira Motors', phone: '9999535155', balance: '0' },
      { id: 14303, name: 'Sunny Automobiles', phone: '9810346529', balance: '23070.77' },
    ]);
    beat143._set({
      [AG143]: {
        customers: [
          { name: 'Hira Motors', phones: ['9999535155'], day: 1, area: null, address: 'Rz-1; Palam; Delhi - 110045' },
          { name: 'Shivani Motors', phones: ['9911994298'], day: 1, area: 'Dwarka, Delhi', address: 'Sec 7 Dwarka' },
          { name: 'Ravindra Auto Works', phones: ['9971249343'], day: 1, area: null, address: 'Najafgarh' },
          { name: 'Sunny Automobiles', phones: ['9810346529'], day: 1, area: null, address: 'Uttam Nagar' },
          { name: 'Tuesday Motors', phones: ['9000000000'], day: 2, area: null, address: 'X' },
        ],
      },
    });
    const msg143 = (await beat143.message(AG143, { day: 1, label: 'Monday, 19 Oct' })).join('\n');
    const pos = (n) => msg143.indexOf(n);
    check('the day\'s customers only, with the day', /Aaj ka beat — Monday, 19 Oct/.test(msg143) && /4 customer/.test(msg143) && !/Tuesday Motors/.test(msg143), msg143);
    check('...dues first, biggest first; no due next; not on the portal last', pos('Shivani') < pos('Sunny') && pos('Sunny') < pos('Hira') && pos('Hira') < pos('Ravindra'), msg143);
    check('...each due read from the portal, and the total', /Baaki: ₹55,991/.test(msg143) && /Baaki: ₹23,071/.test(msg143) && /koi baaki nahi/.test(msg143) && /₹79,062/.test(msg143), msg143);
    check('...a customer the portal does not have is said so', /Ravindra Auto Works[\s\S]*portal pe account nahi mila/.test(msg143));
    check('...with the area and a map link, and no code in it', /📍 Dwarka, Delhi/.test(msg143) && /maps\.google\.com\/\?q=/.test(msg143) && !/undefined|null|NaN/.test(msg143));
    check('a day with nobody on the beat sends nothing', (await beat143.message(AG143, { day: 0, label: 'Sunday' })).length === 0);
    // A long beat is split under WhatsApp's limit.
    beat143._set({ [AG143]: { customers: Array.from({ length: 40 }, (_, i) => ({ name: 'Garage ' + i, phones: ['90000014' + String(i).padStart(2, '0')], day: 3, area: 'Sector 17-18, Gurugram', address: 'Sector-17/18 Dividing Road Near Pasco Body Shop; Gurugram; Haryana - 122001' })) } });
    const long143 = await beat143.message(AG143, { day: 3, label: 'Wednesday' });
    check('a long beat goes in parts, each under WhatsApp\'s limit', long143.length > 1 && long143.every((c) => c.length <= 4096) && /Garage 39/.test(long143.join('')));
    // 9 am: once a day per agent.
    const out143 = [];
    const bot143 = { transport: { sendText: async (to, text) => out143.push(to), sendTemplate: async () => out143.push('template') } };
    beat143._set({ [AG143]: { customers: [{ name: 'Hira Motors', phones: ['9999535155'], day: beat143.today().day, area: null, address: 'Palam' }] } });
    await beat143.run(bot143);
    const n143 = out143.filter((x) => x === AG143).length;
    await beat143.run(bot143);
    check('9 am, outside 24 hours: only the template (asking them to write), once a day', n143 === 0 && out143.join() === 'template', JSON.stringify(out143));
    const chat143 = [];
    bot143.transport.sendToChat = async (c, text) => chat143.push(text);
    await beat143.deliverHeld(bot143, AG143 + '@cloud', AG143);
    check('...and the list goes the moment they write', chat143.length === 1 && /Aaj ka beat/.test(chat143[0]) && beat143.sentJustNow(AG143));
    require('../src/core/escalation').noteInbound(AG143);
    out143.length = 0;
    await beat143.run(bot143, { only: [AG143] });
    check('inside 24 hours the list itself goes, no template', out143.join() === AG143, JSON.stringify(out143));
    beat143._set(null);
  }
  // 19 Oct (founder): a customer who opened their own account gets an agent
  // from the dashboard, with the best agent suggested by location.
  console.log('\n[144] customers with no agent: the suggestion by location, and Save');
  {
    const aa144 = require('../src/core/agentAssign');
    const map144 = require('../src/core/agentMap');
    const team144 = aa144.team();
    check('the agents to choose from are the bot\'s sales team', team144.length >= 2 && team144.every((x) => x.name && /^\d{12}$/.test(x.phone)), JSON.stringify(team144.slice(0, 3)));
    const [A, B] = team144;
    const g = (x) => `Agent ${x.name}- ${x.phone.slice(-10)}`;
    map144.fromRows([
      { id: 14401, name: 'Near One', group_name: g(A), address: 'Najafgarh, New Delhi 110043' },
      { id: 14402, name: 'Near Two', group_name: g(A), address: 'Najafgarh 110043' },
      { id: 14403, name: 'Near Three', group_name: g(B), address: 'Najafgarh 110043' },
      { id: 14404, name: 'Same Area', group_name: g(B), address: 'Dwarka 110045' },
      { id: 14405, name: 'Same Area 2', group_name: g(B), address: 'Palam 110045' },
      { id: 14406, name: 'Unmapped Shop', group_name: null, address: 'Najafgarh 110043' },
    ]);
    const s1 = aa144.suggest({ pin: '110043' });
    check('the best agent: most customers in the same PIN, with the count', s1[0] && s1[0].phone === A.phone && s1[0].count === 2 && s1[1].phone === B.phone && s1[0].by === 'PIN 110043', JSON.stringify(s1));
    const s2 = aa144.suggest({ pin: '110047' });
    check('...no one in that PIN: the same area (first four digits)', s2[0] && s2[0].phone === B.phone && s2[0].count === 3 && /area 1100/.test(s2[0].by), JSON.stringify(s2));
    check('...nobody nearby: no suggestion, never a guess', aa144.suggest({ pin: '560001' }).length === 0);
    const r144 = await aa144.assign({ accountId: 14406, customer: 'Unmapped Shop', agentPhone: B.phone, by: 'dashboard' });
    check('Save: the agent is set in the bot at once', r144.ok && aa144.chosen(14406).phone === B.phone && map144.forAccount(14406).agent === B.name, JSON.stringify(r144));
    check('...the bot finds that agent for the customer while the portal has none', ((await require('../src/core/customerAgent').agentFor(14406, 'Unmapped Shop')) || {}).phone === B.phone);
    check('...and it stands after the next read of the portal list', map144.fromRows([{ id: 14406, name: 'Unmapped Shop', group_name: null, address: 'Najafgarh 110043' }]).byAccount[14406].agent === B.name);
    check('...only one of the bot\'s own agents can be chosen', (await aa144.assign({ accountId: 14406, agentPhone: '919999999999' })).ok === false);
    require('fs').rmSync(require('path').join(config.dataDir, 'agent-map.json'), { force: true });
    map144._reset();
  }
  // 19 Oct (founder): several options -> which one by serial number, then how many.
  console.log('\n[145] several options: the serial number first, then how many');
  {
    const po145 = require('../src/core/partOptions');
    const so145 = require('../src/agent/tools/staffOrders');
    const chat145 = 'sim-919000001451';
    po145.set(chat145, ['CNG20W501LTRPOUCH', 'CNG20W501LTRPOUCH_441']);
    check('"2", "2 wala", "option 2" are the second option; "3" or "20" are not', po145.pick(chat145, '2') === 'CNG20W501LTRPOUCH_441' && po145.pick(chat145, '2 wala') === 'CNG20W501LTRPOUCH_441' && po145.pick(chat145, 'option 2') === 'CNG20W501LTRPOUCH_441' && po145.pick(chat145, '3') === null && po145.pick(chat145, '20') === null);
    check('...asked as "Kaunsa chahiye? Serial number bhejiye (1 ya 2)."', po145.ASK(2) === 'Kaunsa chahiye? Serial number bhejiye (1 ya 2).');
    po145.clear(chat145);
    portal.setMockStock([
      { part_no: 'CNG20W501LTRPOUCH', name: 'Cng Oil | 1 Ltr Pack | 3 Wheeler', quantity: 0, price: 400, mrp: 423, vendor: 'K' },
      { part_no: 'CNG20W501LTRPOUCH_441', name: 'Cng Oil | 1 Ltr Pack | 3 Wheeler', quantity: 3650, price: 420, mrp: 441, vendor: 'K' },
    ]);
    const tl145 = so145.TOOLS.find((x) => x.name === 'part_details');
    const cfg145 = { configurable: { chatId: chat145, phone: '919000001451', bot: customer } };
    const o145 = JSON.parse(await tl145.invoke({ items: [{ partNumber: 'CNG20W501LTRPOUCH' }, { partNumber: 'CNG20W501LTRPOUCH_441' }], options: true }, cfg145));
    check('options are shown numbered 1., 2. and the question is which one — not how many', /^1\. \*CNG20W501LTRPOUCH\*/m.test(o145.show || '') && /^2\. \*CNG20W501LTRPOUCH_441\*/m.test(o145.show || '') && o145.askWhich === 'Kaunsa chahiye? Serial number bhejiye (1 ya 2).' && !o145.askQuantity, JSON.stringify(o145).slice(0, 400));
    const p145 = JSON.parse(await tl145.invoke({ pick: 2 }, cfg145));
    check('their "2": that part alone, then how many', /✅/.test(p145.show || '') && /CNG20W501LTRPOUCH_441/.test(p145.show || '') && !/\*CNG20W501LTRPOUCH\*/.test(p145.show || '') && Boolean(p145.askQuantity), JSON.stringify(p145).slice(0, 400));
    check('...and the list is closed after the pick', po145.get(chat145) === null);
    const st145 = require('../src/agent/staff');
    check('the staff assistant is told to ask the serial number first', /SEVERAL OPTIONS FOR ONE PART/.test(st145.STAFF_SYSTEM + require('fs').readFileSync(require.resolve('../src/agent/staff'), 'utf8')));
  }
  // 19 Oct, live (Alam): "on MRP" set by reduce_discount was dropped by the
  // fresh quote before the punch — SO 2605/2606/2607 went at the full 40%.
  console.log('\n[146] an agent\'s "on MRP" stays through the punch; the punched rate is read back');
  {
    const so146 = require('../src/agent/tools/staffOrders');
    const sales146 = require('../src/core/salesOrder');
    const draft146 = require('../src/core/cartDraft');
    const S146 = '919000001461';
    const chat146 = 'sim-' + S146;
    const by146 = (n) => so146.TOOLS.find((x) => x.name === n) || (so146._retired || []).find((x) => x.name === n);
    const cfg146 = { configurable: { chatId: chat146, phone: S146, bot: customer } };
    const call146 = async (n, input) => JSON.parse(await by146(n).invoke(input, cfg146));
    portal.setMockCustomers([{ id: 1462, name: 'Mrp Motors', phone: '9000001462', credit_limit: '50000.00', credit_days: 1, balance: '0' }]);
    portal.setMockStock([{ part_no: 'ARVM001536', name: 'Mirror Swift', quantity: 5, price: 798.6, mrp: 1331, vendor: 'K' }]);
    sales146.clear && sales146.clear(chat146);
    const etaWas146 = customer.offerEta;
    const holdWas146 = customer.holdForPayment;
    const docWas146 = customer.transport.sendDocument;
    customer.offerEta = async () => null;
    customer.holdForPayment = async () => null;
    customer.transport.sendDocument = async () => 'doc';
    const confSoWas146 = portal.confirmSO;
    portal.confirmSO = async () => ({ ok: true });
    draft146._testSkip = false;
    try {
      await call146('find_customer', { name: 'Mrp Motors' });
      await call146('use_customer', { accountId: 1462 });
      await call146('add_to_order', { items: [{ partNumber: 'ARVM001536', qty: 1 }] });
      const d146 = orders.findDraft(chat146);
      d146.lines[0].discountPercent = 40;
      d146.lines[0].rate = d146.lines[0].price = 798.6;
      const r146 = await call146('reduce_discount', { partNo: 'ARVM001536', percent: 0 });
      check('reduce_discount: on MRP in the cart', r146.changed === true && d146.lines[0].rate === 1331, JSON.stringify(r146));
      await call146('place_order', {});
      const p146 = await call146('place_order', { answer: 'yes' });
      const line146 = (store.orders().find((o) => o.id === d146.id) || d146).lines[0];
      check('the punch keeps the agent\'s 0% — MRP, not the rule\'s 40%', p146.placed === true && line146.discountCap === 0 && line146.discountPercent === 0 && line146.rate === 1331, JSON.stringify({ p146: p146.placed, cap: line146.discountCap, pct: line146.discountPercent, rate: line146.rate }));
      check('...and the rates the portal really punched come back to the agent', Array.isArray(p146.punchedRates), JSON.stringify(p146).slice(0, 300));
      // The portal punching another rate than the draft: the agent is told, and the admins.
      const so146n = String(p146.orderNumber).replace(/[^0-9]/g, '');
      portal._setMockOrderLines(so146n, [{ part_no: 'ARVM001536', quantity: 1, price: 1331, discounted_unit_price: '798.60', discount_applied_value: '40.00' }]);
      const ap146 = await draft146.afterPunch(customer, chat146, line146 ? { id: d146.id, lines: [line146] } : d146, p146.orderNumber, { who: 'Mrp Motors' });
      check('a rate the portal did not keep is said to the agent, with both figures', /draft ₹1331 → SO ₹798.6/.test(ap146.formSays) && ap146.mismatch.length === 1, ap146.formSays);
      const apC146 = await draft146.afterPunch(customer, chat146, { id: d146.id, lines: [line146] }, p146.orderNumber, { who: 'Mrp Motors', customer: true });
      check('...never to a customer', !/draft|₹798/.test(apC146.formSays), apC146.formSays);
    } finally {
      customer.offerEta = etaWas146;
      customer.holdForPayment = holdWas146;
      customer.transport.sendDocument = docWas146;
      portal.confirmSO = confSoWas146;
      draft146._testSkip = true;
    }
  }
  // 19 Oct, live: '71751M67P00 - SPK' (handwritten 5PK) was searched as words.
  console.log('\n[147] a part number with "- SPK" / "- 5PK" is the 5-pack, searched on the portal');
  {
    const pk147 = require('../src/core/partish').packNumber;
    check('"- SPK" and "- 5PK" after a part number read as its 5-pack', pk147('71751M67P00 - SPK') === '71751M67P005PK' && pk147('71761M67LA0 - SPK') === '71761M67LA05PK' && pk147('71791M85S00 - 5 PK') === '71791M85S005PK');
    check('...other suffixes, words, or a bare number are left alone', pk147('71750M82R10-C48') === null && pk147('brake pad spk') === null && pk147('16510M65L10') === null);
    portal.setMockStock([{ part_no: '71751M67P005PK', name: 'Clip 5 pack', quantity: 40, price: 70, mrp: 73, vendor: 'K' }]);
    const r147 = await require('../src/core/availability').resolve([{ item: '71751M67P00 - SPK', qty: 5 }], null);
    check('...and found on the portal as that number', r147[0] && r147[0].partNo === '71751M67P005PK' && r147[0].source === 'portal', JSON.stringify(r147[0]).slice(0, 200));
  }
  // 19 Oct, live (Shubham Maurya): "ek ek karke pucho" was ignored; "full cart do" got the draft SO.
  console.log('\n[148] parts to confirm asked one by one; the full cart, every line');
  {
    const ap148 = require('../src/core/agentPick');
    const chat148 = 'sim-919000001481';
    const out148 = [];
    const bot148 = { transport: { sendToChat: async (c, text) => { out148.push(text); return 'x'; } }, recordOutgoing: () => {} };
    await ap148.ask(bot148, { chatId: chat148, phone: '919000001481', customer: { name: 'Noida Bumper Repair', buyerId: 3914 }, items: [
      { item: '717270M82P00 - SPK', qty: 10, options: [{ partNo: '77270M82P005PK', name: 'Under Cover' }, { partNo: '77270M82P00', name: 'Under Cover' }] },
      { item: '71711M76MA0', qty: 5, options: [] },
      { item: '72371M55R00', qty: 5, options: [{ partNo: '72371M55R005PK', name: 'Clip' }] },
    ] });
    const q1 = ap148.oneByOne(chat148);
    check('"ek ek karke pucho": the first part alone, with its options', /Part 1 \/ 3/.test(q1) && /717270M82P00/.test(q1) && /a\) 77270M82P005PK/.test(q1) && !/71711M76MA0/.test(q1), q1);
    const r1 = ap148.answer(chat148, 'a');
    check('...its letter answers that part, and the next is asked', r1 && !r1.done && /Part 2 \/ 3/.test(r1.next || '') && /71711M76MA0/.test(r1.next || ''), JSON.stringify(r1 && r1.next));
    const r2 = ap148.answer(chat148, '71711M76MA05PK');
    check('...a part no. answers the part with no options', r2 && !r2.done && /Part 3 \/ 3/.test(r2.next || ''), JSON.stringify(r2 && r2.next));
    const r3 = ap148.answer(chat148, 'no');
    check('...and after the last, the picks come out as one list', r3 && r3.done && r3.picked.map((x) => x.partNo).join() === '77270M82P005PK,71711M76MA05PK' && r3.notNeeded.length === 1, JSON.stringify(r3 && { picked: r3.picked, no: r3.notNeeded }));
    // The full cart: show_cart, every line, an Excel for a long one.
    const orders148 = require('../src/core/orders');
    const cart148 = orders148.getOrCreateDraft ? orders148.getOrCreateDraft('sim-919000001482', '919000001482') : null;
    if (cart148) {
      cart148.lines = Array.from({ length: 12 }, (_, i) => ({ item: 'P' + (100 + i), partNo: 'P' + (100 + i), qty: 1, mrp: 100, rate: 85, discountPercent: 15, available: 1, source: 'portal' }));
      let sheet148 = 0;
      const pc148 = require('../src/core/partCard');
      const realSheet148 = pc148.sheetAfterReply;
      pc148.sheetAfterReply = () => { sheet148++; };
      const sc148 = JSON.parse(await require('../src/agent/tools/orders').showCart.invoke({}, { configurable: { chatId: 'sim-919000001482', phone: '919000001482', bot: customer } }));
      pc148.sheetAfterReply = realSheet148;
      check('"full cart do": every line of the cart, and its Excel for a long one', sc148.cart && sc148.cart.length === 12 && /P111/.test(sc148.show || '') && /P100/.test(sc148.show || '') && sheet148 === 1, JSON.stringify(sc148).slice(0, 200));
    } else check('"full cart do": a cart could be made for the check', false);
    const st148 = require('fs').readFileSync(require.resolve('../src/agent/staff'), 'utf8');
    check('...the staff assistant is told: cart → show_cart, never the draft SO', /THE CART, IN FULL/.test(st148) && /confirm_one_by_one/.test(st148));
  }
  // 19 Oct, live: Prateek Sir got a portal answer cut at 200 characters, JSON and all.
  {
    const sc149 = require('../src/core/safeText').clean('ORD-1290 — could not punch it: Dealer Portal POST /purchase-orders/confirm -> HTTP 409 {"detail":{"message":"Customer credit control blocked order confirmation.","credit_control":{"allowed":false,"block_reasons":["');
    check('a portal answer cut short reaches nobody as code — only its plain words', /Customer credit control blocked order confirmation./.test(sc149) && !/[{}"]|HTTP|POST|\/purchase/.test(sc149), sc149);
  }
  // 19 Oct, live (Shubham Singh Rajput): 79 lines in one pricing call timed out — no price, no discount; then a blank draft SO.
  console.log('\n[150] a long list is priced in batches; no blank draft SO');
  {
    const av150 = require('../src/core/availability');
    const sizes150 = [];
    const realCA150 = portal.commercialAnalyze;
    const realAn150 = portal.analyze;
    portal.analyze = async (lines, ctx) => (sizes150.push(lines.length), realAn150.call(portal, lines, ctx));
    portal.setMockStock(Array.from({ length: 40 }, (_, i) => ({ part_no: 'BT' + (1000 + i), name: 'Batch part', quantity: 5, price: 90, mrp: 100, vendor: 'K' })));
    const r150 = await av150.resolve(Array.from({ length: 40 }, (_, i) => ({ item: 'BT' + (1000 + i), qty: 1 })), null);
    portal.analyze = realAn150;
    portal.commercialAnalyze = realCA150;
    check('40 lines go to the portal in batches of 15 at most — all 40 come back', r150.length === 40 && sizes150.length === 3 && Math.max(...sizes150) <= 15 && r150.every((l) => l && l.partNo), JSON.stringify(sizes150));
    const cd150 = require('../src/core/cartDraft');
    const docs150 = [];
    const d150 = await cd150.send({ transport: { sendDocument: async (...x) => docs150.push(x) } }, 'sim-919000001501', { id: 'ORD-150', lines: [{ partNo: 'X1', qty: 2, available: 0, rate: 0 }] }, {});
    check('nothing confirmed in stock: no draft SO is sent, and it is said plainly', d150.empty === true && d150.sent === false && docs150.length === 0 && /koi part stock mein confirm nahi/.test(cd150.TEXT.empty));
  }
  // 20 Oct (founder): a GST number read from a PDF too, and an agent's GST photo/PDF finds the customer.
  console.log('\n[151] a GST number from a PDF or photo');
  {
    const cc151 = require('../src/core/customerCreate');
    const na151 = cc151._internals.notAnAnswer;
    const gstField151 = { type: 'gst', key: 'gst' };
    check('at the GST step a PDF is taken like a photo', na151(gstField151, { mediaType: 'document', mediaMime: 'application/pdf' }, '') === false && na151(gstField151, { mediaType: 'image', mediaMime: 'image/jpeg' }, '') === false);
    const gst151 = require('../src/integrations/gst');
    const realRead151 = gst151.readFromImage;
    gst151.readFromImage = async (b64, mime) => ({ gstin: '07AAAAA1361A1Z5', mime });
    const SALES151 = config.salesTeamNumbers[0];
    const m151 = { chatId: 'sim-' + SALES151, from: SALES151, body: '', mediaBase64: 'JVBERi0x', mediaMime: 'application/pdf', mediaType: 'document', hasMedia: true };
    const out151 = await require('../src/pipeline/media')._gstFromDoc(customer, m151, async (x) => x, (en, hi) => hi || en);
    check('an agent\'s GST PDF: the GSTIN is read and the message goes on as "find this customer"', out151 === require('../src/pipeline/media').NOT_MEDIA && /07AAAAA1361A1Z5/.test(m151.body) && /customer dhundo/.test(m151.body), m151.body);
    const mC151 = { chatId: 'sim-919000001511', from: '919000001511', body: '', mediaBase64: 'JVBERi0x', mediaMime: 'application/pdf', mediaType: 'document' };
    check('...a customer\'s PDF outside the form is not read for a GSTIN this way', (await require('../src/pipeline/media')._gstFromDoc(customer, mC151, async (x) => x, (en) => en)) === null);
    gst151.readFromImage = realRead151;
  }
  // 20 Oct (founder): "bot only show dispatched on almost all order" — the portal's live tracker first.
  console.log('\n[152] order status from the portal\'s live tracker');
  {
    const cl152 = require('../src/core/customerLookup');
    const hi152 = (en, hi) => hi;
    const st = (o) => cl152._liveStage(o).stage;
    check('a delivered order (it still has its dispatch date) is "delivered", not "dispatched"', st({ tracker_status: 'delivered', dispatched_at: '2026-10-19T04:29', workflow_stage: 'delivered', status: 'confirmed' }) === 'delivered' && /deliver ho gaya/.test(cl152._where({ tracker_status: 'delivered', dispatched_at: '2026-10-19T04:29', status: 'confirmed' }, hi152)));
    check('...packed and billed = dispatch pending, with the bill number', st({ tracker_status: 'packed', invoice_no: 'CT-1', workflow_stage: 'dispatch_pending' }) === 'packed' && /pack ho gaya, bill CT-1 — dispatch baaki/.test(cl152._where({ tracker_status: 'packed', invoice_no: 'CT-1', workflow_stage: 'dispatch_pending' }, hi152)));
    check('...picking, given to a rider, dispatched and cancelled read as they are', st({ tracker_status: 'pending', workflow_stage: 'pick_pending', do_status: 'confirmed', status: 'Unallocated' }) === 'picking' && st({ tracker_status: 'assigned' }) === 'assigned' && st({ tracker_status: 'dispatched', dispatched_at: '2026-10-20T05:00' }) === 'dispatched' && st({ tracker_status: 'cancelled', status: 'cancelled' }) === 'cancelled');
  }
  // 20 Oct (founder): dispatched and delivered told by themselves; the agent's 6 pm summary.
  console.log('\n[153] order updates: the customer on dispatch and delivery, the agent at 6 pm');
  {
    const ou153 = require('../src/core/orderUpdates');
    const AG153 = config.salesTeamNumbers[0];
    const order153 = { id: 'ORD-153', chatId: 'sim-' + AG153, soNumber: '15301', status: 'confirmed', createdAt: new Date().toISOString(), punchedBy: AG153, portalCustomer: { name: 'Lucky Auto', phone: '9000001531' }, lines: [] };
    store.orders().push(order153);
    store.save();
    let live153 = { order_id: 15301, odoo_so_name: '237999', tracker_status: 'packed', workflow_stage: 'dispatch_pending', invoice_no: 'CT-153', status: 'confirmed' };
    const realOrder153 = portal.order;
    const realDisp153 = portal.dispatchFor;
    portal.order = async (id) => (String(id) === '15301' ? live153 : null);
    portal.dispatchFor = async () => ({ transporter: 'Speed Logistics' });
    const out153 = [];
    const bot153 = { transport: { sendText: async (to, text) => out153.push({ to, text }), sendTemplate: async (to, name, lang, comps) => out153.push({ to, template: name, params: comps[0].parameters.map((x) => x.text) }) } };
    try {
      await ou153.runOnce(bot153);
      check('an order seen for the first time is only noted — nothing sent', out153.length === 0 && ou153._seen.get('15301').stage === 'packed');
      live153 = { ...live153, tracker_status: 'dispatched', workflow_stage: 'dispatched', dispatched_at: new Date().toISOString() };
      await ou153.runOnce(bot153);
      check('dispatched: the customer is told once, as the order_update template outside 24 hours, with bill and transporter', out153.length === 1 && out153[0].to === '919000001531' && out153[0].template === 'order_update' && out153[0].params[0] === 'Order 15301 · SO 237999' && /dispatch ho gaya/.test(out153[0].params[1]) && /CT-153/.test(out153[0].params[1]) && /Speed Logistics/.test(out153[0].params[1]) && !/\n/.test(out153[0].params[1]), JSON.stringify(out153));
      await ou153.runOnce(bot153);
      check('...and never twice', out153.length === 1);
      require('../src/core/escalation').noteInbound('919000001531');
      live153 = { ...live153, tracker_status: 'delivered', workflow_stage: 'delivered' };
      await ou153.runOnce(bot153);
      check('delivered: told once — inside their 24 hours as a plain text', out153.length === 2 && !out153[1].template && /Order 15301 · SO 237999 deliver ho gaya/.test(out153[1].text || ''), JSON.stringify(out153[1]));
      const sum153 = ou153.summaryFor(AG153);
      check('the agent\'s 6 pm summary lists today\'s delivered order', /Aaj ke order updates/.test(sum153 || '') && /Lucky Auto — Order 15301 · SO 237999 deliver/.test(sum153 || ''), sum153);
    } finally {
      portal.order = realOrder153;
      portal.dispatchFor = realDisp153;
      const i153 = store.orders().indexOf(order153);
      if (i153 >= 0) store.orders().splice(i153, 1);
      store.save();
    }
  }
  // 20 Oct (founder): the loss request shows the ordering agent, not "shubhamMaurya" (the sales login).
  console.log('\n[154] a loss request goes on the ordering agent\'s own login');
  {
    const lp154 = require('../src/core/lossPortal');
    const realId154 = portal.identityFor;
    const realReq154 = portal.requestLossApproval;
    const sent154 = [];
    portal.identityFor = async () => ({ as: 'staff:ronak_sales', userId: 1227 });
    portal.requestLossApproval = async (b) => (sent154.push(b), { request_id: 'REQ-154' });
    const o154 = { id: 'ORD-154', punchedBy: '919217030415', portalCustomer: { buyerId: 1540, name: 'Loss Motors' }, lines: [{ partNo: 'L-154', qty: 1, available: 1, rate: 100, mrp: 120 }] };
    store.orders().push(o154);
    try {
      const refusal154 = Object.assign(new Error('LOSS_BILLING_DETECTED'), { code: 'LOSS_BILLING_DETECTED', body: { detail: { details: [{ part_no: 'L-154', quantity: 1, sale_unit_price_gross: 100, vendor_id: 23 }] } } });
      const r154 = await lp154.submit(customer, o154, { refusal: refusal154, skipCredit: true });
      check('the request is sent on the agent\'s own login and user, not the sales login', r154.sent === true && sent154[0] && sent154[0].as === 'staff:ronak_sales' && sent154[0].userId === 1227 && o154.lossPortal.as === 'staff:ronak_sales', JSON.stringify({ r154, sent: sent154[0] && { as: sent154[0].as, userId: sent154[0].userId } }));
    } finally {
      portal.identityFor = realId154;
      portal.requestLossApproval = realReq154;
      const i154 = store.orders().indexOf(o154);
      if (i154 >= 0) store.orders().splice(i154, 1);
    }
  }
  // 20 Oct (founder): our cost is never shown to a sales member.
  {
    const lb155 = require('../src/core/lossBilling');
    const loss155 = { lines: [{ partNo: '18213M68P01', qty: 1, sell: 1695.75, sellEx: 1437.08, discount: 15, cost: 1436.5, loss: 0, floor: 1465.23 }], total: 0 };
    const ag155 = lb155.agentRows(loss155).join(' ');
    // Founder, 31 Oct: the loss notice in his words: no "loss billing", no portal, no names.
    {
      const ob155 = { id: 'ORD-155W', status: 'lossPortal', chatId: 'sim-' + config.salesTeamNumbers[0], portalCustomer: { name: 'MONTY TIMBER' }, lossPortal: { requestNumber: 'REQ-155', lines: [{}] }, lossDetail: loss155, lines: [{ partNo: '18213M68P01', qty: 1, available: 1 }] };
      customer.transport.outbox.length = 0;
      customer.tellAgentLoss(ob155);
      await customer.flushAfterReply(ob155.chatId);
      const said155 = customer.transport.outbox.map((x) => x.text || '').join(' | ');
      check('the loss notice: the founder\'s words, the parts and the request', /Company ko loss hora hai is Part Pe/.test(said155) && /Rukiye Finance Department se approval lena hoga, puchta hoon unse/.test(said155) && /18213M68P01/.test(said155) && /REQ-155/.test(said155), said155);
      check('...never the old words', !/loss billing|Dealer Portal|Prateek|cost se kam|discount kam/i.test(said155), said155);
      const direct155 = customer.lossSaid(ob155, (en, hi) => hi);
      check('...the same when asked directly', /Company ko loss hora hai/.test(direct155) && /Finance Department/.test(direct155) && !/loss billing|Dealer Portal|Prateek|cost se kam/i.test(direct155), direct155);
    }
    check('the agent sees the part and its selling price — never our cost, margin or floor', /18213M68P01/.test(ag155) && /1,695/.test(ag155) && !/1,436|1436|1,465|cost|margin/i.test(ag155) && /1,436/.test(lb155.lossRows(loss155).join(' ')), ag155);
  }
  // 20 Oct (founder): only the loss part goes for approval; after it, the rest is punched; rejected, all is cancelled.
  console.log('\n[156] loss part for approval, the rest punched after it, all cancelled on a reject');
  {
    const lp156 = require('../src/core/lossPortal');
    const saved156 = { req: portal.requestLossApproval, st: portal.lossApprovalStatus, made: portal.punchedAlready, conf: portal.confirm, cso: portal.confirmSO, pay: portal.confirmPayload };
    const asked156 = [];
    const punched156 = [];
    portal.requestLossApproval = async (b) => (asked156.push(b), { request_id: 'REQ-156' });
    portal.confirmPayload = async (o) => ({ lines: o.lines.map((l) => l.partNo) });
    portal.confirmSO = async () => ({ ok: true });
    const chat156 = 'sim-' + config.salesTeamNumbers[0];
    const mk156 = (id) => ({ id, chatId: chat156, punchedBy: config.salesTeamNumbers[0], status: 'draft', portalCustomer: { buyerId: 1560, name: 'Car Place' }, lines: [
      { partNo: '18213M68P01', qty: 1, available: 1, rate: 1695.75, mrp: 1995, source: 'portal' },
      { partNo: '18213M68PB1', qty: 1, available: 1, rate: 1742.5, mrp: 2050, source: 'portal' },
      { partNo: '57611M71P00', qty: 5, available: 5, rate: 680, mrp: 800, source: 'portal' },
    ] });
    const refusal156 = () => Object.assign(new Error('LOSS_BILLING_DETECTED'), { code: 'LOSS_BILLING_DETECTED', body: { detail: { details: [{ part_no: '18213M68P01', quantity: 1, sale_unit_price_gross: 1695.75, vendor_id: 23 }] } } });
    const o156 = mk156('ORD-156');
    const r156 = mk156('ORD-156R');
    store.orders().push(o156, r156);
    customer.transport.outbox.length = 0;
    try {
      await lp156.submit(customer, o156, { refusal: refusal156(), skipCredit: true });
      check('the request carries every part (loss and normal) and the whole order, as the portal itself sends it', asked156[0] && asked156[0].lines.map((l) => l.part_no).join() === '18213M68P01,18213M68PB1,57611M71P00' && asked156[0].orderPayload.lines.join() === '18213M68P01,18213M68PB1,57611M71P00', JSON.stringify(asked156[0] && { lines: asked156[0].lines.map((l) => l.part_no), payload: asked156[0].orderPayload }));
      portal.lossApprovalStatus = async (req) => ({ status: 'APPROVED' });
      portal.punchedAlready = async (o) => (o.lines.length === 3 ? '2660' : null);
      portal.confirm = async (o) => (punched156.push(o.lines.map((l) => l.partNo).join(',')), { soNumber: '2701' });
      await lp156.poll(customer);
      const said156 = customer.transport.outbox.map((x) => x.text || '').join(' | ');
      check('approved: ONE order with every part (the portal made it) — nothing punched separately', o156.status === 'confirmed' && o156.soNumber === '2660' && punched156.length === 0, JSON.stringify({ st: o156.status, so: o156.soNumber, punched: punched156 }));
      check('...the agent hears the one order with its number', /Order 2660/.test(said156) && /ek hi order|every part/i.test(said156), said156.slice(0, 400));
      // An older request (loss part only): the portal's loss order, then the rest punched.
      const old156 = mk156('ORD-156O');
      store.orders().push(old156);
      old156.status = 'lossPortal';
      old156.lossPortal = { requestNumber: 'REQ-156O', at: Date.now() - 60000, lines: ['18213M68P01'], as: 'sales' };
      portal.punchedAlready = async (o) => (o.lines.length === 1 ? '2653' : null);
      await lp156.poll(customer);
      check('an older request (loss part only): its loss order taken, the other parts punched', old156.soNumber === '2653,2701' && punched156.join() === '18213M68PB1,57611M71P00', JSON.stringify({ so: old156.soNumber, punched: punched156 }));
      store.orders().splice(store.orders().indexOf(old156), 1);
      punched156.length = 0;
      // Rejected: the whole order.
      await lp156.submit(customer, r156, { refusal: refusal156(), skipCredit: true });
      portal.lossApprovalStatus = async () => ({ status: 'REJECTED', why: 'price too low' });
      customer.transport.outbox.length = 0;
      punched156.length = 0;
      await lp156.poll(customer);
      const saidR156 = customer.transport.outbox.map((x) => x.text || '').join(' | ');
      check('rejected: the whole order is cancelled — nothing punched, and the agent told so', r156.status === 'rejected' && punched156.length === 0 && /poora order|whole/i.test(saidR156) && /REQ-156/.test(saidR156), saidR156.slice(0, 300));
    } finally {
      Object.assign(portal, { requestLossApproval: saved156.req, lossApprovalStatus: saved156.st, punchedAlready: saved156.made, confirm: saved156.conf, confirmSO: saved156.cso, confirmPayload: saved156.pay });
      for (const o of [o156, r156]) {
        const i = store.orders().indexOf(o);
        if (i >= 0) store.orders().splice(i, 1);
      }
    }
  }
  // 20 Oct (founder): a vendor's stock shows under a CT_ code, never its name.
  {
    const pc157 = require('../src/core/partCard');
    const card157 = pc157.render([{ partNo: 'X157', partName: 'Air Filter', qty: 2, available: 0, mrp: 500, otherBranches: [{ name: 'MAANSAROVAR WAREHOUSE', qty: 3 }, { name: 'Mohan Spares Parts Pvt. Ltd.', qty: 7 }] }], (en, hi) => hi, { staff: true });
    check('a vendor shows as its CT_ code (CT_MSP), our warehouse by name — never the vendor name', /CT_MSP 7/.test(card157) && /MAANSAROVAR WAREHOUSE 3/.test(card157) && !/Mohan/i.test(card157) && pc157.vendorCode('Shubham Maurya') === 'CT_SM', card157);
  }
  // 24 Oct (founder, Shubham Maurya): "Dusri branch" only when the home branch is short.
  {
    const pc162 = require('../src/core/partCard');
    const other162 = [{ name: 'MAANSAROVAR WAREHOUSE', qty: 20 }];
    const card162 = (l) => pc162.render([{ partNo: 'X162', partName: 'Oil', mrp: 2451, otherBranches: other162, ...l }], (en, hi) => hi, { staff: true });
    const shows162 = (l) => /Dusri branch/.test(card162(l));
    check('other branch: no qty + 64 at home → hidden; no qty + 0 → shown; 20 of 64 → hidden; 70 of 64 → shown', !shows162({ qtyMissing: true, available: 64 }) && shows162({ qtyMissing: true, available: 0 }) && !shows162({ qty: 20, available: 64 }) && shows162({ qty: 70, available: 64 }), card162({ qtyMissing: true, available: 64 }));
  }
  // 23 Oct (founder): an order status is always answered — from the portal facts when the wording is stopped.
  {
    const sf158 = require('../src/agent/index')._statusFromFacts;
    const tool158 = { getType: () => 'tool', name: 'order_status', content: JSON.stringify({ customer: 'BHAVNA', orders: [{ orderId: 2633, salesOrder: '237361', date: '15 Oct', stage: 'packed and billed, dispatch pending', invoiceNo: 'CT-DL-26-27/4025', whenItReaches: 'not dispatched yet; once dispatched it takes about 1 day(s) to reach (portal transit days); the customer gets a message the moment it is dispatched' }, { orderId: 2579, salesOrder: '237300', date: '17 Oct', stage: 'delivered', on: '18 Oct', dispatchedInDays: 1 }] }) };
    const out158 = sf158([tool158], 'sim-919000001581');
    check('the status in plain words from the portal facts: both orders, the bill, when it reaches, days taken', /Order 2633 · SO 237361/.test(out158) && out158.includes('CT-DL-26-27/4025') && /Order 2579/.test(out158) && /(1 day|1 din)/.test(out158) && !/portal transit/.test(out158), out158);
  }
  // 26 Oct (founder): the SensiBot group is one shared customer chat; its replies go back through SensiBot.
  {
    const sb165 = require('../src/integrations/sensibot');
    const env165 = { ...process.env };
    const fetch165 = global.fetch;
    const sent165 = [];
    Object.assign(process.env, { SENSIBOT_API_TOKEN: 't', SENSIBOT_WA_NUMBER: '+919217030421', SENSIBOT_GROUP_ID: '' });
    global.fetch = async (url, o) => (sent165.push({ url, body: JSON.parse(o.body) }), { ok: true, text: async () => '{"status":200}' });
    try {
      sb165.noteGroup('120363412589393678');
      const id165 = await sb165.reply(sb165.groupOf('120363412589393678'), 'Haan ji, ye part hai');
      check('a group chat is known by its id, and the reply is posted to that group through SensiBot', sb165.groupOf('sbg-120363412589393678@sensibot') === '120363412589393678' && sb165.groupOf('919289015775') === null && id165 && sent165[0] && sent165[0].body.recipient === '120363412589393678' && sent165[0].body.is_group === true, JSON.stringify(sent165));
    } finally {
      global.fetch = fetch165;
      for (const k of ['SENSIBOT_API_TOKEN', 'SENSIBOT_WA_NUMBER', 'SENSIBOT_GROUP_ID']) if (env165[k] === undefined) delete process.env[k]; else process.env[k] = env165[k];
    }
  }
  // 26 Oct (founder): the portal failing the punch's stock check is never "out of stock".
  {
    const av164 = require('../src/core/availability');
    const ord164 = require('../src/core/orders');
    const was164 = av164.resolve;
    const o164 = { id: 'ORD-164', chatId: 'sim-919000001641', status: 'draft', quotedAt: new Date().toISOString(), portalCustomer: { buyerId: 1640, name: 'S K Auto' }, lines: [{ partNo: 'FGMFSM043420000', item: 'FGMFSM043420000', qty: 1, available: 5, mrp: 420, rate: 320, source: 'portal' }] };
    store.orders().push(o164);
    let err164 = null;
    try {
      av164.resolve = async (lines) => lines.map((l) => ({ ...l, source: 'unknown', available: 0, eta: 'checking' }));
      await ord164.confirm(o164).catch((e) => (err164 = e));
      check('portal silent at the punch\'s stock check: a portal failure (queued), not "nothing in stock" — the cart kept', err164 && err164.portalDown === true && o164.lines[0].available === 5 && o164.lines[0].source === 'portal', JSON.stringify({ err: err164 && err164.message, line: o164.lines[0] }));
    } finally {
      av164.resolve = was164;
      store.orders().splice(store.orders().indexOf(o164), 1);
    }
  }
  // 24 Oct (founder): no GST, no PAN question; a full address answers city, state and PIN.
  {
    const cc163 = require('../src/core/customerCreate');
    const ai163 = require('../src/core/ai');
    const pan163 = cc163._FIELDS.find((f) => f.key === 'panNo');
    check('no GST: the PAN question is not asked', pan163.when({ gstWaived: true, answers: {} }) === false && pan163.when({ answers: {} }) === true);
    ai163._setModel(async () => ({ city: 'Greater Noida', state: 'Uttar Pradesh', pin: '201306' }));
    try {
      const f163 = { chatId: 'sim-163', answers: {} };
      await cc163._addressParts(f163, 'Rihan Motors, Opp Crown Plaza, Surajpur, Greater Noida, UP 201306');
      check('a full address: city, state and PIN taken from it', f163.answers.city === 'Greater Noida' && f163.answers.state === 'Uttar Pradesh' && f163.answers.pin === '201306', JSON.stringify(f163.answers));
      const g163 = { chatId: 'sim-163b', answers: {} };
      await cc163._addressParts(g163, 'Shop 4, Main Market, Surajpur');
      check('...a PIN the address does not contain is never taken (asked instead)', g163.answers.pin === undefined, JSON.stringify(g163.answers));
    } finally {
      ai163._setModel(null);
    }
  }
  // 24 Oct (founder): a refused job — three tries, one more 5 minutes later, then one plain message.
  {
    const pq162 = require('../src/core/portalQueue');
    const s162 = portal.searchByName;
    portal.searchByName = async () => [{ part_no: '16510M65L10' }];
    let tries162 = 0;
    const told162 = [];
    pq162.register('test162', async () => { tries162 += 1; throw Object.assign(new Error('HTTP 502'), { portalDown: true }); }, { lastTryAfterMs: 5 * 60 * 1000, giveUp: async (b, item) => told162.push(item.key) });
    pq162.add({ kind: 'test162', key: 't162', label: 'T162' });
    try {
      for (let i = 0; i < 3; i++) await pq162.runOnce(customer, { force: true });
      const it162 = pq162.list().find((x) => x.key === 't162');
      check('three refusals: kept for one last try about 5 minutes later, nobody told yet', it162 && it162.lastTry && it162.nextAt - Date.now() > 4 * 60 * 1000 && told162.length === 0, JSON.stringify(it162 || null));
      await pq162.runOnce(customer, { force: true });
      check('...the last try refused: told once in its own plain words, cleared', tries162 === 4 && told162.join() === 't162' && !pq162.list().some((x) => x.key === 't162'), JSON.stringify({ tries162, told162 }));
    } finally {
      portal.searchByName = s162;
      const q = pq162.list();
      const i = q.findIndex((x) => x.key === 't162');
      if (i >= 0) q.splice(i, 1);
    }
  }
  // 24 Oct (founder): a part number that starts with digits is never read as serial + part.
  {
    const ap161 = require('../src/core/agentPick');
    const rec161 = { items: Array.from({ length: 12 }, (_, i) => ({ item: 'p' + i, options: [{ partNo: 'X' + i }, { partNo: 'Y' + i }] })) };
    check('"12860M83M00" is not part 12 = "860M83M00"; "12 860M83M00", "1a 2b" still are answers', ap161.read(rec161, '12860M83M00') === null && ap161.read(rec161, '12860M83M00 - 5 pcs') === null && JSON.stringify(ap161.read(rec161, '1a 2b 12 860M83M00')) === '{"1":"X0","2":"Y1","12":"860M83M00"}', JSON.stringify(ap161.read(rec161, '1a 2b 12 860M83M00')));
  }
  // 23 Oct (founder): a loss request's order carries only what is in stock — never an advance order.
  {
    const p160 = await portal.confirmPayload({ id: 'ORD-160', lines: [
      { partNo: 'A160', qty: 2, available: 2, source: 'portal' },
      { partNo: 'B160', qty: 5, available: 0, source: 'unavailable' },
      { partNo: 'C160', qty: 4, available: 1, source: 'portal' },
    ] });
    check('the loss order payload: in-stock parts only (2 of 3), not the out-of-stock ones', p160 && p160.lines === 2, JSON.stringify(p160));
  }
  // 23 Oct (founder): parts the portal did not answer for — no order offered, asked again, the cart sent once priced.
  {
    const av159 = require('../src/core/availability');
    const ord159 = require('../src/core/orders');
    const was159 = av159.resolve;
    const o159 = { id: 'ORD-159', chatId: 'sim-919000001591', status: 'draft', portalCustomer: { buyerId: 1590, name: 'Elegant' }, lines: [
      { item: '990J0M66TPX010', qty: 1, source: 'unknown' },
      { partNo: '16510M65L10', item: '16510M65L10', qty: 2, available: 2, mrp: 300, source: 'portal' },
    ] };
    store.orders().push(o159);
    try {
      av159.resolve = async (lines) => lines.map((l) => ({ ...l, source: 'unknown' }));
      const st159 = JSON.parse(require('../src/agent/tools/orders').cartStateOf(o159));
      check('portal silent: the cart says so plainly and offers no order', st159.portalNotAnswering === 1 && /check ho rahi/.test(st159.formSays) && !/portal/i.test(st159.formSays) && /Do NOT ask to place/.test(st159.nextStep), JSON.stringify(st159).slice(0, 300));
      check('...a cart recheck is queued for it', require('../src/core/portalQueue').list().some((x) => x.key === 'cartRecheck:ORD-159'));
      const r1 = await ord159.recheckUnchecked(o159);
      check('...asked again, still silent: still waiting', r1.still === 1 && r1.checked === 0, JSON.stringify(r1));
      av159.resolve = async (lines) => lines.map((l) => ({ ...l, partNo: l.item, name: 'Arm Rest', mrp: 1200, available: 3, source: 'portal' }));
      const r2 = await ord159.recheckUnchecked(o159);
      check('portal back: the part is priced in place, quantity kept', r2.checked === 1 && o159.lines[0].mrp === 1200 && o159.lines[0].qty === 1 && ord159.unchecked(o159).length === 0, JSON.stringify(o159.lines[0]));
    } finally {
      av159.resolve = was159;
      store.orders().splice(store.orders().indexOf(o159), 1);
      const q159 = require('../src/core/portalQueue').list();
      const i159 = q159.findIndex((x) => x.key === 'cartRecheck:ORD-159');
      if (i159 >= 0) q159.splice(i159, 1);
    }
  }
  {
    // [166] Home branch from the state and city only (founder, 28 Oct: FIVE
    // STAR ENTERPRISES, "RAJ NAGAR II … Delhi", was set to Mansarovar).
    const de166 = require('../src/core/dataEntryRequests');
    check('home branch: "Raj Nagar … Delhi" with a Delhi GSTIN is Bijwasan', de166.branchFor({ address: 'RZ F 334, RAJ NAGAR II, PALAM COLONY, Delhi, 110077', gstNo: '07ATLPK3731C1ZX' }) === 23);
    check('...the same address with no GSTIN: its PIN says Delhi, Bijwasan', de166.branchFor({ address: 'RZ F 334, RAJ NAGAR II, PALAM COLONY, Delhi, 110077' }) === 23);
    check('...Rajasthan by state, GSTIN 08, PIN 30xxxx or city: Mansarovar', [{ state: 'Rajasthan' }, { gstNo: '08ABCDE1234F1Z5' }, { address: 'Shop 4, Mansarovar, Jaipur 302020' }, { city: 'Jodhpur' }].every((f) => de166.branchFor(f) === 1078));
    check('...a Delhi state with a Rajasthan-sounding city stays Bijwasan', de166.branchFor({ state: 'Delhi', city: 'Jaipur' }) === 23 && de166.branchFor({ address: 'Rajouri Garden, New Delhi' }) === 23);
    check('...the GSTIN gives the state when the register leaves it out', de166.stateFromGst('07ATLPK3731C1ZX') === 'Delhi' && de166.stateFromGst('08ABCDE1234F1Z5') === 'Rajasthan');
    const acct166 = de166.buildAccount({ kind: 'customer', name: 'M/S FIVE STAR ENTERPRISES', phone: '919911001080', address: 'RZ F 334, RAJ NAGAR II, PALAM COLONY', city: 'PALAM COLONY', state: 'Delhi', pin: '110077' });
    check('the portal gets the whole address — city, state and PIN on the end, none twice', acct166.address === 'RZ F 334, RAJ NAGAR II, PALAM COLONY, Delhi, 110077' && acct166.branchId === 23, acct166.address);
  }
  {
    // [167] HUMAN TAKEOVER (founder, 28 Oct): a person takes a chat over from
    // the dashboard, replies by hand, hands it back; the bot answers only what
    // is still unanswered. A fake WhatsApp line behind the real transport
    // wrapper; the bot's handler is a stub that records what it was given.
    console.log('\n[167] human takeover');
    const tk = require('../src/core/takeover');
    const conversation = require('../src/core/conversation');
    const incoming167 = require('../src/agent/incoming');
    tk._reset();
    const out = [];
    let failNext = false;
    const line = {
      handlers: [],
      onMessage(fn) {
        this.handlers.push(fn);
      },
      async sendText(to, text) {
        if (failNext) {
          failNext = false;
          throw new Error('CloudAPI: (#131047) Re-engagement message');
        }
        out.push({ to: String(to), text });
        return 'wamid.tk' + out.length;
      },
      async sendToChat(to, text) {
        return this.sendText(String(to).split('@')[0], text);
      },
    };
    const tr = require('../src/wa/transport')._watched(line, 'customer');
    const seen = [];
    const bot167 = {
      transport: tr,
      async handleMessage(m) {
        seen.push({ body: m.body, resumed: Boolean(m._resumed), context: incoming167.catchUp(m.chatId, m._heldAt) });
        await tr.sendToChat(m.chatId, 'BOT: ' + m.body);
        return true;
      },
    };
    tr.onMessage((m) => bot167.handleMessage(m));
    const A = '919800000101@cloud';
    const B = '919800000202@cloud';
    let n167 = 0;
    const say167 = async (chatId, body) => {
      const m = { id: 'wamid.in' + ++n167, from: chatId.split('@')[0], chatId, body, isGroup: false, mediaType: 'chat' };
      for (const fn of line.handlers) if ((await fn(m)) === true) break;
      await new Promise((r) => setTimeout(r, 2)); // distinct timestamps
    };
    const admin167 = (chatId, text) => tk.asAdmin('Prateek', async () => {
      const id = await tr.sendToChat(chatId, text);
      conversation.record(chatId, 'admin', text, 'Prateek');
      await new Promise((r) => setTimeout(r, 2)); // distinct timestamps
      return id;
    });

    await say167(A, 'Bhai, Ford Figo ka clutch plate available hai?');
    check('AI mode: the bot answers as before', seen.length === 1 && out.length === 1 && /BOT:/.test(out[0].text));
    seen.length = 0;
    out.length = 0;

    let r167 = tk.set(A, true, { by: 'Prateek', version: 0 });
    check('takeover ON is saved, with who and when', r167.ok && tk.active(A) && r167.state.by === 'Prateek' && r167.state.version === 1);
    await say167(A, 'Price bhi bata do.');
    check('...a customer message is held: no handler runs, nothing is sent', seen.length === 0 && out.length === 0);
    check('...and it waits as unanswered', tk.view(A).pending.length === 1 && tk.view(A).pending[0].text === 'Price bhi bata do.');
    await tr.sendToChat(A, 'automatic follow-up');
    await tr.sendText(A.split('@')[0], 'queued notice');
    check('...every automatic send to that chat is blocked (reply, notice, retry)', out.length === 0);
    await say167(B, 'Other customer here');
    check('...another customer is served normally', seen.length === 1 && out.length === 1 && out[0].to.endsWith('919800000202'));
    seen.length = 0;
    out.length = 0;

    // Case A + G: several unanswered messages, answered once, as one request.
    await say167(A, 'Right side.');
    await say167(A, 'Black colour.');
    r167 = await tk.handBack(bot167, A, { by: 'Prateek', version: tk.view(A).version });
    check('handback with unanswered messages: the bot answers ONCE, the latest', r167.result === 'answered' && seen.length === 1 && seen[0].body === 'Black colour.' && seen[0].resumed && out.length === 1, JSON.stringify(r167));
    check('...the earlier held messages are in its context, in order', /Price bhi bata do\.[\s\S]*Right side\./.test(seen[0].context) && !/Black colour/.test(seen[0].context), seen[0].context);
    check('...nothing left unanswered', tk.view(A).pending.length === 0 && !tk.active(A));
    seen.length = 0;
    out.length = 0;
    const again167 = await tk.handBack(bot167, A, { by: 'Prateek' });
    check('a repeated hand-back sends nothing more', again167.unchanged && seen.length === 0 && out.length === 0);

    // Case B: the admin answered the latest message.
    tk.set(A, true, { by: 'Prateek' });
    await say167(A, 'Clutch plate ka price kya hai?');
    await admin167(A, 'Ji, main price check karke batata hoon.');
    await say167(A, 'Okay.');
    await admin167(A, 'Price ₹2,500 hai.');
    check('the admin reply is sent and logged as the admin', out.length === 2 && out[1].text === 'Price ₹2,500 hai.');
    const log167 = require('../src/core/chatLog').messages(A, { limit: 10 }).filter((x) => x.dir === 'out').pop() || {};
    check('...attributed to the admin who sent it', log167.sender === 'admin' && log167.admin === 'Prateek', JSON.stringify(log167));
    check('...and it answers what was pending', tk.view(A).pending.length === 0 && tk.view(A).handled.by === 'admin');
    out.length = 0;
    r167 = await tk.handBack(bot167, A, { by: 'Prateek' });
    check('handback after the admin answered: no extra message', r167.result === 'nothing pending' && seen.length === 0 && out.length === 0);

    // Case C/D: a later question the admin did not answer, with the admin's words in context.
    tk.set(A, true, { by: 'Prateek' });
    await say167(A, 'Part available hai?');
    await admin167(A, 'Main stock check karta hoon.');
    await say167(A, 'Delivery kab tak hogi?');
    out.length = 0;
    r167 = await tk.handBack(bot167, A, { by: 'Prateek' });
    check('a question after the admin\'s reply is answered — that one only', r167.result === 'answered' && seen.length === 1 && seen[0].body === 'Delivery kab tak hogi?' && out.length === 1);
    check('...with the admin\'s words in its context, marked as ours by a person', /Admin \(Prateek\): Main stock check karta hoon\./.test(seen[0].context) && /took this chat over/.test(seen[0].context), seen[0].context);
    seen.length = 0;
    out.length = 0;

    // Case E: "Thank you" alone gets nothing; with a question it is answered.
    tk.set(A, true, { by: 'Prateek' });
    await say167(A, 'Price bata do.');
    await admin167(A, 'Price ₹2,500 hai.');
    await say167(A, 'Thank you bhai');
    out.length = 0;
    r167 = await tk.handBack(bot167, A, { by: 'Prateek' });
    check('a standalone thanks: back with the bot, no reply', r167.result === 'acknowledgment' && seen.length === 0 && out.length === 0 && tk.view(A).pending.length === 0, JSON.stringify(r167));
    tk.set(A, true, { by: 'Prateek' });
    await say167(A, 'Thank you bhai, delivery kab hogi?');
    r167 = await tk.handBack(bot167, A, { by: 'Prateek' });
    check('thanks WITH a question is answered', r167.result === 'answered' && seen.length === 1);
    check('ack list (no model): thanks / shukriya / 👍 yes; a question no', ['Thanks', 'Okay, thanks', 'Theek hai, thank you', 'Shukriya', 'Dhanyawad', '👍', 'Thanks ji'].every((x) => tk._ackByList(x)) && !tk._ackByList('Thank you, delivery kab hogi?') && !tk._ackByList('ok 5 pcs bhej do'));
    seen.length = 0;
    out.length = 0;

    // Founder, 2 Nov: a group's AI goes off for 24 hours, or permanently until handed back.
    {
      const G = 'wag-120363000000000099@whapi';
      const whapi167 = require('../src/integrations/whapi');
      const day = tk.set(G, true, { by: 'Super', until: Date.now() + 24 * 3600 * 1000 });
      check('group takeover for 24 hours: on, and it says until when', day.ok && tk.active(G) && tk.isGroup(G) && day.state.until > Date.now());
      check('...nothing automatic is posted in that group, by any path', (await whapi167.postToGroup('auto', { group: '120363000000000099' })) === null && (await whapi167.sendFile('120363000000000099', Buffer.from('x'), 'application/pdf', 'a.pdf', 'cap')) === null);
      check('...before its time it stays taken over', (await tk.tick({ handleMessage: async () => {} })) === 0 && tk.active(G));
      const perm = tk.set(G, true, { by: 'Super', until: null });
      check('...it can be made permanent while on', perm.ok && perm.changed && perm.state.on && perm.state.until === null);
      check('...and permanent never ends by itself', (await tk.tick({ handleMessage: async () => {} }, Date.now() + 365 * 24 * 3600 * 1000)) === 0 && tk.active(G));
      const back = tk.set(G, true, { by: 'Super', until: Date.now() + 1000 });
      check('...24 hours again, and when the time is up it goes back to the bot', back.ok && (await tk.tick({ handleMessage: async () => {} }, Date.now() + 5000)) === 1 && !tk.active(G) && tk.view(G).by === 'the 24-hour timer');
      check('a phone chat is not a group: takeover there is as before', !tk.isGroup('919800000000@cloud') && tk.isGroup(G));
    }
    // Case F: nothing new during the takeover.
    tk.set(A, true, { by: 'Prateek' });
    r167 = await tk.handBack(bot167, A, { by: 'Prateek' });
    check('no new message: handback sends nothing', r167.result === 'nothing pending' && out.length === 0 && seen.length === 0);

    // A message waiting when the takeover starts is the admin's to answer.
    const C = '919800000303@cloud';
    tr.onMessage(() => true); // a later handler, as on the live line
    const slow = line.handlers.shift(); // the bot is "thinking": its handler does not run
    await say167(C, 'Honda City ka side mirror chahiye');
    line.handlers.unshift(slow);
    tk.set(C, true, { by: 'Arun' });
    check('a message not yet answered when the takeover starts goes on the pending list', tk.view(C).pending.length === 1);

    // Two admins at once: the second, on an older view, is refused.
    const v167 = tk.view(C).version;
    const first = await tk.handBack({ handleMessage: async () => true, transport: tr }, C, { by: 'Arun', version: v167 });
    const second = tk.set(C, true, { by: 'Shubham', version: v167 });
    check('two admins: a toggle made on an older view is refused', first.ok && second.conflict && !tk.active(C));

    // Taken over again while the bot is writing: its reply is not sent.
    tk.set(A, true, { by: 'Prateek' });
    await say167(A, 'Rate kya hai?');
    out.length = 0;
    r167 = await tk.handBack({ transport: tr, async handleMessage(m) { tk.set(A, true, { by: 'Shubham' }); await tr.sendToChat(m.chatId, 'stale reply'); return true; } }, A, { by: 'Prateek' });
    check('taken over again mid-reply: the stale reply is not sent, the message stays unanswered', r167.result === 'still taken over' && out.length === 0 && tk.view(A).pending.length === 1, JSON.stringify(r167));

    // A refused admin send answers nothing.
    failNext = true;
    let refused167 = null;
    await admin167(A, 'This will fail').catch((e) => (refused167 = e));
    check('an admin send WhatsApp refused does not mark the question answered', refused167 && tk.view(A).pending.length === 1);

    // A restart in the middle of a handover does not answer again by itself.
    store.load().takeover.chats[tk.key(A)].resume = { status: 'processing', at: Date.now() };
    tk.onBoot();
    check('a handover cut off by a restart is marked, not re-run', tk.view(A).resume.status === 'interrupted' && tk.view(A).pending.length === 1 && tk.active(A));
    check('the takeover itself survives (it is in state.json)', Boolean(store.load().takeover.chats[tk.key(A)].on));
    check('every toggle is in the audit with who did it', store.load().takeover.audit.filter((a) => a.by === 'Shubham').length >= 1);

    // The admin only PROMISED (28 Oct, live, 917355374975: "68p Air filter
    // hai" -> "yess sirrr", "check kar rha hu sir" -> handed back, silence).
    tk._reset();
    const ai167 = require('../src/core/ai');
    const D = '919800000404@cloud';
    const promise167 = (sys, user) => (/"open"/.test(sys) ? { open: /check kar|batata/i.test(user) } : { ackOnly: false });
    ai167._setModel(promise167);
    seen.length = 0;
    out.length = 0;
    tk.set(D, true, { by: 'Shubham' });
    await say167(D, '68p Air filter hai');
    await admin167(D, 'yess sirrr');
    await admin167(D, 'check kar rha hu sir');
    out.length = 0;
    r167 = await tk.handBack(bot167, D, { by: 'Shubham' });
    check('the admin only promised to check: the bot takes the question up at the handover', r167.result === "answered after the admin's promise" && seen.length === 1 && seen[0].body === '68p Air filter hai' && out.length === 1, JSON.stringify(r167));
    check('...with the admin\'s promise in its context', /Admin \(Prateek\): check kar rha hu sir/.test(seen[0].context), seen[0].context);
    seen.length = 0;
    out.length = 0;
    tk.set(D, true, { by: 'Shubham' });
    await say167(D, 'Price?');
    await admin167(D, 'Price ₹450 hai, stock mein hai.');
    out.length = 0;
    r167 = await tk.handBack(bot167, D, { by: 'Shubham' });
    check('...but when the admin answered, nothing more is sent', r167.result === 'nothing pending' && seen.length === 0 && out.length === 0, JSON.stringify(r167));
    ai167._setModel(null);
    tk._reset();
  }
  {
    // [168] Nothing in stock: no draft SO, but the advance order is offered
    // (founder, 28 Oct, live, Shubham Maurya: "advance order punch kardo" got
    // "no part in stock confirmed" three times).
    const cd168 = require('../src/core/cartDraft');
    const asked168 = [];
    const o168 = { id: 'ORD-168', chatId: 'sim-168', status: 'draft', lines: [{ partNo: '11115M74L00', item: '11115M74L00', qty: 16, available: 0, source: 'portal' }, { partNo: '11610M55RB0', item: '11610M55RB0', qty: 2, available: 0, source: 'portal' }] };
    const fakeBot168 = { async offerEta(order, res, so, opts) { asked168.push({ res, so, opts }); return { consentAsked: true, lines: res.skipped }; } };
    const ok168 = await cd168.offerAdvance(fakeBot168, 'sim-168', o168);
    check('nothing in stock: the advance order is asked for every part, after the reply', ok168 && asked168.length === 1 && asked168[0].res.skipped.length === 2 && asked168[0].so === null && asked168[0].opts.afterReply === true && o168.status === 'eta-offered');
    check('...and the agent is told so in one line, not "no part in stock confirmed"', /advance order/.test(cd168.TEXT.advanceAsked) && !/cart dikhao/.test(cd168.TEXT.advanceAsked));
    const none168 = await cd168.offerAdvance({ offerEta: async () => null }, 'sim-168b', { id: 'ORD-168b', lines: [{ partNo: 'X', qty: 1 }], status: 'draft' });
    check('...when nothing can be offered (unknown parts), the old message stays', none168 === false);
  }
  {
    // [169] The group number on Whapi (founder, 28 Oct). Read: only our groups,
    // never our own messages; answered: posted back through Whapi, never SensiBot.
    console.log('\n[169] whapi group');
    const envWas = { t: process.env.WHAPI_TOKEN, g: process.env.WHAPI_GROUP_ID, k: process.env.WHAPI_WEBHOOK_KEY, sg: process.env.SENSIBOT_GROUP_ID };
    process.env.WHAPI_TOKEN = 'test-token';
    process.env.WHAPI_GROUP_ID = '120363412589393678';
    process.env.WHAPI_WEBHOOK_KEY = 'k169';
    process.env.SENSIBOT_GROUP_ID = '120363412589393678';
    const allWas169 = process.env.WHAPI_GROUPS_ALL;
    process.env.WHAPI_GROUPS_ALL = 'false'; // the listed-groups rule first; every group below
    const whapi = require('../src/integrations/whapi');
    const body169 = {
      messages: [
        { id: 'a', from_me: false, type: 'text', chat_id: '120363412589393678@g.us', from: '919811111111', from_name: 'Ravi', text: { body: '16510M65L10 5' } },
        { id: 'b', from_me: true, type: 'text', chat_id: '120363412589393678@g.us', text: { body: 'our own reply' } },
        { id: 'c', from_me: false, type: 'text', chat_id: '120363426275074403@g.us', text: { body: 'another group' } },
        { id: 'd', from_me: false, type: 'text', chat_id: '919811111111@s.whatsapp.net', text: { body: 'a 1:1 chat' } },
        { id: 'e', from_me: false, type: 'image', chat_id: '120363412589393678@g.us', image: { id: 'img1', link: 'https://s3.whapi.cloud/x.jpg', mime_type: 'image/jpeg', caption: 'ye part' } },
      ],
    };
    const got169 = whapi.messagesOf(body169);
    check('whapi: only our group, never our own message, another group or a 1:1', got169.length === 2 && got169[0].text === '16510M65L10 5' && got169[0].senderName === 'Ravi' && got169[1].kind === 'image' && got169[1].text === 'ye part', JSON.stringify(got169));
    check('...the webhook key must be ours', whapi.keyOk('k169') && !whapi.keyOk('nope') && !whapi.keyOk(''));
    {
      // "new" groups: every group joined after the baseline (founder, 28 Oct).
      const was = process.env.WHAPI_GROUP_ID;
      const realF = global.fetch;
      process.env.WHAPI_GROUP_ID = '120363412589393678,new';
      delete store.load().whapi;
      check('new groups: before the baseline is read, no unknown group is answered', !whapi.answers('120363999999999999') && whapi.answers('120363412589393678'));
      const pages = [{ total: 3, groups: [{ id: '120363426275074403@g.us' }, { id: '120363408004418411@g.us' }] }, { total: 3, groups: [{ id: '120363403023594725@g.us' }] }];
      let call = 0;
      global.fetch = async () => ({ ok: true, json: async () => pages[call++] || { total: 3, groups: [] } });
      try {
        await whapi.ensureBaseline();
      } finally {
        global.fetch = realF;
      }
      check('...after it: the groups it was already in stay silent', !whapi.answers('120363426275074403') && !whapi.answers('120363403023594725') && store.load().whapi.baseline.length === 3);
      check('...a group it is added to later is answered; a named one always', whapi.answers('120363999999999999') && whapi.answers('120363412589393678'));
      delete store.load().whapi;
      process.env.WHAPI_GROUP_ID = was;
    }
    {
      // EVERY GROUP THE NUMBER IS IN (founder, 29 Oct): the groups it was already in too.
      delete process.env.WHAPI_GROUPS_ALL;
      const all169 = whapi.messagesOf(body169);
      check('every group: a group it was already in is answered too — still never our own message or a 1:1', all169.length === 3 && all169.some((x) => /another group/.test(x.text)) && !all169.some((x) => /our own|1:1/.test(x.text)) && whapi.answers('120363426275074403') && !whapi.answers(''), JSON.stringify(all169.map((x) => x.text)));
      process.env.WHAPI_GROUPS_ALL = 'false';
      check('...WHAPI_GROUPS_ALL=false goes back to the listed groups', !whapi.answers('120363426275074403') && whapi.answers('120363412589393678'));
      if (allWas169 === undefined) delete process.env.WHAPI_GROUPS_ALL;
      else process.env.WHAPI_GROUPS_ALL = allWas169;
    }
    {
      // [170] A group is one customer; staff in it order for that customer
      // (founder, 28 Oct).
      const gcu = require('../src/core/groupCustomer');
      const so170 = require('../src/core/salesOrder');
      const G = 'wag-120363412589393678@whapi';
      delete store.load().groupCustomers;
      check('group: no customer until one is linked', gcu.get(G) === null);
      gcu.set(G, { found: true, buyerId: 8097, branchId: 23, name: 'ujjwal test 1' }, 'Roshan');
      check('...linked once, kept in state.json, with who set it', gcu.get(G).buyerId === 8097 && store.load().groupCustomers[G].by === 'Roshan');
      so170.activate(G, gcu.get(G));
      check('...the staff in the group order for it without picking anyone', (so170.activeCustomer(G) || {}).buyerId === 8097);
      const ai170 = require('../src/core/ai');
      ai170._setModel((sys, user) => ({ forBot: /punch|16510|haan/i.test(JSON.parse(user).staffMessage) }));
      check('...a staff instruction is for the bot; talk to the customer is not', (await gcu.forBot('57420M67L00 5 add karo aur order punch karo', '')) && !(await gcu.forBot('ok sir kal tak aa jayega', '')) && (await gcu.forBot('haan', 'Sahi hai? (haan / nahi)')));
      ai170._setModel(null);
      const route170 = require('../src/pipeline/route');
      const adminNo = (require('../src/config').adminNumbers || [])[0];
      if (adminNo) check('...an admin in a Whapi group is heard (not in other groups)', route170.forBot({ isGroup: true, whapiGroup: '120363412589393678', chatId: G, from: adminNo }) && !route170.forBot({ isGroup: true, chatId: '1203@g.us', groupId: '1203@g.us', from: adminNo }));
      so170.clear(G);
      delete store.load().groupCustomers;
    }
    {
      // [171] A new customer's WhatsApp group (founder, 28 Oct).
      const cg = require('../src/core/customerGroup');
      const answers171 = { name: 'M/S DEMO AUTO', phone: '919800001111', contactPhone: '9800002222', createdByPhone: '919217030413', createdByName: 'Rajeev' };
      const members171 = cg.membersFor(answers171);
      // 29 Oct (founder): N.K. Jain, Arun Sir and the customer's agent; never Prateek Sir.
      check('new customer group: customer, POC, N.K. Jain, Arun Sir and the agent who opened it — never Prateek Sir', ['919800001111', '919800002222', '919810238966', '919773900582', '919217030413'].every((p) => members171.includes(p)) && members171.length === 5 && !members171.includes('919217030421') && !members171.includes('919999492550'), JSON.stringify(members171));
      check("...the customer's mapped agent comes in place of the one who opened it", cg.membersFor({ ...answers171, agentPhone: '919953943927' }).includes('919953943927') && !cg.membersFor({ ...answers171, agentPhone: '919953943927' }).includes('919217030413'));
      check('...named "<Firm> X Cartrends"', cg.nameFor('M/S DEMO AUTO') === 'M/S DEMO AUTO X Cartrends');
      const realF171 = global.fetch;
      const calls171 = [];
      global.fetch = async (url, opts) => {
        const u = String(url);
        calls171.push({ u, body: opts && opts.body });
        if (/\/groups$/.test(u)) return { ok: true, status: 200, json: async () => ({ group_id: '120363000000000171@g.us' }) };
        if (/\/invite$/.test(u)) return { ok: true, status: 200, json: async () => ({ invite_code: 'INV171' }) };
        return { ok: true, status: 200, json: async () => ({ sent: true, message: { id: 'wh' } }) };
      };
      const sales171 = [];
      const bot171 = { transport: { async sendText(to, text) { if (String(to).endsWith('800001111')) throw new Error('outside 24h'); sales171.push({ to, text }); return 'id'; } } };
      try {
        delete store.load().customerGroups;
        const g171 = await cg.create(bot171, { accountId: 99171, firm: 'M/S DEMO AUTO', answers: answers171, branchId: 23 });
        check('...the group is made with all of them, and its link sent to each', g171.groupId === '120363000000000171' && g171.link === 'https://chat.whatsapp.com/INV171' && g171.sentTo.length === 5 && !g171.failed.length, JSON.stringify(g171));
        check('...on the sales number, else from the group number', sales171.length === 4 && calls171.some((c) => /messages\/text/.test(c.u) && /800001111/.test(c.body)) && /chat\.whatsapp\.com\/INV171/.test(sales171[0].text));
        check('...and the group IS that customer from its first message', (require('../src/core/groupCustomer').get('wag-120363000000000171@whapi') || {}).buyerId === 99171);
        const again171 = await cg.create(bot171, { accountId: 99171, firm: 'M/S DEMO AUTO', answers: answers171 });
        check('...never a second group for the same account', again171.skipped === 'already has a group' && calls171.filter((c) => /\/groups$/.test(c.u)).length === 1);
      } finally {
        global.fetch = realF171;
        delete store.load().customerGroups;
        delete store.load().groupCustomers;
      }
    }
    {
      // [172] A group on the dashboard is one chat, each message with who wrote it.
      const cl = require('../src/core/chatLog');
      const G172 = 'wag-120363000000000172@whapi';
      cl.incoming('customer', { from: '919811110172', chatId: G172, chatName: 'Demo X Cartrends', isGroup: true, whapiGroup: '120363000000000172', profileName: 'Ravi', body: 'ARVM001605 2' });
      cl.incoming('customer', { from: '919217030415', chatId: G172, chatName: 'Demo X Cartrends', isGroup: true, whapiGroup: '120363000000000172', profileName: 'Ronak', body: 'order punch karo' });
      cl.outgoing('customer', G172, 'Cart: ARVM001605 × 2');
      const rows172 = cl.chats({ limit: 500 }).filter((c) => String(c.key).includes('120363000000000172'));
      const msgs172 = cl.messages(G172);
      check('group on the dashboard: one chat for the group, not one per sender', rows172.length === 1 && rows172[0].key === G172 && rows172[0].count === 3, JSON.stringify(rows172));
      check('...each message says who wrote it', msgs172.filter((e) => e.dir === 'in').map((e) => e.sender).join(',') === 'Ravi,Ronak' && msgs172[0].phone === '919811110172');
    }
    {
      // [174] Group answers from the report (founder, 28 Oct, "Test whapi 2").
      const gc174 = require('../src/core/groupCustomer');
      const G174 = 'wag-120363000000000174@whapi';
      delete store.load().groupCustomers;
      gc174.set(G174, { found: true, buyerId: 8366, name: 'Customer Testing' }, null);
      check('group: an old link learns the account number when it writes', gc174.notePhone(G174, '917321807046') && gc174.get(G174).phone === '917321807046');
      const ctx174 = require('../src/agent/context');
      check('...the ledger / orders / "who am I" read the group account, whoever asks', ctx174.accountPhone({ chatId: G174, phone: '916388059016' }) === '917321807046' && ctx174.accountPhone({ chatId: '916388059016@cloud', phone: '916388059016' }) === '916388059016');
      const env174 = require('../src/agent/incoming').envelope({ whapiGroup: '120363000000000174', chatId: G174, chatName: 'Test whapi 2', profileName: 'Shaad Ahmad', from: '916388059016', body: 'Mera naam kya hai' }, { text: 'Mera naam kya hai' });
      check('...the agent is told who is speaking and whose group it is', /written by Shaad Ahmad \(\+916388059016\)/.test(env174) && /account "Customer Testing"/.test(env174), env174);
      const realF174 = global.fetch;
      const sent174 = [];
      global.fetch = async (url, opts) => (sent174.push(JSON.parse(opts.body)), { ok: true, status: 200, json: async () => ({ sent: true, message: { id: 'q' } }) });
      const tokWas = process.env.WHAPI_TOKEN;
      process.env.WHAPI_TOKEN = 'test-token';
      try {
        const wh174 = require('../src/integrations/whapi');
        wh174.replyTo('120363000000000174', 'PrDY6fdS1ErYqWg');
        await wh174.postToGroup('Ji, cart mein add kar diya', { group: '120363000000000174' });
        check('...the reply quotes the message it answers', sent174[0] && sent174[0].quoted === 'PrDY6fdS1ErYqWg', JSON.stringify(sent174));
      } finally {
        global.fetch = realF174;
        if (tokWas === undefined) delete process.env.WHAPI_TOKEN;
        else process.env.WHAPI_TOKEN = tokWas;
        delete store.load().groupCustomers;
      }
    }
    {
      // [173] No new customer in a group (founder, 28 Oct).
      const cc173 = require('../src/core/customerCreate');
      const said173 = cc173.start('wag-120363000000000173@whapi', '919217030415', (en, hi) => hi, { forSomeoneElse: true });
      check('no account form in a group — a plain line, and no form opened', /Group mein naya customer account nahi banta/.test(said173) && !cc173.pending('wag-120363000000000173@whapi') && cc173.inGroup('120363@g.us~919811111111') && !cc173.inGroup('919811111111@cloud'));
    }
    const route169 = require('../src/pipeline/route');
    const gm169 = { isGroup: true, whapiGroup: '120363412589393678', chatId: 'wag-120363412589393678@whapi', from: '919811111111' };
    check('...a member of a Whapi group is answered as themselves (their number), in the group', route169.forBot(gm169) && require('../src/core/groupChat').groupOf(require('../src/core/groupChat').memberKey(gm169.chatId, gm169.from)) === gm169.chatId);
    const realFetch = global.fetch;
    const posted = [];
    global.fetch = async (url, opts) => {
      posted.push({ url: String(url), body: opts && opts.body });
      return { ok: true, status: 200, json: async () => ({ sent: true, message: { id: 'wamid.wh1' } }) };
    };
    try {
      const CT = require('../src/wa/cloudTransport');
      const ct = new (CT.CloudTransport || CT)('customer', 'test');
      const id169 = await ct.sendToChat('wag-120363412589393678@whapi', 'Ji, 16510M65L10 stock mein hai.');
      check('a reply to the group goes out through Whapi, to the group, not SensiBot', id169 === 'wamid.wh1' && posted.length === 1 && /gate\.whapi\.cloud\/messages\/text/.test(posted[0].url) && /120363412589393678@g\.us/.test(posted[0].body) && !/sensibot/.test(posted[0].url), JSON.stringify(posted));
      posted.length = 0;
      await ct.sendDocument('wag-120363412589393678@whapi', Buffer.from('%PDF-1.4 test'), 'Draft SO - Demo.pdf', 'application/pdf', 'Draft SO - Demo');
      await ct.sendImage('wag-120363412589393678@whapi', Buffer.from('jpegbytes'), 'image/jpeg', 'Pay here');
      const doc169 = JSON.parse(posted[0].body);
      const img169 = JSON.parse(posted[1].body);
      check('a PDF to the group goes as the file itself, named, with its caption', /messages\/document$/.test(posted[0].url) && /^data:application\/pdf;name=Draft%20SO%20-%20Demo\.pdf;base64,/.test(doc169.media) && doc169.filename === 'Draft SO - Demo.pdf' && doc169.caption === 'Draft SO - Demo', JSON.stringify(posted[0]).slice(0, 300));
      check('...and a photo as the photo', /messages\/image$/.test(posted[1].url) && /^data:image\/jpeg;base64,/.test(img169.media) && img169.caption === 'Pay here');
    } finally {
      global.fetch = realFetch;
      for (const [k, v] of Object.entries({ WHAPI_TOKEN: envWas.t, WHAPI_GROUP_ID: envWas.g, WHAPI_WEBHOOK_KEY: envWas.k, SENSIBOT_GROUP_ID: envWas.sg })) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }
  // [177] Group review fixes 1-3 (founder, 29 Oct).
  console.log('\n[177] groups: quiet where no customer is, out of people\'s talk, one message per answer');
  {
    const gc177 = require('../src/core/groupCustomer');
    check('the bot is called by name: "bot", "@bot", or its own @id', gc177.addressedToBot('bot hyundai stock batao') && gc177.addressedToBot('@Bot 16510M65L10') && !gc177.addressedToBot('robot toy') && !gc177.addressedToBot('plz share hyundai stock'));
    const ai177 = require('../src/core/ai');
    const was177 = { av: ai177.modelAvailable, st: ai177._stubbed };
    ai177.modelAvailable = () => false;
    ai177._stubbed = () => false;
    try {
      check('a customer\'s @mention to a person is not for the bot; a part question is', !(await gc177.customerForBot('@214645436579871 कृपया जवाब दे', 'Ji, kaun sa part?')) && (await gc177.customerForBot('16510M65L10 5 pcs', null)) && (await gc177.customerForBot('@214645436579871 16510M65L10 ka rate', null)) === false);
    } finally {
      ai177.modelAvailable = was177.av;
      ai177._stubbed = was177.st;
    }
    // A staff group (no customer linked): a staff note gets no reply; calling the bot does.
    const g177 = '120363999000000177';
    const envG177 = process.env.WHAPI_GROUP_ID;
    process.env.WHAPI_GROUP_ID = '120363412589393678';
    customer.transport.outbox.length = 0;
    const staff177 = config.salesTeamNumbers[0];
    const mk177 = (from, body) => ({ from, chatId: `wag-${g177}@whapi`, chatName: 'Sales Order', isGroup: true, whapiGroup: g177, profileName: 'Fixture', id: 'w177-' + Math.random(), contextId: null, body, buttonId: null, hasMedia: false, mediaType: 'text', fileName: '', location: null, sentAt: Date.now() });
    try {
      await customer.handleMessage(mk177(staff177, 'Gams Auto'));
      await customer.handleMessage(mk177('919811000777', 'Thanks sir for making payment Have a nice day'));
      check('a staff or vendor group with no customer: no reply to a note, a thanks or a vendor', customer.transport.outbox.length === 0, JSON.stringify(customer.transport.outbox.map((x) => x.text).slice(0, 3)));
    } finally {
      if (envG177 === undefined) delete process.env.WHAPI_GROUP_ID;
      else process.env.WHAPI_GROUP_ID = envG177;
    }
    const bub177 = require('../src/bots/customerBot')._bubbles('• *P001809* — Motul CNG\n\nYahi add kar dun cart mein, sir?');
    check('...(1:1 chats still get two bubbles; groups get the reply as one message)', bub177.length === 2);
  }
  // [183] A customer is asked before ordering a part they ordered recently; an agent is not (founder, 3 Nov).
  console.log('\n[183] a repeat of a recent order: the customer is asked');
  {
    const ro = require('../src/core/repeatOrder');
    const was = portal.recentOrders;
    const ist = (ms) => new Date(ms + 5.5 * 3600 * 1000).toISOString().replace('Z', '');
    const now = Date.now();
    const o = () => ({ id: 'ORD-183', portalCustomer: { name: 'Repeat Motors', buyerId: 183 }, lines: [{ partNo: 'AB-183', qty: 2, available: 5, rate: 10 }, { partNo: 'CD-183', qty: 1, available: 0, rate: 10 }] });
    try {
      portal.recentOrders = async () => [
        { order_id: 900, order_date: ist(now - 2 * 3600 * 1000), customer_name: 'Repeat Motors', status: 'confirmed', do_status: 'confirmed', lines: [{ part_no: 'AB-183', quantity: 4 }] },
        { order_id: 901, order_date: ist(now - 3600 * 1000), customer_name: 'Repeat Motors', status: 'cancelled', do_status: 'cancelled', lines: [{ part_no: 'AB-183', quantity: 9 }] },
        { order_id: 902, order_date: ist(now - 3600 * 1000), customer_name: 'Repeat Motors Two', status: 'confirmed', lines: [{ part_no: 'AB-183', quantity: 8 }] },
        { order_id: 903, order_date: ist(now - 3600 * 1000), customer_name: 'Repeat Motors', status: 'confirmed', lines: [{ part_no: 'CD-183', quantity: 1 }] },
      ];
      const list = await ro.find(o());
      check('the recent order of this very customer is found; cancelled, another firm and parts not going in are not', list.length === 1 && list[0].orderId === 900 && list[0].qty === 4, JSON.stringify(list));
      const order = o();
      const q = await ro.question(order, (en, hi) => hi);
      check('...the customer is asked, with the part and the order', /AB-183/.test(q) && /order 900/.test(q) && /Phir se order karna hai/.test(q), q);
      check('...once per cart', (await ro.question(order, (en, hi) => hi)) === null);
      order.lines[0].qty = 3;
      check('...a changed cart is asked again', Boolean(await ro.question(order, (en, hi) => hi)));
      check('an order older than the days looked back is not', (await ro.find(o(), now + 8 * 24 * 3600 * 1000)).length === 0);
      // Held in the bot, not on the portal yet (founder, 3 Nov).
      portal.recentOrders = async () => [];
      const hold183 = { id: 'ORD-183H', status: 'awaitingPayment', heldAt: now - 3600 * 1000, punchedBy: config.salesTeamNumbers[1], chatId: config.salesTeamNumbers[1] + '@cloud', portalCustomer: { name: 'Repeat Motors', buyerId: 183 }, lines: [{ partNo: 'AB-183', qty: 4, available: 4 }] };
      store.orders().push(hold183);
      const h183 = await ro.question(o(), (en, hi) => hi, { phone: config.salesTeamNumbers[0], customer: { name: 'Repeat Motors', buyerId: 183 } });
      check('an order held for payment counts: the next agent is asked, and told it is waiting', /ORD-183H/.test(h183) && /payment pe ruka hai/.test(h183) && /ne lagaya/.test(h183), h183);
      const hc183 = await ro.question(o(), (en, hi) => hi);
      check("...a customer is too, with no staff name", /ORD-183H/.test(hc183) && !/ne lagaya/.test(hc183), hc183);
      check('...and it does not count against itself', (await ro.find(hold183)).length === 0);
      check('nothing ordered meanwhile: the held order may go in', (await ro.since(hold183)).length === 0);
      portal.recentOrders = async () => [{ order_id: 950, order_date: ist(now - 600 * 1000), customer_name: 'Repeat Motors', status: 'confirmed', lines: [{ part_no: 'AB-183', quantity: 4 }] }];
      const m183 = await ro.since(hold183);
      check('another agent punched it meanwhile: the held order is stopped', m183.length === 1 && m183[0].orderId === 950, JSON.stringify(m183));
      const sent183 = customer.transport.outbox.length;
      const so183 = store.orders().indexOf(hold183);
      await customer.askStaleHeld(hold183, 'Repeat Motors');
      const said183 = customer.transport.outbox.slice(sent183).map((x) => x.text || '').join(' ');
      check('...its agent is told which order, and asked to recall it', /order 950/.test(said183) && /recall ORD-183H/.test(said183), said183);
      portal.recentOrders = async () => [{ order_id: 951, order_date: ist(now - 3 * 3600 * 1000), customer_name: 'Repeat Motors', status: 'confirmed', lines: [{ part_no: 'AB-183', quantity: 4 }] }];
      check('...an order from before it was held does not stop it', (await ro.since(hold183)).length === 0);
      store.orders().splice(so183, 1);
      portal.recentOrders = async () => [
        { order_id: 900, order_date: ist(now - 2 * 3600 * 1000), customer_name: 'Repeat Motors', status: 'confirmed', do_status: 'confirmed', lines: [{ part_no: 'AB-183', quantity: 4 }] },
      ];
      // Our staff: who ordered it.
      const sales183 = config.salesTeamNumbers[0];
      const other183 = config.salesTeamNumbers[1];
      const mk = (id, soNumber, punchedBy) => { const x = { id, soNumber, punchedBy, chatId: punchedBy + '@cloud', status: 'confirmed', lines: [] }; store.orders().push(x); return x; };
      mk('ORD-183A', '900', other183);
      const by1 = ro.placedBy({ orderId: 900 }, sales183);
      const name183 = require('../src/core/staffDirectory').whoIsSync(other183).name;
      check('another agent: named', by1.name === (name183 || '+91' + String(other183).slice(-10)), JSON.stringify(by1));
      check('...the same agent: "you"', ro.placedBy({ orderId: 900 }, other183).me === true);
      mk('ORD-183B', '904', '919811000183');
      check('...a customer who ordered for themselves: said so', ro.placedBy({ orderId: 904 }, sales183).customer === true);
      check('...punched elsewhere with no login we know: nobody is named', Object.keys(ro.placedBy({ orderId: 999, userId: 1 }, sales183)).length === 0);
      const a183 = o();
      const q183 = await ro.question(a183, (en, hi) => hi, { phone: sales183, customer: { name: 'Repeat Motors' } });
      check('an agent is told the customer, the part, the order and who, and asked to repeat', /Repeat Motors\* ka order pehle se hai/.test(q183) && /AB-183/.test(q183) && /order 900/.test(q183) && /ne lagaya/.test(q183) && /Order repeat karna hai/.test(q183), q183);
      for (const id of ['ORD-183A', 'ORD-183B']) { const i = store.orders().findIndex((x) => x.id === id); if (i >= 0) store.orders().splice(i, 1); }
      portal.recentOrders = async () => { throw new Error('down'); };
      check('the portal down: no question, the order goes on', (await ro.question(o(), (en) => en)) === null);
    } finally {
      portal.recentOrders = was;
    }
  }
  // [182] Back in stock, to an agent: the whole part name and whose enquiry it was (founder, 3 Nov).
  console.log('\n[182] back in stock to an agent names the part and the customer');
  {
    const rw = require('../src/core/restockWatch');
    const inq = require('../src/core/inquiries');
    const agent182 = config.salesTeamNumbers[0];
    const chat182 = 'sim-' + agent182;
    inq.record({ item: 'RS182A', partNo: 'RS182A', qty: 5, customer: agent182, chatId: chat182, outcome: 'na', available: 0, forCustomer: 'Bhavna Spare Parts' });
    const sent = [];
    const bot = { transport: { sendToChat: async (to, text) => { sent.push({ to, text }); return 'w182'; } } };
    const stock = (lines) => lines.map((l) => (/^RS182/.test(l.item) ? { source: 'portal', available: 1, partName: 'Tensioner | | Baleno / Swift | Petrol | #RS182A' } : { source: 'unavailable', available: 0 }));
    await rw.run(bot, { resolve: async (l) => stock(l) });
    const m182 = (sent.find((x) => x.to === chat182) || {}).text || '';
    check('one part: the customer and the whole name, without its "#part no."', /Bhavna Spare Parts/.test(m182) && /Tensioner \| Baleno \/ Swift \| Petrol/.test(m182) && !/#RS182A/.test(m182), m182);
    inq.record({ item: 'RS182B', partNo: 'RS182B', qty: 1, customer: agent182, chatId: chat182, outcome: 'na', available: 0, forCustomer: 'Kalra Motors' });
    inq.record({ item: 'RS182C', partNo: 'RS182C', qty: 2, customer: agent182, chatId: chat182, outcome: 'na', available: 0 });
    sent.length = 0;
    await rw.run(bot, { resolve: async (l) => stock(l) });
    const l182 = (sent.find((x) => x.to === chat182) || {}).text || '';
    check('several parts: each line has its name, and its customer when known', /RS182B\*? — Tensioner.*Kalra Motors/.test(l182) && /RS182C\*? — Tensioner/.test(l182), l182);
    const cust182 = '919811000182';
    inq.record({ item: 'RS182D', partNo: 'RS182D', qty: 1, customer: cust182, chatId: 'sim-' + cust182, outcome: 'na', available: 0, forCustomer: 'Other Firm' });
    sent.length = 0;
    await rw.run(bot, { resolve: async (l) => stock(l) });
    const c182 = (sent.find((x) => x.to === 'sim-' + cust182) || {}).text || '';
    check("a customer's own message is as before: no customer's name", /RS182D/.test(c182) && !/Other Firm/.test(c182), c182);
    const so182 = require('../src/core/salesOrder');
    const was182 = so182.activeCustomer;
    so182.activeCustomer = () => ({ name: 'Picked Firm' });
    const r182 = inq.recordMany([{ item: 'RS182E', partNo: 'RS182E', qty: 1, source: 'unavailable', available: 0, partName: 'A Part' }], { customer: agent182, chatId: chat182 });
    so182.activeCustomer = was182;
    check('an enquiry keeps the customer they were on, and the name', r182[0].forCustomer === 'Picked Firm' && r182[0].partName === 'A Part', JSON.stringify(r182[0]));
    for (const pn of ['RS182E']) { const all = store.load().inquiries || []; const i = all.findIndex((x) => x.partNo === pn); if (i >= 0) all.splice(i, 1); }
  }
  // [181] A draft they agreed is not asked again (founder, 2 Nov).
  console.log('\n[181] a held or queued punch does not ask for the draft again');
  {
    const cd = require('../src/core/cartDraft');
    const pq181 = require('../src/core/portalQueue');
    const orders181 = require('../src/core/orders');
    const line = (partNo, qty) => ({ partNo, item: partNo, qty, available: qty, rate: 100, source: 'portal' });
    const o181 = { id: 'ORD-181', chatId: 'c181@cloud', lines: [line('A1', 2), line('B1', 1)] };
    check('not agreed before the "haan"', !cd.agreed(o181));
    cd.agree(o181);
    check('agreed once they say "haan"', cd.agreed(o181));
    cd.clear(o181.chatId);
    check("...and it outlives the chat's own record (a queue, a \"hi\")", cd.agreed(o181));
    o181.lines[0].rate = 90;
    check('...a rate that moved: a new draft', !cd.agreed(o181));
    o181.lines[0].rate = 100;
    o181.lines[0].available = 1;
    check('...stock that moved: a new draft', !cd.agreed(o181));
    o181.lines[0].available = 2;
    o181.lines[0].qty = 3;
    check('...another quantity does: a new draft', !cd.agreed(o181));
    o181.lines[0].qty = 2;
    o181.lines.push(line('C1', 1));
    check('...another part does', !cd.agreed(o181));
    o181.lines.pop();
    check('...and after a day it is shown again', cd.agreed(o181) && !cd.agreed(o181, Date.now() + 25 * 60 * 60 * 1000));
    const savedC = orders181.confirm;
    const savedA = pq181.add;
    const savedApp = customer.requestOrderApproval;
    const queued = [];
    let askedAgain = 0;
    customer.requestOrderApproval = async () => (askedAgain++, 1);
    pq181.add = (x) => queued.push(x);
    const held = (id) => { const o = { id, chatId: 'sim-919811000181', status: 'awaitingPayment', lines: [line('A1', 1)], portalCustomer: { name: 'Test 181', buyerId: 181 } }; store.orders().push(o); return o; };
    try {
      orders181.confirm = async () => { throw Object.assign(new Error('down'), { portalDown: true }); };
      const a = held('ORD-181A');
      const wentA = await customer.releaseHeldOrder(a);
      check('paid, portal down: into the queue, no "reply OK"', a.status === 'queued' && queued.length === 1 && queued[0].data.orderId === 'ORD-181A' && !askedAgain && !/OK/.test(wentA.hi), JSON.stringify(wentA));
      orders181.confirm = async () => { throw Object.assign(new Error('HTTP 409 Customer credit control blocked order confirmation'), { status: 409 }); };
      const b = held('ORD-181B');
      const wentB = await customer.releaseHeldOrder(b);
      check('paid, portal says no: the team hears, no "reply OK", and nobody is told it went', wentB.notPlaced === true && !askedAgain && !/OK likhiye/.test(wentB.hi) && b.punchRefused, JSON.stringify(wentB));
    } finally {
      orders181.confirm = savedC;
      pq181.add = savedA;
      customer.requestOrderApproval = savedApp;
      for (const id of ['ORD-181A', 'ORD-181B']) { const i = store.orders().findIndex((o) => o.id === id); if (i >= 0) store.orders().splice(i, 1); }
    }
  }
  // [180] One Maruti part under several numbers: all of them are answered (founder, 2 Nov).
  console.log('\n[180] the same part under other numbers');
  {
    const fam = require('../src/core/partFamily');
    const parts180 = require('../src/core/parts');
    const avail180 = require('../src/core/availability');
    const saved180 = { family: parts180.family, resolve: avail180.resolve };
    const row = (partNo, brand = 'MARUTI') => ({ partNo, name: 'Ignition Coil', brand });
    try {
      check('the stem is what comes before the digits after the last letter', fam.stemOf('33400M68P21') === '33400M68P' && fam.stemOf('23710-M69R20') === '23710M69R' && fam.stemOf('77220M82P005PK') === null);
      parts180.family = async () => [row('33400M68P20'), row('33400M68P21'), row('33400M68P21X'), row('33400M68P201A')];
      check('...its family: other revisions only, not other parts', JSON.stringify(await fam.twinsOf('33400M68P21')) === '["33400M68P20"]');
      parts180.family = async () => [row('12345A67B20', 'HYUNDAI'), row('12345A67B21', 'HYUNDAI')];
      check('...and only for Maruti', (await fam.twinsOf('12345A67B21')).length === 0);
      fam._reset();
      parts180.family = async () => [row('33400M68P20'), row('33400M68P21')];
      avail180.resolve = async (ls) => ls.map((l) => ({ item: l.item, partNo: l.item, qty: l.qty, source: 'portal', available: 3 }));
      const a180 = await fam.expand({ chatId: 'c180', asked: ['33400M68P21'], lines: [{ partNo: '33400M68P21', source: 'portal', available: 0 }], ctx: {}, qtyOf: () => 4 });
      check('asked for one: its twin is added, at the same quantity', a180.found && a180.add.length === 1 && a180.add[0].item === '33400M68P20' && a180.add[0].qty === 4 && !a180.replace.size, JSON.stringify(a180));
      const b180 = await fam.expand({ chatId: 'c180', asked: ['33400M68P20'], lines: [{ partNo: '33400M68P20', source: 'portal', available: 3 }], ctx: {} });
      check('...their pick, checked again, does not bring the question back', !b180.found && !b180.add.length);
      const c180 = await fam.expand({ chatId: 'c180b', asked: ['33400M68P22'], lines: [{ item: '33400M68P22', source: 'unidentified' }], ctx: {} });
      check('a number the portal does not know gives its place to its family', c180.found && c180.replace.get(0) && /33400M68P2[01]/.test(c180.replace.get(0).item) && c180.add.length === 1, JSON.stringify([...c180.replace]));
      avail180.resolve = async (ls) => ls.map((l) => ({ item: l.item, source: 'unidentified' }));
      const d180 = await fam.expand({ chatId: 'c180c', asked: ['33400M68P21'], lines: [{ partNo: '33400M68P21', source: 'portal' }], ctx: {} });
      check('a twin the portal does not know is not offered', !d180.found && !d180.add.length);
      avail180.resolve = async () => { throw new Error('portal down'); };
      const e180 = await fam.expand({ chatId: 'c180d', asked: ['33400M68P21'], lines: [{ partNo: '33400M68P21', source: 'portal' }], ctx: {} });
      check('...and a failure there never costs the answer', !e180.found);
      parts180.family = async () => null;
      check('no catalogue: nothing to add', !(await fam.expand({ chatId: 'c180e', asked: ['33400M68P21'], lines: [{ partNo: '33400M68P21', source: 'portal' }], ctx: {} })).found);
    } finally {
      parts180.family = saved180.family;
      avail180.resolve = saved180.resolve;
      fam._reset();
    }
  }
  // [186] Founder's report on 12 groups, 3 Nov.
  console.log('\n[186] the report on the groups');
  {
    const names186 = require('../src/core/teamNames');
    const gc186 = require('../src/core/groupCustomer');
    names186._reset();
    check('an enquiry number is not read by a customer', names186.tidied('approval ke liye gayi hui hai (INQ-MW0EHS3N-ADV). Order number yahin') === 'approval ke liye gayi hui hai. Order number yahin', names186.tidied('approval ke liye gayi hui hai (INQ-MW0EHS3N-ADV). Order number yahin'));
    check('...nor a word put before a fixed text', names186.tidied('STAY: ⚠️ *X* ka order pehle se hai') === '⚠️ *X* ka order pehle se hai');
    check('...ordinary words stay', names186.tidied('NOTE: 2 pcs') === 'NOTE: 2 pcs');
    check('...our own people still read them', names186.forReader('INQ-AB12 ok', '919999492550') === 'INQ-AB12 ok');
    check('names one of ours', names186.namesOurPerson('Arun Ji request you to please confirm price and availability of all the above items') && !names186.namesOurPerson('Please send number wise'));
    check('straight after the bot: for the bot', (await gc186.customerForBot('Please send number wise', 'list', '', { justAfterBot: true })) === true && (await gc186.customerForBot('No Leave', 'list', '', { justAfterBot: true })) === true);
    check('...not an @mention', (await gc186.customerForBot('@214645436579871 please reply', 'x', '', { justAfterBot: true })) === false);
    // Staff in a customer's group.
    const media186 = require('../src/pipeline/media');
    gc186.set('wag-120363000000186000@whapi', { found: true, buyerId: 18600, name: 'Sample 186', phone: '919000018601' }, null, '919000018601');
    check("a staff file or unread photo in a customer's group is for the customer", media186._staffToCustomerGroup({ whapiGroup: '120363000000186000', chatId: 'wag-120363000000186000@whapi' }) === true && media186._staffToCustomerGroup({ whapiGroup: '120363000000186999', chatId: 'wag-120363000000186999@whapi' }) === false && media186._staffToCustomerGroup({ chatId: '919000018600@cloud' }) === false);
    // A different part from the one written.
    const po186 = require('../src/core/partOptions');
    const commerce186 = require('../src/agent/tools/commerce');
    const parts186 = require('../src/agent/tools/parts');
    const portal186 = require('../src/integrations/dealerPortal');
    const was186 = portal186.searchByName;
    const chat186 = 'sim-919000018602';
    portal186.setMockStock([{ part_no: 'GOAL186', name: 'Bumper | Swift', quantity: 5, price: 500, mrp: 600, vendor: 'K' }]);
    po186.noteInstead(chat186, ['GOAL186'], '17821M55R00');
    const cfg186 = { configurable: { chatId: chat186, phone: '919000018602', bot: customer, customer: { buyerId: 18602, accountId: 18602, name: 'Sample', found: true } } };
    const s186 = JSON.parse(await commerce186.checkStockAndPrice.invoke({ partNumbers: ['GOAL186'], quantities: [2] }, cfg186));
    check('a part in place of the number written: said and asked, nothing in the cart', s186.insteadAsked === true && /17821M55R00/.test(s186.show) && /GOAL186/.test(s186.show) && /Kya yahi part|Is this the part/.test(s186.show) && !orders.findDraft(chat186), JSON.stringify(s186).slice(0, 300));
    const t186 = JSON.parse(await commerce186.checkStockAndPrice.invoke({ partNumbers: ['GOAL186'], quantities: [2] }, cfg186));
    check('...asked once: then as usual', !t186.insteadAsked && t186.compiled === true && orders.findDraft(chat186).lines.length === 1, JSON.stringify(t186).slice(0, 300));
    orders.cancel(orders.findDraft(chat186));
    try {
      portal186.searchByName = async () => ({ total: 1, top: [{ partNo: '71731M68P00', name: 'Bumper| Front Side' }] });
      const f186 = JSON.parse(await parts186.findPart.invoke({ description: 'Bracket 71731M68P00', carUnknown: true }, cfg186));
      check('a number written and on the portal is that part, whatever word came with it', f186.result === 'found' && f186.parts[0].partNo === '71731M68P00' && /does not fit/.test(f186.nextStep), JSON.stringify(f186).slice(0, 300));
    } finally {
      portal186.searchByName = was186;
    }
    names186._reset();
  }
  // [185] Founder, 3 Nov, Shubham Maurya's wipers: several parts fit: all shown, with stock and name.
  console.log('\n[185] every option shown with its stock and name');
  {
    const po185 = require('../src/core/partOptions');
    const lines185 = [
      { partNo: 'CTWIPER24INCH', partName: 'Wiper Blade 24 INCH', available: 0, source: 'unavailable', mrp: 799 },
      { partNo: 'CTWBSI26P-24INCH', partName: 'Wiper Blade | 24 Inches', available: 6, source: 'portal', mrp: 799 },
      { partNo: 'CTWBSI26P-16 Inch', partName: 'Wiper Blade | 16 Inches', available: 3, source: 'portal', mrp: 399 },
      { partNo: 'CTWIPER16INCH', partName: 'Wiper Blade 16 INCH', available: 2, source: 'portal', mrp: 399 },
    ];
    const r185 = po185.heldText([['wiper 24', ['CTWIPER24INCH', 'CTWBSI26P-24INCH']], ['wiper 16', ['CTWIPER16INCH', 'CTWBSI26P-16 Inch']]], lines185, (en) => en);
    check('all of them, each with its name and stock', /CTWIPER24INCH/.test(r185.text) && /Wiper Blade 24 INCH/.test(r185.text) && /Not available/.test(r185.text) && /CTWBSI26P-24INCH/.test(r185.text) && /In stock \(6\)/.test(r185.text) && /In stock \(3\)/.test(r185.text), r185.text);
    check('...what is in stock comes first, marked to answer', r185.chooseFrom[0].options[0].partNo === 'CTWBSI26P-24INCH' && r185.chooseFrom[0].options[0].mark === '1a' && r185.chooseFrom[0].options[0].inStock === true && r185.chooseFrom[0].options[1].inStock === false && r185.chooseFrom[1].options[1].mark === '2b', JSON.stringify(r185.chooseFrom));
    const whole185 = po185.heldText([['y', ['CTWIPER24INCH', 'CTWIPER16INCH']]], [{ partNo: 'CTWIPER24INCH', available: 0, stockTotal: 0, otherBranches: [{ name: 'CT_CC', qty: 4 }] }, { partNo: 'CTWIPER16INCH', available: 1, stockTotal: 9 }], (en) => en);
    check('...the whole count, not the one piece checked, and other branches', /In stock \(9\)/.test(whole185.text) && /CT_CC 4/.test(whole185.text) && whole185.chooseFrom[0].options[0].partNo === 'CTWIPER16INCH', whole185.text);
    check('...a part the portal did not answer for is still listed, as not available', /GHOST185/.test(po185.heldText([['x', ['GHOST185', 'CTWIPER16INCH']]], lines185, (en) => en).text));
    check('...and it is one message', require('../src/bots/customerBot')._bubbles(r185.text).length === 1, JSON.stringify(require('../src/bots/customerBot')._bubbles(r185.text)));
    // Through add_to_order, as Shubham's list went.
    const portal185 = require('../src/integrations/dealerPortal');
    const so185 = require('../src/core/salesOrder');
    const was185 = so185.activeCustomer;
    const chat185 = 'sim-919000018500';
    try {
      portal185.setMockStock([
        { part_no: 'CTWIPER24INCH', name: 'Wiper Blade 24 INCH', quantity: 0, price: 799, mrp: 799, vendor: 'K' },
        { part_no: 'CTWBSI26P-24INCH', name: 'Wiper Blade | 24 Inches', quantity: 6, price: 187, mrp: 799, vendor: 'K' },
        { part_no: 'SERVO185', name: 'Car Engine Oil', quantity: 8, price: 1260, mrp: 1824, vendor: 'K' },
      ]);
      so185.activeCustomer = () => ({ buyerId: 18500, accountId: 18500, name: 'Sample 185', found: true });
      po185.markChoice(chat185, 'Cartrend wiper blade 24 inch', ['CTWIPER24INCH', 'CTWBSI26P-24INCH']);
      const add185 = require('../src/agent/tools/staffOrders').TOOLS.find((x) => x.name === 'add_to_order');
      const cfg185 = (body) => ({ configurable: { chatId: chat185, phone: '919000018500', bot: customer, message: { body, receivedAt: Date.now() } } });
      const a185 = JSON.parse(await add185.invoke({ items: [{ partNumber: 'SERVO185', qty: 8 }, { partNumber: 'CTWIPER24INCH', qty: 2 }], forThisCustomer: true }, cfg185('Ecstar 8pcs cartrend wiper 24inch 2pcs')));
      const cart185 = orders.findDraft(chat185);
      check('add_to_order: the clear part goes in; the choice is shown in the same answer', cart185 && cart185.lines.length === 1 && /SERVO185/.test(a185.show) && /CTWIPER24INCH/.test(a185.show) && /CTWBSI26P-24INCH/.test(a185.show) && /Stock mein \(\d+\)|In stock \(\d+\)/.test(a185.show) && /1a/.test(a185.show) && a185.chooseFrom[0].qty === 2 && a185.chooseFrom[0].options[0].partNo === 'CTWBSI26P-24INCH', JSON.stringify(a185).slice(0, 500));
      await new Promise((r) => setTimeout(r, 5));
      const b185 = JSON.parse(await add185.invoke({ items: [{ partNumber: 'CTWBSI26P-24INCH', qty: 2 }], forThisCustomer: true }, cfg185('1a')));
      check('...their pick then goes in', b185.addedToCart === true && orders.findDraft(chat185).lines.length === 2, JSON.stringify(b185).slice(0, 300));
    } finally {
      so185.activeCustomer = was185;
      const c185 = orders.findDraft(chat185);
      if (c185) orders.cancel(c185);
    }
  }
  // [184] Founder, 3 Nov, Future Force: "Q" means "kyu": asked back, not a customer's name.
  console.log('\n[184] a short reply to "which customer?"');
  {
    const gp184 = require('../src/core/groupPayment');
    const was184 = { op: customer.isOperator, find: customer.findPayerForAgent, read: gp184.readAnswer };
    const chat184 = 'wag-120363000000184000@whapi';
    const from184 = '919000018400';
    const options184 = [{ id: 1, name: 'Shri Shyam Motor' }, { id: 2, name: 'New Shri Shyam Motors' }];
    const m184 = (body) => ({ from: from184, chatId: chat184, chatName: 'Group 184', isGroup: true, whapiGroup: '120363000000184000', profileName: 'Agent', id: 'q184-' + Math.random(), contextId: null, body, buttonId: null, hasMedia: false, mediaType: 'text', fileName: '', location: null, sentAt: Date.now() });
    const key184 = gp184.keyOf(chat184, from184);
    let searched184 = [];
    try {
      customer.isOperator = () => true;
      customer.findPayerForAgent = async (t) => (searched184.push(t), { options: [{ id: 3, name: 'Unique Automobiles' }] });
      gp184.hold(key184, { from: from184, at: Date.now(), askedAt: Date.now(), ocr: { kind: 'cash', amount: 1350 }, options: options184, words: 'Shri shyam motor' });
      customer.transport.outbox.length = 0;
      check('no model: too short is no name', (await gp184.readAnswer('Q', {})) === 'other' && (await gp184.readAnswer('New Shyam', {})) === 'customer');
      for (const short of ['Q', 'Q 1', 'ab']) await customer.groupPaymentPhoto(m184(short));
      const h184 = gp184.get(key184);
      check('not an answer: no search, no new list, and what was asked stands', searched184.length === 0 && customer.transport.outbox.length === 0 && h184 && h184.options[1].name === 'New Shri Shyam Motors', JSON.stringify({ searched184, out: customer.transport.outbox.map((x) => x.text) }));
      gp184.readAnswer = async () => 'asking';
      const was184At = (h184.askedAt = Date.now() - 60000);
      await customer.groupPaymentPhoto(m184('Q'));
      const said184 = customer.transport.outbox.map((x) => x.text || '').join(' | ');
      check('"Q" read as "why": told why, the same customers asked again, nothing searched', /isliye poochh raha hoon/.test(said184) && /New Shri Shyam Motors/.test(said184) && /Number bhejiye/.test(said184) && !/Unique/.test(said184) && searched184.length === 0 && gp184.get(key184).askedAt > was184At, said184);
      gp184.readAnswer = was184.read;
      await customer.groupPaymentPhoto(m184('2'));
      check('...their number then chooses', !gp184.get(key184), JSON.stringify(gp184.get(key184)));
      gp184.hold(key184, { from: from184, at: Date.now(), askedAt: Date.now(), ocr: { kind: 'cash', amount: 1350 }, options: options184, words: 'Shri shyam motor' });
      await customer.groupPaymentPhoto(m184('New Shri Shyam Motors'));
      check('...a name is still read', searched184[0] === 'New Shri Shyam Motors', JSON.stringify(searched184));
    } finally {
      customer.isOperator = was184.op;
      customer.findPayerForAgent = was184.find;
      gp184.readAnswer = was184.read;
      gp184.drop(key184);
    }
  }
  // [183] Founder, 3 Nov, M/S Car Place: an advance order as the portal's own screen sends it.
  console.log('\n[183] an advance order as the portal screen sends it');
  {
    const p183 = require('../src/integrations/dealerPortal');
    const now183 = Date.parse('2026-11-03T11:00:00Z');
    const terms183 = p183._advanceTerms({ credit_days: 12, collection_days: 15 }, now183);
    check('the dates: credit and collection days from today', terms183.credit_days === 12 && terms183.due_date === '2026-11-15' && terms183.collection_date === '2026-11-18', JSON.stringify(terms183));
    check('...no credit control: no dates', Object.keys(p183._advanceTerms(null)).length === 0);
    check('...late at night, by the date in India', p183._advanceTerms({ credit_days: 1 }, Date.parse('2026-11-03T20:00:00Z')).due_date === '2026-11-05');
    const body183 = p183._advanceBody({ id: 'ORD-183', ctx: { buyerId: 335, branchId: 23 }, lines: [{ partNo: '71711M50S105PK', partName: 'Bumper', qty: 1, price: 1870, tatDays: 7 }] }, terms183);
    check('the body: an advance order, with its dates', body183.order_type === 'advance_order' && body183.source_quotation_id === null && body183.due_date === '2026-11-15' && body183.credit_days === 12 && body183.allow_empty_dealers === true && body183.include_unallocated === true, JSON.stringify(body183));
    const sent183 = [];
    const ok183 = await p183._postAdvance(async (b) => {
      sent183.push(b);
      if (sent183.length === 1) throw new Error('Dealer Portal POST /purchase-orders/confirm?mode=price -> HTTP 400 {"detail":"No dealer allocations received"}');
      return { primary_order: { order_id: 183 } };
    }, body183);
    const again183 = sent183[1] || { lines: [{}] };
    check('no vendor picked: sent again, in the screen\'s own words', sent183.length === 2 && ok183.primary_order.order_id === 183 && again183.source_branch_dealer_id === undefined && again183.external_order_reference === undefined && again183.lines[0].price === undefined && again183.lines[0].tat_days === undefined && again183.order_type === 'advance_order' && again183.lines[0].part_no === '71711M50S105PK' && again183.lines[0].shortfall === 1 && again183.selected_buyer_id === 335, JSON.stringify(again183));
    check('...the first try keeps our price and days', sent183[0].lines[0].price === 1870 && sent183[0].lines[0].tat_days === 7);
    const why183 = require('../src/core/portalWhy').portalWhy('Dealer Portal POST /purchase-orders/confirm?mode=price -> HTTP 400 {"detail":"No dealer allocations received"}');
    check('the refusal is said as it is: no talk of a vendor', /allocate/.test(why183.en) && /allocation/.test(why183.hi) && !/vendor/i.test(why183.en + why183.hi), JSON.stringify(why183));
    let tries183 = 0;
    const failed183 = await p183._postAdvance(async () => {
      tries183++;
      throw new Error('LOSS_BILLING_DETECTED');
    }, body183).catch((e) => e.message);
    check('another refusal is not sent again', tries183 === 1 && failed183 === 'LOSS_BILLING_DETECTED');
    let both183 = 0;
    const still183 = await p183._postAdvance(async () => {
      both183++;
      throw new Error('No dealer allocations received');
    }, body183).catch((e) => e.message);
    check('...refused twice: once more only, and the refusal stands', both183 === 2 && /No dealer allocations/.test(still183));
  }
  // [182] Founder, 3 Nov, Kalra Motors: a voice note in a group reaches the bot, by what it says.
  console.log('\n[182] a voice note in a group is heard');
  {
    const whapi182 = require('../src/integrations/whapi');
    const gc182 = require('../src/core/groupCustomer');
    const speech182 = require('../src/integrations/speech');
    const was182 = { g: process.env.WHAPI_GROUP_ID, t: process.env.WHAPI_TOKEN, transcribe: speech182.transcribe, forBot: gc182.customerForBot, staffForBot: gc182.forBot, op: customer.isOperator };
    const G182 = '120363000000182000';
    const CHAT182 = `wag-${G182}@whapi`;
    try {
      process.env.WHAPI_GROUP_ID = G182;
      process.env.WHAPI_TOKEN = 'smoke';
      customer.isOperator = () => false;
      const got182 = whapi182.messagesOf({ messages: [{ id: 'v1', from_me: false, type: 'voice', chat_id: `${G182}@g.us`, from: '919000018200', from_name: 'POC', voice: { id: 'vv1', link: 'https://s3.whapi.cloud/v.ogg', mime_type: 'audio/ogg; codecs=opus' } }] });
      check('a voice note is handed over, with its file', got182.length === 1 && got182[0].kind === 'ptt' && got182[0].media.id === 'vv1', JSON.stringify(got182));
      check('...and is not logged as an extra', whapi182.othersOf({ messages: [{ id: 'v1', from_me: false, type: 'voice', chat_id: `${G182}@g.us`, voice: {} }] }, ['v1']).length === 0);
      process.env.WHAPI_GROUP_ID = ''; // a group not listed: the customer's talk is judged
      const audio182 = (id) => ({ from: '919000018200', chatId: CHAT182, chatName: 'Group 182', isGroup: true, whapiGroup: G182, profileName: 'POC', id, contextId: null, body: '', buttonId: null, hasMedia: true, mediaType: 'ptt', mediaBase64: 'AAAA', mediaMime: 'audio/ogg', fileName: '', location: null, sentAt: Date.now() });
      gc182.set(CHAT182, { found: true, buyerId: 18200, name: 'Sample 182', phone: '919000018201' }, null, '919000018201');
      let read182 = 0;
      const asked182 = [];
      speech182.transcribe = async () => (++read182, 'Ronak ji ko bolo call kare');
      gc182.customerForBot = async (text) => (asked182.push(text), false);
      await customer.handleMessage(audio182('v182a'));
      check('spoken to a person: judged by its words, no reply', asked182[0] === 'Ronak ji ko bolo call kare' && read182 === 1, JSON.stringify(asked182));
      asked182.length = 0;
      speech182.transcribe = async () => null;
      await customer.handleMessage(audio182('v182b'));
      check('could not be read: not taken for talk to a person', asked182.length === 0, JSON.stringify(asked182));
      customer.isOperator = () => true;
      speech182.transcribe = async () => 'Ronak ji ko bolo call kare';
      gc182.forBot = async (text) => (asked182.push(text), false);
      await customer.handleMessage(audio182('v182c'));
      check('our staff: judged by the words too', asked182[0] === 'Ronak ji ko bolo call kare', JSON.stringify(asked182));
    } finally {
      process.env.WHAPI_GROUP_ID = was182.g === undefined ? '' : was182.g;
      process.env.WHAPI_TOKEN = was182.t === undefined ? '' : was182.t;
      customer.isOperator = was182.op;
      speech182.transcribe = was182.transcribe;
      gc182.customerForBot = was182.forBot;
      gc182.forBot = was182.staffForBot;
    }
  }
  // [181] Founder, 3 Nov, Seema Pandey, ORD-1629: a cancel reaches an order waiting for approval.
  console.log('\n[180b] an advance order nobody agreed to; our cost is never told to a customer');
  {
    // Founder, 3 Nov, Kalra Motors: "why bot punch advance order?"
    const ai182 = require('../src/core/ai');
    const inq182 = require('../src/core/etaInquiry');
    const no182 = require('../src/core/advanceNo');
    const names182 = require('../src/core/teamNames');
    const lp182 = require('../src/core/lossPortal');
    const portal182 = require('../src/integrations/dealerPortal');
    const GRP = 'wag-120363000000182000@whapi';
    const ACC = { buyerId: 18200, name: 'Sample 182', phone: '919000018200', branchId: 23 };
    const RAJU = '919000018201';
    const KALRA = '919000018202';
    const lines = [{ partNo: 'P182', qty: 4, available: 0, source: 'unavailable', item: 'Clutch Plate' }];
    let answer = { intent: 'answer', value: 'yes' };
    let reads = 0;
    ai182._setModel(async () => (reads++, answer));
    const sent = [];
    const told = [];
    const bot = { transport: { sendToChat: async (to, text) => (sent.push({ to, text }), 'id'), sendText: async (to, text) => (sent.push({ to, text }), 'id') }, toApprovers: async (text) => told.push(text), bookAdvanceNow: async () => ({}) };
    const was = { book: customer.bookAdvanceNow, status: portal182.lossApprovalStatus, made: portal182.punchedAlready, odoo: portal182.odooSoOf };
    let booked = 0;
    customer.bookAdvanceNow = async () => (booked++, { bookingFailed: true, lossBilling: true, lossOrderId: 'INQ-182-ADV', offer: { lines } });
    const askWas182 = config.advanceAskFirst;
    config.advanceAskFirst = true; // on in live; the suite starts with it off
    const open = () => inq182.openInline({ chatId: GRP, customer: ACC, lines, bot, asker: RAJU });
    const said = [];
    const rep = async (x) => (said.push(x), true);
    const en = (a) => a;
    try {
      open();
      let r = await customer.answerEtaInquiry({ isGroup: true, from: RAJU, chatId: GRP, body: '1set', hasMedia: true, mediaType: 'image' }, rep, en);
      check("a photo's caption \"1set\" is no yes: nothing booked, the question stands", r === false && booked === 0 && Boolean(inq182.get(GRP)), JSON.stringify(said));
      r = await customer.answerEtaInquiry({ isGroup: true, from: RAJU, chatId: GRP, body: '4pise', hasMedia: true, mediaType: 'image' }, rep, en);
      check('...nor a no', r === false && Boolean(inq182.get(GRP)));
      r = await customer.answerEtaInquiry({ isGroup: true, from: RAJU, chatId: GRP, body: 'haan' }, rep, en);
      check('...their typed haan still books it', r === true && booked === 1, JSON.stringify(said));
      check('...and below cost, the customer hears only of a final check', /final check/.test(said[0]) && !names182.COST_TALK.test(said[0]), said[0]);
      const STAFF = (config.salesTeamNumbers || [])[0];
      said.length = 0;
      await customer.advanceBookedReply({ chatId: STAFF + '@cloud', from: STAFF }, 'INQ-182', { lossBilling: true, lossOrderId: 'INQ-182-ADV' }, rep, en);
      check('...our own people still hear why', /loss billing/.test(said[0]), said[0]);

      // Someone else on the customer's side.
      open();
      answer = { intent: 'answer', value: 'no' };
      r = await no182.read(bot, { isGroup: true, chatId: GRP, from: KALRA }, 'Jo available hai bhejo');
      check("someone else's no closes the question, and their words go on as usual", r === false && !inq182.get(GRP));
      open();
      answer = { intent: 'new' };
      r = await no182.read(bot, { isGroup: true, chatId: GRP, from: KALRA }, '1 and 2 available?');
      check('...anything else leaves it open', r === false && Boolean(inq182.get(GRP)));
      answer = { intent: 'answer', value: 'yes' };
      r = await no182.read(bot, { isGroup: true, chatId: GRP, from: KALRA }, 'haan');
      check("...and someone else's yes books nothing", r === false && booked === 1 && Boolean(inq182.get(GRP)));
      reads = 0;
      await no182.read(bot, { isGroup: true, chatId: GRP, from: RAJU }, 'haan');
      check('...whoever asked is answered by the question itself', reads === 0);
      inq182.close(GRP);

      // A no while it waits for approval.
      const mk = (id) => {
        const o = { id, chatId: null, status: 'lossPortal', createdAt: new Date().toISOString(), portalCustomer: ACC, lines: [{ partNo: 'P182', qty: 4 }], approvalKind: 'loss', advance: { of: id, customerChat: GRP }, lossPortal: { requestNumber: 'REQ-' + id, at: Date.now(), as: 'sales' } };
        store.orders().push(o);
        return o;
      };
      const unwanted = mk('INQ-182A-ADV');
      answer = { intent: 'answer', value: 'no' };
      r = await no182.read(bot, { isGroup: true, chatId: GRP, from: KALRA, profileName: 'N Kalra' }, 'So leave');
      check('a no while it waits: kept, and the approvers told', r === false && unwanted.advance.customerNo && /So leave/.test(unwanted.advance.customerNo.said) && told.some((x) => /REQ-INQ-182A-ADV/.test(x) && /So leave/.test(x)), JSON.stringify(told));
      const wanted = mk('INQ-182B-ADV');
      portal182.lossApprovalStatus = async () => ({ status: 'APPROVED' });
      portal182.punchedAlready = async (order) => (order.id === 'INQ-182A-ADV' ? '18201' : '18202');
      portal182.odooSoOf = async () => null;
      sent.length = 0;
      await lp182.poll(bot);
      const toGroup = sent.filter((x) => x.to === GRP).map((x) => x.text).join(' | ');
      check('...approved after it: the customer is not told it is booked, and a person is asked', (toGroup.match(/18201/g) || []).length === 0 && sent.some((x) => /18201/.test(x.text) && /NOT been told/.test(x.text)), JSON.stringify(sent));
      check('...one nobody said no to is booked as ever', /18202/.test(toGroup), toGroup);

      // A no right after it is booked.
      told.length = 0;
      sent.length = 0;
      no182.noteBooked(GRP, { orderNo: '3372', lines: [{ partNo: 'P182', qty: 4 }], customer: 'Sample 182' });
      r = await no182.read(bot, { isGroup: true, chatId: GRP, from: KALRA, profileName: 'N Kalra' }, 'No Leave');
      check('a no right after it is booked: the team told, the customer answered, nothing about cost', r === true && told.some((x) => /3372/.test(x) && /No Leave/.test(x)) && sent.some((x) => x.to === GRP && /team/.test(x.text)) && !names182.COST_TALK.test(sent.map((x) => x.text).join(' ')), JSON.stringify({ told, sent }));
      r = await no182.read(bot, { isGroup: true, chatId: GRP, from: KALRA }, 'No');
      check('...once', r === false);
      // The whole way in: "No Leave" is otherwise taken for talking to a person.
      const opWas = customer.isOperator;
      customer.isOperator = () => false;
      customer.transport.outbox.length = 0;
      no182.noteBooked(GRP, { orderNo: '3374', lines: [{ partNo: 'P182', qty: 4 }], customer: 'Sample 182' });
      await customer.handleMessage({ from: KALRA, chatId: GRP, chatName: 'WhatsApp group', isGroup: true, whapiGroup: '120363000000182000', profileName: 'N Kalra', body: 'No Leave', id: 'msg-182-noleave', hasMedia: false });
      customer.isOperator = opWas;
      const in182 = customer.transport.outbox.map((x) => x.text || '').join(' | ');
      check('...from the group itself: answered, not left as talk between people', /hamari team|our team/i.test(in182) && !no182._booked.get(GRP), in182);
      no182.noteBooked(GRP, { orderNo: '3373', lines: [{ partNo: 'P182', qty: 4 }] });
      no182._booked.get(GRP).at = Date.now() - 31 * 60 * 1000;
      reads = 0;
      r = await no182.read(bot, { isGroup: true, chatId: GRP, from: KALRA }, 'No');
      check('...half an hour later it is not read', r === false && reads === 0);
      no182._booked.delete(GRP);

      // A customer's own chat.
      const CHAT = '919000018203@cloud';
      const rej = { id: 'ORD-182C', chatId: CHAT, status: 'lossPortal', createdAt: new Date().toISOString(), portalCustomer: ACC, lines: [{ partNo: 'P182', qty: 1 }], lossPortal: { requestNumber: 'REQ-182C', at: Date.now(), as: 'sales' } };
      store.orders().push(rej);
      portal182.lossApprovalStatus = async () => ({ status: 'REJECTED', why: 'below purchase' });
      sent.length = 0;
      await lp182.poll(bot);
      const toChat = sent.filter((x) => x.to === CHAT).map((x) => x.text).join(' | ');
      check("a rejected loss request: the customer's own chat hears nothing of the loss", /could not be placed|place nahi ho paya/.test(toChat) && !names182.COST_TALK.test(toChat), toChat);

      // The last step.
      names182._reset();
      const leak = 'Advance order cost se kam pe hai, isliye loss billing approval ke liye bhej diya (INQ-X-ADV)';
      const out = names182.forReader(leak, GRP);
      check("the last step: a customer's group never reads it", !names182.COST_TALK.test(out) && /final check/.test(out), out);
      check('...nor their own chat', !names182.COST_TALK.test(names182.forReader('Company ko loss hora hai is Part Pe', CHAT)));
      check('...the words the model used live are caught', names182.COST_TALK.test('kuch parts ke rates cost se thode kam pad rahe hain'));
      check('...our own people read it as written', names182.forReader(leak, STAFF + '@cloud') === leak);
      check('...an ordinary message goes as written', names182.forReader('Clutch Plate 4 pcs, Rs 807 each', GRP) === 'Clutch Plate 4 pcs, Rs 807 each');
    } finally {
      config.advanceAskFirst = askWas182;
      ai182._setModel(null);
      customer.bookAdvanceNow = was.book;
      portal182.lossApprovalStatus = was.status;
      portal182.punchedAlready = was.made;
      portal182.odooSoOf = was.odoo;
      inq182.close(GRP);
      for (const id of ['INQ-182A-ADV', 'INQ-182B-ADV', 'ORD-182C']) {
        const i = store.orders().findIndex((o) => o.id === id);
        if (i >= 0) store.orders().splice(i, 1);
      }
    }
  }

  console.log('\n[181] cancelling an order that waits');
  {
    const tools181 = require('../src/agent/tools/orders');
    const lp181 = require('../src/core/lossPortal');
    const portal181 = require('../src/integrations/dealerPortal');
    const sent181 = [];
    const bot181 = { transport: { sendText: async (to, text) => (sent181.push({ to, text }), 'id'), sendToChat: async (to, text) => (sent181.push({ to, text }), 'id') } };
    const was181 = { status: portal181.lossApprovalStatus, made: portal181.punchedAlready, cancel: portal181.cancelOrder };
    const chat181 = '919000018100@cloud';
    const acc181 = { buyerId: 18100, name: 'Sample 181' };
    const mk181 = (id, status, extra = {}) => {
      const o = { id, chatId: chat181, status, createdAt: new Date().toISOString(), portalCustomer: acc181, lines: [{ partNo: 'P181', qty: 1 }], ...extra };
      store.orders().push(o);
      return o;
    };
    const cancel181 = async (input = {}) => JSON.parse(await tools181.cancelOrder.invoke(input, { configurable: { chatId: chat181, phone: '919000018100', customer: acc181, bot: bot181 } }));
    try {
      let r = await cancel181();
      check('nothing there: says nothing was cancelled', r.cancelled === false && r.nothingToCancel === true, JSON.stringify(r));
      const a = mk181('ORD-181A', 'lossPortal', { lossPortal: { requestNumber: 'REQ-181A', at: Date.now(), as: 'sales' } });
      r = await cancel181();
      check('in loss approval: cancelled', r.cancelled === true && a.status === 'cancelled' && /Management/.test(r.formSays), JSON.stringify(r));
      check('...the approvers are told to reject it', sent181.some((x) => /please reject/.test(x.text) && /REQ-181A/.test(x.text)), JSON.stringify(sent181));
      sent181.length = 0;
      portal181.lossApprovalStatus = async () => ({ status: 'PENDING' });
      let took181 = [];
      portal181.punchedAlready = async () => '18101';
      portal181.cancelOrder = async (id) => (took181.push(id), { ok: true });
      await lp181.poll(bot181);
      check('...still pending: nothing done, still watched', took181.length === 0 && !a.lossPortal.withdrawn.closed);
      portal181.lossApprovalStatus = async () => ({ status: 'APPROVED' });
      await lp181.poll(bot181);
      check('...approved anyway: the order it made is taken back, and all are told', took181.join() === '18101' && a.status === 'cancelled' && Boolean(a.lossPortal.withdrawn.closed) && sent181.some((x) => /18101/.test(x.text) && x.to === chat181) && sent181.some((x) => /18101/.test(x.text) && x.to !== chat181), JSON.stringify(sent181));
      took181 = [];
      await lp181.poll(bot181);
      check('...once', took181.length === 0);
      // Rejected; an order the bot placed since is never the one taken back.
      const b = mk181('ORD-181B', 'cancelled', { lossPortal: { requestNumber: 'REQ-181B', at: Date.now(), as: 'sales', withdrawn: { at: Date.now() } } });
      mk181('ORD-181C', 'confirmed', { soNumber: '18101' });
      await lp181.poll(bot181);
      check("another order's portal number is left alone", took181.length === 0 && !b.lossPortal.withdrawn.closed);
      portal181.lossApprovalStatus = async () => ({ status: 'REJECTED' });
      await lp181.poll(bot181);
      check('...rejected: closed', Boolean(b.lossPortal.withdrawn.closed) && took181.length === 0);
      portal181.lossApprovalStatus = async () => ({ status: 'APPROVED' });
      portal181.punchedAlready = async () => '18102';
      portal181.cancelOrder = async () => {
        throw new Error('portal refused');
      };
      const c = mk181('ORD-181D', 'cancelled', { lossPortal: { requestNumber: 'REQ-181D', at: Date.now(), as: 'sales', withdrawn: { at: Date.now() } } });
      sent181.length = 0;
      await lp181.poll(bot181);
      check('...could not be taken back: the approvers are asked to', sent181.some((x) => /18102/.test(x.text) && /Please cancel/.test(x.text)) && Boolean(c.lossPortal.withdrawn.closed), JSON.stringify(sent181));
      // Held for payment; several; the cart first; old ones are named, not assumed.
      const d = mk181('ORD-181E', 'awaitingPayment');
      r = await cancel181();
      check('held for a payment: cancelled, and it will not be punched', r.cancelled === true && d.status === 'cancelled' && /punch/.test(r.formSays), JSON.stringify(r));
      const e = mk181('ORD-181F', 'awaitingCredit');
      const f = mk181('ORD-181G', 'approval');
      r = await cancel181();
      check('two waiting: asks which, cancels neither', r.askWhich === true && r.waiting.length === 2 && e.status === 'awaitingCredit' && f.status === 'approval', JSON.stringify(r));
      r = await cancel181({ orderId: 'ord-181g' });
      check('...the one they name', r.cancelled === true && f.status === 'cancelled' && e.status === 'awaitingCredit', JSON.stringify(r));
      e.createdAt = new Date(Date.now() - 3 * 86400000).toISOString();
      r = await cancel181();
      check('one, but days old: asked, not assumed', r.askWhich === true && e.status === 'awaitingCredit', JSON.stringify(r));
      const cart = mk181('ORD-181H', 'draft');
      r = await cancel181();
      check('a cart and an order waiting: the cart goes, and it says what still waits', r.cancelled === true && cart.status === 'cancelled' && e.status === 'awaitingCredit' && r.stillWaiting[0].orderId === 'ORD-181F', JSON.stringify(r));
      r = await cancel181({ orderId: 'ORD-999' });
      check('an order not here: nothing cancelled', r.cancelled === false && e.status === 'awaitingCredit', JSON.stringify(r));
      const other = { id: 'ORD-181I', chatId: chat181, status: 'awaitingPayment', createdAt: new Date().toISOString(), portalCustomer: { buyerId: 999, name: 'Other' }, lines: [] };
      store.orders().push(other);
      e.status = 'cancelled';
      r = await cancel181();
      check("another customer's order in this chat is not touched", r.cancelled === false && other.status === 'awaitingPayment', JSON.stringify(r));
      other.status = 'cancelled';
    } finally {
      portal181.lossApprovalStatus = was181.status;
      portal181.punchedAlready = was181.made;
      portal181.cancelOrder = was181.cancel;
    }
  }
  // [180] Founder, 3 Nov: a customer hears the department, never our people's names.
  console.log('\n[180] a customer never reads our people\'s names');
  {
    const names180 = require('../src/core/teamNames');
    names180._reset();
    const d180 = names180.toDepartments;
    check('Prateek Sir: Management', d180('Ye 2 part Prateek Sir se confirm kar raha hoon') === 'Ye 2 part Management se confirm kar raha hoon');
    check('...in a fixed text too', d180('⏳ 4 with Prateek Sir') === '⏳ 4 with Management');
    check('...with no title before se', d180('Prateek se confirm karke') === 'Management se confirm karke');
    check('Arun Sir: Management', d180('Arun Sir ko approval ke liye bhej diya') === 'Management ko approval ke liye bhej diya');
    check('the accountant: Finance', d180('Anurag ji ko payment bhej di') === 'Finance ko payment bhej di');
    check("the bot's own name stays", d180('Namaste ji, Main Prateek, Cartrends se.') === 'Namaste ji, Main Prateek, Cartrends se.');
    check('a shop stays', d180('Prateek Motors ka order') === 'Prateek Motors ka order');
    check('someone greeted by name stays', d180('Namaste Arun ji, boliye') === 'Namaste Arun ji, boliye');
    check('spoken to: the name goes', d180('Arun ji, cart abhi khali hai.') === 'Cart abhi khali hai.' && d180('Kitne piece chahiye, Arun ji?') === 'Kitne piece chahiye?');
    check('our own keep the names: the approver', names180.forReader('Prateek Sir', '919999492550') === 'Prateek Sir');
    check('...our own groups', names180.forReader('Prateek Sir', 'wag-' + config.internalGroups[0] + '@whapi') === 'Prateek Sir');
    check('a customer does not', names180.forReader('Prateek Sir', '919000018001') === 'Management');
    check("...nor a customer's group", names180.forReader('Prateek Sir', 'wag-120363000000180@whapi') === 'Management');
    names180._reset();
  }
  // [179] A number that is an agent's is never a customer (founder, 2 Nov, Samrat group).
  console.log('\n[179] a customer on an agent number is ignored');
  {
    const agents179 = require('../src/core/salesAgents');
    const map179 = require('../src/core/agentMap');
    const cust179 = require('../src/core/customers');
    const gc179 = require('../src/core/groupCustomer');
    const was179 = { ever: agents179.everAgent, map: map179.isAgentNumber };
    try {
      agents179.everAgent = (p) => String(p).slice(-10) === '9811000179';
      map179.isAgentNumber = (p) => String(p).slice(-10) === '9811000180';
      check('a removed agent, on the portal as a customer: not found', (await cust179.resolve('919811000179')).found === false);
      check("a number in the portal's agent groups: not found", (await cust179.resolve('919811000180')).found === false);
      check('...and it links no group', gc179.set('wag-179@whapi', { found: true, buyerId: 179, name: 'Sample 179', phone: '919811000179' }, null, '919811000179') === false && gc179.get('wag-179@whapi') === null);
      check('anyone else is looked up as usual', (await cust179.resolve('919811000181')).found === true);
    } finally {
      agents179.everAgent = was179.ever;
      map179.isAgentNumber = was179.map;
      cust179.forget('919811000181');
    }
  }
  // [178] A payment photo in any group goes to the collection group at once, with
  // what the agent gave and no question (founder, 31 Oct; 2 Nov).
  console.log('\n[178] a payment photo in a group: sent at once, taken over or not');
  {
    const g178 = '120363999000000178';
    const staff178 = config.salesTeamNumbers[0];
    const whapi178 = require('../src/integrations/whapi');
    const ai178 = require('../src/core/ai');
    const pay178 = require('../src/core/payments');
    const saved178 = { read: ai178.readPaymentPhoto, parse: ai178.parseOrderImage, send: customer.sendPaymentToAccounts, quote: whapi178.replyTo, due: pay178.dueOf };
    // What the photo reader sees: a payment, parts, or nothing.
    let sees178 = 'payment';
    ai178.parseOrderImage = async () => (sees178 === 'payment' ? Object.assign([], { docType: 'payment' }) : sees178 === 'part' ? [{ item: 'BP-1001', partNo: 'BP-1001', qty: 1 }] : []);
    const quoted178 = [];
    const filed178 = [];
    let kind178 = 'upi';
    ai178.readPaymentPhoto = async () => ({ kind: kind178, amount: 5000, number: 'UTR178', bank: null, date: null });
    customer.sendPaymentToAccounts = async (m, c, photos, opts) => (filed178.push({ m, c, photos, opts }), { sent: true, req: { id: 'PAY-T178' + filed178.length } });
    whapi178.replyTo = (g, id) => quoted178.push(id);
    pay178.dueOf = async () => ({ due: 1200 });
    portal.setMockCustomers([
      { id: 1781, name: 'Sharma Auto Parts', phone: '9811000781' },
      { id: 1782, name: 'Sharma Auto Store', phone: '9811000782' },
      { id: 1783, name: 'Gupta Motors 178', phone: '9811000783' },
    ]);
    // Gupta Motors is mapped to this agent on the portal.
    const am178 = require('../src/core/agentMap');
    const amLoad178 = am178.load;
    am178.load = () => ({ byAccount: { 1783: { id: 1783, name: 'Gupta Motors', agent: 'Fixture', agentPhone: store.normPhone(staff178), phone: '9811000783' } } });
    const mk178 = (body, extra = {}) => ({ from: staff178, chatId: `wag-${g178}@whapi`, chatName: 'Sales Team', isGroup: true, whapiGroup: g178, profileName: 'Fixture', id: 'w178-' + Math.random(), contextId: null, body, buttonId: null, hasMedia: false, mediaType: 'text', fileName: '', location: null, sentAt: Date.now(), ...extra });
    const photo178 = (id, caption = '', base64 = Buffer.from(id).toString('base64')) => mk178(caption, { id, hasMedia: true, mediaType: 'image', mediaBase64: base64, mediaMime: 'image/jpeg' });
    const said178 = () => customer.transport.outbox.map((x) => x.text || '').join(' | ');
    try {
      customer.transport.outbox.length = 0;
      await customer.handleMessage(photo178('ph178a'));
      check('no word about whose it is: nobody is asked, it waits a moment for their words', !/kis customer ka/i.test(said178()) && customer.transport.outbox.length === 0 && !filed178.length, said178());
      await customer.handleMessage(photo178('ph178a2'));
      customer.transport.outbox.length = 0;
      await customer.handleMessage(mk178('Sharma Auto'));
      check('their words fit several customers: the agent is asked which, on the photo, nothing sent yet', /kis customer ka hai/i.test(said178()) && /1\. \*Sharma Auto Parts\*/.test(said178()) && /2\. \*Sharma Auto Store\*/.test(said178()) && !filed178.length && quoted178.includes('ph178a2'), said178());
      customer.transport.outbox.length = 0;
      await customer.handleMessage(mk178('2'));
      check('...their number picks it: both photos go for that customer', filed178.length === 2 && filed178[0].c.buyerId === 1782 && filed178[1].c.buyerId === 1782 && filed178[0].opts.photoId === 'ph178a', JSON.stringify(filed178.map((f) => f.c)));
      check('...and the words they wrote go with it', /Sharma Auto/.test(filed178[0].opts.caption) && /collection group ko bhej diya/.test(said178()), said178());
      customer.transport.outbox.length = 0;
      await customer.handleMessage(photo178('ph178b', 'Gupta Motors 178 payment 5000'));
      check('the name in the caption: sent at once for that account, with no question', filed178.length === 3 && filed178[2].c.buyerId === 1783 && filed178[2].opts.fresh === true && !/Sahi customer hai/.test(said178()) && /Gupta Motors.*collection group ko bhej diya/.test(said178()) && /Due on portal: Rs 1,200/.test(said178()), said178());
      customer.transport.outbox.length = 0;
      await customer.handleMessage(photo178('ph178b2', 'Nobody Known 178 payment'));
      check('...a name the portal does not know: the words go anyway', filed178.length === 4 && !filed178[3].c.buyerId && filed178[3].c.name === 'Nobody Known', said178());
      customer.transport.outbox.length = 0;
      await customer.handleMessage(photo178('ph178b3', 'Gupta Motors 178 payment', Buffer.from('ph178b').toString('base64')));
      check('the same photo twice: sent once, and no reply', filed178.length === 4 && customer.transport.outbox.length === 0, said178());
      // A group a person has taken over.
      const take178 = require('../src/core/takeover');
      const chat178 = `wag-${g178}@whapi`;
      take178.set(chat178, true, { by: 'test' });
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming(photo178('ph178t', 'Gupta Motors 178 payment'));
      check('taken over: the payment is still sent, and answered on the photo', filed178.length === 5 && filed178[4].c.buyerId === 1783 && /collection group ko bhej diya/.test(said178()), said178());
      check('...and it is not left for the handover', !(take178.view(chat178).pending || []).some((p) => /Gupta Motors/.test(p.text || '')), JSON.stringify(take178.view(chat178)).slice(0, 300));
      customer.transport.outbox.length = 0;
      await customer.transport.injectIncoming(mk178('Bot rate batao BP-1001'));
      check('...anything else in it stays held: no reply', customer.transport.outbox.length === 0, said178());
      // Founder, 2 Nov: a cash note goes on in a taken-over group too; other words with "cash" in them do not.
      {
        const ai178 = require('../src/core/ai');
        const gp178 = require('../src/core/groupPayment');
        const was178 = customer.sendCashToAccounts;
        const cash178 = [];
        customer.sendCashToAccounts = async (m, c, o) => (cash178.push({ c, o }), { sent: true, req: { id: 'PAY-C178' } });
        ai178._setModel(async (sys, body) => {
          if (!/ONLY JSON \{"received"/.test(sys)) return { forBot: false };
          return /lena hai/.test(JSON.parse(body).message) ? { received: false } : { received: true, amount: 6357, customer: 'Gupta Motors 178', date: null };
        });
        try {
          customer.transport.outbox.length = 0;
          await customer.transport.injectIncoming(mk178('Gupta Motors 178 Rs 6357 Cash Received'));
          check('taken over: a cash note still goes to the collection group, and the agent is told', cash178.length === 1 && cash178[0].c.buyerId === 1783 && cash178[0].o.ocr.amount === 6357 && /collection group ko bhej diya/.test(said178()), said178());
          check('...and it is not left for the handover', !(take178.view(chat178).pending || []).some((p) => /Cash Received/.test(p.text || '')), JSON.stringify(take178.view(chat178)).slice(0, 300));
          customer.transport.outbox.length = 0;
          await customer.transport.injectIncoming(mk178('kal cash lena hai'));
          check('...cash still to come stays held, with no reply', cash178.length === 1 && customer.transport.outbox.length === 0 && (take178.view(chat178).pending || []).some((p) => /cash lena hai/.test(p.text || '')), said178());
          const key178 = gp178.keyOf(chat178, mk178('x').from);
          gp178.hold(key178, { photoId: 'q178', from: mk178('x').from, photo: null, caption: '', ocr: { kind: 'cash', amount: 700 }, cash: true, once: 'q178' });
          gp178.get(key178).options = [{ name: 'Gupta Motors 178', accountId: 1783, found: true }];
          gp178.get(key178).askedAt = Date.now();
          customer.transport.outbox.length = 0;
          await customer.transport.injectIncoming(mk178('1'));
          check("...the agent's answer about their own held note goes on too", cash178.length === 2 && cash178[1].c.buyerId === 1783 && !gp178.get(key178), JSON.stringify(cash178.map((x) => x.c)));
        } finally {
          customer.sendCashToAccounts = was178;
          ai178._setModel(null);
        }
      }
      take178.set(chat178, false, { by: 'test' });
      // A customer's own group.
      const gc178 = require('../src/core/groupCustomer');
      const chatC178 = 'wag-120363999000000179@whapi';
      gc178.set(chatC178, { name: 'Gupta Motors 178', buyerId: 1783, found: true }, 'staff');
      customer.transport.outbox.length = 0;
      await customer.handleMessage({ ...photo178('ph178c1'), chatId: chatC178, whapiGroup: '120363999000000179' });
      check("a customer's group: their account, no name asked, and plain words in the chat", filed178.length === 6 && filed178[5].c.buyerId === 1783 && filed178[5].opts.fresh === false && /screenshot mil gaya/.test(said178()) && !/collection group|account 1783/.test(said178()), said178());
      sees178 = 'nothing';
      kind178 = 'other';
      customer.transport.outbox.length = 0;
      await customer.handleMessage(photo178('ph178c'));
      check('a random photo (no payment, no part) gets nothing', customer.transport.outbox.length === 0 && filed178.length === 6, said178());
      sees178 = 'part';
      customer.transport.outbox.length = 0;
      await customer.handleMessage(photo178('ph178p'));
      check('a photo with a part on it is searched: the part comes back', /BP-1001/.test(said178()) && filed178.length === 6 && !/kis customer ka/i.test(said178()), said178());
      sees178 = 'nothing';
      customer.transport.outbox.length = 0;
      await customer.handleMessage(photo178('ph178d', 'Gupta Motors 178 payment'));
      check('...even when its caption says payment: the agent is told it is not one, quoted on it, and nothing is sent', /payment ki nahi lag rahi/.test(said178()) && quoted178[quoted178.length - 1] === 'ph178d' && filed178.length === 6 && !/Sahi customer hai/.test(said178()), said178());
      ai178.readPaymentPhoto = async () => null;
      customer.transport.outbox.length = 0;
      await customer.handleMessage(photo178('ph178e', 'payment'));
      check('...and a photo that could not be read is never sent', filed178.length === 6 && /payment ki nahi lag rahi/.test(said178()), said178());
    } finally {
      am178.load = amLoad178;
      ai178.readPaymentPhoto = saved178.read;
      ai178.parseOrderImage = saved178.parse;
      customer.sendPaymentToAccounts = saved178.send;
      whapi178.replyTo = saved178.quote;
      pay178.dueOf = saved178.due;
      portal.setMockCustomers([]);
    }
  }
  // [175] An advance order below our cost goes for loss billing approval (founder, 29 Oct, ORD-1484:
  // "it never come in loss billing req for that advance order").
  console.log('\n[175] advance order refused for loss billing: the loss-approval request, as a normal order');
  {
    const lp175 = require('../src/core/lossPortal');
    const adv175 = require('../src/core/advanceOrders');
    const pay175 = require('../src/core/payments');
    const saved175 = { adv: portal.advanceOrder, req: portal.requestLossApproval, id: portal.identityFor, cc: portal.creditControl, st: portal.lossApprovalStatus, made: portal.punchedAlready, cso: portal.confirmSO, room: pay175.creditRoom, due: pay175.dueOf };
    const asked175 = [];
    const booked175 = [];
    portal.advanceOrder = async (a) => {
      booked175.push(a);
      throw Object.assign(new Error('HTTP 400 LOSS_BILLING_DETECTED'), { code: 'LOSS_BILLING_DETECTED', body: { detail: { details: [{ part_no: '11610M55RB0', quantity: 5, sale_unit_price_gross: 210, purchase_unit_price: 230 }] } } });
    };
    portal.requestLossApproval = async (b) => (asked175.push(b), { request_id: 'REQ-175' });
    portal.identityFor = async () => ({ as: 'sales', userId: null });
    portal.creditControl = async () => ({ allowed: true });
    portal.confirmSO = async () => ({ ok: true });
    pay175.creditRoom = async () => ({ ok: true });
    pay175.dueOf = async () => null;
    const agent175 = 'sim-' + config.salesTeamNumbers[0];
    const cust175 = '919811000175@cloud';
    adv175._offers.set(cust175, {
      id: 'ORD-175', orderId: 'ORD-175', soNumber: '2890', ctx: { buyerId: 1750, name: 'Happening Fixture' }, customerName: 'Happening Fixture',
      lines: [{ partNo: '11610M55RB0', qty: 5, price: 210, etaDate: '2026-11-05' }, { partNo: '17100M68P00', qty: 3, price: 95, etaDate: '2026-11-05' }],
      etaDate: '2026-11-05', askedAt: Date.now(), agentChat: agent175, agentName: 'Fixture Agent', to: cust175,
    });
    customer.transport.outbox.length = 0;
    try {
      const r175 = await customer.etaOfferAnswered(cust175, true);
      const o175 = store.orders().find((x) => x.id === 'ORD-175-ADV');
      const out175 = customer.transport.outbox.map((x) => x.text || '').join(' | ');
      check('the refusal goes for loss billing approval, not "book it by hand"', r175.lossBilling === true && o175 && o175.status === 'lossPortal' && o175.lossPortal.requestNumber === 'REQ-175' && !/book it on the portal by hand/i.test(out175), JSON.stringify({ r175: r175 && { lb: r175.lossBilling, bf: r175.bookingFailed }, st: o175 && o175.status, out: out175.slice(0, 300) }));
      check('...the request carries both advance parts at their prices', asked175[0] && asked175[0].lines.map((l) => l.part_no).join() === '11610M55RB0,17100M68P00' && Number(asked175[0].dealerId) === 1750, JSON.stringify(asked175[0] && asked175[0].lines));
      check('...Prateek Sir is told, and the offer is closed (a second yes books nothing)', /Loss billing — sent to the Dealer Portal for approval/.test(out175) && !adv175.pending(cust175));
      check('...the customer hears nothing about the loss', !customer.transport.outbox.some((x) => x.to === '919811000175' && /loss|cost/i.test(x.text || '')));
      // Approved on the portal: the advance order it created is found, the customer told it is booked.
      portal.lossApprovalStatus = async () => ({ status: 'APPROVED' });
      portal.punchedAlready = async (o) => (o.lines.length === 2 ? '2905' : null);
      customer.transport.outbox.length = 0;
      await lp175.poll(customer);
      const told175 = customer.transport.outbox.filter((x) => String(x.to).startsWith('919811000175')).map((x) => x.text || '').join(' | ');
      const pdfs175 = customer.transport.outbox.filter((x) => x.document);
      check('approved: the order the portal made is taken, the customer hears it is booked (never the loss)', o175.status === 'confirmed' && o175.soNumber === '2905' && /Booked in advance|Advance mein book/.test(told175) && /2905/.test(told175) && !/loss|cost/i.test(told175), JSON.stringify({ st: o175.status, so: o175.soNumber, told: told175.slice(0, 200) }));
      check('...and the advance order PDF goes to the agent who placed it (and to the customer)', pdfs175.some((x) => String(x.to) === store.normPhone(agent175) && /Advance Order - 2905/.test(x.filename || '')) && pdfs175.some((x) => String(x.to) === '919811000175'), JSON.stringify(pdfs175.map((x) => ({ to: x.to, f: x.filename }))));
      // Approved, but the portal made no order (half an hour on): the bot books it itself, once.
      const o175b = { ...JSON.parse(JSON.stringify(o175)), id: 'ORD-176-ADV', status: 'lossPortal', soNumber: null, lossNoticeAt: null, lossPortal: { requestNumber: 'REQ-176', at: Date.now() - 3600000, approvedAt: Date.now() - 31 * 60000, lines: ['11610M55RB0'], as: 'sales', withPayload: true }, advance: { ...o175.advance, of: 'ORD-176' } };
      store.orders().push(o175b);
      portal.punchedAlready = async () => null;
      portal.advanceOrder = async (a) => (booked175.push(a), { soNumber: '2911', unallocatedOrderId: '2911' });
      const before175 = booked175.length;
      customer.transport.outbox.length = 0;
      await lp175.poll(customer);
      await lp175.poll(customer);
      check('approved with no order from the portal: the bot books the advance order itself, once, and the agent gets its PDF', o175b.status === 'confirmed' && o175b.soNumber === '2911' && booked175.length === before175 + 1 && customer.transport.outbox.some((x) => x.document && /Advance Order - 2911/.test(x.filename || '') && String(x.to) === store.normPhone(agent175)), JSON.stringify({ st: o175b.status, so: o175b.soNumber, booked: booked175.length - before175 }));
      store.orders().splice(store.orders().indexOf(o175b), 1);
    } finally {
      Object.assign(portal, { advanceOrder: saved175.adv, requestLossApproval: saved175.req, identityFor: saved175.id, creditControl: saved175.cc, lossApprovalStatus: saved175.st, punchedAlready: saved175.made, confirmSO: saved175.cso });
      pay175.creditRoom = saved175.room;
      pay175.dueOf = saved175.due;
      adv175._offers.delete(cust175);
      const i175 = store.orders().findIndex((x) => x.id === 'ORD-175-ADV');
      if (i175 >= 0) store.orders().splice(i175, 1);
    }
    // [176] Today's advance orders refused for loss billing before this, sent again (founder, 29 Oct).
    console.log('\n[176] today\'s loss-refused advance orders sent again, once');
    const cust176 = '919811000177@cloud';
    const day176 = new Date().toLocaleDateString('en-CA', { timeZone: config.tz || 'Asia/Kolkata' });
    require('../src/core/approvalLog').record({ kind: 'advance', id: 'ORD-177', event: 'booking failed', by: 'Fixture Agent', customer: 'Happening Fixture', detail: 'the price is below our cost (loss billing) — it needs the loss approval on the portal' });
    adv175._offers.set(cust176, { id: 'ORD-177', orderId: 'ORD-177', ctx: { buyerId: 1760, name: 'Happening Fixture' }, customerName: 'Happening Fixture', lines: [{ partNo: '11610M55RB0', qty: 5, price: 210, etaDate: '2026-11-05' }], etaDate: '2026-11-05', askedAt: Date.now(), agentChat: agent175, agentName: 'Fixture Agent', to: cust176 });
    Object.assign(portal, { advanceOrder: async () => { throw Object.assign(new Error('HTTP 400 LOSS_BILLING_DETECTED'), { code: 'LOSS_BILLING_DETECTED', body: { detail: { details: [{ part_no: '11610M55RB0', quantity: 5, sale_unit_price_gross: 210 }] } } }); }, requestLossApproval: async () => ({ request_id: 'REQ-176' }), identityFor: async () => ({ as: 'sales', userId: null }), creditControl: async () => ({ allowed: true }) });
    pay175.creditRoom = async () => ({ ok: true });
    customer.transport.outbox.length = 0;
    store.load().advanceLossResent = []; // the start's own catch-up may have run already
    try {
      const n176 = await customer.resendAdvanceLoss(day176);
      const o176 = store.orders().find((x) => x.id === 'ORD-177-ADV');
      const said176 = customer.transport.outbox.map((x) => x.text || '').join(' | ');
      check('a loss-refused advance order of today is sent for loss billing approval, and the Sales Heads get the list', n176 >= 1 && o176 && o176.status === 'lossPortal' && /sent again/.test(said176) && /ORD-177: sent for loss billing approval \(ORD-177-ADV\)/.test(said176), JSON.stringify({ n176, st: o176 && o176.status, said: said176.slice(0, 300) }));
      check('...once only: a second start sends nothing', (await customer.resendAdvanceLoss(day176)) === 0);
    } finally {
      Object.assign(portal, { advanceOrder: saved175.adv, requestLossApproval: saved175.req, identityFor: saved175.id, creditControl: saved175.cc });
      pay175.creditRoom = saved175.room;
      adv175._offers.delete(cust176);
      const i176 = store.orders().findIndex((x) => x.id === 'ORD-177-ADV');
      if (i176 >= 0) store.orders().splice(i176, 1);
    }
  }
  console.log(
    failures === 0
      ? '\n✅ ALL CHECKS PASSED\n'
      : `\n❌ ${failures} CHECK(S) FAILED\n`
  );
  try {
    fs.rmSync(config.dataDir, { recursive: true, force: true });
  } catch {}
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('smoke test crashed:', e);
  process.exit(1);
});

// A JPEG carrying nothing but an EXIF GPS fix, built rather than checked
// in, so the EXIF reader is tested against real bytes.
function rational(n, d) { const b = Buffer.alloc(8); b.writeUInt32BE(n, 0); b.writeUInt32BE(d, 4); return b; }
function toDms(v) {
  const d = Math.floor(v), mF = (v - d) * 60, m = Math.floor(mF), s = Math.round((mF - m) * 60 * 100);
  return Buffer.concat([rational(d, 1), rational(m, 1), rational(s, 100)]);
}
function makeGpsJpeg(lat, lng, latRef, lonRef) {
  const gpsEntries = [
    [1, 2, 2, Buffer.from(latRef + '\0', 'latin1')],
    [2, 5, 3, toDms(lat)],
    [3, 2, 2, Buffer.from(lonRef + '\0', 'latin1')],
    [4, 5, 3, toDms(lng)],
  ];
  const ifd0Off = 8, ifd0Len = 2 + 12 + 4, gpsOff = ifd0Off + ifd0Len;
  const gpsLen = 2 + gpsEntries.length * 12 + 4;
  let dataOff = gpsOff + gpsLen; const datas = []; const bufs = [];
  for (const [tag, type, count, val] of gpsEntries) {
    const e = Buffer.alloc(12); e.writeUInt16BE(tag, 0); e.writeUInt16BE(type, 2); e.writeUInt32BE(count, 4);
    if (val.length <= 4) val.copy(e, 8); else { e.writeUInt32BE(dataOff, 8); datas.push(val); dataOff += val.length; }
    bufs.push(e);
  }
  const ifd0 = Buffer.alloc(ifd0Len); ifd0.writeUInt16BE(1, 0);
  ifd0.writeUInt16BE(0x8825, 2); ifd0.writeUInt16BE(4, 4); ifd0.writeUInt32BE(1, 6); ifd0.writeUInt32BE(gpsOff, 10);
  const gpsHead = Buffer.alloc(2); gpsHead.writeUInt16BE(gpsEntries.length, 0);
  const head = Buffer.alloc(8); head.write('MM', 0, 'latin1'); head.writeUInt16BE(42, 2); head.writeUInt32BE(ifd0Off, 4);
  const tiff = Buffer.concat([head, ifd0, gpsHead, ...bufs, Buffer.alloc(4), ...datas]);
  const app1 = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const seg = Buffer.alloc(4); seg[0] = 0xFF; seg[1] = 0xE1; seg.writeUInt16BE(app1.length + 2, 2);
  return Buffer.concat([Buffer.from([0xFF, 0xD8]), seg, app1, Buffer.from([0xFF, 0xD9])]);
}
