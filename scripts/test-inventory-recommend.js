#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M19 — recommendation engine. Made-up parts run
// through M12 → M16 and turned into one advisory action each. Hand-worked
// numbers. No database, portal or WhatsApp.
//
//   npm run test:inv-recommend
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const REC = require('../src/core/inventoryIntelligence/recommend');
const POS = require('../src/core/inventoryIntelligence/position');
const POL = require('../src/core/inventoryIntelligence/policies');
const HIST = require('../src/core/inventoryIntelligence/history');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 600) : ''));
  }
};
const pol = (rows) => POL.latest(rows.map(([scope, key, value, version = 1]) => ({ scope, key, value, version })));
const asOf = '2026-12-07T06:00:00Z';
const ser = (vals) => vals.map((value, i) => ({ week: HIST.addWeeks('2026-11-30', i - vals.length + 1), value }));
const base = [
  ['global', 'service_level', 0.95],
  ['global', 'order_cover_weeks', 2],
  ['global', 'pack_size', 10],
  ['global', 'dead_weeks', 8],
  ['global', 'excess_weeks', 4],
];
const pos = (onHand, incoming = []) =>
  POS.build({ partKey: 'P1', asOf, file: { day: '2026-12-07', rows: 9000, prevRows: 9000 }, fileRows: onHand == null ? [] : [{ warehouse: 'BIJWASAN WAREHOUSE', on_hand: onHand }], incoming: incoming.map(([qty, eta], i) => ({ po_no: 'PO' + i, remaining_qty: qty, eta })) });
// SS = 1.6449 × √(2·16 + 49·1) = 14.80; ROP = 7 × 2 + 14.80 = 28.80; target = 28.80 + 14 = 42.80
const go = (over = {}, policies = base) =>
  REC.decide(
    REC.chain({
      partKey: 'P1',
      asOf,
      forecast: { per_week: 7, rmse: 4, method: 'ses', confidence: 'medium', run_id: 9 },
      cls: { abc: 'A', xyz: 'X', pattern: 'smooth', run_id: 8 },
      series: ser(Array(12).fill(7)),
      position: pos(10, [[5, '2026-12-10']]),
      lead: { mean_days: 14, sd_days: 7, basis: 'policy', covers: 'order_to_receipt', confidence: 'medium', warnings: [] },
      policies: pol(policies),
      supplier: 'ACME',
      supplierCard: { supplier: 'ACME', on_time_share: 0.67, rank: 2 },
      ...over,
    }),
  );

console.log('order');
{
  // position 15 ≤ 28.80; stockout 22 Dec, order by 8 Dec → not late. raw ⌈42.80 − 15⌉ = 28 → pack 10 → 30
  const r = go();
  check('reorder → order 30, not urgent', r.action === 'order' && r.rec_qty === 30 && r.urgent === false, r);
  check('numbers: SS 14.80, ROP 28.80, target 42.80, raw 28', r.numbers.ss === 14.8 && r.numbers.rop === 28.8 && r.numbers.target === 42.8 && r.numbers.raw_qty === 28, r.numbers);
  check('reason shows the qty steps', r.reasons.some((x) => /order 30 \(raw 28 → pack of 10/.test(x)), r.reasons);
  check('inputs traced (runs, lead basis, supplier)', r.inputs.forecast.run_id === 9 && r.inputs.class.run_id === 8 && r.inputs.lead.basis === 'policy' && r.inputs.supplier_on_time === 0.67, r.inputs);
  check('confidence medium (forecast medium, lead medium)', r.confidence === 'medium', r);
}
{
  // 3 on hand, nothing coming: stockout 10 Dec, order by 26 Nov → short. raw ⌈39.80⌉ = 40
  const r = go({ position: pos(3) });
  check('short → urgent order 40', r.action === 'order' && r.urgent === true && r.rec_qty === 40 && r.numbers.health === 'short', r);
}
{
  const r = go({ position: pos(0) });
  check('out → urgent order 50 (43 → pack)', r.action === 'order' && r.urgent && r.rec_qty === 50, r);
}
{
  const r = go({ position: pos(3, [[4, '2026-12-01']]) });
  check('overdue shipment → order + chase', r.action === 'order' && r.reasons.some((x) => /chase 1 overdue.*4 pcs/.test(x)), r.reasons);
}

console.log('hold / reduce / watch / none');
{
  const r = go({}, [...base, ['part:P1', 'do_not_reorder', true]]);
  check('do_not_reorder → hold, says why', r.action === 'hold' && r.rec_qty === null && r.reasons.includes('marked do not reorder'), r);
}
{
  const r = go({ forecast: { per_week: 0.1, rmse: 0.3, confidence: 'low' }, series: ser([3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), position: pos(20) });
  check('dead → reduce', r.action === 'reduce' && r.numbers.health === 'dead' && r.reasons.some((x) => /stop buying/.test(x)), r);
  check('confidence low when forecast low', r.confidence === 'low', r);
}
{
  // limit 42.80 + 28 = 70.80; 100 → 29.2 over
  const r = go({ position: pos(100) });
  check('excess → reduce, pcs over the line', r.action === 'reduce' && r.reasons.some((x) => /29\.2 pcs above/.test(x)), r);
}
check('position 50 → none', go({ position: pos(50) }).action === 'none');
{
  // review 7 d: P = 3, SS = 1.6449 × √(48 + 49) = 16.20, ROP 37.20. 15 on hand + 30 with no ETA = 45 → ok;
  // stockout 22 Dec (no-ETA line not counted), order by 8 Dec ≤ 14 Dec → watch
  const r = go({ position: pos(15, [[30, null]]) }, [...base, ['global', 'review_days', 7]]);
  check('ok but order-by within the review → watch', r.action === 'watch' && r.numbers.rop === 37.2 && r.numbers.order_by === '2026-12-08', r);
}
check('same case without review_days → none (never watch)', go({ position: pos(45) }).action === 'none');

console.log('insufficient data');
{
  const short = POS.build({ partKey: 'P1', asOf, file: { day: '2026-12-07', rows: 100, prevRows: 9000 }, fileRows: [], incoming: [] });
  const r = go({ position: short });
  check('stock unknown → insufficient_data, confidence low', r.action === 'insufficient_data' && r.confidence === 'low', r);
}
check('no forecast, stock 50 → insufficient_data', go({ forecast: null, position: pos(50) }).action === 'insufficient_data');
{
  const r = go({}, base.filter((x) => x[1] !== 'service_level'));
  check('no service level → no SS → no ROP → insufficient_data', r.action === 'insufficient_data' && r.numbers.rop === null && r.reasons.some((x) => /no reorder point/.test(x)) && r.warnings.some((w) => /no service level/.test(w)), r);
}

console.log('sorting');
{
  const list = REC.sortRecs([go({ position: pos(50), partKey: 'A' }), go({ partKey: 'B' }), go({ position: pos(0), partKey: 'C' }), go({ position: pos(100), partKey: 'D' })]);
  check('urgent order, order, reduce, none', list.map((r) => r.action + (r.urgent ? '!' : '')).join(',') === 'order!,order,reduce,none', list.map((r) => r.action));
}
check('nothing customer-facing: no price or cost field', JSON.stringify(go()).match(/price|cost|margin/i) === null);

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
