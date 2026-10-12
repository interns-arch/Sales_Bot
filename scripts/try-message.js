'use strict';
// ONE MESSAGE THROUGH THE WHOLE BOT — the real model, the MOCK dealer portal,
// a throwaway data folder. Prints what the customer (and any staff member)
// would receive, and how long it took. Spends Gemini credit.
//
//   node scripts/try-message.js "Need alloys for fronks, baleno …"
//   node scripts/try-message.js --from 919000000001 "kya rate hai"
require('dotenv').config();
for (const k of ['DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_TOKEN', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'DATABASE_URL', 'ODOO_URL', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'WEBHOOK_RELAY_URL', 'VAHAN_API_KEY', 'SHOPIFY_STORE', 'CUSTOMER_BOT_NUMBER'])
  process.env[k] = '';
Object.assign(process.env, { CUSTOMER_TRANSPORT: 'linked', ENABLE_EXTRA_BOTS: 'false', BUBBLE_PACE: '0', CUSTOMER_DMS: 'all', OCR_FALLBACK: 'false' });
const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'try-msg-'));
config.sharedDir = path.join(config.dataDir, 'shared');
config.kb.databaseUrl = '';
const args = process.argv.slice(2);
const fi = args.indexOf('--from');
const from = fi >= 0 ? args.splice(fi, 2)[1] : '919800010020';

// --stock file.json: rows for the mock portal ({ part_no, name, quantity, price, mrp })
const si = args.indexOf('--stock');
if (si >= 0) {
  const file = args.splice(si, 2)[1];
  require('../src/integrations/dealerPortal').setMockStock(JSON.parse(fs.readFileSync(file, 'utf8')));
}
const text = args.join(' ');
if (!text) {
  console.log('usage: node scripts/try-message.js [--from 91…] [--stock rows.json] "message"');
  process.exit(1);
}
const CustomerBot = require('../src/bots/customerBot');
(async () => {
  const bot = new CustomerBot();
  await bot.start();
  const t0 = Date.now();
  await bot.transport.injectIncoming({ id: 'wamid.try', from, chatId: from + '@cloud', isGroup: false, body: text, mediaType: 'text' });
  console.log('\n=== what was sent ===');
  for (const o of bot.transport.outbox) {
    const at = ((Date.parse(o.ts) - t0) / 1000).toFixed(1);
    console.log(`[+${at}s to ${String(o.to).includes(from) ? 'customer' : 'staff +' + o.to}]\n${String(o.text || '')}\n`);
  }
  console.log(`total ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  process.exit(0);
})();
