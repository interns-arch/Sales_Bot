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
  { partNo: '18213M54T01', partName: 'Sensor | Maruti', customer: '919', forCustomer: 'Om Automobile', outcome: 'na', qty: 2, at: at(7) }, // agent for a customer
  { partNo: '18213M54T01', partName: 'Sensor | Maruti', customer: '920', chatId: 'wag-1@whapi', outcome: 'available', qty: 1, at: at(7) }, // group
  { partNo: '18213M54T01', partName: 'Sensor | Maruti', customer: '918', forCustomer: 'Om Automobile', outcome: 'na', qty: 2, at: at(8) }, // another agent, same customer: a repeat
  { partNo: 'ABC', customer: '915', outcome: 'unknown', at: at(9) }, // not identified
  { item: 'bonnet', customer: '915', outcome: 'na', at: at(9) }, // no part no
  { partNo: '55810M50S00', customer: '916', outcome: 'na', at: '2026-12-14T10:00:00Z' }, // yesterday
];
const namer = { customer: (p, c) => (p === '911' ? 'Car Place' : c === 'wag-1@whapi' ? 'Kalra Motors' : null), staff: (p) => (p === '919' ? 'Ronak' : p === '918' ? 'Amit' : null) };
const brands = async () => ({ map: new Map([['55810M50S00', 'MARUTI'], ['18213M54T01', 'MARUTI']]), known: new Set(['MARUTI', 'MOTUL']) });

(async () => {
  const r = await bf.build(now, { rows, namer, brands });
  const m = r.brands.find((b) => b.brand === 'MARUTI');
  await ok('repeats count once (same customer, same part — also via two agents)', () => assert.strictEqual(r.repeats, 2));
  await ok('Maruti: 5 enquiries — 2 in stock, 1 part, 2 out', () => assert.deepStrictEqual([m.enquiries, m.inStock, m.partStock, m.outOfStock], [5, 2, 1, 2]));
  await ok('% counts full in-stock only', () => assert.strictEqual(m.pct, 40));
  await ok('the last answer of the day counts (qty 5)', () => assert.strictEqual(m.parts.find((p) => p.part === '55810M50S00').asks.find((a) => a.who === 'Car Place').qty, 5));
  await ok('brand from the part name when the tables do not know it', () => assert.ok(r.brands.find((b) => b.brand === 'MOTUL' && b.inStock === 1)));
  await ok('unknown brand goes to OTHER, listed last', () => assert.strictEqual(r.brands[r.brands.length - 1].brand, 'OTHER'));
  await ok('unknown outcome, no part number, and a nameless fragment are left out', () => assert.strictEqual(r.notIdentified, 3));
  await ok('yesterday is not in today', () => assert.strictEqual(r.asked, 12));
  await ok('total', () => assert.deepStrictEqual([r.total.enquiries, r.total.inStock, r.total.partStock, r.total.outOfStock, r.total.pct], [7, 3, 1, 3, 43]));
  await ok('each part lists who asked — account, group, agent for a customer, number', () => {
    const sensor = m.parts.find((p) => p.part === '18213M54T01');
    assert.deepStrictEqual(sensor.asks.map((a) => a.who).sort(), ['+913', 'Kalra Motors', 'Om Automobile (via Amit)']);
    assert.strictEqual(m.parts.find((p) => p.part === '55810M50S00').asks[0].who, 'Car Place');
  });
  await ok('parts in stock are listed too, not fulfilled first', () => {
    assert.ok(r.brands.find((b) => b.brand === 'MOTUL').parts[0].asks[0].outcome === 'available');
    const all = r.brands.flatMap((b) => b.parts);
    assert.ok(all.some((p) => p.out === 0) && all.some((p) => p.out > 0));
    for (const b of r.brands) {
      const firstIn = b.parts.findIndex((p) => p.out === 0);
      if (firstIn >= 0) assert.ok(b.parts.slice(firstIn).every((p) => p.out === 0));
    }
  });
  await ok('the PDF builds', async () => assert.ok((await bf.pdf(r)).slice(0, 4).toString() === '%PDF'));
  await ok('an empty day still builds a PDF', async () => assert.ok((await bf.pdf(await bf.build(now, { rows: [], namer, brands }))).length > 500));
  await ok('caption has the total and top brands, no OTHER', () => {
    const c = bf.caption(r);
    assert.ok(/7 enquiries/.test(c) && /43% fulfilled/.test(c) && /MARUTI: 2\/5 \(40%\)/.test(c) && !/OTHER/.test(c));
  });
  let call = null;
  await ok('send goes through the day-report sender with its own key', async () => {
    const out = await bf.send({}, now, { rows, namer, brands, sendTo: async (...a) => ((call = a), 2) });
    assert.strictEqual(out.sent, 2);
    assert.strictEqual(call[6], 'brandFulfilment');
    assert.ok(/\.pdf$/.test(call[3]));
  });
  await ok('the report is in the dashboard report list', () => assert.ok(require('../src/core/reportRecipients').REPORTS.brandFulfilment));
  await ok('=off sends nothing', async () => {
    process.env.BRAND_FULFILMENT_REPORT = 'off';
    let sent = false;
    const out = await bf.send({}, now, { rows, namer, brands, sendTo: async () => ((sent = true), 1) });
    delete process.env.BRAND_FULFILMENT_REPORT;
    assert.ok(out.off && !sent);
  });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
