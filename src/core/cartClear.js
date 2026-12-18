'use strict';
// A CANCELLED CART IS GONE EVERYWHERE (founder, 18 Dec: "sometime it say cancel bot should clean the cart and after that
// start new cart"; live, 14 Dec, Shubham Maurya: "Cancle" -> "Cart cancel kar diya", then the old parts came again as
// "✅ *Available*" with their question to punch). The cart is not the only place their parts are kept: the stock enquiry
// the summary is made from, a list still being checked, the parts they were asked to choose and a "how many?" still
// open all brought them back, or put them in the next cart. orders.cancel calls this for a cart; the cancel tool calls
// it too when there is no cart yet, only parts asked about.
const store = require('../store');

// -> { cleared, parts }: was there anything, and how many parts of the enquiry.
function clear(chatId, buyerId = null) {
  if (!chatId) return { cleared: false, parts: 0 };
  const buyer = Number(buyerId) || null;
  let parts = 0;
  const gone = [];
  const step = (name, fn) => {
    try {
      if (fn()) gone.push(name);
    } catch (e) {
      store.log('orders', `${chatId}: ${name} not cleared: ` + String((e && e.message) || e).slice(0, 80));
    }
  };
  step('enquiry', () => (parts = require('./enquirySession').drop(chatId, buyer)) > 0);
  step('list being checked', () => require('./listJob').drop(chatId, buyer));
  step('parts to choose', () => {
    const agentPick = require('./agentPick');
    const rec = agentPick.get(chatId);
    const whose = rec && rec.customer && Number(rec.customer.buyerId);
    if (!rec || (buyer && whose && whose !== buyer)) return false;
    agentPick._picks.delete(chatId);
    return true;
  });
  step('quantity question', () => {
    const askQty = require('./askQty');
    const open = Boolean(askQty.get(chatId));
    askQty.clear(chatId);
    askQty.forget(chatId);
    return open;
  });
  if (gone.length) store.log('orders', `${chatId}: cancelled — also cleared: ${gone.join(', ')}`);
  return { cleared: gone.length > 0, parts };
}

module.exports = { clear };
