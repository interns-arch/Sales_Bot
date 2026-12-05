'use strict';
// BULK DISCOUNT — A PART-NUMBER DISCOUNT FOR EVERY CUSTOMER, SET ON THE DASHBOARD (founder, 19 Nov: "i want it on dashboard
// of super admin login where i can search part no. and select discount and also all other field i can set using
// dashboard. create a new tab in dashboard name bulk discount").
//
// The Dealer Portal's own discount rule with no customer (dealer_id null) — what its price-sheet rules are (1,544 such
// ITEM rules live on 19 Nov). One all-customer rule per part: when the part has one already, it is changed (PUT), not a
// second one made.
//
// THE SAME TWO STEPS AS A CUSTOMER'S DISCOUNT (founder, 19 Nov: "first approval goes to approver which is select ... it
// goes to approver whatsapp and when he approve on whatsapp then only goes on super admin for final approval"): Save on
// the dashboard files BLK-… and sends it on WhatsApp to the Universal discount approvers (Approval categories); their
// "OK BLK-…" writes the rule on the portal, where its Super Admin gives the final approval; "NO BLK-… reason" drops it.
// Kept in DATA_DIR/bulk-rules.json: [{ id, ruleId, partNo, value, ..., by, at, action }].
const fs = require('fs');
const path = require('path');
const store = require('../store');

const file = () => path.join(process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data'), 'bulk-rules.json');
const up = (s) => String(s || '').trim().toUpperCase();
const key = (s) => up(s).replace(/[^A-Z0-9]/g, '');
const numOrNull = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
let rows = null;
function read() {
  if (rows) return rows;
  try {
    rows = JSON.parse(fs.readFileSync(file(), 'utf8')).rules || [];
  } catch (_) {
    rows = [];
  }
  return rows;
}
function write() {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file() + '.tmp', JSON.stringify({ rules: rows }, null, 1));
  fs.renameSync(file() + '.tmp', file());
}

// Parts on the portal by number or name: [{ partNo, name, available, price }].
async function parts(q) {
  const t = String(q || '').trim();
  if (t.length < 3) return [];
  const r = await require('../integrations/dealerPortal').searchByName(t, 15);
  return (r && r.top) || [];
}

const ruleId = (r) => r.rule_id || r.id;
const brief = (r) => ({ ruleId: ruleId(r), name: r.rule_name || null, value: Number(r.discount_value), mode: r.discount_mode, status: r.approval_status, active: Boolean(r.is_active), from: r.valid_from || null, to: r.valid_to || null, minQty: r.min_qty, maxQty: r.max_qty, minAmount: r.min_amount, maxAmount: r.max_amount, priority: r.priority, by: r.requested_by_name || r.requested_by_username || null, dealerId: r.dealer_id });

// Every rule on this part: the all-customer ones, and how many customer ones.
async function rulesFor(partNo) {
  const k = key(partNo);
  if (!k) return { all: [], customers: [] };
  const list = await require('../integrations/dealerPortal').listDiscountRules();
  const mine = list.filter((r) => String(r.rule_type).toUpperCase() === 'ITEM' && key(r.part_no) === k);
  return {
    all: mine.filter((r) => r.dealer_id == null).map(brief).sort((a, b) => (b.active - a.active) || String(b.status).localeCompare(String(a.status))),
    customers: mine.filter((r) => r.dealer_id != null && r.is_active && r.approval_status !== 'REJECTED').map(brief),
  };
}

// The midnight-yesterday start the customer rules use (core/discountSetup): the portal compares valid_from in UTC.
function isoIst(d) {
  return new Date(d.getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 19);
}
function fromDate(ymd) {
  if (!ymd) {
    const d = new Date(Date.now() - 24 * 60 * 60 * 1000);
    return isoIst(d).slice(0, 10) + 'T00:00:00';
  }
  return String(ymd).slice(0, 10) + 'T00:00:00';
}
const toDate = (ymd) => (ymd ? String(ymd).slice(0, 10) + 'T23:59:59' : null);

// input: { partNo, partName, value, minQty, maxQty, minAmount, maxAmount, validFrom, validTo, priority, ruleName, active, replaceRuleId }
// -> { ok, rule } — a request waiting for its approvers (nothing on the portal yet).
async function save(input, { by = 'dashboard' } = {}) {
  const i = input || {};
  const partNo = up(i.partNo);
  const value = Number(i.value);
  if (!partNo) return { ok: false, why: 'Choose the part.' };
  if (!(value > 0 && value < 100)) return { ok: false, why: 'The discount is a percentage above 0 and below 100.' };
  const minQty = numOrNull(i.minQty) || 1;
  const maxQty = numOrNull(i.maxQty);
  const minAmount = numOrNull(i.minAmount);
  const maxAmount = numOrNull(i.maxAmount);
  if (maxQty != null && maxQty < minQty) return { ok: false, why: 'Max quantity is below the min quantity.' };
  if (minAmount != null && maxAmount != null && maxAmount < minAmount) return { ok: false, why: 'Max amount is below the min amount.' };
  if (i.validFrom && i.validTo && String(i.validTo) < String(i.validFrom)) return { ok: false, why: 'The end date is before the start date.' };
  const priority = numOrNull(i.priority) == null ? 100 : Math.round(numOrNull(i.priority));
  const name = String(i.ruleName || '').trim().slice(0, 120) || `All customers ${partNo} ${value}% (bulk, dashboard)`;
  const body = {
    rule_type: 'ITEM',
    part_no: partNo,
    brand: null,
    dealer_id: null,
    discount_mode: 'PERCENT',
    discount_value: value,
    min_qty: minQty,
    max_qty: maxQty,
    min_amount: minAmount,
    max_amount: maxAmount,
    is_active: i.active !== false,
    approval_status: 'PENDING',
    valid_from: fromDate(i.validFrom),
    valid_to: toDate(i.validTo),
    priority,
    rule_name: name,
    rule_metadata: { source: 'dashboard-bulk-discount', by, part_name: i.partName || null },
  };
  // One all-customer rule per part: the one there will be changed.
  const existing = await rulesFor(partNo).catch(() => ({ all: [] }));
  const same = (existing.all || []).find((r) => String(r.ruleId) === String(i.replaceRuleId)) || (existing.all || []).find((r) => r.active && r.status !== 'REJECTED');
  const open = read().find((r) => key(r.partNo) === key(partNo) && r.step === 'waiting for approval');
  if (open) return { ok: false, why: `${open.id} for ${partNo} (${open.value}%) is already waiting for approval — decide that one first.` };
  const rec = {
    id: 'BLK-' + store.nextSeq('bulkRule'),
    partNo, partName: i.partName || null, value, minQty, maxQty, minAmount, maxAmount, validFrom: body.valid_from, validTo: body.valid_to, priority, ruleName: name, active: body.is_active,
    by, at: new Date().toISOString(),
    step: 'waiting for approval',
    action: same ? 'change' : 'create',
    replaceRuleId: same ? same.ruleId : null,
    was: same ? `${same.value}%${same.status ? ' · ' + same.status : ''}` : null,
    body,
  };
  read().push(rec);
  write();
  // ON THE DASHBOARD'S DISCOUNTS TAB TOO (founder, 19 Nov: "this universal discount data also store in discount tab").
  require('./approvalLog').record({ kind: 'discount', id: rec.id, event: 'requested', by: by === 'dashboard' ? 'Super Admin (dashboard)' : by, customer: 'All customers', detail: `part ${partNo} ${value}% — universal (all customers)${same ? `, changes rule #${same.ruleId} (${rec.was})` : ''}` });
  store.log('discount', `${rec.id}: all-customer discount ${partNo} ${value}% asked from the ${by} — waiting for the Universal discount approvers`);
  return { ok: true, rule: rec };
}

// The approver's OK: the rule on the portal (created, or the part's one changed), for its Super Admin. -> { ok, rule } | { ok:false, why }
async function approve(id, who) {
  const rec = read().find((r) => r.id === String(id).toUpperCase());
  if (!rec) return { ok: false, why: 'not found' };
  if (rec.step !== 'waiting for approval') return { ok: false, why: `already ${rec.step}` };
  const portal = require('../integrations/dealerPortal');
  try {
    if (rec.replaceRuleId) {
      const { approval_status, ...change } = rec.body;
      await portal.updateDiscountRule(rec.replaceRuleId, change);
      rec.ruleId = rec.replaceRuleId;
    } else {
      const res = await portal.createAllCustomerRule(rec.body);
      rec.ruleId = (res && (res.rule_id || res.id || (res.data && (res.data.rule_id || res.data.id)))) || null;
    }
  } catch (e) {
    const why = String((e && e.message) || e).replace(/^Dealer Portal \S+ \S+ -> /, '').slice(0, 220);
    rec.portalError = why;
    write();
    store.log('discount', `${rec.id}: approved by ${who} but the portal did not take it — ${why}`);
    return { ok: false, why };
  }
  // With the Super Admin login set, approved on the portal at once on the WhatsApp OK (founder, 28 Nov).
  let live = false;
  if (rec.ruleId && portal.hasApprover()) {
    const r = await portal.approveDiscountRule({ rule_id: rec.ruleId, approval_status: 'PENDING' }).catch((e) => ({ approved: false, why: String((e && e.message) || e) }));
    live = Boolean(r.approved);
    store.log('discount', `${rec.id}: rule ${rec.ruleId} ${live ? 'approved on the portal with the Super Admin login' : 'NOT approved on the portal — ' + String(r.why || '').slice(0, 160)}`);
  }
  rec.liveOnPortal = live;
  require('./approvalLog').record({ kind: 'discount', id: rec.id, event: 'sent to portal', by: who, customer: 'All customers', detail: `rule #${rec.ruleId || '?'} ${rec.replaceRuleId ? 'changed' : 'created'} — ${live ? 'approved on the portal (Super Admin login)' : 'waiting for the Super Admin'}` });
  rec.step = 'on the portal';
  rec.approvedBy = who;
  rec.approvedAt = new Date().toISOString();
  delete rec.portalError;
  write();
  store.log('discount', `${rec.id}: approved by ${who} — rule ${rec.ruleId || '?'} ${rec.replaceRuleId ? 'changed' : 'created'} on the portal for its Super Admin`);
  return { ok: true, rule: rec };
}
function reject(id, who, why) {
  const rec = read().find((r) => r.id === String(id).toUpperCase());
  if (!rec) return { ok: false, why: 'not found' };
  if (rec.step !== 'waiting for approval') return { ok: false, why: `already ${rec.step}` };
  rec.step = 'rejected';
  rec.rejectedBy = who;
  rec.rejectedAt = new Date().toISOString();
  rec.note = why ? String(why).slice(0, 200) : null;
  write();
  store.log('discount', `${rec.id}: rejected by ${who}${why ? ' — ' + why : ''}`);
  return { ok: true, rule: rec };
}
const find = (id) => read().find((r) => r.id === String(id || '').toUpperCase()) || null;
function noteSent(id, names) {
  const rec = find(id);
  if (!rec) return;
  rec.sentTo = names;
  write();
}

// The WhatsApp request to the approvers.
function approvalText(r) {
  const dmy = (s) => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : null);
  return [
    `*Universal discount* — ${r.id}`,
    `For: *all customers*`,
    `Part: ${r.partNo}${r.partName ? ' (' + String(r.partName).slice(0, 80) + ')' : ''}`,
    `Discount: *${r.value}%*${r.was ? ` (now ${r.was} — this rule is changed)` : ''}`,
    `Quantity: ${r.minQty || 1}${r.maxQty ? ' to ' + r.maxQty : ' or more'}`,
    r.minAmount || r.maxAmount ? `Order amount: ${r.minAmount ? 'Rs.' + r.minAmount : 'Rs.0'} to ${r.maxAmount ? 'Rs.' + r.maxAmount : 'no limit'}` : null,
    `Valid: ${dmy(r.validFrom) || 'today'} to ${dmy(r.validTo) || 'no end date'}`,
    `Set by: ${r.by === 'dashboard' ? 'Super Admin (dashboard)' : r.by}`,
    '',
    `*OK ${r.id}* bhejiye approve karne ke liye — tab ye Dealer Portal pe Super Admin ke final approval ke liye jayega. Ya *NO ${r.id} wajah*.`,
  ]
    .filter((x) => x !== null)
    .join('\n');
}

// What was sent from here, with each rule's status now on the portal.
async function list() {
  const mine = read().slice(-200).reverse();
  if (!mine.length) return [];
  let byId = new Map();
  try {
    byId = new Map((await require('../integrations/dealerPortal').listDiscountRules()).map((r) => [String(ruleId(r)), r]));
  } catch (_) {
    /* the status stays as kept */
  }
  return mine.map((r) => {
    const p = r.ruleId != null && r.step === 'on the portal' ? byId.get(String(r.ruleId)) : null;
    const { body, ...rest } = r;
    return { ...rest, step: r.step || 'on the portal', status: p ? p.approval_status : r.status || null, liveValue: p ? Number(p.discount_value) : null, liveActive: p ? Boolean(p.is_active) : null };
  });
}

module.exports = { parts, rulesFor, save, approve, reject, find, noteSent, approvalText, list, _reset: () => { rows = null; } };
