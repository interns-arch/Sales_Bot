#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M22 — the stock plan PDF and the staff guide PDF.
// Made-up TEST parts. No database, portal or WhatsApp.
//
//   npm run test:inv-reports            (add a folder to also save the PDFs there)
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) delete process.env[k];
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const REP = require('../src/core/inventoryIntelligence/reports');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 400) : ''));
  }
};
// The text drawn in a pdfkit PDF: inflate each stream, collect the hex strings of TJ / Tj.
function textOf(buf) {
  const s = buf.toString('latin1');
  let out = '';
  const re = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m;
  while ((m = re.exec(s))) {
    let body;
    try {
      body = zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1');
    } catch (_) {
      continue;
    }
    for (const h of body.match(/<([0-9a-fA-F]+)>/g) || []) out += Buffer.from(h.slice(1, -1), 'hex').toString('latin1');
    out += '\n';
  }
  return out;
}
const pages = (buf) => (buf.toString('latin1').match(/\/Type \/Page\b/g) || []).length;

const row = (k, action, over = {}) => ({
  id: k.length,
  part_key: k,
  part_no: k,
  name: 'Test part ' + k.slice(-2),
  action,
  rec_qty: over.qty == null ? null : over.qty,
  urgent: Boolean(over.urgent),
  confidence: 'medium',
  numbers: { on_hand: 3, incoming: 0, position: 3, rop: 10.82, target: 18.82, stockout_day: '2026-12-12', order_by: '2026-11-28', health: over.health || 'reorder', weeks_of_cover: 0.75, ...(over.numbers || {}) },
  reasons: over.reasons || ['runs out 2026-12-12; a new order now lands after that', 'order 20 (raw 16 → pack of 5 (GLOBAL) → 20)'],
  warnings: over.warnings || ['no MOQ entered'],
  inputs: { supplier: over.supplier || null, supplier_on_time: over.onTime == null ? null : over.onTime },
});
const rows = [
  row('TEST1003', 'order', { qty: 15, urgent: true, health: 'out', supplier: 'TEST SUPPLIER A', onTime: 0.67 }),
  row('TEST1001', 'order', { qty: 20, supplier: 'TEST SUPPLIER A', onTime: 0.67 }),
  row('TEST1007', 'order', { qty: 10 }),
  row('TEST1008', 'order', { qty: 30, supplier: 'TEST SUPPLIER B' }),
  row('TEST1009', 'hold', { reasons: ['position 15 ≤ reorder point 19', 'marked do not reorder'] }),
  row('TEST1010', 'watch', { reasons: ['order by 2026-12-08, within the next review'] }),
  row('TEST1002', 'reduce', { health: 'excess', reasons: ['stop buying; 12.59 pcs above the excess line'] }),
  row('TEST1004', 'reduce', { health: 'dead', reasons: ['25 on hand, no demand for 11 weeks (last 2026-09-14)'] }),
  row('TEST1011', 'insufficient_data', { health: 'unknown', reasons: ['no reorder point (service level, lead time or forecast missing): cannot say when to order'], warnings: ['no service level entered: no safety stock'] }),
  row('TEST1006', 'none', { health: 'ok', reasons: ['none of the above'] }),
];
const run = { id: 9, started_at: '2026-12-07T06:00:00Z' };

(async () => {
  console.log('plan PDF');
  const buf = await REP.planPdf(rows, run, { now: Date.parse('2026-12-07T07:00:00Z') });
  const t = textOf(buf);
  check('a PDF', buf.slice(0, 5).toString() === '%PDF-' && buf.length > 2000, buf.length);
  check('summary line counts', /Urgent orders: 1 \(15 pcs\)/.test(t) && /Orders: 3 \(60 pcs\)/.test(t) && /Reduce: 2/.test(t), t.slice(0, 600));
  check('sections in order: urgent, by supplier, hold/watch, reduce, not enough data', ['Urgent - order now (1)', 'Orders by supplier (3)', 'Hold / watch (2)', 'Reduce - stop buying (2)', 'Not enough data (1)'].every((x, i, a) => t.indexOf(x) >= 0 && (i === 0 || t.indexOf(a[i - 1]) < t.indexOf(x))), t);
  check('suppliers grouped, unknown last, on-time shown', t.indexOf('TEST SUPPLIER A - 1 part(s), 20 pcs - 67 % on time') >= 0 && t.indexOf('TEST SUPPLIER B') < t.indexOf('Supplier not known'), t);
  check('"nothing to do" parts not listed', !/TEST1006/.test(t));
  check('arrows and ≤ drawn as plain text', /raw 16|<= reorder point 19/.test(t) && !/[→≤]/.test(t));
  check('staff-only line and page numbers', /Staff only: supplier names are internal/.test(t) && /Page 1 of \d/.test(t));
  {
    // The footer is written inside the bottom margin; it must not start a page of its own.
    const per = t.trim().split('\n');
    check('no page holds only the footer', per.length === pages(buf) && per.every((p) => /TEST1\d{3}/.test(p)), per.map((p) => p.slice(0, 60)));
  }
  check('no money anywhere', !/\bRs\.|₹/.test(t) && !/\b(price|cost|margin)s?\b/i.test(t));
  {
    const empty = await REP.planPdf([], null);
    check('no plan yet → a one-page PDF that says so, footer too', /No plan yet/.test(textOf(empty)) && /Staff only/.test(textOf(empty).split('No plan yet')[1] || '') && pages(empty) === 1);
  }

  console.log('guide PDF');
  const g = await REP.guidePdf();
  const gt = textOf(g);
  check('one page', pages(g) === 1, pages(g));
  check('every advice explained', ['Order (Urgent)', 'Hold:', 'Watch:', 'Reduce:', 'Not enough data:', 'Nothing to do:'].every((x) => gt.includes(x)), gt.slice(0, 300));
  check('says advice only', /ADVICE ONLY/.test(gt));

  console.log('plain text');
  check('plain()', REP.plain('a → b ≤ c × d − e “q”') === 'a -> b <= c x d - e q');

  const dir = process.argv[2];
  if (dir) {
    fs.writeFileSync(path.join(dir, 'stock-plan-sample.pdf'), buf);
    fs.writeFileSync(path.join(dir, 'stock-plan-guide.pdf'), g);
    console.log('  saved to ' + dir);
  }
  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
