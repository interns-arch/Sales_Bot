#!/usr/bin/env node
'use strict';
// THE CUSTOMER NAME ON EVERY STOCK AND PRICE CHECK (live, 4 Nov 20:54 IST: the portal began to answer 422
// "customer_name is required", and no customer got a rate or an order for 14 hours). A stubbed fetch: nothing
// leaves this machine. No real portal, WhatsApp, database or model.
//
//   npm run test:portal-name
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-portal-name-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_TOKEN', 'WHAPI_URL', 'SENSIBOT_API_KEY']) process.env[k] = '';
process.env.DEALER_PORTAL_BASE_URL = 'https://portal.invalid/api/v1';
process.env.DEALER_PORTAL_USERNAME = 'test';
process.env.DEALER_PORTAL_PASSWORD = 'test';
process.env.DEALER_PORTAL_ACCOUNT_ID = '3822';
process.env.DEALER_PORTAL_MOCK = 'false';

const calls = [];
let accountReads = 0;
const json = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });
global.fetch = async (url, init) => {
  const u = String(url);
  const body = init && typeof init.body === 'string' ? (() => { try { return JSON.parse(init.body); } catch (_) { return null; } })() : null;
  if (/login|token|auth/i.test(u)) return json({ access_token: 'x', token: 'x', token_type: 'bearer' });
  if (/\/accounts\/3822/.test(u)) {
    accountReads++;
    return json({ id: 3822, name: 'Fallback Account Pvt Ltd' });
  }
  if (/PUSH_ORDER/.test(u)) {
    calls.push({ u, body });
    // The portal as it is now: no name, no answer.
    if (!body || !body.customer_name) return json({ detail: 'customer_name is required for order analysis' }, 422);
    // The plain check has no account in it: the portal resolves the login's own, and only that name matches.
    if (!/commercial-analyze/.test(u) && body.customer_name !== 'Fallback Account Pvt Ltd') return json({ detail: 'customer_name does not match the resolved customer' }, 409);
    const items = body.items || [];
    if (/commercial-analyze/.test(u)) return json(items.map((i) => ({ part_no: i.part_no, status: 'Available', mrp: 100, price: 90, requested_qty: i.quantity, shortfall: 0, allocations: [{ dealer_id: 23, qty: i.quantity, price: 90, mrp: 100 }] })));
    return json({ status: 'READY', can_push_order: true, blocking_errors: [], lines: items.map((i) => ({ part_no: i.part_no, requested_qty: i.quantity, shortfall: 0, allocations: [{ dealer_id: 23, qty: i.quantity }] })) });
  }
  return json({});
};

const portal = require('../src/integrations/dealerPortal');
const availability = require('../src/core/availability');
const live = require('../src/core/convo/live');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 400) : ''}`);
}
const line = { item: '17521M68PA0', partNo: '17521M68PA0', qty: 2 };
const last = () => calls[calls.length - 1];

async function main() {
  console.log('[1] The name goes with each check');
  await portal.commercialAnalyze([line], { accountId: 9001, name: 'Kalra Motors' });
  check("a customer's own name", last().body.customer_name === 'Kalra Motors', last());
  check('...on the priced check', /commercial-analyze/.test(last().u) && last().body.account_id === 9001);
  const plain = await portal.analyze([line], { name: 'Kalra Motors', buyerId: 9001 });
  check("the plain check: the login's own account, which the portal matches", last().body.customer_name === 'Fallback Account Pvt Ltd' && !/commercial/.test(last().u), last());
  check('...and it answers, for a chosen customer too', plain[0].source !== 'unknown' && plain[0].available === 2, plain[0]);
  await portal.commercialAnalyze([line], { accountId: 3822 });
  check("no customer: the fallback account's own name", last().body.customer_name === 'Fallback Account Pvt Ltd', last());
  const readsBefore = accountReads;
  await portal.analyze([line], null);
  check('...also with nothing known at all', last().body.customer_name === 'Fallback Account Pvt Ltd', last());
  check('...and that name is not read again', accountReads === readsBefore, [readsBefore, accountReads]);

  console.log('\n[2] What a person gets');
  const named = await availability.resolve([line], { accountId: 9001, buyerId: 9001, name: 'Kalra Motors' });
  check('a chosen customer: a real answer, not "checking"', named[0].source !== 'unknown' && named[0].available === 2, named[0]);
  // The priced check timing out, as at 13:14 on 5 Nov: the plain check still answers.
  const realCommercial = portal.commercialAnalyze;
  portal.commercialAnalyze = async () => {
    throw new Error('The operation was aborted due to timeout');
  };
  const slow = await availability.resolve([line], { accountId: 9001, buyerId: 9001, name: 'Kalra Motors' });
  portal.commercialAnalyze = realCommercial;
  check('the priced check times out: stock still comes back, not "checking"', slow[0].source !== 'unknown' && slow[0].available === 2, slow[0]);
  const noCustomer = await availability.resolve([line], null);
  check('a salesman with no customer: a real answer too', noCustomer[0].source !== 'unknown' && noCustomer[0].available === 2, noCustomer[0]);
  check("...never that account's own rate as theirs", !noCustomer[0].pricedForCustomer, noCustomer[0]);

  console.log('\n[3] Refused three times: the admins are told, in plain words');
  const told = [];
  const bot = { transport: { sendText: async (n, t) => told.push([n, t]) } };
  const config = require('../src/config');
  config.adminNumbers = ['919000096009'];
  require('../src/core/escalation').ensureWindow = async () => true;
  const t0 = Date.parse('2026-11-05T06:00:00Z');
  check('once: nothing', (await live.portalRefused({ now: t0, bot })) === false && !told.length);
  check('twice: nothing', (await live.portalRefused({ now: t0 + 1000, bot })) === false && !told.length);
  check('three times: told', (await live.portalRefused({ now: t0 + 2000, bot })) === true && told.length === 1, told);
  check('...no backend words', !/HTTP|422|JSON|customer_name|error/i.test(told[0][1]), told[0][1]);
  check('...not again for 6 hours', (await live.portalRefused({ now: t0 + 3000, bot })) === false && told.length === 1);
  await live.portalRefused({ now: t0 + 7 * 3600000, bot });
  await live.portalRefused({ now: t0 + 7 * 3600000 + 1000, bot });
  check('...then again', (await live.portalRefused({ now: t0 + 7 * 3600000 + 2000, bot })) === true && told.length === 2);
  const t1 = t0 + 20 * 3600000;
  await live.portalRefused({ now: t1, bot });
  await live.portalRefused({ now: t1 + 16 * 60000, bot });
  check('spread out: not told', (await live.portalRefused({ now: t1 + 32 * 60000, bot })) === false && told.length === 2);

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
