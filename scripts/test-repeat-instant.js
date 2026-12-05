'use strict';
// A repeat order warned at once, with the time (founder, 30 Nov: "if agent or customer punch order same order again
// after some time or instantly then bot warn. this item is punch recently with time"). Portal stubbed.
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-repinst-' + process.pid);
fs.rmSync(D, { recursive: true, force: true });
fs.mkdirSync(D, { recursive: true });
fs.writeFileSync(path.join(D, 'state.json'), '{}');
process.env.DATA_DIR = D;
for (const k of ['GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WHAPI_TOKEN']) delete process.env[k];
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); } };
const store = require('../src/store');
const portal = require('../src/integrations/dealerPortal');
let portalRows = [];
portal.recentOrders = async () => portalRows; // the portal's list, which may not show a brand-new order yet
const ro = require('../src/core/repeatOrder');
const t = (en, hi) => hi;
const pc = { buyerId: 8733, name: 'JAGDAMBE CAR SHINGAR' };
const line = (p, q = 2) => ({ partNo: p, item: p, qty: q, available: 9, source: 'portal' });

(async () => {
  const now = Date.now();
  // Placed by the bot a minute ago; not on the portal's list yet.
  store.orders().push({ id: 'ORD-A', status: 'confirmed', soNumber: '4708', confirmedAt: new Date(now - 60 * 1000).toISOString(), portalCustomer: pc, chatId: '917042722002@cloud', lines: [line('990J0M66TPX010'), line('37480M62S10', 3)] });
  const cart = { id: 'ORD-B', status: 'draft', portalCustomer: pc, chatId: '917042722002@cloud', lines: [line('990J0M66TPX010'), line('48110M66T10HLF', 1)] };
  store.orders().push(cart);
  const list = await ro.find(cart, now);
  check('instant: the order placed a minute ago is found though the portal does not list it yet', list.length === 1 && list[0].orderId === '4708' && list[0].partNo === '990J0M66TPX010', list);
  const q = await ro.question(cart, t, { phone: '917042722002', customer: pc });
  check('the warning names the order and the time, and how long ago', /order 4708, 30 Nov|order 4708, \d{1,2} \w{3}, \d{1,2}:\d{2} (am|pm) \(1 min pehle\)/.test(q || ''), q);
  check('...and asks whether to repeat', /Order repeat karna hai\? \(haan \/ nahi\)/.test(q || ''), q);

  // After some time: placed 3 hours ago, on the portal's list.
  const cart2 = { id: 'ORD-C', status: 'draft', portalCustomer: pc, chatId: 'c', lines: [line('11111M11A11')] };
  store.orders().push(cart2);
  portalRows = [{ order_id: 4690, order_date: new Date(now - 3 * 3600 * 1000 + 5.5 * 3600 * 1000).toISOString().replace('Z', ''), customer_name: 'JAGDAMBE CAR SHINGAR', status: 'confirmed', do_status: 'confirmed', lines: [{ part_no: '11111M11A11', quantity: 4 }] }];
  const q2 = await ro.question(cart2, t, null);
  check('after some time: warned with "3 ghante pehle"', /order 4690, .*\(3 ghante pehle\)/.test(q2 || ''), q2);

  // Another customer's order is not a repeat.
  const cart3 = { id: 'ORD-D', status: 'draft', portalCustomer: { buyerId: 1, name: 'Other Motors' }, chatId: 'd', lines: [line('990J0M66TPX010')] };
  store.orders().push(cart3);
  check("another customer's order: no warning", (await ro.find(cart3, now)).length === 0);

  // Placed more than the window ago: no warning.
  store.orders().push({ id: 'ORD-E', status: 'confirmed', soNumber: '3000', confirmedAt: new Date(now - 30 * 24 * 3600 * 1000).toISOString(), portalCustomer: pc, lines: [line('22222M22B22')] });
  const cart4 = { id: 'ORD-F', status: 'draft', portalCustomer: pc, chatId: 'f', lines: [line('22222M22B22')] };
  store.orders().push(cart4);
  check('an order a month old: no warning', (await ro.find(cart4, now)).length === 0);

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(D, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
