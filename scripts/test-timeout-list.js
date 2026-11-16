'use strict';
// A part list whose turn failed goes to the list job, not whole to a person (founder, 16 Nov; live, Bansal, #721).
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-timeout-list-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const listJob = require('../src/core/listJob');
const groupCustomer = require('../src/core/groupCustomer');
const escalation = require('../src/core/escalation');
const CustomerBot = require('../src/bots/customerBot');
const Bot = CustomerBot.CustomerBot || CustomerBot;

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };
const t = (en, hi) => hi || en;

(async () => {
  const started = [];
  listJob.start = (bot, opts) => { started.push(opts); return { started: true, lines: opts.list.length }; };
  const asked = [];
  escalation.create = async (bot, e) => { asked.push(e); return { id: 'E1' }; };
  const fake = { key: 'customer', transport: {}, alertModelDown: async () => {} };
  const chatId = 'wag-120363406552030311@whapi';
  groupCustomer.set(chatId, { found: true, buyerId: 179, name: 'Bansal Auto Parts' }, 'test', '919810456097');
  const said = '2 set Disepad 75J\n4pec stg Boil joint 72r\n4set Disepad 78L\n1 set arm Ecco\n1pec Clutch plate 86j\n1 set piston 81R';
  const replies = [];
  const reply = async (x) => { replies.push(x); return true; };

  await Bot.prototype.agentUnavailable.call(fake, { chatId, whapiGroup: '120363406552030311', isGroup: true, from: '919810456097', body: said }, said, reply, t, null);
  check("Sandeep's 6 lines go to the list job, for the group's customer", started.length === 1 && started[0].customer.buyerId === 179 && started[0].list.length === 6, started.map((s) => ({ c: s.customer, n: s.list.length })));
  check('...nothing goes to Prateek Sir', asked.length === 0, asked);
  check('...and the group is told every line is being checked', /Sabhi 6 lines check kar raha hoon/.test(replies[0] || ''), replies);

  // One part, or no account: as before, a person is asked.
  started.length = 0; replies.length = 0;
  await Bot.prototype.agentUnavailable.call(fake, { chatId, whapiGroup: '120363406552030311', isGroup: true, from: '919810456097', body: 'Clutch plate 86j' }, 'Clutch plate 86j', reply, t, null);
  check('a single part still goes to a person, as before', started.length === 0 && asked.length === 1, { started: started.length, asked: asked.length });

  asked.length = 0; started.length = 0;
  require('../src/core/customers').resolve = async () => ({ found: false });
  const lone = 'wag-999@whapi';
  await Bot.prototype.agentUnavailable.call(fake, { chatId: lone, whapiGroup: '999', isGroup: true, from: '917000000000', body: said }, said, reply, t, null);
  check('a list from a chat with no known customer: a person, as before', started.length === 0 && asked.length === 1, { started: started.length, asked: asked.length });

  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
