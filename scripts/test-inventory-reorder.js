#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M13 — reorder point and stockout date. Hand-worked
// numbers on made-up parts. No database, portal or WhatsApp.
//
//   npm run test:inv-reorder
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const R = require('../src/core/inventoryIntelligence/reorder');
const POS = require('../src/core/inventoryIntelligence/position');
const SS = require('../src/core/inventoryIntelligence/safetyStock');
const POL = require('../src/core/inventoryIntelligence/policies');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 500) : ''));
  }
};

const asOf = '2026-12-07T06:00:00Z'; // 7 Dec IST
const file = { day: '2026-12-07', rows: 9000, prevRows: 9000 };
const pos = (onHand, incoming = []) =>
  POS.build({ partKey: 'P1', asOf, file, fileRows: onHand == null ? [] : [{ warehouse: 'BIJWASAN WAREHOUSE', on_hand: onHand }], incoming: incoming.map(([qty, eta], i) => ({ po_no: 'PO' + i, remaining_qty: qty, eta })) });
const run = (over = {}) =>
  R.forPart({
    partKey: 'P1',
    asOf,
    forecast: { per_week: 7 }, // 1 a day
    position: pos(10, [[5, '2026-12-10']]),
    lead: { mean_days: 14, covers: 'order_to_receipt' },
    safety: { ss: 5, protection_weeks: 2 },
    ...over,
  });

console.log('reorder point');
{
  // ROP = 7 × 2 + 5 = 19; position 10 + 5 = 15 ≤ 19 → reorder, 4 below
  const r = run();
  check('ROP = 19', r.rop === 19, r);
  check('position 15 → reorder, gap 4', r.position === 15 && r.reorder === true && r.gap === 4, r);
}
{
  const r = run({ position: pos(30) });
  check('position 30 > 19 → no reorder, gap −11', r.reorder === false && r.gap === -11, r);
}
check('position = ROP → reorder', run({ position: pos(19) }).reorder === true);
{
  const r = run({ safety: { ss: null, protection_weeks: 2 } });
  check('no SS → no ROP, no reorder call, said so', r.rop === null && r.reorder === null && r.warnings.some((w) => /no reorder point/.test(w)), r);
  check('no SS → stockout date still given', r.stockout_day === '2026-12-22', r);
}
{
  const short = POS.build({ partKey: 'P1', asOf, file: { day: '2026-12-07', rows: 100, prevRows: 9000 }, fileRows: [], incoming: [] });
  const r = run({ position: short });
  check('stock unknown (short file) → nothing', r.position === null && r.reorder === null && r.stockout_day === null, r);
}

console.log('stockout date');
{
  // 10 on hand, 1/day; 3 days to 10 Dec → 7 left, +5 = 12 → 12 more days → 22 Dec
  const r = run();
  check('arrival in time: stockout 22 Dec (15 days)', r.stockout_day === '2026-12-22' && r.stockout_in_days === 15, r);
  check('days of cover (on hand only) = 10', r.days_of_cover === 10, r);
  check('order by 22 Dec − 14 = 8 Dec, not late', r.order_by === '2026-12-08' && r.late === false, r);
}
{
  // 2 on hand, line lands 10 Dec: empty first → stockout 9 Dec
  const r = run({ position: pos(2, [[10, '2026-12-10']]) });
  check('empty before arrival: stockout 9 Dec', r.stockout_day === '2026-12-09' && r.stockout_in_days === 2, r);
  check('order-by 25 Nov → late, said so', r.order_by === '2026-11-25' && r.late === true && r.warnings.some((w) => /after the stockout/.test(w)), r);
}
{
  // 3 on hand, line lands 10 Dec exactly when stock hits 0 → stockout that day
  const r = run({ position: pos(3, [[10, '2026-12-10']]) });
  check('line landing the day stock hits 0 is too late: 10 Dec', r.stockout_day === '2026-12-10', r);
}
{
  // two lines, out of order in input: 5 on hand; 9 Dec +4 (3 left → 7); 12 Dec +6 (4 left → 10) → 22 Dec
  const r = run({ position: pos(5, [[6, '2026-12-12'], [4, '2026-12-09']]) });
  check('two arrivals in ETA order: 22 Dec', r.stockout_day === '2026-12-22', r);
}
{
  // overdue 100 pcs ignored for the date, but in the position
  const r = run({ position: pos(10, [[100, '2026-12-01']]) });
  check('overdue not counted: stockout 17 Dec', r.stockout_day === '2026-12-17', r);
  check('overdue still in position (110)', r.position === 110 && r.reorder === false, r);
  check('said so', r.warnings.some((w) => /past ETA or without one/.test(w)), r.warnings);
}
{
  const r = run({ position: pos(10, [[50, null]]) });
  check('no-ETA line not counted: 17 Dec', r.stockout_day === '2026-12-17', r);
}
{
  const r = run({ position: pos(0) });
  check('nothing on hand → stockout today', r.stockout_day === '2026-12-07' && r.stockout_in_days === 0 && r.days_of_cover === 0, r);
}
{
  // 10 a week = 1.4286/day, 10 on hand → 7 days → 14 Dec
  const r = run({ forecast: { per_week: 10 }, position: pos(10) });
  check('fractional daily demand: 14 Dec', r.stockout_day === '2026-12-14', r);
}
{
  const r = run({ forecast: { per_week: 0 } });
  check('no demand → no stockout date, said so', r.stockout_day === null && r.warnings.some((w) => /no forecast demand/.test(w)), r);
}
{
  const r = run({ lead: { mean_days: null } });
  check('lead unknown → no order-by date', r.order_by === null && r.stockout_day === '2026-12-22' && r.warnings.some((w) => /no order-by/.test(w)), r);
}
{
  const r = run({ lead: { mean_days: 10.5, covers: 'dispatch_to_receipt' } });
  check('lead 10.5 days → order by 11 Dec, transit warning', r.order_by === '2026-12-11' && r.warnings.some((w) => /transit only/.test(w)), r);
}

console.log('M10 → M12 → M13 together');
{
  const policies = POL.latest([{ scope: 'global', key: 'service_level', version: 1, value: 0.95 }, { scope: 'global', key: 'review_days', version: 1, value: 7 }]);
  const lead = { mean_days: 14, sd_days: 7, covers: 'order_to_receipt' };
  const forecast = { per_week: 10, rmse: 4 };
  const safety = SS.forPart({ partKey: 'P1', forecast, cls: { abc: 'A', xyz: 'X' }, lead, series: [10, 10, 10, 10], policies });
  // SS = 1.6449 × √(3·16 + 100·1) = 20.01; ROP = 10 × 3 + 20.01 = 50.01
  const r = R.forPart({ partKey: 'P1', asOf, forecast, position: pos(40, [[20, '2026-12-20']]), lead, safety });
  check('ROP = 50.01, position 60 → no reorder', r.rop === 50.01 && r.reorder === false, r);
  // 40 / 1.4286 = 28 days → 4 Jan (20 pcs land 20 Dec: 13 days → 21.43 left + 20 = 41.43 → 29 days → 18 Jan)
  check('stockout 18 Jan', r.stockout_day === '2027-01-18', r);
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
