'use strict';
// An agent's number is never the customer in a customer group (founder, 7 Dec, SAI CAR DECOR X Cartrends: Himanshu's
// old …9429 posted part photos and the bot answered him as the customer). An old agent number, or one on
// NEVER_REPLY_NUMBERS, gets no reply at all; any other agent number is read as our staff.
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'WA_CLOUD_TOKEN']) process.env[k] = '';
const config = require('../src/config');
config.agent.staffEnabled = false;
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-agent-num-'));
config.sharedDir = path.join(config.dataDir, 'shared');
const OLD = '9000000071', NEW = '9000000072', MAPPED = '9000000073', LISTED = '9000000074', CUST = '9000000075';
fs.writeFileSync(path.join(config.dataDir, 'sales-agents.json'), JSON.stringify({ agents: {
  [OLD]: { removed: true, name: 'Test Agent', movedTo: '91' + NEW },
  [NEW]: { name: 'Test Agent', movedFrom: '91' + OLD },
  [MAPPED]: { removed: true, name: 'Gone Agent' },
} }));
const sa = require('../src/core/salesAgents');
sa._reset();
config.neverReplyNumbers = ['91' + LISTED];
const store = require('../src/store');
const CustomerBot = require('../src/bots/customerBot');
let failures = 0;
const check = (name, cond, extra) => { console.log((cond ? '  PASS ' : '  FAIL ') + name + (cond || extra === undefined ? '' : ' ' + extra)); if (!cond) failures++; };
(async () => {
  const customer = new CustomerBot();
  const gc = require('../src/core/groupCustomer');
  check('old agent number: never answered', gc.neverReply('91' + OLD) === true);
  check('NEVER_REPLY_NUMBERS: never answered', gc.neverReply('91' + LISTED) === true);
  check('the agent\'s new number: not on the never list', gc.neverReply('91' + NEW) === false);
  check('a customer: not on the never list', gc.neverReply('91' + CUST) === false);
  const G = '120363000000077100';
  const CHAT = `wag-${G}@whapi`;
  const was = { g: process.env.WHAPI_GROUP_ID, cfb: gc.customerForBot, fb: gc.forBot, log: store.log, op: customer.isOperator };
  try {
    process.env.WHAPI_GROUP_ID = '';
    customer.isOperator = () => false;
    gc.set(CHAT, { found: true, buyerId: 7710, name: 'Sample 77', phone: '91' + CUST }, null, '91' + CUST);
    const path_ = [];
    gc.customerForBot = async (t) => (path_.push('customer:' + t), false);
    gc.forBot = async (t) => (path_.push('staff:' + t), false);
    const logs = [];
    store.log = (tag, msg) => { logs.push(String(msg)); };
    const msg = (from, id, body) => ({ from: '91' + from, chatId: CHAT, chatName: 'Group 77', isGroup: true, whapiGroup: G, profileName: 'x', id, contextId: null, body, buttonId: null, hasMedia: false, mediaType: 'text', fileName: '', location: null, sentAt: Date.now() });
    await customer.handleMessage(msg(OLD, 'a1', 'Brake pad Swift 2 pcs'));
    check('old agent number in a customer group: no reply, not read at all', path_.length === 0 && logs.some((l) => /old agent number/.test(l)), JSON.stringify({ path_, logs: logs.slice(-3) }));
    await customer.handleMessage(msg(LISTED, 'a2', 'Brake pad Swift 2 pcs'));
    check('number on NEVER_REPLY_NUMBERS: no reply', path_.length === 0, JSON.stringify(path_));
    await customer.handleMessage(msg(CUST, 'a4', 'Sir ka order dekh lo'));
    check('the customer is read as the customer, as before', path_[0] === 'customer:Sir ka order dekh lo', JSON.stringify(path_));
    await customer.handleMessage(msg(MAPPED, 'a3', 'Sir ka order dekh lo'));
    check('an agent number (removed on the dashboard) is read as staff, not the customer', path_[1] === 'staff:Sir ka order dekh lo', JSON.stringify(path_));
  } finally {
    process.env.WHAPI_GROUP_ID = was.g === undefined ? '' : was.g;
    gc.customerForBot = was.cfb; gc.forBot = was.fb; store.log = was.log; customer.isOperator = was.op;
  }
  console.log(failures ? failures + ' failed' : 'all passed');
  fs.rmSync(config.dataDir, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
