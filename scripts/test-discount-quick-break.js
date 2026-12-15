'use strict';
// TRYING TO BREAK the one-message discount (founder, 11 Dec: "test all the case and try to break the process").
// Offline: the portal, part lookup, approver and the model (a stand-in) are stubbed — no Gemini, nothing real.
//   node scripts/test-discount-quick-break.js
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-dsc-break-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const CustomerBot = require('../src/bots/customerBot');
const Bot = CustomerBot.CustomerBot || CustomerBot;
const discountSetup = require('../src/core/discountSetup');
const bulkDiscount = require('../src/core/bulkDiscount');
const portal = require('../src/integrations/dealerPortal');
const availability = require('../src/core/availability');
const ai = require('../src/core/ai');

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)); } };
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
  bot.discountToApprover = async (req) => (approvals.push({ single: req }), { ok: true, approvers: 'Arun Sir' });
  bot.discountSentText = () => 'Approval ke liye bhej diya.';
  bot.discountApproverNumbers = () => ['919999999999'];
  bot.approverNames = () => ({ '919999999999': 'Arun Sir' });
  bot.sendForApproval = async (p, text, id) => (approvals.push({ batch: id, text }), 'wamid-1');
  bot.transport = { sendText: async () => 'x', sendToChat: async () => 'x' };
  bot.mrpOf = async (pn) => (pn === '16510M68K10' ? 132 : null);
  portal._setMockBrands(['MARUTI', 'MARUTI ACCESSORIES', 'MILEX', 'HYUNDAI', 'TATA', 'BOSCH']);
  let dealer = { dealerId: 498, odooPartnerId: 77 };
  portal.dealerIdForAccount = async () => dealer;
  let rules = [];
  portal.listDiscountRules = async () => rules;
  availability.resolve = async ([x]) => {
    const s = String(x.item).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (s === '16510M68K10') return [{ partNo: '16510M68K10', name: 'Oil Filter', source: 'portal' }];
    if (s === '99999NOMRP') return [{ partNo: '99999NOMRP', name: 'No MRP part', source: 'portal' }];
    if (s === '16510M68K1') return [{ partNo: '16510M68K10', name: 'Oil Filter', source: 'portal' }]; // a near number the search "fixes"
    return [{ item: x.item, source: 'unidentified' }];
  };

  const chatId = '919217030415@cloud';
  const row = { id: 50, name: 'Shri Gayatri motors' };
  let turn = 0;
  const msg = (said) => ({ chatId, from: '919217030415', id: 'w' + ++turn, body: said, _viaTool: true, _said: said });
  const rep = [];
  const reply = async (x) => (rep.push(x), true);
  const reset = () => { discountSetup.cancel(chatId); approvals.length = 0; rep.length = 0; rules = []; dealer = { dealerId: 498, odooPartnerId: 77 }; ai._setModel(null); };

  // ---- THE ASSISTANT MAKING THINGS UP ----
  console.log('\nThe assistant filling in what the agent did not say');
  reset();
  let r = await bot.quickDiscount(msg('maruti pe 10% set kardo'), row, { kind: 'brand', target: 'maruti', percent: 10, duration: 'hamesha' }, reply, t);
  check('an "always" he never wrote is not taken — asked', r.askedDuration && discountSetup.get(chatId).step === 'duration');
  reset();
  r = await bot.quickDiscount(msg('maruti pe 10% set kardo'), row, { kind: 'brand', target: 'maruti', percent: 10, duration: '10' }, reply, t);
  check('the 10 of "10%" is not 10 days — asked', r.askedDuration);
  reset();
  r = await bot.quickDiscount(msg('maruti 10%, milex 33%'), row, { rules: [{ kind: 'brand', target: 'maruti', percent: 10 }, { kind: 'brand', target: 'milex', percent: 33 }], duration: '1 saal' }, reply, t);
  check('several: a "1 saal" he never wrote is not taken — asked one by one', r.askedDuration && discountSetup.get(chatId).step === 'bulkDuration' && /\(1\/2\)/.test(last()));
  // At the duration question, the assistant answers for him.
  await bot.answerDiscount(msg('ok'), 'hamesha', reply, t);
  check('...the assistant\'s "hamesha" for his "ok" is not taken — asked again', discountSetup.get(chatId).step === 'bulkDuration' && /\(1\/2\)/.test(last()), last());
  await bot.answerDiscount(msg('3 mahine'), '3 months', reply, t);
  check('...his "3 mahine" passed on as "3 months" is taken (same number + a time word)', /\(2\/2\)/.test(last()), last());
  await bot.answerDiscount(msg('30'), '30', reply, t);
  check('...a bare "30" as his whole reply is 30 days', discountSetup.get(chatId).step === 'bulkConfirm' && /30 days/.test(last()), last());
  await bot.answerDiscount(msg('30'), 'haan', reply, t);
  check('...the assistant\'s haan in the same message as the card sends nothing', approvals.length === 0);

  // ---- A MESSAGE THAT IS NOT AN ANSWER ----
  console.log('\nSomething else said in the middle');
  reset();
  await bot.quickDiscount(msg('maruti 10%, milex 33%'), row, { rules: [{ kind: 'brand', target: 'maruti', percent: 10 }, { kind: 'brand', target: 'milex', percent: 33 }] }, reply, t);
  // No model: an order at the duration question.
  let done = await bot.answerDiscount({ ...msg('16510M68K10 ke 5 pc'), _viaTool: false, _said: null }, '16510M68K10 ke 5 pc', reply, t);
  let st = discountSetup.get(chatId);
  check('no model: "16510M68K10 ke 5 pc" is never 16510 days', st.step === 'bulkDuration' && !st.bulk.ok.some((x) => x.durSet), st.bulk.ok.map((x) => x.d.days));
  done = await bot.answerDiscount({ ...msg('headlight kitne ka hai'), _viaTool: false, _said: null }, 'headlight kitne ka hai', reply, t);
  check('no model: a price question goes on, not answered here', done === null && discountSetup.get(chatId).step === 'bulkDuration');
  done = await bot.answerDiscount({ ...msg('100 saal'), _viaTool: false, _said: null }, '100 saal', reply, t);
  check('"100 saal" is refused, asked again', discountSetup.get(chatId).step === 'bulkDuration' && !discountSetup.get(chatId).bulk.ok.some((x) => x.durSet));
  done = await bot.answerDiscount({ ...msg('0 din'), _viaTool: false, _said: null }, '0 din', reply, t);
  check('"0 din" is refused, asked again', !discountSetup.get(chatId).bulk.ok.some((x) => x.durSet));
  // With the model: it calls an order "new".
  ai._setModel(async (system, user) => (/Their reply:\n16510M68K10 ke 5 pc/.test(user) ? { intent: 'new', why: 'an order' } : /Their reply:\n2 mahine/.test(user) ? { intent: 'answer', value: '2 months' } : { intent: 'unclear' }));
  done = await bot.answerDiscount({ ...msg('16510M68K10 ke 5 pc'), _viaTool: false, _said: null }, '16510M68K10 ke 5 pc', reply, t);
  check('with the model: an order is passed on (null), the question waits', done === null && discountSetup.get(chatId).step === 'bulkDuration');
  await bot.answerDiscount({ ...msg('2 mahine'), _viaTool: false, _said: null }, '2 mahine', reply, t);
  check('with the model: "2 mahine" is read and the next one asked', /\(2\/2\)/.test(last()) && discountSetup.get(chatId).bulk.ok[0].d.days === 60, last());
  ai._setModel(null);
  await bot.answerDiscount({ ...msg('hamesha'), _viaTool: false, _said: null }, 'hamesha', reply, t);
  check('"hamesha" for the last -> the card', discountSetup.get(chatId).step === 'bulkConfirm');
  // At the card: "ok 16510 bhi add karo" is not a plain yes.
  done = await bot.answerDiscount({ ...msg('ok 16510M68K10 bhi add karo'), _viaTool: false, _said: null }, 'ok 16510M68K10 bhi add karo', reply, t);
  check('at the card, "ok 16510M68K10 bhi add karo" sends nothing', approvals.length === 0 && discountSetup.get(chatId).step === 'bulkConfirm', { done, approvals });
  done = await bot.answerDiscount({ ...msg('nahi'), _viaTool: false, _said: null }, 'nahi', reply, t);
  check('"nahi" at the card: nothing sent, setup closed', approvals.length === 0 && !discountSetup.get(chatId) && /kuch nahi bheja/.test(rep[rep.length - 1] || ''));

  // ---- WHAT IS ASKED FOR ----
  console.log('\nOdd requests');
  reset();
  r = await bot.quickDiscount(msg('maruti 10, maruti 12 3 mahine'), row, { rules: [{ kind: 'brand', target: 'maruti', percent: 10 }, { kind: 'brand', target: 'MARUTI', percent: 12 }], duration: '3 mahine' }, reply, t);
  st = discountSetup.get(chatId);
  check('the same brand twice: the first taken, the second said twice', st && st.bulk.ok.length === 1 && st.bulk.ok[0].d.value === 10 && /said twice/.test(last()), last());
  reset();
  const many = Array.from({ length: 22 }, (_, i) => ({ kind: 'brand', target: ['MARUTI', 'MILEX', 'HYUNDAI', 'TATA', 'BOSCH'][i % 5], percent: 5 + i }));
  r = await bot.quickDiscount(msg('22 rules hamesha'), row, { rules: many, duration: 'hamesha' }, reply, t);
  st = discountSetup.get(chatId);
  check('22 in one message: the 2 past 20 are said, never dropped quietly', st && /only 20 rules at a time/.test(last()) && (last().match(/only 20 rules at a time/g) || []).length === 2, last().slice(-400));
  reset();
  r = await bot.quickDiscount(msg('maruti 0, milex 100, tata -5, bosch 12 hamesha'), row, { rules: [{ kind: 'brand', target: 'maruti', percent: 0 }, { kind: 'brand', target: 'milex', percent: 100 }, { kind: 'brand', target: 'tata', percent: -5 }, { kind: 'brand', target: 'bosch', percent: 12 }], duration: 'hamesha' }, reply, t);
  st = discountSetup.get(chatId);
  check('0%, 100%, -5% left out with a reason; BOSCH 12% kept', st && st.bulk.ok.length === 1 && st.bulk.ok[0].d.target === 'BOSCH' && st.bulk.bad.length === 3, st && st.bulk);
  reset();
  r = await bot.quickDiscount(msg('16510M68K1 pe 5% hamesha'), row, { kind: 'part', target: '16510M68K1', percent: 5, duration: 'hamesha' }, reply, t);
  check('a near part number the search "fixes" is NOT taken (exact only)', !r.quick && /not found exactly/.test(r.why), r);
  r = await bot.quickDiscount(msg('99999NOMRP 100 rs hamesha'), row, { kind: 'part', target: '99999NOMRP', salePrice: 100, duration: 'hamesha' }, reply, t);
  check('₹ price for a part with no MRP: refused, asked for a %', !r.quick && /no MRP/.test(r.why), r);
  r = await bot.quickDiscount(msg('16510M68K10 0 rs hamesha'), row, { kind: 'part', target: '16510M68K10', salePrice: 0, duration: 'hamesha' }, reply, t);
  check('₹0 is refused', !r.quick, r);
  r = await bot.quickDiscount(msg('mar 10% hamesha'), row, { rules: [{ kind: 'brand', target: 'mar', percent: 10 }, { kind: 'part', target: 'oil filter', percent: 5 }], duration: 'hamesha' }, reply, t);
  check('nothing valid in several: not taken, each reason given, nothing open', !r.quick && /several brands/.test(r.why) && /oil filter/.test(r.why) && !discountSetup.get(chatId), r);
  dealer = { dealerId: null, why: 'no dealer record linked' };
  r = await bot.quickDiscount(msg('maruti 10% hamesha'), row, { kind: 'brand', target: 'maruti', percent: 10, duration: 'hamesha' }, reply, t);
  check('a customer with no dealer record: refused with the reason', !r.quick && /no dealer record/.test(r.why), r);
  const rb = await bot.quickDiscount(msg('maruti 10%, milex 5% hamesha'), row, { rules: [{ kind: 'brand', target: 'maruti', percent: 10 }, { kind: 'brand', target: 'milex', percent: 5 }], duration: 'hamesha' }, reply, t);
  check('...the same for several', !rb.quick && /no dealer record/.test(rb.why), rb);

  // ---- ALL CHANGES / THE APPROVER'S MESSAGE ----
  console.log('\nChanges and what the approver reads');
  reset();
  rules = [
    { rule_id: 6085, rule_type: 'BRAND', brand: 'MARUTI', dealer_id: 498, discount_mode: 'PERCENT', discount_value: 12, approval_status: 'APPROVED' },
    { rule_id: 6090, rule_type: 'BRAND', brand: 'MILEX', dealer_id: 498, discount_mode: 'PERCENT', discount_value: 20, approval_status: 'APPROVED' },
  ];
  r = await bot.quickDiscount(msg('maruti 14, milex 25'), row, { rules: [{ kind: 'brand', target: 'maruti', percent: 14 }, { kind: 'brand', target: 'milex', percent: 25 }] }, reply, t);
  check('only changes: no duration asked (they keep their dates), card at once', r.quick && !r.askedDuration && discountSetup.get(chatId).step === 'bulkConfirm' && /12% → 14%/.test(last()) && /20% → 25%/.test(last()), last());
  await bot.answerDiscount(msg('haan'), 'haan', reply, t);
  const b = approvals.find((x) => x.batch);
  check('his haan: one batch, both as changes', b && /12% → 14%/.test(b.text) && /20% → 25%/.test(b.text) && /OK DSB-/.test(b.text), approvals);
  const batch = b && bulkDiscount.get(b.batch);
  const reqs = batch ? bulkDiscount.requestsOf(batch) : [];
  check('...filed as changes of rules 6085 and 6090', reqs.length === 2 && reqs.every((q) => q.type === 'change') && reqs.map((q) => q.ruleId).sort().join() === '6085,6090', reqs.map((q) => ({ type: q.type, ruleId: q.ruleId })));
  await bot.answerDiscount(msg('haan'), 'haan', reply, t).catch((e) => rep.push('threw ' + e.message));
  check('a second haan after it was sent does nothing (setup closed)', approvals.filter((x) => x.batch).length === 1);

  reset();
  await bot.quickDiscount(msg('milex 33%, 16510M68K10 120 rs, 6 mahine'), row, { rules: [{ kind: 'brand', target: 'milex', percent: 33 }, { kind: 'part', target: '16510M68K10', salePrice: 120 }], duration: '6 mahine' }, reply, t);
  await bot.answerDiscount(msg('haan'), 'haan', reply, t);
  const b2 = approvals.find((x) => x.batch);
  check('the approver reads the ₹ price and the days', b2 && /₹120 \(9\.09% off MRP ₹132\)/.test(b2.text) && /180 days/.test(b2.text), b2 && b2.text);
  const req2 = b2 && bulkDiscount.requestsOf(bulkDiscount.get(b2.batch)).find((q) => q.rule.kind === 'part');
  check('...filed with the price kept (minPrice 120) for the portal', req2 && req2.rule.minPrice === 120 && req2.rule.days === 180, req2 && req2.rule);

  // ---- A NEW REQUEST WHILE ONE IS OPEN ----
  console.log('\nA new request on top of an open one');
  reset();
  await bot.quickDiscount(msg('maruti 10%, milex 33%'), row, { rules: [{ kind: 'brand', target: 'maruti', percent: 10 }, { kind: 'brand', target: 'milex', percent: 33 }] }, reply, t);
  await bot.quickDiscount(msg('tata pe 7% 1 saal'), row, { kind: 'brand', target: 'tata', percent: 7, duration: '1 saal' }, reply, t);
  st = discountSetup.get(chatId);
  // 11 Dec (founder, Ronak's MARUTI + FORD "forgotten"): more rules for the same customer go onto the open card.
  check('the newer request for the same customer is added to the open card (TATA 1 year; MARUTI, MILEX still asked)', st.bulk && st.bulk.ok.length === 3 && st.bulk.ok.some((x) => x.d.target === 'TATA' && x.d.days === 365) && st.step === 'bulkDuration', st);

  // ---- THE TOOL, AS THE STAFF ASSISTANT CALLS IT ----
  console.log('\nThe discount_setup tool');
  reset();
  const tools = require('../src/agent/tools/staffOrders');
  const dsTool = tools.TOOLS.find((x) => x.name === 'discount_setup');
  const salesOrder = require('../src/core/salesOrder');
  const realActive = salesOrder.activeCustomer;
  bot.askDiscount = Bot.prototype.askDiscount; // the real one: captured, as in a staff turn
  const call = async (body, args) => JSON.parse(await dsTool.invoke(args, { configurable: { bot, chatId, phone: '919217030415', message: { id: 'w' + ++turn, body } } }));
  salesOrder.activeCustomer = () => null;
  let out = await call('maruti 10% 3 mahine', { action: 'quick', kind: 'brand', target: 'maruti', percent: 10, duration: '3 mahine' });
  check('tool: no customer chosen -> refused, nothing opened', /no customer is chosen/.test(out.error || '') && !discountSetup.get(chatId), out);
  salesOrder.activeCustomer = () => ({ buyerId: 50, name: row.name });
  tools._found.set(chatId, { rows: [row], chosen: row, at: Date.now() });
  out = await call('maruti 10% 3 mahine', { action: 'quick', kind: 'brand', target: 'maruti', percent: 10, duration: '3 mahine' });
  check('tool: brand + % + duration -> the card comes back as formSays', out.quick && out.inProgress && /Brand: MARUTI/.test(out.formSays || '') && /3 months/.test(out.formSays || ''), out);
  out = await call('maruti 10% 3 mahine', { action: 'answer', answer: 'haan' });
  check('tool: the assistant answering haan in the same turn sends nothing', approvals.length === 0 && discountSetup.get(chatId) && discountSetup.get(chatId).step === 'confirm', { out, approvals });
  out = await call('haan', { action: 'answer', answer: 'haan' });
  check('tool: his own haan next message sends it', approvals.length === 1 && approvals[0].single && approvals[0].single.rule.target === 'MARUTI', { out, approvals });
  out = await call('maruti 10%, 16510M68K10 120 rs, mar 5%', { action: 'quick', rules: [{ kind: 'brand', target: 'maruti', percent: 10 }, { kind: 'part', target: '16510M68K10', salePrice: 120 }, { kind: 'brand', target: 'mar', percent: 5 }] });
  check('tool: several -> asked one by one, the not-taken listed for the assistant', out.quick && /\(1\/2\) \*MARUTI\*/.test(out.formSays || '') && Array.isArray(out.notTaken) && out.notTaken.length === 1, out);
  ai._setModel(async (system, user) => (/Their reply:\n16510M68K10 ke 5 pc/.test(user) ? { intent: 'new', why: 'an order' } : { intent: 'unclear' })); // live has the model
  out = await call('16510M68K10 ke 5 pc', { action: 'answer', answer: '16510M68K10 ke 5 pc' });
  ai._setModel(null);
  check('tool: an order in the middle is not an answer (accepted:false, the question waits)', out.accepted === false && /\(1\/2\)/.test(out.formStillAsks || ''), out);
  out = await call('hamesha', { action: 'answer', answer: 'hamesha' });
  out = await call('1 saal', { action: 'answer', answer: '1 saal' });
  check('tool: both answered -> the card', /2 approval ke liye bhej dun/.test(out.formSays || '') && /Ye nahi liye/.test(out.formSays || ''), out);
  out = await call('haan', { action: 'answer', answer: 'haan' });
  check('tool: his haan -> one batch', approvals.some((x) => x.batch) && !discountSetup.get(chatId), { out, approvals });

  // 15 Dec, GOODWILL MOTORS: "dicsount set krna hai" opened the form, then everything came in one reply.
  console.log('\nEverything in a reply to the open form (GOODWILL MOTORS, 15 Dec)');
  bot.isOwnTeam = () => true; // the test phone is staff (no .env needed)
  reset();
  out = await call('dicsount set krna hai', { action: 'start' });
  check('form opened: brand or part asked', out.inProgress && /Brand wise ya Part wise/i.test(out.formSays || ''), out);
  out = await call('*16510M68K10* es item ko 120 main sale krna hia 30 days ke liye', { action: 'answer', answer: '*16510M68K10* es item ko 120 main sale krna hia 30 days ke liye', kind: 'part', target: '16510M68K10', salePrice: 120, duration: '30 days' });
  check('part + ₹ + 30 days in the reply -> the card at once, no "% or ₹?" / rate asked', out.quick && /16510M68K10/.test(out.formSays || '') && /30 days/.test(out.formSays || '') && !/Percentage|Sale rate kitna/i.test(out.formSays || '') && discountSetup.get(chatId).step === 'confirm', out);
  out = await call('haan', { action: 'answer', answer: 'haan' });
  check('...his haan sends it, at ₹120 (9.1% of MRP ₹132)', approvals.length === 1 && approvals[0].single && approvals[0].single.rule.target === '16510M68K10', { out, approvals });
  reset();
  await call('dicsount set krna hai', { action: 'start' });
  out = await call('*16510M68K10* 120 rs', { action: 'answer', answer: '*16510M68K10* 120 rs', target: '16510M68K10', salePrice: 120 });
  check('no kind passed, a part number -> still the card; how long asked (not said)', out.quick && discountSetup.get(chatId).step === 'duration', out);
  reset();
  await call('dicsount set krna hai', { action: 'start' });
  out = await call('maruti 10%', { action: 'answer', answer: 'maruti 10%', kind: 'brand', target: 'maruti', percent: 10, duration: '1 saal' });
  check('brand + % in the reply -> straight to how long; an invented "1 saal" not taken', out.quick && /MARUTI — 10%/.test(out.formSays || '') && discountSetup.get(chatId).step === 'duration', out);
  reset();
  await call('dicsount set krna hai', { action: 'start' });
  out = await call('part wise', { action: 'answer', answer: 'part wise' });
  check('just "part wise" -> the form goes on step by step', !out.quick && discountSetup.get(chatId) && discountSetup.get(chatId).step !== 'confirm', out);

  // ---- RONAK, 15 Dec 16:41–16:52 IST (founder: "check ronak msg log why bot unable to find part and set discount") ----
  console.log('\nRonak, 15 Dec: MRP, a part by name, the time said earlier, a made-up example');
  bot.isOwnTeam = () => true;
  reset();
  const realResolve = availability.resolve;
  const realMrp = bot.mrpOf;
  availability.resolve = async ([x]) => {
    const s2 = String(x.item).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (s2 === 'CT5W30SS50L') return [{ partNo: 'CT5W30SS50L', name: 'Car Engine Oil 5w30 50L', source: 'portal', mrp: 27958 }];
    if (s2 === 'MF390300ML32') return [{ partNo: 'MF390300ML32', name: 'Motor Flush 300 Ml Abro', source: 'portal', mrp: 180 }];
    return realResolve([x]);
  };
  bot.mrpOf = async () => null; // the price call fails, as live at 16:44
  out = await call('*CT5W30SS50L* es part ko 13000 ka sale rate krna hai 30 days ke liye', { action: 'quick', kind: 'part', target: 'CT5W30SS50L', salePrice: 13000, duration: '30 days' });
  check('the price call fails: the MRP the part search gave is used -> the card, ₹13,000 = 53.5%, 30 days', out.quick && discountSetup.get(chatId) && discountSetup.get(chatId).step === 'confirm' && Math.abs(discountSetup.get(chatId).draft.value - 53.5) < 0.1 && discountSetup.get(chatId).draft.days === 30, out);
  bot.mrpOf = realMrp;
  reset();
  const realSearch = portal.searchByName;
  portal.searchByName = async (q) => {
    const all = [
      { partNo: 'MF390300ML32', name: 'Motor Flush| 300 Ml | | Abro |' },
      { partNo: 'MF390443ML24', name: 'Motor Flush| 443 Ml | | Abro |' },
      { partNo: '61159B9P00', name: 'Engine Flush| Veedol | Gunk 50ml' },
      { partNo: 'PVCAB3017X6480BLACK', name: 'Black Tape| Pvc Insulation Tape | | Abro |' },
    ];
    const w = String(q).toLowerCase();
    return { top: all.filter((x) => w.split(/\s+/).every((y) => (x.name + x.partNo).toLowerCase().includes(y))) };
  };
  out = await call('abro engine flush iska sale rate 50 rkhna hai 30 days ke liye', { action: 'quick', kind: 'part', target: 'abro engine flush', salePrice: 50, duration: '30 days' });
  check('a part named, not numbered: not taken, the closest parts offered (both Abro Motor Flush first)', out.quick === false && Array.isArray(out.partOptions) && out.partOptions.slice(0, 2).map((x) => x.partNo).join(',') === 'MF390300ML32,MF390443ML24' && out.partOptions[0].name === 'Motor Flush · 300 Ml · Abro' && /numbered list/.test(out.next || ''), out);
  const cv = require('../src/core/conversation');
  cv.record(chatId, 'customer', 'abro engine flush iska sale rate 50 rkhna hai 30 days ke liye', 'Ronak');
  out = await call('1', { action: 'quick', kind: 'part', target: 'MF390300ML32', salePrice: 50, duration: '30 days' });
  check('...he picks 1: the card at ₹50, and the "30 days" he said a minute before is taken (not asked again)', out.quick && discountSetup.get(chatId).step === 'confirm' && discountSetup.get(chatId).draft.days === 30, out);
  reset();
  cv.clear && cv.clear(chatId);
  cv.record(chatId, 'customer', 'abro engine flush iska sale rate 50 rkhna hai', 'Ronak'); // the ₹50 his, no time said
  out = await call('1', { action: 'quick', kind: 'part', target: 'MF390300ML32', salePrice: 50, duration: '30 days' });
  check('...a "30 days" he never wrote is still asked', out.quick && discountSetup.get(chatId).step === 'duration', out);
  reset();
  cv.clear && cv.clear(chatId);
  out = await call('1', { action: 'quick', kind: 'part', target: 'MF390300ML32', salePrice: 13000 });
  check('a ₹ price he never wrote (another chat\'s 13000): refused, nothing shown', out.quick === false && /not a figure they wrote/.test(out.why || '') && !discountSetup.get(chatId), out);
  out = await call('maruti 8 percent', { action: 'quick', kind: 'brand', target: 'maruti', percent: 8, duration: '30 days' });
  check('...a % he did write is taken', out.quick !== false || !/not a figure/.test(out.why || ''), out);
  portal.searchByName = realSearch;
  availability.resolve = realResolve;
  reset();
  const staffMod = require('../src/agent/staff');
  const ex = 'Discount kis brand ya part number par set karna hai aur kitna percent ya price rakhna hai? (Jaise: "16510M68K10 pe 5%")';
  check('a made-up example in brackets is taken out, the question stays', staffMod._withoutInvented(ex, [], 'disount set krna hai') === 'Discount kis brand ya part number par set karna hai aur kitna percent ya price rakhna hai?', staffMod._withoutInvented(ex, [], 'disount set krna hai'));
  check('a reply that is all made-up figures comes out empty (the old fallback, as before)', staffMod._withoutInvented('Rate ₹4500 hai. Stock 20 hai.', [], 'x') === '');
  check('a figure a tool gave stays', staffMod._withoutInvented('Rate ₹4500 hai.', ['4500'], 'x') === 'Rate ₹4500 hai.');
  // ---- THE TWO REAL-MODEL FAILURES OF 15 DEC (cases 4 and 5), as the model's tool calls ----
  console.log('\nReal-model cases 4 and 5, offline');
  reset();
  const turnOf = (body) => { const cfg = { bot, chatId, phone: '919217030415', message: { id: 'w' + ++turn, body } }; return async (args) => JSON.parse(await dsTool.invoke(args, { configurable: cfg })); };
  // Case 4: "bosch 8%" sent while the account was being picked; the model picks the account, then answers again.
  discountSetup.save(chatId, { step: 'type', row, customer: row.name, accountId: 50, dealerId: 498, draft: {}, lastAsked: 'Brand wise ya Part wise?' });
  let t4 = turnOf('bosch 8%');
  await t4({ action: 'answer', answer: '2' });
  discountSetup.save(chatId, { ...discountSetup.get(chatId), step: 'type', draft: {}, lastAsked: 'Brand wise ya Part wise?' }); // the pick took us here
  out = await t4({ action: 'answer', answer: 'brand' });
  st = discountSetup.get(chatId);
  check('case 4: "bosch 8%" after the account pick, same turn: their words go to the form — BOSCH 8%, next question', st && st.draft.target === 'BOSCH' && st.draft.value === 8 && st.step !== 'type', { out, st: st && { step: st.step, d: st.draft } });
  // Case 5: "discount lagana hai goodwill motors" — the model calls quick with a brand they never named.
  reset();
  tools._found.set(chatId, { rows: [row], chosen: row, at: Date.now() });
  const t5 = turnOf('discount lagana hai goodwill motors');
  out = await t5({ action: 'quick', kind: 'brand', target: 'Maruti', percent: 5 });
  check('case 5: a brand and % they never wrote ("Maruti", 5%): refused, no card', out.quick === false && /not a brand or part they wrote|not a figure they wrote/.test(out.why || '') && !discountSetup.get(chatId), out);

  salesOrder.activeCustomer = realActive;

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
