#!/usr/bin/env node
'use strict';
// OUR STAFF SEND ONLY A PART NUMBER (founder, 8 Dec; live, Ronak, J9008562: 1 piece went in the cart and the card
// said "In stock (1)" with 3 there). Nothing is added: the actual stock is shown and how many is asked.
//   node scripts/test-staff-no-qty.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = path.join(os.tmpdir(), 'autoflow-staffnoqty-' + process.pid);
fs.mkdirSync(scratch, { recursive: true });
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
Object.assign(process.env, { DATA_DIR: scratch, SHARED_DIR: scratch, DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WA_CLOUD_TOKEN: '', WHAPI_TOKEN: '' });
require('dotenv').config = () => ({});

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass++;
    console.log('  PASS ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail).slice(0, 500) : ''));
  }
};

(async () => {
  const availability = require('../src/core/availability');
  availability.resolve = async (lines) => lines.map((l) => ({ item: l.item, partNo: l.item, qty: l.qty, available: 3, source: 'portal', price: 5659, rate: 5659, mrp: 5659, name: 'FASCIA BUMPER' }));
  const orders = require('../src/core/orders');
  orders.recheckUnchecked = async () => ({ still: 0 });
  const salesOrder = require('../src/core/salesOrder');
  const STAFF = '919289015770';
  salesOrder.isSalesPerson = (p) => String(p).replace(/\D/g, '') === STAFF;
  const staffOrders = require('../src/agent/tools/staffOrders');
  let detailsAsked = null;
  staffOrders.partDetails.invoke = async (input) => {
    detailsAsked = input;
    return JSON.stringify({ show: '• *J9008562*\n  Stock: ✅ 3 available', askQuantity: 'how many?' });
  };
  const { addToOrder } = require('../src/agent/tools/orders');
  const customer = { buyerId: 7741, name: 'Customer Testing', branchId: 23 };
  let n = 0;
  const cfg = (chatId, phone, body) => ({ configurable: { chatId, phone, customer, message: { id: 'm' + ++n, body } } });
  const add = async (input, c) => JSON.parse(await addToOrder.invoke(input, c));
  const qty = (chat) => ((orders.findDraft(chat) || { lines: [] }).lines.find((l) => (l.partNo || l.item) === 'J9008562') || {}).qty;
  const ITEM = [{ partNumber: 'J9008562', qty: 1 }];

  const A = STAFF + '@cloud';
  let r = await add({ items: ITEM }, cfg(A, STAFF, '*J9008562*'));
  check('staff, "*J9008562*" alone: nothing added', r.added === false && r.noQuantitySaid === true && !qty(A), r);
  check('...the actual stock is shown', /3 available/.test(r.show || '') && detailsAsked && detailsAsked.items[0].partNumber === 'J9008562' && !detailsAsked.items[0].qty, { r, detailsAsked });

  r = await add({ items: ITEM }, cfg(A, STAFF, 'J9008562 available hai?'));
  check('staff, "J9008562 available hai?": nothing added', r.added === false && !qty(A), r);

  r = await add({ items: [{ partNumber: 'J9008562', qty: 3 }] }, cfg(A, STAFF, 'J9008562 3 pcs'));
  check('staff, "J9008562 3 pcs": added 3', r.addedToCart === true && qty(A) === 3, { r, q: qty(A) });

  const B = 'wag-120363000000000901@whapi';
  r = await add({ items: [{ partNumber: 'J9008562', qty: 2 }] }, cfg(B, STAFF, '2'));
  check('staff answering "how many?" with "2": added', r.addedToCart === true && qty(B) === 2, { r, q: qty(B) });

  const C = 'wag-120363000000000902@whapi';
  r = await add({ items: [{ partNumber: 'J9008562', qty: 2 }] }, cfg(C, STAFF, 'J9008562 do pcs'));
  check('staff, "J9008562 do pcs": added', r.addedToCart === true && qty(C) === 2, { r, q: qty(C) });

  const D = '919000000555@cloud';
  r = await add({ items: ITEM }, cfg(D, '919000000555', 'J9008562'));
  check('a customer, "J9008562" alone: nothing added, how many asked', r.added === false && r.noQuantitySaid === true && !qty(D), { r, q: qty(D) });
  r = await add({ items: [{ partNumber: 'J9008562', qty: 4 }] }, cfg(D, '919000000555', '4'));
  check('...their "4": added 4', r.addedToCart === true && qty(D) === 4, { r, q: qty(D) });
  const D2 = '919000000556@cloud';
  r = await add({ items: [{ partNumber: 'J9008562', qty: 2 }] }, cfg(D2, '919000000556', 'J9008562 2 pcs chahiye'));
  check('a customer, "J9008562 2 pcs chahiye": added 2', r.addedToCart === true && qty(D2) === 2, { r, q: qty(D2) });

  const q = require('../src/core/qtySaid');
  check('qtySaid: "J9008562 ka rate?" has no quantity', q.noQuantity('J9008562 ka rate?', ['J9008562']) === true);
  check('qtySaid: "haan" is not judged', q.noQuantity('haan', ['J9008562']) === false);
  check('qtySaid: "J9008562 x5" has one', q.noQuantity('J9008562 x5', ['J9008562']) === false);
  check('qtySaid: "45201-M55-R00 ek piece" has one', q.noQuantity('45201-M55-R00 ek piece', ['45201M55R00']) === false);
  check('qtySaid: "45201-M55-R00" written with dashes, none', q.noQuantity('45201-M55-R00', ['45201M55R00']) === true);

  const E = 'wag-120363000000000903@whapi';
  r = await add({ items: ITEM, confirmed: true }, cfg(E, STAFF, 'J9008562'));
  check('staff, bare part number even with confirmed: nothing added', r.added === false && !qty(E), { r, q: qty(E) });

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(scratch, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
