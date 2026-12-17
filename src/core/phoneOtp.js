'use strict';
// THE CUSTOMER'S NUMBER, PROVED WITH A CODE (founder, 5 Dec: "when agent give customer number while customer creation
// bot send any unique number to his number and ... agent has to write in customer creation form to verify the number
// like otp"). The code goes from the Whapi number (any WhatsApp number, no template); the agent asks the customer and
// types it. A number the code cannot reach is a wrong number — the agent is told so and asked for the right one.
// Never an exception: no code, no account (founder: no waiver).
//
// The code itself is never logged, shown on the dashboard or sent to the agent: only its hash is kept on the form.
const crypto = require('crypto');
const store = require('../store');

const VALID_MS = 15 * 60 * 1000;
const MAX_SENDS = 3;
const GAP_MS = 60 * 1000;
const MAX_WRONG = 3;

// THE DEALER PORTAL'S OWN OTP (founder, 17 Dec: "can agent ask for otp(from dealer portal) when he enter customer number
// and after getting correct otp bot ask next question like before"). The portal now asks for an OTP before it makes a
// customer: POST /users/customer/otp/request {phone} sends it (SMS from the portal) and gives a challenge_id; POST
// /users/customer/otp/verify {challenge_id, phone, otp} checks it. With PORTAL_CUSTOMER_OTP=on the code step below uses
// the portal's OTP instead of our own WhatsApp code; everything else in the form is as before. OFF until the portal's
// OTP works (17 Dec: otp/request answered 502 every time, from the bot and from the portal screen).
// Field names in the answers are not known yet: challenge_id is looked for anywhere in the answer.
const portalOn = () => String(process.env.PORTAL_CUSTOMER_OTP || 'off').trim().toLowerCase() === 'on';
const findKey = (o, k, d = 0) => {
  if (!o || typeof o !== 'object' || d > 4) return undefined;
  if (o[k] != null) return o[k];
  for (const v of Object.values(o)) {
    const x = findKey(v, k, d + 1);
    if (x != null) return x;
  }
  return undefined;
};
const portal = {
  // -> { challengeId } ; throws with the portal's words on a refusal
  async request(phone10) {
    const d = await require('../integrations/dealerPortal')._api('POST', '/users/customer/otp/request', { phone: phone10 }, false, 'admin', 30000);
    const id = findKey(d, 'challenge_id') || findKey(d, 'challengeId');
    if (id == null) throw new Error('otp/request gave no challenge_id: ' + JSON.stringify(d).slice(0, 200));
    return { challengeId: id, raw: d };
  },
  // -> true ; throws on a refusal (wrong / expired code, or the portal down)
  async verify(phone10, challengeId, otp) {
    const d = await require('../integrations/dealerPortal')._api('POST', '/users/customer/otp/verify', { challenge_id: challengeId, phone: phone10, otp: String(otp) }, false, 'admin', 30000);
    if (d && (d.success === false || d.verified === false)) throw new Error('HTTP 400 ' + JSON.stringify(d).slice(0, 200));
    return { raw: d };
  },
};
// A refusal that is about the code, not the portal being down.
const codeRefused = (why) => /\bHTTP (400|401|403|404|409|410|422)\b/.test(why) && !/refused by Cloudflare/i.test(why);

// Salted per code. NOT form.at: the form's clock moves on every message, so a code typed even a second later never
// matched (found 5 Dec, the day it went live, before any agent used it).
const hash = (salt, code) => crypto.createHash('sha256').update(`${salt}|${String(code).trim()}`).digest('hex');
const last4 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const shown = (p) => {
  const d = last4(p);
  return d.length === 10 ? `${d.slice(0, 5)} ${d.slice(5)}` : d;
};

const customerText = (code) =>
  `Cartrends: aapka account verification code *${code}* hai.\n\nYe code apne Cartrends sales agent ko bataiye (is number pe reply na karein). Agar aapne Cartrends account nahi maanga hai, to is message ko ignore karein.`;

// The question at the code step, as the agent sees it.
function ask(form) {
  if ((form.otp && form.otp.portal) || (!form.otp && portalOn())) {
    const to = form.otp && form.otp.to ? shown(form.otp.to) : 'customer';
    return `Customer ke mobile (${to}) pe Cartrends Dealer Portal se OTP gaya hai — unse poochkar OTP yahan likhiye.\n(OTP nahi mila to "dobara bhejo" likhiye.)`;
  }
  const to = form.otp && form.otp.to ? shown(form.otp.to) : 'customer';
  return `Customer ke WhatsApp (${to}) pe 4 digit code bheja hai — unse poochkar code yahan likhiye.\n(Code nahi mila to "dobara bhejo" likhiye.)`;
}

const wrongNumber = (phone) => `${shown(phone)} pe WhatsApp code nahi ja paaya — ye number galat lag raha hai. Customer ka sahi WhatsApp number bhejiye (10 digit).`;

// Send a code to `phone`. -> { sent } | { wrong } | { down } | { tooMany } | { wait: seconds }
async function send(form, phone, { whapi = require('../integrations/whapi') } = {}) {
  const now = Date.now();
  // Kept per number on the form, not on the code: typing the same number again must not start the count afresh.
  const sends = (form.otpSends = form.otpSends || {});
  const o = sends[phone] || { n: 0, at: 0 };
  if (o.n >= MAX_SENDS) return { tooMany: true };
  if (o.at && now - o.at < GAP_MS) return { wait: Math.ceil((GAP_MS - (now - o.at)) / 1000) };
  if (portalOn()) {
    let got;
    try {
      got = await module.exports.portal.request(last4(phone));
    } catch (e) {
      const why = String((e && e.message) || e);
      store.log('create', `${form.chatId}: portal OTP to ${phone} not sent: ${why.slice(0, 160)}`);
      if (/\bHTTP 429\b/.test(why)) return { wait: 60 };
      // The portal refusing the number itself (422 on the phone) is a wrong number; anything else is the portal.
      if (/\bHTTP (400|422)\b/.test(why) && /phone|mobile|number/i.test(why)) return { wrong: true };
      return { down: true };
    }
    sends[phone] = { n: o.n + 1, at: now };
    form.otp = { to: phone, portal: true, challengeId: got.challengeId, sentAt: now, expires: now + VALID_MS, sends: o.n + 1, wrong: 0 };
    store.log('create', `${form.chatId}: portal OTP sent to ${phone} (send ${form.otp.sends}/${MAX_SENDS})`);
    return { sent: true };
  }
  const on = await whapi.onWhatsApp(phone).catch(() => null);
  if (on === false) {
    store.log('create', `${form.chatId}: ${phone} is not on WhatsApp — the agent is told the number is wrong`);
    return { wrong: true };
  }
  const code = String(crypto.randomInt(1000, 10000));
  try {
    await whapi.sendDirect(phone, customerText(code));
  } catch (e) {
    const why = String((e && e.message) || e);
    store.log('create', `${form.chatId}: account code to ${phone} not sent: ${why.slice(0, 120)}`);
    // A refused send is OUR side (5 Dec: Whapi answered every call "Channel not found", HTTP 404, while its channel was
    // down — read as a number error, every agent would have been told every number was wrong). Only the WhatsApp
    // check above says a number is wrong.
    return { down: true };
  }
  const salt = crypto.randomBytes(8).toString('hex');
  sends[phone] = { n: o.n + 1, at: now };
  form.otp = { to: phone, salt, hash: hash(salt, code), sentAt: now, expires: now + VALID_MS, sends: o.n + 1, wrong: 0 };
  store.log('create', `${form.chatId}: account code sent to ${phone} (send ${form.otp.sends}/${MAX_SENDS})`);
  return { sent: true };
}

// The 4 digits in what the agent typed: "4821", "48 21", "4 8 2 1", "४८२१". -> [text, code] | null
function codeIn(said, digits = 4) {
  const s = String(said || '').replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966));
  // The portal's OTP: 4 to 8 digits, its length not known yet.
  if (digits === 'any') {
    const any = s.match(/(?<!\d)(\d{4,8})(?!\d)/);
    if (any) return any;
    const sp = s.match(/(?<!\d[ -]?)(\d(?:[ -]?\d){3,7})(?![ -]?\d)/);
    return sp ? [sp[0], sp[1].replace(/\D/g, '')] : null;
  }
  const one = s.match(/(?<!\d)(\d{4})(?!\d)/);
  if (one) return one;
  const spaced = s.match(/(?<!\d[ -]?)(\d(?:[ -]?\d){3})(?![ -]?\d)/);
  return spaced ? [spaced[0], spaced[1].replace(/\D/g, '')] : null;
}

// What the agent typed. ->{ ok } | { wrong, left } | { expired } | { locked } | null (no code in it)
async function check(form, said) {
  const o = form.otp;
  if (!o) return null;
  if (o.portal) return checkPortal(form, said);
  const m = codeIn(said);
  if (!m) return null;
  if (o.wrong >= MAX_WRONG) return { locked: true };
  if (Date.now() > o.expires) return { expired: true };
  if (hash(o.salt, m[1]) !== o.hash) {
    o.wrong += 1;
    store.log('create', `${form.chatId}: wrong account code (${o.wrong}/${MAX_WRONG})`);
    return o.wrong >= MAX_WRONG ? { locked: true } : { wrong: true, left: MAX_WRONG - o.wrong };
  }
  form.answers.phoneVerified = { at: Date.now(), by: 'code on WhatsApp' };
  form.answers.phoneOtp = 'verified';
  delete form.otp;
  store.log('create', `${form.chatId}: customer number ${o.to} verified with the code`);
  return { ok: true };
}

// The portal's OTP, checked by the portal. Same answers as check().
async function checkPortal(form, said) {
  const o = form.otp;
  const m = codeIn(said, 'any');
  if (!m) return null;
  if (o.wrong >= MAX_WRONG) return { locked: true };
  try {
    await module.exports.portal.verify(last4(o.to), o.challengeId, m[1]);
  } catch (e) {
    const why = String((e && e.message) || e);
    if (!codeRefused(why)) {
      store.log('create', `${form.chatId}: portal OTP check failed (portal): ${why.slice(0, 160)}`);
      return { down: true };
    }
    if (/expire/i.test(why)) return { expired: true };
    o.wrong += 1;
    store.log('create', `${form.chatId}: wrong portal OTP (${o.wrong}/${MAX_WRONG})`);
    return o.wrong >= MAX_WRONG ? { locked: true } : { wrong: true, left: MAX_WRONG - o.wrong };
  }
  form.answers.phoneVerified = { at: Date.now(), by: 'OTP from the Dealer Portal', challengeId: o.challengeId };
  form.answers.phoneOtp = 'verified';
  delete form.otp;
  store.log('create', `${form.chatId}: customer number ${o.to} verified with the portal OTP`);
  return { ok: true };
}

// "dobara bhejo", "code nahi aaya", "resend"
const RESEND = /\b(dobara|dubara|phir\s*se|fir\s*se|resend|re-?send|again|naya\s*code|new\s*code)\b|nahi\s*(aaya|aya|mila)|nhi\s*(aaya|aya|mila)|not\s*(received|come|got)/i;

module.exports = { portal, portalOn, codeIn, send, check, ask, wrongNumber, customerText, RESEND, VALID_MS, MAX_SENDS, MAX_WRONG, _hash: hash };
