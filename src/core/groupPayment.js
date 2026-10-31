'use strict';
// A PAYMENT PHOTO IN A STAFF GROUP, AND WHOSE IT IS (founder, 31 Oct: "if in
// any group beside of customer group any payment image come and sales agent
// give name of customer bot search the about the customer and confirm about
// customer information by replying on that msg and also if multiple customer
// found ask to confirm the customer to that agent, by replying on that msg").
//
// In a group that is not one customer's (core/groupCustomer), a staff
// member's photo that reads as a payment is held here. The customer comes
// from its caption or the agent's next words — a name or a mobile number:
//   * one customer: their details, quoted on the photo, and "sahi hai?";
//     a yes sends the photo to the collection group (customerBot
//     sendPaymentToAccounts);
//   * several: a numbered list, quoted on the photo; their number is the
//     customer, and it is sent;
//   * none: they are asked again.
// Held in memory for two hours: the photo itself is too big for state.json.
const WAIT_MS = 2 * 60 * 60 * 1000;
// The agent's words count as the answer this long after the photo or the
// bot's last question — unless they swipe-reply to it, which always counts.
const ANSWER_MS = 30 * 60 * 1000;

const held = new Map(); // group chat id -> { photoId, from, at, askedAt, photo, caption, ocr, stage, options, customer }

function get(chatId) {
  const h = held.get(chatId);
  if (h && Date.now() - h.at > WAIT_MS) {
    held.delete(chatId);
    return null;
  }
  return h || null;
}
function hold(chatId, rec) {
  held.set(chatId, { stage: 'name', options: null, customer: null, askedAt: Date.now(), ...rec, at: Date.now() });
  return held.get(chatId);
}
function update(chatId, patch) {
  const h = get(chatId);
  if (h) Object.assign(h, patch, { askedAt: Date.now() });
  return h;
}
const drop = (chatId) => held.delete(chatId);

// Is this message the agent's answer about the held photo? A swipe-reply to
// the photo (or to the bot's question on it) always is; otherwise only the
// same person, soon after, in a few words.
function isAnswer(h, m, ourIds = []) {
  if (!h || m.hasMedia) return false;
  const text = String(m.body || '').trim();
  if (!text) return false;
  if (m.contextId && (m.contextId === h.photoId || ourIds.includes(m.contextId))) return true;
  const same = String(m.from || '').replace(/\D/g, '').slice(-10) === String(h.from || '').replace(/\D/g, '').slice(-10);
  return same && Date.now() - (h.askedAt || h.at) < ANSWER_MS && text.split(/\s+/).length <= 8;
}

const YES = /^(haan|han|ha|haa|hn|yes|y|ok|okay|ji|haan\s*ji|sahi|sahi\s*hai|correct|theek|thik)\b/i;
const NO = /^(nahi|nhi|nai|no|n|galat|wrong|ye\s*nahi|dusra)\b/i;
const CANCEL = /^(cancel|chhodo|chodo|rehne\s*do|stop)\b/i;

const rs = (n) => 'Rs ' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const phoneOf = (p) => {
  const ten = String(p || '').replace(/\D/g, '').slice(-10);
  return ten.length === 10 ? '+91 ' + ten : null;
};

// What the photo says, in one line ("UPI Rs 5,000 · UTR 4123…").
function photoLine(ocr) {
  if (!ocr) return null;
  const kind = { cheque: 'Cheque', upi: 'UPI', bank: 'Bank transfer' }[ocr.kind] || 'Payment';
  return [kind + (ocr.amount != null ? ' ' + rs(ocr.amount) : ''), ocr.number ? (ocr.kind === 'cheque' ? 'cheque no. ' : 'ref ') + ocr.number : null, ocr.bank].filter(Boolean).join(' · ');
}

// The customer, for the agent to confirm. `info`: { agent, due }.
function confirmText(customer, info, ocr) {
  return [
    '🧾 *Payment photo — customer check*',
    `Customer: *${customer.name}*${customer.accountId ? ` (account ${customer.accountId})` : ''}`,
    phoneOf(customer.phone) ? `Mobile: ${phoneOf(customer.phone)}` : null,
    info && info.agent ? `Agent: ${info.agent}` : null,
    info && info.due != null ? `Due on portal: ${rs(info.due)}` : null,
    photoLine(ocr) ? `Photo: ${photoLine(ocr)}` : null,
    '',
    'Sahi customer hai? (haan / nahi)',
  ]
    .filter((x) => x !== null)
    .join('\n');
}

function optionsText(asked, options) {
  return [
    `🧾 "${asked}" naam ke ${options.length} customer mile — ye payment kiska hai? Number bhejiye:`,
    ...options.map((o, i) => `${i + 1}. ${o.name}${phoneOf(o.phone) ? ' · ' + phoneOf(o.phone) : ''}${o.accountId ? ' · account ' + o.accountId : ''}`),
  ].join('\n');
}

const askText = (ocr) => `🧾 Payment photo mil gayi${photoLine(ocr) ? ' (' + photoLine(ocr) + ')' : ''}. Ye kis customer ka hai? Customer ka naam ya mobile number bhejiye.`;
const notFoundText = (asked) => `"${asked}" naam se koi customer nahi mila. Poora naam ya mobile number bhejiye (ya "cancel").`;
const sentText = (customer, info, ocr, reqId) =>
  [
    `✅ *${customer.name}*${customer.accountId ? ` (account ${customer.accountId})` : ''} ka payment collection group ko bhej diya — ${reqId}.`,
    info && info.due != null ? `Due on portal: ${rs(info.due)}` : null,
    photoLine(ocr) ? `Photo: ${photoLine(ocr)}` : null,
  ]
    .filter(Boolean)
    .join('\n');

module.exports = { get, hold, update, drop, isAnswer, confirmText, optionsText, askText, notFoundText, sentText, photoLine, YES, NO, CANCEL, ANSWER_MS };
