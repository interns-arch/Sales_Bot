#!/usr/bin/env node
'use strict';
// THE AUTO-GROUP QUEUE ON THE DASHBOARD (founder, 17 Dec): what waits, the next batch, a new order, the groups made.
// Offline: customerGroup.create is stubbed.   node scripts/test-auto-group-queue.js
const os = require('os');
const path = require('path');
const fs = require('fs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agqueue-'));
Object.assign(process.env, { DATA_DIR: tmp, SHARED_DIR: tmp, WA_CLOUD_TOKEN: '', DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHAPI_TOKEN: '', ODOO_URL: '', AUTO_GROUPS_PER_DAY: '3' });
let fails = 0;
const check = (name, ok, got) => {
  console.log((ok ? '  PASS ' : '  FAIL ') + name + (ok ? '' : '  ' + JSON.stringify(got === undefined ? '' : got).slice(0, 300)));
  if (!ok) fails++;
};

(async () => {
  const store = require('../src/store');
  const ag = require('../src/core/autoGroup');
  require('../src/core/customerGroup').create = async (bot, o) => ({ groupId: '1203630000' + o.accountId });
  require('../src/core/groupCustomer').groupFor = () => null;
  ag._gapMs = 0;
  const st = store.load();
  const now = Date.UTC(2026, 11, 17, 6, 0); // 11:30 am IST
  st.autoGroups = { seen: {}, made: {}, greeted: {}, queue: [1, 2, 3, 4, 5].map((i) => ({ accountId: 100 + i, name: 'C' + i, phone: '981111111' + i, from: 'Sales Invoice', at: now - i * 1000 })) };
  store.save();

  let v = ag.queueView(now);
  check('5 waiting, 3 a day, the first 3 are the next batch', v.queue.length === 5 && v.perDay === 3 && v.queue.filter((x) => x.nextBatch).map((x) => x.accountId).join() === '101,102,103', v);
  check('made today 0, left 3, inside working hours', v.madeToday === 0 && v.leftToday === 3 && v.working && v.batchToday, v);

  let r = ag.reorder([105, 103]);
  check('drag to top: 105, 103 first, the rest keep their order', r.ok && r.queue.map((x) => x.accountId).join() === '105,103,101,102,104', r);
  r = ag.reorder([999, 'x', 102, 102]);
  check('unknown ids and repeats ignored; 102 first', r.queue.map((x) => x.accountId).join() === '102,105,103,101,104', r);
  check('not a list → error', !!ag.reorder('105').error);
  check('the order is kept on disk', store.load().autoGroups.queue[0].accountId === 102);

  const made = await ag.runQueue({}, { now });
  check('the queue makes the top 3 in the new order', made.join() === '102,105,103', made);
  v = ag.queueView(now);
  check('made today 3, left 0; the rest wait for the next morning', v.madeToday === 3 && v.leftToday === 0 && !v.batchToday && v.queue.map((x) => x.accountId).join() === '101,104', v);
  check('next batch is tomorrow\'s full count', v.queue.every((x) => x.nextBatch), v.queue);
  check('the made list: newest first, with the group', v.made.length === 3 && v.made[0].accountId === 103 && v.made[0].groupId === '1203630000103', v.made);

  console.log('\n[WhatsApp limit]');
  const cg = require('../src/core/customerGroup');
  const st2 = store.load();
  const T = Date.now();
  st2.customerGroups = {
    9041: { failed: 'group not made (HTTP 429): {"error":{"code":429,"message":"too many requests"}}', failedAt: T - 5000, tries: 9, retry: { firm: 'D.C INTERNATIONAL', branchId: null, answers: { phone: '9818359830' } } },
    8438: { failed: 'group not made (HTTP 429): too many requests', failedAt: T - 1000, tries: 2, retry: { firm: 'Perfect Motors', branchId: null, answers: { phone: '9811100001' } } },
    7000: { failed: 'Channel not found', failedAt: T - 1000, tries: 1, retry: { firm: 'Other Failure', answers: { phone: '9811100002' } } },
  };
  st2.autoGroups.queue = [];
  store.save();
  v = ag.queueView(now);
  check('both stopped by the limit join the queue (given-up one too), oldest first; another failure does not', v.queue.map((x) => x.accountId).join() === '9041,8438', v.queue);
  check('...marked stuck with their tries', v.queue[0].stuck && v.queue[0].tries === 9 && v.queue[1].tries === 2, v.queue);
  ag.queueView(now);
  check('only once', ag.queueView(now).queue.length === 2);
  let calls = 0;
  cg.create = async () => (calls++, { failed: 'group not made (HTTP 429): too many requests' });
  const stCg = store.load();
  stCg.customerGroupsPausedUntil = Date.now() + 3600e3;
  store.save();
  v = ag.queueView(now);
  check('paused: shown with the end time, next batch is a full day', v.pausedUntil > Date.now() && !v.batchToday && v.queue.every((x) => x.nextBatch), v);
  const st3 = store.load();
  st3.autoGroups.made = {};
  store.save();
  let out = await ag.runQueue({}, { now });
  check('paused: the queue tries nothing', calls === 0 && out.length === 0, { calls, out });
  check('paused: the old retries try nothing either', (await cg.retryFailed({})) === 0 && calls === 0);
  check('try now lifts the pause', (ag._bot = {}, ag.tryNow('test').ok) && !cg.pausedUntil());
  await new Promise((r) => setTimeout(r, 200));
  check('...one try; WhatsApp says no again → it stays first, nothing more tried', calls === 1 && ag.queueView(now).queue[0].accountId === 9041 && ag.queueView(now).queue.length === 2, { calls, q: ag.queueView(now).queue.map((x) => x.accountId) });
  // The real create() sets the pause on a 429: checked by its own words.
  check('a 429 answer counts as the limit; others do not', cg.limited('group not made (HTTP 429): x') && cg.limited('too many requests') && !cg.limited('Channel not found'));
  // After the pause: made in order, the pause cleared.
  const st4 = store.load();
  delete st4.customerGroupsPausedUntil;
  store.save();
  cg.create = async (b, o) => ({ groupId: '1203639' + o.accountId });
  out = await ag.runQueue({}, { now });
  check('after the pause: both made, in queue order', out.join() === '9041,8438', out);

  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
