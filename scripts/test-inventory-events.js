#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M2 — demand events, the four hooks, the backfill.
// A scratch state.json, a fake query function and made-up numbers. No
// database, portal, WhatsApp or model.
//
//   npm run test:inv-events
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-inv-events-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_URL', 'WHAPI_TOKEN', 'SENSIBOT_API_KEY']) process.env[k] = '';
process.env.ADMIN_NUMBERS = '919899900099';
for (const k of ['INVENTORY_INTELLIGENCE_ENABLED', 'INVENTORY_DEMAND_CAPTURE_ENABLED', 'INVENTORY_DASHBOARD_ENABLED']) delete process.env[k];
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const ev = require('../src/core/inventoryIntelligence/events');
const bf = require('../src/core/inventoryIntelligence/backfill');
const inquiries = require('../src/core/inquiries');
const orders = require('../src/core/orders');
const session = require('../src/core/enquirySession');
const behavior = require('../src/core/behavior/events');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got).slice(0, 300) : ''));
  }
};
const on = () => {
  process.env.INVENTORY_INTELLIGENCE_ENABLED = 'on';
  process.env.INVENTORY_DEMAND_CAPTURE_ENABLED = 'on';
};
const off = () => {
  delete process.env.INVENTORY_INTELLIGENCE_ENABLED;
  delete process.env.INVENTORY_DEMAND_CAPTURE_ENABLED;
};

// A fake inv_demand_events: unique idem_key, like the real table.
function fakeDb({ fail = 0, missing = false } = {}) {
  const rows = new Map();
  const parts = new Map();
  let failLeft = fail;
  const q = async (sql, params) => {
    if (/INSERT INTO inv_demand_events/.test(sql)) {
      if (missing) throw new Error('relation "inv_demand_events" does not exist');
      if (failLeft-- > 0) throw new Error('connection reset');
      let n = 0;
      for (let i = 0; i < params.length; i += 12) {
        if (rows.has(params[i])) continue;
        rows.set(params[i], { idem_key: params[i], event_type: params[i + 1], source: params[i + 2], part_key: params[i + 4], customer_ref: params[i + 5], qty: params[i + 6] });
        n++;
      }
      return { rowCount: n, rows: [] };
    }
    if (/INSERT INTO inv_parts/.test(sql)) {
      parts.set(params[0], params);
      return { rowCount: 1, rows: [] };
    }
    if (/FROM bot_customer_events/.test(sql)) return { rows: q.behaviorRows || [] };
    return { rows: [], rowCount: 0 };
  };
  q.rows = rows;
  q.parts = parts;
  return q;
}

const CUST = '919811100001';

(async () => {
  console.log('switched off (default)');
  ev._reset();
  inquiries.record({ item: 'wiper', partNo: 'CT-WB 0012', qty: 2, customer: CUST, chatId: CUST + '@c.us', outcome: 'na' });
  check('enquiry hook queues nothing', ev.stats().inQueue === 0, ev.stats());
  process.env.INVENTORY_DEMAND_CAPTURE_ENABLED = 'on';
  inquiries.record({ item: 'wiper', partNo: 'CT-WB 0012', qty: 2, customer: CUST, outcome: 'na' });
  check('sub-switch alone does nothing', ev.stats().inQueue === 0);
  off();

  console.log('enquiry hook (core/inquiries.record)');
  on();
  ev._reset();
  const row = inquiries.record({ item: 'wiper', partNo: 'CT-WB 0012', qty: 3, customer: CUST, chatId: CUST + '@c.us', outcome: 'partial', available: 1, partName: 'Wiper blade' });
  check('one event queued', ev.stats().inQueue === 1, ev.stats());
  const [e1] = ev.enquiryEvents(row);
  check('keyed on the INQ id', e1.idem_key === 'enq:' + row.id && e1.part_key === 'CTWB0012' && e1.qty === 3 && e1.outcome === 'partial', e1);
  check('customer is the number, not a name', e1.customer_ref === 'ph:' + CUST, e1.customer_ref);
  check('item with no part number makes no event', ev.enquiryEvents({ id: 'INQ-x', item: 'bumper' }).length === 0);
  check('the enquiry itself still recorded', inquiries.recent(5).some((r) => r.id === row.id));

  console.log('who the customer is');
  check('account wins', ev.customerRef({ accountId: 812, phone: CUST }) === 'acct:812');
  check('group / junk → null', ev.customerRef({ phone: '1203630@g.us' }) === null);
  check('staff number → null', behavior.isStaff('919899900099') && ev.customerRef({ phone: '919899900099' }) === null);
  check('staff with an account → the account', ev.customerRef({ accountId: 5, phone: '919899900099' }) === 'acct:5');

  console.log('answered hook (core/enquirySession.close)');
  ev._reset();
  const chat = CUST + '@c.us';
  session.record({ chatId: chat, customer: { buyerId: 4411, name: 'Test Motors', phone: CUST }, lines: [{ partNo: '13780M76SA0', qty: 6, availableQty: 6, mrp: 100 }, { partNo: '55810MS0500', qty: 2, availableQty: 0 }], notFound: ['blue thing'] });
  const done = session.close(chat, 4411, 'ordered');
  check('close still returns the found lines', done.length === 2, done.map((l) => l.partNo));
  check('two answered events queued', ev.stats().inQueue === 2, ev.stats());
  const ans = ev.answeredEvents({ chatId: chat, buyerId: 4411, state: 'ordered', lines: done, at: Date.now() });
  check('answered: account ref, outcome, qty asked', ans.every((x) => x.customer_ref === 'acct:4411' && x.outcome === 'ordered') && ans.find((x) => x.part_key === '13780M76SA0').qty === 6, ans);
  check('other states make nothing', ev.answeredEvents({ chatId: chat, state: 'expired', lines: done }).length === 0);

  console.log('order hooks (core/orders)');
  ev._reset();
  const o = orders.getOrCreateDraft('919811100002@c.us', '919811100002');
  o.lines = [
    { partNo: 'ct-wb 0012', qty: 2, source: 'portal' },
    { partNo: 'CTWB0012', qty: 3, source: 'portal', partial: true },
    { partNo: '72321M0', qty: 1, source: 'unidentified' },
    { item: 'bumper', qty: 1 },
  ];
  orders.cancel(o);
  check('cancelling a draft (never punched) makes nothing', ev.stats().inQueue === 0);
  o.status = 'confirmed';
  o.soNumber = '5016';
  o.placed = [{ soNumber: '5016', unallocatedOrderId: '5017' }];
  o.confirmedAt = '2026-12-01T10:00:00Z';
  const conf = ev.confirmedEvents(o);
  check('one part, lines summed (2+3)', conf.length === 1 && conf[0].qty === 5 && conf[0].part_key === 'CTWB0012', conf);
  check('keyed on bot order; both portal ids kept', conf[0].idem_key === `so:bot:${o.id}:CTWB0012` && conf[0].attrs.so.join() === '5016,5017' && conf[0].attrs.partial === true, conf[0]);
  ev.onOrderConfirmed(o);
  orders.cancel(o);
  const can = ev.cancelledEvents(o);
  check('punched then cancelled → confirm + cancel queued', ev.stats().inQueue === 2 && can[0].event_type === 'so_cancelled' && can[0].idem_key.startsWith('socan:bot:'), ev.stats());
  check('sweep over orders: same keys', ev.botOrderEvents([o, { id: 'ORD-9', status: 'draft', lines: [{ partNo: 'X1234', qty: 1 }] }]).map((x) => x.idem_key).sort().join() === [conf[0].idem_key, can[0].idem_key].sort().join());

  console.log('hooks never throw');
  let threw = false;
  try {
    ev.onEnquiry(null);
    ev.onAnswered(undefined);
    ev.onOrderConfirmed({ soNumber: 'x', lines: 'not an array' });
    ev.onOrderCancelled(42);
  } catch (_) {
    threw = true;
  }
  check('bad input is ignored', !threw);

  console.log('writing (fake database)');
  ev._reset();
  const db = fakeDb();
  ev._setQuery(db);
  ev.onOrderConfirmed(o);
  ev.onOrderConfirmed(o); // the same order twice
  inquiries.record({ item: 'x', partNo: 'AB-1234', qty: 1, customer: CUST, outcome: 'na' });
  await ev.drain();
  check('written once per key', db.rows.size === 2 && ev.stats().written === 2 && ev.stats().duplicates === 1, ev.stats());
  check('queue empty after drain', ev.stats().inQueue === 0);
  check('parts noted', db.parts.has('CTWB0012') && db.parts.has('AB1234'));

  ev._reset();
  const flaky = fakeDb({ fail: 2 });
  ev._setQuery(flaky);
  ev.onOrderConfirmed(o);
  await ev.drain();
  check('failed write kept for retry', ev.stats().inQueue === 1 && flaky.rows.size === 0);
  await ev.drain();
  await ev.drain();
  check('written on a later try', flaky.rows.size === 1 && ev.stats().inQueue === 0, ev.stats());

  ev._reset();
  ev._setQuery(fakeDb({ missing: true }));
  ev.onOrderConfirmed(o);
  await ev.drain();
  check('table missing (022 not applied) → dropped, not kept', ev.stats().inQueue === 0 && ev.stats().dropped === 1, ev.stats());

  ev._reset();
  ev._setQuery(fakeDb({ fail: 99 }));
  for (let i = 0; i < ev.MAX_QUEUE + 10; i++) ev.onEnquiry({ id: 'INQ-c' + i, partNo: 'CAP1234', qty: 1, at: new Date().toISOString() });
  check('queue capped', ev.stats().inQueue === ev.MAX_QUEUE && ev.stats().dropped === 10, ev.stats());
  ev._reset();

  console.log('backfill');
  let noUntil = false;
  try {
    await bf.run({});
  } catch (_) {
    noUntil = true;
  }
  check('needs `until`', noUntil);
  const UNTIL = '2026-12-05T00:00:00Z';
  const bdb = fakeDb();
  bdb.behaviorRows = [
    { id: 1, phone: CUST, account_id: null, data: { partNo: 'CT-WB 0012', qty: 4, outcome: 'na' }, at: '2026-11-20T05:00:00Z' },
    { id: 2, phone: CUST, account_id: 77, data: { partNo: 'AB1234', qty: 1, outcome: 'available' }, at: '2026-12-06T05:00:00Z' }, // after until
    { id: 3, phone: CUST, account_id: null, data: { item: 'bumper' }, at: '2026-11-21T05:00:00Z' }, // no part no
  ];
  const botO = { id: 'ORD-50', soNumber: '700', status: 'confirmed', confirmedAt: '2026-11-25T08:00:00Z', lines: [{ partNo: 'AB1234', qty: 2 }] };
  const portal = {
    ordersList: async () => [
      { order_id: 700, status: 'Confirmed', order_date: '2026-11-25T13:30:00', lines: [{ part_no: 'AB1234', quantity: 2 }] }, // the bot's
      { order_id: 701, status: 'Confirmed', buyer_id: 812, order_date: '2026-11-26T10:00:00', lines: [{ part_no: 'XY9876', final_quantity: 5 }, { part_no: 'XY-9876', quantity: 1 }] },
      { order_id: 702, status: 'Cancelled', order_date: '2026-11-27T10:00:00', lines: [{ part_no: 'ZZ5555', quantity: 3 }] },
      { order_id: 703, status: 'Confirmed', is_internal_transfer: true, order_date: '2026-11-27T10:00:00', lines: [{ part_no: 'ZZ5555', quantity: 9 }] },
      { order_id: 704, status: 'Confirmed', order_date: '2026-11-28T10:00:00', lines: [] },
      { order_id: 705, parent_order_id: 704, status: 'Confirmed', lines: [{ part_no: 'QQ1111', quantity: 2 }] },
    ],
  };
  const dry = await bf.run({ query: bdb, portal, botOrders: [botO], until: UNTIL });
  const by = dry.counts.by;
  check('dry run writes nothing', dry.dryRun && dry.written === 0 && bdb.rows.size === 0);
  check('enquiries only before `until`', by['backfill enquiry'] === 1, by);
  check('bot order from state', by['bot so_confirmed'] === 1, by);
  check('portal: own orders only, transfers out, child lines used, cancel recorded', by['portal so_confirmed'] === 3 && by['portal so_cancelled'] === 1 && dry.portalSkipped.bot === 1 && dry.portalSkipped.transfer === 1, { by, s: dry.portalSkipped });
  const s701 = dry.sample.concat(await (async () => (await bf.run({ portal, botOrders: [botO], until: UNTIL })).sample)()).find((x) => x.source_id === '701');
  check('portal account ref + lines summed', !s701 || (s701.customer_ref === 'acct:812' && s701.qty === 6), s701);
  const pr = bf.fromPortalOrders(await portal.ordersList(), [botO]).events.find((x) => x.source_id === '701');
  check('portal 701: 5+1 = 6, India time', pr.qty === 6 && pr.occurred_at === '2026-11-26T04:30:00.000Z', pr);
  const cancelledBot = bf.fromPortalOrders([{ order_id: 700, status: 'Cancelled', order_date: '2026-11-25T13:30:00', updated_at: '2026-11-26T09:00:00', lines: [] }], [botO]).events;
  check('portal cancel of a bot order → bot key', cancelledBot.length === 1 && cancelledBot[0].idem_key === 'socan:bot:ORD-50:AB1234', cancelledBot);

  const wet = await bf.run({ query: bdb, portal, botOrders: [botO], until: UNTIL, write: true });
  const again = await bf.run({ query: bdb, portal, botOrders: [botO], until: UNTIL, write: true });
  check('write, then again: nothing added the second time', wet.written === wet.counts.total && again.written === 0 && bdb.rows.size === wet.counts.total, { wet: wet.written, again: again.written, n: bdb.rows.size });
  const broken = await bf.run({ portal: { ordersList: async () => { throw new Error('portal down'); } }, botOrders: [botO], until: UNTIL });
  check('a source failing is reported, the rest still runs', broken.errors.length === 1 && broken.counts.total === 1, broken);

  off();
  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
