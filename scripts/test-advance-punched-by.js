'use strict';
// Nothing in stock, so no draft and no punch: the advance-order ask still records who placed it, so the booking goes
// on that agent's own portal login (founder, 4 Dec, ORD-2273 Amit Kumar). Made-up numbers; nothing is sent.
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'WA_CLOUD_TOKEN']) process.env[k] = '';
const config = require('../src/config');
config.agent.staffEnabled = false;
config.advanceAskFirst = false;
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-adv-pb-'));
config.sharedDir = path.join(config.dataDir, 'shared');
const CustomerBot = require('../src/bots/customerBot');
let failures = 0;
const check = (name, cond, extra) => { console.log((cond ? '  PASS ' : '  FAIL ') + name + (cond || extra === undefined ? '' : ' ' + extra)); if (!cond) failures++; };
(async () => {
  const bot = new CustomerBot();
  const a = { id: 'ORD-T1', chatId: '919000020100@cloud', lines: [{ partNo: 'A1', qty: 1 }] };
  await bot.offerEta(a, { skipped: a.lines, short: [] }, null).catch(() => null);
  check('chat number recorded as who placed it', a.punchedBy === '919000020100', a.punchedBy);
  check('and who started it', String(a.startedBy || '').endsWith('9000020100'), a.startedBy);
  const b = { id: 'ORD-T2', chatId: '919000020100@cloud', punchedBy: '919000020200', lines: [{ partNo: 'A1', qty: 1 }] };
  await bot.offerEta(b, { skipped: b.lines, short: [] }, null).catch(() => null);
  check('an order already stamped keeps its number', b.punchedBy === '919000020200', b.punchedBy);
  const c = { id: 'ORD-T3', chatId: 'wag-120363000000000000@whapi', lines: [{ partNo: 'A1', qty: 1 }] };
  await bot.offerEta(c, { skipped: c.lines, short: [] }, null).catch(() => null);
  check('a group chat is never taken as a number', !c.punchedBy, c.punchedBy);
  console.log(failures ? `❌ ${failures} FAILED` : 'all passed');
  process.exit(failures ? 1 : 0);
})();
