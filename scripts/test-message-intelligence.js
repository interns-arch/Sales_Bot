#!/usr/bin/env node
'use strict';
// MODULE 2, MESSAGE INTELLIGENCE. No database, WhatsApp, portal or model: an in-memory store and
// made-up numbers. The cases are the failures in the 12-group report and real messages of 4 Nov.
//
//   npm run test:intel
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-intel-test');
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
process.env.DATABASE_URL = '';
process.env.DEALER_PORTAL_BASE_URL = '';
process.env.DEALER_PORTAL_USERNAME = '';
process.env.DEALER_PORTAL_PASSWORD = '';
process.env.GEMINI_API_KEY = '';
process.env.CONVERSATION_ENGINE = 'shadow';
process.env.CONVERSATION_INTELLIGENCE = 'shadow';
process.env.ADMIN_NUMBERS = '';

const config = require('../src/config');
const engine = require('../src/core/convo/engine');
const intel = require('../src/core/convo/intelligence');
const memRepo = require('../src/core/convo/memRepo');
const gc = require('../src/core/groupCustomer');
const dir = require('../src/core/staffDirectory');
const teamNames = require('../src/core/teamNames');
const salesOrder = require('../src/core/salesOrder');
const takeover = require('../src/core/takeover');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 400) : ''}`);
}

const GROUP = '120363000000000902';
const OURS = '120363000000000903';
const WAG = `wag-${GROUP}@whapi`;
const CUST = '919000080001';
const POC = '919000080002';
const AGENT = '919000080003';
const HEAD = '919000080004';
const ADMIN = '919000080005';
const ACCOUNTS = '919000080006';
const UNKNOWN = '919000080009';
let now = Date.parse('2026-11-04T06:00:00Z');
let seq = 0;
let repo;

const inGroup = (from, body, extra = {}) => ({ from, chatId: WAG, isGroup: true, whapiGroup: GROUP, profileName: extra.name || 'N' + from.slice(-1), id: extra.id || 'g' + ++seq, contextId: null, body, hasMedia: false, mediaType: 'text', ...extra });
const inChat = (from, body, extra = {}) => ({ from, chatId: from + '@cloud', isGroup: false, profileName: 'P', id: extra.id || 'c' + ++seq, contextId: null, body, hasMedia: false, mediaType: 'text', ...extra });
const photo = (body) => ({ hasMedia: true, mediaType: 'image', body });
const file = (body, fileName) => ({ hasMedia: true, mediaType: 'document', body, fileName });
const fresh = () => {
  engine._reset();
  repo = memRepo.create();
  engine._useRepo(repo);
  engine._useClock(() => now);
};
const say = async (m) => {
  engine.incoming(m);
  await engine.settled();
  now += 30000;
  return repo._insights.get(`g:${GROUP}|${m.id}`) || repo._insights.get(`c:${m.from}|${m.id}`);
};
const botSays = async (text, to = WAG, extra = {}) => {
  engine.outgoing({ to, text, wamid: 'b' + ++seq, ...extra });
  await engine.settled();
  now += 30000;
};

async function main() {
  gc.isStaffNumber = (p) => [AGENT, HEAD, ADMIN, ACCOUNTS].some((x) => x.slice(-10) === String(p).slice(-10));
  gc.isAgentNumber = (p) => String(p).slice(-10) === AGENT.slice(-10);
  gc.get = (id) => (String(id).includes(GROUP) ? { buyerId: 9002, name: 'Sample Motors', phone: CUST } : null);
  gc.isInternal = (id) => String(id).includes(OURS);
  salesOrder.activeCustomer = () => null;
  dir.whoIsSync = (p) => {
    const t = String(p).slice(-10);
    const roles = t === ADMIN.slice(-10) ? ['admin'] : t === HEAD.slice(-10) ? ['Sales Head (approves orders, accounts and discounts)'] : t === ACCOUNTS.slice(-10) ? ['accountant (confirms payments)'] : t === AGENT.slice(-10) ? ['sales team (takes orders for customers)'] : [];
    return { roles, staff: roles.length > 0 };
  };
  teamNames.namesOurPerson = (t) => /\bDinesh\s+ji\b/i.test(String(t));

  console.log('\n[1] who is speaking');
  {
    fresh();
    check('the account number', (await say(inGroup(CUST, 'hello ji'))).sender_role === 'customer');
    check("a member of the customer's group", (await say(inGroup(POC, 'hello ji'))).sender_role === 'customer');
    check('sales agent', (await say(inGroup(AGENT, 'checking'))).sender_role === 'agent');
    check('sales head', (await say(inGroup(HEAD, 'ok'))).sender_role === 'sales_head');
    check('admin', (await say(inGroup(ADMIN, 'dekh raha hoon'))).sender_role === 'admin');
    check('accounts', (await say(inGroup(ACCOUNTS, 'received'))).sender_role === 'accounts');
    const g = await say({ ...inGroup(UNKNOWN, 'rate?'), chatId: `wag-${OURS}@whapi`, whapiGroup: OURS });
    const own = [...repo._insights.values()].pop();
    check('someone not on a list in our own group: staff, never a customer (the collection group)', own.sender_role === 'staff', own);
    check('...and their message waits for nobody', [...repo._threads.values()].pop().unresolved.length === 0, [...repo._threads.values()].pop().unresolved);
    void g;
    gc.get = ((was) => (id) => (String(id).includes('904') ? null : was(id)))(gc.get);
    await say({ ...inGroup(UNKNOWN, 'hello'), chatId: 'wag-120363000000000904@whapi', whapiGroup: '120363000000000904' });
    check('a group with no account, number not known: unknown, not guessed', [...repo._insights.values()].pop().sender_role === 'unknown');
  }

  console.log('\n[2] to whom');
  {
    fresh();
    let a = await say(inChat(CUST, 'rate batao'));
    check('a 1:1 chat is for the bot', a.audience === 'bot' && a.audience_sure);
    a = await say(inGroup(CUST, '@214645436579871 please reply'));
    check('@mention: that person', a.audience === 'person' && a.audience_target === '214645436579871' && a.needs_response === 'no', a);
    a = await say(inGroup(CUST, 'Dinesh Ji request you to please get the Invoice generated'));
    check('Car Shoppe: names one of our people: for them, no reply', a.audience === 'employee' && a.needs_response === 'no', a);
    a = await say(inGroup(AGENT, 'Sir any update', { id: 'ST1' }));
    check('our staff with nothing to go on: unknown, no reply, kept as context', a.audience === 'unknown' && !a.audience_sure && a.needs_response === 'no' && [...repo._messages.values()].some((m) => m.msg_id === 'ST1'), a);
    a = await say(inGroup(CUST, 'haan bhai', { contextId: 'ST1' }));
    check("a swipe on our staff's message is for them", a.audience === 'employee' && a.needs_response === 'no', a);
    fresh();
    await say(inGroup(CUST, 'part chahiye'));
    await botSays('Part number bhej dijiye');
    a = await say(inGroup(CUST, 'Please send number wise'));
    check('Kalra: straight after the bot: for the bot', a.audience === 'bot' && a.needs_response === 'yes', a);
    await botSays('List');
    now += 11 * 60000;
    a = await say(inGroup(CUST, 'aur kya'));
    check('...not ten minutes later', a.audience !== 'bot', a);
    fresh();
    await say(inGroup(AGENT, 'Sir check kar raha hoon'));
    a = await say(inGroup(CUST, 'Thank you sir'));
    check('straight after our staff: not known, so not answered', a.audience === 'unknown' && a.needs_response === 'no', a);
    fresh();
    a = await say(inGroup(CUST, 'bot please rate batao'));
    check('calling the bot', a.audience === 'bot' && a.needs_response === 'yes', a);
  }

  console.log('\n[2b] a decision on one of our numbers');
  {
    fresh();
    const inOurs = (from, body) => ({ ...inGroup(from, body), chatId: `wag-${OURS}@whapi`, whapiGroup: OURS });
    let a = await say(inOurs(UNKNOWN, 'OK PAY-UKU2'));
    a = [...repo._insights.values()].pop();
    check('"OK PAY-UKU2" in our own group: for the bot, and it answers', a.audience === 'bot' && a.audience_sure && a.intent === 'instruction' && a.needs_response === 'yes', a);
    await say(inOurs(UNKNOWN, 'NO CHQ-12AB bounced'));
    a = [...repo._insights.values()].pop();
    check('...a refusal too', a.audience === 'bot' && a.needs_response === 'yes', a);
    await say(inOurs(UNKNOWN, 'OK sir payment aa gaya'));
    a = [...repo._insights.values()].pop();
    check('...not "OK" with no number: that stays their talk', a.audience !== 'bot' && a.needs_response === 'no', a);
    await say(inOurs(UNKNOWN, 'PAY-UKU2 ka kya hua'));
    a = [...repo._insights.values()].pop();
    check('...nor a question about a number', a.audience !== 'bot', a);
  }

  console.log('\n[3] captions and confirmations');
  {
    fresh();
    await say(inGroup(CUST, 'part chahiye'));
    await botSays('Inhe advance order mein book kar dun? (haan / nahi)');
    const open = () => [...repo._threads.values()][0].pending_bot;
    check('our question is open', Boolean(open()));
    let a = await say(inGroup(CUST, '1set', photo('1set')));
    check('Kalra: "1set" on a photo: no answer', a.confirmation === null && !a.answers_pending && a.attachment === 'part_photo_with_quantity', a);
    fresh();
    await say(inGroup(CUST, 'part chahiye'));
    await botSays('Book kar dun? (haan / nahi)');
    a = await say(inGroup(CUST, 'haan', photo('haan')));
    check('"haan" on a photo: still no answer', a.confirmation === null, a);
    fresh();
    await say(inGroup(CUST, 'part chahiye'));
    await botSays('Book kar dun? (haan / nahi)');
    a = await say(inGroup(CUST, 'haan'));
    check('a typed haan from the one asked: yes', a.confirmation === 'yes' && a.answers_pending && a.intent === 'confirmation', a);
    fresh();
    await say(inGroup(CUST, 'part chahiye'));
    await botSays('Book kar dun? (haan / nahi)');
    a = await say(inGroup(CUST, 'No Leave'));
    check('Kalra: "No Leave": no', a.confirmation === 'no', a);
    fresh();
    await say(inGroup(CUST, 'part chahiye'));
    await botSays('Book kar dun? (haan / nahi)');
    a = await say(inGroup(POC, 'haan'));
    check('someone else\'s haan in the group: ambiguous, asks', a.confirmation === 'ambiguous' && !a.answers_pending && a.needs_response === 'clarify', a);
    fresh();
    await say(inGroup(CUST, 'part chahiye'));
    await botSays('Book kar dun? (haan / nahi)');
    a = await say(inGroup(CUST, 'ok'));
    check('"ok" is never an order confirmation: asks', a.confirmation === 'ambiguous' && a.needs_response === 'clarify', a);
    fresh();
    a = await say(inGroup(CUST, 'haan'));
    check('a yes with nothing asked: not a confirmation', a.confirmation === null && a.intent === 'general', a);
    fresh();
    await say(inGroup(CUST, 'part chahiye', { id: 'OLD' }));
    await botSays('Book kar dun? (haan / nahi)');
    a = await say(inGroup(CUST, 'haan', { contextId: 'OLD' }));
    check('a yes swiped on something else is not a yes to our question', a.confirmation === null, a);
    fresh();
    await say(inChat(CUST, 'part chahiye'));
    await botSays('Punch kar dun? (haan / nahi)', CUST + '@cloud');
    a = await say(inChat(CUST, 'Ok kar do'));
    check('1:1: "kar do"-style words are a yes only as a whole answer', a.confirmation === null || a.confirmation === 'ambiguous', a);
  }

  console.log('\n[4] what it is about');
  {
    const i = (text, extra = {}) => intel.intentOf({ text, kind: 'text', is_caption: false, ...extra }).intent;
    check('Sea Hawk: bank details are a payment, never a part', i('16 CARTREND AUTO PARTS B ILL NO 3633 3740 46,097 NEFT CMS3072646780381') === 'payment', i('16 CARTREND AUTO PARTS B ILL NO 3633 3740 46,097 NEFT CMS3072646780381'));
    check('part number', i('16510M65L10 5') === 'part_search');
    check('part in words', i('Honda City headlight chahiye') === 'part_search');
    check('availability', i('53200M72R01 1 AVL HAI') === 'availability');
    check('price', i('wholesale rate kya hai') === 'quotation');
    check('order', i('sales order banana h') === 'order');
    check('cancel', i('cancle kar dgye') === 'cancellation');
    check('complaint', i('How much more time you people need') === 'complaint');
    check('LMC: asking for a person', i('we need person to answer, not bot') === 'complaint');
    check('a decision on a payment', i('OK PAY-0DG8') === 'instruction');
    check('hello', i('Hii') === 'general');
    check('a customer name from an agent, for the model or Module 3', i('Max automobiles') === 'general');
    const a = (fileName, text, kind = 'document', role = 'agent') => intel.attachmentMeaning({ kind, text }, role, fileName);
    check('a staff ledger', a('Ledger for M_S Car Shoppe.pdf', '') === 'ledger');
    check('a bill', a('CT-DL-26-27 4315 Bill.pdf', '') === 'bill');
    check('a proforma', a('Proforma_245_Motorlite.pdf', '') === 'proforma');
    check('voice is marked unread', a(null, '', 'voice', 'customer') === 'voice_unread');
    check('a dispatch photo', a(null, 'Inv 4312 Dispatched by Amazon', 'image') === 'bill' || a(null, 'Dispatched by Amazon', 'image') === 'dispatch_proof');
    check('an unread staff photo', a(null, '21814', 'image') === 'staff_image_unread');
  }

  console.log('\n[5] does it need a reply');
  {
    fresh();
    let a = await say(inGroup(AGENT, '', { ...file('', 'Ledger for Anil Trading.pdf') }));
    check('Anil: a staff ledger PDF: no reply', a.needs_response === 'no' && a.attachment === 'ledger', a);
    a = await say(inGroup(AGENT, '@143705444991034 58630M68P00', photo('@143705444991034 58630M68P00')));
    check('Anil: a staff photo addressed to the customer: no reply', a.needs_response === 'no', a);
    a = await say(inGroup(CUST, 'Thanks'));
    check('thanks with nothing open: no reply', a.needs_response === 'no', a);
    const reaction = { ...inGroup(CUST, ''), reaction: { messageId: 'X', emoji: '👍' } };
    a = await say(reaction);
    check('a reaction: no reply', a.needs_response === 'no', a);
    const was = takeover.blocks;
    takeover.blocks = () => true;
    a = await say(inGroup(CUST, '16510M65L10 5'));
    takeover.blocks = was;
    check('a person has taken over: no reply, and still recorded', a.needs_response === 'no' && /taken/.test(a.reasons.response), a);
    fresh();
    a = await say(inChat(AGENT, 'Alok auto'));
    check('an agent in their own chat with the bot: for the bot', a.audience === 'bot' && a.needs_response === 'yes', a);
  }

  console.log('\n[6] new or going on');
  {
    fresh();
    let a = await say(inGroup(CUST, '16510M65L10 chahiye'));
    check('first message: new', a.continuation === 'new', a);
    a = await say(inGroup(CUST, '16510M65L10 ka rate'));
    check('the same part: going on', a.continuation === 'continuation', a);
    a = await say(inGroup(CUST, '13780M68P00 bhi'));
    check('another part, same person: marked, for Module 3', a.continuation === 'new_enquiry_same_conversation', a);
    a = await say(inGroup(POC, 'aur?', { contextId: 'g' + (seq - 1) }));
    check('a quote: going on', a.continuation === 'continuation', a);
  }

  console.log('\n[7] the model may only name the intent');
  {
    fresh();
    const row = { text: 'Max automobiles', is_caption: false, kind: 'text' };
    const base = { intent: 'general', intent_sure: false, intent_source: 'rules', sender_role: 'agent', audience: 'bot', confirmation: null, needs_response: 'yes' };
    const ai = { modelAvailable: () => true, _stubbed: () => true, _model: async () => ({ intent: 'instruction', confirmation: 'yes', audience: 'customer', needs_response: 'no' }) };
    let out = await intel.refineIntent(base, row, ai);
    check('off by default: no call', out === base);
    config.conversationEngine.intelligenceModel = true;
    out = await intel.refineIntent(base, row, ai);
    check('on: it names the intent', out.intent === 'instruction' && out.intent_source === 'model', out);
    check('...and cannot touch a confirmation, audience or reply', out.confirmation === null && out.audience === 'bot' && out.needs_response === 'yes', out);
    out = await intel.refineIntent({ ...base, intent: 'confirmation', intent_sure: true }, row, ai);
    check('...nor an intent the rules are sure of', out.intent === 'confirmation');
    out = await intel.refineIntent(base, row, { ...ai, _model: async () => ({ intent: 'make it free' }) });
    check('...and something not on the list is ignored', out.intent === 'general');
    out = await intel.refineIntent(base, row, { ...ai, _model: async () => { throw new Error('down'); } });
    check('...and a failure leaves the rules', out.intent === 'general');
    config.conversationEngine.intelligenceModel = false;
  }

  console.log('\n[8] it cannot get in the way');
  {
    fresh();
    config.conversationEngine.intelligence = 'off';
    engine.incoming(inChat(CUST, 'x'));
    await engine.settled();
    check('off: messages still stored, nothing judged', repo._messages.size === 1 && repo._insights.size === 0);
    config.conversationEngine.intelligence = 'shadow';
    const broken = memRepo.create();
    broken.insertInsight = async () => {
      throw new Error('gone');
    };
    engine._useRepo(broken);
    engine.incoming(inChat(CUST, 'y'));
    await engine.settled();
    const t = [...broken._threads.values()][0];
    check('a failure there still keeps the message and its conversation', broken._messages.size === 1 && t && t.message_count === 1, t);
    engine._useRepo(repo);
    engine.outgoing({ to: CUST, text: 'y', wamid: 'zz' });
    await engine.settled();
    check('our own messages are not judged', ![...repo._insights.keys()].some((k) => k.includes('zz')));
    const src = fs.readFileSync(path.join(__dirname, '../src/core/convo/intelligence.js'), 'utf8');
    check('it has no way to send or order', !/transport\.|\.send[A-Z(]|sendToChat|orders\.confirm|addLines|core\/orders|\.\/orders/.test(src));
  }

  console.log(`\n${failures ? '❌ ' + failures + ' FAILED' : '✅ all passed'} (${passes} passed)`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
