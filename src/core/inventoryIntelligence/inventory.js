'use strict';
// M4 — stock on hand, kept day by day (docs/inventory-intelligence/IMPLEMENTATION_PLAN.md §1.5, §5).
//
// Two sources, both read-only:
//
//   1. THE DAILY WAREHOUSE FILE (core/stockLists keeps the morning mail's CSV as
//      full.csv until 10:29 the next day). One row per part per warehouse per
//      day, source 'stock_csv'. On 7 Dec it held 8,924 rows, one warehouse
//      (BIJWASAN WAREHOUSE), quantities above 0 only, and 3 parts listed
//      twice (summed here; one pair had two MRPs — the higher is kept and
//      the clash counted).
//      A part NOT in the file is not written as 0: the file lists stock above
//      0, so its absence most likely means none, but that is M10's reading to
//      make, with the file's date and coverage in hand. Nothing is invented here.
//
//   2. THE PORTAL, LIVE, FOR A SHORTLIST (partStatus → stock.bal_qty). The
//      portal gives one total with no warehouse, so these rows use warehouse
//      'ALL' and source 'portal_live' and never overwrite a file row. Called
//      only for a few parts at a time (parts near reorder, M13), never a sweep.
//
// Reserved / blocked stock: no source exists (Plan §9 q3), so `reserved` is
// always NULL — unknown, never 0.
//
// History starts the day this is switched on; there is no older stock record.

const cfg = require('./config');
const { partKey, displayNo } = require('./parts');

const LIVE_WAREHOUSE = 'ALL';
const LIVE_MAX = 50;
const LIVE_CONCURRENCY = 3;

const money = (v) => {
  const n = Number(String(v == null ? '' : v).replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
};
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

// CSV rows (core/stockLists.parseCsv) → one snapshot row per part per warehouse. Pure.
// -> { rows, parts, report }
function fromCsvRows(csvRows, day) {
  if (!isDay(day)) throw new Error('fromCsvRows needs the file date (YYYY-MM-DD)');
  const report = { read: 0, kept: 0, merged: 0, mrpClash: 0, noKey: 0, badQty: 0, warehouses: {} };
  const by = new Map();
  const parts = new Map();
  for (const r of csvRows || []) {
    report.read++;
    const key = partKey(r && r.part_no);
    if (!key) {
      report.noKey++;
      continue;
    }
    const qty = Number(String(r.quantity == null ? '' : r.quantity).trim());
    if (String(r.quantity == null ? '' : r.quantity).trim() === '' || !Number.isFinite(qty) || qty < 0) {
      report.badQty++;
      continue;
    }
    const wh = String(r.warehouse_name || '').trim().toUpperCase() || 'UNKNOWN';
    const k = key + '|' + wh;
    const mrp = money(r.mrp);
    const had = by.get(k);
    if (had) {
      had.on_hand += qty;
      if (mrp != null && had.mrp != null && mrp !== had.mrp) report.mrpClash++;
      if (mrp != null && (had.mrp == null || mrp > had.mrp)) had.mrp = mrp;
      report.merged++;
    } else {
      by.set(k, { part_key: key, warehouse: wh, day, on_hand: qty, reserved: null, mrp, source: 'stock_csv' });
      report.warehouses[wh] = (report.warehouses[wh] || 0) + 1;
    }
    if (!parts.has(key)) parts.set(key, { partNo: displayNo(r.part_no), name: String(r.part_name || '').trim().slice(0, 200) || null, brand: String(r.brand || '').trim().toUpperCase() || null });
  }
  const rows = [...by.values()];
  report.kept = rows.length;
  return { rows, parts, report };
}

// The file core/stockLists has now. -> { day, rows (csv), name } or { error }
function readStockList(stockLists = require('../stockLists'), fs = require('fs')) {
  const s = stockLists.summary && stockLists.summary();
  const f = stockLists.fullFile && stockLists.fullFile();
  if (!s || !f) return { error: 'no stock file today' };
  if (!isDay(s.date)) return { error: 'stock file has no date' };
  try {
    return { day: s.date, name: f.name, rows: stockLists.parseCsv(fs.readFileSync(f.path, 'utf8')) };
  } catch (e) {
    return { error: 'stock file unreadable: ' + String((e && e.message) || e).slice(0, 80) };
  }
}

// ---------------------------------------------------------------- writing

// Upsert snapshot rows. A file row never replaces a live one (different
// warehouse key, so they cannot meet); the same file read twice rewrites the same values.
async function writeSnapshots(query, rows, batch = 500) {
  let n = 0;
  for (let i = 0; i < rows.length; i += batch) {
    const part = rows.slice(i, i + batch);
    const params = [];
    const values = part.map((r, j) => {
      params.push(r.part_key, r.warehouse, r.day, r.on_hand, r.reserved, r.mrp, r.source);
      const b = j * 7;
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7})`;
    });
    const res = await query(
      `INSERT INTO inv_stock_snapshots (part_key, warehouse, day, on_hand, reserved, mrp, source) VALUES ${values.join(',')}
       ON CONFLICT (part_key, warehouse, day) DO UPDATE SET on_hand = EXCLUDED.on_hand, reserved = EXCLUDED.reserved,
         mrp = COALESCE(EXCLUDED.mrp, inv_stock_snapshots.mrp), source = EXCLUDED.source, captured_at = now()`,
      params,
    );
    n += Number(res && (res.rowCount != null ? res.rowCount : res.affectedRows)) || 0;
  }
  return n;
}

// The part list (M1) from the file: names and brands, in batches, never wiping a known value.
async function writeParts(query, parts, at, batch = 500) {
  const list = [...parts.entries()];
  for (let i = 0; i < list.length; i += batch) {
    const part = list.slice(i, i + batch);
    const params = [];
    const values = part.map(([key, p], j) => {
      params.push(key, p.partNo, p.name, p.brand, at);
      const b = j * 5;
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 5})`;
    });
    await query(
      `INSERT INTO inv_parts (part_key, part_no, name, brand, first_seen_at, last_seen_at) VALUES ${values.join(',')}
       ON CONFLICT (part_key) DO UPDATE SET
         name = COALESCE(EXCLUDED.name, inv_parts.name), brand = COALESCE(EXCLUDED.brand, inv_parts.brand),
         first_seen_at = LEAST(inv_parts.first_seen_at, EXCLUDED.first_seen_at),
         last_seen_at = GREATEST(inv_parts.last_seen_at, EXCLUDED.last_seen_at), updated_at = now()`,
      params,
    );
  }
}

async function startRun(query, kind) {
  const res = await query('INSERT INTO inv_runs (kind) VALUES ($1) RETURNING id', [kind]);
  return res && res.rows && res.rows[0] ? res.rows[0].id : null;
}
async function endRun(query, id, status, counts, error = null) {
  if (id == null) return;
  await query('UPDATE inv_runs SET status = $2, finished_at = now(), counts = $3, error = $4 WHERE id = $1', [id, status, JSON.stringify(counts || {}), error]);
}

// Today's file into inv_stock_snapshots. Safe to run many times a day.
// deps: { query, stockLists?, fs?, force? } -> { ok, day, written, report } | { skipped } | { error }
async function snapshotDaily({ query, stockLists, fs, force = false } = {}) {
  if (!force && !cfg.enabled()) return { skipped: 'switched off' };
  if (typeof query !== 'function') return { skipped: 'no database' };
  const file = readStockList(stockLists, fs);
  if (file.error) return { skipped: file.error };
  const { rows, parts, report } = fromCsvRows(file.rows, file.day);
  const runId = await startRun(query, 'stock_snapshot');
  try {
    const written = await writeSnapshots(query, rows);
    await writeParts(query, parts, new Date(file.day + 'T00:00:00+05:30').toISOString());
    const counts = { day: file.day, file: file.name, written, ...report };
    await endRun(query, runId, 'ok', counts);
    return { ok: true, day: file.day, written, report, runId };
  } catch (e) {
    const msg = String((e && e.message) || e).slice(0, 200);
    await endRun(query, runId, 'failed', report, msg).catch(() => {});
    return { error: msg, runId };
  }
}

// ---------------------------------------------------------------- live, for a shortlist

// partStatus answer → snapshot row, or null when the portal gave no balance. Pure.
function fromPartStatus(partNo, status, day) {
  const key = partKey(partNo);
  const bal = status && status.stock ? status.stock.bal_qty : null;
  if (!key || bal == null || bal === '') return null;
  const qty = Number(bal);
  if (!Number.isFinite(qty)) return null;
  // A negative balance is what the portal says; kept as 0 on hand with the raw value counted by the caller.
  return { part_key: key, warehouse: LIVE_WAREHOUSE, day, on_hand: Math.max(0, qty), reserved: null, mrp: null, source: 'portal_live', raw: qty };
}

const todayIst = (now = Date.now()) => new Date(now + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

// Ask the portal for a few parts' stock now. -> { rows, failed, negative }
async function liveStock({ portal, partNos, query, now = Date.now(), force = false } = {}) {
  if (!force && !cfg.enabled()) return { skipped: 'switched off' };
  if (!portal || typeof portal.partStatus !== 'function') return { skipped: 'no portal' };
  const keys = [...new Set((partNos || []).map((p) => partKey(p)).filter(Boolean))];
  if (keys.length > LIVE_MAX) return { skipped: `too many parts (${keys.length} > ${LIVE_MAX}); live stock is for a shortlist` };
  const day = todayIst(now);
  const rows = [];
  const failed = [];
  let negative = 0;
  let next = 0;
  const worker = async () => {
    while (next < keys.length) {
      const k = keys[next++];
      try {
        const r = fromPartStatus(k, await portal.partStatus(k), day);
        if (r) {
          if (r.raw < 0) negative++;
          delete r.raw;
          rows.push(r);
        } else failed.push(k);
      } catch (_) {
        failed.push(k);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(LIVE_CONCURRENCY, keys.length) }, worker));
  if (typeof query === 'function' && rows.length) await writeSnapshots(query, rows);
  return { rows, failed, negative };
}

module.exports = { fromCsvRows, readStockList, writeSnapshots, writeParts, snapshotDaily, fromPartStatus, liveStock, todayIst, LIVE_WAREHOUSE, LIVE_MAX };
