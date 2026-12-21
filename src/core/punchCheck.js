'use strict';
// THE PUNCH CHECK (founder, 13 Nov: "before any punch, a separate strict check reads the actual reply to the draft. bot
// understand what agent saying never make mistake again bot should be agentic not work on specific reply"; live, Amit
// Kumar, Om Automobile: to the draft SO he wrote "Disc setup nhi hai" — the discount is not set up — and the agent read it
// as a yes and punched order 3773 at full price).
//
// Before any order is punched — an agent's (place_order) or a customer's own (confirm_order) — a second model, with no
// stake in the conversation, reads what the person actually sent in answer to the draft SO, next to that draft, and says
// whether it is a clear go-ahead to punch THIS order now. It reads meaning, never keywords: "haan", "ok kar do", "👍",
// "theek hai punch karo" go; a complaint ("disc setup nhi hai"), a question ("rate kam hoga?"), a change ("2 hi karo"),
// a no, or anything unclear does not. Only "yes" punches. When the check cannot be made (no model, a timeout), nothing is
// punched: they are asked once more, plainly.
const ai = require('./ai');
const store = require('../store');

const SYSTEM = `You guard the moment a sales order is punched (placed and confirmed) on the company's dealer portal. A draft sales order was sent to the person below on WhatsApp with the question "Sahi hai? (haan / nahi)" — is it correct, shall we punch it. Read what they sent back and decide what it MEANS, as a careful human sales coordinator would. They write in Hindi, Hinglish or English, often short, with typos and slang.

Decide one of:
- "yes": a clear go-ahead to punch exactly this order now (e.g. "haan", "ha ji", "yes", "ok", "theek hai", "kar do", "kardo", "kar dijiye", "bill kar do", "bill kar dijiye", "bill bana do", "punch karo", "done", "sahi hai", a positive emoji reaction to the draft question).
- "no": they say it is not right / do not punch, without naming a change.
- "cancel": they want to drop this order entirely.
- "change": they want something in it different first — a part, a quantity, a price, a discount — and do not (yet) say to bill.
- "change_and_yes": in the same message they name a change (add a part, a quantity for a part, a part just shown to them) AND tell us to bill / punch it ("2pcs bill kar dijiye", "45201M65M01 1pc bill kar do", "ye bhi add karke bill kar do").
- "question": they ask something that must be answered before they decide.
- "problem": they point out something wrong or missing (e.g. a discount that is not set up, a wrong rate, a wrong customer) — even without asking for a change outright.
- "other": anything else, or you are not sure.

Naming one part or a quantity together with "bill kar dijiye" confirms that line; it NEVER means "drop the other lines" unless they say so plainly ("sirf ye", "only this", "baaki hata do", "dusra nahi chahiye"). A bare quantity ("2pcs") is for the part shown to them last, which may not be in the draft yet. If what they name is already in the draft exactly as they say it, with "bill kar dijiye", it is "yes".
When in any doubt, it is NOT "yes". A message that mentions a problem with the rate, the discount, the customer, the stock or the parts is never "yes", even if it also says "ok". A reply about something unrelated to this order is "other".

Answer with JSON only: {"decision": "...", "why": "<one short line in English: what they mean>"}`;

// The draft as the person saw it, for the model to read their reply against.
function draftText(order, customerName) {
  const lines = (order.lines || []).map((l) => {
    const rate = Number(l.rate) || Number(l.price) || 0;
    const disc = Number(l.discountPercent) || 0;
    return `- ${l.partNo || l.item} × ${Number(l.qty) || 0}${rate ? ` @ Rs ${rate}` : ''}${disc ? ` (${disc}% discount)` : ' (no discount)'}`;
  });
  return `Customer: ${customerName || (order.portalCustomer && order.portalCustomer.name) || 'unknown'}\nDraft SO lines:\n${lines.join('\n')}`;
}

// What they sent: the words, a reaction, and the message they swiped onto, if any.
function replyText(message) {
  if (!message) return '';
  const bits = [];
  const quoted = message.quotedText || message.quoted || (message.context && message.context.text) || null;
  if (quoted && typeof quoted === 'string') bits.push(`(Swiped onto our message: "${quoted.slice(0, 300)}")`);
  if (message.reaction && message.reaction.emoji) bits.push(`(Reacted ${message.reaction.emoji} to our message)`);
  const words = String(message.text || message.body || message.caption || '').trim();
  if (words) bits.push(words.slice(0, 1200));
  // A VOICE NOTE: its words, as written down by machine (founder, 14 Dec: "also voice note work").
  else if (message._transcript) bits.push(`(Voice note, written down by machine:) ${String(message._transcript).trim().slice(0, 1200)}`);
  return bits.join('\n');
}

const seen = new Map(); // one reading per message: the same message is never read twice
const keyOf = (message, order) => `${order.id}|${(message && (message.id || message.wamid)) || ''}|${replyText(message)}`;
// The cart as it stood when the message was read: parts and quantities.
const cartOf = (order) => (order.lines || []).map((l) => `${String(l.partNo || l.item || '').toUpperCase()}x${Number(l.qty) || 0}`).sort().join(',');

// -> { go: boolean, decision, why }
async function check({ message, order, customerName, chatId } = {}) {
  const reply = replyText(message);
  const tag = `${chatId || '?'} ${order && order.id}`;
  if (!order) return { go: false, decision: 'other', why: 'no order' };
  if (!reply) {
    store.log('punch-check', `${tag}: nothing to read in their message — not punched`);
    return { go: false, decision: 'other', why: 'no reply text to read' };
  }
  const k = keyOf(message, order);
  if (seen.has(k)) {
    const was = seen.get(k);
    // CHANGE, THEN BILL (founder, 21 Dec: "check vinood motor reg group why bot not punch order"; live, Vinod Automobile
    // Reg, ORD-2778: "2pcs bill kar dijiye" for the part just shown was read as a change, the part was added, and a draft
    // went out instead of the bill). Their message already said to bill: once the cart has changed since it was read,
    // the same message punches it.
    if (was.decision === 'change_and_yes' && was.cart !== cartOf(order)) {
      const out = { go: true, decision: 'yes', why: 'the change they named is made; they said to bill it' };
      store.log('punch-check', `${tag}: "${reply.replace(/\s+/g, ' ').slice(0, 80)}" → change made — punch`);
      return out;
    }
    return was;
  }
  let out;
  if (!ai.modelAvailable() && !ai._stubbed()) {
    out = { go: false, decision: 'unchecked', why: 'the check could not be made' };
  } else {
    try {
      const r = await ai._model(SYSTEM, `${draftText(order, customerName)}\n\nTheir reply to the draft:\n${reply}`, { feature: 'order punch check', timeoutMs: 15000 });
      const decision = String((r && r.decision) || 'other').toLowerCase().trim();
      out = { go: decision === 'yes', decision, why: String((r && r.why) || '').slice(0, 200), cart: cartOf(order) };
    } catch (e) {
      out = { go: false, decision: 'unchecked', why: 'the check could not be made: ' + String((e && e.message) || e).slice(0, 80) };
    }
  }
  seen.set(k, out);
  if (seen.size > 500) seen.delete(seen.keys().next().value);
  store.log('punch-check', `${tag}: "${reply.replace(/\s+/g, ' ').slice(0, 80)}" → ${out.decision}${out.go ? ' — punch' : ' — NOT punched'}${out.why ? ' (' + out.why + ')' : ''}`);
  return out;
}

// What the agent is told when it is not a go-ahead: nothing was punched, deal with what they actually said.
function notGoNote(r, toolName) {
  const what = {
    no: `They said the draft is not right: call ${toolName} with answer "no" and ask what to change.`,
    cancel: `They want to drop the order: call ${toolName} with answer "cancel".`,
    change: 'They want a change first: make it with the cart tools, then send the new draft (call ' + toolName + ' with no answer).',
    change_and_yes: `They named a change AND said to bill it: make exactly that change with the cart tools (add or set that part's quantity; NEVER remove any other line), then call ${toolName} with answer "yes" again in this same turn — their message is the go-ahead for the changed order. Do not ask "sahi hai?" again.`,
    question: 'They asked something: answer it first, then ask once whether to place the order as it is.',
    problem: 'They pointed out a problem (for example a discount that is not set up, or a wrong rate): take it seriously — check it, fix what you can with your tools or tell them plainly who will — and only then ask once whether to place the order.',
    unchecked: 'The go-ahead could not be confirmed just now: ask them once, plainly, whether to place the order as in the draft (haan / nahi).',
    other: 'Their message is not a clear go-ahead for this order: reply to what they actually said, then ask once whether to place the order as in the draft (haan / nahi).',
  }[r.decision] || 'Their message is not a clear go-ahead: reply to what they said, then ask once whether to place the order (haan / nahi).';
  return JSON.stringify({
    placed: false,
    notPunched: true,
    theyMeant: r.decision,
    why: r.why || null,
    note: `NOTHING was punched: their message is not a clear "yes" to this draft${r.why ? ` (${r.why})` : ''}. ${what} Never say the order is placed or being placed. Only a clear yes from them punches it.`,
  });
}

module.exports = { check, notGoNote, _internals: { draftText, replyText, SYSTEM, seen } };
