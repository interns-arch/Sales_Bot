'use strict';
// A staff voice note asking for a discount goes to the staff assistant, as if typed (live, 11 Dec, Ronak: his spoken
// "Maruti pe 10% discount karna hai 90 din ke liye" went to the old step-by-step setup). Other voice notes stay with
// the desk. Offline: the transcript is given (m._transcript) and the assistant is a stand-in — no Gemini.
//   node scripts/test-voice-discount-route.js
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'WA_CLOUD_TOKEN']) process.env[k] = '';
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-voice-dsc-'));
config.sharedDir = path.join(config.dataDir, 'shared');
fs.writeFileSync(path.join(config.dataDir, 'sales-agents.json'), JSON.stringify({ agents: { '9289015770': { name: 'Ronak' } } }));
require('../src/core/salesAgents')._reset();
const store = require('../src/store');
const CustomerBot = require('../src/bots/customerBot');
const staffAgent = require('../src/agent/staff');
const discountSetup = require('../src/core/discountSetup');
const route = require('../src/pipeline/route');
const salesOrder = require('../src/core/salesOrder');
const portal = require('../src/integrations/dealerPortal');
// Which chats the bot listens to comes from .env; here every one (the test is about what happens after).
route.forBot = () => true;

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };

(async () => {
  const bot = new CustomerBot();
  const AGENT = '919289015770';
  const toAgent = [];
  const deskStarts = [];
  bot.askStaffAgent = async (m) => (toAgent.push({ body: m.body, hasMedia: m.hasMedia, mediaType: m.mediaType }), true);
  bot.startDiscountChange = async (m, text) => (deskStarts.push(text), true);
  bot.transport = { sendToChat: async () => 'x', sendText: async () => 'x', markRead: async () => {}, typing: async () => {} };
  const realTakes = staffAgent.takes;
  // The real takes() needs the assistant switched on; stand in: staff, typed text only (as the real one).
  staffAgent.takes = (b, m) => !m.hasMedia && ['text', 'chat'].includes(String(m.mediaType)) && store.normPhone(m.from) === AGENT;
  const voice = (id, transcript) => ({ from: AGENT, chatId: AGENT + '@cloud', isGroup: false, id, body: '', hasMedia: true, mediaType: 'audio', mediaMime: 'audio/ogg', mediaBase64: 'AAAA', _transcript: transcript, buttonId: null, contextId: null, profileName: 'Ronak', sentAt: Date.now() });

  await bot.handleMessage(voice('v1', 'Maruti pe 10% discount karna hai 90 din ke liye.')).catch((e) => console.log('threw', e.message));
  check('spoken discount request -> the staff assistant, as text', toAgent.length === 1 && /Maruti pe 10%/.test(toAgent[0].body) && toAgent[0].hasMedia === false && toAgent[0].mediaType === 'text', toAgent);
  check('...not the old step-by-step setup', deskStarts.length === 0, deskStarts);

  toAgent.length = 0;
  discountSetup.save(AGENT + '@cloud', { step: 'confirm', draft: { kind: 'brand', target: 'MARUTI', value: 10 }, customer: 'X' });
  await bot.handleMessage(voice('v2', 'Maruti pe 12% discount karna hai')).catch((e) => console.log('threw', e.message));
  check('with a setup already open, a spoken one is heard and goes to the assistant (it can change the card) — never read as empty', toAgent.length === 1 && /12%/.test(toAgent[0].body), toAgent);
  discountSetup.cancel(AGENT + '@cloud');

  toAgent.length = 0;
  await bot.handleMessage(voice('v3', 'Swift ka bumper chahiye do piece')).catch((e) => console.log('threw', e.message));
  check('other voice notes stay with the desk (not the assistant)', toAgent.length === 0, toAgent);

  staffAgent.takes = realTakes;

  // THE CUSTOMER ALREADY CHOSEN is not asked about again (founder, 11 Dec).
  const realStart = CustomerBot.prototype.startDiscountChange;
  const said = [];
  const reply = async (x) => (said.push(x), true);
  const realActive = salesOrder.activeCustomer;
  salesOrder.activeCustomer = () => ({ buyerId: 8366, name: 'Customer Testing', raw: { id: 8366, name: 'Customer Testing' } });
  portal.dealerIdForAccount = async () => ({ dealerId: 8895, odooPartnerId: 1 });
  portal.listDiscountRules = async () => [];
  bot.askDiscount = CustomerBot.prototype.askDiscount;
  const asked = [];
  bot.transport = { sendToChat: async (c, x) => (asked.push(x), 'x'), sendText: async () => 'x' };
  const tt = (en, hi) => hi || en;
  await realStart.call(bot, { from: AGENT, chatId: AGENT + '@cloud', id: 'd1', body: 'discount set karna hai' }, 'discount set karna hai', reply, tt);
  const all = [...said, ...asked].join('\n');
  const st = discountSetup.get(AGENT + '@cloud');
  check('customer already chosen: no "…ka discount setup karein?"', !/discount setup karein/.test(all), all);
  check('...straight to the rule (brand or part wise)', st && st.step === 'type' && st.customer === 'Customer Testing' && st.dealerId === 8895 && /Brand wise ya Part wise/.test(all), { st, all });
  discountSetup.cancel(AGENT + '@cloud');
  salesOrder.activeCustomer = () => null;
  salesOrder.lastLookedUp = () => ({ id: 8366, name: 'Customer Testing' });
  said.length = 0; asked.length = 0;
  await realStart.call(bot, { from: AGENT, chatId: AGENT + '@cloud', id: 'd2', body: 'discount set karna hai' }, 'discount set karna hai', reply, tt);
  check('only looked up, not chosen: still asked', /discount setup karein/.test([...said, ...asked].join('\n')), [...said, ...asked]);
  discountSetup.cancel(AGENT + '@cloud');
  salesOrder.activeCustomer = realActive;
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
