'use strict';
// The dashboard's Payments tab shows who sent each payment, from where, what the photo says, and its photos
// (founder, 14 Nov).
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-pay-tab-' + process.pid);
process.env.SHARED_DIR = path.join(process.env.DATA_DIR, 'shared');
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const approvalLog = require('../src/core/approvalLog');
const reg = require('../src/core/paymentRegister');
const payments = require('../src/core/payments');
const dashboardData = require('../src/core/dashboardData');

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)); } };
const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]).toString('base64');

// One from the register (a group, an agent, two photos); one older, only in the 30-day requests (a direct chat).
approvalLog.record({ kind: 'payment', id: 'PAY-TN88', event: 'claimed', by: 'agent Rajeev', customer: 'Saini Auto', amount: 5786.61 });
reg.record({ req: { id: 'PAY-TN88', customer: 'Saini Auto', buyerId: 8485, ocr: { kind: 'upi', amount: 2000, number: '6318986', bank: 'Paytm', date: '2026-11-14' } }, photos: [{ base64: jpg, mime: 'image/jpeg' }, { base64: jpg, mime: 'image/jpeg' }], from: '919217030413', senderName: 'Rajeev', role: 'staff', chatId: 'wag-1@whapi', groupName: 'CarTrends Sales Order', isGroup: true, wrote: 'Saini Auto Najafgarh' });
approvalLog.record({ kind: 'payment', id: 'PAY-OLD1', event: 'claimed', by: 'customer (919555305455)', customer: 'Ashish Motor', amount: 7561 });
const old = payments.open({ chatId: '919555305455@cloud', phone: '919555305455', customer: 'Ashish Motor', buyerId: 1751, fresh: true });
payments.requests.delete(old.id);
old.id = 'PAY-OLD1';
old.ocr = { kind: 'cheque', amount: 2000, number: '330760', bank: 'Central Bank of India' };
old.claim = 'cheque diya';
payments.save(old);

const rows = dashboardData.build().payments;
const a = rows.find((r) => r.id === 'PAY-TN88');
check('a registered payment: sender, role, phone', a && a.sentBy === 'Rajeev' && a.sentByRole === 'staff' && a.sentByPhone === '919217030413', a);
check("...the group's name", a.from === 'CarTrends Sales Order' && a.fromType === 'group', a);
check('...what the photo says', a.payKind === 'upi' && a.paidAmount === 2000 && a.txnNo === '6318986' && a.bank === 'Paytm' && a.photoDate === '2026-11-14' && a.wrote === 'Saini Auto Najafgarh', a);
check('...and both its photos', a.photos.length === 2 && a.photos.every((n) => /^PAY-TN88-\d-/.test(n)), a.photos);
const b = rows.find((r) => r.id === 'PAY-OLD1');
check('an older payment: from the request still held — direct chat, sender number', b && b.fromType === 'direct' && /direct chat/.test(b.from) && b.sentByPhone === '919555305455' && b.sentByRole === 'customer', b);
check('...its cheque no., bank and words', b.payKind === 'cheque' && b.txnNo === '330760' && b.bank === 'Central Bank of India' && b.wrote === 'cheque diya' && b.photos.length === 0, b);
check('the photo file names fit the download route', a.photos.every((n) => /^PAY-[A-Z0-9]+-\d+-[0-9TZ-]+\.(jpg|png|webp|pdf)$/.test(n)), a.photos);

fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
