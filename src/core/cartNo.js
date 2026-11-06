'use strict';
// A NO TO THE WHOLE CART EMPTIES IT, IN CODE (founder, 5 Nov: "deploy this changes code level"; live,
// Vinod Automobile: "Order place kar dun?" — "Nahi" got "nahi kiya" from the model, the airbag stayed in
// the cart, and the next day's order punched it). Only when the bot's last words asked to place the cart
// and their whole message is a plain no. Anything else ("nahi 2 pcs", "no, the second one") is the
// model's to read, and a draft SO keeps its own rule (core/cartDraft: what to change).
const store = require('../store');

const ASKS_TO_PLACE = /order (punch|place) kar dun|shall i (punch|place) the order|order punch kar dun/i;
// A NO TO "ORDER REPEAT KARNA HAI?" IS A CANCEL (founder, 6 Nov: "in this case nahi means cancel the
// order it not means change in order"; live, Bhupendra for Ashish Motor, ORD-1706: "Nahi" to the repeat
// of order 3529 got "kya badalna hai?" and the cart stayed). Asked before any draft SO, so a draft SO
// left from earlier does not turn it into "what to change".
const ASKS_REPEAT = /order repeat karna hai|phir se order karna hai|repeat the order\?|do you want to order (it|them) again/i;
const QUESTION_MS = 24 * 60 * 60 * 1000;
const NO_WORDS = new Set(['no', 'nope', 'nahi', 'nahii', 'nhi', 'nahin', 'nai', 'na', 'leave', 'cancel', 'chhodo', 'chodo', 'chhod', 'chod', 'do', 'dijiye', 'rehne', 'rahne', 'mat', 'karo', 'it', 'ji', 'sir', 'bhai', 'abhi', 'thanks', 'thank', 'you']);
const SAYS_NO = new Set(['no', 'nope', 'nahi', 'nahii', 'nhi', 'nahin', 'nai', 'na', 'leave', 'cancel', 'chhodo', 'chodo', 'chhod', 'chod', 'rehne', 'rahne', 'mat']);

// The whole message is a no, and nothing else.
function isPlainNo(text) {
  const words = String(text || '').toLowerCase().replace(/[^a-z0-9\s]+/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 5) return false;
  return words.every((w) => NO_WORDS.has(w)) && words.some((w) => SAYS_NO.has(w));
}

// Did the bot's last words, in this chat, ask to place the cart, or whether to repeat an order?
// Nothing of ours since. -> 'place' | 'repeat' | false
function lastAsk(chatId, now = Date.now()) {
  const turns = require('./conversation').turns(chatId);
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i];
    if (t.role === 'customer' || t.role === 'admin') continue;
    if (t.role !== 'us' || !(now - (t.at || 0) < QUESTION_MS)) return false;
    const said = String(t.text || '');
    return ASKS_REPEAT.test(said) ? 'repeat' : ASKS_TO_PLACE.test(said) ? 'place' : false;
  }
  return false;
}
const askedToPlace = (chatId, now) => lastAsk(chatId, now) === 'place';

// -> the words to say when the cart was emptied, else null.
function read(chatId, text) {
  if (!chatId || !isPlainNo(text)) return null;
  const asked = lastAsk(chatId);
  if (!asked) return null;
  const cartDraft = require('./cartDraft');
  if (asked === 'place' && cartDraft.get(chatId)) return null;
  const orders = require('./orders');
  const order = orders.findDraft(chatId);
  if (!order || !(order.lines || []).length) return null;
  orders.cancel(order);
  cartDraft.clear(chatId);
  store.log('customer', `${chatId}: ${order.id} — a no to ${asked === 'repeat' ? 'repeating the order' : 'the whole cart'}, emptied: "${String(text).slice(0, 40)}"`);
  return require('./salesOrder').activeCustomer(chatId) ? cartDraft.TEXT.cancelled : cartDraft.TEXT.cancelledCustomer;
}

module.exports = { read, isPlainNo, askedToPlace, lastAsk };
