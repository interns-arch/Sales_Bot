'use strict';
// M13 — reorder point and stockout date (docs/inventory-intelligence/INVENTORY_FORMULAS.md, M13).
//
// Pure. Inputs come from M9 (forecast), M10 (position), M11 (lead time) and
// M12 (safety stock); nothing is read or written here.
//
//   ROP = d × P + SS          d per week, P = lead + review (weeks, from M12)
//   reorder now when position (on hand + all incoming) ≤ ROP
//
//   stockout date: start from on hand today, take d/7 a day, add each
//   incoming line on its ETA. Lines past their ETA and lines without an ETA
//   are NOT counted for the date (they may never come) — said so. The first
//   day stock would be 0 is the stockout date.
//   order-by date = stockout date − lead time (days): order after that and
//   the goods arrive after the shelf is empty.
//
// Nothing is assumed: no SS → no ROP; stock unknown → no stockout date and no
// reorder call; no demand → no stockout date (never runs out on forecast).

const DAY = 24 * 3600 * 1000;
const istDay = (t) => new Date((t instanceof Date ? t.getTime() : typeof t === 'number' ? t : Date.parse(t)) + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);

// Day stock first reaches 0. lines: [{ eta, qty }] already filtered, any order.
// -> { day, days, arrivals_used }  (day null if daily demand is 0)
function stockoutDay(onHand, daily, today, lines) {
  if (!(daily > 0)) return { day: null, days: null, arrivals_used: 0 };
  const arr = lines.filter((l) => l.eta && l.eta >= today && l.qty > 0).sort((a, b) => (a.eta < b.eta ? -1 : a.eta > b.eta ? 1 : 0));
  let cur = Math.max(0, onHand);
  let t = today;
  let used = 0;
  for (const l of arr) {
    const gap = daysBetween(t, l.eta);
    if (cur - daily * gap <= 0) break; // empty before this line lands
    cur -= daily * gap;
    cur += l.qty;
    t = l.eta;
    used++;
  }
  const left = Math.floor(cur / daily + 1e-9);
  const day = addDays(t, left);
  return { day, days: daysBetween(today, day), arrivals_used: used };
}

// ctx: { partKey, asOf, forecast {per_week}, position (M10 build), lead (M11 forPart), safety (M12 forPart) }
function forPart(ctx) {
  const warnings = [];
  const pos = ctx.position || {};
  const today = istDay(ctx.asOf == null ? Date.now() : ctx.asOf);
  const d = Math.max(0, Number(ctx.forecast && ctx.forecast.per_week) || 0);
  const daily = d / 7;
  const ss = ctx.safety ? ctx.safety.ss : null;
  const P = ctx.safety && ctx.safety.protection_weeks != null ? Number(ctx.safety.protection_weeks) : null;
  const leadDays = ctx.lead && ctx.lead.mean_days != null ? Number(ctx.lead.mean_days) : null;
  const out = {
    part_key: ctx.partKey,
    day: today,
    d: r2(d),
    daily: r2(daily),
    on_hand: pos.on_hand == null ? null : pos.on_hand,
    incoming: pos.incoming_total || 0,
    position: pos.position == null ? null : pos.position,
    ss,
    protection_weeks: P,
    rop: null,
    reorder: null,
    gap: null,
    days_of_cover: null,
    stockout_day: null,
    stockout_in_days: null,
    order_by: null,
    late: null,
    warnings,
  };

  if (ss == null || P == null) warnings.push('no safety stock: no reorder point');
  else out.rop = r2(d * P + ss);

  if (out.position == null) warnings.push('stock unknown: no reorder call and no stockout date');
  else if (out.rop != null) {
    out.reorder = out.position <= out.rop;
    out.gap = r2(out.rop - out.position); // > 0: below the ROP by this much
  }

  if (out.on_hand != null) {
    if (!(daily > 0)) warnings.push('no forecast demand: no stockout date');
    else {
      out.days_of_cover = r2(out.on_hand / daily);
      const lines = (pos.incoming_lines || []).map((l) => ({ eta: l.eta, qty: Number(l.qty) || 0, overdue: l.overdue }));
      const skip = lines.filter((l) => l.overdue || !l.eta);
      if (skip.length) warnings.push(`${skip.reduce((s, l) => s + l.qty, 0)} pcs incoming past ETA or without one: not counted for the stockout date`);
      const so = stockoutDay(out.on_hand, daily, today, lines.filter((l) => !l.overdue && l.eta));
      out.stockout_day = so.day;
      out.stockout_in_days = so.days;
      if (leadDays == null) warnings.push('lead time unknown: no order-by date');
      else {
        out.order_by = addDays(so.day, -Math.ceil(leadDays));
        out.late = out.order_by < today;
        if (out.late) warnings.push(`a new order now arrives about ${addDays(today, Math.ceil(leadDays))}, after the stockout on ${so.day}`);
      }
    }
  }
  if (ctx.lead && ctx.lead.covers === 'dispatch_to_receipt') warnings.push('lead time covers transit only: order-by date may be too late');
  return out;
}

module.exports = { forPart, stockoutDay, addDays, daysBetween };
