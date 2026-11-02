'use strict';
// A PAYMENT PHOTO IN A GROUP, AND WHOSE IT IS (founder, 31 Oct; 2 Nov: "bot
// don't ask to confirm customer bot take all the info agent give and send that
// msg in collection group", in every group, taken over or not).
//
// The photo goes at once, with what the sender wrote:
//   * a customer's group, or a customer's own number: that customer;
//   * words that fit one customer: that customer;
//   * words that fit several, or none: the words themselves, and whoever checks
//     it in the collection group decides.
// Only a photo with no word about whose it is waits here for their next words.
// Held in memory for two hours: the photo itself is too big for state.json.
const WAIT_MS = 2 * 60 * 60 * 1000;
// The agent's words count as the answer this long after the photo or the
// bot's last question — unless they swipe-reply to it, which always counts.
const ANSWER_MS = 30 * 60 * 1000;

const held = new Map(); // group chat id -> { photoId, from, at, askedAt, photo, caption, ocr, earlier }
const sent = new Map(); // the photo's hash -> when it was taken up
const SENT_KEEP_MS = 24 * 60 * 60 * 1000;
const hashOf = (base64) => require('crypto').createHash('sha1').update(String(base64)).digest('hex');

// Is this the first time this exact photo is seen? Marked at once: a copy may be a moment behind it.
function firstTime(base64, now = Date.now()) {
  for (const [k, at] of sent) if (now - at > SENT_KEEP_MS) sent.delete(k);
  const k = hashOf(base64);
  if (sent.has(k)) return false;
  sent.set(k, now);
  return true;
}
// It did not reach the collection group: the same photo may be sent again.
const forget = (base64) => sent.delete(hashOf(base64));

function get(chatId) {
  const h = held.get(chatId);
  if (h && Date.now() - h.at > WAIT_MS) {
    held.delete(chatId);
    return null;
  }
  return h || null;
}
function hold(chatId, rec) {
  const was = get(chatId);
  held.set(chatId, { askedAt: Date.now(), ...rec, earlier: was ? [...(was.earlier || []), was] : [], at: Date.now() });
  return held.get(chatId);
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

const askText = (ocr) => `🧾 Payment photo mil gayi${photoLine(ocr) ? ' (' + photoLine(ocr) + ')' : ''}. Ye kis customer ka hai? Customer ka naam ya mobile number bhejiye.`;
const sentText = (customer, info, ocr, reqId) =>
  [
    customer.accountId ? `✅ *${customer.name}* (account ${customer.accountId}) ka payment collection group ko bhej diya — ${reqId}.` : `✅ Payment collection group ko bhej diya — ${reqId}. Customer: "${customer.name}" (aapke likhe hue naam se).`,
    info && info.due != null ? `Due on portal: ${rs(info.due)}` : null,
    photoLine(ocr) ? `Photo: ${photoLine(ocr)}` : null,
  ]
    .filter(Boolean)
    .join('\n');
const receivedText = () => '✅ Payment ka screenshot mil gaya. Accounts team check karke confirm kar degi — shukriya!';

module.exports = { get, hold, drop, firstTime, forget, isAnswer, askText, sentText, receivedText, photoLine, YES, NO, CANCEL, ANSWER_MS };
