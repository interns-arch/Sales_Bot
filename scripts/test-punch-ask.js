#!/usr/bin/env node
'use strict';
// THE PORTAL BROKE ON A PUNCH: ASKED AGAIN ONCE IT WORKS (founder, 6 Nov; live, Krishna Kumar, ORD-1694: HTTP 500 on
// his "haan", and nobody came back to it). Made-up orders; nothing is sent. No database, WhatsApp, portal or model.
//
//   npm run test:punch-ask
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-punch-ask-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_URL', 'WHAPI_TOKEN', 'SENSIBOT_API_KEY']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const store = require('../src/store');
const pq = require('../src/core/portalQueue');
const pa = require('../src/core/punchAsk');
require('../src/core/escalation').windowOpen = () => true;
require('../src/core/escalation').ensureWindow = async () => true;
const Bot = require('../src/bots/customerBot');
const proto = (Bot.CustomerBot || Bot).prototype;

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}

const CHAT = '919000098001@cloud';
const order = (x = {}) => ({ id: 'ORD-9001', chatId: CHAT, status: 'draft', portalCustomer: { name: 'Test Motors', buyerId: 9001 }, lines: [{ partNo: 'X1', qty: 6, available: 6, rate: 1143 }], ...x });
const bot = () => {
  const b = { sent: [], files: [], transport: { sendToChat: async (c, x) => (b.sent.push([c, x]), 'id'), sendText: async (c, x) => (b.sent.push([c, x]), 'id'), sendDocument: async (c, buf, name) => (b.files.push([c, name]), 'id') } };
  return b;
};
const setOrders = (...os) => {
  store.orders().length = 0;
  store.orders().push(...os);
};
const portal = (made = null, so = { name: '238001', buffer: Buffer.from('%PDF') }) => ({ punchedAlready: async () => made, soPdf: async () => so });

async function main() {
  console.log('[1] Broke, or said no?');
  check('HTTP 500 "Internal Server Error": the portal broke', pa.portalBroke({ status: 500 }));
  check('HTTP 400 / 409 / 422: the portal said no, as before', !pa.portalBroke({ status: 400 }) && !pa.portalBroke({ status: 409 }) && !pa.portalBroke({ status: 422 }));

  console.log('\n[2] Kept, and asked once it works');
  setOrders(order());
  check('noted as a job for when the portal answers', pa.note(order(), CHAT) && pq.list().some((x) => x.kind === 'punchAsk' && x.key === 'ask:ORD-9001'));
  check('...once only', pa.note(order(), CHAT) === false);
  let b = bot();
  const item = pq.list().find((x) => x.key === 'ask:ORD-9001');
  await pa.run(b, item, { portal: portal(null) });
  const q = (b.sent[0] || [])[1] || '';
  check('the portal answers: they are asked, in the chat that agreed', b.sent.length === 1 && b.sent[0][0] === CHAT, b.sent);
  check('...names the customer, the order and its value', /\*Test Motors\* ka order ORD-9001 \(1 part, Rs 6,858\)/.test(q) && /Punch kar dun\? \(haan \/ nahi\)/.test(q), q);
  check('...no error, no code', !/error|HTTP|500|Internal/i.test(q), q);
  check('...and the answer is waited for', pa.waiting(CHAT) && pa.waiting(CHAT).orderId === 'ORD-9001');
  check('...for 30 minutes', !pa.waiting(CHAT, Date.now() + 31 * 60 * 1000));

  console.log('\n[3] Nothing is punched twice, or by itself');
  pa.done(CHAT);
  b = bot();
  await pa.run(b, item, { portal: portal('3600') });
  check('the portal made it after all: told its number, not asked', b.sent.length === 1 && /pehle hi ban gaya tha — Order 3600/.test(b.sent[0][1]) && !pa.waiting(CHAT), b.sent);
  check('...and its SO PDF, to them only', b.files.length === 1 && b.files[0][0] === CHAT && b.files[0][1] === 'SO 238001 - Order 3600 - Test Motors.pdf', b.files);
  check('...marked, so a later start does not tell them again', store.orders()[0].punchAskedAt > 0 && store.orders()[0].madeAs === '3600');
  b = bot();
  setOrders(order());
  await pa.run(b, item, { portal: portal('3600', null) });
  check('no SO printed yet: the words alone', b.sent.length === 1 && b.files.length === 0, { sent: b.sent.length, files: b.files });
  b = bot();
  setOrders(order({ status: 'confirmed' }));
  await pa.run(b, item, { portal: portal(null) });
  check('placed since: nothing said', b.sent.length === 0 && !pa.waiting(CHAT), b.sent);
  setOrders(order({ status: 'cancelled' }));
  await pa.run(b, item, { portal: portal(null) });
  check('cancelled since: nothing said', b.sent.length === 0);
  setOrders(order());
  let threw = null;
  try {
    await pa.run(bot(), item, { portal: { punchedAlready: async () => { const e = new Error('down'); e.portalDown = true; throw e; } } });
  } catch (e) {
    threw = e;
  }
  check('the portal down again while checking: it stays in the queue', threw && threw.portalDown === true);

  console.log('\n[3b] On start');
  pq.list().length = 0;
  setOrders(order({ id: 'ORD-1694' }), order({ id: 'ORD-9002', portalBrokeAt: Date.now() - 60000 }), order({ id: 'ORD-9003', portalBrokeAt: Date.now(), punchAskedAt: Date.now() }), order({ id: 'ORD-9004' }));
  pa.register(pq);
  const keys = pq.list().map((x) => x.key).sort();
  check('ORD-1694 (from before this) and a broken one not yet asked: queued', JSON.stringify(keys) === JSON.stringify(['ask:ORD-1694', 'ask:ORD-9002']), keys);
  check('...ORD-1694 from when it broke, 12:09', pq.list().find((x) => x.key === 'ask:ORD-1694').data.failedAt === Date.parse('2026-11-06T06:39:20Z'));
  b = bot();
  await pa.run(b, pq.list().find((x) => x.key === 'ask:ORD-1694'), { portal: portal(null) });
  check('...asked once, and not again on the next start', b.sent.length === 1 && store.orders().find((o) => o.id === 'ORD-1694').punchAskedAt > 0, b.sent);
  pq.list().length = 0;
  pa.register(pq);
  check('...the next start leaves it', !pq.list().some((x) => x.key === 'ask:ORD-1694'), pq.list().map((x) => x.key));
  pq.list().length = 0;
  pa.done(CHAT);

  console.log('\n[3c] Reading "haan" and "nahi"');
  check('"haan", "Haan ji", "ha", "ok", "yes", "kar do": yes', ['haan', 'Haan ji', 'ha', 'ok', 'yes', 'kar do', 'haanji'].every((x) => pa.answerOf(x) === 'yes'));
  check('"nahi", "nhi", "Nahin", "no", "abhi nahi", "cancel": no', ['nahi', 'nhi', 'Nahin', 'no', 'abhi nahi', 'cancel'].every((x) => pa.answerOf(x) === 'no'));
  check('anything else: not this answer', [' CT004 6 pcs', 'baljeet motors', 'hi'].every((x) => pa.answerOf(x) === null), ['hi'].map(pa.answerOf));

  console.log('\n[4] Their answer');
  const fake = () => {
    const f = Object.create(proto);
    f.key = 'test';
    f.released = [];
    f.releaseHeldOrder = async (o, by) => (f.released.push([o.id, by]), { en: 'Your order is placed — order no. 3601.', hi: 'Aapka order place ho gaya — order no. 3601.' });
    return f;
  };
  const replies = [];
  const reply = async (x) => (replies.push(x), true);
  const t = (en, hi) => hi;
  setOrders(order());
  require('../src/core/punchAsk')._pending.set(CHAT, { orderId: 'ORD-9001', at: Date.now() });
  let f = fake();
  await f.punchAsked({ chatId: CHAT, from: '919000098001' }, 'ORD-9001', reply, t);
  check('"haan": that order is punched, and they hear its number', f.released.length === 1 && f.released[0][0] === 'ORD-9001' && /ORD-9001: Aapka order place ho gaya — order no\. 3601/.test(replies[0]), { released: f.released, replies });
  check('...and the question is closed', !pa.waiting(CHAT));
  f = fake();
  replies.length = 0;
  setOrders(order({ status: 'confirmed' }));
  await f.punchAsked({ chatId: CHAT, from: '919000098001' }, 'ORD-9001', reply, t);
  check('already placed by then: not punched again', f.released.length === 0 && /ab punch ke liye ruka nahi hai/.test(replies[0]), replies);

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
