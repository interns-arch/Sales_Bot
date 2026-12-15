'use strict';
// The confirmed SO goes to a chat once (founder, 7 Dec, Kalra Motors: Order 5051's SO was posted by the portal's
// status push and again 5 s later by the punch's own send). Both orders of arrival.
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-so-once-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WA_CLOUD_TOKEN']) process.env[k] = '';
const docs = require('../src/core/customerDocs');
const gc = require('../src/core/groupCustomer');
let fail = 0;
const check = (n, ok, x) => { console.log((ok ? '  ok   ' : '  FAIL ') + n + (ok || x === undefined ? '' : ' ' + JSON.stringify(x))); if (!ok) fail++; };
const GROUP = 'wag-120363000000099100@whapi';
gc.groupFor = (id) => (Number(id) === 991 ? GROUP : null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const out = [];
  const bot = { transport: { sendDocument: async (chat, b, name) => { await sleep(30); out.push({ chat, name }); return 'id' + out.length; } } };
  const content = { buffer: Buffer.from('x'), filename: 'SO 1 - Order 1.pdf', caption: 'SO' };
  // The punch's own send: under the lock, skipped when the chat has it.
  const punchSend = (key) => docs.exclusive(key, async () => {
    if (docs.hasIt(key, GROUP)) return false;
    await bot.transport.sendDocument(GROUP, content.buffer, content.filename);
    return true;
  }).then(async (posted) => { await docs.share(bot, { key, buyerId: 991, make: { kind: 'so' }, have: [GROUP], content }); return posted; });
  const portalSend = (key) => docs.share(bot, { key, buyerId: 991, make: { kind: 'so' }, content });

  // Portal push first, the punch's send while it is posting.
  out.length = 0;
  const a = portalSend('so:1');
  await sleep(5);
  const posted1 = await punchSend('so:1');
  await a;
  check('portal first: one SO in the group', out.length === 1, out);
  check('...the punch\'s own send skipped it', posted1 === false);

  // The punch's send first, the portal push while it is posting.
  out.length = 0;
  const b = punchSend('so:2');
  await sleep(5);
  await portalSend('so:2');
  await b;
  check('punch first: one SO in the group', out.length === 1, out);
  await portalSend('so:2');
  check('...a later portal retry sends nothing', out.length === 1, out);

  // Portal push long done, the punch's send after.
  out.length = 0;
  await portalSend('so:3');
  await punchSend('so:3');
  check('portal done before: the punch sends nothing', out.length === 1, out);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(fail ? fail + ' failed' : 'all passed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
