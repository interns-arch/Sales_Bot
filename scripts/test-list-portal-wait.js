#!/usr/bin/env node
'use strict';
// A LONG LIST WHEN THE PORTAL DOES NOT ANSWER (founder, 11 Nov; live, Shubham Singh Rajput and Ronak: "Complete list —
// 30 lines received, 0 in the cart", with an Excel of no parts). No list and no file until it answers; said once;
// tried again by itself; then the real list, as text. Made-up numbers; no database, WhatsApp, portal or model.
//
//   npm run test:list-portal-wait
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-list-portal-wait-' + process.pid);
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
Object.assign(process.env, { DATA_DIR: SCRATCH, SHARED_DIR: SCRATCH, DEALER_PORTAL_BASE_URL: '', DEALER_PORTAL_USERNAME: '', DEALER_PORTAL_PASSWORD: '', GEMINI_API_KEY: '', DATABASE_URL: '', WA_CLOUD_TOKEN: '', WA_PHONE_NUMBER_ID: '' });
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const store = require('../src/store');
const config = require('../src/config');
const orders = require('../src/core/orders');
const availability = require('../src/core/availability');
const patience = require('../src/core/patience');
const portal = require('../src/integrations/dealerPortal');
const listJob = require('../src/core/listJob');
const agentTools = require('../src/agent/tools/orders');

let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) pass++;
  else fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}

const CHAT = '919000096001@cloud';
const PHONE = '919000096001';
const WHO = { buyerId: 301, name: 'Test Motors' };
const numbers = Array.from({ length: 12 }, (_, i) => `11193M74L${String(i).padStart(2, '0')}`);
const sent = [];
const docs = [];
const bot = { key: 'customer', transport: { sendToChat: async (c, t) => (sent.push(t), 'w'), sendDocument: async (c, b, name) => (docs.push(name), 'd') }, recordOutgoing() {} };

let answering = false;
const batches = [];
const priced = (l) => ({ item: l.item || l.partNo, partNo: l.partNo || l.item, partName: 'Test Part | Swift', qty: l.qty, mrp: 100, rate: 90, discountPercent: 10, pricedForCustomer: true, available: 5, source: 'portal' });
const unknown = (l) => ({ item: l.item || l.partNo, partNo: l.partNo || l.item, qty: l.qty, source: 'unknown' });
portal.commercialAnalyze = async (lines) => {
  batches.push(lines.length);
  return lines.map(answering ? priced : unknown);
};
portal.analyze = async (lines) => lines.map(answering ? priced : unknown);
portal.searchByName = async () => ({ top: [] });

const start = () =>
  listJob.start(bot, { chatId: CHAT, phone: PHONE, customer: WHO, list: numbers.map((text) => ({ text, qty: 1 })), received: numbers.length });
const settle = () => new Promise((ok) => setTimeout(ok, 400));
const dueNow = () => {
  const j = listJob._jobs.get(CHAT);
  j.portalNextAt = 0;
  listJob._jobs.set(CHAT, j);
};

(async () => {
  console.log('\n[1] Smaller batches, longer wait, for a list only');
  {
    const seen = [];
    const real = portal.commercialAnalyze;
    portal.commercialAnalyze = async (lines) => (seen.push(lines.length), lines.map(priced));
    const lines = numbers.map((item) => ({ item, qty: 1 }));
    await availability.resolve(lines, WHO);
    check('normal: one call of up to 15', seen.length === 1 && seen[0] === 12, seen);
    seen.length = 0;
    await patience.run(() => availability.resolve(lines, WHO));
    check('in a list: calls of 5', seen.join() === '5,5,2', seen);
    portal.commercialAnalyze = real;
    check('in a list: a 60-second wait; outside it the normal one', patience.timeoutMs() === 0 && patience.run(() => patience.timeoutMs()) === 60000 && config.dealerPortal.timeoutMs === 20000);
  }

  console.log('\n[2] The portal does not answer');
  {
    check('the list starts', start().started === true);
    await settle();
    const job = listJob._jobs.get(CHAT);
    check('no "Complete list"', !sent.some((x) => /Complete list/.test(x)), sent);
    check('no file', docs.length === 0, docs);
    check('said once', sent.length === 1 && /check ho rahi hain/.test(sent[0]), sent);
    check('a customer does not hear of the portal', !/portal/i.test(sent[0]), sent[0]);
    check('the job waits, with a next try', job && job.portalWait === true && job.portalNextAt > Date.now(), job);
    check('nothing is tried before its time', listJob._portalTick(bot) === 0);
    check('the agent is told the list is on its way, no half-empty cart', listJob.checking(CHAT) === true);
    const order = orders.findDraft(CHAT);
    const shown = JSON.parse(await agentTools.showCart.invoke({}, { configurable: { chatId: CHAT, phone: PHONE, customer: WHO, bot } }));
    check('show_cart while waiting: the wait, not 12 empty lines', shown.portalNotAnswering === 12 && !/MRP —/.test(shown.show || ''), shown.show);
    check('...and no separate cart retry is queued', !(store.load().portalQueue || []).some((x) => x.key === 'cartRecheck:' + order.id));
  }

  console.log('\n[3] Still not answering');
  {
    sent.length = 0;
    dueNow();
    check('the next try runs', listJob._portalTick(bot) === 1);
    await settle();
    const job = listJob._jobs.get(CHAT);
    check('no second message', sent.length === 0, sent);
    check('the wait grows', job.portalTries === 2 && job.portalNextAt - Date.now() > 90 * 1000, job);
    job.portalTries = 40;
    listJob._jobs.set(CHAT, job);
    dueNow();
    listJob._portalTick(bot);
    await settle();
    const later = listJob._jobs.get(CHAT);
    check('no give-up: after 41 tries it still waits, every 30 minutes', later && later.portalWait && later.portalTries === 41 && later.portalNextAt - Date.now() > 29 * 60 * 1000, later);
  }

  console.log('\n[4] The portal answers');
  {
    sent.length = 0;
    answering = true;
    batches.length = 0;
    dueNow();
    listJob._portalTick(bot);
    await settle();
    const list = sent.join('\n');
    // 30 Nov (founder): the list goes as two cards — Order punch (in stock now) and Advance order (the rest).
    check('the real list goes', /Order punch/.test(list) && /Order total/.test(list), list.slice(0, 300));
    check('every part with MRP, discount and final rate — no name (founder, 30 Nov)', numbers.every((n) => list.includes(n)) && !/Test Part/.test(list) && /MRP ₹100\.00/.test(list) && /Final rate ₹90\.00\/pc/.test(list), list.slice(0, 500));
    check('a blank line between parts', /\n\n2\. \*/.test(list), list.slice(0, 500));
    check('the retry asks in small batches too', batches.length >= 3 && batches.every((n) => n <= 5), batches);
    check('no file', docs.length === 0, docs);
    check('the job is closed', !listJob._jobs.get(CHAT));
  }

  console.log('\n[5] The cart is cancelled while it waits');
  {
    answering = false;
    sent.length = 0;
    const old = orders.findDraft(CHAT);
    if (old) { old.status = 'cancelled'; store.save(); }
    start();
    await settle();
    const order = orders.findDraft(CHAT);
    check('it waits first', Boolean(listJob._jobs.get(CHAT).portalWait));
    order.status = 'cancelled';
    store.save();
    sent.length = 0;
    dueNow();
    listJob._portalTick(bot);
    await settle();
    check('the list is let go, nothing sent', !listJob._jobs.get(CHAT) && sent.length === 0, sent);
  }

  console.log('\n[6] Another customer in hand while it waits');
  {
    answering = false;
    sent.length = 0;
    start();
    await settle();
    const order = orders.findDraft(CHAT);
    order.status = 'parked';
    store.save();
    answering = true;
    sent.length = 0;
    dueNow();
    listJob._portalTick(bot);
    await settle();
    check('stays open, nothing reported', Boolean(listJob._jobs.get(CHAT)) && sent.length === 0, sent);
    order.status = 'draft';
    store.save();
    dueNow();
    listJob._portalTick(bot);
    await settle();
    check('back on that customer: the list comes', /Order punch/.test(sent.join('\n')) && !listJob._jobs.get(CHAT), sent);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.log('CRASH', e);
  process.exit(1);
});
