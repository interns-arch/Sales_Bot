#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M20 — the daily chain: order of steps, the switch,
// missing tables, one run at a time, a failed step blocking what needs it.
// Fake query, fake stock file, fake portal, made-up orders. No database,
// portal or WhatsApp.
//
//   npm run test:inv-orchestrator
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN', 'INVENTORY_INTELLIGENCE_ENABLED']) delete process.env[k];
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const O = require('../src/core/inventoryIntelligence/orchestrator');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 600) : ''));
  }
};

// A fake database that answers by the SQL it sees.
function fakeDb({ tables = true, historyFails = false } = {}) {
  let id = 0;
  const runs = new Map();
  const seen = [];
  const q = async (sql, params = []) => {
    seen.push(sql.replace(/\s+/g, ' ').slice(0, 60));
    if (/to_regclass/.test(sql)) return { rows: [{ ok: tables }] };
    if (/INSERT INTO inv_runs/.test(sql)) {
      const kind = /VALUES \('([a-z_]+)'\)/.exec(sql) ? /VALUES \('([a-z_]+)'\)/.exec(sql)[1] : params[0];
      runs.set(++id, { kind, status: 'running' });
      return { rows: [{ id }] };
    }
    if (/UPDATE inv_runs/.test(sql)) {
      const r = runs.get(params[0]);
      if (r) Object.assign(r, { status: /status = 'ok'/.test(sql) ? 'ok' : /status = 'failed'/.test(sql) ? 'failed' : params[1], counts: params[2] || params[1], error: params[3] || null });
      return { rows: [], rowCount: 1 };
    }
    if (/SELECT 1 FROM inv_demand_buckets/.test(sql)) {
      if (historyFails) throw new Error('boom');
      return { rows: [] };
    }
    if (/min\(occurred_at\)/.test(sql)) return { rows: [{ t: null }] };
    if (/INSERT INTO inv_demand_events/.test(sql)) return { rows: [], rowCount: (params.length / 12) | 0 };
    return { rows: [], rowCount: 0 };
  };
  return { q, runs, seen };
}
const noFile = { summary: () => null, fullFile: () => null, parseCsv: () => [] };
const portal = { incomingShipments: async () => [{ po_no: 'PO-1', consignment_no: 'C1', supplier: 'ACME', eta: '2026-12-10', items: [{ part_no: 'WB200017', dispatched_qty: 5, received_qty: 0, remaining_qty: 5 }] }] };
const orders = async () => [
  { id: 'ORD-1', soNumber: '700', status: 'confirmed', confirmedAt: '2026-12-05T08:00:00Z', lines: [{ partNo: 'AB1234', qty: 2 }] },
  { id: 'ORD-2', soNumber: '701', status: 'confirmed', confirmedAt: '2026-10-01T08:00:00Z', lines: [{ partNo: 'AB1234', qty: 9 }] }, // older than 30 days
];
const now = Date.parse('2026-12-07T06:00:00Z');

(async () => {
  console.log('gates');
  check('switch off → skipped', (await O.daily({ query: fakeDb().q })).skipped === 'switched off');
  check('no database → skipped', (await O.daily({ force: true })).skipped === 'no database');
  {
    const db = fakeDb({ tables: false });
    const r = await O.daily({ query: db.q, force: true });
    check('022 not applied → skipped, nothing written', /022 not applied/.test(r.skipped) && db.runs.size === 0, r);
  }
  {
    process.env.INVENTORY_INTELLIGENCE_ENABLED = 'on';
    const db = fakeDb({ tables: false });
    const [a, b] = await Promise.all([O.daily({ query: db.q }), O.daily({ query: db.q })]);
    check('one run at a time', b.skipped === 'already running' && /022/.test(a.skipped), [a, b]);
    delete process.env.INVENTORY_INTELLIGENCE_ENABLED;
  }

  console.log('a failed step blocks what needs it');
  {
    const db = fakeDb({ historyFails: true });
    const r = await O.daily({ query: db.q, force: true, portal, orders, stockLists: noFile, now });
    const st = (k) => r.steps[k].status;
    check('order: stock, incoming, sweep, match, history, classify, forecast, recommend, profit, evaluate', Object.keys(r.steps).join() === O.STEPS.join() && O.STEPS.join() === 'stock,incoming,sweep,match,history,classify,forecast,recommend,profit,evaluate');
    check('stock: no file → skipped (does not block)', st('stock') === 'skipped' && r.steps.stock.why === 'no stock file today', r.steps.stock);
    check('incoming ok, 1 line', st('incoming') === 'ok' && r.steps.incoming.lines === 1, r.steps.incoming);
    check('sweep ok: 1 order in 30 days, 1 event', st('sweep') === 'ok' && r.steps.sweep.orders === 1 && r.steps.sweep.events === 1, r.steps.sweep);
    check('history failed with the error', st('history') === 'failed' && r.steps.history.error === 'boom', r.steps.history);
    check('classify, forecast, recommend, evaluate blocked', st('evaluate') === 'blocked' && st('classify') === 'blocked' && st('forecast') === 'blocked' && st('recommend') === 'blocked' && /history failed/.test(r.steps.classify.why), r.steps);
    check('daily run: partial, error names the step', r.status === 'partial' && db.runs.get(r.runId).kind === 'daily' && db.runs.get(r.runId).error === 'history: boom', db.runs.get(r.runId));
    check('no recommendation query ran', !db.seen.some((s) => /inv_recommendations/.test(s)));
  }

  console.log('skips');
  {
    const db = fakeDb();
    const r = await O.daily({ query: db.q, force: true, stockLists: noFile, now });
    check('no portal / no orders → skipped, said so', r.steps.incoming.why === 'no portal' && r.steps.sweep.why === 'no order source', r.steps);
    check('no events yet → history skipped', r.steps.history.status === 'skipped' && r.steps.history.why === 'no demand events yet', r.steps.history);
  }
  {
    const db = fakeDb();
    const r = await O.daily({ query: db.q, force: true, portal, only: ['incoming'], now });
    check('only incoming: the rest not asked, ok', r.status === 'ok' && r.steps.incoming.status === 'ok' && r.steps.stock.why === 'not asked', r);
  }

  console.log('verdict');
  check('error → failed', O.verdict({ error: 'x', runId: 4 }).status === 'failed');
  check('skipped → skipped', O.verdict({ skipped: 'off' }).status === 'skipped');
  check('else ok', O.verdict({ runId: 3 }).status === 'ok' && O.verdict(undefined).status === 'ok');

  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
