#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M9 — forecasting methods and walk-forward choice.
// Hand-worked numbers and a fake query. No database, portal, WhatsApp or model.
//
//   npm run test:inv-forecast
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const M = require('../src/core/inventoryIntelligence/forecast/methods');
const S = require('../src/core/inventoryIntelligence/forecast/select');
const F = require('../src/core/inventoryIntelligence/forecast');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 400) : ''));
  }
};
const near = (a, b, e = 1e-4) => a != null && Math.abs(a - b) < e;
const same = (a, b) => a.length === b.length && a.every((x, i) => (x == null ? b[i] == null : near(x, b[i])));

(async () => {
  console.log('methods (hand-worked)');
  let r = M.ma([3, 6, 9, 12], { n: 3 });
  check('MA(3): 3, 4.5, 6 then next 9', same(r.fitted, [null, 3, 4.5, 6]) && r.next === 9, r);
  r = M.ses([10, 20, 10], { alpha: 0.5 });
  check('SES(0.5): 10, 15 then next 12.5', same(r.fitted, [null, 10, 15]) && r.next === 12.5, r);
  r = M.holt([10, 12, 14, 16], { alpha: 0.3, beta: 0.1, phi: 0.9 });
  check('Holt damped: 11.8, 13.4854', near(r.fitted[1], 11.8) && near(r.fitted[2], 13.4854), r.fitted);
  r = M.croston([0, 0, 6, 0, 6], { alpha: 0.1 });
  check('Croston: nothing before the first demand, then 6/3 = 2, next 6/2.9', same(r.fitted, [null, null, null, 2, 2]) && near(r.next, 2.0690), r);
  r = M.sba([0, 0, 6, 0, 6], { alpha: 0.1 });
  check('SBA = Croston × 0.95', near(r.next, 2.0690 * 0.95));
  r = M.tsb([0, 4, 0, 4], { alpha: 0.1, beta: 0.1 });
  check('TSB: 2, 1.8, next 2.02', same(r.fitted, [null, null, 2, 1.8]) && near(r.next, 2.02), r);
  check('never negative', M.holt([30, 20, 10, 0, 0, 0], { alpha: 0.5, beta: 0.5, phi: 1 }).fitted.every((x) => x == null || x >= 0) && M.holt([30, 20, 10, 0], { alpha: 0.5, beta: 0.5, phi: 1 }).next >= 0);

  console.log('no peeking');
  const base = [5, 0, 8, 2, 0, 0, 7, 3, 1, 9];
  for (const [name, params] of [['ma', { n: 3 }], ['ses', { alpha: 0.3 }], ['holt', {}], ['croston', {}], ['sba', {}], ['tsb', {}]]) {
    const a = M[name](base, params).fitted;
    const changed = base.slice();
    changed[6] = 1000; // a later week changed
    const b = M[name](changed, params).fitted;
    check(`${name}: forecast for week t uses only weeks before t`, same(a.slice(0, 7), b.slice(0, 7)), { a, b });
  }

  console.log('scoring');
  const sc = S.score([10, 10, 10, 10], [null, 8, 12, 10], 1);
  check('MAE, WAPE, bias, RMSE', near(sc.mae, 4 / 3) && near(sc.wape, 4 / 30) && near(sc.bias, 0) && near(sc.rmse, Math.sqrt(8 / 3)), sc);
  check('a test week with no forecast → not scored', S.score([1, 2, 3], [null, null, 1], 1) === null);
  check('test weeks: a third, 4 to 13', S.holdoutSize(8) === 4 && S.holdoutSize(30) === 10 && S.holdoutSize(100) === 13);

  console.log('choosing');
  let c = S.choose(Array(12).fill(10), 'smooth');
  check('steady: perfect score, simplest method wins the tie', c.method === 'ma' && c.params.n === 3 && c.wape === 0 && c.per_week === 10, c);
  const trend = Array.from({ length: 20 }, (_, i) => 10 + 2 * i);
  c = S.choose(trend, 'smooth');
  check('rising: Holt beats averages', c.method === 'holt' && c.per_week > 40 && c.tried.length === 8, c);
  const stopped = [6, 0, 0, 6, 0, 6, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const cr = M.croston(stopped, { alpha: 0.1 }).next;
  const ts = M.tsb(stopped, { alpha: 0.1, beta: 0.1 }).next;
  check('stopped selling: TSB falls, Croston stays', ts < cr * 0.6, { cr, ts });
  c = S.choose(stopped, 'intermittent');
  check('intermittent candidates only', c.tried.every((t) => ['ma', 'croston', 'sba', 'tsb'].includes(t.method)), c.tried);
  check('test weeks all zero → chosen by MAE (WAPE has no meaning)', c.wape === null && c.mae != null && c.confidence === 'low', c);
  c = S.choose([3, 0, 4], 'smooth');
  check('under 8 weeks → mean floor, low confidence', c.method === 'mean_floor' && near(c.per_week, 7 / 3) && c.confidence === 'low', c);
  c = S.choose(Array(10).fill(2), 'insufficient');
  check('insufficient pattern → mean floor', c.method === 'mean_floor' && c.per_week === 2);
  check('no demand → none, 0', S.choose(Array(20).fill(0), 'smooth').method === 'none' && S.choose([], 'smooth').per_week === 0);
  check('confidence: long + accurate = high', S.confidence(30, 0.2) === 'high' && S.confidence(20, 0.2) === 'medium' && S.confidence(10, 0.2) === 'low' && S.confidence(30, 0.7) === 'low');
  check('same input → same choice', JSON.stringify(S.choose(base.concat(base), 'erratic')) === JSON.stringify(S.choose(base.concat(base), 'erratic')));

  console.log('run (fake query)');
  const sent = [];
  const q = async (sql, params) => {
    sent.push({ sql, params });
    if (/INSERT INTO inv_runs/.test(sql)) return { rows: [{ id: 11 }] };
    if (/FROM inv_part_classes/.test(sql)) return { rows: [{ part_key: 'P1', pattern: 'smooth' }, { part_key: 'P2', pattern: 'insufficient' }] };
    if (/min\(week\)/.test(sql)) return { rows: [{ w: '2026-09-07' }] };
    if (/FROM inv_demand_buckets WHERE/.test(sql)) {
      const rows = [];
      for (let i = 0; i < 12; i++) rows.push({ part_key: 'P1', week: new Date(Date.UTC(2026, 8, 7 + 7 * i)).toISOString().slice(0, 10), demand: '5' });
      rows.push({ part_key: 'P2', week: '2026-11-23', demand: '4' });
      return { rows };
    }
    return { rows: [], rowCount: 1 };
  };
  const out = await F.run({ query: q, asOf: '2026-11-30T06:00:00Z' });
  const ins = JSON.parse(sent.find((x) => /INSERT INTO inv_forecasts/.test(x.sql)).params[1]);
  const p1 = ins.find((r) => r.part_key === 'P1');
  check('pattern from the latest classify run; candidates kept as evidence', p1.method === 'ma' && p1.per_week === 5 && p1.params.pattern === 'smooth' && p1.params.tried.length === 8, p1);
  check('P2 → floor over the weeks since capture began', ins.find((r) => r.part_key === 'P2').method === 'mean_floor' && near(ins.find((r) => r.part_key === 'P2').per_week, 4 / 12), ins.find((r) => r.part_key === 'P2'));
  check('run ok with counts', out.parts === 2 && sent.some((x) => /status = 'ok'/.test(x.sql)));

  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
