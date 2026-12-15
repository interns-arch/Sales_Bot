#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M7 — weekly demand buckets. Made-up events and a fake
// query. No database, portal or WhatsApp.
//
//   npm run test:inv-history
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const H = require('../src/core/inventoryIntelligence/history');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 400) : ''));
  }
};

let id = 0;
const enq = (part, cust, at, qty, outcome, available = 0) => ({ id: ++id, idem_key: 'enq:' + id, event_type: 'enquiry', source: 'bot', part_key: part, customer_ref: cust, qty, outcome, attrs: { available }, occurred_at: at });
const so = (part, cust, at, qty, ref) => ({ id: ++id, idem_key: `so:bot:${ref}:${part}`, event_type: 'so_confirmed', source: 'bot', source_id: ref, part_key: part, customer_ref: cust, qty, occurred_at: at });
const can = (part, at, qty, ref) => ({ id: ++id, idem_key: `socan:bot:${ref}:${part}`, event_type: 'so_cancelled', source: 'bot', source_id: ref, part_key: part, customer_ref: null, qty, occurred_at: at });
const get = (r, part, week) => r.buckets.find((b) => b.part_key === part && b.week === week) || {};

(async () => {
  console.log('weeks');
  check('Monday in India time', H.weekOf('2026-12-07T03:00:00Z') === '2026-12-07');
  check('Sunday 23:00 IST belongs to the week before', H.weekOf('2026-12-06T17:29:00Z') === '2026-11-30');
  check('Sunday 18:31 UTC is Monday in India', H.weekOf('2026-12-06T18:31:00Z') === '2026-12-07');
  check('add weeks', H.addWeeks('2026-12-28', 1) === '2027-01-04');

  const AS_OF = '2026-12-31T12:00:00Z';
  const A = 'acct:1';
  const B = 'ph:919811100001';

  console.log('orders');
  let r = H.build([so('P1', A, '2026-12-01T05:00:00Z', 10, 'O1'), can('P1', '2026-12-09T05:00:00Z', 4, 'O1'), so('P1', B, '2026-12-02T05:00:00Z', 3, 'O2'), can('P1', '2026-12-03T05:00:00Z', 2, 'O9')], { asOf: AS_OF });
  const w1 = get(r, 'P1', '2026-11-30');
  check('cancelled qty comes off the confirm week', w1.so_qty === 9 && w1.cancelled === 4, w1);
  check('nothing put in the cancel week', !r.buckets.some((b) => b.week === '2026-12-07'));
  check('orders and customers counted', w1.orders_n === 2 && w1.customers_n === 2);
  check('cancel with no confirm reported, not counted', r.report.orphanCancels === 1);
  check('fulfilled unknown (NULL)', w1.fulfilled === null);
  r = H.build([so('P2', A, '2026-12-01T05:00:00Z', 5, 'O3'), can('P2', '2026-12-02T05:00:00Z', 5, 'O3')], { asOf: AS_OF });
  check('fully cancelled order → 0 demand, not an order', get(r, 'P2', '2026-11-30').so_qty === 0 && get(r, 'P2', '2026-11-30').orders_n === 0);

  console.log('lost demand');
  r = H.build([enq('P3', A, '2026-12-01T05:00:00Z', 6, 'na')], { asOf: AS_OF });
  check('short, never ordered, window passed → lost', get(r, 'P3', '2026-11-30').qualified_lost === 6 && get(r, 'P3', '2026-11-30').demand === 6, get(r, 'P3', '2026-11-30'));
  r = H.build([enq('P3', A, '2026-12-25T05:00:00Z', 6, 'na')], { asOf: AS_OF });
  check('inside the window → pending, not demand', get(r, 'P3', '2026-12-21').lost_pending === 6 && get(r, 'P3', '2026-12-21').demand === 0);
  r = H.build([enq('P4', A, '2026-12-01T05:00:00Z', 6, 'na'), so('P4', A, '2026-12-10T05:00:00Z', 6, 'O4')], { asOf: AS_OF });
  check('ordered later in the window → not lost (no double count)', get(r, 'P4', '2026-11-30').qualified_lost === 0 && get(r, 'P4', '2026-12-07').so_qty === 6 && r.report.enquiriesConverted === 1);
  r = H.build([enq('P4', A, '2026-12-01T05:00:00Z', 6, 'na'), so('P4', A, '2026-12-25T05:00:00Z', 6, 'O5')], { asOf: AS_OF });
  check('ordered after the window → lost and the order both count', get(r, 'P4', '2026-11-30').qualified_lost === 6 && get(r, 'P4', '2026-12-21').so_qty === 6);
  r = H.build([enq('P4', A, '2026-12-01T05:00:00Z', 6, 'na'), so('P4', B, '2026-12-03T05:00:00Z', 6, 'O6')], { asOf: AS_OF });
  check("another customer's order does not cancel the loss", get(r, 'P4', '2026-11-30').qualified_lost === 6);
  r = H.build([enq('P5', A, '2026-12-01T05:00:00Z', 10, 'partial', 4), so('P5', A, '2026-12-01T06:00:00Z', 4, 'O7')], { asOf: AS_OF });
  check('partial: bought the 4 in stock → 6 lost', get(r, 'P5', '2026-11-30').qualified_lost === 6 && get(r, 'P5', '2026-11-30').demand === 10, get(r, 'P5', '2026-11-30'));
  r = H.build([enq('P5', A, '2026-12-01T05:00:00Z', 10, 'partial', 4), so('P5', A, '2026-12-01T06:00:00Z', 4, 'O7'), so('P5', A, '2026-12-08T06:00:00Z', 6, 'O8')], { asOf: AS_OF });
  check('partial: rest bought later in the window → 0 lost', get(r, 'P5', '2026-11-30').qualified_lost === 0);
  r = H.build([enq('P6', A, '2026-12-01T05:00:00Z', 2, 'na'), enq('P6', A, '2026-12-03T05:00:00Z', 5, 'na'), enq('P6', A, '2026-12-12T05:00:00Z', 1, 'na')], { asOf: AS_OF });
  check('asked again inside the window → one ask, the largest', get(r, 'P6', '2026-11-30').qualified_lost === 5 && get(r, 'P6', '2026-11-30').enquired === 7, get(r, 'P6', '2026-11-30'));
  r = H.build([enq('P6', A, '2026-12-01T05:00:00Z', 2, 'na'), enq('P6', A, '2026-12-20T05:00:00Z', 3, 'na')], { asOf: AS_OF });
  check('asked again after the window → a new ask (still pending here)', get(r, 'P6', '2026-11-30').qualified_lost === 2 && get(r, 'P6', '2026-12-14').lost_pending === 3);
  r = H.build([enq('P7', null, '2026-12-01T05:00:00Z', 4, 'na')], { asOf: AS_OF });
  check('no customer → not counted as lost, reported', get(r, 'P7', '2026-11-30').qualified_lost === 0 && r.report.lostNoCustomer === 4);
  r = H.build([enq('P7', null, '2026-12-01T05:00:00Z', 4, 'na')], { asOf: AS_OF, lostNeedsCustomer: false });
  check('policy can count it', get(r, 'P7', '2026-11-30').qualified_lost === 4);
  const e8 = enq('P8', A, '2026-12-01T05:00:00Z', 3, 'na');
  r = H.build([e8], { asOf: AS_OF, links: new Set([e8.id]) });
  check('an M3 link counts as ordered', get(r, 'P8', '2026-11-30').qualified_lost === 0);
  r = H.build([enq('P8', A, '2026-12-01T05:00:00Z', 3, 'na'), { id: ++id, event_type: 'enquiry_answered', part_key: 'P8', customer_ref: A, qty: 3, outcome: 'ordered', occurred_at: '2026-12-01T06:00:00Z' }], { asOf: AS_OF });
  check('a "yes, order it" answer counts as converted', r.report.enquiriesConverted === 1);

  console.log('pipeline, not demand');
  r = H.build([enq('P9', A, '2026-12-01T05:00:00Z', 5, 'available')], { asOf: AS_OF });
  check('in stock, not ordered → unconverted, not demand', get(r, 'P9', '2026-11-30').unconverted === 5 && get(r, 'P9', '2026-11-30').demand === 0);
  r = H.build([enq('P9', A, '2026-12-01T05:00:00Z', 5, 'available'), so('P9', A, '2026-12-02T05:00:00Z', 5, 'O10')], { asOf: AS_OF });
  check('in stock and ordered → only the order counts', get(r, 'P9', '2026-11-30').unconverted === 0 && get(r, 'P9', '2026-11-30').demand === 5);
  r = H.build([enq('P10', A, '2026-12-01T05:00:00Z', 5, 'unknown')], { asOf: AS_OF });
  check('unknown outcome → enquired only', get(r, 'P10', '2026-11-30').enquired === 5 && get(r, 'P10', '2026-11-30').demand === 0 && r.report.unknownOutcome === 1);
  r = H.build([enq('P11', A, 'not a date', 5, 'na'), { event_type: 'stockout', part_key: 'P11', occurred_at: AS_OF }], { asOf: AS_OF });
  check('bad dates and other types ignored, counted', r.report.ignored === 2 && r.buckets.length === 0);

  console.log('series');
  r = H.build([so('PS', A, '2026-12-01T05:00:00Z', 2, 'S1'), so('PS', A, '2026-12-16T05:00:00Z', 3, 'S2')], { asOf: AS_OF });
  const s = H.series(r.buckets, 'PS', '2026-11-23', '2026-12-21');
  check('zero weeks filled', s.map((x) => x.value).join() === '0,2,0,3,0', s);
  check('starts on a Monday even from a mid-week date', H.series([], 'PS', '2026-12-03', '2026-12-14')[0].week === '2026-11-30');

  console.log('rebuild (fake query)');
  const sent = [];
  const events = [so('PR', A, '2026-12-01T05:00:00Z', 4, 'R1'), enq('PR', B, '2026-11-02T05:00:00Z', 2, 'na')];
  const q = async (sql, params) => {
    sent.push({ sql, params });
    if (/INSERT INTO inv_runs/.test(sql)) return { rows: [{ id: 7 }] };
    if (/FROM inv_demand_events/.test(sql)) return { rows: events };
    if (/jsonb_to_recordset/.test(sql)) return { rowCount: 0 };
    return { rowCount: 1, rows: [] };
  };
  const out = await H.rebuild({ query: q, from: '2026-11-25T00:00:00Z', to: '2026-12-10T00:00:00Z', asOf: AS_OF });
  const ins = sent.find((x) => /jsonb_to_recordset/.test(x.sql));
  const rows = JSON.parse(ins.params[2]);
  check('only weeks in range written, run id on each', out.fromWeek === '2026-11-23' && out.toWeek === '2026-12-07' && rows.length === 1 && rows[0].week === '2026-11-30' && rows[0].built_run_id === 7, rows);
  check('upsert + stale delete in one statement', /WITH put AS \(\s*INSERT INTO inv_demand_buckets/.test(ins.sql) && /ON CONFLICT \(part_key, week\) DO UPDATE/.test(ins.sql) && /DELETE FROM inv_demand_buckets b/.test(ins.sql));
  check('events read from the range start to range end + window', sent[1].params[1] === '2026-12-24T00:00:00.000Z', sent[1].params);
  check('run marked ok', sent.some((x) => /UPDATE inv_runs SET status = 'ok'/.test(x.sql)));

  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
