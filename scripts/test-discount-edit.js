'use strict';
// CHANGING THE DISCOUNT CARD (founder, 11 Dec: "bot should be agentic and understand the msg do what agent saying with
// guardrails"; live, Shubham Maurya at FORD 7%: "Brand ford nahi rahega, usko Maruti kar do", then "Nahi mat bhejo",
// each by voice, each answered "Haan ya Nahi?"). Offline: portal, part lookup, approver stubbed; no Gemini.
//   node scripts/test-discount-edit.js
const path = require('path');
const os = require('os');
const fs = require('fs');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'WA_CLOUD_TOKEN']) process.env[k] = '';
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-dsc-edit-'));
config.sharedDir = path.join(config.dataDir, 'shared');
fs.writeFileSync(path.join(config.dataDir, 'sales-agents.json'), JSON.stringify({ agents: { '7355374975': { name: 'Shubham Maurya' } } }));
require('../src/core/salesAgents')._reset();
const store = require('../src/store');
const CustomerBot = require('../src/bots/customerBot');
const Bot = CustomerBot.CustomerBot || CustomerBot;
const discountSetup = require('../src/core/discountSetup');
const portal = require('../src/integrations/dealerPortal');
const availability = require('../src/core/availability');
const route = require('../src/pipeline/route');
const staffAgent = require('../src/agent/staff');
const salesOrder = require('../src/core/salesOrder');

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };
const t = (en, hi) => hi || en;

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
  const last = () => asked[asked.length - 1] || '';
  const approvals = [];
  bot.discountToApprover = async (req) => (approvals.push(req), { ok: true, approvers: 'Arun Sir' });
  bot.discountSentText = () => 'Approval ke liye bhej diya.';
  const changes = [];
  bot.sendDiscountChange = async (m, st) => (changes.push({ rule: st.rule.id, value: st.draft.value }), discountSetup.cancel(m.chatId), true);
  bot.mrpOf = async (pn) => (pn === '16510M68K10' ? 132 : null);
  portal._setMockBrands(['MARUTI', 'MARUTI ACCESSORIES', 'MILEX', 'HYUNDAI', 'FORD', 'TATA', 'HI-Q']);
  portal.dealerIdForAccount = async () => ({ dealerId: 8895, odooPartnerId: 1 });
  let rules = [];
  portal.listDiscountRules = async () => rules;
  availability.resolve = async ([x]) => (String(x.item).toUpperCase().replace(/[^A-Z0-9]/g, '') === '16510M68K10' ? [{ partNo: '16510M68K10', name: 'Oil Filter', source: 'portal' }] : [{ item: x.item, source: 'unidentified' }]);
  const chatId = '917355374975@cloud';
  const row = { id: 8366, name: 'Customer Testing' };
  let n = 0;
  const msg = (said) => ({ chatId, from: '917355374975', id: 'w' + ++n, body: said, _viaTool: true, _said: said });
  const rep = [];
  const reply = async (x) => (rep.push(x), true);
  const st = () => discountSetup.get(chatId);

  console.log('\nShubham\'s chat, replayed');
  await bot.quickDiscount(msg('Customer testing ke liye Ford brand pe 7% discount set kar do 15 din'), row, { kind: 'brand', target: 'Ford', percent: 7, duration: '15 din' }, reply, t);
  check('FORD 7%, 15 days: the card', st().step === 'confirm' && /Brand: FORD/.test(last()) && /15 days/.test(last()), last());
  let r = await bot.editDiscount(msg('Brand ford nahi rahega, usko Maruti kar do.'), { target: 'Maruti' }, t);
  check('"ford nahi, Maruti kar do": the card is MARUTI 7%, 15 days kept (not asked again)', r.ok && st().step === 'confirm' && st().draft.target === 'MARUTI' && st().draft.value === 7 && /Brand: MARUTI/.test(last()) && /15 days/.test(last()), { r, last: last() });
  const editId = 'w' + n;
  await bot.answerDiscount({ ...msg('Brand ford nahi rahega, usko Maruti kar do.'), id: editId }, 'haan', reply, t); // the same message as the edit
  check('...the assistant\'s haan in that same message sends nothing', approvals.length === 0);
  r = await bot.editDiscount(msg('8% kar do'), { percent: 8 }, t);
  check('"8% kar do": MARUTI 8%', r.ok && st().draft.value === 8 && /Discount: 8%/.test(last()) && /15 days/.test(last()), last());
  r = await bot.editDiscount(msg('30 din kar do'), { duration: '30 din' }, t);
  check('"30 din kar do": 30 days', r.ok && st().draft.days === 30 && /30 days/.test(last()), last());
  r = await bot.editDiscount(msg('ok'), { duration: '1 saal' }, t);
  check('a "1 saal" he never said is not taken — how long asked', r.ok && r.askedDuration && st().step === 'duration', { r, step: st().step });
  await bot.answerDiscount(msg('2 mahine'), '2 mahine', reply, t);
  check('...his "2 mahine" -> the card, 60 days', st().step === 'confirm' && /2 months/.test(last()), last());
  r = await bot.editDiscount(msg('min qty 5 kar do'), { minQty: 5 }, t);
  check('"min qty 5": on the card, rest kept', r.ok && st().draft.minQty === 5 && st().draft.value === 8 && /Min qty: 5/.test(last()) && /2 months/.test(last()), last());

  console.log('\nChanges that must not go through (the card stays)');
  const keep = JSON.stringify(st().draft);
  r = await bot.editDiscount(msg('150% kar do'), { percent: 150 }, t);
  check('150%: refused, card unchanged', !r.ok && JSON.stringify(st().draft) === keep && st().step === 'confirm', r);
  r = await bot.editDiscount(msg('oil filter pe kar do'), { kind: 'part', target: 'oil filter' }, t);
  check('a part name, not an exact number: refused, card unchanged', !r.ok && /not found exactly/.test(r.why) && JSON.stringify(st().draft) === keep, r);
  r = await bot.editDiscount(msg('mar kar do'), { target: 'mar' }, t);
  check('"mar" (two brands): refused with the options', !r.ok && r.brandOptions && r.brandOptions.length === 2 && JSON.stringify(st().draft) === keep, r);
  r = await bot.editDiscount(msg('16510M68K10 pe 200 rs'), { kind: 'part', target: '16510M68K10', salePrice: 200 }, t);
  check('₹200 above the MRP ₹132: refused', !r.ok && /below the MRP/.test(r.why) && JSON.stringify(st().draft) === keep, r);
  r = await bot.editDiscount(msg('milex ka 120 rs'), { target: 'MILEX', salePrice: 120 }, t);
  check('a brand given ₹: refused', !r.ok && /% only/.test(r.why), r);
  r = await bot.editDiscount(msg('min qty 0'), { minQty: 0 }, t);
  check('min qty 0: refused', !r.ok, r);

  console.log('\nTo a part, and onto a rule already there');
  r = await bot.editDiscount(msg('maruti nahi, part 16510M68K10 pe 120 rs'), { kind: 'part', target: '16510M68K10', salePrice: 120 }, t);
  check('to the part at ₹120: card with MRP ₹132 → ₹120, 9.09%', r.ok && st().draft.kind === 'part' && st().draft.minPrice === 120 && /MRP ₹132 → ₹120/.test(last()), last());
  rules = [{ rule_id: 6100, rule_type: 'BRAND', brand: 'TATA', dealer_id: 8895, discount_mode: 'PERCENT', discount_value: 2, approval_status: 'APPROVED' }];
  r = await bot.editDiscount(msg('tata pe 4% kar do'), { kind: 'brand', target: 'tata', percent: 4 }, t);
  check('to TATA, which has 2%: shown as a change 2% → 4%', r.ok && r.change && st().step === 'confirmChange' && /pehle se 2%/.test(last()) && /\*4%\*/.test(last()), last());
  await bot.answerDiscount(msg('haan'), 'haan', reply, t);
  check('...his haan sends the change on rule 6100', changes.length === 1 && changes[0].rule === 6100 && changes[0].value === 4, changes);
  rules = [];

  console.log('\nNo, and the sending');
  await bot.quickDiscount(msg('ford 7% 15 din'), row, { kind: 'brand', target: 'ford', percent: 7, duration: '15 din' }, reply, t);
  bot.readDiscountYesNo = async (m, said) => ({ answer: /^nahi|mat bhejo/i.test(said) ? 'no' : /^haan/i.test(said) ? 'yes' : 'unclear' });
  await bot.answerDiscount(msg('Nahi mat bhejo'), 'Nahi mat bhejo', reply, t);
  check('"Nahi mat bhejo" at a quick card: closed, nothing sent — not the old questions', !st() && approvals.length === 0 && /nahi bheja/.test(rep[rep.length - 1] || '') && !/Brand wise ya Part wise/.test(rep[rep.length - 1] || ''), rep[rep.length - 1]);
  await bot.quickDiscount(msg('maruti 7% 15 din'), row, { kind: 'brand', target: 'maruti', percent: 7, duration: '15 din' }, reply, t);
  await bot.editDiscount(msg('8% kar do'), { percent: 8 }, t);
  await bot.answerDiscount(msg('haan'), 'haan', reply, t);
  check('edited card, his haan next message: sent as MARUTI 8%, 15 days', approvals.length === 1 && approvals[0].rule.target === 'MARUTI' && approvals[0].rule.value === 8 && approvals[0].rule.days === 15, approvals[0] && approvals[0].rule);

  console.log('\nA card of several');
  bot.discountApproverNumbers = () => ['919999999999'];
  bot.approverNames = () => ({ '919999999999': 'Arun Sir' });
  const sent = [];
  bot.sendForApproval = async (p, text, id) => (sent.push({ id, text }), 'wamid');
  bot.transport = { sendText: async () => 'x', sendToChat: async () => 'x' };
  await bot.quickDiscount(msg('maruti 10, milex 33, 16510M68K10 5 sab 3 mahine'), row, { rules: [{ kind: 'brand', target: 'maruti', percent: 10 }, { kind: 'brand', target: 'milex', percent: 33 }, { kind: 'part', target: '16510M68K10', percent: 5 }], duration: '3 mahine' }, reply, t);
  check('three on one card', st().step === 'bulkConfirm' && st().bulk.ok.length === 3);
  r = await bot.editDiscount(msg('2 number 30% kar do'), { which: 2, percent: 30 }, t);
  check('"2 number 30% kar do": MILEX 30%, its 3 months kept', r.ok && st().bulk.ok[1].d.target === 'MILEX' && st().bulk.ok[1].d.value === 30 && st().bulk.ok[1].d.days === 90 && /MILEX — 30%/.test(last()), last());
  r = await bot.editDiscount(msg('maruti hata do'), { which: 'MARUTI', remove: true }, t);
  check('"maruti hata do": removed, 2 left', r.ok && st().bulk.ok.length === 2 && !/MARUTI —/.test(last()) && /2 approval ke liye/.test(last()), last());
  r = await bot.editDiscount(msg('hyundai 5% bhi add karo'), { target: 'hyundai', percent: 5 }, t);
  check('"hyundai 5% bhi add karo": added, and its duration asked (not guessed)', r.ok && r.askedDuration && st().step === 'bulkDuration' && /\*HYUNDAI\* — 5%/.test(last()), last());
  await bot.answerDiscount(msg('6 mahine'), '6 mahine', reply, t);
  check('...his "6 mahine" -> the card of 3', st().step === 'bulkConfirm' && /3 approval ke liye/.test(last()) && /HYUNDAI — 5% · 180 days/.test(last()), last());
  r = await bot.editDiscount(msg('milex dobara add karo 20%'), { target: 'milex', percent: 20, which: null }, t);
  check('MILEX again by name: changed in place, never on the card twice', r.ok && st().bulk.ok.filter((x) => x.d.target === 'MILEX').length === 1 && st().bulk.ok.find((x) => x.d.target === 'MILEX').d.value === 20, st().bulk.ok.map((x) => [x.d.target, x.d.value]));
  r = await bot.editDiscount(msg('5 number hata do'), { which: 5, remove: true }, t);
  check('a number not on the card: refused, card unchanged', !r.ok && st().bulk.ok.length === 3, r);
  const cardBefore = JSON.stringify(st().bulk.ok.map((x) => [x.d.target, x.d.value, x.d.days]));
  r = await bot.editDiscount(msg('2 number oil filter kar do'), { which: 2, kind: 'part', target: 'oil filter' }, t);
  check('a part name in place of one: refused, card unchanged', !r.ok && JSON.stringify(st().bulk.ok.map((x) => [x.d.target, x.d.value, x.d.days])) === cardBefore, r);
  await bot.answerDiscount(msg('haan'), 'haan', reply, t);
  check('his haan: one batch of the 3 as edited', sent.length === 1 && /3 rule\(s\)/.test(sent[0].text) && /MILEX — 20%/.test(sent[0].text) && /HYUNDAI — 5% · 180 days/.test(sent[0].text), sent[0] && sent[0].text);
  await bot.quickDiscount(msg('maruti 10, milex 33 hamesha'), row, { rules: [{ kind: 'brand', target: 'maruti', percent: 10 }, { kind: 'brand', target: 'milex', percent: 33 }], duration: 'hamesha' }, reply, t);
  await bot.editDiscount(msg('1 hata do'), { which: 1, remove: true }, t);
  r = await bot.editDiscount(msg('ye bhi hata do'), { which: 1, remove: true }, t);
  check('removing the last: closed, nothing sent', r.ok && r.closed && !st() && sent.length === 1, r);

  console.log('\nNothing to edit');
  r = await bot.editDiscount(msg('8% kar do'), { percent: 8 }, t);
  check('no setup open: refused', !r.ok, r);

  console.log('\nRonak (11 Dec): more rules while the card is open are added, never replace it');
  discountSetup.cancel(chatId);
  const past = '2026-12-03T23:59:59', later = '2027-03-01T23:59:59';
  rules = [
    { rule_id: 5997, rule_type: 'BRAND', brand: 'MARUTI', dealer_id: 8895, discount_mode: 'PERCENT', discount_value: 10, approval_status: 'APPROVED', valid_to: past },
    { rule_id: 5996, rule_type: 'BRAND', brand: 'FORD', dealer_id: 8895, discount_mode: 'PERCENT', discount_value: 2, approval_status: 'APPROVED', valid_to: past },
    { rule_id: 6192, rule_type: 'BRAND', brand: 'TATA', dealer_id: 8895, discount_mode: 'PERCENT', discount_value: 2, approval_status: 'APPROVED', valid_to: later },
    { rule_id: 6124, rule_type: 'BRAND', brand: 'HYUNDAI', dealer_id: 8895, discount_mode: 'PERCENT', discount_value: 2, approval_status: 'REJECTED', valid_to: null },
  ];
  await bot.quickDiscount(msg('discount set karna hai maruti pe 10 percent 30 din ke liye'), row, { kind: 'brand', target: 'maruti', percent: 10, duration: '30 din' }, reply, t);
  check('MARUTI 10% (its old rule ended 3 Dec): a new rule, 30 days — not "10% → 10%"', st().step === 'confirm' && st().draft.target === 'MARUTI' && st().draft.days === 30 && !/→/.test(last()), last());
  await bot.quickDiscount(msg('Are Ford ke liye bhi 10 percent kar do aap 30 din ke liye.'), row, { kind: 'brand', target: 'Ford', percent: 10, duration: '30 din' }, reply, t);
  check('"Ford ke liye bhi": one card of MARUTI and FORD, both new, both 30 days', st().step === 'bulkConfirm' && st().bulk.ok.length === 2 && st().bulk.ok.every((x) => !x.change && x.d.days === 30) && /MARUTI — 10% · 30 days/.test(last()) && /FORD — 10% · 30 days/.test(last()), last());
  await bot.quickDiscount(msg('HighQ pe 30% kar do 90 din ke liye aur 16510M68K10 120 ka kar do'), row, { rules: [{ kind: 'brand', target: 'HI-Q', percent: 30 }, { kind: 'part', target: '16510M68K10', salePrice: 120 }], duration: '90 din' }, reply, t);
  const tg = () => st().bulk.ok.map((x) => x.d.target + ':' + x.d.days);
  check('"aur HighQ 30%, part ₹120, 90 din": added — 4 on the card, MARUTI and FORD kept at 30 days, the new at 90', st().step === 'bulkConfirm' && st().bulk.ok.length === 4 && ['MARUTI:30', 'FORD:30', 'HI-Q:90', '16510M68K10:90'].every((k) => tg().includes(k)), tg());
  await bot.quickDiscount(msg('milex 20% bhi'), row, { kind: 'brand', target: 'milex', percent: 20 }, reply, t);
  check('one more with no duration: 5 on the card, how long asked only for MILEX', st().step === 'bulkDuration' && st().bulk.ok.length === 5 && /\*MILEX\* — 20%/.test(last()) && bot.batchNeedsDuration(st()).length === 1, { step: st().step, last: last() });
  await bot.answerDiscount(msg('3 mahine'), '3 mahine', reply, t);
  check('...his "3 mahine": the card of 5, MILEX 90 days, the rest as they were', st().step === 'bulkConfirm' && tg().includes('MILEX:90') && tg().includes('MARUTI:30'), tg());
  await bot.quickDiscount(msg('maruti 12% kar do 60 din'), row, { kind: 'brand', target: 'maruti', percent: 12, duration: '60 din' }, reply, t);
  check('MARUTI said again at 12%, 60 din: its value and days change, still 5 on the card, not twice', st().bulk.ok.length === 5 && st().bulk.ok.filter((x) => x.d.target === 'MARUTI').length === 1 && tg().includes('MARUTI:60') && st().bulk.ok.find((x) => x.d.target === 'MARUTI').d.value === 12, tg());
  const before = sent.length;
  await bot.answerDiscount(msg('haan'), 'haan', reply, t);
  check('his haan: one batch of all 5', sent.length === before + 1 && /5 rule\(s\)/.test(sent[sent.length - 1].text), sent[sent.length - 1] && sent[sent.length - 1].text.slice(0, 300));
  await bot.quickDiscount(msg('tata 2% kar do'), row, { kind: 'brand', target: 'tata', percent: 2 }, reply, t);
  r = await bot.quickDiscount(msg('tata 2% kar do'), row, { kind: 'brand', target: 'tata', percent: 2 }, reply, t);
  check('TATA 2% when TATA is 2% now: "already 2% — nothing to change", nothing opened', r && r.quick === false && /already/.test(r.why) && !st(), r);
  await bot.quickDiscount(msg('hyundai 5% 30 din, tata 2%'), row, { rules: [{ kind: 'brand', target: 'hyundai', percent: 5 }, { kind: 'brand', target: 'tata', percent: 2 }], duration: '30 din' }, reply, t);
  check('HYUNDAI (its rule rejected) is new; TATA 2% left out as already 2%', st() && st().bulk.ok.length === 1 && st().bulk.ok[0].d.target === 'HYUNDAI' && !st().bulk.ok[0].change && st().bulk.bad.some((b) => /already 2%/.test(b.why)), st() && st().bulk);
  discountSetup.cancel(chatId);
  await bot.quickDiscount(msg('maruti 10% 30 din'), row, { kind: 'brand', target: 'maruti', percent: 10, duration: '30 din' }, reply, t);
  await bot.quickDiscount(msg('maruti 10% 30 din, other customer'), { id: 9999, name: 'Other Customer' }, { kind: 'brand', target: 'ford', percent: 5, duration: '30 din' }, reply, t);
  check('another customer: a new card, the first customer\'s not mixed in', st().customer === 'Other Customer' && st().step === 'confirm' && st().draft.target === 'FORD', { c: st().customer, step: st().step });
  discountSetup.cancel(chatId);

  console.log('\nRonak again (16:54): brand by an exact word, "did you mean", a price said again');
  rules = [];
  await bot.quickDiscount(msg('HI-Q pe 25% 100 din, 16510M68K10 1350 me 90 din'), row, { rules: [{ kind: 'brand', target: 'Sati Hi-Q', percent: 25 }, { kind: 'part', target: '16510M68K10', salePrice: 120 }] , duration: '90 din' }, reply, t);
  check('"Sati Hi-Q": one word is exactly the brand HI-Q — taken', st() && st().bulk.ok.some((x) => x.d.target === 'HI-Q'), st() && st().bulk);
  const partDays = () => (st().bulk.ok.find((x) => x.d.target === '16510M68K10') || { d: {} }).d.days;
  await bot.quickDiscount(msg('16510M68K10 110 rupaye karna hai'), row, { kind: 'part', target: '16510M68K10', salePrice: 110 }, reply, t);
  check('"…110 rupaye karna hai": the part now ₹110, its 90 days kept, not asked again, HI-Q still there', st().step === 'bulkConfirm' && st().bulk.ok.length === 2 && partDays() === 90 && /₹110/.test(last()) && st().bulk.ok.some((x) => x.d.target === 'HI-Q'), { step: st().step, last: last() });
  discountSetup.cancel(chatId);
  r = await bot.quickDiscount(msg('Hiq pe 30%'), row, { kind: 'brand', target: 'Hiq', percent: 30, duration: '30 din' }, reply, t);
  check('"Hiq" (no brand, nothing exact): not taken', r && r.quick === false && !st(), r);
  r = await bot.quickDiscount(msg('sati hi pe 30%'), row, { kind: 'brand', target: 'sati marut', percent: 30, duration: '30 din' }, reply, t);
  check('"sati marut": "did you mean MARUTI / …" offered, nothing picked', r && r.quick === false && /did you mean/.test(r.why) && /MARUTI/.test(r.why) && !st(), r);
  discountSetup.cancel(chatId);

  console.log('\nA change to a rule that had ended runs again from today');
  const realBot = new CustomerBot();
  let put = null;
  portal.listDiscountRules = async () => [{ rule_id: 5997, rule_type: 'BRAND', brand: 'MARUTI', dealer_id: 8895, discount_mode: 'PERCENT', discount_value: 10, approval_status: 'APPROVED', valid_from: '2026-11-02T00:00:00', valid_to: past }];
  portal.updateDiscountRule = async (id, body) => ((put = body), { approval_status: 'APPROVED' });
  realBot.transport = { sendText: async () => 'x', sendToChat: async () => 'x' };
  r = await realBot.discountToPortal({ id: 'DSC-T1', type: 'change', ruleId: 5997, oldValue: 10, rule: { kind: 'brand', target: 'MARUTI', value: 12, days: 30 }, customer: 'Customer Testing', accountId: 8366, dealerId: 8895 }, 'Arun Sir');
  const until = put && put.valid_to ? new Date(put.valid_to) : null;
  check('ended 3 Dec, changed to 12% for 30 days: ends about 30 days from today, not 3 Dec', r.ok && until && Math.abs((until - Date.now()) / 86400000 - 30) < 1.5, { r, valid_to: put && put.valid_to });
  rules = [];
  portal.listDiscountRules = async () => rules;

  console.log('\nBy voice, with the card open');
  route.forBot = () => true;
  const real = new CustomerBot();
  const toAgent = [];
  real.askStaffAgent = async (m) => (toAgent.push(m.body), true);
  real.transport = { sendToChat: async () => 'x', sendText: async () => 'x' };
  staffAgent.takes = (b, m) => !m.hasMedia && ['text', 'chat'].includes(String(m.mediaType));
  discountSetup.save(chatId, { step: 'confirm', quick: true, draft: { kind: 'brand', target: 'FORD', value: 7, minQty: 1, days: 15, durationLabel: '15 days' }, customer: 'Customer Testing', accountId: 8366, dealerId: 8895 });
  await real.handleMessage({ from: '917355374975', chatId, isGroup: false, id: 'v1', body: '', hasMedia: true, mediaType: 'audio', mediaMime: 'audio/ogg', mediaBase64: 'AAAA', _transcript: 'Brand ford nahi rahega, usko Maruti kar do.', buttonId: null, sentAt: Date.now() }).catch((e) => toAgent.push('threw ' + e.message));
  check('a voice note at the open card is heard and goes to the assistant (which can edit)', toAgent.length === 1 && /Maruti kar do/.test(toAgent[0]), toAgent);
  check('...and is not read as an empty answer ("Haan ya Nahi?")', st() && st().step === 'confirm');

  // EVERY WAY A STAFF MEMBER GIVES THE RULE AFTER "discount set karna hai" (founder, 15 Dec: "still discount rule is
  // not making fix this in all senerio"; live, GOODWILL MOTORS twice and Hare Krishna Hardware 14 Dec). Typed replies
  // through the real handleMessage; the assistant is a stand-in that calls discount_setup as the prompt tells it.
  console.log('\nEverything after "discount set karna hai", typed, through the message handler');
  {
    const tools = require('../src/agent/tools/staffOrders');
    const dsTool = tools.TOOLS.find((x) => x.name === 'discount_setup');
    const realActive = salesOrder.activeCustomer;
    salesOrder.activeCustomer = () => ({ buyerId: 8366, name: 'Customer Testing' });
    tools._found.set(chatId, { rows: [row], chosen: row, at: Date.now() });
    const bot2 = new CustomerBot();
    const sent = [];
    bot2.transport = { sendToChat: async (c, x) => (sent.push(String(x)), 'x'), sendText: async (c, x) => (sent.push(String(x)), 'x') };
    bot2.mrpOf = bot.mrpOf;
    bot2.discountToApprover = bot.discountToApprover;
    bot2.discountSentText = bot.discountSentText;
    staffAgent.takes = (b, m) => !m.hasMedia && ['text', 'chat'].includes(String(m.mediaType));
    let plan = () => null;
    let agentDown = false;
    const toAgent2 = [];
    let out = null;
    bot2.askStaffAgent = async (m) => {
      toAgent2.push(m.body);
      if (agentDown) return null;
      const args = plan(m.body) || { action: 'answer', answer: m.body };
      out = JSON.parse(await dsTool.invoke(args, { configurable: { bot: bot2, chatId, phone: '917355374975', message: { id: m.id, body: m.body } } }));
      return true;
    };
    let k = 0;
    const typed = (body) => bot2.handleMessage({ from: '917355374975', chatId, isGroup: false, id: 'g' + ++k, body, hasMedia: false, mediaType: 'text', buttonId: null, sentAt: Date.now() });
    const open = async () => {
      discountSetup.cancel(chatId);
      approvals.length = 0;
      toAgent2.length = 0;
      out = JSON.parse(await dsTool.invoke({ action: 'start' }, { configurable: { bot: bot2, chatId, phone: '917355374975', message: { id: 'g' + ++k, body: 'discount set karna hai' } } }));
      return out;
    };

    out = await open();
    check('form opened at "Brand wise ya Part wise?"', st() && st().step === 'type' && /Brand wise ya Part wise/i.test(out.formSays || ''), out);
    plan = () => ({ action: 'answer', answer: 'x', kind: 'part', target: '16510M68K10', salePrice: 120, duration: '30 days' });
    await typed('*16510M68K10* es item ko 120 main sale krna hia 30 days ke liye');
    check('A. part + ₹ + 30 days -> to the assistant, then the card at once (no "% ya ₹?", no rate)', toAgent2.length === 1 && st() && st().step === 'confirm' && st().draft.days === 30 && /30 days/.test(out.formSays || '') && !/Sale rate kitna|Percentage/.test(out.formSays || ''), { step: st() && st().step, out });

    await open();
    plan = () => ({ action: 'answer', answer: 'x', kind: 'part', target: '16510M68K10', percent: 10, duration: '30din' });
    await typed('16510M68K10     10%    30din');
    check('B. part + % + "30din" (Hare Krishna, 14 Dec) -> the card, 30 days', st() && st().step === 'confirm' && st().draft.value === 10 && st().draft.days === 30, { step: st() && st().step, out });

    await open();
    plan = () => ({ action: 'answer', answer: 'x', kind: 'brand', target: 'maruti', percent: 10 });
    await typed('maruti 10%');
    check('C. brand + %, no time -> straight to how long', st() && st().step === 'duration' && st().draft.target === 'MARUTI', { step: st() && st().step, out });
    plan = () => null;
    await typed('3 mahine');
    check('...then "3 mahine" -> the card, 90 days', st() && st().step === 'confirm' && st().draft.days === 90, { step: st() && st().step, out });

    await open();
    plan = () => ({ action: 'quick', rules: [{ kind: 'brand', target: 'maruti', percent: 10 }, { kind: 'brand', target: 'hyundai', percent: 8 }], duration: '30 din' });
    await typed('maruti 10%, hyundai 8% 30 din');
    check('D. two brands in the reply -> one card for both', st() && st().bulk && st().bulk.ok.length === 2, { step: st() && st().step, out });

    await open();
    plan = () => null; // the assistant passes a bare answer on as it is
    await typed('part wise');
    check('E. just "part wise" -> the form goes on: which part', st() && st().step === 'target', { step: st() && st().step, out });
    plan = () => ({ action: 'answer', answer: 'x', kind: 'part', target: '16510M68K10', salePrice: 120, duration: '30 din' });
    await typed('16510M68K10 120 rs 30 din');
    check('...then part + ₹ + time at "which part?" -> the card', st() && st().step === 'confirm' && st().draft.days === 30, { step: st() && st().step, out });

    await open();
    plan = () => null;
    await typed('part wise');
    await typed('16510M68K10');
    check('F. part given alone -> "% ya ₹?"', st() && ['valueMode', 'price', 'value'].includes(st().step), { step: st() && st().step });
    {
      // 15 Dec 16:59, Rajeev: a one-word answer is the form's own — the assistant is not asked.
      const saved = JSON.stringify(st());
      const logs2 = [];
      const realLog2 = store.log;
      store.log = (tag, x) => (logs2.push(String(x)), realLog2(tag, x));
      await typed('2');
      store.log = realLog2;
      check('...a one-word "2" goes straight to the form (not handed to the assistant first), which asks the sale rate', !logs2.some((x) => /discount reply at/.test(x)) && st() && st().step === 'saleRate', { step: st() && st().step });
      discountSetup.save(chatId, JSON.parse(saved)); // back to "% ya ₹?" for the next case
    }
    plan = () => ({ action: 'answer', answer: 'x', salePrice: 120, duration: '30 din' });
    await typed('120 rs 30 din');
    check('...then "120 rs 30 din" -> the card, with the form\'s part', st() && st().step === 'confirm' && st().draft.target === '16510M68K10' && st().draft.days === 30, { step: st() && st().step, out });
    plan = () => null;
    sent.length = 0;
    await typed('haan');
    check('...his "haan" at the card goes to the form (not the assistant) and sends it', approvals.length === 1 && (!st() || st().step === 'more'), { approvals: approvals.length, st: st() });

    await open();
    agentDown = true;
    await typed('part wise');
    check('G. assistant not available -> the form reads it as before', toAgent2.length >= 1 && st() && st().step === 'target', { step: st() && st().step, toAgent2 });
    agentDown = false;

    await open();
    const realTakes = staffAgent.takes;
    staffAgent.takes = () => false;
    await typed('part wise');
    check('H. a chat the assistant does not take -> the form directly, assistant never asked', toAgent2.length === 0 && st() && st().step === 'target');
    staffAgent.takes = realTakes;

    await open();
    process.env.DISCOUNT_REPLY_TO_AGENT = 'off';
    staffAgent.takes = (b, m) => !m.hasMedia;
    const logs = [];
    const realLog = store.log;
    store.log = (tag, x) => (logs.push(String(x)), realLog(tag, x));
    await typed('*16510M68K10* es item ko 120 main sale krna hia 30 days ke liye');
    store.log = realLog;
    check('I. DISCOUNT_REPLY_TO_AGENT=off -> the form reads it first, as before the fix (part only, then % ya ₹?)', !logs.some((x) => /discount reply at/.test(x)) && st() && st().step !== 'confirm' && st().draft.target === '16510M68K10', { step: st() && st().step });
    delete process.env.DISCOUNT_REPLY_TO_AGENT;
    discountSetup.cancel(chatId);
    salesOrder.activeCustomer = realActive;
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
