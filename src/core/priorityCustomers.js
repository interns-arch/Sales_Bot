'use strict';
// PRIORITY CUSTOMERS (founder, 17 Dec: "i want a tab on dashbaord where i can set customer priority i want top 100 list").
// A ranked list of at most 100 customers, set by hand on the dashboard (Priority customers): added by search, removed,
// dragged into order. Nothing else in the bot changes for them except one thing the founder chose: the admins
// (ADMIN_NUMBERS) are told at once when one of them
//   - has an order punched (core/orders.confirm), or
//   - writes something that is not a parts question — money, a return, a complaint — and is passed to a person
//     (core/escalation.create, reason NOT_A_PART).
// The notice goes to admins only (credit terms, staff names: nothing of that is in it). PRIORITY_ALERTS=off stops the
// notices; the list stays.
const config = require('../config');
const store = require('../store');

const MAX = 100;
let _bot = null;

const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const on = () => String(process.env.PRIORITY_ALERTS || 'on').trim().toLowerCase() !== 'off';

function root() {
  const st = store.load();
  if (!st.priorityCustomers || !Array.isArray(st.priorityCustomers.list)) st.priorityCustomers = { list: [] };
  return st.priorityCustomers;
}
const keyOf = (e) => (e.accountId ? 'a:' + e.accountId : 'p:' + ten(e.phone));

function list() {
  return root().list.map((e, i) => ({ ...e, rank: i + 1, key: keyOf(e) }));
}

// -> { ok, entry } | { error }
function add({ accountId, name, phone, city } = {}, by = 'dashboard') {
  const r = root();
  const id = accountId != null && String(accountId).trim() ? String(accountId).trim() : null;
  const p = ten(phone);
  if (!id && p.length !== 10) return { error: 'Pick a customer from the search, or enter a 10-digit mobile number.' };
  if (r.list.some((e) => (id && String(e.accountId || '') === id) || (p.length === 10 && ten(e.phone) === p))) return { error: 'This customer is already on the list.' };
  if (r.list.length >= MAX) return { error: `The list is full (${MAX}). Remove one first.` };
  const entry = { accountId: id, name: String(name || '').trim() || (p ? '+91 ' + p : 'Account ' + id), phone: p.length === 10 ? p : null, city: city || null, addedAt: new Date().toISOString(), by };
  r.list.push(entry);
  store.save();
  store.log('priority', `added #${r.list.length} ${entry.name} (${by})`);
  return { ok: true, entry: { ...entry, rank: r.list.length, key: keyOf(entry) } };
}

function remove(key, by = 'dashboard') {
  const r = root();
  const i = r.list.findIndex((e) => keyOf(e) === String(key));
  if (i < 0) return { error: 'This customer is not on the list any more.' };
  const [gone] = r.list.splice(i, 1);
  store.save();
  store.log('priority', `removed ${gone.name} (${by})`);
  return { ok: true };
}

// The keys given go first, in that order; the rest keep their order after them. Unknown keys are ignored.
function reorder(order, by = 'dashboard') {
  const r = root();
  if (!Array.isArray(order)) return { error: 'No order given.' };
  const byKey = new Map(r.list.map((e) => [keyOf(e), e]));
  const first = [];
  for (const k of order) {
    const e = byKey.get(String(k));
    if (e && !first.includes(e)) first.push(e);
  }
  r.list = [...first, ...r.list.filter((e) => !first.includes(e))];
  store.save();
  store.log('priority', `list reordered (${by})`);
  return { ok: true };
}

// The priority entry for a chat / phone / portal account, with its rank, or null.
function find({ phone, chatId, accountId } = {}) {
  const l = root().list;
  if (!l.length) return null;
  const id = accountId != null ? String(accountId) : '';
  const ps = [ten(phone), ten(String(chatId || '').split('@')[0])].filter((x) => x.length === 10);
  const i = l.findIndex((e) => (id && String(e.accountId || '') === id) || (e.phone && ps.includes(e.phone)));
  return i < 0 ? null : { ...l[i], rank: i + 1 };
}

async function tell(text) {
  if (!on() || !_bot || !_bot.transport) return 0;
  const fyi = require('./fyi');
  let reached = 0;
  for (const phone of [...new Set((config.adminNumbers || []).map((p) => store.normPhone(p)).filter(Boolean))]) {
    try {
      await fyi.toOne(_bot.transport, phone, 'Priority customer', text);
      reached++;
    } catch (e) {
      store.log('priority', `notice to ${phone} failed: ` + String((e && e.message) || e).slice(0, 100));
    }
  }
  return reached;
}

// After an order is punched. Never throws, never waited for.
function onOrder(order) {
  try {
    if (!order) return;
    const pc = order.portalCustomer || {};
    const p = find({ chatId: order.chatId, accountId: pc.buyerId || pc.accountId });
    if (!p) return;
    const lines = (order.lines || []).filter((l) => l.source !== 'unavailable').length;
    const text = `⭐ *Priority customer #${p.rank}: ${pc.name || p.name}* — order ${order.id} punched${order.soNumber ? ` (portal ${order.soNumber})` : ''}, ${lines} item${lines === 1 ? '' : 's'}.`;
    tell(text).then((n) => store.log('priority', `order ${order.id} of #${p.rank} ${p.name}: told ${n} admin(s)`)).catch(() => {});
  } catch (_) {
    /* a notice never touches the order */
  }
}

// A customer message passed to a person that is not a parts question (money, return, complaint).
function onHandoff({ chatId, customerPhone, item, customerName } = {}) {
  try {
    const p = find({ phone: customerPhone, chatId });
    if (!p) return;
    const said = String(item || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    const text = `⭐ *Priority customer #${p.rank}: ${customerName || p.name}* needs a person (not a parts question):\n_"${said}"_`;
    tell(text).then((n) => store.log('priority', `hand-off of #${p.rank} ${p.name}: told ${n} admin(s)`)).catch(() => {});
  } catch (_) {
    /* a notice never touches the hand-off */
  }
}

function start(bot) {
  _bot = bot;
}

module.exports = { MAX, list, add, remove, reorder, find, onOrder, onHandoff, start, _setBot: (b) => (_bot = b), _tell: tell };
