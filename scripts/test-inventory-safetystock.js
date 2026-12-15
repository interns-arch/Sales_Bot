#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M12 — safety stock. Hand-worked numbers on made-up
// parts and policies. No database, portal or WhatsApp.
//
//   npm run test:inv-safetystock
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const SS = require('../src/core/inventoryIntelligence/safetyStock');
const POL = require('../src/core/inventoryIntelligence/policies');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 400) : ''));
  }
};
const near = (a, b, e = 1e-2) => a != null && Math.abs(a - b) <= e;
const pol = (rows) => POL.latest(rows.map(([scope, key, value, version = 1]) => ({ scope, key, value, version })));
const g95 = pol([['global', 'service_level', 0.95]]);
const base = (over = {}) => ({
  partKey: 'P1',
  forecast: { per_week: 10, rmse: 4 },
  cls: { abc: 'B', xyz: 'X' },
  lead: { mean_days: 14, sd_days: 7 },
  series: [10, 12, 8, 10, 11, 9, 10, 10],
  policies: g95,
  ...over,
});

console.log('z for a service level');
check('z(0.95) = 1.6449', near(SS.zFor(0.95), 1.6449, 1e-4), SS.zFor(0.95));
check('z(0.98) = 2.0537', near(SS.zFor(0.98), 2.0537, 1e-4), SS.zFor(0.98));
check('z(0.99) = 2.3263', near(SS.zFor(0.99), 2.3263, 1e-4), SS.zFor(0.99));
check('z(0.995) = 2.5758 (tail branch)', near(SS.zFor(0.995), 2.5758, 1e-4), SS.zFor(0.995));
check('z(0.5) = 0', near(SS.zFor(0.5), 0, 1e-9), SS.zFor(0.5));
check('z(1) and z(0) → null', SS.zFor(1) === null && SS.zFor(0) === null);

console.log('normal formula');
{
  // P = 2 wk, σd 4, d 10, σL 1 wk → 1.6449 × √(2·16 + 100·1) = 1.6449 × √132 = 18.90
  const r = SS.forPart(base());
  check('SS = 18.90', near(r.ss, 18.9), r);
  check('method normal, σd from forecast', r.method === 'normal' && r.sigma_d_basis === 'forecast_rmse', r);
  check('P = 2, L = 2, σL = 1, R = 0', r.protection_weeks === 2 && r.L_weeks === 2 && r.sigma_L_weeks === 1 && r.review_weeks === 0, r);
  check('lead demand = 20', r.lead_demand_mean === 20, r);
  check('says R = 0 was assumed', r.warnings.some((w) => /review period/.test(w)), r.warnings);
  check('service level scope GLOBAL', r.service_level_scope === 'GLOBAL', r);
}
{
  // review 7 days → P = 3: 1.6449 × √(3·16 + 100) = 1.6449 × √148 = 20.01
  const r = SS.forPart(base({ policies: pol([['global', 'service_level', 0.95], ['global', 'review_days', 7]]) }));
  check('review period adds to P: SS = 20.01', near(r.ss, 20.01) && r.protection_weeks === 3, r);
  check('no R warning when entered', !r.warnings.some((w) => /review period/.test(w)), r.warnings);
}
{
  // σL unknown → 0: 1.6449 × √32 = 9.30
  const r = SS.forPart(base({ lead: { mean_days: 14, sd_days: null } }));
  check('σL unknown: SS = 9.30, said so', near(r.ss, 9.3) && r.warnings.some((w) => /spread unknown/.test(w)), r);
}
{
  // rmse missing → series sd of [10,12,8,10] = 1.633: 1.6449 × √(2·2.667 + 100) = 16.88
  const r = SS.forPart(base({ forecast: { per_week: 10, rmse: null }, series: [10, 12, 8, 10] }));
  check('rmse missing: series sd used, SS = 16.88', near(r.ss, 16.88) && r.sigma_d_basis === 'series_sd' && near(r.sigma_d, 1.63), r);
  check('rmse missing: said so', r.warnings.some((w) => /forecast error unknown/.test(w)), r.warnings);
}
{
  const r = SS.forPart(base({ forecast: { per_week: 10, rmse: null }, series: [10] }));
  check('rmse missing and 1 week: no SS', r.ss === null, r);
}

console.log('nothing assumed');
check('no service level → null', SS.forPart(base({ policies: pol([]) })).ss === null);
check('service level 1 → null', SS.forPart(base({ policies: pol([['global', 'service_level', 1]]) })).ss === null);
check('service level 95 (percent typo) → null', SS.forPart(base({ policies: pol([['global', 'service_level', 95]]) })).ss === null);
check('lead time unknown → null', SS.forPart(base({ lead: { mean_days: null } })).ss === null);
check('no lead object → null', SS.forPart(base({ lead: undefined })).ss === null);
{
  const r = SS.forPart(base({ forecast: { per_week: 0, rmse: 0 }, series: [0, 0, 0, 0, 0, 0, 0, 0] }));
  check('no demand → 0, no_demand', r.ss === 0 && r.method === 'no_demand', r);
}
check('policy as {value: 0.95} accepted', near(SS.forPart(base({ policies: pol([['global', 'service_level', { value: 0.95 }]]) })).ss, 18.9));

console.log('policy scope');
{
  const p = pol([
    ['global', 'service_level', 0.9],
    ['class:A', 'service_level', 0.98],
    ['class:AX', 'service_level', 0.99],
    ['part:P1', 'service_level', 0.97, 1],
  ]);
  const at = (cls, partKey = 'P9') => SS.forPart(base({ partKey, cls, policies: p }));
  check('AX → class:AX 0.99', at({ abc: 'A', xyz: 'X' }).service_level === 0.99);
  check('AY → falls back to class:A 0.98', at({ abc: 'A', xyz: 'Y' }).service_level === 0.98);
  check('CX → global 0.9', at({ abc: 'C', xyz: 'X' }).service_level === 0.9);
  check('part policy beats class', at({ abc: 'A', xyz: 'X' }, 'P1').service_level === 0.97);
}

console.log('bootstrap (Z parts)');
{
  // flat 5 a week, P = 2 → every draw 10, quantile 10, SS = 10 − 5·2 = 0
  const r = SS.forPart(base({ cls: { abc: 'C', xyz: 'Z' }, forecast: { per_week: 5, rmse: 0 }, lead: { mean_days: 14, sd_days: null }, series: Array(10).fill(5) }));
  check('flat series: SS = 0, bootstrap', r.ss === 0 && r.method === 'bootstrap' && r.quantile === 10 && r.draws === 2000, r);
}
{
  // part-week: P = 1.5, flat 4 → 6
  const r = SS.forPart(base({ cls: { abc: 'C', xyz: 'Z' }, forecast: { per_week: 4, rmse: 0 }, lead: { mean_days: 10.5, sd_days: null }, series: Array(10).fill(4) }));
  check('part-week counted: quantile 6', r.quantile === 6 && r.ss === 0, r);
}
{
  const lumpy = [0, 0, 30, 0, 0, 0, 25, 0, 0, 40, 0, 0];
  const ctx = base({ cls: { abc: 'B', xyz: 'Z' }, forecast: { per_week: 7.9, rmse: 12 }, series: lumpy });
  const a = SS.forPart(ctx);
  const b = SS.forPart(ctx);
  check('lumpy: same input → same SS', a.ss === b.ss && a.quantile === b.quantile, [a.ss, b.ss]);
  check('lumpy: SS > 0 and = quantile − d·P', a.ss > 0 && near(a.ss, a.quantile - 7.9 * 2, 0.02), a);
  check('lumpy: quantile ≤ max possible over ~P', a.quantile <= 40 * 5, a.quantile);
  const other = SS.forPart({ ...ctx, partKey: 'P2' });
  check('another part → its own seed', other.method === 'bootstrap', other);
  const hi = SS.forPart({ ...ctx, policies: pol([['global', 'service_level', 0.99]]) });
  check('higher service level → SS not lower', hi.ss >= a.ss, [a.ss, hi.ss]);
}
{
  const r = SS.forPart(base({ cls: { abc: 'B', xyz: 'Z' }, series: [0, 30, 0, 0, 25] }));
  check('Z with 5 weeks → normal + warning', r.method === 'normal' && r.warnings.some((w) => /too few to bootstrap/.test(w)), r);
}
{
  const t = SS.bootstrap([1, 2, 3], 2, 0, { draws: 500, seed: 7 });
  check('bootstrap totals sorted, within 2..6', t.length === 500 && t[0] >= 2 && t[499] <= 6 && t.every((x, i) => i === 0 || t[i - 1] <= x));
  check('quantile nearest rank', SS.quantile([1, 2, 3, 4], 0.5) === 2 && SS.quantile([1, 2, 3, 4], 0.95) === 4 && SS.quantile([1, 2, 3, 4], 0.75) === 3);
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
