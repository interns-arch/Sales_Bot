'use strict';
// AN AGENT WORKS ON THEIR OWN CUSTOMERS (founder, 5 Oct): "An agent sees and
// acts on only the customers mapped to them on the portal. Admins (Prateek
// Sir, Anik Sir, Shubham Maurya), Arun Sir and the accounts team still see
// everyone. A customer with no agent on the portal any agent/sales head/admin
// can see them."
//
// WHO IS AN AGENT: a WhatsApp number that is the number in an agent's portal
// ledger group ("Agent Jagdish- 8700390286"), or that AGENT_WHATSAPP points
// that group number at (core/agentMap, config.agentWhatsapp). Anyone else on
// the desk — the sales team who are no portal agent, the approvers — is not
// limited by this.
//
// HOW: every desk message runs inside run(m.from, …). The customer searches
// (salesOrder.findCustomers / findByKey / findCustomersFuzzy, the credit note
// form) pass their rows through filter(): another agent's customers are left
// out, and when the ONLY customers found are another agent's, NotYours is
// thrown — so "not found, open a new account?" is never said about a
// customer who exists. customerBot.handleMessage answers it. The requests by
// order number (signed bill, challan, bill, status, track) check the order's
// customer with checkOrder().
const { AsyncLocalStorage } = require('async_hooks');
const config = require('../config');
const store = require('../store');
const agentMap = require('./agentMap');

const als = new AsyncLocalStorage();
const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);

function run(phone, fn) {
  return als.run({ phone: store.normPhone(phone) || null }, fn);
}
function viewer() {
  const s = als.getStore();
  return (s && s.phone) || null;
}

// Sees every customer: admins, the Sales Heads (account, credit note and
// order approvers), the accounts team, the discount approvers.
function allSeeing(phone) {
  const p = store.normPhone(phone);
  if (!p) return false;
  const c = config.creation || {};
  const keys = (o) => Object.keys(o || {}).map((x) => store.normPhone(x));
  if ((config.adminNumbers || []).includes(p)) return true;
  if (keys(c.approvers).includes(p) || keys(c.accountApprovers).includes(p) || keys(c.discountApprovers).includes(p)) return true;
  if (keys(config.creditNoteApprovers).includes(p)) return true;
  try {
    if (require('./payments').isAccountant(p)) return true;
  } catch (_) {
    /* no accounts team configured */
  }
  return false;
}

// The portal group numbers (last 10 digits) this WhatsApp number answers for.
function agentKeysOf(phone) {
  const p = store.normPhone(phone);
  const out = new Set();
  if (!p) return out;
  const m = agentMap.load();
  if (!m || !m.byAccount) return out;
  const fix = config.agentWhatsapp || {};
  for (const e of Object.values(m.byAccount)) {
    if (!e || !e.agentPhone) continue;
    const k = last10(e.agentPhone);
    const wa = store.normPhone(fix[k] || e.agentPhone);
    if (wa === p) out.add(k);
  }
  return out;
}

// One of our own on the desk: the sales team, the staff name list.
function onDesk(p) {
  const c = config.creation || {};
  return (config.salesTeamNumbers || []).includes(p) || Object.keys(c.team || {}).map((x) => store.normPhone(x)).includes(p);
}

// Limited by this at all? A portal agent on the desk who is not one of the
// all-seeing. A number writing as a customer (its own orders, its own bills)
// is never limited by it.
function limited(phone) {
  const p = phone === undefined ? viewer() : store.normPhone(phone);
  if (!p || allSeeing(p) || !onDesk(p)) return null;
  const keys = agentKeysOf(p);
  return keys.size ? keys : null;
}

// Whose customer a row is: the portal's own group on it, else the map.
function ownerOf(row) {
  if (!row) return null;
  if (row.group_name != null) {
    const g = agentMap.parseGroup(row.group_name);
    if (g.agent) return g;
    if (row.group_name) return null; // "Sundry Debtors": nobody's
  }
  const id = row.id || row.accountId || row.buyerId || row.selected_buyer_id;
  const e = (id != null && agentMap.forAccount(id)) || (row.odoo_partner_id != null && agentMap.forPartner(row.odoo_partner_id)) || null;
  return e && e.agent ? e : null;
}

function mayAct(row, phone) {
  const keys = limited(phone);
  if (!keys) return true;
  const o = ownerOf(row);
  if (!o || !o.agentPhone) return true; // no agent on the portal: anyone's
  return keys.has(last10(o.agentPhone));
}

class NotYours extends Error {
  constructor(hidden) {
    super('customer belongs to another agent');
    this.notYours = true;
    this.hidden = hidden || [];
  }
}

// The rows this viewer may see. Throws NotYours when there were some and
// every one is another agent's.
function filter(rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!limited()) return list;
  const kept = list.filter((r) => mayAct(r));
  if (list.length && !kept.length) {
    const hidden = list.map((r) => ({ name: r.name || r.customer_name || null, agent: (ownerOf(r) || {}).agent || null }));
    store.log('sales', `${viewer()}: ${list.length} customer(s) found belong to another agent — not shown (${hidden.map((h) => h.name + ' / ' + h.agent).join(', ').slice(0, 200)})`);
    throw new NotYours(hidden);
  }
  if (kept.length < list.length) store.log('sales', `${viewer()}: ${list.length - kept.length} other agent's customer(s) left out of the list`);
  return kept;
}

// For a `.catch(() => fallback)` around a search: NotYours is not swallowed.
const orElse = (fallback) => (e) => {
  if (e && e.notYours) throw e;
  return typeof fallback === 'function' ? fallback(e) : fallback;
};

// An order's customer, for the requests by order number. Throws NotYours.
async function checkOrder(orderId) {
  if (!limited()) return true;
  let o = null;
  try {
    o = await require('../integrations/dealerPortal').order(orderId);
  } catch (_) {
    return true; // the lookup itself says what went wrong
  }
  if (!o) return true;
  const id = o.buyer_id || o.selected_buyer_id || o.account_id || o.buyer_account_id || null;
  let rows = [];
  const e = id != null ? agentMap.forAccount(id) : null;
  if (e) rows = [{ ...e, group_name: undefined }];
  else {
    const name = String(o.customer_name || o.buyer_name || '').trim().toLowerCase();
    const m = agentMap.load();
    if (name && m && m.byAccount) rows = Object.values(m.byAccount).filter((x) => String(x.name || '').trim().toLowerCase() === name);
  }
  if (!rows.length) return true;
  filter(rows.map((r) => ({ id: r.id, name: r.name, accountId: r.id })));
  return true;
}

function notYoursText(e, t) {
  const h = (e && e.hidden) || [];
  const agents = [...new Set(h.map((x) => x.agent).filter(Boolean))];
  const who = agents.length ? agents.join(' / ') : null;
  return t(
    `This customer is mapped to ${who ? 'agent ' + who : 'another agent'} on the portal — you can only work on your own customers. Ask an admin if it should be yours.`,
    `Ye customer portal pe ${who ? 'agent ' + who : 'dusre agent'} ka hai — aap sirf apne customers ka kaam kar sakte hain. Aapka hona chahiye to admin se boliye.`,
  );
}

module.exports = { run, viewer, allSeeing, agentKeysOf, limited, ownerOf, mayAct, filter, orElse, checkOrder, NotYours, notYoursText };
