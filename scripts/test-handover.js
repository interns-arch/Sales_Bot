#!/usr/bin/env node
'use strict';
// MODULE 6, HUMAN HANDOVER. No database, WhatsApp, portal or model: an in-memory store and made-up
// numbers. The live takeover is only read, and is a stand-in here.
//
//   npm run test:handover
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-handover-test');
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
process.env.CONVERSATION_HANDOVER = 'shadow';

const config = require('../src/config');
const engine = require('../src/core/convo/engine');
const handover = require('../src/core/convo/handover');
const memRepo = require('../src/core/convo/memRepo');
const builder = require('../src/core/convo/contextBuilder');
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
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 600) : ''}`);
}

const GROUP = '120363000000000927';
const OURS = '120363000000000929';
const WAG = `wag-${GROUP}@whapi`;
const CUST = '919000088001';
const CUST2 = '919000088002';
const AGENT = '919000088003';
const SOLO = '919000088009';
const ACCOUNT = 9207;
const MIN = 60000;
let now = Date.parse('2026-11-04T06:00:00Z');
let seq = 0;
let repo;
let takenOver = new Set();

const inGroup = (from, body, extra = {}, g = GROUP) => ({ from, chatId: `wag-${g}@whapi`, isGroup: true, whapiGroup: g, profileName: extra.name || 'Ravi', id: extra.id || 'g' + ++seq, contextId: extra.quote || null, body, hasMedia: false, type: 'text', mentionedIds: extra.mentions || [] });
const inChat = (from, body, extra = {}) => ({ from, chatId: from + '@cloud', isGroup: false, profileName: 'P', id: extra.id || 'c' + ++seq, contextId: extra.quote || null, body, hasMedia: false, type: 'text' });
const fresh = () => {
  engine._reset();
  repo = memRepo.create();
  engine._useRepo(repo);
  engine._useClock(() => now);
  takenOver = new Set();
};
const say = async (m, gap = MIN) => {
  engine.incoming(m);
  await engine.settled();
  now += gap;
};
const out = async (to, text, extra = {}, gap = MIN) => {
  engine.outgoing({ to, text, wamid: extra.wamid || 'OUT' + ++seq, ...extra });
  await engine.settled();
  now += gap;
};
const states = () => [...repo._handover.values()];
const stateOf = (who) => states().find((s) => (s.pending.concat(s.replied_to, s.staff_replies)).some((e) => e.by === who));
const events = (name) => repo._handoverEvents.filter((e) => e.event === name);
const blankRow = (o) => ({ msg_key: 'k' + ++seq, chat_key: 'c:1', chat_type: 'individual', dir: 'in', sender_kind: 'customer', at: now, text: 'x', kind: 'text', ...o });

async function main() {
  gc.isStaffNumber = (p) => String(p).slice(-10) === AGENT.slice(-10);
  gc.isAgentNumber = gc.isStaffNumber;
  gc.get = (id) => (String(id).includes(GROUP) ? { buyerId: ACCOUNT, name: 'Sample Motors', phone: CUST } : null);
  gc.isInternal = (id) => String(id).includes(OURS);
  salesOrder.activeCustomer = () => null;
  customers.known = () => null;
  dir.whoIsSync = (p) => ({ roles: String(p).slice(-10) === AGENT.slice(-10) ? ['sales team (takes orders for customers)'] : [], staff: false });
  teamNames.namesOurPerson = (t) => /prateek/i.test(String(t));
  takeover.active = (id) => takenOver.has(id);
  takeover.blocks = (id) => takenOver.has(id);

  console.log('\n[1] A person replies in a customer group');
  {
    fresh();
    await say(inGroup(CUST, 'Swift bumper ka rate?', { id: 'Q1' }));
    check('nobody on it yet: nothing recorded', states().length === 0, states());
    await say(inGroup(AGENT, 'Sir 4500 ka hai', { id: 'S1', name: 'Agent Amit' }));
    const s = states()[0];
    check('staff_engaged, by that person', s && s.state === 'staff_engaged' && s.person === 'Agent Amit', s);
    check('what they replied to is kept apart, not called answered', s.replied_to.map((e) => e.msgId).join() === 'Q1' && s.pending.length === 0, s);
    check('their reply is recorded with who and when', s.staff_replies[0].by === 'Agent Amit' && s.staff_replies[0].text === 'Sir 4500 ka hai' && s.staff_replies[0].at > 0, s.staff_replies);
    check('the change is on record', events('staff_engaged').length === 1 && events('staff_engaged')[0].detail.covered === 1, repo._handoverEvents);

    await say(inGroup(CUST, 'aur Swift bonnet?', { id: 'Q2' }));
    check('a customer going on while a person is on it: kept waiting', states()[0].pending.map((e) => e.msgId).join() === 'Q2', states()[0]);
    await out(WAG, 'Bonnet 6000 ka hai');
    check('the bot speaking then is measured', events('bot_spoke_during_handover').length === 1 && events('bot_spoke_during_handover')[0].detail.person === 'Agent Amit', repo._handoverEvents);
    check('...and it does not clear what waits', states()[0].pending.length === 1, states()[0]);
  }

  console.log('\n[2] Who it stops, and who it does not');
  {
    fresh();
    await say(inGroup(CUST, 'Swift bumper ka rate?', { id: 'A1', name: 'Ravi' }));
    await say(inGroup(AGENT, 'Sir dekhta hoon', { id: 'A2', name: 'Agent Amit' }));
    await say(inGroup(CUST2, 'Baleno mirror chahiye', { id: 'B1', name: 'Sunil' }));
    const mine = stateOf('Agent Amit');
    check('another customer in the group is another conversation', mine && !mine.pending.some((e) => e.msgId === 'B1') && !mine.replied_to.some((e) => e.msgId === 'B1'), states());

    fresh();
    await say(inGroup(AGENT, '@bot 97552M77L00 stock?', { id: 'C1', name: 'Agent Amit' }));
    check('our person asking the bot is not handling a customer', states().length === 0 || states()[0].state === 'bot', states());

    fresh();
    await say(inGroup(CUST, 'Swift bumper?', { id: 'W1' }));
    await say(inGroup(AGENT, '71711M68P00 2 pc order', { id: 'W2', name: 'Agent Amit' }));
    await out(WAG, 'Draft SO bhej diya, sahi hai?');
    check('the bot answering our person: they were working with it, nobody is handling by hand', states()[0].state === 'bot' && events('bot_answered_our_person').length === 1 && events('bot_spoke_during_handover').length === 0, repo._handoverEvents);

    fresh();
    await say(inGroup(CUST, 'Swift bumper?', { id: 'W3' }));
    await say(inGroup(AGENT, 'dekhta hoon', { id: 'W4', name: 'Agent Amit' }), 6 * MIN);
    await out(WAG, 'Bumper 4500 ka hai');
    check('...but minutes later, with no answer to them, it counts', states()[0].state === 'staff_engaged' && events('bot_spoke_during_handover').length === 1, repo._handoverEvents);

    fresh();
    await say(inChat(SOLO, 'Swift bumper?', { id: 'W5' }));
    await out(SOLO + '@cloud', 'Sir 4500', { admin: 'Shop', wamid: 'W6' });
    await out(SOLO + '@cloud', 'Aur kuch?', { wamid: 'W7' });
    check('...and the console is never "working with the bot"', states()[0].state === 'staff_engaged' && events('bot_spoke_during_handover').length === 1, repo._handoverEvents);

    fresh();
    await say(inGroup(AGENT, 'aaj office kitne baje', { id: 'C2', name: 'Agent Amit' }));
    check('our person speaking with nobody waiting starts nothing', states().length === 0, states());

    fresh();
    await say(inGroup(AGENT, 'Sir aapka order ready hai', { id: 'O1', name: 'Agent Amit' }, OURS));
    check('our own groups: nothing', states().length === 0 && repo._handoverEvents.length === 0, states());

    fresh();
    await say(inGroup(CUST, 'Swift bumper?', { id: 'Q5' }));
    await say(inGroup(CUST, 'Swift bonnet?', { id: 'Q6' }));
    await say(inGroup(AGENT, 'bumper 4500', { id: 'S5', name: 'Agent Amit', quote: 'Q5' }));
    const q = states()[0];
    check('a swipe covers that message; the other still waits', q.replied_to.map((e) => e.msgId).join() === 'Q5' && q.pending.map((e) => e.msgId).join() === 'Q6', q);
    await say(inGroup(CUST, '👍', { id: 'Q7' }));
    check('still one record per conversation', states().length === 1);
  }

  console.log('\n[3] Spoken to a named person');
  {
    fresh();
    await say(inGroup(CUST, 'Prateek sir discount dekh lo', { id: 'P1' }));
    const s = states()[0];
    check('addressed_person, waiting', s && s.state === 'addressed_person' && s.pending[0].msgId === 'P1', s);
    now += 3 * 24 * 60 * MIN;
    await say(inGroup(CUST, 'Sir?', { id: 'P2' }));
    const live = () => states().filter((x) => x.state !== 'bot');
    check('three days later, in a new conversation, it has not run out', live().length === 1 && live()[0].state === 'addressed_person' && events('quiet_resume').length === 0 && live()[0].pending.map((e) => e.msgId).join() === 'P1,P2', states());
    await say(inGroup(AGENT, 'Sir dekh raha hoon', { id: 'P3', name: 'Agent Amit' }));
    check('a person replying moves it on', live().length === 1 && live()[0].state === 'staff_engaged' && live()[0].replied_to.length === 2, states());
  }

  console.log('\n[4] When it ends');
  {
    fresh();
    await say(inGroup(CUST, 'Swift bumper?', { id: 'E1' }));
    await say(inGroup(AGENT, 'dekhta hoon', { id: 'E2', name: 'Agent Amit' }));
    await say(inGroup(CUST, 'bonnet bhi', { id: 'E3' }));
    now += 31 * MIN;
    await say(inGroup(CUST, 'hello?', { id: 'E4' }));
    const q = events('quiet_resume')[0];
    check('after the quiet time, at the next message', q && q.state_to === 'bot', repo._handoverEvents);
    check('the plan: answer the latest, knowing everything, in order', q.detail.plan.action === 'answer' && q.detail.plan.answer.msgId === 'E3' && q.detail.plan.catchUp.map((e) => e.msgId).join() === 'E1,E2,E3', q.detail.plan);
    check('what a person replied to is not answered again', q.detail.plan.skip.join() === 'E1', q.detail.plan);
    check('nothing is lost when it ends: the record is in the plan', Boolean(q.detail.plan.catchUp.find((e) => e.text === 'bonnet bhi')));
    check('holds for under the quiet time', handover.decide({ scope_key: 'x', chat_key: 'c', thread_id: 1, state: 'staff_engaged', person: 'A', since: 0, last_at: now - 29 * MIN, pending: [], replied_to: [], staff_replies: [] }, { row: blankRow({ at: now }), hold: 30 * MIN }).next.state === 'staff_engaged');

    const P = (o) => ({ scope_key: 'x', chat_key: 'c', thread_id: 1, state: 'staff_engaged', person: 'A', since: 0, last_at: 0, pending: [], replied_to: [], staff_replies: [], ...o });
    const e = (id, text) => ({ msgId: id, by: 'R', at: 1, text });
    check('the last they said is only thanks: silence', handover.planOf(P({ pending: [e('a', 'thank you')] })).action === 'silence');
    check('thanks with a question is a question', handover.planOf(P({ pending: [e('a', 'thank you, delivery kab?')] })).action === 'answer');
    check('only replied to: someone must read whether it was answered or promised', handover.planOf(P({ replied_to: [e('a', 'rate?')] })).action === 'read_staff_reply');
    check('nothing at all: nothing', handover.planOf(P({})).action === 'nothing');

    fresh();
    await say(inGroup(CUST, 'Swift bumper?', { id: 'F1' }));
    await say(inGroup(AGENT, 'dekhta hoon', { id: 'F2', name: 'Agent Amit' }));
    await say(inGroup(CUST, 'jaldi', { id: 'F2B' }));
    await out(WAG, 'Bot: aur kuch?', { wamid: 'BOTQ' });
    await say(inGroup(CUST, 'haan bonnet', { id: 'F3', quote: 'BOTQ' }));
    const c = events('customer_called_bot')[0];
    check('a swipe on the bot ends it at once, with that message in the plan', c && c.detail.plan.answer.msgId === 'F3' && states()[0].state === 'bot', repo._handoverEvents);

    const was = config.conversationEngine.handoverHoldMin;
    config.conversationEngine.handoverHoldMin = 5;
    fresh();
    await say(inGroup(CUST, 'Swift bumper?', { id: 'H1' }));
    await say(inGroup(AGENT, 'dekhta hoon', { id: 'H2', name: 'Agent Amit' }));
    now += 6 * MIN;
    await say(inGroup(CUST, 'hello', { id: 'H3' }));
    check('the quiet time is a setting', events('quiet_resume').length === 1);
    config.conversationEngine.handoverHoldMin = was;
  }

  console.log('\n[5] The dashboard takeover, read and never changed');
  {
    fresh();
    await say(inChat(SOLO, 'Swift bumper?', { id: 'T0' }));
    takenOver.add(SOLO + '@cloud');
    await say(inChat(SOLO, 'kitne ka?', { id: 'T1' }));
    let s = states()[0];
    check('a 1:1 taken over, with what was already waiting', s.state === 'taken_over' && s.pending.map((e) => e.msgId).join() === 'T0,T1', s);
    now += 40 * MIN;
    await say(inChat(SOLO, 'hello', { id: 'T2' }));
    check('a takeover does not run out by the quiet time', states()[0].state === 'taken_over' && events('quiet_resume').length === 0, states()[0]);
    await out(SOLO + '@cloud', 'Sir rate 4500', { admin: 'Shop', wamid: 'ADM1' });
    s = states()[0];
    check('the admin replying covers them; it stays taken over', s.state === 'taken_over' && s.pending.length === 0 && s.replied_to.length === 3 && s.staff_replies[0].by === 'Shop', s);
    await say(inChat(SOLO, 'aur bonnet?', { id: 'T3' }));
    takenOver.delete(SOLO + '@cloud');
    await say(inChat(SOLO, 'hello?', { id: 'T4' }));
    const b = events('handed_back')[0];
    check('handed back: the plan answers only what came after the admin', b && b.detail.plan.answer.msgId === 'T3' && b.detail.plan.skip.includes('T1') && !b.detail.plan.skip.includes('T3'), b);

    fresh();
    await say(inGroup(CUST, 'Swift bumper?', { id: 'G1' }));
    takenOver.add(WAG);
    await say(inGroup(CUST2, 'Baleno mirror?', { id: 'G2', name: 'Sunil' }));
    check('a group taken over counts for its whole chat', states().every((x) => x.state === 'taken_over') && states().some((x) => x.pending.some((e) => e.msgId === 'G2')), states());
    await out(WAG, 'PAY-25ML collection group ko bhej diya', { wamid: 'COL1' });
    const col = events('bot_spoke_during_handover');
    check('collection passing a takeover (founder, 2 Nov) is marked, not counted as a fault', col.length === 1 && col[0].detail.ourReference === true, col);
    const was = JSON.stringify(takeover.list());
    await out(WAG, 'x', { admin: 'Shop', wamid: 'ADM2' });
    check('the live takeover is not touched', JSON.stringify(takeover.list()) === was);
  }

  console.log('\n[6] A reply that never arrived, and handled messages');
  {
    fresh();
    await say(inChat(SOLO, 'Swift bumper?', { id: 'N1' }));
    await out(SOLO + '@cloud', 'Sir 4500', { admin: 'Shop', notDelivered: '131042', wamid: 'NOPE' });
    check('a console reply that failed engages nobody and covers nothing', states().length === 0, states());
    await out(SOLO + '@cloud', 'Sir 4500', { admin: 'Shop', wamid: 'ADM3' });
    check('one that went does (no takeover needed): a 1:1 has its own state', states()[0].state === 'staff_engaged' && states()[0].replied_to[0].msgId === 'N1', states()[0]);
    await out(SOLO + '@cloud', 'Bumper 4500 hai', { wamid: 'B2', quotedId: 'N1' });
    check('the bot swiping on what a person replied to: answered again', events('bot_answered_handled').length === 1, repo._handoverEvents);
    await out(SOLO + '@cloud', 'failed', { notDelivered: '131042', wamid: 'B3' });
    check('the bot failing to send is not the bot speaking', events('bot_spoke_during_handover').length === 0);
  }

  console.log('\n[7] In the context, and costing nothing');
  {
    fresh();
    await say(inGroup(CUST, 'Swift bumper?', { id: 'K1' }));
    await say(inGroup(AGENT, 'dekhta hoon', { id: 'K2', name: 'Agent Amit' }));
    await say(inGroup(CUST, 'bonnet bhi', { id: 'K3' }));
    const c = await builder.build(repo, { chatKey: `g:${GROUP}` });
    const h = c.group.handling[0];
    check('the context knows who is on it, with staff replies and what waits', h.person === 'Agent Amit' && h.staffReplies[0].text === 'dekhta hoon' && h.waiting[0].text === 'bonnet bhi' && h.whenItEnds.action === 'answer', h);
    check('...and says it to a model, short', /Agent Amit is handling.*bonnet bhi/.test(builder.asPrompt(c)), builder.asPrompt(c));
    now += 40 * MIN;
    const replay = await say(inGroup(CUST, 'Swift bumper?', { id: 'K1' }));
    check('the same message again changes nothing', replay === undefined && events('quiet_resume').length === 0, repo._handoverEvents);

    const was = config.conversationEngine.handover;
    config.conversationEngine.handover = 'off';
    fresh();
    await say(inGroup(CUST, 'Swift bumper?', { id: 'Z1' }));
    await say(inGroup(AGENT, 'dekhta hoon', { id: 'Z2' }));
    check('off: no record', states().length === 0 && repo._handoverEvents.length === 0);
    const c2 = await builder.build(repo, { chatKey: `g:${GROUP}` });
    check('off: the context says nothing', c2.group.handling.length === 0);
    config.conversationEngine.handover = was;

    fresh();
    repo.handoverState = async () => {
      throw new Error('boom');
    };
    await say(inGroup(CUST, 'Swift bumper?', { id: 'Y1' }));
    const kept = await repo.chatMessages(`g:${GROUP}`, 5);
    check('a failure here costs only this record: the message and its reading are kept', kept.length === 1 && (await repo.recentInsights(`g:${GROUP}`, 5)).length === 1, kept.length);

    const src = fs.readFileSync(path.join(__dirname, '../src/core/convo/handover.js'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    check('no way to send, order, change a takeover or call a model', !/transport\.|\.send[A-Z(]|sendToChat|orders\.|takeover'\)\.(set|handBack|holdIncoming|noteOutgoing)|isAckOnly|stillOpen|ai\._model|handleMessage/.test(src));
    const mig = fs.readFileSync(path.join(__dirname, '../migrations/016_handover.sql'), 'utf8');
    check('migration only adds', !/\b(DROP|TRUNCATE|ALTER|DELETE|UPDATE)\b/i.test(mig));
    const down = fs.readFileSync(path.join(__dirname, '../migrations/016_handover.down.sql'), 'utf8').split('\n').filter((l) => /^\s*DROP/i.test(l));
    check('down script touches only its own tables', down.length === 2 && down.every((l) => l.includes('bot_handover_')), down);
  }

  console.log(`\n${failures ? '❌ ' + failures + ' FAILED' : '✅ all passed'} (${passes} passed)`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
