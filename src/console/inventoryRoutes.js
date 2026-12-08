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
//   GET  /api/inventory/evaluation?weeks=8     how the plan did (M24): forecast vs actual, stockouts warned, decisions
//   GET  /api/inventory/profit                 money check of the order lines (M18) — SUPER ADMIN ONLY (cost, margin, value)
//   GET|POST /api/inventory/money-settings     the M18 settings and a part's own cost (unit_cost) — SUPER ADMIN ONLY
//   GET  /api/inventory/links?status=review    enquiry → order links (M3); POST /api/inventory/links/:id/decision { decision: confirmed | rejected }
//   POST /api/inventory/recommendations/:id/decision   { decision, qty?, reason? }

const cfg = require('../core/inventoryIntelligence/config');

const ACTIONS = ['order', 'hold', 'watch', 'reduce', 'insufficient_data', 'none'];
const DECISIONS = ['accepted', 'rejected', 'modified'];

const { liveQuery, rowOut, sortRows, SELECT, latestRun, latestPlan, runDay } = require('../core/inventoryIntelligence/planRead');
const num = (v) => (v == null ? null : Number(v));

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

  // THE WHOLE PLAN, LIGHT (founder, 8 Dec, Parts & stock tab): every part of the latest run with only its advice, qty,
  // on hand and health — the trend table joins it on the part. /recommendations stops at 2,000 of ~12,000 parts, so
  // most trend parts showed no stock; a row's full working comes from /api/inventory/part/:key when opened.
  app.get(
    '/api/inventory/plan-lite',
    guard,
    on,
    safe(async (req, q) => {
      const run = await latestRun(q);
      if (!run) return { run: null, rows: [], counts: {} };
      const res = await q(
        `SELECT r.id, r.part_key, p.part_no, p.name, p.brand, r.action, r.rec_qty, r.numbers->>'on_hand' AS on_hand, r.numbers->>'health' AS health, r.numbers->>'urgent' AS urgent,
                (SELECT x.decision FROM inv_decisions x WHERE x.recommendation_id = r.id ORDER BY x.decided_at DESC, x.id DESC LIMIT 1) AS decision
           FROM inv_recommendations r LEFT JOIN inv_parts p ON p.part_key = r.part_key WHERE r.run_id = $1`,
        [run.id],
      );
      const rows = ((res && res.rows) || []).map((x) => ({
        id: Number(x.id),
        part_key: x.part_key,
        part_no: x.part_no || x.part_key,
        name: x.name || null,
        brand: x.brand || null,
        action: x.action,
        rec_qty: num(x.rec_qty),
        urgent: x.urgent === 'true',
        numbers: { on_hand: x.on_hand == null || x.on_hand === '' ? null : Number(x.on_hand), health: x.health || null },
        decided: x.decision || null,
        lite: true,
      }));
      const counts = rows.reduce((c, r) => ((c[r.action] = (c[r.action] || 0) + 1), c), {});
      return { run, rows, counts };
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
      const { run, rows } = await latestPlan(q);
      const evaluation = run ? await require('../core/inventoryIntelligence/evaluate').reportOrNull({ query: q }) : null;
      const buf = await require('../core/inventoryIntelligence/reports').planPdf(rows, run, { evaluation });
      const day = runDay(run);
      res.set('Content-Disposition', `attachment; filename="Stock plan ${day}.pdf"`);
      res.set('Cache-Control', 'no-store');
      res.type('application/pdf').send(buf);
    }),
  );
  app.get(
    '/api/inventory/evaluation',
    guard,
    on,
    safe(async (req, q) => {
      const w = Number.parseInt(req.query.weeks, 10);
      return require('../core/inventoryIntelligence/evaluate').report({ query: q, ...(w >= 1 && w <= 52 ? { weeks: w } : {}) });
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

  // M3: enquiry → order links a person should look at (score below the line), newest first.
  app.get(
    '/api/inventory/links',
    guard,
    on,
    safe(async (req, q) => {
      const status = LINK_STATUS.includes(String(req.query.status)) ? String(req.query.status) : 'review';
      const r = await q(
        `SELECT l.id, l.method, l.score, l.status, l.linked_qty, l.evidence, l.decided_by, l.updated_at,
                e.part_key, p.part_no, p.name, e.customer_ref, e.qty AS asked, e.occurred_at AS asked_at,
                s.qty AS ordered, s.occurred_at AS ordered_at, s.source_id AS order_ref
           FROM inv_demand_links l
           JOIN inv_demand_events e ON e.id = l.enquiry_id
           JOIN inv_demand_events s ON s.id = l.so_id
           LEFT JOIN inv_parts p ON p.part_key = e.part_key
          WHERE l.status = $1 ORDER BY e.occurred_at DESC LIMIT 200`,
        [status],
      );
      const c = await q('SELECT status, count(*)::int AS n FROM inv_demand_links GROUP BY status', []);
      return {
        status,
        counts: Object.fromEntries(((c && c.rows) || []).map((x) => [x.status, Number(x.n)])),
        rows: ((r && r.rows) || []).map((x) => ({
          id: Number(x.id),
          method: x.method,
          score: num(x.score),
          status: x.status,
          linked_qty: num(x.linked_qty),
          evidence: x.evidence || {},
          decided_by: x.decided_by || null,
          part_key: x.part_key,
          part_no: x.part_no || x.part_key,
          name: x.name || null,
          customer: x.customer_ref || null,
          asked: num(x.asked),
          asked_at: x.asked_at,
          ordered: num(x.ordered),
          ordered_at: x.ordered_at,
          order_ref: x.order_ref || null,
        })),
      };
    }),
  );
  app.post(
    '/api/inventory/links/:id/decision',
    guard,
    on,
    requireSuper,
    express.json({ limit: '2kb' }),
    safe(async (req, q, res) => {
      const id = Number(req.params.id);
      const decision = String((req.body || {}).decision || '');
      if (!Number.isInteger(id) || id < 1) return void res.status(400).json({ error: 'Unknown link' });
      if (!['confirmed', 'rejected'].includes(decision)) return void res.status(400).json({ error: 'Choose confirm or reject' });
      const by = String((req.body || {}).by || '').trim().slice(0, 60) || 'Super Admin';
      const u = await q('UPDATE inv_demand_links SET status = $2, decided_by = $3, updated_at = now() WHERE id = $1 RETURNING id, status', [id, decision, by]);
      if (!(u && u.rows && u.rows[0])) return void res.status(404).json({ error: 'Unknown link' });
      return { ok: true, id, status: decision, by };
    }),
  );
  mountMoney(app, { guard, requireSuper, on, safe });
}

// M18 money: Super Admin only — purchase cost, margin and order value never reach anyone else.
const MONEY_KEYS = ['landed_cost_pct', 'holding_cost_pct', 'capital_cost_pct', 'obsolescence_pct', 'emergency_cost_pct', 'min_margin_pct', 'purchase_budget', 'sell_price_weeks'];
function mountMoney(app, { guard, requireSuper, on, safe }) {
  const express = require('express');
  app.get(
    '/api/inventory/profit',
    guard,
    on,
    requireSuper,
    safe(async (req, q) => {
      const run = await q("SELECT id, started_at, counts FROM inv_runs WHERE kind = 'profit' AND status = 'ok' ORDER BY id DESC LIMIT 1", []);
      const r = run && run.rows && run.rows[0];
      if (!r) return { run: null, rows: [], totals: null };
      const x = await q(
        `SELECT f.recommendation_id, f.part_key, p.part_no, p.name, f.budget_status, f.numbers, f.flags, f.warnings
           FROM inv_profit f LEFT JOIN inv_parts p ON p.part_key = f.part_key WHERE f.run_id = $1`,
        [r.id],
      );
      const rows = ((x && x.rows) || []).map((y) => ({ id: Number(y.recommendation_id), part_key: y.part_key, part_no: y.part_no || y.part_key, name: y.name || null, budget: y.budget_status, numbers: y.numbers || {}, flags: y.flags || [], warnings: y.warnings || [] }));
      const BO = { in_budget: 0, no_budget: 1, over_budget: 2, not_costed: 3 };
      rows.sort((a, b) => Number(b.numbers.urgent) - Number(a.numbers.urgent) || BO[a.budget] - BO[b.budget] || (b.numbers.net || 0) - (a.numbers.net || 0));
      const sum = (f, k) => Math.round(rows.filter(f).reduce((t, y) => t + (Number(y.numbers[k]) || 0), 0) * 100) / 100;
      return {
        run: { id: Number(r.id), started_at: r.started_at, counts: r.counts },
        totals: { order_value: sum(() => true, 'order_value'), in_budget: sum((y) => y.budget === 'in_budget', 'order_value'), over_budget: sum((y) => y.budget === 'over_budget', 'order_value'), contribution: sum(() => true, 'contribution'), net: sum(() => true, 'net') },
        rows,
      };
    }),
  );
  app.get(
    '/api/inventory/money-settings',
    guard,
    on,
    requireSuper,
    safe(async (req, q) => {
      const r = await q("SELECT key, value, version, created_by, created_at FROM inv_policies WHERE scope = 'global' AND key = ANY($1::text[]) ORDER BY key, version DESC", [MONEY_KEYS]);
      const now = {};
      for (const y of (r && r.rows) || []) if (!now[y.key]) now[y.key] = { value: Number(y.value && typeof y.value === 'object' ? y.value.value : y.value), by: y.created_by || null, at: y.created_at };
      return { keys: MONEY_KEYS, settings: now };
    }),
  );
  // { key, value } for a global setting, or { part, unit_cost } for one part's own cost. New version each time; nothing overwritten.
  app.post(
    '/api/inventory/money-settings',
    guard,
    on,
    requireSuper,
    express.json({ limit: '2kb' }),
    safe(async (req, q, res) => {
      const b = req.body || {};
      const by = String(b.by || '').trim().slice(0, 60) || 'Super Admin';
      let scope;
      let key;
      const value = Number(b.part ? b.unit_cost : b.value);
      if (b.part) {
        const k = String(b.part).toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (k.length < 3) return void res.status(400).json({ error: 'Give a part number' });
        if (!(value > 0 && value < 1e8)) return void res.status(400).json({ error: 'Give the cost of one piece' });
        scope = 'part:' + k;
        key = 'unit_cost';
      } else {
        key = String(b.key || '');
        if (!MONEY_KEYS.includes(key)) return void res.status(400).json({ error: 'Unknown setting' });
        const max = key === 'purchase_budget' ? 1e10 : key === 'sell_price_weeks' ? 520 : 100;
        if (!(Number.isFinite(value) && value >= 0 && value <= max)) return void res.status(400).json({ error: 'Give a number in range' });
        scope = 'global';
      }
      const r = await q(
        `INSERT INTO inv_policies (scope, key, version, value, note, created_by)
         SELECT $1, $2, COALESCE(max(version), 0) + 1, $3::jsonb, $4, $5 FROM inv_policies WHERE scope = $1 AND key = $2
         RETURNING version`,
        [scope, key, JSON.stringify(value), String(b.note || '').slice(0, 200) || null, by],
      );
      return { ok: true, scope, key, value, version: r && r.rows && r.rows[0] ? Number(r.rows[0].version) : null };
    }),
  );
}

const LINK_STATUS = ['review', 'auto', 'confirmed', 'rejected'];

module.exports = { mount, rowOut, sortRows };
