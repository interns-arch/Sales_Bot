'use strict';
// WHY THE PORTAL'S CREDIT CONTROL BLOCKS AN ORDER, IN PLAIN WORDS (13 Oct,
// live: ORD-1220 Priyanka Motors — "Customer credit control blocked order
// confirmation" told nobody what to do; the reason was a Rs.38,023 cheque
// dated 20 Oct, 40 days after the unpaid delivery of 10 Sep, past the 15-day
// collection window). Read from GET /accounts/{id}/credit-control.
const rs = (v) => 'Rs.' + Math.round(Number(v) || 0).toLocaleString('en-IN');
const day = (d) => {
  const s = String(d || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return s || '?';
  return new Date(s + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
};
const plus = (d, n) => {
  const x = new Date(String(d).slice(0, 10) + 'T00:00:00Z');
  if (isNaN(x)) return null;
  x.setUTCDate(x.getUTCDate() + Number(n || 0));
  return x.toISOString().slice(0, 10);
};

// -> [line] — one per reason, each saying what blocks it and what clears it.
// AN ACCOUNT WITH NO AGENT IS ADVANCE-ONLY (2 Nov, live: all 58 of 120 recent
// customers with no agent mapped on the portal were; all 62 with one were on
// normal credit). Its credit limit and credit days do not count for an order.
const advanceOnly = (cc) => Boolean(cc) && !cc.bypassed && String(cc.credit_policy || '').toUpperCase() === 'ADVANCE_ONLY';
const noAgent = (cc) => Boolean(cc) && (String(cc.sales_agent_mapping_source || '').toUpperCase() === 'UNMAPPED' || cc.has_active_sales_agent === false);

// Credit limit, credit days and collection days are not told to an agent or a
// customer (founder, 4 Nov). terms: true only for what an admin reads.
function explain(cc, { terms = false } = {}) {
  if (!cc || cc.allowed !== false) return [];
  const out = [];
  const reasons = (cc.block_reasons || []).map(String);
  const window = Number(cc.collection_days) || null;
  if (reasons.includes('PDC_BEYOND_COLLECTION_WINDOW') || cc.long_dated_pdc_blocked) {
    for (const p of cc.long_dated_pdcs || []) {
      const by = window && p.reference_date ? plus(p.reference_date, window) : null;
      const today = new Date().toISOString().slice(0, 10);
      const clears = by && by >= today ? ` A cheque dated by ${day(by)}, or payment of the due, clears it.` : by ? ` Payment of the due (or a cheque dated today) clears it.` : ' Payment of the due clears it.';
      out.push(terms ? `Cheque ${rs(p.amount)} is dated ${day(p.cheque_date)} — ${p.days_after_reference || '?'} days after the unpaid delivery of ${day(p.reference_date)}, beyond the ${window || '?'}-day collection window.${clears}` : `Cheque ${rs(p.amount)} is dated ${day(p.cheque_date)}, too long after the unpaid delivery of ${day(p.reference_date)}.${clears}`);
    }
    if (!(cc.long_dated_pdcs || []).length) out.push(terms ? `A post-dated cheque is beyond the ${window || '?'}-day collection window. An earlier-dated cheque, or payment of the due, clears it.` : 'A post-dated cheque is dated too far ahead. An earlier-dated cheque, or payment of the due, clears it.');
  }
  if (reasons.some((r) => /CREDIT_LIMIT/.test(r)) || cc.credit_limit_blocked) {
    out.push(terms ? `Over the credit limit: limit ${rs(cc.credit_limit)}, credit free ${rs(cc.available_credit_after_pdc)}. Paying part of the due, or a smaller order, clears it.` : `Over the credit free: ${rs(cc.available_credit_after_pdc)} free. Paying part of the due, or a smaller order, clears it.`);
  }
  if (reasons.some((r) => /CREDIT_DAYS|OVERDUE/.test(r)) || cc.credit_days_blocked) {
    // The amount only when both admins and agents may see it (core/dueShare; founder, 30 Nov) — both read this.
    out.push(require('./dueShare').toAdmins() && require('./dueShare').toAgents() ? `Overdue: ${rs(cc.uncovered_overdue_amount || cc.collection_overdue_amount)} pending. Payment (or an earlier-dated cheque) clears it.` : 'Overdue payment pending. Payment (or an earlier-dated cheque) clears it.');
  }
  if (reasons.some((r) => /SINGLE_ORDER/.test(r)) || cc.single_order_blocked) out.push('This one order is bigger than the account allows in a single order. A smaller order clears it.');
  if (reasons.some((r) => /CONFIG/.test(r)) || cc.configuration_blocked) out.push('The account is not set up for credit on the portal (configuration). The accounts team has to fix it.');
  // ADVANCE ONLY (founder, 29 Oct, ORD-1468 / ORD-1481): the customer pays
  // before an order is placed; what is paid in advance does not cover it.
  if (reasons.some((r) => /ADVANCE/.test(r)) || cc.advance_payment_blocked || (advanceOnly(cc) && Number(cc.advance_shortfall) > 0)) {
    out.push(`Advance-only account${noAgent(cc) ? ' (no sales agent is mapped on the portal)' : ''}: this order needs ${rs(cc.advance_shortfall)} more advance. ${noAgent(cc) ? 'The Super Admin mapping its agent on the portal, or an' : 'An'} advance payment entered on the portal, clears it.`);
  }
  const known = /PDC_BEYOND|CREDIT_LIMIT|CREDIT_DAYS|OVERDUE|SINGLE_ORDER|CONFIG|ADVANCE/;
  for (const r of reasons) if (!known.test(r)) out.push('Portal reason: ' + r.toLowerCase().replace(/_/g, ' ') + '.');
  return out;
}

// -> the lines, or [] when the portal cannot be asked.
async function why(accountId, orderAmount = 0) {
  if (!accountId) return [];
  try {
    const cc = await require('../integrations/dealerPortal').creditControl(accountId, orderAmount);
    return explain(cc);
  } catch (_) {
    return [];
  }
}

module.exports = { explain, why, advanceOnly, noAgent };
