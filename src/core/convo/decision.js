'use strict';
// ONE DECISION PER MESSAGE, STEP 9 OF THE GROUP PLAN (founder, 4 Nov: "build all"). Each incoming
// message gets one of: reply, search, ask, act, escalate, silent, with the reason. Written down beside
// what the bot then did, and read by nothing. It works from Module 2's reading and Module 6's state,
// and repeats neither.
//
// WHAT IT CANNOT DO. The live bot's own model still reads each message and answers: this names the
// kind of answer, it does not write one. So going live (`decide` in CONVERSATION_LIVE, core/convo/live)
// can only keep the bot silent, and only on what is known. Every doubt lets the bot reply.
//
// "sure" is that line. It is true only for a fact: a reaction, a takeover, a swipe on our person's
// message, an @mention, our person answering this very customer. A reading of the words is never sure.
const config = require('../../config');

const ACTIONS = ['reply', 'search', 'ask', 'act', 'escalate', 'silent'];
const FILES = ['image', 'document', 'video'];
const ANSWER_MS = 30 * 60 * 1000;
const ACT_INTENTS = ['payment', 'order', 'cancellation', 'instruction'];
const SEARCH_INTENTS = ['part_search', 'availability', 'quotation'];

const enabled = () => config.conversationEngine.decisions === 'shadow';
const ten = (v) => String(v || '').replace(/\D/g, '').slice(-10);
const said = (action, sure, why, facts = {}) => ({ action, sure: Boolean(sure), why: String(why || '').slice(0, 300), facts });

// Our person replied to this very sender, moments ago (the same test core/convo/live holds on).
function personAnswering(states, row, now, holdMs) {
  if (row.chat_type !== 'group' || !['customer', 'unknown'].includes(row.sender_kind || 'customer')) return null;
  const me = ten(row.sender_phone);
  const name = String(row.sender_name || '').trim();
  return (states || []).find((s) => s.state === 'staff_engaged' && s.last_at && now - s.last_at <= holdMs && [...(s.pending || []), ...(s.replied_to || [])].some((e) => (e.phone ? ten(e.phone) === me : Boolean(name) && e.by === name))) || null;
}

// What a part search still lacks. Only what is written: no number, no part named, no car.
function searchNeeds(text) {
  const { nounIn, carIn } = require('./tasks');
  const cars = require('../vehicle');
  const { numbers } = require('./partSearch').askedIn(text);
  if (numbers.length) return null;
  const noun = nounIn(text);
  if (!noun) return 'which part';
  if (!carIn(text) && !cars.partFitsAnyCar(text) && !cars.namesACar(text)) return 'which car';
  return null;
}

// -> { action, sure, why, facts }. No database, nothing sent.
function decide(row, insight, { states = [], now = row.at, holdMs = config.conversationEngine.handoverHoldMin * 60 * 1000 } = {}) {
  if (!insight) return said('reply', false, 'no reading of this message: the bot decides');
  const why = insight.reasons || {};
  const toBot = insight.audience === 'bot' && insight.audience_sure;

  // Our person's photo with nothing said of it: read, in case it is a payment. Nothing is said unless it is.
  if (insight.needs_response === 'no' && !row.taken_over && row.kind === 'image' && insight.attachment === 'staff_image_unread' && insight.audience === 'unknown') return said('act', false, "our person's photo: read, and nothing said unless it is a payment", { attachment: insight.attachment });
  if (insight.needs_response === 'no') {
    const fact = ['reaction', 'deleted'].includes(row.kind) || row.taken_over || (['employee', 'person'].includes(insight.audience) && insight.audience_sure);
    return said('silent', fact, why.response, { audience: insight.audience });
  }
  // A file is read whoever is talking: a payment must still reach the collection group.
  const file = FILES.includes(row.kind);
  const person = !toBot && !file && personAnswering(states, row, now, holdMs);
  if (person) return said('silent', true, `our person (${person.person || 'staff'}) is answering this customer`, { person: person.person || null });

  if (insight.needs_response === 'clarify') return said('ask', false, why.confirmation || 'not clear what they mean');
  if (insight.answers_pending && ['yes', 'no'].includes(insight.confirmation)) return said('act', false, why.confirmation, { confirmation: insight.confirmation });
  if (file) return said('act', false, why.response || 'a file for the bot to read', { attachment: insight.attachment });
  if (row.kind === 'voice') return said('reply', false, 'a voice note, read by the bot');
  if (insight.intent === 'complaint') return said('escalate', false, 'a complaint, or they want a person', { intent: insight.intent });
  if (ACT_INTENTS.includes(insight.intent)) return said('act', false, `intent: ${insight.intent}`, { intent: insight.intent });
  if (insight.intent === 'order_status') return said('search', false, 'an order or bill: the portal has the answer', { intent: insight.intent, where: 'portal' });
  if (SEARCH_INTENTS.includes(insight.intent)) {
    const lacks = searchNeeds(row.text);
    if (lacks === 'which car') return said('ask', false, 'a part in words with no car', { intent: insight.intent, lacks });
    if (!lacks) return said('search', false, `intent: ${insight.intent}`, { intent: insight.intent, where: 'catalogue' });
  }
  return said('reply', false, why.response || 'for the bot');
}

// Beside what the bot did. A measure to read, not a judgement on who is right.
async function record(r, row, insight, thread) {
  if (!enabled() || row.dir !== 'in') return null;
  const states = r.handoverStates ? await r.handoverStates(row.chat_key).catch(() => []) : [];
  const d = decide(row, insight, { states, now: row.at });
  await r.insertDecision({ msg_key: row.msg_key, chat_key: row.chat_key, thread_id: thread ? thread.id : null, at: row.at, sender_role: insight ? insight.sender_role : null, action: d.action, sure: d.sure, why: d.why, facts: d.facts });
  return d;
}

// The bot spoke: what was waiting in this chat was answered, or at least followed by a reply.
async function settle(r, row) {
  if (!enabled() || row.dir !== 'out' || row.sender_kind !== 'bot' || row.delivery === 'failed') return 0;
  return r.settleDecisions(row.chat_key, row.at - ANSWER_MS, row.at);
}

module.exports = { enabled, decide, record, settle, personAnswering, searchNeeds, ACTIONS };
