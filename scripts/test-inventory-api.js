#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M21 — dashboard API: the switch, sign-in and Super
// Admin gates, decision checks, and errors in plain words. A fake query, a
// local express app on a random port. No database, portal or WhatsApp.
//
//   npm run test:inv-api
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN', 'INVENTORY_INTELLIGENCE_ENABLED', 'INVENTORY_DASHBOARD_ENABLED']) delete process.env[k];
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'inv-api-'));
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const http = require('http');
const express = require('express');
const R = require('../src/console/inventoryRoutes');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 500) : ''));
  }
};

const inserted = [];
let broken = null;
const fakeQuery = async (sql, params = []) => {
  if (broken) throw new Error(broken);
  if (/to_regclass/.test(sql)) return { rows: [{ ok: true }] };
  if (/kind = 'daily'/.test(sql)) return { rows: [{ id: 7, status: 'ok', counts: {} }] };
  if (/kind = 'recommend'/.test(sql)) return { rows: [{ id: 9, started_at: '2026-12-07T06:00:00Z' }] };
  if (/GROUP BY action/.test(sql)) return { rows: [{ action: 'order', n: 2 }, { action: 'none', n: 1 }] };
  if (/SELECT id, rec_qty FROM inv_recommendations/.test(sql)) return { rows: params[0] === 5 ? [{ id: 5, rec_qty: '30.00' }] : [] };
  if (/INSERT INTO inv_decisions/.test(sql)) {
    inserted.push(params);
    return { rows: [{ id: inserted.length, decided_at: '2026-12-07T07:00:00Z' }] };
  }
  if (/FROM inv_recommendations r/.test(sql)) {
    const rows = [
      { id: 1, run_id: 9, part_key: 'AA111', action: 'none', rec_qty: null, numbers: {}, reasons: [], warnings: [], inputs: {} },
      { id: 2, run_id: 9, part_key: 'BB222', action: 'order', rec_qty: '30.00', numbers: { stockout_day: '2026-12-22' }, reasons: ['x'], warnings: [], inputs: {}, decision: 'accepted', d_qty: '30', d_by: 'Super Admin' },
      { id: 3, run_id: 9, part_key: 'CC333', action: 'order', rec_qty: '40.00', numbers: { urgent: true, stockout_day: '2026-12-10' }, reasons: [], warnings: [], inputs: {} },
    ];
    return { rows: /r.part_key = \$1/.test(sql) ? rows.filter((r) => r.part_key === params[0]) : rows };
  }
  if (/FROM inv_decisions x JOIN/.test(sql)) return { rows: [] };
  return { rows: [] };
};
let dbUp = true;
const app = express();
const guard = (req, res, next) => (req.get('x-test-signed') ? next() : res.status(401).json({ error: 'sign in with the dashboard key' }));
const isSuper = (req) => req.get('x-test-super') === '1';
const requireSuper = (req, res, next) => (isSuper(req) ? next() : res.status(403).json({ ok: false, why: 'Super Admin only' }));
R.mount(app, { guard, requireSuper, isSuper, query: () => (dbUp ? fakeQuery : null) });

const call = (server, method, path, { body, signed = true, sup = false } = {}) =>
  new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      { host: '127.0.0.1', port: server.address().port, method, path, headers: { ...(signed ? { 'x-test-signed': '1' } : {}), ...(sup ? { 'x-test-super': '1' } : {}), ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) } },
      (res) => {
        const parts = [];
        res.on('data', (c) => parts.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(parts);
          const type = res.headers['content-type'] || '';
          resolve({ status: res.statusCode, type, raw: buf, body: /json/.test(type) && buf.length ? JSON.parse(buf.toString()) : null });
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });

(async () => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    console.log('gates');
    check('not signed in → 401', (await call(server, 'GET', '/api/inventory/status', { signed: false })).status === 401);
    {
      const r = await call(server, 'GET', '/api/inventory/status');
      check('switch off → 404 in plain words', r.status === 404 && r.body.error === 'Inventory planning is switched off', r);
    }
    check('plan PDF, switch off → 404', (await call(server, 'GET', '/api/inventory/plan.pdf')).status === 404);
    process.env.INVENTORY_INTELLIGENCE_ENABLED = 'on';
    process.env.INVENTORY_DASHBOARD_ENABLED = 'on';
    {
      const r = await call(server, 'GET', '/api/inventory/status', { sup: true });
      check('status: tables, last daily and recommend runs, super flag', r.status === 200 && r.body.tables && r.body.daily.id === 7 && r.body.recommend.id === 9 && r.body.superAdmin === true, r.body);
    }
    {
      const r = await call(server, 'GET', '/api/inventory/evaluation?weeks=4');
      check('evaluation: 200 with forecast, stockouts and decisions', r.status === 200 && r.body.forecast && r.body.stockouts && r.body.decisions, { status: r.status, body: r.body });
    }
    {
      const r = await call(server, 'GET', '/api/inventory/links');
      check('links to check: 200, review by default', r.status === 200 && r.body.status === 'review' && Array.isArray(r.body.rows), { status: r.status, body: r.body });
      check('link decision: not Super Admin → 403', (await call(server, 'POST', '/api/inventory/links/3/decision', { body: { decision: 'confirmed' } })).status === 403);
      check('link decision: only confirm or reject', (await call(server, 'POST', '/api/inventory/links/3/decision', { body: { decision: 'auto' }, sup: true })).status === 400);
    }
    for (const [path, name] of [['/api/inventory/plan.pdf', 'Stock plan '], ['/api/inventory/guide.pdf', 'Stock plan - staff guide']]) {
      const r = await call(server, 'GET', path);
      check(`${path} → a PDF download`, r.status === 200 && /application\/pdf/.test(r.type) && r.raw.slice(0, 5).toString() === '%PDF-', { status: r.status, type: r.type, body: r.body });
    }
    dbUp = false;
    check('no database → 503 in plain words', (await call(server, 'GET', '/api/inventory/status')).body.error === 'The database is not reachable right now');
    dbUp = true;

    console.log('reading');
    {
      const r = await call(server, 'GET', '/api/inventory/recommendations');
      check('rows sorted: urgent order, order, none', r.status === 200 && r.body.rows.map((x) => x.part_key).join() === 'CC333,BB222,AA111', r.body.rows);
      check('counts per action', r.body.counts.order === 2 && r.body.counts.none === 1, r.body.counts);
      check('latest decision carried', r.body.rows[1].decision.decision === 'accepted' && r.body.rows[1].decision.qty === 30, r.body.rows[1]);
      check('qty as a number, urgent as a flag', r.body.rows[0].rec_qty === 40 && r.body.rows[0].urgent === true);
    }
    check('limit respected', (await call(server, 'GET', '/api/inventory/recommendations?limit=1')).body.rows.length === 1);
    {
      const r = await call(server, 'GET', '/api/inventory/part/bb-222');
      check('one part by number (spelling cleaned)', r.status === 200 && r.body.latest.part_key === 'BB222', r);
    }
    check('unknown part → 404', (await call(server, 'GET', '/api/inventory/part/ZZ999')).status === 404);
    check('too short → 400', (await call(server, 'GET', '/api/inventory/part/a')).status === 400);

    console.log('decisions');
    check('admin (not Super Admin) → 403', (await call(server, 'POST', '/api/inventory/recommendations/5/decision', { body: { decision: 'accepted' } })).status === 403);
    {
      const r = await call(server, 'POST', '/api/inventory/recommendations/5/decision', { body: { decision: 'accepted' }, sup: true });
      check('accept → recorded with the recommended 30', r.status === 200 && r.body.qty === 30 && inserted[0][1] === 'accepted' && inserted[0][2] === 30 && inserted[0][4] === 'Super Admin', [r.body, inserted[0]]);
    }
    check('reject needs a reason', (await call(server, 'POST', '/api/inventory/recommendations/5/decision', { body: { decision: 'rejected' }, sup: true })).body.error === 'Say why it is rejected');
    check('change needs a qty', (await call(server, 'POST', '/api/inventory/recommendations/5/decision', { body: { decision: 'modified', reason: 'x' }, sup: true })).body.error === 'Give the quantity you want');
    check('change needs a reason', (await call(server, 'POST', '/api/inventory/recommendations/5/decision', { body: { decision: 'modified', qty: 20 }, sup: true })).body.error === 'Say why the quantity changed');
    {
      const r = await call(server, 'POST', '/api/inventory/recommendations/5/decision', { body: { decision: 'modified', qty: 20, reason: 'supplier short', by: 'Prateek' }, sup: true });
      check('change → 20, reason and name kept', r.status === 200 && inserted[1][2] === 20 && inserted[1][3] === 'supplier short' && inserted[1][4] === 'Prateek', inserted[1]);
    }
    check('bad decision word → 400', (await call(server, 'POST', '/api/inventory/recommendations/5/decision', { body: { decision: 'yes' }, sup: true })).status === 400);
    check('unknown recommendation → 404', (await call(server, 'POST', '/api/inventory/recommendations/6/decision', { body: { decision: 'accepted' }, sup: true })).status === 404);

    console.log('errors');
    broken = 'relation "inv_runs" does not exist';
    {
      const r = await call(server, 'GET', '/api/inventory/recommendations');
      check('tables missing → 503, no SQL in the answer', r.status === 503 && r.body.error === 'Inventory tables are not set up yet' && !/relation|inv_runs/.test(JSON.stringify(r.body)), r);
    }
    broken = 'syntax error at or near SELECT';
    {
      const r = await call(server, 'GET', '/api/inventory/health');
      check('other error → 500 in plain words', r.status === 500 && r.body.error === 'Could not read inventory data', r);
    }
    broken = null;
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
