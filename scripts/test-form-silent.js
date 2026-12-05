'use strict';
// The account form moved on and the staff agent sent nothing: the form's next question goes out itself
// (founder, 14 Nov; live, Rajeev: "Skip" at bank details, then silence).
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-form-silent-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const customerCreate = require('../src/core/customerCreate');
const staffAgent = require('../src/agent/staff');
const CustomerBot = require('../src/bots/customerBot');
const Bot = CustomerBot.CustomerBot || CustomerBot;

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };
const t = (en, hi) => hi || en;
const idxOf = (key) => customerCreate.FIELDS.findIndex((f) => f.key === key);

(async () => {
  const sent = [];
  const fake = { key: 'customer', transport: { sendToChat: async (c, x) => { sent.push(x); return 'wamid.' + sent.length; } }, flushAfterReply: async () => {} };
  const chatId = '919000000001@cloud';
  const run = async (res, moveTo) => {
    sent.length = 0;
    staffAgent.handle = async () => { if (moveTo != null) customerCreate.pending(chatId).idx = idxOf(moveTo); return res; };
    return Bot.prototype.askStaffAgent.call(fake, { chatId, from: '919000000001', body: 'Skip', id: 'w1' });
  };
  customerCreate.start(chatId, '919000000001', t, {}); // a customer's own account (5 Dec: never for someone else)
  const form = customerCreate.pending(chatId);
  check('a form is open', Boolean(form));

  form.idx = idxOf('bankDetails');
  await run({ handled: true, silent: true, reply: null, deskCalls: 0, deskSaid: [] }, 'remarks');
  check('"(no reply)" after the form moved: its next question is sent', sent.length === 1 && /Aur kuch batana hai/.test(sent[0]), sent);

  form.idx = idxOf('bankDetails');
  await run({ handled: false, reply: null, deskCalls: 0, deskSaid: [] }, 'remarks');
  check('an empty reply after the form moved: its next question is sent', sent.length === 1 && /Aur kuch batana hai/.test(sent[0]), sent);

  form.idx = idxOf('bankDetails');
  await run({ handled: true, reply: 'Theek hai. Aur kuch batana hai?', deskCalls: 0, deskSaid: [] }, 'remarks');
  check("the agent's own reply still goes when it wrote one", sent.length === 1 && sent[0] === 'Theek hai. Aur kuch batana hai?', sent);

  form.idx = idxOf('bankDetails');
  await run({ handled: true, silent: true, reply: null, deskCalls: 0, deskSaid: [] }, null);
  check('the form did not move: nothing extra is sent', sent.length === 0, sent);

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
