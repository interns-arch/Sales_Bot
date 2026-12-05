'use strict';
// A staff turn stuck after the model (founder, 28 Nov; live, Amit Kumar: "Haan" and "Create hua" were answered by the
// model, then nothing was sent and the chat sat 6 minutes, twice): after a minute in one step the turn ends — the
// form's question again, or "send it once more"; the late reply is never sent.
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-staff-stuck-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
process.env.STAFF_STEP_STUCK_MS = '300';
const customerCreate = require('../src/core/customerCreate');
const staffAgent = require('../src/agent/staff');
const CustomerBot = require('../src/bots/customerBot');
const Bot = CustomerBot.CustomerBot || CustomerBot;

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };
const t = (en, hi) => hi || en;
const idxOf = (key) => customerCreate.FIELDS.findIndex((f) => f.key === key);

const keep = setInterval(() => {}, 1000); // the watchdog's timer is unref'd, as on the server
(async () => {
  const sent = [];
  const fake = { key: 'customer', transport: { sendToChat: async (c, x) => { sent.push(x); return 'wamid.' + sent.length; } }, flushAfterReply: async () => {} };
  let late = null;
  // The model has answered (stage set), then the turn never ends.
  const hang = (m) => new Promise((resolve) => { m._stage = { name: 'reply check', at: Date.now() }; late = () => resolve({ handled: true, reply: 'LATE REPLY', deskCalls: 0, deskSaid: [] }); });

  const formChat = '919000000001@cloud';
  customerCreate.start(formChat, '919000000001', t, { forSomeoneElse: true });
  customerCreate.pending(formChat).idx = idxOf('businessType');
  staffAgent.handle = async (bot, m) => hang(m);
  const t0 = Date.now();
  await Bot.prototype.askStaffAgent.call(fake, { chatId: formChat, from: '919000000001', body: 'Haan', id: 'w1' });
  const q = customerCreate.FIELDS[idxOf('businessType')].ask[1];
  check('form open: stuck after the model -> the form question again, within seconds', sent.length === 1 && sent[0] === q && Date.now() - t0 < 5000, sent);
  late();
  await new Promise((r) => setTimeout(r, 50));
  check('...and the late reply is not sent', sent.length === 1, sent);

  sent.length = 0;
  const plain = '919000000002@cloud';
  await Bot.prototype.askStaffAgent.call(fake, { chatId: plain, from: '919000000002', body: 'stock?', id: 'w2' });
  check('no form: "dobara bhej dijiye"', sent.length === 1 && /dobara bhej dijiye/.test(sent[0]), sent);
  late();

  sent.length = 0;
  staffAgent.handle = async (bot, m) => { m._stage = { name: 'after the model', at: Date.now() }; await new Promise((r) => setTimeout(r, 100)); return { handled: true, reply: 'Theek hai', deskCalls: 0, deskSaid: [] }; };
  await Bot.prototype.askStaffAgent.call(fake, { chatId: plain, from: '919000000002', body: 'ok', id: 'w3' });
  check('a turn that finishes in time: its own reply, once', sent.length === 1 && sent[0] === 'Theek hai', sent);

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
