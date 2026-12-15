#!/usr/bin/env node
'use strict';
// THE MONTH'S PART TREND (founder, 7 Dec; core/monthTrend): enquiries for three months, orders punched, out-of-stock
// count, trend and suggested minimum stock — sent on the last day of the month only. Offline: the portal is stubbed.
//   node scripts/test-month-trend.js
const os = require('os');
const path = require('path');
const fs = require('fs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'monthtrend-'));
Object.assign(process.env, { BEHAVIOR_SKIP_NUMBERS: '919000000099', DATA_DIR: tmp, SHARED_DIR: tmp, WA_CLOUD_TOKEN: '', DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHAPI_TOKEN: '' });
const store = require('../src/store');
const mt = require('../src/core/monthTrend');
const rr = require('../src/core/reportRecipients');
let fails = 0;
const check = (name, ok, got) => { console.log((ok ? '  PASS ' : '  FAIL ') + name + (ok ? '' : '  ' + JSON.stringify(got).slice(0, 300))); if (!ok) fails++; };

(async () => {
  const now = new Date('2026-12-31T14:30:00Z'); // 31 Dec, 20:00 IST
  check('31 Dec is month end', mt.isMonthEnd(now));
  check('30 Dec is not', !mt.isMonthEnd(new Date('2026-12-30T14:30:00Z')));
  check('30 Nov is', mt.isMonthEnd(new Date('2026-11-30T14:30:00Z')));
  check('three months to December', JSON.stringify(mt.monthsTo(now)) === '["2026-10","2026-11","2026-12"]', mt.monthsTo(now));

  const q = (at, partNo, qty, customer, outcome) => ({ key: partNo, partNo, item: partNo, qty, customer, outcome, at, partName: 'Part ' + partNo });
  store.load().inquiries = [
    q('2026-10-05T06:00:00Z', 'AAA111', 4, '919000000001', 'available'),
    q('2026-11-05T06:00:00Z', 'AAA111', 4, '919000000001', 'available'),
    q('2026-12-02T06:00:00Z', 'AAA111', 6, '919000000001', 'na'),
    q('2026-12-10T06:00:00Z', 'AAA111', 6, '919000000002', 'partial'),
    q('2026-12-11T06:00:00Z', 'BBB222', 2, '919000000003', 'available'),
    q('2026-09-01T06:00:00Z', 'AAA111', 99, '919000000001', 'na'), // before the three months
  ];
  const portal = {
    ordersList: async () => [
      { order_id: 1, order_date: '2026-12-03T11:00:00', status: 'confirmed', customer_name: 'X', lines: [{ part_no: 'AAA111', quantity: 5 }, { part_no: 'CCC333', quantity: 10 }] },
      { order_id: 2, order_date: '2026-12-04T11:00:00', status: 'cancelled', lines: [{ part_no: 'AAA111', quantity: 50 }] },
      { order_id: 3, order_date: '2026-12-05T11:00:00', status: 'confirmed', lines: [] },
      { order_id: 31, parent_order_id: 3, order_date: '2026-12-05T11:00:00', status: 'confirmed', lines: [{ part_no: 'AAA111', quantity: 3 }] },
      { order_id: 4, order_date: '2026-12-06T11:00:00', status: 'confirmed', is_internal_transfer: true, lines: [{ part_no: 'AAA111', quantity: 40 }] },
      { order_id: 5, order_date: '2026-11-06T11:00:00', status: 'confirmed', lines: [{ part_no: 'CCC333', quantity: 2 }] },
    ],
  };
  const r = await mt.build(now, { portal });
  const a = r.parts.find((p) => p.part === 'AAA111');
  const c = r.parts.find((p) => p.part === 'CCC333');
  check('enquired per month (Sep left out)', a && a.asked['2026-10'] === 4 && a.asked['2026-11'] === 4 && a.asked['2026-12'] === 12, a && a.asked);
  check('customers (asked or ordered) and not-in-stock this month', a && a.customers === 3 && a.notInStock === 2, a);
  check('ordered: cancelled and transfers out, a split order counted from its part', a && a.ordered['2026-12'] === 8 && a.orders === 2, a && a.ordered);
  check('trend up (12 against 4)', a && a.trend === 'Up', a && a.trend);
  check('min stock = average demand rounded up: (4+4+12)/3 -> 7', a && a.minStock === 7, a && a.minStock);
  check('a part only ordered counts too (CCC333: Nov 2, Dec 10 -> 6)', c && c.minStock === 6 && c.trend === 'Up', c);
  check('this month: 3 enquiries, 2 orders', r.enquiries === 3 && r.orders === 2, r);
  check('biggest demand first', r.parts[0].part === 'AAA111', r.parts.map((p) => p.part));
  const buf = await mt.pdf(r);
  check('the PDF is made', buf.length > 1500 && buf.slice(0, 4).toString() === '%PDF', buf.length);
  check('the caption names the month and the top part', /Monthly part trend — Dec 26/.test(mt.caption(r)) && /AAA111/.test(mt.caption(r)), mt.caption(r));

  // A period: November to December (founder, 7 Dec).
  const sp = await mt.build(now, { portal, from: '2026-11' });
  const sa = sp.parts.find((p) => p.part === 'AAA111');
  check('period: months Nov and Dec', JSON.stringify(sp.months) === '["2026-11","2026-12"]' && sp.span, sp.months);
  check('period: enquiries and orders over both months (4 enq, 3 orders)', sp.enquiries === 4 && sp.orders === 3, { e: sp.enquiries, o: sp.orders });
  check('period: min stock over Nov and Dec ((4+12)/2 -> 8)', sa && sa.minStock === 8, sa && sa.minStock);
  const spb = await mt.pdf(sp);
  check('period: the PDF is made', spb.slice(0, 4).toString() === '%PDF');
  check('period: caption says Nov to Dec', /Part trend — Nov 26 to Dec 26/.test(mt.caption(sp)), mt.caption(sp));
  // A month not over: counted at its pace so far (7 days of December as a whole month).
  const mid = await mt.build(new Date('2026-12-07T06:00:00Z'), { portal, from: '2026-11' });
  const ma = mid.parts.find((p) => p.part === 'AAA111');
  check('mid-month: December projected for trend and min stock (Dec 12 pcs in 7 days -> ~53/month, Up)', ma && mid.partMonth && ma.trend === 'Up' && ma.minStock > 20, ma);

  // Older enquiries from the archive; an agent's ask counts for its customer, a staff look-up not at all (founder, 8 Dec).
  {
    const saved = store.load().inquiries;
    fs.writeFileSync(path.join(tmp, 'inquiries-archive.jsonl'), JSON.stringify({ id: 'INQ-OLD1', key: 'DDD444', partNo: 'DDD444', item: 'DDD444', qty: 3, customer: '919000000005', outcome: 'na', at: '2026-07-10T06:00:00Z' }) + '\n');
    store.load().inquiries = [
      { id: 'INQ-S1', key: 'DDD444', partNo: 'DDD444', item: 'DDD444', qty: 50, customer: '919000000099', outcome: 'available', at: '2026-12-03T06:00:00Z' },
      { id: 'INQ-S2', key: 'DDD444', partNo: 'DDD444', item: 'DDD444', qty: 2, customer: '919000000099', forCustomer: 'Test Motors', outcome: 'available', at: '2026-12-04T06:00:00Z' },
      { id: 'INQ-S3', key: 'DDD444', partNo: 'DDD444', item: 'DDD444', qty: 1, customer: '919000000099', forCustomer: 'Test Motors', outcome: 'available', at: '2026-12-05T06:00:00Z' },
    ];
    const old = await mt.build(new Date('2026-12-07T06:00:00Z'), { portal: { ordersList: async () => [] }, from: '2026-07' });
    const d = old.parts.find((p) => p.part === 'DDD444');
    check('July read from the archive (6 months back)', old.months.length === 6 && d && d.asked['2026-07'] === 3, d && d.asked);
    check('staff look-up with no customer not counted; asks for a customer are', d && d.asked['2026-12'] === 3, d && d.asked);
    check("the agent's two asks are one customer (Test Motors), not the agent", d && d.customers === 2, d && d.customers);
    store.load().inquiries = saved;
  }
  // Enquiries leaving state.json go to the archive.
  {
    const inq = require('../src/core/inquiries');
    fs.rmSync(path.join(tmp, 'inquiries-archive.jsonl'), { force: true });
    const saved = store.load().inquiries;
    store.load().inquiries = [{ id: 'INQ-AGED', item: 'EEE555', partNo: 'EEE555', qty: 1, at: new Date(Date.now() - 120 * 24 * 3600 * 1000).toISOString() }];
    inq.record({ item: 'FFF666', partNo: 'FFF666', qty: 1, customer: '919000000006', outcome: 'available' });
    const a = inq.archived();
    check('a row older than 90 days moves to the archive, not lost', a.length === 1 && a[0].id === 'INQ-AGED' && store.load().inquiries.every((r) => r.id !== 'INQ-AGED'), a);
    store.load().inquiries = saved;
  }

  // Scheduling: on the dashboard's report list, due only on the last day.
  check('listed with the other reports', rr.all().monthlyTrend && /Last day/.test(rr.all().monthlyTrend.days));
  const due = (d) => rr.due(d).map((x) => x.key);
  check('not due on 30 Dec at 20:05', !due(new Date('2026-12-30T14:35:00Z')).includes('monthlyTrend'));
  check('due on 31 Dec at 20:05', due(new Date('2026-12-31T14:35:00Z')).includes('monthlyTrend'));
  const src = fs.readFileSync(path.join(__dirname, '../src/core/scheduler.js'), 'utf8');
  check('the scheduler runs it', /monthlyTrend: \(\) => require\('\.\/monthTrend'\)\.send/.test(src));

  // The portal, gently (founder, 7 Dec): full read at night only, at most one light read an hour, kept on disk.
  const calls = [];
  const order = (id, date, part, qty) => ({ order_id: id, order_date: date, customer_name: 'TEST CUSTOMER', status: 'confirmed', lines: [{ part_no: part, quantity: qty }] });
  let portalList = [order(1, '2026-12-01T10:00:00', 'CCC333', 2), order(2, '2026-12-02T10:00:00', 'CCC333', 3)];
  const portalPath = require.resolve('../src/integrations/dealerPortal');
  require.cache[portalPath] = { id: portalPath, filename: portalPath, loaded: true, exports: { ordersList: async (n) => { calls.push(n); return portalList.slice(0, n); } } };
  const T = Date.parse('2026-12-07T12:00:00Z');
  let k = await mt._keptOrders(T);
  check('nothing kept, daytime → still only a light read (full one is at night)', calls.length === 1 && calls[0] === 500 && k.rows.length === 2, calls);
  await mt._keptOrders(T + 10 * 60 * 1000);
  await mt._keptOrders(T + 59 * 60 * 1000);
  check('inside the hour → no portal call', calls.length === 1, calls);
  portalList = [order(3, '2026-12-07T11:00:00', 'CCC333', 5), ...portalList];
  k = await mt._keptOrders(T + 61 * 60 * 1000);
  check('after an hour → one light read, merged by order id', calls.length === 2 && calls[1] === 500 && k.rows.length === 3, calls);
  check('kept on disk', fs.existsSync(path.join(tmp, 'trend-orders.json')) && JSON.parse(fs.readFileSync(path.join(tmp, 'trend-orders.json'), 'utf8')).rows.length === 3);
  const bt = await mt.build(new Date(T + 62 * 60 * 1000), { from: '2026-12' });
  const cc = bt.parts.find((p) => p.part === 'CCC333');
  check('the page reads the kept orders, no call', calls.length === 2 && cc && cc.ordered['2026-12'] === 10, cc);
  await mt.nightRead(T + 13 * 60 * 60 * 1000);
  check('night read is the full one', calls.length === 3 && calls[2] === 6000, calls);
  const busy = { n: 0 };
  require.cache[portalPath].exports.ordersList = async () => { busy.n++; throw new Error('portal down'); };
  await mt._keptOrders(T + 15 * 60 * 60 * 1000);
  await mt._keptOrders(T + 15 * 60 * 60 * 1000 + 60 * 1000);
  const after = await mt._keptOrders(T + 15 * 60 * 60 * 1000 + 30 * 60 * 1000);
  check('a failed read still waits the hour, old orders still used', busy.n === 1 && after.rows.length === 3, busy);
  check('the scheduler runs the night read after 12 am', /'00:30', \(\) => require\('\.\/monthTrend'\)\.nightRead\(\)/.test(src));

  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
