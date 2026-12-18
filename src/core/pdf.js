'use strict';
// PDFs the bot sends: a customer's ledger (to a sales agent) and the 6 pm
// report (to the Sales Heads). pdfkit, in-process — no browser in the image.
// The built-in fonts have no ₹, so money is written "Rs.".
const PDFDocument = require('pdfkit');

const COMPANY = 'M/S CARTREND AUTO PARTS PRIVATE LIMITED';

function rs(v) {
  const n = Number(v || 0);
  return (n < 0 ? '-' : '') + 'Rs.' + Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function dmy(d) {
  if (!d) return '';
  const [y, m, day] = String(d).slice(0, 10).split('-');
  return `${day}/${m}/${y}`;
}

function toBuffer(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

// A table that wraps its cells and breaks onto new pages, repeating the
// header. cols: [{ label, width, align }]; rows: arrays of strings.
// THE PART'S FULL NAME, AS THE DEALER PORTAL HAS IT (founder, 30 Oct: "when bot
// send draft of sales order or advance order it has incomplete part name"): every
// part of "Engine Mounting | Front Left Side | Swift 3rd Gen … | Petrol / Diesel |
// #11620M55R01" but the blank ones and the "#part no." the next column shows.
function fullName(name, partNo) {
  const pn = String(partNo || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return String(name || '')
    .split('|')
    .map((x) => x.trim())
    .filter((x) => x && !x.startsWith('#') && x.toUpperCase().replace(/[^A-Z0-9]/g, '') !== pn)
    .join(' | ');
}

function table(doc, cols, rows, { fontSize = 8, header = true } = {}) {
  const x0 = doc.page.margins.left;
  const bottom = () => doc.page.height - doc.page.margins.bottom - 20;
  const drawHeader = () => {
    doc.font('Helvetica-Bold').fontSize(fontSize);
    let x = x0;
    const y = doc.y;
    const h = Math.max(...cols.map((c) => doc.heightOfString(c.label, { width: c.width - 6 }))) + 6;
    doc.rect(x0, y, cols.reduce((s, c) => s + c.width, 0), h).fill('#e8eef7').fillColor('#000');
    for (const c of cols) {
      doc.text(c.label, x + 3, y + 3, { width: c.width - 6, align: c.align || 'left' });
      x += c.width;
    }
    doc.y = y + h;
    doc.font('Helvetica').fontSize(fontSize);
  };
  if (header) drawHeader();
  rows.forEach((r, i) => {
    const h = Math.max(...cols.map((c, j) => doc.heightOfString(String(r[j] == null ? '' : r[j]), { width: c.width - 6 }))) + 5;
    if (doc.y + h > bottom()) {
      doc.addPage();
      if (header) drawHeader();
    }
    const y = doc.y;
    if (r.bold) doc.font('Helvetica-Bold');
    if (i % 2 === 1) doc.rect(x0, y, cols.reduce((s, c) => s + c.width, 0), h).fill('#f7f7f7').fillColor('#000');
    let x = x0;
    cols.forEach((c, j) => {
      if (r.colors && r.colors[j]) doc.fillColor(r.colors[j]).font('Helvetica-Bold');
      doc.text(String(r[j] == null ? '' : r[j]), x + 3, y + 2.5, { width: c.width - 6, align: c.align || 'left' });
      if (r.colors && r.colors[j]) doc.fillColor('#000').font(r.bold ? 'Helvetica-Bold' : 'Helvetica');
      x += c.width;
    });
    if (r.bold) doc.font('Helvetica');
    doc.y = y + h;
  });
  doc.x = x0;
}

function heading(doc, title, sub) {
  doc.font('Helvetica-Bold').fontSize(13).text(COMPANY, { align: 'center' });
  doc.font('Helvetica-Bold').fontSize(11).text(title, { align: 'center' });
  if (sub) doc.font('Helvetica').fontSize(9).fillColor('#444').text(sub, { align: 'center' }).fillColor('#000');
  doc.moveDown(0.6);
}

// A customer's ledger. s = odoo.statement(); c = { name, phone, gst, address,
// portalId }. No credit terms: a ledger is forwarded to customers (founder, 4 Nov).
async function ledgerPdf(s, c = {}) {
  const doc = new PDFDocument({ size: 'A4', margin: 36, info: { Title: `Ledger — ${c.name || s.name}` } });
  heading(doc, 'CUSTOMER LEDGER', `${dmy(s.from)} to ${dmy(s.to)}`);
  doc.font('Helvetica-Bold').fontSize(10).text(c.name || s.name);
  doc.font('Helvetica').fontSize(9);
  const who = [
    c.phone ? 'Phone: ' + c.phone : null,
    c.gst ? 'GSTIN: ' + c.gst : null,
    c.portalId ? 'Account id: ' + c.portalId : null,
  ].filter(Boolean);
  if (who.length) doc.text(who.join('   ·   '));
  if (c.address) doc.text(c.address);
  doc.moveDown(0.5);

  const cols = [
    { label: 'Date', width: 58 },
    { label: 'Voucher', width: 100 },
    { label: 'Particulars', width: 150 },
    { label: 'Debit', width: 70, align: 'right' },
    { label: 'Credit', width: 70, align: 'right' },
    { label: 'Balance', width: 75, align: 'right' },
  ];
  const drcr = (v) => (Math.abs(v) < 0.005 ? rs(0) : rs(Math.abs(v)) + (v > 0 ? ' Dr' : ' Cr'));
  const rows = [Object.assign([dmy(s.from), '', 'Opening balance', '', '', drcr(s.opening)], { bold: true })];
  for (const l of s.lines) rows.push([dmy(l.date), l.voucher || '', l.particulars, l.debit ? rs(l.debit) : '', l.credit ? rs(l.credit) : '', drcr(l.balance)]);
  rows.push(Object.assign(['', '', 'Total', rs(s.debit), rs(s.credit), ''], { bold: true }));
  rows.push(Object.assign([dmy(s.to), '', 'Closing balance', '', '', drcr(s.closing)], { bold: true }));
  table(doc, cols, rows);
  doc.moveDown(1);
  doc.font('Helvetica-Bold').fontSize(10).text(
    s.closing >= 1 ? `Amount due: ${rs(s.closing)}` : s.closing <= -1 ? `Advance / credit with us: ${rs(-s.closing)}` : 'Balance settled — nothing due.',
  );
  doc.font('Helvetica').fontSize(7).fillColor('#666').text(`From Odoo, as on ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}. Dr = customer owes us; Cr = in the customer's favour.`);
  return toBuffer(doc);
}

// THE BOT'S OWN DRAFT SO, made from the cart BEFORE anything is punched
// (founder, 17 Oct: draft first, the order is punched only on "haan").
// d = { customer: { name, phone, gst, address }, by, round, lines: [{ partNo,
// name, brand, qty, mrp, discountPercent, rate, taxPercent }], notInStock: [{ partNo, qty }] }
// `rate` is per piece incl. GST, as the cart shows it.
async function draftSoPdf(d = {}) {
  const c = d.customer || {};
  const doc = new PDFDocument({ size: 'A4', margin: 36, info: { Title: `Draft SO — ${c.name || ''}` } });
  heading(doc, 'DRAFT SALES ORDER', `Not placed yet — for checking only · ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`);
  doc.font('Helvetica-Bold').fontSize(10).text(c.name || 'Customer');
  doc.font('Helvetica').fontSize(9);
  const who = [c.phone ? 'Phone: ' + c.phone : null, c.gst ? 'GSTIN: ' + c.gst : null, d.by ? 'Order by: ' + d.by : null].filter(Boolean);
  if (who.length) doc.text(who.join('   ·   '));
  if (c.address) doc.text(c.address);
  doc.moveDown(0.5);
  const cols = [
    { label: '#', width: 22 },
    { label: 'Part no.', width: 84 },
    { label: 'Description', width: 108 },
    { label: 'Brand', width: 70 },
    { label: 'Qty', width: 26, align: 'right' },
    { label: 'MRP', width: 56, align: 'right' },
    { label: 'Disc %', width: 34, align: 'right' },
    { label: 'Rate (incl. GST)', width: 56, align: 'right' },
    { label: 'Amount', width: 66, align: 'right' },
  ];
  let total = 0;
  let qty = 0;
  const rows = (d.lines || []).map((l, i) => {
    const amt = (Number(l.rate) || 0) * (Number(l.qty) || 0);
    total += amt;
    qty += Number(l.qty) || 0;
    return [i + 1, l.partNo || '', fullName(l.name, l.partNo), l.brand || '', l.qty, l.mrp ? rs(l.mrp) : '', l.discountPercent ? Number(l.discountPercent) + '%' : '', l.rate ? rs(l.rate) : '', rs(amt)];
  });
  rows.push(Object.assign(['', '', 'Total', '', qty, '', '', '', rs(total)], { bold: true }));
  table(doc, cols, rows);
  if ((d.notInStock || []).length) {
    doc.moveDown(0.6);
    doc.font('Helvetica-Bold').fontSize(9).text('Not in stock — not in this order:');
    doc.font('Helvetica').fontSize(9).text(d.notInStock.map((l) => `${l.partNo} × ${l.qty}`).join(',  '));
  }
  doc.moveDown(1);
  doc.font('Helvetica').fontSize(7).fillColor('#666').text('This is a draft made from the cart. Nothing is booked yet: the order is placed on the Dealer Portal only after it is confirmed on WhatsApp. Rates include GST; the final bill may round them.');
  return toBuffer(doc);
}

// THE ADVANCE ORDER, AS PUNCHED (founder, 29 Oct: "when advance order punch i
// need a pdf of item advance order punched"). d = { orderNo, ref, customer,
// by, etaDate, lines: [{ partNo, item, qty, price, mrp, etaDate }] } —
// price per piece incl. GST as the cart had it. d.draft: the same, before it
// is booked — sent with the "advance order?" question (founder, 29 Oct).
async function advanceOrderPdf(d = {}) {
  const doc = new PDFDocument({ size: 'A4', margin: 36, info: { Title: `${d.draft ? 'Draft ' : ''}Advance Order ${d.orderNo || ''} — ${d.customer || ''}` } });
  const now = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
  heading(doc, d.draft ? 'DRAFT ADVANCE ORDER' : 'ADVANCE ORDER', d.draft ? `Not booked yet — for checking only · ${now}` : `Punched on the Dealer Portal · ${now}`);
  doc.font('Helvetica-Bold').fontSize(10).text(d.customer || 'Customer');
  doc.font('Helvetica').fontSize(9);
  const who = [d.orderNo ? 'Portal order no.: ' + d.orderNo : null, d.ref ? 'Our ref: ' + d.ref : null, d.by ? 'Order by: ' + d.by : null].filter(Boolean);
  if (who.length) doc.text(who.join('   ·   '));
  if (d.etaDate) doc.text('Expected by: ' + dmy(d.etaDate));
  doc.moveDown(0.5);
  const cols = [
    { label: '#', width: 22 },
    { label: 'Part no.', width: 100 },
    { label: 'Description', width: 165 },
    { label: 'Qty', width: 35, align: 'right' },
    { label: 'Rate (incl. GST)', width: 70, align: 'right' },
    { label: 'Amount', width: 65, align: 'right' },
    { label: 'ETA', width: 66 },
  ];
  let total = 0;
  let qty = 0;
  const rows = (d.lines || []).map((l, i) => {
    const rate = Number(l.price) || null;
    const amt = (rate || 0) * (Number(l.qty) || 0);
    total += amt;
    qty += Number(l.qty) || 0;
    const name = fullName(l.partName || l.name || (l.item && l.item !== l.partNo ? l.item : ''), l.partNo);
    return [i + 1, l.partNo || '', name, l.qty, rate ? rs(rate) : '', rate ? rs(amt) : '', l.etaDate ? dmy(l.etaDate) : ''];
  });
  rows.push(Object.assign(['', '', 'Total', qty, '', total ? rs(total) : '', ''], { bold: true }));
  table(doc, cols, rows);
  doc.moveDown(1);
  doc.font('Helvetica').fontSize(7).fillColor('#666').text(d.draft ? 'A draft made from the parts not in stock. Nothing is booked yet: the advance order is punched on the Dealer Portal only after it is confirmed on WhatsApp. The ETA is expected, not promised. Rates include GST; the final bill may round them.' : 'These parts are not in stock: they are booked in advance and sent when they arrive. The ETA is expected, not promised. Rates include GST; the final bill may round them.');
  return toBuffer(doc);
}

// The morning outstanding, every customer under their agent.
// r = outstandingReport.build().
async function outstandingPdf(r) {
  const doc = new PDFDocument({ size: 'A4', margin: 36, info: { Title: `Outstanding — ${r.ymd}` } });
  heading(doc, 'CUSTOMER OUTSTANDING — AGENT-WISE', `${dmy(r.ymd)} · Total ${rs(r.total)} · ${r.customers} customer(s)`);
  // The summary first: one line per agent.
  table(
    doc,
    [
      { label: 'Agent', width: 260 },
      { label: 'Customers', width: 80, align: 'right' },
      { label: 'Outstanding', width: 180, align: 'right' },
    ],
    [...r.agents.map((a) => [a.agent, String(a.customers.length), rs(a.total)]), Object.assign(['Total', String(r.customers), rs(r.total)], { bold: true })],
    { fontSize: 9 },
  );
  // Then each agent's customers.
  for (const a of r.agents) {
    doc.moveDown(0.8);
    if (doc.y > doc.page.height - 120) doc.addPage();
    doc.font('Helvetica-Bold').fontSize(10).text(`${a.agent}${a.agentPhone ? ' (+' + a.agentPhone + ')' : ''} — ${a.customers.length} customer(s), ${rs(a.total)}`);
    doc.moveDown(0.2);
    table(
      doc,
      [
        { label: 'Customer', width: 290 },
        { label: 'Phone', width: 100 },
        { label: 'Outstanding', width: 130, align: 'right' },
      ],
      a.customers.map((c) => [c.name, c.phone || '', rs(c.amount)]),
      { fontSize: 8 },
    );
  }
  doc.moveDown(0.6);
  doc.font('Helvetica').fontSize(7).fillColor('#666').text(`Outstanding from Odoo (receivable), agent from the dealer portal's customer groups, as on ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}.`);
  return toBuffer(doc);
}

// The 6 pm report. r = dailyApprovalReport.build().
async function reportPdf(r) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30, info: { Title: `Daily report — ${r.ymd}` } });
  heading(doc, 'DAILY REPORT', dmy(r.ymd));
  doc.font('Helvetica').fontSize(9).text(String(r.summary || '').replace(/\*/g, '').replace(/^📊\s*/, '').split('\n').slice(1).join('   ·   '));
  doc.moveDown(0.6);
  const time = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }) : '');

  doc.font('Helvetica-Bold').fontSize(10).text(`1. Customers created today (${r.created.length})`);
  doc.moveDown(0.2);
  table(
    doc,
    [
      { label: 'Time', width: 34 },
      { label: 'Customer', width: 95 },
      { label: 'WhatsApp', width: 62 },
      { label: 'GSTIN', width: 78 },
      { label: 'Business / contact', width: 85 },
      { label: 'Email', width: 88 },
      { label: 'Address', width: 105 },
      { label: 'DOB / bank', width: 75 },
      { label: 'Branch / login / Odoo', width: 65 },
      { label: 'Opened / approved by', width: 95 },
    ],
    r.created.length
      ? r.created.map((e) => [
          time(e.at),
          e.customer,
          e.phone,
          e.gst,
          [e.businessType, e.contactPerson].filter(Boolean).join(' · '),
          e.email,
          e.address,
          [e.dob, e.bank].filter(Boolean).join(' · '),
          [r.branchOf ? r.branchOf(e) : e.homeBranch, e.username, e.odooPartner ? 'Odoo ' + e.odooPartner : null].filter(Boolean).join(' · '),
          [e.openedBy || r.askedBy?.[e.id], e.by].filter(Boolean).join(' / '),
        ])
      : [['', 'None today']],
    { fontSize: 7 },
  );
  doc.moveDown(0.8);

  const total = r.sales.reduce((s, o) => s + o.amount, 0);
  doc.font('Helvetica-Bold').fontSize(10).text(`2. Sales today (${r.sales.length} order(s), ${rs(total)})`);
  doc.moveDown(0.2);
  table(
    doc,
    [
      { label: 'Time', width: 34 },
      { label: 'Order', width: 60 },
      { label: 'Portal order', width: 60 },
      { label: 'Customer', width: 120 },
      { label: 'WhatsApp', width: 70 },
      { label: 'Parts (part x qty @ rate)', width: 260 },
      { label: 'Qty', width: 30, align: 'right' },
      { label: 'Amount', width: 70, align: 'right' },
      { label: 'Approved by', width: 58 },
    ],
    r.sales.length
      ? r.sales.map((o) => [
          time(o.at),
          o.id,
          o.portalOrders,
          o.customer,
          o.phone,
          o.lines.map((l) => `${l.partNo} x${l.qty} @ ${l.rate}${l.discount ? ` (${l.discount}% off)` : ''}`).join('; '),
          o.qty,
          rs(o.amount),
          o.approvedBy,
        ])
      : [['', 'None today']],
    { fontSize: 7 },
  );
  doc.moveDown(0.8);

  doc.font('Helvetica-Bold').fontSize(10).text(`3. Approvals today (${r.events.length} event(s)${r.pending.length ? ', ' + r.pending.length + ' still waiting' : ''})`);
  doc.moveDown(0.2);
  table(
    doc,
    [
      { label: 'Time', width: 34 },
      { label: 'Type', width: 55 },
      { label: 'Request', width: 80 },
      { label: 'Event', width: 60 },
      { label: 'Customer', width: 130 },
      { label: 'Details', width: 283 },
      { label: 'By', width: 120 },
    ],
    r.events.length
      ? r.events.map((e) => [
          time(e.at),
          e.kind,
          e.id,
          r.pending.some((p) => p.kind === e.kind && p.id === e.id && p.at === e.at) ? 'waiting' : e.event,
          e.customer,
          e.kind === 'account' ? [e.gst, e.businessType].filter(Boolean).join(' · ') : e.detail || (e.amount ? rs(e.amount) : ''),
          e.by,
        ])
      : [['', '', 'None today']],
    { fontSize: 7 },
  );
  return toBuffer(doc);
}

// A STOCK ENQUIRY OF 10+ PARTS AS ONE PDF (founder, 4 Dec: "build pdf for 10+ parts"): three tables, the serial
// numbers as asked. d = { customer: { name }, title, available: [{ n, partNo, name, brand, asked, available, mrp,
// pct, rate }], notAvailable: [{ n, partNo, name, short }], notFound: [{ n, text, qty }] }.
async function enquiryPdf(d = {}) {
  const c = d.customer || {};
  const doc = new PDFDocument({ size: 'A4', margin: 36, info: { Title: `${d.title || 'Stock enquiry'} — ${c.name || ''}` } });
  heading(doc, (d.title || 'Stock enquiry').toUpperCase(), `${c.name ? c.name + ' · ' : ''}${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`);
  // AVAILABLE AND NOT AVAILABLE APART (founder, 18 Dec: "available and not available part in other section … not into one,
  // 1st part is available, 2nd unavailable and again 3rd available"; over the one mixed table of 7 Dec). The same columns;
  // each part keeps the serial number it was asked with, so "3 number hata do" still means the same part. A part with
  // only some in stock is under Available, marked Partly in stock with its count.
  const GREEN = '#1a7f37';
  const AMBER = '#b26a00';
  const RED = '#c62828';
  const GREY = '#666666';
  const rows = [];
  const seen = new Set();
  for (const l of d.available || []) {
    const asked = Number(l.asked) || 0;
    const have = Number(l.available) || 0;
    const full = !asked || have >= asked;
    rows.push({ n: l.n, cells: [l.n, l.partNo, fullName(l.name, l.partNo), l.asked === '' ? '' : l.asked, have, full ? 'In stock' : 'Partly in stock'], color: full ? GREEN : AMBER });
    if (l.n !== '' && l.n != null) seen.add(String(l.n));
  }
  for (const l of d.notAvailable || []) {
    if (l.n !== '' && l.n != null && seen.has(String(l.n))) continue; // partly in stock: already listed
    rows.push({ n: l.n, cells: [l.n, l.partNo || '', fullName(l.name, l.partNo), l.short == null ? '' : l.short, 0, 'Out of stock'], color: RED });
  }
  for (const l of d.notFound || []) rows.push({ n: l.n, cells: [l.n, l.text, 'Part number not found - please check and send again', l.qty || '', '', 'Not found'], color: GREY });
  (d.confirming || []).forEach((l) => rows.push({ n: '', cells: ['', l.text, 'Being checked - updated list follows', l.qty || '', '', 'Being checked'], color: GREY }));
  const num = (v) => (v === '' || v == null || isNaN(Number(v)) ? Infinity : Number(v));
  rows.sort((a, b) => num(a.n) - num(b.n));
  const inStock = rows.filter((r) => r.color === GREEN).length;
  const partly = rows.filter((r) => r.color === AMBER).length;
  const out = rows.filter((r) => r.color === RED).length;
  const other = rows.length - inStock - partly - out;
  doc.font('Helvetica-Bold').fontSize(10).text(
    [`${rows.length} parts`, `In stock: ${inStock}`, partly ? `Partly in stock: ${partly}` : null, `Out of stock: ${out}`, other ? `Not found / being checked: ${other}` : null].filter(Boolean).join('   |   '),
  );
  doc.moveDown(0.4);
  const section = (title, color, list) => {
    if (!list.length) return;
    if (doc.y > doc.page.height - doc.page.margins.bottom - 90) doc.addPage(); // a heading never alone at the foot of a page
    doc.moveDown(0.6);
    doc.font('Helvetica-Bold').fontSize(11).fillColor(color).text(`${title} (${list.length})`, doc.page.margins.left).fillColor('#000');
    doc.moveDown(0.3);
    table(
      doc,
      [
        { label: '#', width: 24 },
        { label: 'Part No.', width: 92 },
        { label: 'Part Name', width: 210 },
        { label: 'Qty', width: 40, align: 'right' },
        { label: 'Available', width: 56, align: 'right' },
        { label: 'Stock', width: 101 },
      ],
      list.map((r) => Object.assign(r.cells.map((c) => (c == null ? '' : c)), { colors: [null, null, null, null, null, r.color] })),
      { fontSize: 9 },
    );
  };
  section('AVAILABLE', GREEN, rows.filter((r) => r.color === GREEN || r.color === AMBER));
  section('NOT AVAILABLE', RED, rows.filter((r) => r.color === RED));
  section('NOT FOUND / BEING CHECKED', GREY, rows.filter((r) => r.color === GREY));
  doc.moveDown(1);
  doc.font('Helvetica').fontSize(7).fillColor('#666').text('Stock as checked at the time above. Nothing is booked: the order is placed only after it is confirmed on WhatsApp.');
  return toBuffer(doc);
}

module.exports = { enquiryPdf, fullName, ledgerPdf, reportPdf, outstandingPdf, draftSoPdf, advanceOrderPdf, rs, table, heading, toBuffer };
