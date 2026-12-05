'use strict';
// A customer's "Hi" in their group is the bot's, unless our team wrote there in the last hour (founder, 28 Nov; live,
// Chawla Motors X Cartrends: "Hi" read as for a person, closed as "not waiting on us", answered by hand 2 hours on).
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN']) process.env[k] = '';
const config = require('../src/config');
config.agent.staffEnabled = false;
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-group-hi-'));
config.sharedDir = path.join(config.dataDir, 'shared');
const CustomerBot = require('../src/bots/customerBot');
let failures = 0;
const check = (name, cond, extra) => { console.log((cond ? '  PASS ' : '  FAIL ') + name + (cond || extra === undefined ? '' : ' ' + extra)); if (!cond) failures++; };
(async () => {
  const customer = new CustomerBot();
  // Founder, 28 Nov, Chawla Motors X Cartrends: a customer's "Hi" in their group is the bot's, unless our team
  // wrote there in the last hour.
  console.log('\n[182g] a greeting in a customer group');
  {
    const gcG = require('../src/core/groupCustomer');
    const convG = require('../src/core/conversation');
    const wasG = { g: process.env.WHAPI_GROUP_ID, forBot: gcG.customerForBot, op: customer.isOperator };
    const GG = '120363000000182900';
    const CHATG = `wag-${GG}@whapi`;
    try {
      process.env.WHAPI_GROUP_ID = '';
      customer.isOperator = () => false;
      gcG.set(CHATG, { found: true, buyerId: 18290, name: 'Sample 182g', phone: '919000018290' }, null, '919000018290');
      const askedG = [];
      gcG.customerForBot = async (text) => (askedG.push(text), false);
      const hi = (id, body) => ({ from: '919000018290', chatId: CHATG, chatName: 'Group 182g', isGroup: true, whapiGroup: GG, profileName: 'POC', id, contextId: null, body, buttonId: null, hasMedia: false, mediaType: 'text', fileName: '', location: null, sentAt: Date.now() });
      await customer.handleMessage(hi('g182a', 'Hi'));
      check('"Hi" in a customer group, nobody from us there: the bot answers, not read as for a person', askedG.length === 0, JSON.stringify(askedG));
      convG.record(CHATG, 'admin', 'Hello sir', 'Admin');
      await customer.handleMessage(hi('g182b', 'Hi'));
      check('...after our admin wrote there: the hello is to them, read as before', askedG[0] === 'Hi', JSON.stringify(askedG));
      await customer.handleMessage(hi('g182c', 'Ronak ji ko bolo call kare'));
      check('...and other words are read as before', askedG[1] === 'Ronak ji ko bolo call kare', JSON.stringify(askedG));
    } finally {
      process.env.WHAPI_GROUP_ID = wasG.g === undefined ? '' : wasG.g;
      gcG.customerForBot = wasG.forBot;
      customer.isOperator = wasG.op;
    }
  }
  console.log(failures ? failures + ' failed' : 'all passed');
  fs.rmSync(config.dataDir, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
