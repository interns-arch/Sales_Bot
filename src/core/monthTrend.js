'use strict';
// THE MONTH'S PART TREND, FOR MINIMUM STOCK (founder, 7 Dec, with the weekly "parts in demand" PDF: "bot also maintain
// the month trend and part enquiry of product and order punch so that we can maintain minimum stock bot send this report
// on month end").
//
// One PDF on the last day of the month (MONTHLY_TREND_TIME, 20:00 IST; time and numbers set on the dashboard, like the
// daily report), per part:
//   * enquired — pieces asked for, in each of the last three months (the bot's enquiries, core/inquiries, kept 90 days)
//   * customers who asked this month, and how often it was NOT in stock when asked
//   * ordered — pieces punched this month, in how many orders (every Dealer Portal order: the bot's and the portal's own)
//   * trend — this month against the two before
//   * suggested minimum stock — the average monthly demand over the months we have (demand = the larger of pieces asked
//     and pieces ordered that month), rounded up. A starting figure for purchase, not a rule.
const PDFDocument = require('pdfkit');
const config = require('../config');
const store = require('../store');
const { table, heading, toBuffer } = require('./pdf');

const num = (v) => Number(String(v == null ? 0 : v).replace(/[^\d.-]/g, '')) || 0;
const clean = (s, n = 60) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const keyOf = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
const partName = (s) => clean(String(s || '').split('|').map((x) => x.trim()).filter((x) => x && !/^#/.test(x)).join(' | '), 70);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// 'YYYY-MM' of a moment, in India time.
function ymOf(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: config.tz || 'Asia/Kolkata', year: 'numeric', month: '2-digit' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}`;
}
const msOf = (iso) => Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(String(iso || '')) ? iso : String(iso || '') + '+05:30') || 0;
// The three months ending with this one: ['2026-10', '2026-11', '2026-12'].
function monthsTo(now) {
  const [y, m] = ymOf(now.getTime()).split('-').map(Number);
  return [2, 1, 0].map((back) => {
    const d = new Date(Date.UTC(y, m - 1 - back, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}
const label = (ym) => MONTHS[Number(ym.slice(5)) - 1] + ' ' + ym.slice(2, 4);

// Today is the last day of its month (India time).
function isMonthEnd(now = new Date()) {
  return ymOf(now.getTime()) !== ymOf(now.getTime() + 24 * 60 * 60 * 1000);
}

// Every Dealer Portal order in these months: [{ ym, at, customer, lines: [{ partNo, name, qty }] }]. Cancelled orders and
// stock transfers are left out; an order split in parts is counted once (its own lines, else its parts').
async function portalOrders(months, portal = require('../integrations/dealerPortal')) {
  if (!portal.ordersList) return { orders: [], error: 'not available' };
  let list;
  try {
    list = await portal.ordersList(Number(process.env.MONTHLY_TREND_ORDERS || 6000));
  } catch (e) {
    return { orders: [], error: String((e && e.message) || e).slice(0, 100) };
  }
  const kids = new Map();
  for (const r of list || []) if (r && r.parent_order_id != null) kids.set(String(r.parent_order_id), [...(kids.get(String(r.parent_order_id)) || []), r]);
  const linesOf = (o) =>
    (o.lines || []).map((l) => ({ partNo: l.part_no || l.partNo || l.item_code || '', name: l.part_name || l.description || l.name || '', qty: num(l.final_quantity) || num(l.quantity) || num(l.qty) || 0 })).filter((l) => l.partNo && l.qty > 0);
  const orders = [];
  for (const r of list || []) {
    if (!r || r.parent_order_id != null) continue;
    if (r.is_internal_transfer || r.is_inter_branch) continue;
    if (/cancel/i.test(String(r.status || ''))) continue;
    const ym = ymOf(msOf(r.order_date));
    if (!months.includes(ym)) continue;
    let lines = linesOf(r);
    if (!lines.length) lines = (kids.get(String(r.order_id)) || []).filter((k) => !/cancel/i.test(String(k.status || ''))).flatMap(linesOf);
    orders.push({ ym, at: r.order_date, customer: clean(r.customer_name || r.buyer_name || r.company_name, 40), lines });
  }
  return { orders };
}

// -> { months, ym, parts: [...], enquiries, orders, ordersError }
async function build(now = new Date(), { portal } = {}) {
  const months = monthsTo(now);
  const ym = months[2];
  const by = new Map();
  const row = (k, partNo, name) => {
    let e = by.get(k);
    if (!e) {
      e = { part: partNo || k, name: '', asked: Object.fromEntries(months.map((m) => [m, 0])), ordered: Object.fromEntries(months.map((m) => [m, 0])), orders: 0, notInStock: 0, who: new Set() };
      by.set(k, e);
    }
    if (name && !e.name) e.name = name;
    return e;
  };
  // Enquiries.
  let enquiries = 0;
  for (const r of (store.load() || {}).inquiries || []) {
    const m = ymOf(msOf(r.at));
    if (!months.includes(m)) continue;
    const k = r.key || keyOf(r.partNo || r.item);
    if (!k) continue;
    const e = row(k, r.partNo || r.item, r.partName);
    e.asked[m] += Number(r.qty) || 1;
    if (m === ym) {
      enquiries++;
      if (r.customer || r.chatId) e.who.add(r.customer || r.chatId);
      if (r.outcome === 'na' || r.outcome === 'partial') e.notInStock++;
    }
  }
  // Orders punched.
  const po = await portalOrders(months, portal);
  let orders = 0;
  for (const o of po.orders) {
    if (o.ym === ym) orders++;
    const seen = new Set();
    for (const l of o.lines) {
      const k = keyOf(l.partNo);
      const e = row(k, l.partNo, l.name);
      e.ordered[o.ym] += l.qty;
      if (o.ym === ym && !seen.has(k)) {
        e.orders++;
        if (o.customer) e.who.add('o:' + o.customer.toLowerCase());
        seen.add(k);
      }
    }
  }
  // Trend and the suggested minimum stock.
  const parts = [...by.values()].map((e) => {
    const demand = months.map((m) => Math.max(e.asked[m], e.ordered[m]));
    const had = demand.filter((d, i) => d > 0 || i === 2);
    const avg = had.reduce((s, d) => s + d, 0) / (had.length || 1);
    const before = demand.slice(0, 2).filter((d) => d > 0);
    const prev = before.length ? before.reduce((s, d) => s + d, 0) / before.length : 0;
    const cur = demand[2];
    const trend = !prev ? (cur ? 'New' : '—') : cur >= prev * 1.25 ? 'Up' : cur <= prev * 0.75 ? 'Down' : 'Steady';
    return { ...e, customers: e.who.size, demand: cur, minStock: Math.ceil(avg), trend };
  });
  // MOST CUSTOMERS FIRST (7 Dec, the first real run: one wholesaler's 31,200 pcs of PVC cable topped the list): a part
  // many customers want is what needs a minimum stock; one bulk order is not.
  parts.sort((a, b) => b.customers - a.customers || b.demand - a.demand || b.minStock - a.minStock);
  return { months, ym, partMonth: !isMonthEnd(now), upTo: now.getTime(), parts: parts.filter((p) => p.minStock > 0), enquiries, orders, ordersError: po.error || null };
}

async function pdf(r) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30, info: { Title: `Part trend — ${label(r.ym)}` } });
  const [m0, m1, m2] = r.months;
  heading(
    doc,
    `MONTHLY PART TREND — ${label(m2).toUpperCase()}${r.partMonth ? ' (SO FAR, TO ' + new Intl.DateTimeFormat('en-IN', { timeZone: config.tz || 'Asia/Kolkata', day: '2-digit', month: '2-digit' }).format(new Date(r.upTo)) + ')' : ''}`,
    `${r.parts.length} part(s) · ${r.enquiries} enquiry(ies) · ${r.orders} order(s) punched this month${r.ordersError ? ' · Dealer Portal orders could not be read: ' + r.ordersError : ''}`,
  );
  doc
    .font('Helvetica-Oblique')
    .fontSize(8)
    .fillColor('#555')
    .text((r.partMonth ? 'This month is not over: its figures are so far, so the trend reads Down against full months. ' : '') + 'Customers = customers who asked for it or ordered it this month (the list is sorted by this). Enquired = pieces asked for (bot). Ordered = pieces punched on the Dealer Portal (bot + portal). Not in stock = times it was asked for and we did not have it. Min stock = average monthly demand (the larger of enquired and ordered) over the months shown, rounded up — a starting figure for purchase.')
    .fillColor('#000')
    .font('Helvetica')
    .moveDown(0.4);
  if (!r.parts.length) doc.fontSize(9).text('No enquiries or orders this month.');
  else
    table(
      doc,
      [
        { label: '#', width: 24, align: 'right' },
        { label: 'Part', width: 100 },
        { label: 'Name', width: 205 },
        { label: `Enq ${label(m0)}`, width: 50, align: 'right' },
        { label: `Enq ${label(m1)}`, width: 50, align: 'right' },
        { label: `Enq ${label(m2)}`, width: 50, align: 'right' },
        { label: 'Customers', width: 50, align: 'right' },
        { label: 'Not in stock', width: 50, align: 'right' },
        { label: `Ordered ${label(m2)}`, width: 58, align: 'right' },
        { label: 'Orders', width: 40, align: 'right' },
        { label: 'Trend', width: 42 },
        { label: 'Min stock', width: 50, align: 'right' },
      ],
      r.parts.slice(0, Number(process.env.MONTHLY_TREND_ROWS || 400)).map((e, i) => [i + 1, clean(e.part, 24), partName(e.name), e.asked[m0], e.asked[m1], e.asked[m2], e.customers, e.notInStock, e.ordered[m2], e.orders, e.trend, e.minStock]),
      { fontSize: 7.5 },
    );
  return toBuffer(doc);
}

function caption(r) {
  const top = r.parts
    .slice(0, 5)
    .map((e, i) => `${i + 1}. ${e.part}${e.name ? ' — ' + partName(e.name).slice(0, 35) : ''}: ${e.customers} customers, min stock ${e.minStock} (${e.trend})`)
    .join('\n');
  const short = r.parts.filter((e) => e.notInStock > 0).length;
  return `📈 *Monthly part trend — ${label(r.ym)}${r.partMonth ? ' (so far)' : ''}*\n${r.parts.length} part(s), ${r.enquiries} enquiry(ies), ${r.orders} order(s) punched; ${short} part(s) were out of stock when asked${top ? '\n\n' + top : ''}`;
}

async function send(bot, now = new Date()) {
  const r = await build(now);
  const buf = await pdf(r);
  const ymd = `${r.ym}-${String(new Date(now).getDate()).padStart(2, '0')}`;
  const sent = await require('./dayReport')._sendTo(bot, 'Monthly part trend', ymd, `Cartrends part trend ${r.ym}.pdf`, buf, caption(r), 'monthlyTrend');
  store.log('report', `monthly part trend ${r.ym}: ${r.parts.length} part(s), ${r.enquiries} enquiries, ${r.orders} orders${r.ordersError ? ' (portal orders not read: ' + r.ordersError + ')' : ''}`);
  return { parts: r.parts.length, sent };
}

module.exports = { build, pdf, caption, send, isMonthEnd, monthsTo, _portalOrders: portalOrders };
