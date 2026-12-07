'use strict';
// M12 — safety stock (docs/inventory-intelligence/INVENTORY_FORMULAS.md, M12).
//
// Pure. Protection interval P = lead time L + review period R (weeks).
//
//   X / Y parts — normal:  SS = z × √(P·σd² + d²·σL²)
//     d = forecast per week (M9), σd = the forecast's one-step RMSE (M9) — or,
//     when the forecast had nothing to test, the sd of the weekly series
//     (said so); σL = lead-time sd (M11). z for the service level.
//   Z parts (very uneven) — bootstrap: 2,000 draws of demand over P built from
//     the part's own past weeks (with replacement; L drawn from N(L, σL) when
//     σL is known), SS = the service-level quantile − d × P. Fixed seed per
//     part: the same input always gives the same number.
//
// Nothing is assumed: no service level entered → no SS (warning); lead time
// unknown → no SS; no review period entered → R = 0 (continuous review),
// said so. SS is never negative.

const POLICY = { draws: 2000, seed: 20261207, minBootstrapWeeks: 8 };

// Inverse standard normal CDF (Acklam), |error| < 1.2e-9 — enough for z.
function zFor(p) {
  if (!(p > 0 && p < 1)) return null;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  let q;
  let r;
  if (p < lo) {
    q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - lo) {
    q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  q = p - 0.5;
  r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

// Small fixed-seed generator (mulberry32) and a per-part seed (FNV-1a).
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function seedFor(key, base) {
  let h = 2166136261;
  for (const ch of String(key)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return (h ^ base) >>> 0;
}

const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const sdOf = (xs) => {
  if (xs.length < 2) return null;
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
};

// Demand over P weeks drawn from the part's weeks. -> sorted totals
function bootstrap(series, P, sigmaL, { draws, seed }) {
  const next = rng(seed);
  const pick = () => series[Math.floor(next() * series.length)];
  const normal = () => {
    const u = Math.max(next(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
  };
  const totals = new Array(draws);
  for (let i = 0; i < draws; i++) {
    const p = sigmaL > 0 ? Math.max(0, P + sigmaL * normal()) : P;
    const whole = Math.floor(p);
    let t = 0;
    for (let w = 0; w < whole; w++) t += pick();
    t += (p - whole) * pick(); // the part-week
    totals[i] = t;
  }
  return totals.sort((a, b) => a - b);
}
// Quantile by the nearest-rank rule (no interpolation): the value at ⌈q·n⌉.
const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];

// ctx: { partKey, forecast {per_week, rmse}, cls {xyz, abc}, lead {mean_days, sd_days, basis},
//        series [weekly demand], policies (Map), brand, supplier }
function forPart(ctx, policy = {}) {
  const p = { ...POLICY, ...policy };
  const { resolve } = require('./policies');
  const warnings = [];
  const who = { part: ctx.partKey, supplier: ctx.supplier, brand: ctx.brand, cls: ctx.cls && ctx.cls.abc && ctx.cls.xyz ? ctx.cls.abc + ctx.cls.xyz : ctx.cls && ctx.cls.abc };
  const none = (why) => {
    warnings.push(why);
    return { part_key: ctx.partKey, ss: null, method: null, warnings };
  };

  const slPol = resolve(ctx.policies, 'service_level', who);
  const sl = slPol ? Number(slPol.value && slPol.value.value != null ? slPol.value.value : slPol.value) : null;
  if (!(sl > 0.5 && sl < 1)) return none(slPol ? `service level ${slPol.value} is not between 0.5 and 1` : 'no service level entered: no safety stock');
  const lead = ctx.lead || {};
  if (lead.mean_days == null) return none('lead time unknown: no safety stock');
  const L = lead.mean_days / 7;
  const sigmaL = lead.sd_days != null ? lead.sd_days / 7 : 0;
  const rPol = resolve(ctx.policies, 'review_days', who);
  const R = rPol && Number(rPol.value) >= 0 ? Number(rPol.value) / 7 : 0;
  if (!rPol) warnings.push('no review period entered: continuous review assumed (R = 0)');
  const P = L + R;
  const d = Math.max(0, Number(ctx.forecast && ctx.forecast.per_week) || 0);
  const z = zFor(sl);
  const series = (ctx.series || []).map((x) => (Number(x) > 0 ? Number(x) : 0));
  const base = { part_key: ctx.partKey, service_level: sl, service_level_scope: slPol.scope, z: Math.round(z * 1e4) / 1e4, protection_weeks: r2(P), review_weeks: r2(R), L_weeks: r2(L), sigma_L_weeks: r2(sigmaL), d: r2(d), lead_demand_mean: r2(d * P) };
  if (d === 0 && !series.some((x) => x > 0)) return { ...base, ss: 0, method: 'no_demand', warnings };

  const xyz = ctx.cls && ctx.cls.xyz;
  if (xyz === 'Z' && series.length >= p.minBootstrapWeeks) {
    const totals = bootstrap(series, P, sigmaL, { draws: p.draws, seed: seedFor(ctx.partKey, p.seed) });
    const qv = quantile(totals, sl);
    return { ...base, ss: r2(Math.max(0, qv - d * P)), method: 'bootstrap', quantile: r2(qv), draws: p.draws, warnings };
  }
  if (xyz === 'Z') warnings.push(`Z part with ${series.length} weeks: too few to bootstrap, normal formula used`);

  let sigmaD = ctx.forecast && ctx.forecast.rmse != null ? Number(ctx.forecast.rmse) : null;
  let sigmaBasis = 'forecast_rmse';
  if (sigmaD == null) {
    sigmaD = sdOf(series);
    sigmaBasis = 'series_sd';
    if (sigmaD == null) return none('no forecast error and too few weeks for a spread: no safety stock');
    warnings.push('forecast error unknown: weekly spread of past demand used');
  }
  if (!(lead.sd_days != null)) warnings.push('lead-time spread unknown: only demand variation counted');
  const ss = z * Math.sqrt(P * sigmaD ** 2 + d ** 2 * sigmaL ** 2);
  return { ...base, ss: r2(Math.max(0, ss)), method: 'normal', sigma_d: r2(sigmaD), sigma_d_basis: sigmaBasis, warnings };
}

module.exports = { forPart, zFor, bootstrap, quantile, rng, seedFor, POLICY };
