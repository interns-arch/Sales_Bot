'use strict';
// BRAND-WISE ENQUIRY VS FULFILMENT, DAILY (founder, 16 Dec: "i want a report of brand wise enquiry vs fullfillment of
// stock like if customer enquiry and part in stock is fullfillment and if part are out of stock and it daily send
// report"). Chosen the same day: to Prateek Sir and Arun Sir with the day report, its own PDF at 9 pm; part stock its
// own column, fulfilment % counts full in-stock only; one customer asking the same part again that day counts once.
//
// From the enquiries the bot keeps (core/inquiries): every part asked, with how we answered — available, partial,
// na (not in stock). The brand is not on the row: our parts index (bot_parts), then the inventory parts (inv_parts),
// then a brand named in the part's own name; else "Other". Nothing here calls the portal or any paid service.
//
// BRAND_FULFILMENT_REPORT=off sends nothing.
const PDFDocument = require('pdfkit');
const config = require('../config');
const store = require('../store');
const { table, heading, toBuffer } = require('./pdf');

const displayNo = (p) => clean(p, 40).toUpperCase();
const keyOf = (p) => String(p || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
const clean = (s, n = 60) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const on = () => String(process.env.BRAND_FULFILMENT_REPORT || 'on').trim().toLowerCase() !== 'off';

function dayOf(now = new Date()) {
  return require('./dailyApprovalReport').today(now);
}
const inDay = (iso, d) => {
  const ms = Date.parse(iso || '');
  return ms >= d.start.getTime() && ms < d.end.getTime();
};

// The part's name without the "#part no" tail and the blank pieces.
function shortName(n) {
  return clean(
    String(n || '')
      .split('|')
      .map((x) => x.trim())
      .filter((x) => x && !x.startsWith('#'))
      .slice(0, 3)
      .join(' | '),
    70,
  );
}

// part key -> brand, from the two parts tables. Best effort: a database that is down gives an empty map.
async function brandsFromDb(keys) {
  const out = new Map();
  if (!keys.length) return { map: out, known: new Set() };
  const db = require('./kb/db');
  const q = (sql, params) => db.query(sql, params, null).catch(() => null);
  const a = await q('SELECT norm_part_no AS k, brand FROM bot_parts WHERE norm_part_no = ANY($1) AND brand IS NOT NULL', [keys]);
  for (const r of (a && a.rows) || []) if (clean(r.brand)) out.set(r.k, clean(r.brand).toUpperCase());
  const b = await q('SELECT part_key AS k, brand FROM inv_parts WHERE part_key = ANY($1) AND brand IS NOT NULL', [keys.filter((k) => !out.has(k))]);
  for (const r of (b && b.rows) || []) if (clean(r.brand) && !out.has(r.k)) out.set(r.k, clean(r.brand).toUpperCase());
  const c = await q('SELECT DISTINCT upper(brand) AS brand FROM bot_parts WHERE brand IS NOT NULL', []);
  const known = new Set([...((c && c.rows) || []).map((r) => clean(r.brand).toUpperCase()), ...out.values()].filter(Boolean));
  return { map: out, known };
}

// A brand the part's own name names ("Brake Pad | Baleno | Front | Maruti | #55810M50S00").
function brandFromName(name, known) {
  for (const piece of String(name || '').split('|')) {
    const p = clean(piece).toUpperCase();
    if (p && known.has(p)) return p;
  }
  return null;
}

// deps (tests): { rows, brands: async (keys) => ({ map, known }) }
async function build(now = new Date(), deps = {}) {
  const d = dayOf(now);
  const all = (deps.rows || (store.load() || {}).inquiries || []).filter((r) => inDay(r.at, d));
  const usable = all.filter((r) => r.partNo && ['available', 'partial', 'na'].includes(r.outcome));
  // WHO ASKED (founder, 16 Dec: "with part no. and each part no. enq by which customer"): the customer's account or
  // group name; an agent asking for a customer, that customer with the agent; else the number.
  const nm = deps.namer || require('./dayReport')._namer();
  const whoOf = (r) => {
    const c = nm.customer(r.customer, r.chatId);
    if (c) return c;
    const s = nm.staff(r.customer);
    if (s) return r.forCustomer ? `${r.forCustomer} (via ${s})` : `${s} (agent)`;
    return r.customer ? '+' + r.customer : 'Unknown';
  };
  // One customer, one part, one day: the last answer counts. Two agents asking for the same customer are that one customer
  // (live 16 Dec: Priyanka Motors listed twice, via Ronak and via Amit Kumar).
  // And the customer asking too, from their number, their group or through an agent (founder, 19 Dec: "Fix the counting";
  // live 18 Dec: M/S Khalsa Motors and "M/S Khalsa Motors (via Ronak)", 13 of 128 counted twice): one customer by name.
  const custKey = (r) => {
    const name = nm.customer(r.customer, r.chatId) || (r.forCustomer && nm.staff(r.customer) ? r.forCustomer : null);
    return name ? 'c:' + clean(name, 120).toUpperCase() : r.customer || r.chatId || '?';
  };
  const once = new Map();
  for (const r of usable.slice().sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
    once.set(custKey(r) + '|' + keyOf(r.partNo), r);
  }
  const rows = [...once.values()];
  const keys = [...new Set(rows.map((r) => keyOf(r.partNo)))];
  const { map, known } = await (deps.brands || brandsFromDb)(keys);

  // A WORD THAT NEVER BECAME A PART (live 15 Dec: "2210", "68P00", "4100" kept as "available" with no part name — a
  // fragment the search matched, not a part we supplied): no brand in our tables and no name is not counted.
  const named = rows.filter((r) => map.has(keyOf(r.partNo)) || clean(r.partName));
  const byBrand = new Map();
  for (const r of named) {
    const k = keyOf(r.partNo);
    const brand = map.get(k) || brandFromName(r.partName, known) || 'OTHER';
    const b = byBrand.get(brand) || { brand, enquiries: 0, inStock: 0, partStock: 0, outOfStock: 0, parts: new Map() };
    b.enquiries++;
    if (r.outcome === 'available') b.inStock++;
    else if (r.outcome === 'partial') b.partStock++;
    else b.outOfStock++;
    const p = b.parts.get(k) || { part: displayNo(r.partNo), name: '', customers: 0, qty: 0, out: 0, asks: [] };
    p.customers++;
    p.qty += Number(r.qty) || 1;
    if (r.outcome !== 'available') p.out++;
    if (r.partName) p.name = shortName(r.partName);
    p.asks.push({ who: whoOf(r), qty: Number(r.qty) || 1, outcome: r.outcome });
    b.parts.set(k, p);
    byBrand.set(brand, b);
  }
  const brands = [...byBrand.values()]
    .map((b) => ({ ...b, pct: pct(b.inStock, b.enquiries), parts: [...b.parts.values()].sort((x, y) => (y.out > 0) - (x.out > 0) || y.customers - x.customers || y.qty - x.qty) }))
    .sort((a, b) => (a.brand === 'OTHER') - (b.brand === 'OTHER') || b.enquiries - a.enquiries || a.brand.localeCompare(b.brand));
  const total = brands.reduce((t, b) => ({ enquiries: t.enquiries + b.enquiries, inStock: t.inStock + b.inStock, partStock: t.partStock + b.partStock, outOfStock: t.outOfStock + b.outOfStock }), { enquiries: 0, inStock: 0, partStock: 0, outOfStock: 0 });
  total.pct = pct(total.inStock, total.enquiries);
  return { ymd: d.ymd, brands, total, asked: all.length, repeats: usable.length - rows.length, notIdentified: all.length - usable.length + (rows.length - named.length) };
}

async function pdf(r) {
  const doc = new PDFDocument({ size: 'A4', margin: 30, info: { Title: `Brand-wise enquiry vs fulfilment — ${r.ymd}` } });
  const day = r.ymd.split('-').reverse().join('/');
  heading(doc, 'BRAND-WISE ENQUIRY VS FULFILMENT', `${day}${r.priority ? ' · priority customers only' : ''} · ${r.total.enquiries} part enquiries · ${r.total.pct}% fulfilled from stock`);
  if (!r.brands.length) {
    doc.font('Helvetica').fontSize(10).text('No part enquiries on this day.');
    return toBuffer(doc);
  }
  table(
    doc,
    [
      { label: 'Brand', width: 150 },
      { label: 'Enquiries', width: 70, align: 'right' },
      { label: 'In stock', width: 70, align: 'right' },
      { label: 'Part stock', width: 70, align: 'right' },
      { label: 'Out of stock', width: 75, align: 'right' },
      { label: 'Fulfilment %', width: 80, align: 'right' },
    ],
    [
      ...r.brands.map((b) => [b.brand === 'OTHER' ? 'Other / brand not known' : b.brand, b.enquiries, b.inStock, b.partStock, b.outOfStock, b.pct + '%']),
      ['TOTAL', r.total.enquiries, r.total.inStock, r.total.partStock, r.total.outOfStock, r.total.pct + '%'],
    ],
    { fontSize: 9 },
  );
  doc.moveDown(0.4);
  doc
    .font('Helvetica')
    .fontSize(8)
    .fillColor('#444')
    .text(`Fulfilment % = in stock ÷ enquiries. Part stock = some, not all, of the quantity asked. One customer asking the same part again the same day counts once (${r.repeats} repeat(s) left out). ${r.notIdentified} enquiry(ies) not matched to a known part are not counted.`)
    .fillColor('#000');

  // PART-WISE, WHO ASKED: every part number, each customer who asked it, how many, and what we had. Not fulfilled first.
  doc.addPage();
  heading(doc, 'PART-WISE ENQUIRIES — WHO ASKED', `${day} · every part number asked, by brand · not fulfilled first`);
  const stockWord = { available: 'In stock', partial: 'Part stock', na: 'Out of stock' };
  for (const b of r.brands) {
    doc.moveDown(0.3);
    doc.font('Helvetica-Bold').fontSize(10).text(`${b.brand === 'OTHER' ? 'Other / brand not known' : b.brand} — ${b.parts.length} part(s), ${b.enquiries} enquiries · ${b.inStock} in stock, ${b.partStock} part stock, ${b.outOfStock} out of stock`);
    const lines = [];
    for (const p of b.parts) p.asks.forEach((a, i) => lines.push([i ? '' : p.part, i ? '' : p.name, clean(a.who, 60), a.qty, stockWord[a.outcome] || a.outcome]));
    table(
      doc,
      [
        { label: 'Part no.', width: 100 },
        { label: 'Name', width: 190 },
        { label: 'Customer', width: 145 },
        { label: 'Qty', width: 35, align: 'right' },
        { label: 'Stock', width: 65 },
      ],
      lines,
      { fontSize: 8 },
    );
  }
  return toBuffer(doc);
}

function caption(r) {
  const day = r.ymd.split('-').reverse().join('/');
  const top = r.brands
    .filter((b) => b.brand !== 'OTHER')
    .slice(0, 3)
    .map((b) => `${b.brand}: ${b.inStock}/${b.enquiries} (${b.pct}%)`)
    .join('\n');
  return `📊 *Brand-wise enquiry vs fulfilment* — ${day}\n${r.total.enquiries} enquiries · ${r.total.inStock} in stock · ${r.total.partStock} part stock · ${r.total.outOfStock} out of stock · *${r.total.pct}% fulfilled*${top ? '\n' + top : ''}`;
}

async function send(bot, now = new Date(), deps = {}) {
  if (!on()) {
    store.log('report', 'brand fulfilment: off (BRAND_FULFILMENT_REPORT=off)');
    return { off: true, sent: 0 };
  }
  const r = await build(now, deps);
  const buf = await pdf(r);
  const sendTo = deps.sendTo || require('./dayReport')._sendTo;
  const sent = await sendTo(bot, 'Brand-wise enquiry report', r.ymd, `Cartrends brand-wise enquiry vs fulfilment ${r.ymd}.pdf`, buf, caption(r), 'brandFulfilment');
  return { enquiries: r.total.enquiries, pct: r.total.pct, sent };
}

module.exports = { build, pdf, caption, send, _brandFromName: brandFromName, _brandsFromDb: brandsFromDb };
