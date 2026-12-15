#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M14 — target stock (order-up-to level). Hand-worked
// numbers on made-up parts and policies. No database, portal or WhatsApp.
//
//   npm run test:inv-target
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const T = require('../src/core/inventoryIntelligence/targetStock');
const R = require('../src/core/inventoryIntelligence/reorder');
const POS = require('../src/core/inventoryIntelligence/position');
const POL = require('../src/core/inventoryIntelligence/policies');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 500) : ''));
  }
};
const pol = (rows) => POL.latest(rows.map(([scope, key, value, version = 1]) => ({ scope, key, value, version })));
// M13 result stand-in: ROP 19, d 7/wk, position 15 → reorder
const ro = (over = {}) => ({ rop: 19, position: 15, reorder: true, ...over });
const run = (policies, over = {}) => T.forPart({ partKey: 'P1', forecast: { per_week: 7 }, reorder: ro(), policies: pol(policies), cls: { abc: 'B', xyz: 'X' }, ...over });

console.log('target level');
{
  const r = run([]);
  check('no cover: S = ROP 19, qty 4', r.target === 19 && r.raw_qty === 4 && r.cover_weeks === 0, r);
  check('no cover: said so', r.warnings.some((w) => /no order cover/.test(w)), r.warnings);
}
{
  // 19 + 7 × 2 = 33 → 33 − 15 = 18
  const r = run([['global', 'order_cover_weeks', 2]]);
  check('cover 2 wk: S = 33, qty 18', r.target === 33 && r.raw_qty === 18 && r.qty_if_now === 18, r);
  check('basis names the scope', /2 weeks of demand \(GLOBAL\)/.test(r.target_basis.join(' ')), r.target_basis);
}
{
  const r = run([['global', 'min_stock', 25]]);
  check('min_stock 25 lifts S: qty 10', r.target === 25 && r.raw_qty === 10, r);
}
{
  // 19 + 28 = 47, cap max(19, 7 × 3 = 21) = 21 → qty 6
  const r = run([['global', 'order_cover_weeks', 4], ['global', 'max_cover_weeks', 3]]);
  check('max cover 3 wk caps S at 21: qty 6', r.target === 21 && r.raw_qty === 6, r);
}
{
  // cap = max(19, 7) = 19 → never below ROP
  const r = run([['global', 'order_cover_weeks', 2], ['global', 'max_cover_weeks', 1]]);
  check('cap below ROP → S = ROP 19', r.target === 19 && /not below ROP/.test(r.target_basis.join(' ')), r);
}
{
  const r = run([['global', 'order_cover_weeks', 4], ['class:A', 'order_cover_weeks', 1]], { cls: { abc: 'A', xyz: 'X' } });
  check('class A policy wins over global: S = 26', r.target === 26 && r.cover_weeks === 1, r);
}
{
  const r = run([['global', 'order_cover_weeks', -1]]);
  check('bad policy ignored, said so', r.target === 19 && r.warnings.some((w) => /not a number/.test(w)), r);
}
{
  const r = run([['global', 'order_cover_weeks', { value: 2 }]]);
  check('policy as {value} accepted', r.target === 33, r);
}

console.log('quantity');
{
  const r = run([['global', 'order_cover_weeks', 2]], { reorder: ro({ position: 30, reorder: false }) });
  check('not at ROP: raw 0, qty if now 3, 3 under target', r.raw_qty === 0 && r.qty_if_now === 3 && r.over_target === -3, r);
}
{
  const r = run([], { reorder: ro({ position: 40, reorder: false }) });
  check('above target: qty if now 0, 21 over', r.qty_if_now === 0 && r.over_target === 21, r);
}
{
  const r = run([], { reorder: ro({ rop: 50.01, position: 40 }) });
  check('fraction rounded up: 10.01 → 11', r.raw_qty === 11, r);
}
{
  const r = run([], { reorder: ro({ position: 19 }) });
  check('exactly at ROP = target: nothing, said so', r.raw_qty === 0 && r.warnings.some((w) => /already at target/.test(w)), r);
}

console.log('nothing assumed');
{
  const r = run([['global', 'order_cover_weeks', 2]], { reorder: ro({ rop: null, reorder: null }) });
  check('no ROP → no target', r.target === null && r.raw_qty === null && r.warnings.some((w) => /no target/.test(w)), r);
}
{
  const r = run([['global', 'order_cover_weeks', 2]], { reorder: ro({ position: null, reorder: null }) });
  check('stock unknown → target 33, no qty', r.target === 33 && r.raw_qty === null && r.qty_if_now === null, r);
}
{
  // no demand, ROP = SS 5, min_stock 2 → S 5; max cover ignored with d 0
  const r = run([['global', 'min_stock', 2], ['global', 'max_cover_weeks', 1]], { forecast: { per_week: 0 }, reorder: ro({ rop: 5, position: 0 }) });
  check('no demand: S = ROP 5, qty 5', r.target === 5 && r.raw_qty === 5, r);
}

console.log('M10 → M13 → M14 together');
{
  const asOf = '2026-12-07T06:00:00Z';
  const position = POS.build({ partKey: 'P1', asOf, file: { day: '2026-12-07', rows: 9000, prevRows: 9000 }, fileRows: [{ warehouse: 'BIJWASAN WAREHOUSE', on_hand: 10 }], incoming: [{ po_no: 'A', remaining_qty: 5, eta: '2026-12-10' }] });
  const reorder = R.forPart({ partKey: 'P1', asOf, forecast: { per_week: 7 }, position, lead: { mean_days: 14 }, safety: { ss: 5, protection_weeks: 2 } });
  const r = T.forPart({ partKey: 'P1', forecast: { per_week: 7 }, reorder, policies: pol([['global', 'order_cover_weeks', 2]]) });
  check('position 15, ROP 19 → S 33, order 18', reorder.reorder === true && r.target === 33 && r.raw_qty === 18, [reorder.rop, r]);
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
