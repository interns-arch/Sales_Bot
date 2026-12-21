'use strict';
// THE DAY IN ONE PDF, AND THE WEEK'S PARTS IN DEMAND (founder, 18 Nov: "i want bot make daily report of agent wise how
// much customer he created today, same as order punch (including advance order, (with so number)), discount on which
// customer, make report of all customer who punch order by its own also advance with so number, also how much sell loss
// due to credit block, CN, or any reason ... in brief to the point and well formatted ... one pdf ... include dealer
// portal order, advance order and bot report"; "also make report of part enquiry and how many and by which customer and
// which part is not in stock ... and make weekly report of part in demand but we are out of stock"; "this report daily
// goes to prateek sir and arun sir").
//
// Daily (DAY_REPORT_TIME, 21:00 IST) to DAY_REPORT_TO (Prateek Sir, Arun Sir):
//   1. The day at a glance
//   2. Agent-wise: customers created, orders (bot + Dealer Portal), advance orders, discounts
//   3. Orders punched by the bot — SO numbers, amounts
//   4. Orders punched on the Dealer Portal (not by the bot) — who punched, SO numbers
//   5. Customers who ordered on their own (bot or portal)
//   6. Advance orders — SO numbers
//   7. Discounts asked — customer, what, status
//   8. Lost sales — credit block, refused, rejected, cancelled, loss billing; credit notes; parts not in stock
//   9. Part enquiries — how many, by which customer, which were not in stock
// Weekly (WEEKLY_DEMAND_TIME, Monday 09:00 IST): parts asked for in the last 7 days that we did not have in stock —
// how often, how many, by how many customers. From the enquiries the bot keeps (core/inquiries, 90 days).
const PDFDocument = require('pdfkit');
const config = require('../config');
const store = require('../store');
const { table, heading, rs, toBuffer } = require('./pdf');

const DAY = 24 * 60 * 60 * 1000;
const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const clean = (s, n = 60) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v) => Number(String(v == null ? 0 : v).replace(/[^\d.-]/g, '')) || 0;
const inr = (v) => 'Rs.' + Math.round(num(v)).toLocaleString('en-IN');

function dayOf(now = new Date()) {
  return require('./dailyApprovalReport').today(now);
}
const inDay = (iso, d) => {
  const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(String(iso || '')) ? iso : String(iso || '') + '+05:30');
  return ms >= d.start.getTime() && ms < d.end.getTime();
};
const fmt = (ms, o) => new Intl.DateTimeFormat('en-IN', Object.assign({ timeZone: config.tz, hour12: false }, o)).format(new Date(ms));
const hm = (ms) => fmt(ms, { hour: '2-digit', minute: '2-digit' });
const dm = (ms) => fmt(ms, { day: '2-digit', month: '2-digit' });
// The time of a row; a row from the day before (the period starts at yesterday's report time) carries its date.
let periodYmd = null;
const time = (iso) => {
  if (!iso) return '';
  const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(String(iso)) ? iso : String(iso) + '+05:30');
  if (!ms) return '';
  const ymd = fmt(ms, { year: 'numeric', month: '2-digit', day: '2-digit' }).split('/').reverse().join('-');
  return (periodYmd && ymd !== periodYmd ? dm(ms) + ' ' : '') + hm(ms);
};
const isCancelled = (o) => /cancel/i.test(String((o && o.status) || ''));

// THE REPORT COVERS FROM YESTERDAY'S REPORT TIME TO TODAY'S (founder, 19 Nov: "why bot not give complete report of sales
// order punch by dealer portal"; live: the 19:00 report covered midnight to 19:00, so an order punched after 19:00 was in
// no report at all). With the report at 19:00: 18/11 19:00 to 19/11 19:00 — every order lands in exactly one report. A run
// before today's time (sent by hand) runs to now; a catch-up run after it still ends at the time.
function periodOf(now = new Date()) {
  const d = dayOf(now);
  let t = null;
  try {
    t = require('./reportRecipients').timeOf('daySales');
  } catch (_) {
    /* the calendar day then */
  }
  const m = /^(\d\d):(\d\d)$/.exec(String(t || ''));
  if (!m) return Object.assign(d, { label: d.ymd.split('-').reverse().join('/') });
  const at = new Date(d.start.getTime() + (Number(m[1]) * 60 + Number(m[2])) * 60 * 1000);
  const end = now.getTime() >= at.getTime() ? at : now;
  const start = new Date(at.getTime() - DAY);
  return { ymd: d.ymd, start, end, label: `${dm(start)} ${hm(start)} to ${dm(end)} ${hm(end)}` };
}
const agentName = (s) => clean(String(s || '').replace(/\s*\((agent|sales team)\)\s*$/i, ''), 30);
const partName = (s) => clean(String(s || '').split('|').map((x) => x.trim()).filter((x) => x && !/^#/.test(x)).join(' | '), 70);
// An order's value from its lines: the portal leaves total_amount at 0 on most orders.
function orderValue(r, children = []) {
  const lineSum = (o) =>
    (o.lines || []).reduce((s, l) => s + (num(l.discounted_line_total) || num(l.final_price) * (num(l.final_quantity) || num(l.quantity)) || num(l.sale_unit_price) * num(l.quantity) || num(l.price) * num(l.quantity)), 0);
  return num(r.total_amount) || lineSum(r) || children.reduce((s, c) => s + (num(c.total_amount) || lineSum(c)), 0);
}

// Who a number is: a customer on the portal (agent map), one of our staff, else the number.
function namer() {
  let byPhone = null;
  const accounts = () => {
    if (byPhone) return byPhone;
    byPhone = new Map();
    try {
      for (const e of Object.values((require('./agentMap').load() || {}).byAccount || {})) if (e && e.phone && ten(e.phone).length === 10) byPhone.set(ten(e.phone), e);
    } catch (_) {
      /* names are a convenience */
    }
    return byPhone;
  };
  return {
    customer(phone, chatId) {
      if (chatId && /@whapi|@g\.us/.test(String(chatId))) {
        try {
          const g = require('./groupCustomer').get(chatId);
          if (g && g.name) return g.name;
        } catch (_) {
          /* the number then */
        }
      }
      const e = accounts().get(ten(phone));
      return e ? e.name : null;
    },
    staff(phone) {
      try {
        const w = require('./staffDirectory').whoIsSync(phone);
        return w && w.staff ? w.name || null : null;
      } catch (_) {
        return null;
      }
    },
    agentOfAccount(id) {
      try {
        const e = require('./agentMap').forAccount(id);
        return e && e.agent ? e.agent : null;
      } catch (_) {
        return null;
      }
    },
  };
}

// The Dealer Portal's orders of the day that the bot did not punch: [{ id, so, customer, buyerId, amount, by, byType, stage, status }]
async function portalOrdersOf(d, botIds) {
  const portal = require('../integrations/dealerPortal');
  if (!portal.ordersList) return { rows: [], error: 'not available' };
  let list;
  try {
    list = await portal.ordersList(500);
  } catch (e) {
    return { rows: [], error: String((e && e.message) || e).slice(0, 100) };
  }
  const users = new Map();
  try {
    for (const u of (await portal.users()) || []) users.set(Number(u.id), u);
  } catch (_) {
    /* who punched it is shown as the portal's user id */
  }
  const rows = [];
  const kids = new Map();
  for (const r of list || []) if (r && r.parent_order_id != null) kids.set(String(r.parent_order_id), [...(kids.get(String(r.parent_order_id)) || []), r]);
  for (const r of list || []) {
    if (!r || r.parent_order_id != null) continue; // one row per order: its parts (children) are added to it
    if (r.is_internal_transfer || r.is_inter_branch) continue;
    if (!inDay(r.order_date, d)) continue;
    if (botIds.has(String(r.order_id))) continue;
    const u = users.get(Number(r.user_id)) || null;
    const type = u ? String(u.type || '') : '';
    // The buyer as an ACCOUNT (its agent is kept by account), from the portal's dealer id (19 Nov).
    const acc = await portal.accountIdForDealer(r.buyer_dealer_id).catch(() => null);
    rows.push({
      id: String(r.order_id),
      so: r.odoo_so_name || '',
      customer: clean(r.customer_name || r.buyer_name || r.company_name, 40),
      buyerId: acc,
      amount: orderValue(r, kids.get(String(r.order_id)) || []),
      by: u ? clean(u.displayName || u.username, 26) : 'user ' + r.user_id,
      byType: /dealer|customer/i.test(type) ? 'customer' : /sales/i.test(type) ? 'agent' : /admin/i.test(type) ? 'office' : type || '?',
      // A cancelled order says so: the portal leaves its workflow stage at where it stopped ("pick pending", 19 Nov).
      stage: /cancel/i.test(String(r.status || '')) ? 'CANCELLED' : clean(String(r.workflow_stage || r.status || '').replace(/_/g, ' '), 40),
      status: String(r.status || ''),
      at: r.order_date,
    });
  }
  return { rows };
}

async function build(now = new Date()) {
  const d = periodOf(now);
  periodYmd = d.ymd;
  // EACH SLOW READ TIMED, AND HELD TO A LIMIT (19 Nov: the 19:00 PDF was still being made at 19:10).
  const t0 = Date.now();
  const data = await require('./dashboardData').buildLive();
  store.log('report', `daily sales report: bot data read in ${Math.round((Date.now() - t0) / 1000)} s`);
  const nm = namer();

  const created = (data.customers || []).filter((c) => c.status === 'created' && inDay(c.decidedAt || c.requestedAt, d));
  const botOrders = (data.orders || []).filter((o) => inDay(o.at, d));
  // An order's out-of-stock part booked as an advance order (ORD-…-ADV) is in the advance section, not here.
  const placed = botOrders.filter((o) => o.status === 'placed' && !/-ADV$/i.test(o.id));
  const adv = (data.advance || []).filter((a) => inDay(a.decidedAt || a.at, d));
  const advBooked = adv.filter((a) => a.status === 'booked');
  const discounts = (data.discounts || []).filter((x) => inDay(x.requestedAt, d));
  const cns = (data.creditNotes || []).filter((x) => x.status === 'issued' && inDay(x.issuedAt || x.decidedAt, d));
  const lossRows = (data.loss || []).filter((x) => inDay(x.decidedAt || x.at, d));

  const botIds = new Set();
  for (const o of data.orders || []) for (const so of String(o.portalOrder || '').split(/[\s,/]+/).filter(Boolean)) botIds.add(so);
  for (const a of data.advance || []) for (const so of String(a.portalOrder || '').split(/[\s,/]+/).filter(Boolean)) botIds.add(so);
  const t1 = Date.now();
  const PORTAL_MS = 4 * 60 * 1000;
  let limit = null;
  const portal = await Promise.race([
    portalOrdersOf(d, botIds),
    new Promise((ok) => {
      limit = setTimeout(() => ok({ rows: [], error: 'the Dealer Portal did not answer in time' }), PORTAL_MS);
    }),
  ]);
  clearTimeout(limit);
  store.log('report', `daily sales report: portal orders ${portal.error ? 'NOT read (' + portal.error + ')' : portal.rows.length + ' read'} in ${Math.round((Date.now() - t1) / 1000)} s`);

  // Agent-wise.
  const agents = new Map();
  const ag = (name) => {
    const k = agentName(name) || '—';
    if (!agents.has(k)) agents.set(k, { name: k, customers: 0, botOrders: 0, portalOrders: 0, value: 0, advance: 0, discounts: 0 });
    return agents.get(k);
  };
  for (const c of created) if (c.openedBy && !/^customer\b/i.test(c.openedBy)) ag(c.openedBy).customers++;
  for (const o of placed) {
    if (/^customer$/i.test(o.placedBy || '')) continue;
    const a = ag(o.placedBy);
    a.botOrders++;
    a.value += num(o.amount);
  }
  for (const o of portal.rows) {
    if (o.byType === 'customer' || isCancelled(o)) continue;
    // Punched in the office for a customer: counted for the customer's agent; with no agent, for the office.
    const a = ag(o.byType === 'agent' ? o.by : nm.agentOfAccount(o.buyerId) || 'Office (' + o.by + ')');
    a.portalOrders++;
    a.value += o.amount;
  }
  for (const x of advBooked) if (x.offeredBy) ag(x.offeredBy).advance++;
  for (const x of discounts) if (x.createdBy) ag(x.createdBy).discounts++;

  // Customers on their own.
  const selfOrders = [
    ...placed.filter((o) => /^customer$/i.test(o.placedBy || '')).map((o) => ({ customer: o.customer, id: o.portalOrder || o.id, amount: num(o.amount), via: 'WhatsApp bot', at: o.at })),
    ...portal.rows.filter((o) => o.byType === 'customer' && !isCancelled(o)).map((o) => ({ customer: o.customer, id: o.id + (o.so ? ' / SO ' + o.so : ''), amount: o.amount, via: 'Dealer Portal', at: o.at })),
  ];

  // Lost sales.
  const lost = [];
  for (const o of botOrders.filter((x) => /refused|rejected|cancelled/.test(x.status))) {
    const why = /credit/i.test(o.note || '') ? 'Credit block' : /cancel/.test(o.status) ? 'Cancelled on portal' : /refused/.test(o.status) ? 'Refused by portal' + (o.note ? ' — ' + clean(String(o.note).replace(/^portal:\s*/i, ''), 50) : '') : 'Rejected' + (o.rejectedBy ? ' by ' + agentName(o.rejectedBy) : '');
    lost.push({ customer: o.customer, ref: o.id, amount: num(o.amount), why, kind: /credit/i.test(why) ? 'credit' : 'other' });
  }
  for (const a of adv.filter((x) => /refused|rejected|declined|no vendor/.test(x.status))) lost.push({ customer: a.customer, ref: a.id, amount: num(a.offer && a.offer.total), why: 'Advance order ' + a.status, kind: 'advance' });
  for (const x of lossRows.filter((r) => /reject/.test(String(r.status)))) lost.push({ customer: x.customer, ref: x.id, amount: num(x.sellValue), why: 'Loss billing rejected', kind: 'loss' });
  for (const o of portal.rows.filter((r) => /cancel/i.test(r.status))) lost.push({ customer: o.customer, ref: o.id, amount: o.amount, why: 'Cancelled on portal', kind: 'other' });

  // Part enquiries.
  const inq = ((store.load() || {}).inquiries || []).filter((r) => inDay(r.at, d));
  const enqBy = new Map();
  const notIn = new Map();
  for (const r of inq) {
    const who = nm.customer(r.customer, r.chatId) || (nm.staff(r.customer) ? nm.staff(r.customer) + ' (agent)' : r.customer ? '+' + r.customer : '—');
    enqBy.set(who, (enqBy.get(who) || 0) + 1);
    if (r.outcome === 'na' || r.outcome === 'partial') {
      const k = r.key || r.partNo || r.item;
      const e = notIn.get(k) || { part: r.partNo || r.item, name: r.partName || '', qty: 0, times: 0, who: new Set() };
      e.qty += Number(r.qty) || 1;
      e.times++;
      e.who.add(who);
      if (!e.name && r.partName) e.name = r.partName;
      notIn.set(k, e);
    }
  }

  const sum = (list, f) => list.reduce((s, x) => s + f(x), 0);
  const glance = {
    customers: created.length,
    botOrders: placed.length,
    botValue: sum(placed, (o) => num(o.amount)),
    portalOrders: portal.rows.filter((o) => !isCancelled(o)).length,
    portalValue: sum(portal.rows.filter((o) => !isCancelled(o)), (o) => o.amount),
    portalCancelled: portal.rows.filter(isCancelled).length,
    advance: advBooked.length,
    discounts: discounts.length,
    lost: lost.length,
    lostValue: sum(lost, (x) => x.amount),
    creditBlock: lost.filter((x) => x.kind === 'credit').length,
    cn: cns.length,
    cnValue: sum(cns, (x) => num(x.amount)),
    enquiries: inq.length,
    notInStock: notIn.size,
  };
  return { ymd: d.ymd, period: d.label, glance, agents: [...agents.values()].sort((a, b) => b.value - a.value || b.customers - a.customers), created, placed, portal, selfOrders, advBooked, adv, discounts, lost, cns, inq, enqBy, notIn };
}

// The WhatsApp caption: the day in five lines.
function summary(r) {
  const g = r.glance;
  return [
    `📊 *Daily report — ${r.period || r.ymd.split('-').reverse().join('/')}*`,
    `New customers: ${g.customers} · Bot orders: ${g.botOrders} (${inr(g.botValue)}) · Portal orders: ${g.portalOrders} (${inr(g.portalValue)})`,
    `Advance orders: ${g.advance} · Discounts asked: ${g.discounts}`,
    `Lost sales: ${g.lost} (${inr(g.lostValue)})${g.creditBlock ? ` — ${g.creditBlock} credit block` : ''} · Credit notes: ${g.cn} (${inr(g.cnValue)})`,
    `Part enquiries: ${g.enquiries} · Not in stock: ${g.notInStock} part(s)`,
  ].join('\n');
}

function section(doc, title, count) {
  if (doc.y > doc.page.height - 120) doc.addPage();
  doc.moveDown(0.5);
  doc.font('Helvetica-Bold').fontSize(11).fillColor('#1f3a5f').text(`${title}${count != null ? ` (${count})` : ''}`);
  doc.fillColor('#000').moveDown(0.2);
}
const none = (doc, what) => doc.font('Helvetica-Oblique').fontSize(8.5).fillColor('#666').text(what || 'None in this period.').fillColor('#000').font('Helvetica');

async function pdf(r) {
  periodYmd = r.ymd;
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30, info: { Title: `Daily report — ${r.ymd}` } });
  heading(doc, 'DAILY SALES REPORT', (r.period || r.ymd.split('-').reverse().join('/')) + ' — bot, Dealer Portal and advance orders');
  const g = r.glance;

  // 1. The day at a glance — two rows of boxes.
  const boxes = [
    ['New customers', String(g.customers)],
    ['Bot orders', `${g.botOrders} · ${inr(g.botValue)}`],
    ['Portal orders', `${g.portalOrders} · ${inr(g.portalValue)}`],
    ['Advance orders', String(g.advance)],
    ['Discounts asked', String(g.discounts)],
    ['Lost sales', `${g.lost} · ${inr(g.lostValue)}`],
    ['Credit notes', `${g.cn} · ${inr(g.cnValue)}`],
    ['Part enquiries', `${g.enquiries} · ${g.notInStock} not in stock`],
  ];
  const x0 = doc.page.margins.left;
  const w = (doc.page.width - doc.page.margins.left - doc.page.margins.right - 21) / 4;
  let y = doc.y + 4;
  boxes.forEach(([label, value], i) => {
    const x = x0 + (i % 4) * (w + 7);
    if (i === 4) y += 44;
    doc.roundedRect(x, y, w, 38, 4).fill(i === 5 ? '#fdecec' : '#eef3fa');
    doc.fillColor('#555').font('Helvetica').fontSize(8).text(label.toUpperCase(), x + 8, y + 6, { width: w - 16 });
    doc.fillColor('#000').font('Helvetica-Bold').fontSize(11.5).text(value, x + 8, y + 18, { width: w - 16 });
  });
  doc.x = x0;
  doc.y = y + 48;

  // 2. Agent-wise.
  section(doc, '1. Agent-wise', r.agents.length);
  if (!r.agents.length) none(doc);
  else
    table(
      doc,
      [
        { label: 'Agent', width: 210 },
        { label: 'Customers created', width: 90, align: 'right' },
        { label: 'Orders (bot)', width: 80, align: 'right' },
        { label: 'Orders (portal)', width: 85, align: 'right' },
        { label: 'Order value', width: 105, align: 'right' },
        { label: 'Advance orders', width: 85, align: 'right' },
        { label: 'Discounts asked', width: 90, align: 'right' },
      ],
      [
        ...r.agents.map((a) => [a.name, a.customers || '', a.botOrders || '', a.portalOrders || '', a.value ? inr(a.value) : '', a.advance || '', a.discounts || '']),
        Object.assign(['Total', sumOf(r.agents, 'customers'), sumOf(r.agents, 'botOrders'), sumOf(r.agents, 'portalOrders'), inr(sumOf(r.agents, 'value')), sumOf(r.agents, 'advance'), sumOf(r.agents, 'discounts')], { bold: true }),
      ],
      { fontSize: 8.5 },
    );

  // 3. Customers created.
  section(doc, '2. Customers created', r.created.length);
  if (!r.created.length) none(doc);
  else
    table(
      doc,
      [
        { label: 'Time', width: 62 },
        { label: 'Customer', width: 178 },
        { label: 'Mobile', width: 85 },
        { label: 'City / branch', width: 150 },
        { label: 'Opened by', width: 150 },
        { label: 'Approved by', width: 120 },
      ],
      r.created.map((c) => [time(c.decidedAt || c.requestedAt), clean(c.customer, 50), c.phone ? '+' + ten(c.phone).replace(/^(\d{5})/, '$1 ') : '', clean([String(c.address || '').split(',').slice(-2, -1)[0], c.homeBranch].filter(Boolean).join(' · '), 40), (/^customer/i.test(c.openedBy || '') ? '' : agentName(c.openedBy)) || 'Customer (self)', agentName(c.approvedBy)]),
    );

  // 4. Bot orders.
  section(doc, '3. Orders punched by the bot', r.placed.length);
  if (!r.placed.length) none(doc);
  else
    table(
      doc,
      [
        { label: 'Time', width: 62 },
        { label: 'Order', width: 70 },
        { label: 'Portal order / SO', width: 110 },
        { label: 'Customer', width: 208 },
        { label: 'Punched by', width: 150 },
        { label: 'Amount', width: 100, align: 'right' },
      ],
      [...r.placed.map((o) => [time(o.at), o.id, clean(o.portalOrder, 30), clean(o.customer, 55), agentName(o.placedBy), inr(o.amount)]), Object.assign(['', '', '', '', 'Total', inr(sumOf(r.placed, 'amount'))], { bold: true })],
    );

  // 5. Portal orders.
  // Open orders first, the cancelled ones under them; the total is of the open ones only, the same as the box at the top.
  const pRows = [...r.portal.rows.filter((o) => !isCancelled(o)), ...r.portal.rows.filter(isCancelled)];
  const pOpen = pRows.filter((o) => !isCancelled(o));
  const pCan = pRows.length - pOpen.length;
  section(doc, '4. Orders punched on the Dealer Portal (not by the bot)', pOpen.length + (pCan ? ` + ${pCan} cancelled` : ''));
  if (r.portal.error) none(doc, 'The Dealer Portal order list could not be read: ' + r.portal.error);
  else if (!pRows.length) none(doc);
  else
    table(
      doc,
      [
        { label: 'Time', width: 62 },
        { label: 'Order', width: 50 },
        { label: 'SO', width: 60 },
        { label: 'Customer', width: 200 },
        { label: 'Punched by', width: 150 },
        { label: 'Stage', width: 150 },
        { label: 'Amount', width: 100, align: 'right' },
      ],
      [...pRows.map((o) => [time(o.at), o.id, o.so, o.customer, `${o.by} (${o.byType})`, o.stage, isCancelled(o) ? '(' + inr(o.amount) + ')' : inr(o.amount)]), Object.assign(['', '', '', '', '', 'Total (not cancelled)', inr(sumOf(pOpen, 'amount'))], { bold: true })],
    );

  // 6. Customers on their own.
  section(doc, '5. Customers who ordered on their own', r.selfOrders.length);
  if (!r.selfOrders.length) none(doc);
  else
    table(
      doc,
      [
        { label: 'Time', width: 62 },
        { label: 'Customer', width: 258 },
        { label: 'Order / SO', width: 170 },
        { label: 'Via', width: 110 },
        { label: 'Amount', width: 100, align: 'right' },
      ],
      r.selfOrders.map((o) => [time(o.at), clean(o.customer, 60), clean(o.id, 40), o.via, inr(o.amount)]),
    );

  // 7. Advance orders.
  section(doc, '6. Advance orders', r.adv.length);
  if (!r.adv.length) none(doc);
  else
    table(
      doc,
      [
        { label: 'Time', width: 62 },
        { label: 'Ref', width: 90 },
        { label: 'Portal order / SO', width: 110 },
        { label: 'Customer', width: 218 },
        { label: 'By', width: 130 },
        { label: 'Status', width: 120 },
      ],
      r.adv.map((a) => [time(a.decidedAt || a.at), a.id, clean(a.portalOrder, 30), clean(a.customer, 55), agentName(a.offeredBy), a.status]),
    );

  // 8. Discounts.
  section(doc, '7. Discounts asked', r.discounts.length);
  if (!r.discounts.length) none(doc);
  else
    table(
      doc,
      [
        { label: 'Time', width: 62 },
        { label: 'Ref', width: 70 },
        { label: 'Customer', width: 188 },
        { label: 'Discount', width: 230 },
        { label: 'By', width: 110 },
        { label: 'Status', width: 120 },
      ],
      r.discounts.map((x) => [time(x.requestedAt), x.id, clean(x.customer, 50), clean(x.asked, 70), agentName(x.createdBy), clean(x.status, 30)]),
    );

  // 9. Lost sales.
  section(doc, '8. Lost sales', r.lost.length);
  if (!r.lost.length) none(doc, 'No order lost today.');
  else
    table(
      doc,
      [
        { label: 'Ref', width: 90 },
        { label: 'Customer', width: 250 },
        { label: 'Why', width: 300 },
        { label: 'Amount', width: 100, align: 'right' },
      ],
      [...r.lost.map((x) => [x.ref, clean(x.customer, 55), x.why, x.amount ? inr(x.amount) : '']), Object.assign(['', '', 'Total', inr(sumOf(r.lost, 'amount'))], { bold: true })],
    );
  doc.moveDown(0.3);
  doc.font('Helvetica-Bold').fontSize(9).text(`Credit notes issued (${r.cns.length})`);
  if (!r.cns.length) none(doc);
  else
    table(
      doc,
      [
        { label: 'CN', width: 90 },
        { label: 'Customer', width: 250 },
        { label: 'Reason', width: 300 },
        { label: 'Amount', width: 100, align: 'right' },
      ],
      r.cns.map((x) => [x.cnNumber || x.id, clean(x.customer, 55), clean(x.reason, 80), inr(x.amount)]),
    );

  // 10. Part enquiries.
  section(doc, '9. Part enquiries', r.inq.length);
  if (!r.inq.length) none(doc);
  else {
    const by = [...r.enqBy.entries()].sort((a, b) => b[1] - a[1]);
    doc.font('Helvetica').fontSize(8.5).text('By customer: ' + by.map(([who, n]) => `${who} (${n})`).join(' · '), { width: doc.page.width - 60 });
    doc.moveDown(0.3);
    doc.font('Helvetica-Bold').fontSize(9).text(`Not in stock (${r.notIn.size} part(s))`);
    if (!r.notIn.size) none(doc, 'Everything asked was in stock.');
    else
      table(
        doc,
        [
          { label: 'Part', width: 110 },
          { label: 'Name', width: 280 },
          { label: 'Qty asked', width: 70, align: 'right' },
          { label: 'Asked by', width: 280 },
        ],
        [...r.notIn.values()].sort((a, b) => b.who.size - a.who.size || b.qty - a.qty).map((e) => [e.part, partName(e.name), e.qty, [...e.who].join(', ')]),
      );
  }
  return toBuffer(doc);
}
function sumOf(list, k) {
  return list.reduce((s, x) => s + num(x[k]), 0);
}

// THE WEEK: parts asked for that we did not have.
function weekly(now = new Date()) {
  const since = now.getTime() - 7 * DAY;
  const nm = namer();
  const rows = ((store.load() || {}).inquiries || []).filter((r) => (Date.parse(r.at) || 0) >= since && (r.outcome === 'na' || r.outcome === 'partial'));
  const by = new Map();
  for (const r of rows) {
    const k = r.key || r.partNo || r.item;
    const who = nm.customer(r.customer, r.chatId) || (nm.staff(r.customer) ? nm.staff(r.customer) + ' (agent)' : r.customer ? '+' + r.customer : '—');
    const e = by.get(k) || { part: r.partNo || r.item, name: '', times: 0, qty: 0, who: new Set(), last: r.at };
    e.times++;
    e.qty += Number(r.qty) || 1;
    e.who.add(who);
    if (r.partName) e.name = r.partName;
    if (String(r.at) > String(e.last)) e.last = r.at;
    by.set(k, e);
  }
  const parts = [...by.values()].sort((a, b) => b.who.size - a.who.size || b.times - a.times || b.qty - a.qty);
  const from = new Date(since);
  return { from: dayOf(from).ymd, to: dayOf(now).ymd, enquiries: rows.length, parts };
}
async function weeklyPdf(w) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30, info: { Title: `Parts in demand — ${w.from} to ${w.to}` } });
  const d = (s) => s.split('-').reverse().join('/');
  heading(doc, 'PARTS IN DEMAND — OUT OF STOCK', `${d(w.from)} to ${d(w.to)} · ${w.parts.length} part(s) · ${w.enquiries} enquiry(ies) we could not fill`);
  if (!w.parts.length) none(doc, 'Every part asked for this week was in stock.');
  else
    table(
      doc,
      [
        { label: '#', width: 25, align: 'right' },
        { label: 'Part', width: 105 },
        { label: 'Name', width: 250 },
        { label: 'Times asked', width: 65, align: 'right' },
        { label: 'Qty asked', width: 60, align: 'right' },
        { label: 'Customers', width: 60, align: 'right' },
        { label: 'Asked by', width: 215 },
      ],
      w.parts.slice(0, 200).map((e, i) => [i + 1, e.part, partName(e.name), e.times, e.qty, e.who.size, clean([...e.who].join(', '), 160)]),
      { fontSize: 8 },
    );
  return toBuffer(doc);
}

// To Prateek Sir and Arun Sir: the PDF with the day in its caption.
async function sendTo(bot, label, ymd, file, buffer, caption, key) {
  const escalation = require('./escalation');
  // The numbers set on the dashboard (Approval categories → Report sending), else the server setting.
  const to = require('./reportRecipients').to(key);
  let sent = 0;
  for (const [phone, name] of Object.entries(to)) {
    try {
      // OUTSIDE THE 24-HOUR WINDOW, THE PDF IN A TEMPLATE (founder, 19 Nov: Arun Sir's 19:00 PDF failed, 131047 — he
      // had not written in 24 hours). REPORT_TEMPLATE (default "report_pdf": a DOCUMENT header, the body "Your {{1}}
      // for {{2}} is attached."). Until Meta approves it the send fails and the old way follows.
      const tpl = String(process.env.REPORT_TEMPLATE || 'report_pdf').trim();
      if (tpl && bot.transport.sendDocumentTemplate && escalation.windowOpen && !escalation.windowOpen(phone)) {
        try {
          const id = await bot.transport.sendDocumentTemplate(phone, tpl, 'en', buffer, file, [label.toLowerCase(), String(ymd).split('-').reverse().join('/')]);
          require('./reportLog').record(label, ymd, phone, name || null, 'sent', { ids: [id], detail: 'template ' + tpl });
          store.log('report', `${label} to ${name || phone}: outside the 24-hour window, sent in the ${tpl} template`);
          sent++;
          continue;
        } catch (e) {
          store.log('report', `${label} to ${name || phone}: ${tpl} template not sent (${String((e && e.message) || e).slice(0, 100)}) — the usual way`);
        }
      }
      await escalation.ensureWindow(bot.transport, phone, `${label} — file follows`);
      const id = await bot.transport.sendDocument(phone, buffer, file, 'application/pdf', caption);
      require('./reportLog').record(label, ymd, phone, name || null, 'sent', { ids: [id] });
      sent++;
    } catch (e) {
      store.log('report', `${label} to ${name || phone} failed: ` + String((e && e.message) || e).slice(0, 120));
      require('./reportLog').record(label, ymd, phone, name || null, 'failed');
    }
  }
  store.log('report', `${label} ${ymd} sent to ${sent} of ${Object.keys(to).length}`);
  return sent;
}
async function send(bot, now = new Date()) {
  const r = await build(now);
  const buf = await pdf(r);
  const sent = await sendTo(bot, 'Daily sales report', r.ymd, `Cartrends daily sales report ${r.ymd}.pdf`, buf, summary(r), 'daySales');
  return { ...r.glance, sent };
}
async function sendWeekly(bot, now = new Date()) {
  const w = weekly(now);
  const buf = await weeklyPdf(w);
  const top = w.parts.slice(0, 5).map((e, i) => `${i + 1}. ${e.part}${e.name ? ' — ' + partName(e.name).slice(0, 40) : ''} (${e.who.size} customer(s), ${e.qty} pcs)`).join('\n');
  const caption = `📦 *Parts in demand, out of stock* — ${w.from.split('-').reverse().join('/')} to ${w.to.split('-').reverse().join('/')}\n${w.parts.length} part(s), ${w.enquiries} enquiry(ies) we could not fill${top ? '\n\n' + top : ''}`;
  const sent = await sendTo(bot, 'Weekly parts in demand', w.to, `Cartrends parts in demand ${w.from} to ${w.to}.pdf`, buf, caption, 'weeklyDemand');
  return { parts: w.parts.length, enquiries: w.enquiries, sent };
}

module.exports = { build, pdf, summary, weekly, weeklyPdf, send, sendWeekly, _portalOrdersOf: portalOrdersOf, _sendTo: sendTo, _namer: namer };
