'use strict';
// BULK DISCOUNT — A PART-NUMBER DISCOUNT FOR EVERY CUSTOMER, SET ON THE DASHBOARD (founder, 19 Nov: "i want it on dashboard
// of super admin login where i can search part no. and select discount and also all other field i can set using
// dashboard. create a new tab in dashboard name bulk discount").
//
// The Dealer Portal's own discount rule with no customer (dealer_id null) — what its price-sheet rules are (1,544 such
// ITEM rules live on 19 Nov). One all-customer rule per part: when the part has one already, it is changed (PUT), not a
// second one made. The portal holds a new or changed rule for its Super Admin; the status is read back from the portal.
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
  // One all-customer rule per part: the one there is changed.
  const existing = await rulesFor(partNo).catch(() => ({ all: [] }));
  const same = (existing.all || []).find((r) => String(r.ruleId) === String(i.replaceRuleId)) || (existing.all || []).find((r) => r.active && r.status !== 'REJECTED');
  const portal = require('../integrations/dealerPortal');
  const rec = { id: 'BLK-' + store.nextSeq('bulkRule'), partNo, partName: i.partName || null, value, minQty, maxQty, minAmount, maxAmount, validFrom: body.valid_from, validTo: body.valid_to, priority, ruleName: name, active: body.is_active, by, at: new Date().toISOString() };
  try {
    if (same) {
      const { approval_status, ...change } = body;
      await portal.updateDiscountRule(same.ruleId, change);
      rec.ruleId = same.ruleId;
      rec.action = 'changed';
      rec.was = `${same.value}%${same.status ? ' · ' + same.status : ''}`;
    } else {
      const res = await portal.createAllCustomerRule(body);
      rec.ruleId = (res && (res.rule_id || res.id || (res.data && (res.data.rule_id || res.data.id)))) || null;
      rec.action = 'created';
      rec.status = res && res.approval_status ? res.approval_status : null;
    }
  } catch (e) {
    const why = String((e && e.message) || e).replace(/^Dealer Portal \S+ \S+ -> /, '').slice(0, 220);
    store.log('discount', `${rec.id}: all-customer rule on ${partNo} ${value}% NOT ${same ? 'changed' : 'created'} — ${why}`);
    return { ok: false, why: 'The Dealer Portal did not take it: ' + why };
  }
  read().push(rec);
  write();
  store.log('discount', `${rec.id}: all-customer rule on ${partNo} ${value}% ${rec.action} on the portal (rule ${rec.ruleId || '?'}) by the ${by}`);
  return { ok: true, rule: rec };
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
    const p = r.ruleId != null ? byId.get(String(r.ruleId)) : null;
    return { ...r, status: p ? p.approval_status : r.status || null, liveValue: p ? Number(p.discount_value) : null, liveActive: p ? Boolean(p.is_active) : null };
  });
}

module.exports = { parts, rulesFor, save, list, _reset: () => { rows = null; } };
