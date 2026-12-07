'use strict';
// M17 — supplier scorecard (docs/inventory-intelligence/INVENTORY_FORMULAS.md, M17).
//
// Only what the incoming-shipment lines (M5) let us MEASURE, per supplier:
//   lines, parts, pcs dispatched
//   on time   received (observed date) on or before the line's ETA
//   ETA bias  received day − ETA, mean (+ = later than promised)
//   transit   first seen → received, mean / sd (same samples as M11)
//   overdue   lines still to come, past ETA today
//   damaged   damaged pcs ÷ dispatched pcs
//
// No price, quality or "overall" score: there is no cost or quality data and
// any weighting would be made up (Plan §9). Ranking is plain and stated:
// on-time share, then shorter transit, then less damage — only among
// suppliers with at least `min_supplier_lines` (policy) measured receipts.
// No such policy → no ranking, said so. Supplier names are internal: this is
// for staff screens only, never for customers.

const DAY = 24 * 3600 * 1000;
const istDay = (t) => new Date((t instanceof Date ? t.getTime() : typeof t === 'number' ? t : Date.parse(t)) + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const days = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const up = (s) => String(s == null ? '' : s).trim().toUpperCase();
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

// lines: inv_purchase_lines rows (portal_incoming). -> [{ supplier, … }] unsorted
function scorecard(lines, { asOf = Date.now() } = {}) {
  const { samples, meanSd } = require('./leadTime');
  const today = istDay(asOf);
  const inc = (lines || []).filter((l) => l && l.source === 'portal_incoming');
  const transit = new Map();
  for (const s of samples(inc).observed) {
    const k = s.supplier || '';
    if (!transit.has(k)) transit.set(k, []);
    transit.get(k).push(s.days);
  }
  const by = new Map();
  for (const l of inc) {
    const k = up(l.supplier);
    if (!by.has(k)) by.set(k, { supplier: k || null, lines: 0, parts: new Set(), pcs: 0, damaged: 0, received_obs: 0, on_time: 0, with_eta: 0, bias: [], overdue: 0, overdue_pcs: 0, before_tracking: 0 });
    const g = by.get(k);
    g.lines++;
    g.parts.add(l.part_key);
    g.pcs += num(l.qty);
    g.damaged += num(l.damaged_qty);
    const eta = l.eta ? String(l.eta).slice(0, 10) : null;
    if (l.received_at_source === 'before_tracking') g.before_tracking++;
    if (l.received_at_source === 'observed' && l.received_at) {
      g.received_obs++;
      if (eta) {
        const late = days(eta, String(l.received_at).slice(0, 10));
        g.with_eta++;
        g.bias.push(late);
        if (late <= 0) g.on_time++;
      }
    }
    if (num(l.remaining_qty) > 0 && eta && eta < today) {
      g.overdue++;
      g.overdue_pcs += num(l.remaining_qty);
    }
  }
  return [...by.values()].map((g) => {
    const t = meanSd(transit.get(g.supplier || '') || []);
    const b = g.bias.length ? g.bias.reduce((s, x) => s + x, 0) / g.bias.length : null;
    return {
      supplier: g.supplier,
      lines: g.lines,
      parts: g.parts.size,
      pcs: g.pcs,
      measured_receipts: g.received_obs,
      on_time_share: g.with_eta ? r2(g.on_time / g.with_eta) : null,
      on_time_n: g.with_eta,
      eta_bias_days: r2(b),
      transit_mean_days: r2(t.mean),
      transit_sd_days: r2(t.sd),
      transit_n: t.n,
      overdue_lines: g.overdue,
      overdue_pcs: g.overdue_pcs,
      damaged_share: g.pcs > 0 ? r2(g.damaged / g.pcs) : null,
      received_before_tracking: g.before_tracking,
    };
  });
}

// Plain ranking. policies: Map (policies.latest). -> { ranked: [...with rank], unranked: [...], warnings }
function rank(cards, policies) {
  const { resolve } = require('./policies');
  const warnings = [];
  const p = resolve(policies, 'min_supplier_lines', {});
  const min = p ? Number(p.value && typeof p.value === 'object' ? p.value.value : p.value) : null;
  const named = (cards || []).filter((c) => c.supplier);
  if ((cards || []).some((c) => !c.supplier)) warnings.push('lines without a supplier name are shown apart, never ranked');
  if (!(min >= 1)) {
    warnings.push(p ? `min_supplier_lines = ${JSON.stringify(p.value)} is not a number ≥ 1: no ranking` : 'no min_supplier_lines entered: suppliers shown, not ranked');
    return { ranked: [], unranked: sortCards(cards), warnings };
  }
  const ok = named.filter((c) => c.on_time_n >= min);
  const rest = (cards || []).filter((c) => !ok.includes(c));
  const ranked = ok
    .slice()
    .sort((a, b) => b.on_time_share - a.on_time_share || nz(a.transit_mean_days) - nz(b.transit_mean_days) || nz(a.damaged_share) - nz(b.damaged_share) || (a.supplier < b.supplier ? -1 : 1))
    .map((c, i) => ({ ...c, rank: i + 1 }));
  if (rest.length) warnings.push(`${rest.length} supplier(s) with fewer than ${min} measured on-time checks: not ranked`);
  return { ranked, unranked: sortCards(rest), warnings };
}
const nz = (v) => (v == null ? Infinity : v);
const sortCards = (cs) => (cs || []).slice().sort((a, b) => b.lines - a.lines || (String(a.supplier) < String(b.supplier) ? -1 : 1));

// ---------------------------------------------------------------- database

async function load({ query, asOf = Date.now() } = {}) {
  if (typeof query !== 'function') throw new Error('suppliers needs a query function');
  const res = await query(
    `SELECT source, part_key, supplier, qty, eta::text AS eta, received_qty, damaged_qty, remaining_qty,
            received_at::text AS received_at, received_at_source, first_seen_at
       FROM inv_purchase_lines WHERE source = 'portal_incoming'`,
    [],
  );
  const cards = scorecard((res && res.rows) || [], { asOf });
  const policies = await require('./policies').load(query);
  return rank(cards, policies);
}

module.exports = { scorecard, rank, load };
