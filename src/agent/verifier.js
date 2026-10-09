'use strict';
// EVERY REPLY CHECKED BY THE MODEL, NOT BY PATTERNS (founder, 9 Oct: "make the
// agent fully agentic no regex or deterministic code used"; asked whether the
// reply checks should be "a second AI pass that checks each reply against what
// the tools actually did" — "AI checks replies").
//
// Before a reply goes out, one more model call reads three things — what the
// person wrote, what the tools returned this turn, and the reply — and says
// whether the reply claims anything the tools did not do or say: an order
// placed, a file sent, an account opened, something sent for approval, a
// discount set, a person asked, or a figure (price, quantity, order number,
// amount, date) that came from nowhere. It replaces, for the numbers trying
// the agentic path (core/agentic, STAFF_AGENT_TOOLS), the patterns that did
// the same job (agent/index firstViolation, agent/staff claimsFileSent …).
// Those patterns remain the BACKUP: when the model cannot be reached, this
// returns null and the caller runs them as before.
const store = require('../store');

const SYSTEM = [
  'You check one WhatsApp reply written by the Cartrends sales assistant, BEFORE it is sent.',
  'You get JSON: "theyWrote" (the message being answered), "toolResults" (what our tools returned this turn — the only source of facts) and "reply".',
  'The reply FAILS if it says or implies anything the tool results do not support:',
  '- an order placed / punched / booked (needs a tool result with placed:true and an order number);',
  '- a file, ledger, invoice, PDF, photo or signed bill sent (needs sent:true, filesSent, or a tool saying it sent it);',
  '- an account created or opened, or a request sent / gone for approval (needs a tool result saying so, with its request id);',
  '- a discount set, applied or approved (tools only ever REQUEST a discount);',
  '- a person, the team, a senior or a specialist checking or getting back (needs a tool that actually asked a person);',
  '- any number — a price, total, quantity, order or request number, amount, date — that is not in the tool results or in theyWrote. Small counts (1 to 12) are fine. A total or sum the assistant worked out itself FAILS.',
  'Asking a question, offering to do something, and repeating what the tools said in other words are fine.',
  'Return ONLY JSON: {"ok":true} or {"ok":false,"problem":"<the unsupported claim, in a few words>"}.',
].join('\n');

// -> { ok: true } | { ok: false, problem } | null (could not check: use the patterns).
async function check(reply, { theyWrote = '', toolResults = [] } = {}) {
  const text = String(reply || '').trim();
  if (!text) return { ok: true };
  const ai = require('../core/ai');
  if (!ai.modelAvailable() && !ai._stubbed()) return null;
  const facts = (toolResults || []).map((x) => String(x || '').slice(0, 3000)).slice(-15);
  try {
    const r = await ai._model(SYSTEM, JSON.stringify({ theyWrote: String(theyWrote || '').slice(0, 1500), toolResults: facts, reply: text }), { timeoutMs: 10000 });
    if (r && typeof r.ok === 'boolean') return r.ok ? { ok: true } : { ok: false, problem: String(r.problem || 'it says something the tools did not').slice(0, 240) };
  } catch (e) {
    store.log('verifier', 'reply check failed — the patterns check it instead: ' + String((e && e.message) || e).slice(0, 100));
  }
  return null;
}

// A reply the check stopped, written again from the same facts — by a model
// call with NO tools, so nothing is done twice (a second request_discount
// send:true would file a second request). -> the new reply, or null.
const REWRITE = [
  'You rewrite one WhatsApp reply of the Cartrends sales assistant that was stopped before sending.',
  'You get JSON: "theyWrote", "toolResults" (the only facts), "stopped" (the reply) and "why" (what was wrong).',
  'Write the reply again in the same language and tone, saying ONLY what the tool results support — what was done, what was found, what is still needed — and nothing that was not done. Keep every number exactly as the tool results give it.',
  'Return ONLY JSON: {"reply":"<the new reply>"}.',
].join('\n');

async function rewrite(stopped, why, { theyWrote = '', toolResults = [] } = {}) {
  const ai = require('../core/ai');
  if (!ai.modelAvailable() && !ai._stubbed()) return null;
  try {
    const r = await ai._model(REWRITE, JSON.stringify({ theyWrote: String(theyWrote || '').slice(0, 1500), toolResults: (toolResults || []).map((x) => String(x || '').slice(0, 3000)).slice(-15), stopped: String(stopped || ''), why: String(why || '') }), { timeoutMs: 15000 });
    const text = r && typeof r.reply === 'string' ? r.reply.trim() : '';
    return text || null;
  } catch (e) {
    store.log('verifier', 'rewrite failed: ' + String((e && e.message) || e).slice(0, 100));
    return null;
  }
}

module.exports = { check, rewrite, SYSTEM };
