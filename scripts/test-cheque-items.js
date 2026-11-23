'use strict';
// Several cheques in one photo, and the cheque number from the bottom code line (founder, 17 Nov; live, Kalra Motors:
// "Kindly collect these two cheques" — 006490 sent 7 Nov and 006504 sent that morning — read as one cheque "018475",
// the bank code every Kalra cheque carries, and sent to the collection group again).
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-cheq-' + process.pid);
fs.rmSync(D, { recursive: true, force: true });
fs.mkdirSync(D, { recursive: true });
process.env.DATA_DIR = D;
process.env.SHARED_DIR = D;
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const config = require('../src/config');
config.sharedDir = D;
const ai = require('../src/core/ai');
const reg = require('../src/core/paymentRegister');
const dupes = require('../src/core/paymentDupes');
const payments = require('../src/core/payments');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };

check('cheque no. = first 6 digits of the code line', ai._chequeNoOf('006490 110240175 018475 29') === '006490');
check('...with the printed symbols', ai._chequeNoOf('⑈006504⑈ 110240175⑆ 018475⑈ 29') === '006504');
check('...nothing when there is no code line', ai._chequeNoOf('') === null);

// What was sent before.
const where = { type: 'group', name: 'CarTRENDS 🤝 Kalra Motor', chatId: 'wag-1@whapi' };
reg.record({ req: { id: 'PAY-E6HR', customer: 'Kalra Motors', ocr: { kind: 'cheque', amount: 18916, number: '006490', bank: 'HDFC', date: '2026-11-22' } }, from: '919910561996', senderName: 'N Kalra', chatId: where.chatId, groupName: where.name, isGroup: true });
reg.record({ req: { id: 'PAY-16YF', customer: 'Kalra Motors', ocr: { kind: 'cheque', amount: 7696, number: '006504', bank: 'HDFC', date: '2026-11-28' } }, from: '919910561996', senderName: 'N Kalra', chatId: where.chatId, groupName: where.name, isGroup: true });

// 1. Both cheques again: not sent.
const both = { kind: 'cheque', amount: 18916, number: '006490', items: [
  { kind: 'cheque', amount: 18916, number: '006490', bank: 'HDFC', date: '2026-11-22' },
  { kind: 'cheque', amount: 7696, number: '006504', bank: 'HDFC', date: '2026-11-28' },
] };
const hit = dupes.find({ ocr: both, photos: [{ base64: 'bmV3cGhvdG8=' }] });
check('both sent before: a duplicate (the first time named)', hit && hit.id === 'PAY-E6HR', hit);
const said = dupes.text(hit, both, { toCustomer: true, ownChat: where.chatId });
check('...the customer is told both were received, from their group', /006490/.test(said) && /006504/.test(said) && /pehle hi mil chuka/.test(said) && /aapke group se/.test(said), said);

// 2. One old, one new: sent, the new one is what is read; the old one is marked.
const mixed = { kind: 'cheque', amount: 18916, number: '006490', items: [
  { kind: 'cheque', amount: 18916, number: '006490', bank: 'HDFC', date: '2026-11-22' },
  { kind: 'cheque', amount: 5000, number: '006511', bank: 'HDFC', date: '2026-11-30' },
] };
const none = dupes.find({ ocr: mixed, photos: [{ base64: 'YW5vdGhlcg==' }] });
check('one new: not a duplicate', none === null, none);
check('...the photo reads as the NEW cheque', mixed.number === '006511' && mixed.amount === 5000, mixed);
const line = payments.ocrLine(mixed);
check('...the accounts team sees both, the old one marked "already sent", the new one "new"', /2 payments, 1 new/.test(line) && /006490.*already sent.*PAY-E6HR.{0,3} not new/.test(line) && /006511.*\*new\*/.test(line), line);

// 3. A new cheque inside a two-cheque photo is known later on its own.
reg.record({ req: { id: 'PAY-NEW1', customer: 'Kalra Motors', ocr: mixed }, from: '919910561996', isGroup: true, chatId: where.chatId, groupName: where.name });
const later = dupes.find({ ocr: { kind: 'cheque', amount: 5000, number: '006511' }, photos: [{ base64: 'dGhpcmQ=' }] });
check('its cheque sent again alone later: a duplicate', later && later.id === 'PAY-NEW1', later);
const req = {};
payments.noteRef(req, mixed);
check('the request keeps every cheque number', (req.refs || []).map((x) => x.key).join(',') === '006490,006511', req.refs);

// 4. One cheque, as before.
check('one cheque, never sent: not a duplicate', dupes.find({ ocr: { kind: 'cheque', amount: 100, number: '009999' }, photos: [{ base64: 'eA==' }] }) === null);
check('one cheque, sent before: a duplicate', (dupes.find({ ocr: { kind: 'cheque', amount: 7696, number: '006504' }, photos: [{ base64: 'eQ==' }] }) || {}).id === 'PAY-16YF');
fs.rmSync(D, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
