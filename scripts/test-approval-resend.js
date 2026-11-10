#!/usr/bin/env node
'use strict';
// AN ORDER / LOSS APPROVAL WHATSAPP WOULD NOT DELIVER GOES AGAIN WHEN THE APPROVER WRITES (founder, 10 Nov; live, Car
// Place, ORD-1733-ADV: refused for the 24 hours, Prateek Sir wrote "Hi" a minute later and never got it). Made-up
// order; nothing leaves this test.
//
//   npm run test:approval-resend
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-approval-resend-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
process.env.LOSS_APPROVER_NUMBERS = '919000000550:Prateek Sir';
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 400) : ''}`);
}

const PRATEEK = '919000000550';
const store = require('../src/store');
const deliveryWatch = require('../src/core/deliveryWatch');
const escalation = require('../src/core/escalation');
escalation.ensureWindow = async () => {};
const CustomerBot = require('../src/bots/customerBot');
const order = { id: 'ORD-1733-ADV', status: 'approval', approvalKind: 'loss', lines: [] };
store.load().orders.push(order);
const sends = [];
const fake = {
  key: 'customer',
  transport: { sendText: async () => 'wamid.T' },
  sendForApproval: async (to, text, ref) => (sends.push({ to, text, ref }), 'wamid.' + sends.length),
  discountApproverNumbers: () => [],
};
const TEXT = '🔻 *Loss billing approval* — ORD-1733-ADV\nCustomer: M/S Car Place\n1. 72332M76T005PK × 1 → *loss ₹6.43*\nReply *OK ORD-1733-ADV* …';

(async () => {
  await CustomerBot.prototype.toApprovers.call(fake, TEXT, { ref: order.id }, [PRATEEK]);
  check('sent for approval', sends.length === 1 && sends[0].ref === 'ORD-1733-ADV');
  // WhatsApp refuses it: no 24 hours.
  deliveryWatch.markUndelivered('ORD-1733-ADV', PRATEEK, 'their 24 hours were shut');
  let n = await CustomerBot.prototype.resendUndelivered.call(fake, { from: PRATEEK, chatId: PRATEEK + '@cloud' });
  check('he writes: the loss approval goes again, as it went', n === 1 && sends.length === 2 && sends[1].to === PRATEEK && sends[1].ref === 'ORD-1733-ADV' && sends[1].text.includes(TEXT) && /pehle pahunch nahi paya/.test(sends[1].text), sends[1]);
  n = await CustomerBot.prototype.resendUndelivered.call(fake, { from: PRATEEK, chatId: PRATEEK + '@cloud' });
  check('...once', n === 0 && sends.length === 2);

  deliveryWatch.markUndelivered('ORD-1733-ADV', PRATEEK, 'shut again');
  order.status = 'confirmed';
  n = await CustomerBot.prototype.resendUndelivered.call(fake, { from: PRATEEK, chatId: PRATEEK + '@cloud' });
  check('already decided: not sent again', n === 0 && sends.length === 2 && !deliveryWatch.undeliveredFor('ORD-1733-ADV').includes(PRATEEK));

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
