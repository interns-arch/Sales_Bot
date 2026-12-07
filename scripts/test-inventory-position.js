#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M10 — inventory position. Made-up readings. No
// database, portal or WhatsApp.
//
//   npm run test:inv-position
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const P = require('../src/core/inventoryIntelligence/position');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 400) : ''));
  }
};
const W = 'BIJWASAN WAREHOUSE';
const AS_OF = '2026-12-08T06:00:00Z'; // 8 Dec, India time
const FILE = { day: '2026-12-08', rows: 8900, prevRows: 8924 };
const has = (pos, re) => pos.warnings.some((w) => re.test(w));

(async () => {
  console.log('on hand');
  let p = P.build({ partKey: 'A1', asOf: AS_OF, file: FILE, fileRows: [{ warehouse: W, on_hand: 15 }, { warehouse: 'OKHLA WAREHOUSE', on_hand: 4 }] });
  check('from the file, policy warehouses only', p.on_hand === 15 && p.on_hand_basis === 'file' && p.warehouses[W] === 15 && !p.warehouses['OKHLA WAREHOUSE'], p);
  p = P.build({ partKey: 'A1', asOf: AS_OF, file: FILE, fileRows: [{ warehouse: W, on_hand: 15 }, { warehouse: 'OKHLA WAREHOUSE', on_hand: 4 }] }, { warehouses: [W, 'Okhla Warehouse'] });
  check('more warehouses by policy → summed', p.on_hand === 19);
  p = P.build({ partKey: 'A2', asOf: AS_OF, file: FILE, fileRows: [] });
  check('not in a complete file → 0, said why', p.on_hand === 0 && p.on_hand_basis === 'absent_from_file' && p.position === 0);
  p = P.build({ partKey: 'A2', asOf: AS_OF, file: { day: '2026-12-08', rows: 1200, prevRows: 8924 }, fileRows: [] });
  check('not in a SHORT file → unknown, not 0', p.on_hand === null && p.position === null && has(p, /looks short/), p);
  p = P.build({ partKey: 'A3', asOf: AS_OF, file: { day: '2026-12-04', rows: 8900, prevRows: 8900 }, fileRows: [{ warehouse: W, on_hand: 2 }] });
  check('old file → age and a warning', p.age_days === 4 && has(p, /4 days old/));
  p = P.build({ partKey: 'A4', asOf: AS_OF, file: null, live: { day: '2026-12-08', on_hand: 7 } });
  check('no file at all → portal total, said so', p.on_hand === 7 && p.on_hand_basis === 'live_only' && has(p, /all warehouses/));
  p = P.build({ partKey: 'A5', asOf: AS_OF, file: FILE, fileRows: [{ warehouse: W, on_hand: 10 }], live: { day: '2026-12-08', on_hand: 12 } });
  check('file wins; a different live total is shown as a warning', p.on_hand === 10 && p.live.on_hand === 12 && has(p, /portal says 12/));
  p = P.build({ partKey: 'A5', asOf: AS_OF, file: FILE, fileRows: [{ warehouse: W, on_hand: 10 }], live: { day: '2026-12-01', on_hand: 3 } });
  check('an older live reading is not compared', !has(p, /portal says/));
  p = P.build({ partKey: 'A6', asOf: AS_OF, file: null });
  check('nothing at all → unknown', p.on_hand === null && p.on_hand_basis === 'unknown' && has(p, /no stock reading/));

  console.log('incoming');
  p = P.build({
    partKey: 'B1',
    asOf: AS_OF,
    file: FILE,
    fileRows: [{ warehouse: W, on_hand: 5 }],
    incoming: [
      { po_no: 'PO-2', consignment_no: 'C2', remaining_qty: 20, eta: '2026-12-15' },
      { po_no: 'PO-1', consignment_no: 'C1', remaining_qty: 6, eta: '2026-12-01' },
      { po_no: 'PO-3', consignment_no: 'C3', remaining_qty: 0, eta: '2026-12-10' },
      { po_no: 'PO-4', consignment_no: 'C4', remaining_qty: 3, eta: null },
    ],
  });
  check('remaining qty counted; fully received lines left out', p.incoming_total === 29 && p.incoming_lines.length === 3, p.incoming_lines);
  check('position = on hand + incoming', p.position === 34);
  check('past ETA flagged overdue, still counted', p.incoming_lines[0].po_no === 'PO-1' && p.incoming_lines[0].overdue && has(p, /1 incoming line\(s\) past ETA/));
  check('sorted by ETA, no ETA last, said so', p.incoming_lines.map((l) => l.po_no).join() === 'PO-1,PO-2,PO-4' && has(p, /without an ETA/));
  check('incoming by a date', P.incomingBy(p, '2026-12-14') === 6 && P.incomingBy(p, '2026-12-15') === 26);
  check('no supplier in the position', !JSON.stringify(p).includes('supplier'));

  console.log('reserved');
  check('reserved unknown: NULL and said, nothing taken off', p.reserved === null && has(p, /reserved stock unknown/));
  check('India date for "today"', P.istDay('2026-12-07T19:00:00Z') === '2026-12-08');

  console.log('load (fake query)');
  const sent = [];
  const q = async (sql, params) => {
    sent.push({ sql, params });
    if (/GROUP BY day/.test(sql)) return { rows: [{ day: '2026-12-08', n: 8900 }, { day: '2026-12-07', n: 8924 }] };
    if (/source = 'stock_csv' AND day =/.test(sql)) return { rows: [{ part_key: 'X1', warehouse: W, on_hand: '4' }] };
    if (/portal_live/.test(sql)) return { rows: [] };
    if (/inv_purchase_lines/.test(sql)) return { rows: [{ part_key: 'X2', po_no: 'PO-9', consignment_no: '', remaining_qty: '5', eta: '2026-12-20' }] };
    return { rows: [] };
  };
  const m = await P.load({ query: q, partKeys: ['X1', 'X2', 'X3'], asOf: AS_OF });
  check('one position per part asked', m.size === 3 && m.get('X1').on_hand === 4 && m.get('X2').on_hand === 0 && m.get('X2').position === 5 && m.get('X3').on_hand_basis === 'absent_from_file', [...m.values()].map((x) => [x.part_key, x.on_hand, x.position]));
  check('reads only, writes nothing', sent.every((x) => /^\s*SELECT/.test(x.sql)));
  check('warehouse filter passed upper-case', sent[1].params[1][0] === W);

  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
