'use strict';
// ONE MESSAGE, ONE CARD (founder, 11 Dec): "maruti pe 10% discount set kardo" for the chosen customer — defaults taken,
// the confirmation card shown, the agent's own haan (in a later message) sends it; part-wise only for an exact part.
// Offline: the portal, the part lookup and the approver are stubbed.
//   node scripts/test-discount-quick.js
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-dsc-quick-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const CustomerBot = require('../src/bots/customerBot');
const Bot = CustomerBot.CustomerBot || CustomerBot;
const discountSetup = require('../src/core/discountSetup');
const portal = require('../src/integrations/dealerPortal');
const availability = require('../src/core/availability');

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };
const t = (en, hi) => hi || en;
const withSaid = (m, extra) => ({ ...m, _said: m._said + ' ' + extra });

(async () => {
  const bot = Object.create(Bot.prototype);
  bot.key = 'customer';
  const asked = [];
  bot.askDiscount = async function (m, text) {
    const st = discountSetup.get(m.chatId);
    if (st) { st.lastAsked = text; if (['confirm', 'confirmChange', 'bulkConfirm'].includes(st.step)) st.askedOn = String(m.id || ''); discountSetup.save(m.chatId, st); }
    asked.push(text);
    return true;
  };
  const toApprover = [];
  bot.discountToApprover = async (req) => (toApprover.push(req), { ok: true, approvers: 'Arun Sir' });
  bot.discountSentText = () => 'Approval ke liye bhej diya.';
  const changes = [];
  bot.sendDiscountChange = async (m, st) => { changes.push({ rule: st.rule && st.rule.id, value: st.draft.value }); discountSetup.cancel(m.chatId); return true; };
  bot.mrpOf = async (pn) => (pn === '16510M68K10' ? 132 : null);
  portal._setMockBrands(['MARUTI', 'MARUTI ACCESSORIES', 'MILEX', 'HYUNDAI']);
  portal.dealerIdForAccount = async () => ({ dealerId: 498, odooPartnerId: 77 });
  let rules = [];
  portal.listDiscountRules = async () => rules;
  availability.resolve = async ([x]) => (/^16510-?M68K10$/i.test(String(x.item)) ? [{ partNo: '16510M68K10', name: 'Oil Filter | Maruti', source: 'portal' }] : [{ item: x.item, source: 'unidentified' }]);

  const chatId = '919217030415@cloud';
  const row = { id: 50, name: 'Shri Gayatri motors' };
  const m1 = { chatId, from: '919217030415', id: 'w1', body: 'milex pe 33% set kardo', _viaTool: true, _said: 'milex pe 33% set kardo' };

  // 1. Brand + %, no duration said -> how long is asked first (founder: "duration questions is mandatory").
  let r = await bot.quickDiscount(m1, row, { kind: 'brand', target: 'milex', percent: 33 }, async () => true, t);
  let st = discountSetup.get(chatId);
  check('brand + %, no duration: how long is asked, no card yet', r.quick && r.askedDuration && st.step === 'duration' && /Kitne time ke liye/.test(asked[asked.length - 1] || '') && /MILEX — 33%/.test(asked[asked.length - 1] || ''), { r, step: st && st.step, a: asked[asked.length - 1] });
  await bot.answerDiscount({ ...m1, id: 'w0', body: '3 mahine', _said: '3 mahine' }, '3 mahine', async () => true, t);
  st = discountSetup.get(chatId);
  const card = asked[asked.length - 1] || '';
  check('"3 mahine" -> the card', st && st.step === 'confirm', { step: st && st.step });
  check('...brand made exact (MILEX), the % and defaults on it', st.draft.target === 'MILEX' && st.draft.value === 33 && st.draft.minQty === 1 && st.draft.maxQty === null && st.draft.days === 90, st.draft);
  check('...the card names it and asks to send', /Brand: MILEX/.test(card) && /Discount: 33%/.test(card) && /Min qty: 1/.test(card) && /3 months/.test(card) && /approval ke liye bhejun\?/.test(card), card);
  check('...nothing sent yet', toApprover.length === 0);

  // 2. The assistant's own haan in the same message is not taken.
  await bot.answerDiscount({ ...m1, id: 'w0', body: 'haan' }, 'haan', async () => true, t);
  check('a haan in the same turn sends nothing', toApprover.length === 0 && discountSetup.get(chatId).step === 'confirm');

  // 3. The agent's haan in the next message sends it.
  const m2 = { chatId, from: '919217030415', id: 'w2', body: 'haan', _viaTool: true, _said: 'haan' };
  bot.readDiscountYesNo = async () => ({ answer: 'yes' });
  await bot.answerDiscount(m2, 'haan', async () => true, t);
  check('the agent\'s haan sends it for approval', toApprover.length === 1 && toApprover[0].rule.target === 'MILEX' && toApprover[0].rule.value === 33 && toApprover[0].dealerId === 498, toApprover[0]);
  discountSetup.cancel(chatId);

  // 4. Two brands match -> not taken, the options given.
  r = await bot.quickDiscount(m1, row, { kind: 'brand', target: 'mar', percent: 10 }, async () => true, t);
  check('"mar" matching two brands: not taken, options listed', !r.quick && r.brandOptions && r.brandOptions.length === 2 && !discountSetup.get(chatId), r);
  r = await bot.quickDiscount(withSaid(m1, 'hamesha'), row, { kind: 'brand', target: 'maruti', percent: 10, duration: 'hamesha' }, async () => true, t);
  check('"maruti" exactly is MARUTI, not MARUTI ACCESSORIES', r.quick && discountSetup.get(chatId).draft.target === 'MARUTI', discountSetup.get(chatId) && discountSetup.get(chatId).draft);
  check('...duration in the message ("hamesha"): the card at once', discountSetup.get(chatId).step === 'confirm' && /no end date/.test(asked[asked.length - 1] || ''), asked[asked.length - 1]);
  discountSetup.cancel(chatId);

  // 5. Part: exact number -> card with its MRP; not exact -> not taken.
  r = await bot.quickDiscount(m1, row, { kind: 'part', target: '16510-M68K10', percent: 5 }, async () => true, t);
  r = await bot.quickDiscount(withSaid(m1, '30 din'), row, { kind: 'part', target: '16510M68K10', percent: 5, duration: '30 din' }, async () => true, t);
  st = discountSetup.get(chatId);
  check('exact part: the card with its MRP price', r.quick && st.draft.target === '16510M68K10' && /MRP ₹132 → ₹125\.4/.test(asked[asked.length - 1] || '') && /30 days/.test(asked[asked.length - 1] || ''), asked[asked.length - 1]);
  discountSetup.cancel(chatId);
  r = await bot.quickDiscount(m1, row, { kind: 'part', target: 'oil filter', percent: 5 }, async () => true, t);
  check('a part name, not an exact number: not taken', !r.quick && /not found exactly/.test(r.why) && !discountSetup.get(chatId), r);

  // 6. A rule already there -> shown as a change; the haan sends the change.
  rules = [{ rule_id: 6085, rule_type: 'BRAND', brand: 'MARUTI', dealer_id: 498, discount_mode: 'PERCENT', discount_value: 12, approval_status: 'APPROVED' }];
  r = await bot.quickDiscount(m1, row, { kind: 'brand', target: 'maruti', percent: 14 }, async () => true, t);
  st = discountSetup.get(chatId);
  check('MARUTI already at 12%: shown as a change to 14%', r.quick && r.change && st.step === 'confirmChange' && /pehle se 12%/.test(asked[asked.length - 1]) && /\*14%\*/.test(asked[asked.length - 1]), asked[asked.length - 1]);
  await bot.answerDiscount({ ...m2, id: 'w3' }, 'haan', async () => true, t);
  check('...the haan sends the change on rule 6085', changes.length === 1 && changes[0].rule === 6085 && changes[0].value === 14, changes);
  rules = [];

  // 7. Bad input.
  r = await bot.quickDiscount(m1, row, { kind: 'brand', target: 'MILEX', percent: 120 }, async () => true, t);
  check('a % over 100 is refused', !r.quick);
  r = await bot.quickDiscount(m1, null, { kind: 'brand', target: 'MILEX', percent: 10 }, async () => true, t);
  check('no customer chosen is refused', !r.quick);

  // 8. SEVERAL IN ONE MESSAGE: one card, how long asked once, one haan -> one batch.
  discountSetup.cancel(chatId);
  rules = [{ rule_id: 6085, rule_type: 'BRAND', brand: 'MARUTI', dealer_id: 498, discount_mode: 'PERCENT', discount_value: 12, approval_status: 'APPROVED' }];
  const approvals = [];
  bot.discountApproverNumbers = () => ['919999999999'];
  bot.approverNames = () => ({ '919999999999': 'Arun Sir' });
  bot.sendForApproval = async (p, text, id) => (approvals.push({ p, text, id }), 'wamid-1');
  bot.transport = { sendText: async () => 'x', sendToChat: async () => 'x' };
  const many = [
    { kind: 'brand', target: 'milex', percent: 33 },
    { kind: 'brand', target: 'maruti', percent: 14 },
    { kind: 'part', target: '16510M68K10', percent: 5 },
    { kind: 'brand', target: 'mar', percent: 9 },
    { kind: 'part', target: 'oil filter', percent: 5 },
  ];
  const mb = { chatId, from: '919217030415', id: 'b1', body: 'milex 33, maruti 14, 16510M68K10 5, mar 9, oil filter 5', _viaTool: true, _said: 'milex 33, maruti 14, 16510M68K10 5, mar 9, oil filter 5' };
  r = await bot.quickDiscount(mb, row, { rules: many }, async () => true, t);
  st = discountSetup.get(chatId);
  let last = asked[asked.length - 1] || '';
  check('several in one message: how long asked for the FIRST brand only', r.quick && r.askedDuration && st.step === 'bulkDuration' && /\(1\/2\) \*MILEX\* — 33%: kitne time ke liye/.test(last) && !/\(2\/2\)/.test(last), { r, step: st && st.step, last });
  check('...3 ready (MILEX, MARUTI as a change, the exact part), 2 left out', st.bulk.ok.length === 3 && st.bulk.bad.length === 2 && st.bulk.ok.some((x) => x.d.target === 'MARUTI' && x.change && x.change.oldValue === 12), { ok: st.bulk.ok.map((x) => x.d.target), bad: st.bulk.bad });
  const replies = [];
  const rep = async (x) => (replies.push(x), true);
  await bot.answerDiscount({ ...mb, id: 'b2', body: '6 mahine', _said: '6 mahine' }, '6 mahine', rep, t);
  st = discountSetup.get(chatId);
  last = asked[asked.length - 1] || '';
  check('"6 mahine" -> then asked for the next one (the part)', st.step === 'bulkDuration' && /\(2\/2\) \*16510M68K10\* — 5%: kitne time ke liye/.test(last), last);
  await bot.answerDiscount({ ...mb, id: 'b2', body: 'kuch bhi', _said: 'kuch bhi' }, 'kuch bhi', rep, t);
  check('an unreadable answer asks the same one again', discountSetup.get(chatId).step === 'bulkDuration' && /\(2\/2\)/.test(asked[asked.length - 1] || ''), asked[asked.length - 1]);
  await bot.answerDiscount({ ...mb, id: 'b2', body: '1 saal', _said: '1 saal' }, '1 saal', rep, t);
  st = discountSetup.get(chatId);
  last = asked[asked.length - 1] || '';
  check('"1 saal" for the last -> one card with every rule and what was left out', st.step === 'bulkConfirm' && /3 discount rule/.test(last) && /MILEX — 33% · 180 days/.test(last) && /5% · 365 days/.test(last) && /12% → 14%/.test(last) && /Ye nahi liye/.test(last) && /oil filter/.test(last) && /mar:/.test(last) && /3 approval ke liye bhej dun\?/.test(last), last);
  check('...each its own: MILEX 180, the part 365, the change keeps its dates (never asked)', st.bulk.ok.find((x) => x.d.target === 'MILEX').d.days === 180 && st.bulk.ok.find((x) => x.d.target === '16510M68K10').d.days === 365 && !st.bulk.ok.find((x) => x.d.target === 'MARUTI').d.days, st.bulk.ok.map((x) => [x.d.target, x.d.days]));
  await bot.answerDiscount({ ...mb, id: 'b2', body: 'haan', _said: '6 mahine' }, 'haan', rep, t);
  check('a haan in the same turn as the card sends nothing', approvals.length === 0 && discountSetup.get(chatId).step === 'bulkConfirm');
  await bot.answerDiscount({ ...mb, id: 'b3', body: 'haan', _said: 'haan' }, 'haan', rep, t);
  check('the agent\'s haan sends ONE batch of 3 to the approver', approvals.length === 1 && /^DSB-/.test(approvals[0].id) && /3 rule\(s\)/.test(approvals[0].text) && !discountSetup.get(chatId), approvals.map((x) => x.text));
  check('...the agent is told it went', /3 discount rule Arun Sir ko approval/.test(replies[replies.length - 1] || ''), replies[replies.length - 1]);

  // 9. Duration in the message -> the card at once; nothing valid -> not taken.
  r = await bot.quickDiscount(withSaid(mb, '1 saal'), row, { rules: many.slice(0, 2), duration: '1 saal' }, async () => true, t);
  check('several + duration in the message: the card at once', r.quick && !r.askedDuration && discountSetup.get(chatId).step === 'bulkConfirm' && /1 year/.test(asked[asked.length - 1] || ''), asked[asked.length - 1]);
  discountSetup.cancel(chatId);
  r = await bot.quickDiscount(mb, row, { rules: [many[3], many[4]] }, async () => true, t);
  check('none valid: not taken, why given', !r.quick && /none of them/.test(r.why) && !discountSetup.get(chatId), r);
  rules = [];

  // 10. A ₹ PRICE for a part (founder, 11 Dec: "add ₹ price too").
  discountSetup.cancel(chatId);
  r = await bot.quickDiscount(withSaid(m1, 'hamesha'), row, { kind: 'part', target: '16510M68K10', salePrice: 120, duration: 'hamesha' }, async () => true, t);
  st = discountSetup.get(chatId);
  check('part at ₹120 (MRP ₹132): the card, as a % off MRP', r.quick && st.step === 'confirm' && st.draft.minPrice === 120 && Math.abs(st.draft.value - 9.09) < 0.01 && /MRP ₹132 → ₹120/.test(asked[asked.length - 1] || ''), { d: st && st.draft, a: asked[asked.length - 1] });
  discountSetup.cancel(chatId);
  r = await bot.quickDiscount(m1, row, { kind: 'part', target: '16510M68K10', salePrice: 150 }, async () => true, t);
  check('a price above the MRP is refused', !r.quick && /below the MRP/.test(r.why) && !discountSetup.get(chatId), r);
  r = await bot.quickDiscount(m1, row, { kind: 'brand', target: 'MILEX', salePrice: 120 }, async () => true, t);
  check('a brand with a ₹ price is refused (% only)', !r.quick && /% only/.test(r.why), r);
  r = await bot.quickDiscount(withSaid(mb, '3 mahine'), row, {
    rules: [
      { kind: 'brand', target: 'milex', percent: 33 },
      { kind: 'part', target: '16510M68K10', salePrice: 120 },
      { kind: 'brand', target: 'hyundai', salePrice: 500 },
    ],
    duration: '3 mahine',
  }, async () => true, t);
  st = discountSetup.get(chatId);
  last = asked[asked.length - 1] || '';
  check('mixed: brand % and part ₹ on one card', r.quick && st.step === 'bulkConfirm' && /MILEX — 33%/.test(last) && /₹120 \(9\.09% off MRP ₹132\)/.test(last) && /2 approval ke liye/.test(last), last);
  check('...the brand given ₹ is listed as not taken', /hyundai: a brand takes a % only/.test(last), last);
  discountSetup.cancel(chatId);

  console.log(`${pass} passed, ${fail} failed`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
