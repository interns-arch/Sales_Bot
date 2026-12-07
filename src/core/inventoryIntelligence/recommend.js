'use strict';
// M19 — recommendation engine (docs/inventory-intelligence/INVENTORY_FORMULAS.md, M19).
//
// Joins M9–M17 per part into ONE advisory row. ADVICE ONLY: nothing is
// ordered, drafted, sent or shown to a customer. A person decides (M21/M23
// record that in inv_decisions).
//
//   chain(ctx)   runs M12 → M13 → M14 → M15 → M16 for one part (pure)
//   decide(c)    turns that into an action (pure):
//
//   insufficient_data  health unknown, or no reorder point to judge against
//   order              health out / short / reorder and a quantity > 0
//                      (urgent when out or short; overdue shipments → "chase" too)
//   hold               reorder point reached but nothing to order (do_not_reorder,
//                      already at target, no quantity) — reason says which
//   reduce             health dead or excess (review: stop buying, clear stock)
//   watch              ok, but the order-by date falls within the next review
//                      period (policy review_days; none → never watch)
//   none               ok
//
//   run({ query })   reads the latest classify / forecast runs, demand buckets,
//                    positions (M10), lead times (M11), suppliers (M17) and
//                    policies; writes inv_recommendations under an inv_runs row
//                    (kind 'recommend'). Nothing else is written.

const SS = require('./safetyStock');
const RO = require('./reorder');
const TG = require('./targetStock');
const PQ = require('./purchaseQty');
const HE = require('./stockHealth');

const DAY = 24 * 3600 * 1000;
const istDay = (t) => new Date((t instanceof Date ? t.getTime() : typeof t === 'number' ? t : Date.parse(t)) + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const RANK = { low: 0, medium: 1, high: 2 };

// ctx: { partKey, asOf, forecast {per_week, rmse, method, confidence} | null, cls {abc, xyz, pattern} | null,
//        series [{week, value}], position (M10), lead (M11), policies (Map), brand, supplier, supplierCard (M17) | null }
function chain(ctx) {
  const common = { partKey: ctx.partKey, policies: ctx.policies, cls: ctx.cls, brand: ctx.brand, supplier: ctx.supplier };
  const values = (ctx.series || []).map((x) => Number(x.value) || 0);
  const safety = ctx.forecast ? SS.forPart({ ...common, forecast: ctx.forecast, lead: ctx.lead, series: values }) : { ss: null, protection_weeks: null, warnings: ['no forecast: no safety stock'] };
  const reorder = RO.forPart({ partKey: ctx.partKey, asOf: ctx.asOf, forecast: ctx.forecast || { per_week: 0 }, position: ctx.position, lead: ctx.lead, safety });
  const target = TG.forPart({ ...common, forecast: ctx.forecast || { per_week: 0 }, reorder });
  const purchase = PQ.forPart({ ...common, forecast: ctx.forecast || { per_week: 0 }, target });
  const health = HE.forPart({ ...common, forecast: ctx.forecast, series: ctx.series, position: ctx.position, reorder, target });
  return { ...ctx, safety, reorder, target, purchase, health };
}

function confidenceOf(c) {
  const parts = [];
  if (c.forecast && c.forecast.confidence) parts.push(c.forecast.confidence);
  else parts.push('low');
  if (c.lead && c.lead.confidence) parts.push(c.lead.confidence);
  else parts.push('low');
  if (!c.position || c.position.on_hand == null) parts.push('low');
  return parts.reduce((a, b) => (RANK[b] < RANK[a] ? b : a), 'high');
}

function decide(c) {
  const h = c.health || {};
  const ro = c.reorder || {};
  const pq = c.purchase || {};
  const pos = c.position || {};
  const today = istDay(c.asOf == null ? Date.now() : c.asOf);
  const reasons = [...(h.reasons || [])];
  const late = (pos.incoming_lines || []).filter((l) => l.overdue);
  let action = 'none';
  let qty = null;
  let urgent = false;

  if (h.status === 'unknown') action = 'insufficient_data';
  else if (h.status === 'out' || h.status === 'short' || h.status === 'reorder') {
    urgent = h.status !== 'reorder';
    if (pq.qty > 0) {
      action = 'order';
      qty = pq.qty;
      reasons.push(`order ${pq.qty} (${(pq.steps || []).join(' → ') || 'raw'})`);
    } else {
      action = 'hold';
      if ((pq.flags || []).includes('do_not_reorder')) reasons.push('marked do not reorder');
      else if (pq.qty === 0) reasons.push('already at target: nothing to order');
      else reasons.push('no order quantity could be worked out');
    }
    if (late.length) reasons.push(`chase ${late.length} overdue shipment line(s), ${late.reduce((s, l) => s + l.qty, 0)} pcs`);
  } else if (h.status === 'dead' || h.status === 'excess') {
    action = 'reduce';
    reasons.push(h.status === 'dead' ? 'stop buying; review clearing this stock' : `stop buying; ${h.excess_pcs} pcs above the excess line`);
  } else if (h.status === 'ok' && ro.rop == null) {
    action = 'insufficient_data';
    reasons.push('no reorder point (service level, lead time or forecast missing): cannot say when to order');
  } else if (h.status === 'ok') {
    const rw = c.safety && c.safety.review_weeks;
    if (rw > 0 && ro.order_by && ro.order_by <= addDays(today, Math.round(rw * 7))) {
      action = 'watch';
      reasons.push(`order by ${ro.order_by}, within the next review`);
    }
  }

  const warnings = [];
  for (const src of [c.lead, c.safety, ro, c.target, pq, h]) for (const w of (src && src.warnings) || []) if (!warnings.includes(w)) warnings.push(w);
  const card = c.supplierCard;
  return {
    part_key: c.partKey,
    action,
    rec_qty: qty,
    urgent,
    confidence: confidenceOf(c),
    reasons,
    warnings,
    numbers: {
      d_per_week: ro.d,
      on_hand: pos.on_hand == null ? null : pos.on_hand,
      incoming: pos.incoming_total || 0,
      position: ro.position,
      ss: c.safety ? c.safety.ss : null,
      ss_method: c.safety ? c.safety.method || null : null,
      rop: ro.rop,
      target: c.target ? c.target.target : null,
      raw_qty: c.target ? c.target.raw_qty : null,
      qty: pq.qty == null ? null : pq.qty,
      qty_steps: pq.steps || [],
      weeks_of_cover: h.weeks_of_cover == null ? null : h.weeks_of_cover,
      stockout_day: ro.stockout_day,
      order_by: ro.order_by,
      health: h.status,
      lead_days: c.lead ? c.lead.mean_days : null,
      flags: pq.flags || [],
    },
    inputs: {
      forecast: c.forecast ? { method: c.forecast.method || null, per_week: c.forecast.per_week, confidence: c.forecast.confidence || null, run_id: c.forecast.run_id || null } : null,
      class: c.cls ? { abc: c.cls.abc, xyz: c.cls.xyz, pattern: c.cls.pattern || null, run_id: c.cls.run_id || null } : null,
      lead: c.lead ? { basis: c.lead.basis, level: c.lead.level || null, covers: c.lead.covers || null, n: c.lead.n == null ? null : c.lead.n } : null,
      stock: { basis: pos.on_hand_basis || null, file_day: pos.file_day || null },
      supplier: c.supplier || null,
      supplier_on_time: card ? card.on_time_share : null,
      supplier_rank: card && card.rank ? card.rank : null,
    },
  };
}

const ORDER = { order: 0, hold: 1, watch: 2, reduce: 3, insufficient_data: 4, none: 5 };
// Most pressing first: urgent orders, orders, then the rest; earlier stockout first.
function sortRecs(recs) {
  return recs.slice().sort((a, b) => Number(b.urgent) - Number(a.urgent) || ORDER[a.action] - ORDER[b.action] || String(a.numbers.stockout_day || '9999').localeCompare(String(b.numbers.stockout_day || '9999')) || (a.part_key < b.part_key ? -1 : 1));
}

// ---------------------------------------------------------------- database

async function run({ query, asOf = Date.now(), weeks = 52, partKeys = null } = {}) {
  if (typeof query !== 'function') throw new Error('recommend needs a query function');
  const { weekOf, addWeeks, series } = require('./history');
  const r0 = await query("INSERT INTO inv_runs (kind) VALUES ('recommend') RETURNING id", []);
  const runId = r0 && r0.rows && r0.rows[0] ? r0.rows[0].id : null;
  try {
    const latest = async (kind) => {
      const r = await query("SELECT id FROM inv_runs WHERE kind = $1 AND status = 'ok' ORDER BY id DESC LIMIT 1", [kind]);
      return r && r.rows && r.rows[0] ? r.rows[0].id : null;
    };
    const clsRun = await latest('classify');
    const fcRun = await latest('forecast');
    const cr = clsRun ? await query('SELECT part_key, abc, xyz, pattern FROM inv_part_classes WHERE run_id = $1', [clsRun]) : { rows: [] };
    const fr = fcRun ? await query('SELECT part_key, method, per_week, rmse, confidence FROM inv_forecasts WHERE run_id = $1', [fcRun]) : { rows: [] };
    const classes = new Map(((cr && cr.rows) || []).map((x) => [x.part_key, { abc: x.abc, xyz: x.xyz, pattern: x.pattern, run_id: clsRun }]));
    const forecasts = new Map(((fr && fr.rows) || []).map((x) => [x.part_key, { method: x.method, per_week: x.per_week == null ? null : Number(x.per_week), rmse: x.rmse == null ? null : Number(x.rmse), confidence: x.confidence, run_id: fcRun }]));

    const positions = await require('./position').load({ query, asOf, partKeys });
    const keys = partKeys ? [...new Set(partKeys)] : [...new Set([...forecasts.keys(), ...positions.keys()])].sort();
    // A forecast part with no stock row and nothing coming is NOT unknown: absent from a complete
    // file means 0 on hand (M10). Found in the M21 preview: out-of-stock parts showed 'not enough data'.
    const missing = keys.filter((k) => !positions.has(k));
    if (missing.length) for (const [k, v] of await require('./position').load({ query, asOf, partKeys: missing })) positions.set(k, v);

    const toWeek = addWeeks(weekOf(asOf), -1);
    const fromWeek = addWeeks(toWeek, -(weeks - 1));
    const b = await query('SELECT part_key, week::text AS week, demand FROM inv_demand_buckets WHERE week >= $1::date AND week <= $2::date', [fromWeek, toWeek]);
    const buckets = ((b && b.rows) || []).map((x) => ({ part_key: x.part_key, week: x.week, demand: Number(x.demand) || 0 }));
    const first = await query('SELECT min(week)::text AS w FROM inv_demand_buckets', []);
    const histStart = first && first.rows && first.rows[0] && first.rows[0].w;
    const start = histStart && histStart > fromWeek ? histStart : fromWeek;

    const clsCode = new Map([...classes].map(([k, v]) => [k, v.abc && ['A', 'B', 'C'].includes(v.abc) ? v.abc + (['X', 'Y', 'Z'].includes(v.xyz) ? v.xyz : '') : null]));
    const leads = await require('./leadTime').load({ query, partKeys: keys, classes: clsCode });
    const sup = await require('./suppliers').load({ query, asOf });
    const cards = new Map([...sup.ranked, ...sup.unranked].filter((c) => c.supplier).map((c) => [c.supplier, c]));
    const policies = await require('./policies').load(query);
    const br = await query('SELECT part_key, brand FROM inv_parts WHERE part_key = ANY($1::text[])', [keys]);
    const brandOf = new Map(((br && br.rows) || []).map((x) => [x.part_key, x.brand]));

    const recs = keys.map((k) => {
      const lead = leads.get(k) || { mean_days: null, basis: 'unknown', warnings: [] };
      const supplier = lead.supplier || null;
      const c = chain({
        partKey: k,
        asOf,
        forecast: forecasts.get(k) || null,
        cls: classes.get(k) || null,
        series: series(buckets, k, start, toWeek),
        position: positions.get(k),
        lead,
        policies,
        brand: brandOf.get(k) || null,
        supplier,
        supplierCard: supplier ? cards.get(String(supplier).trim().toUpperCase()) || null : null,
      });
      return decide(c);
    });
    if (recs.length) {
      await query(
        `INSERT INTO inv_recommendations (run_id, part_key, action, rec_qty, numbers, reasons, warnings, inputs, confidence)
         SELECT $1, part_key, action, rec_qty, numbers, reasons, warnings, inputs, confidence
           FROM jsonb_to_recordset($2::jsonb) AS x(part_key text, action text, rec_qty numeric, numbers jsonb, reasons jsonb,
             warnings jsonb, inputs jsonb, confidence text)`,
        [runId, JSON.stringify(recs.map((r) => ({ ...r, numbers: { ...r.numbers, urgent: r.urgent } })))],
      );
    }
    const counts = { parts: recs.length, classify_run: clsRun, forecast_run: fcRun, action: recs.reduce((o, r) => ((o[r.action] = (o[r.action] || 0) + 1), o), {}), urgent: recs.filter((r) => r.urgent && r.action === 'order').length };
    await query("UPDATE inv_runs SET status = 'ok', finished_at = now(), counts = $2 WHERE id = $1", [runId, JSON.stringify(counts)]);
    return { runId, counts, recs: sortRecs(recs) };
  } catch (e) {
    await query("UPDATE inv_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1", [runId, String((e && e.message) || e).slice(0, 200)]).catch(() => {});
    throw e;
  }
}

module.exports = { chain, decide, sortRecs, run };
