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

// THE PORTAL'S ORDERS, GENTLY (founder, 7 Dec: "for part trend if bot need to call dealer portal only then call per
// hour"; heavy work after 12 am). The full read (the last MONTHLY_TREND_ORDERS orders, slow) runs at night
// (nightRead, MONTHLY_TREND_NIGHT, 00:30 IST), never in the day. In the day, only when the
// trend is wanted and at most once an hour, a light read of the newest MONTHLY_TREND_RECENT orders, merged in by order
// id. Kept in DATA_DIR/trend-orders.json, so a restart reads nothing. Tests pass their own portal and skip all this.
const HOUR = 60 * 60 * 1000;
const KEEP_MS = 400 * 24 * HOUR; // kept a year and more: the trend looks back further as this grows (founder, 8 Dec)
const kept = { rows: null, fullAt: 0, lightAt: 0, triedAt: 0, error: null, loaded: false, busy: null };
const keptFile = () => require('path').join(config.dataDir, 'trend-orders.json');
const slimLine = (l) => {
  const o = {};
  for (const k of ['part_no', 'partNo', 'item_code', 'part_name', 'description', 'name', 'final_quantity', 'quantity', 'qty']) if (l && l[k] != null) o[k] = l[k];
  return o;
};
const slimOrder = (r) => {
  const o = {};
  for (const k of ['order_id', 'parent_order_id', 'is_internal_transfer', 'is_inter_branch', 'status', 'order_date', 'customer_name', 'buyer_name', 'company_name']) if (r && r[k] != null) o[k] = r[k];
  o.lines = ((r && r.lines) || []).map(slimLine);
  return o;
};
function keptLoad() {
  if (kept.loaded) return;
  kept.loaded = true;
  try {
    const d = JSON.parse(require('fs').readFileSync(keptFile(), 'utf8'));
    if (Array.isArray(d.rows)) Object.assign(kept, { rows: d.rows, fullAt: d.fullAt || 0, lightAt: d.lightAt || 0, triedAt: d.triedAt || 0 });
  } catch (_) {
    /* nothing kept yet */
  }
}
function keptSave() {
  try {
    const f = keptFile();
    require('fs').writeFileSync(f + '.tmp', JSON.stringify({ fullAt: kept.fullAt, lightAt: kept.lightAt, triedAt: kept.triedAt, rows: kept.rows }));
    require('fs').renameSync(f + '.tmp', f);
  } catch (e) {
    store.log('report', 'part trend: orders not kept on disk: ' + String((e && e.message) || e).slice(0, 80));
  }
}
function keptMerge(list, now) {
  const by = new Map();
  for (const r of kept.rows || []) by.set(String(r.order_id), r);
  for (const r of list || []) if (r && r.order_id != null) by.set(String(r.order_id), slimOrder(r));
  kept.rows = [...by.values()].filter((r) => !r.order_date || now - Date.parse(r.order_date) <= KEEP_MS);
}
// One read of the portal: 'full' or 'light'. Never two at once; a failure still counts for the hour.
async function keptRead(kind, now) {
  if (kept.busy) return kept.busy;
  kept.busy = (async () => {
    const portal = require('../integrations/dealerPortal');
    kept.triedAt = now;
    try {
      const n = kind === 'full' ? Number(process.env.MONTHLY_TREND_ORDERS || 6000) : Number(process.env.MONTHLY_TREND_RECENT || 500);
      const list = await portal.ordersList(n);
      keptMerge(list, now);
      if (kind === 'full') kept.fullAt = now;
      kept.lightAt = now;
      kept.error = null;
    } catch (e) {
      kept.error = String((e && e.message) || e).slice(0, 100);
    }
    keptSave();
  })().finally(() => {
    kept.busy = null;
  });
  return kept.busy;
}
async function keptOrders(now = Date.now()) {
  keptLoad();
  if (kept.busy) await kept.busy;
  if (now - kept.triedAt >= HOUR) await keptRead('light', now);
  return { rows: kept.rows, error: kept.error };
}
// The night's full read (scheduler, after 12 am).
async function nightRead(now = Date.now()) {
  keptLoad();
  await keptRead('full', now);
  store.log('report', `part trend: night read of portal orders — ${kept.error ? 'failed: ' + kept.error : (kept.rows || []).length + ' kept'}`);
  return { rows: (kept.rows || []).length, error: kept.error };
}
const _kept = () => kept;

// Every Dealer Portal order in these months: [{ ym, at, customer, lines: [{ partNo, name, qty }] }]. Cancelled orders and
// stock transfers are left out; an order split in parts is counted once (its own lines, else its parts').
async function portalOrders(months, portal = null, at = Date.now()) {
  let list;
  if (portal) {
    if (!portal.ordersList) return { orders: [], error: 'not available' };
    try {
      list = await portal.ordersList(Number(process.env.MONTHLY_TREND_ORDERS || 6000));
    } catch (e) {
      return { orders: [], error: String((e && e.message) || e).slice(0, 100) };
    }
  } else {
    const c = await keptOrders(at);
    if (!c.rows) return { orders: [], error: c.error || 'not read yet' };
    list = c.rows;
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
// The months from `from` ('YYYY-MM') to this one.
function monthsFrom(from, now) {
  const end = ymOf(now.getTime());
  const out = [];
  let [y, m] = String(from).split('-').map(Number);
  while (out.length < 24) {
    const ym = `${y}-${String(m).padStart(2, '0')}`;
    out.push(ym);
    if (ym >= end) break;
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}
// A month not over yet, as a whole month: how many times its days so far go into it (India time).
function fullMonthFactor(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: config.tz || 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now).map((x) => [x.type, x.value]));
  const days = new Date(Date.UTC(Number(p.year), Number(p.month), 0)).getUTCDate();
  return days / Math.max(1, Number(p.day));
}

// Enquiries in these months: the ones in state.json and the older ones archived (core/inquiries), each once.
function enquiryRows(months) {
  const first = months[0];
  const [y, m] = String(first).split('-').map(Number);
  const since = Date.UTC(y, m - 1, 1) - 24 * HOUR; // a day early: months are India time
  const inq = require('./inquiries');
  const seen = new Set();
  const out = [];
  for (const r of [...(inq.archived ? inq.archived(since) : []), ...((store.load() || {}).inquiries || [])]) {
    const id = r && (r.id || r.at + '|' + r.item);
    if (!r || seen.has(id)) continue;
    seen.add(id);
    out.push(r);
  }
  return out;
}
function isStaff(phone) {
  try {
    return require('./behavior/events').isStaff(phone);
  } catch (_) {
    return false;
  }
}

// `from` ('YYYY-MM'): A PERIOD instead of the month (founder, 7 Dec: "i want november to dec report") — every month from
// it to this one, each with its enquired and ordered pieces; customers, out of stock and orders over the whole period.
async function build(now = new Date(), { portal, from = null } = {}) {
  const months = from ? monthsFrom(from, now) : monthsTo(now);
  const ym = months[months.length - 1];
  const span = Boolean(from);
  const inStats = (m) => (span ? months.includes(m) : m === ym);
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
  for (const r of enquiryRows(months)) {
    const m = ymOf(msOf(r.at));
    if (!months.includes(m)) continue;
    // AN AGENT'S ASK COUNTS FOR THE CUSTOMER IT IS FOR (founder, 8 Dec): one busy agent is not one customer asking a
    // hundred times. An ask by our staff with no customer chosen is a look-up, not demand.
    const byStaff = r.customer && isStaff(r.customer);
    if (byStaff && !r.forCustomer) continue;
    const k = r.key || keyOf(r.partNo || r.item);
    if (!k) continue;
    const e = row(k, r.partNo || r.item, r.partName);
    e.asked[m] += Number(r.qty) || 1;
    if (inStats(m)) {
      enquiries++;
      if (r.forCustomer) e.who.add('o:' + String(r.forCustomer).toLowerCase());
      else if (r.customer || r.chatId) e.who.add(r.customer || r.chatId);
      if (r.outcome === 'na' || r.outcome === 'partial') e.notInStock++;
    }
  }
  // Orders punched.
  const po = await portalOrders(months, portal, now.getTime ? now.getTime() : Date.now());
  let orders = 0;
  for (const o of po.orders) {
    if (inStats(o.ym)) orders++;
    const seen = new Set();
    for (const l of o.lines) {
      const k = keyOf(l.partNo);
      const e = row(k, l.partNo, l.name);
      e.ordered[o.ym] += l.qty;
      if (inStats(o.ym) && !seen.has(k)) {
        e.orders++;
        if (o.customer) e.who.add('o:' + o.customer.toLowerCase());
        seen.add(k);
      }
    }
  }
  // Trend and the suggested minimum stock. A month not over yet counts as a whole month at the pace so far (7 Dec: one
  // week of December read "Down" against all of November).
  const partMonth = !isMonthEnd(now);
  const factor = partMonth ? fullMonthFactor(now) : 1;
  const last = months.length - 1;
  const parts = [...by.values()].map((e) => {
    const demand = months.map((m, i) => Math.max(e.asked[m], e.ordered[m]) * (i === last ? factor : 1));
    const had = demand.filter((d, i) => d > 0 || i === last);
    const avg = had.reduce((s, d) => s + d, 0) / (had.length || 1);
    const before = demand.slice(0, last).filter((d) => d > 0);
    const prev = before.length ? before.reduce((s, d) => s + d, 0) / before.length : 0;
    const cur = demand[last];
    const trend = !prev ? (cur ? 'New' : '—') : cur >= prev * 1.25 ? 'Up' : cur <= prev * 0.75 ? 'Down' : 'Steady';
    return { ...e, customers: e.who.size, demand: Math.max(e.asked[ym], e.ordered[ym]), minStock: Math.ceil(avg), trend };
  });
  // MOST CUSTOMERS FIRST (7 Dec, the first real run: one wholesaler's 31,200 pcs of PVC cable topped the list): a part
  // many customers want is what needs a minimum stock; one bulk order is not.
  parts.sort((a, b) => b.customers - a.customers || b.demand - a.demand || b.minStock - a.minStock);
  return { months, ym, span, partMonth, upTo: now.getTime(), parts: parts.filter((p) => p.minStock > 0), enquiries, orders, ordersError: po.error || null };
}

async function pdf(r) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30, info: { Title: `Part trend — ${label(r.ym)}` } });
  const [m0, m1, m2] = r.months;
  const upTo = new Intl.DateTimeFormat('en-IN', { timeZone: config.tz || 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(r.upTo));
  if (r.span) return spanPdf(doc, r, upTo);
  heading(
    doc,
    `MONTHLY PART TREND — ${label(m2).toUpperCase()}${r.partMonth ? ' (SO FAR, TO ' + new Intl.DateTimeFormat('en-IN', { timeZone: config.tz || 'Asia/Kolkata', day: '2-digit', month: '2-digit' }).format(new Date(r.upTo)) + ')' : ''}`,
    `${r.parts.length} part(s) · ${r.enquiries} enquiry(ies) · ${r.orders} order(s) punched this month${r.ordersError ? ' · Dealer Portal orders could not be read: ' + r.ordersError : ''}`,
  );
  doc
    .font('Helvetica-Oblique')
    .fontSize(8)
    .fillColor('#555')
    .text((r.partMonth ? 'This month is not over: its figures are so far; for the trend and min stock it counts as a whole month at the pace so far. ' : '') + 'Customers = customers who asked for it or ordered it this month (the list is sorted by this). Enquired = pieces asked for (bot). Ordered = pieces punched on the Dealer Portal (bot + portal). Not in stock = times it was asked for and we did not have it. Min stock = average monthly demand (the larger of enquired and ordered) over the months shown, rounded up — a starting figure for purchase.')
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

// A period (build's `from`): each month's enquired and ordered pieces side by side.
const NOTE =
  'Enq = pieces asked for (bot). Ord = pieces punched on the Dealer Portal (bot + portal; cancelled orders and branch transfers left out). Customers = who asked for it or ordered it in the period (the list is sorted by this). Not in stock = times it was asked for and we did not have it. Min stock = average monthly demand (the larger of Enq and Ord), rounded up — a starting figure for purchase; big bulk orders push it up.';
function spanPdf(doc, r, upTo) {
  const first = r.months[0];
  heading(doc, `PART TREND — ${label(first).toUpperCase()} TO ${label(r.ym).toUpperCase()}`, `01/${first.slice(5)}/${first.slice(0, 4)} to ${upTo} · ${r.parts.length} part(s) · ${r.enquiries} enquiry(ies) · ${r.orders} order(s) punched${r.ordersError ? ' · Dealer Portal orders could not be read: ' + r.ordersError : ''}`);
  doc
    .font('Helvetica-Oblique')
    .fontSize(8)
    .fillColor('#555')
    .text((r.partMonth ? `${label(r.ym)} is not over (to ${upTo}): its columns are so far; for the trend and min stock it counts as a whole month at the pace so far. ` : '') + NOTE)
    .fillColor('#000')
    .font('Helvetica')
    .moveDown(0.4);
  const w = r.months.length > 3 ? Math.max(26, Math.min(36, Math.floor(330 / (2 * r.months.length)))) : 44; // six months fit the page
  const cols = [{ label: '#', width: 24, align: 'right' }, { label: 'Part', width: 95 }, { label: 'Name', width: Math.max(120, 782 - 24 - 95 - r.months.length * 2 * w - 45 - 45 - 38 - 40 - 45) }];
  for (const m of r.months) cols.push({ label: `Enq ${label(m)}`, width: w, align: 'right' }, { label: `Ord ${label(m)}`, width: w, align: 'right' });
  cols.push({ label: 'Customers', width: 45, align: 'right' }, { label: 'Not in stock', width: 45, align: 'right' }, { label: 'Orders', width: 38, align: 'right' }, { label: 'Trend', width: 40 }, { label: 'Min stock', width: 45, align: 'right' });
  if (!r.parts.length) doc.fontSize(9).text('No enquiries or orders in this period.');
  else
    table(
      doc,
      cols,
      r.parts.slice(0, Number(process.env.MONTHLY_TREND_ROWS || 400)).map((e, i) => [i + 1, clean(e.part, 24), partName(e.name), ...r.months.flatMap((m) => [e.asked[m], e.ordered[m]]), e.customers, e.notInStock, e.orders, e.trend, e.minStock]),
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
  const title = r.span ? `Part trend — ${label(r.months[0])} to ${label(r.ym)}` : `Monthly part trend — ${label(r.ym)}`;
  return `📈 *${title}${r.partMonth ? ' (so far)' : ''}*\n${r.parts.length} part(s), ${r.enquiries} enquiry(ies), ${r.orders} order(s) punched; ${short} part(s) were out of stock when asked${top ? '\n\n' + top : ''}`;
}

async function send(bot, now = new Date()) {
  const r = await build(now);
  const buf = await pdf(r);
  const ymd = `${r.ym}-${String(new Date(now).getDate()).padStart(2, '0')}`;
  const sent = await require('./dayReport')._sendTo(bot, 'Monthly part trend', ymd, `Cartrends part trend ${r.ym}.pdf`, buf, caption(r), 'monthlyTrend');
  store.log('report', `monthly part trend ${r.ym}: ${r.parts.length} part(s), ${r.enquiries} enquiries, ${r.orders} orders${r.ordersError ? ' (portal orders not read: ' + r.ordersError + ')' : ''}`);
  return { parts: r.parts.length, sent };
}

module.exports = { build, pdf, caption, send, isMonthEnd, monthsTo, monthsFrom, nightRead, _portalOrders: portalOrders, _keptOrders: keptOrders, _kept };
