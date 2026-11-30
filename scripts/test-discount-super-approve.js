'use strict';
// A discount OK on WhatsApp is approved on the Dealer Portal with the Super Admin login (founder, 28 Nov; live,
// DSC-IGWP: Prateek Sir's OK left rule 6190 PENDING "for the Super Admin"). Without the login: left PENDING, as before.
// Since 30 Nov an OK from Arun Sir is not the Super Admin's: the rule stays PENDING and Prateek Sir gets a DISC-n card
// (founder: "when arun sir approve the discount bot send that approval to prateek sir for super admin approval").
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-super-approve-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const CustomerBot = require('../src/bots/customerBot');
const Bot = CustomerBot.CustomerBot || CustomerBot;
const portal = require('../src/integrations/dealerPortal');
const discountSetup = require('../src/core/discountSetup');

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };

(async () => {
  const bot = Object.create(Bot.prototype);
  bot.key = 'customer';
  bot.discountCustomerPhone = async () => null;
  const reviewed = [];
  let approver = true;
  portal.hasApprover = () => approver;
  portal.approveDiscountRule = async (r) => { reviewed.push(r.rule_id); return { approved: true }; };
  portal.dealerIdForAccount = async () => ({ dealerId: 8895 });
  portal.listDiscountRules = async () => [];
  let status = 'PENDING';
  portal.createDiscountRule = async (body) => ({ rule_id: 6190, approval_status: status, rule_name: body.rule_name });
  portal.updateDiscountRule = async (id) => ({ rule_id: id, approval_status: 'PENDING' });
  require('../src/core/discountWatch').watch = () => {};
  const PRATEEK = '919000000111';
  const ARUN = '919000000555';
  require('../src/core/lossBilling').approvers = () => ({ [PRATEEK]: 'Prateek Sir' });
  require('../src/core/escalation').ensureWindow = async () => {};
  const cards = [];
  bot.transport = { sendText: async () => 'id' };
  bot.sendForApproval = async (to, text, id) => (cards.push({ to, text, id }), 'id');

  const req = { id: 'DSC-TEST', type: 'new', customer: 'Customer Testing', accountId: 8366, chatId: '917355374975@cloud', by: 'Shubham Maurya', okBy: 'Prateek Sir', okByPhone: PRATEEK, rule: { kind: 'brand', target: 'MAHINDRA', value: 5, ruleName: 'Customer Testing MAHINDRA 5%' } };
  const made = await bot.createDiscountFor(req);
  check('his own OK: written, then approved on the portal', made.ok && made.live === true && reviewed.join() === '6190', { made, reviewed });

  reviewed.length = 0;
  const ar = { ...req, id: 'DSC-ARUN', okBy: 'Arun Sir', okByPhone: ARUN };
  const madeA = await bot.createDiscountFor(ar);
  const card = cards.find((x) => x.to === PRATEEK);
  check("Arun Sir's OK: left PENDING, not approved by the bot", madeA.ok && madeA.live === false && reviewed.length === 0, { madeA, reviewed });
  check('...and Prateek Sir gets a Super Admin card', card && /^DISC-\d+$/.test(card.id) && /Approved by Arun Sir/.test(card.text) && /#6190/.test(card.text) && /MAHINDRA/.test(card.text) && /5%/.test(card.text) && ar._superCard === card.id, { cards, sc: ar._superCard });
  const pa = require('../src/core/portalApprovals');
  portal.reviewDiscountRule = async (id, d) => (reviewed.push('review:' + id + ':' + d), { approval_status: 'APPROVED' });
  const ans = await pa.decide(bot, { from: PRATEEK, body: 'OK ' + card.id });
  check('his OK on the card approves rule 6190 on the portal', reviewed.includes('review:6190:approve') && /approved on the Dealer Portal/.test(ans || ''), { ans, reviewed });
  const ans2 = await pa.decide(bot, { from: ARUN, body: 'OK ' + card.id });
  check("Arun Sir can't answer the Super Admin card", ans2 === null, ans2);

  approver = false;
  reviewed.length = 0;
  const made2 = await bot.createDiscountFor({ ...req, id: 'DSC-TEST2' });
  check('without the login: left PENDING, nothing approved', made2.ok && made2.live === false && reviewed.length === 0, { made2, reviewed });

  approver = true;
  status = 'APPROVED';
  const made3 = await bot.createDiscountFor({ ...req, id: 'DSC-TEST3' });
  check('already APPROVED: not approved again', made3.live === true && reviewed.length === 0, reviewed);

  status = 'PENDING';
  portal.approveDiscountRule = async () => ({ approved: false, why: 'Only Super Admins can review requests.' });
  const made4 = await bot.createDiscountFor({ ...req, id: 'DSC-TEST4' });
  check('a refusal: left PENDING for the Super Admin, still ok', made4.ok && made4.live === false, made4);

  // The change of an existing rule, on the OK.
  portal.approveDiscountRule = async (r) => { reviewed.push(r.rule_id); return { approved: true }; };
  reviewed.length = 0;
  portal.discountRules = async () => [{ rule_id: 6085, discount_value: 12, valid_from: '2026-11-01', rule_metadata: {} }];
  portal.listDiscountRules = async () => [{ rule_id: 6085, discount_value: 12, valid_from: '2026-11-01', rule_metadata: {} }];
  const ch = { id: 'DSC-CHG', type: 'change', ruleId: 6085, oldValue: 12, customer: 'Customer Testing', accountId: 8366, chatId: '917355374975@cloud', by: 'Shubham Maurya', rule: { kind: 'brand', target: 'MAHINDRA', value: 14 } };
  discountSetup.requests.set(ch.id, ch);
  ch.okByPhone = PRATEEK;
  const sent = await bot.discountToPortal(ch, 'Prateek Sir').catch((e) => ({ err: e.message }));
  check('a changed rule is approved on the portal too', sent.ok && sent.live === true && reviewed.includes(6085), { sent, reviewed });

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
