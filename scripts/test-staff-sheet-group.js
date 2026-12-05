'use strict';
// A staff member's Excel/CSV in a group is for the people there, never read as the customer's order (founder, 5 Dec;
// live, Orix and Everest: Alam's daily ClosingStock CSV became two ₹1.17 lakh drafts). Made-up numbers; nothing sent.
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WHATSAPP_TOKEN']) process.env[k] = '';
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-staff-sheet-'));
config.sharedDir = path.join(config.dataDir, 'shared');
const dir = require('../src/core/staffDirectory');
const STAFF = '919000020400';
dir.whoIsSync = (p) => ({ staff: String(p).endsWith('9000020400') });
const media = require('../src/pipeline/media');
let fail = 0;
const ok = (c, msg, x) => { console.log((c ? '  PASS ' : '  FAIL ') + msg + (c || x === undefined ? '' : ' ' + x)); if (!c) fail++; };
const csv = Buffer.from('Part No,Description,Qty\n36250M74T15,Something,7\nCA500AKAAA05,Other,2\n').toString('base64');
(async () => {
  const run = async (m) => {
    const said = [];
    let lines = null;
    const bot = { key: 'customer', processOrderLines: async (_m, l) => { lines = l; return true; } };
    const r = await media.handleMedia(bot, { chatId: 'wag-120363000000000001@whapi', isGroup: true, whapiGroup: '120363000000000001', hasMedia: true, mediaType: 'document', mediaMime: 'text/csv', mediaBase64: csv, fileName: 'ClosingStock (40).csv', body: '', ...m }, async (x) => (said.push(x), true), (en, hi) => hi).catch((e) => 'ERR ' + e.message);
    return { r, said, lines };
  };
  const a = await run({ from: STAFF });
  ok(a.r === true && !a.lines && !a.said.length, 'staff CSV in a group: not read, no reply', JSON.stringify(a));
  const b = await run({ from: STAFF, body: '@bot ye check karo' });
  ok(b.lines && b.lines.length === 2, 'staff CSV that calls the bot: read', JSON.stringify(b.r));
  const c = await run({ from: '919000099999' });
  ok(c.lines && c.lines.length === 2, "the customer's own CSV in the group: read as before", JSON.stringify(c.r));
  console.log(fail ? `❌ ${fail} FAILED` : 'all passed');
  process.exit(fail ? 1 : 0);
})();
