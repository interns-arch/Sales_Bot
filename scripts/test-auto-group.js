#!/usr/bin/env node
'use strict';
// EVERY DEALER CUSTOMER IN A GROUP (core/autoGroup, founder 15 Dec). Offline: Whapi, the portal and group-making are
// stand-ins; nothing reaches WhatsApp.   node scripts/test-auto-group.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-autogrp-'));
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
Object.assign(process.env, { DATA_DIR: scratch, SHARED_DIR: scratch, WHAPI_TOKEN: '', DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WA_CLOUD_TOKEN: '', AUTO_GROUPS: '', AUTO_GROUPS_PER_DAY: '' });

let fails = 0;
const check = (n, ok, d) => { console.log((ok ? '  PASS ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(d).slice(0, 300))); if (!ok) fails++; };

const store = require('../src/store');
const gc = require('../src/core/groupCustomer');
gc.isStaffNumber = (p) => String(p).slice(-10) === '9810238966';
const accounts = {
  101: { name: 'Bengal Assembly Motors', phone: '9811000101', agent: true },
  102: { name: 'Rohit Kumar Instagram', phone: '9811000102', agent: false },
  103: { name: 'Noida Bumper Repair', phone: '9811000103', agent: true },
  104: { name: 'Team Phone Motors', phone: '9811000104', agent: true },
  105: { name: 'Linked Motors', phone: '9811000105', agent: true },
  106: { name: 'Online Buyer', phone: '9000000001', agent: true },
};
for (let i = 200; i < 220; i++) accounts[i] = { name: 'Dealer ' + i, phone: '98220' + String(i).padStart(5, '0'), agent: true };
const byPhone = (p) => Object.entries(accounts).find(([, a]) => a.phone === String(p).slice(-10));
require('../src/core/customers').resolve = async (p) => { const h = byPhone(p); return h ? { found: true, buyerId: Number(h[0]), name: h[1].name } : { found: false }; };
const portal = require('../src/integrations/dealerPortal');
let portalCalls = 0;
portal.account = async (id) => (portalCalls++, accounts[id] ? { id, name: accounts[id].name, phone: accounts[id].phone } : null);
let agentCalls = 0;
require('../src/core/customerAgent').agentFor = async (id) => (agentCalls++, accounts[id] && accounts[id].agent ? { name: 'Jagdish', phone: '918700390286' } : null);
const made = [];
require('../src/core/customerGroup').create = async (bot, { accountId, firm }) => { made.push(accountId); const groupId = '7770' + accountId; gc.set(`wag-${groupId}@whapi`, { found: true, buyerId: accountId, name: firm }, 'account opened'); return { groupId }; };
const greetings = [];
require('../src/integrations/whapi').postToGroup = async (text, { group }) => (greetings.push({ group, text }), 'msg-' + greetings.length);
require('../src/core/chatLog').groupMessage = () => {};

const ag = require('../src/core/autoGroup');
ag._gapMs = 0;
const g = (id, name, members) => ({ id, name, size: members.length, members });
ag._setGroups(new Map([
  ['9811000103', [g('5550103', 'CARTRENDS🤝NOIDA BUMPER REPAIR', ['9811000103', '9810238966'])]],
  ['9811000104', [g('1', 'A', []), g('2', 'B', []), g('3', 'C', [])]],
]));
gc.set('wag-5550105@whapi', { found: true, buyerId: 105, name: 'Linked Motors' }, 'test');

const at = (day, hh, mm = 0) => Date.UTC(2026, 11, day, hh, mm) - 5.5 * 3600 * 1000; // IST day/hour -> ms

(async () => {
  let r = await ag.consider({ accountId: 106 }, 'Sales Invoice', { now: at(15, 12) });
  check('a dummy phone (9000000001): stop, no agent asked, nothing made', r === 'dummy' && agentCalls === 0 && !made.length, r);
  r = await ag.consider({ accountId: 102 }, 'Sales Invoice', { now: at(15, 12) });
  check('no sales agent on the portal (online buyer): no group', r === 'no agent' && !made.length, r);
  r = await ag.consider({ accountId: 105 }, 'Sales Invoice', { now: at(15, 12) });
  check('a group already linked: stop, nothing sent', r === 'linked' && !greetings.length && !made.length, r);

  r = await ag.consider({ accountId: 103 }, 'Sales Invoice', { now: at(15, 12) });
  check('their own group exists but not linked: linked to it', r === 'linked now' && gc.get('wag-5550103@whapi') && gc.get('wag-5550103@whapi').buyerId === 103, r);
  check('...with the greeting posted once, in that group', greetings.length === 1 && greetings[0].group === '5550103' && /Jai Jinendra/.test(greetings[0].text), greetings);
  check('...and no new group made', !made.length, made);
  store.load().autoGroups.seen[103].at = 0; // as if a week went by
  gc.set('wag-5550103@whapi', { found: true, buyerId: 999, name: 'x' }, 'test'); // pretend unlinked again
  delete store.load().groupCustomers['wag-5550103@whapi'];
  await ag.consider({ accountId: 103 }, 'Sales Invoice', { now: at(22, 12) });
  check('...linked again later: the greeting is NOT posted a second time', greetings.length === 1, greetings);

  r = await ag.consider({ accountId: 104 }, 'Sales Invoice', { now: at(15, 12) });
  check('their number is in 3+ groups (a team phone): not linked, no group made', r === 'unsure' && !made.length, r);

  r = await ag.consider({ accountId: 101 }, 'Sales Invoice', { now: at(15, 12) });
  check('no group anywhere, a dealer: group made at once (12:00)', r === 'made' && made[0] === 101, { r, made });
  const calls = agentCalls;
  r = await ag.consider({ accountId: 101 }, 'Sales Invoice', { now: at(15, 12, 5) });
  check('the same customer again (next bill): stop at once, no portal or agent call', r === 'recent' && agentCalls === calls && made.length === 1, r);

  for (let i = 200; i < 220; i++) await ag.consider({ accountId: i }, 'Sales Invoice', { now: at(15, 13) });
  check('15 a day: 14 more made today (15 in all), the other 6 wait', made.length === 15 && store.load().autoGroups.queue.length === 6, { made: made.length, q: store.load().autoGroups.queue.length });
  await ag.runQueue(null, { now: at(16, 8, 30) });
  check('next morning 8:30: still waiting', made.length === 15, made.length);
  await ag.runQueue(null, { now: at(16, 9, 5) });
  check('next morning 9:05: the 6 are made', made.length === 21 && !store.load().autoGroups.queue.length, made.length);

  accounts[300] = { name: 'Night Dealer', phone: '9811000300', agent: true };
  r = await ag.consider({ accountId: 300 }, 'Sales Invoice', { now: at(16, 22) });
  check('a new one at 22:00: queued, not made at night', r === 'queued' && made.length === 21, r);
  await ag.runQueue(null, { now: at(17, 9, 0) });
  check('...made at 9 am', made.length === 22 && made[21] === 300, made.slice(-1));

  accounts[301] = { name: 'Field Dealer', phone: '9811000301', agent: true };
  const out = await ag.fromText('Visited Field Dealer today, mob +91 98110-00301, will order Monday', 'field sales');
  check('field sales message: the phone in it is found and handled', out.length === 1 && ['made', 'queued'].includes(out[0]), out);
  check('field sales group is told apart from others', ag.isFieldSales('wag-120363431298128298@whapi') && !ag.isFieldSales('120363430505171361'));
  check('dummy phones told apart', ag.dummyPhone('9800000013') && ag.dummyPhone('9999999999') && ag.dummyPhone('9300000022') && !ag.dummyPhone('9811255220') && !ag.dummyPhone('9910561996'));

  // Only new bills / messages (founder, 15 Dec evening): one queued from the old bills is dropped, never made.
  store.load().autoGroups.queue.push({ accountId: 400, name: 'Old Bill Dealer', phone: '9811000400', from: 'Sales Invoice (earlier bills)', at: 0 });
  accounts[400] = { name: 'Old Bill Dealer', phone: '9811000400', agent: true };
  await ag.runQueue(null, { now: at(17, 10) });
  check('a customer queued from an old bill: dropped, no group made', !made.includes(400) && !store.load().autoGroups.queue.length, made.slice(-2));
  check('start() does not look at the old bills (no AUTO_GROUPS_BACKFILL=on)', /AUTO_GROUPS_BACKFILL !== 'on'\) return;/.test(require('fs').readFileSync(require('path').join(__dirname, '../src/core/autoGroup.js'), 'utf8')));

  process.env.AUTO_GROUPS = 'off';
  accounts[302] = { name: 'Off Dealer', phone: '9811000302', agent: true };
  r = await ag.consider({ accountId: 302 }, 'Sales Invoice', { now: at(17, 12) });
  check('AUTO_GROUPS=off: nothing looked at', r === 'off');

  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(scratch, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
