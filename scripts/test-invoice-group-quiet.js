'use strict';
// THE SALES INVOICE GROUP IS FOR BILLS ONLY (21 Dec, live: a credit-note screenshot posted there on 17 Dec was read as
// 6 parts asked, and on 21 Dec the bot told the group one was back in stock). Nothing real is sent.
const path = require('path');
const fs = require('fs');
const os = require('os');
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-invgroup-'));
for (const k of ['baseUrl', 'token', 'username', 'password']) config.dealerPortal[k] = '';
global.fetch = async () => { throw new Error('nothing leaves this test'); };
const ig = require('../src/core/invoiceGroup');
const store = require('../src/store');
const CustomerBot = require('../src/bots/customerBot');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); } };

(async () => {
  check('the Sales Invoice group is known', ig.isIt('wag-120363430505171361@whapi') && ig.isIt('120363430505171361'));
  check('another group is not', !ig.isIt('wag-120363433278107768@whapi') && !ig.isIt('919810238966@cloud'));
  process.env.SALES_INVOICE_GROUP = 'off';
  check('still known when posting there is off', ig.isIt('wag-120363430505171361@whapi'));
  delete process.env.SALES_INVOICE_GROUP;

  const bot = new CustomerBot();
  let sends = 0;
  bot.transport = new Proxy({ mode: 'CLOUD' }, { get: (o, k) => (k in o ? o[k] : k === 'then' ? undefined : async () => { sends++; return 'id'; }) });
  const logs = [];
  const logWas = store.log;
  store.log = (tag, msg) => { logs.push(String(msg)); };
  try {
    await bot.handleMessage({ chatId: 'wag-120363430505171361@whapi', whapiGroup: true, isGroup: true, from: '919873261929', body: '35750M56R00 2 pc\n6RG898665L 1 pc', id: 'x1' });
  } catch (e) {
    logs.push('THREW ' + e.message);
  }
  store.log = logWas;
  check('a part list in the Sales Invoice group: nothing sent', sends === 0, logs.slice(-3));
  check('...and the bot says why in its log', logs.some((l) => /Sales Invoice group — bills only, no reply/.test(l)), logs.slice(-3));

  fs.rmSync(config.dataDir, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
