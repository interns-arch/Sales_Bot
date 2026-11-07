#!/usr/bin/env node
'use strict';
// PIECES IN ONE BOX (founder, 7 Nov: "if customer say 1 box/case/peti bot know how much pcs it has inside the pack ...
// it also say in 1 box/case/petti how much quantity it contain if any part has no pack size then not show pack size").
// Made-up prices; nothing is sent. No database, WhatsApp, portal or model.
//
//   npm run test:pack-box
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-pack-box-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_URL', 'WHAPI_TOKEN', 'SENSIBOT_API_KEY']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};
const packs = require('../src/core/packs');
const partCard = require('../src/core/partCard');
const orders = require('../src/core/orders');
const { partFacts } = require('../src/agent/tools/partFacts');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 400) : ''}`);
}
const t = (en, hi) => hi || en;

console.log('[1] The list');
check('Milex additive CT003529: 500 in a box', packs.pcsOf('CT003529') === 500);
check('...written any way', packs.pcsOf('ct-003529') === 500);
check('"PV A30 480 GREEN" with its spaces', packs.pcsOf('PV A30 480 GREEN') === 480);
check('a part sold one to a box: no pack size', packs.pcsOf('5W403.5LTRS') === null);
check('"BOX NOT AVAILABLE": no pack size', packs.pcsOf('FMN809290100P2P') === null);
check('a part not on the list: none', packs.pcsOf('33400M68P21') === null);
const raw = fs.readFileSync(path.join(__dirname, '../src/core/packs.json'), 'utf8');
check('no MRP or stock kept from the sheet', !/mrp|stock/i.test(raw.replace(/"name": "[^"]*"/g, '')));

console.log('\n[2] The card');
const line = { partNo: 'CT003529', partName: 'MILEX PETROL FUEL ADDITIVE 500X5ML', mrp: 10, rate: 8, pricedForCustomer: true, available: 7000, qty: 2, qtyKnown: true };
const card = partCard.render([line], t);
console.log(card.split('\n').map((l) => '      | ' + l).join('\n'));
check('2 pcs asked: priced for 2 pcs', /Qty 2 = ₹16/.test(card), card);
check('...and says one box holds 500, at the per-piece rate', /📦 1 box\/peti = 500 pcs = ₹4,000/.test(card), card);
const plain = partCard.render([{ ...line, partNo: '33400M68P21' }], t);
check('no pack size: nothing about boxes', !/box/i.test(plain), plain);
const rows = partCard.render(Array.from({ length: 6 }, () => line), t);
check('a long list says it too, short', /📦 1 box = 500 pcs/.test(rows), rows.split('\n')[0]);
check('the model is told the box size', partFacts(line).piecesPerBox === 500 && !('piecesPerBox' in partFacts({ ...line, partNo: '33400M68P21' })));

console.log('\n[3] "2 peti" into the cart');
const order = { lines: [] };
orders.addLines(order, [{ partNo: 'CT003529', item: 'CT003529', qty: 2, unit: 'box' }]);
check('2 boxes of a known size: 1000 pcs', order.lines[0].qty === 1000 && order.lines[0].unit === 'pcs', order.lines[0]);
orders.addLines(order, [{ partNo: '33400M68P21', item: '33400M68P21', qty: 3, unit: 'box' }]);
check('size not known: stays 3 box', order.lines[1].qty === 3 && order.lines[1].unit === 'box', order.lines[1]);
check('to pieces, for add_to_order', JSON.stringify(packs.toPieces(3, 'CT003529')) === JSON.stringify({ qty: 1500, pcs: 500, boxes: 3 }) && packs.toPieces(3, '33400M68P21') === null);

async function cart() {
  console.log('\n[4] Already in the cart, then "2 peti" (test chat, 7 Nov: the cart said 601, "600 of 601 in stock")');
  const availability = require('../src/core/availability');
  const asked = [];
  // The portal confirms no more than it is asked about.
  availability.resolve = async (ls) => ls.map((l) => (asked.push(l.qty), { item: l.item, partNo: l.item, qty: l.qty, available: Math.min(l.qty, 7800), source: 'portal', mrp: 23.25, rate: 23.25, name: 'MASKING TAPE' }));
  orders.recheckUnchecked = async () => ({ still: 0 });
  const { addToOrder } = require('../src/agent/tools/orders');
  const customer = { buyerId: 8366, name: 'Customer Testing', branchId: 23 };
  const cfg = (chatId, id) => ({ configurable: { chatId, phone: '919000088001', customer, message: { id, body: 'x' } } });
  const add = async (chatId, input, id) => JSON.parse(await addToOrder.invoke(input, cfg(chatId, id)));
  const line = (chatId) => orders.findDraft(chatId).lines.find((l) => l.partNo === 'M6124X2050300');
  const A = 'sim-pack-a';
  await add(A, { items: [{ partNumber: 'M6124X2050300', qty: 1 }] }, 'a1');
  let r = await add(A, { items: [{ partNumber: 'M6124X2050300', qty: 2, boxes: 2 }] }, 'a2');
  if (r.needsAnswer) r = await add(A, { items: [{ partNumber: 'M6124X2050300', qty: 2, boxes: 2 }], confirmed: true }, 'a3');
  check('"2 peti" is the whole quantity: 600, not 601', line(A).qty === 600, { r, line: line(A) });
  check('...and in stock, not "partly"', !line(A).partial && line(A).available >= 600, line(A));
  check('...the tool says it replaced what was there', (r.boxesAsPieces || [])[0] && r.boxesAsPieces[0].replacedWhatWasInCart === true, r);

  console.log('\n[5] More pieces on top: stock checked for the new total');
  const B = 'sim-pack-b';
  await add(B, { items: [{ partNumber: 'M6124X2050300', qty: 5 }] }, 'b1');
  asked.length = 0;
  r = await add(B, { items: [{ partNumber: 'M6124X2050300', qty: 600 }] }, 'b2');
  check('one question for "600" AND "already 5 in the cart"', r.needsAnswer && r.doubts.length === 1 && /pehle se cart mein 5/.test(r.doubts[0].question) && /600/.test(r.doubts[0].question), r);
  r = await add(B, { items: [{ partNumber: 'M6124X2050300', qty: 600 }], confirmed: true }, 'b3');
  check('they said add: 605, checked at 605', line(B).qty === 605 && asked.includes(605), { qty: line(B).qty, asked });
  check('...in stock, not "600 of 605"', !line(B).partial && line(B).available === 605, line(B));
}

cart()
  .then(() => {
    console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
    process.exit(failures ? 1 : 0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
