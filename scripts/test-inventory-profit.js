#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M18 — the money check. Made-up TEST parts and made-up
// costs, hand-worked numbers, fake database. No portal, WhatsApp, Gemini or real database.
//
//   npm run test:inv-profit
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) delete process.env[k];
delete process.env.INVENTORY_INTELLIGENCE_ENABLED;
delete process.env.INVENTORY_COST_CAPTURE_ENABLED;
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const P = require('../src/core/inventoryIntelligence/profit');
const C = require('../src/core/inventoryIntelligence/costs');
const POL = require('../src/core/inventoryIntelligence/policies');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 600) : ''));
  }
};
const ALL = { landed_cost_pct: 2, holding_cost_pct: 10, capital_cost_pct: 12, obsolescence_pct: 3, emergency_cost_pct: 15, min_margin_pct: 20 };
const NONE = { landed_cost_pct: null, holding_cost_pct: null, capital_cost_pct: null, obsolescence_pct: null, emergency_cost_pct: null, min_margin_pct: null };

(async () => {
  console.log('one line, worked by hand');
  {
    // cost 100, landed +2% = 102; 20 pcs = 2,040; sold at 150 → margin 48/150 = 32%; contribution 20 × 48 = 960
    // 10 a week → 2 weeks of cover; carrying = 2,040/2 × 25% × 2/52 = 9.81; net 950.19; urgent: +15% = 306
    const l = P.line({ rec_qty: 20, urgent: true, numbers: { d_per_week: 10 } }, { unit_cost: 100, source: 'portal', day: '2026-12-05' }, { rate: 150, qty: 40 }, ALL);
    const x = l.numbers;
    check('landed, order value, margin, contribution', x.landed === 102 && x.order_value === 2040 && x.margin_pct === 32 && x.contribution === 960, x);
    check('cover, carrying, net, emergency extra', x.cover_weeks === 2 && x.carrying === 9.81 && x.net === 950.19 && x.emergency_extra === 306, x);
    check('no flags, no warnings when everything is entered', l.flags.length === 0 && l.warnings.length === 0, l);
  }
  {
    const l = P.line({ rec_qty: 10, urgent: false, numbers: { d_per_week: 5 } }, { unit_cost: 90, source: 'entered' }, { rate: 100, qty: 3 }, ALL);
    // landed 91.8 → margin 8.2% < 20 → low_margin; not urgent → no emergency figure
    check('margin under the minimum → low_margin; not urgent → no emergency figure', l.flags.join() === 'low_margin' && l.numbers.margin_pct === 8.2 && l.numbers.emergency_extra === null, l);
  }
  {
    const l = P.line({ rec_qty: 10, numbers: { d_per_week: 1 } }, { unit_cost: 120, source: 'portal' }, { rate: 100, qty: 3 }, ALL);
    check('sold below cost → loss, low_margin, net_negative', ['loss', 'low_margin', 'net_negative'].every((f) => l.flags.includes(f)), l.flags);
  }
  {
    const l = P.line({ rec_qty: 10, numbers: { d_per_week: 5 } }, { unit_cost: 100, source: 'portal' }, { rate: 150, qty: 3 }, NONE);
    check('nothing entered: purchase cost only, no carrying added, each gap named', l.numbers.landed === 100 && l.numbers.carrying === 0 && l.numbers.net === 500 && l.warnings.some((w) => /landed cost % not entered/.test(w)) && l.warnings.some((w) => /holding cost %, capital cost %, obsolescence % not entered/.test(w)) && l.warnings.some((w) => /minimum margin % not entered/.test(w)), l);
  }
  {
    const l = P.line({ rec_qty: 10, numbers: { d_per_week: 5 } }, null, null, ALL);
    check('no cost, never sold → nothing made up', l.flags.join() === 'no_cost,no_price' && l.numbers.order_value === null && l.numbers.margin_pct === null && l.numbers.net === null, l);
    const k = P.line({ rec_qty: 10, numbers: { d_per_week: 0 } }, { unit_cost: 10 }, { rate: 20, qty: 1 }, ALL);
    check('no demand rate → carrying unknown, said so', k.numbers.carrying === null && k.warnings.some((w) => /carrying cost unknown/.test(w)), k);
  }

  console.log('budget');
  {
    const L = (id, value, net, urgent = false) => ({ id, numbers: { order_value: value, net, urgent } });
    const lines = [L('a', 5000, 500), L('b', 3000, 900), L('c', 4000, 100, true), L('d', 1500, 10), { id: 'e', numbers: { order_value: null, net: null } }];
    const s = P.budget(lines, 9000);
    // urgent c (4,000) first → 5,000 left; b (net/₹ 0.30) 3,000 → 2,000 left; a (0.10) 5,000 does not fit; d (0.0067) 1,500 fits
    check('urgent first, then most net per rupee; a smaller later line still fits', s.get('c') === 'in_budget' && s.get('b') === 'in_budget' && s.get('a') === 'over_budget' && s.get('d') === 'in_budget', [...s]);
    check('no cost → not_costed', s.get('e') === 'not_costed');
    const n = P.budget(lines, null);
    check('no budget entered → no_budget', n.get('a') === 'no_budget' && n.get('e') === 'not_costed');
  }

  console.log('cost from the portal answer');
  {
    const rows = [
      { part_no: 'TEST-3001', allocations: [{ qty: 3, base_price: 100 }, { qty: 1, base_price: 120 }] },
      { part_no: 'TEST3002', allocations: [{ qty: 0, base_price: 80 }, { qty: 0, base_price: 90 }] },
      { part_no: 'TEST3003', allocations: [{ qty: 2 }] },
      { part_no: 'TEST3004', base_price: 55, allocations: [] },
    ];
    const got = C.fromRows(rows);
    // (3×100 + 1×120) / 4 = 105; no qty → the highest; none → left out
    check('qty-weighted base_price, highest when no qty, none → nothing', JSON.stringify(got) === JSON.stringify([{ part_key: 'TEST3001', unit_cost: 105 }, { part_key: 'TEST3002', unit_cost: 90 }, { part_key: 'TEST3004', unit_cost: 55 }]), got);
    C._reset();
    check('hook: switched off → nothing kept', C.seen(rows) === 0 && C.stats().inQueue === 0);
    process.env.INVENTORY_INTELLIGENCE_ENABLED = 'on';
    process.env.INVENTORY_COST_CAPTURE_ENABLED = 'on';
    check('hook: on → one per part per day', C.seen(rows) === 3 && C.seen(rows) === 3 && C.stats().inQueue === 3);
    check('hook never throws on rubbish', C.seen(null) === 0 && C.seen([{ part_no: null }, 5, 'x']) === 0);
    const written = [];
    C._setQuery(async (sql, p) => {
      written.push(...JSON.parse(p[0]));
      return { rowCount: JSON.parse(p[0]).length };
    });
    await C.drain();
    check('drain writes the day rows, seen twice', written.length === 3 && written.every((w) => w.seen_n === 2), written);
    C._reset();
    C._setQuery(null);
  }
  {
    const pol = POL.latest([{ scope: 'part:TEST3001', key: 'unit_cost', version: 1, value: 99 }, { scope: 'brand:TESTBRAND', key: 'unit_cost', version: 1, value: 40 }]);
    const q = async () => ({ rows: [{ part_key: 'TEST3001', unit_cost: '105', day: '2026-12-05' }, { part_key: 'TEST3002', unit_cost: '90', day: '2026-12-04' }] });
    const m = await C.latest(q, [{ part_key: 'TEST3001' }, { part_key: 'TEST3002' }, { part_key: 'TEST3005', brand: 'TESTBRAND' }, { part_key: 'TEST3006' }], pol);
    check('a cost a person entered wins; else the newest portal cost; brand-level cost applies', m.get('TEST3001').unit_cost === 99 && m.get('TEST3001').source === 'entered' && m.get('TEST3002').source === 'portal' && m.get('TEST3002').day === '2026-12-04' && m.get('TEST3005').unit_cost === 40 && !m.has('TEST3006'), [...m]);
  }

  console.log('run (fake database)');
  {
    const inserted = [];
    const runs = [];
    const q = async (sql, p) => {
      if (/kind = 'recommend'/.test(sql)) return { rows: [{ id: 9, started_at: '2026-12-07T06:00:00Z' }] };
      if (/INSERT INTO inv_runs/.test(sql)) return { rows: [{ id: 20 }] };
      if (/UPDATE inv_runs/.test(sql)) return runs.push(p) && { rows: [] };
      if (/FROM inv_recommendations/.test(sql))
        return {
          rows: [
            { id: 1, part_key: 'TEST3001', rec_qty: '20', numbers: { d_per_week: 10, urgent: true }, inputs: { supplier: null, class: { abc: 'A', xyz: 'X' } }, brand: 'TESTBRAND' },
            { id: 2, part_key: 'TEST3006', rec_qty: '5', numbers: { d_per_week: 1 }, inputs: {}, brand: null },
          ],
        };
      if (/FROM inv_policies/.test(sql)) return { rows: [{ scope: 'global', key: 'purchase_budget', version: 1, value: 1000 }, { scope: 'class:A', key: 'landed_cost_pct', version: 1, value: 2 }] };
      if (/FROM inv_part_costs/.test(sql)) return { rows: [{ part_key: 'TEST3001', unit_cost: '100', day: '2026-12-05' }] };
      if (/FROM inv_demand_events/.test(sql)) return { rows: [{ part_key: 'TEST3001', rate: '150', qty: '40' }] };
      if (/INSERT INTO inv_profit/.test(sql)) return inserted.push(...JSON.parse(p[1])) && { rowCount: 2 };
      return { rows: [] };
    };
    const r = await P.run({ query: q, asOf: Date.parse('2026-12-07T08:00:00Z') });
    const a = inserted.find((x) => x.part_key === 'TEST3001');
    const b = inserted.find((x) => x.part_key === 'TEST3006');
    check('class AX falls back to class A settings (landed 2%)', a && a.numbers.landed === 102, a);
    check('2,040 does not fit a ₹1,000 budget → over_budget; no cost → not_costed', a.budget_status === 'over_budget' && b.budget_status === 'not_costed', inserted.map((x) => x.budget_status));
    check('run row: counts only, no money', r.lines === 2 && r.over_budget === 1 && r.not_costed === 1 && !/order_value|2040|unit_cost|margin/.test(JSON.stringify(runs[0])), runs[0]);
    const none = await P.run({ query: async (sql) => (/kind = 'recommend'/.test(sql) ? { rows: [] } : { rows: [] }) });
    check('no plan yet → skipped', none.skipped === 'no plan yet');
  }

  console.log('kept away from staff and customers');
  {
    const fs = require('fs');
    const path = require('path');
    const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    check('staff WhatsApp tools and the staff PDF never read costs', !/inv_profit|inv_part_costs|unit_cost|profit'\)|costs'\)/.test(src('src/core/inventoryIntelligence/tools.js')) && !/inv_profit|inv_part_costs|unit_cost/.test(src('src/core/inventoryIntelligence/reports.js')));
    check('customer bot never loads profit or costs', !/inventoryIntelligence\/(profit|costs)/.test(src('src/bots/customerBot.js')));
    const routes = src('src/console/inventoryRoutes.js');
    check('every money route is Super Admin only', ["'/api/inventory/profit'", "'/api/inventory/money-settings'"].every((r) => routes.split(r).slice(1).every((after) => /^\s*,\s*guard,\s*on,\s*requireSuper,/.test(after))));
  }

  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
