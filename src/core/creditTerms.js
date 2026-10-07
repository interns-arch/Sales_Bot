'use strict';
// CREDIT DAYS ARE ALWAYS 1 (founder, 7 Oct: "in bot credit billing day/credit
// day is always 1 for all customers no one can change or ask for change if
// anyone do this bot tell it can't be changed … only collection day and credit
// limit set by agent and update").
//
// Credit days on the portal = how many bills may be open on credit: one. It is
// the same for every account, set at creation and never changed by the bot.
// What an agent sets is the COLLECTION DAYS (how long each bill may stay
// unpaid, 1 to 30) and the CREDIT LIMIT.

const CREDIT_DAYS = 1;

// "credit days 30 kar do", "credit period badhao", "credit 15 din ka chahiye",
// "credit days kitne hai" — any ask about changing or setting credit days.
// Not collection days, not the credit limit.
const NAMES_CREDIT_DAYS = /\bcredit\s*(?:billing\s*)?(?:days?|din|period|term|terms|tenure)\b|\b(?:days?|din)\s*(?:ka|ki|ke)?\s*credit\b|\bcredit\s*(?:of\s*)?\d{1,3}\s*(?:days?|din)\b/i;
const NOT_THIS = /\bcollection\b/i;

function isCreditDaysAsk(text) {
  const t = String(text || '');
  if (!t.trim() || t.length > 400) return false;
  return NAMES_CREDIT_DAYS.test(t) && !NOT_THIS.test(t);
}

// The answer, in the chat's language. Staff hear what they CAN set.
function answer(t, { staff = false } = {}) {
  return staff
    ? t(
        'Credit days are always 1 for every customer — it cannot be changed or updated, for anyone. What you set as the agent is the customer\'s collection days (how many days to pay each bill, 1 to 30) and the credit limit.',
        'Credit days har customer ke liye hamesha 1 hi rehte hain — ye change nahi ho sakta, update bhi nahi, kisi ke liye bhi. Agent sirf customer ke collection days (har bill kitne din mein pay karna hai, 1 se 30) aur credit limit set karta hai.',
      )
    : t(
        'Credit days are fixed at 1 for every account and cannot be changed. Your payment time on each bill (collection days) and your credit limit are set by our sales team — your sales agent can help with those.',
        'Credit days har account ke liye 1 hi fix hain, ye change nahi ho sakte. Har bill ka payment time (collection days) aur credit limit hamari sales team set karti hai — uske liye aapke sales agent se baat kar lijiye.',
      );
}

// Every customer account goes to the portal with credit days 1. A "credit
// period" on a request form is what the business calls collection days, so it
// becomes that when no collection days were given.
function lock(fields) {
  const f = { ...fields };
  const asked = Number(f.creditDays);
  if (f.collectionDays == null && Number.isFinite(asked) && asked > 1) f.collectionDays = Math.min(30, Math.round(asked));
  f.creditDays = CREDIT_DAYS;
  return f;
}

module.exports = { CREDIT_DAYS, isCreditDaysAsk, answer, lock };
