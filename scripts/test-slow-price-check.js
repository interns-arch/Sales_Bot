'use strict';
// A slow Dealer Portal (founder, 30 Nov: "after 45 sec still not get response bot retry for another 45 sec and tell
// agent/customer we are checking. please wait a minute"; live, Nirmal's "abro masking tape" options with no name,
// MRP or rate). Portal stubbed.
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-slowprice-' + process.pid);
fs.rmSync(D, { recursive: true, force: true });
fs.mkdirSync(D, { recursive: true });
process.env.DATA_DIR = D;
for (const k of ['GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WHAPI_TOKEN']) delete process.env[k];
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };

const portal = require('../src/integrations/dealerPortal');
const td = require('../src/core/turnDeadline');
const availability = require('../src/core/availability');
const partCard = require('../src/core/partCard');
require('../src/core/parts').exactNumbers = async () => null;
const timeout = () => { const e = new Error('pricing /PUSH_ORDER/commercial-analyze: the operation was aborted due to timeout (slot deadline)'); return e; };
let fails = 0;
let calls = 0;
portal.commercialAnalyze = async (lines) => {
  calls++;
  if (calls <= fails) throw timeout();
  return lines.map((l) => ({ item: l.item, partNo: l.partNo || l.item, partName: 'Masking Tape | 24x30-42-252 | Abro', mrp: 36, rate: 30, discountPercent: 16.67, available: 1109, qty: 1, source: 'portal' }));
};
portal.analyze = async (lines) => lines.map((l) => ({ item: l.item, partNo: l.partNo || l.item, available: 1109, qty: 1, source: 'portal' }));
const ctx = { accountId: 5021, buyerId: 5021, name: 'S.L Patel& Company', branchId: 1078 };
const t = (en, hi) => hi;

(async () => {
  // 1. No answer, then an answer: "please wait" once, priced.
  fails = 1; calls = 0;
  const said = [];
  const r1 = await td.run(150000, () => availability.resolve([{ item: 'M31-24X30-42-252', qty: 1 }], ctx), { say: async (x) => said.push(x), lang: 'hi' });
  check('no answer in time: tried once more', calls === 2, calls);
  check('...and the chat told once: "Hum check kar rahe hain, ek minute rukiye"', said.length === 1 && /ek minute rukiye/.test(said[0]), said);
  check('...priced the second time: name, MRP, rate', r1[0].mrp === 36 && r1[0].rate === 30 && !r1[0].priceMissed, r1[0]);

  // 2. No answer twice: stock only, marked, and the card says so honestly.
  fails = 2; calls = 0; said.length = 0;
  const r2 = await td.run(150000, () => availability.resolve([{ item: 'M31-24X30-42-252', qty: 1 }], ctx), { say: async (x) => said.push(x), lang: 'hi' });
  check('no answer twice: falls back to stock, marked as not priced', calls === 2 && r2[0].priceMissed === true && said.length === 1, { calls, r2: r2[0], said });
  const card = partCard.block ? partCard.block({ ...r2[0], pricedForCustomer: true }, t, { n: 1 }) : partCard.row({ ...r2[0], pricedForCustomer: true }, 0, t, { staff: true });
  const text = typeof card === 'string' ? card : JSON.stringify(card);
  check('the card: MRP "abhi nahi mila", rate "dobara check", not "customer select karne par"', /abhi nahi mila/.test(text) && /rate abhi system se nahi mila/.test(text) && !/customer select karne par/.test(text), text);

  // 3. Two slow checks in one turn: told only once.
  fails = 1; calls = 0; said.length = 0;
  await td.run(150000, async () => {
    await availability.resolve([{ item: 'A1B2C3', qty: 1 }], ctx);
    fails = calls + 1;
    await availability.resolve([{ item: 'D4E5F6', qty: 1 }], ctx);
  }, { say: async (x) => said.push(x), lang: 'hi' });
  check('two slow checks in one turn: "please wait" once', said.length === 1, said);

  // 4. A turn with too little time left: no second try (it would be cut off).
  fails = 1; calls = 0; said.length = 0;
  await td.run(30000, () => availability.resolve([{ item: 'M31-24X30-42-252', qty: 1 }], ctx), { say: async (x) => said.push(x) });
  check('not enough of the turn left: no second try, nothing said', calls === 1 && said.length === 0, { calls, said });

  // 5. Outside a chat turn (a long list in the background): tried again, nobody told.
  fails = 1; calls = 0;
  const r5 = await availability.resolve([{ item: 'M31-24X30-42-252', qty: 1 }], ctx);
  check('background: tried again silently, priced', calls === 2 && r5[0].mrp === 36);

  // 6. The turn now has room for both tries.
  check('the chat turn is 150 s by default', require('../src/config').agent.turnTimeoutMs === 150000);

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(D, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
