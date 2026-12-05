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

const hash = (form, code) => crypto.createHash('sha256').update(`${form.chatId}|${form.at}|${String(code).trim()}`).digest('hex');
const last4 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const shown = (p) => {
  const d = last4(p);
  return d.length === 10 ? `${d.slice(0, 5)} ${d.slice(5)}` : d;
};

const customerText = (code) =>
  `Cartrends: aapka account verification code *${code}* hai.\n\nYe code apne Cartrends sales agent ko bataiye. Agar aapne Cartrends account nahi maanga hai, to is message ko ignore karein.`;

// The question at the code step, as the agent sees it.
function ask(form) {
  const to = form.otp && form.otp.to ? shown(form.otp.to) : 'customer';
  return `Customer ke WhatsApp (${to}) pe 4 digit code bheja hai — unse poochkar code yahan likhiye.\n(Code nahi mila to "dobara bhejo" likhiye.)`;
}

const wrongNumber = (phone) => `${shown(phone)} pe WhatsApp code nahi ja paaya — ye number galat lag raha hai. Customer ka sahi WhatsApp number bhejiye (10 digit).`;

// Send a code to `phone`. -> { sent } | { wrong } | { down } | { tooMany } | { wait: seconds }
async function send(form, phone, { whapi = require('../integrations/whapi') } = {}) {
  const now = Date.now();
  const o = form.otp && form.otp.to === phone ? form.otp : { to: phone, sends: 0, wrong: 0 };
  if (o.sends >= MAX_SENDS) return { tooMany: true };
  if (o.sentAt && now - o.sentAt < GAP_MS) return { wait: Math.ceil((GAP_MS - (now - o.sentAt)) / 1000) };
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
    // Refused for the number itself (4xx): a wrong number. Anything else: our side, try again.
    return /HTTP 4\d\d/.test(why) && !/HTTP 4(01|03|29)/.test(why) ? { wrong: true } : { down: true };
  }
  form.otp = { to: phone, hash: hash(form, code), sentAt: now, expires: now + VALID_MS, sends: o.sends + 1, wrong: 0 };
  store.log('create', `${form.chatId}: account code sent to ${phone} (send ${form.otp.sends}/${MAX_SENDS})`);
  return { sent: true };
}

// What the agent typed. -> { ok } | { wrong, left } | { expired } | { locked } | null (no code in it)
function check(form, said) {
  const o = form.otp;
  if (!o) return null;
  const m = String(said || '').match(/(?<!\d)(\d{4})(?!\d)/);
  if (!m) return null;
  if (o.wrong >= MAX_WRONG) return { locked: true };
  if (Date.now() > o.expires) return { expired: true };
  if (hash(form, m[1]) !== o.hash) {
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

// "dobara bhejo", "code nahi aaya", "resend"
const RESEND = /\b(dobara|dubara|phir\s*se|fir\s*se|resend|re-?send|again|naya\s*code|new\s*code)\b|nahi\s*(aaya|aya|mila)|nhi\s*(aaya|aya|mila)|not\s*(received|come|got)/i;

module.exports = { send, check, ask, wrongNumber, customerText, RESEND, VALID_MS, MAX_SENDS, MAX_WRONG, _hash: hash };
