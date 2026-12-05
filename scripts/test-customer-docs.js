#!/usr/bin/env node
'use strict';
// A DOCUMENT IS NEVER SENT TO OUR OWN NUMBER (founder, 4 Nov). The real core/customerDocs, with a fake
// transport and made-up numbers. No database, WhatsApp, portal or model.
//
//   npm run test:customer-docs
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-customer-docs-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
process.env.DATABASE_URL = '';
process.env.DEALER_PORTAL_BASE_URL = '';
process.env.GEMINI_API_KEY = '';

const config = require('../src/config');
const docs = require('../src/core/customerDocs');
const agents = require('../src/core/customerAgent');
const gc = require('../src/core/groupCustomer');
const esc = require('../src/core/escalation');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}

const BOT = '919000093999';
const OTHER_BOT = '919000093998';
const AGENT = '919000093003';
const CUST = '919000093001';
const ACC1 = '919000093101';
const ACC2 = '919000093102';
let sends;
let failFor;
const bot = {
  transport: {
    sendText: async (to, text) => {
      if (failFor.includes(to)) throw new Error('refused');
      sends.push({ kind: 'text', to, text });
      return 'id';
    },
    sendToChat: async (to, text) => {
      sends.push({ kind: 'text', to, text });
      return 'id';
    },
    sendDocument: async (to, buffer, filename) => {
      sends.push({ kind: 'file', to, filename });
      return 'id';
    },
    sendTemplate: async (to, name) => {
      sends.push({ kind: 'template', to, name });
      return 'id';
    },
  },
};
let agentPhone;
const doc = (o = {}) => ({ key: 'bill:' + (o.so || '3287'), buyerId: 7, firm: 'Priyanka Motors', make: { kind: 'text', text: 'x' }, content: { buffer: Buffer.from('pdf'), filename: 'Bill.pdf', caption: 'Bill' }, label: `Bill CT-1 (Order ${o.so || '3287'})`, have: [null], noGroup: true, ...o });
const reset = () => {
  sends = [];
  failFor = [];
  for (const slot of [docs._sent, docs._nowhere, docs._told]) for (const k of ['bill:3287', 'bill:1', 'bill:2', 'bill:3', 'bill:4', 'bill:5']) slot.delete(k);
};

async function main() {
  config.bots = { customer: { number: BOT }, purchase: { number: OTHER_BOT }, warehouse: { number: '' } };
  config.payments = { ...(config.payments || {}), accountants: { [ACC1]: 'Anurag' } };
  config.creditNoteAccounts = { [ACC2]: 'Sunny' };
  agents.agentFor = async () => (agentPhone ? { name: 'Agent', phone: agentPhone } : null);
  gc.groupFor = () => null;
  esc.windowOpen = () => true;
  esc.ensureWindow = async () => {};

  console.log('\n[1] Our own numbers');
  {
    check("the bot's number, however written", docs.ourOwn(BOT) && docs.ourOwn('+91 90000 93999') && docs.ourOwn('9000093999') && docs.ourOwn(BOT + '@cloud'.replace(/@.*/, '')));
    check('any of our bots', docs.ourOwn(OTHER_BOT));
    check('an agent is not', !docs.ourOwn(AGENT));
    check('nothing is not', !docs.ourOwn('') && !docs.ourOwn(null));
  }

  console.log('\n[2] Live: the agent on record is the bot');
  {
    reset();
    agentPhone = BOT;
    const to = await docs.share(bot, doc());
    check('nothing is sent to our own number', !sends.some((s) => String(s.to).includes(BOT.slice(-10))), sends);
    check('no file went anywhere, and it says so', to.length === 0 && !sends.some((s) => s.kind === 'file'), sends);
    const told = sends.filter((s) => s.kind === 'text');
    check('both of the accounts team hear', told.map((s) => s.to).sort().join() === [ACC1, ACC2].join(), told);
    const text = told[0].text;
    check('...with the bill and the shop, and what to do', /Bill CT-1 \(Order 3287\)/.test(text) && /Priyanka Motors/.test(text) && /send it by hand/.test(text), text);
    check('...in plain words', !/#100|\bHTTP\b|json|API|error|undefined|null|bill:3287/i.test(text), text);
    check('it is not marked as sent', !docs._sent.get('bill:3287'));
    sends = [];
    await docs.share(bot, doc());
    check('15 minutes later: nothing at all', sends.length === 0, sends);
    docs._nowhere.delete('bill:3287');
    await docs.share(bot, doc());
    check('after the six-hour look: still told only once', sends.length === 0, sends);
  }

  console.log('\n[3] When the number is corrected');
  {
    reset();
    agentPhone = BOT;
    await docs.share(bot, doc());
    sends = [];
    agentPhone = AGENT;
    docs._nowhere.delete('bill:3287');
    const to = await docs.share(bot, doc());
    check('the bill goes to the real agent, at the next look', to.length === 1 && sends.some((s) => s.kind === 'file' && s.to.includes(AGENT.slice(-10))), sends);
    check('and is marked sent', Boolean(docs._sent.get('bill:3287')));
  }

  console.log('\n[4] Someone else still gets it');
  {
    reset();
    agentPhone = BOT;
    const to = await docs.share(bot, doc({ so: '1', customerPhone: CUST, have: [] }));
    check('a customer number too: they get it, no alarm', to.length === 1 && sends.some((s) => s.kind === 'file' && s.to.includes(CUST.slice(-10))) && !sends.some((s) => s.to === ACC1), sends);

    reset();
    agentPhone = BOT;
    await docs.share(bot, doc({ so: '2', have: [CUST] }));
    check('the caller is sending the customer their own copy: no alarm', !sends.some((s) => s.to === ACC1 || s.to === ACC2), sends);

    reset();
    agentPhone = AGENT;
    const t2 = await docs.share(bot, doc({ so: '3' }));
    check('a normal agent: as before, no alarm', t2.length === 1 && !sends.some((s) => s.to === ACC1), sends);

    reset();
    agentPhone = null;
    await docs.share(bot, doc({ so: '4' }));
    check('nobody on record at all: as before, no alarm', sends.length === 0, sends);
  }

  console.log('\n[5] The accounts team cannot be reached');
  {
    reset();
    agentPhone = BOT;
    failFor = [ACC1, ACC2];
    await docs.share(bot, doc({ so: '5' }));
    check('not marked as told', !docs._told.get('bill:5'));
    failFor = [];
    sends = [];
    docs._nowhere.delete('bill:5');
    await docs.share(bot, doc({ so: '5' }));
    check('tried again at the next look', sends.filter((s) => s.kind === 'text').length === 2, sends);
    sends = [];
    docs._nowhere.delete('bill:5');
    failFor = [ACC2];
    await docs.share(bot, doc({ so: '5' }));
    check('once told, not again', sends.length === 0, sends);
  }

  console.log('\n[6] Kalra Motors, 5 Dec: the staff punch and the portal push share the same SO at once');
  {
    reset();
    const G = 'wag-120363022034790269@whapi';
    gc.groupFor = () => G;
    const slow = bot.transport.sendDocument;
    bot.transport.sendDocument = async (...a) => {
      await new Promise((r) => setTimeout(r, 300)); // the group post takes a moment
      return slow(...a);
    };
    const so = { key: 'so:4978', make: { kind: 'so' }, noGroup: false, have: [] };
    const [a, b] = await Promise.all([docs.share(bot, doc(so)), docs.share(bot, doc({ ...so, have: ['919289015770'] }))]);
    bot.transport.sendDocument = slow;
    gc.groupFor = () => null;
    check('the group gets the PDF once', sends.filter((s) => s.kind === 'file' && s.to === G).length === 1, sends);
    check('...the first call says where it went, the second nothing', a.join() === G && b.length === 0, { a, b });
    docs._sent.delete('so:4978');
  }

  console.log(`\n${failures ? '❌ ' + failures + ' FAILED' : '✅ all passed'} (${passes} passed)`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
