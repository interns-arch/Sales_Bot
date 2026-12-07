#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M4 — daily stock snapshots and live stock for a
// shortlist. Made-up rows shaped like the 7 Dec warehouse file, a fake
// stockLists, a fake portal and a fake query. No database, portal or WhatsApp.
//
//   npm run test:inv-stock
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
for (const k of ['INVENTORY_INTELLIGENCE_ENABLED', 'INVENTORY_DEMAND_CAPTURE_ENABLED', 'INVENTORY_DASHBOARD_ENABLED']) delete process.env[k];
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const inv = require('../src/core/inventoryIntelligence/inventory');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 300) : ''));
  }
};

const W = 'BIJWASAN WAREHOUSE';
const CSV = [
  { part_no: 'WB200017', part_name: 'Wiper Blade| Soft Premium 42.5 Cm', quantity: '15', mrp: '269.00', brand: 'MINDA', warehouse_name: W },
  { part_no: 'wb-200017', part_name: 'Wiper Blade', quantity: '5', mrp: '279.00', brand: 'MINDA', warehouse_name: W }, // listed twice, two MRPs
  { part_no: 'FLB HONDA', part_name: 'FENDER LINING BUTTON', quantity: '40', mrp: '', brand: 'AFTERMARKET', warehouse_name: W },
  { part_no: 'X', part_name: 'junk', quantity: '3', mrp: '1', brand: 'X', warehouse_name: W },
  { part_no: 'AB1234', part_name: 'Bad qty', quantity: 'abc', mrp: '10', brand: 'Z', warehouse_name: W },
  { part_no: 'CD5678', part_name: 'Empty qty', quantity: '', mrp: '10', brand: 'Z', warehouse_name: W },
  { part_no: 'EF9012', part_name: 'Other wh', quantity: '2', mrp: '50', brand: 'Z', warehouse_name: 'okhla warehouse' },
];

function fakeDb() {
  const snaps = new Map();
  const parts = new Map();
  const runs = [];
  const q = async (sql, params) => {
    if (/INSERT INTO inv_stock_snapshots/.test(sql)) {
      for (let i = 0; i < params.length; i += 7) snaps.set(params.slice(i, i + 3).join('|'), params.slice(i, i + 7));
      return { rowCount: params.length / 7 };
    }
    if (/INSERT INTO inv_parts/.test(sql)) {
      for (let i = 0; i < params.length; i += 5) parts.set(params[i], params.slice(i, i + 5));
      return { rowCount: params.length / 5 };
    }
    if (/INSERT INTO inv_runs/.test(sql)) {
      runs.push({ kind: params[0], status: 'running' });
      return { rows: [{ id: runs.length }] };
    }
    if (/UPDATE inv_runs/.test(sql)) {
      Object.assign(runs[params[0] - 1], { status: params[1], counts: JSON.parse(params[2]), error: params[3] });
      return { rowCount: 1 };
    }
    throw new Error('unexpected sql');
  };
  Object.assign(q, { snaps, parts, runs });
  return q;
}

(async () => {
  console.log('from the warehouse file');
  const { rows, parts, report } = inv.fromCsvRows(CSV, '2026-12-07');
  const wb = rows.find((r) => r.part_key === 'WB200017');
  check('listed twice → summed (15+5)', wb && wb.on_hand === 20, wb);
  check('two MRPs → higher kept, clash counted', wb.mrp === 279 && report.mrpClash === 1 && report.merged === 1, report);
  check('code without digits kept', rows.some((r) => r.part_key === 'FLBHONDA' && r.on_hand === 40 && r.mrp === null));
  check('too-short number, bad and empty qty skipped and counted', report.noKey === 1 && report.badQty === 2, report);
  check('warehouse per row, upper case', rows.find((r) => r.part_key === 'EF9012').warehouse === 'OKHLA WAREHOUSE' && Object.keys(report.warehouses).length === 2);
  check('reserved unknown, never 0', rows.every((r) => r.reserved === null));
  check('source and day', rows.every((r) => r.source === 'stock_csv' && r.day === '2026-12-07'));
  check('parts carry name and brand', parts.get('FLBHONDA').brand === 'AFTERMARKET' && parts.get('WB200017').name.startsWith('Wiper'));
  check('a part not in the file is not written as 0', !rows.some((r) => r.part_key === 'AB1234'));
  let noDay = false;
  try {
    inv.fromCsvRows(CSV, 'today');
  } catch (_) {
    noDay = true;
  }
  check('needs the file date', noDay);

  console.log('daily snapshot job');
  const fakeLists = (date, has = true) => ({
    summary: () => (date ? { date } : null),
    fullFile: () => (has ? { path: '/x/full.csv', name: 'BIJWASAN_WAREHOUSE_Local_Stock.csv' } : null),
    parseCsv: () => CSV,
  });
  const fakeFs = { readFileSync: () => 'ignored' };
  const db = fakeDb();
  check('switched off → skipped', (await inv.snapshotDaily({ query: db, stockLists: fakeLists('2026-12-07'), fs: fakeFs })).skipped === 'switched off' && db.snaps.size === 0);
  process.env.INVENTORY_INTELLIGENCE_ENABLED = 'on';
  check('no file → skipped', (await inv.snapshotDaily({ query: db, stockLists: fakeLists('2026-12-07', false), fs: fakeFs })).skipped === 'no stock file today');
  check('no database → skipped', (await inv.snapshotDaily({ stockLists: fakeLists('2026-12-07'), fs: fakeFs })).skipped === 'no database');
  const r1 = await inv.snapshotDaily({ query: db, stockLists: fakeLists('2026-12-07'), fs: fakeFs });
  check('written', r1.ok && r1.written === 3 && db.snaps.size === 3, r1);
  check('run recorded with counts', db.runs[0].kind === 'stock_snapshot' && db.runs[0].status === 'ok' && db.runs[0].counts.mrpClash === 1, db.runs[0]);
  check('part list filled', db.parts.size === 3);
  await inv.snapshotDaily({ query: db, stockLists: fakeLists('2026-12-07'), fs: fakeFs });
  check('same file twice → same rows', db.snaps.size === 3);
  const bad = async (sql, p) => {
    if (/inv_stock_snapshots/.test(sql)) throw new Error('disk full');
    return db(sql, p);
  };
  const r3 = await inv.snapshotDaily({ query: bad, stockLists: fakeLists('2026-12-07'), fs: fakeFs });
  check('a failed write is reported and the run marked failed', r3.error === 'disk full' && db.runs[db.runs.length - 1].status === 'failed', r3);

  console.log('live stock for a shortlist');
  const asked = [];
  const portal = {
    partStatus: async (p) => {
      asked.push(p);
      if (p === 'BOOM1') throw new Error('portal down');
      if (p === 'NOBAL1') return { part_no: p, stock: {} };
      if (p === 'NEG1') return { part_no: p, stock: { bal_qty: -2 } };
      return { part_no: p, stock: { bal_qty: 7 }, purchase_orders: [{ po_qty: 10 }] };
    },
  };
  const db2 = fakeDb();
  const live = await inv.liveStock({ portal, partNos: ['wb-200017', 'WB200017', 'BOOM1', 'NOBAL1', 'NEG1'], query: db2, now: Date.parse('2026-12-07T20:00:00Z') });
  check('same part asked once', asked.filter((x) => x === 'WB200017').length === 1 && asked.length === 4, asked);
  check('rows: warehouse ALL, source portal_live, IST day', live.rows.length === 2 && live.rows.every((r) => r.warehouse === 'ALL' && r.source === 'portal_live' && r.day === '2026-12-08'), live.rows);
  check('failures and no-balance listed, not guessed', live.failed.sort().join() === 'BOOM1,NOBAL1', live.failed);
  check('negative balance → 0 on hand, counted', live.negative === 1 && live.rows.find((r) => r.part_key === 'NEG1').on_hand === 0);
  check('written beside the file rows, not over them', db2.snaps.size === 2 && [...db2.snaps.keys()].every((k) => k.includes('|ALL|')));
  const many = Array.from({ length: inv.LIVE_MAX + 1 }, (_, i) => 'P' + (1000 + i));
  check('more than the shortlist limit → refused', /too many parts/.test((await inv.liveStock({ portal, partNos: many })).skipped || ''));
  delete process.env.INVENTORY_INTELLIGENCE_ENABLED;
  check('switched off → no portal call', (await inv.liveStock({ portal, partNos: ['ZZ999'] })).skipped === 'switched off' && !asked.includes('ZZ999'));

  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
