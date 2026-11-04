'use strict';
// HUMAN HANDOVER, MODULE 6 (founder, 3 Nov). In shadow: who is handling each conversation, what is
// waiting for them, and what the bot would do when they stop. Sends nothing and holds nothing: the
// live takeover (core/takeover) still decides, and is only read here.
//
//   bot               nobody else is on it
//   taken_over        the dashboard's takeover, for the whole chat, a group or a 1:1 alike
//   staff_engaged     our person replied in this conversation; a group's other conversations go on
//   addressed_person  a customer spoke to a named person, who has not replied yet
//
// A 1:1 chat is one conversation. A group has one per customer thread (Module 1), so Ravi talking to
// an agent does not stop the bot for Sunil in the same group.
//
// WHEN IT ENDS. A dashboard takeover ends when handed back, as it does today. A staff reply ends
// after CONVERSATION_HANDOVER_HOLD_MIN quiet minutes, seen at the next message. A customer calling
// the bot, or swiping on its message, ends it at once. A message to a named person does NOT run out:
// nobody else should answer it, and only that person replying moves it. Ending closes no job: what
// was unanswered goes into the plan, in order, as core/takeover's handback does.
//
// HANDLED IS NOT ANSWERED. Whether a staff reply answered or only promised ("check kar raha hoon")
// takes the model, which costs credit. So it stays `replied_to`, and the plan says to read it.
const config = require('../../config');

const KEEP = 50;
const TEXT = 300;
const SOFT = ['staff_engaged'];
const WORKING_MS = 5 * 60 * 1000;

const enabled = () => config.conversationEngine.handover === 'shadow';
const holdMs = () => config.conversationEngine.handoverHoldMin * 60 * 1000;

const scopeOf = (row, thread) => (row.chat_type === 'group' ? `${row.chat_key}|${thread ? thread.id : 'none'}` : row.chat_key);
const whoSaid = (row) => row.sender_name || row.sender_phone || (row.dir === 'out' ? (row.sender_kind === 'admin' ? 'Admin' : 'Bot') : 'Someone');
const entry = (row) => ({ msgId: row.msg_id || row.msg_key, by: whoSaid(row), phone: row.sender_phone || null, at: row.at, text: String(row.text || '').slice(0, TEXT) });
const ids = (list) => new Set(list.map((e) => e.msgId));
const merged = (...lists) => {
  const out = new Map();
  for (const l of lists) for (const e of l || []) if (!out.has(e.msgId)) out.set(e.msgId, e);
  return [...out.values()].sort((a, b) => a.at - b.at).slice(-KEEP);
};
const blank = (row, thread) => ({ scope_key: scopeOf(row, thread), chat_key: row.chat_key, thread_id: thread ? thread.id : null, state: 'bot', person: null, since: null, last_at: null, pending: [], replied_to: [], staff_replies: [] });
const cleared = (s) => ({ ...s, state: 'bot', person: null, since: null, last_at: null, pending: [], replied_to: [], staff_replies: [] });

function ackOnly(text) {
  try {
    return require('../takeover')._ackByList(text);
  } catch (_) {
    return false;
  }
}

// WHAT THE BOT WOULD DO WHEN IT ENDS: the latest unanswered message, once, knowing all of it. The
// same order as core/takeover's handback.
function planOf(s) {
  const skip = s.replied_to.map((e) => e.msgId);
  const latest = s.pending[s.pending.length - 1];
  if (!latest) {
    if (s.replied_to.length) return { action: 'read_staff_reply', why: 'our person replied: answered, or only promised?', repliedTo: s.replied_to, staffReplies: s.staff_replies, skip };
    return { action: 'nothing', why: 'nothing is waiting' };
  }
  if (ackOnly(latest.text)) return { action: 'silence', why: 'the last they said was only thanks or ok', skip: [...skip, ...s.pending.map((e) => e.msgId)] };
  return { action: 'answer', answer: latest, catchUp: merged(s.pending, s.replied_to, s.staff_replies), skip };
}

// Our person replied. A swipe on one message covers that one; otherwise all that was waiting.
function engage(s, row, thread, events, from) {
  const waiting = merged(s.pending, (thread && thread.unresolved) || []);
  const one = row.quoted_id ? waiting.find((e) => e.msgId === row.quoted_id) : null;
  const replied = one ? [one] : waiting;
  const left = one ? waiting.filter((e) => e.msgId !== one.msgId) : [];
  const next = {
    ...s,
    state: s.state === 'taken_over' ? 'taken_over' : 'staff_engaged',
    person: whoSaid(row),
    since: s.state === 'bot' || s.state === 'addressed_person' ? row.at : s.since,
    last_at: row.at,
    pending: left,
    replied_to: merged(s.replied_to, replied),
    staff_replies: merged(s.staff_replies, [entry(row)]),
  };
  if (from !== next.state) events.push({ event: 'staff_engaged', from, to: next.state, detail: { person: next.person, covered: replied.length, left: left.length } });
  return next;
}

// -> { next, events }. No database, nothing sent: the whole of the decision.
function decide(prev, { row, insight = null, thread = null, takenOver = false, now = row.at, hold = holdMs() }) {
  let s = prev || blank(row, thread);
  const events = [];
  const say = (event, from, to, detail = {}) => events.push({ event, from, to, detail });

  // What has ended since the last message, before this one is read.
  if (s.state === 'taken_over' && !takenOver) {
    say('handed_back', 'taken_over', 'bot', { plan: planOf(s) });
    s = cleared(s);
  } else if (SOFT.includes(s.state) && !takenOver && s.last_at && now - s.last_at > hold) {
    say('quiet_resume', s.state, 'bot', { plan: planOf(s), person: s.person });
    s = cleared(s);
  }
  if (takenOver && s.state !== 'taken_over') {
    say('taken_over', s.state, 'taken_over', {});
    s = { ...s, state: 'taken_over', since: s.since || now, pending: merged(s.pending, (thread && thread.unresolved) || []) };
  }

  if (row.dir === 'in') {
    if (row.kind === 'reaction' || row.kind === 'deleted') return { next: s, events };
    const a = insight ? insight.audience : 'unknown';
    if (row.sender_kind === 'staff' || row.sender_kind === 'admin') {
      if (a === 'bot' || a === 'employee') return { next: s, events }; // to the bot, or to each other
      const waiting = ((thread && thread.unresolved) || []).length > 0 || s.pending.length > 0;
      if (a === 'customer' || waiting || s.state !== 'bot') s = engage(s, row, thread, events, s.state);
      return { next: s, events };
    }
    if (s.state === 'taken_over') return { next: { ...s, pending: merged(s.pending, [entry(row)]) }, events };
    if (a === 'bot' && insight && insight.audience_sure && s.state !== 'bot') {
      say('customer_called_bot', s.state, 'bot', { plan: planOf({ ...s, pending: merged(s.pending, [entry(row)]) }), why: insight.reasons && insight.reasons.audience });
      return { next: cleared(s), events };
    }
    if (a === 'employee' || a === 'person') {
      const from = s.state;
      const next = { ...s, pending: merged(s.pending, [entry(row)]) };
      if (from === 'bot') {
        next.state = 'addressed_person';
        next.person = (insight && insight.audience_target) || null;
        next.since = row.at;
        next.last_at = row.at;
        say('addressed_person', from, next.state, { person: next.person, why: insight && insight.reasons && insight.reasons.audience });
      }
      return { next, events };
    }
    if (s.state !== 'bot') return { next: { ...s, pending: merged(s.pending, [entry(row)]) }, events };
    return { next: s, events };
  }

  if (row.delivery === 'failed') return { next: s, events }; // it reached nobody
  if (row.sender_kind === 'admin') return { next: engage(s, row, thread, events, s.state), events };
  // THE BOT SPOKE WHILE A PERSON WAS ON IT. What this module exists to measure. Collection work still
  // passes a takeover on purpose (founder, 2 Nov), so a reply with one of our numbers is marked.
  if (s.state !== 'bot') {
    // THE BOT ANSWERED OUR PERSON: they were working with it, not handling the customer by hand (4 Nov,
    // replay of real messages: Mukesh Bhagat's order in a customer group, and its draft SO).
    const lastStaff = s.staff_replies[s.staff_replies.length - 1];
    const lastWaiting = s.pending[s.pending.length - 1];
    if (s.state === 'staff_engaged' && lastStaff && lastStaff.phone && (!lastWaiting || lastStaff.at > lastWaiting.at) && row.at - lastStaff.at < WORKING_MS) {
      say('bot_answered_our_person', s.state, s.staff_replies.length === 1 ? 'bot' : s.state, { person: s.person });
      return { next: s.staff_replies.length === 1 ? cleared(s) : s, events };
    }
    const { OUR_REF } = require('./tasks');
    const handled = row.quoted_id && ids(s.replied_to).has(row.quoted_id);
    say(handled ? 'bot_answered_handled' : 'bot_spoke_during_handover', s.state, s.state, { person: s.person, ourReference: OUR_REF.test(String(row.text || '')), text: String(row.text || '').slice(0, 160) });
  }
  return { next: s, events };
}

function takenOverNow(chatKey) {
  try {
    return Boolean(require('../takeover').active(chatKey.startsWith('g:') ? `wag-${chatKey.slice(2)}@whapi` : chatKey.slice(2) + '@cloud'));
  } catch (_) {
    return false;
  }
}

// A CUSTOMER'S NEW CONVERSATION BRINGS IT ALONG. A "hello", or days of quiet, starts a new thread in a
// group, and a message to Prateek Sir must not be left behind on the old one.
async function carriedOver(r, row, thread, scope) {
  if (row.chat_type !== 'group' || row.dir !== 'in' || row.sender_kind !== 'customer' || !row.sender_phone) return null;
  const list = await r.handoverStates(row.chat_key);
  const old = list.find((s) => s.state !== 'bot' && s.state !== 'taken_over' && s.scope_key !== scope && s.pending.concat(s.replied_to).some((e) => (e.phone ? e.phone === row.sender_phone : e.by === whoSaid(row))));
  if (!old) return null;
  await r.saveHandoverState(cleared(old));
  return { ...old, scope_key: scope, thread_id: thread ? thread.id : null };
}

async function observe(r, row, { insight = null, thread = null, own = false } = {}) {
  if (!enabled() || own) return [];
  const scope = scopeOf(row, thread);
  const prev = (await r.handoverState(scope)) || (await carriedOver(r, row, thread, scope));
  const { next, events } = decide(prev, { row, insight, thread, takenOver: takenOverNow(row.chat_key) });
  if (next !== prev && (prev || next.state !== 'bot')) await r.saveHandoverState(next);
  for (const e of events) await r.insertHandoverEvent({ scope_key: scope, chat_key: row.chat_key, msg_key: row.msg_key, at: row.at, event: e.event, state_from: e.from, state_to: e.to, detail: e.detail });
  return events;
}

// For the context: who is on what in this chat. Read only.
async function current(r, chatKey) {
  if (!enabled()) return [];
  const list = await r.handoverStates(chatKey);
  return list.filter((s) => s.state !== 'bot').map((s) => ({ state: s.state, person: s.person, threadId: s.thread_id, since: s.since, waiting: s.pending, repliedTo: s.replied_to, staffReplies: s.staff_replies, whenItEnds: planOf(s) }));
}

module.exports = { enabled, observe, decide, planOf, current };
