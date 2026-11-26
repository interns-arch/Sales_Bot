#!/usr/bin/env node
'use strict';
// A payment OK after a new bill came in: the portal's due is said as it is, nothing taken off
// (26 Nov, Deepu Motors PAY-TEFL: 1,821 due at the photo, 7,383 at the OK, group told 5,562).
// No real portal, Gemini or WhatsApp.
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'paynew-'));
Object.assign(process.env, { DATA_DIR: scratch, SHARED_DIR: scratch, DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHATSAPP_ACCESS_TOKEN: '', WHAPI_TOKEN: '' });

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : '')); }
};

const payments = require('../src/core/payments');
const CustomerBot = require('../src/bots/customerBot');
let portalDue = 7383;
payments.dueOf = async () => ({ due: portalDue });
const recs = {};
payments.find = (id) => recs[id];
payments.save = (r) => { recs[r.id] = r; };

const mkReq = (id, due) => { recs[id] = { id, chatId: '919217030422@cloud', phone: '919810533864', customer: 'Deepu Motors', buyerId: 8430, due, orderId: null, status: 'checking', received: [], cheques: [] }; return recs[id]; };
const sent = [];
const fake = Object.create(CustomerBot.prototype);
fake.key = 'customer';
fake.transport = { sendToChat: async (chat, text) => { sent.push(text); return 'id'; } };
fake.recordOutgoing = () => {};
fake.sendPaymentQr = async () => {};
const t = (en) => en;
const m = { from: '919999999999', _by: 'Accounts' };

(async () => {
  let req = mkReq('PAY-T1', 1821);
  let out = [];
  await fake.decidePayment(m, { requestId: 'PAY-T1', yes: true, amount: 1821 }, async (x) => out.push(x), t);
  check('new bill since the photo: customer told the portal due as it is', sent.some((x) => /7,383 due/.test(x)) && !sent.some((x) => /5,562/.test(x)), sent);
  check('...accounts told a new bill came, not "send OK again"', /new bill/.test(out[0] || '') && !/OK PAY-T1/.test(out[0] || ''), out);
  check('...the request is closed', req.status === 'settled', req.status);

  sent.length = 0; out = [];
  portalDue = 1821;
  req = mkReq('PAY-T2', 1821);
  await fake.decidePayment(m, { requestId: 'PAY-T2', yes: true, amount: 1000 }, async (x) => out.push(x), t);
  check('portal unchanged: still takes the payment off (821 left) and asks to record it', sent.some((x) => /821/.test(x) && /account update/.test(x)) && /OK PAY-T2/.test(out[0] || ''), { sent, out });

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('ERROR', e); process.exit(1); });
