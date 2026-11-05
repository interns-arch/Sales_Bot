#!/usr/bin/env node
'use strict';
// MODULE 1, THE GLOBAL CONVERSATION ENGINE. No database, no WhatsApp, no portal, no model: an
// in-memory store and made-up numbers. The cases are the ones the 12-group report found.
//
//   npm run test:conv
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-conv-test');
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

const config = require('../src/config');
const engine = require('../src/core/convo/engine');
const memRepo = require('../src/core/convo/memRepo');
const gc = require('../src/core/groupCustomer');
const customers = require('../src/core/customers');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
}

const GROUP = '120363000000000901';
const WAG = `wag-${GROUP}@whapi`;
const CUST_A = '919000090001';
const CUST_B = '919000090002';
const STAFF = '919000090003';
const HOUR = 60 * 60 * 1000;
let now = Date.parse('2026-11-04T06:00:00Z');
let seq = 0;

const inGroup = (from, body, extra = {}) => ({ from, chatId: WAG, chatName: 'Group', isGroup: true, whapiGroup: GROUP, profileName: extra.name || from, id: extra.id || 'in-' + ++seq, contextId: null, body, hasMedia: false, mediaType: 'text', ...extra });
const inChat = (from, body, extra = {}) => ({ from, chatId: from + '@cloud', chatName: 'Chat', isGroup: false, profileName: 'P', id: extra.id || 'in-' + ++seq, contextId: null, body, hasMedia: false, mediaType: 'text', ...extra });

async function main() {
  const staffWas = gc.isStaffNumber;
  gc.isStaffNumber = (p) => String(p).endsWith(STAFF.slice(-10));
  gc.get = ((was) => (id) => (String(id).includes(GROUP) ? { buyerId: 9001, name: 'Sample Motors' } : was(id)))(gc.get);

  const fresh = () => {
    engine._reset();
    const repo = memRepo.create();
    engine._useRepo(repo);
    engine._useClock(() => now);
    return repo;
  };
  const tick = (ms = 60000) => {
    now += ms;
  };

  console.log('\n[1] every message is stored with who, when, where and what it answers');
  {
    const repo = fresh();
    engine.incoming(inGroup(CUST_A, '16510M65L10 5', { id: 'A1', name: 'Ravi', contextId: 'OLD1' }));
    await engine.settled();
    const m = [...repo._messages.values()][0];
    check('group id, customer, sender, message id and time', m.group_id === GROUP && m.chat_type === 'group' && m.customer_id === 9001 && m.sender_phone === CUST_A && m.sender_name === 'Ravi' && m.msg_id === 'A1' && m.at === now, m);
    check('the message it replies to', m.quoted_id === 'OLD1');
    check('it has a conversation', Boolean(m.thread_id));
    tick();
    engine.incoming(inChat(CUST_B, 'hello ji kya rate hai'));
    await engine.settled();
    const c = [...repo._messages.values()][1];
    check('a 1:1 chat is told from a group', c.chat_type === 'individual' && c.group_id === null && c.chat_key === 'c:' + CUST_B, c);
  }

  console.log('\n[2] message types, and words on a photo are marked as a caption');
  {
    const repo = fresh();
    const kinds = [
      ['text', { mediaType: 'text' }],
      ['image', { mediaType: 'image', hasMedia: true, body: '1set' }],
      ['voice', { mediaType: 'ptt', hasMedia: true, body: '' }],
      ['document', { mediaType: 'document', hasMedia: true, body: 'Ledger' }],
      ['video', { mediaType: 'video', hasMedia: true, body: '' }],
      ['reaction', { reaction: { messageId: 'X', emoji: '👍' }, body: '' }],
    ];
    for (const [, extra] of kinds) engine.incoming(inGroup(CUST_A, 'plain', extra));
    await engine.settled();
    const rows = [...repo._messages.values()];
    check('each type read', kinds.every(([k], i) => rows[i].kind === k), rows.map((r) => r.kind));
    check('Kalra: "1set" on a photo is a caption', rows[1].is_caption === true && rows[1].text === '1set');
    check('typed words are not', rows[0].is_caption === false);
    check('a reaction points at its message', rows[5].quoted_id === 'X');
    const g = engine._rowFromGroupMessage({ group: GROUP, kind: 'file', type: 'video', text: '', sender: CUST_A, id: 'V1' });
    check('a video that only reaches the log is still a video', g.kind === 'video', g.kind);
    check("our own photo post is not a caption", engine._rowFromGroupMessage({ group: GROUP, dir: 'out', kind: 'photo', text: '[photo] Payment screenshot', id: 'O9' }).is_caption === false);
    check("...someone's photo with words, by the same path, is", engine._rowFromGroupMessage({ group: GROUP, dir: 'in', kind: 'photo', text: 'dekho', sender: CUST_A, id: 'I9' }).is_caption === true);
  }

  console.log('\n[3] one message, once');
  {
    const repo = fresh();
    const m = inGroup(CUST_A, 'Whapi hands this over twice', { id: 'DUP1' });
    engine.incoming(m);
    engine.incoming({ ...m });
    await engine.settled();
    check('the same id twice: stored once', repo._messages.size === 1 && engine.stats().duplicates === 1, engine.stats());
    engine._reset();
    engine._useRepo(repo);
    engine._useClock(() => now);
    engine.incoming({ ...m });
    await engine.settled();
    check('after a restart too: the store refuses it', repo._messages.size === 1 && [...repo._threads.values()][0].message_count === 1);
    engine.outgoing({ to: WAG, text: 'ok', wamid: 'OUT1' });
    engine.groupMessage({ group: GROUP, dir: 'out', text: 'ok', id: 'OUT1' });
    await engine.settled();
    check('a post seen by both logs: once', [...repo._messages.values()].filter((x) => x.msg_id === 'OUT1').length === 1);
  }

  console.log('\n[4] conversations in one group stay apart');
  {
    const repo = fresh();
    engine.incoming(inGroup(CUST_A, 'Honda City headlight chahiye', { id: 'H1', name: 'A' }));
    tick();
    engine.incoming(inGroup(CUST_B, 'Swift bumper chahiye', { id: 'S1', name: 'B' }));
    await engine.settled();
    const threadOf = (id) => [...repo._messages.values()].find((m) => m.msg_id === id).thread_id;
    check('two people asking at once: two conversations', threadOf('H1') !== threadOf('S1'));
    tick();
    engine.incoming(inGroup(CUST_A, 'Projector wala', { id: 'H2', name: 'A' }));
    await engine.settled();
    check('"Projector wala" goes with their own', threadOf('H2') === threadOf('H1'));
    tick();
    engine.incoming(inGroup(CUST_B, 'aur rate?', { id: 'S2', name: 'B', contextId: 'H1' }));
    await engine.settled();
    check('a reply goes with what it quotes, whoever writes it', threadOf('S2') === threadOf('H1'));
    tick();
    engine.outgoing({ to: WAG, text: 'Halogen ya projector?', wamid: 'BOT1', quotedId: 'H2' });
    await engine.settled();
    check("the bot's quoted reply joins that conversation", threadOf('BOT1') === threadOf('H1'));
    tick();
    engine.incoming(inGroup(STAFF, 'Sir available hai', { id: 'ST1', name: 'Ronak', contextId: 'S1' }));
    await engine.settled();
    check('staff quoting joins that conversation', threadOf('ST1') === threadOf('S1'));
    const history = await repo.chatMessages('g:' + GROUP, 50);
    check('history comes back in order', history.every((m, i) => !i || history[i - 1].at <= m.at) && history.length === 6, history.map((m) => m.msg_id));
  }

  console.log('\n[5] an agent moving between customers: never mixed');
  {
    const repo = fresh();
    const so = require('../src/core/salesOrder');
    const was = so.activeCustomer;
    let active = { buyerId: 1, name: 'Wheel Mart' };
    so.activeCustomer = () => active;
    engine.incoming(inChat(STAFF, 'Alloy wheel 8pc', { id: 'W1' }));
    await engine.settled();
    tick();
    active = { buyerId: 2, name: 'Autoboom' };
    engine.incoming(inChat(STAFF, 'Garnish 3pc', { id: 'B1' }));
    await engine.settled();
    so.activeCustomer = was;
    const threads = [...repo._threads.values()];
    check('one conversation per customer', threads.length === 2 && threads[0].customer_id === 1 && threads[1].customer_id === 2, threads.map((t) => t.customer_id));
  }

  console.log('\n[6] what is still unanswered');
  {
    const repo = fresh();
    engine.incoming(inChat(CUST_A, 'Dinesh ji invoice bhejo', { id: 'Q1' }));
    await engine.settled();
    let t = [...repo._threads.values()][0];
    check('a customer message waits', t.unresolved.length === 1 && t.unresolved[0].msgId === 'Q1' && t.unresolved[0].by === 'P', t.unresolved);
    tick();
    engine.outgoing({ to: CUST_A + '@cloud', text: 'Abhi bhejta hoon', wamid: null, notDelivered: '131042' });
    await engine.settled();
    t = [...repo._threads.values()][0];
    check('Meta refused the reply: still waiting, and marked in the summary', t.unresolved.length === 1 && /not delivered/.test(t.summary), t.summary);
    check('the refusal is stored', [...repo._messages.values()].some((m) => m.delivery === 'failed'));
    tick();
    engine.outgoing({ to: CUST_A + '@cloud', text: 'Order punch kar dun? (haan / nahi)', wamid: 'R1' });
    await engine.settled();
    t = [...repo._threads.values()][0];
    check('a delivered reply answers it, and our question is noted', t.unresolved.length === 0 && t.pending_bot && t.pending_bot.msgId === 'R1', t);
    tick();
    engine.incoming(inChat(CUST_A, 'haan', { id: 'Q2' }));
    await engine.settled();
    t = [...repo._threads.values()][0];
    check('their reply closes our question', t.pending_bot === null);
    tick();
    engine.incoming(inChat(CUST_A, 'pehla', { id: 'Q3' }));
    engine.incoming(inChat(CUST_A, 'doosra', { id: 'Q4' }));
    await engine.settled();
    tick();
    engine.outgoing({ to: CUST_A + '@cloud', text: 'pehla dekh liya', wamid: 'R2', quotedId: 'Q3' });
    await engine.settled();
    t = [...repo._threads.values()][0];
    check('a quoted reply answers only what it quotes', !t.unresolved.some((u) => u.msgId === 'Q3') && t.unresolved.some((u) => u.msgId === 'Q4'), t.unresolved);
  }

  console.log('\n[7] parts keep where they came from');
  {
    const repo = fresh();
    engine.incoming(inGroup(CUST_A, '16510M65L10 5 aur 13780M68P00, Swift', { id: 'P1', name: 'Ravi' }));
    await engine.settled();
    const t = [...repo._threads.values()][0];
    check('part numbers, with message and sender', t.parts.length === 2 && t.parts[0].partNo === '16510M65L10' && t.parts[0].msgId === 'P1' && t.parts[0].by === 'Ravi', t.parts);
    const refs = fresh();
    engine.incoming(inGroup(CUST_A, 'OK PAY-0DG8 NO CHQ-A1B2 ORD-1629 DSC-JHBT 16510M65L10', { id: 'P2', name: 'Ravi' }));
    await engine.settled();
    const kept = [...refs._threads.values()][0].parts.map((p) => p.partNo);
    check('our own reference numbers are not parts, and a real part beside them is', kept.join() === '16510M65L10', kept);
    check('a part number the bot wrote is not taken as asked for', !engine._rowFromOutgoing({ to: WAG, text: '16510M65L10' }).sender_phone);
  }

  console.log('\n[8] the three levels, and coming back days later');
  {
    fresh();
    engine.incoming(inGroup(CUST_A, 'Honda City headlight 33100TGOT01 chahiye', { id: 'H1', name: 'A' }));
    await engine.settled();
    tick();
    engine.incoming(inGroup(CUST_B, 'Swift bumper', { id: 'S1', name: 'B' }));
    await engine.settled();
    tick();
    engine.incoming(inChat(CUST_A, 'mera order?', { id: 'C1', customerHint: 1 }));
    await engine.settled();
    const ctx = await engine.context({ chatId: WAG });
    check('group level: members, conversations, recent', ctx.chat.type === 'group' && ctx.chat.conversations.length === 2 && Object.keys(ctx.chat.participants).length === 2 && ctx.chat.recent.length === 2, ctx.chat);
    check('customer level: across the account', ctx.customer.id === 9001 && ctx.customer.conversations.length === 2 && ctx.customer.name === 'Sample Motors', ctx.customer);
    check('conversation level: its messages only', ctx.conversation.messages.length === 1 && ctx.conversation.messages[0].msg_id === 'S1', ctx.conversation.messages);
    now += 5 * 24 * HOUR;
    const back = await engine.resume({ chatId: WAG, phone: CUST_A });
    check('five days later: their own conversation, what is unanswered', back.daysAway >= 5 && /headlight/.test(back.summary) && !/bumper/.test(back.summary) && back.unresolved.length === 1 && back.unresolved[0].msgId === 'H1', back);
    engine.incoming(inGroup(CUST_A, 'bhaiya headlight ka kya hua', { id: 'H9', name: 'A' }));
    await engine.settled();
    const after = await engine.context({ chatId: WAG });
    check('after that long it is a new conversation, and the old one is not closed', after.chat.conversations.length === 3 && after.chat.conversations.every((t) => t.status === 'open'), after.chat.conversations.length);
  }

  console.log('\n[9] a new conversation');
  {
    const repo = fresh();
    engine.incoming(inChat(CUST_A, 'bumper chahiye', { id: 'N1' }));
    await engine.settled();
    tick();
    engine.incoming(inChat(CUST_A, 'hi', { id: 'N2' }));
    await engine.settled();
    check('"hi" starts one', repo._threads.size === 2);
    tick();
    engine.outgoing({ to: CUST_A + '@cloud', text: 'Bill bheja', wamid: 'N3' });
    await engine.settled();
    check('a reply stays in it', repo._threads.size === 2);
    now += 13 * HOUR;
    engine.outgoing({ to: CUST_A + '@cloud', text: 'Payment reminder', wamid: 'N4' });
    await engine.settled();
    const last = [...repo._threads.values()].pop();
    check('a notice long after opens its own, with no customer as its owner', repo._threads.size === 3 && last.owner_phone === null);
  }

  console.log('\n[10] it cannot get in the way');
  {
    const repo = fresh();
    config.conversationEngine.mode = 'off';
    engine.incoming(inChat(CUST_A, 'x'));
    engine.outgoing({ to: CUST_A, text: 'y' });
    engine.groupMessage({ group: GROUP, text: 'z' });
    await engine.settled();
    check('off: nothing stored', repo._messages.size === 0);
    config.conversationEngine.mode = 'shadow';
    const broken = memRepo.create();
    broken.insertMessage = async () => {
      throw new Error('database gone');
    };
    engine._useRepo(broken);
    let threw = false;
    try {
      engine.incoming(inChat(CUST_A, 'y'));
      await engine.settled();
    } catch (_) {
      threw = true;
    }
    check('a store failure is counted, never thrown', !threw && engine.stats().errors === 1, engine.stats());
    engine._useRepo(repo);
    let threw2 = false;
    try {
      engine.incoming({ get from() { throw new Error('odd message'); } });
    } catch (_) {
      threw2 = true;
    }
    check('an odd message too', !threw2);
    const src = fs.readFileSync(path.join(__dirname, '../src/core/convo/engine.js'), 'utf8');
    check('it has no way to send, order or call a model', !/transport\.|\.send[A-Z(]|sendToChat|\bconfirm\(|addLines|\bai\._model|ai\./.test(src));
  }

  console.log('\n[11] the chat log hands every message over, and goes on whatever happens');
  {
    const repo = fresh();
    const chatLog = require('../src/core/chatLog');
    chatLog.incoming('customer', inChat(CUST_A, 'via the log', { id: 'L1' }));
    chatLog.outgoing('customer', CUST_A + '@cloud', 'reply', 'text', 'L2', null, {});
    chatLog.groupMessage({ group: GROUP, kind: 'voice', text: '', sender: CUST_A, senderName: 'A', id: 'L3' });
    await engine.settled();
    const ids = [...repo._messages.values()].map((m) => m.msg_id);
    check('in, out and the group log', ['L1', 'L2', 'L3'].every((x) => ids.includes(x)), ids);
    const realIncoming = engine.incoming;
    engine.incoming = () => {
      throw new Error('boom');
    };
    let threw = false;
    try {
      chatLog.incoming('customer', inChat(CUST_A, 'still logged'));
    } catch (_) {
      threw = true;
    }
    engine.incoming = realIncoming;
    check('a broken engine never stops the log', !threw);
    const whapi = require('../src/integrations/whapi');
    process.env.WHAPI_GROUP_ID = GROUP;
    process.env.WHAPI_TOKEN = 't';
    const body = { messages: [{ id: 'V9', from_me: false, type: 'video', chat_id: GROUP + '@g.us', from: CUST_A, from_name: 'A', video: { caption: 'dekho' } }] };
    const other = whapi.othersOf(body, [])[0];
    check('Whapi says what the log calls a file really is', other && other.type === 'video', other);
  }

  customers.forget(CUST_A);
  gc.isStaffNumber = staffWas;
  console.log(`\n${failures ? '❌ ' + failures + ' FAILED' : '✅ all passed'} (${passes} passed)`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
