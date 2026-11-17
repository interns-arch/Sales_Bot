'use strict';
// The same UPI ref / cheque no. sent twice is flagged in the collection group (founder, 14 Nov: PAY-J0LF + PAY-2YSF).
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-pay-ref-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const payments = require('../src/core/payments');

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };

const a = payments.open({ chatId: '919555305455@cloud', phone: '919555305455', customer: 'Ashish Motor', buyerId: 1751, due: 7561 });
a.ocr = { kind: 'upi', amount: 2000, number: '006727567094', bank: 'Punjab National Bank' };
a.status = 'settled'; a.received = [{ amount: 2000 }];
payments.noteRef(a, a.ocr); payments.save(a);

check('its own request is never a repeat of itself', !payments.sameRef(a.ocr, a.id));

const b = payments.open({ chatId: 'wag-1@whapi', phone: '919210761664', customer: 'Sapna Motors', buyerId: 4921, due: 0, fresh: true });
const hit = payments.sameRef({ kind: 'upi', amount: 2000, number: '0067 2756 7094' }, b.id);
check('the same UPI ref (spaces aside) finds the earlier request', hit && hit.req.id === a.id, hit && hit.req.id);
const line = payments.repeatLine(hit, '006727567094');
check('the warning names it, the customer and that it was approved', /Same transaction no\. 006727567094/.test(line) && line.includes(a.id) && /Ashish Motor/.test(line) && /already approved/.test(line), line);
b.ocr = { kind: 'upi', amount: 2000, number: '006727567094' };
const text = payments.screenshotText(b, { repeat: line });
check('the warning sits right under the heading', text.split('\n')[1] === line, text.split('\n').slice(0, 3));

check('a different number is not flagged', !payments.sameRef({ kind: 'upi', amount: 2000, number: '006727567095' }, b.id));
check('same cheque no. with a different amount is not flagged', (() => { const c = payments.open({ chatId: 'x@cloud', customer: 'X', fresh: true }); payments.noteRef(c, { kind: 'cheque', amount: 56667, number: '330760' }); payments.save(c); return !payments.sameRef({ kind: 'cheque', amount: 28366, number: '330760' }, b.id) && Boolean(payments.sameRef({ kind: 'cheque', amount: 56667, number: '330760' }, b.id)); })());
check('a short or missing number is never matched', !payments.sameRef({ kind: 'upi', amount: 2000, number: '123' }, b.id) && !payments.sameRef({ kind: 'upi', amount: 2000 }, b.id));
check('a merged request keeps every number it saw', (() => { const d = payments.open({ chatId: 'y@cloud', customer: 'Y', fresh: true }); payments.noteRef(d, { kind: 'upi', number: 'T2611141259515991585464', amount: 4998 }); d.ocr = { kind: 'upi', number: 'T999999999999', amount: 100 }; payments.noteRef(d, d.ocr); payments.save(d); return Boolean(payments.sameRef({ kind: 'upi', number: 'T2611141259515991585464', amount: 4998 }, 'none')); })());
check('an open earlier one says it still waits', /still waiting/.test(payments.repeatLine({ req: { id: 'PAY-X', customer: 'Z', status: 'checking', received: [] }, when: Date.now() }, '1')));
check('a rejected earlier one says so', /rejected/.test(payments.repeatLine({ req: { id: 'PAY-X', customer: 'Z', status: 'waiting', received: [] }, when: Date.now() }, '1')));

console.log(`\n${pass} passed, ${fail} failed`);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
