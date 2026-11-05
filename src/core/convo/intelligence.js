'use strict';
// MESSAGE INTELLIGENCE, MODULE 2 (founder, 3 Nov): for each incoming message, who is speaking, to
// whom, about what, whether it answers what we asked, and whether it needs a reply. In shadow: it
// writes down what it would decide, and nothing reads that to act.
//
// RULES FIRST, AND THEY HAVE THE LAST WORD. Who someone is comes from our lists. Words on a photo
// are never a yes. A yes needs an open question of ours, from the person asked. Where there is no
// evidence the answer is "unknown" and the reasons say so: it never guesses whom someone means.
// The model (CONVERSATION_INTELLIGENCE_MODEL=on, off by default: it costs credit) may only name the
// intent the rules left open; it cannot change a role, an audience or a confirmation.
const config = require('../../config');
const VERSION = 2;

const digits = (v) => String(v == null ? '' : v).replace(/\D/g, '');
const ten = (v) => digits(v).slice(-10);

// ------------------------------------------------------------- who is speaking

// -> { role, source }. role: admin | sales_head | agent | accounts | staff | customer | bot | unknown
function senderRole(row, { customerPhone = null, groupLinked = false, internalGroup = false } = {}) {
  if (row.dir === 'out') return { role: row.sender_kind === 'admin' ? 'admin' : 'bot', source: 'sent by us' };
  const phone = row.sender_phone;
  try {
    const roles = phone ? require('../staffDirectory').whoIsSync(phone).roles || [] : [];
    const has = (word) => roles.some((r) => r.includes(word));
    if (has('admin')) return { role: 'admin', source: 'admin list' };
    if (has('Sales Head')) return { role: 'sales_head', source: 'approver list' };
    if (phone && require('../lossBilling').isApprover(phone)) return { role: 'sales_head', source: 'loss approver list' };
    if (has('accountant')) return { role: 'accounts', source: 'accountant list' };
    if (phone && (has('sales team') || require('../groupCustomer').isAgentNumber(phone))) return { role: 'agent', source: 'sales agent list' };
    if (roles.length) return { role: 'staff', source: 'staff list' };
  } catch (_) {
    /* the lists could not be read: what follows is only what the chat says */
  }
  if (internalGroup) return { role: 'staff', source: 'in one of our own groups, not on a list' };
  if (customerPhone && ten(customerPhone) === ten(phone)) return { role: 'customer', source: "the account's number" };
  if (row.chat_type === 'group') return groupLinked ? { role: 'customer', source: "a member of the customer's group" } : { role: 'unknown', source: 'a group with no account, number not on a list' };
  return { role: 'customer', source: row.customer_id ? 'number on an account' : 'writing to us, no account known' };
}
const isOurPeople = (role) => ['admin', 'sales_head', 'agent', 'accounts', 'staff'].includes(role);

// WhatsApp's own notices, as the chat log writes them ("[action]", "[call]"): nobody said anything.
const isNotice = (text) => /^\[[a-z_ ]+\]$/i.test(String(text || '').trim());
const FILE_KINDS = ['image', 'document', 'video'];

// ------------------------------------------------------------- what kind of message

const HELLO = /^(hi+|hii+|hello|helo|hey|namaste|namaskar|gm|good\s*morning|jai\s*\w+|ॐ.*)[\s!.]*$/i;
const ACK = /^(ok+|okay|okk|theek(\s*hai)?|thik(\s*hai)?|thanks?|thank\s*you|thnx|ty|done|noted|received|acha|accha|👍|🙏)[\s!.]*$/i;
const YES_WORD = /^(haan?|han|haa|hn|yes|yep|ji(\s*haan?)?|sahi(\s*hai)?|correct|kar\s*(do|dgye|dijiye)|bhej\s*(do|dijiye)|de\s*do|punch\s*kar\s*(do|dgye|dijiye)|book\s*kar\s*(do|dijiye)|confirm(\s*(kar\s*do|hai))?)[\s!.]*(ji|sir)?[\s!.]*$/i;
const NO_WORD = /^(nahi|nahin|nhi|nai|no|nope|mat\s*karo|rehne\s*do|chhodo|chodo|leave|no\s*leave|not\s*needed|nahi\s*chahiye)[\s!.]*(ji|sir)?[\s!.]*$/i;
// Our own reference with a decision: "OK PAY-0DG8", "NO CHQ-12".
const DECISION = /^(ok|no|done|approve|reject)\s+(PAY|CHQ|DSC|DSB|WA|CNR|MRP|REQ)-/i;
const WANTS_PERSON = /\b(need|want|talk to|speak to|connect)\b.{0,20}\b(person|human|someone|agent|manager)\b|\bnot\s+(a\s+)?bot\b|\bcall\s+(me|karo|kijiye)\b|\bbaat\s+kara/i;
const COMPLAINT = /\b(complain|complaint|wrong|galat|damage|damaged|tuta|toota|defect|not\s+received|nahi\s+mila|how\s+much\s+more\s+time|kitna\s+time|bahut\s+time|still\s+waiting|any\s+update|koi\s+update|fullfilment|fulfilment|never|kab\s+tak)\b/i;
const PAYMENT = /\b(payment|paid|pay\s+kar|paise?\s+(bhej|de)|transfer|neft|rtgs|imps|upi|utr|cheque|chq|cms\d*|deposit|jama|ledger|balance|due|outstanding|credit\s*note|\bcn\b|cash)\b/i;
const CANCEL = /\b(cancel|cancle|cancl|rehne\s*do|mat\s*bhej|nahi\s*chahiye|hata\s*do)\b/i;
const ORDER_WORD = /\b(order|punch|book|bill\s*(kar|de|bana)|invoice|dispatch|material\s*(bhej|kab)|sales\s*order)\b/i;
const AVAILABILITY = /\b(avail\w*|avl|stock|hai\s*kya|milega|mil\s*jayega|h\s*kya)\b/i;
const PRICE = /\b(rate|price|mrp|discount|kitne\s*ka|kitna\s*ka|quotation|quote|daam)\b/i;
const WANT_PART = /\b(chahiye|chaiye|required|need|want|bhejo|dena|pcs?|pise|piece|pc|set|ltr|liter|bumper|filter|pump|brake|clutch|mirror|wiper|headlight|head\s*lamp|mounting|oil|bracket|hose|belt|radiator|horn)\b/i;

function hasPartNumber(text) {
  try {
    const partish = require('../partish');
    return String(text || '')
      .split(/[\s,;:()]+/)
      .map((w) => w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ''))
      .some((w) => /[A-Za-z]/.test(w) && /\d/.test(w) && !require('./tasks').notAPart(w) && partish.isPartNumber(w));
  } catch (_) {
    return false;
  }
}

// What a taught word means counts as what was said ("Q" = why, core/learning).
function taughtMeaning(text) {
  try {
    return require('../learning').wordsIn(text).map((w) => w.meaning).join(' ');
  } catch (_) {
    return '';
  }
}

// An order or a bill they ask about: the bot's own reading of that, no new one here (Module 7).
function asksAboutOrder(said) {
  try {
    return Boolean(require('./orderStatus').askedIn(said, 'customer'));
  } catch (_) {
    return false;
  }
}

// -> { intent, sure }. "sure" is false when a model might read it better.
function intentOf(row) {
  const said = String(row.text || '').trim();
  if (isNotice(said)) return { intent: 'general', sure: true };
  const text = (row.is_caption ? said : said + ' ' + taughtMeaning(said)).trim();
  if (row.kind === 'reaction' || row.kind === 'deleted') return { intent: 'general', sure: true };
  if (!text) return { intent: 'general', sure: false };
  if (DECISION.test(said)) return { intent: 'instruction', sure: true };
  if (WANTS_PERSON.test(text)) return { intent: 'complaint', sure: false };
  if (!row.is_caption && (YES_WORD.test(said) || NO_WORD.test(said))) return { intent: 'confirmation', sure: true };
  if (CANCEL.test(text)) return { intent: 'cancellation', sure: false };
  if (!row.is_caption && asksAboutOrder(said)) return { intent: 'order_status', sure: false };
  if (PAYMENT.test(text)) return { intent: 'payment', sure: false };
  if (COMPLAINT.test(text)) return { intent: 'complaint', sure: false };
  if (hasPartNumber(said)) return { intent: AVAILABILITY.test(text) ? 'availability' : PRICE.test(text) ? 'quotation' : 'part_search', sure: true };
  if (PRICE.test(text)) return { intent: 'quotation', sure: false };
  if (AVAILABILITY.test(text)) return { intent: 'availability', sure: false };
  if (ORDER_WORD.test(text)) return { intent: 'order', sure: false };
  if (WANT_PART.test(text)) return { intent: 'part_search', sure: false };
  if (HELLO.test(said) || ACK.test(said)) return { intent: 'general', sure: true };
  if (/\b(why|kyu|kyun|kyon)\b/i.test(text)) return { intent: 'general', sure: false };
  return { intent: 'general', sure: false };
}

const ATTACHMENT = [
  [/ledger/i, 'ledger'],
  [/\b(invoice|bill|inv)\b/i, 'bill'],
  [/proforma/i, 'proforma'],
  [/\b(cn|credit\s*note)\b/i, 'credit_note'],
  [/\b(so|sales\s*order|odoo_so)\b/i, 'sales_order'],
  [/\b(cheque|chq)\b/i, 'cheque'],
  [/\b(payment|upi|neft|rtgs|utr|paid)\b/i, 'payment'],
  [/\b(dispatch|dispatched|docket|courier|lr)\b/i, 'dispatch_proof'],
];
// From what it is called and what was written with it. Nobody opens the file here, so most stay "unread".
function attachmentMeaning(row, role, fileName) {
  if (['text', 'reaction', 'deleted', 'edit'].includes(row.kind)) return null;
  if (row.kind === 'voice') return 'voice_unread';
  if (['location', 'contact', 'sticker'].includes(row.kind)) return row.kind;
  const words = `${fileName || ''} ${row.text || ''}`;
  for (const [re, name] of ATTACHMENT) if (re.test(words)) return name;
  if (row.kind === 'image' && /^\s*\d+\s*(set|pise|pcs?|piece|peti|nos?)\s*$/i.test(row.text || '')) return 'part_photo_with_quantity';
  return isOurPeople(role) ? `staff_${row.kind}_unread` : `${row.kind}_unread`;
}

// ------------------------------------------------------------- to whom

// -> { audience, target, sure, why }. audience: bot | customer | employee | person | group | unknown
function audienceOf(row, role, { quoted = null, lastInChat = null, justAfterBot = false } = {}) {
  const ours = isOurPeople(role);
  if (row.chat_type === 'individual') return { audience: 'bot', target: null, sure: true, why: 'a chat with the bot' };
  // A decision on one of our numbers is for the bot, whoever writes it (4 Nov, live: "OK PAY-UKU2"
  // in the collection group, which the bot rightly answers).
  if (DECISION.test(String(row.text || '').trim())) return { audience: 'bot', target: null, sure: true, why: 'a decision on one of our reference numbers' };
  try {
    if (require('../groupCustomer').addressedToBot(row.text)) return { audience: 'bot', target: null, sure: true, why: 'called the bot' };
  } catch (_) {
    /* below */
  }
  if (row.mentions && row.mentions.length) return { audience: 'person', target: row.mentions[0], sure: true, why: '@mention' };
  if (quoted) {
    if (quoted.dir === 'out' && quoted.sender_kind === 'bot') return { audience: 'bot', target: null, sure: true, why: "swiped on the bot's message" };
    if (quoted.sender_kind === 'staff' || quoted.sender_kind === 'admin' || quoted.dir === 'out') return { audience: 'employee', target: quoted.sender_name || quoted.sender_phone, sure: true, why: "swiped on our staff's message" };
    if (quoted.sender_phone !== row.sender_phone) return { audience: ours ? 'customer' : 'person', target: quoted.sender_name || quoted.sender_phone, sure: true, why: "swiped on someone's message" };
    return { audience: 'unknown', target: null, sure: false, why: 'swiped on their own message' };
  }
  try {
    const named = require('../teamNames').namesOurPerson(row.text);
    if (named) return { audience: 'employee', target: null, sure: true, why: 'names one of our people' };
  } catch (_) {
    /* below */
  }
  if (ours) return { audience: 'unknown', target: null, sure: false, why: 'our staff with no quote or name: for the customer or the team, not known' };
  if (justAfterBot) return { audience: 'bot', target: null, sure: true, why: 'straight after the bot, nobody between' };
  if (lastInChat && lastInChat.dir === 'in' && ['staff', 'admin'].includes(lastInChat.sender_kind)) return { audience: 'unknown', target: null, sure: false, why: 'straight after our staff: could be for them' };
  return { audience: 'group', target: null, sure: false, why: 'no one named: to whoever answers' };
}

// ------------------------------------------------------------- does it answer what we asked

// -> { value: yes | no | ambiguous | null, answersPending, answersMsgId, why }
function confirmationOf(row, pending, thread, role, otherPending = null) {
  const said = String(row.text || '').trim();
  // A yes in the group while we asked someone else: not theirs to answer, and not nothing.
  if (!pending && otherPending && row.kind === 'text' && (YES_WORD.test(said) || NO_WORD.test(said) || ACK.test(said))) return { value: 'ambiguous', answersPending: false, answersMsgId: otherPending.msgId, why: 'a yes or no while our question to someone else is open' };
  if (!pending) return { value: null, answersPending: false, answersMsgId: null, why: 'no open question of ours' };
  // Words on a photo are about that photo (Kalra, 3 Nov: "1set", "4pise").
  if (row.is_caption || (row.kind !== 'text' && row.kind !== 'voice')) return { value: null, answersPending: false, answersMsgId: null, why: 'a caption or attachment is never an answer' };
  const quotedOurs = row.quoted_id && row.quoted_id === pending.msgId;
  const quotedOther = row.quoted_id && !quotedOurs;
  if (quotedOther) return { value: null, answersPending: false, answersMsgId: null, why: 'swiped on another message' };
  const yes = YES_WORD.test(said);
  const no = NO_WORD.test(said);
  const ack = ACK.test(said);
  if (!yes && !no && !ack) return { value: null, answersPending: false, answersMsgId: null, why: 'not a yes or no' };
  // In a group a yes counts from the one asked: the conversation's owner, or our own people.
  const theirs = row.chat_type === 'individual' || !thread || !thread.owner_phone || thread.owner_phone === row.sender_phone || isOurPeople(role);
  if (!theirs && !quotedOurs) return { value: 'ambiguous', answersPending: false, answersMsgId: pending.msgId, why: 'a yes or no from someone else in the group' };
  if (ack) return { value: 'ambiguous', answersPending: true, answersMsgId: pending.msgId, why: '"ok" may only mean heard: never an order confirmation' };
  return { value: yes ? 'yes' : 'no', answersPending: true, answersMsgId: pending.msgId, why: quotedOurs ? 'swiped on our question' : 'straight answer to our open question' };
}

// ------------------------------------------------------------- new or going on

function continuationOf(row, thread, threadIsNew, intent) {
  if (threadIsNew) return 'new';
  if (row.quoted_id) return 'continuation';
  const known = new Set((thread && thread.parts ? thread.parts : []).map((p) => p.partNo));
  if (known.size && hasPartNumber(row.text)) {
    const fresh = String(row.text).toUpperCase().split(/[\s,;:()]+/).some((w) => /[A-Z]/.test(w) && /\d/.test(w) && w.length >= 6 && !known.has(w));
    if (fresh) return 'new_enquiry_same_conversation';
  }
  if (intent === 'part_search' && !hasPartNumber(row.text)) return 'unknown';
  return 'continuation';
}

// ------------------------------------------------------------- does it need a reply

// -> { value: yes | no | clarify, why }
function responseOf({ row, role, audience, intent, confirmation, takenOver, attachment = null }) {
  if (takenOver) return { value: 'no', why: 'a person has taken this chat over' };
  if (row.kind === 'reaction' || row.kind === 'deleted') return { value: 'no', why: 'a reaction or a deletion' };
  if (isNotice(row.text)) return { value: 'no', why: 'a notice from WhatsApp, nobody said anything' };
  if (audience.audience === 'employee' || audience.audience === 'person') return { value: 'no', why: `for someone else: ${audience.why}` };
  // Our person's payment or cash note is the bot's to take to the collection group (31 Oct). Any other
  // file of theirs needs no reply (live: a staff ledger PDF got one).
  if (isOurPeople(role) && audience.audience !== 'bot' && row.dir === 'in' && (['payment', 'cheque'].includes(attachment) || require('../groupPayment').mentionsCash(row.text))) return { value: 'yes', why: 'our person sent a payment or a cash note: the bot takes it to the collection group' };
  if (isOurPeople(role) && audience.audience !== 'bot') return { value: 'no', why: 'our staff, not speaking to the bot: kept as context only' };
  if (audience.audience === 'customer') return { value: 'no', why: 'our staff speaking to the customer' };
  if (confirmation.value === 'ambiguous') return { value: 'clarify', why: confirmation.why };
  // A customer's photo or file is read even straight after our staff: it may be a payment or a part.
  if (row.dir === 'in' && FILE_KINDS.includes(row.kind)) return { value: 'yes', why: 'a photo or file for the bot to read' };
  if (audience.audience === 'unknown') return { value: 'no', why: `not known to be for the bot: ${audience.why}` };
  if (ACK.test(String(row.text || '').trim()) && !confirmation.answersPending) return { value: 'no', why: 'an acknowledgement with nothing open' };
  if (row.dir === 'in' && row.kind !== 'text' && !row.text) return { value: 'yes', why: 'an attachment for the bot to read' };
  if (intent === 'general' && !String(row.text || '').trim()) return { value: 'no', why: 'nothing said' };
  return { value: 'yes', why: 'for the bot' };
}

// ------------------------------------------------------------- all of it

// `seen`: { quoted, lastInChat, thread (as it was before this message), threadIsNew, fileName }
function analyse(row, seen = {}) {
  const { otherPending = null, quoted = null, lastInChat = null, thread = null, threadIsNew = false, fileName = null, customerPhone = null, groupLinked = false, internalGroup = false, takenOver = false, now = row.at } = seen;
  const r = senderRole(row, { customerPhone, groupLinked, internalGroup });
  const justAfterBot = Boolean(lastInChat && lastInChat.dir === 'out' && lastInChat.sender_kind === 'bot' && now - lastInChat.at < 10 * 60 * 1000);
  const audience = audienceOf(row, r.role, { quoted, lastInChat, justAfterBot });
  const pending = thread ? thread.pending_bot : null;
  const confirmation = confirmationOf(row, pending, thread, r.role, otherPending);
  const { intent, sure } = intentOf(row);
  const finalIntent = intent === 'confirmation' && !confirmation.answersPending ? 'general' : intent;
  const attachment = attachmentMeaning(row, r.role, fileName);
  const response = responseOf({ row, role: r.role, audience, intent: finalIntent, confirmation, takenOver, attachment });
  return {
    msg_key: row.msg_key,
    chat_key: row.chat_key,
    thread_id: thread ? thread.id : null,
    at: row.at,
    sender_role: r.role,
    role_source: r.source,
    audience: audience.audience,
    audience_target: audience.target,
    audience_sure: audience.sure,
    intent: finalIntent,
    intent_sure: sure && finalIntent === intent,
    intent_source: 'rules',
    attachment,
    continuation: continuationOf(row, thread, threadIsNew, finalIntent),
    confirmation: confirmation.value,
    answers_pending: confirmation.answersPending,
    answers_msg_id: confirmation.answersMsgId,
    needs_response: response.value,
    reasons: { role: r.source, audience: audience.why, confirmation: confirmation.why, response: response.why },
    version: VERSION,
  };
}

// The model may only name an intent the rules could not. Off unless switched on.
const INTENTS = ['part_search', 'availability', 'quotation', 'order', 'order_status', 'payment', 'complaint', 'cancellation', 'instruction', 'general'];
async function refineIntent(insight, row, ai = require('../ai')) {
  if (!config.conversationEngine.intelligenceModel || insight.intent_sure || !row.text) return insight;
  if (!ai.modelAvailable() && !ai._stubbed()) return insight;
  try {
    const r = await ai._model(
      `A message in a WhatsApp chat of an Indian car-parts dealer, in Hinglish. Return ONLY JSON {"intent": one of ${INTENTS.join(', ')}}. A shop or person's name with nothing else, from a salesman, is instruction. Sent by: ${insight.sender_role}.`,
      JSON.stringify({ message: String(row.text).slice(0, 400), isCaption: row.is_caption, learned: taughtMeaning(row.text) }),
      { timeoutMs: 8000 },
    );
    if (r && INTENTS.includes(r.intent)) return { ...insight, intent: r.intent, intent_source: 'model' };
  } catch (_) {
    /* the rules' answer stands */
  }
  return insight;
}

module.exports = { analyse, refineIntent, senderRole, audienceOf, confirmationOf, intentOf, attachmentMeaning, responseOf, VERSION };
