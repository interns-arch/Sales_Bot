#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M5 — purchase lines from the portal's incoming
// shipments and part status. Made-up shipments shaped like the 7 Dec portal
// answer, a fake portal and a fake query. No database, portal or WhatsApp.
// (The received_at SQL is checked against a real Postgres engine separately.)
//
//   npm run test:inv-purchases
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
for (const k of ['INVENTORY_INTELLIGENCE_ENABLED', 'INVENTORY_DEMAND_CAPTURE_ENABLED', 'INVENTORY_DASHBOARD_ENABLED']) delete process.env[k];
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const pu = require('../src/core/inventoryIntelligence/purchases');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 300) : ''));
  }
};

const SHIP = [
  {
    po_id: 'p1', po_no: 'PO-101', consignment_id: 9, consignment_no: 'CN-9', invoice_no: 'INV-1', dispatch_no: 'D-1', supplier: '  Some  Supplier ', eta: '2026-12-10', status: 'partially_received',
    items: [
      { order_line_id: 1, source_po_no: 'PO-101', part_no: '13780-M76SA0', dispatched_qty: 10, received_qty: 6, damaged_qty: 1, closed_qty: 0, remaining_qty: 3, status: 'partially_received' },
      { order_line_id: 2, source_po_no: 'PO-101', part_no: '13780M76SA0', dispatched_qty: 4, received_qty: 0, damaged_qty: 0, closed_qty: 0, remaining_qty: 4, status: 'in_transit' }, // same part, second line
      { order_line_id: 3, source_po_no: 'PO-101', part_no: 'WB200017', dispatched_qty: 20, received_qty: 0, damaged_qty: 0, closed_qty: 0, remaining_qty: 20, status: 'in_transit' },
      { order_line_id: 4, source_po_no: 'PO-101', part_no: '', dispatched_qty: 1 },
    ],
  },
  { po_id: 'p2', po_no: 'PO-101', consignment_no: 'CN-10', supplier: 'Some Supplier', eta: 'soon', status: 'in_transit', items: [{ order_line_id: 5, part_no: 'WB200017', dispatched_qty: 5, received_qty: 0, remaining_qty: 5, status: 'in_transit' }] },
];

(async () => {
  console.log('incoming shipments');
  const { rows, report } = pu.fromIncoming(SHIP);
  const a = rows.find((r) => r.part_key === '13780M76SA0');
  check('same part on two lines → one row, quantities summed', a && a.qty === 14 && a.received_qty === 6 && a.damaged_qty === 1 && a.remaining_qty === 7 && report.merged === 1, a);
  check('mixed statuses marked mixed', a.status === 'mixed');
  check('both order lines kept as evidence', a.raw.order_line_ids.join() === '1,2');
  check('same part in two consignments → two rows', rows.filter((r) => r.part_key === 'WB200017').map((r) => r.consignment_no).sort().join() === 'CN-10,CN-9');
  check('supplier trimmed; ETA from the portal, labelled', a.supplier === 'Some Supplier' && a.eta === '2026-12-10' && a.eta_source === 'portal');
  check('an ETA that is not a date → none, not guessed', rows.find((r) => r.consignment_no === 'CN-10').eta === null && rows.find((r) => r.consignment_no === 'CN-10').eta_source === null);
  check('item with no part counted, not kept', report.noPart === 1 && rows.length === 3, report);
  check('item without source_po_no falls back to the shipment PO', rows.find((r) => r.consignment_no === 'CN-10').po_no === 'PO-101');
  check('no cost invented', rows.every((r) => r.unit_cost === undefined));

  console.log('part status POs');
  const ps = pu.fromPartStatus('13780M76SA0', { purchase_orders: [{ voucher_no: null, po_date: '2026-09-11T18:54:01.344789', po_qty: 16 }, { voucher_no: null, po_date: '2026-09-11T18:54:01.344789', po_qty: 2 }, { voucher_no: 'V-7', po_date: '2026-10-02T10:00:00', po_qty: 5 }, { po_qty: 3 }] });
  check('no PO number → keyed on its date; same date summed', ps.find((r) => r.po_no.startsWith('date:')).qty === 18 && ps.length === 2, ps);
  check('a real voucher number is used when there is one', ps.some((r) => r.po_no === 'V-7' && r.po_date === '2026-10-02'));
  check('nothing for no answer', pu.fromPartStatus('X1234', null).length === 0);

  console.log('writing');
  const sent = [];
  const q = async (sql, params) => {
    sent.push({ sql, params });
    if (/INSERT INTO inv_runs/.test(sql)) return { rows: [{ id: 1 }] };
    return { rowCount: /inv_purchase_lines/.test(sql) ? (params.length - 1) / 15 : 1, rows: [] };
  };
  const n = await pu.writeLines(q, rows, Date.parse('2026-12-07T20:00:00Z'));
  const ins = sent.find((x) => /INSERT INTO inv_purchase_lines/.test(x.sql));
  check('one statement, today in India time first', n === 3 && ins.params[0] === '2026-12-08', ins.params[0]);
  const firstRow = ins.params.slice(1, 16);
  check('already received when first seen → before_tracking', firstRow[3] === '13780M76SA0' && firstRow[13] === 'before_tracking', firstRow);
  check('not yet received → no receipt label', ins.params.slice(16, 31)[13] === null);
  check('received date set only once, from the first run that sees it', /received_at_source IS NULL AND COALESCE\(EXCLUDED.received_qty, 0\) > 0/.test(ins.sql));

  console.log('jobs');
  const portal = {
    calls: 0,
    incomingShipments: async () => {
      portal.calls++;
      return SHIP;
    },
    partStatus: async (p) => {
      if (p === 'BOOM1') throw new Error('down');
      return { purchase_orders: [{ po_date: '2026-11-01T09:00:00', po_qty: 4 }] };
    },
  };
  check('switched off → no portal call', (await pu.syncIncoming({ portal, query: q })).skipped === 'switched off' && portal.calls === 0);
  process.env.INVENTORY_INTELLIGENCE_ENABLED = 'on';
  const r = await pu.syncIncoming({ portal, query: q });
  check('incoming sync writes and logs a run', r.ok && r.lines === 3 && sent.some((x) => /UPDATE inv_runs/.test(x.sql) && x.params[1] === 'ok'), r);
  const bad = await pu.syncIncoming({ portal: { incomingShipments: async () => { throw new Error('portal down'); } }, query: q });
  check('portal failure → run failed, error returned', bad.error === 'portal down' && sent.some((x) => /UPDATE inv_runs/.test(x.sql) && x.params[1] === 'failed'));
  const s = await pu.syncPartStatus({ portal, query: q, partNos: ['ab-1234', 'AB1234', 'BOOM1'] });
  check('shortlist: asked once per part, failures listed', s.rows.length === 1 && s.failed.join() === 'BOOM1', s);
  const many = Array.from({ length: pu.SHORTLIST_MAX + 1 }, (_, i) => 'P' + (1000 + i));
  check('more than the shortlist → refused', /too many parts/.test((await pu.syncPartStatus({ portal, partNos: many })).skipped || ''));
  delete process.env.INVENTORY_INTELLIGENCE_ENABLED;

  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
