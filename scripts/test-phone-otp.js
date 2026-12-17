#!/usr/bin/env node
'use strict';
// THE CUSTOMER'S NUMBER PROVED WITH A CODE (founder, 5 Dec). An agent opening an account gives the customer's number;
// a 4-digit code goes there from the Whapi number and the agent types it back. A number the code cannot reach is a
// wrong number. Customers open no account for anyone else. Whapi, the portal and the AI reader are stubbed: nothing
// is sent anywhere.
//
//   node scripts/test-phone-otp.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-phone-otp-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
process.env.CREATION_TEAM_NUMBERS = '919000088001:Test Agent';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};
let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 400) : ''}`);
}

let now = Date.now();
Date.now = () => now;
const store = require('../src/store');
const logged = [];
const realLog = store.log;
store.log = (...a) => (logged.push(a.join(' ')), realLog.apply(store, a));
require('../src/core/replyReader').readFormReply = async () => null;
require('../src/integrations/dealerPortal').findDuplicate = async () => ({ dup: false });
const whapi = require('../src/integrations/whapi');
const sent = [];
const NOT_ON_WA = new Set();
let sendFails = null;
whapi.onWhatsApp = async (p) => !NOT_ON_WA.has(p);
whapi.sendDirect = async (to, text) => {
  if (sendFails) throw new Error(sendFails);
  sent.push({ to, text });
};
const code = () => (sent[sent.length - 1].text.match(/\*(\d{4})\*/) || [])[1];
const cc = require('../src/core/customerCreate');
const t = (en, hi) => hi || en;
const AGENT = '919000088001';
const msg = { from: AGENT };
const at = (chat) => cc.FIELDS[cc.pending(chat).idx].key;

(async () => {
  console.log('[1] An agent gives the customer number: a code goes there, and the right code verifies it');
  const C = AGENT + '@cloud';
  let r = cc.start(C, AGENT, t, {});
  check('the form asks whose account it is', /WhatsApp number/.test(r) && at(C) === 'phoneFor', r);
  r = await cc.answer(C, msg, '98765 00001', t);
  check('a code went to that number from Whapi', sent.length === 1 && sent[0].to === '919876500001' && /^\d{4}$/.test(code()), sent);
  check('...the customer is told it is for their Cartrends account', /Cartrends/.test(sent[0].text) && /sales agent/.test(sent[0].text));
  check('the agent is asked for the code, number shown', /98765 00001/.test(r.reply) && /code/.test(r.reply) && at(C) === 'phoneOtp', r.reply);
  const right = code();
  const wrong = right === '1111' ? '2222' : '1111';
  r = await cc.answer(C, msg, wrong, t);
  check('a wrong code: told, 2 tries left', /galat/.test(r.reply) && /2 try/.test(r.reply) && at(C) === 'phoneOtp', r.reply);
  r = await cc.answer(C, msg, `code ${right} hai`, t);
  const a = cc.pending(C).answers;
  check('the right code: verified, and the form goes on', /verify ho gaya/.test(r.reply) && a.phone === '919876500001' && a.phoneVerified && at(C) !== 'phoneOtp' && at(C) !== 'phoneFor', { r: r.reply, at: at(C) });
  check('the code is not kept on the form', !cc.pending(C).otp && !JSON.stringify(cc.pending(C)).includes(right));

  console.log('\n[2] A number not on WhatsApp is a wrong number');
  const C2 = '919000088001@c2';
  cc.start(C2, AGENT, t, {});
  NOT_ON_WA.add('919876500002');
  const before = sent.length;
  r = await cc.answer(C2, msg, '9876500002', t);
  check('the agent is told the number is wrong and asked for the right one', /galat/.test(r.reply) && /sahi WhatsApp number/.test(r.reply), r.reply);
  check('...nothing sent, the number not taken, still asking for it', sent.length === before && !cc.pending(C2).answers.phone && at(C2) === 'phoneFor');
  sendFails = 'HTTP 404 {"error":"Channel not found"}';
  r = await cc.answer(C2, msg, '9876500003', t);
  check('Whapi itself down (404 Channel not found, 5 Dec): "try again", NOT "wrong number"', /dobara/.test(r.reply) && !/galat/.test(r.reply) && at(C2) === 'phoneFor', r.reply);
  sendFails = 'Whapi HTTP 503';
  r = await cc.answer(C2, msg, '9876500003', t);
  check('Whapi down: "try again shortly", not "wrong number"', /dobara/.test(r.reply) && !/galat/.test(r.reply) && at(C2) === 'phoneFor', r.reply);
  sendFails = null;

  console.log('\n[3] Three wrong codes, an old code, "dobara bhejo"');
  r = await cc.answer(C2, msg, '9876500004', t);
  const first = code();
  const bad = first === '1111' ? '2222' : '1111';
  await cc.answer(C2, msg, bad, t);
  await cc.answer(C2, msg, bad, t);
  r = await cc.answer(C2, msg, 'dobara bhejo', t);
  check('"dobara bhejo" within a minute: asked to wait', /second ruk/.test(r.reply), r.reply);
  now += 61 * 1000;
  r = await cc.answer(C2, msg, bad, t);
  check('the third wrong code: a new code is sent', /3 baar galat/.test(r.reply) && code() !== undefined && sent[sent.length - 1].to === '919876500004', r.reply);
  r = await cc.answer(C2, msg, first, t);
  check('the first code no longer works', !/verify ho gaya/.test(r.reply), r.reply);
  now += 16 * 60 * 1000;
  const second = code();
  r = await cc.answer(C2, msg, second, t);
  check('after 15 minutes the code has run out: a new one is sent', /time nikal gaya/.test(r.reply), r.reply);
  now += 61 * 1000;
  r = await cc.answer(C2, msg, 'code nahi aaya', t);
  check('a fourth send is refused: asked for the right number', /3 code ja chuke/.test(r.reply) && at(C2) === 'phoneFor', r.reply);

  console.log('\n[4] A new number typed at the code step');
  const C3 = '919000088001@c3';
  cc.start(C3, AGENT, t, {});
  await cc.answer(C3, msg, '9876500005', t);
  r = await cc.answer(C3, msg, 'galat number tha, ye lo 98765 00006', t);
  check('the code goes to the new number', sent[sent.length - 1].to === '919876500006' && /98765 00006/.test(r.reply) && at(C3) === 'phoneOtp', r.reply);
  r = await cc.answer(C3, msg, 'kya karu', t);
  check('anything else: the code question again', /code yahan likhiye/.test(r.reply), r.reply);

  console.log('\n[5] Customers');
  const CUST = '919000077011';
  r = cc.start(CUST + '@cloud', CUST, t, { forSomeoneElse: true });
  check('a customer cannot open an account for someone else', !cc.pending(CUST + '@cloud') && /apne number se/.test(r), r);
  r = cc.start(CUST + '@cloud', CUST, t, {});
  check('their own account: no number, no code asked', cc.pending(CUST + '@cloud') && !['phoneFor', 'phoneOtp'].includes(at(CUST + '@cloud')) && cc.pending(CUST + '@cloud').answers.phone === CUST, at(CUST + '@cloud'));

  console.log('\n[7] Trying to break it (5 Dec)');
  const fresh = async (chat, num) => {
    cc.start(chat, AGENT, t, {});
    await cc.answer(chat, msg, num, t);
    return code();
  };
  let k = await fresh('919000088001@b1', '9876500011');
  now += 5 * 60 * 1000;
  r = await cc.answer('919000088001@b1', msg, k, t);
  check('the right code typed 5 minutes later is accepted (the form clock moving broke it)', /verify ho gaya/.test(r.reply), r.reply);
  for (const [said, how] of [[(c) => `${c.slice(0, 2)} ${c.slice(2)}`, '"48 21"'], [(c) => c.split('').join(' '), '"4 8 2 1"'], [(c) => c.replace(/\d/g, (d) => String.fromCharCode(0x0966 + Number(d))), 'Hindi digits'], [(c) => `Cartrends: aapka account verification code *${c}* hai.`, 'the customer\'s message forwarded'], [(c) => `code ${c} hai, number 98765 00012`, 'code with the number in the same message']]) {
    const chat = '919000088001@b' + how.length;
    k = await fresh(chat, '9876500012');
    now += 61 * 1000;
    r = await cc.answer(chat, msg, said(k), t);
    check(`code typed as ${how}: accepted`, /verify ho gaya/.test(r.reply), r.reply);
  }
  const B3 = '919000088001@b3';
  await fresh(B3, '9876500013');
  const n0 = sent.length;
  r = await cc.answer(B3, msg, '9876500013', t);
  check('the same number again within a minute: "wait", no new code', sent.length === n0 && /second ruk/.test(r.reply), r.reply);
  now += 61 * 1000;
  await cc.answer(B3, msg, '98765 00013', t);
  now += 61 * 1000;
  await cc.answer(B3, msg, 'dobara bhejo', t);
  now += 61 * 1000;
  r = await cc.answer(B3, msg, '9876500013', t);
  check('...and the 3-codes limit holds however the number is retyped', /3 code ja chuke/.test(r.reply) && sent.filter((s) => s.to === '919876500013').length === 3, r.reply);
  now += 61 * 1000;
  r = await cc.answer(B3, msg, '9876500013', t);
  check('...even typed again at the number question', /3 code ja chuke/.test(r.reply) && sent.filter((s) => s.to === '919876500013').length === 3, r.reply);
  const B4 = '919000088001@b4';
  await fresh(B4, '9876500014');
  r = await cc.answer(B4, msg, 'cancel', t);
  check('"cancel" at the code step closes the form', r && r.quit && !cc.pending(B4), r);
  check('the customer is told not to reply on that number', /reply na karein/.test(sent[sent.length - 1].text));
  const staff = require('../src/agent/staff');
  const B5 = '919000088001@b5';
  await fresh(B5, '9876500015');
  const takes = (body) => staff.takes({}, { chatId: B5, from: AGENT, body, mediaType: 'text' });
  // The staff AI switched on for this check only (no AI call is made: takes() only decides who reads it).
  const conf = require('../src/config');
  Object.assign(conf.agent, { staffEnabled: true, enabled: true });
  conf.gemini.apiKey = 'test-only';
  check('at the code step, the code goes to the form, not the staff AI', takes('4821') === false && takes('48 21') === false && takes('dobara bhejo') === false && takes('98765 00016') === false);
  check('...anything else still reaches the staff AI', takes('brake pad swift ka rate?') === true);
  conf.gemini.apiKey = '';

  console.log('\n[6] The code is never written to the logs');
  const codes = sent.map((s) => s.text.match(/\*(\d{4})\*/)[1]);
  const leak = logged.find((l) => codes.some((c) => new RegExp(`(?<!\\d)${c}(?!\\d)`).test(l)));
  check('no code in any log line', !leak, leak);

  console.log('\n[7] PHONE_OTP=off (founder, 8 Dec: "stop otp verification for now"): no code, the form goes on');
  const C7 = '919000088001@c7';
  const C8 = '919000088001@c8';
  cc.start(C8, AGENT, t, {});
  await cc.answer(C8, msg, '98765 00008', t);
  check('(a form already waiting at the code)', at(C8) === 'phoneOtp');
  process.env.PHONE_OTP = 'off';
  cc.start(C7, AGENT, t, {});
  const before7 = sent.length;
  r = await cc.answer(C7, msg, '98765 00007', t);
  check('off: no code sent, number taken, the next question asked', sent.length === before7 && cc.pending(C7).answers.phone === '919876500007' && at(C7) !== 'phoneOtp' && at(C7) !== 'phoneFor', { r: r.reply, at: at(C7) });
  r = await cc.answer(C8, msg, 'ok', t);
  check('off: the form waiting at the code goes on', at(C8) !== 'phoneOtp', { r: r && r.reply, at: at(C8) });
  delete process.env.PHONE_OTP;

  console.log('\n[portal] PORTAL_CUSTOMER_OTP=on (17 Dec): the Dealer Portal sends the OTP and checks it');
  const po = require('../src/core/phoneOtp');
  const calls = [];
  let reqFails = null;
  let verifyAnswer = (otp) => (otp === '482913' ? {} : Promise.reject(new Error('Dealer Portal POST /users/customer/otp/verify -> HTTP 400 {"detail":"Invalid OTP"}')));
  po.portal.request = async (p) => { calls.push(['request', p]); if (reqFails) throw new Error(reqFails); return { challengeId: 'ch-' + calls.length }; };
  po.portal.verify = async (p, ch, otp) => { calls.push(['verify', p, ch, otp]); return verifyAnswer(otp); };
  process.env.PHONE_OTP = 'off';
  process.env.PORTAL_CUSTOMER_OTP = 'on';
  const P = AGENT + '@portal';
  const sentBefore = sent.length;
  cc.start(P, AGENT, t, {});
  now += 120000;
  r = await cc.answer(P, msg, '98765 00011', t);
  check('on even with PHONE_OTP=off: the portal asked for an OTP to the 10-digit number', calls.length === 1 && calls[0][1] === '9876500011' && sent.length === sentBefore, calls);
  check('...the agent is asked for the portal OTP, number shown', /Dealer Portal se OTP/.test(r.reply) && /98765 00011/.test(r.reply) && at(P) === 'phoneOtp', r.reply);
  r = await cc.answer(P, msg, '111111', t);
  check('a wrong OTP: the portal said no, 2 tries left', /OTP galat/.test(r.reply) && /2 try/.test(r.reply) && at(P) === 'phoneOtp' && calls[1][2] === 'ch-1', { r: r.reply, calls });
  verifyAnswer = () => Promise.reject(new Error('Dealer Portal POST /users/customer/otp/verify -> HTTP 502 (portal down)'));
  r = await cc.answer(P, msg, '482913', t);
  check('the portal down at the check: not counted as wrong, asked to type it again', /check nahi ho paaya/.test(r.reply) && cc.pending(P).otp.wrong === 1, r.reply);
  verifyAnswer = (otp) => (otp === '482913' ? {} : Promise.reject(new Error('HTTP 400')));
  r = await cc.answer(P, msg, 'otp 482 913', t);
  const pa = cc.pending(P).answers;
  check('the right 6-digit OTP: verified by the portal, the next question asked as before', /verify ho gaya/.test(r.reply) && pa.phone === '919876500011' && pa.phoneVerified && /Dealer Portal/.test(pa.phoneVerified.by) && pa.phoneVerified.challengeId === 'ch-1' && at(P) !== 'phoneOtp', { r: r.reply, at: at(P) });
  const P2 = AGENT + '@portal2';
  cc.start(P2, AGENT, t, {});
  now += 120000;
  reqFails = 'Dealer Portal POST /users/customer/otp/request -> HTTP 502 (portal down)';
  r = await cc.answer(P2, msg, '98765 00012', t);
  check('the portal cannot send the OTP: told to try again later, no backend words', /OTP nahi ja paaya/.test(r.reply) && !/HTTP|502|portal down/i.test(r.reply) && at(P2) === 'phoneFor', { r: r.reply, at: at(P2) });
  reqFails = null;
  now += 120000;
  r = await cc.answer(P2, msg, '98765 00012', t);
  check('...the number again once it works: OTP asked', at(P2) === 'phoneOtp' && /Dealer Portal se OTP/.test(r.reply), r.reply);
  now += 120000;
  r = await cc.answer(P2, msg, 'dobara bhejo', t);
  check('"dobara bhejo": a new OTP from the portal', /Naya OTP bheja/.test(r.reply) && calls.filter((c) => c[0] === 'request' && c[1] === '9876500012').length === 3, { r: r.reply, calls });
  delete process.env.PORTAL_CUSTOMER_OTP;
  delete process.env.PHONE_OTP;
  check('off by default', po.portalOn() === false);

  console.log(`\n${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
