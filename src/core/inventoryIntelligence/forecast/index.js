'use strict';
// M9 — forecast every classified part and store it (inv_forecasts).
// Reads the latest successful classify run (M8) for each part's pattern and
// the same weekly series M8 used; writes one row per part under a new run.

const { choose } = require('./select');
const methods = require('./methods');
const { series, weekOf, addWeeks } = require('../history');

// deps: { query, asOf?, weeks?, historyStart?, policy? } -> { runId, parts, counts }
async function run({ query, asOf = Date.now(), weeks = 52, historyStart = null, policy = {} } = {}) {
  if (typeof query !== 'function') throw new Error('forecast needs a query function');
  // The last COMPLETE week: the current one is still filling and would read as a dip.
  const toWeek = addWeeks(weekOf(asOf), -1);
  let fromWeek = addWeeks(toWeek, -(weeks - 1));
  const r0 = await query("INSERT INTO inv_runs (kind) VALUES ('forecast') RETURNING id", []);
  const runId = r0 && r0.rows && r0.rows[0] ? r0.rows[0].id : null;
  try {
    const cls = await query(
      `SELECT c.part_key, c.pattern FROM inv_part_classes c
        WHERE c.run_id = (SELECT id FROM inv_runs WHERE kind = 'classify' AND status = 'ok' ORDER BY id DESC LIMIT 1)`,
      [],
    );
    const patterns = new Map(((cls && cls.rows) || []).map((x) => [x.part_key, x.pattern]));
    if (!historyStart) {
      const first = await query('SELECT min(week)::text AS w FROM inv_demand_buckets', []);
      historyStart = first && first.rows && first.rows[0] && first.rows[0].w;
    }
    if (historyStart && weekOf(historyStart + 'T12:00:00Z') > fromWeek) fromWeek = weekOf(historyStart + 'T12:00:00Z');
    const b = await query('SELECT part_key, week::text AS week, demand FROM inv_demand_buckets WHERE week >= $1::date AND week <= $2::date', [fromWeek, toWeek]);
    const buckets = ((b && b.rows) || []).map((x) => ({ part_key: x.part_key, week: x.week, demand: Number(x.demand) || 0 }));
    const parts = [...new Set([...patterns.keys(), ...buckets.map((x) => x.part_key)])].sort();
    const rows = parts.map((part) => {
      const y = series(buckets, part, fromWeek, toWeek).map((x) => x.value);
      const f = choose(y, patterns.get(part) || 'insufficient', policy);
      return { part_key: part, ...f, params: { ...f.params, holdout: f.holdout, pattern: f.pattern, tried: f.tried } };
    });
    if (rows.length) {
      await query(
        `INSERT INTO inv_forecasts (run_id, part_key, method, params, per_week, mae, wape, bias, rmse, weeks, confidence)
         SELECT $1, part_key, method, params, per_week, mae, wape, bias, rmse, weeks, confidence
           FROM jsonb_to_recordset($2::jsonb) AS x(part_key text, method text, params jsonb, per_week numeric, mae numeric, wape numeric,
             bias numeric, rmse numeric, weeks int, confidence text)`,
        [runId, JSON.stringify(rows)],
      );
    }
    const count = (k) => rows.reduce((o, r) => ((o[r[k]] = (o[r[k]] || 0) + 1), o), {});
    const counts = { fromWeek, toWeek, parts: rows.length, method: count('method'), confidence: count('confidence') };
    await query("UPDATE inv_runs SET status = 'ok', finished_at = now(), counts = $2 WHERE id = $1", [runId, JSON.stringify(counts)]);
    return { runId, parts: rows.length, counts };
  } catch (e) {
    await query("UPDATE inv_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1", [runId, String((e && e.message) || e).slice(0, 200)]).catch(() => {});
    throw e;
  }
}

module.exports = { run, choose, methods };
