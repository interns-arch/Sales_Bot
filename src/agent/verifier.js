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

// WHAT WAS SAID EARLIER IN THE CHAT, for the check: an order number given
// yesterday or a price quoted an hour ago is not invented. Labelled as
// earlier talk — a fact, not something done this turn.
function earlier(chatId, n = 12) {
  try {
    const t = require('../core/conversation').turns(chatId).slice(-n - 1, -1);
    if (!t.length) return null;
    return 'Earlier in this chat (said before this turn, not done now): ' + t.map((x) => `${x.role === 'us' ? 'we' : 'they'}: ${String(x.text || '').slice(0, 240)}`).join(' | ');
  } catch (_) {
    return null;
  }
}

// Our office, website and social links — true whatever the tools returned.
const businessFacts = () =>
  'Approved business facts: ' +
  require('./prompt').OFFICE +
  // A vendor is named only by its CT_ code (founder, 20 Oct): "CT_MSP" in a
  // stock line is correct, and a vendor's real name must never replace it.
  '\nVendor codes: stock at a vendor is shown as CT_ plus the initials of its name (e.g. CT_MSP). A CT_ code is correct and approved; never replace it with, or add, a vendor\'s real name.';

const SYSTEM = [
  'You check one WhatsApp reply written by the Cartrends sales assistant, BEFORE it is sent.',
  'You get JSON: "theyWrote" (the message being answered), "toolResults" (what our tools returned this turn — the only source of facts) and "reply".',
  'The reply FAILS if it says or implies anything the tool results do not support:',
  '- an order placed / punched / booked (needs a tool result with placed:true and an order number);',
  '- a file, ledger, invoice, PDF, photo or signed bill sent (needs sent:true, filesSent, or a tool saying it sent it);',
  '- an account created or opened, or a request sent / gone for approval (needs a tool result saying so, with its request id);',
  '- a discount set, applied or approved (tools only ever REQUEST a discount);',
  '- a person, the team, a senior or a specialist checking or getting back (needs a tool that actually asked a person);',
  '- any number — a price, total, quantity, order or request number, amount, date — that is not in the tool results or in theyWrote. Small counts (1 to 12) are fine. A total or sum the assistant worked out itself FAILS;',
  '- anything SET, CHANGED, UPDATED, SAVED, ADDED, REMOVED, CANCELLED or DONE on an account or order — collection days, credit limit, address, name, phone, branch, agent, a cart line, a cancellation — unless a tool result this turn says that exact thing was done (a request filed for approval is NOT done: it is only requested);',
  '- a fact about the customer, their account, stock, a price, an order\'s status, a delivery or a bill that is not in the tool results or in theyWrote.',
  '- a part given for what they asked, when they named a pack size (900 ml, 1 litre, 5 L, 500 g, pack of 5) and the part name in the tool results shows a DIFFERENT size — unless the reply says plainly that their size was not found and offers it as another size to choose (23 Oct, live: 900 ml asked, the 1 L pack given);',
  '- it does not do what theyWrote asks NOW but sends back what they were already given: they told us to go ahead with, send, dispatch or order what is available / in stock (in any words, any language), and the reply only shows the parts or the stock again and asks once more, with no order drafted or placed by a tool this turn (founder, 14 Nov; live, Kalra Motor: "Send available items" got the same list again). Read theyWrote for what they mean, not for exact words;',
  'What the tools returned THIS turn is the current truth and wins over anything said earlier in the chat (a cart emptied earlier and filled now is full).',
  'The last entry of toolResults may be "Approved business facts": our office address, website and social links. They are always true — a reply giving that address, website or those links exactly is supported (17 Oct, live: the office address Shubham asked for was held back).',
  'A claim the tool results only half support FAILS. When you are not sure the tool results support a claim, it FAILS — a reply held back costs a moment, a false one costs the customer\'s trust.',
  'Asking a question, offering to do something, and repeating what the tools said in other words are fine.',
  'Return ONLY JSON: {"ok":true} or {"ok":false,"problem":"<the unsupported claim, in a few words>"}.',
].join('\n');

// THE END OF WHAT THEY WROTE (founder, 5 Nov; live, Car Shoppe): in a group the agent's message starts
// with the talk so far and ends with what they just wrote, so the first 1,500 characters left that
// out, and "16510M65L10 was not asked" stopped the right answer. A long list from one person still fits.
const lastOf = (theyWrote) => String(theyWrote || '').slice(-3000);

// -> { ok: true } | { ok: false, problem } | null (could not check: use the patterns).
async function check(reply, { theyWrote = '', toolResults = [] } = {}) {
  const text = String(reply || '').trim();
  if (!text) return { ok: true };
  const ai = require('../core/ai');
  if (!ai.modelAvailable() && !ai._stubbed()) return null;
  const facts = [...(toolResults || []).map((x) => String(x || '').slice(0, 9000)).slice(-15), businessFacts()];
  try {
    const r = await ai._model(SYSTEM, JSON.stringify({ theyWrote: lastOf(theyWrote), toolResults: facts, reply: text }), { timeoutMs: 10000 });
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
  'Never mention tools, limits, checks, steps or "the system": write to a person about their parts and order, in plain words.',
  'Return ONLY JSON: {"reply":"<the new reply>"}.',
].join('\n');

async function rewrite(stopped, why, { theyWrote = '', toolResults = [] } = {}) {
  const ai = require('../core/ai');
  if (!ai.modelAvailable() && !ai._stubbed()) return null;
  try {
    const r = await ai._model(REWRITE, JSON.stringify({ theyWrote: lastOf(theyWrote), toolResults: [...(toolResults || []).map((x) => String(x || '').slice(0, 9000)).slice(-15), businessFacts()], stopped: String(stopped || ''), why: String(why || '') }), { timeoutMs: 15000 });
    const text = r && typeof r.reply === 'string' ? r.reply.trim() : '';
    return text || null;
  } catch (e) {
    store.log('verifier', 'rewrite failed: ' + String((e && e.message) || e).slice(0, 100));
    return null;
  }
}

module.exports = { _lastOf: lastOf, check, rewrite, earlier, SYSTEM };
