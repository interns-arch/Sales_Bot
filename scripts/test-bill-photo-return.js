'use strict';
// A customer's photo of our own bill (core/billReturns.fromPhoto, 7 Dec — Goel Auto Spares, CT-DL-26-27/4949,
// "Air filter 6 PC Return"). The model is stubbed; nothing is sent anywhere.
const os = require('os');
const path = require('path');
const fs = require('fs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'billphoto-'));
process.env.DATA_DIR = dir;
process.env.SHARED_DIR = dir;
fs.writeFileSync(path.join(dir, 'state.json'), '{}');
const config = require('../src/config');
config.gemini.apiKey = config.gemini.apiKey || 'test';
const ai = require('../src/core/ai');
const routes = require('../src/core/approvalRoutes');
const fyi = require('../src/core/fyi');
const br = require('../src/core/billReturns');

let pass = 0;
let fail = 0;
const ok = (c, what) => (c ? pass++ : (fail++, console.log('FAIL:', what)));

let answers = [];
ai.geminiJson = async () => answers.shift();
const told = [];
fyi.toOne = async (_s, phone, label, text) => told.push({ phone, label, text });
routes.returnRecipients = () => ({ '919999000001': 'Returns desk' });
require('../src/core/parts').brandsOf = async () => new Map();
const bot = { transport: { sendImage: async () => null } };
const buf = Buffer.from('x');
const hi = (en, h) => h;

const RETURN = {
  marked: true, wholeBill: false, invoiceNo: 'CT-DL-26-27/4949', customer: 'Goel Motors',
  lines: [{ sr: 2, partNo: '13780M76SA0', name: 'Air Filter', qty: 6, written: '6 PC Return' }],
};
const SECOND = { wholeBill: false, lines: [{ n: 1, returned: true, seen: '6 PC Return' }] };

(async () => {
  // 1. Our bill, return written -> returns desk told, customer told it is noted.
  answers = [RETURN, SECOND];
  let r = await br.fromPhoto(bot, { buffer: buf, mime: 'image/jpeg', chatId: 'wag-1@whapi' }, hi);
  ok(r && /Return note ho gaya/.test(r.reply) && /13780M76SA0\* × 6/.test(r.reply), 'customer hears the return is noted: ' + (r && r.reply));
  ok(told.length === 1 && /bill photo the customer sent/.test(told[0].text) && /CT-DL-26-27\/4949/.test(told[0].text), 'returns desk told once');
  ok(!/Prateek|Rahul|Thakur/i.test(r.reply), 'no staff names to the customer');

  // 2. The same bill again (personal chat after the group) -> not told twice.
  answers = [RETURN, SECOND];
  r = await br.fromPhoto(bot, { buffer: buf, mime: 'image/jpeg', chatId: '919350108021@cloud' }, hi);
  ok(r && /Return note/.test(r.reply) && told.length === 1, 'second photo of the same return: not told again');

  // 3. Our bill, nothing written, no caption -> asked what to do, no order.
  answers = [{ marked: false, wholeBill: false, lines: [], invoiceNo: 'CT-DL-26-27/5001', customer: 'X' }];
  r = await br.fromPhoto(bot, { buffer: buf, mime: 'image/jpeg', chatId: 'c3' }, hi);
  ok(r && /CT-DL-26-27\/5001 ki photo mil gayi/.test(r.reply) && /return/.test(r.reply), 'plain bill: asked what to do');

  // 4. Our bill, nothing written, with a caption -> the agent answers (null).
  answers = [{ marked: false, wholeBill: false, lines: [], invoiceNo: 'CT-DL-26-27/5001', customer: 'X' }];
  r = await br.fromPhoto(bot, { buffer: buf, mime: 'image/jpeg', chatId: 'c4', caption: 'ye wala dobara bhejo' }, hi);
  ok(r === null, 'plain bill with a caption: left to the agent');

  // 5. Another firm's bill (a list to buy from us) -> null, read as before.
  answers = [{ marked: false, wholeBill: false, lines: [], invoiceNo: 'INV/2026/778', customer: 'Some Supplier' }];
  r = await br.fromPhoto(bot, { buffer: buf, mime: 'image/jpeg', chatId: 'c5' }, hi);
  ok(r === null, "another firm's bill: not ours, read as before");

  // 6. Not read (model down) -> null.
  answers = [null];
  r = await br.fromPhoto(bot, { buffer: buf, mime: 'image/jpeg', chatId: 'c6' }, hi);
  ok(r === null, 'not read: null');

  // 7. Second look says no return (a tick only) -> plain bill question, nobody told.
  const before = told.length;
  answers = [{ ...RETURN, invoiceNo: 'CT-DL-26-27/5002' }, { wholeBill: false, lines: [{ n: 1, returned: false, seen: 'tick' }] }];
  r = await br.fromPhoto(bot, { buffer: buf, mime: 'image/jpeg', chatId: 'c7' }, hi);
  ok(r && /kya karna hai/.test(r.reply) && told.length === before, 'tick only: nobody told, asked what to do');

  // 8. Nobody set on the dashboard -> null (the agent hands it on; the customer is never told "noted" falsely).
  routes.returnRecipients = () => ({});
  answers = [{ ...RETURN, invoiceNo: 'CT-DL-26-27/5003' }, SECOND];
  r = await br.fromPhoto(bot, { buffer: buf, mime: 'image/jpeg', chatId: 'c8' }, hi);
  ok(r === null, 'nobody to tell: null');

  // 9. Invoice-number shape.
  ok(br.OUR_BILL.test('CT-DL-26-27/4949') && br.OUR_BILL.test('CT DL 26-27 / 12') && !br.OUR_BILL.test('INV-26-27/4949'), 'our invoice number shape');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
