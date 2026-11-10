#!/usr/bin/env node
'use strict';
// ONE CLOSE PART, WITH STOCK AND MRP, BEFORE ANY PERSON IS ASKED (founder, 7 Nov; live: Shubham Maurya's "motul 200
// ltr drum" got CT003372 as a bare line; Anik Sir's same ask went to Prateek Sir with the near parts, and Anik Sir
// got none). Made-up stock; nothing is sent. No database, WhatsApp, portal or model.
//
//   npm run test:one-option
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-one-option-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_URL', 'WHAPI_TOKEN', 'SENSIBOT_API_KEY']) process.env[k] = '';
process.env.CONVERSATION_LIVE = 'optioncard';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const card = require('../src/core/optionCard');
const partOptions = require('../src/core/partOptions');
const conversation = require('../src/core/conversation');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}
const DRUM = { partNo: 'CT003372', item: 'CT003372', partName: 'PROTEC 10W30 4000 (1 X 210 LTR) | SWIFT/BALENO/ALTO/VITARABREZZA', brand: 'PROTEC', mrp: 52000, source: 'portal', available: 3 };
const deps = () => ({
  t: (en, hi) => hi || en,
  availability: { resolve: async (ls) => ls.map(() => ({ ...DRUM })) },
  portal: { searchByName: async (no) => ({ top: [{ partNo: no, available: 3, dealers: [] }] }) },
});
const bot = () => {
  const b = { sent: [], transport: { sendToChat: async (c, x) => (b.sent.push(x), 'id1') } };
  return b;
};

async function main() {
  console.log('[1] One close part (Shubham, 13:36)');
  const b = bot();
  const r = await card.send({ bot: b, chatId: 'sim-oo1', parts: [{ partNo: 'CT003372' }], staff: true, asked: 'motul 200 ltr drum', deps: deps() });
  const text = b.sent[0] || '';
  console.log(text.split('\n').map((l) => '      | ' + l).join('\n'));
  check('sent by the bot, as a card', b.sent.length === 1 && r && r.parts.length === 1, b.sent);
  check('...with brand, MRP and stock', /Brand: PROTEC/.test(text) && /MRP: ₹52,000/.test(text) && /3 available/.test(text), text);
  check('..."is this the one?", not a serial number list', /Yehi chahiye\? \(haan \/ nahi\)/.test(text) && !/Serial number/.test(text), text);
  check('...and "1" means it', partOptions.pick('sim-oo1', 1) === 'CT003372');

  console.log('\n[2] Not to a person while they have it (Anik Sir, 13:21)');
  const { askAPerson } = require('../src/agent/tools/escalation');
  const cfg = (chatId) => ({ configurable: { chatId, phone: '919000099001', bot: bot() } });
  partOptions.set('sim-oo2', ['CT003372']);
  let res = JSON.parse(await askAPerson.invoke({ item: 'Motul 200 ltr drum engine oil', reason: 'not_in_catalogue', whatYouTried: 'searched' }, cfg('sim-oo2')));
  check('just shown: held back', res.asked === false && res.refused === 'options_shown', res);
  conversation.record('sim-oo2', 'admin', 'nahi ye nahi chahiye', 'Anik');
  const turns = conversation.turns('sim-oo2');
  turns[turns.length - 1].at = Date.now() + 5000;
  res = JSON.parse(await askAPerson.invoke({ item: 'Motul 200 ltr drum engine oil', reason: 'not_in_catalogue', whatYouTried: 'searched' }, cfg('sim-oo2')).catch((e) => JSON.stringify({ threw: String(e.message || e) })));
  check('they said it is not the part: no longer held back for that', res.refused !== 'options_shown', res);

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
