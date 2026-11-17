'use strict';
// Every payment kept: photos under its PAY- id, who sent it, the group's name or the direct chat (founder, 14 Nov).
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-pay-register-' + process.pid);
process.env.SHARED_DIR = path.join(process.env.DATA_DIR, 'shared');
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const reg = require('../src/core/paymentRegister');
const whapi = require('../src/integrations/whapi');
const CustomerBot = require('../src/bots/customerBot');
const Bot = CustomerBot.CustomerBot || CustomerBot;

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };
const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64');

(async () => {
  whapi.groupName = async () => 'CarTrends Sales Order 💪🎯';
  const fake = { key: 'customer' };
  // A customer, in their own chat with the bot.
  const a = { id: 'PAY-J0LF', customer: 'Ashish Motor', buyerId: 1751, ocr: { kind: 'upi', amount: 2000, number: '006727567094', bank: 'Punjab National Bank', date: '2026-11-07' } };
  await Bot.prototype.keepPayment.call(fake, { chatId: '919555305455@cloud', from: '919555305455', profileName: 'Ashish' }, a, [{ base64: jpg, mime: 'image/jpeg' }], { by: 'customer (919555305455)', caption: 'paid ₹2,000' });
  // An agent, in a group.
  const b = { id: 'PAY-TN88', customer: 'Saini Auto', buyerId: 8485, ocr: { kind: 'upi', amount: 2000, number: '6318986', bank: 'Paytm' } };
  await Bot.prototype.keepPayment.call(fake, { chatId: 'wag-120363426275074403@whapi', whapiGroup: '120363426275074403', isGroup: true, from: '919217030413', profileName: 'Marketing' }, b, [{ base64: jpg, mime: 'image/jpeg' }, { base64: jpg, mime: 'image/png' }], { by: 'agent Rajeev (+919217030413)', agentSaid: true, caption: 'Saini Auto Najafgarh' });
  // A cheque, then cash (no photo).
  const c = { id: 'PAY-CHQ1', customer: 'Munjal Automobile', buyerId: 407, ocr: { kind: 'cheque', amount: 56667, number: '330760', bank: 'Central Bank of India' } };
  await Bot.prototype.keepPayment.call(fake, { chatId: '917000000001@cloud', from: '917000000001' }, c, [{ base64: jpg, mime: 'image/jpeg' }], {});
  const d = { id: 'PAY-CASH', customer: 'Choudhary Motors', cash: true, ocr: { kind: 'cash', amount: 2000 } };
  await Bot.prototype.keepPayment.call(fake, { chatId: 'wag-1@whapi', whapiGroup: '1', isGroup: true, from: '919217396419' }, d, [], { by: 'agent Krishna', agentSaid: true });

  const lines = reg.all();
  check('one line per payment', lines.length === 4, lines.length);
  const la = reg.all('PAY-J0LF')[0];
  check('direct chat: said so, with the sender and what they wrote', la && la.where.type === 'direct' && /direct chat/.test(la.where.name) && la.sentBy.phone === '919555305455' && la.sentBy.name === 'Ashish' && la.sentBy.role === 'customer' && la.wrote === 'paid ₹2,000', la);
  check('the UPI details are kept', la.kind === 'upi' && la.amount === 2000 && la.number === '006727567094' && la.bank === 'Punjab National Bank' && la.date === '2026-11-07', la);
  check('its photo is saved under its PAY- id', la.photos.length === 1 && /^PAY-J0LF-1-.*\.jpg$/.test(la.photos[0]) && fs.existsSync(path.join(reg.photoDir(), la.photos[0])), la.photos);
  const lb = reg.all('PAY-TN88')[0];
  check("group: the group's name, the agent's name and role", lb.where.type === 'group' && lb.where.name === 'CarTrends Sales Order 💪🎯' && lb.sentBy.name === 'Rajeev' && lb.sentBy.role === 'staff', lb);
  check('both photos of a two-photo payment are saved', lb.photos.length === 2 && /\.png$/.test(lb.photos[1]), lb.photos);
  const lc = reg.all('PAY-CHQ1')[0];
  check('a cheque keeps its number and bank', lc.kind === 'cheque' && lc.number === '330760' && lc.bank === 'Central Bank of India' && lc.photos.length === 1, lc);
  const ld = reg.all('PAY-CASH')[0];
  check('cash is kept too, with no photo', ld.kind === 'cash' && ld.photos.length === 0 && ld.sentBy.name === 'Krishna', ld);
  check('the photos are not in the chat media folder (never pruned)', !reg.photoDir().endsWith(path.sep + 'media'));

  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
