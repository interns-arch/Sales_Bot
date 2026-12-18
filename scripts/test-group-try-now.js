'use strict';
// An admin may have a customer's group tried ONCE while WhatsApp holds new groups (founder, 18 Dec), warned first; an
// agent may not. Nothing real is sent and no model is called.
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-gnow-' + process.pid);
fs.mkdirSync(D, { recursive: true });
process.env.DATA_DIR = D;
process.env.SHARED_DIR = D;
for (const k of ['GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
process.env.WHAPI_TOKEN = 'test';
process.env.AUTO_GROUPS = 'off';
process.env.SALES_TEAM_NUMBERS = '919811122233';
process.env.ADMIN_NUMBERS = '919999900000';
global.fetch = async () => { throw new Error('nothing leaves this test'); };
const store = require('../src/store');
const ai = require('../src/core/ai');
const whapi = require('../src/integrations/whapi');
require('../src/core/customerAgent').agentFor = async () => null;
require('../src/core/groupCustomer').groupFor = () => null;
require('../src/core/groupCustomer').set = () => {};
require('../src/core/escalation').ensureWindow = async () => true;
require('../src/core/customers').resolve = async () => ({ found: true, buyerId: 8453, name: 'The MANIC MECHANIC', branchId: 23, gstNo: '07AAAAA0000A1Z5' });
let calls = 0, refuse = true, answer = 'yes', asked = '';
ai.modelAvailable = () => true;
ai._model = async (sys, user) => { asked = user; return { answer }; };
whapi.createGroup = async () => { calls++; if (refuse) throw new Error('group not made (HTTP 429): too many requests'); return '120363000000001111'; };
whapi.inviteLink = async () => 'https://chat.whatsapp.com/x';
whapi.postToGroup = async () => 'p1';
whapi.sendDirect = async () => 'd1';
const cg = require('../src/core/customerGroup');
const tool = require('../src/agent/tools/staffOrders').TOOLS.find((t) => t.name === 'create_customer_group');
const staff = require('../src/agent/staff');
let pass = 0, fail = 0, n = 0;
const check = (x, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + x); } else { fail++; console.log('  FAIL ' + x, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)); } };
const bot = { transport: { sendText: async () => 'w', sendToChat: async () => 'w' }, recordOutgoing: () => {} };
const say = async (who, body, args) => JSON.parse(await tool.invoke(args, { configurable: { chatId: who + '@cloud', phone: who, bot, message: { id: 'm' + ++n, from: who, body } } }));
const ADMIN = '919999900000', AGENT = '919811122233';
const HOUR = 3600000;
const reset = () => { const st = store.load(); st.customerGroups = { 9041: { failed: 'too many requests', failedAt: 1, tries: 1, retry: { firm: 'D.C', answers: {} } } }; st.customerGroupsPausedUntil = Date.now() + 14 * HOUR; calls = 0; };
(async () => {
  reset();
  let r = await say(ADMIN, '8826510597 create group', { customerNumber: '8826510597' });
  check('admin: the preview offers "abhi try karo", with the warning and how many wait', /abhi try karo/.test(r.show) && /24 ghante ka wait sabhi 2 groups/.test(r.show) && calls === 0, r);
  const until = store.load().customerGroupsPausedUntil;
  answer = 'now';
  r = await say(ADMIN, 'abhi try karo', { confirm: true });
  check('"abhi try karo": tried once; refused -> said so, the wait starts again', calls === 1 && /phir mana kar diya/.test(r.say) && cg.pausedUntil() > until && !/abhi try karo/.test(r.say), { r, calls });
  check('...still kept, to be made by itself', store.load().customerGroups[8453].retry.askedBy.includes(ADMIN + '@cloud'));
  r = await say(ADMIN, 'abhi try karo', { confirm: true });
  check('...a second "try" with no new warning does nothing', calls === 1 && !r.say, r);

  reset();
  await say(ADMIN, '8826510597 create group', { customerNumber: '8826510597' });
  answer = 'yes';
  r = await say(ADMIN, 'ok', { confirm: true });
  check('"ok" waits, untried, and the try is offered with its warning', calls === 0 && /khud bana dunga/.test(r.say) && /abhi try karo/.test(r.say) && /ghante ka wait/.test(r.say), r);
  check('the third answer is put to the reader only when offered', /"now"/.test(asked));
  refuse = false;
  answer = 'now';
  r = await say(ADMIN, 'abhi try karo', { confirm: true });
  check('"abhi try karo" after that: made, pause over', r.made === true && calls === 1 && !cg.pausedUntil(), r);

  reset();
  r = await say(AGENT, '8826510597 create group', { customerNumber: '8826510597' });
  check('an agent is not offered it', /khud ban jayega/.test(r.show) && !/abhi try karo/.test(r.show), r);
  r = await say(AGENT, 'abhi try karo', { confirm: true });
  check('...and cannot have it tried', calls === 0 && !r.made && !/"now"/.test(asked), r);

  reset();
  delete store.load().customerGroupsPausedUntil;
  r = await say(ADMIN, '8826510597 create group', { customerNumber: '8826510597' });
  check('no pause: the preview as before', /Bana dun/.test(r.show) && !/try karo|rok diye/.test(r.show), r);
  answer = 'yes';
  r = await say(ADMIN, 'ok', { confirm: true });
  check('...and ok makes it at once', r.made === true && calls === 1, r);

  // The helper's number: his "abhi try karo" must reach the tool, not his approvals.
  const cfg = require('../src/config');
  const was = cfg.escalationNumber;
  cfg.escalationNumber = ADMIN;
  // The staff AI counted as on for this check only: takes() decides who reads a message, it calls nothing.
  const key = cfg.gemini.apiKey, on = [cfg.agent.staffEnabled, cfg.agent.enabled];
  cfg.gemini.apiKey = 'test';
  cfg.agent.staffEnabled = cfg.agent.enabled = true;
  if (!staff.takes) check('staff.takes is there', false);
  else {
    const m = (body) => ({ id: 'x' + ++n, from: ADMIN, chatId: ADMIN + '@cloud', body, mediaType: 'text' });
    reset();
    store.load();
    require('../src/core/chatState').slot('staffTools.groupAsk').delete(ADMIN + '@cloud');
    const before = staff.takes({}, m('abhi try karo'));
    await say(ADMIN, '8826510597 create group', { customerNumber: '8826510597' });
    check('the helper number: "abhi try karo" goes to the tool only while it is offered', !before && staff.takes({}, m('abhi try karo')) === true, { before, after: staff.takes({}, m('abhi try karo')) });
  }
  cfg.escalationNumber = was;
  cfg.gemini.apiKey = key;
  [cfg.agent.staffEnabled, cfg.agent.enabled] = on;
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
