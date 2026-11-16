'use strict';
// One discount rule per brand or part (founder, 16 Nov; live, DSC-PC12: Ronak's "naya" MARUTI 14% for Auto Master, who
// has MARUTI 12% as rule 6085 — approved, then refused by the portal three times, and the admins told to check PIN).
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-same-rule-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const CustomerBot = require('../src/bots/customerBot');
const Bot = CustomerBot.CustomerBot || CustomerBot;
const discountSetup = require('../src/core/discountSetup');
const portal = require('../src/integrations/dealerPortal');
const pq = require('../src/core/portalQueue');

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };
const t = (en, hi) => hi || en;
const rule6085 = { id: 6085, name: 'Auto Master MARUTI 12% (by Ronak)', type: 'BRAND', brand: 'MARUTI', partNo: null, value: 12, mode: 'PERCENT' };

(async () => {
  const bot = Object.create(Bot.prototype);
  bot.key = 'customer';
  const asked = [];
  bot.askDiscount = async (m, text) => { asked.push(text); return true; };
  const changes = [];
  bot.sendDiscountChange = async (m, st) => { changes.push({ rule: st.rule && st.rule.id, value: st.draft.value }); return true; };

  // The match itself.
  check('MARUTI brand rule found for a new MARUTI rule', bot.sameRuleOf({ rules: [rule6085] }, { kind: 'brand', target: 'maruti' }) === rule6085);
  check('...not for another brand', bot.sameRuleOf({ rules: [rule6085] }, { kind: 'brand', target: 'HYUNDAI' }) === null);
  check('...not for a part', bot.sameRuleOf({ rules: [rule6085] }, { kind: 'part', target: 'MARUTI' }) === null);
  check('...a flat-amount rule is not offered', bot.sameRuleOf({ rules: [{ ...rule6085, mode: 'FLAT' }] }, { kind: 'brand', target: 'MARUTI' }) === null);

  // The form: brand chosen, asked for the % -> told, and it becomes a change.
  portal._setMockBrands(['MARUTI', 'HYUNDAI']);
  const chatId = '919217030415@cloud';
  const m = { chatId, from: '919217030415', body: 'maruti' };
  discountSetup.save(chatId, { step: 'target', customer: 'Auto Master', accountId: 50, dealerId: 498, rules: [rule6085], draft: { kind: 'brand' }, setBy: 'Ronak' });
  await bot.answerDiscount(m, 'maruti', async () => true, t);
  const st = discountSetup.get(chatId);
  check('"maruti" for a new rule: the agent is told the 12% rule is there', /pehle se 12% ka rule hai/.test(asked[asked.length - 1] || ''), asked);
  check('...and asked the new %', /Naya discount %\?/.test(asked[asked.length - 1] || ''));
  check('...the form now changes rule 6085', st && st.step === 'changeValue' && st.rule && st.rule.id === 6085, st && { step: st.step, rule: st.rule && st.rule.id });
  await bot.answerDiscount({ ...m, body: '14%' }, '14%', async () => true, t);
  check('"14%" sends the change 12% -> 14% on rule 6085', changes.length === 1 && changes[0].rule === 6085 && changes[0].value === 14, changes);

  // Another brand: a new rule, as before.
  asked.length = 0;
  discountSetup.save(chatId, { step: 'target', customer: 'Auto Master', accountId: 50, dealerId: 498, rules: [rule6085], draft: { kind: 'brand' }, setBy: 'Ronak' });
  await bot.answerDiscount({ ...m, body: 'hyundai' }, 'hyundai', async () => true, t);
  check('HYUNDAI is still a new rule', discountSetup.get(chatId).step === 'value' && !discountSetup.get(chatId).rule && /kitna discount/.test(asked[0] || ''), asked);
  discountSetup.cancel(chatId);

  // Approved, and the portal says a rule is there: that rule is changed, not retried.
  const req = { id: 'DSC-TEST', type: 'new', customer: 'Auto Master', accountId: 50, dealerId: 498, rule: { kind: 'brand', target: 'MARUTI', value: 14 }, by: 'Ronak' };
  bot.createDiscountFor = async () => ({ ok: false, why: 'a discount rule for this already exists', conflict: true });
  const portalRule = { rule_id: 6085, rule_type: 'BRAND', brand: 'MARUTI', dealer_id: 498, discount_mode: 'PERCENT', discount_value: 12, approval_status: 'APPROVED', valid_from: '2026-11-13T00:00:00', rule_metadata: {} };
  portal.listDiscountRules = async () => [portalRule];
  const puts = [];
  portal.updateDiscountRule = async (id, body) => { puts.push({ id, value: body.discount_value }); return { ...portalRule, discount_value: body.discount_value, approval_status: 'PENDING' }; };
  const sent = await bot.discountToPortal(req, 'Arun Sir');
  check('the portal refusal changes rule 6085 to 14%', sent.ok && puts.length === 1 && puts[0].id === 6085 && puts[0].value === 14, { sent, puts });

  // The admins' line: what the portal said, and no state/PIN for a discount.
  const sentTo = [];
  const fakeBot = { transport: { sendText: async (p, x) => sentTo.push(x), sendToChat: async () => null } };
  require('../src/config').adminNumbers = ['919999999999'];
  await pq._tellRefused(fakeBot, { kind: 'discountWrite', label: 'DSC-X', tries: 3, lastWhy: 'a discount rule for this already exists', chatId: 'wag-1@whapi' });
  check('a discount refusal says why, with no state/PIN line', /The portal says: a discount rule for this already exists/.test(sentTo[0] || '') && !/PIN/.test(sentTo[0] || ''), sentTo);
  sentTo.length = 0;
  await pq._tellRefused(fakeBot, { kind: 'accountCreate', label: 'WA-X', tries: 3, chatId: 'wag-1@whapi' });
  check('an account refusal still asks to check state, PIN, phone, email', /state, PIN, phone, email/.test(sentTo[0] || ''), sentTo);

  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
