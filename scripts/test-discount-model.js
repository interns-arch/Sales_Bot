#!/usr/bin/env node
'use strict';
// DISCOUNT SET-UP IN AGENTS' OWN WORDS, WITH THE REAL MODEL (founder, 15 Dec: "still discount rule is not making fix
// this in all senerio"). Each case is one salesman's conversation against the mock portal and a simulated WhatsApp:
// nothing reaches a real chat or the live portal. Calls Gemini (prepaid credit) — run only when asked.
//   node scripts/test-discount-model.js            (all)      node scripts/test-discount-model.js 3   (case 3 only)
const path = require('path');
const fs = require('fs');
const os = require('os');
require('dotenv').config();
Object.assign(process.env, {
  CUSTOMER_BOT_NUMBER: '', ENABLE_EXTRA_BOTS: 'false', CUSTOMER_TRANSPORT: 'linked', WA_CLOUD_TOKEN: '', WA_PHONE_NUMBER_ID: '', WEBHOOK_RELAY_URL: '',
  DEALER_PORTAL_BASE_URL: '', DEALER_PORTAL_TOKEN: '', DEALER_PORTAL_USERNAME: '', DEALER_PORTAL_PASSWORD: '', ODOO_URL: '', DATABASE_URL: '', VAHAN_API_KEY: '', GST_API_KEY: '',
  WHAPI_TOKEN: '', PHONE_OTP: 'off', STAFF_AGENT_TOOLS: 'true', // as live
});
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoflow-dscmodel-'));
config.customerSearchBy = 'any';
const SALES = Array.from({ length: 20 }, (_, i) => '9190000009' + String(i).padStart(2, '0'));
config.salesTeamNumbers = SALES;
config.creation.team = Object.fromEntries(SALES.map((p, i) => [p, 'Agent' + i]));

const portal = require('../src/integrations/dealerPortal');
const CustomerBot = require('../src/bots/customerBot');
const only = Number(process.argv[2]) || null;

let pass = 0;
let fail = 0;
const failed = [];
const ok = (name, cond, detail) => {
  cond ? pass++ : (fail++, failed.push(name));
  console.log((cond ? '  PASS  ' : '  FAIL  ') + name + (cond || !detail ? '' : '\n        ' + String(detail).slice(0, 600)));
};

// The bot's next question -> a short answer an agent would give, for the cases that answer step by step.
function answerFor(q, plan) {
  const t = String(q || '').toLowerCase();
  if (/aur (koi|ek)|one more|another rule|aur rule/.test(t)) return 'nahi';
  if (/sahi hai|confirm|setup karein\?|bhejun\?|bhej d(u|oo)n\?|theek hai\?|ok\?/.test(t)) return 'haan';
  if (/percentage \(%\) mein/.test(t)) return plan.mode === '₹' ? '2' : '1';
  // A numbered list of accounts: the one named GOODWILL (or the plan's pick).
  const pickLine = String(q || '').split('\n').find((l) => /^\s*\d+\.\s/.test(l) && new RegExp(plan.pick || 'GOODWILL', 'i').test(l));
  if (pickLine) return pickLine.trim().split('.')[0];
  if (/brand wise ya part wise|part wise ya brand wise/.test(t)) return plan.kind || 'part';
  if (/kis customer|which customer|customer ka naam|customer (number|bhejiye)|kiske liye/.test(t)) return plan.customer || 'Goodwill Motors';
  if (/% ya ₹|percent ya|% or ₹|₹ ya %|% ya rs|rupee ya/.test(t)) return plan.mode || '%';
  if (/brand ya part|part ya brand|brand or part|kis brand|kaun sa brand|which brand|kaun sa part|which part|part number/.test(t)) return plan.target || 'CT5W30SS50L';
  if (/kitne din|kitne time|kab tak|how long|kitne samay|duration|validity/.test(t)) return plan.days || '30';
  if (/kitna|how much|kitne %|discount kitna|rate|price/.test(t)) return plan.value || '2';
  if (/min(imum)?|max(imum)?|qty|quantity|amount/.test(t)) return 'skip';
  if (/^\s*\d+\.\s/m.test(q)) return '1';
  return null;
}

(async () => {
  if (!config.gemini || !config.gemini.apiKey) {
    console.log('  SKIP  needs GEMINI_API_KEY');
    process.exit(0);
  }
  portal.setMockCustomers([
    { id: 7001, name: 'GOODWILL MOTORS', home_branch_dealer: 23, address: 'Delhi (IN)', gst_no: '07AABCG1234L1Z5', phone: '9811000777' },
    { id: 265, name: 'Kalra Motors', home_branch_dealer: 23, address: 'Gurgaon, Haryana (IN)', gst_no: '06AABCK1234L1Z5', phone: '9811122233' },
  ]);
  portal.setMockStock([
    { part_no: 'CT5W30SS50L', name: 'CARTRENDS 5W30 SYNTHETIC 50L', quantity: 10, price: 27958, mrp: 27958, vendor: 'K', brand: 'CARTRENDS' },
    { part_no: '16510M68K10', name: 'OIL FILTER | MARUTI', quantity: 50, price: 220, mrp: 260, vendor: 'K', brand: 'MARUTI' },
    { part_no: 'ABRO-MF-500', name: 'ABRO MOTOR FLUSH 500ML', quantity: 30, price: 350, mrp: 400, vendor: 'K', brand: 'ABRO' },
  ]);
  // The mock portal has no name search; the real one finds Abro's "Motor Flush" for "engine flush".
  portal.searchByName = async (q) => (/abro|flush/i.test(q) ? { total: 1, top: [{ partNo: 'ABRO-MF-500', name: 'ABRO MOTOR FLUSH 500ML', mrp: 400, brand: 'ABRO' }] } : { total: 0, top: [] });

  const bot = new CustomerBot();
  await bot.start();
  bot.isOwnTeam = (p) => SALES.includes(String(p).replace(/\D/g, '').slice(-12)) || SALES.some((s) => String(p).includes(s));

  let n = 0;
  async function play(title, lines, expect, plan = {}) {
    n++;
    if (only && only !== n) return;
    const who = SALES[n];
    const chat = 'sim-' + who;
    const t0 = Date.now();
    const said = [];
    let questions = 0;
    const say = async (body) => {
      bot.transport.outbox.length = 0;
      await bot.transport.injectIncoming({ id: 'wamid.d' + Math.random(), from: who, chatId: chat, isGroup: false, body, hasMedia: false, mediaType: 'text' });
      const out = bot.transport.outbox.filter((o) => String(o.to || '').includes(who)).map((o) => o.text || (o.fileName ? '[file ' + o.fileName + ']' : '')).join('\n---\n');
      said.push('  > ' + body + '\n  < ' + out.replace(/\n/g, '\n    '));
      return out;
    };
    console.log(`\n${n}. ${title}`);
    let last = '';
    try {
      for (const l of lines) last = await say(l);
      for (let i = 0; i < 14; i++) {
        const a = answerFor(last, plan);
        if (!a) break;
        if (!/^(haan|nahi)$/.test(a)) questions++;
        last = await say(a);
      }
    } catch (e) {
      said.push('  !! ' + String(e && e.stack || e).slice(0, 300));
    }
    console.log(said.join('\n'));
    // Sent for approval: the bot's DSC-… requests filed during this case, as the portal would get them.
    const ds = require('../src/core/discountSetup');
    const reqs = [...ds.requests.values()].filter((q) => q.at >= t0);
    if (process.env.SHOW_REQ) console.log(JSON.stringify(reqs).slice(0, 1500));
    const made = reqs.flatMap((q) => (q.rules || [q.rule || q]).map((r) => { try { return ds.toPortal(r, q) || r; } catch (_) { return r; } }));
    console.log('  rules made: ' + JSON.stringify(made.map((r) => ({ type: r.rule_type, brand: r.brand, part: r.part_no, mode: r.discount_mode, value: r.discount_value, to: String(r.valid_to || '').slice(0, 10), dealer: r.dealer_id }))));
    expect(made, { said: said.join('\n'), questions, last });
    await say('cancel').catch(() => {});
  }
  const days = (r, d) => {
    if (!r.valid_to) return d === null;
    const left = (Date.parse(r.valid_to) - Date.now()) / 86400000;
    return d !== null && Math.abs(left - d) <= 2;
  };
  const one = (made) => made.length === 1 && made[0];

  // 1. Ronak / Rajeev, live 15 Dec: everything in one message, a ₹ sale price on a part.
  await play('one message: part + ₹ sale price + days', ['Goodwill Motors ke liye CT5W30SS50L ka discount set karna hai 30 din ke liye @13000'], (m, x) => {
    const r = one(m);
    ok('1: one rule, on the part, for 30 days', r && r.part_no === 'CT5W30SS50L' && days(r, 30), x.said);
    ok('1: the ₹13000 sale price kept (about 53.5% off ₹27,958, or ₹13000 itself)', r && (Math.abs(Number(r.discount_value) - 53.5) < 0.6 || Number(r.discount_value) === 13000 || Number(r.discount_value) === 14958), JSON.stringify(r));
    ok('1: no question asked that the message already answered', x.questions === 0, x.said);
  });
  // 2. GOODWILL, live: opened the form, then gave the whole rule in the next message.
  await play('form opened, then the whole rule in one reply', ['discount set krna hai', 'Goodwill Motors', 'CT5W30SS50L es item ko 13000 main sale krna hia 30 days ke liye'], (m, x) => {
    const r = one(m);
    ok('2: one rule on CT5W30SS50L for 30 days', r && r.part_no === 'CT5W30SS50L' && days(r, 30), x.said);
    ok('2: not asked "% ya ₹?" or the rate again', !/% ya ₹|kitna discount|kitne din/i.test(x.said.split('CT5W30SS50L es item')[1] || ''), x.said);
  });
  // 3. A brand rule, % and months, Hinglish.
  await play('brand % for a month', ['goodwill motors maruti pe 5% discount 1 mahine ke liye'], (m, x) => {
    const r = one(m);
    ok('3: MARUTI brand rule 5% about 30 days', r && /MARUTI/i.test(r.brand || '') && Number(r.discount_value) === 5 && (days(r, 30) || days(r, 31)), x.said);
  });
  // 4. Customer by number, then brand + %, then days.
  await play('customer by number, then brand %, then days', ['discount set karna hai 9811000777', 'bosch 8%', '15 din'], (m, x) => {
    const r = one(m);
    ok('4: BOSCH 8% for 15 days on GOODWILL', r && /BOSCH/i.test(r.brand || '') && Number(r.discount_value) === 8 && days(r, 15), x.said);
  });
  // 5. Rajeev's one-word answers, step by step.
  await play('step by step, one-word answers', ['discount lagana hai goodwill motors'], (m, x) => {
    const r = one(m);
    ok('5: a rule on CT5W30SS50L, 2%, 30 days', r && r.part_no === 'CT5W30SS50L' && Number(r.discount_value) === 2 && days(r, 30), x.said);
  }, { target: 'CT5W30SS50L', mode: '%', value: '2', days: '30' });
  // 6. Decimal %.
  await play('part + decimal % + days', ['16510M68K10 pe 53.50% goodwill motors ko 30 din'], (m, x) => {
    const r = one(m);
    ok('6: 16510M68K10 at 53.5% for 30 days', r && r.part_no === '16510M68K10' && Number(r.discount_value) === 53.5 && days(r, 30), x.said);
  });
  // 7. For ever.
  await play('brand % for ever', ['goodwill ko maruti brand 3% hamesha ke liye'], (m, x) => {
    const r = one(m);
    ok('7: MARUTI 3% with no end date', r && /MARUTI/i.test(r.brand || '') && Number(r.discount_value) === 3 && days(r, null), x.said);
  });
  // 8. English.
  await play('English', ['Set 10% discount on Bosch for Goodwill Motors for 2 weeks'], (m, x) => {
    const r = one(m);
    ok('8: BOSCH 10% for 14 days', r && /BOSCH/i.test(r.brand || '') && Number(r.discount_value) === 10 && days(r, 14), x.said);
  });
  // 9. Ronak, live: a part named, not numbered.
  await play('a part named, not numbered', ['goodwill motors abro engine flush pe 10% 30 din'], (m, x) => {
    const r = one(m);
    ok('9: the Abro part (picked from the list or found) at 10% for 30 days', r && r.part_no === 'ABRO-MF-500' && Number(r.discount_value) === 10 && days(r, 30), x.said);
  }, { target: '1' });
  // 10. Changed mind: cancel.
  await play('cancel half-way', ['discount set karna hai goodwill motors', 'cancel'], (m, x) => {
    ok('10: nothing made, and no discount question after cancel', m.length === 0 && !/% ya|brand wise|kitne time|kitna discount|bhejun\?/i.test(x.last || ''), x.said);
  });
  // 11. No days said: asked once, then answered.
  await play('days not said: asked, then answered', ['goodwill motors bosch 6%'], (m, x) => {
    const r = one(m);
    ok('11: BOSCH 6%, the days asked and taken (45)', r && /BOSCH/i.test(r.brand || '') && Number(r.discount_value) === 6 && days(r, 45), x.said);
  }, { days: '45' });
  // 12. Kalra, short slang.
  await play('short slang', ['kalra motors 16510M68K10 4% 1 month disc lga do'], (m, x) => {
    const r = one(m);
    ok('12: 16510M68K10 4% for Kalra about 30 days', r && r.part_no === '16510M68K10' && Number(r.discount_value) === 4 && (days(r, 30) || days(r, 31)), x.said);
  });

  console.log(`\n${pass} passed, ${fail} failed${failed.length ? '\n  failed: ' + failed.join(' | ') : ''}`);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
