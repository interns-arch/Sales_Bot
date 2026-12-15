#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M15 — purchase quantity (MOQ, pack, flags). Hand-
// worked numbers on made-up parts and policies. No database, portal or WhatsApp.
//
//   npm run test:inv-purchaseqty
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const Q = require('../src/core/inventoryIntelligence/purchaseQty');
const T = require('../src/core/inventoryIntelligence/targetStock');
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
// M14 stand-in: raw 18 at position 15, d 7
const run = (policies, over = {}) => Q.forPart({ partKey: 'P1', supplier: 'ACME', forecast: { per_week: 7 }, target: { raw_qty: 18, position: 15 }, policies: pol(policies), cls: { abc: 'B', xyz: 'X' }, ...over });

console.log('rounding');
{
  const r = run([]);
  check('nothing entered: 18 kept', r.qty === 18 && r.rounded_by === 0, r);
  check('says no MOQ and no pack', r.warnings.some((w) => /no MOQ/.test(w)) && r.warnings.some((w) => /no pack/.test(w)), r.warnings);
}
{
  const r = run([['global', 'moq', 25]]);
  check('MOQ 25: 25, +7, share 0.39', r.qty === 25 && r.rounded_by === 7 && r.round_share === 0.39, r);
}
check('MOQ 10 below raw: 18', run([['global', 'moq', 10]]).qty === 18);
check('pack 10: 20', run([['global', 'pack_size', 10]]).qty === 20);
check('pack 6: 18 already whole', run([['global', 'pack_size', 6]]).qty === 18);
{
  const r = run([['global', 'moq', 25], ['global', 'pack_size', 10]]);
  check('MOQ 25 then pack 10: 30', r.qty === 30 && r.steps.length === 3, r);
}
check('MOQ 12, pack 5: 20', run([['global', 'moq', 12], ['global', 'pack_size', 5]]).qty === 20);
{
  // 30 / 7 = 4.29 weeks; (15 + 30) / 7 = 6.43
  const r = run([['global', 'moq', 30]]);
  check('adds 4.29 wk, cover after 6.43 wk', r.adds_weeks === 4.29 && r.cover_after_weeks === 6.43, r);
}

console.log('flags');
{
  const r = run([['global', 'moq', 30], ['global', 'max_round_up_share', 0.5]]);
  check('+12 on 18 (67 %) > 50 % → heavy_round_up', r.flags.includes('heavy_round_up') && r.warnings.some((w) => /67 %/.test(w)), r);
}
check('+7 on 18 (39 %) ≤ 50 % → no flag', run([['global', 'moq', 25], ['global', 'max_round_up_share', 0.5]]).flags.length === 0);
{
  const r = run([['part:P1', 'do_not_reorder', true], ['global', 'moq', 25]]);
  check('do_not_reorder → 0, flagged', r.qty === 0 && r.flags.includes('do_not_reorder'), r);
}
check('do_not_reorder false → ordered', run([['part:P1', 'do_not_reorder', false]]).qty === 18);
{
  const r = run([], { forecast: { per_week: 0 } });
  check('no demand (min_stock order) → flagged', r.qty === 18 && r.flags.includes('no_forecast_demand') && r.adds_weeks === null, r);
}

console.log('bad or scoped policies');
{
  const r = run([['global', 'pack_size', 2.5]]);
  check('pack 2.5 ignored, said so', r.qty === 18 && r.warnings.some((w) => /pack_size.*whole number/.test(w)), r);
}
check('pack 0 ignored', run([['global', 'pack_size', 0]]).qty === 18);
check('supplier MOQ beats global', run([['global', 'moq', 20], ['supplier:ACME', 'moq', 50]]).qty === 50);
check('part pack beats supplier', run([['supplier:ACME', 'pack_size', 10], ['part:P1', 'pack_size', 4]]).qty === 20);
check('policy as {value}', run([['global', 'moq', { value: 25 }]]).qty === 25);

console.log('nothing assumed');
{
  const r = run([['global', 'moq', 25]], { target: { raw_qty: 0, position: 30 } });
  check('raw 0 → 0, MOQ not applied', r.qty === 0 && r.warnings.length === 0, r);
}
{
  const r = run([['global', 'moq', 25]], { target: { raw_qty: null } });
  check('raw unknown → no qty', r.qty === null && r.warnings.some((w) => /no raw quantity/.test(w)), r);
}

console.log('per supplier');
{
  const g = Q.bySupplier([
    run([['global', 'moq', 25]]), // ACME 25
    run([['global', 'moq', 30], ['global', 'max_round_up_share', 0.5]], { partKey: 'P2' }), // ACME 30 flagged
    run([], { partKey: 'P3', supplier: 'BOSCO' }), // BOSCO 18
    run([], { partKey: 'P4', supplier: null }), // unknown 18
    run([], { partKey: 'P5', target: { raw_qty: 0 } }), // left out
  ]);
  check('ACME 2 lines 55 pcs 1 flagged, first', g[0].supplier === 'ACME' && g[0].lines === 2 && g[0].pcs === 55 && g[0].flagged === 1, g);
  check('3 groups, unknown supplier named', g.length === 3 && g.some((x) => x.supplier === '(supplier unknown)'), g);
}

console.log('M14 → M15 together');
{
  const policies = pol([['global', 'order_cover_weeks', 2], ['global', 'pack_size', 10]]);
  const target = T.forPart({ partKey: 'P1', forecast: { per_week: 7 }, reorder: { rop: 19, position: 15, reorder: true }, policies });
  const r = Q.forPart({ partKey: 'P1', forecast: { per_week: 7 }, target, policies });
  check('S 33 → raw 18 → pack 10 → 20', target.raw_qty === 18 && r.qty === 20 && r.cover_after_weeks === 5, r);
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
