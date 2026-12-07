#!/usr/bin/env node
'use strict';
// THE SALES HISTORY FOR core/repeatSuggest, from the ERP's "SalesReportWithItem" CSV (one row per bill line).
//   node scripts/import-sales-history.js "<SalesReportWithItem.csv>" [out.json]
// Writes, per customer name: every part bought, on how many bills, how many pieces, and the last date. Default out:
// $DATA_DIR/purchase-history.json. Reads only the file given; nothing is sent anywhere.
const fs = require('fs');
const path = require('path');

const src = process.argv[2];
if (!src) {
  console.log('usage: node scripts/import-sales-history.js <SalesReportWithItem.csv> [out.json]');
  process.exit(1);
}
const out = process.argv[3] || path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'purchase-history.json');

function parseLine(l) {
  const o = [];
  let c = '';
  let q = false;
  for (let i = 0; i < l.length; i++) {
    const ch = l[i];
    if (ch === '"') {
      if (q && l[i + 1] === '"') {
        c += '"';
        i++;
      } else q = !q;
      continue;
    }
    if (ch === ',' && !q) {
      o.push(c);
      c = '';
      continue;
    }
    c += ch;
  }
  o.push(c);
  return o;
}

const lines = fs.readFileSync(src, 'utf8').split(/\r?\n/);
const head = parseLine(lines[0]).map((h) => h.trim().toLowerCase());
const col = (name) => head.indexOf(name);
const C = { date: col('vdate'), bill: col('vno'), cust: col('customer name'), name: col('part name'), no: col('part no'), alias: col('item alias'), qty: col('qty'), brand: col('brand') };
for (const [k, v] of Object.entries(C)) if (v < 0 && k !== 'alias' && k !== 'brand') throw new Error('column missing: ' + k);

const customers = {};
let upTo = '';
let rows = 0;
for (const l of lines.slice(1)) {
  if (!l.trim()) continue;
  const r = parseLine(l);
  const who = String(r[C.cust] || '').trim();
  const no = String(r[C.no] || r[C.alias] || '').trim();
  const qty = Number(r[C.qty]) || 0;
  if (!who || !no || qty <= 0) continue;
  const [d, m, y] = String(r[C.date] || '').split('/');
  const date = y ? `20${y.slice(-2)}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` : '';
  const c = (customers[who] = customers[who] || { name: who, parts: {}, bills: new Set() });
  const p = (c.parts[no] = c.parts[no] || { name: String(r[C.name] || '').trim(), brand: C.brand >= 0 ? String(r[C.brand] || '').trim() : '', bills: new Set(), qty: 0, last: '' });
  p.bills.add(r[C.bill]);
  p.qty += qty;
  if (date > p.last) p.last = date;
  if (date > upTo) upTo = date;
  rows++;
}
for (const c of Object.values(customers)) {
  delete c.bills;
  for (const p of Object.values(c.parts)) p.bills = p.bills.size;
}
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ source: path.basename(src), upTo, at: new Date().toISOString(), customers }));
console.log(`${rows} bill lines, ${Object.keys(customers).length} customers, up to ${upTo} -> ${out}`);
