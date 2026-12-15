'use strict';
// INVENTORY INTELLIGENCE — reading the stored plan (M19 rows), shared by the
// dashboard API (M21/M22) and the staff WhatsApp tools (M23). Read only.

function liveQuery() {
  const kb = require('../kb/db');
  if (!kb.configured() || !kb.ok()) return null;
  return (text, params) => kb.pool().query(text, params);
}

const num = (v) => (v == null ? null : Number(v));
const rowOut = (r) => ({
  id: Number(r.id),
  run_id: Number(r.run_id),
  part_key: r.part_key,
  part_no: r.part_no || r.part_key,
  name: r.name || null,
  brand: r.brand || null,
  action: r.action,
  rec_qty: num(r.rec_qty),
  confidence: r.confidence,
  urgent: Boolean(r.numbers && (r.numbers.urgent === true || r.numbers.urgent === 'true')),
  numbers: r.numbers || {},
  reasons: r.reasons || [],
  warnings: r.warnings || [],
  inputs: r.inputs || {},
  created_at: r.created_at,
  decision: r.decision ? { decision: r.decision, qty: num(r.d_qty), reason: r.d_reason || null, by: r.d_by, at: r.d_at } : null,
});
const ORDER = { order: 0, hold: 1, watch: 2, reduce: 3, insufficient_data: 4, none: 5 };
const sortRows = (rows) =>
  rows.sort((a, b) => Number(b.urgent) - Number(a.urgent) || ORDER[a.action] - ORDER[b.action] || String(a.numbers.stockout_day || '9999').localeCompare(String(b.numbers.stockout_day || '9999')) || (a.part_key < b.part_key ? -1 : 1));

const SELECT = `SELECT r.id, r.run_id, r.part_key, p.part_no, p.name, p.brand, r.action, r.rec_qty, r.confidence, r.numbers, r.reasons, r.warnings, r.inputs, r.created_at,
       d.decision, d.qty AS d_qty, d.reason AS d_reason, d.decided_by AS d_by, d.decided_at AS d_at
     FROM inv_recommendations r
     LEFT JOIN inv_parts p ON p.part_key = r.part_key
     LEFT JOIN LATERAL (SELECT * FROM inv_decisions x WHERE x.recommendation_id = r.id ORDER BY x.decided_at DESC, x.id DESC LIMIT 1) d ON true`;

async function latestRun(q) {
  const r = await q("SELECT id, started_at, finished_at, counts FROM inv_runs WHERE kind = 'recommend' AND status = 'ok' ORDER BY id DESC LIMIT 1", []);
  return r && r.rows && r.rows[0] ? r.rows[0] : null;
}

// The latest plan, sorted as the page shows it.
async function latestPlan(q) {
  const run = await latestRun(q);
  const r = run ? await q(`${SELECT} WHERE r.run_id = $1`, [run.id]) : { rows: [] };
  return { run, rows: sortRows(((r && r.rows) || []).map(rowOut)) };
}

// IST calendar day of a run, for file names.
const runDay = (run) => (run ? new Date(new Date(run.started_at).getTime() + 5.5 * 3600e3).toISOString().slice(0, 10) : 'none');

module.exports = { liveQuery, rowOut, sortRows, SELECT, latestRun, latestPlan, runDay };
