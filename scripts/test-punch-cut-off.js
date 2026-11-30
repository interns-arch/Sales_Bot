'use strict';
// A punch cut off before its answer came back is never punched twice (founder, 30 Nov: "JAGDAMBE CAR SHINGAR why his
// today order punch twice"; live, ORD-2166: a restart cut the punch, the portal made 4708, the second "haan" made 4718).
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-punchcut-' + process.pid);
fs.rmSync(D, { recursive: true, force: true });
fs.mkdirSync(D, { recursive: true });
fs.writeFileSync(path.join(D, 'state.json'), '{}');
process.env.DATA_DIR = D;
for (const k of ['GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WHAPI_TOKEN']) delete process.env[k];
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); } };

const store = require('../src/store');
const portal = require('../src/integrations/dealerPortal');
const orders = require('../src/core/orders');
require('../src/core/lossBilling').checkOrder = async () => null;
// The fresh stock check before a punch: the lines as they are, in stock.
require('../src/core/availability').resolve = async (ls) => ls.map((l) => ({ ...l, partNo: l.partNo || l.item, available: 9, source: 'portal', rate: 10 }));
require('../src/core/orderMap').record = async () => true;
let confirms = 0;
let cutOff = true;
const portalOrders = [];
portal.confirm = async (o) => {
  confirms++;
  const id = String(4707 + confirms);
  portalOrders.push({ order_id: id, at: Date.now(), parts: o.lines.map((l) => l.partNo) });
  if (cutOff) { const e = new Error('the operation was aborted due to timeout'); throw e; } // the answer never came back
  return { soNumber: id };
};
let looked = 0;
portal.punchedAlready = async (o, since) => {
  looked++;
  const want = o.lines.map((l) => l.partNo).sort().join('|');
  const hit = portalOrders.find((x) => x.at >= since && x.parts.sort().join('|') === want);
  return hit ? hit.order_id : null;
};

(async () => {
  const lines = [{ partNo: '990J0M66TPX010', item: '990J0M66TPX010', qty: 2, available: 5, source: 'portal', rate: 2093 }, { partNo: '37480M62S10', item: '37480M62S10', qty: 3, available: 9, source: 'portal', rate: 500 }];
  const order = { id: 'ORD-2166', chatId: '917042722002@cloud', status: 'draft', lines, portalCustomer: { buyerId: 8733, name: 'JAGDAMBE CAR SHINGAR' }, createdAt: new Date().toISOString(), quotedAt: Date.now() };
  store.orders().push(order);

  let err = null;
  try { await orders.confirm(order, { approvedBy: 'Himanshu' }); } catch (e) { err = e; }
  check('the first punch is cut off: the portal made 4708, the bot never heard', err && confirms === 1 && !order.soNumber && order.punchSentAt, { err: err && err.message, confirms, so: order.soNumber });

  cutOff = false;
  const r = await orders.confirm(order, { approvedBy: 'Himanshu' });
  check('"haan" again: the portal order 4708 is found and taken, no second punch', r.soNumber === '4708' && r.alreadyPunched && confirms === 1 && order.soNumber === '4708' && order.status === 'confirmed', { r, confirms });
  check('...and the mark is cleared', !order.punchSentAt);

  // A normal punch: nothing looked up, one punch, the mark cleared.
  const o2 = { id: 'ORD-2167', chatId: '917042722002@cloud', status: 'draft', lines: [{ partNo: 'A1', item: 'A1', qty: 1, available: 1, source: 'portal', rate: 10 }], portalCustomer: { buyerId: 1, name: 'X' }, createdAt: new Date().toISOString(), quotedAt: Date.now() };
  store.orders().push(o2);
  const lookedBefore = looked;
  const r2 = await orders.confirm(o2, { approvedBy: 'Himanshu' });
  check('a normal punch: punched once, no lookup, no mark left', r2.soNumber && looked === lookedBefore && !o2.punchSentAt && confirms === 2, { r2, looked, confirms });

  // Cut off, and the portal made nothing: punched again (once).
  const o3 = { id: 'ORD-2168', chatId: 'c', status: 'draft', lines: [{ partNo: 'B2', item: 'B2', qty: 1, available: 1, source: 'portal', rate: 10 }], portalCustomer: { buyerId: 2, name: 'Y' }, createdAt: new Date().toISOString(), quotedAt: Date.now() };
  store.orders().push(o3);
  o3.punchSentAt = Date.now() - 1000;
  const r3 = await orders.confirm(o3, { approvedBy: 'Himanshu' });
  check('marked but the portal has no such order: punched normally', r3.soNumber && !r3.alreadyPunched && confirms === 3, { r3, confirms });

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(D, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
