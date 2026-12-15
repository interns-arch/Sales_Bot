#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M17 — supplier scorecard (measured only). Hand-
// worked numbers on made-up shipment lines and suppliers. No database,
// portal or WhatsApp.
//
//   npm run test:inv-suppliers
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const S = require('../src/core/inventoryIntelligence/suppliers');
const POL = require('../src/core/inventoryIntelligence/policies');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 500) : ''));
  }
};
const pol = (rows) => POL.latest(rows.map(([scope, key, value, version = 1]) => ({ scope, key, value, version })));

// first seen 10:00 IST on `seen`
const L = (part, supplier, seen, { eta = null, rec = null, src = rec ? 'observed' : null, qty = 10, dmg = 0, rem = 0 } = {}) => ({
  source: 'portal_incoming',
  part_key: part,
  supplier,
  first_seen_at: seen + 'T04:30:00Z',
  eta,
  received_at: rec,
  received_at_source: src,
  qty,
  damaged_qty: dmg,
  remaining_qty: rem,
});
const lines = [
  L('X0', 'ACME', '2026-11-01', { src: 'before_tracking' }), // tracking-start line
  L('A1', 'ACME', '2026-11-10', { eta: '2026-11-20', rec: '2026-11-18', dmg: 1 }), // −2, transit 8
  L('A2', 'acme ', '2026-11-10', { eta: '2026-11-20', rec: '2026-11-20' }), // 0, transit 10
  L('A3', 'ACME', '2026-11-10', { eta: '2026-11-20', rec: '2026-11-24', qty: 20 }), // +4, transit 14
  L('A4', 'ACME', '2026-11-25', { eta: '2026-12-01', qty: 5, rem: 5 }), // overdue on 7 Dec
  L('B1', 'BOSCO', '2026-11-12', { eta: '2026-11-22', rec: '2026-11-21' }), // −1, 9
  L('B2', 'BOSCO', '2026-11-12', { eta: '2026-11-22', rec: '2026-11-22' }), // 0, 10
  L('B3', 'BOSCO', '2026-11-12', { eta: '2026-11-22', rec: '2026-11-21' }), // −1, 9
  L('B4', 'BOSCO', '2026-11-30', { eta: '2026-12-10', qty: 8, rem: 8 }), // not yet due
  L('C1', 'CRUX', '2026-11-15', { eta: '2026-11-25', rec: '2026-11-25' }),
  L('N1', null, '2026-11-15', { eta: '2026-11-25', rec: '2026-11-26' }),
  { ...L('PS', 'ACME', '2026-11-10'), source: 'portal_part_status' }, // not a shipment: ignored
];
const asOf = '2026-12-07T06:00:00Z';
const cards = S.scorecard(lines, { asOf });
const card = (s) => cards.find((c) => c.supplier === s);

console.log('scorecard');
{
  const a = card('ACME');
  check('ACME: 5 lines, 5 parts, 55 pcs (names joined, part-status ignored)', a && a.lines === 5 && a.parts === 5 && a.pcs === 55, a);
  check('ACME: on time 2 of 3 = 0.67', a.on_time_share === 0.67 && a.on_time_n === 3 && a.measured_receipts === 3, a);
  check('ACME: ETA bias (−2 + 0 + 4) / 3 = 0.67', a.eta_bias_days === 0.67, a);
  check('ACME: transit 8, 10, 14 → mean 10.67, sd 3.06', a.transit_mean_days === 10.67 && a.transit_sd_days === 3.06 && a.transit_n === 3, a);
  check('ACME: 1 overdue line, 5 pcs', a.overdue_lines === 1 && a.overdue_pcs === 5, a);
  check('ACME: damaged 1 / 55 = 0.02', a.damaged_share === 0.02, a);
  check('ACME: 1 received before tracking (no date)', a.received_before_tracking === 1, a);
}
{
  const b = card('BOSCO');
  check('BOSCO: on time 1.0, bias −0.67, transit 9.33', b.on_time_share === 1 && b.eta_bias_days === -0.67 && b.transit_mean_days === 9.33, b);
  check('BOSCO: line due 10 Dec is not overdue', b.overdue_lines === 0, b);
}
check('lines with no supplier kept apart', cards.some((c) => c.supplier === null && c.lines === 1));
check('no price, cost or overall score field', cards.every((c) => !('score' in c) && !('unit_cost' in c) && !('price' in c)));

console.log('ranking');
{
  const r = S.rank(cards, pol([]));
  check('no min_supplier_lines → nothing ranked, said so', r.ranked.length === 0 && r.unranked.length === 4 && r.warnings.some((w) => /no min_supplier_lines/.test(w)), r);
}
{
  const r = S.rank(cards, pol([['global', 'min_supplier_lines', 3]]));
  check('min 3: BOSCO 1st, ACME 2nd', r.ranked.map((c) => c.supplier + c.rank).join(',') === 'BOSCO1,ACME2', r.ranked);
  check('CRUX (1 check) and no-name not ranked, said so', r.unranked.length === 2 && r.warnings.some((w) => /fewer than 3/.test(w)) && r.warnings.some((w) => /without a supplier/.test(w)), r);
}
{
  // same on-time share → shorter transit first
  const r = S.rank(
    [
      { supplier: 'S1', on_time_n: 4, on_time_share: 1, transit_mean_days: 12, damaged_share: 0, lines: 4 },
      { supplier: 'S2', on_time_n: 4, on_time_share: 1, transit_mean_days: 7, damaged_share: 0.1, lines: 4 },
      { supplier: 'S3', on_time_n: 4, on_time_share: 1, transit_mean_days: 7, damaged_share: 0, lines: 4 },
    ],
    pol([['global', 'min_supplier_lines', 3]]),
  );
  check('ties: transit, then damage', r.ranked.map((c) => c.supplier).join(',') === 'S3,S2,S1', r.ranked);
}
check('min_supplier_lines 0 → no ranking', S.rank(cards, pol([['global', 'min_supplier_lines', 0]])).ranked.length === 0);
check('nothing in → nothing out', S.scorecard([], { asOf }).length === 0 && S.rank([], pol([['global', 'min_supplier_lines', 3]])).ranked.length === 0);

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
