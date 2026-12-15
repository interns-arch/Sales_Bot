'use strict';
// M14 — target stock / order-up-to level (docs/inventory-intelligence/INVENTORY_FORMULAS.md, M14).
//
// Pure. Builds on M13 (ROP, position) and M9 (d per week).
//
//   S = ROP + d × cover      cover = policy `order_cover_weeks` (how many weeks
//                            of demand one order should carry beyond the ROP)
//   S = max(S, min_stock)    policy `min_stock` (pcs always kept, e.g. 1 to show)
//   S = min(S, d × max_cover_weeks)  policy `max_cover_weeks`, never below ROP
//
//   raw qty = max(0, S − position) — before MOQ / pack / budget (M15)
//   suggested only when M13 says reorder; qty_if_now is shown either way
//
// Nothing is assumed: no ROP → no target; no cover entered → cover 0
// (S = ROP: the order brings stock back only to the reorder point; with a
// review period that is the usual periodic order-up-to), said so.
// There is no economic order quantity: costs are not approved (Plan §9 q4).

const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);

// ctx: { partKey, forecast {per_week}, reorder (M13 forPart), policies (Map), cls {abc, xyz}, brand, supplier }
function forPart(ctx) {
  const { resolve } = require('./policies');
  const warnings = [];
  const ro = ctx.reorder || {};
  const d = Math.max(0, Number(ctx.forecast && ctx.forecast.per_week) || 0);
  const who = { part: ctx.partKey, supplier: ctx.supplier, brand: ctx.brand, cls: ctx.cls && ctx.cls.abc ? ctx.cls.abc + (ctx.cls.xyz || '') : null };
  const numPol = (key) => {
    const p = resolve(ctx.policies, key, who);
    if (!p) return null;
    const v = Number(p.value && typeof p.value === 'object' ? p.value.value : p.value);
    if (!(v >= 0)) {
      warnings.push(`policy ${key} = ${JSON.stringify(p.value)} is not a number ≥ 0: ignored`);
      return null;
    }
    return { v, scope: p.scope };
  };
  const out = { part_key: ctx.partKey, d: r2(d), rop: ro.rop == null ? null : ro.rop, position: ro.position == null ? null : ro.position, cover_weeks: null, target: null, target_basis: [], raw_qty: null, qty_if_now: null, over_target: null, warnings };

  if (out.rop == null) {
    warnings.push('no reorder point: no target stock');
    return out;
  }
  const cover = numPol('order_cover_weeks');
  out.cover_weeks = cover ? cover.v : 0;
  if (!cover) warnings.push('no order cover entered: an order only brings stock back to the reorder point');
  let S = out.rop + d * out.cover_weeks;
  out.target_basis.push(cover ? `ROP + ${out.cover_weeks} weeks of demand (${cover.scope})` : 'ROP');

  const min = numPol('min_stock');
  if (min && S < min.v) {
    S = min.v;
    out.target_basis.push(`raised to min_stock ${min.v} (${min.scope})`);
  }
  const maxW = numPol('max_cover_weeks');
  if (maxW && d > 0) {
    const cap = Math.max(out.rop, d * maxW.v);
    if (S > cap) {
      S = cap;
      out.target_basis.push(`capped at ${maxW.v} weeks of demand (${maxW.scope})${cap === out.rop ? ', not below ROP' : ''}`);
    }
  }
  out.target = r2(S);

  if (out.position == null) {
    warnings.push('stock unknown: no quantity');
    return out;
  }
  out.qty_if_now = Math.max(0, Math.ceil(S - out.position - 1e-9));
  out.over_target = r2(out.position - S);
  out.raw_qty = ro.reorder ? out.qty_if_now : 0;
  if (ro.reorder && out.raw_qty === 0) warnings.push('at the reorder point but already at target: nothing to order');
  return out;
}

module.exports = { forPart };
