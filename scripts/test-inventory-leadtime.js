#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M11 — lead time and the policy reader. Made-up
// shipment lines and policies. No database, portal or WhatsApp.
//
//   npm run test:inv-leadtime
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const L = require('../src/core/inventoryIntelligence/leadTime');
const POL = require('../src/core/inventoryIntelligence/policies');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 400) : ''));
  }
};
const near = (a, b, e = 1e-2) => a != null && Math.abs(a - b) < e;

// first seen at 10:00 IST on `seen`; received on `rec` (observed) or not.
const line = (part, supplier, seen, { rec = null, eta = null, src = 'observed' } = {}) => ({
  source: 'portal_incoming',
  part_key: part,
  supplier,
  first_seen_at: seen + 'T04:30:00Z',
  received_at: rec,
  received_at_source: rec ? src : null,
  eta,
});

(async () => {
  console.log('policies');
  const map = POL.latest([
    { scope: 'global', key: 'lead_days', version: 1, value: 20 },
    { scope: 'global', key: 'lead_days', version: 2, value: 21 },
    { scope: 'brand:minda', key: 'lead_days', version: 1, value: { mean: 9, sd: 2 } },
    { scope: 'class:A', key: 'service_level', version: 1, value: 0.98 },
  ]);
  check('highest version wins', POL.resolve(map, 'lead_days', {}).value === 21);
  check('brand beats global, case-insensitive', POL.resolve(map, 'lead_days', { brand: 'Minda' }).value.mean === 9);
  check('class AX falls back to A', POL.resolve(map, 'service_level', { cls: 'AX' }).value === 0.98);
  check('absent → null (no built-in number)', POL.resolve(map, 'moq', { part: 'X' }) === null);

  console.log('samples');
  const lines = [
    line('P0', 'SUP A', '2026-12-01', { rec: '2026-12-03' }), // first tracking day → left out
    line('P1', 'SUP A', '2026-12-02', { rec: '2026-12-06' }), // 4
    line('P1', 'SUP A', '2026-12-03', { rec: '2026-12-09', eta: '2026-12-08' }), // 6
    line('P1', 'SUP A', '2026-12-04', { rec: '2026-12-09' }), // 5
    line('P2', 'SUP A', '2026-12-04', { rec: '2026-12-12' }), // 8
    line('P3', 'SUP B', '2026-12-05', { eta: '2026-12-15' }), // eta 10
    line('P3', 'SUP B', '2026-12-06', { eta: '2026-12-14' }), // eta 8
    line('P3', 'SUP B', '2026-12-07', { eta: '2026-12-19' }), // eta 12
    line('P4', 'SUP C', '2026-12-05', { rec: '2026-12-07', src: 'before_tracking' }),
  ];
  const s = L.samples(lines);
  check('tracking start found; lines seen that day left out', s.trackingStart === '2026-12-01' && !s.observed.some((x) => x.part_key === 'P0'));
  check('only observed receipts count as observed', s.observed.length === 4 && !s.observed.some((x) => x.part_key === 'P4'), s.observed);
  check('IST day of first seen', L.samples([line('Z', 'S', '2026-12-01'), { ...line('Z', 'S', '2026-12-02'), first_seen_at: '2026-12-02T19:00:00Z', received_at: '2026-12-05', received_at_source: 'observed' }]).observed[0].days === 2);

  console.log('choosing');
  const ctx = (part, supplier, extra = {}) => ({ partKey: part, supplier, brand: null, cls: null, policies: new Map(), samples: s, ...extra });
  let r = L.forPart(ctx('P1', 'SUP A'));
  check('part with 3 observed receipts → its own: mean 5, sd 1', r.basis === 'observed' && r.level === 'part' && r.n === 3 && r.mean_days === 5 && near(r.sd_days, 1), r);
  check('transit only, and said so', r.covers === 'dispatch_to_receipt' && r.warnings.some((w) => /order → dispatch unknown/.test(w)));
  check('3 observed is low confidence', r.confidence === 'low');
  r = L.forPart(ctx('P2', 'SUP A'));
  check('part with 1 → its supplier pool (4 lines: 4,6,5,8)', r.level === 'supplier' && r.n === 4 && near(r.mean_days, 5.75), r);
  r = L.forPart(ctx('P3', 'SUP B'));
  check('no receipts → all suppliers pool before ETAs', r.basis === 'observed' && r.level === 'all', r);
  r = L.forPart(ctx('P3', 'SUP B'), { minObserved: 5 });
  check('too few receipts anywhere → ETA estimate, labelled, low', r.basis === 'estimated_eta' && r.level === 'part' && r.mean_days === 10 && r.confidence === 'low' && r.warnings.some((w) => /ETAs/.test(w)), r);
  r = L.forPart(ctx('P9', null, { samples: { observed: [], eta: [] } }));
  check('nothing → unknown, no number', r.basis === 'unknown' && r.mean_days === null);
  r = L.forPart(ctx('P1', 'SUP A', { policies: POL.latest([{ scope: 'part:P1', key: 'lead_days', version: 1, value: { mean: 12, sd: 3 } }]) }));
  check('policy for the part beats measurements', r.basis === 'policy' && r.mean_days === 12 && r.sd_days === 3 && r.covers === 'order_to_receipt' && r.level === 'part:p1', r);
  r = L.forPart(ctx('P1', 'SUP A', { policies: POL.latest([{ scope: 'global', key: 'lead_days', version: 1, value: 14 }]) }));
  check('policy without spread → said', r.mean_days === 14 && r.sd_days === null && r.warnings.some((w) => /no spread/.test(w)));
  r = L.forPart(ctx('P1', 'SUP A', { policies: POL.latest([{ scope: 'supplier:sup a', key: 'order_to_dispatch_days', version: 1, value: 3 }]) }));
  check('order→dispatch policy added to transit', r.basis === 'observed' && r.mean_days === 8 && r.covers === 'order_to_receipt', r);
  r = L.forPart(ctx('P1', 'SUP A', { policies: POL.latest([{ scope: 'global', key: 'lead_days', version: 1, value: 'soon' }]) }));
  check('a policy that is not a number is ignored, said', r.basis === 'observed' && r.warnings.some((w) => /not a number/.test(w)));

  console.log('load (fake query)');
  const q = async (sql) => {
    if (/FROM inv_policies/.test(sql)) return { rows: [{ scope: 'brand:MINDA', key: 'lead_days', version: 1, value: { mean: 9, sd: 2 } }] };
    if (/FROM inv_purchase_lines/.test(sql)) return { rows: lines.map((l, i) => ({ ...l, seen_at: new Date(Date.UTC(2026, 11, 1 + i)).toISOString() })) };
    if (/FROM inv_parts/.test(sql)) return { rows: [{ part_key: 'WB1', brand: 'MINDA' }] };
    return { rows: [] };
  };
  const m = await L.load({ query: q, partKeys: ['WB1', 'P2'] });
  check('brand policy for a Minda part; supplier from the latest line for P2', m.get('WB1').basis === 'policy' && m.get('WB1').mean_days === 9 && m.get('P2').supplier === 'SUP A' && m.get('P2').level === 'supplier', [...m.values()].map((x) => [x.part_key, x.basis, x.level]));

  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
