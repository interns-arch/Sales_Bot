#!/usr/bin/env node
'use strict';
process.env.SWIPE_ON_STAFF_WAITS = 'on'; // the wait for our person (since 15 Dec the bot answers swipes; this checks the wait kept behind the switch)
// THE REST GOING LIVE (founder, 4 Nov: "build all"): Module 2's misreadings, Step 9's one decision, a wrong
// "punched" stopped, parts for another car or side, and a bill as a reply to its SO. An in-memory store,
// made-up numbers and a stubbed fetch. Nothing is sent. No database, WhatsApp, portal or model.
//
//   npm run test:live-rest
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-live-rest-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_URL', 'WHAPI_TOKEN', 'SENSIBOT_API_KEY']) process.env[k] = '';
process.env.WHAPI_TOKEN = 'test-token';
process.env.WHAPI_URL = 'https://whapi.invalid';
process.env.CONVERSATION_ENGINE = 'shadow';
process.env.CONVERSATION_INTELLIGENCE = 'shadow';
process.env.CONVERSATION_HANDOVER = 'shadow';
process.env.CONVERSATION_DECISIONS = 'shadow';
process.env.CONVERSATION_LIVE = '';

// Whatever else happens, nothing leaves this machine.
const calls = [];
let reply = () => ({ ok: true, status: 200, json: async () => ({ sent: true, messages: [{ id: 'wamid.NEW' }], message: { id: 'NEW' }, id: 'MEDIA1' }) });
global.fetch = async (url, init) => {
  calls.push({ url: String(url), body: init && typeof init.body === 'string' ? JSON.parse(init.body) : null });
  return reply(String(url), init);
};

const engine = require('../src/core/convo/engine');
const live = require('../src/core/convo/live');
const intel = require('../src/core/convo/intelligence');
const decision = require('../src/core/convo/decision');
const orderStatus = require('../src/core/convo/orderStatus');
const partSearch = require('../src/core/convo/partSearch');
const memRepo = require('../src/core/convo/memRepo');
const gc = require('../src/core/groupCustomer');
const takeover = require('../src/core/takeover');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 400) : ''}`);
}

const GROUP = '120363000000000777';
const WAG = `wag-${GROUP}@whapi`;
const CUST = '919000096001';
const AGENT = '919000096003';
const MIN = 60000;
const NOW = Date.parse('2026-11-04T06:00:00Z');

const base = (o = {}) => ({ msg_key: 'k' + Math.random(), chat_key: 'g:' + GROUP, chat_type: 'group', at: NOW, dir: 'in', sender_phone: CUST, sender_name: 'Ravi', sender_kind: 'customer', kind: 'text', text: '', is_caption: false, quoted_id: null, mentions: [], ...o });
const read = (o, seen = {}) => intel.analyse(base(o), { groupLinked: true, ...seen });
const staffMsg = { dir: 'in', sender_kind: 'staff', at: NOW - MIN, sender_phone: AGENT };

async function main() {
  console.log('[1] Module 2: what it misread');
  {
    const staffRead = (o) => {
      const realWho = require('../src/core/staffDirectory').whoIsSync;
      require('../src/core/staffDirectory').whoIsSync = () => ({ roles: ['sales team'] });
      try {
        return read({ sender_phone: AGENT, sender_name: 'Agent', sender_kind: 'staff', ...o });
      } finally {
        require('../src/core/staffDirectory').whoIsSync = realWho;
      }
    };
    check('a customer photo straight after our staff is read', read({ kind: 'image' }, { lastInChat: staffMsg }).needs_response === 'yes');
    check("...and a customer's file too", read({ kind: 'document' }, { lastInChat: staffMsg }).needs_response === 'yes');
    check("a customer's words straight after our staff still wait", read({ text: 'theek hai dekhta hoon' }, { lastInChat: staffMsg }).needs_response === 'no');
    check("our person's payment photo is read", staffRead({ kind: 'image', text: 'payment ka screenshot', is_caption: true }).needs_response === 'yes');
    check("our person's other file needs no reply (live: a ledger PDF)", staffRead({ kind: 'document', text: 'Ledger.pdf', is_caption: true }).needs_response === 'no');
    {
      const o = { kind: 'image', sender_phone: AGENT, sender_name: 'Agent', sender_kind: 'staff' };
      const d = decision.decide(base(o), staffRead({ kind: 'image' }), { now: NOW, holdMs: 5 * MIN });
      check("our person's plain photo: read, in case it is a payment", d.action === 'act' && !d.sure, d);
    }
    check("our person's cash note is read", staffRead({ text: 'cash 5000 mil gaya' }).needs_response === 'yes');
    check('...not a word to the customer', staffRead({ text: 'part bhej diya hai' }).needs_response === 'no');
    for (const t of ['[action]', '[call]']) {
      const i = read({ text: t });
      check(`${t} needs nothing`, i.needs_response === 'no' && i.intent === 'general', i);
    }
    check('a bill ask is about an order', read({ text: 'order 3423 ka bill bhejo' }).intent === 'order_status', read({ text: 'order 3423 ka bill bhejo' }).intent);
    check('where it is, too', read({ text: 'mera order kahan hai' }).intent === 'order_status');
    check('a new order is still an order', read({ text: 'order book kar do' }).intent === 'order');
    check('12PCS is no part number', !intel.intentOf({ text: '12PCS' }).intent.includes('part') || intel.intentOf({ text: '12PCS' }).sure === false);
    check('an enquiry number is no part number', partSearch.askedIn('ENQ-0056 ka kya hua').numbers.length === 0);
    check('LTR-2 is no part number', partSearch.askedIn('LTR-2').numbers.length === 0);
    check('a real number still is', partSearch.askedIn('71731M68P00 chahiye').numbers.length === 1);
  }

  console.log('\n[2] Step 9: one decision');
  {
    const d = (o, seen) => decision.decide(base(o), read(o, seen), { now: NOW, holdMs: 5 * MIN });
    check('a part number: search', d({ text: '71731M68P00 chahiye' }).action === 'search', d({ text: '71731M68P00 chahiye' }));
    check('a part with no car: ask', d({ text: 'bumper chahiye' }).action === 'ask', d({ text: 'bumper chahiye' }));
    check('a part with its car: search', d({ text: 'swift bumper chahiye' }).action === 'search', d({ text: 'swift bumper chahiye' }));
    check('a bill: search the portal', d({ text: 'order 3423 ka bill bhejo' }).facts.where === 'portal');
    check('a photo: act', d({ kind: 'image' }).action === 'act');
    check('wants a person: escalate', d({ text: 'I want to talk to a manager' }).action === 'escalate');
    check('[call]: silent', d({ text: '[call]' }).action === 'silent');
    check('nothing is read as sure from words', !d({ text: 'theek hai dekhta hoon' }, { lastInChat: staffMsg }).sure);
    const swiped = d({ text: 'Rate kam kijiye', quoted_id: 'S1' }, { quoted: { dir: 'in', sender_kind: 'staff', sender_name: 'Agent', sender_phone: AGENT } });
    check('swiped on our person: silent, and sure', swiped.action === 'silent' && swiped.sure, swiped);
    const states = [{ state: 'staff_engaged', person: 'Agent', last_at: NOW - MIN, pending: [{ phone: CUST, by: 'Ravi' }], replied_to: [] }];
    const o = { text: 'kya hua mera part' };
    check('our person answering them: silent, and sure', decision.decide(base(o), read(o), { states, now: NOW, holdMs: 5 * MIN }).sure);
    check('...after the quiet time: not silent', decision.decide(base(o), read(o), { states, now: NOW + 10 * MIN, holdMs: 5 * MIN }).action !== 'silent');
    check('...and not for another customer', decision.decide(base({ ...o, sender_phone: '919000096002', sender_name: 'Sunil' }), read(o), { states, now: NOW, holdMs: 5 * MIN }).action !== 'silent');
    const photo = { kind: 'image' };
    check('...a photo is still read', decision.decide(base(photo), read(photo), { states, now: NOW, holdMs: 5 * MIN }).action === 'act');
    check('every action is a known one', ['reply', 'search', 'ask', 'act', 'escalate', 'silent'].every((a) => decision.ACTIONS.includes(a)));

    // Written beside what the bot did.
    engine._reset();
    const repo = memRepo.create();
    engine._useRepo(repo);
    let t = NOW;
    engine._useClock(() => t);
    engine.groupMessage({ group: GROUP, sender: CUST, senderName: 'Ravi', text: '71731M68P00 chahiye', id: 'A1' });
    await engine.settled();
    t += MIN;
    engine.groupMessage({ group: GROUP, dir: 'out', text: 'Haan sir, stock mein hai', id: 'B1' });
    await engine.settled();
    const rows = repo._decisions();
    check('it is written down', rows.length === 1 && rows[0].action === 'search', rows);
    check('...beside the bot speaking', rows[0] && rows[0].bot_spoke_at === t, rows[0]);
    engine._useRepo(null);
  }

  console.log('\n[3] Step 9 live: waits for our person');
  {
    gc.set(WAG, { name: 'Test Motors', buyerId: 9001, phone: CUST }, null, CUST);
    const repo = memRepo.create();
    const put = (x) => repo.insertMessage({ chat_key: 'g:' + GROUP, chat_type: 'group', text: '', kind: 'text', at: NOW - 2 * MIN, ...x });
    await put({ msg_key: 's1', msg_id: 'S1', dir: 'in', sender_phone: AGENT, sender_kind: 'staff', sender_name: 'Agent', text: 'Rate 500 hai' });
    await put({ msg_key: 'b1', msg_id: 'B1', dir: 'out', sender_kind: 'bot', text: 'Stock mein hai' });
    await put({ msg_key: 'c1', msg_id: 'C1', dir: 'in', sender_phone: '919000096002', sender_kind: 'customer', text: 'mera bhi' });
    const m = (o = {}) => ({ id: 'M' + Math.random(), from: CUST, chatId: WAG, isGroup: true, whapiGroup: GROUP, profileName: 'Ravi', body: 'Rate kam kijiye', contextId: 'S1', ...o });
    check('switched off: not held', (await live.holdForDecision(m(), { repo, now: NOW })) === false);
    process.env.CONVERSATION_LIVE = 'decide';
    check('swiped on our person: held', (await live.holdForDecision(m({ id: 'H1' }), { repo, now: NOW })) === true);
    check('...kept in the store first', repo._held().length === 1 && repo._held()[0].body === 'Rate kam kijiye', repo._held());
    check('swiped on the bot: not held', (await live.holdForDecision(m({ contextId: 'B1' }), { repo, now: NOW })) === false);
    check('swiped on another customer: not held', (await live.holdForDecision(m({ contextId: 'C1' }), { repo, now: NOW })) === false);
    check('no swipe: not held', (await live.holdForDecision(m({ contextId: null }), { repo, now: NOW })) === false);
    check('called the bot: not held', (await live.holdForDecision(m({ body: '@bot rate batao' }), { repo, now: NOW })) === false);
    check('a message not on record: not held', (await live.holdForDecision(m({ contextId: 'NOPE' }), { repo, now: NOW })) === false);
    const bad = { messageById: async () => { throw new Error('boom'); }, holdMessage: async () => true };
    check('an error: not held', (await live.holdForDecision(m(), { repo: bad, now: NOW })) === false);
    const cantKeep = { messageById: repo.messageById, holdMessage: async () => false };
    check('cannot be kept: not held', (await live.holdForDecision(m(), { repo: cantKeep, now: NOW })) === false);
    const slow = { messageById: () => new Promise(() => {}), holdMessage: async () => true };
    check('slow: not held', (await live.holdForDecision(m(), { repo: slow, now: NOW })) === false);
    const isStaff = gc.isStaffNumber;
    gc.isStaffNumber = () => true;
    check('our own person swiping: not held', (await live.holdForDecision(m({ id: 'H9' }), { repo, now: NOW })) === false);
    gc.isStaffNumber = isStaff;
    check('a group with no account: not held', (await live.holdForDecision(m({ chatId: 'wag-120363000000000111@whapi', whapiGroup: '120363000000000111' }), { repo, now: NOW })) === false);

    const seen = [];
    const bot = { handleMessage: async (x) => seen.push(x) };
    const hold = 15 * MIN;
    const later = NOW + hold + MIN;
    check('before the quiet time: nothing', (await live.resumeHeld(bot, { repo, now: NOW + MIN })) === 0 && !seen.length);
    const realHold = require('../src/config').conversationEngine.handoverHoldMin;
    require('../src/config').conversationEngine.handoverHoldMin = 15;
    check('nobody answered: the bot does', (await live.resumeHeld(bot, { repo, now: later })) === 1 && seen.length === 1 && seen[0]._resumed === true && seen[0].body === 'Rate kam kijiye', seen);
    check('...once', (await live.resumeHeld(bot, { repo, now: later + MIN })) === 0 && seen.length === 1);
    check('...and it is closed', repo._held()[0].outcome === 'answered by the bot', repo._held());

    await live.holdForDecision(m({ id: 'H2' }), { repo, now: later });
    await put({ msg_key: 's2', msg_id: 'S2', dir: 'in', sender_phone: AGENT, sender_kind: 'staff', text: 'Ho jayega', at: later + MIN });
    const after = later + hold + 2 * MIN;
    check('our person answered: the bot does not', (await live.resumeHeld(bot, { repo, now: after })) === 0 && seen.length === 1);
    check('...closed as answered', repo._held()[1].outcome === 'answered by us', repo._held());

    const t2 = after + MIN;
    await live.holdForDecision(m({ id: 'H3', body: 'ok thanks' }), { repo, now: t2 });
    check('only thanks: nothing to answer', (await live.resumeHeld(bot, { repo, now: t2 + hold + MIN })) === 0 && repo._held()[2].outcome === 'only thanks or ok', repo._held());

    const t3 = t2 + 2 * hold;
    await live.holdForDecision(m({ id: 'H4', body: 'Rate kam kijiye sir' }), { repo, now: t3 });
    const active = takeover.active;
    takeover.active = () => true;
    check('taken over: left with the person', (await live.resumeHeld(bot, { repo, now: t3 + hold + MIN })) === 0 && repo._held()[3].done_at == null);
    takeover.active = active;
    require('../src/config').conversationEngine.handoverHoldMin = realHold;
    process.env.CONVERSATION_LIVE = '';
  }

  console.log('\n[4] Module 7: a wrong "punched"');
  {
    const REAL = '✅ Order punch aur confirm ho gaya — Order 3428 · SO 237911, Panwar Motor. Allocation shuru.';
    check('the real message is a claim', orderStatus.punchedClaim(REAL) && orderStatus.punchedClaim(REAL).orderNo === '3428', orderStatus.punchedClaim(REAL));
    for (const t of ['📝 Draft SO bhej diya — abhi order punch nahi hua.', 'Roshan ji, abhi order punch nahi hua hai. Cart mein hai', '📦 *Aaj ke order updates* • M/S Car Place — Order 3320 · SO 237842 (bill baaki)', '🧾 Aapka bill CT-DL-26-27/4348 — Order 3423 · SO 237907', 'Order punch kar dein? (haan / nahi)', 'ORD-1661 (Bulbul) cancel kar diya. Ye order punch nahi hua tha']) {
      check(`not a claim: ${t.slice(0, 44)}`, !orderStatus.punchedClaim(t), orderStatus.punchedClaim(t));
    }
    const told = [];
    const tell = async (...a) => told.push(a);
    const portal = (row) => ({ available: () => true, order: async () => row, invoice: async () => null });
    const missing = { available: () => true, order: async () => { const e = new Error('HTTP 404'); e.status = 404; throw e; }, invoice: async () => null };
    const check1 = (text, o = {}) => live.checkClaim('91900@cloud', text, { tell, now: NOW, ...o });
    check('switched off: not asked', (await check1(REAL, { deps: missing })) === REAL && !told.length);
    process.env.CONVERSATION_LIVE = 'claims';
    check('portal agrees: the same words', (await check1(REAL, { deps: portal({ id: 3428, status: 'confirmed', tracker_status: 'x' }) })) === REAL);
    const none = await check1(REAL, { deps: portal(null) });
    check('no such order: not said', none !== REAL && !/portal|404|error/i.test(none), none);
    check('...and the admins are told', told.length === 1 && /3428/.test(told[0][2]), told);
    const cancelled = await check1(REAL, { deps: portal({ id: 3428, status: 'cancelled' }) });
    check('a cancelled order: not said', cancelled !== REAL, cancelled);
    check('a portal failure: the same words', (await check1(REAL, { deps: { available: () => true, order: async () => { throw new Error('HTTP 500'); }, invoice: async () => null } })) === REAL);
    check('portal off: the same words', (await check1(REAL, { deps: { available: () => false } })) === REAL);
    check('slow: the same words, in time', (await check1(REAL, { deps: { available: () => true, order: () => new Promise(() => {}), invoice: async () => null } })) === REAL);
    check('our warning to the admins is not stopped in its turn', (await check1(`⚠️ Bot ne order punch likha tha, par portal par sahi nahi mila\n\n${REAL}`, { deps: missing })).includes(REAL));
    {
      const toldAdmins = [];
      const cfg = require('../src/config');
      const admins = cfg.adminNumbers;
      cfg.adminNumbers = ['919000096009'];
      const esc = require('../src/core/escalation');
      const win = esc.ensureWindow;
      esc.ensureWindow = async () => true;
      live.start({ handleMessage: async () => {}, transport: { sendText: async (n, t) => toldAdmins.push([n, await live.checkClaim(n, t, { deps: missing, tell: async () => { throw new Error('a loop'); } })]) } });
      await live.checkClaim('91900@cloud', REAL, { deps: portal(null) });
      await new Promise((res) => setTimeout(res, 20));
      check('the real warning reaches the admins, once, with the words', toldAdmins.length === 1 && toldAdmins[0][1].includes('3428') && toldAdmins[0][1].includes('Bot ne order punch'), toldAdmins);
      cfg.adminNumbers = admins;
      esc.ensureWindow = win;
    }
    check('anything else is not looked at', (await check1('Stock mein hai sir', { deps: missing })) === 'Stock mein hai sir');

    const repo = memRepo.create();
    const noNumber = 'Sir aapka order punch ho gaya hai';
    told.length = 0;
    const fake = await check1(noNumber, { repo });
    check('"punched" with no order and none in this chat: not said', fake !== noNumber, fake);
    await repo.insertMessage({ msg_key: 'p1', msg_id: 'P1', chat_key: 'c:91900', chat_type: 'individual', dir: 'out', sender_kind: 'bot', kind: 'text', text: REAL, at: NOW - 60 * MIN });
    check('...one punched here today: said', (await check1(noNumber, { repo })) === noNumber);
    check('...one punched long ago: not said', (await check1(noNumber, { repo, now: NOW + 8 * 24 * 60 * MIN })) !== noNumber);
    check('no store: the same words', (await check1(noNumber, { repo: { chatMessages: async () => { throw new Error('x'); } } })) === noNumber);
    process.env.CONVERSATION_LIVE = '';
  }

  console.log('\n[5] Module 5: another car, the other side, a piece of a number');
  {
    const c = partSearch.conflictsWithAsk;
    check('dzire asked, swift row: another car', Boolean(c('side mirror dzire', { name: 'Mirror | Right | Maruti Swift' })));
    check('dzire asked, dzire row: fine', !c('side mirror dzire', { name: 'Mirror | Maruti Swift Dzire' }));
    check('dzire asked, a row naming no car: fine', !c('side mirror dzire', { name: 'Mirror Assy' }));
    check('no car asked: fine', !c('side mirror', { name: 'Mirror | Maruti Swift' }));
    check('LH asked, RH row: the other side', Boolean(c('headlight lh city', { name: 'Headlight RH | Honda City' })));
    check('left asked, LH row: fine', !c('headlight left city', { name: 'Headlight LH | Honda City' }));
    check('front asked, rear row: the other side', Boolean(c('brake pad front', { name: 'Brake Pad | Rear' })));
    check('no side asked: fine', !c('brake pad', { name: 'Brake Pad | Rear' }));
    check('a row with both sides: fine', !c('lamp lh', { name: 'Lamp LH/RH' }));

    const search = async () => ({ total: 3, top: [{ partNo: 'SIL-ZS-GP-CLEAR260-24', name: 'Sealant', available: 4 }, { partNo: 'OTHER-1', name: 'Other', available: 1 }] });
    const p = await partSearch.piecesOf('SIL-ZS-GP-CLEAR260', { search });
    check('a piece: the numbers holding it', p && p.matches === 1 && p.options[0].partNo === 'SIL-ZS-GP-CLEAR260-24', p);
    check('...and how many more the portal has', p && p.more === 1, p);
    check('the whole number: left to the search', (await partSearch.piecesOf('OTHER-1', { search })) === null);
    check('no such number: left to the search', (await partSearch.piecesOf('NOPE123', { search })) === null);
    check('portal failing: left to the search', (await partSearch.piecesOf('NOPE123', { search: async () => ({ error: 'x' }) })) === null);

    // Through the hunt itself: off only logs, on drops.
    const hunt = require('../src/core/partHunt');
    const rows = [{ partNo: 'SWF-MIR-1', name: 'Mirror | Right | Maruti Swift', how: 'portal catalogue' }, { partNo: 'DZR-MIR-1', name: 'Mirror | Right | Maruti Dzire', how: 'portal catalogue' }, { partNo: 'ANY-MIR-1', name: 'Mirror Assy', how: 'portal catalogue' }];
    const ours = async () => ({ confidence: 'medium', candidates: rows });
    const web = async () => '';
    const run = (phrase, chat, list = ours) => hunt.hunt({ chatId: chat, phrase, ours: list, webSearch: web, sleep: async () => {} });
    const off = await run('dzire side mirror', 'sim-off');
    check('off: every option stays', off.candidates.length === 3, off);
    process.env.CONVERSATION_LIVE = 'parts';
    const on = await run('dzire side mirror', 'sim-on');
    check('on: the other car goes, the one naming no car stays', on.candidates.map((c) => c.partNo).sort().join() === 'ANY-MIR-1,DZR-MIR-1', on);
    const taught = await run('dzire side mirror', 'sim-taught', async () => ({ confidence: 'high', candidates: [{ partNo: 'SWF-MIR-1', name: 'Mirror | Maruti Swift', how: 'taught by staff' }] }));
    check('on: what we were taught stays', taught.candidates.length === 1, taught);
    const onlyOther = await run('dzire side mirror', 'sim-other', async () => ({ confidence: 'medium', candidates: [rows[0]] }));
    check('on: only another car: not offered', !onlyOther.candidates.some((c) => c.partNo === 'SWF-MIR-1'), onlyOther);
    process.env.CONVERSATION_LIVE = '';
    const repo = memRepo.create();
    check('learn: a sentence with no part is no search', (await (async () => {
      process.env.CONVERSATION_PART_SEARCH = 'shadow';
      require('../src/config').conversationEngine.partSearch = 'shadow';
      const r = await partSearch.learn(repo, base({ text: 'MRP PE SALE KARNA H' }), { intent: 'part_search' }, null, { deps: { search } });
      require('../src/config').conversationEngine.partSearch = 'off';
      return r;
    })()).length === 0);
  }

  console.log('\n[6] Module 9: a bill under its SO');
  {
    const repo = memRepo.create();
    const key = 'c:919000096001';
    const doc = (o) => repo.insertDocLink({ msg_key: 'd' + Math.random(), chat_key: key, delivery: 'sent', at: NOW, so_name: null, invoice_no: null, verdict: null, plan: null, ...o });
    await doc({ message_id: 'wamid.SO1', doc_type: 'so', order_id: '3423' });
    await doc({ message_id: 'wamid.BILL', doc_type: 'bill', order_id: '3999' });
    await doc({ message_id: 'wag-1762', doc_type: 'so', order_id: '3500' });
    await doc({ message_id: 'wamid.PARENT', doc_type: 'so', order_id: '3600' });
    const chat = CUST + '@cloud';
    check('switched off: no reply', (await live.billReply(chat, '3423', { repo })) === null);
    process.env.CONVERSATION_LIVE = 'billreply';
    const r = await live.billReply(chat, '3423', { repo, parentOf: async () => null });
    check('its SO here: a reply to it', r && r.replyTo === 'wamid.SO1', r);
    check('another order: none', (await live.billReply(chat, '4000', { repo, parentOf: async () => null })) === null);
    check('only a bill of that order on record: none', (await live.billReply(chat, '3999', { repo, parentOf: async () => null })) === null);
    check('an id we made up: none', (await live.billReply(chat, '3500', { repo, parentOf: async () => null })) === null);
    const split = await live.billReply(chat, '3601', { repo, parentOf: async () => '3600' });
    check("a split order: its parent's SO", split && split.replyTo === 'wamid.PARENT', split);
    check('another chat: none', (await live.billReply('919000096002@cloud', '3423', { repo, parentOf: async () => null })) === null);
    check('a failure: none, and no throw', (await live.billReply(chat, '3423', { repo: { docLinksFor: async () => { throw new Error('x'); } } })) === null);
    process.env.CONVERSATION_LIVE = '';

    // The senders: through a stubbed fetch, never out.
    const whapi = require('../src/integrations/whapi');
    calls.length = 0;
    await whapi.sendFile(GROUP, Buffer.from('x'), 'application/pdf', 'b.pdf', 'Bill', 'document', { quoted: 'SO-OLD' });
    check('a group: quoted, however old', calls[0] && calls[0].body && calls[0].body.quoted === 'SO-OLD', calls[0] && calls[0].body && Object.keys(calls[0].body));
    calls.length = 0;
    await whapi.sendFile(GROUP, Buffer.from('x'), 'application/pdf', 'b.pdf', 'Bill');
    check('no reply asked: none added', calls[0] && !calls[0].body.quoted);
    calls.length = 0;
    const okReply = reply;
    reply = (url) => (calls.length === 1 ? { ok: false, status: 400, json: async () => ({ error: { message: 'quoted too old' } }) } : okReply(url));
    const out = await whapi.sendFile(GROUP, Buffer.from('x'), 'application/pdf', 'b.pdf', 'Bill', 'document', { quoted: 'SO-OLD' });
    check('refused as a reply: the file still goes, plain', calls.length === 2 && calls[1].body.media && !calls[1].body.quoted && out, calls.map((c) => c.body && Object.keys(c.body)));
    reply = okReply;
  }

  console.log('\n[7] Through the real send path');
  {
    const transport = require('../src/wa/transport');
    const sent = [];
    const fake = {
      sendText: async (...a) => { sent.push(['text', ...a]); return 'id1'; },
      sendDocument: async (...a) => { sent.push(['doc', ...a]); return 'id2'; },
      onMessage(fn) { this.handler = fn; },
    };
    const w = transport._watched(fake, 'test-bot');
    const CLAIM = 'Sir aapka order punch ho gaya hai';
    await w.sendText('919000096001@cloud', 'Stock mein hai');
    check('ordinary words go as they are', sent[0] && sent[0][2] === 'Stock mein hai', sent);
    await w.sendText('919000096001@cloud', CLAIM);
    check('switched off: a "punched" goes as it is', sent[1] && sent[1][2] === CLAIM, sent);
    await w.sendDocument('919000096001@cloud', Buffer.from('x'), 'b.pdf', 'application/pdf', 'Bill', { replyTo: 'wamid.SO1' });
    check('the reply reaches the sender', sent[2] && sent[2][6] && sent[2][6].replyTo === 'wamid.SO1', sent[2] && sent[2].slice(3));
    const handled = [];
    w.onMessage(async (m) => handled.push(m));
    process.env.CONVERSATION_LIVE = '';
    await fake.handler({ id: 'T1', from: CUST, chatId: WAG, isGroup: true, whapiGroup: GROUP, profileName: 'Ravi', body: 'Rate kam kijiye', contextId: 'S1', type: 'text', mediaType: 'text' });
    check('switched off: a swipe reaches the bot', handled.length === 1);
    process.env.CONVERSATION_LIVE = 'decide';
    const wrepo = memRepo.create();
    await wrepo.insertMessage({ msg_key: 's7', msg_id: 'S7', chat_key: 'g:' + GROUP, chat_type: 'group', dir: 'in', sender_phone: AGENT, sender_kind: 'staff', sender_name: 'Agent', text: 'Rate 500', kind: 'text', at: Date.now() - MIN });
    engine._useRepo(wrepo);
    await fake.handler({ id: 'T2', from: CUST, chatId: WAG, isGroup: true, whapiGroup: GROUP, profileName: 'Ravi', body: 'Rate kam kijiye', contextId: 'S7', type: 'text', mediaType: 'text' });
    check('switched on: a swipe on our person does not reach the bot', handled.length === 1, handled.length);
    await fake.handler({ id: 'T3', from: CUST, chatId: WAG, isGroup: true, whapiGroup: GROUP, profileName: 'Ravi', body: 'cheque le lo', hasMedia: true, contextId: 'S7', type: 'image', mediaType: 'image' });
    check('...a photo swiped on them still goes on, for the collection group only', handled.length === 2 && handled[1]._collectionOnly === true, handled[1]);
    engine._useRepo(null);
    process.env.CONVERSATION_LIVE = 'claims';
    const repoEmpty = memRepo.create();
    engine._useRepo(repoEmpty);
    await w.sendText('919000096001@cloud', CLAIM);
    check('switched on: a "punched" with nothing behind it is not said', sent[3] && sent[3][2] !== CLAIM, sent[3]);
    engine._useRepo(null);
    process.env.CONVERSATION_LIVE = '';
  }

  console.log('\n[8] What nobody took up');
  {
    process.env.CONVERSATION_LIVE = 'waiting';
    const cfgw = require('../src/config');
    const realHoldW = cfgw.conversationEngine.handoverHoldMin;
    cfgw.conversationEngine.handoverHoldMin = 30;
    const repo = memRepo.create();
    const seen = [];
    const bot = { handleMessage: async (x) => seen.push(x) };
    const m = (o = {}) => ({ id: 'W' + Math.random(), from: CUST, chatId: WAG, isGroup: true, whapiGroup: GROUP, profileName: 'Ravi', body: 'Sir maal kab doge', ...o });
    const put = (x) => repo.insertMessage({ chat_key: 'g:' + GROUP, chat_type: 'group', text: '', kind: 'text', ...x });
    check('kept', (await live.holdForLater(m({ id: 'W1' }), 'Sir maal kab doge', { repo, now: NOW })) === true);
    check('a thanks is not kept', (await live.holdForLater(m({ id: 'W2' }), 'ok thanks', { repo, now: NOW })) === false);
    check('our own person is not kept', await (async () => { const f = gc.isStaffNumber; gc.isStaffNumber = () => true; const r = await live.holdForLater(m({ id: 'W3' }), 'kal bhejenge', { repo, now: NOW }); gc.isStaffNumber = f; return r === false; })());
    check('a group with no account is not kept', (await live.holdForLater(m({ id: 'W4', chatId: 'wag-120363000000000111@whapi', whapiGroup: '120363000000000111' }), 'rate?', { repo, now: NOW })) === false);
    check('a failing store: nothing, and no throw', (await live.holdForLater(m({ id: 'W5' }), 'rate?', { repo: { holdMessage: async () => { throw new Error('x'); } }, now: NOW })) === false);
    const later = NOW + 31 * MIN;
    check('before the quiet time: nothing', (await live.resumeHeld(bot, { repo, now: NOW + 5 * MIN, ask: async () => true })) === 0 && !seen.length);
    check('still waiting: the bot answers, past the gate', (await live.resumeHeld(bot, { repo, now: later, ask: async () => true })) === 1 && seen[0]._resumed === true && seen[0].body === 'Sir maal kab doge', seen);
    const t2 = later + MIN;
    await live.holdForLater(m({ id: 'W6', body: 'On the way' }), 'On the way', { repo, now: t2 });
    check('not waiting on us: nothing sent', (await live.resumeHeld(bot, { repo, now: t2 + 31 * MIN, ask: async () => false })) === 0 && seen.length === 1);
    const t3 = t2 + 40 * MIN;
    await live.holdForLater(m({ id: 'W7', body: 'Invoices awaited' }), 'Invoices awaited', { repo, now: t3 });
    check('no word from the model: stays quiet, as the bot read it', (await live.resumeHeld(bot, { repo, now: t3 + 31 * MIN, ask: async () => null })) === 0 && seen.length === 1);
    const t4 = t3 + 40 * MIN;
    await live.holdForLater(m({ id: 'W8', body: 'Bill bhejo' }), 'Bill bhejo', { repo, now: t4 });
    await put({ msg_key: 'st', msg_id: 'ST', dir: 'in', sender_phone: AGENT, sender_kind: 'staff', text: 'bhej rahe hain', at: t4 + MIN });
    check('our person answered: nothing', (await live.resumeHeld(bot, { repo, now: t4 + 31 * MIN, ask: async () => true })) === 0 && seen.length === 1);
    const t5 = t4 + 40 * MIN;
    await live.holdForLater(m({ id: 'W9', body: 'Rate batao' }), 'Rate batao', { repo, now: t5 });
    await put({ msg_key: 'bo', msg_id: 'BO', dir: 'out', sender_kind: 'bot', text: 'Sunil ji stock hai', at: t5 + MIN });
    check("the bot speaking to someone else does not close it", (await live.resumeHeld(bot, { repo, now: t5 + 31 * MIN, ask: async () => true })) === 1 && seen.length === 2, seen.length);
    const t6 = t5 + 40 * MIN;
    await live.holdForLater(m({ id: 'W10', body: 'Rate batao' }), 'Rate batao', { repo, now: t6 });
    await put({ msg_key: 'th', msg_id: 'TH', dir: 'in', sender_phone: CUST, sender_kind: 'customer', text: 'Swift bumper', at: t6 + MIN });
    await put({ msg_key: 'bo2', msg_id: 'BO2', dir: 'out', sender_kind: 'bot', text: 'Swift bumper hai', at: t6 + 2 * MIN });
    check('the bot answering them since closes it', (await live.resumeHeld(bot, { repo, now: t6 + 31 * MIN, ask: async () => true })) === 0 && seen.length === 2);
    process.env.CONVERSATION_LIVE = '';
    check('switched off: nothing kept', (await live.holdForLater(m({ id: 'W11' }), 'rate?', { repo, now: NOW })) === false);
    check('switched off: nothing resumed', (await live.resumeHeld(bot, { repo, now: t6 + 90 * MIN, ask: async () => true })) === 0);
    cfgw.conversationEngine.handoverHoldMin = realHoldW;
    const fakeAi = (out) => ({ modelAvailable: () => true, _stubbed: () => false, _model: async () => out });
    check('the model says waiting', (await live.stillWaiting('kab', '', fakeAi({ waiting: true }))) === true);
    check('the model says not', (await live.stillWaiting('yes', '', fakeAi({ waiting: false }))) === false);
    check('no model: no word', (await live.stillWaiting('kab', '', { modelAvailable: () => false, _stubbed: () => false })) === null);
    check('a strange answer: no word', (await live.stillWaiting('kab', '', fakeAi({ x: 1 }))) === null);
  }

  console.log('\n[9] A takeover someone forgot');
  {
    const cfgr = require('../src/config');
    const admins = cfgr.adminNumbers;
    cfgr.adminNumbers = ['919000096009'];
    const esc = require('../src/core/escalation');
    const win = esc.ensureWindow;
    esc.ensureWindow = async () => true;
    const sentR = [];
    const bot = { transport: { sendText: async (n, t) => sentR.push([n, t]) } };
    const noon = Date.parse('2026-11-05T06:30:00Z');
    const G2 = 'wag-120363000000000555@whapi';
    gc.set(G2, { name: 'Forgot Motors', buyerId: 9002, phone: CUST }, null, CUST);
    takeover.set(G2, true, { by: 'hii' });
    takeover.holdIncoming({ id: 'P1', from: CUST, chatId: G2, body: 'Door visor creta 12 set' });
    const state = () => require('../src/store').load().takeover.chats[takeover.key(G2)];
    const at = state().pending[0].at;
    const when = (ms) => Math.max(noon, at) + ms;
    const go = (now, repo = null) => takeover.remindForgotten(bot, { now, repo });
    check('switched off: nothing', (await go(when(40 * MIN))) === 0 && !sentR.length);
    process.env.CONVERSATION_LIVE = 'remind';
    state().pending[0].at = noon - 40 * MIN;
    check('after 30 minutes the admins are told', (await go(noon)) === 1 && sentR.length === 1, sentR);
    check('...with the name, how many, and what was said', /Forgot Motors/.test(sentR[0][1]) && /1 message/.test(sentR[0][1]) && /Door visor/.test(sentR[0][1]), sentR[0][1]);
    check('...and no backend words', !/HTTP|JSON|error|until|pending|http:/i.test(sentR[0][1]), sentR[0][1]);
    check('not again within 6 hours', (await go(noon + 60 * MIN)) === 0 && sentR.length === 1);
    check('again after 6 hours', (await go(noon + 361 * MIN)) === 1 && sentR.length === 2);
    check('not at night', (await go(Date.parse('2026-11-05T17:00:00Z'))) === 0);
    {
      // Founder, 5 Nov, live: staff talk reported as customers, and repeated in a busy group.
      const was = state().pending;
      const remindedWas = state().remindedAt;
      const staffNo = '919000096777';
      const isStaff = gc.isStaffNumber;
      gc.isStaffNumber = (n) => String(n) === staffNo;
      const staffMsg = (id, at) => ({ id, at, text: 'dekh lo', m: { from: staffNo } });
      state().remindedAt = null;
      state().pending = [staffMsg('S1', noon - 40 * MIN), staffMsg('S2', noon - 39 * MIN)];
      const before = sentR.length;
      check('only our own people talking: no reminder', (await go(noon)) === 0 && sentR.length === before);
      state().pending = [staffMsg('S1', noon - 50 * MIN), { id: 'C1', at: noon - 40 * MIN, text: 'Door visor creta', m: { from: CUST } }, staffMsg('S2', noon - 39 * MIN)];
      check('a customer among them: told, counting only the customer', (await go(noon)) === 1 && /: 1 message,/.test(sentR[sentR.length - 1][1]), sentR[sentR.length - 1]);
      const told = sentR.length;
      state().pending = [{ id: 'C2', at: noon + 60 * MIN, text: 'aur ye bhi', m: { from: CUST } }];
      check('a busy group, the oldest message changed: not again within 6 hours', (await go(noon + 120 * MIN)) === 0 && sentR.length === told);
      state().handled = { at: noon + 130 * MIN };
      state().pending = [{ id: 'C3', at: noon + 135 * MIN, text: 'ek aur', m: { from: CUST } }];
      check('a person answered, then a new wait: its own clock', (await go(noon + 170 * MIN)) === 1 && sentR.length === told + 1, sentR.length);
      delete state().handled;
      gc.isStaffNumber = isStaff;
      state().pending = was;
      state().remindedAt = remindedWas;
    }
    const r1 = memRepo.create();
    await r1.insertMessage({ msg_key: 'ph', msg_id: 'PH', chat_key: 'g:120363000000000555', chat_type: 'group', dir: 'out', sender_kind: 'admin', kind: 'text', text: 'Ji sir', at: noon - 10 * MIN });
    state().remindedAt = null;
    check('our person typed on the phone: nothing', (await go(noon, r1)) === 0);
    const c0 = state().pending;
    state().pending = [{ id: 'P2', at: noon - 40 * MIN, text: 'ok thanks' }];
    state().remindedAt = null;
    check('only a thanks: nothing', (await go(noon)) === 0);
    state().pending = c0;
    check('still taken over: nothing handed back', takeover.active(G2));
    cfgr.adminNumbers = [];
    state().remindedAt = null;
    check('nobody to tell: not marked as told', (await go(noon)) === 0 && state().remindedAt == null);
    takeover.set(G2, false, { by: 'test' });
    cfgr.adminNumbers = admins;
    esc.ensureWindow = win;
    process.env.CONVERSATION_LIVE = '';
  }

  console.log('\n[10] Silence looked at once more');
  {
    const a = require('../src/agent');
    const look = a._secondLookAtSilence;
    const who = (message) => ({ chatId: WAG, message });
    check('switched off: no second look', !look('(no reply)', who('we need person to answer, not bot')));
    check('switched off: no rule for the model', live.askPersonRule() === '');
    process.env.CONVERSATION_LIVE = 'askperson';
    check('switched on: the rule names ask_my_agent', /ask_my_agent/.test(live.askPersonRule()));
    check('real words, silence: a second look', look('(no reply)', who('we need person to answer, not bot')));
    check('...as the bot really passes them', look('(no reply)', who({ body: 'we need person to answer, not bot' })));
    check('...a photo with no words: none', !look('(no reply)', who({ body: '', hasMedia: true })));
    check('real words, an empty reply: a second look', look('', who('Sir maal kab doge')));
    check('a real reply: none', !look('Haan sir', who('we need person to answer, not bot')));
    check('a thanks: none', !look('(no reply)', who('ok thanks')));
    check('a sticker as we describe it: none', !look('(no reply)', who('[Sent a sticker]')));
    check('a follow-up of ours, no words of theirs: none', !look('(no reply)', { chatId: WAG }));
    process.env.CONVERSATION_LIVE = '';
  }

  console.log(`\n${failures ? '❌ ' + failures + ' failed' : '✅ all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
