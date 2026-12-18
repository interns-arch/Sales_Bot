'use strict';
// Every sales agent may have a customer group made (founder, 26 Nov), with the same preview and OK as Prateek Sir and
// Shubham Maurya; someone outside the sales team is still refused.
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-agrp-' + process.pid);
fs.rmSync(D, { recursive: true, force: true });
fs.mkdirSync(D, { recursive: true });
process.env.DATA_DIR = D;
for (const k of ['GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) delete process.env[k];
process.env.SALES_TEAM_NUMBERS = '919811122233';
process.env.ADMIN_NUMBERS = '919999900000';
process.env.GROUP_MAKER_NUMBERS = '919810238966';
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); } };
(async () => {
  const { TOOLS } = require('../src/agent/tools/staffOrders');
  const tool = TOOLS.find((t) => t.name === 'create_customer_group');
  const run = async (phone) => JSON.parse(await tool.invoke({}, { configurable: { chatId: phone + '@cloud', phone, message: { id: 'm1', from: phone, body: 'iska group bana do' } } }));
  const agent = await run('919811122233');
  check('a sales agent passes the check (asked for the number next)', agent.made === false && !agent.say && /10-digit/.test(agent.nextStep || ''), agent);
  const maker = await run('919810238966');
  check('a group maker still passes', maker.made === false && /10-digit/.test(maker.nextStep || ''), maker);
  const stranger = await run('919812345678');
  check('someone outside the sales team is refused', stranger.made === false && /sales team ya admin/.test(stranger.say || ''), stranger);
  const staff = require('../src/agent/staff');

  // WHATSAPP'S LIMIT ON NEW GROUPS (17 Dec, Shubham Maurya's D.C INTERNATIONAL got only "haath se bana dijiye").
  const store = require('../src/store');
  const customers = require('../src/core/customers');
  customers.resolve = async () => ({ found: true, buyerId: 9041, name: 'D.C INTERNATIONAL', branchId: 23 });
  const until = Date.parse('2026-12-18T12:24:00Z');
  store.load().customerGroupsPausedUntil = until;
  store.save();
  const realNow = Date.now;
  Date.now = () => Date.parse('2026-12-17T12:30:00Z');
  const held = await tool.invoke({ customerNumber: '9818359830' }, { configurable: { chatId: '919811122233@cloud', phone: '919811122233', message: { id: 'm2', from: '919811122233', body: 'Create group 9818359830' } } }).then(JSON.parse);
  check('while WhatsApp holds new groups: the preview still comes, with when it will be made (IST)', held.made === false && /Bana dun/.test(held.show || '') && /18 Dec.*5:54 pm ke baad khud/i.test(held.show || ''), held);
  require('../src/core/replyReader').readReply = async () => ({ answer: 'yes' });
  const whapi = require('../src/integrations/whapi');
  let calls = 0;
  whapi.createGroup = async () => { calls++; return '120363000000001111'; };
  whapi._settings = () => ({ token: 'test', url: 'http://localhost', self: '919217030421' });
  const ok = JSON.parse(await tool.invoke({ confirm: true }, { configurable: { chatId: '919811122233@cloud', phone: '919811122233', message: { id: 'm3', from: '919811122233', body: 'ok' } } }));
  const kept = (store.load().customerGroups || {})[9041];
  check('his OK in the pause: kept, WhatsApp not asked', ok.made === false && calls === 0 && kept && kept.retry && kept.retry.askedBy.includes('919811122233@cloud'), { ok, calls, kept });
  check('...told it is made by itself after, no need to ask again', /5:54 pm ke baad main khud bana dunga/i.test(ok.say || '') && !/dobara boliye/.test(ok.say || ''), ok.say);
  check('...and how to have it sooner', /kisi aur phone/.test(ok.say || ''), ok.say);
  Date.now = realNow;
  const say = require('../src/agent/tools/staffOrders')._groupLimitSay('X Cartrends', Date.parse('2026-12-19T00:00:00Z'));
  check('no pause known: made after, no time named', /khud bana dunga/.test(say) && !/\d (am|pm)/.test(say), say);
  check('tool description names every sales agent', /EVERY SALES AGENT/.test(tool.description));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
