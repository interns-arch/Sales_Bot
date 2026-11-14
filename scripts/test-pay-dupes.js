'use strict';
// A payment goes to the collection group once; whoever sends it again is told where it went first (founder, 14 Nov).
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-pay-dupes-' + process.pid);
process.env.SHARED_DIR = path.join(process.env.DATA_DIR, 'shared');
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const config = require('../src/config');
const payments = require('../src/core/payments');
const reg = require('../src/core/paymentRegister');
const dupes = require('../src/core/paymentDupes');
const chq = require('../src/core/chequeSubmissions');
const whapi = require('../src/integrations/whapi');
const ai = require('../src/core/ai');
const CustomerBot = require('../src/bots/customerBot');
const Bot = CustomerBot.CustomerBot || CustomerBot;

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };
const img = (s) => Buffer.from('jpeg-' + s).toString('base64');

(async () => {
  // First time: Ashish Motor, in their own chat, PAY-J0LF.
  const ocrA = { kind: 'upi', amount: 2000, number: '006727567094', bank: 'Punjab National Bank' };
  reg.record({ req: { id: 'PAY-J0LF', customer: 'Ashish Motor', buyerId: 1751, ocr: ocrA }, photos: [{ base64: img('a'), mime: 'image/jpeg' }], from: '919555305455', senderName: 'Ashish', role: 'customer', chatId: '919555305455@cloud', isGroup: false });
  check('the same UPI ref is found, where it first came from', (() => { const h = dupes.find({ ocr: { kind: 'upi', amount: 2000, number: '0067 2756 7094' } }); return h && h.id === 'PAY-J0LF' && h.where.type === 'direct'; })());
  check('the very same image is found, even with no number read', (() => { const h = dupes.find({ ocr: null, photos: [{ base64: img('a') }] }); return h && h.id === 'PAY-J0LF'; })());
  check('a new payment is not', !dupes.find({ ocr: { kind: 'upi', amount: 2000, number: '006727567095' }, photos: [{ base64: img('b') }] }));
  check('a different amount on the same cheque no. is not', (() => { reg.record({ req: { id: 'PAY-CHQA', customer: 'X', ocr: { kind: 'cheque', amount: 56667, number: '330760' } }, photos: [], from: '9', chatId: 'x@cloud' }); return !dupes.find({ ocr: { kind: 'cheque', amount: 28366, number: '330760' } }) && Boolean(dupes.find({ ocr: { kind: 'cheque', amount: 56667, number: '330760' } })); })());
  check('a short number is never a match', !dupes.find({ ocr: { kind: 'upi', amount: 10, number: '123' } }));
  check('cash is never a match', !dupes.find({ ocr: { kind: 'cash', amount: 2000, number: '006727567094' } }));

  // A held request (no register line) and an agent cheque are looked at too.
  const held = payments.open({ chatId: 'wag-555@whapi', customer: 'Saini Auto', buyerId: 8485, fresh: true });
  payments.noteRef(held, { kind: 'upi', amount: 2000, number: '6318986000' });
  payments.save(held);
  check('a held request is found', (() => { const h = dupes.find({ ocr: { kind: 'upi', amount: 2000, number: '6318986000' } }); return h && h.id === held.id && h.where.type === 'group'; })());
  const c = chq.file({ agent: { phone: '919217030413', name: 'Rajeev', chatId: '919217030413@cloud' }, customer: { name: 'Munjal' }, photo: { base64: img('c'), mime: 'image/jpeg' }, caption: '' });
  c.ocr = { kind: 'cheque', amount: 9000, number: '445566' };
  c.photoHash = dupes.hashOf(img('c'));
  chq.put(c);
  check('an agent cheque is found, with who sent it', (() => { const h = dupes.find({ ocr: { kind: 'cheque', amount: 9000, number: '445566' } }); return h && h.id === c.id && h.by === 'Rajeev'; })());

  // What they are told.
  const hit = dupes.find({ ocr: ocrA });
  const staffText = dupes.text(hit, ocrA, { toCustomer: false });
  check('staff: already sent to finance, from where, the customer and the id', /finance ko pehle hi bheja ja chuka hai/.test(staffText) && /direct chat/.test(staffText) && /Ashish Motor/.test(staffText) && /PAY-J0LF/.test(staffText) && /dobara nahi/.test(staffText), staffText);
  const own = dupes.text(hit, ocrA, { toCustomer: true, ownChat: '919555305455@cloud' });
  check('the customer in their own chat: already received, from their WhatsApp, no id', /pehle hi mil chuka hai/.test(own) && /aapke WhatsApp se/.test(own) && !/PAY-/.test(own), own);
  reg.record({ req: { id: 'PAY-GRP1', customer: 'Sapna Motors', ocr: { kind: 'upi', amount: 500, number: '777888999' } }, photos: [], from: '919217030413', senderName: 'Rajeev', role: 'staff', chatId: 'wag-1@whapi', groupName: 'CarTrends Sales Order', isGroup: true });
  const gh = dupes.find({ ocr: { kind: 'upi', amount: 500, number: '777888999' } });
  const other = dupes.text(gh, { kind: 'upi', amount: 500, number: '777888999' }, { toCustomer: true, ownChat: '919000@cloud' });
  check("a customer is never told a staff group's or a staff member's name", !/CarTrends Sales Order|Rajeev|PAY-/.test(other), other);
  const g = dupes.text(gh, { kind: 'upi', amount: 500, number: '777888999' }, { toCustomer: false });
  check("staff are told the group's name and who sent it", /\*CarTrends Sales Order\* group se/.test(g) && /Rajeev ne bheja tha/.test(g), g);

  // The collection group never gets it again.
  let posted = 0;
  whapi.sendFile = async () => { posted++; return 'w' + posted; };
  ai.readPaymentPhoto = async () => ocrA;
  config.payments.collectionGroup = '120363429330854010';
  const fake = { key: 'customer', transport: {}, collectionButtons: async () => {}, keepPayment: async () => {} };
  const r = await Bot.prototype.sendPaymentToAccounts.call(fake, { chatId: 'wag-9@whapi', from: '916204992523' }, { name: 'Sapna Motors', buyerId: 4921 }, [{ base64: img('z'), mime: 'image/jpeg' }], { fresh: true });
  check('sent again from another place: nothing posted, the first one named', posted === 0 && r && r.sent === false && r.duplicate && r.duplicate.id === 'PAY-J0LF', { posted, r });

  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
