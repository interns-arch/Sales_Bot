'use strict';
const XLSX = require('xlsx');
const number = /^\+?[1-9]\d{7,14}$/;
const codePattern = /^[A-Z0-9][A-Z0-9._ /-]{0,99}$/;
const day = 24 * 60 * 60 * 1000;

function code(value) {
  const part = String(value ?? '').trim().toUpperCase();
  if (!codePattern.test(part)) throw new Error('Invalid part number');
  return part;
}
function qty(value, low=0) {
  if (!/^\d+$/.test(String(value)) || Number(value)<low || Number(value)>10000) throw new Error('Invalid quantity');
  return Number(value);
}
function phone(value) {
  const raw = String(value || '').trim();
  if (!number.test(raw)) throw new Error('Enter the full international WhatsApp number');
  return raw.replace(/^\+/, '');
}
function stockCsv(raw) {
  const workbook = XLSX.read(raw.replace(/^\uFEFF/, ''), { type:'string', raw:true, FS:',' });
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], {header:1,defval:''});
  if (!rows.length || rows[0].map((v)=>String(v).trim().toLowerCase()).join(',') !== 'part_no,available_qty')
    throw new Error('CSV must have exactly the columns part_no,available_qty');
  if (rows.length<2 || rows.length>30001) throw new Error('Upload between 1 and 30,000 stock rows');
  const stock = Object.create(null);
  for (const r of rows.slice(1)) {
    if (r.length!==2 || !String(r[1]).trim()) throw new Error('Each stock row needs a part number and quantity');
    const part = code(r[0]);
    if (Object.hasOwn(stock,part)) throw new Error('Duplicate stock part '+part);
    stock[part] = qty(String(r[1]).trim());
  }
  return stock;
}
function orderLines(raw) {
  const items = new Map();
  const rows = raw.trim().split(/\r?\n/).filter((v)=>v.trim());
  if (!rows.length || rows.length>100) throw new Error('Enter 1 to 100 lines as PART NO,QUANTITY');
  for (const row of rows) {
    const m = row.match(/^(.+?)(?:\s*,\s*|\s+)(\d+)\s*$/);
    if (!m) throw new Error('Enter one PART NO,QUANTITY per line');
    const part = code(m[1]);
    items.set(part,qty((items.get(part)||0)+qty(m[2],1),1));
  }
  return [...items].map(([part_no,requested_qty])=>({part_no,requested_qty}));
}
function split(lines, stock, used, overrides={}) {
  return lines.map((l)=>{
    const proposed=Math.min(l.requested_qty,Math.max(0,(stock[l.part_no]||0)-(used[l.part_no]||0)));
    const local=Object.hasOwn(overrides,l.part_no)?qty(overrides[l.part_no]):proposed;
    if (local>proposed) throw new Error('Dealer quantity exceeds available stock for '+l.part_no);
    return {...l,dealer_qty:local};
  });
}
function csv(order) {
  const safe=(v)=>{
    const s=String(v).replace(/[\r\n]/g,' ');
    return '"'+(/^[=+@\-\t]/.test(s)?("'"+s):s).replace(/"/g,'""')+'"';
  };
  return '\uFEFFpart_no,quantity,customer_name\r\n'+order.lines.map(
    (l)=>[safe(l.part_no),l.requested_qty,safe(order.customer_name)].join(',')
  ).join('\r\n')+'\r\n';
}
function fresh(timestamp,now=Date.now()) {
  const age=now-new Date(timestamp).getTime();
  return timestamp!=null && age>=0 && age<day;
}
module.exports={phone,stockCsv,orderLines,split,csv,fresh,day};
