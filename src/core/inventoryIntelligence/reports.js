'use strict';
// M22 — the stock plan as a PDF, and a one-page guide for staff.
//
// planPdf(rows, run)  the latest run's rows (as /api/inventory/recommendations
//                     gives them): urgent orders, orders by supplier, hold /
//                     watch, reduce, not enough data — the same numbers as the
//                     Replenishment page. Staff only (supplier names), never to
//                     customers, not sent anywhere by itself. No prices.
// guidePdf()          what each advice and number means, and how to decide.
//
// pdfkit, built-in fonts (no ₹; there is no money here anyway).

const PDFDocument = require('pdfkit');
const { table, toBuffer } = require('../pdf');

const COMPANY = 'M/S CARTREND AUTO PARTS PRIVATE LIMITED';
const FOOT = 'Advice only - nothing here is an order. Staff only: supplier names are internal; never share with customers.';

const dmy = (iso) => {
  const [y, m, d] = String(iso || '').slice(0, 10).split('-');
  return y && m && d ? `${d}/${m}/${y}` : '-';
};
const num = (v) => (v == null || v === '' ? '-' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }));
const istStamp = (t) => {
  try {
    return new Date(t).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  } catch (_) {
    return '';
  }
};
// pdfkit's built-in fonts are WinAnsi: keep text to what they can draw.
const plain = (s) =>
  String(s == null ? '' : s)
    .replace(/[→]/g, '->')
    .replace(/[≤]/g, '<=')
    .replace(/[≥]/g, '>=')
    .replace(/[−–—]/g, '-')
    .replace(/[×]/g, 'x')
    .replace(/[^\n\x20-\x7E -ÿ]/g, '');
const HEALTH = { out: 'Out of stock', short: 'Runs out before an order lands', reorder: 'At reorder point', dead: 'Dead stock', excess: 'Excess', ok: 'OK', unknown: 'Unknown' };

function section(doc, title, note) {
  if (doc.y > doc.page.height - doc.page.margins.bottom - 90) doc.addPage();
  doc.moveDown(0.6);
  doc.font('Helvetica-Bold').fontSize(11).fillColor('#8f1d28').text(plain(title)).fillColor('#000');
  if (note) doc.font('Helvetica').fontSize(8).fillColor('#555').text(plain(note)).fillColor('#000');
  doc.moveDown(0.3);
}
const partCell = (r) => plain(`${r.part_no || r.part_key}${r.name ? '\n' + r.name : ''}`);
const why = (r) => plain((r.reasons || []).filter((x) => !/^order \d/.test(x)).join('; ') || HEALTH[r.numbers && r.numbers.health] || '');

const ORDER_COLS = [
  { label: 'Part', width: 190 },
  { label: 'Qty', width: 42, align: 'right' },
  { label: 'On hand', width: 48, align: 'right' },
  { label: 'Incoming', width: 50, align: 'right' },
  { label: 'Reorder at', width: 52, align: 'right' },
  { label: 'Runs out', width: 58 },
  { label: 'Order by', width: 58 },
  { label: 'Conf.', width: 44 },
  { label: 'Why', width: 240 },
];
const orderRow = (r) => [partCell(r), num(r.rec_qty), num(r.numbers.on_hand), r.numbers.incoming ? num(r.numbers.incoming) : '-', num(r.numbers.rop), dmy(r.numbers.stockout_day), dmy(r.numbers.order_by), r.confidence || '-', why(r)];

const pct = (v) => (v == null ? '-' : `${Math.round(v * 100)} %`);
const ADVICE = { order: 'Order', hold: 'Hold', watch: 'Watch', reduce: 'Reduce', insufficient_data: 'Not enough data', none: 'Nothing to do' };
const VERDICT = { warned: 'Warned', missed: 'Missed', no_advice: 'No advice' };
const DEC = { accepted: 'Accepted', modified: 'Quantity changed', rejected: 'Rejected' };

// M24: how the plan did, from evaluate.report(). Measured counts only.
function evalSection(doc, ev) {
  const f = ev.forecast || {};
  const so = ev.stockouts || { total: 0, list: [] };
  section(doc, `How the plan did (weeks ${dmy(ev.fromWeek)} - ${dmy(ev.toWeek)})`, 'Forecast error: WAPE = total miss / total sold; bias above 0 = forecast too high. Settled weeks are stored and no longer change; newer weeks may still change.');
  const accRow = (label, a) => [label, a && a.weeks ? num(a.parts) : '-', a && a.weeks ? num(a.weeks) : '-', a && a.weeks ? num(a.forecast) : '-', a && a.weeks ? num(a.actual) : '-', a && a.weeks ? num(a.mae) : '-', pct(a && a.wape), pct(a && a.bias)];
  table(
    doc,
    [
      { label: 'Forecast vs sold', width: 200 },
      { label: 'Parts', width: 60, align: 'right' },
      { label: 'Part-weeks', width: 70, align: 'right' },
      { label: 'Forecast', width: 80, align: 'right' },
      { label: 'Sold', width: 80, align: 'right' },
      { label: 'Avg miss / wk', width: 90, align: 'right' },
      { label: 'WAPE', width: 70, align: 'right' },
      { label: 'Bias', width: 70, align: 'right' },
    ],
    [accRow('Settled weeks', f.settled), accRow('Newer weeks (may change)', f.provisional)],
  );
  doc.moveDown(0.4);
  const decs = Object.entries(ev.decisions || {});
  doc
    .font('Helvetica')
    .fontSize(9)
    .text(
      plain(
        `Stockouts: ${so.total}  (warned ${so.warned || 0}, missed ${so.missed || 0}, no advice ${so.no_advice || 0}).   Decisions: ` +
          (decs.length ? decs.map(([k, v]) => `${DEC[k] || k} ${v.n} (ran out later: ${v.ran_out_after})`).join(', ') : 'none yet') +
          '.',
      ),
    );
  const list = (so.list || []).filter((x) => x.verdict !== 'warned').slice(0, 10);
  if (list.length) {
    doc.moveDown(0.3);
    table(
      doc,
      [
        { label: 'Stockout not warned of', width: 230 },
        { label: 'Ran out', width: 90 },
        { label: 'Advice before', width: 140 },
        { label: 'Advice day', width: 90 },
        { label: 'Result', width: 230 },
      ],
      list.map((x) => [plain(x.part_key), dmy(x.day), plain(x.advice ? ADVICE[x.advice] || x.advice : 'none'), dmy(x.advice_day), VERDICT[x.verdict] || x.verdict]),
    );
  }
}

// Page numbers and the staff-only line on every page.
function footers(doc) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    // Written inside the bottom margin: lift the margin for this line, or pdfkit starts a new page.
    const bottom = doc.page.margins.bottom;
    const y = doc.page.height - bottom + 10;
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(7).fillColor('#777');
    doc.text(`${FOOT}   Page ${i + 1} of ${range.count}`, doc.page.margins.left, y, { width: doc.page.width - doc.page.margins.left - doc.page.margins.right, align: 'center', lineBreak: false });
    doc.fillColor('#000');
    doc.page.margins.bottom = bottom;
  }
}

async function planPdf(rows, run, { now = Date.now(), evaluation = null } = {}) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30, bufferPages: true, info: { Title: 'Stock plan', Author: 'Cartrends AutoFlow' } });
  const all = rows || [];
  const by = (a) => all.filter((r) => r.action === a);
  const urgent = all.filter((r) => r.action === 'order' && r.urgent);
  const orders = all.filter((r) => r.action === 'order' && !r.urgent);

  doc.font('Helvetica-Bold').fontSize(13).text(COMPANY, { align: 'center' });
  doc.font('Helvetica-Bold').fontSize(11).text('Stock plan (advice)', { align: 'center' });
  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor('#444')
    .text(plain(`Plan of ${run && run.started_at ? istStamp(run.started_at) : '-'} - printed ${istStamp(now)} - ${all.length} parts`), { align: 'center' })
    .fillColor('#000');
  doc.moveDown(0.5);
  const count = (a) => by(a).length;
  const pcs = (list) => list.reduce((s, r) => s + (Number(r.rec_qty) || 0), 0);
  doc
    .font('Helvetica')
    .fontSize(9)
    .text(
      plain(
        `Urgent orders: ${urgent.length} (${num(pcs(urgent))} pcs)   Orders: ${orders.length} (${num(pcs(orders))} pcs)   Hold: ${count('hold')}   Watch: ${count('watch')}   Reduce: ${count('reduce')}   Not enough data: ${count('insufficient_data')}   Nothing to do: ${count('none')}`,
      ),
      { align: 'center' },
    );
  doc.font('Helvetica-Oblique').fontSize(8).fillColor('#8f1d28').text(FOOT, { align: 'center' }).fillColor('#000');

  if (!all.length) {
    doc.moveDown(2).font('Helvetica').fontSize(11).text(run ? 'The latest plan has no parts in it.' : 'No plan yet: the daily run has not made one.', { align: 'center' });
    if (evaluation) evalSection(doc, evaluation);
    footers(doc);
    return toBuffer(doc);
  }

  if (urgent.length) {
    section(doc, `Urgent - order now (${urgent.length})`, 'Out of stock, or will run out before a new order can arrive. Overdue shipments are named in "Why".');
    table(doc, ORDER_COLS, urgent.map(orderRow));
  }
  if (orders.length) {
    section(doc, `Orders by supplier (${orders.length})`, 'Supplier = the one on the part\'s latest incoming shipment. Quantities already rounded to MOQ / pack where entered.');
    const groups = new Map();
    for (const r of orders) {
      const s = (r.inputs && r.inputs.supplier) || 'Supplier not known';
      if (!groups.has(s)) groups.set(s, []);
      groups.get(s).push(r);
    }
    const names = [...groups.keys()].sort((a, b) => (a === 'Supplier not known') - (b === 'Supplier not known') || a.localeCompare(b));
    for (const s of names) {
      const list = groups.get(s);
      const sup = list[0].inputs && list[0].inputs.supplier_on_time != null ? ` - ${Math.round(list[0].inputs.supplier_on_time * 100)} % on time` : '';
      if (doc.y > doc.page.height - doc.page.margins.bottom - 70) doc.addPage();
      doc.moveDown(0.3).font('Helvetica-Bold').fontSize(9).text(plain(`${s} - ${list.length} part(s), ${num(pcs(list))} pcs${sup}`));
      table(doc, ORDER_COLS, list.map(orderRow));
    }
  }
  const hw = [...by('hold'), ...by('watch')];
  if (hw.length) {
    section(doc, `Hold / watch (${hw.length})`, 'Hold: reorder point reached but nothing to order. Watch: fine now, but order by the date shown, before the next review.');
    table(
      doc,
      [
        { label: 'Part', width: 210 },
        { label: 'Advice', width: 50 },
        { label: 'On hand', width: 50, align: 'right' },
        { label: 'Position', width: 50, align: 'right' },
        { label: 'Reorder at', width: 55, align: 'right' },
        { label: 'Order by', width: 60 },
        { label: 'Why', width: 307 },
      ],
      hw.map((r) => [partCell(r), r.action === 'hold' ? 'Hold' : 'Watch', num(r.numbers.on_hand), num(r.numbers.position), num(r.numbers.rop), dmy(r.numbers.order_by), why(r)]),
    );
  }
  const red = by('reduce');
  if (red.length) {
    section(doc, `Reduce - stop buying (${red.length})`, 'Dead: no sale for the set number of weeks. Excess: well above target. Review clearing this stock.');
    table(
      doc,
      [
        { label: 'Part', width: 210 },
        { label: 'Health', width: 70 },
        { label: 'On hand', width: 50, align: 'right' },
        { label: 'Target', width: 50, align: 'right' },
        { label: 'Weeks of cover', width: 60, align: 'right' },
        { label: 'Why', width: 342 },
      ],
      red.map((r) => [partCell(r), HEALTH[r.numbers.health] || '-', num(r.numbers.on_hand), num(r.numbers.target), num(r.numbers.weeks_of_cover), why(r)]),
    );
  }
  const ins = by('insufficient_data');
  if (ins.length) {
    section(doc, `Not enough data (${ins.length})`, 'No advice could be worked out. "What is missing" names it (stock reading, forecast, service level, lead time).');
    table(
      doc,
      [
        { label: 'Part', width: 230 },
        { label: 'On hand', width: 50, align: 'right' },
        { label: 'What is missing', width: 502 },
      ],
      ins.map((r) => [partCell(r), num(r.numbers.on_hand), plain((r.reasons || []).concat((r.warnings || []).slice(0, 2)).join('; '))]),
    );
  }

  if (evaluation) evalSection(doc, evaluation);

  footers(doc);
  return toBuffer(doc);
}

const GUIDE = [
  ['What this is', [
    'Every day after the stock mail, AutoFlow works out for each part how much is on hand and coming, how fast it sells, and how long a new order takes to arrive. From that it gives one piece of advice per part.',
    'It is ADVICE ONLY. Nothing is ordered, drafted or sent. A person decides; the decision is recorded on the Replenishment page.',
  ]],
  ['The advice', [
    'Order (Urgent): out of stock, or it will run out before a new order can arrive. Order today; if a shipment is overdue, chase it too.',
    'Order: stock (with what is coming) has reached the reorder point. The quantity brings it up to the target.',
    'Hold: the reorder point is reached but there is nothing to order (marked do-not-reorder, or already at target).',
    'Watch: fine now, but the order-by date falls before the next review.',
    'Reduce: dead stock (no sale for the set weeks) or excess (well above target). Stop buying; review clearing it.',
    'Not enough data: a stock reading, forecast, service level or lead time is missing. "Check" says which.',
    'Nothing to do: stock is between the reorder point and the excess line.',
  ]],
  ['The numbers', [
    'Demand per week: the forecast from past orders (and enquiries that were lost for want of stock).',
    'Position: on hand + still to come on incoming shipments.',
    'Safety stock: the cushion for demand and delivery that vary. Comes from the service level you set.',
    'Reorder point: demand during the lead time (+ review period) + safety stock. At or below it, order.',
    'Target: reorder point + the weeks of cover one order should carry. Needed = target - position.',
    'Qty: needed, raised to the MOQ and rounded up to whole packs where those are entered.',
    'Runs out: the day stock reaches 0 at the forecast rate, counting shipments on their ETA (late ones are not counted).',
    'Order by: runs out - lead time. After that date an order lands after the shelf is empty.',
    'Confidence: low / medium / high, from how well the forecast fitted and how the lead time is known.',
  ]],
  ['How to decide', [
    'Read "Why" and "Check" first. A warning such as "no MOQ entered" or "lead time covers transit only" means the number may be off.',
    'Accept: you agree with the quantity. Change quantity: give the new quantity and the reason (e.g. supplier pack is 25). Reject: give the reason (e.g. part discontinued).',
    'Your decisions are kept and later compared with what happened. The end of the plan PDF shows how the plan did: forecast against what sold, stockouts it warned of or missed, and parts that ran out after a decision.',
  ]],
  ['Settings that change the plan (entered by the Super Admin)', [
    'Service level, review period, lead time, order cover weeks, min stock, max cover weeks, MOQ, pack size, do-not-reorder, dead weeks, excess weeks, minimum supplier lines. None has a built-in value: until one is entered the plan says so.',
  ]],
];

async function guidePdf() {
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: 'Stock plan - staff guide', Author: 'Cartrends AutoFlow' } });
  doc.font('Helvetica-Bold').fontSize(13).text(COMPANY, { align: 'center' });
  doc.font('Helvetica-Bold').fontSize(11).text('Stock plan - how to read it', { align: 'center' });
  doc.font('Helvetica-Oblique').fontSize(8).fillColor('#8f1d28').text(FOOT, { align: 'center' }).fillColor('#000');
  for (const [title, lines] of GUIDE) {
    doc.moveDown(0.6).font('Helvetica-Bold').fontSize(10).fillColor('#8f1d28').text(plain(title)).fillColor('#000');
    doc.font('Helvetica').fontSize(8.5);
    for (const l of lines) doc.moveDown(0.15).text(plain('- ' + l), { indent: 6, lineGap: 1 });
  }
  return toBuffer(doc);
}

module.exports = { planPdf, guidePdf, plain };
