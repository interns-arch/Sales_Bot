'use strict';
// AFTER A SHEET, "TELL ME WHAT IS AVAILABLE" KEEPS ONLY WHAT IS IN STOCK (founder, 17 Dec; live, Prateek Sir's PO 0042).
// The smoke suite's own setup (sim transport, mock portal, no live keys); the model is a stand-in.
//   node scripts/test-only-available-sheet.js
process.env.CUSTOMER_BOT_NUMBER = '';
process.env.ENABLE_EXTRA_BOTS = 'false';
process.env.FYI_NUMBERS = ''; // copies have their own test (scripts/test-fyi.js)
process.env.CUSTOMER_TRANSPORT = 'linked'; // never the live Cloud API
process.env.GREETING_NUDGE_SEC = '3'; // 75s live; the suite cannot wait that long
process.env.CONFIRM_NUDGE_SEC = '5'; // 40s live
process.env.WA_CLOUD_TOKEN = '';
process.env.WA_PHONE_NUMBER_ID = '';
process.env.WEBHOOK_RELAY_URL = '';
process.env.DEALER_PORTAL_BASE_URL = ''; // force mock portal
process.env.DEALER_PORTAL_TOKEN = '';
process.env.DEALER_PORTAL_USERNAME = '';
process.env.DEALER_PORTAL_PASSWORD = '';
// Number-plate lookups run against data/mock-vehicles.json, never Cashfree:
// the live API is IP-whitelisted and would fail here for a reason that has
// nothing to do with the code under test.
process.env.VAHAN_API_KEY = '';
// GSTIN lookups are metered (a live key spends a credit per call) and the
// register is a third party we must not depend on to pass. Blanked here; the
// prefill path is tested below against a stub instead.
process.env.GST_API_KEY = '';
// The house account used to read portal MRP for an unregistered customer.
// Blanked with the rest of the portal settings: the rate tests below stub
// Odoo and assert the fallback, and a real value in .env would quietly send
// them down the portal path instead.
process.env.DEALER_PORTAL_ACCOUNT_ID = '';
process.env.GEMINI_API_KEY = ''; // deterministic parsers only
process.env.ODOO_URL = ''; // no live ERP either - MRP and ledgers are stubbed below
process.env.ODOO_DB = '';
process.env.ODOO_USERNAME = '';
process.env.ODOO_API_KEY = '';
process.env.GEMINI_API_KEY = ''; // voice notes are not transcribed in the suite
// No live Shopify either: the .env holds the real app's client ID and secret,
// and a test must never mint a token on the store. The tests that need
// Shopify set a fake store and a fake fetch themselves.
process.env.SHOPIFY_STORE = '';
process.env.SHOPIFY_CLIENT_ID = '';
process.env.SHOPIFY_CLIENT_SECRET = '';
process.env.SHOPIFY_ADMIN_TOKEN = '';
// The older sections test the ETA offer; the "advance order?" question is
// switched on where it is tested.
process.env.ADVANCE_ASK_FIRST = 'false';
// The photo tests have no reader: both AI keys are blanked above and the
// local character recogniser is gone (it was Windows-only and never ran in
// production). So parseOrderImage is stood in for where a photo has to be
// read — exactly as section [48] already did — with what the old reader
// actually returned for scripts/fixtures/test_order.png. The suite is about
// what the bot does with the lines, not about who read them off the picture.
process.env.ORDER_CONFIRM_ENABLED = 'true'; // mock portal — safe to punch here
process.env.PHOTO_ALBUM_WAIT_MS = '0';
// This suite tests replies in both languages; the live default — always
// Hinglish (founder, 8 Oct) — is tested in its own section.
process.env.ALWAYS_HINGLISH = 'false'; // each photo answered at once; the album has its own test

const path = require('path');
const fs = require('fs');
const os = require('os');

const config = require('../src/config');
// Most of this suite finds customers by name and GSTIN; the mobile-only
// search (the default since 26 Sep) has its own section, [74].
config.customerSearchBy = 'any';
// This suite is about the DESK: the staff agent in front of it has its own
// check with the real model (npm run test:staff). Some sections below set a
// stand-in Gemini key, and the staff agent must not try it.
config.agent.staffEnabled = false;
config.etaOffers = true; // off live for now (29 Sep); the offer flow is still tested
// Set per test below (29 Sep): who approves a new customer, who hears of a
// customer decision or a discount setup.
config.creation.accountApprovers = {};
config.creation.accountDecisionNotify = {};
config.creation.discountSetupNotify = {};
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoflow-smoke-'));
// The shared folder too (approvals.jsonl, the chat log): it followed DATA_DIR
// only through the environment, so every run wrote into the project's data/shared.
config.sharedDir = path.join(config.dataDir, 'shared');
// The local photo reader (core/ocr) is not started by these tests: it would
// fetch its language data. Its reading is tested on text it produced ([78]).
process.env.OCR_FALLBACK = 'false';
config.customerDms = ['919899555001'];
config.adminNumbers = ['919800000009'];
config.escalationNumber = '917004130460';
config.groupDefaultMembers = ['919800000777']; // a Cartrends staff member sitting in every group

const store = require('../src/store');
const portal = require('../src/integrations/dealerPortal');
const knowledge = require('../src/core/knowledge');
const inquiries = require('../src/core/inquiries');
const orders = require('../src/core/orders');
const availability = require('../src/core/availability');
const CustomerBot = require('../src/bots/customerBot');

let failures = 0;
const check = (name, ok, got) => {
  console.log((ok ? '  PASS ' : '  FAIL ') + name + (ok || got === undefined ? '' : '  ' + JSON.stringify(got).slice(0, 300)));
  if (!ok) failures++;
};

(async () => {
  const customer = new CustomerBot();
  customer.isOperator = () => true;
  require('../src/core/admin').attach({ customer });
  require('../src/core/escalation').attach({ customer });
  await customer.start();
  const ai = require('../src/core/ai');
  const sj = require('../src/core/sheetJobs');
  ai._setModel(async (sys, user) => (/onlyAvailable/.test(sys) ? { onlyAvailable: /available|avl|jo hai/i.test(JSON.parse(user).message) } : null));

  const S = '919000000811';
  const C = 'sim-' + S;
  config.salesTeamNumbers.push(S);
  const fill = () => {
    const d = orders.getOrCreateDraft(C, S);
    d.lines.length = 0;
    orders.addLines(d, [
      { item: 'AA-1', partNo: 'AA-1', qty: 4, source: 'portal', available: 10, mrp: 100 },
      { item: 'BB-2', partNo: 'BB-2', qty: 5, source: 'portal', available: 2, mrp: 200 },
      { item: 'CC-3', partNo: 'CC-3', qty: 3, source: 'unavailable', available: 0, mrp: 300 },
      { item: 'DD-4', partNo: 'DD-4', qty: 1, source: 'portal', available: 0, mrp: 400 },
    ]);
    d.portalCustomer = { buyerId: 345, name: 'Houseneed Test' };
    d.confirmAskedAt = new Date().toISOString();
    return d;
  };
  const say = async (body) => {
    customer.transport.outbox.length = 0;
    await customer.transport.injectIncoming({ id: 'wamid.oa-' + Math.random(), from: S, chatId: C, isGroup: false, body, hasMedia: false, mediaType: 'chat' });
    return customer.transport.outbox.slice();
  };

  console.log('[after the availability file]');
  let d = fill();
  sj.done(C, { file: 'PO 0042 - 01 DEC 26 - availability.xlsx', lines: d.lines });
  let out = await say('Tell me what is available');
  check('the cart keeps only the in-stock lines', d.lines.map((l) => l.partNo).join(',') === 'AA-1,BB-2', d.lines.map((l) => l.partNo));
  check('...the short one cut to the stock', d.lines[1] && d.lines[1].qty === 2, d.lines[1]);
  const doc = out.find((o) => o.document);
  check('...sent back as an Excel file of only those', doc && /PO 0042 - 01 DEC 26 - available only\.xlsx/.test(doc.filename || ''), out.map((o) => o.filename || o.text));
  check('...its caption says how many and asks before approval', doc && /2/.test(doc.text) && /approval/i.test(doc.text), doc && doc.text);
  check('...no "which part?"', !out.some((o) => /kis part|which part/i.test(o.text || '')), out.map((o) => o.text));

  console.log('\n[no sheet just sent]');
  sj._reset();
  d = fill();
  out = await say('Tell me what is available');
  check('without a sheet the model is not asked and the cart is left as it is', d.lines.length === 4, d.lines.map((l) => l.partNo));

  console.log('\n[a new part after the file is not taken for it]');
  d = fill();
  sj.done(C, { file: 'PO 0042 - availability.xlsx', lines: d.lines });
  await say('45201M68M01 2 pc');
  check('the cart is not cut', d.lines.some((l) => l.partNo === 'CC-3'), d.lines.map((l) => l.partNo));

  ai._setModel(null);
  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
