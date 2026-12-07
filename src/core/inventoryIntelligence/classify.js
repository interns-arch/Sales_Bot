'use strict';
// M8 — ABC / XYZ / demand pattern (docs/inventory-intelligence/INVENTORY_FORMULAS.md, M8).
//
// Pure: weekly demand series (M7, zeros filled) and MRP in, classes out.
//
//   pattern  Syntetos–Boylan on the weekly series:
//              ADI = weeks / weeks with demand, CV² = (sd / mean)² of the
//              NON-ZERO weeks; cut-offs 1.32 and 0.49 (policy):
//              smooth (ADI<1.32, CV²<0.49) · erratic (ADI<1.32, CV²≥0.49)
//              intermittent (ADI≥1.32, CV²<0.49) · lumpy (both ≥)
//            → picks forecasting candidates (M9).
//   xyz      CV of the whole weekly series, zeros included: X < 0.5 ≤ Y < 1.0 ≤ Z
//            (policy) → how safety stock is computed (M12: Z by bootstrap).
//   abc      Pareto on value = demand over the period × MRP: A up to 80 % of the
//            total value, B to 95 %, C the rest (policy). Purchase cost is
//            confidential and not approved as a basis yet, so MRP is used;
//            a part with no known MRP is 'unpriced' (never guessed), a part
//            with no demand is 'N'.
//
// Too little history (fewer than minWeeks, or fewer than minNonzero weeks
// with demand) → 'insufficient' — a class is never made up from two points.

const POLICY = {
  minWeeks: 8,
  minNonzero: 2,
  adiCut: 1.32,
  cv2Cut: 0.49,
  xCut: 0.5,
  yCut: 1.0,
  aShare: 0.8,
  bShare: 0.95,
};

const round = (v, d = 4) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

function stats(values) {
  const n = values.length;
  if (!n) return { n: 0, mean: 0, sd: 0 };
  const mean = values.reduce((s, v) => s + v, 0) / n;
  // Population sd: the weeks are the whole period, not a sample of it.
  const sd = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / n);
  return { n, mean, sd };
}

// One part's weekly values → pattern / xyz with the numbers behind them.
function demandClass(values, policy = {}) {
  const p = { ...POLICY, ...policy };
  const v = (values || []).map((x) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Number(x) : 0));
  const weeks = v.length;
  const nz = v.filter((x) => x > 0);
  const total = v.reduce((s, x) => s + x, 0);
  const all = stats(v);
  const out = { weeks, nonzero_weeks: nz.length, total_demand: round(total, 2), mean_week: round(all.mean), cv: null, adi: null, cv2: null, pattern: 'insufficient', xyz: 'insufficient' };
  if (total === 0) return { ...out, pattern: 'none', xyz: 'none' };
  if (weeks < p.minWeeks || nz.length < p.minNonzero) return out;
  const cv = all.mean > 0 ? all.sd / all.mean : null;
  const nzs = stats(nz);
  const adi = weeks / nz.length;
  const cv2 = nzs.mean > 0 ? (nzs.sd / nzs.mean) ** 2 : 0;
  const pattern = adi < p.adiCut ? (cv2 < p.cv2Cut ? 'smooth' : 'erratic') : cv2 < p.cv2Cut ? 'intermittent' : 'lumpy';
  const xyz = cv < p.xCut ? 'X' : cv < p.yCut ? 'Y' : 'Z';
  return { ...out, cv: round(cv), adi: round(adi), cv2: round(cv2), pattern, xyz };
}

// parts: [{ part_key, total, mrp }] → Map part_key → { abc, value, value_share, mrp }
// Ranked by value (high first), ties by part_key, so the same input always gives the same classes.
function abc(parts, policy = {}) {
  const p = { ...POLICY, ...policy };
  const out = new Map();
  const priced = [];
  for (const x of parts || []) {
    const total = Number(x.total) || 0;
    const mrp = Number(x.mrp) > 0 ? Number(x.mrp) : null;
    if (total <= 0) out.set(x.part_key, { abc: 'N', value: 0, value_share: 0, mrp });
    else if (mrp == null) out.set(x.part_key, { abc: 'unpriced', value: null, value_share: null, mrp: null });
    else priced.push({ part_key: x.part_key, value: total * mrp, mrp });
  }
  priced.sort((a, b) => b.value - a.value || (a.part_key < b.part_key ? -1 : a.part_key > b.part_key ? 1 : 0));
  const sum = priced.reduce((s, x) => s + x.value, 0);
  let before = 0;
  for (const x of priced) {
    // A part is in A if the cumulative share BEFORE it is under the A cut-off,
    // so the part that crosses 80 % is still A (the top part is always A).
    const cls = before / sum < p.aShare ? 'A' : before / sum < p.bShare ? 'B' : 'C';
    out.set(x.part_key, { abc: cls, value: round(x.value, 2), value_share: round(x.value / sum, 6), mrp: x.mrp });
    before += x.value;
  }
  return out;
}

// Everything for a set of parts. seriesByPart: Map part_key → [weekly values]; mrpByPart: Map part_key → mrp.
// -> [{ part_key, abc, xyz, pattern, …numbers }], sorted by part_key
function classifyAll(seriesByPart, mrpByPart, policy = {}) {
  const rows = [];
  const totals = [];
  for (const [part, values] of seriesByPart) {
    const d = demandClass(values, policy);
    rows.push({ part_key: part, ...d });
    totals.push({ part_key: part, total: d.total_demand, mrp: mrpByPart && mrpByPart.get(part) });
  }
  const a = abc(totals, policy);
  return rows
    .map((r) => ({ ...r, ...a.get(r.part_key) }))
    .sort((x, y) => (x.part_key < y.part_key ? -1 : x.part_key > y.part_key ? 1 : 0));
}

// ---------------------------------------------------------------- database

const { series, weekOf, addWeeks } = require('./history');

// Classify every part with demand in the last `weeks` complete weeks before
// `asOf`'s week. History before `historyStart` (the day capture began) is not zeros we
// know about, so the series starts at the later of the two.
// deps: { query, asOf?, weeks?, historyStart?, policy? } -> { runId, parts, counts }
async function run({ query, asOf = Date.now(), weeks = 52, historyStart = null, policy = {} } = {}) {
  if (typeof query !== 'function') throw new Error('classify needs a query function');
  // The last COMPLETE week: the current one is still filling and would read as a dip.
  const toWeek = addWeeks(weekOf(asOf), -1);
  let fromWeek = addWeeks(toWeek, -(weeks - 1));
  const r0 = await query("INSERT INTO inv_runs (kind) VALUES ('classify') RETURNING id", []);
  const runId = r0 && r0.rows && r0.rows[0] ? r0.rows[0].id : null;
  try {
    if (!historyStart) {
      const first = await query('SELECT min(week)::text AS w FROM inv_demand_buckets', []);
      historyStart = first && first.rows && first.rows[0] && first.rows[0].w;
    }
    if (historyStart && weekOf(historyStart + 'T12:00:00Z') > fromWeek) fromWeek = weekOf(historyStart + 'T12:00:00Z');
    const b = await query('SELECT part_key, week::text AS week, demand FROM inv_demand_buckets WHERE week >= $1::date AND week <= $2::date', [fromWeek, toWeek]);
    const buckets = ((b && b.rows) || []).map((x) => ({ part_key: x.part_key, week: x.week, demand: Number(x.demand) || 0 }));
    const parts = [...new Set(buckets.map((x) => x.part_key))];
    const m = await query(
      `SELECT DISTINCT ON (part_key) part_key, mrp FROM inv_stock_snapshots
        WHERE mrp IS NOT NULL AND part_key = ANY($1::text[]) ORDER BY part_key, day DESC`,
      [parts],
    );
    const mrp = new Map(((m && m.rows) || []).map((x) => [x.part_key, Number(x.mrp)]));
    const seriesBy = new Map(parts.map((p) => [p, series(buckets, p, fromWeek, toWeek).map((x) => x.value)]));
    const rows = classifyAll(seriesBy, mrp, policy);
    if (rows.length) {
      await query(
        `INSERT INTO inv_part_classes (run_id, part_key, abc, xyz, pattern, weeks, nonzero_weeks, total_demand, mean_week, cv, adi, cv2, mrp, value, value_share)
         SELECT $1, part_key, abc, xyz, pattern, weeks, nonzero_weeks, total_demand, mean_week, cv, adi, cv2, mrp, value, value_share
           FROM jsonb_to_recordset($2::jsonb) AS x(part_key text, abc text, xyz text, pattern text, weeks int, nonzero_weeks int, total_demand numeric,
             mean_week numeric, cv numeric, adi numeric, cv2 numeric, mrp numeric, value numeric, value_share numeric)`,
        [runId, JSON.stringify(rows)],
      );
    }
    const count = (k) => rows.reduce((o, r) => ((o[r[k]] = (o[r[k]] || 0) + 1), o), {});
    const counts = { fromWeek, toWeek, parts: rows.length, abc: count('abc'), xyz: count('xyz'), pattern: count('pattern') };
    await query("UPDATE inv_runs SET status = 'ok', finished_at = now(), counts = $2 WHERE id = $1", [runId, JSON.stringify(counts)]);
    return { runId, parts: rows.length, counts };
  } catch (e) {
    await query("UPDATE inv_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1", [runId, String((e && e.message) || e).slice(0, 200)]).catch(() => {});
    throw e;
  }
}

module.exports = { demandClass, abc, classifyAll, run, stats, POLICY };
