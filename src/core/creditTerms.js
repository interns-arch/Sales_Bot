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
        'Credit days cannot be changed or updated, for anyone. What you set as the agent, when opening an account, is how many days the customer has to pay each bill (1 to 30) and the credit limit.',
        'Credit days change nahi ho sakte, update bhi nahi, kisi ke liye bhi. Agent sirf account kholte waqt set karta hai ki har bill kitne din mein pay karna hai (1 se 30) aur credit limit.',
      )
    : t(
        'Credit terms are set by our accounts team and cannot be changed from here.',
        'Credit terms hamari accounts team set karti hai, yahan se change nahi ho sakte.',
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
