'use strict';
// M15 — purchase quantity (docs/inventory-intelligence/INVENTORY_FORMULAS.md, M15).
//
// Pure. Turns M14's raw quantity into something a supplier will take:
//
//   q = raw qty (M14)
//   q = max(q, moq)                policy `moq` (pcs)
//   q = ⌈q ÷ pack⌉ × pack          policy `pack_size` (whole pcs ≥ 1)
//   policy `do_not_reorder` true → 0 (discontinued / blocked), said so
//
// Rounding added = q − raw. When it is more than policy `max_round_up_share`
// of raw (e.g. 0.5), it is flagged: a person should look before ordering.
// Weeks of demand the order adds, and cover after the order, are shown.
//
// Nothing is assumed: no MOQ / pack entered → raw qty kept, said so (Plan §9).
// No prices, no budget: purchase cost is not an approved input (Plan §9 q4).
// This is advice only; nothing here places or drafts a purchase order.

const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);

// ctx: { partKey, forecast {per_week}, target (M14 forPart), policies (Map), cls, brand, supplier }
function forPart(ctx) {
  const { resolve } = require('./policies');
  const warnings = [];
  const flags = [];
  const t = ctx.target || {};
  const d = Math.max(0, Number(ctx.forecast && ctx.forecast.per_week) || 0);
  const who = { part: ctx.partKey, supplier: ctx.supplier, brand: ctx.brand, cls: ctx.cls && ctx.cls.abc ? ctx.cls.abc + (ctx.cls.xyz || '') : null };
  const raw = (key) => {
    const p = resolve(ctx.policies, key, who);
    if (!p) return null;
    return { v: p.value && typeof p.value === 'object' && !Array.isArray(p.value) ? p.value.value : p.value, scope: p.scope };
  };
  const numPol = (key, test, what) => {
    const p = raw(key);
    if (!p) return null;
    const v = Number(p.v);
    if (!test(v)) {
      warnings.push(`policy ${key} = ${JSON.stringify(p.v)} is not ${what}: ignored`);
      return null;
    }
    return { v, scope: p.scope };
  };

  const out = { part_key: ctx.partKey, supplier: ctx.supplier || null, raw_qty: t.raw_qty == null ? null : t.raw_qty, qty: null, moq: null, pack_size: null, rounded_by: null, round_share: null, adds_weeks: null, cover_after_weeks: null, flags, warnings, steps: [] };
  if (out.raw_qty == null) {
    warnings.push('no raw quantity (M14): no purchase quantity');
    return out;
  }

  const stop = raw('do_not_reorder');
  if (stop && (stop.v === true || stop.v === 'true' || stop.v === 1)) {
    out.qty = 0;
    flags.push('do_not_reorder');
    warnings.push(`marked do not reorder (${stop.scope})`);
    return out;
  }
  if (out.raw_qty <= 0) {
    out.qty = 0;
    return out;
  }

  let q = out.raw_qty;
  out.steps.push(`raw ${q}`);
  const moq = numPol('moq', (v) => v >= 0, 'a number ≥ 0');
  if (moq) {
    out.moq = moq.v;
    if (q < moq.v) {
      q = moq.v;
      out.steps.push(`MOQ ${moq.v} (${moq.scope}) → ${q}`);
    }
  } else warnings.push('no MOQ entered');
  const pack = numPol('pack_size', (v) => Number.isInteger(v) && v >= 1, 'a whole number ≥ 1');
  if (pack) {
    out.pack_size = pack.v;
    const up = Math.ceil(q / pack.v) * pack.v;
    if (up !== q) out.steps.push(`pack of ${pack.v} (${pack.scope}) → ${up}`);
    q = up;
  } else warnings.push('no pack size entered');

  out.qty = q;
  out.rounded_by = q - out.raw_qty;
  out.round_share = r2(out.rounded_by / out.raw_qty);
  if (d > 0) {
    out.adds_weeks = r2(q / d);
    if (t.position != null) out.cover_after_weeks = r2((t.position + q) / d);
  }
  const maxShare = numPol('max_round_up_share', (v) => v >= 0, 'a number ≥ 0');
  if (maxShare && out.round_share > maxShare.v) {
    flags.push('heavy_round_up');
    warnings.push(`MOQ / pack adds ${out.rounded_by} pcs (${Math.round(out.round_share * 100)} % of ${out.raw_qty}): check before ordering`);
  }
  if (d === 0) flags.push('no_forecast_demand');
  return out;
}

// Lines grouped by supplier for one look per supplier. -> [{ supplier, lines, pcs, flagged }]
function bySupplier(results) {
  const m = new Map();
  for (const r of results || []) {
    if (!r || !(r.qty > 0)) continue;
    const k = r.supplier || '(supplier unknown)';
    if (!m.has(k)) m.set(k, { supplier: k, lines: 0, pcs: 0, flagged: 0 });
    const g = m.get(k);
    g.lines++;
    g.pcs += r.qty;
    if (r.flags.length) g.flagged++;
  }
  return [...m.values()].sort((a, b) => b.pcs - a.pcs || (a.supplier < b.supplier ? -1 : 1));
}

module.exports = { forPart, bySupplier };
