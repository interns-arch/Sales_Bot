'use strict';
// LOSS BILLING (founder, 30 Sep): "if customer has loss billing then send for
// approval to prateek sir ... when prateek sir approve the loss billing order
// only then punch the order to dealer portal".
//
// A line is a loss when what the customer pays for it, after their discount,
// is below what the part cost us. The portal's commercial-analyze keeps our
// cost on each allocation as `base_price` (never shown to a customer); the
// customer's `price` includes GST, so it is compared ex-GST unless
// LOSS_COST_INCLUDES_GST says the cost includes it too.
const config = require('../config');
const store = require('../store');

const round2 = (v) => Math.round(Number(v || 0) * 100) / 100;
const money = (v) => '₹' + Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const cfg = () => config.lossBilling || {};

function allocationsOf(l) {
  const raw = l && l._raw && typeof l._raw === 'object' ? l._raw : {};
  return Array.isArray(raw.dealers) ? raw.dealers : Array.isArray(raw.allocations) ? raw.allocations : [];
}

// Our cost for one piece: the allocations' base_price, weighted by the qty
// each gives (the highest when none says a qty). null when nobody says.
function costOf(l) {
  const raw = (l && l._raw) || {};
  const priced = allocationsOf(l).filter((a) => Number(a.base_price) > 0);
  if (priced.length) {
    const qty = priced.reduce((s, a) => s + (Number(a.qty) || 0), 0);
    if (qty > 0) return round2(priced.reduce((s, a) => s + Number(a.base_price) * (Number(a.qty) || 0), 0) / qty);
    return Math.max(...priced.map((a) => Number(a.base_price)));
  }
  if (Number(raw.base_price) > 0) return Number(raw.base_price);
  return null;
}

// What the customer pays for one piece, incl. GST, after their discount.
function sellOf(l) {
  const raw = (l && l._raw) || {};
  return Number(raw.discounted_unit_price) || Number(raw.price) || Number(l.rate) || null;
}

function taxOf(l) {
  const raw = (l && l._raw) || {};
  return Number(l.taxPercent) || Number(raw.tax_percent) || Number(raw.gst_percent) || Number(raw.gst_rate) || cfg().defaultTaxPercent || 18;
}

// -> { lines: [{ partNo, qty, sell, sellEx, cost, lossUnit, loss }], total } or null.
function check(lines) {
  const out = [];
  for (const l of lines || []) {
    const cost = costOf(l);
    const sell = sellOf(l);
    if (!cost || !sell) continue;
    const sellEx = cfg().costIncludesGst ? sell : round2(sell / (1 + taxOf(l) / 100));
    // Under cost + the portal's minimum margin (config.lossBilling.minMarginPercent).
    const floor = cost * (1 + (Number(cfg().minMarginPercent) || 0) / 100);
    if (sellEx >= floor - 0.005) continue;
    const qty = Number(l.qty) || 1;
    const raw = l._raw || {};
    out.push({ partNo: l.partNo || l.item, name: l.name || raw.part_name || raw.name || null, mrp: Number(l.mrp) || Number(raw.mrp) || null, branch: l.vendorName || raw.vendor_name || null, qty, sell: round2(sell), sellEx, cost: round2(cost), tax: taxOf(l), discount: Number(l.discountPercent) || Number(raw.discount_percent) || 0, lossUnit: round2(Math.max(0, cost - sellEx)), loss: round2(Math.max(0, cost - sellEx) * qty), floor: round2(floor), shortUnit: round2(floor - sellEx) });
  }
  return out.length ? { lines: out, total: round2(out.reduce((s, x) => s + x.loss, 0)) } : null;
}

// The lines about to be punched, priced the way the punch will price them
// (the customer's discount rules as the admin panel has them now).
async function checkOrder(order, lines) {
  if (cfg().enabled === false) return null;
  let priced = lines;
  try {
    const p = await require('../integrations/dealerPortal')._discountForPunch({ ...order, lines });
    if (p && Array.isArray(p.lines)) priced = p.lines;
  } catch (e) {
    store.log('orders', `${order.id}: loss check read the lines as quoted: ` + String((e && e.message) || e).slice(0, 80));
  }
  const loss = check(priced);
  if (loss) store.log('orders', `${order.id}: LOSS BILLING on ${loss.lines.length} line(s), ${money(loss.total)} below cost — ` + loss.lines.map((x) => `${x.partNo} sells ${money(x.sellEx)} ex-GST vs cost ${money(x.cost)}`).join('; '));
  return loss;
}

// WHO APPROVES, AND WHO IS TOLD (core/approvalRoutes, "Loss billing" on the dashboard): an order an agent punched
// for the customer -> "Agent order" (or that agent's own sub-category); the customer's own -> "Customer direct
// order". Without an order: everyone who approves loss billing.
const isSales = (p) => {
  const t = String(p || '').split('@')[0].replace(/\D/g, '');
  try { return t.length >= 10 && require('./salesOrder').isSalesPerson(t); } catch (_) { return false; }
};
function routeOf(order) {
  const routes = require('./approvalRoutes');
  if (!order) return { approvers: routes.approversOf('loss_billing'), notify: routes.notifyOf('loss_billing') };
  const agent = [order.punchedBy, order.chatId].find(isSales) || null;
  return routes.route('loss_billing', agent || order.requestedBy ? { sub: 'agent', agent } : { sub: 'customer' });
}
const approvers = (order) => {
  const r = routeOf(order).approvers;
  return Object.keys(r).length ? r : cfg().approvers || {};
};
const isApprover = (phone, order) => Boolean(approvers(order)[store.normPhone(phone)]);
const approverName = (phone) => approvers()[store.normPhone(phone)] || store.normPhone(phone);
const approverNames = (order) => Object.values(approvers(order)).join(' / ') || 'the Sales Head';
// Approved or rejected: a notice to the order's notify list, never to whoever decided. Never throws.
function tellDecision(sender, order, text, { except = [] } = {}) {
  const r = routeOf(order);
  return require('./approvalRoutes').tellDecision(sender, r, 'Loss billing decision', text, { except }).catch(() => 0);
}

// The lines, for the approver.
// FOR THE APPROVERS: everything the Dealer Portal shows for a line below cost (founder, 28 Nov: "prateek sir now see
// purchase cost mrp or everything which dealer portal show") — MRP, discount, the sale price with and without GST,
// our purchase cost, the margin, the minimum the portal allows, and what it comes to on this quantity.
function lossRows(loss) {
  const pct = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 + '%' : null);
  return loss.lines.map((x, i) => {
    const margin = x.marginPct != null ? Number(x.marginPct) : x.cost ? ((x.sellEx - x.cost) / x.cost) * 100 : null;
    const short = x.floor != null ? Math.max(0, round2(x.floor - x.sellEx)) : null;
    const name = x.name ? String(x.name).split('|')[0].trim().slice(0, 60) : null;
    return [
      `${i + 1}. *${x.partNo}* × ${x.qty}${name ? ` — ${name}` : ''}${x.branch ? ` · ${String(x.branch).replace(/\s*WAREHOUSE\s*$/i, '').replace(/\b\w+/g, (w) => w[0] + w.slice(1).toLowerCase())}` : ''}`,
      `   MRP ${x.mrp ? money(x.mrp) : '—'}${x.discount ? ` · discount ${x.discount}%` : ''}`,
      `   Sale ${money(x.sell)} incl. GST · ${money(x.sellEx)} ex-GST${x.tax ? ` (GST ${x.tax}%)` : ''}`,
      `   Purchase cost ${money(x.cost)} ex-GST · margin ${pct(margin) || '—'}`,
      x.floor != null ? `   Minimum allowed ${money(x.floor)} ex-GST (${cfg().minMarginPercent}% margin)` : null,
      x.loss > 0
        ? `   → *Loss ${money(x.lossUnit)}/pc, ${money(x.loss)} on ${x.qty}*`
        : short ? `   → *No loss on cost; ${money(short)}/pc (${money(round2(short * x.qty))} on ${x.qty}) below the minimum margin*` : null,
    ]
      .filter(Boolean)
      .join('\n');
  });
}
// The order's own line under the rows: what is at stake, said truly ("total loss ₹0" read as nothing being wrong).
function lossTotal(loss) {
  const short = round2((loss.lines || []).reduce((s, x) => s + (x.loss > 0 ? 0 : Math.max(0, (x.floor || 0) - x.sellEx) * x.qty), 0));
  if (loss.total > 0) return `Loss below purchase cost: *${money(loss.total)}*${short ? ` · below the minimum margin: ${money(short)} more` : ''}`;
  return `No loss on purchase cost · below the minimum margin by *${money(short)}*`;
}

// FOR OUR SALES TEAM: which parts, and the selling price — never our cost or
// margin (founder, 20 Oct: "sales bot should not show our cost price to sales
// member"). lossRows, with the cost, is for the approvers only.
// BELOW COST, OR ONLY BELOW THE MINIMUM MARGIN (founder, 9 Dec, ORD-2514 Khushi
// Motors Garrage: SERVO ECSTAR sold Rs.1,127.17 ex-GST on a cost of Rs.1,115.01 —
// 1.09% margin, under the portal's 2%, no loss — and the agent heard "Company ko
// loss hora hai"). null (not known) reads as a loss, as before.
function belowCost(loss) {
  if (!loss || !Array.isArray(loss.lines) || !loss.lines.length) return true;
  return loss.lines.some((x) => Number(x.lossUnit) > 0.005) || Number(loss.total) >= 0.01;
}
function partLine(loss) {
  return belowCost(loss)
    ? { en: 'The company makes a loss on this part', hi: 'Company ko loss hora hai is Part Pe' }
    : { en: 'This part is below the minimum margin (no loss on cost)', hi: 'Is part pe margin minimum se kam hai (cost se neeche nahi)' };
}

function agentRows(loss) {
  return ((loss && loss.lines) || []).map((x, i) => `${i + 1}. ${x.partNo} × ${x.qty} — ${money(x.sell)} incl. GST${x.discount ? ` (${x.discount}% off)` : ''}`);
}

module.exports = { belowCost, partLine, lossTotal, agentRows, check, checkOrder, costOf, sellOf, lossRows, money, isApprover, approverName, approverNames, approvers, routeOf, tellDecision };
