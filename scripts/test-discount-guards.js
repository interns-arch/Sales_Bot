'use strict';
// THE DISCOUNT FORM'S GUARDS FROM THE REAL-MODEL RUN (15 Dec): a time at a quantity / amount step is how long, never the
// number; the line break "\n" written out by the model is a real one. Offline: portal and approver stubbed.
//   node scripts/test-discount-guards.js
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-dsc-guards-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const CustomerBot = require('../src/bots/customerBot');
const Bot = CustomerBot.CustomerBot || CustomerBot;
const discountSetup = require('../src/core/discountSetup');

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };
const t = (en, hi) => hi || en;

(async () => {
  const bot = Object.create(Bot.prototype);
  bot.key = 'customer';
  const asked = [];
  bot.askDiscount = async function (m, text) {
    const st = discountSetup.get(m.chatId);
    if (st) { st.lastAsked = text; discountSetup.save(m.chatId, st); }
    asked.push(text);
    return true;
  };
  bot.readDiscountYesNo = async () => ({ answer: 'yes' });
  const chatId = '919000000123@cloud';
  const base = { chatId, from: '919000000123', id: 'g1' };
  const say = (body) => bot.answerDiscount({ ...base, id: 'g' + Math.random(), body }, body, async () => true, t);
  const open = (step) => discountSetup.save(chatId, { step, customer: 'GOODWILL MOTORS', accountId: 7001, dealerId: 7001, draft: { kind: 'brand', target: 'BOSCH', value: 8, minQty: 1 }, lastAsked: 'Minimum quantity? (default 1 — "skip" likh dijiye)' });

  open('minQty');
  await say('15 din');
  let st = discountSetup.get(chatId);
  check('"15 din" at min qty: NOT taken as qty 15', st && st.step === 'minQty' && st.draft.minQty === 1, st && st.draft);
  check('...kept as how long (15 days) and the question asked again', st && st.draft.earlyDuration && st.draft.earlyDuration.days === 15 && /Time noted: 15 days[\s\S]*Minimum quantity/.test(asked[asked.length - 1]), asked.slice(-1));
  await say('5');
  await say('skip');
  await say('skip');
  await say('skip');
  st = discountSetup.get(chatId);
  check('qty 5 taken, then no "how long?" asked: the card with 15 days', st && st.step === 'confirm' && st.draft.minQty === 5 && st.draft.days === 15 && !asked.some((a) => /Kitne time ke liye/.test(a)), { step: st && st.step, d: st && st.draft, last: asked.slice(-2) });

  open('maxAmount');
  await say('hamesha ke liye');
  st = discountSetup.get(chatId);
  check('"hamesha ke liye" at max amount: not an amount, kept as no end date', st && st.step === 'maxAmount' && st.draft.earlyDuration && st.draft.earlyDuration.days === null, st && st.draft);
  await say('skip');
  st = discountSetup.get(chatId);
  check('...then the card with no end date, not asked', st && st.step === 'confirm' && st.draft.days === null && /no end date/i.test(st.draft.durationLabel || ''), st && st.draft);

  open('minQty');
  await say('10');
  st = discountSetup.get(chatId);
  check('a plain number at min qty is still the quantity', st && st.step === 'maxQty' && st.draft.minQty === 10, st && st.draft);

  discountSetup.save(chatId, { step: 'type', customer: 'GOODWILL MOTORS', accountId: 7001, dealerId: 7001, draft: {}, lastAsked: 'Brand wise ya Part wise?' });
  await say('15 din');
  st = discountSetup.get(chatId);
  check('"15 din" at "Brand wise ya Part wise?": kept as 15 days, the same question again', st && st.step === 'type' && st.draft.earlyDuration && st.draft.earlyDuration.days === 15 && /Time noted: 15 days[\s\S]*Brand wise ya Part wise/.test(asked[asked.length - 1]), { st: st && st.draft, last: asked.slice(-1) });

  // The agent reading it, spoken to by name: the name goes, never "Accounts Team" (live 15 Dec, Himanshu).
  const w = require('../src/agent/staff')._withoutReaderName;
  check('"Theik hai Himanshu ji." to Himanshu: "Theik hai." (no department name)', w('Theik hai Himanshu ji. Kuch aur add karna hai?', 'Himanshu Sharma') === 'Theik hai. Kuch aur add karna hai?', w('Theik hai Himanshu ji. Kuch aur add karna hai?', 'Himanshu Sharma'));
  check('...another person named stays for teamNames ("Ronak ji ka order")', w('Ronak ji ka order hai.', 'Himanshu') === 'Ronak ji ka order hai.');

  // The line break the model writes out as "\n" (agent/staff reply).
  const src = fs.readFileSync(path.join(__dirname, '../src/agent/staff.js'), 'utf8');
  const line = src.split('\n').find((l) => /reply\.replace\(\/\\\\r\\\\n\|\\\\n\/g/.test(l));
  let reply = 'se:' + '\\' + 'n' + '\\' + 'n1. Mock' + '\\' + 'n2. GOODWILL';
  if (/\\n/.test(reply)) reply = reply.replace(/\\r\\n|\\n/g, '\n');
  check('"\\n" written out by the model becomes a real line break (same expression as staff.js)', Boolean(line) && reply === 'se:\n\n1. Mock\n2. GOODWILL', { line: Boolean(line), reply });

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
