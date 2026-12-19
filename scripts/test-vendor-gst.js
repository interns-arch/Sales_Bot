'use strict';
// A NEW CUSTOMER WHOSE GSTIN IS OUR VENDOR'S (19 Dec, live, PARNAMI ENTERPRISES, WA-MXPTO9LG: the GSTIN is our
// supplier's on the portal, vendor CT_PE; five OKs failed "already on the portal" and the request was sent to Arun Sir
// again every day). Mock portal; nothing real is sent.
process.env.PHONE_OTP = 'off';
const path = require('path');
const fs = require('fs');
const os = require('os');
const config = require('../src/config');
config.creation.accountApprovers = {};
config.creation.accountDecisionNotify = {};
config.creation.discountSetupNotify = {};
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-vendor-gst-'));
config.sharedDir = path.join(config.dataDir, 'shared');
for (const k of ['baseUrl', 'token', 'username', 'password']) config.dealerPortal[k] = '';
global.fetch = async () => { throw new Error('nothing leaves this test'); };
const portal = require('../src/integrations/dealerPortal');
const cc = require('../src/core/customerCreate');
const CustomerBot = require('../src/bots/customerBot');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };
const AG = '919000000891', CUST = '919000000892', APPR = '919999492551';
const GST = '06ABFPP8036K1ZC';

(async () => {
  portal._setMockDuplicates([{ gstNo: GST, name: 'Parnami Enterprises', vendor: true }, { gstNo: '07AAACC1206D1ZN', name: 'Some Customer' }]);
  check('a vendor GSTIN is known as one', portal.gstIsVendor(GST) === true && portal.gstIsVendor('07AAACC1206D1ZN') === false);
  const tk = await portal.gstTakenNow(GST);
  check('gstTakenNow says vendor', tk.dup === true && tk.vendor === true && tk.name === 'Parnami Enterprises', tk);
  const fd = await portal.findDuplicate({ gstNo: GST });
  check('findDuplicate says vendor', fd.dup === true && fd.vendor === true, fd);

  // ---- at the form: an agent typing it ----
  const t = (en, hi) => hi || en;
  const teamWas = config.creation.team;
  config.creation.team = { ...(teamWas || {}), [AG]: 'Seema' };
  const CH = 'sim-vendor-form';
  cc.cancel(CH);
  cc.start(CH, AG, t, { forSomeoneElse: false });
  await cc.answer(CH, {}, '9811100093', t);
  const r = await cc.answer(CH, {}, GST, t);
  check('agent form: told it is our vendor, not "take the order on it"', r && /vendor \(supplier\)/.test(r.reply) && /Parnami Enterprises/.test(r.reply) && !/usi account pe order/.test(r.reply), r && r.reply);
  config.creation.team = teamWas;

  // ---- at the approval ----
  const bot = new CustomerBot();
  bot.transport = new Proxy({}, { get: (_, k) => (k === 'then' ? undefined : async () => 'test-id') });
  const agentHeard = [];
  bot.tellAccountAgent = async (req, f) => { agentHeard.push(f((en, hi) => hi || en)); };
  let creates = 0;
  portal.createCustomer = async () => { creates++; throw new Error('Dealer Portal POST /users/customer/create -> HTTP 400 {"detail":"GST Number already exists"}'); };
  const ok = async (id) => {
    let said = '';
    await bot.decideNewCustomer({ from: APPR, chatId: 'sim-' + APPR }, { yes: true, requestId: id }, async (x) => { said += x; return true; }, t);
    return said;
  };
  cc.park({ chatId: 'sim-' + AG, byName: 'Seema', answers: { requestId: 'WA-VEND1', phone: CUST, name: 'PARNAMI ENTERPRISES', gstNo: GST, email: 'p@example.com', contactPerson: 'Test', businessType: 'retailer', address: '1 Road', city: 'Gurgaon', state: 'Haryana', pin: '122001' } });
  let said = await ok('WA-VEND1');
  check('OK: not created, told it is our vendor', creates === 0 && /hamare vendor \(supplier\)/.test(said) && /Parnami Enterprises/.test(said) && !/pehle se hai\./.test(said), { said, creates });
  check('...the request is kept for an OK once the portal team fixes it', Boolean(cc.parked('WA-VEND1')) && cc.parked('WA-VEND1').vendorBlock);
  check('...the agent told once', agentHeard.length === 1 && /Portal team us vendor ko customer/.test(agentHeard[0]), agentHeard);
  said = await ok('WA-VEND1');
  check('a second OK: same answer, the agent not told again', /hamare vendor/.test(said) && agentHeard.length === 1, { said, n: agentHeard.length });

  // The portal's own refusal after an earlier try (createTried) is read the same way.
  cc.park({ chatId: 'sim-' + AG, byName: 'Seema', answers: { requestId: 'WA-VEND2', phone: '919000000893', name: 'PARNAMI ENTERPRISES', gstNo: GST, email: 'p2@example.com', contactPerson: 'Test', businessType: 'retailer', address: '1 Road', city: 'Gurgaon', state: 'Haryana', pin: '122001' } });
  cc.markDone('WA-VEND2', { createTried: ['parnami'] });
  said = await ok('WA-VEND2');
  check('after an earlier try: still told it is our vendor', /hamare vendor/.test(said), said);

  // ---- the next day: not sent to the approver again ----
  bot.openApprovals = () => ['WA-VEND1', 'WA-VEND2'];
  bot.mayDecide = () => true;
  const sentWas = cc.parked('WA-VEND1');
  const n = await bot.resendPendingNextDay({ from: APPR, chatId: 'sim-' + APPR });
  check('a new day: the vendor request is not sent again', !n, n);
  check('...but it is still there', Boolean(sentWas) && Boolean(cc.parked('WA-VEND1')));

  // Once the vendor is a customer too, an OK creates it as usual (the GSTIN is no longer the vendor's).
  portal._setMockDuplicates([]);
  let made = 0;
  portal.createCustomer = async () => { made++; return { ok: true, username: 'parnami', id: 1 }; };
  said = await ok('WA-VEND1');
  check('after the portal team fixes it: OK goes on to create', made === 1 && !/hamare vendor/.test(said), { said, made });

  fs.rmSync(config.dataDir, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
