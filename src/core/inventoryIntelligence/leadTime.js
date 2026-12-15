'use strict';
// M11 — lead time (docs/inventory-intelligence/INVENTORY_FORMULAS.md, M11).
//
// What exists (Plan §2, M5): the portal's incoming shipments show a line the
// day it is dispatched to us (first seen) and the day its received qty first
// goes above 0 (observed by the daily sync). That measures DISPATCH → RECEIPT
// — transit — not ORDER → RECEIPT: the PO date cannot be joined to shipments.
// So every answer says which span it covers, and the order-to-dispatch part
// is added only when staff entered it as a policy.
//
// Order of preference, each labelled with its basis — never called "actual"
// unless it was measured:
//   1. policy 'lead_days' entered for the part / supplier / brand / class / global
//      (staff know their suppliers) — basis 'policy'
//   2. observed transit, ≥ minObserved lines, for the part, else its supplier,
//      else all suppliers — basis 'observed'
//   3. the portal's ETA − first seen, same levels — basis 'estimated_eta', low
//   4. nothing → basis 'unknown'; M13 then cannot set a reorder point.
//
// Lines first seen on the first day of tracking are left out of 2 and 3:
// they were already on the way, so "first seen" is not their dispatch day.

const POLICY = { minObserved: 3, minEta: 3 };
const DAY = 24 * 3600 * 1000;

const istDay = (t) => new Date((t instanceof Date ? t.getTime() : typeof t === 'number' ? t : Date.parse(t)) + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const days = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const up = (s) => String(s == null ? '' : s).trim().toUpperCase();

function meanSd(xs) {
  const n = xs.length;
  if (!n) return { n: 0, mean: null, sd: null };
  const mean = xs.reduce((s, x) => s + x, 0) / n;
  const sd = n > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1)) : null; // sample sd
  return { n, mean, sd };
}

// lines: inv_purchase_lines rows (source portal_incoming) for ALL parts — the
// supplier and all-supplier pools need them. -> { observed[], eta[] } per line, usable ones only.
function samples(lines) {
  const ok = (lines || []).filter((l) => l && l.source === 'portal_incoming' && l.first_seen_at);
  if (!ok.length) return { observed: [], eta: [], trackingStart: null };
  const trackingStart = ok.map((l) => istDay(l.first_seen_at)).sort()[0];
  const observed = [];
  const eta = [];
  for (const l of ok) {
    const seen = istDay(l.first_seen_at);
    if (seen === trackingStart) continue; // already on the way when tracking began
    const base = { part_key: l.part_key, supplier: up(l.supplier) || null };
    if (l.received_at_source === 'observed' && l.received_at) {
      const d = days(seen, String(l.received_at).slice(0, 10));
      if (d >= 0) observed.push({ ...base, days: d });
    }
    if (l.eta) {
      const d = days(seen, String(l.eta).slice(0, 10));
      if (d >= 0) eta.push({ ...base, days: d });
    }
  }
  return { observed, eta, trackingStart };
}

// One part's lead time. ctx: { partKey, supplier, brand, cls, policies (Map from policies.latest), samples }
function forPart(ctx, policy = {}) {
  const p = { ...POLICY, ...policy };
  const { resolve } = require('./policies');
  const warnings = [];
  const who = { part: ctx.partKey, supplier: ctx.supplier, brand: ctx.brand, cls: ctx.cls };
  const out = (o) => ({ part_key: ctx.partKey, supplier: ctx.supplier || null, ...o, warnings });

  // Order → dispatch, if staff entered it; added to any transit figure.
  const o2d = resolve(ctx.policies, 'order_to_dispatch_days', who);
  const o2dDays = o2d && Number.isFinite(Number(o2d.value && o2d.value.mean != null ? o2d.value.mean : o2d.value)) ? Number(o2d.value && o2d.value.mean != null ? o2d.value.mean : o2d.value) : null;

  const pol = resolve(ctx.policies, 'lead_days', who);
  if (pol) {
    const v = pol.value;
    const mean = Number(v && v.mean != null ? v.mean : v);
    if (Number.isFinite(mean) && mean >= 0) {
      const sd = v && v.sd != null && Number.isFinite(Number(v.sd)) ? Number(v.sd) : null;
      if (sd == null) warnings.push('policy lead time has no spread: lead-time variation not counted');
      return out({ mean_days: r2(mean), sd_days: r2(sd), n: null, basis: 'policy', level: pol.scope.toLowerCase(), covers: 'order_to_receipt', confidence: 'medium' });
    }
    warnings.push(`policy lead_days at ${pol.scope} is not a number: ignored`);
  }

  const pools = (list) => [
    ['part', list.filter((s) => s.part_key === ctx.partKey)],
    ['supplier', ctx.supplier ? list.filter((s) => s.supplier === up(ctx.supplier)) : []],
    ['all', list],
  ];
  const s = ctx.samples || { observed: [], eta: [] };
  const finish = (st, basis, level, confidence) => {
    let mean = st.mean;
    let covers = 'dispatch_to_receipt';
    if (o2dDays != null) {
      mean += o2dDays;
      covers = 'order_to_receipt';
    } else warnings.push('covers dispatch → receipt only; order → dispatch unknown (no policy)');
    return out({ mean_days: r2(mean), sd_days: r2(st.sd), n: st.n, basis, level, covers, confidence });
  };
  for (const [level, list] of pools(s.observed)) {
    if (list.length >= p.minObserved) return finish(meanSd(list.map((x) => x.days)), 'observed', level, level === 'all' || list.length < 5 ? 'low' : 'medium');
  }
  for (const [level, list] of pools(s.eta)) {
    if (list.length >= p.minEta) {
      warnings.push("from the portal's ETAs, not measured receipts");
      return finish(meanSd(list.map((x) => x.days)), 'estimated_eta', level, 'low');
    }
  }
  warnings.push('no lead time: no policy, too few observed receipts or ETAs');
  return out({ mean_days: null, sd_days: null, n: 0, basis: 'unknown', level: null, covers: null, confidence: 'low' });
}

// ---------------------------------------------------------------- database

// deps: { query, partKeys, classes? (Map part → 'AX'…) } -> Map part_key → lead time
async function load({ query, partKeys, classes = new Map(), policy = {} } = {}) {
  if (typeof query !== 'function') throw new Error('leadTime needs a query function');
  const pol = await require('./policies').load(query);
  const lines = await query(
    "SELECT source, part_key, supplier, eta::text AS eta, received_at::text AS received_at, received_at_source, first_seen_at, seen_at FROM inv_purchase_lines WHERE source = 'portal_incoming'",
    [],
  );
  const rows = (lines && lines.rows) || [];
  const smp = samples(rows);
  const brands = await query('SELECT part_key, brand FROM inv_parts WHERE part_key = ANY($1::text[])', [partKeys]);
  const brandOf = new Map(((brands && brands.rows) || []).map((r) => [r.part_key, r.brand]));
  // A part's supplier: the one on its most recently seen shipment line.
  const supplierOf = new Map();
  for (const r of rows.slice().sort((a, b) => new Date(a.seen_at) - new Date(b.seen_at))) if (r.supplier) supplierOf.set(r.part_key, r.supplier);
  const out = new Map();
  for (const k of partKeys || []) {
    out.set(k, forPart({ partKey: k, supplier: supplierOf.get(k) || null, brand: brandOf.get(k) || null, cls: classes.get(k) || null, policies: pol, samples: smp }, policy));
  }
  return out;
}

module.exports = { samples, forPart, load, meanSd, POLICY };
