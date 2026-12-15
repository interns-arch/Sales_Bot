'use strict';
// M16 — stock health per part (docs/inventory-intelligence/INVENTORY_FORMULAS.md, M16).
//
// Pure. Reads what M7 and M10–M14 already worked out and gives each part one
// status, first that applies:
//
//   unknown   stock unknown (M10), or no forecast at all and not dead
//   out       nothing on hand and the part has demand (forecast or recent weeks)
//   short     a new order now lands after the stockout date (M13 `late`)
//   dead      stock on hand and no demand in the last `dead_weeks` (policy) weeks
//   reorder   position ≤ ROP (M13)
//   excess    position > target + d × `excess_weeks` (policy)
//   ok        none of the above
//
// Nothing is assumed: no `dead_weeks` entered → no part is called dead; no
// `excess_weeks` entered → no part is called excess (pcs over target still
// shown). Too little history for dead_weeks → not dead, said so. Value in
// rupees comes only once a cost basis is approved (Plan §9 q4): pcs only.

const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const STATUSES = ['unknown', 'out', 'short', 'dead', 'reorder', 'excess', 'ok'];

// series: [{ week, value }] oldest first (M7 history.series), ending at the last complete week
function quietWeeks(series) {
  let n = 0;
  for (let i = series.length - 1; i >= 0; i--) {
    if (Number(series[i].value) > 0) return { weeks: n, last: series[i].week };
    n++;
  }
  return { weeks: n, last: null };
}

// ctx: { partKey, forecast {per_week} | null, series, position (M10), reorder (M13), target (M14),
//        policies (Map), cls, brand, supplier }
function forPart(ctx) {
  const { resolve } = require('./policies');
  const warnings = [];
  const reasons = [];
  const pos = ctx.position || {};
  const ro = ctx.reorder || {};
  const tg = ctx.target || {};
  const who = { part: ctx.partKey, supplier: ctx.supplier, brand: ctx.brand, cls: ctx.cls && ctx.cls.abc ? ctx.cls.abc + (ctx.cls.xyz || '') : null };
  const numPol = (key) => {
    const p = resolve(ctx.policies, key, who);
    if (!p) return null;
    const v = Number(p.value && typeof p.value === 'object' ? p.value.value : p.value);
    if (!(v > 0)) {
      warnings.push(`policy ${key} = ${JSON.stringify(p.value)} is not a number > 0: ignored`);
      return null;
    }
    return v;
  };

  const hasForecast = ctx.forecast != null && ctx.forecast.per_week != null;
  const d = hasForecast ? Math.max(0, Number(ctx.forecast.per_week) || 0) : null;
  const series = ctx.series || [];
  const quiet = quietWeeks(series);
  const onHand = pos.on_hand == null ? null : pos.on_hand;
  const position = pos.position == null ? null : pos.position;
  const out = {
    part_key: ctx.partKey,
    status: null,
    reasons,
    on_hand: onHand,
    position,
    d: d == null ? null : r2(d),
    weeks_of_cover: null,
    over_target_pcs: null,
    excess_pcs: null,
    last_demand_week: quiet.last,
    weeks_since_demand: series.length ? quiet.weeks : null,
    stockout_day: ro.stockout_day || null,
    warnings,
  };
  if (d > 0 && position != null) out.weeks_of_cover = r2(position / d);
  if (tg.target != null && position != null) out.over_target_pcs = Math.max(0, r2(position - tg.target));

  const deadWeeks = numPol('dead_weeks');
  const excessWeeks = numPol('excess_weeks');
  if (!deadWeeks) warnings.push('no dead_weeks entered: no part called dead');
  if (!excessWeeks) warnings.push('no excess_weeks entered: no part called excess');

  const set = (s, why) => {
    out.status = s;
    reasons.push(why);
    return out;
  };

  if (onHand == null) return set('unknown', 'stock unknown');
  const recent = series.length > 0 && quiet.weeks < series.length && (deadWeeks ? quiet.weeks < deadWeeks : true);
  if (onHand <= 0 && (d > 0 || recent)) return set('out', d > 0 ? `nothing on hand, forecast ${r2(d)}/week` : `nothing on hand, last demand week of ${quiet.last}`);
  if (ro.late === true && onHand > 0) return set('short', `runs out ${ro.stockout_day}; a new order now lands after that`);
  if (deadWeeks && onHand > 0) {
    if (series.length < deadWeeks) warnings.push(`only ${series.length} weeks of history: cannot call dead (needs ${deadWeeks})`);
    else if (quiet.weeks >= deadWeeks) return set('dead', quiet.last ? `${onHand} on hand, no demand for ${quiet.weeks} weeks (last ${quiet.last})` : `${onHand} on hand, no demand in ${quiet.weeks} weeks of history`);
  }
  if (!hasForecast) return set('unknown', 'no forecast');
  if (ro.reorder === true) return set('reorder', `position ${position} ≤ reorder point ${ro.rop}`);
  if (excessWeeks && tg.target != null && position != null) {
    const limit = tg.target + d * excessWeeks;
    if (position > limit) {
      out.excess_pcs = r2(position - limit);
      return set('excess', `position ${position} > target ${tg.target} + ${excessWeeks} weeks of demand (${r2(limit)})`);
    }
  }
  if (ro.rop == null) warnings.push('no reorder point: health judged on stock and demand only');
  return set('ok', 'none of the above');
}

// -> { counts: {status: n}, total, pcs: {status: on hand pcs} }
function summary(results) {
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  const pcs = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const r of results || []) {
    if (!r || !r.status) continue;
    counts[r.status]++;
    pcs[r.status] += Math.max(0, Number(r.on_hand) || 0);
  }
  return { counts, pcs, total: (results || []).length };
}

module.exports = { forPart, summary, quietWeeks, STATUSES };
