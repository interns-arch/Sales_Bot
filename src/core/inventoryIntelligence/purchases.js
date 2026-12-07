'use strict';
// M5 — purchase lines (docs/inventory-intelligence/IMPLEMENTATION_PLAN.md §1.6, §2).
//
// Two portal reads, both GET only (ProcureHub is never called):
//
//   1. INCOMING SHIPMENTS (/warehouse/incoming-shipments). Each shipment is a
//      PO's consignment with a supplier and an ETA, and — found 7 Dec, read
//      live — an `items` list per part: dispatched_qty, received_qty,
//      damaged_qty, closed_qty, remaining_qty, status. On 7 Dec: 21
//      shipments, 20 POs, 141 items, statuses in_transit / partially_received.
//      There is NO receipt date. So the day received_qty is first seen above 0
//      is recorded as received_at ('observed'); a line already received the
//      first time it is seen gets no date ('before_tracking'). That makes
//      dispatch→receipt time measurable from the day this runs, to the day.
//      A later top-up of a partly received line is not dated (only the first).
//
//   2. PART STATUS (/masterpurchase/part-status/{part}).purchase_orders: qty and
//      date per PO, but voucher_no was null on all 89 rows checked, so they
//      cannot be joined to shipments. Kept as 'date:<po_date>' lines, for a
//      shortlist of parts only.
//
// Supplier names are internal: nothing here is ever shown to a customer.
// Costs: none of these responses carry one; unit_cost stays NULL.

const cfg = require('./config');
const { partKey } = require('./parts');

const SHORTLIST_MAX = 50;
const CONCURRENCY = 3;

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const dayOf = (s) => {
  const m = String(s == null ? '' : s).match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
};
const todayIst = (now = Date.now()) => new Date(now + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const clean = (s, n = 120) => {
  const t = String(s == null ? '' : s).trim().replace(/\s+/g, ' ');
  return t ? t.slice(0, n) : null;
};

// Incoming shipments → one row per PO × consignment × part. Pure.
// -> { rows, report }
function fromIncoming(shipments) {
  const report = { shipments: 0, items: 0, noPart: 0, merged: 0, statuses: {} };
  const by = new Map();
  for (const h of shipments || []) {
    if (!h) continue;
    report.shipments++;
    const consignment = clean(h.consignment_no || h.dispatch_no || h.consignment_id || h.po_id, 80) || '';
    for (const it of h.items || []) {
      report.items++;
      const key = partKey(it && it.part_no);
      const po = clean((it && it.source_po_no) || h.po_no || h.po_id, 80);
      if (!key || !po) {
        report.noPart++;
        continue;
      }
      const st = clean(it.status, 40);
      report.statuses[st || 'none'] = (report.statuses[st || 'none'] || 0) + 1;
      const k = [po, consignment, key].join('|');
      const had = by.get(k);
      if (had) {
        had.qty += num(it.dispatched_qty);
        had.received_qty += num(it.received_qty);
        had.damaged_qty += num(it.damaged_qty);
        had.remaining_qty += num(it.remaining_qty);
        if (had.status !== st) had.status = 'mixed';
        had.raw.order_line_ids.push(it.order_line_id);
        report.merged++;
        continue;
      }
      by.set(k, {
        source: 'portal_incoming',
        po_no: po,
        consignment_no: consignment,
        part_key: key,
        supplier: clean(h.supplier),
        qty: num(it.dispatched_qty),
        po_date: null,
        eta: dayOf(h.eta),
        eta_source: dayOf(h.eta) ? 'portal' : null,
        status: st,
        received_qty: num(it.received_qty),
        damaged_qty: num(it.damaged_qty),
        remaining_qty: num(it.remaining_qty),
        raw: { po_id: h.po_id || null, consignment_id: h.consignment_id || null, invoice_no: h.invoice_no || null, dispatch_no: h.dispatch_no || null, shipment_status: h.status || null, closed_qty: num(it.closed_qty), order_line_ids: [it.order_line_id] },
      });
    }
  }
  return { rows: [...by.values()], report };
}

// partStatus answer → one row per PO date. Pure.
function fromPartStatus(partNo, status) {
  const key = partKey(partNo);
  if (!key || !status) return [];
  const by = new Map();
  for (const p of status.purchase_orders || []) {
    if (!p || !p.po_date) continue;
    const po = p.voucher_no ? String(p.voucher_no) : 'date:' + String(p.po_date).trim();
    const had = by.get(po);
    if (had) {
      had.qty += num(p.po_qty);
      continue;
    }
    by.set(po, { source: 'portal_part_status', po_no: po, consignment_no: '', part_key: key, supplier: null, qty: num(p.po_qty), po_date: dayOf(p.po_date), eta: null, eta_source: null, status: null, received_qty: null, damaged_qty: null, remaining_qty: null, raw: {} });
  }
  return [...by.values()];
}

// ---------------------------------------------------------------- writing

const COLS = ['source', 'po_no', 'consignment_no', 'part_key', 'supplier', 'qty', 'po_date', 'eta', 'eta_source', 'status', 'received_qty', 'damaged_qty', 'remaining_qty', 'received_at_source', 'raw'];

// Upsert. received_at is set once, on the run that first sees received_qty
// go above 0 on a line that was already being tracked at 0.
async function writeLines(query, rows, now = Date.now(), batch = 200) {
  const today = todayIst(now);
  let n = 0;
  for (let i = 0; i < rows.length; i += batch) {
    const part = rows.slice(i, i + batch);
    const params = [today];
    const values = part.map((r) => {
      const firstSeenReceived = r.received_qty != null && r.received_qty > 0 ? 'before_tracking' : null;
      const vals = [r.source, r.po_no, r.consignment_no || '', r.part_key, r.supplier, r.qty, r.po_date, r.eta, r.eta_source, r.status, r.received_qty, r.damaged_qty, r.remaining_qty, firstSeenReceived, JSON.stringify(r.raw || {})];
      const start = params.length;
      params.push(...vals);
      return '(' + vals.map((_, j) => '$' + (start + j + 1)).join(',') + ')';
    });
    const res = await query(
      `INSERT INTO inv_purchase_lines (${COLS.join(',')}) VALUES ${values.join(',')}
       ON CONFLICT (source, po_no, consignment_no, part_key) DO UPDATE SET
         supplier = COALESCE(EXCLUDED.supplier, inv_purchase_lines.supplier),
         qty = EXCLUDED.qty,
         po_date = COALESCE(EXCLUDED.po_date, inv_purchase_lines.po_date),
         eta = COALESCE(EXCLUDED.eta, inv_purchase_lines.eta),
         eta_source = COALESCE(EXCLUDED.eta_source, inv_purchase_lines.eta_source),
         status = EXCLUDED.status,
         received_qty = EXCLUDED.received_qty,
         damaged_qty = EXCLUDED.damaged_qty,
         remaining_qty = EXCLUDED.remaining_qty,
         received_at = CASE WHEN inv_purchase_lines.received_at_source IS NULL AND COALESCE(EXCLUDED.received_qty, 0) > 0
                            THEN $1::date ELSE inv_purchase_lines.received_at END,
         received_at_source = CASE WHEN inv_purchase_lines.received_at_source IS NULL AND COALESCE(EXCLUDED.received_qty, 0) > 0
                                   THEN 'observed' ELSE inv_purchase_lines.received_at_source END,
         raw = EXCLUDED.raw,
         seen_at = now()`,
      params,
    );
    n += Number(res && (res.rowCount != null ? res.rowCount : res.affectedRows)) || 0;
  }
  return n;
}

async function startRun(query, kind) {
  const res = await query('INSERT INTO inv_runs (kind) VALUES ($1) RETURNING id', [kind]);
  return res && res.rows && res.rows[0] ? res.rows[0].id : null;
}
async function endRun(query, id, status, counts, error = null) {
  if (id == null) return;
  await query('UPDATE inv_runs SET status = $2, finished_at = now(), counts = $3, error = $4 WHERE id = $1', [id, status, JSON.stringify(counts || {}), error]);
}

// Every incoming shipment, now. Meant to run daily (M20) so receipts get a date.
// deps: { portal, query, sellerId?, now?, force? }
async function syncIncoming({ portal, query, sellerId = null, now = Date.now(), force = false } = {}) {
  if (!force && !cfg.enabled()) return { skipped: 'switched off' };
  if (!portal || typeof portal.incomingShipments !== 'function') return { skipped: 'no portal' };
  if (typeof query !== 'function') return { skipped: 'no database' };
  const runId = await startRun(query, 'purchases_incoming');
  try {
    const list = await portal.incomingShipments(sellerId);
    const { rows, report } = fromIncoming(list);
    const written = await writeLines(query, rows, now);
    await endRun(query, runId, 'ok', { written, lines: rows.length, ...report });
    return { ok: true, written, lines: rows.length, report, runId };
  } catch (e) {
    const msg = String((e && e.message) || e).slice(0, 200);
    await endRun(query, runId, 'failed', {}, msg).catch(() => {});
    return { error: msg, runId };
  }
}

// PO history of a few parts. -> { written, failed }
async function syncPartStatus({ portal, query, partNos, now = Date.now(), force = false } = {}) {
  if (!force && !cfg.enabled()) return { skipped: 'switched off' };
  if (!portal || typeof portal.partStatus !== 'function') return { skipped: 'no portal' };
  const keys = [...new Set((partNos || []).map((p) => partKey(p)).filter(Boolean))];
  if (keys.length > SHORTLIST_MAX) return { skipped: `too many parts (${keys.length} > ${SHORTLIST_MAX}); PO history is for a shortlist` };
  const rows = [];
  const failed = [];
  let next = 0;
  const worker = async () => {
    while (next < keys.length) {
      const k = keys[next++];
      try {
        rows.push(...fromPartStatus(k, await portal.partStatus(k)));
      } catch (_) {
        failed.push(k);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, keys.length) }, worker));
  const written = typeof query === 'function' && rows.length ? await writeLines(query, rows, now) : 0;
  return { rows, written, failed };
}

module.exports = { fromIncoming, fromPartStatus, writeLines, syncIncoming, syncPartStatus, todayIst, SHORTLIST_MAX };
