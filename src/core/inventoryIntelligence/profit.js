'use strict';
// M18 — the money check of the order advice (CONFIDENTIAL: Super Admin only).
// docs/inventory-intelligence/INVENTORY_FORMULAS.md, M18.
//
// It never changes a quantity: M12–M15 decide how many; this says what the
// order costs, what it earns, and what fits the purchase budget.
//
// INPUTS
//   cost   per piece: a person's 'unit_cost' policy, else the portal's
//          base_price kept from priced checks (costs.js). None → 'not costed'.
//   price  per piece: the average rate we actually sold the part at (bot
//          orders, qty-weighted; founder, 7 Dec). Over the last
//          'sell_price_weeks' when entered, else every order on record.
//   SETTINGS (inv_policies, part → supplier → brand → class → global; none built in):
//     landed_cost_pct      freight etc. on top of the purchase cost
//     holding_cost_pct     storage, handling, insurance — % of stock value per year
//     capital_cost_pct     money tied up in stock — % per year
//     obsolescence_pct     stock that dies — % per year
//     emergency_cost_pct   extra % when bought in a hurry later
//     min_margin_pct       margins under this are flagged
//     purchase_budget      rupees for one plan (global)
//     sell_price_weeks     how far back the average sold rate looks
//   A setting nobody entered is left out of the sum and named in the warnings.
//
// PER LINE (qty = the recommended quantity)
//   landed      = cost × (1 + landed_cost_pct / 100)
//   order value = qty × landed
//   margin %    = (price − landed) / price × 100
//   contribution= qty × (price − landed)                what these pieces earn when sold
//   cover weeks = qty / demand per week
//   carrying    = order value / 2 × (holding + capital + obsolescence)% × cover weeks / 52
//                 (on average half the order sits on the shelf while it sells)
//   net         = contribution − carrying
//   emergency   = order value × emergency_cost_pct / 100, urgent lines only:
//                 what buying it later in a hurry would add
//   flags: loss (margin < 0), low_margin (< min_margin_pct), net_negative, no_cost, no_price
//
// BUDGET (purchase_budget entered): urgent lines first, then the most net per
// rupee; each line that still fits what is left is 'in_budget', the rest
// 'over_budget' (a smaller later line can still fit). Not costed lines are
// 'not_costed'; with no budget entered, 'no_budget'.

const policies = require('./policies');

const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const pctOf = (hit) => {
  if (!hit) return null;
  const v = Number(hit.value && typeof hit.value === 'object' ? hit.value.value : hit.value);
  return Number.isFinite(v) && v >= 0 ? v : null;
};
const SETTING = { landed_cost_pct: 'landed cost %', holding_cost_pct: 'holding cost %', capital_cost_pct: 'capital cost %', obsolescence_pct: 'obsolescence %', emergency_cost_pct: 'emergency cost %', min_margin_pct: 'minimum margin %' };

// One order line. rec: { rec_qty, urgent, numbers: { d_per_week } }; cost: { unit_cost, source } | null;
// price: { rate, qty } | null; set: { landed_cost_pct, … } (null = not entered).
function line(rec, cost, price, set) {
  const qty = Number(rec.rec_qty) || 0;
  const d = Number(rec.numbers && rec.numbers.d_per_week) || 0;
  const flags = [];
  const warnings = [];
  const c = cost && cost.unit_cost > 0 ? cost.unit_cost : null;
  const p = price && price.rate > 0 ? price.rate : null;
  if (!c) flags.push('no_cost');
  if (!p) flags.push('no_price');
  if (set.landed_cost_pct == null) warnings.push('landed cost % not entered: purchase cost only');
  const landed = c ? c * (1 + (set.landed_cost_pct || 0) / 100) : null;
  const orderValue = landed != null ? qty * landed : null;
  const margin = landed != null && p ? ((p - landed) / p) * 100 : null;
  const contribution = landed != null && p ? qty * (p - landed) : null;
  const cover = d > 0 ? qty / d : null;
  const parts = ['holding_cost_pct', 'capital_cost_pct', 'obsolescence_pct'];
  const missing = parts.filter((k) => set[k] == null);
  if (missing.length) warnings.push(`${missing.map((k) => SETTING[k]).join(', ')} not entered: left out of carrying cost`);
  const carryPct = parts.reduce((s, k) => s + (set[k] || 0), 0);
  let carrying = null;
  if (orderValue != null) {
    if (cover == null) warnings.push('no demand rate: carrying cost unknown');
    else carrying = (orderValue / 2) * (carryPct / 100) * (cover / 52);
  }
  const net = contribution != null ? contribution - (carrying || 0) : null;
  const emergency = rec.urgent && orderValue != null && set.emergency_cost_pct != null ? (orderValue * set.emergency_cost_pct) / 100 : null;
  if (margin != null && margin < 0) flags.push('loss');
  if (margin != null && set.min_margin_pct != null && margin < set.min_margin_pct) flags.push('low_margin');
  if (margin != null && set.min_margin_pct == null) warnings.push('minimum margin % not entered: margin not checked');
  if (net != null && net < 0) flags.push('net_negative');
  return {
    numbers: {
      qty,
      unit_cost: r2(c),
      cost_source: cost ? cost.source : null,
      cost_day: cost && cost.day ? cost.day : null,
      landed: r2(landed),
      sell_price: r2(p),
      sell_price_qty: price ? price.qty : null,
      order_value: r2(orderValue),
      margin_pct: r2(margin),
      contribution: r2(contribution),
      cover_weeks: r2(cover),
      carrying: r2(carrying),
      carrying_pct: r2(carryPct),
      net: r2(net),
      emergency_extra: r2(emergency),
      urgent: Boolean(rec.urgent),
    },
    flags,
    warnings,
  };
}

// lines: [{ id, numbers: { order_value, net, urgent } }], budget: rupees | null → Map id -> status
function budget(lines, amount) {
  const out = new Map();
  const costed = lines.filter((l) => l.numbers.order_value != null && l.numbers.order_value > 0);
  for (const l of lines) if (!costed.includes(l)) out.set(l.id, 'not_costed');
  if (amount == null) {
    for (const l of costed) out.set(l.id, 'no_budget');
    return out;
  }
  const density = (l) => (l.numbers.net == null ? -Infinity : l.numbers.net / l.numbers.order_value);
  const order = costed.slice().sort((a, b) => Number(b.numbers.urgent) - Number(a.numbers.urgent) || density(b) - density(a) || String(a.id).localeCompare(String(b.id)));
  let left = amount;
  for (const l of order) {
    if (l.numbers.order_value <= left + 1e-9) {
      out.set(l.id, 'in_budget');
      left -= l.numbers.order_value;
    } else out.set(l.id, 'over_budget');
  }
  return out;
}

const KEYS = ['landed_cost_pct', 'holding_cost_pct', 'capital_cost_pct', 'obsolescence_pct', 'emergency_cost_pct', 'min_margin_pct'];
const settingsFor = (pol, who) => Object.fromEntries(KEYS.map((k) => [k, pctOf(policies.resolve(pol, k, who))]));

// The latest recommend run's order lines → inv_profit. deps: { query, asOf? }
async function run({ query, asOf = Date.now() } = {}) {
  if (typeof query !== 'function') throw new Error('profit needs a query function');
  const rr = await query("SELECT id, started_at FROM inv_runs WHERE kind = 'recommend' AND status = 'ok' ORDER BY id DESC LIMIT 1", []);
  const rec = rr && rr.rows && rr.rows[0];
  if (!rec) return { skipped: 'no plan yet' };
  const r0 = await query("INSERT INTO inv_runs (kind) VALUES ('profit') RETURNING id", []);
  const runId = r0 && r0.rows && r0.rows[0] ? r0.rows[0].id : null;
  try {
    const res = await query(
      `SELECT r.id, r.part_key, r.rec_qty, r.numbers, r.inputs, p.brand FROM inv_recommendations r
         LEFT JOIN inv_parts p ON p.part_key = r.part_key
        WHERE r.run_id = $1 AND r.action = 'order' AND r.rec_qty > 0`,
      [rec.id],
    );
    const recs = ((res && res.rows) || []).map((x) => ({ ...x, urgent: Boolean(x.numbers && (x.numbers.urgent === true || x.numbers.urgent === 'true')) }));
    const pol = await policies.load(query);
    const who = (x) => ({ part: x.part_key, supplier: x.inputs && x.inputs.supplier, brand: x.brand, cls: x.inputs && x.inputs.class ? `${x.inputs.class.abc || ''}${x.inputs.class.xyz || ''}` : null });
    const costs = await require('./costs').latest(query, recs.map((x) => ({ part_key: x.part_key, ...who(x) })), pol);
    const weeks = pctOf(policies.resolve(pol, 'sell_price_weeks', {}));
    const keys = recs.map((x) => x.part_key);
    const pr = keys.length
      ? await query(
          `SELECT part_key, sum((attrs->>'rate')::numeric * (attrs->>'rate_qty')::numeric) / sum((attrs->>'rate_qty')::numeric) AS rate, sum((attrs->>'rate_qty')::numeric) AS qty
             FROM inv_demand_events
            WHERE event_type = 'so_confirmed' AND attrs ? 'rate' AND (attrs->>'rate_qty')::numeric > 0 AND part_key = ANY($1::text[])
              ${weeks ? 'AND occurred_at >= $2' : ''}
            GROUP BY part_key`,
          weeks ? [keys, new Date(asOf - weeks * 7 * 864e5).toISOString()] : [keys],
        )
      : { rows: [] };
    const prices = new Map(((pr && pr.rows) || []).map((x) => [x.part_key, { rate: Number(x.rate), qty: Number(x.qty) }]));
    const lines = recs.map((x) => ({ id: x.id, part_key: x.part_key, ...line(x, costs.get(x.part_key) || null, prices.get(x.part_key) || null, settingsFor(pol, who(x))) }));
    const amount = pctOf(policies.resolve(pol, 'purchase_budget', {}));
    const status = budget(lines, amount);
    if (amount == null && lines.length) for (const l of lines) l.warnings.push('purchase budget not entered');
    if (lines.length) {
      await query(
        `INSERT INTO inv_profit (run_id, recommendation_id, part_key, budget_status, numbers, flags, warnings)
         SELECT $1, recommendation_id, part_key, budget_status, numbers, flags, warnings
           FROM jsonb_to_recordset($2::jsonb) AS x(recommendation_id bigint, part_key text, budget_status text, numbers jsonb, flags jsonb, warnings jsonb)`,
        [runId, JSON.stringify(lines.map((l) => ({ recommendation_id: l.id, part_key: l.part_key, budget_status: status.get(l.id), numbers: l.numbers, flags: l.flags, warnings: l.warnings })))],
      );
    }
    // Counts only — no money: inv_runs is read by every signed-in admin (status API).
    const count = (v) => lines.filter((l) => status.get(l.id) === v).length;
    const counts = { recommend_run: Number(rec.id), lines: lines.length, in_budget: count('in_budget'), over_budget: count('over_budget'), no_budget: count('no_budget'), not_costed: count('not_costed'), flagged: lines.filter((l) => l.flags.some((f) => f !== 'no_cost' && f !== 'no_price')).length };
    await query("UPDATE inv_runs SET status = 'ok', finished_at = now(), counts = $2 WHERE id = $1", [runId, JSON.stringify(counts)]);
    return { runId, ...counts };
  } catch (e) {
    await query("UPDATE inv_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1", [runId, String((e && e.message) || e).slice(0, 200)]).catch(() => {});
    throw e;
  }
}

module.exports = { line, budget, run, KEYS, settingsFor };
