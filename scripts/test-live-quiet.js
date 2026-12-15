#!/usr/bin/env node
'use strict';
// THE FIRST MODULE LIVE: QUIET WHILE OUR PERSON ANSWERS A CUSTOMER. An in-memory store and made-up numbers.
// Nothing is sent. No database, WhatsApp, portal or model.
//
//   npm run test:live-quiet
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-live-quiet-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_TOKEN']) process.env[k] = '';
process.env.CONVERSATION_ENGINE = 'shadow';
process.env.CONVERSATION_INTELLIGENCE = 'shadow';
process.env.CONVERSATION_HANDOVER = 'shadow';
process.env.CONVERSATION_LIVE = 'quiet';

const engine = require('../src/core/convo/engine');
const live = require('../src/core/convo/live');
const memRepo = require('../src/core/convo/memRepo');
const gc = require('../src/core/groupCustomer');
const dir = require('../src/core/staffDirectory');
const teamNames = require('../src/core/teamNames');
const salesOrder = require('../src/core/salesOrder');
const customers = require('../src/core/customers');
const takeover = require('../src/core/takeover');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}

const GROUP = '120363000000000998';
const OURS = '120363000000000999';
const WAG = `wag-${GROUP}@whapi`;
const CUST = '919000097001';
const CUST2 = '919000097002';
const AGENT = '919000097003';
const MIN = 60000;
let now = Date.parse('2026-11-04T06:00:00Z');
let seq = 0;
let repo;
let taken = new Set();
const msg = (from, body, x = {}, g = GROUP) => ({ from, chatId: `wag-${g}@whapi`, isGroup: true, whapiGroup: g, profileName: x.name || (from === AGENT ? 'Agent Amit' : from === CUST2 ? 'Sunil' : 'Ravi'), id: x.id || 'g' + ++seq, contextId: x.quote || null, body, hasMedia: false, mediaType: 'text', type: 'text' });
const fresh = () => {
  engine._reset();
  repo = memRepo.create();
  engine._useRepo(repo);
  engine._useClock(() => now);
  taken = new Set();
};
const say = async (m, gap = MIN) => {
  engine.incoming(m);
  await engine.settled();
  now += gap;
};
const held = (m) => live.holdForPerson(m, { repo, now });

async function main() {
  gc.isStaffNumber = (p) => String(p).slice(-10) === AGENT.slice(-10);
  gc.isAgentNumber = gc.isStaffNumber;
  gc.get = (id) => (String(id).includes(GROUP) ? { buyerId: 7, name: 'Sample Motors', phone: CUST } : null);
  gc.isInternal = (id) => String(id).includes(OURS);
  gc.addressedToBot = (t) => /\bbot\b/i.test(String(t));
  salesOrder.activeCustomer = () => null;
  customers.known = () => null;
  dir.whoIsSync = (p) => ({ roles: String(p).slice(-10) === AGENT.slice(-10) ? ['sales team (takes orders for customers)'] : [], staff: false });
  teamNames.namesOurPerson = () => false;
  takeover.active = (id) => taken.has(id);
  takeover.blocks = (id) => taken.has(id);

  console.log('\n[1] Our person is answering this customer');
  {
    fresh();
    await say(msg(CUST, 'Swift bumper ka rate?', { id: 'A1' }));
    check('nobody on it: the bot answers', (await held(msg(CUST, 'aur bonnet?'))) === false);
    await say(msg(AGENT, 'Sir 4500 ka hai', { id: 'A2' }));
    check('our person replied: this customer waits for them', (await held(msg(CUST, 'aur bonnet?'))) === true);
    check('another customer in the group: the bot answers', (await held(msg(CUST2, 'Baleno mirror?'))) === false);
    check('our person: never held', (await held(msg(AGENT, '71711M68P00 2 pc'))) === false);
    check('calling the bot: answered', (await held(msg(CUST, 'bot rate batao'))) === false);
    check('a part number: answered, not held (5 Nov, Car Shoppe)', (await held(msg(CUST, '71731M68P00.  02pcs\nBracket'))) === false);
    check('...on any line of it', (await held(msg(CUST, 'Request you to please confirm\n16510M65L10.    10pcs\nOil Filter'))) === false);
    check('...an invoice request still waits for our person', (await held(msg(CUST, 'Request you to please generate invoice of all the available items'))) === true);
    // 15 Dec (founder, Kalra Motor: "Bot answers them"): a swipe onto our person's message is the bot's.
    check('15 Dec: "Bill item 9 8 6 4 1" swiped onto our person\'s message — the bot answers', (await held({ ...msg(CUST, 'Bill item 9 8 6 4 1'), contextId: 'A2' })) === false);
    process.env.SWIPE_ON_STAFF_WAITS = 'on';
    check('...SWIPE_ON_STAFF_WAITS=on: the swipe waits for our person, as before', (await held({ ...msg(CUST, 'Bill item 9 8 6 4 1'), contextId: 'A2' })) === true);
    delete process.env.SWIPE_ON_STAFF_WAITS;
    now += 31 * MIN;
    check('after the quiet time: the bot answers', (await held(msg(CUST, 'hello?'))) === false);
  }

  console.log('\n[2] Every doubt lets the bot reply');
  {
    fresh();
    await say(msg(CUST, 'Swift bumper?', { id: 'B1' }));
    await say(msg(AGENT, 'dekhta hoon', { id: 'B2' }));
    const good = repo.handoverStates;
    repo.handoverStates = async () => {
      throw new Error('boom');
    };
    check('the store fails: the bot replies', (await held(msg(CUST, 'x'))) === false);
    repo.handoverStates = () => new Promise(() => {});
    check('the store is slow: the bot replies', (await held(msg(CUST, 'x'))) === false);
    repo.handoverStates = good;
    check('...and back to normal', (await held(msg(CUST, 'x'))) === true);
    check('a message already resumed is not held again', (await held({ ...msg(CUST, 'x'), _resumed: true })) === false);
    check('a 1:1 chat: never', (await held({ from: CUST, chatId: CUST + '@cloud', body: 'x' })) === false);
    check('our own group: never', (await held(msg(CUST, 'x', {}, OURS))) === false);
    const on = process.env.CONVERSATION_LIVE;
    process.env.CONVERSATION_LIVE = '';
    check('switched off: never', (await held(msg(CUST, 'x'))) === false);
    process.env.CONVERSATION_LIVE = 'other';
    check('another name on the list: never', (await held(msg(CUST, 'x'))) === false);
    process.env.CONVERSATION_LIVE = on;
  }

  console.log('\n[3] A swipe on the bot');
  {
    fresh();
    await say(msg(CUST, 'Swift bumper?', { id: 'C1' }));
    await say(msg(AGENT, 'dekhta hoon', { id: 'C2' }));
    await say(msg(CUST, 'jaldi', { id: 'C3' }));
    engine.outgoing({ to: WAG, text: 'Aur kuch?', wamid: 'BOTQ' });
    await engine.settled();
    check('swiping on the bot: answered at once', (await held(msg(CUST, 'haan bonnet', { quote: 'BOTQ' }))) === false);
    check('...not swiping: still waits', (await held(msg(CUST, 'haan bonnet'))) === true);
  }

  console.log('\n[4] Our person goes quiet');
  {
    const asked = [];
    const bot = { handleMessage: async (m) => asked.push(m) };
    fresh();
    await say(msg(CUST, 'Swift bumper?', { id: 'D1' }));
    await say(msg(AGENT, 'dekhta hoon', { id: 'D2' }));
    await say(msg(CUST, 'bonnet bhi', { id: 'D3' }));
    await say(msg(CUST, 'grill bhi', { id: 'D4' }));
    check('not yet', (await live.resumeQuiet(bot, { repo, now })) === 0 && asked.length === 0);
    now += 31 * MIN;
    // ONE TEAM (founder, 11 Nov): what our person said is read first. Something still open: the bot answers it,
    // knowing what they said.
    const saw = [];
    const open = async (w, team, recent) => (saw.push({ w, team }), { needed: true, what: 'bonnet and grill rate' });
    check('after the quiet time, once', (await live.resumeQuiet(bot, { repo, now, cover: open })) === 1 && asked.length === 1);
    check('...asked with what our person said', saw.length === 1 && /dekhta hoon/.test(saw[0].team) && /bonnet bhi/.test(saw[0].w), saw);
    check('...with what waited, not what our person already replied to', /bonnet bhi/.test(asked[0].body) && /grill bhi/.test(asked[0].body) && !/Swift bumper/.test(asked[0].body), asked[0].body);
    check('...as a resumed message in that group, carrying what our team said and what is open', asked[0]._resumed === true && asked[0].chatId === WAG && asked[0].whapiGroup === GROUP && asked[0].from === CUST && /dekhta hoon/.test(asked[0]._teamSaid) && asked[0]._open === 'bonnet and grill rate', asked[0]);
    check('...not a second time', (await live.resumeQuiet(bot, { repo, now: now + MIN, cover: open })) === 0 && asked.length === 1);

    // Our person had answered or promised it: nothing from the bot.
    asked.length = 0;
    fresh();
    await say(msg(CUST, 'Swift bumper?', { id: 'D5' }));
    await say(msg(AGENT, 'Sir kal tak bhej dunga', { id: 'D6' }));
    await say(msg(CUST, 'bill bhi bhej dena', { id: 'D7' }));
    now += 31 * MIN;
    check('covered by our person: the bot sends nothing', (await live.resumeQuiet(bot, { repo, now, cover: async () => ({ needed: false, what: '' }) })) === 0 && asked.length === 0, asked);
    // No answer from the model: the bot answers, knowing what our person said.
    fresh();
    await say(msg(CUST, 'Swift bumper?', { id: 'D8' }));
    await say(msg(AGENT, 'dekhta hoon', { id: 'D9' }));
    await say(msg(CUST, 'bonnet bhi', { id: 'D10' }));
    now += 31 * MIN;
    check('no word from the model: answered, with what our person said', (await live.resumeQuiet(bot, { repo, now, cover: async () => null })) === 1 && asked.length === 1 && /dekhta hoon/.test(asked[0]._teamSaid || ''), asked);
    asked.length = 0;

    asked.length = 0;
    fresh();
    await say(msg(CUST, 'Swift bumper?', { id: 'E1' }));
    await say(msg(AGENT, 'Sir 4500', { id: 'E2' }));
    await say(msg(CUST, 'thank you', { id: 'E3' }));
    now += 31 * MIN;
    await live.resumeQuiet(bot, { repo, now });
    check('the last they said was a thanks: nothing more', asked.length === 0, asked);

    fresh();
    await say(msg(CUST, 'Swift bumper?', { id: 'F1' }));
    await say(msg(AGENT, 'Sir 4500', { id: 'F2' }));
    now += 31 * MIN;
    await live.resumeQuiet(bot, { repo, now });
    check('our person answered and nothing else came: nothing', asked.length === 0, asked);

    fresh();
    await say(msg(CUST, 'Swift bumper?', { id: 'G1' }));
    await say(msg(AGENT, 'dekhta hoon', { id: 'G2' }));
    await say(msg(CUST, 'bonnet bhi', { id: 'G3' }));
    taken.add(WAG);
    now += 31 * MIN;
    await live.resumeQuiet(bot, { repo, now });
    check('a group taken over stays with the person', asked.length === 0 && [...repo._handover.values()].some((s) => s.pending.length), asked);
    taken.delete(WAG);

    const on = process.env.CONVERSATION_LIVE;
    process.env.CONVERSATION_LIVE = '';
    await live.resumeQuiet(bot, { repo, now });
    check('switched off: nothing', asked.length === 0);
    process.env.CONVERSATION_LIVE = on;
  }

  console.log('\n[5] The context for the model');
  {
    fresh();
    await say(msg(CUST, 'Honda City bumper chahiye', { id: 'H1' }));
    const on = process.env.CONVERSATION_LIVE;
    process.env.CONVERSATION_TASKS = 'shadow';
    process.env.CONVERSATION_LIVE = '';
    check('switched off: nothing', (await live.contextBlock(WAG, { repo })) === '');
    process.env.CONVERSATION_LIVE = 'context';
    const block = await live.contextBlock(WAG, { repo });
    check('switched on: what was said, marked as not to quote', /Honda City bumper/.test(block) && /never quote/.test(block), block);
    check('...short', block.length < 1800, block.length);
    check('a 1:1 chat: nothing', (await live.contextBlock(CUST + '@cloud', { repo })) === '');
    const bad = { chatMessages: async () => { throw new Error('boom'); } };
    check('a failure: nothing, and no throw', (await live.contextBlock(WAG, { repo: bad })) === '');
    const slow = { chatMessages: () => new Promise(() => {}) };
    check('slow: nothing, and no wait', (await live.contextBlock(WAG, { repo: slow })) === '');
    check('no cost or margin', !/\bcost\b|margin/i.test(block.replace('Stock, price', '')), block);
    process.env.CONVERSATION_LIVE = on;
  }

  console.log(`\n${failures ? '❌ ' + failures + ' FAILED' : '✅ all passed'} (${passes} passed)`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
