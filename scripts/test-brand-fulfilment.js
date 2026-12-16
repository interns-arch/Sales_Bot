'use strict';
// core/brandFulfilment — offline: no database, no WhatsApp, no portal.
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'bf-'));
const assert = require('assert');
const bf = require('../src/core/brandFulfilment');

let pass = 0;
let fail = 0;
const ok = async (name, fn) => {
  try {
    await fn();
    pass++;
    console.log('  ok  ' + name);
  } catch (e) {
    fail++;
    console.log('  FAIL ' + name + ' — ' + e.message);
  }
};

const now = new Date('2026-12-15T15:30:00Z'); // 21:00 IST, 15 Dec
const at = (h) => `2026-12-15T${String(h).padStart(2, '0')}:00:00Z`;
const rows = [
  { partNo: '55810M50S00', partName: 'Brake Pad | Baleno | Front | Maruti | #55810M50S00', customer: '911', outcome: 'na', qty: 1, at: at(4) },
  { partNo: '55810M50S00', partName: 'Brake Pad | Baleno | Front | Maruti | #55810M50S00', customer: '911', outcome: 'na', qty: 5, at: at(5) }, // repeat
  { partNo: '55810-M50S00', customer: '912', outcome: 'available', qty: 2, at: at(6) },
  { partNo: '2210', customer: '917', outcome: 'available', qty: 1, at: at(6) }, // a fragment, no name, no brand
  { partNo: '18213M54T01', customer: '913', outcome: 'partial', qty: 4, at: at(7) },
  { partNo: '5W30 MOTUL 3.5L', partName: 'Car Engine Oil| Motul | 4100', customer: '911', outcome: 'available', qty: 1, at: at(8) }, // brand from name
  { partNo: 'XYZ123', partName: 'Something | Nobody', customer: '914', outcome: 'na', qty: 1, at: at(9) }, // other
  { partNo: 'ABC', customer: '915', outcome: 'unknown', at: at(9) }, // not identified
  { item: 'bonnet', customer: '915', outcome: 'na', at: at(9) }, // no part no
  { partNo: '55810M50S00', customer: '916', outcome: 'na', at: '2026-12-14T10:00:00Z' }, // yesterday
];
const brands = async () => ({ map: new Map([['55810M50S00', 'MARUTI'], ['18213M54T01', 'MARUTI']]), known: new Set(['MARUTI', 'MOTUL']) });

(async () => {
  const r = await bf.build(now, { rows, brands });
  const m = r.brands.find((b) => b.brand === 'MARUTI');
  await ok('repeats count once (same customer, same part)', () => assert.strictEqual(r.repeats, 1));
  await ok('Maruti: 3 enquiries — 1 in stock, 1 part, 1 out', () => assert.deepStrictEqual([m.enquiries, m.inStock, m.partStock, m.outOfStock], [3, 1, 1, 1]));
  await ok('% counts full in-stock only', () => assert.strictEqual(m.pct, 33));
  await ok('the last answer of the day counts (qty 5)', () => assert.strictEqual(m.parts.find((p) => p.part === '55810M50S00').qty, 5));
  await ok('brand from the part name when the tables do not know it', () => assert.ok(r.brands.find((b) => b.brand === 'MOTUL' && b.inStock === 1)));
  await ok('unknown brand goes to OTHER, listed last', () => assert.strictEqual(r.brands[r.brands.length - 1].brand, 'OTHER'));
  await ok('unknown outcome, no part number, and a nameless fragment are left out', () => assert.strictEqual(r.notIdentified, 3));
  await ok('yesterday is not in today', () => assert.strictEqual(r.asked, 9));
  await ok('total', () => assert.deepStrictEqual([r.total.enquiries, r.total.inStock, r.total.partStock, r.total.outOfStock, r.total.pct], [5, 2, 1, 2, 40]));
  await ok('the PDF builds', async () => assert.ok((await bf.pdf(r)).slice(0, 4).toString() === '%PDF'));
  await ok('an empty day still builds a PDF', async () => assert.ok((await bf.pdf(await bf.build(now, { rows: [], brands }))).length > 500));
  await ok('caption has the total and top brands, no OTHER', () => {
    const c = bf.caption(r);
    assert.ok(/5 enquiries/.test(c) && /40% fulfilled/.test(c) && /MARUTI: 1\/3 \(33%\)/.test(c) && !/OTHER/.test(c));
  });
  let call = null;
  await ok('send goes through the day-report sender with its own key', async () => {
    const out = await bf.send({}, now, { rows, brands, sendTo: async (...a) => ((call = a), 2) });
    assert.strictEqual(out.sent, 2);
    assert.strictEqual(call[6], 'brandFulfilment');
    assert.ok(/\.pdf$/.test(call[3]));
  });
  await ok('the report is in the dashboard report list', () => assert.ok(require('../src/core/reportRecipients').REPORTS.brandFulfilment));
  await ok('=off sends nothing', async () => {
    process.env.BRAND_FULFILMENT_REPORT = 'off';
    let sent = false;
    const out = await bf.send({}, now, { rows, brands, sendTo: async () => ((sent = true), 1) });
    delete process.env.BRAND_FULFILMENT_REPORT;
    assert.ok(out.off && !sent);
  });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
