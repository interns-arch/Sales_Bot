#!/usr/bin/env node
'use strict';
// THREE GROUP BUGS (founder, 4 Nov): the same words twice, the account card in a customer's group, and
// the cart that did not fill. No WhatsApp: fetch is a stand-in before anything can post.
//
//   npm run test:group-bugs
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-group-bugs-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'ODOO_URL']) process.env[k] = '';
process.env.CUSTOMER_TRANSPORT = 'linked';
process.env.WHAPI_TOKEN = 'test-token-not-real';
process.env.WHAPI_URL = 'https://whapi.invalid';

let posted = [];
global.fetch = async (url, o) => {
  posted.push({ url, body: JSON.parse(o.body) });
  return { ok: true, status: 200, json: async () => ({ sent: true, message: { id: 'W' + posted.length } }) };
};

const whapi = require('../src/integrations/whapi');
const takeover = require('../src/core/takeover');
const offered = require('../src/core/offeredParts');
const orders = require('../src/core/orders');
const teamNames = require('../src/core/teamNames');
const gc = require('../src/core/groupCustomer');
const salesOrder = require('../src/core/salesOrder');
const store = require('../src/store');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}

const G = '120363000000000987';
const G2 = '120363000000000988';
const SAME = 'Gaadi ka naam aur model bata dijiye ji, kiska front bumper chahiye?';

async function main() {
  takeover.blocks = () => false;

  console.log('\n[1] The same words twice in a group');
  {
    const a = await whapi.reply(G, SAME);
    const b = await whapi.reply(G, SAME);
    check('live KGN: the second is not posted', posted.length === 1, posted.length);
    check('...and the caller still gets the message id', a && a === b, [a, b]);
    await whapi.reply(G, `${SAME}\n`);
    check('...spacing at the end makes no difference', posted.length === 1, posted.length);
    await whapi.reply(G2, SAME);
    check('another group is another group', posted.length === 2, posted.length);
    await whapi.reply(G, 'Ji');
    await whapi.reply(G, 'Ji');
    check('a short line may repeat', posted.length === 4, posted.length);
    await whapi.reply(G, SAME);
    check('...and after other words, within the time, the same question may be asked again', posted.length === 5, posted.length);
    await takeover.asAdmin('Shop', () => whapi.reply(G, SAME));
    check('a person writing it by hand is never stopped', posted.length === 6, posted.length);
    const real = Date.now;
    await whapi.reply(G, 'Kitne piece chahiye aapko, bata dijiye ji?');
    const n = posted.length;
    Date.now = () => real() + 3 * 60 * 1000;
    await whapi.reply(G, 'Kitne piece chahiye aapko, bata dijiye ji?');
    Date.now = real;
    check('minutes later, it goes', posted.length === n + 1, posted.length);
    global.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
    const failed = await whapi.reply('120363000000000989', SAME);
    global.fetch = async (url, o) => {
      posted.push({ url, body: JSON.parse(o.body) });
      return { ok: true, status: 200, json: async () => ({ sent: true, message: { id: 'W' + posted.length } }) };
    };
    const m = posted.length;
    await whapi.reply('120363000000000989', SAME);
    check('one that failed is not "said": it goes when tried again', failed === null && posted.length === m + 1, posted.length);
  }

  console.log('\n[2] The cart that did not fill');
  {
    const { addToOrder } = require('../src/agent/tools/orders');
    const was = addToOrder.invoke;
    let seen = null;
    addToOrder.invoke = async (input, cfg) => {
      seen = cfg;
      return { content: JSON.stringify({ addedToCart: true, added: [{ partNumber: 'A1' }] }) };
    };
    const line = { partNo: 'A1', qty: 1, available: 5, source: 'portal' };
    let r = await offered.addInStock({ chatId: 'g@whapi', shown: [line], config: { configurable: { chatId: 'g@whapi' }, toolCall: { id: 'x' } } });
    check('live: an answer as a message object is still read, and the part goes in', r.added.has('A1'), [...r.added]);
    check('...and it is no longer asked as a tool call', seen && !seen.toolCall && seen.configurable.autoCart === true, seen);
    addToOrder.invoke = async () => JSON.stringify({ addedToCart: true, added: [{ partNumber: 'A1' }] });
    r = await offered.addInStock({ chatId: 'g@whapi', shown: [line], config: { configurable: {} } });
    check('an answer as plain words still works', r.added.has('A1'), [...r.added]);
    addToOrder.invoke = was;
  }

  console.log('\n[3] The account card');
  {
    const staff = require('../src/agent/tools/staffOrders');
    const list = staff.tools || staff.staffOrderTools || Object.values(staff).flat().filter((x) => x && x.name);
    const byName = (n) => list.find((x) => x.name === n);
    const WAG = `wag-${G}@whapi`;
    const row = { id: 343, name: 'Sample Motors', gst_no: 'GSTSECRET', phone: '9000099000', address: 'Secret Road' };
    salesOrder.findCustomers = salesOrder.findCustomers || (async () => [row]);
    const portal = require('../src/integrations/dealerPortal');
    portal.searchAccountsByMobile = async () => [row];
    portal.searchAccounts = async () => [row];
    portal.creditControl = async () => ({ allowed: true });
    const run = async (chatId) => {
      const cfg = { configurable: { chatId, phone: '919000099003' } };
      await byName('find_customer').invoke({ phone: '9000099000' }, cfg);
      return JSON.parse(await byName('use_customer').invoke({ accountId: 343 }, cfg));
    };
    gc.get = (id) => (String(id).includes(G) ? { buyerId: 343, name: 'Sample Motors', phone: '919000099000' } : null);
    gc.isStaffNumber = () => true;
    const inGroup = await run(WAG);
    check('in the customer\'s group: no card', inGroup.card === null && !/GSTSECRET|Secret Road/.test(JSON.stringify(inGroup)), inGroup);
    check('...and the bot is told to carry on with the parts', /own group/.test(inGroup.next) && /never show/.test(inGroup.next), inGroup.next);
    check('...the customer is still chosen', inGroup.customer && inGroup.customer.accountId, inGroup.customer);
    const oneToOne = await run('919000099003@cloud');
    check('in the agent\'s own chat: the card, as before', Boolean(oneToOne.card) && /ask what to order/.test(oneToOne.next), oneToOne);
  }

  console.log('\n[4] Names');
  {
    const src = fs.readFileSync(path.join(__dirname, '../src/agent/tools/askAgent.js'), 'utf8');
    check('the model is no longer told to name the agent', !/by name:/.test(src) && !/\$\{to\.name\} ji aapse/.test(src) && /Never name the person/.test(src));
    teamNames._reset();
    const said = teamNames.toDepartments('Prateek Sir se confirm karke batata hoon');
    check('the send-time filter still stands behind it', !/Prateek/.test(said), said);
  }

  console.log(`\n${failures ? '❌ ' + failures + ' FAILED' : '✅ all passed'} (${passes} passed)`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
