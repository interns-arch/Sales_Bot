'use strict';
// M10 — inventory position (docs/inventory-intelligence/INVENTORY_FORMULAS.md, M10).
//
// position = on hand + incoming − reserved (known only)
//
// ON HAND comes from the daily warehouse file (M4, source stock_csv), for the
// warehouses in policy (default BIJWASAN WAREHOUSE — Plan §9 q6 is open).
// The file lists parts with stock above 0, so a part NOT in the latest file
// has none there: on hand 0, basis 'absent_from_file' — but only when that
// file looks complete (at least `minFileShare` of the previous file's rows);
// a short file gives 'unknown', never a made-up 0.
// A live portal reading (warehouse 'ALL', every warehouse together) is shown
// beside it as a cross-check, and used alone only when there is no file at all.
//
// INCOMING is what the portal's incoming shipments still have to deliver
// (remaining qty), each line with its ETA; a line past its ETA and not
// received is flagged 'overdue' but still counted. PO lines from part status
// carry no outstanding qty, so they are not counted.
//
// RESERVED has no source (Plan §9 q3): NULL, said in a warning, nothing taken off.
// Open customer orders not yet allocated have no source either: warning.
//
// Pure `build`; `load` reads the rows. Nothing is written.

const DAY = 24 * 3600 * 1000;
const POLICY = { warehouses: ['BIJWASAN WAREHOUSE'], staleDays: 2, minFileShare: 0.5 };

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const istDay = (t) => new Date((t instanceof Date ? t.getTime() : typeof t === 'number' ? t : Date.parse(t)) + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);

// input: {
//   partKey, asOf,
//   file: { day, rows, prevRows } | null      — the latest stock_csv day and its row counts
//   fileRows: [{ warehouse, on_hand }]          — this part's rows on that day
//   live: { day, on_hand } | null               — latest portal_live reading
//   incoming: [{ po_no, consignment_no, remaining_qty, eta, status }]
// }
function build(input, policy = {}) {
  const p = { ...POLICY, ...policy };
  const want = new Set(p.warehouses.map((w) => String(w).toUpperCase()));
  const today = istDay(input.asOf == null ? Date.now() : input.asOf);
  const warnings = [];
  const out = { part_key: input.partKey, on_hand: null, on_hand_basis: 'unknown', file_day: null, age_days: null, warehouses: {}, live: null, incoming_total: 0, incoming_lines: [], reserved: null, position: null, warnings };

  const file = input.file;
  if (file && file.day) {
    out.file_day = file.day;
    out.age_days = daysBetween(file.day, today);
    if (out.age_days > p.staleDays) warnings.push(`stock file is ${out.age_days} days old (${file.day})`);
    const mine = (input.fileRows || []).filter((r) => want.has(String(r.warehouse).toUpperCase()));
    for (const r of mine) out.warehouses[String(r.warehouse).toUpperCase()] = num(r.on_hand);
    if (mine.length) {
      out.on_hand = mine.reduce((s, r) => s + num(r.on_hand), 0);
      out.on_hand_basis = 'file';
    } else {
      const complete = !file.prevRows || num(file.rows) >= p.minFileShare * num(file.prevRows);
      if (complete) {
        out.on_hand = 0;
        out.on_hand_basis = 'absent_from_file';
      } else warnings.push(`stock file of ${file.day} looks short (${num(file.rows)} rows, ${num(file.prevRows)} before): stock unknown`);
    }
  }
  if (input.live && input.live.day) {
    out.live = { day: input.live.day, on_hand: num(input.live.on_hand), note: 'portal total, all warehouses' };
    if (out.on_hand == null && !(file && file.day)) {
      out.on_hand = out.live.on_hand;
      out.on_hand_basis = 'live_only';
      warnings.push('no stock file: using the portal total for all warehouses');
    } else if (out.on_hand != null && input.live.day >= (out.file_day || '') && out.live.on_hand !== out.on_hand) {
      warnings.push(`portal says ${out.live.on_hand} on ${input.live.day} (all warehouses); file says ${out.on_hand} on ${out.file_day}`);
    }
  }
  if (out.on_hand == null && !warnings.some((w) => /unknown/.test(w))) warnings.push('no stock reading for this part');

  for (const l of input.incoming || []) {
    const qty = num(l.remaining_qty);
    if (qty <= 0) continue;
    const eta = l.eta ? String(l.eta).slice(0, 10) : null;
    const overdue = Boolean(eta && eta < today);
    out.incoming_lines.push({ po_no: l.po_no, consignment_no: l.consignment_no || '', qty, eta, overdue });
    out.incoming_total += qty;
  }
  out.incoming_lines.sort((a, b) => (a.eta || '9999') < (b.eta || '9999') ? -1 : (a.eta || '9999') > (b.eta || '9999') ? 1 : 0);
  const late = out.incoming_lines.filter((l) => l.overdue);
  if (late.length) warnings.push(`${late.length} incoming line(s) past ETA, not yet received (${late.reduce((s, l) => s + l.qty, 0)} pcs)`);
  if (out.incoming_lines.some((l) => !l.eta)) warnings.push('incoming without an ETA');

  warnings.push('reserved stock unknown (no source): nothing taken off');
  out.position = out.on_hand == null ? null : out.on_hand + out.incoming_total;
  return out;
}

// What will have arrived by a date (M13: incoming counts only if it lands before the stockout).
function incomingBy(pos, day) {
  return (pos.incoming_lines || []).filter((l) => l.eta && l.eta <= day).reduce((s, l) => s + l.qty, 0);
}

// ---------------------------------------------------------------- database

// Positions for some parts (or every part with stock or incoming when partKeys is omitted).
// deps: { query, partKeys?, asOf?, policy? } -> Map part_key → position
async function load({ query, partKeys = null, asOf = Date.now(), policy = {} } = {}) {
  if (typeof query !== 'function') throw new Error('position needs a query function');
  const p = { ...POLICY, ...policy };
  const days = await query(
    "SELECT day::text AS day, count(*)::int AS n FROM inv_stock_snapshots WHERE source = 'stock_csv' AND day <= $1::date GROUP BY day ORDER BY day DESC LIMIT 2",
    [istDay(asOf)],
  );
  const d = (days && days.rows) || [];
  const file = d[0] ? { day: d[0].day, rows: d[0].n, prevRows: d[1] ? d[1].n : null } : null;
  const keys = partKeys ? [...new Set(partKeys)] : null;
  const fileRows = file
    ? await query(
        `SELECT part_key, warehouse, on_hand FROM inv_stock_snapshots WHERE source = 'stock_csv' AND day = $1::date AND upper(warehouse) = ANY($2::text[])${keys ? ' AND part_key = ANY($3::text[])' : ''}`,
        keys ? [file.day, p.warehouses.map((w) => w.toUpperCase()), keys] : [file.day, p.warehouses.map((w) => w.toUpperCase())],
      )
    : { rows: [] };
  const live = await query(
    `SELECT DISTINCT ON (part_key) part_key, day::text AS day, on_hand FROM inv_stock_snapshots
      WHERE source = 'portal_live' AND day <= $1::date${keys ? ' AND part_key = ANY($2::text[])' : ''} ORDER BY part_key, day DESC`,
    keys ? [istDay(asOf), keys] : [istDay(asOf)],
  );
  const inc = await query(
    `SELECT part_key, po_no, consignment_no, remaining_qty, eta::text AS eta, status FROM inv_purchase_lines
      WHERE source = 'portal_incoming' AND remaining_qty > 0${keys ? ' AND part_key = ANY($1::text[])' : ''}`,
    keys ? [keys] : [],
  );
  const group = (rows) => {
    const m = new Map();
    for (const r of (rows && rows.rows) || []) {
      if (!m.has(r.part_key)) m.set(r.part_key, []);
      m.get(r.part_key).push(r);
    }
    return m;
  };
  const fr = group(fileRows);
  const lv = group(live);
  const ic = group(inc);
  const all = keys || [...new Set([...fr.keys(), ...lv.keys(), ...ic.keys()])];
  const out = new Map();
  for (const k of all) {
    const l = (lv.get(k) || [])[0];
    out.set(k, build({ partKey: k, asOf, file, fileRows: fr.get(k) || [], live: l ? { day: l.day, on_hand: l.on_hand } : null, incoming: ic.get(k) || [] }, p));
  }
  return out;
}

module.exports = { build, incomingBy, load, POLICY, istDay };
