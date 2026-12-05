'use strict';
// No due amount reaches a customer or a sales agent unless switched on (core/dueShare; founder, 28 Nov: "only stop
// sharing due balnce to customer and agent from everywhere", "i don't want this to remove from code"). The old texts
// with the figures are still there, used with DUE_TO_CUSTOMERS=on / DUE_TO_AGENTS=on, and admins / accountants
// always get them.
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'DEALER_PORTAL_BASE_URL', 'DUE_TO_CUSTOMERS', 'DUE_TO_AGENTS', 'DUE_TO_ADMINS', 'DUE_TO_COLLECTION']) delete process.env[k];
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-nodue-'));
config.sharedDir = path.join(config.dataDir, 'shared');
config.payments.upiId = 'test@upi';
config.adminNumbers = ['919000000009'];
config.payments.accountants = { '919000000008': 'Accounts' };
const AGENT = '919000000111';
const salesOrder = require('../src/core/salesOrder');
const wasSales = salesOrder.isSalesPerson;
salesOrder.isSalesPerson = (p) => String(p || '').replace(/\D/g, '').slice(-10) === AGENT.slice(-10) || wasSales(p);

let failures = 0;
const check = (name, cond, extra) => { console.log((cond ? '  PASS ' : '  FAIL ') + name + (cond || extra === undefined ? '' : ' ' + JSON.stringify(extra).slice(0, 300))); if (!cond) failures++; };
const hasAmount = (s) => /(₹|\bRs\.?)\s?\d/.test(String(s || ''));

(async () => {
  const share = require('../src/core/dueShare');
  const CUST = '919000000333@cloud';
  check('switches off by default: no customer, no agent', !share.mayShow(CUST) && !share.mayShow(AGENT + '@cloud'));
  // 30 Nov: admins and the collection side are off too, unless switched on.
  check('admins, accountants and a collection group: off by default too', !share.mayShow('919000000009@cloud') && !share.mayShow('919000000008@cloud') && !share.mayShow('wag-120363000000000123@whapi', { groupName: 'CarTrend Collection ( Delhi )' }));
  process.env.DUE_TO_ADMINS = 'on';
  process.env.DUE_TO_COLLECTION = 'on';
  check('DUE_TO_ADMINS / DUE_TO_COLLECTION on: they see it', share.mayShow('919000000009@cloud') && share.mayShow('919000000008@cloud') && share.mayShow('wag-120363000000000123@whapi', { groupName: 'CarTrend Collection ( Delhi )' }));

  // The collection reminder: both texts are kept.
  const rem = require('../src/core/collectionReminders');
  const r = { name: 'Sample Motors', invoices: [{ name: 'CT-DL-1', date: '2026-11-20' }], collectDate: '2026-11-30', dueAmount: 34370.41, chequeAmount: 0, totalDue: 34370.41 };
  check('reminder without the amount (the default)', !hasAmount(rem.message(r, (en, hi) => hi)) && /CT-DL-1/.test(rem.message(r, (en, hi) => hi)));
  check('...the old reminder with the amount is still in the code', /34,370/.test(rem.messageWithAmount(r, (en, hi) => hi)));

  // The bot's held-order note, QR and texts.
  const CustomerBot = require('../src/bots/customerBot');
  const bot = new CustomerBot();
  const t = (en, hi) => hi || en;
  const noAmt = bot.heldDueText({ name: 'Sample Motors' }, { due: 34370.41, chatId: CUST }, t);
  check('held order to a customer: no amount', !hasAmount(noAmt) && /pichla payment/.test(noAmt), noAmt);
  const toAdmin = bot.heldDueText({ name: 'Sample Motors' }, { due: 34370.41, chatId: '919000000009@cloud' }, t);
  check('...the old text with the amount, where allowed', /34,370/.test(toAdmin), toAdmin);
  const sent = [];
  bot.transport = { sendImage: async (chat, buf, mime, cap) => (sent.push({ chat, cap }), 'id'), sendToChat: async () => 'id' };
  bot.recordOutgoing = () => {};
  await bot.sendPaymentQr({ chatId: 'wag-120363000000000001@whapi', customer: 'Sample Motors', id: 'PAY-T1' }, 34370.41);
  await bot.sendPaymentQr({ chatId: AGENT + '@cloud', customer: 'Sample Motors', id: 'PAY-T1' }, 34370.41);
  await bot.sendPaymentQr({ chatId: '919000000009@cloud', customer: 'Sample Motors', id: 'PAY-T1' }, 34370.41);
  check('QR caption: no amount to a customer group or an agent', !hasAmount(sent[0].cap) && !hasAmount(sent[1].cap), sent.slice(0, 2));
  check('...the amount to an admin (DUE_TO_ADMINS on)', /34,370/.test(sent[2].cap), sent[2]);
  delete process.env.DUE_TO_ADMINS;
  delete process.env.DUE_TO_COLLECTION;
  check('...and none to an admin with it off', !share.mayShow('919000000009@cloud') && !/34,370/.test(bot.heldDueText({ name: 'Sample Motors' }, { due: 34370.41, chatId: '919000000009@cloud' }, t)));
  const pay = require('../src/core/payments');
  const card = pay.accountantText({ id: 'PAY-T2', customer: 'Sample Motors', due: 34370.41 }, 'paid');
  check('collection card: no due with DUE_TO_COLLECTION off', !/34,370/.test(card) && /PAY-T2/.test(card), card);
  const out = require('../src/core/outstandingReport');
  const r0 = await out.send({ transport: {} });
  check('morning outstanding not sent with DUE_TO_ADMINS off', r0 && r0.sent === 0 && /off/.test(r0.skipped || ''), r0);

  // Agents: the pendency, the beat, the order tool, the staff reply guard.
  const pend = require('../src/core/pendency');
  const list = [{ id: 'ORD-1', customer: 'Sample Motors', items: 2, value: 5000, due: 34370.41, heldAt: Date.now() }];
  check('held list to an agent: no due', !/34,370/.test(pend.listText(list, t)));
  check('...with showDue (an admin): the due', /34,370/.test(pend.listText(list, t, { showDue: true })));
  const orders = fs.readFileSync(path.join(__dirname, '../src/agent/tools/orders.js'), 'utf8');
  check("an agent's place_order on a hold gives no amount unless DUE_TO_AGENTS=on", /staffAsk && !hold\.overCreditLimit && !require\('\.\.\/\.\.\/core\/dueShare'\)\.toAgents\(\)\) return heldForAgent\(hold\)/.test(orders));
  const agent = require('../src/agent/index');
  check('a reply with the due is caught', agent._dueAmountSaid('Total due ₹72,150.41 hai. ₹34,370.41 ka balance clear hona baaki hai ji.'));
  check('...a part price is not', !agent._dueAmountSaid('Brake Pad — MRP ₹600, rate ₹528/pc.'));

  // Switched on: the old behaviour.
  process.env.DUE_TO_CUSTOMERS = 'on';
  process.env.DUE_TO_AGENTS = 'on';
  check('DUE_TO_CUSTOMERS=on / DUE_TO_AGENTS=on: both see it again', share.mayShow(CUST) && share.mayShow(AGENT + '@cloud'));
  check('...the held note to a customer has the amount again', /34,370/.test(bot.heldDueText({ name: 'Sample Motors' }, { due: 34370.41, chatId: CUST }, t)));
  check('...and the agent list', /34,370/.test(pend.listText(list, t)));

  console.log(failures ? failures + ' failed' : 'all passed');
  fs.rmSync(config.dataDir, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
