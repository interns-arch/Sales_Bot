'use strict';
// WHY THE PORTAL SAID NO, IN PLAIN WORDS (founder, 15 Oct: "why are you
// showing code in the message" — ORD-1186 reached the Sales Head as
// `Dealer Portal POST /purchase-orders/confirm -> HTTP 400 {"detail":...}`).
// What goes on WhatsApp is one sentence a person can act on; the raw error
// stays in the log.
//   portalWhy(errOrText) -> { en, hi }

// Known refusals first: what it means and what to do about it.
const KNOWN = [
  [/No line is below the required/i, 'the portal sees no loss on the request, though the order shows one', 'portal ko request mein loss nahi dikh raha, jabki order mein dikh raha hai'],
  // Never "no vendor" (founder, 3 Nov: a vendor is not compulsory on the portal; its own
  // screen books the same part without choosing one).
  [/MRP missing or invalid/i, 'a part has no MRP on the portal', 'portal par ek part ka MRP nahi hai'],
  [/No dealer allocations/i, 'the portal did not allocate these parts', 'portal ne in parts ka allocation nahi banaya'],
  [/LOSS_BILLING|Loss Billing/i, 'the price is below our cost (loss billing) — it needs the loss approval on the portal', 'rate hamari cost se kam hai (loss billing) — portal pe loss approval chahiye'],
  [/dealer mapping is ambiguous/i, "this customer's account is linked twice on the portal — the portal team has to fix the mapping", 'is customer ka account portal pe do baar juda hai — portal team ko mapping theek karni hogi'],
  [/credit control/i, 'this customer is on credit control (credit limit or overdue bills)', 'customer credit control pe hai (credit limit ya overdue)'],
  [/missing, inactive,? or archived|inactive.*customer|customer.*inactive/i, "this customer's account on the portal is closed / inactive — the active account has to be chosen", 'portal pe ye customer account band / inactive hai — portal pe active account chunna hoga'],
  [/Conflicting discount rule/i, 'a discount rule for this already exists', 'is cheez pe pehle se ek discount rule hai'],
  // The create refused for the EMAIL, not the customer (18 Nov, WA-MWLVXYJA) — set by customerBot's create loop.
  [/EMAIL_TAKEN/, "this email is already on another account on the portal — change it to the customer's own email on the dashboard (Customers → the request → Edit) and send OK again", 'ye email portal pe pehle se kisi aur account ka hai — dashboard pe (Customers → request → Edit) customer ka apna email daal ke dobara OK bhejiye'],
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

// ANY ERROR, IN PLAIN WORDS (founder, 17 Oct: "make sure our customer or agents
// dont able to see the backend code"). The portal's own refusals as above;
// then the AI, WhatsApp, the purchase bot, the network; anything else is
// "technical dikkat" — the raw error stays in the log.
//   plainWhy(errOrText) -> { en, hi }
const OTHERS = [
  [/credits? (are )?depleted|prepay|\b402\b|billing|quota|RESOURCE_EXHAUSTED/i, 'the AI (Gemini) has run out of credit', 'Gemini ka credit khatam ho gaya hai'],
  [/API key|PERMISSION_DENIED|invalid.*key/i, 'the AI (Gemini) key is not working', 'Gemini ki key kaam nahi kar rahi'],
  [/CloudAPI|Authorization Error|OAuthException|\(#\d+\)/i, 'WhatsApp did not allow it', 'WhatsApp ne permission nahi di'],
];
function plainWhy(e) {
  const full = String((e && e.message) || e || '');
  if (/Dealer Portal|portal/i.test(full) || (e && e.portalDown)) return portalWhy(e);
  for (const [re, en, hi] of OTHERS) if (re.test(full)) return { en, hi };
  if (/ECONN|ETIMEDOUT|ENOTFOUND|timed? ?out|fetch failed|aborted|socket hang up/i.test(full)) return { en: 'the other side is not answering right now', hi: 'doosri taraf se abhi jawab nahi aa raha' };
  const p = portalWhy(e);
  if (!/gave an error/.test(p.en)) return p;
  return { en: 'a technical problem', hi: 'technical dikkat' };
}

module.exports = { portalWhy, plainWhy };
