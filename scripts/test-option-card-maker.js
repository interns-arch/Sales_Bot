'use strict';
// The car maker they named drops other makers' parts from the option card (live, 3 Dec, INDO AUTOMOBILE: "Ford
// automatic transmission filter" got Chevrolet Cruze, Honda and Mahindra parts, twice, and no person was asked).
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-card-maker-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const optionCard = require('../src/core/optionCard');
const makerOf = require('../src/agent/tools/web')._internals.makerOf;

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };

const row = (partNo, name, brand, stock) => ({ item: partNo, partNo, partName: name, brand, source: 'portal', available: stock, stockTotal: stock, mrp: 100, rate: 100 });
const live = [
  row('J24247757', 'AUTOMATIC TRANSMISSION FLUID FILTER | CHEVROLET CRUZE', 'GENERAL MOTORS', 1),
  row('070AKT2A0300', 'AUTOMATIC TRANSMISSION PRESSURE ADAPTER', 'HONDA', 1),
  row('0701AAJ01881N', 'AUTOMATIC TRANSMISSION ASSEMBLY | XUV3X0', 'MAHINDRA', 0),
];
const deps = (lines) => ({ availability: { resolve: async (items) => items.map((i) => lines.find((l) => l.partNo === i.item)) }, portal: { searchByName: async () => ({ top: [] }) } });

(async () => {
  check('Chevrolet and General Motors are car makers', makerOf('CHEVROLET CRUZE') === 'Chevrolet' && makerOf('GENERAL MOTORS') === 'Chevrolet');
  let b = await optionCard.build({ parts: live.map((l) => l.partNo), asked: 'Ford automatic transmission filter', deps: deps(live) });
  check('a Ford ask with only Chevrolet / Honda / Mahindra parts: no card, "none for Ford"', b && b.none === true && b.maker === 'Ford' && !b.text, b);

  const withFord = [...live, row('BE8Z7A098A', 'TRANSMISSION FILTER | ECOSPORT', 'FORD', 2), row('XX123', 'TRANSMISSION FILTER UNIVERSAL', 'BOSCH', 1)];
  b = await optionCard.build({ parts: withFord.map((l) => l.partNo), asked: 'Ford automatic transmission filter', deps: deps(withFord) });
  const nos = b && b.parts ? b.parts.map((p) => p.partNo) : [];
  check('...a Ford part and one naming no car stay; the others go', nos.length === 2 && nos.includes('BE8Z7A098A') && nos.includes('XX123'), nos);

  b = await optionCard.build({ parts: live.map((l) => l.partNo), asked: 'automatic transmission filter', deps: deps(live) });
  check('no maker named: every part stays, as before', b && b.parts && b.parts.length === 3, b && b.parts);

  // send(): nothing goes out, and the caller hears "none".
  const sentTexts = [];
  const bot = { transport: { sendToChat: async (c, t) => { sentTexts.push(t); return 'id'; } } };
  process.env.CONVERSATION_LIVE = 'optioncard';
  const s = await optionCard.send({ bot, chatId: '919000000001@cloud', parts: live.map((l) => l.partNo), asked: 'Ford automatic transmission filter', deps: { ...deps(live), t: (en, hi) => hi || en } });
  check('send: nothing sent, none returned', s && s.none === true && sentTexts.length === 0, { s, sentTexts });
  check('...and no options kept for the chat (a person is not held back)', !require('../src/core/partOptions').get('919000000001@cloud'));

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
