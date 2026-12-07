'use strict';
// M21 — Inventory Intelligence API for the dashboard (docs/inventory-intelligence).
//
// Staff only: behind the dashboard sign-in (guard) and INVENTORY_DASHBOARD_ENABLED
// (off → every route answers 404 "switched off"). Reading is for any signed-in
// admin; a decision (accept / reject / change qty) is Super Admin only and is
// recorded in inv_decisions with who, when and why — nothing is ordered.
// Supplier names are internal and appear only here; no route serves a customer.
//
//   GET  /api/inventory/status                 switches, tables, last daily run
//   GET  /api/inventory/recommendations        latest run's rows (action, q, limit), latest decision each
//   GET  /api/inventory/part/:key              one part: latest row in full, its last 10 rows, decisions
//   GET  /api/inventory/health                 counts per health status in the latest run
//   GET  /api/inventory/suppliers              measured scorecard (M17)
//   GET  /api/inventory/plan.pdf | guide.pdf   the plan as a PDF (M22), the staff guide
//   POST /api/inventory/recommendations/:id/decision   { decision, qty?, reason? }

const cfg = require('../core/inventoryIntelligence/config');

const ACTIONS = ['order', 'hold', 'watch', 'reduce', 'insufficient_data', 'none'];
const DECISIONS = ['accepted', 'rejected', 'modified'];

function liveQuery() {
  const kb = require('../core/kb/db');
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

// deps: { guard, requireSuper, isSuper, query? () => query fn } — query injectable for tests
function mount(app, { guard, requireSuper, isSuper, query = liveQuery } = {}) {
  const express = require('express');
  const on = (req, res, next) => (cfg.dashboard() ? next() : res.status(404).json({ error: 'Inventory planning is switched off' }));
  const db = (res) => {
    const q = query();
    if (!q) res.status(503).json({ error: 'The database is not reachable right now' });
    return q;
  };
  // Errors are logged and answered in plain words — no SQL or stack to the page.
  const safe = (fn) => async (req, res) => {
    try {
      const q = db(res);
      if (!q) return;
      const out = await fn(req, q, res);
      if (out !== undefined && !res.headersSent) res.json(out);
    } catch (e) {
      const msg = String((e && e.message) || e);
      try {
        require('../store').log('inv', 'api ' + req.path + ': ' + msg.slice(0, 160));
      } catch (_) {
        /* logging is best effort */
      }
      if (!res.headersSent) res.status(/does not exist/i.test(msg) ? 503 : 500).json({ error: /does not exist/i.test(msg) ? 'Inventory tables are not set up yet' : 'Could not read inventory data' });
    }
  };
  const latestRun = async (q) => {
    const r = await q("SELECT id, started_at, finished_at, counts FROM inv_runs WHERE kind = 'recommend' AND status = 'ok' ORDER BY id DESC LIMIT 1", []);
    return r && r.rows && r.rows[0] ? r.rows[0] : null;
  };
  const SELECT = `SELECT r.id, r.run_id, r.part_key, p.part_no, p.name, p.brand, r.action, r.rec_qty, r.confidence, r.numbers, r.reasons, r.warnings, r.inputs, r.created_at,
       d.decision, d.qty AS d_qty, d.reason AS d_reason, d.decided_by AS d_by, d.decided_at AS d_at
     FROM inv_recommendations r
     LEFT JOIN inv_parts p ON p.part_key = r.part_key
     LEFT JOIN LATERAL (SELECT * FROM inv_decisions x WHERE x.recommendation_id = r.id ORDER BY x.decided_at DESC, x.id DESC LIMIT 1) d ON true`;

  app.get(
    '/api/inventory/status',
    guard,
    on,
    safe(async (req, q) => {
      const t = await q("SELECT to_regclass('inv_runs') IS NOT NULL AS ok", []);
      const tables = Boolean(t && t.rows && t.rows[0] && t.rows[0].ok);
      let daily = null;
      let recommend = null;
      if (tables) {
        const d = await q("SELECT id, status, started_at, finished_at, counts, error FROM inv_runs WHERE kind = 'daily' ORDER BY id DESC LIMIT 1", []);
        daily = d && d.rows && d.rows[0] ? d.rows[0] : null;
        recommend = await latestRun(q);
      }
      return { enabled: cfg.enabled(), dashboard: cfg.dashboard(), tables, daily, recommend, superAdmin: Boolean(isSuper && isSuper(req)) };
    }),
  );

  app.get(
    '/api/inventory/recommendations',
    guard,
    on,
    safe(async (req, q) => {
      const run = await latestRun(q);
      if (!run) return { run: null, rows: [], counts: {} };
      const action = ACTIONS.includes(String(req.query.action)) ? String(req.query.action) : null;
      const text = String(req.query.q || '').trim().toUpperCase().replace(/[^A-Z0-9 ]/g, '').slice(0, 60);
      const limit = Math.min(2000, Math.max(1, Number(req.query.limit) || 500));
      const params = [run.id];
      let where = 'WHERE r.run_id = $1';
      if (action) {
        params.push(action);
        where += ` AND r.action = $${params.length}`;
      }
      if (text) {
        params.push('%' + text + '%');
        where += ` AND (r.part_key LIKE $${params.length} OR upper(coalesce(p.name, '')) LIKE $${params.length} OR upper(coalesce(p.brand, '')) LIKE $${params.length})`;
      }
      const res = await q(`${SELECT} ${where}`, params);
      const rows = sortRows(((res && res.rows) || []).map(rowOut)).slice(0, limit);
      const c = await q('SELECT action, count(*)::int AS n FROM inv_recommendations WHERE run_id = $1 GROUP BY action', [run.id]);
      const counts = Object.fromEntries(((c && c.rows) || []).map((x) => [x.action, x.n]));
      return { run, rows, counts };
    }),
  );

  app.get(
    '/api/inventory/part/:key',
    guard,
    on,
    safe(async (req, q, res) => {
      const key = String(req.params.key || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (key.length < 3) return void res.status(400).json({ error: 'Give a part number' });
      const r = await q(`${SELECT} WHERE r.part_key = $1 ORDER BY r.id DESC LIMIT 10`, [key]);
      const rows = ((r && r.rows) || []).map(rowOut);
      if (!rows.length) return void res.status(404).json({ error: 'No recommendation for this part yet' });
      const d = await q(
        'SELECT x.id, x.recommendation_id, x.decision, x.qty, x.reason, x.decided_by, x.decided_at FROM inv_decisions x JOIN inv_recommendations r ON r.id = x.recommendation_id WHERE r.part_key = $1 ORDER BY x.decided_at DESC LIMIT 50',
        [key],
      );
      return { latest: rows[0], history: rows, decisions: (d && d.rows) || [] };
    }),
  );

  app.get(
    '/api/inventory/health',
    guard,
    on,
    safe(async (req, q) => {
      const run = await latestRun(q);
      if (!run) return { run: null, counts: {}, pcs: {} };
      const r = await q(
        "SELECT numbers->>'health' AS health, count(*)::int AS n, coalesce(sum(nullif(numbers->>'on_hand', '')::numeric), 0) AS pcs FROM inv_recommendations WHERE run_id = $1 GROUP BY 1",
        [run.id],
      );
      const rows = (r && r.rows) || [];
      return { run, counts: Object.fromEntries(rows.map((x) => [x.health || 'unknown', x.n])), pcs: Object.fromEntries(rows.map((x) => [x.health || 'unknown', Number(x.pcs)])) };
    }),
  );

  app.get(
    '/api/inventory/suppliers',
    guard,
    on,
    safe(async (req, q) => require('../core/inventoryIntelligence/suppliers').load({ query: q })),
  );

  // M22: the latest plan as a PDF (same rows as the page), and the staff guide.
  app.get(
    '/api/inventory/plan.pdf',
    guard,
    on,
    safe(async (req, q, res) => {
      const run = await latestRun(q);
      const r = run ? await q(`${SELECT} WHERE r.run_id = $1`, [run.id]) : { rows: [] };
      const rows = sortRows(((r && r.rows) || []).map(rowOut));
      const buf = await require('../core/inventoryIntelligence/reports').planPdf(rows, run);
      const day = run ? new Date(new Date(run.started_at).getTime() + 5.5 * 3600e3).toISOString().slice(0, 10) : 'none';
      res.set('Content-Disposition', `attachment; filename="Stock plan ${day}.pdf"`);
      res.set('Cache-Control', 'no-store');
      res.type('application/pdf').send(buf);
    }),
  );
  app.get('/api/inventory/guide.pdf', guard, on, async (req, res) => {
    try {
      const buf = await require('../core/inventoryIntelligence/reports').guidePdf();
      res.set('Content-Disposition', 'attachment; filename="Stock plan - staff guide.pdf"');
      res.type('application/pdf').send(buf);
    } catch (_) {
      res.status(500).json({ error: 'Could not make the guide' });
    }
  });

  app.post(
    '/api/inventory/recommendations/:id/decision',
    guard,
    on,
    requireSuper,
    express.json({ limit: '4kb' }),
    safe(async (req, q, res) => {
      const id = Number(req.params.id);
      const b = req.body || {};
      const decision = String(b.decision || '');
      if (!Number.isInteger(id) || id < 1) return void res.status(400).json({ error: 'Unknown recommendation' });
      if (!DECISIONS.includes(decision)) return void res.status(400).json({ error: 'Choose accept, reject or change quantity' });
      const reason = String(b.reason || '').trim().slice(0, 500) || null;
      let qty = null;
      if (decision === 'modified') {
        qty = Number(b.qty);
        if (!(Number.isFinite(qty) && qty >= 0 && qty <= 1e6)) return void res.status(400).json({ error: 'Give the quantity you want' });
        if (!reason) return void res.status(400).json({ error: 'Say why the quantity changed' });
      }
      if (decision === 'rejected' && !reason) return void res.status(400).json({ error: 'Say why it is rejected' });
      const rec = await q('SELECT id, rec_qty FROM inv_recommendations WHERE id = $1', [id]);
      const row = rec && rec.rows && rec.rows[0];
      if (!row) return void res.status(404).json({ error: 'Unknown recommendation' });
      if (decision === 'accepted') qty = num(row.rec_qty);
      const by = String(b.by || '').trim().slice(0, 60) || 'Super Admin';
      const ins = await q('INSERT INTO inv_decisions (recommendation_id, decision, qty, reason, decided_by) VALUES ($1, $2, $3, $4, $5) RETURNING id, decided_at', [id, decision, qty, reason, by]);
      const out = ins && ins.rows && ins.rows[0];
      return { ok: true, id: out ? Number(out.id) : null, decision, qty, reason, by, at: out ? out.decided_at : null };
    }),
  );
}

module.exports = { mount, rowOut, sortRows };
