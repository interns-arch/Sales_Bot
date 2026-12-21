'use strict';
// AN ACCOUNT THE FIRST OK MADE BUT WHOSE ANSWER WAS LOST (18 Dec, live, WA-MXRI18YG DELTA INDUSTRIES), and a firm that
// already has an account with the same email. Mock portal; nothing real is sent.
const path = require('path');
const fs = require('fs');
const os = require('os');
const config = require('../src/config');
config.creation.accountApprovers = {};
config.creation.accountDecisionNotify = {};
config.creation.discountSetupNotify = {};
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-made-before-'));
config.sharedDir = path.join(config.dataDir, 'shared');
for (const k of ['baseUrl', 'token', 'username', 'password']) config.dealerPortal[k] = '';
global.fetch = async () => { throw new Error('nothing leaves this test'); };
const portal = require('../src/integrations/dealerPortal');
const cc = require('../src/core/customerCreate');
const CustomerBot = require('../src/bots/customerBot');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };
const AG = '919000000881', CUST = '919000000882', APPR = '919999492550';

(async () => {
  const bot = new CustomerBot();
  // Nothing real is sent: every message stops here.
  bot.transport = new Proxy({}, { get: (_, k) => (k === 'then' ? undefined : async () => 'test-id') });
  const agentHeard = [];
  bot.tellAccountAgent = async (req, f) => { agentHeard.push(f((en, hi) => hi || en)); };
  let creates = 0, create = null, phoneDup = false, emailLogin = null;
  const real = portal.createCustomer.bind(portal);
  portal.createCustomer = async (f, o) => { creates++; return create ? create(f) : real(f, o); };
  portal.findDuplicate = async (q) => (q.email ? { dup: Boolean(emailLogin), field: 'email', login: emailLogin } : { dup: phoneDup });
  const refused = async () => { throw new Error('Dealer Portal POST /users/customer/create -> HTTP 400 {"detail":"Username or email already exists"}'); };
  const run = async (id, tried) => {
    creates = 0; agentHeard.length = 0;
    cc.park({ chatId: 'sim-' + AG, byName: 'Himanshu', answers: { requestId: id, phone: CUST, name: 'DELTA INDUSTRIES', email: 'delta@example.com', contactPerson: 'Test', businessType: 'retailer', address: '1 Road', city: 'Delhi', state: 'Delhi', pin: '110001' } });
    if (tried) cc.markDone(id, { createTried: tried });
    let said = '';
    await bot.decideNewCustomer({ from: APPR, chatId: 'sim-' + APPR }, { yes: true, requestId: id }, async (x) => { said += x; return true; }, (en, hi) => hi || en);
    return said;
  };

  create = refused; emailLogin = 'delta_industries'; phoneDup = true;
  let said = await run('WA-MADE1', ['delta_industries']);
  check('second OK after a lost answer: finished, not created again', creates === 0 && /khul gaya/.test(said) && !cc.parked('WA-MADE1'), { said, creates });
  check('...no other email asked', !/email/i.test(said + agentHeard.join()), said);

  phoneDup = null;
  said = await run('WA-MADE2', ['delta_industries']);
  check('number check down, our own try holds the email: finished', /khul gaya/.test(said) && !cc.parked('WA-MADE2'), said);

  phoneDup = false; emailLogin = null;
  create = async () => { phoneDup = true; throw new Error('customer create: the operation was aborted due to timeout (slot deadline)'); };
  said = await run('WA-MADE3');
  check('no answer, but the account is there: finished on the first OK', creates === 1 && /khul gaya/.test(said) && !cc.parked('WA-MADE3'), said);

  phoneDup = false;
  create = async () => { throw new Error('customer create: the operation was aborted due to timeout (slot deadline)'); };
  said = await run('WA-MADE4');
  check('no answer and no account: not called open, request kept', !/khul gaya/.test(said) && Boolean(cc.parked('WA-MADE4')), said);

  create = refused; emailLogin = 'delta_industries';
  said = await run('WA-MADE5');
  check('same firm already there: told so, request closed', /pehle se Dealer Portal pe hai/.test(said) && /band kar diya/.test(said) && !cc.parked('WA-MADE5'), said);
  check('...the agent told to order on it, no email asked', agentHeard.length === 1 && /usi account pe/.test(agentHeard[0]) && !/apna email/.test(said), agentHeard);

  emailLogin = 'someone_else';
  said = await run('WA-MADE6');
  check("another firm's email: the customer's own still asked", /kisi aur acc/.test(said) && Boolean(cc.parked('WA-MADE6')), said);

  fs.rmSync(config.dataDir, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
