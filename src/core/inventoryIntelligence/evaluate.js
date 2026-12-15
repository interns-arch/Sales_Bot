'use strict';
// M24 — how the plan did (docs/inventory-intelligence/INVENTORY_FORMULAS.md, M24).
//
// Three measured checks, no new advice:
//
// 1. FORECAST vs ACTUAL. A forecast (M9) speaks for the weeks from the week it
//    was made until the part's next forecast. Each of those weeks, once
//    complete and built (M7 demand buckets), is one pair: forecast per_week vs
//    the week's demand (a part with no bucket that week sold 0).
//      MAE  = Σ|f − a| / weeks        WAPE = Σ|f − a| / Σa        bias = Σ(f − a) / Σa
//    WAPE and bias are left empty when nothing sold (Σa = 0), never divided by 0.
//    A week is SETTLED once the daily history rebuild no longer touches it
//    (older than orchestrator POLICY.historyWeeks); only settled pairs are
//    written to inv_evaluations (append-only, so they never go stale). Newer
//    weeks are shown as provisional and not stored.
//
// 2. STOCKOUTS the plan warned of. A stockout starts on a day the warehouse
//    file is complete (position M10 rule) and the part has 0 there after a
//    complete day with stock (or on the first day looked at). It was WARNED if
//    the part's latest advice before that day was order or watch; MISSED if
//    the advice was anything else; NO ADVICE if not enough data or none.
//    Short files are skipped, never read as 0.
//
// 3. DECISIONS. Each accept / change / reject, and whether the part ran out
//    on a later day (any reason: a count to look at, not a verdict).
//
// Pure: pairs, accuracy, stockoutStarts, classifyStockouts, decisionOutcomes.
// I/O: run (writes settled pairs), report (reads, writes nothing).

const { weekOf, addWeeks } = require('./history');
const position = require('./position');
const orchestrator = require('./orchestrator');

const DAY = 24 * 3600 * 1000;
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const r4 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 1e4) / 1e4);
const istDay = position.istDay;

// forecasts: [{ id, part_key, made_week, per_week }]; demand: Map part_key -> Map week -> qty;
// fromWeek..toWeek: the complete, built weeks to look at.
function pairs(forecasts, demand, fromWeek, toWeek) {
  const byPart = new Map();
  for (const f of forecasts) {
    if (f.per_week == null) continue;
    if (!byPart.has(f.part_key)) byPart.set(f.part_key, []);
    byPart.get(f.part_key).push(f);
  }
  const out = [];
  for (const [part, list] of byPart) {
    // Same week, several runs: the latest one speaks for it.
    list.sort((a, b) => (a.made_week < b.made_week ? -1 : a.made_week > b.made_week ? 1 : num(a.id) - num(b.id)));
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      const next = list.slice(i + 1).find((x) => x.made_week > f.made_week);
      if (list[i + 1] && list[i + 1].made_week === f.made_week) continue;
      const last = next ? addWeeks(next.made_week, -1) : toWeek;
      for (let w = f.made_week > fromWeek ? f.made_week : fromWeek; w <= last && w <= toWeek; w = addWeeks(w, 1)) {
        const a = (demand.get(part) && demand.get(part).get(w)) || 0;
        out.push({ forecast_id: f.id, part_key: part, week: w, forecast: num(f.per_week), actual: num(a) });
      }
    }
  }
  return out.sort((a, b) => (a.part_key < b.part_key ? -1 : a.part_key > b.part_key ? 1 : a.week < b.week ? -1 : 1));
}

// rows: [{ forecast, actual }]
function accuracy(rows) {
  const weeks = rows.length;
  const f = rows.reduce((s, r) => s + num(r.forecast), 0);
  const a = rows.reduce((s, r) => s + num(r.actual), 0);
  const abs = rows.reduce((s, r) => s + Math.abs(num(r.forecast) - num(r.actual)), 0);
  return {
    weeks,
    parts: new Set(rows.map((r) => r.part_key)).size,
    forecast: r4(f),
    actual: r4(a),
    mae: weeks ? r4(abs / weeks) : null,
    wape: a > 0 ? r4(abs / a) : null,
    bias: a > 0 ? r4((f - a) / a) : null,
  };
}

// files: [{ day, rows }] every stock-file day in order; onHand: Map part -> Map day -> qty (policy warehouses).
// -> Map part -> [day a stockout began]
function stockoutStarts(files, onHand, parts, { minFileShare = position.POLICY.minFileShare } = {}) {
  const sorted = [...files].sort((a, b) => (a.day < b.day ? -1 : 1));
  const complete = [];
  for (let i = 0; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    if (!prev || num(sorted[i].rows) >= minFileShare * num(prev.rows)) complete.push(sorted[i].day);
  }
  const out = new Map();
  for (const part of parts) {
    const days = onHand.get(part) || new Map();
    let had = null; // unknown before the first complete day
    const starts = [];
    for (const d of complete) {
      const out0 = num(days.get(d)) <= 0;
      if (out0 && had !== false) starts.push(d);
      had = !out0;
    }
    if (starts.length) out.set(part, starts);
  }
  return out;
}

// starts: Map part -> [day]; advice: Map part -> [{ day, action }] (the day a plan was made).
function classifyStockouts(starts, advice) {
  const list = [];
  for (const [part, days] of starts) {
    const recs = (advice.get(part) || []).slice().sort((a, b) => (a.day < b.day ? -1 : 1));
    for (const day of days) {
      const before = recs.filter((r) => r.day < day).pop();
      const action = before ? before.action : null;
      const verdict = !before || action === 'insufficient_data' ? 'no_advice' : action === 'order' || action === 'watch' ? 'warned' : 'missed';
      list.push({ part_key: part, day, advice: action, advice_day: before ? before.day : null, verdict });
    }
  }
  list.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : a.part_key < b.part_key ? -1 : 1));
  const count = (v) => list.filter((x) => x.verdict === v).length;
  return { total: list.length, warned: count('warned'), missed: count('missed'), no_advice: count('no_advice'), list };
}

// decisions: [{ part_key, decision, day }]; starts as above.
function decisionOutcomes(decisions, starts) {
  const out = {};
  for (const d of decisions) {
    const o = (out[d.decision] = out[d.decision] || { n: 0, ran_out_after: 0 });
    o.n++;
    if ((starts.get(d.part_key) || []).some((s) => s > d.day)) o.ran_out_after++;
  }
  return out;
}

// The rebuild touches the current week and the historyWeeks - 1 before it; the week before those is settled.
const settledThrough = (asOf, p = orchestrator.POLICY) => addWeeks(weekOf(asOf), -p.historyWeeks);
const lastComplete = (asOf) => addWeeks(weekOf(asOf), -1);

async function loadPairs(query, fromWeek, toWeek) {
  const fr = await query(
    `SELECT f.id, f.part_key, f.per_week, ru.started_at FROM inv_forecasts f JOIN inv_runs ru ON ru.id = f.run_id
      WHERE ru.status = 'ok' AND f.per_week IS NOT NULL ORDER BY f.id`,
    [],
  );
  const forecasts = ((fr && fr.rows) || []).map((x) => ({ id: Number(x.id), part_key: x.part_key, per_week: x.per_week, made_week: weekOf(x.started_at) }));
  // Weeks the history has been built for: past the last built week nothing is known yet.
  const built = await query('SELECT max(week)::text AS w FROM inv_demand_buckets', []);
  const maxBuilt = built && built.rows && built.rows[0] && built.rows[0].w;
  if (!maxBuilt || !forecasts.length) return [];
  const to = maxBuilt < toWeek ? maxBuilt : toWeek;
  const b = await query('SELECT part_key, week::text AS week, demand FROM inv_demand_buckets WHERE week >= $1::date AND week <= $2::date', [fromWeek, to]);
  const demand = new Map();
  for (const x of (b && b.rows) || []) {
    if (!demand.has(x.part_key)) demand.set(x.part_key, new Map());
    demand.get(x.part_key).set(x.week, num(x.demand));
  }
  return pairs(forecasts, demand, fromWeek, to);
}

// Writes the settled forecast/actual pairs not written before. deps: { query, asOf? }
async function run({ query, asOf = Date.now() } = {}) {
  if (typeof query !== 'function') throw new Error('evaluate needs a query function');
  const r0 = await query("INSERT INTO inv_runs (kind) VALUES ('evaluate') RETURNING id", []);
  const runId = r0 && r0.rows && r0.rows[0] ? r0.rows[0].id : null;
  try {
    const through = settledThrough(asOf);
    const first = await query('SELECT min(week)::text AS w FROM inv_demand_buckets', []);
    const from = (first && first.rows && first.rows[0] && first.rows[0].w) || through;
    const rows = from <= through ? await loadPairs(query, from, through) : [];
    let written = 0;
    if (rows.length) {
      const res = await query(
        `INSERT INTO inv_evaluations (forecast_id, part_key, period_from, period_to, forecast, actual)
         SELECT forecast_id, part_key, week, week + 6, forecast, actual
           FROM jsonb_to_recordset($1::jsonb) AS x(forecast_id bigint, part_key text, week date, forecast numeric, actual numeric)
         ON CONFLICT (forecast_id, period_from) DO NOTHING`,
        [JSON.stringify(rows)],
      );
      written = (res && (res.rowCount != null ? res.rowCount : res.affectedRows)) || 0;
    }
    const counts = { settledThrough: through, pairs: rows.length, written };
    await query("UPDATE inv_runs SET status = 'ok', finished_at = now(), counts = $2 WHERE id = $1", [runId, JSON.stringify(counts)]);
    return { runId, ...counts };
  } catch (e) {
    await query("UPDATE inv_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1", [runId, String((e && e.message) || e).slice(0, 200)]).catch(() => {});
    throw e;
  }
}

// What the page and the PDF show. weeks: how far back to look (default the history rebuild window).
async function report({ query, asOf = Date.now(), weeks = orchestrator.POLICY.historyWeeks, policy = {} } = {}) {
  if (typeof query !== 'function') throw new Error('evaluate needs a query function');
  const p = { ...position.POLICY, ...policy };
  const through = settledThrough(asOf);
  const fromWeek = addWeeks(lastComplete(asOf), -(weeks - 1));

  // 1. Forecasts: settled (stored) and provisional (newer complete weeks, worked out now).
  const st = await query('SELECT part_key, forecast, actual FROM inv_evaluations WHERE period_from >= $1::date', [fromWeek]);
  const settled = accuracy(((st && st.rows) || []).map((x) => ({ part_key: x.part_key, forecast: x.forecast, actual: x.actual })));
  const provFrom = addWeeks(through, 1) > fromWeek ? addWeeks(through, 1) : fromWeek;
  const prov = await loadPairs(query, provFrom, lastComplete(asOf));
  const provisional = accuracy(prov);
  const worst = Object.values(
    prov.reduce((o, r) => {
      const x = (o[r.part_key] = o[r.part_key] || { part_key: r.part_key, forecast: 0, actual: 0, abs: 0, weeks: 0 });
      x.forecast += r.forecast;
      x.actual += r.actual;
      x.abs += Math.abs(r.forecast - r.actual);
      x.weeks++;
      return o;
    }, {}),
  )
    .sort((a, b) => b.abs - a.abs || (a.part_key < b.part_key ? -1 : 1))
    .slice(0, 10)
    .map((x) => ({ ...x, forecast: r4(x.forecast), actual: r4(x.actual), abs: r4(x.abs) }));

  // 2 and 3. Stockouts and decisions since the window began.
  const fromDay = fromWeek;
  const toDay = istDay(asOf);
  const adv = await query(
    `SELECT r.part_key, r.action, ru.started_at FROM inv_recommendations r JOIN inv_runs ru ON ru.id = r.run_id
      WHERE ru.kind = 'recommend' AND ru.status = 'ok' AND ru.started_at >= ($1::date - 7) AND ru.started_at <= $2`,
    [fromDay, new Date(asOf).toISOString()],
  );
  const advice = new Map();
  for (const x of (adv && adv.rows) || []) {
    if (!advice.has(x.part_key)) advice.set(x.part_key, []);
    advice.get(x.part_key).push({ day: istDay(x.started_at), action: x.action });
  }
  const dec = await query(
    `SELECT r.part_key, d.decision, d.decided_at FROM inv_decisions d JOIN inv_recommendations r ON r.id = d.recommendation_id
      WHERE d.decided_at >= $1::date AND d.decided_at <= $2`,
    [fromDay, new Date(asOf).toISOString()],
  );
  const decisions = ((dec && dec.rows) || []).map((x) => ({ part_key: x.part_key, decision: x.decision, day: istDay(x.decided_at) }));
  const parts = [...new Set([...advice.keys(), ...decisions.map((d) => d.part_key)])];
  let starts = new Map();
  if (parts.length) {
    const fd = await query("SELECT day::text AS day, count(*)::int AS n FROM inv_stock_snapshots WHERE source = 'stock_csv' AND day >= ($1::date - 7) AND day <= $2::date GROUP BY day ORDER BY day", [fromDay, toDay]);
    const files = ((fd && fd.rows) || []).map((x) => ({ day: x.day, rows: x.n }));
    const oh = await query(
      `SELECT part_key, day::text AS day, sum(on_hand) AS q FROM inv_stock_snapshots
        WHERE source = 'stock_csv' AND day >= ($1::date - 7) AND day <= $2::date AND upper(warehouse) = ANY($3::text[]) AND part_key = ANY($4::text[])
        GROUP BY part_key, day`,
      [fromDay, toDay, p.warehouses.map((w) => w.toUpperCase()), parts],
    );
    const onHand = new Map();
    for (const x of (oh && oh.rows) || []) {
      if (!onHand.has(x.part_key)) onHand.set(x.part_key, new Map());
      onHand.get(x.part_key).set(x.day, num(x.q));
    }
    starts = stockoutStarts(files, onHand, parts, p);
    // Only stockouts inside the window count (the week before is for "had stock").
    for (const [k, v] of starts) {
      const inWin = v.filter((d) => d >= fromDay);
      if (inWin.length) starts.set(k, inWin);
      else starts.delete(k);
    }
  }
  const stockouts = classifyStockouts(starts, advice);
  stockouts.list = stockouts.list.slice(0, 20);
  return {
    fromWeek,
    toWeek: lastComplete(asOf),
    settledThrough: through,
    forecast: { settled, provisional, worst },
    stockouts,
    decisions: decisionOutcomes(decisions, starts),
  };
}

// For the plan PDF: the report, or null when it cannot be read (the plan goes out without it).
async function reportOrNull(deps) {
  try {
    return await report(deps);
  } catch (_) {
    return null;
  }
}

module.exports = { reportOrNull, pairs, accuracy, stockoutStarts, classifyStockouts, decisionOutcomes, settledThrough, run, report };
