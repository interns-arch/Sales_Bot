#!/usr/bin/env node
'use strict';
// The sales agent's loss notice carries the request id; a portal REQ- number made later reaches them too
// (26 Nov, ORD-2091 Shiv Electrical). No real portal, Gemini or WhatsApp.
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'lossid-'));
Object.assign(process.env, { DATA_DIR: scratch, SHARED_DIR: scratch, DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHATSAPP_ACCESS_TOKEN: '', WHAPI_TOKEN: '' });

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : '')); }
};

const config = require('../src/config');
config.salesTeamNumbers = ['918741835695'];
const CustomerBot = require('../src/bots/customerBot');
const sent = [];
const fake = Object.create(CustomerBot.prototype);
fake.key = 'customer';
fake.transport = { sendToChat: async (chat, text) => { sent.push({ chat, text }); return 'id'; } };
fake.recordOutgoing = () => {};
fake.afterReply = (chat, fn) => fn();

(async () => {
  const order = { id: 'ORD-9091', chatId: '918741835695@cloud', portalCustomer: { name: 'Shiv Electrical' }, lossDetail: { lines: [] }, lines: [] };
  fake.tellAgentLoss(order);
  await new Promise((r) => setImmediate(r));
  check('agent loss notice names the order id', sent.length === 1 && /ORD-9091/.test(sent[0].text), sent);

  // Portal request first (founder, 1 Dec): the card itself carries "Request no. REQ-…".
  const first = { id: 'ORD-2177', chatId: '918741835695@cloud', portalCustomer: { name: 'Mahavir automobiles' }, lossDetail: { lines: [] }, lines: [], lossPortal: { requestNumber: 'REQ-20261201-AB12CD' } };
  fake.tellAgentLoss(first);
  await new Promise((r) => setImmediate(r));
  check('portal request first: the loss card names "Request no. REQ-…"', sent.length === 2 && /ORD-2177 · Request no\. REQ-20261201-AB12CD · Mahavir automobiles/.test(sent[1].text), sent[1]);
  sent.length = 1;
  process.env.LOSS_APPROVER_FIRST = '';
  check('portal request first by default; LOSS_APPROVER_FIRST=on brings back the WhatsApp OK first', fake.lossGoesFirst({ id: 'x' }) === false && ((process.env.LOSS_APPROVER_FIRST = 'on'), fake.lossGoesFirst({ id: 'x' }) === true));
  process.env.LOSS_APPROVER_FIRST = '';

  order.lossPortal = { requestNumber: 'REQ-20261126-F380AB' };
  fake.tellAgentLossRequest(order);
  await new Promise((r) => setImmediate(r));
  check('...the portal REQ number made later reaches the agent', sent.length === 2 && /REQ-20261126-F380AB/.test(sent[1].text) && /ORD-9091/.test(sent[1].text), sent);
  fake.tellAgentLossRequest(order);
  await new Promise((r) => setImmediate(r));
  check('...only once', sent.length === 2, sent.length);

  sent.length = 0;
  const cust = { id: 'ORD-9092', chatId: '919811339775@cloud', lossNoticeAt: 'x', lossPortal: { requestNumber: 'REQ-1' } };
  fake.tellAgentLossRequest(cust);
  await new Promise((r) => setImmediate(r));
  check('a customer chat does not get the REQ number', sent.length === 0, sent);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('ERROR', e); process.exit(1); });
