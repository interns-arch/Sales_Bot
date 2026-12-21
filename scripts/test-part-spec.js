'use strict';
// core/partSpec (15 Dec): the ask read in detail (brand, grade, size, qty, MRP), the portal searched with it, and only
// matching parts kept. Stand-in model and portal — no Gemini credit spent.
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-part-spec-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL']) process.env[k] = '';
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };

const spec = require('../src/core/partSpec');
const portal = require('../src/integrations/dealerPortal');
const parts = require('../src/core/parts');
const knowledge = require('../src/core/knowledge');

// What Gemini would say for each ask.
const READS = {
  'cartrend engine oil 5w30. 3.5 ltr. 1 cs': { item: 'engine oil', brand: 'Cartrends', grade: ['5w30'], variant: [], size: '3500 ml', qty: 1, unit: 'case', mrp: null, query: 'engine oil 5w30 cartrends' },
  'cartrend engine oil 5w30 3.5 ltr': { item: 'engine oil', brand: 'Cartrends', grade: ['5w30'], size: '3500 ml', qty: null, query: 'engine oil 5w30 cartrends' },
  'castrol 5w30 mrp 2810 wala': { item: 'engine oil', brand: 'Castrol', grade: ['5w30'], size: null, mrp: 2810, query: 'engine oil 5w30 castrol' },
  'cartrend 5w40 3.5 ltr': { item: 'engine oil', brand: 'Cartrends', grade: ['5w40'], size: '3500 ml', query: 'engine oil 5w40 cartrends' },
  'cartrend wiper blade 22 number': { item: 'wiper blade', brand: 'Cartrends', grade: [], size: '22 inch', query: 'wiper blade cartrends' },
  // Live 16 Dec, Bohara Motors: the model said 74 L; the code is the car (what a real read may still slip, the guard drops).
  '74l bonnet': { item: 'bonnet', brand: null, grade: [], size: '74000 ml', car: 'Swift 2nd Gen / Dzire 2nd Gen / Ertiga 1st Gen', model: '74L', query: 'bonnet swift' },
  'brake pad swift': { item: 'brake pad', brand: null, grade: [], size: null, car: 'Swift', query: 'brake pad swift' },
};
let calls = 0;
spec._setModel(async (sys, user) => { calls++; return '```json\n' + JSON.stringify(READS[String(user).toLowerCase().trim()] || { item: 'x', query: 'x' }) + '\n```'; });

const ROWS = [
  { partNo: 'IDMIFD55W3035', name: 'Car Engine Oil | 5w30 3.5 Ltr IFD5 | All Cars | All Variants', price: 2720, available: 4 },
  { partNo: 'CT5W30SS3.5L', name: 'Car Engine Oil | Cartrends | 5w30 Semi Synthetic | 3500ml', price: 869, available: 245 },
  { partNo: 'CT5W30SS50L', name: 'Car Engine Oil | Cartrends | 5w30 Semi Synthetic | 50 Ltr', price: 11000, available: 9 },
  { partNo: 'CSMAGATECSUV5W3035L', name: 'Car Engine Oil | Magnatec SUV 5w30 | 3.5 Ltr', price: 2810, available: 6 },
  { partNo: '57300M74L00', name: 'Bonnet | Swift 2nd Gen / Dzire', price: 4200, available: 0 },
  { partNo: '57420M67L00', name: 'Bonnet Hinge| Left Side | WagonR 2nd Gen', price: 158, available: 0 },
  { partNo: 'CTWBSI26P-16 Inch', name: 'Wiper Blade | Cartrends | 16 Inches', price: 300, available: 50 },
  { partNo: 'CTWBSI26P-22 Inch', name: 'Wiper Blade | Cartrends | 22 Inches', price: 380, available: 40 },
];
const BRANDS = { IDMIFD55W3035: 'IDEMITSU', CT5W30SS35L: 'CARTRENDS', CT5W30SS50L: 'CARTRENDS', CSMAGATECSUV5W3035L: 'CASTROL' };
portal.searchByName = async (q) => {
  const w = String(q).toLowerCase().split(/\s+/).filter((x) => !['cartrends', 'castrol'].includes(x));
  const k = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const top = ROWS.filter((r) => k(r.partNo) === k(q) || w.every((x) => (r.name + ' ' + r.partNo).toLowerCase().includes(x)));
  return { total: top.length, top };
};
parts.brandsOf = async (nos) => new Map(nos.map((n) => [String(n).toUpperCase().replace(/[^A-Z0-9]/g, ''), BRANDS[String(n).toUpperCase().replace(/[^A-Z0-9]/g, '')]]).filter(([, b]) => b));

(async () => {
  const s1 = await spec.read('Cartrend engine oil 5w30. 3.5 ltr. 1 Cs');
  check('read: brand, grade, size, qty, unit', s1 && s1.brand === 'Cartrends' && s1.grade[0] === '5w30' && spec.sizeOf(s1.size).value === 3500 && s1.qty === 1 && s1.unit === 'case', s1);
  await spec.read('Cartrend engine oil 5w30. 3.5 ltr. 1 Cs');
  check('read again: from the cache, no second model call', calls === 1, calls);

  const g1 = await spec.search(s1);
  check('Ronak\'s ask: only CT5W30SS3.5L (not IDEMITSU, not the 50 L drum)', g1.length === 1 && g1[0].partNo === 'CT5W30SS3.5L', g1.map((r) => r.partNo));

  const v1 = await spec.verifyPart('Cartrend engine oil 5w30 3.5 ltr', 'IDMIFD55W3035');
  check('IDEMITSU for a Cartrends ask: wrong brand', v1 && v1.wrong.some((w) => w.what === 'brand'), v1);
  const v2 = await spec.verifyPart('Cartrend engine oil 5w30 3.5 ltr', 'CT5W30SS3.5L');
  check('CT5W30SS3.5L for it: fits', v2 === null, v2);
  const v3 = await spec.verifyPart('Cartrend engine oil 5w30 3.5 ltr', 'CT5W30SS50L');
  check('the 50 L drum for it: wrong size', v3 && v3.wrong.some((w) => w.what === 'size'), v3);

  const s4 = await spec.read('cartrend 5w40 3.5 ltr');
  const g4 = await spec.search(s4);
  check('5w40 asked: no 5w30 offered', !g4.length, g4.map((r) => r.partNo));
  const k4 = await spec.keepMatching(s4, ROWS.slice(0, 2));
  check('keepMatching drops a 5w30 for a 5w40 ask, saying why', k4.kept.length === 0 && k4.dropped.length === 2 && /grade/.test(spec.whyNot(k4.dropped[1].wrong)), k4);

  const s5 = await spec.read('castrol 5w30 mrp 2810 wala');
  check('MRP 2810 Castrol: Magnatec fits', spec.check(s5, { ...ROWS[3], brand: 'CASTROL', mrp: 2810 }).ok);
  check('MRP 2810 asked, ₹2,720 part: wrong MRP', spec.check(s5, { ...ROWS[0], brand: 'CASTROL', mrp: 2720 }).wrong.some((w) => w.what === 'mrp'));

  const s6 = await spec.read('cartrend wiper blade 22 number');
  const g6 = await spec.search(s6);
  check('wiper 22 number: the 22 inch blade only', g6.length === 1 && g6[0].partNo === 'CTWBSI26P-22 Inch', g6.map((r) => r.partNo));

  const s7 = await spec.read('brake pad swift');
  check('nothing to hold a part to (no brand / grade / size / MRP): not checkable', !spec.checkable(s7));

  spec._setModel(async () => { throw new Error('down'); });
  spec._cache.clear();
  check('model down: null, the search goes on as before', (await spec.read('something new')) === null);
  spec._setModel(async (sys, user) => JSON.stringify(READS[String(user).toLowerCase().trim()] || { item: 'x', query: 'x' }));

  // The learned answer held to the ask (the live case).
  knowledge.learnAlias('CT5W303.5L idemitsu test', 'IDMIFD55W3035', 'agent:Test');
  knowledge.learnAlias('Cartrend engine oil 5w30 3.5 ltr', 'IDMIFD55W3035', 'agent:Test');
  const tools = require('../src/agent/tools/parts');
  const list = Array.isArray(tools) ? tools : tools.tools || Object.values(tools);
  const lookup = list.find((t) => t && t.name === 'lookup_known_part');
  const r = JSON.parse(await lookup.invoke({ phrase: 'Cartrend engine oil 5w30 3.5 ltr' }));
  check('lookup_known_part: a learned IDEMITSU answer for a Cartrends ask is not used', r.result === 'none' && /brand/.test(r.why), r);
  knowledge.learnAlias('Cartrend engine oil 5w30 3.5 ltr', 'CT5W30SS3.5L', 'console');
  const r2 = JSON.parse(await lookup.invoke({ phrase: 'Cartrend engine oil 5w30 3.5 ltr' }));
  check('...and the right one is', r2.result === 'found' && r2.partNo === 'CT5W30SS3.5L', r2);

  // 74L = Swift 2nd Gen (live 16 Dec): a model code, not a 74-litre pack; a WagonR (M67L) part is the wrong car.
  const s74 = await spec.read('74L bonnet');
  check('74L: model M74L, no size', s74 && s74.model === 'M74L' && s74.size === null, s74);
  check('74L bonnet: the M74L bonnet fits', spec.check(s74, { partNo: '57300M74L00', name: 'Bonnet | Swift 2nd Gen / Dzire' }).ok);
  check('74L bonnet: a 67L hinge is the wrong car', spec.check(s74, { partNo: '57420M67L00', name: 'Bonnet Hinge| Left Side | WagonR 2nd Gen' }).wrong.some((w) => w.what === 'car'));
  const g74 = await spec.search(s74);
  check('74L bonnet: only 57300M74L00 offered', g74.length === 1 && g74[0].partNo === '57300M74L00', g74.map((r) => r.partNo));

  process.env.PART_SPEC = 'off';
  spec._cache.clear();
  check('PART_SPEC=off: nothing read', (await spec.read('Cartrend engine oil 5w30 3.5 ltr')) === null);

  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
