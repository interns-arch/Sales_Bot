'use strict';
// A held SO / bill PDF is not posted in a group where our team already posted the same one (founder, 1 Dec: "why bot
// not see what agent send before while it on takeover and when i handback it reply which sales agent already send").
// Made-up numbers; nothing is sent. No database, WhatsApp, portal or model.
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'TEAM_DOC_HOURS']) process.env[k] = '';
Object.assign(process.env, { WHAPI_TOKEN: 'test', WHAPI_URL: 'https://whapi.test', WHAPI_GROUP_ID: 'new' });
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-team-posted-'));
config.sharedDir = path.join(config.dataDir, 'shared');
let failures = 0;
const check = (name, cond, extra) => { console.log((cond ? '  PASS ' : '  FAIL ') + name + (cond || extra === undefined ? '' : ' ' + extra)); if (!cond) failures++; };
const now = () => Math.floor(Date.now() / 1000);
let list = [];
const posts = [];
global.fetch = async (url, o = {}) => {
  if (/messages\/list/.test(url)) return { ok: true, json: async () => ({ messages: list }) };
  posts.push(JSON.parse(o.body || '{}'));
  return { ok: true, status: 200, json: async () => ({ sent: true, message: { id: 'm' + posts.length } }) };
};
(async () => {
  const gc = require('../src/core/groupCustomer');
  const w = require('../src/integrations/whapi');
  const wasStaff = gc.isStaffNumber;
  gc.isStaffNumber = (p) => String(p).endsWith('9000000111');
  const G = '120363000000191100';
  const buf = Buffer.from('%PDF-1.4 test');
  try {
    console.log('\n[1] the file names');
    check('bill -> its bill number', JSON.stringify(w._docKeys('Bill CT-DL-26-27 4902 - Order 4759.pdf')) === '["CTDL26274902"]');
    check('SO PDF -> its SO number', JSON.stringify(w._docKeys('SO 238854 - Order 4759 - M S Car Shoppe.pdf')) === '["238854"]');
    check('draft SO -> nothing to match (always posted)', w._docKeys('Draft SO - M S Car Shoppe.pdf').length === 0);

    console.log('\n[2] our agent posted the SO PDF an hour ago');
    list = [{ from: '919000000111', from_name: 'Cartrend', from_me: false, timestamp: now() - 3600, document: { filename: 'SO 238854 - Order 4759 - M S Car Shoppe.pdf' } }];
    const id = await w.sendFile(G, buf, 'application/pdf', 'SO 238854 - Order 4759 - M S Car Shoppe.pdf', 'SO');
    check('the bot\'s copy is not posted, and counts as delivered', posts.length === 0 && Boolean(id), JSON.stringify({ posts: posts.length, id }));
    await w.sendFile(G, buf, 'application/pdf', 'Bill CT-DL-26-27 4902 - Order 4759.pdf', 'Bill');
    check('...the bill, which nobody posted, goes', posts.length === 1 && posts[0].filename === 'Bill CT-DL-26-27 4902 - Order 4759.pdf', JSON.stringify(posts.map((p) => p.filename)));

    console.log('\n[3] not ours, or too old');
    posts.length = 0;
    list = [{ from: '919891055003', from_me: false, timestamp: now() - 60, document: { filename: 'Bill CT-DL-26-27 4902 - Order 4759.pdf' } }];
    await w.sendFile(G, buf, 'application/pdf', 'Bill CT-DL-26-27 4902 - Order 4759.pdf', 'Bill');
    check('the customer sending it back does not stop ours', posts.length === 1);
    list = [{ from: '919000000111', from_me: false, timestamp: now() - 13 * 3600, document: { filename: 'Bill CT-DL-26-27 4902 - Order 4759.pdf' } }];
    await w.sendFile(G, buf, 'application/pdf', 'Bill CT-DL-26-27 4902 - Order 4759.pdf', 'Bill');
    check('our team\'s copy from 13 hours ago does not stop it', posts.length === 2);
    list = [{ from: '919217030421', from_me: true, timestamp: now() - 60, document: { filename: 'Bill CT-DL-26-27 4902 - Order 4759.pdf' } }];
    await w.sendFile(G, buf, 'application/pdf', 'Bill CT-DL-26-27 4902 - Order 4759.pdf', 'Bill');
    check('the bot\'s own earlier post is left to the usual checks', posts.length === 3);
  } finally {
    gc.isStaffNumber = wasStaff;
  }
  console.log(failures ? failures + ' failed' : 'all passed');
  fs.rmSync(config.dataDir, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
