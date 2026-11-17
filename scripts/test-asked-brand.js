'use strict';
// The brand they named, and the wiper size in inches (founder, 12 Nov; live, Shubham Maurya and Ronak).
process.env.DATA_DIR = require('path').join(require('os').tmpdir(), 'ct-asked-brand-' + process.pid);
require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['DEALER_PORTAL_BASE_URL', 'WHAPI_TOKEN', 'GEMINI_API_KEY']) process.env[k] = '';
const ab = require('../src/core/askedBrand');
const ps = require('../src/core/packSize');
const optionCard = require('../src/core/optionCard');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };
const cleaners = [
  { partNo: 'CT002', brand: 'CARTRENDS', name: 'Throttle Body Cleaner | 150 Ml', available: 42, mrp: 375 },
  { partNo: 'CT003342', brand: 'CARTRENDS', name: 'Throttle Body Cleaner', available: 2, mrp: 286 },
  { partNo: '8906157052317', brand: 'ABRO', name: 'Throttle Body Cleaner', available: 1, mrp: 590 },
  { partNo: 'TBCLEANER150ML', brand: 'WESAF', name: 'Throttle Body Cleaner | 150 Ml', available: 0, mrp: 576 },
  { partNo: 'CT003389', brand: 'MOTUL', name: 'Throttle Body Cleaner 12X400ML', available: 0, mrp: 2 },
];
(async () => {
  const k = ab.keep('Cartrend throttle body Cleaner', cleaners);
  check('"Cartrend throttle body Cleaner": only the CARTRENDS ones', k.items.map((x) => x.partNo).join() === 'CT002,CT003342', k.items.map((x) => x.partNo));
  check('"car trend" and "cartend" name CARTRENDS too', ab.keep('car trend throttle', cleaners).items.length === 2 && ab.keep('cartend throttle', cleaners).items.length === 2);
  check('no brand named: all five', ab.keep('throttle body cleaner', cleaners).items.length === 5);
  check('"Motul throttle cleaner": the MOTUL one', ab.keep('Motul throttle cleaner', cleaners).items.map((x) => x.partNo).join() === 'CT003389');
  check('a brand none of them is: all five', ab.keep('Bosch throttle cleaner', cleaners).items.length === 5);
  const wipers = [{ partNo: 'W1', brand: 'TOYOTA', name: 'Wiper Blade 18' }, { partNo: 'W2', brand: 'CARTRENDS', name: 'Wiper Blade 18' }];
  check('a car maker named ("toyota wiper") cuts nothing', ab.keep('toyota wiper blade 18', wipers).items.length === 2);

  const blades = [12, 14, 16, 17, 18, 19, 20, 21, 22, 24].map((n) => ({ partNo: n === 16 ? 'CTWBSI26P-16 Inch' : `CTWBSI26P-${n}INCH`, name: `Wiper Blade | ${n} Inches | All Cars` }));
  const s23 = ps.bySize('Cartrend wiper blade 23 inch', blades);
  check('"23 inch": no such blade, the nearest 22 and 24', s23.exact === false && s23.items.map((x) => x.partNo).join() === 'CTWBSI26P-22INCH,CTWBSI26P-24INCH', s23);
  const s16 = ps.bySize('Cartrend wiper blade 16 inch', blades);
  check('"16 inch": that one only', s16.exact === true && s16.items.map((x) => x.partNo).join() === 'CTWBSI26P-16 Inch', s16);
  check('the part number alone gives its inches', ps.inchesOf('CTWBSI26P-24INCH') === 24);
  check('litres still win for an oil', ps.bySize('Cartrends 5w30 3.5l', [{ name: 'oil 3.5 L' }, { name: 'oil 1 L' }]).items.length === 1);
  check('said as inches', ps.say(23, 'inch') === '23 inch' && ps.say(3.5) === '3.5 L');

  // The option card leaves out the other brands, and says when a size is not there.
  const availability = { resolve: async (items) => items.map(({ item }) => { const c = cleaners.find((x) => x.partNo === item) || blades.find((x) => x.partNo === item); return { item, partNo: item, source: 'portal', brand: c.brand || 'CARTRENDS', partName: c.name, name: c.name, mrp: c.mrp || 499, available: c.available == null ? 10 : c.available }; }) };
  const card = await optionCard.build({ parts: cleaners.map((c) => c.partNo), asked: 'Cartrend throttle body Cleaner', deps: { availability, portal: {} } });
  check('option card: CARTRENDS only', card && card.parts.map((p) => p.partNo).join() === 'CT002,CT003342' && !/ABRO|WESAF|MOTUL/.test(card.text), card && card.text);
  const wcard = await optionCard.build({ parts: blades.map((b) => b.partNo), asked: 'CarTrends wiper blade 23 inch', deps: { availability, portal: {} } });
  check('option card: 23 inch said not there, 22 and 24 shown', wcard && /23 inch nahi hai|We have no 23 inch\./.test(wcard.text) && wcard.parts.length === 2, wcard && wcard.text);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
