#!/usr/bin/env node
'use strict';
// THE BOT NEVER MESSAGES ITSELF AS AN AGENT (founder, 5 Nov: "why bot send so much template to bot number itself?";
// live: the portal gives agent Seema the bot's number, and Alok Auto's "Pls call" reached no one). Made-up numbers
// and names; nothing is sent. No database, WhatsApp, portal or model.
//
//   npm run test:own-number
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-own-number-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'WEBHOOK_RELAY_URL', 'WHAPI_URL', 'WHAPI_TOKEN', 'SENSIBOT_API_KEY']) process.env[k] = '';
const BOT = '919000094999';
process.env.CUSTOMER_BOT_NUMBER = BOT;
process.env.FALLBACK_AGENT_PHONE = '919000094500';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const config = require('../src/config');
const portal = require('../src/integrations/dealerPortal');
const staff = require('../src/core/staffDirectory');
const agentMap = require('../src/core/agentMap');
const customerAgent = require('../src/core/customerAgent');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}

const REAL = '919000094770';
const OTHER = '919000094771';
const NAMES = { [REAL]: 'Meena Rao', [OTHER]: 'Tarun' };
config.salesTeamNumbers = [OTHER, REAL];
staff.whoIs = async (p) => ({ phone: p, name: NAMES[String(p)] || null });
staff.whoIsSync = (p) => ({ phone: p, name: NAMES[String(p)] || null });
const GROUPS = {
  1: 'Agent Meena- 9000094999',
  2: 'Agent Nobody- 9000094999',
  3: 'Agent Tarun- 9000094771',
};
portal.agentMappingOf = async (id) => ({ GroupName: GROUPS[id] || '' });
portal.account = async () => null;

async function main() {
  console.log('[1] Who gets it');
  {
    const a = await customerAgent.agentFor(1, 'Test Motors');
    check("the portal gives the bot's number: the same person on our team", a && a.phone === REAL, a);
    const b = await customerAgent.agentFor(2, 'Test Motors');
    check('not on our team: no agent, so the caller uses the fallback person', !b, b);
    const c = await customerAgent.agentFor(3, 'Test Motors');
    check('a right number is left as it is', c && c.phone === OTHER && c.name === 'Tarun', c);
  }

  console.log('\n[2] The agent map');
  {
    const a = agentMap.parseGroup('Agent Meena- 9000094999');
    check('own number on the map: the real one', a.agent === 'Meena' && a.agentPhone === REAL, a);
    const b = agentMap.parseGroup('Agent Nobody- 9000094999');
    check('nobody by that name: the name stays, no number', b.agent === 'Nobody' && b.agentPhone === null, b);
    const c = agentMap.parseGroup('Agent Tarun- 9000094771');
    check('a right number is left as it is', c.agentPhone === OTHER, c);
    const map = { at: Date.now(), byPartner: { 7: { agent: 'Nobody', agentPhone: BOT } }, byAccount: { 1: { id: 1, agent: 'Meena', agentPhone: BOT }, 2: { id: 2, agent: 'Nobody', agentPhone: BOT }, 3: { id: 3, agent: 'Tarun', agentPhone: OTHER } } };
    agentMap._reset();
    const real = fs.readFileSync;
    fs.readFileSync = (p, ...rest) => (/agent/i.test(path.basename(String(p))) ? JSON.stringify(map) : real(p, ...rest));
    const one = agentMap.forAccount(1);
    fs.readFileSync = real;
    check('a map saved before the rule is put right', one && one.agentPhone === REAL, one);
    check('...nobody by that name', agentMap.forAccount(2).agentPhone === null && agentMap.forPartner(7).agentPhone === null);
    check('...the others untouched', agentMap.forAccount(3).agentPhone === OTHER);
    check('the bot is not counted as an agent', agentMap.isAgentNumber(BOT) === false && agentMap.isAgentNumber(OTHER) === true);
  }

  console.log('\n[3] A customer asks for a call');
  {
    const sent = [];
    const bot = { key: 'customer', transport: { sendToChat: async (c, x) => (sent.push({ c, x }), 'id1'), sendText: async (c, x) => (sent.push({ c, x }), 'id1'), sendTemplate: async (to, ...r) => (sent.push({ c: to, tpl: r[0] }), 'id2'), sendButtons: async (c, x) => (sent.push({ c, x }), 'id3') } };
    const { askMyAgent } = require('../src/agent/tools/askAgent');
    const call = (buyerId) => askMyAgent.invoke({ about: 'callback', theirWords: 'Pls call' }, { configurable: { chatId: '919000094001@cloud', phone: '919000094001', bot, customer: { buyerId, name: 'Test Motors' } } });
    const toWho = () => sent.map((s) => String(s.c).split('@')[0]);
    const r1 = JSON.parse(await call(1));
    check('it reaches the real agent', r1.sent === true && toWho().includes(REAL), { r1, to: toWho() });
    check('never the bot', !toWho().includes(BOT), toWho());
    sent.length = 0;
    const r2 = JSON.parse(await call(2));
    check('nobody by that name: the fallback person', r2.sent === true && toWho().includes('919000094500') && !toWho().includes(BOT), { r2, to: toWho() });
  }

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
