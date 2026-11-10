'use strict';
// NAMASTE ONCE A DAY (founder, 7 Nov: "bot only say namaste when customer say hi 1st time to chat after that bot talk
// like normal sales people talk not always saying nameste to same people over and over when he say hi"; live: Ronak
// got "Namaste Ronak ji!" five times in one afternoon). The first message of the day to a chat keeps its greeting;
// after that a "Namaste …!" at the start is taken off and the rest goes as it is. The last step before sending, so
// it holds for the model's words and fixed texts alike (cloudTransport). A day is India's day.
//
//   once(text, chatId) -> the text to send
const store = require('../store');

const greeted = require('./chatState').slot('greetOnce', { maxAgeMs: 2 * 24 * 60 * 60 * 1000 }); // chatId -> 'YYYY-MM-DD'

// "Namaste Ronak ji! ", "Namaste ji 🙏 ", "🙏 Namaste Shubham ji, ", "Namaskar sir. ", "नमस्ते जी! "
const GREETING = /^\s*(?:🙏\s*)?(?:namaste|namastey|namaskar|namaskaar|नमस्ते|नमस्कार)(?![a-z])(?:(?:\s+[^\s!,.?\n🙏]+){0,3}?\s+(?:ji|sir|sahab|saab|bhai)(?![a-z]))?\s*(?:🙏)?\s*[!,.]*\s*(?:🙏\s*)?/iu;

// One chat, however it is addressed: "919…" and "919…@cloud" alike.
const keyOf = (to) => (/^(wag|sbg)-|@whapi|@sensibot|@g\.us/.test(String(to)) ? String(to) : String(to).replace(/\D/g, '').slice(-10));
const today = (now) => new Date(now + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);

function once(text, chatId, now = Date.now()) {
  if (typeof text !== 'string' || !text || !chatId) return text;
  const key = keyOf(chatId);
  if (!key) return text;
  const m = text.match(GREETING);
  if (!m) return text;
  const day = today(now);
  if (greeted.get(key) !== day) {
    greeted.set(key, day);
    return text;
  }
  let rest = text.slice(m[0].length);
  if (!rest.trim()) rest = 'Ji, bataiye?';
  rest = rest.charAt(0).toUpperCase() + rest.slice(1);
  store.log('greet', `${chatId}: "Namaste" already said today — left off`);
  return rest;
}

module.exports = { once, GREETING, _greeted: greeted };
