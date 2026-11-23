'use strict';
// A customer group Whapi would not make is tried again by itself (founder, 20 Nov; live, RAJ MOTORS(ROYAL
// AUTOMOBILES): "need channel authorization for create group" once, and no second try).
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-gretry-' + process.pid);
fs.rmSync(D, { recursive: true, force: true });
fs.mkdirSync(D, { recursive: true });
fs.writeFileSync(path.join(D, 'state.json'), '{}');
process.env.DATA_DIR = D;
process.env.SHARED_DIR = D;
for (const k of ['GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
process.env.WHAPI_TOKEN = 'test';
const store = require('../src/store');
const whapi = require('../src/integrations/whapi');
require('../src/core/customerAgent').agentFor = async () => ({ name: 'Bhupendra', phone: '917303100510' });
require('../src/core/groupCustomer').set = () => {};
let made = 0;
let refuse = true;
whapi.createGroup = async () => { if (refuse) throw new Error('group not made (HTTP 401): need channel authorization for create group'); made++; return '120363000000009999'; };
whapi.inviteLink = async () => 'https://chat.whatsapp.com/x';
whapi.postToGroup = async () => 'p1';
whapi.sendDirect = async () => 'd1';
const sent = [];
const bot = { transport: { sendText: async (p, t) => { sent.push(p); return 'w'; } } };
require('../src/core/escalation').ensureWindow = async () => true;
const cg = require('../src/core/customerGroup');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };
(async () => {
  const r = await cg.create(bot, { accountId: 8794, firm: 'RAJ MOTORS(ROYAL AUTOMOBILES)', answers: { phone: '9911122323', createdByPhone: '917303100510' }, branchId: 23 });
  const g = store.load().customerGroups[8794];
  check('Whapi refuses: kept to try again, with what it needs', r.failed && g && g.retry && g.retry.firm === 'RAJ MOTORS(ROYAL AUTOMOBILES)' && g.retry.answers.phone === '9911122323' && g.tries === 1, g);
  check('not tried again before 15 minutes', (await cg.retryFailed(bot, Date.now() + 60 * 1000)) === 0 && made === 0);
  refuse = false;
  const n = await cg.retryFailed(bot, Date.now() + 16 * 60 * 1000);
  const g2 = store.load().customerGroups[8794];
  check('after 15 minutes: made', n === 1 && made === 1 && g2.groupId === '120363000000009999' && !g2.retry, g2);
  check('...and the invite went to the customer', sent.includes('919911122323'), sent);
  check('a group already there is never made twice', (await cg.retryFailed(bot, Date.now() + 99 * 60 * 1000)) === 0 && made === 1);
  // Given up after MAX_TRIES.
  refuse = true;
  store.load().customerGroups[1] = { failed: 'x', failedAt: 0, tries: cg.MAX_TRIES, retry: { firm: 'Old', answers: {} } };
  check('after the last try: left alone', (await cg.retryFailed(bot, Date.now() + 999 * 60 * 1000)) === 0);
  fs.rmSync(D, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('CRASH', e.stack); process.exit(1); });
