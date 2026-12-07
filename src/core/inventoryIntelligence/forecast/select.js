'use strict';
// M9 — which method, for which part (docs/inventory-intelligence/INVENTORY_FORMULAS.md, M9).
//
// Candidates follow the part's demand pattern (M8). Each is scored on the last
// k weeks by its one-step-ahead forecasts (made only from the weeks before),
// and the lowest WAPE wins — MAE when the test weeks had no demand at all;
// a tie goes to the simpler method listed first. The method and its smoothing
// constant are picked on the same test weeks, so the score flatters a little;
// M24 measures the real error on weeks that come later.

const M = require('./methods');

const CANDIDATES = {
  smooth: [
    ['ma', { n: 3 }],
    ['ma', { n: 6 }],
    ['ses', { alpha: 0.1 }],
    ['ses', { alpha: 0.2 }],
    ['ses', { alpha: 0.3 }],
    ['ses', { alpha: 0.5 }],
    ['holt', { alpha: 0.2, beta: 0.1, phi: 0.9 }],
    ['holt', { alpha: 0.3, beta: 0.1, phi: 0.9 }],
  ],
  erratic: [
    ['ma', { n: 3 }],
    ['ma', { n: 6 }],
    ['ma', { n: 12 }],
    ['ses', { alpha: 0.1 }],
    ['ses', { alpha: 0.2 }],
    ['ses', { alpha: 0.3 }],
  ],
  intermittent: [
    ['ma', { n: 6 }],
    ['croston', { alpha: 0.1 }],
    ['croston', { alpha: 0.2 }],
    ['sba', { alpha: 0.1 }],
    ['sba', { alpha: 0.2 }],
    ['tsb', { alpha: 0.1, beta: 0.05 }],
    ['tsb', { alpha: 0.1, beta: 0.1 }],
    ['tsb', { alpha: 0.2, beta: 0.2 }],
  ],
};
CANDIDATES.lumpy = CANDIDATES.intermittent;

const POLICY = { minWeeks: 8, maxHoldout: 13, minHoldout: 4 };

const r4 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 1e4) / 1e4);

function holdoutSize(n, p = POLICY) {
  return Math.min(p.maxHoldout, Math.max(p.minHoldout, Math.floor(n / 3)));
}

// Errors of fitted vs actual over the test weeks. -> null if a test week has no forecast.
function score(y, fitted, from) {
  let abs = 0;
  let sq = 0;
  let sum = 0;
  let actual = 0;
  let n = 0;
  for (let t = from; t < y.length; t++) {
    if (fitted[t] == null) return null;
    const e = fitted[t] - y[t];
    abs += Math.abs(e);
    sq += e * e;
    sum += e;
    actual += y[t];
    n++;
  }
  if (!n) return null;
  return { mae: abs / n, rmse: Math.sqrt(sq / n), bias: sum / n, wape: actual > 0 ? abs / actual : null, actual };
}

function confidence(weeks, wape) {
  if (wape == null) return 'low';
  if (weeks >= 26 && wape < 0.3) return 'high';
  if (weeks >= 13 && wape < 0.6) return 'medium';
  return 'low';
}

// y: weekly demand (zeros filled); pattern from M8.
// -> { method, params, per_week, mae, wape, bias, rmse, weeks, holdout, confidence, pattern, tried }
function choose(y, pattern, policy = {}) {
  const p = { ...POLICY, ...policy };
  const v = (y || []).map((x) => (Number(x) > 0 ? Number(x) : 0));
  const n = v.length;
  const total = v.reduce((s, x) => s + x, 0);
  const base = { weeks: n, pattern: pattern || null, mae: null, wape: null, bias: null, rmse: null, holdout: 0, tried: [] };
  if (total === 0) return { ...base, method: 'none', params: {}, per_week: 0, confidence: 'low' };
  const list = CANDIDATES[pattern];
  if (!list || n < p.minWeeks) {
    // Too little to test anything: the plain average, said to be a floor.
    return { ...base, method: 'mean_floor', params: {}, per_week: r4(total / n), confidence: 'low' };
  }
  const k = holdoutSize(n, p);
  const from = n - k;
  let best = null;
  const tried = [];
  for (const [name, params] of list) {
    const fit = M[name](v, params);
    const s = score(v, fit.fitted, from);
    if (!s) continue;
    tried.push({ method: name, params, wape: r4(s.wape), mae: r4(s.mae) });
    const key = s.actual > 0 ? s.wape : s.mae;
    if (!best || key < best.key - 1e-12) best = { key, name, params, fit, s };
  }
  if (!best) return { ...base, method: 'mean_floor', params: {}, per_week: r4(total / n), confidence: 'low' };
  return {
    weeks: n,
    pattern,
    method: best.name,
    params: best.params,
    per_week: r4(best.fit.next),
    mae: r4(best.s.mae),
    wape: r4(best.s.wape),
    bias: r4(best.s.bias),
    rmse: r4(best.s.rmse),
    holdout: k,
    confidence: confidence(n, best.s.wape),
    tried,
  };
}

module.exports = { choose, score, holdoutSize, confidence, CANDIDATES, POLICY };
