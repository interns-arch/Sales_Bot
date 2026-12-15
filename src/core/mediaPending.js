'use strict';
// PHOTOS AND FILES STILL ON THEIR WAY IN, per chat (founder, 7 Dec, "Fix 1–4"; live, RAHUL CAR SHINGAR, 11:13: seven
// photos posted together were answered as four albums). wa/relayPoller counts each Whapi group photo or file it has
// taken from a burst and not yet handed to the bot (fetching it is most of the wait); the bot's photo album
// (bots/customerBot collectPhoto) waits while any is left. In memory only: after a restart nothing is on its way.
const pending = new Map(); // chatId -> how many

function add(chatId, n = 1) {
  if (!chatId || !(n > 0)) return;
  pending.set(String(chatId), (pending.get(String(chatId)) || 0) + n);
}

function done(chatId) {
  if (!chatId) return;
  const k = String(chatId);
  const left = (pending.get(k) || 0) - 1;
  if (left > 0) pending.set(k, left);
  else pending.delete(k);
}

// -> how many of this chat's photos or files are still on their way in.
const count = (chatId) => pending.get(String(chatId || '')) || 0;

module.exports = { add, done, count, _pending: pending };
