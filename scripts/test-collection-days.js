#!/usr/bin/env node
'use strict';
// Collection days changed after the account is open, approved by Arun Sir
// (founder, 13 Oct) — offline, portal mocked.
//   node scripts/test-collection-days.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = path.join(os.tmpdir(), 'autoflow-cld-test-' + process.pid);
fs.mkdirSync(scratch, { recursive: true });
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
process.env.DATA_DIR = scratch;
process.env.SHARED_DIR = scratch;
process.env.DEALER_PORTAL_BASE_URL = '';
process.env.GEMINI_API_KEY = '';
process.env.DATABASE_URL = '';
process.env.DISCOUNT_APPROVER_NUMBERS = '919773900582:Arun Sir';

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass++;
    console.log('  PASS ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : ''));
  }
};

const portal = require('../src/integrations/dealerPortal');
portal.account = async (id) => (Number(id) === 462 ? { id: 462, name: 'Priyanka Motors' } : null);
let days = 15;
portal.creditControl = async () => ({ credit_days: 1, collection_days: days, credit_limit: 100000 });
let portalTakes = true;
portal.setCollectionDays = async (id, n) => {
  const before = days;
  if (portalTakes) days = n;
  return { ok: portalTakes, before, now: days };
};

const { changeCollectionDays } = require('../src/agent/tools/collectionDays');
const collectionDays = require('../src/core/collectionDays');
const customerCreate = require('../src/core/customerCreate');
const CustomerBot = require('../src/bots/customerBot');

(async () => {
  const toArun = [];
  const toAgent = [];
  const bot = {
    collectionDaysToApprover: async (req) => (toArun.push(req), { approvers: 'Arun Sir', reached: 1 }),
  };
  const cfg = { configurable: { bot, chatId: '916204992523@cloud', phone: '916204992523' } };

  let r = JSON.parse(await changeCollectionDays.invoke({ accountId: 462, days: 30 }, cfg));
  check('send:false shows the customer and what was asked, not the days now — nothing filed', r.preview && r.customer === 'Priyanka Motors' && r.collectionDaysNow === undefined && r.asked === 30 && !collectionDays.open().length, r);
  check('more than 30 days is refused', JSON.parse(await changeCollectionDays.invoke({ accountId: 462, days: 45 }, cfg)).error);
  check('the same days as now: nothing to change', JSON.parse(await changeCollectionDays.invoke({ accountId: 462, days: 15 }, cfg)).already);

  r = JSON.parse(await changeCollectionDays.invoke({ accountId: 462, days: 30, send: true }, cfg));
  const id = r.requestId;
  check('send:true files CLD-… and sends it to Arun Sir', r.sent && /^CLD-[A-Z0-9]{4}$/.test(id) && toArun.length === 1 && toArun[0].newDays === 30 && toArun[0].oldDays === 15, r);
  check('the text he reads says now → asked, and how to answer', /now: \*15\*/.test(collectionDays.approvalText(toArun[0])) && /OK CLD-/.test(collectionDays.approvalText(toArun[0])));
  check('"OK CLD-…" is read as his decision', (customerCreate.readDecision('OK ' + id) || {}).requestId === id && customerCreate.readDecision('no ' + id + ' abhi nahi').yes === false);

  // His OK, through the bot's own decision handler.
  const replies = [];
  const self = {
    key: 'customer',
    discountApproverNumbers: () => ['919773900582'],
    transport: { sendToChat: async (c, text) => (toAgent.push({ c, text }), 'w') },
    recordOutgoing: () => {},
    showNextPending: async () => false,
  };
  const t = (en) => en;
  await CustomerBot.prototype.decideCollectionDays.call(self, { from: '919773900582', chatId: '919773900582@cloud' }, { yes: true, requestId: id }, async (x) => replies.push(x), t);
  check('his OK writes it to the portal', days === 30 && collectionDays.find(id).status === 'approved', { days, status: collectionDays.find(id).status });
  check('...and the agent is told it is done', toAgent.some((x) => x.c === '916204992523@cloud' && /change ho gaya|is done/.test(x.text) && !/\b15\b/.test(x.text)), toAgent);

  // Someone else cannot decide.
  days = 15;
  const id2 = JSON.parse(await changeCollectionDays.invoke({ accountId: 462, days: 20, send: true }, cfg)).requestId;
  replies.length = 0;
  await CustomerBot.prototype.decideCollectionDays.call(self, { from: '919000000000' }, { yes: true, requestId: id2 }, async (x) => replies.push(x), t);
  check('only Arun Sir can decide', days === 15 && collectionDays.find(id2).status === 'pending' && /Only/.test(replies[0] || ''), replies);

  // The portal not taking it: still open, the agent told the truth.
  portalTakes = false;
  toAgent.length = 0;
  await CustomerBot.prototype.decideCollectionDays.call(self, { from: '919773900582' }, { yes: true, requestId: id2 }, async () => {}, t);
  check('portal refused: request stays open, the agent is not told it changed', collectionDays.find(id2).status === 'pending' && !toAgent.some((x) => /now has|ab portal pe/.test(x.text)), toAgent);

  // His NO.
  toAgent.length = 0;
  await CustomerBot.prototype.decideCollectionDays.call(self, { from: '919773900582' }, { yes: false, requestId: id2, why: 'abhi nahi' }, async () => {}, t);
  check('his NO closes it and the agent hears why', collectionDays.find(id2).status === 'rejected' && toAgent.some((x) => /did not approve|approve nahi kiya/.test(x.text) && /abhi nahi/.test(x.text)), toAgent);

  console.log(`\n${pass} passed, ${fail} failed`);
  try {
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
