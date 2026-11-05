#!/usr/bin/env node
'use strict';
// THE BOT'S "WILL CONFIRM", KEPT, AND A PACK NUMBER BESIDE A NAME (founder, 5 Nov; live, Kalra Motors). An in-memory
// store and made-up numbers. Nothing is sent. No database, WhatsApp, portal or model.
//
//   npm run test:promises
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-promises-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_URL', 'WHAPI_TOKEN', 'SENSIBOT_API_KEY']) process.env[k] = '';
process.env.CONVERSATION_ENGINE = 'shadow';
process.env.CONVERSATION_LIVE = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const promises = require('../src/core/convo/promises');
const memRepo = require('../src/core/convo/memRepo');
const engine = require('../src/core/convo/engine');
const partish = require('../src/core/partish');
const takeover = require('../src/core/takeover');
const store = require('../src/store');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 400) : ''}`);
}
const MIN = 60000;
const NOON = Date.parse('2026-11-05T06:30:00Z');
const GROUP = '120363000000000333';
const KEY = 'g:' + GROUP;
const ONE = 'c:919000095001';
const SAID = '84702M66RB05PK — Mirror\n⏳ Stock confirm karke batata hoon, ji.';
const out = (o = {}) => ({ msg_key: 'o' + Math.random(), msg_id: 'o' + Math.random(), chat_key: KEY, chat_type: 'group', dir: 'out', sender_kind: 'bot', kind: 'text', delivery: 'sent', text: SAID, at: NOON, ...o });

async function main() {
  console.log('[1] Which of our words are a promise');
  for (const t of [SAID, 'Honda City Type 5 ka front shocker assembly note kar liya hai ji — confirm karke batata hoon', 'Ek minute ji, check kar raha hoon.', 'Ji sir, woh stock aur price abhi confirm ho raha hai ji', 'Ye 8 item check kar raha hoon, thodi der mein batata hoon', 'I will confirm and tell you']) check(`yes: ${t.slice(0, 44)}`, promises.isPromise(t));
  for (const t of ['Haan sir, stock mein hai', 'Namaste ji, kya chahiye?', '84702M69R005PK — 6 in stock', 'Abhi available nahi hai sir']) check(`no: ${t.slice(0, 44)}`, !promises.isPromise(t));

  console.log('\n[2] Written down, only when switched on');
  {
    const repo = memRepo.create();
    check('off: nothing', (await promises.onOutgoing(repo, out())) === false && !repo._promises().length);
    process.env.CONVERSATION_LIVE = 'promises';
    check('on: written', (await promises.onOutgoing(repo, out())) === true && repo._promises().length === 1);
    check('due after 12 minutes', repo._promises()[0].next_at === NOON + 12 * MIN);
    check('one open a chat', (await promises.onOutgoing(repo, out({ at: NOON + MIN }))) === false && repo._promises().length === 1);
    check('our own chats: no', (await promises.onOutgoing(repo, out({ chat_key: 'g:999' }), { ours: true })) === false);
    check('a send that failed: no', (await promises.onOutgoing(repo, out({ chat_key: 'g:998', delivery: 'failed' }))) === false);
    check("our person's words: no", (await promises.onOutgoing(repo, out({ chat_key: 'g:997', sender_kind: 'admin' }))) === false);
    check('other words: no', (await promises.onOutgoing(repo, out({ chat_key: 'g:996', text: 'Stock mein hai' }))) === false);
  }

  console.log('\n[3] Kept');
  const setup = async (o = {}) => {
    const repo = memRepo.create();
    const row = out(o);
    await repo.insertMessage(row);
    await promises.onOutgoing(repo, row);
    return repo;
  };
  const ask = () => {
    const a = [];
    const fn = async (x) => {
      a.push(x);
      return fn.result;
    };
    fn.calls = a;
    fn.result = true;
    return fn;
  };
  const teller = () => {
    const a = [];
    const fn = async (...x) => a.push(x);
    fn.calls = a;
    return fn;
  };
  const bot = {};
  const run = (repo, now, follow, tell) => promises.tick(bot, { repo, now, follow, tell });
  {
    const repo = await setup();
    const f = ask();
    const t = teller();
    check('before 12 minutes: nothing', (await run(repo, NOON + 5 * MIN, f, t)) === 0 && !f.calls.length);
    check('after: the model looks again', (await run(repo, NOON + 13 * MIN, f, t)) === 1 && f.calls.length === 1, f.calls);
    check('...with what it promised, told to use its tools', /Stock confirm/.test(f.calls[0].note) && /ask_my_agent/.test(f.calls[0].note) && f.calls[0].chatId === `wag-${GROUP}@whapi`, f.calls[0]);
    check('...once', (await run(repo, NOON + 14 * MIN, f, t)) === 0 && f.calls.length === 1);
    await repo.insertMessage(out({ text: '84702M69R005PK — 6 in stock', msg_key: 'a', msg_id: 'a', at: NOON + 13 * MIN + 1000, chat_key: KEY }));
    check('it answered, naming no part of the promise: in a group that is someone else', (await run(repo, NOON + 29 * MIN, f, t)) === 1 && t.calls.length === 1);
  }
  {
    const repo = await setup();
    const f = ask();
    const t = teller();
    await run(repo, NOON + 13 * MIN, f, t);
    await repo.insertMessage(out({ text: '84702M66RB05PK nahi hai sir', msg_key: 'a', msg_id: 'a', at: NOON + 13 * MIN + 1000 }));
    await run(repo, NOON + 29 * MIN, f, t);
    check('it answered about that part: closed, the team not troubled', !t.calls.length && repo._promises()[0].outcome === 'the bot answered', repo._promises());
  }
  {
    const repo = await setup();
    const f = ask();
    const t = teller();
    f.result = false;
    await run(repo, NOON + 13 * MIN, f, t);
    check('still nothing, before the wait: no team yet', (await run(repo, NOON + 20 * MIN, f, t)) === 0 && !t.calls.length);
    check('still nothing, after: the team is told', (await run(repo, NOON + 29 * MIN, f, t)) === 1 && t.calls.length === 1);
    check('...and it is closed', repo._promises()[0].outcome === 'team told', repo._promises());
    check('...once', (await run(repo, NOON + 60 * MIN, f, t)) === 0 && t.calls.length === 1);
  }
  {
    const repo = await setup();
    const f = ask();
    const t = teller();
    await run(repo, NOON + 13 * MIN, f, t);
    await repo.insertMessage(out({ text: 'Abhi bhi check kar raha hoon', msg_key: 'a', msg_id: 'a', at: NOON + 14 * MIN }));
    await run(repo, NOON + 29 * MIN, f, t);
    check('it only promised again: the team is told', t.calls.length === 1);
  }
  {
    const repo = await setup({ chat_key: ONE, chat_type: 'individual' });
    const f = ask();
    const t = teller();
    await repo.insertMessage(out({ chat_key: ONE, chat_type: 'individual', text: 'Sir ye part hai', msg_key: 'a', msg_id: 'a', at: NOON + MIN }));
    await run(repo, NOON + 13 * MIN, f, t);
    check('1:1, the bot said more since: closed', !f.calls.length && repo._promises()[0].outcome === 'the bot answered', repo._promises());
  }
  {
    const repo = await setup({ chat_key: ONE, chat_type: 'individual' });
    const f = ask();
    await run(repo, NOON + 13 * MIN, f, teller());
    check('1:1: the right chat and number', f.calls[0].chatId === '919000095001@cloud' && f.calls[0].phone === '919000095001', f.calls[0]);
  }
  {
    const repo = await setup();
    const f = ask();
    await repo.insertMessage({ msg_key: 's', msg_id: 's', chat_key: KEY, chat_type: 'group', dir: 'in', sender_kind: 'staff', sender_phone: '919000095003', kind: 'text', text: 'dekh raha hoon', at: NOON + MIN });
    await run(repo, NOON + 13 * MIN, f, teller());
    check('our person spoke: closed', !f.calls.length && repo._promises()[0].outcome === 'our person answered', repo._promises());
  }
  {
    const repo = await setup();
    const f = ask();
    const active = takeover.active;
    takeover.active = () => true;
    await run(repo, NOON + 13 * MIN, f, teller());
    takeover.active = active;
    check('taken over: left to the person', !f.calls.length && repo._promises()[0].outcome === 'taken over', repo._promises());
  }
  {
    const repo = await setup();
    const f = ask();
    const st = store.load();
    st.escalationsOpen = { 1: { chatId: `wag-${GROUP}@whapi` } };
    await run(repo, NOON + 13 * MIN, f, teller());
    st.escalationsOpen = {};
    check('a person already asked: closed', !f.calls.length && repo._promises()[0].outcome === 'a person was asked', repo._promises());
  }
  {
    const night = Date.parse('2026-11-05T18:00:00Z');
    const repo = await setup({ at: night });
    const f = ask();
    const t = teller();
    f.result = false;
    await run(repo, night + 13 * MIN, f, t);
    check('at night: looks again', f.calls.length === 1);
    await run(repo, night + 29 * MIN, f, t);
    check('...but no team until morning', !t.calls.length && repo._promises()[0].done_at == null, repo._promises());
    const morning = Date.parse('2026-11-06T04:00:00Z');
    await run(repo, morning, f, t);
    check('...then told', t.calls.length === 1);
  }
  {
    const repo = await setup();
    const boom = async () => {
      throw new Error('model down');
    };
    check('the model failing: no throw', (await run(repo, NOON + 13 * MIN, boom, teller())) === 1);
    const t = teller();
    await run(repo, NOON + 29 * MIN, boom, t);
    check('...and the team is told', t.calls.length === 1);
  }
  process.env.CONVERSATION_LIVE = '';
  {
    const repo = await setup();
    const f = ask();
    check('switched off: nothing runs', (await run(repo, NOON + 13 * MIN, f, teller())) === 0 && !f.calls.length);
  }
  void engine;

  console.log('\n[4] A pack number beside a name');
  check('with a name', partish.packNumberIn('84702M69R00-5PK MIRROR ASSY OUT REAR VIEW LH') === '84702M69R005PK', partish.packNumberIn('84702M69R00-5PK MIRROR ASSY OUT REAR VIEW LH'));
  check('spaced', partish.packNumberIn('84702M69R00 - 5PK mirror') === '84702M69R005PK', partish.packNumberIn('84702M69R00 - 5PK mirror'));
  check('on its own', partish.packNumberIn('71751M67P00 - SPK') === '71751M67P005PK', partish.packNumberIn('71751M67P00 - SPK'));
  check('after the name', partish.packNumberIn('mirror 84702M69R00-5PK') === '84702M69R005PK');
  for (const t of ['Swift bumper chahiye', '71731M68P00 2 pcs', '5 pk', 'mirror assy lh', '']) check(`none in: "${t}"`, !partish.packNumberIn(t), partish.packNumberIn(t));
  {
    const portal = require('../src/integrations/dealerPortal');
    const real = portal.searchByName;
    const asked = [];
    portal.searchByName = async (q) => {
      asked.push(q);
      return { total: 1, top: q === '84702M69R005PK' ? [{ partNo: '84702M69R005PK', name: 'Mirror | Left Side | WagonR', available: 6 }] : [] };
    };
    const tool = require('../src/agent').TOOLS.find((x) => x.name === 'find_part');
    const res = JSON.parse(await tool.invoke({ description: '84702M69R00-5PK MIRROR ASSY OUT REAR VIEW LH', carUnknown: true }, { configurable: { chatId: 'sim-kalra', phone: '919000095001' } }));
    portal.searchByName = real;
    check('find_part: the pack number is searched, and found', res.result === 'found' && res.parts[0].partNo === '84702M69R005PK', { res, asked });
  }

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
