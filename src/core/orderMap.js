'use strict';
// THE BOT'S ORDER NUMBER AND THE DEALER PORTAL'S, KEPT TOGETHER (founder,
// 7 Oct: "bot must store on order punch bot order id and dealer portal order
// id both are mapped, and give dealer portal order id when customer/agent ask
// for").
//
// Every order the bot punches has two numbers: its own (ORD-1101, the cart,
// the approvals, "recall ORD-…") and the one the portal gives back (1689 —
// the bill, the challan, the signed bill, tracking). They are written
// together at the punch: on the order in data/state.json, as before, and as a
// row in the database table bot_order_map (created here when missing), with
// the Odoo SO, an advance order's number, the customer and who punched it.
//
// Before this, "ORD-1101" asked about by a customer was read as portal order
// 1101 — somebody else's order. Everything that takes an order number now
// goes through portalIdFor() first.
const store = require('../store');

const db = () => require('./kb/db');
let tableReady = false;

async function ensureTable() {
  if (tableReady) return true;
  const r = await db().query(
    `CREATE TABLE IF NOT EXISTS bot_order_map (
       bot_order_id         text PRIMARY KEY,
       portal_order_id      text NOT NULL,
       unallocated_order_id text,
       odoo_so              text,
       account_id           bigint,
       customer_name        text,
       chat_id              text,
       punched_by           text,
       punched_at           timestamptz NOT NULL DEFAULT now()
     );
     CREATE INDEX IF NOT EXISTS bot_order_map_portal ON bot_order_map (portal_order_id);`,
    undefined,
    null,
  );
  tableReady = Boolean(r);
  return tableReady;
}

const BOT_ID = /\bORD-[A-Z0-9]{2,}\b/i;
const botIdIn = (text) => {
  const m = String(text || '').match(BOT_ID);
  return m ? m[0].toUpperCase() : null;
};

// The pair, from the order the bot keeps. -> { botOrderId, portalOrderId, … } | null
function fromStore(pred) {
  const o = store.orders().find((x) => x && x.soNumber && pred(x));
  if (!o) return null;
  const pc = o.portalCustomer || {};
  return {
    botOrderId: o.id,
    portalOrderId: String(o.soNumber),
    unallocatedOrderId: (o.placed && o.placed[0] && o.placed[0].unallocatedOrderId) || null,
    odooSo: (o.placed && o.placed[0] && o.placed[0].odooSoName) || null,
    accountId: pc.buyerId || null,
    customer: pc.name || (o.customer && typeof o.customer === 'object' ? o.customer.name : o.customer) || null,
    punchedAt: o.confirmedAt || null,
  };
}

// Written at the punch (core/orders.confirm). Never throws: the order is in.
async function record(order) {
  if (!order || !order.soNumber) return false;
  const p = (order.placed && order.placed[0]) || {};
  const pc = order.portalCustomer || {};
  store.log('orders', `${order.id} = portal order ${order.soNumber}${p.odooSoName ? ' (Odoo SO ' + p.odooSoName + ')' : ''}`);
  if (!db().configured()) return true;
  try {
    if (!(await ensureTable())) return false;
    const r = await db().query(
      `INSERT INTO bot_order_map (bot_order_id, portal_order_id, unallocated_order_id, odoo_so, account_id, customer_name, chat_id, punched_by, punched_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::timestamptz, now()))
       ON CONFLICT (bot_order_id) DO UPDATE SET portal_order_id = EXCLUDED.portal_order_id, unallocated_order_id = EXCLUDED.unallocated_order_id, odoo_so = EXCLUDED.odoo_so`,
      [order.id, String(order.soNumber), p.unallocatedOrderId ? String(p.unallocatedOrderId) : null, p.odooSoName || null, pc.buyerId || null, pc.name || null, order.chatId || null, order.punchedBy || null, order.confirmedAt || null],
      null,
    );
    return Boolean(r);
  } catch (e) {
    store.log('orders', `${order.id}: order map not written to the database: ${String((e && e.message) || e).slice(0, 100)}`);
    return false;
  }
}

async function fromDb(column, value) {
  if (!db().configured() || !(await ensureTable())) return null;
  const r = await db().query(`SELECT * FROM bot_order_map WHERE ${column} = $1 LIMIT 1`, [String(value)], null);
  const x = r && r.rows && r.rows[0];
  return x
    ? { botOrderId: x.bot_order_id, portalOrderId: String(x.portal_order_id), unallocatedOrderId: x.unallocated_order_id || null, odooSo: x.odoo_so || null, accountId: x.account_id ? Number(x.account_id) : null, customer: x.customer_name || null, punchedAt: x.punched_at ? new Date(x.punched_at).toISOString() : null }
    : null;
}

// "ORD-1101" -> its pair; null when the bot never punched it.
async function byBotId(botOrderId) {
  const id = String(botOrderId || '').toUpperCase();
  if (!id) return null;
  return fromStore((o) => String(o.id).toUpperCase() === id) || (await fromDb('bot_order_id', id));
}
// 1689 -> its pair (the bot's ORD- number), or null for an order not punched by the bot.
async function byPortalId(portalOrderId) {
  const id = String(portalOrderId || '').replace(/\D/g, '');
  if (!id) return null;
  return fromStore((o) => String(o.soNumber).replace(/\D/g, '') === id) || (await fromDb('portal_order_id', id));
}

// Any order number as written — "ORD-1101" or "1689" — as the PORTAL's number.
// -> { portalOrderId, botOrderId } ; portalOrderId null for an ORD- the bot has
// not punched (still a cart, held for payment, waiting for approval).
async function portalIdFor(text) {
  const bot = botIdIn(text);
  if (bot) {
    const pair = await byBotId(bot);
    const o = store.orders().find((x) => String(x.id).toUpperCase() === bot);
    return { portalOrderId: pair ? pair.portalOrderId : null, botOrderId: bot, status: o ? o.status : null };
  }
  const n = String(text || '').replace(/\D/g, '');
  return { portalOrderId: n || null, botOrderId: n ? ((await byPortalId(n)) || {}).botOrderId || null : null };
}

// A CUSTOMER'S ORDERS THE PORTAL DOES NOT HAVE YET (founder, 7 Oct: "agent
// or customer dont remember ORD-1083 code so if he want the detail bot must
// told them about the order with full information"): held for payment,
// waiting for an OK, a cart with lines, parts offered with an ETA. Found by
// the account, else by the name, else by the chat.
const OPEN = ['draft', 'awaitingPayment', 'approval', 'eta-offered'];
function openFor({ buyerId = null, name = null, chatId = null } = {}) {
  const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  return store
    .orders()
    .filter((o) => o && OPEN.includes(o.status) && !o.soNumber && (o.lines || []).length)
    .filter((o) => {
      const pc = o.portalCustomer || {};
      if (buyerId && pc.buyerId) return Number(pc.buyerId) === Number(buyerId);
      if (name && pc.name) return same(pc.name, name);
      return chatId && o.chatId === chatId;
    })
    .slice(-5);
}
const cleanName = (l) =>
  String(l.name || l.partName || (l._raw && l._raw.part_name) || '')
    .split('|')
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(', ');
// What an order not on the portal waits on, in words. -> [en, hi]
function stageOf(o) {
  if (o.status === 'awaitingPayment') return ['held for payment', 'payment ke liye ruka hai'];
  if (o.status === 'approval')
    return o.approvalKind === 'self'
      ? ['waiting for the customer/agent to reply OK', 'customer/agent ke OK ka intezaar']
      : o.approvalKind === 'loss'
        ? ['waiting for the final check', 'final check ka intezaar']
        : ["waiting for the Sales Head's OK", 'Sales Head ke OK ka intezaar'];
  if (o.status === 'eta-offered') return ['parts on order, ETA offered', 'parts on order, ETA bheja hai'];
  if (o.status === 'draft') return ['a cart, not confirmed yet', 'cart hai, abhi confirm nahi hua'];
  return [o.status, o.status];
}
// One such order, in full: its number, what it waits on, who, when, every line.
function ownOrderText(o, t, { internal = true } = {}) {
  const rs = (v) => '₹' + Math.round(Number(v) || 0).toLocaleString('en-IN');
  const st = stageOf(o);
  const when = o.createdAt ? new Date(o.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' }) : null;
  const lines = (o.lines || []).map((l, i) => {
    const rate = Number(l.rate) || Number(l.price) || Number(l.mrp) || 0;
    const have = Number(l.available) || 0;
    const stock = l.source === 'unidentified' || l.source === 'unknown' ? t('not on the portal', 'portal pe nahi') : have >= l.qty ? t('in stock', 'stock mein') : have > 0 ? t(`only ${have} in stock`, `sirf ${have} stock mein`) : t('on order', 'on order');
    const nm = cleanName(l);
    return `   ${i + 1}. ${l.partNo || l.item}${nm ? ' — ' + nm : ''} × ${l.qty}${rate ? ' @ ' + rs(rate) : ''} (${stock})`;
  });
  return [
    `*${o.id}*${when ? ' · ' + when : ''} · ${t(st[0], st[1])}${internal && o.requestedBy ? ' · ' + t('placed by ', 'lagaya: ') + o.requestedBy : ''}`,
    ...lines,
  ].join('\n');
}
// For the customer agent: the same, as facts.
function ownOrderFacts(o) {
  return {
    botOrderId: o.id,
    onPortal: false,
    waitingOn: stageOf(o)[0],
    made: o.createdAt || null,
    lines: (o.lines || []).map((l) => ({ partNo: l.partNo || l.item, name: cleanName(l) || null, qty: l.qty, rate: Number(l.rate) || Number(l.price) || Number(l.mrp) || null, inStock: (Number(l.available) || 0) >= l.qty })),
  };
}

module.exports = { record, byBotId, byPortalId, portalIdFor, botIdIn, openFor, ownOrderText, ownOrderFacts, cleanName };
