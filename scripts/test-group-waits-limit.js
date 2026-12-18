'use strict';
// New customers' groups and the ones agents ask for wait out WhatsApp's limit and are then made by themselves (founder,
// 18 Dec: "bot now make group like before when new customer create and when agent say to make group"; live, three
// approvals at 8:44 am each tried in the pause and pushed it a day on). Nothing real is sent.
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-gwait-' + process.pid);
fs.mkdirSync(D, { recursive: true });
process.env.DATA_DIR = D;
process.env.SHARED_DIR = D;
for (const k of ['GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
process.env.WHAPI_TOKEN = 'test';
process.env.AUTO_GROUPS = 'off';
global.fetch = async () => { throw new Error('nothing leaves this test'); };
const store = require('../src/store');
const whapi = require('../src/integrations/whapi');
require('../src/core/customerAgent').agentFor = async () => null;
const linked = new Set();
require('../src/core/groupCustomer').set = () => {};
require('../src/core/groupCustomer').groupFor = (id) => linked.has(Number(id));
require('../src/core/escalation').ensureWindow = async () => true;
let calls = 0, refuse = true, n = 0;
whapi.createGroup = async () => { calls++; if (refuse) throw new Error('group not made (HTTP 429): too many requests'); return '12036300000000' + String(1000 + ++n); };
whapi.inviteLink = async () => 'https://chat.whatsapp.com/x';
whapi.postToGroup = async () => 'p1';
whapi.sendDirect = async () => 'd1';
const told = [];
const bot = { transport: { sendText: async () => 'w', sendToChat: async (c, t) => { told.push([c, t]); return 'w'; } }, recordOutgoing: () => {} };
const cg = require('../src/core/customerGroup');
let pass = 0, fail = 0;
const check = (x, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + x); } else { fail++; console.log('  FAIL ' + x, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };
const real = Date.now;
let clock = Date.parse('2026-12-18T05:00:00Z'); // 10:30 am IST
Date.now = () => clock;
const mk = (id, firm, askedBy, extra) => cg.create(bot, { accountId: id, firm, answers: { phone: '98111000' + id, state: 'Delhi' }, branchId: 23, askedBy, ...extra });
const g = (id) => store.load().customerGroups[id];
const HOUR = 3600000;
(async () => {
  const r1 = await mk(11, 'First', 'A@cloud');
  const until = cg.pausedUntil();
  check('refused by the limit: paused a day, kept as waiting', calls === 1 && r1.waiting && until === clock + 24 * HOUR && g(11).retry.askedBy[0] === 'A@cloud', r1);
  clock += HOUR;
  const r2 = await mk(12, 'Second', 'B@cloud');
  check('a new customer in the pause: WhatsApp not asked, pause not moved', calls === 1 && r2.waiting && cg.pausedUntil() === until && g(12).retry, r2);
  await mk(12, 'Second', 'C@cloud');
  check('asked again by another: both remembered, once each', g(12).retry.askedBy.join() === 'B@cloud,C@cloud', g(12).retry);
  store.load().customerGroups[13] = { failed: 'group not made (HTTP 429): too many requests', failedAt: 1, tries: 8 };
  check('in the pause nothing is tried', (await cg.retryFailed(bot, clock)) === 0 && calls === 1);

  clock = until + 1000;
  check('pause over, still refused: one try only, paused again', (await cg.retryFailed(bot, clock)) === 0 && calls === 2 && cg.pausedUntil() === clock + 24 * HOUR, calls);
  refuse = false;
  clock = Date.parse('2026-12-20T18:00:00Z'); // 11:30 pm IST
  check('not at night', (await cg.retryFailed(bot, clock)) === 0 && calls === 2);
  clock = Date.parse('2026-12-21T04:00:00Z'); // 9:30 am IST
  const one = await cg.retryFailed(bot, clock);
  check('next morning: one made, the other waits its pass', one === 1 && Boolean(g(11).groupId) + Boolean(g(12).groupId) === 1, [g(11), g(12)]);
  clock += 5 * 60 * 1000;
  await cg.retryFailed(bot, clock);
  check('next pass: the other is made', g(11).groupId && g(12).groupId);
  check('everyone who asked is told, once', told.map((x) => x[0]).sort().join() === 'A@cloud,B@cloud,C@cloud' && told.every((x) => /First|Second/.test(x[1])), told);
  clock += 5 * 60 * 1000;
  check('one cleared from the old queue is never made', (await cg.retryFailed(bot, clock)) === 0 && calls === 4 && !g(13).groupId, calls);

  told.length = 0;
  const now = await mk(14, 'Fourth', 'A@cloud');
  check('no pause: made at once, like before; the caller says it, not twice', now.groupId && told.length === 0, told);

  store.load().customerGroups[15] = { failed: 'too many requests', failedAt: 5, tries: 1, retry: { firm: 'Hand made', answers: { phone: '9811100015' } } };
  linked.add(15);
  check('one made by hand meanwhile is left alone', (await cg.retryFailed(bot, clock)) === 0 && calls === 5, calls);
  linked.delete(15);
  for (let i = 0; i < 15; i++) store.load().customerGroups[100 + i] = { groupId: 'x' + i, at: new Date(clock).toISOString() };
  check('15 made today: the waiting ones go tomorrow', (await cg.retryFailed(bot, clock)) === 0 && calls === 5, calls);

  store.load().customerGroupsPausedUntil = clock + HOUR;
  const hand = await mk(16, 'By hand', null, { now: true });
  check('the dashboard button still tries in the pause', hand.groupId && calls === 6, hand);
  Date.now = real;
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
