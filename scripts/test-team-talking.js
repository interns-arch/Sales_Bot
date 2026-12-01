'use strict';
// A customer answering our team in their group is not answered by the bot (founder, 1 Dec: "check car shoppe group why
// bot reply when sales team messageing"; live, Car Shoppe, 10:41–10:43 IST: after "Kindly share your fresh order @…",
// "checking sir" and a colleague tagged, the bot answered "ॐ साईं राम जी", "has it been invoiced" and "kitna payment
// bacha hai"). Made-up numbers; nothing is sent. No database, WhatsApp, portal or model.
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'TEAM_TALKING_MIN']) process.env[k] = '';
const config = require('../src/config');
config.agent.staffEnabled = false;
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-team-talking-'));
config.sharedDir = path.join(config.dataDir, 'shared');
const CustomerBot = require('../src/bots/customerBot');
let failures = 0;
const check = (name, cond, extra) => { console.log((cond ? '  PASS ' : '  FAIL ') + name + (cond || extra === undefined ? '' : ' ' + extra)); if (!cond) failures++; };
(async () => {
  const customer = new CustomerBot();
  const gc = require('../src/core/groupCustomer');
  const conv = require('../src/core/conversation');
  const team = require('../src/core/teamActive');
  const live = require('../src/core/convo/live');
  const was = { g: process.env.WHAPI_GROUP_ID, forBot: gc.customerForBot, op: customer.isOperator, hold: live.holdForLater };
  const G = '120363000000190100';
  const CHAT = `wag-${G}@whapi`;
  const MIN = 60000;
  try {
    process.env.WHAPI_GROUP_ID = '';
    customer.isOperator = () => false;
    gc.set(CHAT, { found: true, buyerId: 19010, name: 'Sample Shoppe', phone: '919000019010' }, null, '919000019010');
    const asked = [];
    const held = [];
    gc.customerForBot = async (text) => (asked.push(text), false);
    live.holdForLater = async (m, words) => (held.push(words), true);
    const msg = (id, body) => ({ from: '919000019010', chatId: CHAT, chatName: 'Sample group', isGroup: true, whapiGroup: G, profileName: 'Customer', id, contextId: null, body, buttonId: null, hasMedia: false, mediaType: 'text', fileName: '', location: null, sentAt: Date.now() });

    console.log('\n[1] our team wrote 1 minute ago, the bot not since');
    team.note(CHAT, Date.now() - MIN);
    conv.record(CHAT, 'admin', 'Kindly share your fresh order', 'Cartrend');
    await customer.handleMessage(msg('t1', 'ॐ साईं राम जी 🌹'));
    await customer.handleMessage(msg('t2', 'What about order given yesterday, has it been Invoiced'));
    await customer.handleMessage(msg('t3', 'कितना पेमैंट बचा है कंप्यूटर जी, कृपया बताएं'));
    check('none of the three is put to the bot', asked.length === 0, JSON.stringify(asked));
    check('...each kept for later, so the bot looks again if nobody answers', held.length === 3, JSON.stringify(held));

    console.log('\n[2] the bot spoke after our team');
    conv.record(CHAT, 'us', 'Order punch kar dun? (haan / nahi)');
    await customer.handleMessage(msg('t4', 'haan kar do'));
    check('the customer answering the bot is read as before', asked[0] === 'haan kar do', JSON.stringify(asked));

    console.log('\n[3] our team wrote 20 minutes ago');
    asked.length = 0;
    held.length = 0;
    const G2 = '120363000000190200';
    const CHAT2 = `wag-${G2}@whapi`;
    gc.set(CHAT2, { found: true, buyerId: 19020, name: 'Sample Two', phone: '919000019020' }, null, '919000019020');
    team.note(CHAT2, Date.now() - 20 * MIN);
    await customer.handleMessage({ ...msg('t5', 'rate kya hai 17871M67L00 ka'), from: '919000019020', chatId: CHAT2, whapiGroup: G2 });
    check('read as before: put to the usual check', asked[0] === 'rate kya hai 17871M67L00 ka', JSON.stringify({ asked, held }));
  } finally {
    process.env.WHAPI_GROUP_ID = was.g === undefined ? '' : was.g;
    gc.customerForBot = was.forBot;
    customer.isOperator = was.op;
    live.holdForLater = was.hold;
  }
  console.log(failures ? failures + ' failed' : 'all passed');
  fs.rmSync(config.dataDir, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
