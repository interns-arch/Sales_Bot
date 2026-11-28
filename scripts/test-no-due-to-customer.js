'use strict';
// A customer never hears what is due (founder, 28 Nov: "where bot send this number and why it give due balnce as i said
// not to tell customer"; "Yes, remove all"). The five places: the collection reminder, the held-order note, its QR,
// the accountant's "not received", and the customer agent's own words. Our people still get the figures.
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
process.env.PAYMENT_UPI_ID = 'test@upi';
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-nodue-'));
config.sharedDir = path.join(config.dataDir, 'shared');
config.payments.upiId = 'test@upi';
config.adminNumbers = ['919000000009'];

let failures = 0;
const check = (name, cond, extra) => { console.log((cond ? '  PASS ' : '  FAIL ') + name + (cond || extra === undefined ? '' : ' ' + JSON.stringify(extra).slice(0, 300))); if (!cond) failures++; };
const hasAmount = (s) => /(₹|\bRs\.?)\s?\d/.test(String(s || ''));

(async () => {
  // 1. The collection reminder.
  const rem = require('../src/core/collectionReminders');
  const r = { name: 'Sample Motors', invoices: [{ name: 'CT-DL-1', date: '2026-11-20' }], collectDate: '2026-11-30', dueAmount: 34370.41, chequeAmount: 37780, totalDue: 72150.41 };
  const both = [rem.message(r, (en) => en), rem.message(r, (en, hi) => hi)];
  check('collection reminder: the bill and its date, no amount (English and Hinglish)', both.every((x) => !hasAmount(x) && /CT-DL-1/.test(x)), both);
  const payments = require('../src/core/payments');
  const q0 = await payments.qr(0, 'x');
  check('...its QR carries no amount', q0 && !/&am=/.test(q0.upi), q0 && q0.upi);

  // 2–4. The bot's own texts.
  const CustomerBot = require('../src/bots/customerBot');
  const bot = new CustomerBot();
  const t = (en, hi) => hi || en;
  const held = [bot.heldDueText({ name: 'Sample Motors' }, { chequeAmount: 37780, agent: 'Ronak' }, t), bot.heldDueText({ name: 'Sample Motors' }, {}, (en) => en), bot.gentleDueText({ name: 'Sample Motors' }, { due: 34370.41, chequeAmount: 0, qrSent: true }, t)];
  check('held order: "an earlier payment is pending", no amount', held.every((x) => !hasAmount(x) && /pichla payment|earlier payment/.test(x)), held);
  const sent = [];
  bot.transport = { sendImage: async (chat, buf, mime, cap) => (sent.push({ chat, cap }), 'id'), sendToChat: async () => 'id' };
  bot.recordOutgoing = () => {};
  await bot.sendPaymentQr({ chatId: 'wag-120363000000000001@whapi', customer: 'Sample Motors', id: 'PAY-T1' }, 34370.41);
  await bot.sendPaymentQr({ chatId: '919000000009@cloud', customer: 'Sample Motors', id: 'PAY-T1' }, 34370.41);
  check('QR to a customer group: no amount in the caption', sent[0] && !hasAmount(sent[0].cap) && /PAY-T1/.test(sent[0].cap), sent[0]);
  check('...to our admin: the amount stays', sent[1] && /34,370/.test(sent[1].cap), sent[1]);
  const src = fs.readFileSync(path.join(__dirname, '../src/bots/customerBot.js'), 'utf8');
  check('"payment not received" names no amount', !/Payment abhi tak nahi aaya hai\. \$\{payments\.money/.test(src));

  // 5. The customer agent: no figure given, and none sent.
  const orders = fs.readFileSync(path.join(__dirname, '../src/agent/tools/orders.js'), 'utf8');
  check('a customer\'s hold gives the agent no amount', /function heldForCustomer[\s\S]*?NEVER say any amount/.test(orders) && /if \(hold && !staffAsk && !hold\.overCreditLimit\) return heldForCustomer\(hold\);/.test(orders));
  const agent = require('../src/agent/index');
  check('a reply with the due is stopped', agent._dueAmountSaid('Total due ₹72,150.41 hai (ismein ₹37,780 ka cheque mil chuka hai). ₹34,370.41 ka balance clear hona baaki hai ji.'));
  check('...a part price is not', !agent._dueAmountSaid('Brake Pad — MRP ₹600, rate ₹528/pc.') && !agent._dueAmountSaid('Rs.5,000 mil gaya, shukriya.'));

  console.log(failures ? failures + ' failed' : 'all passed');
  fs.rmSync(config.dataDir, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
