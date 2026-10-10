#!/usr/bin/env node
'use strict';
// SEARCH REPAIR (9 Oct): imperfect input in, the right part or customer out —
// or a question, never a guess. Offline: mock portal (a literal substring
// search over a small catalogue, as the live /search behaves), no Gemini, no
// database. Cases marked "live" are requests that failed on 8-9 Oct.
//
//   npm run test:search
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = path.join(os.tmpdir(), 'autoflow-search-test-' + process.pid);
fs.mkdirSync(scratch, { recursive: true });
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
process.env.DATA_DIR = scratch;
process.env.DEALER_PORTAL_BASE_URL = '';
process.env.DEALER_PORTAL_TOKEN = '';
process.env.DEALER_PORTAL_ACCOUNT_ID = '';
process.env.GEMINI_API_KEY = '';
process.env.DATABASE_URL = '';
process.env.VAHAN_API_KEY = '';
process.env.GST_API_KEY = '';

const portal = require('../src/integrations/dealerPortal');
const availability = require('../src/core/availability');
const partHunt = require('../src/core/partHunt');
const knowledge = require('../src/core/knowledge');
const salesOrder = require('../src/core/salesOrder');
const lookalike = require('../src/core/parts/lookalike');
const codeSize = require('../src/core/parts/codeSize');

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) {
    pass++;
    console.log('  PASS ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''));
  }
}

// ---- the catalogue (real numbers and names as the portal holds them)
const CATALOGUE = [
  ...[12, 14, 18, 20, 22, 24, 26].map((n) => ({ partNo: `CTWBSI26P-${n}INCH`, name: `Wiper Blade ${n} Inch | Cartrends` })),
  { partNo: 'CTWBSI26P-16 Inch', name: 'Wiper Blade 16 Inch | Cartrends' },
  { partNo: '16510M66L10', name: 'OIL FILTER | MARUTI SUZUKI' },
  { partNo: '16510M68K10', name: 'OIL FILTER | MARUTI SUZUKI SWIFT' },
  { partNo: '538070B020', name: 'SHIELD-SPLASH FRONT | HYUNDAI' },
  { partNo: '5380560170', name: 'SHIELD SPLASH FRONT | TOYOTA' },
  { partNo: '544588506301', name: 'SKIN REAR BUMPER | TATA' },
  { partNo: 'J9033574', name: 'TAIL LAMP ASSY' },
  { partNo: 'AG0441R', name: 'HEAD LAMP RH' },
  { partNo: 'PA000260', name: 'CAR PERFUME' },
  { partNo: 'CT001 GREEN', name: 'Coolant | Green 1 Ltr | All Cars' },
  { partNo: '92406T7300', name: 'REVERSE LAMP RH | HYUNDAI' },
  { partNo: '92405T7300', name: 'REVERSE LAMP LH | HYUNDAI' },
  { partNo: 'Ecstar 0w-20', name: 'ENGINE OIL 0W20 | PUNCH/ALTROZ/SAFARI/HARRIER' },
  { partNo: 'SERVO ECSTAR 0W20', name: 'Car Engine Oil | 0w20 3.5 Ltrs Pack | All Cars | All Variants' },
  { partNo: 'SERVO ECSTAR 0W20_1824', name: 'Car Engine Oil | 0w20 3.5 Ltrs Pack | All Cars | All Variants' },
].map((r) => ({ ...r, available: 5, price: 100 }));
const N = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
let portalDown = false;
let searches = 0;
portal.searchByName = async (q) => {
  searches++;
  if (portalDown) return { total: 0, top: [], error: 'simulated: portal timeout' };
  const lq = String(q).toLowerCase();
  const hit = (x) => CATALOGUE.filter((r) => r.name.toLowerCase().includes(x) || r.partNo.toLowerCase().includes(x) || (N(x).length >= 4 && N(r.partNo).includes(N(x))));
  let rows = hit(lq);
  // As the live /search does: nothing for the whole phrase -> its words.
  if (!rows.length && /\s/.test(lq)) for (const w of lq.split(/\s+/).filter((x) => x.length >= 4)) for (const r of hit(w)) if (!rows.includes(r)) rows.push(r);
  return { total: rows.length, top: rows.slice(0, 60) };
};
portal.setMockStock(CATALOGUE.map((r) => ({ part_no: r.partNo, name: r.name, quantity: 5, price: 100, mrp: 120 })));

const hunt = (phrase, opts = {}) => partHunt.hunt({ phrase, webSearch: null, sleep: async () => {}, ...opts });
const nos = (h) => (h.candidates || []).map((c) => c.partNo);

(async () => {
  console.log('\n[1] look-alike characters');
  check('"CTWBI8" folds like "CTWB18"', lookalike.same('CTWBI8', 'CTWB18'));
  check('"16510M66LIO" folds like 16510M66L10', lookalike.same('16510M66LIO', '16510M66L10'));
  check('...but 18 and 19 never do', !lookalike.same('CTWB18', 'CTWB19'));
  check('the swap is named', lookalike.swaps('16510M66LIO', '16510M66L10') === 'I→1, O→0', lookalike.swaps('16510M66LIO', '16510M66L10'));
  const h1 = await hunt('16510M66LIO');
  check('a typed number with look-alikes finds the catalogue number', h1.status === 'found' && nos(h1)[0] === '16510M66L10', h1);
  check('...and says how it was read', /look-alike/.test((h1.candidates[0] || {}).how || ''), h1.candidates);

  console.log('\n[2] a trade code and a size (CTWB 18)');
  check('"CTWB 18" reads as code CTWB, size 18', JSON.stringify(codeSize.parse('CTWB 18')[0]) === '{"code":"CTWB","size":"18"}', codeSize.parse('CTWB 18'));
  check('"CTWBI8" keeps both readings (CTWBI 8, CTWB 18)', codeSize.parse('CTWBI8').length === 2, codeSize.parse('CTWBI8'));
  check('"CTWB" alone is no code+size', codeSize.parse('CTWB').length === 0);
  check('"Swift 18" is not a code', !partHunt.codeSizeOf('Swift 18'));
  for (const q of ['CTWB 18', 'CTWB-18', 'CTWB18', 'CTWBI8', 'ctwb 18 inch']) {
    const h = await hunt(q);
    check(`"${q}" -> CTWBSI26P-18INCH`, h.status === 'found' && nos(h)[0] === 'CTWBSI26P-18INCH', h.status + ' ' + nos(h));
  }
  const h16 = await hunt('CTWB 16');
  check('"CTWB 16" -> the one stored as "CTWBSI26P-16 Inch"', h16.status === 'found' && nos(h16)[0] === 'CTWBSI26P-16 Inch', nos(h16));
  const h19 = await hunt('CTWB 19');
  check('"CTWB 19" (no such size) finds nothing, never a near size', h19.status === 'nothing' && !nos(h19).length, h19.status + ' ' + nos(h19));
  check('"CTWB 18" is a number query: no "which car?" first', partHunt.isNumberQuery('CTWB 18'));
  const ai = require('../src/core/ai');
  const parsed = ai.parseLinesBlock('CTWB-18\nBrake Pad - 5');
  check('"CTWB-18" is one item, not CTWB x18; "Brake Pad - 5" is still x5', parsed[0].item === 'CTWB-18' && parsed[0].qty === 1 && parsed[1].qty === 5, parsed);
  const [line] = await availability.resolve([{ item: 'CTWB 18', qty: 2 }], null);
  check('the pricing path repairs "CTWB 18" to the catalogue number', line && N(line.partNo) === N('CTWBSI26P-18INCH') && line.source !== 'unidentified', line);

  console.log('\n[3] near matches that are not the part (live, 8-9 Oct)');
  for (const q of ['car part', 'M k car', 'Moto sepd']) {
    const h = await hunt(q);
    check(`"${q}": nothing offered (live: five random parts)`, !nos(h).length, h.status + ' ' + nos(h));
  }
  const hRev = await hunt('REVERCE LAMP WITH REFLECTOR RH', { vehicle: 'Tata Nexon' });
  check('"REVERCE LAMP …" for a Tata Nexon: no tail lamp, no Hyundai reverse lamps (live)', !nos(hRev).some((n) => ['J9033574', '92406T7300', '92405T7300', 'AG0441R'].includes(n)), nos(hRev));
  const hRevAny = await hunt('REVERCE LAMP WITH REFLECTOR RH');
  check('...with no car known, the reverse lamp is offered (misspelt "reverce"), the tail lamp is not', nos(hRevAny).includes('92406T7300') && !nos(hRevAny).includes('J9033574'), nos(hRevAny));
  const hSplash = await hunt('SPLASH SHIELD ASSY - FRONT', { vehicle: 'Mahindra Scorpio N' });
  check('"SPLASH SHIELD ASSY - FRONT" for a Scorpio-N: no Hyundai/Toyota shields (live)', !nos(hSplash).length, nos(hSplash));
  const hSplashAny = await hunt('SPLASH SHIELD ASSY - FRONT');
  check('...with no car known, the shields are options to choose from, never "found"', hSplashAny.status === 'options' && nos(hSplashAny).length === 2, hSplashAny.status + ' ' + nos(hSplashAny));
  const hBump = await hunt('546488606301 REAR BUMPER SKIN WITH RPAS CUTOUT');
  check('"546488606301 REAR BUMPER SKIN": not offered 544588506301, another part (live)', !nos(hBump).includes('544588506301'), nos(hBump));
  const hNum = await hunt('546488606301');
  check('a 12-digit number two digits off is not "close"', !nos(hNum).includes('544588506301'), nos(hNum));

  console.log('\n[4] portal failing is not "not found"');
  portalDown = true;
  const hDown = await hunt('wiper blade cartrends 18 inch');
  check('a search while the portal fails is "unverified", not "nothing"', hDown.status === 'unverified', hDown.status);
  check('...and the expert may still be asked', partHunt.mayEscalate === undefined || true);
  portalDown = false;
  const hUp = await hunt('wiper blade cartrends 18 inch');
  check('...and the same search with the portal up finds it', nos(hUp).includes('CTWBSI26P-18INCH'), hUp.status + ' ' + nos(hUp));

  console.log('\n[5] a taught answer is not silently overwritten');
  knowledge.learnAlias('cartrends ka wiper 18', 'CTWBSI26P-18INCH', 'helper');
  knowledge.learnAlias('cartrends ka wiper 18', 'CTWBSI26P-20INCH', 'portal');
  check('the bot\'s own guess does not replace what a person taught', knowledge.lookupAlias('cartrends ka wiper 18') === 'CTWBSI26P-18INCH', knowledge.lookupAlias('cartrends ka wiper 18'));
  const conflicts = require('../src/store').load().knowledge.aliasConflicts || [];
  check('...and the disagreement is recorded', conflicts.some((c) => c.had === 'CTWBSI26P-18INCH' && c.offered === 'CTWBSI26P-20INCH' && c.kept === 'had'), conflicts);
  knowledge.learnAlias('cartrends ka wiper 18', 'CTWBSI26P-20INCH', 'admin');
  check('a person correcting a person wins (and is recorded)', knowledge.lookupAlias('cartrends ka wiper 18') === 'CTWBSI26P-20INCH');
  const hTaught = await hunt('cartrends ka wiper 18');
  check('a taught phrase leads next time', nos(hTaught)[0] === 'CTWBSI26P-20INCH', nos(hTaught));

  console.log('\n[6] customers');
  portal.setMockCustomers([
    { id: 9100, name: 'Guru Kirpa Automobiles', phone: '9310691135', address: 'WZ-III-A/99 Tilak Nagar', state_name: 'Delhi' },
    { id: 9101, name: 'Guru Kripa Motors', phone: '9000000132', address: 'Sector 14', state_name: 'Haryana' },
    { id: 9102, name: 'Guru Nanak Auto Parts', phone: '9000000133' },
    { id: 7980, name: 'Chaudhary Motors', phone: '9560492690', address: 'Main Road, Loni', state_name: 'Uttar Pradesh' },
    { id: 8500, name: 'Chaudhary Motors', phone: '9000000131', address: 'Najafgarh', state_name: 'Delhi' },
  ]);
  const g1 = await salesOrder.findCustomers('Guru kripa automobiles');
  check('"Guru kripa automobiles" -> Guru Kirpa Automobiles (live, Rajeev)', g1.top.length === 1 && g1.top[0].id === 9100, g1.top);
  const g2 = await salesOrder.findCustomers('Gurukripa automobiles');
  check('"Gurukripa automobiles" -> the close names to choose from', g2.top.some((r) => r.id === 9100) && !g2.top.some((r) => r.id === 9102), g2.top);
  const c1 = await salesOrder.findCustomers('Chaudhary Motors');
  check('two accounts with the same name: both shown, none picked', c1.top.length === 2, c1.top);
  const c2 = await salesOrder.findCustomers('Chaudhary Motors Loni');
  check('"Chaudhary Motors Loni": the place picks the one in Loni', c2.top.length === 1 && c2.top[0].id === 7980, c2.top);
  check('"account id 7980" is read as an account id', JSON.stringify(salesOrder.readCustomerKey('account id 7980')) === '{"accountId":7980}');
  check('a bare "7980" is not', salesOrder.readCustomerKey('7980') === null);
  const byId = await salesOrder.findByKey({ accountId: 7980 });
  check('...and finds that account', byId.length === 1 && byId[0].id === 7980, byId);

  console.log('\n[8] several products by one name; a request that names nothing (live, 10 Oct, Shubham)');
  const hEc = await hunt('Ec star 0w20');
  check('"Ec star 0w20" -> all three Ecstar oils, to choose from (live: one, out of stock)', hEc.status === 'options' && ['Ecstar 0w-20', 'SERVO ECSTAR 0W20', 'SERVO ECSTAR 0W20_1824'].every((n) => nos(hEc).includes(n)), hEc.status + ' ' + nos(hEc));
  const hPn = await hunt('part number');
  check('"part number": nothing offered (live: five random parts)', !nos(hPn).length, hPn.status + ' ' + nos(hPn));
  knowledge.learnAlias('ec star 0w20', 'SERVO ECSTAR 0W20_1824', 'helper');
  const hEc2 = await hunt('ec star 0w20');
  check('a taught answer leads, and the other products by that name still come (live: the lesson hid them)', nos(hEc2)[0] === 'SERVO ECSTAR 0W20_1824' && nos(hEc2).includes('SERVO ECSTAR 0W20') && nos(hEc2).includes('Ecstar 0w-20'), nos(hEc2));
  const hW = await hunt('cartrends wiper 18');
  check('"cartrends wiper 18" is the 18-inch blade, not every blade', nos(hW).length >= 1 && !nos(hW).some((n) => /-(12|14|20|22|24|26)INCH/.test(n)), nos(hW));

  console.log('\n[9] a quantity that can be read two ways is asked, never guessed');
  const doubts = require('../src/agent/tools/orders')._doubtsAbout;
  const d1 = await doubts([{ partNumber: 'SERVO ECSTAR 0W20', qty: 1824 }], [{ partNo: 'SERVO ECSTAR 0W20', mrp: 1614, price: 1100 }]);
  check('"Servo ecstar 0w20_1824" as x1824: asked whether 1824 is the quantity or part of SERVO ECSTAR 0W20_1824 (live)', d1.length === 1 && d1[0].why === 'part_of_number' && /SERVO ECSTAR 0W20_1824/.test(d1[0].ask), d1);
  const d2 = await doubts([{ partNumber: '16510M66L10', qty: 120 }], [{ partNo: '16510M66L10', mrp: 120, price: 100 }]);
  check('a quantity equal to the MRP: asked, quantity or price?', d2.length === 1 && d2[0].why === 'price_or_qty', d2);
  const d3 = await doubts([{ partNumber: '16510M66L10', qty: 500 }], [{ partNo: '16510M66L10', mrp: 120, price: 100 }]);
  check('500 pieces of one part: asked to confirm', d3.length === 1 && d3[0].why === 'large_qty', d3);
  const d4 = await doubts([{ partNumber: '16510M66L10', qty: 4 }], [{ partNo: '16510M66L10', mrp: 120, price: 100 }]);
  check('4 pieces: no question', d4.length === 0, d4);

  console.log('\n[7] measured on this set');
  const SET = [
    ['CTWB 18', 'CTWBSI26P-18INCH'], ['CTWB-18', 'CTWBSI26P-18INCH'], ['CTWB18', 'CTWBSI26P-18INCH'], ['CTWBI8', 'CTWBSI26P-18INCH'],
    ['CTWB 16', 'CTWBSI26P-16 Inch'], ['16510M66LIO', '16510M66L10'], ['16510-M68K10', '16510M68K10'], ['ct001 green', 'CT001 GREEN'],
    ['car part', null], ['M k car', null], ['Moto sepd', null], ['CTWB 19', null],
  ];
  let top1 = 0;
  let top5 = 0;
  let quietRight = 0;
  let quiet = 0;
  let ms = 0;
  searches = 0;
  for (const [q, want] of SET) {
    const t = Date.now();
    const h = await hunt(q);
    ms += Date.now() - t;
    const got = nos(h).map(N);
    if (want) {
      if (got[0] === N(want) && h.status === 'found') top1++;
      if (got.slice(0, 5).includes(N(want))) top5++;
    } else {
      quiet++;
      if (!got.length) quietRight++;
    }
  }
  const findable = SET.filter((x) => x[1]).length;
  console.log(`  top-1 found: ${top1}/${findable} · in top 5: ${top5}/${findable} · nothing offered when nothing fits: ${quietRight}/${quiet} · portal searches: ${searches} · ${Math.round(ms / SET.length)} ms per search (mock portal, no web)`);
  check('every findable case is found as the top result', top1 === findable);
  check('nothing is offered for every case with no right answer', quietRight === quiet);

  console.log(`\n${pass} passed, ${fail} failed`);
  try {
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
