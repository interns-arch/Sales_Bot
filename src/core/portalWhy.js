'use strict';
// WHY THE PORTAL SAID NO, IN PLAIN WORDS (founder, 15 Oct: "why are you
// showing code in the message" — ORD-1186 reached the Sales Head as
// `Dealer Portal POST /purchase-orders/confirm -> HTTP 400 {"detail":...}`).
// What goes on WhatsApp is one sentence a person can act on; the raw error
// stays in the log.
//   portalWhy(errOrText) -> { en, hi }

// Known refusals first: what it means and what to do about it.
const KNOWN = [
  [/No dealer allocations/i, 'the portal would not book these parts without a vendor attached to them', 'portal bina vendor ke in parts ko book nahi kar raha'],
  [/LOSS_BILLING|Loss Billing/i, 'the price is below our cost (loss billing) — it needs the loss approval on the portal', 'rate hamari cost se kam hai (loss billing) — portal pe loss approval chahiye'],
  [/dealer mapping is ambiguous/i, "this customer's account is linked twice on the portal — the portal team has to fix the mapping", 'is customer ka account portal pe do baar juda hai — portal team ko mapping theek karni hogi'],
  [/credit control/i, 'this customer is on credit control (credit limit or overdue bills)', 'customer credit control pe hai (credit limit ya overdue)'],
  [/already exists|duplicate/i, 'it already exists on the portal', 'ye portal pe pehle se hai'],
];

function portalWhy(e) {
  const full = String((e && e.message) || e || '');
  for (const [re, en, hi] of KNOWN) if (re.test(full)) return { en, hi };
  const status = Number((full.match(/HTTP (\d{3})/) || [])[1]) || 0;
  // Down, timed out, or a web page instead of an answer.
  if ((e && e.portalDown) || status >= 500 || /<!DOCTYPE|<html|timed? ?out|ECONN|ETIMEDOUT|fetch failed|aborted/i.test(full)) {
    return { en: 'the Dealer Portal is not answering right now', hi: 'Dealer Portal abhi jawab nahi de raha' };
  }
  // The portal's own sentence, when it gave one short enough to read.
  const said = (full.match(/"(?:detail|message)"\s*:\s*"([^"]{3,160})"/) || [])[1];
  if (said && !/[{}<>]/.test(said)) return { en: `the portal said: "${said}"`, hi: `portal ne kaha: "${said}"` };
  return { en: 'the portal gave an error', hi: 'portal ne error diya' };
}

module.exports = { portalWhy };
