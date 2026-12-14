'use strict';
// Repeat pitch (founder, 14 Dec): "if customer want to change quantity then can bot do this … and make line space
// between parts". node scripts/test-repeat-change.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpchange-'));
process.env.DATA_DIR = dir;
process.env.SHARED_DIR = dir;
process.env.DEALER_PORTAL_URL = '';
process.env.GEMINI_API_KEY = '';

let pass = 0;
let fail = 0;
const check = (name, ok, extra) => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? '✅' : '❌'} ${name}${!ok && extra !== undefined ? ' — ' + JSON.stringify(extra) : ''}`);
};

const repeat = require('../src/core/repeatSuggest');
const advance = require('../src/agent/tools/advance');
const orders = require('../src/agent/tools/orders');

let yes = false;
advance.saidYes = async () => yes;
const invoked = [];
orders.addToOrder = { invoke: async (a) => (invoked.push(['add', a]), JSON.stringify({ addedToCart: true })) };
orders.confirmOrder = { invoke: async (a) => (invoked.push(['confirm', a]), JSON.stringify({ placed: true, formSays: 'Order placed' })) };
const { repeatOffer } = require('../src/agent/tools/repeatOffer');

const chatId = 'wag-1@whapi';
const open = () =>
  repeat.offers.set(chatId, {
    buyerId: 7,
    customer: 'Test Motors',
    at: Date.now(),
    parts: [
      { partNo: 'CTHNKAM889WP', name: 'Horn · Windtone · All Cars', qty: 5, stock: 395 },
      { partNo: 'CT001 GREEN', name: 'Coolant · Green 1 Ltr · All Cars', qty: 20, stock: 103 },
    ],
  });
const call = async (args, body = 'x') => JSON.parse(await repeatOffer.invoke(args, { configurable: { chatId, phone: '919999999999', message: { body, from: '919999999999' } } }));

(async () => {
  // 1. The message: a blank line between parts, the MRP line under its part, how to change the quantity.
  const two = repeat.messageFor({}, [
    { partNo: 'CTHNKAM889WP', name: 'Horn · Windtone · All Cars', qty: 395, usual: 5, mrp: 1199, pct: 15, rate: 1019.15, priceKnown: true },
    { partNo: 'CT001 GREEN', name: 'Coolant · Green 1 Ltr · All Cars', qty: 103, usual: 20, mrp: 320, pct: 0, rate: 320, priceKnown: true },
  ]);
  check('blank line between the two parts', /abhi stock mein available hai\n {4}MRP ₹1,199 · Discount 15% → ₹1,019\.15\/pc\n\n2\. \*Coolant/.test(two), two);
  check('MRP shown for each part', /MRP ₹1,199/.test(two) && /MRP ₹320\/pc/.test(two), two);
  check('says how to change the quantity', /Quantity badalni ho to likhiye, jaise "CT001 GREEN 10"\./.test(two), two);
  check('question keeps the quantities', /CTHNKAM889WP × 5, CT001 GREEN × 20\? \(haan \/ nahi\)/.test(two));

  // 2. A quantity alone: noted, asked once more, nothing ordered.
  open();
  yes = false;
  let r = await call({ action: 'change', parts: [{ partNo: 'ct001green', qty: 10 }] }, 'CT001 GREEN 10');
  check('quantity alone -> changed, nothing ordered', r.changed === true && !invoked.length, r);
  check('asks again with their quantity', r.say === 'Theek hai ji 🙏 — CTHNKAM889WP × 5, CT001 GREEN × 10. Bhej dun? (haan / nahi)', r.say);
  check('pitch now holds their quantity', repeat.offerFor(chatId).parts.find((p) => p.partNo === 'CT001 GREEN').qty === 10);

  // 3. Their "haan" then: punched at their quantity.
  yes = true;
  r = await call({ action: 'accept' }, 'haan');
  const add = invoked.find((x) => x[0] === 'add');
  check('haan -> punched at their quantity', r.placed === true && add && add[1].items.some((i) => i.partNumber === 'CT001 GREEN' && i.qty === 10) && add[1].items.some((i) => i.partNumber === 'CTHNKAM889WP' && i.qty === 5), { r, add });
  check('pitch closed after the yes', !repeat.offerFor(chatId));

  // 4. Quantity + "bhej do" in one message: goes at once.
  invoked.length = 0;
  open();
  yes = true;
  r = await call({ action: 'change', parts: [{ partNo: 'CTHNKAM889WP', qty: 2 }] }, 'horn 2 bhej do');
  const add2 = invoked.find((x) => x[0] === 'add');
  check('quantity + bhej do -> punched at once', r.placed === true && add2 && add2[1].items.find((i) => i.partNumber === 'CTHNKAM889WP').qty === 2, { r, add2 });

  // 5. One part taken out: only the other goes.
  invoked.length = 0;
  open();
  yes = false;
  r = await call({ action: 'change', parts: [{ partNo: 'CTHNKAM889WP', qty: 0 }] }, 'horn nahi chahiye');
  check('part taken out -> only the other one asked', r.say === 'Theek hai ji 🙏 — CT001 GREEN × 20. Bhej dun? (haan / nahi)', r.say);

  // 6. Every part taken out: a no.
  open();
  r = await call({ action: 'change', parts: [{ partNo: 'CTHNKAM889WP', qty: 0 }, { partNo: 'CT001 GREEN', qty: 0 }] }, 'dono nahi chahiye');
  check('all taken out -> declined, nothing ordered', r.declined === true && !repeat.offerFor(chatId) && !invoked.length, r);

  // 7. A part not in the pitch: not changed, pitch stays open.
  open();
  r = await call({ action: 'change', parts: [{ partNo: 'XYZ123', qty: 4 }] }, 'XYZ123 4');
  check('part not in the pitch -> untouched, still open', r.changed === false && repeat.offerFor(chatId).parts.length === 2, r);

  // 8. A waited message never punches.
  open();
  yes = true;
  invoked.length = 0;
  r = JSON.parse(await repeatOffer.invoke({ action: 'change', parts: [{ partNo: 'CT001 GREEN', qty: 3 }] }, { configurable: { chatId, phone: '919999999999', message: { body: 'coolant 3 bhej do', _resumed: true } } }));
  check('a waited message only changes, never punches', r.changed === true && !invoked.length, r);

  console.log(`\n${fail ? '❌' : '✅'} ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.log('threw', e);
  process.exit(1);
});
