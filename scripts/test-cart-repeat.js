#!/usr/bin/env node
'use strict';
// ONE MESSAGE ADDS A PART ONCE, OFFLINE (founder, 5 Nov; live, Vinod Automobile, ORD-1667: 3 became 6).
//   node scripts/test-cart-repeat.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = path.join(os.tmpdir(), 'autoflow-cartrepeat-' + process.pid);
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
  availability.resolve = async (lines) => lines.map((l) => ({ item: l.item, partNo: l.item, qty: l.qty, available: 4, source: 'portal', price: 1130.5, rate: 1130.5, mrp: 1330, name: 'Shocker' }));
  const orders = require('../src/core/orders');
  orders.recheckUnchecked = async () => ({ still: 0 });
  const { addToOrder } = require('../src/agent/tools/orders');
  const CHAT = 'wag-120363000000000777@whapi';
  const customer = { buyerId: 7741, name: 'Test Motors', branchId: 23 };
  const cfg = (id, extra = {}) => ({ configurable: { chatId: CHAT, phone: '919000000777', customer, message: { id, body: '41800M67L02 3pcs' }, ...extra } });
  const qty = () => (orders.findDraft(CHAT).lines.find((l) => (l.partNo || l.item) === '41800M67L02') || {}).qty;
  const add = async (input, c) => JSON.parse(await addToOrder.invoke(input, c));
  const ITEM = [{ partNumber: '41800M67L02', qty: 3 }];

  let r = await add({ items: ITEM }, cfg('m1', { autoCart: true }));
  check('the stock check puts it in the cart', r.addedToCart === true && qty() === 3, r);
  r = await add({ items: ITEM, confirmed: true }, cfg('m1'));
  check('the agent adding it again on the same message changes nothing, even "confirmed"', r.alreadyInCart === true && qty() === 3, { r, qty: qty() });
  r = await add({ items: ITEM }, cfg('m1'));
  check('...nor without "confirmed", and nothing to ask', r.alreadyInCart === true && !r.needsAnswer && qty() === 3, r);

  r = await add({ items: ITEM }, cfg('m2'));
  check('a later message with the same part asks: more, or said again?', r.needsAnswer === true && /total 6/.test(r.doubts[0].question) && qty() === 3, r);
  r = await add({ items: ITEM, confirmed: true }, cfg('m2'));
  check('..."confirmed" in that same message is not their answer', r.needsAnswer === true && qty() === 3, r);
  r = await add({ items: ITEM, confirmed: true }, cfg('m3'));
  check('...their answer in the next message adds it', r.addedToCart === true && qty() === 6, { r, qty: qty() });

  const OTHER = 'wag-120363000000000778@whapi';
  const cfg2 = (id) => ({ configurable: { chatId: OTHER, phone: '919000000778', customer, message: { id, body: 'x' } } });
  await add({ items: ITEM }, cfg2('a1'));
  r = await add({ items: ITEM, confirmed: true }, cfg2('a2'));
  check('"confirmed" with no question ever asked does not double it', r.needsAnswer === true && orders.findDraft(OTHER).lines[0].qty === 3, r);

  const OWN = 'wag-120363000000000779@whapi';
  const cfgOwn = { configurable: { chatId: OWN, phone: '919000000779', customer } };
  await add({ items: ITEM }, cfgOwn);
  r = await add({ items: ITEM, confirmed: true }, cfgOwn);
  check("the bot's own runs carry no message and add as they did", r.addedToCart === true && orders.findDraft(OWN).lines[0].qty === 6, r);

  const NEW = 'wag-120363000000000780@whapi';
  r = await add({ items: [...ITEM, { partNumber: 'ABC123XYZ', qty: 2 }] }, { configurable: { chatId: NEW, phone: '919000000780', customer, message: { id: 'n1', body: 'x' }, autoCart: true } });
  r = await add({ items: [...ITEM, { partNumber: 'DEF456XYZ', qty: 1 }] }, { configurable: { chatId: NEW, phone: '919000000780', customer, message: { id: 'n1', body: 'x' } } });
  const lines = orders.findDraft(NEW).lines;
  check('in one call, the part already there stays and the new part goes in', lines.find((l) => l.partNo === '41800M67L02').qty === 3 && lines.some((l) => l.partNo === 'DEF456XYZ'), lines.map((l) => [l.partNo, l.qty]));

  console.log(`\n${pass} passed, ${fail} failed`);
  try {
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch (_) {
    /* a temp folder */
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
