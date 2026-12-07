#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M16 — stock health per part. Hand-worked cases on
// made-up parts and policies. No database, portal or WhatsApp.
//
//   npm run test:inv-health
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const H = require('../src/core/inventoryIntelligence/stockHealth');
const POL = require('../src/core/inventoryIntelligence/policies');
const HIST = require('../src/core/inventoryIntelligence/history');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 500) : ''));
  }
};
const pol = (rows) => POL.latest(rows.map(([scope, key, value, version = 1]) => ({ scope, key, value, version })));
const both = pol([['global', 'dead_weeks', 8], ['global', 'excess_weeks', 4]]);
// weekly values, oldest first, ending week of 30 Nov 2026
const ser = (vals) => vals.map((value, i) => ({ week: HIST.addWeeks('2026-11-30', i - vals.length + 1), value }));
const busy = ser([5, 7, 6, 8, 7, 9, 6, 7, 8, 7, 6, 7]);
const run = (over = {}) =>
  H.forPart({
    partKey: 'P1',
    forecast: { per_week: 7 },
    series: busy,
    position: { on_hand: 40, position: 50 },
    reorder: { rop: 19, reorder: false, late: false, stockout_day: '2027-01-12' },
    target: { target: 33 },
    policies: both,
    ...over,
  });

console.log('one status each');
{
  const r = run();
  check('50 vs target 33 + 28 = 61 → ok, 17 over target', r.status === 'ok' && r.over_target_pcs === 17 && r.excess_pcs === null, r);
  check('cover 50 / 7 = 7.14 weeks', r.weeks_of_cover === 7.14, r);
}
{
  const r = run({ position: { on_hand: 60, position: 70 } });
  check('70 > 61 → excess 9', r.status === 'excess' && r.excess_pcs === 9, r);
}
check('position ≤ ROP → reorder', run({ position: { on_hand: 10, position: 15 }, reorder: { rop: 19, reorder: true, late: false } }).status === 'reorder');
{
  const r = run({ position: { on_hand: 2, position: 12 }, reorder: { rop: 19, reorder: true, late: true, stockout_day: '2026-12-09' } });
  check('late → short (beats reorder)', r.status === 'short' && /2026-12-09/.test(r.reasons[0]), r);
}
check('0 on hand, forecast 7 → out', run({ position: { on_hand: 0, position: 20 } }).status === 'out');
{
  // forecast 0 but sold 3 weeks ago, dead_weeks 8
  const r = run({ forecast: { per_week: 0 }, position: { on_hand: 0, position: 0 }, series: ser([0, 0, 0, 0, 0, 0, 0, 0, 4, 0, 0, 0]) });
  check('0 on hand, demand 3 weeks ago → out', r.status === 'out' && r.weeks_since_demand === 3, r);
}
{
  const r = run({ forecast: { per_week: 0 }, position: { on_hand: 0, position: 0 }, series: ser([4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), reorder: { rop: 0, reorder: true } });
  check('0 on hand, last demand 11 weeks ago (dead_weeks 8) → not out', r.status !== 'out', r);
}
check('stock unknown → unknown', run({ position: { on_hand: null, position: null } }).status === 'unknown');
check('stock known, no forecast, not dead → unknown', run({ forecast: null }).status === 'unknown');

console.log('dead');
{
  // demand in week 4 of 16, then 12 quiet weeks
  const r = run({ forecast: { per_week: 0.3 }, series: ser([2, 1, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), position: { on_hand: 5, position: 5 } });
  check('5 on hand, 12 quiet weeks ≥ 8 → dead', r.status === 'dead' && r.weeks_since_demand === 12 && r.last_demand_week === '2026-09-07', r);
}
{
  const r = run({ forecast: null, series: ser(Array(10).fill(0)), position: { on_hand: 5, position: 5 } });
  check('never sold in 10 weeks → dead even without forecast', r.status === 'dead' && r.last_demand_week === null, r);
}
{
  const r = run({ forecast: { per_week: 0 }, series: ser(Array(6).fill(0)), position: { on_hand: 5, position: 5 } });
  check('only 6 weeks of history → not dead, said so', r.status !== 'dead' && r.warnings.some((w) => /only 6 weeks/.test(w)), r);
}
{
  const r = run({ forecast: { per_week: 0.3 }, series: ser([2, 1, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0]), position: { on_hand: 5, position: 5 }, policies: pol([]) });
  check('no dead_weeks entered → not dead, said so', r.status !== 'dead' && r.warnings.some((w) => /no dead_weeks/.test(w)), r);
}
{
  const r = run({ position: { on_hand: 60, position: 70 }, policies: pol([['global', 'dead_weeks', 8]]) });
  check('no excess_weeks → ok, 37 over target shown', r.status === 'ok' && r.over_target_pcs === 37 && r.warnings.some((w) => /no excess_weeks/.test(w)), r);
}
{
  const r = run({ policies: pol([['global', 'dead_weeks', 'x'], ['global', 'excess_weeks', 4]]) });
  check('bad dead_weeks ignored, said so', r.warnings.some((w) => /dead_weeks.*ignored/.test(w)), r.warnings);
}
{
  const r = run({ position: { on_hand: 60, position: 70 }, policies: pol([['global', 'dead_weeks', 8], ['global', 'excess_weeks', 4], ['class:C', 'excess_weeks', 12]]), cls: { abc: 'C', xyz: 'Z' } });
  check('class C excess_weeks 12 → 70 ≤ 117, ok', r.status === 'ok', r);
}

console.log('summary');
{
  const s = H.summary([run(), run({ position: { on_hand: 60, position: 70 } }), run({ position: { on_hand: 0, position: 20 } }), run({ position: { on_hand: null, position: null } })]);
  check('counts and pcs by status', s.total === 4 && s.counts.ok === 1 && s.counts.excess === 1 && s.counts.out === 1 && s.counts.unknown === 1 && s.pcs.ok === 40 && s.pcs.excess === 60, s);
}
check('quietWeeks', H.quietWeeks(ser([1, 0, 0])).weeks === 2 && H.quietWeeks([]).weeks === 0);

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
