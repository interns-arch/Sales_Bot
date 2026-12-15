#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M3 — enquiry → order links. Made-up TEST parts and
// made-up customers (acct:9001…, ph:91900000000x), fake database. Nothing leaves.
//
//   npm run test:inv-matcher
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) delete process.env[k];
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const M = require('../src/core/inventoryIntelligence/matcher');
const H = require('../src/core/inventoryIntelligence/history');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 500) : ''));
  }
};

const T0 = Date.parse('2026-11-02T10:00:00+05:30');
const H1 = 3600e3;
const D1 = 24 * H1;
let nid = 0;
const at = (t) => new Date(t).toISOString();
const enq = (part, customer, qty, t, over = {}) => ({ id: ++nid, idem_key: 'enq:' + nid, event_type: 'enquiry', source_id: 'e' + nid, part_key: part, customer_ref: customer, qty, qty_known: true, outcome: over.outcome || 'na', attrs: { available: 0 }, occurred_at: at(t), ...over });
const so = (part, customer, qty, t, over = {}) => ({ id: ++nid, idem_key: `so:bot:ORD-${over.ord || nid}:${part}`, event_type: 'so_confirmed', source_id: 'ORD-' + (over.ord || nid), part_key: part, customer_ref: customer, qty, qty_known: true, outcome: null, attrs: over.attrs || {}, occurred_at: at(t) });
const ans = (part, customer, t, attrs = {}, source = 'x') => ({ id: ++nid, idem_key: 'ans:' + nid, event_type: 'enquiry_answered', source_id: source, part_key: part, customer_ref: customer, qty: 5, qty_known: true, outcome: 'ordered', attrs, occurred_at: at(t) });
const linkOf = (links, e) => links.find((l) => l.enquiry_id === e.id);

console.log('session: the customer said "order"');
{
  // Customer asks on their number; the answer and the order carry the account.
  const e1 = enq('TEST1001', 'ph:919000000001', 5, T0);
  const e2 = enq('TEST1001', 'ph:919000000001', 5, T0 + 2 * H1);
  const a = ans('TEST1001', 'acct:9001', T0 + 3 * H1, { phone_ref: 'ph:919000000001' });
  const s1 = so('TEST1001', 'acct:9001', 5, T0 + 4 * H1);
  const s2 = so('TEST1001', 'acct:9001', 5, T0 + 3 * D1);
  const { links, report } = M.match([e1, e2, a, s1, s2]);
  check('both asks before the answer → the first order after it, score 1, auto', [e1, e2].every((e) => { const l = linkOf(links, e); return l && l.so_id === s1.id && l.method === 'session' && l.score === 1 && l.status === 'auto' && l.linked_qty === 5; }), links);
  check('report', report.session === 2 && report.evidence === 0, report);
}
{
  // The number is only known from the chat the answer was given in.
  const e = enq('TEST1002', 'ph:919000000002', 2, T0);
  const a = ans('TEST1002', 'acct:9002', T0 + H1, {}, '919000000002@c.us');
  const s = so('TEST1002', 'acct:9002', 2, T0 + 2 * H1);
  const l = linkOf(M.match([e, a, s]).links, e);
  check('number tied through the chat the answer came in', l && l.method === 'session' && l.so_id === s.id, l);
}

console.log('evidence: same customer, ordered later');
{
  const e = enq('TEST1003', 'acct:9003', 4, T0);
  const s = so('TEST1003', 'acct:9003', 3, T0 + 2 * D1);
  const l = linkOf(M.match([e, s]).links, e);
  // 1 × (1 − 0.5×2/14) × 1 = 0.9286
  check('same account, 2 days, ordered ≤ asked → 0.9286 auto, linked 3', l && l.method === 'evidence' && l.score === 0.9286 && l.status === 'auto' && l.linked_qty === 3, l);
}
{
  const e = enq('TEST1004', 'ph:919000000004', 4, T0);
  const s = so('TEST1004', 'acct:9004', 4, T0 + 7 * D1, { attrs: { phone_ref: 'ph:919000000004' } });
  const l = linkOf(M.match([e, s]).links, e);
  // 0.9 × (1 − 0.5×7/14) × 1 = 0.675 → review
  check('through their number, 7 days → 0.675, below 0.7 → review', l && l.score === 0.675 && l.status === 'review' && l.evidence.who === 'same customer through their number', l);
}
{
  const e = enq('TEST1005', 'ph:919000000005', 5, T0);
  const s = so('TEST1005', 'acct:9005', 5, T0 + H1, { attrs: { phone_ref: 'ph:919000000005' } });
  const other = so('TEST1099', 'acct:9006', 1, T0, { attrs: { phone_ref: 'ph:919000000005' } });
  const l = linkOf(M.match([e, s, other]).links, e);
  check('a number on two accounts → ambiguous, 0.6 → review', l && l.evidence.who === 'number tied to more than one account' && l.status === 'review' && l.score < 0.6, l);
}
{
  const e = enq('TEST1006', 'acct:9007', 5, T0);
  const s = so('TEST1006', 'acct:9007', 20, T0 + H1);
  const l = linkOf(M.match([e, s]).links, e);
  check('ordered 4× what was asked → qty factor 0.5, review; linked only what was asked', l && l.evidence.factors.qty === 0.5 && l.status === 'review' && l.linked_qty === 5, l);
}
{
  const e = enq('TEST1007', 'acct:9008', 0, T0, { qty_known: false });
  const s = so('TEST1007', 'acct:9008', 6, T0 + H1);
  const l = linkOf(M.match([e, s]).links, e);
  check('ask with no qty → the order qty, qty factor 1', l && l.linked_qty === 6 && l.evidence.factors.qty === 1, l);
}

console.log('never linked');
{
  const none = enq('TEST1010', null, 5, T0);
  const sNone = so('TEST1010', 'acct:9010', 5, T0 + H1);
  const other = enq('TEST1011', 'acct:9011', 5, T0);
  const sOther = so('TEST1011', 'acct:9012', 5, T0 + H1);
  const late = enq('TEST1012', 'acct:9013', 5, T0);
  const sLate = so('TEST1012', 'acct:9013', 5, T0 + 15 * D1);
  const before = enq('TEST1013', 'acct:9014', 5, T0);
  const sBefore = so('TEST1013', 'acct:9014', 5, T0 - H1);
  const gone = enq('TEST1014', 'acct:9015', 5, T0);
  const sGone = so('TEST1014', 'acct:9015', 5, T0 + H1, { ord: 'X1' });
  const cGone = { ...sGone, id: ++nid, idem_key: 'socan:bot:ORD-X1:TEST1014', event_type: 'so_cancelled' };
  const twoNos = enq('TEST1015', 'ph:919000000016', 5, T0);
  const sTwo = so('TEST1015', 'ph:919000000017', 5, T0 + H1);
  const { links, report } = M.match([none, sNone, other, sOther, late, sLate, before, sBefore, gone, sGone, cGone, twoNos, sTwo]);
  check('no customer on the ask → no link (part number alone never links)', !linkOf(links, none) && report.noCustomer === 1);
  check('another customer → no link', !linkOf(links, other));
  check('order after the 14-day window → no link', !linkOf(links, late));
  check('order before the ask → no link', !linkOf(links, before));
  check('order fully cancelled → no link', !linkOf(links, gone));
  check('two different numbers → no link', !linkOf(links, twoNos));
  check('nothing linked at all', links.length === 0, links);
}

console.log('history counts a linked ask as ordered');
{
  // Asked on their number (out of stock), ordered on the account a week later.
  const e = { ...enq('TEST1020', 'ph:919000000020', 5, T0), id: '501' };
  const s = so('TEST1020', 'acct:9020', 5, T0 + 7 * D1);
  const asOf = T0 + 30 * D1;
  const before = H.build([e, s], { asOf }).buckets.find((b) => b.qualified_lost > 0);
  const after = H.build([e, s], { asOf, links: [501] }).buckets.find((b) => b.qualified_lost > 0);
  check('without the link: 5 counted lost (the account order is not seen as theirs)', before && before.qualified_lost === 5, before);
  check('with the link (id as number or text): not lost', !after);
}

console.log('run (fake database)');
(async () => {
  const e = enq('TEST1030', 'acct:9030', 2, T0);
  const s = so('TEST1030', 'acct:9030', 2, T0 + D1);
  const old = enq('TEST1030', 'acct:9030', 2, T0 - 10 * D1); // before the range: read for context, not linked
  const written = [];
  const sqls = [];
  const q = async (sql, p) => {
    sqls.push(sql);
    if (/INSERT INTO inv_runs/.test(sql)) return { rows: [{ id: 7 }] };
    if (/FROM inv_demand_events/.test(sql)) return { rows: [old, e, s] };
    if (/INSERT INTO inv_demand_links/.test(sql)) {
      written.push(...JSON.parse(p[0]));
      return { rowCount: JSON.parse(p[0]).length };
    }
    return { rows: [] };
  };
  const r = await M.run({ query: q, from: T0 - H1, to: T0 + 5 * D1 });
  check('only asks inside the range are linked', r.written === 1 && written.length === 1 && written[0].enquiry_id === e.id, written);
  check('added, never overwritten (ON CONFLICT DO NOTHING), no UPDATE / DELETE of links', sqls.some((x) => /ON CONFLICT \(enquiry_id, so_id\) DO NOTHING/.test(x)) && !sqls.some((x) => /(UPDATE|DELETE FROM) inv_demand_links/.test(x)));
  check('run row closed ok', sqls.some((x) => /status = 'ok'/.test(x)));

  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
