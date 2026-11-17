'use strict';
// OUR TEAM IS TALKING IN THIS GROUP (founder, 11 Nov: "in group of car shoppe if sales team is talking then why bot
// also replying?"; live, CARTRENDS🤝CAR SHOPPE: while Ronak handled the customer, "⏰ Aapke order mein ye item rok
// rakha hai" went at 11:44, 12:00 and 12:25). When one of our people last wrote in a group; kept with the bot's
// state, so a restart keeps it.
const slot = require('./chatState').slot('teamActive'); // chatId -> when our person last wrote

const MIN = 60 * 1000;
const activeMs = () => (Number(process.env.TEAM_ACTIVE_MIN) > 0 ? Number(process.env.TEAM_ACTIVE_MIN) : 60) * MIN;

function note(chatId, at = Date.now()) {
  if (chatId) slot.set(String(chatId), at);
}

// -> true when our person wrote in this chat within the last TEAM_ACTIVE_MIN minutes (60).
function active(chatId, now = Date.now()) {
  const at = Number(slot.get(String(chatId || ''))) || 0;
  return Boolean(at) && now - at < activeMs();
}

// -> when our person last wrote in this chat (ms), 0 if never.
function lastAt(chatId) {
  return Number(slot.get(String(chatId || ''))) || 0;
}

module.exports = { note, active, activeMs, lastAt, _slot: slot };
