'use strict';
// THE AGENT LEARNS FROM ITS OWN CAUGHT MISTAKES (founder, 3 Oct: "learn
// from each and every msg and dont halicunate").
//
// Every reply the guards in agent/index stop — a price no tool gave, a
// request "sent for approval" that was not, an account "under approval" that
// is not, a request id it made up — is written down here, and the most
// recent of each kind go back into every conversation's instructions as a
// lesson: what it wrote, and why it was not sent. The guards still stop the
// next one; the lesson is so there is no next one.
//
// Only what the agent itself wrote is kept (a customer's words never become
// an instruction), phone numbers are taken out, and it is a list of things
// NOT to do, so nothing here can make it say anything new.
const store = require('../store');

const KEEP_DAYS = 14;
const PER_KIND = 2;
const RULES = {
  invented_money: 'Write only prices and totals a tool gave you, exactly as given. Never multiply, round or work out a total yourself.',
  false_approval: 'Say something went for approval ONLY when a tool did it this turn and returned its request id.',
  account_pending: 'Say an account is under approval ONLY when the instructions name its filed request. An open form is not a request: nothing has been sent.',
  invented_id: 'Give a request / order / reference id ONLY when a tool returned that exact id. Never make one up.',
  false_handoff: 'Say a senior / the team / someone will check, confirm or call ONLY by calling ask_a_person. If you can answer it with a tool, do; never promise a follow-up nobody will make.',
  false_order: 'Say an order is placed / punched / booked ONLY when confirm_order (or a status tool) shows it. A part in the cart is not an order.',
  // Was missing, so these were never kept (QA review Phase 3).
  account_created: 'Say an account is created / open ONLY when the account form tool created it or a tool found it on the portal.',
};

function all() {
  const st = store.load();
  if (!Array.isArray(st.agentLessons)) st.agentLessons = [];
  return st.agentLessons;
}

function scrub(text) {
  return String(text || '')
    .replace(/\+?\d[\d\s-]{8,}\d/g, '<number>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

function record(kind, chatId, reply, detail) {
  if (!RULES[kind]) return;
  const list = all();
  list.push({ at: Date.now(), kind, chatId: chatId || null, wrote: scrub(reply), detail: detail ? scrub(detail) : null });
  const cutoff = Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000;
  const kept = list.filter((l) => l.at >= cutoff).slice(-60);
  list.length = 0;
  list.push(...kept);
  store.save();
  store.log('agent', `lesson kept (${kind})${chatId ? ' from ' + chatId : ''}`);
}

// The lessons, for the instructions. '' when there are none.
//
// EVERY CHAT GETS THE RULE; ONLY ITS OWN CHAT GETS THE EXAMPLE (QA review
// Phase 3): what the agent wrote to one customer carries their name, firm and
// parts, and was shown to everyone else.
function note(chatId) {
  const cutoff = Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000;
  const recent = all().filter((l) => l.at >= cutoff);
  if (!recent.length) return '';
  const lines = [];
  for (const kind of Object.keys(RULES)) {
    const of = recent.filter((l) => l.kind === kind);
    if (!of.length) continue;
    const mine = chatId ? of.filter((l) => l.chatId === chatId).slice(-PER_KIND) : [];
    lines.push(`- ${RULES[kind]} (Caught ${of.length} time(s) lately${mine.length ? ', here too, e.g.: ' + mine.map((l) => '"' + l.wrote + '"' + (l.detail ? ' [' + l.detail + ']' : '')).join('; ') : ''})`);
  }
  return lines.length ? 'MISTAKES YOU MADE RECENTLY — these replies were stopped before sending. Do not repeat them:\n' + lines.join('\n') : '';
}

module.exports = { record, note, RULES };
