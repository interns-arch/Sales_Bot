#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M24 — how the plan did. Made-up TEST parts, hand
// worked numbers, a fake database. No portal, WhatsApp, Gemini or real database.
//
//   npm run test:inv-evaluate
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) delete process.env[k];
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const E = require('../src/core/inventoryIntelligence/evaluate');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 500) : ''));
  }
};
const map = (o) => new Map(Object.entries(o).map(([k, v]) => [k, v instanceof Map ? v : new Map(Object.entries(v))]));

(async () => {
  console.log('forecast vs actual pairs');
  {
    // TEST1001: forecast 10/wk made in week 2026-11-02, replaced by 6/wk in week 2026-11-16.
    // TEST1002: forecast 4/wk, sold nothing in two of the weeks (no bucket → 0).
    const fc = [
      { id: 1, part_key: 'TEST1001', made_week: '2026-11-02', per_week: 10 },
      { id: 2, part_key: 'TEST1001', made_week: '2026-11-16', per_week: 6 },
      { id: 3, part_key: 'TEST1002', made_week: '2026-11-02', per_week: 4 },
      { id: 4, part_key: 'TEST1003', made_week: '2026-11-02', per_week: null },
    ];
    const demand = map({ TEST1001: { '2026-11-02': 8, '2026-11-09': 12, '2026-11-16': 6, '2026-11-23': 3 }, TEST1002: { '2026-11-09': 2 } });
    const p = E.pairs(fc, demand, '2026-11-02', '2026-11-23');
    const of = (k) => p.filter((x) => x.part_key === k).map((x) => `${x.forecast_id}:${x.week}:${x.forecast}/${x.actual}`);
    check('each forecast speaks until the next one', of('TEST1001').join() === '1:2026-11-02:10/8,1:2026-11-09:10/12,2:2026-11-16:6/6,2:2026-11-23:6/3', of('TEST1001'));
    check('no bucket that week → sold 0; no per_week → no pairs', of('TEST1002').join() === '3:2026-11-02:4/0,3:2026-11-09:4/2,3:2026-11-16:4/0,3:2026-11-23:4/0' && of('TEST1003').length === 0, of('TEST1002'));
    // Σ|f−a| = 2+2+0+3 + 4+2+4+4 = 21; Σa = 29+2 = 31; Σf = 32+16 = 48; 8 part-weeks
    const a = E.accuracy(p);
    check('accuracy: MAE 21/8, WAPE 21/31, bias (48−31)/31', a.weeks === 8 && a.parts === 2 && a.mae === 2.625 && a.wape === 0.6774 && a.bias === 0.5484 && a.forecast === 48 && a.actual === 31, a);
    const z = E.accuracy([{ part_key: 'X', forecast: 3, actual: 0 }]);
    check('nothing sold → WAPE and bias empty, never ÷0', z.wape === null && z.bias === null && z.mae === 3, z);
    check('no weeks → all empty', E.accuracy([]).mae === null && E.accuracy([]).weeks === 0);
    const two = E.pairs([{ id: 5, part_key: 'TEST1004', made_week: '2026-11-02', per_week: 1 }, { id: 6, part_key: 'TEST1004', made_week: '2026-11-02', per_week: 2 }], new Map(), '2026-11-02', '2026-11-02');
    check('two forecasts the same week → the later one', two.length === 1 && two[0].forecast_id === 6, two);
    const before = E.pairs([{ id: 7, part_key: 'TEST1005', made_week: '2026-10-19', per_week: 1 }], new Map(), '2026-11-02', '2026-11-09');
    check('a forecast made before the window counts from the window', before.map((x) => x.week).join() === '2026-11-02,2026-11-09', before);
  }

  console.log('stockouts');
  {
    const files = [
      { day: '2026-12-01', rows: 100 },
      { day: '2026-12-02', rows: 98 },
      { day: '2026-12-03', rows: 30 }, // short file: not read as 0
      { day: '2026-12-04', rows: 99 },
      { day: '2026-12-05', rows: 97 },
    ];
    const onHand = map({ TEST1001: { '2026-12-01': 5, '2026-12-02': 2, '2026-12-05': 4 }, TEST1002: { '2026-12-01': 5, '2026-12-02': 5, '2026-12-03': 0, '2026-12-04': 5, '2026-12-05': 5 }, TEST1003: {} });
    const s = E.stockoutStarts(files, onHand, ['TEST1001', 'TEST1002', 'TEST1003']);
    check('absent from a complete file → a stockout starting that day', (s.get('TEST1001') || []).join() === '2026-12-04', s.get('TEST1001'));
    check('short file skipped, never a made-up 0', !s.has('TEST1002'));
    check('out from the first day looked at → starts then, counted once', (s.get('TEST1003') || []).join() === '2026-12-01', s.get('TEST1003'));
    const advice = map({});
    advice.set('TEST1001', [{ day: '2026-12-02', action: 'order' }, { day: '2026-12-04', action: 'none' }]);
    advice.set('TEST1003', [{ day: '2026-11-30', action: 'insufficient_data' }]);
    advice.set('TEST1004', [{ day: '2026-12-02', action: 'none' }]);
    const starts = new Map([...s, ['TEST1004', ['2026-12-05']], ['TEST1005', ['2026-12-05']]]);
    const c = E.classifyStockouts(starts, advice);
    const v = Object.fromEntries(c.list.map((x) => [x.part_key, x.verdict]));
    check('advice before the day (not the same day) decides: order → warned', v.TEST1001 === 'warned' && c.list.find((x) => x.part_key === 'TEST1001').advice_day === '2026-12-02', c.list);
    check('nothing to do before it → missed; not enough data or none → no advice', v.TEST1004 === 'missed' && v.TEST1003 === 'no_advice' && v.TEST1005 === 'no_advice', v);
    check('counts', c.total === 4 && c.warned === 1 && c.missed === 1 && c.no_advice === 2, c);
    const d = E.decisionOutcomes(
      [
        { part_key: 'TEST1001', decision: 'rejected', day: '2026-12-02' },
        { part_key: 'TEST1001', decision: 'accepted', day: '2026-12-04' },
        { part_key: 'TEST1002', decision: 'accepted', day: '2026-12-01' },
      ],
      starts,
    );
    check('decisions: ran out on a LATER day', d.rejected.n === 1 && d.rejected.ran_out_after === 1 && d.accepted.n === 2 && d.accepted.ran_out_after === 0, d);
  }

  console.log('settled weeks');
  {
    // asOf Mon 7 Dec 2026: current week 07-Dec; history rebuild touches 8 weeks back to 19-Oct; settled through 12-Oct.
    check('settled = older than the rebuild window', E.settledThrough(Date.parse('2026-12-07T10:00:00+05:30')) === '2026-10-12');
  }

  console.log('run (writes settled pairs only) and report');
  {
    const asOf = Date.parse('2026-12-07T10:00:00+05:30');
    const written = [];
    const runs = [];
    const q = async (sql, p) => {
      if (/INSERT INTO inv_runs/.test(sql)) return runs.push(p) && { rows: [{ id: 50 }] };
      if (/UPDATE inv_runs/.test(sql)) return runs.push(sql) && { rows: [] };
      if (/min\(week\)/.test(sql)) return { rows: [{ w: '2026-09-28' }] };
      if (/max\(week\)/.test(sql)) return { rows: [{ w: '2026-11-30' }] };
      if (/FROM inv_forecasts/.test(sql)) return { rows: [{ id: 1, part_key: 'TEST1001', per_week: '5', started_at: '2026-09-28T06:00:00Z' }] };
      if (/FROM inv_demand_buckets WHERE week >=/.test(sql)) return { rows: [{ part_key: 'TEST1001', week: '2026-10-05', demand: '7' }] };
      if (/INSERT INTO inv_evaluations/.test(sql)) {
        written.push(...JSON.parse(p[0]));
        return { rowCount: JSON.parse(p[0]).length };
      }
      if (/FROM inv_evaluations/.test(sql)) return { rows: [{ part_key: 'TEST1001', forecast: '5', actual: '7' }] };
      return { rows: [] };
    };
    const r = await E.run({ query: q, asOf });
    check('run: pairs up to the settled week only (28 Sep – 12 Oct), with an inv_runs row', written.map((x) => x.week).join() === '2026-09-28,2026-10-05,2026-10-12' && r.written === 3 && r.settledThrough === '2026-10-12' && runs.some((x) => /status = 'ok'/.test(x)), { written, r });
    check('run: the sold week has its demand, others 0', written.map((x) => x.actual).join() === '0,7,0', written);
    const rep = await E.report({ query: q, asOf });
    check('report: window = the last 8 complete weeks', rep.fromWeek === '2026-10-12' && rep.toWeek === '2026-11-30', rep);
    check('report: settled from the stored rows, provisional worked out (19 Oct – 30 Nov)', rep.forecast.settled.weeks === 1 && rep.forecast.provisional.weeks === 7 && rep.forecast.provisional.actual === 0, rep.forecast);
    check('report: nothing advised → no stockout reading', rep.stockouts.total === 0 && Object.keys(rep.decisions).length === 0, rep.stockouts);
    let wrote = false;
    await E.report({
      query: async (sql, p) => {
        if (/INSERT|UPDATE|DELETE/i.test(sql)) wrote = true;
        return q(sql, p);
      },
      asOf,
    });
    check('report writes nothing', !wrote);
    check('reportOrNull: a broken read gives null, not an error', (await E.reportOrNull({ query: async () => { throw new Error('relation "inv_evaluations" does not exist'); }, asOf })) === null);
  }

  console.log('plan PDF section');
  {
    const REP = require('../src/core/inventoryIntelligence/reports');
    const ev = {
      fromWeek: '2026-10-12',
      toWeek: '2026-11-30',
      forecast: { settled: { weeks: 8, parts: 2, forecast: 48, actual: 31, mae: 2.625, wape: 0.6774, bias: 0.5484 }, provisional: { weeks: 0 } },
      stockouts: { total: 2, warned: 1, missed: 1, no_advice: 0, list: [{ part_key: 'TEST1004', day: '2026-12-05', advice: 'none', advice_day: '2026-12-02', verdict: 'missed' }] },
      decisions: { rejected: { n: 1, ran_out_after: 1 } },
    };
    const buf = await REP.planPdf([], { id: 9, started_at: '2026-12-07T06:00:00Z' }, { evaluation: ev });
    check('the plan PDF builds with the section', buf.slice(0, 5).toString() === '%PDF-' && buf.length > 2000);
  }

  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
