'use strict';
// M20 — the daily chain (docs/inventory-intelligence/IMPLEMENTATION_PLAN.md, M20).
//
// One call runs every step in order. Each step writes its own inv_runs row
// (the modules already do); this adds one 'daily' row with every step's result.
//
//   stock      M4  today's warehouse file → inv_stock_snapshots
//   incoming   M5  incoming shipments → inv_purchase_lines (gives receipts a date)
//   sweep      M2  bot orders of the last 30 days → demand events (same idem keys
//                  as the hooks, so nothing is counted twice)
//   match      M3  enquiry → order links (last 8 weeks; all of them the first time); history reads them
//   history    M7  rebuild the last 8 weeks of buckets (all of them the first time)
//   classify   M8  weekly: when the last ok run is 6+ days old
//   forecast   M9  weekly, after classify
//   recommend  M19 advisory rows for every part
//   profit     M18 money check of the order lines (Super Admin only; counts only in this row)
//   evaluate   M24 forecast vs actual for settled weeks → inv_evaluations (needs history)
//
// A step that FAILS stops the steps that need it (they are 'blocked', said
// so); a step that is skipped (switched off, no file today) does not — the
// next steps use the last good data and their own warnings say how old it is.
//
// Runs only with INVENTORY_INTELLIGENCE_ENABLED on, only when the inv_ tables
// exist (migration 022 applied), and one at a time. Nothing here sends a
// message or places an order.

const cfg = require('./config');

const NEEDS = {
  stock: [],
  incoming: [],
  sweep: [],
  match: [],
  history: [],
  classify: ['history'],
  forecast: ['history', 'classify'],
  recommend: ['history', 'classify', 'forecast'],
  profit: ['recommend'],
  evaluate: ['history'],
};
const STEPS = Object.keys(NEEDS);
const POLICY = { historyWeeks: 8, sweepDays: 30, weeklyDays: 6 };

let running = null;

const errText = (e) => String((e && e.message) || e).slice(0, 200);

// Turn a module's answer into ok / skipped / failed.
function verdict(res) {
  if (!res) return { status: 'ok' };
  if (res.error) return { status: 'failed', error: res.error, runId: res.runId || null };
  if (res.skipped) return { status: 'skipped', why: res.skipped };
  return { status: 'ok', runId: res.runId || null };
}

async function lastOk(query, kind) {
  const r = await query("SELECT id, started_at FROM inv_runs WHERE kind = $1 AND status = 'ok' ORDER BY id DESC LIMIT 1", [kind]);
  return r && r.rows && r.rows[0] ? r.rows[0] : null;
}

// deps: { query, portal?, orders? () => [bot orders], sellerId?, stockLists?, fs?, now?, force?, only? [steps], policy? }
//   force  runs even with the switch off and the weekly steps not due (tests, a manual run)
async function daily(deps = {}) {
  if (!deps.force && !cfg.enabled()) return { skipped: 'switched off' };
  if (running) return { skipped: 'already running' };
  running = runChain(deps);
  try {
    return await running;
  } finally {
    running = null;
  }
}

async function runChain({ query, portal = null, orders = null, sellerId = null, stockLists, fs, now = Date.now(), force = false, only = null, policy = {} } = {}) {
  const p = { ...POLICY, ...policy };
  if (typeof query !== 'function') return { skipped: 'no database' };
  const t = await query("SELECT to_regclass('inv_runs') IS NOT NULL AS ok", []).catch(() => null);
  if (!t || !t.rows || !t.rows[0] || !t.rows[0].ok) return { skipped: 'inventory tables not there (migration 022 not applied)' };

  const { addWeeks, weekOf } = require('./history');
  const r0 = await query("INSERT INTO inv_runs (kind) VALUES ('daily') RETURNING id", []);
  const dailyId = r0 && r0.rows && r0.rows[0] ? r0.rows[0].id : null;
  const steps = {};
  const due = async (kind) => {
    if (force) return true;
    const last = await lastOk(query, kind);
    return !last || now - new Date(last.started_at).getTime() >= p.weeklyDays * 24 * 3600 * 1000;
  };

  const work = {
    stock: async () => require('./inventory').snapshotDaily({ query, stockLists, fs, force }),
    incoming: async () => {
      if (!portal) return { skipped: 'no portal' };
      return require('./purchases').syncIncoming({ portal, query, sellerId, now, force });
    },
    sweep: async () => {
      if (typeof orders !== 'function') return { skipped: 'no order source' };
      const ev = require('./events');
      const since = now - p.sweepDays * 24 * 3600 * 1000;
      const list = (await orders()).filter((o) => o && Date.parse(o.confirmedAt || o.createdAt || o.at || 0) >= since);
      const rows = ev.botOrderEvents(list);
      let written = 0;
      for (let i = 0; i < rows.length; i += 200) written += await ev.writeBatch(query, rows.slice(i, i + 200));
      return { orders: list.length, events: rows.length, written };
    },
    match: async () => {
      const has = await query('SELECT 1 FROM inv_demand_links LIMIT 1', []);
      let from;
      if (has && has.rows && has.rows.length) from = Date.parse(addWeeks(weekOf(now), -(p.historyWeeks - 1)) + 'T00:00:00+05:30');
      else {
        const first = await query('SELECT min(occurred_at) AS t FROM inv_demand_events', []);
        const t0 = first && first.rows && first.rows[0] && first.rows[0].t;
        if (!t0) return { skipped: 'no demand events yet' };
        from = Math.max(new Date(t0).getTime(), now - 52 * 7 * 24 * 3600 * 1000);
      }
      return require('./matcher').run({ query, from, to: now });
    },
    history: async () => {
      const has = await query('SELECT 1 FROM inv_demand_buckets LIMIT 1', []);
      let from;
      if (has && has.rows && has.rows.length) from = Date.parse(addWeeks(weekOf(now), -(p.historyWeeks - 1)) + 'T00:00:00+05:30');
      else {
        const first = await query('SELECT min(occurred_at) AS t FROM inv_demand_events', []);
        const t0 = first && first.rows && first.rows[0] && first.rows[0].t;
        if (!t0) return { skipped: 'no demand events yet' };
        from = Math.max(new Date(t0).getTime(), now - 52 * 7 * 24 * 3600 * 1000);
      }
      return require('./history').rebuild({ query, from, to: now, asOf: now });
    },
    classify: async () => ((await due('classify')) ? require('./classify').run({ query, asOf: now }) : { skipped: 'not due (weekly)' }),
    forecast: async () => {
      if (!force && steps.classify && steps.classify.status === 'skipped' && !(await due('forecast'))) return { skipped: 'not due (weekly)' };
      return require('./forecast').run({ query, asOf: now });
    },
    recommend: async () => {
      const r = await require('./recommend').run({ query, asOf: now });
      return { runId: r.runId, ...r.counts };
    },
    profit: async () => {
      const has = await query("SELECT to_regclass('inv_profit') IS NOT NULL AS ok", []);
      if (!(has && has.rows && has.rows[0] && has.rows[0].ok)) return { skipped: 'cost tables not set up (migration 023)' };
      return require('./profit').run({ query, asOf: now });
    },
    // M24: forecast vs actual for weeks the history rebuild no longer touches.
    evaluate: async () => require('./evaluate').run({ query, asOf: now }),
  };

  for (const name of STEPS) {
    if (only && !only.includes(name)) {
      steps[name] = { status: 'skipped', why: 'not asked' };
      continue;
    }
    const failedNeed = NEEDS[name].find((n) => steps[n] && (steps[n].status === 'failed' || steps[n].status === 'blocked'));
    if (failedNeed) {
      steps[name] = { status: 'blocked', why: `${failedNeed} ${steps[failedNeed].status}` };
      continue;
    }
    const t0 = Date.now();
    try {
      const res = await work[name]();
      steps[name] = { ...verdict(res), ms: Date.now() - t0, ...(res && !res.error && !res.skipped ? summary(name, res) : {}) };
    } catch (e) {
      steps[name] = { status: 'failed', error: errText(e), ms: Date.now() - t0 };
    }
  }

  const statuses = Object.values(steps).map((s) => s.status);
  const status = statuses.includes('failed') || statuses.includes('blocked') ? (statuses.includes('ok') ? 'partial' : 'failed') : 'ok';
  const firstError = Object.entries(steps).find(([, s]) => s.status === 'failed');
  await query('UPDATE inv_runs SET status = $2, finished_at = now(), counts = $3, error = $4 WHERE id = $1', [dailyId, status, JSON.stringify(steps), firstError ? `${firstError[0]}: ${firstError[1].error}` : null]).catch(() => {});
  return { runId: dailyId, status, steps };
}

// The few numbers worth keeping per step.
function summary(name, r) {
  switch (name) {
    case 'stock':
      return { day: r.day, written: r.written };
    case 'incoming':
      return { lines: r.lines, written: r.written };
    case 'sweep':
      return { orders: r.orders, events: r.events, written: r.written };
    case 'match':
      return { links: r.links, written: r.written, review: r.report && r.report.review };
    case 'history':
      return { fromWeek: r.fromWeek, toWeek: r.toWeek, written: r.written, removed: r.removed };
    case 'classify':
    case 'forecast':
      return { parts: r.parts };
    case 'recommend':
      return { parts: r.parts, action: r.action, urgent: r.urgent };
    case 'profit':
      return { lines: r.lines, in_budget: r.in_budget, over_budget: r.over_budget, not_costed: r.not_costed };
    case 'evaluate':
      return { settledThrough: r.settledThrough, written: r.written };
    default:
      return {};
  }
}

// What the scheduler calls: the live database, the portal and the bot's orders.
async function dailyLive() {
  const kb = require('../kb/db');
  if (!kb.configured() || !kb.ok()) return { skipped: 'no database' };
  const config = require('../../config');
  return daily({
    query: (text, params) => kb.pool().query(text, params),
    portal: require('../../integrations/dealerPortal'),
    sellerId: (config.dealerPortal && config.dealerPortal.sourceBranchDealerId) || null,
    orders: async () => {
      const live = require('../../store').orders() || [];
      let old = [];
      try {
        old = await require('../orderArchive').list({ since: new Date(Date.now() - POLICY.sweepDays * 24 * 3600 * 1000).toISOString() });
      } catch (_) {
        /* archive unreadable: open orders only */
      }
      const seen = new Set();
      return [...live, ...(old || [])].filter((o) => o && o.id && !seen.has(o.id) && seen.add(o.id));
    },
  });
}

module.exports = { daily, dailyLive, NEEDS, STEPS, POLICY, verdict };
