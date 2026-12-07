'use strict';
// A GROUP IS ONE CUSTOMER, WITH THEIR POCs AND OUR STAFF IN IT (founder, 28 Oct:
// "bot should know staff in group and if he try to punch order on that group
// he able to punch order for that customer in group").
//
//   * The group is linked to ONE portal account, kept in state.json
//     (groupCustomers): by itself, the first time a member's number IS that
//     customer or one of their POC numbers (customers.resolve); or by a staff
//     member naming the customer in the group (their pick is the link).
//   * Everyone in the group shares one conversation and one cart (the group's
//     chat id) — the customer, their POCs and the staff alike.
//   * Staff are known by their number. What they write to the BOT — part
//     numbers, "cart dikhao", "order punch karo", "haan" to its question — is
//     acted on, on the group's customer, without picking anyone. What they
//     write to the CUSTOMER ("ok sir", "kal aa jayega") gets nothing from the bot.
//
// Only for groups on Whapi (integrations/whapi), which says who wrote.
const store = require('../store');

function root() {
  const st = store.load();
  if (!st.groupCustomers || typeof st.groupCustomers !== 'object') st.groupCustomers = {};
  return st.groupCustomers;
}
// One of our own groups: no customer, however it was linked or whoever writes in it
// (live, 2 Nov: Dinesh Pal Singh's number is also the account of Mohsin Quality Motors).
const isInternal = (chatId) => require('../config').internalGroups.includes(String(chatId || '').replace(/^wag-/, '').replace(/@.*$/, ''));
// The customer this group is, as customers.resolve gives one, or null.
function get(chatId) {
  if (isInternal(chatId)) return null;
  const r = root()[String(chatId || '')];
  return r && r.customer && r.customer.buyerId ? r.customer : null;
}
// A STAFF NUMBER IS NEVER A GROUP'S CUSTOMER (founder, 2 Nov: "in Samrat group why it
// shows aapka balance settle ho gaya?"). Amit Kumar's number is also the portal's
// "Amit (Sample)" account: one reply of his made the Samrat group and Sales Experts that
// account, so Samrat was priced on it, and payments for Pawan Motor and Khan Automobile
// were settled on it. Other staff numbers have accounts too.
const isAgentNumber = (p) => {
  const ten = String(p || '').replace(/\D/g, '').slice(-10);
  return ten.length === 10 && (require('./salesAgents').everAgent(ten) || require('./agentMap').isAgentNumber(ten));
};
const isStaffNumber = (p) => {
  const ten = String(p || '').replace(/\D/g, '').slice(-10);
  return ten.length === 10 && (Boolean(require('./staffDirectory').whoIsSync('91' + ten).staff) || isAgentNumber(ten));
};
// NEVER ANSWERED IN A GROUP (founder, 7 Dec): the NEVER_REPLY_NUMBERS list, and every agent's old number.
const neverReply = (p) => {
  const ten = String(p || '').replace(/\D/g, '').slice(-10);
  if (ten.length !== 10) return false;
  if ((require('../config').neverReplyNumbers || []).some((x) => String(x).slice(-10) === ten)) return true;
  return require('./salesAgents').movedAway(ten);
};
// A LINK MADE ONLY BECAUSE STAFF PICKED A CUSTOMER THERE IS NOT ONE (founder, 2 Nov:
// "CarTrends Sales Order" — our staff's own group, for every customer — stood linked to
// Gams Auto since one order on 29 Oct, so a Jyoti Lubricants cheque there was ignored,
// and would be filed under Gams Auto). Dropped at boot; none is made any more.
function dropStaffLinks() {
  const r = root();
  let n = 0;
  for (const [chat, v] of Object.entries(r)) {
    const staffAccount = v && v.by !== 'account opened' && v.customer && isStaffNumber(v.customer.phone);
    if (!v || (v.by !== 'staff' && !isInternal(chat) && !staffAccount)) continue;
    store.log('group', `${chat}: not linked to ${(v.customer && v.customer.name) || 'a customer'} any more — that link came from a staff member, not the customer`);
    delete r[chat];
    n++;
  }
  if (n) store.save();
  return n;
}
// The other way: the group chat of an account ("wag-…@whapi"), the one linked
// last, or null — where a file can be sent at any hour (core/orderUpdates).
function groupFor(buyerId) {
  const id = Number(buyerId);
  if (!id) return null;
  const hits = Object.entries(root()).filter(([chat, r]) => /@whapi$/.test(chat) && !isInternal(chat) && r && r.customer && Number(r.customer.buyerId) === id);
  if (!hits.length) return null;
  hits.sort((a, b) => String(b[1].at || '').localeCompare(String(a[1].at || '')));
  return hits[0][0];
}
// `phone`: the account's own number, so its ledger and orders are read for the
// group whoever in it asks (founder, 28 Oct, "Test whapi 2": LEDGER DEDO got
// "not registered" — it was read for the sender's number).
function set(chatId, customer, by, phone) {
  if (!chatId || !customer || !customer.buyerId || isInternal(chatId)) return false;
  if (by !== 'account opened' && (isStaffNumber(phone) || isStaffNumber(customer.phone))) return false;
  const cur = get(chatId);
  if (cur && Number(cur.buyerId) === Number(customer.buyerId)) return false;
  const raw = customer.raw || {};
  const ten = String(phone || customer.phone || raw.phone || raw.mobile || '').replace(/\D/g, '').slice(-10);
  const c = { found: true, buyerId: customer.buyerId, branchId: customer.branchId || null, name: customer.name || '', gstNo: customer.gstNo || null, canAnalyze: customer.canAnalyze !== false, canConfirm: customer.canConfirm !== false, onBehalf: true, ...(ten.length === 10 ? { phone: '91' + ten } : {}) };
  root()[String(chatId)] = { customer: c, by: by || null, at: new Date().toISOString() };
  store.save();
  store.log('group', `${chatId}: this group is ${c.name} (account ${c.buyerId})${by ? ' — set by ' + by : ''}`);
  return true;
}

// IS THIS STAFF MESSAGE FOR THE BOT? Read by the model, with what the bot said
// last (a "haan" to its "Sahi hai?" is for the bot). No model: only a reply to
// a question the bot just asked counts — the bot stays out of a conversation
// it cannot read.
// With the group's last messages too (founder, 29 Oct, CARTRENDS🤝CAR SHOPPE:
// Dinesh asked a colleague "@… pls share CN", Shubham answered "in process",
// and the bot posted the customer's whole order list into the group).
async function forBot(text, lastBot, recent = '') {
  const said = String(text || '').trim();
  if (!said) return false;
  if (addressedToBot(said)) return true;
  // A TAG IS FOR THE ONE TAGGED (founder, 11 Nov; live, Car Shoppe: Ronak's "Sir advance order punch krna hai en parts
  // ka @…" was answered by the bot), whatever the words ask for.
  if (tagsSomeoneElse(said)) return false;
  const ai = require('./ai');
  if (ai.modelAvailable() || ai._stubbed()) {
    try {
      const r = await ai._model(
        'A WhatsApp group has a car-parts shop\'s customer, the shop\'s staff and the shop\'s ordering bot in it. A STAFF member wrote the message below. Return ONLY JSON {"forBot": true|false}. forBot is true when it is work for the ordering bot: part numbers or parts with quantities, add/remove/change in the cart, show the cart, place/punch an order or an advance order, check stock/price/discount, ledger/invoice/order status, or an answer (haan/nahi/a choice/a number) to the question the bot just asked. forBot is false when the staff member is talking to the customer or to colleagues ("ok sir", "kal tak aa jayega", "payment kar dijiye", "main dekh leta hoon") — including a short status or reply to what a PERSON just asked in the group ("in process", "done", "ho gaya", "bhej diya", "check karta hoon"): read groupSoFar to see whom it answers. ' +
          // STAFF TELLING THE CUSTOMER OR A COLLEAGUE (founder, 13 Nov: "if ronak (sales team) talk why bot also talk?"; live,
          // Bansal Auto Parts: Ronak's "45201M55R00 - 1 pcs, 45202M55R00 - 1 pcs, avl sir" — telling the customer those two
          // are available — was taken as an order; Sales Order: Ronak's "customer name ?" to Jagdish, and Jagdish's "Ha" to
          // Ronak's "punch kr du?", were answered by the bot).
          'Part numbers alone do not make it the bot\'s: when staff TELL the customer something about parts — what is available or not ("avl sir", "not avl", "stock hai"), a price, a rate, an ETA, or a list copied back to them — it is for the customer: false. It is the bot\'s only when staff ask the bot to act on the parts (add, check, show, order, punch, draft) or plainly hand the bot a fresh list to work on. A question one staff member asks another ("customer name?", "kis ka hai?", "punch kar du?") is false, and so is the short answer to it ("ha", "haan", "ok", "nahi") when the last question in groupSoFar was a person\'s, not the bot\'s: a yes/no is the bot\'s only when the BOT asked the last question.',
        JSON.stringify({ staffMessage: said.slice(0, 500), botLastSaid: String(lastBot || '').slice(0, 400), groupSoFar: String(recent || '').slice(-1500) }),
        { timeoutMs: 8000 },
      );
      if (r && typeof r.forBot === 'boolean') return r.forBot;
    } catch (_) {
      /* below */
    }
  }
  return Boolean(lastBot) && /\?\s*(\(.*\))?\s*$/.test(String(lastBot).trim()) && said.split(/\s+/).length <= 3;
}

// ADDRESSED TO THE BOT BY NAME (founder, 29 Oct, group review fix 1): in a
// group with no customer in it (our staff's groups, a vendor's), the bot
// speaks only when someone calls it: "bot", "@bot", or an @ of the bot's own
// WhatsApp ids (WHAPI_SELF_IDS, comma-separated digits).
// The bot's own number counts as one (a customer's "AVAILABILITY PLEASE @919217030421").
function selfIds() {
  const ids = String(process.env.WHAPI_SELF_IDS || '').split(',').map((x) => x.replace(/\D/g, '')).filter(Boolean);
  let own = '';
  try {
    own = String(require('../integrations/whapi')._settings().self || '').replace(/\D/g, '');
  } catch (_) {
    /* the default below */
  }
  return [...new Set([...ids, own || '919217030421'])];
}
function addressedToBot(text) {
  const s = String(text || '');
  if (/(^|[^a-z])(@?bot|@?cartrends\s*bot)([^a-z]|$)/i.test(s)) return true;
  return selfIds().some((id) => s.includes('@' + id));
}

// @-TAGS SOMEONE, AND NOT THE BOT: the message is for that person.
function tagsSomeoneElse(text) {
  const s = String(text || '');
  const tags = s.match(/@\d{6,}/g) || [];
  if (!tags.length || addressedToBot(s)) return false;
  return true;
}

// IS THIS CUSTOMER MESSAGE FOR THE BOT? (founder, 29 Oct, group review fix 2:
// "@… कृपया जवाब दे" to our staff got "kaun sa part chahiye?"; "Marka hain GKP"
// got "Ronak ji aapse baat karenge"). Asked only of a message that may be for
// a person — it @mentions someone, or is a short word with no part or number
// in it ("ok", "thanks", "marka GKP"). Read by the model with what the bot
// and the group said last; no model: an @mention of someone else is not for
// the bot, anything else is.
const MAYBE_FOR_PERSON = (s) => /@\d{6,}/.test(s) || (s.split(/\s+/).length <= 4 && !/\d/.test(s));
// justAfterBot: the bot spoke last, moments ago, and nobody else since (founder's report, 3 Nov,
// Kalra: "Please send number wise" and "No Leave" were taken for talk to a person). That is an
// answer to the bot, unless it @mentions someone or names one of our people. Naming one of our
// people is judged below, however long the message (Car Shoppe: "Dinesh Ji request you to please
// get the Invoice generated" got the bot's answer every time).
async function customerForBot(text, lastBot, recent = '', { justAfterBot = false } = {}) {
  const said = String(text || '').trim();
  const named = require('./teamNames').namesOurPerson(said);
  if (!said || (!MAYBE_FOR_PERSON(said) && !named)) return true;
  if (addressedToBot(said)) return true;
  if (justAfterBot && !named && !/@\d{6,}/.test(said)) return true;
  const ai = require('./ai');
  if (ai.modelAvailable() || ai._stubbed()) {
    try {
      const r = await ai._model(
        'A WhatsApp group has a car-parts shop\'s CUSTOMER, the shop\'s staff and the shop\'s ordering bot. The customer wrote the message below. Return ONLY JSON {"forBot": true|false}. forBot is true when the bot should answer it: a part, stock, price, cart, order, bill or ledger question it can answer, or an answer (haan/nahi/ok/a choice) to the question the BOT just asked. forBot is false when it is for a person: it @mentions someone (unless it asks for parts, prices or an order), nudges our staff ("please reply", "kripya jawab de"), thanks or acknowledges what a PERSON said ("ok", "thanks sir"), or gives a person information (transport, marka, payment done).',
        JSON.stringify({ customerMessage: said.slice(0, 500), botLastSaid: String(lastBot || '').slice(0, 400), groupSoFar: String(recent || '').slice(-1500) }),
        { timeoutMs: 8000 },
      );
      if (r && typeof r.forBot === 'boolean') return r.forBot;
    } catch (_) {
      /* below */
    }
  }
  return !/@\d{6,}/.test(said);
}

// The account's own number, learned when it writes in the group (a link made
// before the number was kept).
function notePhone(chatId, phone) {
  const r = root()[String(chatId || '')];
  const ten = String(phone || '').replace(/\D/g, '').slice(-10);
  if (!r || !r.customer || r.customer.phone || ten.length !== 10) return false;
  r.customer.phone = '91' + ten;
  store.save();
  return true;
}

module.exports = { isAgentNumber, isStaffNumber, neverReply, isInternal, dropStaffLinks, get, set, groupFor, forBot, notePhone, addressedToBot, tagsSomeoneElse, customerForBot };
