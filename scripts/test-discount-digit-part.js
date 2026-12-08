'use strict';
// An all-digit part number in the discount form (live, 1 Dec, Himanshu, NAGPAL CAR ACCESSORIES: the Tata number
// 544554430110 is not read as a part number; the name search listed that one part again on every reply).
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-digit-part-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const CustomerBot = require('../src/bots/customerBot');
const Bot = CustomerBot.CustomerBot || CustomerBot;
const discountSetup = require('../src/core/discountSetup');
const portal = require('../src/integrations/dealerPortal');

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };
const t = (en, hi) => hi || en;
const TATA = { partNo: '544554430110', name: 'TAIL LAMP LED ASSEMBLY | PUNCH 1ST GEN', mrp: 7803 };

(async () => {
  const bot = Object.create(Bot.prototype);
  bot.key = 'customer';
  const asked = [];
  bot.askDiscount = async (m, text) => { asked.push(text); return true; };
  bot.mrpOf = async () => 7803;
  let hits = [TATA];
  portal.searchByName = async () => ({ top: hits });
  const chatId = '917000000001@cloud';
  const m = { chatId, from: '917000000001', body: '' };
  const fresh = (extra) => discountSetup.save(chatId, { step: 'target', customer: 'NAGPAL CAR ACCESSORIES', accountId: 8736, dealerId: 9257, rules: [], draft: { kind: 'part' }, setBy: 'Himanshu', ...extra });
  const say = async (x) => { asked.length = 0; await bot.answerDiscount({ ...m, body: x }, x, async () => true, t); return discountSetup.get(chatId) || {}; };

  fresh();
  let st = await say('544554430110');
  check('"544554430110": taken straight, no list', st.draft && st.draft.target === '544554430110' && !/ke ye parts hain/.test(asked.join('\n')), { step: st.step, asked });
  check('...and the next question is the discount', st.step === 'valueMode' || st.step === 'value', st.step);

  // A list already shown (from before the fix): the number typed out again, or "1", picks it.
  fresh({ partOptions: [{ partNo: '544554430110', name: 'TAIL LAMP LED ASSEMBLY PUNCH 1ST GEN', mrp: 7803 }] });
  st = await say('544554430110');
  check('list shown, number typed again: picked', st.draft && st.draft.target === '544554430110' && st.step !== 'target', { step: st.step, asked });
  fresh({ partOptions: [{ partNo: '544554430110', name: 'TAIL LAMP LED ASSEMBLY PUNCH 1ST GEN', mrp: 7803 }] });
  st = await say('1');
  check('list shown, "1": picked', st.draft && st.draft.target === '544554430110' && st.step !== 'target', { step: st.step, asked });

  // A name still lists the parts it matches.
  hits = [TATA, { partNo: '544554430111', name: 'TAIL LAMP LH', mrp: 5000 }];
  fresh();
  st = await say('punch tail lamp');
  check('a name lists the parts, as before', st.step === 'target' && /ke ye parts hain/.test(asked.join('\n')) && st.partOptions && st.partOptions.length === 2, { step: st.step, asked });

  // A part number with a dot (live, 3 Dec, Shree Shyam Garage): the whole word, not "GL4-75W90-2".
  const availability = require('../src/core/availability');
  const realResolve = availability.resolve;
  const sent = [];
  availability.resolve = async (lines) => lines.map((l) => { sent.push(l.item); return l.item === 'GL4-75W90-2.51-6' ? { partNo: 'GL4-75W90-2.51-6', name: 'GEAR OIL', source: 'portal' } : String(l.item).toUpperCase() === '81830M73RB3' ? { partNo: '81830M73RB3', name: 'LOCK', source: 'portal' } : { item: l.item, source: 'unidentified' }; });
  for (const said of ['GL4-75W90-2.51-6', 'GL4-75W90-2.51-6 ye part number hai']) {
    fresh();
    sent.length = 0;
    st = await say(said);
    check(`"${said}": the whole number`, st.draft && st.draft.target === 'GL4-75W90-2.51-6' && st.step !== 'target', { step: st.step, sent, asked });
  }
  // "No" glued on the front: the whole word is not a part, the number inside it is.
  fresh();
  st = await say('No81830m73rb3');
  check('"No81830m73rb3": the number inside it', st.draft && st.draft.target === '81830M73RB3' && st.step !== 'target', { step: st.step, sent, asked });
  // A name with a number inside it (live, 8 Dec: "Auto cool Motul1 ltr" was cut to "Motul1" and refused three times;
  // the portal's part number is "AUTO COOL MOTUL1 LTR").
  const MOTUL = { partNo: 'AUTO COOL MOTUL1 LTR', name: 'Coolant| Motul | Autocool Green Color 1ltr', mrp: 450 };
  hits = [MOTUL];
  for (const said of ['Auto cool Motul1 ltr', 'AUTO COOL MOTUL1 LTR']) {
    fresh();
    st = await say(said);
    check(`"${said}": found by name`, st.draft && st.draft.target === 'AUTO COOL MOTUL1 LTR' && st.step !== 'target', { step: st.step, asked });
  }
  hits = [MOTUL, { partNo: '507361', name: 'AUTOCHAMP COOLMAX COOLANT 1L', mrp: 300 }];
  fresh();
  st = await say('motul1 coolant');
  check('"motul1 coolant": the matches listed', st.step === 'target' && /ke ye parts hain/.test(asked.join('\n')) && st.partOptions && st.partOptions.length === 2, { step: st.step, asked });
  hits = [];
  fresh();
  st = await say('xyz9 nothing');
  check('nothing found: asked again', st.step === 'target' && /portal pe nahi mila/.test(asked.join('\n')), { step: st.step, asked });
  availability.resolve = realResolve;

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
