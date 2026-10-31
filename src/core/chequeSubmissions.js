'use strict';
// A CHEQUE AN AGENT SENDS, CARRIED TO ACCOUNTS AND BACK (founder, 5 Oct):
// "if agent send any customer chaque then forward that chaque image to anurag
// with customer detail and agent name and when anurag update the pdc then bot
// send msg to agent and customer that chaque rs submitted and if he still due
// balance show them if not then send his order recall which is waiting show
// and when agent or customer confirm the order order get punch and then send
// msg".
//
//   agent:    a photo of a customer's cheque (the customer named by a mobile
//             number in the caption, or the customer in hand, or asked)
//   bot ->    the accounts team (Anurag): the photo, the customer, the agent,
//             what they owe — as CHQ-0007
//   accounts: enters the cheque as a PDC on the portal (or replies "done
//             CHQ-0007" to have it looked for at once)
//   bot:      sees the new PDC on the customer's account (read every two
//             minutes while one is open) and tells the agent and the
//             customer: the cheque, and what is still due — or, nothing due,
//             the order that waited on the payment, "punch karein?"
//   either:   "haan" -> it is punched (customerBot.releaseHeldOrder) and both
//             hear the result.
//
// The bot enters nothing on the portal: the PDC is the accounts team's.
const config = require('../config');
const store = require('../store');
const chatState = require('./chatState');

const DAY = 24 * 60 * 60 * 1000;
const subs = chatState.slot('chequeSubs', { maxAgeMs: 30 * DAY }); // id -> record
const asks = chatState.slot('chequeSubs.ask', { maxAgeMs: 7 * DAY }); // agent chatId -> { at, photo, caption, options } — kept until cancelled or filed
const confirms = chatState.slot('chequeSubs.confirm', { maxAgeMs: 2 * DAY }); // phone -> { id, orderIds, at }
const byMessage = chatState.slot('chequeSubs.byMessage', { maxAgeMs: 30 * DAY }); // wamid -> id

// "cheque", "chq", "check" (as people write it), "चेक" — said in a caption.
const CHEQUE_WORD = /\b(cheque|cheques|chq|chek|check\s*(?:photo|pic|image|de\s*diya|diya|mila|liya)|pdc)\b|चेक/i;
const mentionsCheque = (text) => CHEQUE_WORD.test(String(text || ''));

const ID_RE = /\bCHQ-(\d{3,})\b/i;
const idIn = (text) => {
  const m = String(text || '').match(ID_RE);
  return m ? 'CHQ-' + m[1] : null;
};
const isDone = (text) => /^\s*(done|ho\s*gaya|entered|update(?:d)?|kar\s*diya)\b/i.test(String(text || '').replace(ID_RE, '').trim()) || /^\s*CHQ-\d+\s*$/i.test(String(text || '').trim());

const accountants = () => (config.payments && config.payments.accountants) || {};
const isAccounts = (phone) => Object.keys(accountants()).map(store.normPhone).includes(store.normPhone(phone));

const money = (v) => 'Rs.' + Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

function nextId() {
  return 'CHQ-' + String(store.nextSeq('chq')).padStart(4, '0');
}

// -> the record. knownTxns: the cheques already on the account, so the one
// accounts enters next is the new one.
function file({ agent, customer, photo, caption, due, knownTxns }) {
  const rec = {
    id: nextId(),
    at: Date.now(),
    status: 'with accounts',
    agent, // { phone, name, chatId }
    customer, // { name, buyerId, phone }
    caption: caption || null,
    photo: photo || null, // kept until every accountant has it
    dueAtSend: due == null ? null : due,
    knownTxns: (knownTxns || []).map(String),
    pendingTo: [],
    log: [{ at: Date.now(), event: 'sent to accounts', by: agent.name || agent.phone }],
  };
  subs.set(rec.id, rec);
  store.log('chq', `${rec.id}: cheque photo for ${customer.name} from ${agent.name || agent.phone}`);
  return rec;
}
const get = (id) => subs.get(String(id || '').toUpperCase()) || null;
const put = (rec) => subs.set(rec.id, rec);
const all = () => [...subs.entries()].map(([, v]) => v).filter(Boolean);
const open = () => all().filter((r) => r.status === 'with accounts');
const noteMessage = (wamid, id) => {
  if (wamid && typeof wamid === 'string') byMessage.set(wamid, id);
};
const forMessage = (wamid) => (wamid && byMessage.get(wamid)) || null;

// The cheque accounts entered for this customer since it was sent: the first
// on the account that was not there before and is not rejected.
function newCheque(rec, rows) {
  const known = new Set(rec.knownTxns || []);
  const fresh = (rows || []).filter((c) => c && c.txn_id != null && !known.has(String(c.txn_id)) && !/^(rejected|cancelled|canceled)$/i.test(String(c.status || '')));
  fresh.sort((a, b) => Number(a.txn_id) - Number(b.txn_id));
  return fresh[0] || null;
}

// What accounts read, under the cheque's photo.
function accountsText(rec) {
  let mapped = null;
  try {
    mapped = rec.customer.buyerId ? require('./agentMap').forAccount(rec.customer.buyerId) : null;
  } catch (_) {
    mapped = null;
  }
  return [
    `🧾 *Cheque from the field* — ${rec.id}`,
    `Customer: *${rec.customer.name}*${rec.customer.phone ? ' (+' + rec.customer.phone + ')' : ''}${rec.customer.buyerId ? ' · account ' + rec.customer.buyerId : ''}`,
    mapped && mapped.agent ? `Customer's agent (portal): ${mapped.agent}` : null,
    `Sent by agent: ${rec.agent.name || '+' + rec.agent.phone}${rec.agent.name ? ' (+' + rec.agent.phone + ')' : ''}`,
    rec.dueAtSend != null ? `Due now: ${money(rec.dueAtSend)}` : null,
    rec.caption ? `Agent wrote: "${String(rec.caption).slice(0, 300)}"` : null,
    require('./payments').ocrLine(rec.ocr),
    '',
    config.payments.collectionGroup
      ? `Tap *Approve* or *Reject* below — anyone in this group can; the customer and the agent are told at once. Then enter it as a PDC on the portal: the bot sees it there and tells them the new balance.`
      : `Please enter it as a PDC on the portal for this customer. The bot sees it there and tells the agent and the customer — or reply *done ${rec.id}* once it is in.`,
  ]
    .filter((l) => l !== null)
    .join('\n');
}

// The news, once the PDC is on the portal. -> { en, hi }
function enteredText(rec, cheque, due, heldLines) {
  const amt = money(cheque.pdc_amount);
  const what = `${amt}${cheque.pdc_number ? ' (no. ' + cheque.pdc_number + (cheque.bank_name ? ', ' + cheque.bank_name : '') + ')' : ''}`;
  const head = {
    en: `✅ ${rec.customer.name}: cheque ${what} has been submitted.`,
    hi: `✅ ${rec.customer.name}: cheque ${what} submit ho gaya hai.`,
  };
  if (due && !due.clear) {
    return {
      en: `${head.en}\nStill due: *${money(due.due)}*.`,
      hi: `${head.hi}\nAbhi bhi baaki: *${money(due.due)}*.`,
    };
  }
  if (heldLines && heldLines.length) {
    return {
      en: `${head.en}\nNothing is due now. The order that was waiting on the payment:\n${heldLines.join('\n')}\n\nPunch it? (yes / no)`,
      hi: `${head.hi}\nAb kuch baaki nahi hai. Payment ke liye ruka order:\n${heldLines.join('\n')}\n\nPunch karun? (haan / nahi)`,
    };
  }
  if (due && due.clear) return { en: `${head.en}\nNothing is due now.`, hi: `${head.hi}\nAb kuch baaki nahi hai.` };
  return head;
}

module.exports = {
  mentionsCheque,
  idIn,
  isDone,
  isAccounts,
  file,
  get,
  put,
  all,
  open,
  newCheque,
  noteMessage,
  forMessage,
  accountsText,
  enteredText,
  asks,
  confirms,
  money,
};
