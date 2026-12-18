'use strict';
// A firm name another customer already has (founder, 20 Nov: "if same firm name come then add _single digit number
// like in this case_2"; live: WA-MWOV6P57 RAJ MOTORS — the portal said "Name already exists" and Prateek Sir was told
// the customer was already on the portal). Mock portal; nothing real is sent.
const path = require('path');
const fs = require('fs');
const os = require('os');
const config = require('../src/config');
config.creation.accountApprovers = {};
config.creation.accountDecisionNotify = {};
config.creation.discountSetupNotify = {};
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-firm-name-'));
config.sharedDir = path.join(config.dataDir, 'shared');
for (const k of ['baseUrl', 'token', 'username', 'password']) config.dealerPortal[k] = '';
const portal = require('../src/integrations/dealerPortal');
const cc = require('../src/core/customerCreate');
const CustomerBot = require('../src/bots/customerBot');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };
(async () => {
  const customer = new CustomerBot();
  // Nothing real is sent: every message stops here.
  customer.transport = new Proxy({}, { get: (_, k) => (k === 'then' ? undefined : async () => 'test-id') });
  const taken = new Set(['RAJ MOTORS', 'RAJ MOTORS_2']);
  const tried = [];
  const real = portal.createCustomer.bind(portal);
  portal.createCustomer = async (f, o) => {
    tried.push(f.name);
    if (taken.has(f.name)) throw new Error('Dealer Portal POST /users/customer/create -> HTTP 400 {"detail":"Name already exists"}');
    return real(f, o);
  };
  const AG = '919000000881', CUST = '919000000882', APPR = '919999492550';
  cc.park({ chatId: 'sim-' + AG, byName: 'Bhupendra', answers: { requestId: 'WA-NAME1', phone: CUST, name: 'RAJ MOTORS', contactPerson: 'Sahil Raj', businessType: 'retailer', createdByName: 'Bhupendra', createdByPhone: AG, creditLimit: 100000, collectionDays: 30 } });
  let said = '';
  await customer.decideNewCustomer({ from: APPR, chatId: 'sim-' + APPR }, { yes: true, requestId: 'WA-NAME1' }, async (x) => { said += x; return true; }, (en, hi) => hi || en);
  check('tried RAJ MOTORS, then _2, then made as RAJ MOTORS_3', tried.join(' | ') === 'RAJ MOTORS | RAJ MOTORS_2 | RAJ MOTORS_3', tried);
  check('the approver is told it is open, under the new name and why', /khul gaya/.test(said) && /RAJ MOTORS_3/.test(said) && /pehle se kisi aur customer/.test(said), said);
  check('...and never told the customer already exists', !/portal pe pehle se hai/.test(said), said);
  fs.rmSync(config.dataDir, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
