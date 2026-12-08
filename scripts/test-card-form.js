#!/usr/bin/env node
'use strict';
// A VISITING CARD OR SHOP BOARD FILLS THE ACCOUNT FORM (founder, 10 Nov: "if customer/agent send visting card/ shop
// board bot extract all data which is required to fill the form"). The photo reader is stubbed with what a card
// would give; no real AI call, nothing sent, no portal.
//
//   npm run test:card-form
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-card-form-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN', 'CREATION_TEAM_NUMBERS']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};
let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}
const ai = require('../src/core/ai');
let CARD = null;
let reads = 0;
ai.readContactCard = async () => (reads++, CARD);
require('../src/core/replyReader').readFormReply = async () => null;
const cc = require('../src/core/customerCreate');
const t = (en, hi) => hi || en;
const photo = { mediaBase64: 'aGVsbG8=', mediaMime: 'image/jpeg', mediaType: 'image', from: '919000077001' };

(async () => {
  console.log('[1] A customer opening their own account sends a visiting card at the GST step');
  const CHAT = '919000077001@cloud';
  cc.start(CHAT, '919000077001', t, {});
  CARD = { kind: 'visiting_card', firmName: 'Sharma Auto Parts', contactPerson: 'Rakesh Sharma', mobiles: ['+91 98765 43210', '011-2345678'], email: 'SharmaAuto@gmail.com', address: 'Shop 12, Main Market, Karol Bagh', city: 'New Delhi', state: 'Delhi', pin: '110005', gstin: '' };
  let r = await cc.answer(CHAT, photo, '', t);
  console.log((r && r.reply ? r.reply : '').split('\n').map((l) => '      | ' + l).join('\n'));
  const a = cc.pending(CHAT).answers;
  check('the card is read and its details shown, with "Sahi hai?"', reads === 1 && /card se ye details li hain/.test(r.reply) && /Sahi hai\? \(haan \/ nahi\)/.test(r.reply), r);
  check('...firm, person, mobile (10 digits, the mobile not the landline), email, address, city, state, PIN', a.name === 'Sharma Auto Parts' && a.contactPerson === 'Rakesh Sharma' && a.contactPhone === '9876543210' && a.email === 'sharmaauto@gmail.com' && a.city === 'New Delhi' && a.pin === '110005', a);
  r = await cc.answer(CHAT, { from: '919000077001' }, 'haan', t);
  check('"haan": kept, and the GST number is still asked (it has none on the card)', /GST number/.test(r.reply) && cc.pending(CHAT).answers.name === 'Sharma Auto Parts', r.reply);

  console.log('\n[2] "nahi": the card\'s details go, asked one by one');
  const C2 = '919000077002@cloud';
  cc.start(C2, '919000077002', t, {});
  await cc.answer(C2, { ...photo, from: '919000077002' }, '', t);
  r = await cc.answer(C2, { from: '919000077002' }, 'nahi galat hai', t);
  check('taken out again', cc.pending(C2).answers.name === undefined && cc.pending(C2).answers.contactPhone === undefined && /GST number/.test(r.reply), cc.pending(C2).answers);

  console.log('\n[3] Not a card');
  const C3 = '919000077003@cloud';
  cc.start(C3, '919000077003', t, {});
  CARD = { kind: 'other' };
  r = await cc.answer(C3, { ...photo, from: '919000077003' }, '', t);
  check('a photo of a part: nothing filled, the form left as it was', !cc.pending(C3).cardCheck && cc.pending(C3).answers.name === undefined, r);

  console.log('\n[4] Never over what is there, never a bad value');
  const form = { answers: { name: 'From GST Pvt Ltd' }, fromGst: ['name'] };
  const f = cc._fromCard(form, { kind: 'visiting_card', firmName: 'Other Name', mobiles: ['12345'], email: 'not-an-email', pin: '0110' });
  check('the GST name stays; a short number, a bad email and a bad PIN are left out', form.answers.name === 'From GST Pvt Ltd' && Object.keys(f.filled).length === 0, f);

  console.log("\n[5] A card of an existing customer (its mobile is on the portal)");
  const portal = require('../src/integrations/dealerPortal');
  portal.findDuplicate = async ({ phone }) => (phone === '919876543210' ? { dup: true, field: 'phone', name: 'Sharma Auto Parts', unchecked: [] } : { dup: false, unchecked: [] });
  CARD = { kind: 'visiting_card', firmName: 'Sharma Auto Parts', contactPerson: 'Rakesh Sharma', mobiles: ['9876543210'], city: 'New Delhi' };
  const config = require('../src/config');
  config.creation.team['919000077099'] = 'Alam';
  const AG = '919000077099@cloud';
  cc.start(AG, '919000077099', t, {});
  r = await cc.answer(AG, { ...photo, from: '919000077099' }, '', t);
  check('our agent: told whose it is, and the form closes', r.closed === true && /Sharma Auto Parts pehle se hamara customer hai/.test(r.reply) && /9876543210/.test(r.reply) && !cc.pending(AG), r);
  const C5 = '919000077005@cloud';
  cc.start(C5, '919000077005', t, {});
  r = await cc.answer(C5, { ...photo, from: '919000077005' }, '', t);
  check('a customer: the number is left out, not whose it is', !/Sharma Auto Parts pehle se/.test(r.reply) && /Card ka phone number pehle se kisi account pe registered hai/.test(r.reply) && cc.pending(C5).answers.contactPhone === undefined && cc.pending(C5).answers.name === 'Sharma Auto Parts', r.reply);
  check('...said before "Sahi hai?"', /registered hai, isliye nahi liya\.\)\n\nSahi hai\?/.test(r.reply), r.reply);

  console.log('\n[6] The answer to the question asked, sent as a photo (founder, 8 Dec; live, Anil Kumar Sahani: the email as a photo)');
  CARD = { kind: 'other' };
  let ANSWER = null;
  let asked = null;
  ai.readAnswerPhoto = async (b64, mime, o) => ((asked = o), ANSWER);
  const C6 = '919000077006@cloud';
  cc.start(C6, '919000077006', t, {});
  const toEmail = () => {
    const f = cc.pending(C6);
    f.idx = cc.FIELDS.findIndex((x) => x.key === 'email');
  };
  toEmail();
  ANSWER = { found: true, value: 'Dheeraj727221@gmail.com' };
  r = await cc.answer(C6, { ...photo, from: '919000077006' }, '', t);
  check('the email is read off the photo and taken, the next question asked', cc.pending(C6).answers.email === 'dheeraj727221@gmail.com' && /Photo se liya: Dheeraj727221@gmail.com/.test(r.reply) && cc.FIELDS[cc.pending(C6).idx].key !== 'email', { r: r && r.reply, a: cc.pending(C6).answers });
  check('...the reader was asked our question', asked && /email/i.test(asked.question + asked.wants), asked);
  delete cc.pending(C6).answers.email;
  toEmail();
  ANSWER = { found: false, value: '' };
  r = await cc.answer(C6, { ...photo, from: '919000077006' }, '', t);
  check('not in the photo: told so, asked to type it, still at email, photo kept', /photo mein email nahi mila/i.test(r.reply) && cc.FIELDS[cc.pending(C6).idx].key === 'email' && (cc.pending(C6)._extra || []).length === 1, { r: r && r.reply });
  ANSWER = { found: true, value: 'not an email' };
  r = await cc.answer(C6, { ...photo, from: '919000077006' }, '', t);
  check('a value that fails the field check is not taken', cc.pending(C6).answers.email === undefined && cc.FIELDS[cc.pending(C6).idx].key === 'email', { r: r && r.reply });
  ANSWER = null;
  r = await cc.answer(C6, { ...photo, from: '919000077006' }, '', t);
  check('no AI answer at all: as before (passed on)', r === null && cc.FIELDS[cc.pending(C6).idx].key === 'email', r);

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
