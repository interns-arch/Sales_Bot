#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M8 — ABC / XYZ / demand pattern. Hand-worked numbers
// and a fake query. No database, portal or WhatsApp.
//
//   npm run test:inv-classify
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const C = require('../src/core/inventoryIntelligence/classify');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 400) : ''));
  }
};
const near = (a, b, e = 1e-4) => a != null && Math.abs(a - b) < e;

(async () => {
  console.log('demand pattern and XYZ (hand-worked)');
  // Every week 10 → mean 10, sd 0: CV 0, ADI 1, CV² 0.
  let d = C.demandClass(Array(8).fill(10));
  check('steady → smooth, X', d.pattern === 'smooth' && d.xyz === 'X' && d.cv === 0 && d.adi === 1 && d.cv2 === 0, d);
  // 8 weeks: 10,0,10,0,10,0,10,0 → ADI 2, non-zero all 10 → CV² 0; whole series mean 5, sd 5 → CV 1.
  d = C.demandClass([10, 0, 10, 0, 10, 0, 10, 0]);
  check('every other week, same size → intermittent, Z (CV 1.0)', d.pattern === 'intermittent' && d.xyz === 'Z' && d.adi === 2 && d.cv2 === 0 && d.cv === 1, d);
  // 2,0,0,0,30,0,0,0 → ADI 4; non-zero 2,30: mean 16, sd 14 → CV² 0.765625.
  d = C.demandClass([2, 0, 0, 0, 30, 0, 0, 0]);
  check('rare and uneven → lumpy', d.pattern === 'lumpy' && near(d.cv2, 0.7656) && d.adi === 4, d);
  // 1,20,1,20,1,20,1,20 → ADI 1; non-zero mean 10.5, sd 9.5 → CV² 0.8186; whole CV 0.9048.
  d = C.demandClass([1, 20, 1, 20, 1, 20, 1, 20]);
  check('every week, very uneven → erratic, Y', d.pattern === 'erratic' && d.xyz === 'Y' && near(d.cv2, 0.8186) && near(d.cv, 0.9048), d);
  check('ADI exactly 1.32 is intermittent side (cut-off belongs to the upper class)', C.demandClass([5, 5, 5, 5, 5, 0, 0, 0], { adiCut: 8 / 5 }).pattern === 'intermittent');
  check('7 weeks → insufficient', C.demandClass(Array(7).fill(3)).pattern === 'insufficient' && C.demandClass(Array(7).fill(3)).xyz === 'insufficient');
  check('one week with demand → insufficient', C.demandClass([0, 0, 0, 9, 0, 0, 0, 0]).pattern === 'insufficient');
  check('no demand → none', C.demandClass(Array(10).fill(0)).pattern === 'none' && C.demandClass([]).xyz === 'none');
  check('negatives and junk read as 0', C.demandClass([-5, 'x', null, 4, 4, 4, 4, 4, 4, 4]).total_demand === 28);
  check('policy changes the cut-off', C.demandClass([10, 0, 10, 0, 10, 0, 10, 0], { adiCut: 3 }).pattern === 'smooth');

  console.log('ABC on demand × MRP');
  const a = C.abc([
    { part_key: 'P1', total: 100, mrp: 70 }, // 7000 → 70 %
    { part_key: 'P2', total: 10, mrp: 150 }, // 1500 → 15 % (cum before 70 %) → A
    { part_key: 'P3', total: 10, mrp: 100 }, // 1000 → cum before 85 % → B
    { part_key: 'P4', total: 5, mrp: 100 }, // 500 → cum before 95 % → C
    { part_key: 'P5', total: 50, mrp: null }, // no MRP
    { part_key: 'P6', total: 0, mrp: 900 }, // no demand
  ]);
  check('Pareto: 80 % crossed by P2 → A, then B, C', a.get('P1').abc === 'A' && a.get('P2').abc === 'A' && a.get('P3').abc === 'B' && a.get('P4').abc === 'C', [...a]);
  check('value and share', a.get('P1').value === 7000 && a.get('P1').value_share === 0.7);
  check('no MRP → unpriced, not guessed', a.get('P5').abc === 'unpriced' && a.get('P5').value === null);
  check('no demand → N', a.get('P6').abc === 'N');
  const tie = C.abc(['F6', 'A1', 'E5', 'B2', 'D4', 'C3'].map((k) => ({ part_key: k, total: 1, mrp: 10 })));
  check('ties ranked by part key (same input → same classes)', ['A1', 'B2', 'C3', 'D4', 'E5'].every((k) => tie.get(k).abc === 'A') && tie.get('F6').abc === 'B', [...tie]);
  check('one priced part → A', C.abc([{ part_key: 'S1', total: 2, mrp: 5 }]).get('S1').abc === 'A');

  console.log('all parts');
  const rows = C.classifyAll(new Map([['B2', Array(8).fill(10)], ['A1', [2, 0, 0, 0, 30, 0, 0, 0]]]), new Map([['B2', 100]]));
  check('sorted, both classes per part', rows.map((r) => r.part_key).join() === 'A1,B2' && rows[1].abc === 'A' && rows[1].xyz === 'X' && rows[0].abc === 'unpriced' && rows[0].pattern === 'lumpy', rows);

  console.log('run (fake query)');
  const sent = [];
  const q = async (sql, params) => {
    sent.push({ sql, params });
    if (/INSERT INTO inv_runs/.test(sql)) return { rows: [{ id: 3 }] };
    if (/min\(week\)/.test(sql)) return { rows: [{ w: '2026-10-26' }] };
    if (/FROM inv_demand_buckets/.test(sql))
      return { rows: [{ part_key: 'P1', week: '2026-11-02', demand: '4' }, { part_key: 'P1', week: '2026-11-16', demand: '4' }, { part_key: 'P2', week: '2026-11-23', demand: '1' }] };
    if (/FROM inv_stock_snapshots/.test(sql)) return { rows: [{ part_key: 'P1', mrp: '120.00' }] };
    return { rows: [], rowCount: 1 };
  };
  const out = await C.run({ query: q, asOf: '2026-12-09T06:00:00Z' });
  const bq = sent.find((x) => /FROM inv_demand_buckets WHERE/.test(x.sql));
  check('series: from capture start to the last complete week', bq.params[0] === '2026-10-26' && bq.params[1] === '2026-11-30', bq.params);
  const ins = JSON.parse(sent.find((x) => /INSERT INTO inv_part_classes/.test(x.sql)).params[1]);
  const p1 = ins.find((r) => r.part_key === 'P1');
  check('6 weeks of history → insufficient, but ABC still made', out.parts === 2 && p1.weeks === 6 && p1.pattern === 'insufficient' && p1.abc === 'A' && p1.value === 960, p1);
  check('no MRP for P2 → unpriced', ins.find((r) => r.part_key === 'P2').abc === 'unpriced');
  check('run counts recorded', sent.some((x) => /UPDATE inv_runs SET status = 'ok'/.test(x.sql) && JSON.parse(x.params[1]).abc.A === 1));

  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
