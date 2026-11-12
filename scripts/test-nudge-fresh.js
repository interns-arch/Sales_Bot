'use strict';
// Every cart reminder checks MRP and stock again first, and shows stock against what they asked for (founder, 12 Nov).
process.env.DATA_DIR = require('path').join(require('os').tmpdir(), 'ct-nudge-fresh-' + process.pid);
require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
require('fs').mkdirSync(process.env.DATA_DIR, { recursive: true });
for (const k of ['DEALER_PORTAL_BASE_URL', 'WHAPI_TOKEN', 'GEMINI_API_KEY']) process.env[k] = '';
const store = require('../src/store');
const nudge = require('../src/core/cartNudge');
const availability = require('../src/core/availability');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };
const t = (en, hi) => hi;
const line = (partNo, qty, available, mrp = 100, rate = 89) => ({ partNo, item: partNo, qty, available, mrp, rate, pricedForCustomer: true, source: 'portal', name: partNo + ' Oil Filter', brand: 'MARUTI' });
(async () => {
  const order = { id: 'ORD-F1', chatId: 'wag-1@whapi', status: 'draft', portalCustomer: { buyerId: 336, name: 'M/S Car Shoppe' }, lines: [line('A1', 10, 30), line('B2', 5, 8), line('C3', 4, 6, 200, 180), line('D4', 2, 9)] };
  store.orders().push(order);
  let asked = null;
  // Now: A1 down to 3 (asked 10), B2 down to 6 (asked 5, going fast), C3 MRP up, D4 sold out.
  availability.resolve = async (lines, who) => ((asked = { lines, who }), [
    { partNo: 'A1', item: 'A1', brand: 'MARUTI', available: 3, mrp: 100, rate: 89, pricedForCustomer: true, source: 'portal', name: 'A1 Oil Filter' },
    { partNo: 'B2', item: 'B2', brand: 'MARUTI', available: 6, mrp: 100, rate: 89, pricedForCustomer: true, source: 'portal', name: 'B2 Oil Filter' },
    { partNo: 'C3', item: 'C3', brand: 'MARUTI', available: 20, mrp: 220, rate: 198, pricedForCustomer: true, source: 'portal', name: 'C3 Oil Filter' },
    { partNo: 'D4', item: 'D4', brand: 'MARUTI', available: 0, mrp: 100, rate: 89, pricedForCustomer: true, source: 'unavailable', name: 'D4 Oil Filter' },
  ]);
  const rows = await nudge.freshen(order);
  check('asked again, for this customer, every line with its quantity', asked && asked.who.buyerId === 336 && asked.lines.map((x) => x.item + 'x' + x.qty).join() === 'A1x10,B2x5,C3x4,D4x2', asked);
  const { text, sellable } = nudge.freshText(rows, 'cart', t);
  check('less than asked: highlighted with what is left and what they asked', /\*A1\* × 10/.test(text) && /⚠️ \*Sirf 3 bache hain\* — aapne 10 maange the/.test(text), text);
  check('going fast: said, with no count of ours', /\*B2\* × 5[\s\S]*✅ 5 pcs available hain · ⏳ stock tezi se ja raha hai/.test(text) && !/6 pcs|6 bache/.test(text), text);
  check('MRP as it is now, with what it was', /MRP: ₹220\/pc \(MRP pehle ₹200 tha\)/.test(text), text);
  check('an available part: brand, MRP, discount, stock, final rate last', /\*C3\* × 4 — C3 Oil Filter\n   Brand: MARUTI\n   MRP: ₹220\/pc \(MRP pehle ₹200 tha\)\n   Discount: 10%\n   ✅ 4 pcs available hain\n   \*Final rate: ₹198\/pc\*/.test(text), text);
  check('a sold-out part: no price, no final rate', /\*D4\* × 2 — D4 Oil Filter\n   ❌ Ab stock mein nahi hai(\n|$)/.test(text), text);
  const plain = nudge.freshText([{ line: { partNo: 'E5', item: 'E5', qty: 1, available: 4, mrp: 150, source: 'portal', name: 'E5 Wiper' }, was: { available: 4, mrp: 150 }, checked: true }], 'cart', t).text;
  check('no customer rate: no discount, MRP is the final rate', /Discount: nahi/.test(plain) && /\*Final rate: ₹150\*/.test(plain) && !/Brand/.test(plain), plain);
  check('plenty in stock: their number only', /\*C3\* × 4[\s\S]*✅ 4 pcs available hain(?! ·)/.test(text) && !/20 pcs/.test(text), text);
  check('sold out: said so', /\*D4\* × 2[\s\S]*❌ Ab stock mein nahi hai/.test(text), text);
  check('a blank line between parts, the question at the end', /\n\n• \*B2\*/.test(text) && /Order punch kar dun\? \(haan \/ nahi\)$/.test(text) && sellable === 3, text);
  check('the cart now holds the new figures', order.lines[0].available === 3 && order.lines[2].mrp === 220 && order.lines[0].qty === 10);
  // all gone
  const none = nudge.freshText([{ line: line('Z9', 2, 0), was: { available: 5, mrp: 100 }, checked: true }], 'cart', t);
  check('nothing left: no "punch it?", says they are out of stock', none.sellable === 0 && /ab stock mein nahi hain/.test(none.text) && !/punch/.test(none.text), none.text);
  // portal silent
  availability.resolve = async () => { throw new Error('timeout'); };
  check('portal did not answer: null (the saved figures go, as before)', (await nudge.freshen(order)) === null);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
