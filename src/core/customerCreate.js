'use strict';
// A NEW CUSTOMER, asked for one question at a time.
//
// The paper form says "filled by the sales person, goes to Sales Head for
// approval, then to the data team for entry". This is that form, asked in
// chat — and the approval is kept, deliberately. Two of its fields are
// credit limit and brand-wise discount, and the person being onboarded does
// not get to set those. So:
//
//   customer answers  -> the facts about their firm
//   config supplies   -> the commercial defaults (core config `creation`)
//   an approver says yes -> only then is anything created on the portal
//
// The order of the questions follows the paper form, because the sales desk
// reads them in that order when they check one.
//
// The GSTIN is asked FIRST and does most of the typing: the firm's name,
// registered address, city, state and PIN are public record against it
// (integrations/gst), so those questions are filled and skipped. A garage
// owner typing an address on a phone gets it wrong; the GST register does
// not. A cancelled registration is refused outright — an order billed
// against a closed GSTIN is a problem nobody wants to find later.
const store = require('../store');
const config = require('../config');
const chatState = require('./chatState');

// chatId -> form in progress. The age limit here is a WEEK on purpose, while
// the real limit is the six hours below: the janitor must not delete a form
// before sweep() has seen it, or the note of what lapsed is never written and
// a late answer is met by a guess again (3 Oct). This module decides when a
// form is too old; chatState only stops the file growing forever.
// Kept longer than MAX_AGE_MS below, so the sweep can note a form as lapsed
// before the slot janitor throws it away.
const open = chatState.slot('customerCreate', { maxAgeMs: 30 * 24 * 60 * 60 * 1000 });
// Kept until the agent cancels it or it is finished (founder, 5 Oct: "when bot in customer
// creation or any other process dont loose context until it agent cancel or
// process complete") — a week, not hours.
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// A FORM THAT RAN OUT OF TIME IS REMEMBERED, NOT DROPPED IN SILENCE.
//
// 3 Oct, live, Arun Sir: his form for GUPTA MOTOR PARTS stopped at "business
// type" on 1 Oct, and he answered "Retailer" forty hours later. The form was
// long gone, so the answer reached nobody - and the staff agent, with no form
// to look at, replied "Account ban gaya hai sir". Nothing had been created.
// A one-word answer arriving late must be met with the truth, so the note of
// what lapsed outlives the form by a week.
const lapsed = chatState.slot('customerCreate.lapsed', { maxAgeMs: 7 * 24 * 60 * 60 * 1000 });

function sweep() {
  const now = Date.now();
  for (const [chatId, f] of open) {
    if (now - (f.at || 0) <= MAX_AGE_MS) continue;
    lapsed.set(chatId, {
      at: Date.now(),
      name: (f.answers && f.answers.name) || null,
      phone: (f.answers && f.answers.phone) || null,
      asked: (fieldAt(f.idx) && fieldAt(f.idx).key) || null,
      byName: f.byName || null,
    });
    open.delete(chatId);
    store.log('create', `${chatId}: account form for ${(f.answers && f.answers.name) || 'a new customer'} ran out of time - remembered, so a late answer is told the truth`);
  }
}

// An account form this chat was filling in that ran out of time, if any. The
// caller tells them so and offers to start again; `forget` once that is said,
// so it is said once and not to every later message.
function lapsedFor(chatId) {
  return lapsed.get(chatId) || null;
}
function forgetLapsed(chatId) {
  lapsed.delete(chatId);
}

// ---------------------------------------------------------------- the form

// Shape only, never a lookup. A wrong-shaped GSTIN is a typo worth catching
// in the moment; a well-shaped one that belongs to nobody is a job for the
// person who approves this.
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z][Z][0-9A-Z]$/i;
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// THE EMAIL, CHECKED AS THE PORTAL CHECKS IT (founder, 30 Oct: "add check of
// email when customer giving the email and bot also suggest the error and how
// to fix in short" — CARIGARI AUTOMOBILE's "carigariautomobil.@gmail.com",
// a dot before the @, passed our check and was refused by the portal at the
// create). -> null when fine, else one short line: what is wrong and the fix.
const MAIL_TYPOS = { 'gmial.com': 'gmail.com', 'gamil.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gmail.co': 'gmail.com', 'gmail.con': 'gmail.com', 'gnail.com': 'gmail.com', 'gmaill.com': 'gmail.com', 'yahooo.com': 'yahoo.com', 'yaho.com': 'yahoo.com', 'yahoo.co': 'yahoo.com', 'hotmial.com': 'hotmail.com', 'outlok.com': 'outlook.com' };
function emailProblem(v) {
  const e = String(v || '').trim();
  const again = ' Sahi email dobara bhejiye.';
  if (!e) return 'Email likha nahi.' + again;
  // OUR OWN EMAIL is never the customer's (18 Nov, live, WA-MWLVXYJA: purchase@cartrends.in).
  if (/@(.+\.)?cartrends\.(in|net|com|co\.in)$/i.test(e)) return 'Ye Cartrends ka apna email hai — customer ka apna email bhejiye.';
  if (/\s/.test(e)) return 'Email theek nahi — space hai, hata dijiye (jaise: naam@gmail.com).';
  const at = e.split('@');
  if (at.length < 2) return 'Email theek nahi — @ nahi hai, jaise: naam@gmail.com.';
  if (at.length > 2) return 'Email mein @ ek hi baar aata hai.' + again;
  const [local, domain] = at;
  if (!local) return '@ se pehle naam chahiye — jaise: naam@gmail.com.';
  if (/^\.|\.$/.test(local)) return `@ se pehle ya shuru mein dot (.) nahi lag sakta — "${local.replace(/^\.+|\.+$/g, '')}@${domain}" try kijiye.`;
  if (/\.\./.test(local)) return `Do dot (..) saath nahi hote — "${local.replace(/\.{2,}/g, '.')}@${domain}" try kijiye.`;
  if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return 'Email ke naam mein sirf letter, number aur . _ - + chalte hain.' + again;
  if (!domain || !domain.includes('.')) return `@ ke baad domain chahiye, jaise ${local}@gmail.com.`;
  if (/^\.|\.$|\.\./.test(domain) || /^-|-$/.test(domain)) return `@ ke baad ka hissa theek nahi (${domain}) — jaise gmail.com.`;
  if (!/^[A-Za-z0-9.-]+$/.test(domain)) return 'Email ke domain mein sirf letter, number aur - chalta hai.' + again;
  const fix = MAIL_TYPOS[domain.toLowerCase()];
  if (fix) return `"${domain}" galat lag raha hai — "${local}@${fix}" to nahi?`;
  if (!/^[A-Za-z]{2,}$/.test(domain.split('.').pop())) return `Email ka ant (${domain.split('.').pop()}) theek nahi — jaise .com ya .in.`;
  return null;
}
const PIN_RE = /^[1-9][0-9]{5}$/;

const SKIP = /^(skip|nahi|nhi|no|na|-|n\/a|none|baad mein|later)$/i;

// "NO GST", HOWEVER IT IS SAID, at the GST question (6 Oct, live: Surender's
// "gst number not available" was searched as a part, "not available" found a
// customer called Not Available, "gst number nahi hai customer ke pas" opened
// that customer's menu; Ronak's "gst nhi hai" / "bina gst kar do" the same).
// A no / nahi / not / without / bina / unregistered with GST, or a bare "not
// available" / "nahi hai", is an answer: the firm has no GST number.
const NO_WORD = String.raw`(no|not|nahi|nhi|nai|nahin|nehi|na|without|bina|nil|none|unregistered|non)`;
const NO_GST_RE = new RegExp(
  String.raw`\b${NO_WORD}\b[\s\S]{0,25}\b(gst|gstin)\b` +
    String.raw`|\b(gst|gstin)\b[\s\S]{0,40}\b${NO_WORD}\b` +
    String.raw`|^\s*(not\s+available|na\s+hai|nahi\s+hai|nhi\s+hai|nai\s+hai|nahin\s+hai|available\s+nahi(\s+hai)?|nahi\s+h|nhi\s+h|unregistered)\s*[.!]*\s*$`,
  'i',
);
const saysNoGst = (said) => NO_GST_RE.test(String(said || '')) && !/[0-9]{2}[A-Z]{5}[0-9]{4}/i.test(String(said || '').replace(/\s+/g, ''));

// "15/08/1985", "15-8-85", "15.08.1985" -> "15/08/1985"; null when it is not
// a real date for a living adult.
function readDob(v) {
  const m = String(v || '').trim().match(/^(\d{1,2})[\/\-. ](\d{1,2})[\/\-. ](\d{2}|\d{4})$/);
  if (!m) return null;
  const d = Number(m[1]);
  const mo = Number(m[2]);
  let y = Number(m[3]);
  if (y < 100) y += y > (new Date().getFullYear() % 100) ? 1900 : 2000;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  const age = new Date().getFullYear() - y;
  if (age < 16 || age > 100) return null;
  return `${String(d).padStart(2, '0')}/${String(mo).padStart(2, '0')}/${y}`;
}

// "A/C 50100123456789 HDFC0001234 HDFC Bank" -> "A/C 50100123456789 · IFSC
// HDFC0001234 · HDFC Bank". Needs an account number or an IFSC at least; the
// rest of what they wrote is kept as the bank's name.
function readBank(v) {
  const s = String(v || '').replace(/\s+/g, ' ').trim();
  const ifsc = (s.toUpperCase().match(/\b[A-Z]{4}0[A-Z0-9]{6}\b/) || [])[0] || null;
  const acct = (s.replace(/\b[A-Za-z]{4}0[A-Za-z0-9]{6}\b/, '').match(/\b\d{9,18}\b/) || [])[0] || null;
  if (!ifsc && !acct) return null;
  const name = s
    .replace(/\b[A-Za-z]{4}0[A-Za-z0-9]{6}\b/, '')
    .replace(/\b\d{9,18}\b/, '')
    .replace(/\b(a\/?c|account|acct|no\.?|number|ifsc|code|bank\s*name)\b[:\-]?/gi, '')
    .replace(/[,;:|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [acct ? 'A/C ' + acct : null, ifsc ? 'IFSC ' + ifsc : null, name || null].filter(Boolean).join(' · ');
}

// THE PHOTO OR THE PIN IS NOT TO BE HAD. Somebody opening an account for a
// shop in Madurai from Delhi cannot photograph it or stand in it (25 Sep,
// live: "Photo not available request come from jain sir" — the form waited
// for a photo that was never coming, and nothing reached an approver). The
// form goes on, the approver is told plainly that it has no photo / no pin,
// and it is theirs to decide.
const NOT_AVAILABLE = /\b(skip|not\s*available|unavailable|no\s*photo|without\s*photo|photo\s*(nahi|nhi|nahin)|location\s*(nahi|nhi|nahin)|nahi\s*hai|nhi\s*hai|nahin\s*hai|available\s*(nahi|nhi)|nahi\s*mil|nhi\s*mil|nahi\s*de\s*sakte|possible\s*nahi)\b/i;
// A way OUT. Once the form is open every message is an answer to it, so
// without this a customer who changed their mind would be filling in a shop
// address to escape. Their cart is untouched — only the form closes.
const QUIT = /^(cancel|stop|rehne do|rhne do|chhodo|chodo|baad me karenge|baad mein karenge|nahi banana|abhi nahi)$/i;
// ...and said inside a sentence. 22 Sep, live: "Cancel customer creation.
// Now tell about the parts price" and "Cancel kardo customer creation" were
// both read as GST numbers, and the second one sent a "GST not verified"
// review to both Sales Heads.
const QUIT_IN = /\b(cancel|rehne do|rhne do|chhod do|chhodo|mat banao|mat banaiye|nahi banana|nahi banwana|band karo|band kar do)\b/i;

// NOT AN ANSWER. The form owns the chat while it is open, but a customer who
// sends a photo of two parts and asks "ye dono part kitne ka hai" has moved
// on - reading that as a GST number (22 Sep, live: three tries used up that
// way, then a review raised on "YEDONOPARTKI...") answers nothing they asked.
// Such a message goes back to the normal path and the form waits, untouched.
const ASIDE_RE = /\b(kitne|kitna|kitni|price|rate|mrp|daam|stock|available|hai kya)\b|\?\s*$/i;
function notAnAnswer(field, m, said) {
  const type = String((m && m.mediaType) || '').toLowerCase();
  const media = type && !['chat', 'text', 'interactive', 'button'].includes(type);
  if (media) {
    if (field.type === 'photo' && type === 'image') return false;
    if (field.type === 'location' && (type === 'location' || type === 'image')) return false;
    // A PHOTOGRAPH OF THE GST CERTIFICATE is an answer to "GST number?".
    //
    // Nobody types fifteen characters correctly on a phone, so what a dealer
    // actually sends is a picture of the certificate on the wall, or a
    // letterhead, or one of their own bills. Refused here, that photo fell
    // through to the parts handler, was read as a picture of a part, found
    // nothing, and went to a person as an unidentified item — while the form
    // sat waiting for a number that had just been sent.
    if (field.type === 'gst' && type === 'image') return false;
    // A GST CERTIFICATE OR A BILL AS A PDF (founder, 20 Oct): read like a photo.
    if (field.type === 'gst' && type === 'document' && /pdf/i.test(String((m && m.mediaMime) || ''))) return false;
    return true;
  }
  if (!said) return false;
  // "GST nahi hai" at the GST question is its answer, not an aside.
  if (field.type === 'gst' && saysNoGst(said)) return false;
  if (ASIDE_RE.test(said)) return true;
  // A GST number is one token. A sentence with no GSTIN-looking run in it is
  // something else being said.
  if (field.type === 'gst') {
    const words = said.split(/\s+/).filter((w) => /[a-z]{3,}/i.test(w));
    if (words.length >= 2 && !/[0-9]{2}[A-Z]{5}[0-9]{4}/i.test(said.replace(/\s+/g, ''))) return true;
  }
  return false;
}

// GSTIN FIRST, because it answers five of the questions below on its own.
// A firm's name, registered address, city, state and PIN are public record
// against its GSTIN, and a garage owner typing them on a phone gets them
// wrong. Everything the lookup fills is marked `fromGst` so the form skips
// it, and the customer is shown what was found before it is used.
const FIELDS = [
  {
    // ONLY when someone is opening an account for a firm that is not
    // theirs — a sales agent at a counter, or a customer who already has
    // an account and is registering a friend. Everyone else is writing
    // from the number being registered, so this is skipped.
    key: 'phoneFor',
    req: true,
    type: 'phone',
    when: (form) => form.forSomeoneElse === true,
    ask: [
      'Whose account is this? Send their WhatsApp number.',
      'Kiska account banana hai — unka WhatsApp number bhejiye.',
    ],
  },
  {
    // THE NUMBER PROVED (founder, 5 Dec): a 4-digit code goes to the number just given, from the Whapi number; the
    // agent asks the customer and types it here. No code, no account (core/phoneOtp).
    key: 'phoneOtp',
    req: true,
    type: 'otp',
    // PHONE_OTP=off stops the code for now (founder, 8 Dec: "stop otp verification for now").
    when: (form) => form.forSomeoneElse === true && otpOn(),
    ask: ['Type the 4-digit code sent to the customer.', 'Customer ko bheja 4 digit code likhiye.'],
  },
  {
    key: 'gstNo',
    req: true,
    type: 'gst',
    // A Sales Head has already seen this firm cannot produce a verified
    // GSTIN and said to carry on. Asking again would just repeat the
    // three failures that got it escalated.
    when: (form) => form.gstWaived !== true,
    // No "skip". A verified GSTIN is the condition for opening an account
    // over WhatsApp at all: it is the only thing in this form that proves
    // the firm exists and that the person typing is not inventing one. The
    // shape is NOT checked here — integrations/gst checks it first and
    // costs nothing for a typo, and the tries are counted in one place.
    ask: ['GST number?', 'GST number bhej dijiye — baaki details khud bhar jayengi.'],
    clean: (v) => v.replace(/\s/g, '').toUpperCase(),
  },
  {
    key: 'name',
    req: true,
    ask: ['Firm / shop name?', 'Firm ya shop ka naam?'],
  },
  {
    key: 'businessType',
    req: true,
    // The category the founder reads on every new account (6 Oct).
    ask: ['Business type? (retailer / wholesaler / workshop / mechanic / fleet)', 'Business type? (retailer / wholesaler / workshop / mechanic / fleet)'],
    // ONE OF THE CHOICES, IN CODE (founder, 30 Nov: "if wrong value came then why bot accept that value?"; live,
    // WA-MX357BMG: "Aur kuch batana hai? (optional…)" was saved as RAWAT MOTOR PARTS' business type).
    check: (v) => (businessTypeOf(v) ? null : 'Business type inme se ek hona chahiye: retailer / wholesaler / workshop / mechanic / fleet. Kaunsa hai?'),
    clean: (v) => businessTypeOf(v),
  },
  {
    key: 'contactPerson',
    req: true,
    ask: ['Contact person ka naam?', 'Contact person ka naam?'],
    // A name is not a question (live, WA-MX357BMG: "Bank details? Account number…" was saved as the contact person).
    check: (v) => (/\?/.test(String(v || '')) || String(v || '').trim().length < 2 ? 'Contact person ka naam bhejiye (jaise "Hemant").' : null),
  },
  {
    key: 'contactPhone',
    req: true,
    type: 'phone',
    // Usually the number they are typing from, which is why "same" is an
    // answer. Often it is not: the owner registers, the manager answers
    // the phone. The portal has no box for it, so it travels in remarks.
    ask: [
      'Contact person ka phone number? (agar yahi number hai to "same" likh dijiye)',
      'Contact person ka phone number? (agar yahi number hai to "same" likh dijiye)',
    ],
  },
  {
    key: 'panNo',
    req: false,
    // No GST, no PAN question (founder, 24 Oct).
    when: (form) => form.gstWaived !== true,
    // Asked only if the GSTIN somehow did not supply it. Characters 3-12 of
    // any GSTIN ARE the PAN, by construction, so a verified GSTIN answers
    // this question and the customer never sees it.
    ask: ['PAN number? (optional)', 'PAN number? (optional, "skip" chalega)'],
    check: (v) => (PAN_RE.test(v.replace(/\s/g, '')) ? null : 'PAN 10 character ka hota hai, jaise AABCU9603R. Dobara bhejiye ya "skip".'),
    clean: (v) => v.replace(/\s/g, '').toUpperCase(),
  },
  {
    key: 'email',
    // NOT optional. The portal sends every invoice and statement to it, and
    // an account opened without one has no way to be billed.
    req: true,
    ask: ['Email address?', 'Email address bhej dijiye ji.'],
    check: (v) => emailProblem(v) || (EMAIL_RE.test(v) ? null : 'Email theek nahi lag raha. Dobara bhejiye.'),
    clean: (v) => v.trim().toLowerCase(),
  },
  {
    key: 'address',
    req: true,
    ask: ['Shop ka pura address?', 'Shop ka pura address?'],
  },
  { key: 'city', req: true, ask: ['City?', 'City?'] },
  { key: 'state', req: true, ask: ['State?', 'State?'] },
  {
    key: 'pin',
    req: true,
    ask: ['PIN code?', 'PIN code?'],
    check: (v) => (PIN_RE.test(v.replace(/\s/g, '')) ? null : 'PIN 6 digit ka hota hai. Dobara bhejiye.'),
    clean: (v) => v.replace(/\s/g, ''),
  },
  // THE PHOTO IS ASKED FOR FIRST, because it may answer the question
  // after it. A picture taken at the shop often carries the camera's own
  // GPS fix, and when it does there is no reason to ask for a pin as well.
  {
    key: 'shopPhoto',
    req: true,
    type: 'photo',
    ask: [
      'Shop ke saamne ki photo bhejiye — board/banner dikhna chahiye. (GPS camera wali photo ho to location alag se nahi poochenge.)',
      'Shop ke saamne ki photo bhejiye — shop ka board ya banner dikhna chahiye. (GPS camera wali photo ho to location alag se nahi poochenge.)',
    ],
    // A sales agent opening it: the board is required; a shop with no board goes to the approver (founder, 5 Dec).
    askAgent: [
      'Please send a photo of the shop front with the signboard visible. If the shop has no board, say so. (Taken with a GPS camera app, it also gives us the location.)',
      'Shop ke saamne ki photo bhejiye — board dikhna chahiye. Shop pe board nahi hai to bata dijiye. (GPS camera wali photo ho to location alag se nahi poochenge.)',
    ],
    // A shop with no board (founder, 8 Dec: like no GST, the form carries on and the one approval at the end says so).
    askBoardOk: ['Please send a photo of the shop (no board needed).', 'Shop ki photo bhejiye (board ki zarurat nahi).'],
  },
  {
    key: 'location',
    req: true,
    type: 'location',
    // The photo before this one may have carried a GPS fix. If it did,
    // the answer is already on the form under lat/lng and asking for a
    // pin is asking for something we are holding.
    when: (form) => form.answers.lat === undefined,
    // Typing "28.6139" by hand is how a shop ends up in the sea. WhatsApp's
    // own location share is one tap and exact.
    ask: [
      'Shop ki location bhej dijiye — attach (📎) → Location → Send your current location.',
      'Shop ki location bhej dijiye — attach (📎) → Location → Send your current location.',
    ],
  },
  // THE CREDIT TERMS, asked only of an AGENT opening the account (founder,
  // 26 Sep). A customer opening their own gets Rs 1,00,000 and 15 days; credit
  // billing is always one invoice (commercialDefaults).
  {
    key: 'creditLimit',
    req: true,
    when: (form) => Boolean(form.byName),
    ask: ['Credit limit for this customer (Rs)?', 'Is customer ka credit limit kitna rakhein (Rs)?'],
    check: (v) => (Number(String(v).replace(/[^0-9.]/g, '')) > 0 ? null : 'Credit limit Rs mein bhejiye, jaise 50000.'),
    clean: (v) => Math.round(Number(String(v).replace(/[^0-9.]/g, ''))),
  },
  {
    key: 'collectionDays',
    req: true,
    when: (form) => Boolean(form.byName),
    ask: ['Bill (collection) days — how many days to pay each bill? (1 to 30)', 'Bill (collection) days — har bill kitne din mein pay karna hai? (1 se 30)'],
    check: (v) => {
      const n = Number(String(v).replace(/[^0-9]/g, ''));
      return n >= 1 && n <= 30 ? null : '1 se 30 ke beech din bhejiye (30 se zyada nahi).';
    },
    clean: (v) => Number(String(v).replace(/[^0-9]/g, '')),
  },
  // OPTIONAL: the owner's date of birth, and the bank account. The portal has
  // no box for either, so both travel in remarks (dealerPortal.remarksWith)
  // and are on the approver's summary.
  {
    key: 'dob',
    req: false,
    ask: ['Owner date of birth? (DD/MM/YYYY — optional, "skip" chalega)', 'Owner ki date of birth? (DD/MM/YYYY — optional, "skip" chalega)'],
    check: (v) => (readDob(v) ? null : 'Date DD/MM/YYYY mein bhejiye, jaise 15/08/1985. Ya "skip".'),
    clean: (v) => readDob(v),
  },
  {
    key: 'bankDetails',
    req: false,
    ask: [
      'Bank details? Account number, IFSC aur bank ka naam (optional, "skip" chalega)',
      'Bank details? Account number, IFSC aur bank ka naam (optional, "skip" chalega)',
    ],
    check: (v) => (readBank(v) ? null : 'Account number ya IFSC nahi mila. Account number, IFSC aur bank ka naam bhejiye — ya "skip".'),
    clean: (v) => readBank(v),
  },
  { key: 'remarks', req: false, ask: ['Anything else to add? (optional, "skip" is fine)', 'Aur kuch batana hai? (optional, "skip" chalega)'] },
];

// THE BUSINESS TYPE, as one of its choices (null when it is none of them).
function businessTypeOf(v) {
  const s = String(v || '').toLowerCase().replace(/[^a-z ]+/g, ' ').trim();
  if (!s || s.split(/\s+/).length > 4) return null;
  const pairs = [['retail', 'retailer'], ['wholesale', 'wholesaler'], ['distribut', 'wholesaler'], ['workshop', 'workshop'], ['garage', 'workshop'], ['mechanic', 'mechanic'], ['fleet', 'fleet']];
  const hit = pairs.find(([k]) => s.includes(k));
  return hit ? hit[1] : null;
}
// Is this text one of the form's own questions (either language), sent back? Compared without punctuation and case.
const flat = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function isOwnQuestion(said) {
  const s = flat(said);
  if (s.length < 12) return false;
  return FIELDS.some((f) => (f.ask || []).some((q) => {
    const fq = flat(q);
    const core = flat(String(q).replace(/\(optional[^)]*\)/i, ''));
    return s === fq || s === core || (core.length >= 12 && s.startsWith(core) && s.length <= fq.length + 4);
  }));
}

// What a CUSTOMER is never asked. These are the Sales Head's to set, and
// they are filled from config so the request is complete when it reaches
// them — an approver changing a number is a conversation, a customer
// choosing one is not.
// THE CREDIT TERMS (founder, 26 Sep).
//   - Credit billing: always ONE invoice on credit — the portal's credit_days
//     1, which its credit control reads as "ONE_DAY_OPEN_EXPOSURE": a second
//     order waits until the first bill is paid.
//   - A customer opening their own account: credit limit Rs 1,00,000 (never
//     more) and collection days 15.
//   - An agent opening one: the credit limit and the collection (bill) days
//     the agent gave (form fields creditLimit / collectionDays, days 1-30);
//     only if they are missing, the customer's defaults.
const SELF_CREDIT_LIMIT = 100000;
const SELF_COLLECTION_DAYS = 15;
function commercialDefaults(form) {
  const a = (form && form.answers) || {};
  const byAgent = Boolean(form && form.byName);
  const limit = byAgent && Number(a.creditLimit) > 0 ? Number(a.creditLimit) : SELF_CREDIT_LIMIT;
  const days = byAgent && Number(a.collectionDays) >= 1 ? Math.min(30, Math.round(Number(a.collectionDays))) : SELF_COLLECTION_DAYS;
  return {
    creditDays: 1,
    creditLimit: byAgent ? limit : Math.min(limit, SELF_CREDIT_LIMIT),
    collectionDays: days,
  };
}

// "Create customer", "account bana do", "naya account chahiye".
//
// 21 Sep, live: a customer typed "Create coustomer" and the bot searched the
// catalogue for it, answering with sixty headlight restorers. There was no
// way to ASK for the form — it only opened by itself when an unregistered
// number confirmed an order. Spellings are loose on purpose: coustomer,
// custmer and costumer are all how it actually arrives.
// "party" is the trade's word for a customer account (5 Oct, live, Nirmal:
// "New party creat").
const WORD_ACCOUNT = '(?:customer|coustomer|custmer|costumer|custumer|account|akaunt|khata|khaata|id|party|parti|partie)';
const WORD_MAKE = '(?:creat\\w*|new|naya|nayi|register|registr\\w*|banao|bnao|bana\\s?do|bna\\s?do|bana\\s?dijiye|bna\\s?dijiye|banana|banwana|banwa\\s?do|kholo|khol\\s?do|open|add)';
const START_RE = new RegExp(
  `\\b${WORD_MAKE}\\b[\\s\\S]{0,24}\\b${WORD_ACCOUNT}\\b` +
    `|\\b${WORD_ACCOUNT}\\b[\\s\\S]{0,24}\\b${WORD_MAKE}\\b` +
    `|\\b${WORD_ACCOUNT}\\s+(?:chahiye|chaiye|kab\\s+banega|nahi\\s+hai)\\b`,
  'i',
);
// The same words appear in questions ABOUT an account, which are not a
// request to open one. "Account balance", "khata dekho", a ledger.
// ...and a GROUP is not an account (founder, 11 Nov; live, Prateek Sir: "+91 85878 01969 is customer ka group bna do"
// opened the new-account form and asked for a GST number; the admin's group tool never heard it).
const NOT_START_RE = /\b(balance|statement|ledger|bakaya|baaki|outstanding|bill|invoice|payment|due|kitna|number|no\.?|group|grp|groups)\b/i;

// THE BUTTON, and the words for anyone whose transport has no buttons or
// who simply types. "Kisi aur ka" is the phrase the button is labelled
// with, so a customer who reads the label and types it lands here too.
const SOMEONE_ELSE_RE =
  /^(CREATE_FOR_OTHER|kisi\s*aur\s*(ka|ke|ki)?( account)?( banana hai)?|kisi\s*or\s*ka|someone\s*else|for\s*someone\s*else|doosre\s*ka|dusre\s*ka)$/i;

function wantsSomeoneElse(text) {
  return SOMEONE_ELSE_RE.test(String(text || '').trim());
}

// The button that says no. Nothing to do but say fine.
function declinedCreate(text) {
  return /^(CREATE_NO|nahi,? rehne do|rehne do|nahi)$/i.test(String(text || '').trim());
}

// A colleague on the creation team, by name. An account they open goes on
// the portal as theirs — and they are never told "you already have an
// account", because the one being opened is not theirs.
function agentName(phone) {
  return config.creation.team[store.normPhone(phone)] || null;
}

function wantsToStart(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 90) return false;
  if (NOT_START_RE.test(t)) return false;
  return START_RE.test(t);
}

// ------------------------------------------------------------- the machine

function pending(chatId) {
  sweep();
  return open.get(chatId) || null;
}

function cancel(chatId) {
  open.delete(chatId);
}

// ANOTHER JOB IN THE MIDDLE OF THE FORM (a discount for some customer): the
// form is set aside, not thrown away, and taken up again where it stopped.
const pausedForms = chatState.slot('customerCreate.paused', { maxAgeMs: 7 * 24 * 60 * 60 * 1000 });
function pause(chatId) {
  const form = open.get(chatId);
  if (!form) return false;
  pausedForms.set(chatId, { ...form, at: Date.now() });
  open.delete(chatId);
  store.log('create', `${chatId}: account form paused at ${(fieldAt(form.idx) || {}).key}`);
  return true;
}
const paused = (chatId) => pausedForms.get(chatId) || null;
// -> the form, open again at the question it stopped on; null if none.
function resume(chatId) {
  const form = pausedForms.get(chatId);
  if (!form || open.get(chatId)) return null;
  pausedForms.delete(chatId);
  form.at = Date.now();
  open.set(chatId, form);
  store.log('create', `${chatId}: account form resumed at ${(fieldAt(form.idx) || {}).key}`);
  return form;
}
function dropPaused(chatId) {
  pausedForms.delete(chatId);
}

// One of our own: the sales team, the account-creation team, an approver.
function isStaffNumber(phone) {
  const p = store.normPhone(phone);
  if (!p) return false;
  const c = config.creation || {};
  return (
    (config.salesTeamNumbers || []).includes(p) ||
    Boolean((c.team || {})[p]) ||
    Boolean((c.approvers || {})[p]) ||
    Boolean((c.accountApprovers || {})[p])
  );
}

// The question an open form is waiting on, or null.
function waitingFor(chatId) {
  const form = pending(chatId);
  return form ? fieldAt(form.idx) : null;
}

// The account request this chat has with the Sales Head, if any — so the
// agent can say its real id, and never one of its own making.
function parkedFor(chatId) {
  for (const [id, req] of awaiting.entries()) {
    if (req && req.chatId === chatId) return { requestId: id, name: (req.answers && req.answers.name) || null, at: req.at };
  }
  return null;
}

// THE SHOP PHOTO, SENT BEFORE IT WAS ASKED FOR (1 Oct, live: Gupta Motor
// Parts). A photo that arrives while the form is on another question is
// looked at once: a shop front with its board is kept as the shop photo —
// and its GPS stamp as the location — so the form never asks for it again
// and it is never read as a picture of a part. Anything else is not the
// form's, and null says so.
async function takeEarlyShopPhoto(chatId, m) {
  const form = pending(chatId);
  if (!form || !m || !m.mediaBase64 || !/^image\//.test(m.mediaMime || '')) return null;
  const look = await require('./ai').readShopPhoto(m.mediaBase64, m.mediaMime);
  // A second shop front in the same burst (customers send two or three):
  // the form already has one; this one is not a part either.
  if (form.answers.shopPhoto) return look && look.isShop ? { form, already: true, located: form.answers.lat !== undefined } : null;
  if (!look || !look.isShop || !look.hasBanner) return null;
  if (look.bannerText) form.answers.bannerText = look.bannerText;
  takeStampedGps(form, look);
  form.answers.shopPhoto = { mime: m.mediaMime, bytes: m.mediaBase64.length };
  form._photo = m.mediaBase64;
  require('./chatLog').keepMedia(m, 'shop photo'); // one of the kinds kept (6 Oct)
  form.at = Date.now();
  open.set(chatId, form);
  store.log('create', `${chatId}: shop photo taken early, at ${(fieldAt(form.idx) || {}).key}${form.answers.lat !== undefined ? ' (with its location)' : ''}`);
  return { form, located: form.answers.lat !== undefined };
}

// ANY OTHER PHOTO AN AGENT SENDS WITH THE FORM OPEN — a visiting card, a
// second view of the shop (5 Oct, live, Nirmal: five photos each answered
// "Couldn't read part numbers"). Kept with the form, up to three, and sent to
// the approver with the shop photo. -> how many the form now holds.
function keepExtraPhoto(chatId, m) {
  const form = pending(chatId);
  if (!form || !m || !m.mediaBase64) return 0;
  form._extra = [...(form._extra || []), { b64: m.mediaBase64, mime: m.mediaMime || 'image/jpeg' }].slice(-3);
  require('./chatLog').keepMedia(m, 'customer creation');
  form.at = Date.now();
  open.set(chatId, form);
  store.log('create', `${chatId}: extra photo kept with the form (${form._extra.length})`);
  return form._extra.length;
}

// PHOTOS AN AGENT SENDS JUST BEFORE SAYING "NEW PARTY CREATE" (5 Oct, live,
// Nirmal: two shop photos, then the request). Held half an hour; the form
// takes them when it starts.
const loose = require('./chatState').slot('create.loosePhotos', { maxAgeMs: 30 * 60 * 1000 });
function holdLoosePhoto(chatId, m) {
  if (!chatId || !m || !m.mediaBase64) return 0;
  const was = loose.get(chatId);
  const list = [...((was && was.photos) || []), { b64: m.mediaBase64, mime: m.mediaMime || 'image/jpeg' }].slice(-3);
  require('./chatLog').keepMedia(m, 'customer creation');
  loose.set(chatId, { at: Date.now(), photos: list });
  return list.length;
}
function takeLoosePhotos(chatId) {
  const was = loose.get(chatId);
  loose.delete(chatId);
  return was && Date.now() - (was.at || 0) < 30 * 60 * 1000 ? was.photos || [] : [];
}

function fieldAt(i) {
  return FIELDS[i] || null;
}

// A VISITING CARD OR SHOP BOARD FILLS THE FORM (founder, 10 Nov: "if customer/agent send visting card/ shop board bot
// extract all data which is required to fill the form"). Only empty answers are filled, never what the GST register
// gave, and each value passes the field's own check. -> { filled: { key: value }, gstin } — the GSTIN is not taken
// from it: it goes through the GST register like a typed one.
const MOBILE_RE = /^[6-9][0-9]{9}$/;
function fromCard(form, card) {
  const a = form.answers;
  const filled = {};
  if (!card || typeof card !== 'object') return { filled, gstin: null };
  const s = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  const put = (key, value) => {
    if (!value || a[key] !== undefined || (form.fromGst || []).includes(key)) return;
    const field = FIELDS.find((f) => f.key === key);
    const v = field && field.clean ? field.clean(value) : value;
    if (field && field.check && field.check(String(v))) return;
    a[key] = v;
    filled[key] = v;
  };
  put('name', s(card.firmName, 120));
  put('contactPerson', s(card.contactPerson, 80));
  const mobile = (Array.isArray(card.mobiles) ? card.mobiles : [card.mobiles]).map((x) => String(x || '').replace(/\D/g, '').slice(-10)).find((x) => MOBILE_RE.test(x));
  if (mobile) put('contactPhone', mobile);
  const email = s(card.email, 120).toLowerCase();
  if (EMAIL_RE.test(email) && !emailProblem(email)) put('email', email);
  put('address', s(card.address, 300));
  put('city', s(card.city, 60));
  put('state', s(card.state, 60));
  const pin = String(card.pin || '').replace(/\D/g, '');
  if (PIN_RE.test(pin)) put('pin', pin);
  const gstin = String(card.gstin || '').replace(/[\s-]/g, '').toUpperCase();
  return { filled, gstin: /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(gstin) ? gstin : null };
}
const CARD_LABEL = { name: 'Firm', contactPerson: 'Contact person', contactPhone: 'Phone', email: 'Email', address: 'Address', city: 'City', state: 'State', pin: 'PIN' };
function cardShown(filled, kind, t) {
  const what = kind === 'shop_board' ? t('the shop board', 'shop board') : t('the card', 'card');
  return [t(`📇 From ${what} I have taken:`, `📇 ${what} se ye details li hain:`), ...Object.entries(filled).map(([k, v]) => `• ${CARD_LABEL[k] || k}: ${v}`), '', t('Is this right? (yes / no)', 'Sahi hai? (haan / nahi)')].join('\n');
}
// A photo at any step but the shop photo and the location: read as a card. -> the step's reply, or null to leave it.
async function answerCardPhoto(form, m, t) {
  if (!m || !m.mediaBase64 || !/^image\//.test(m.mediaMime || 'image/jpeg')) return null;
  const card = await require('./ai').readContactCard(m.mediaBase64, m.mediaMime).catch(() => null);
  if (!card || card.kind === 'other') return null;
  const { filled, gstin } = fromCard(form, card);
  const field = fieldAt(form.idx);
  // Its GSTIN goes through the register, as typed, at the GST step; what else it held stays filled.
  if (gstin && field && field.type === 'gst' && form.answers.gstNo === undefined) {
    store.log('create', `${form.chatId}: ${card.kind} — GSTIN ${gstin} and ${Object.keys(filled).length} detail(s) read`);
    const r = await fillFromGst(form, gstin, t);
    if (r && Object.keys(filled).length && r.reply) r.reply = cardShown(filled, card.kind, t).split('\n').slice(0, -2).join('\n') + '\n\n' + r.reply;
    return r;
  }
  if (!Object.keys(filled).length) return null;
  // ALREADY OUR CUSTOMER? The card's mobile, asked of the portal like a typed number (founder, 10 Nov: "what if agent/
  // customer give card of existing customer card then can bot verify"). Our agent is told whose it is and the form
  // closes, as for the customer's own number; a customer is not told whose (the number is only left out).
  // (The portal has no lookup by email, so an email is not checked here or anywhere.)
  let dupNote = '';
  const mob = filled.contactPhone ? '91' + String(filled.contactPhone).slice(-10) : null;
  if (mob && mob !== String(form.answers.phone || '')) {
    let r = null;
    try {
      r = await require('../integrations/dealerPortal').findDuplicate({ phone: mob });
    } catch (_) {
      r = null;
    }
    if (r && r.dup === true) {
      store.log('create', `${form.chatId}: the ${card.kind}'s number ${mob} is already on the portal${r.name ? ' (' + r.name + ')' : ''}`);
      if (form.byName) {
        open.delete(form.chatId);
        return {
          reply: t(
            `${r.name || 'This customer'} is already our customer — the number on the card (${mob.slice(-10)}) is on their account. No new account needed; the new-account form is closed.`,
            `${r.name || 'Ye customer'} pehle se hamara customer hai — card ka number (${mob.slice(-10)}) unke account pe hai. Naya account nahi banega, new account form band kar diya.`,
          ),
          done: false,
          closed: true,
          existing: { phone: mob, name: r.name || null },
          form,
        };
      }
      delete form.answers.contactPhone;
      delete filled.contactPhone;
      dupNote = t('\n(The phone number on the card is already registered with another account, so it is not taken.)', '\n(Card ka phone number pehle se kisi account pe registered hai, isliye nahi liya.)');
      if (!Object.keys(filled).length) return { reply: dupNote.trim(), done: false, form };
    }
  }
  form.cardCheck = { filled, kind: card.kind };
  open.set(form.chatId, form);
  store.log('create', `${form.chatId}: ${card.kind} read — filled ${Object.keys(filled).join(', ')}`);
  return { reply: cardShown(filled, card.kind, t).replace(/\n\n(?=Sahi hai\?|Is this right\?)/, dupNote + '\n\n'), done: false, form };
}
// "Sahi hai?" after a card: yes keeps them; no takes them out again and they are asked one by one.
function answerCardCheck(form, said, t) {
  const yes = /^(haan|han|ha+|hn|yes|y|ok|okay|sahi|sahi hai|theek|thik|ji|ji haan|correct|done)\b/i.test(said);
  const no = /^(nahi|nhi|na|no|n|galat|wrong|nai)\b/i.test(said);
  if (!yes && !no) return { reply: t('Are the details from the card right? (yes / no)', 'Card wali details sahi hain? (haan / nahi)'), done: false, form };
  const { filled } = form.cardCheck;
  delete form.cardCheck;
  if (no) for (const k of Object.keys(filled)) delete form.answers[k];
  store.log('create', `${form.chatId}: card details ${yes ? 'confirmed' : 'refused — asked one by one'}`);
  form.idx = Math.max(-1, form.idx - 1);
  return advance(form, t);
}

// Start the form. `by` is whoever is filling it in — a salesman on the
// customer's behalf, or the customer themselves.
//
// `forSomeoneElse` means the account being opened is NOT the number this
// is being typed from: a sales agent standing at a counter, or a customer
// who already has an account registering someone they know. The first
// question then becomes whose number it is.
// NO NEW CUSTOMER IN A GROUP (founder, 28 Oct: "in group no one can create a
// new customer"). A group is one customer already; an account is opened in a
// one-to-one chat with the bot's number.
const inGroup = (chatId) => /@g\.us|@whapi|@sensibot|~\d+$/.test(String(chatId || ''));
const GROUP_REFUSAL = (t) =>
  t(
    'A new customer account is not opened in a group. Please open it in a one-to-one chat with this number.',
    'Group mein naya customer account nahi banta. Bot ke number par alag (1:1) chat mein account bana dijiye.',
  );
const OWN_ONLY = [
  'An account is opened only from its own WhatsApp number — the shop that wants one can message us from its own number.',
  'Account sirf usi WhatsApp number se banta hai jiska account hai — jinhe account chahiye, woh apne number se humein message karein.',
];
function start(chatId, phone, t, opts) {
  if (inGroup(chatId)) {
    store.log('create', `${chatId}: account form refused — a group (${store.normPhone(phone) || 'someone'} asked)`);
    return GROUP_REFUSAL(typeof t === 'function' ? t : (en) => en);
  }
  sweep();
  forgetLapsed(chatId); // a fresh form replaces whatever ran out of time here
  const filler = store.normPhone(phone);
  // A SALES-TEAM MEMBER IS ALWAYS OPENING IT FOR A CUSTOMER (founder, 25
  // Sep): the account's number is the customer's, asked first, and never
  // the agent's own — company SIMs saved as customer numbers is how the
  // helper's 9999492550 came to be "Fixit Auto".
  const isAgent = Boolean(config.creation.team[filler]) || require('./salesOrder').isSalesPerson(filler);
  // A CUSTOMER OPENS AN ACCOUNT ONLY FOR THEIR OWN NUMBER (founder, 5 Dec: "Customers cann't make account for anyone").
  if (opts && opts.forSomeoneElse && !isAgent && !isStaffNumber(filler)) {
    store.log('create', chatId + ': a customer asked to open an account for someone else - refused');
    return (typeof t === 'function' ? t : (en) => en)(OWN_ONLY[0], OWN_ONLY[1]);
  }
  const forSomeoneElse = Boolean(opts && opts.forSomeoneElse) || isAgent;
  // A number on the creation team is a colleague filling this in; anyone
  // else is the customer registering themselves. Recorded because the
  // approver needs to know which they are reading — and because the portal
  // keeps it as the sales representative on the account.
  const agent = config.creation.team[filler] || (isAgent ? 'Sales team ' + filler : null);
  const form = {
    at: Date.now(),
    chatId,
    phone: filler,
    byName: agent,
    forSomeoneElse,
    idx: 0,
    answers: {
      // Their own number, unless they are opening it for somebody else —
      // in which case the first question asks whose it is.
      ...(forSomeoneElse ? {} : { phone: filler }),
      // WHO OPENED IT. Anik, 12 Sep, about sales orders: "baad mein main
      // dekh paun kis agent ne kitna kiya". The same question gets asked
      // about accounts. A customer registering themselves has no agent, and
      // the field is left off rather than filled in with their own name.
      ...(agent ? { createdByName: agent, createdByPhone: filler } : {}),
    },
  };
  // Not an answer to a question — it decides which questions there are.
  if (forSomeoneElse) form.answers.openedFor = 'someone else';
  open.set(chatId, form);
  store.log('create', chatId + ': customer form started by ' + (agent || filler) + (forSomeoneElse ? ' FOR someone else' : ''));

  // The first question is not always FIELDS[0]: "whose account is this"
  // only exists when the form is being filled in for somebody else, and
  // idx has to point at whatever is actually being asked or the answer is
  // read as the answer to a question nobody saw.
  form.idx = FIELDS.findIndex((f) => !f.when || f.when(form));
  const first = FIELDS[form.idx];
  const lead = forSomeoneElse
    ? 'Theek hai — unka account bana dete hain. Kuch details chahiye, ek ek karke poochta hoon.'
    : 'Account banane ke liye kuch details chahiye — ek ek karke poochta hoon.';
  return t(lead + '\n\n' + askOf(first, form), lead + '\n\n' + askOf(first, form));
}

// WHAT EACH FIELD WANTS, for Gemini to read a typed reply against.
const WANTS = {
  phoneFor: "The WhatsApp number of the customer whose account is being opened (not the sender's own). value: 10 digits.",
  gstNo: 'The firm\'s GST number (GSTIN, 15 characters, e.g. 06CIYPK2053H1ZZ). value: the GSTIN alone, no spaces. Only if they say the firm has NO GST registration at all is it a skip (that sends the account to a person); not having the number to hand right now is unclear.',
  name: 'The firm or shop name. value: the name alone.',
  businessType: 'The kind of business. value: one of "retailer", "wholesaler", "garage", "fleet".',
  contactPerson: "The contact person's name. value: the name alone.",
  contactPhone: 'The contact person\'s phone number. value: 10 digits — or "same" if it is the number they are writing from.',
  panNo: 'PAN number (10 characters, e.g. AABCU9603R), optional. value: the PAN alone.',
  email: 'Email address. Ask only for the email; never say what it is used for (founder, 5 Nov). value: the email address alone.',
  address: 'The full shop address. value: the address as written.',
  city: 'The city. value: the city name.',
  state: 'The state. value: the state name.',
  pin: 'The 6-digit PIN code. value: the 6 digits.',
  shopPhoto: 'A PHOTO of the shop front is wanted here, so typed words are not the answer: saying they have no photo is a skip; anything else about the photo is unclear.',
  location: 'The shop LOCATION shared from WhatsApp (attach → Location) is wanted here, so typed words are not the answer: saying they cannot share it is a skip; anything else about it is unclear.',
  creditLimit: 'The credit limit in rupees for this customer. value: the number only ("1 lakh" -> 100000, "50k" -> 50000).',
  collectionDays: 'How many days the customer has to pay each bill (1 to 30). value: the number only.',
  dob: "The owner's date of birth, optional. value: DD/MM/YYYY.",
  bankDetails: 'Bank account number, IFSC and bank name, optional. value: as written.',
  remarks: 'Anything else they want to add, optional ("nahi", "kuch nahi" is a skip). value: as written.',
};
function fieldWants(field, form) {
  const w = WANTS[field.key] || `The ${field.key}. value: as written.`;
  // THE SHOP HAS NO BOARD (founder, 5 Dec): read for its meaning, in any words, and sent to the approver.
  const noBoard = field.type === 'photo' && boardRequired(form) ? ' If the sender says the shop has NO signboard / board / banner (in any words: "board nahi hai", "board nhi laga", "no board"), that is intent "answer" with value "NO_BOARD".' : '';
  return `${w}${noBoard}${field.req ? ' (Necessary — the account cannot go without it.)' : ' (Optional.)'}${form.forSomeoneElse ? ' The sender is opening this account for someone else.' : ''}`;
}

// One answer. `m` is the whole message, so a photo or a dropped pin can be
// the answer as easily as text.
//
// Returns { reply, done, form } — `done` true when every field is in.
async function answer(chatId, m, text, t) {
  const form = pending(chatId);
  if (!form) return null;
  // EVERYTHING SENT FOR A NEW CUSTOMER IS KEPT (founder, 7 Oct: "also store all
  // customer creation information") — shop photo, visiting card, GST
  // certificate, any photo or file sent while the account form is open.
  if (m && m.mediaBase64 && !/^(ptt|audio)$/i.test(String(m.mediaType || ''))) require('./chatLog').keepMedia(m, 'customer creation');
  // The agent's check of the GST details and of the summary (founder, 16 Oct).
  if ((form.gstCheck || form.summaryAsk || form.summaryEdit) && String(text || '').trim() && !(m && (m.mediaBase64 || m.location))) {
    form.at = Date.now();
    return answerCheck(form, m, String(text).trim(), t);
  }
  const field = fieldAt(form.idx);
  if (!field) return null;

  let said = String(text || '').trim();
  form.at = Date.now();

  // THE CODE SENT TO THE CUSTOMER'S NUMBER (founder, 5 Dec).
  // A form already waiting at the code when it was switched off goes on to the next question.
  if (field.key === 'phoneOtp' && !otpOn()) return advance(form, t);
  if (field.key === 'phoneOtp') {
    const byCode = await answerCode(form, m, said, t);
    if (byCode !== undefined) return byCode;
  }

  // THE CARD'S DETAILS, CONFIRMED (founder, 10 Nov).
  if (form.cardCheck && said && !(m && (m.mediaBase64 || m.location))) return answerCardCheck(form, said, t);
  // A VISITING CARD OR SHOP BOARD at any step but the shop photo and the location (founder, 10 Nov). A GST
  // certificate keeps its own reader below; anything that is not a card or board is left as before.
  if (!form.preGst && field.type !== 'photo' && field.type !== 'location' && m && m.mediaBase64 && /^image\//.test(m.mediaMime || 'image/jpeg')) {
    const viaCard = await answerCardPhoto(form, m, t);
    if (viaCard) return viaCard;
    // NOT A CARD: THE ANSWER TO THIS QUESTION LOOKED FOR IN IT (founder, 8 Dec; live, Anil Kumar Sahani: the email came
    // as a photo, was kept as an extra photo and the question asked again). Found: taken as if typed, through the
    // field's own checks. Not found: they are told so, and asked to type it. GST keeps its own reader below.
    if (field.type !== 'gst' && field.type !== 'otp' && !form.cardCheck) {
      const got = await require('./ai').readAnswerPhoto(m.mediaBase64, m.mediaMime, { question: askOf(field, form), wants: fieldWants(field, form) }).catch(() => null);
      if (got && got.found) {
        store.log('create', `${chatId}: ${field.key} read off a photo`);
        const r = await answer(chatId, { ...m, mediaBase64: null, mediaMime: null, mediaType: 'text', body: got.value }, got.value, t);
        if (r && r.reply) r.reply = t(`📷 From the photo: ${got.value}`, `📷 Photo se liya: ${got.value}`) + '\n\n' + r.reply;
        return r;
      }
      if (got) {
        store.log('create', `${chatId}: no ${field.key} found in the photo — told, asked to type it`);
        const what = CARD_LABEL[field.key] ? CARD_LABEL[field.key].toLowerCase() : t('the answer', 'jawab');
        // Still kept with the form for the approver, as any other photo.
        keepExtraPhoto(chatId, m);
        return { reply: t(`I could not find the ${what} in this photo (kept with the form) — please type it.`, `Is photo mein ${what} nahi mila (photo form ke saath rakh li hai) — ${what} likh ke bhej dijiye.`) + '\n\n' + askOf(field, form), done: false, form };
      }
    }
  }

  // NO GST: THE BASICS ASKED BEFORE THE APPROVAL (founder, 7 Oct) — firm
  // name, then address. Read as typed; anything that is not text is passed on.
  if (form.preGst) {
    if (!said || (m && (m.mediaBase64 || m.location))) return null;
    if (QUIT.test(said) || (said.length <= 90 && QUIT_IN.test(said))) {
      open.delete(chatId);
      store.log('create', `${chatId}: customer form cancelled (no-GST basics)`);
      return { reply: t('Theek hai, rehne dete hain. Jab kahiye tab bana denge.', 'Theek hai, rehne dete hain. Jab kahiye tab bana denge.'), done: false, quit: true, form };
    }
    if (form.preGst === 'name') {
      if (said.length < 2) return { reply: t('Firm / shop name?', 'Firm ya shop ka naam?'), done: false, form };
      form.answers.name = said.slice(0, 120);
      form.preGst = 'address';
      open.set(chatId, form);
      return { reply: t('Full shop address (with area and city)?', 'Shop ka pura address (area aur city ke saath)?'), done: false, form };
    }
    if (said.length < 8) return { reply: t('Please send the full address — shop / street, area and city.', 'Pura address bhejiye — shop/gali, area aur city.'), done: false, form };
    form.answers.address = said.slice(0, 300);
    delete form.preGst;
    return escalate(form, 'no-gst', t);
  }

  // GEMINI READS THE TYPED REPLY (founder, 29 Sep) against what this field
  // wants and the chat so far: an answer (its value pulled out of the
  // sentence), a skip, a way out, a message of its own, or unclear. The value
  // then goes through the field's own checks below, as if typed that way.
  // A photo, a pin or a document is read by vision as before. No model: the
  // patterns below read it, as they always did.
  const hasMedia = Boolean(m && (m.mediaBase64 || m.location)) || !['', 'chat', 'text', 'interactive', 'button'].includes(String((m && m.mediaType) || '').toLowerCase());
  let read = null;
  if (said && !hasMedia) {
    read = await require('./replyReader').readFormReply({
      flow: form.byName ? `opening a new customer account, filled in by sales agent ${form.byName}` : 'a customer opening their own account',
      step: fieldWants(field, form),
      question: askOf(field, form),
      reply: said,
      phone: store.normPhone((m && m.from) || form.phone),
    });
  }
  if (read) {
    if (read.intent === 'new') {
      store.log('create', `${chatId}: "${said.slice(0, 50)}" is not an answer to ${field.key} (Gemini) - passed on, form waits`);
      return null;
    }
    if (read.intent === 'unclear') return { reply: read.say || askOf(field, form), done: false, form };
    // "ZAROORI HAI?" — told kindly whether this detail is needed, then the
    // same question again (founder, 16 Oct).
    if (read.intent === 'help') return { reply: (read.say ? read.say + '\n\n' : '') + askFor(field, form), done: false, form };
    if (read.intent === 'skip') said = 'skip';
    if (read.intent === 'answer') said = read.value;
  }
  // AN AGENT SAYS THE SHOP HAS NO BOARD (founder, 8 Dec, replacing 5 Dec's approval first): like no GST, marked
  // "Without Shop Board" and the rest of the form asked; the one approval at the end says so.
  // NO_BOARD_EARLY_APPROVAL=true restores the approval before the rest of the form.
  if (field.type === 'photo' && boardRequired(form) && String(said).trim().toUpperCase() === 'NO_BOARD') return noBoardFullForm() ? withoutBoard(form, t) : boardReview(form, t);
  // "same" keeps what the GST register said for this detail.
  if (form.gstFound && form.gstFound[field.key] !== undefined && /^(same|sahi|sahi hai|wahi|wohi|haan|ha|ok|theek)$/i.test(said)) said = String(form.gstFound[field.key]);

  if (read ? read.intent === 'quit' : QUIT.test(said) || (said.length <= 90 && QUIT_IN.test(said))) {
    open.delete(chatId);
    store.log('create', `${chatId}: customer form cancelled by the customer`);
    return {
      reply: t(
        'Theek hai, rehne dete hain. Jab kahiye tab bana denge — aapki list waise hi hai.',
        'Theek hai, rehne dete hain. Jab kahiye tab bana denge — aapki list waise hi hai.',
      ),
      done: false,
      quit: true,
      form,
    };
  }

  // THE PHOTO AND THE PIN ARE REQUIRED (founder, 25 Sep). "Photo not
  // available", "skip", "location nahi hai" is answered here — the form says
  // it cannot go without them, and waits. Checked BEFORE notAnAnswer, which
  // passes typed text at these steps on to the agent: that is how the form sat
  // waiting for a photo while the agent told the customer it had gone for
  // approval (25 Sep, live). A photo with a GPS fix answers the pin as well.
  if ((field.type === 'photo' || field.type === 'location') && said && !(m && (m.mediaBase64 || m.location)) && (NOT_AVAILABLE.test(said) || SKIP.test(said))) {
    store.log('create', `${chatId}: no ${field.type === 'photo' ? 'shop photo' : 'location'} offered ("${said.slice(0, 60)}") — it is required, asked again`);
    return {
      reply:
        field.type === 'photo' && form.answers && form.answers.createdByPhone
          ? boardRequired(form)
            ? t('The shop photo is required — the account cannot be approved without it. Please send a photo of the shop front with the board visible. If the shop has no board, say so.', 'Shop ki photo zaroori hai — iske bina account approve nahi hota. Shop ke saamne ki photo bhejiye, board dikhna chahiye. Shop pe board nahi hai to bata dijiye.')
            : t('The shop photo is required — the account cannot be approved without it. Please send a photo of the shop.', 'Shop ki photo zaroori hai — iske bina account approve nahi hota. Shop ki photo bhejiye.')
          : field.type === 'photo'
          ? t(
              'The shop photo is required — the account cannot be approved without it. Please send a photo of the shop front with the signboard visible. (Taken with a GPS camera app, it also gives us the location, so we will not ask for it separately.)',
              'Shop ki photo zaroori hai — iske bina account approve nahi hota. Shop ke saamne ki photo bhejiye, board dikhna chahiye. (GPS camera wali photo ho to location alag se nahi maangenge.)',
            )
          : t(
              'The shop location is required. From the shop: attach (📎) → Location → Send your current location.',
              'Shop ki location zaroori hai. Shop pe hi: attach (📎) → Location → Send your current location bhejiye.',
            ),
      done: false,
      form,
    };
  }

  if ((!read || hasMedia) && notAnAnswer(field, m, said)) {
    store.log('create', `${chatId}: "${said.slice(0, 50) || '(' + ((m && m.mediaType) || 'media') + ')'}" is not an answer to ${field.key} - passed on, form waits`);
    return null;
  }

  // A PHOTOGRAPH INSTEAD OF A TYPED GSTIN.
  //
  // Read by vision, then treated exactly as if they had typed it: the shape
  // is checked and the number goes to the GST register like any other. So a
  // misread character ends in "not found" — a question back to them — and
  // never in an account opened against the wrong firm.
  //
  // A photo that costs them one of their three tries would be unfair when it
  // is our reading that failed, so a photo we could not read asks again
  // without counting.
  if (field.type === 'gst' && m && m.mediaBase64 && (/^image\//.test(m.mediaMime || '') || /pdf/i.test(m.mediaMime || ''))) {
    const read = await require('../integrations/gst').readFromImage(m.mediaBase64, m.mediaMime);

    // NO GSTIN IN IT? THEN IT WAS NEVER FOR THE FORM.
    //
    // 22 Sep, live: with the form open, a customer sent a photo of two parts
    // and asked what they cost. A form that eats every photo answers nothing
    // they asked and burns a try doing it. So the form claims a photo only
    // when a GST number is actually in it; anything else is passed on exactly
    // as before, and the form goes on waiting.
    //
    // This also covers the photo that simply could not be read — a failed
    // vision call is indistinguishable from a picture of a gearbox, and
    // guessing between them is how the wrong one gets claimed.
    if (!read || read.error === 'none') {
      store.log('create', `${chatId}: a photo at the GST step held no GST number - passed on, form waits`);
      return null;
    }
    if (read.error === 'shape') {
      return {
        reply: t(
          `I read "${read.saw}" from that photo, which is not a GST number. Send a clearer picture, or type it.`,
          `Photo se "${read.saw}" padha, jo GST number nahi hai. Saaf photo bhejiye, ya type kar dijiye.`,
        ),
        done: false,
        form,
      };
    }
    store.log('create', `${chatId}: GSTIN ${read.gstin} read from a photo`);
    return fillFromGst(form, read.gstin, t);
  }

  // "skip" on an optional field moves on; on a required one it does not.
  if (SKIP.test(said) || (field.type === 'gst' && saysNoGst(said))) {
    // The GSTIN is the one field with a reason worth giving. "Ye chhod
    // nahi sakte" invites an argument; saying a firm without GST is opened
    // by a person ends it, and that is what actually happens next.
    if (field.type === 'gst' && !form.gstWaived) {
      // THE WHOLE FORM FIRST, ONE APPROVAL AT THE END (founder, 8 Oct: "if
      // customer has no gst no. then bot firstly ask each and every question …
      // and when form complete then send for approval — dont send for approval
      // before"). The form carries on without a GSTIN; the approval it ends in
      // says, at the top, that this firm has no GST.
      if (noGstFullForm()) return withoutGst(form, 'no-gst', t);
      if (!form.answers.name || !form.answers.address) {
        form.preGst = form.answers.name ? 'address' : 'name';
        open.set(form.chatId, form);
        store.log('create', `${form.chatId}: no GST — asking firm name and address before the approval`);
        const who = noGstApprover(form, t);
        return {
          reply: t(
            `Noted — no GST number. An account without GST needs ${who}'s OK. Two basic details first, then I send it to ${who}:\n` + (form.preGst === 'name' ? 'Firm / shop name?' : 'Full shop address (with area and city)?'),
            `Theek hai — GST number nahi hai. Bina GST ke account ke liye ${who} ka OK chahiye. Pehle 2 basic details, phir ${who} ko bhejta hoon:\n` + (form.preGst === 'name' ? 'Firm ya shop ka naam?' : 'Shop ka pura address (area aur city ke saath)?'),
          ),
          done: false,
          form,
        };
      }
      return escalate(form, 'no-gst', t);
    }
    if (field.req && field.type !== 'location' && field.type !== 'photo') {
      return { reply: t('Ye chhod nahi sakte sir — ' + askOf(field, form), 'Ye chhod nahi sakte sir — ' + askOf(field, form)), done: false, form };
    }
    if (!field.req) return advance(form, t);
  }

  if (field.type === 'location') {
    // A photo with the location printed on it is as good as a pin.
    if (m && m.mediaBase64 && /^image\//.test(m.mediaMime || '')) {
      const look = await require('./ai').readShopPhoto(m.mediaBase64, m.mediaMime);
      if (takeStampedGps(form, look)) return advance(form, t);
      const fix = require('./exif').gpsFrom(m.mediaBase64);
      if (fix) {
        form.answers.lat = fix.lat;
        form.answers.lng = fix.lng;
        form.answers.locationFrom = 'photo';
        return advance(form, t);
      }
      return {
        reply: t(
          'There is no location on that photo. Please share the location: attach (📎) → Location → Send your current location.',
          'Is photo pe location nahi hai. Location bhej dijiye — attach (📎) → Location → Send your current location.',
        ),
        done: false,
        form,
      };
    }
    const loc = m && m.location;
    if (!loc || !Number.isFinite(loc.lat)) {
      return {
        reply: t(
          'Location attach karke bhejiye (📎 → Location). Type karne ki zarurat nahi.',
          'Location attach karke bhejiye (📎 → Location). Type karne ki zarurat nahi.',
        ),
        done: false,
        form,
      };
    }
    form.answers.lat = loc.lat;
    form.answers.lng = loc.lng;
    return advance(form, t);
  }

  if (field.type === 'photo') {
    // A SALES AGENT OPENING IT: THE BOARD IS REQUIRED (founder, 5 Dec, replacing the same day's "board you can ignore"):
    // a shop with no board goes to the agent's account approver — OK carries the form on without it, NO stops it.
    // `byAgent` here is an agent's form after that OK (no board asked); boardRequired(form) is one still owing a board.
    const byAgent = Boolean(form.answers && form.answers.createdByPhone) && !boardRequired(form);
    const needBoard = boardRequired(form);
    if (!m || !m.mediaBase64 || !/^image\//.test(m.mediaMime || '')) {
      return {
        reply: byAgent
          ? t('Please send a photo of the shop.', 'Shop ki photo bhejiye sir.')
          : needBoard
          ? t('Please send a photo of the shop front with the board visible. If the shop has no board, say so.', 'Shop ke saamne ki photo bhejiye sir, board dikhna chahiye. Shop pe board nahi hai to bata dijiye.')
          : t('Photo bhejiye sir — shop ke saamne ki, board dikhna chahiye.', 'Photo bhejiye sir — shop ke saamne ki, board dikhna chahiye.'),
        done: false,
        form,
      };
    }

    // IS IT ACTUALLY A SHOP, AND IS THE BOARD IN IT?
    //
    // The board is the point: it is what ties the photograph to the firm
    // name on the GST certificate, and it is the first thing an approver
    // looks for. A selfie or a picture of a part gets one honest retry.
    //
    // A model that could not be reached says NOTHING, and nothing is not a
    // refusal — the photo is accepted and the approver decides, exactly as
    // before any of this existed.
    const look = await require('./ai').readShopPhoto(m.mediaBase64, m.mediaMime);
    // The LOCATION, when the camera printed it on the photo (GPS Map Camera
    // and the like). Taken from any photo sent here - even one retaken for a
    // better view of the board - so the pin is never asked for when we have it.
    const stamped = takeStampedGps(form, look);
    // NO SHOP PHOTO, NO ACCOUNT (founder, 23 Oct, WA-MVJGWKJ9 SRI VARSHITH
    // MOTORS went for approval with "Photo: does not look like a shop"): a
    // photo that is not a shop is asked for again, every time — the form
    // never goes on without one.
    if (look && !look.isShop) {
      form.photoTries = (form.photoTries || 0) + 1;
      return {
        reply: byAgent
          ? t('That does not look like a shop. Please send a photo of the shop — the account cannot be opened without it.', 'Ye shop ki photo nahi lag rahi. Shop ki photo bhejiye — iske bina account nahi khul sakta.')
          : t(
              'That does not look like a shop. Please send a photo of the shop front, with the signboard visible — the account cannot be opened without it.',
              'Ye shop ki photo nahi lag rahi. Shop ke saamne ki photo bhejiye, jisme board dikhe — iske bina account nahi khul sakta.',
            ),
        done: false,
        form,
      };
    } else if (look && look.isShop && !look.hasBanner && needBoard) {
      // An agent's photo with no board: kept (it goes to the approver if they say there is none), and asked again —
      // every time; the form never goes on without a board or the approver's OK.
      form._noBoardPhoto = { b64: m.mediaBase64, mime: m.mediaMime };
      form.photoTries = (form.photoTries || 0) + 1;
      open.set(form.chatId, form);
      store.log('create', `${form.chatId}: agent's shop photo shows no board — asked again`);
      return {
        reply: t(
          'I cannot see the shop board in this photo. Please send one with the board. If the shop has no board at all, just say so.',
          'Is photo mein shop ka board nahi dikh raha. Board ke saath photo bhejiye. Shop pe board hi nahi hai to bata dijiye.',
        ),
        done: false,
        form,
      };
    } else if (look && look.isShop && !look.hasBanner && !byAgent) {
      form.photoTries = (form.photoTries || 0) + 1;
      if (form.photoTries < 2) {
        return {
          reply: t(
            'I cannot see the signboard. One more please, with the shop name board in the frame.',
            'Board nahi dikh raha. Ek aur bhejiye — shop ke naam wala board frame mein aa jaye.',
          ),
          done: false,
          form,
        };
      }
      form.answers.photoNote = 'no signboard visible';
    }
    if (look && look.bannerText) form.answers.bannerText = look.bannerText;
    // An agent's shop photo taken with its board: "With Shop Board" (founder, 8 Dec).
    if (needBoard) form.answers.shopBoard = 'With Shop Board';

    // The bytes are NOT kept in state.json: it is rewritten whole on every
    // save and a photo in it would be copied on every write. It is kept on
    // disk, as a shop photo (chatLog.keepMedia); the approver is sent the
    // picture itself, which is what they actually look at.
    form.answers.shopPhoto = { mime: m.mediaMime, bytes: m.mediaBase64.length };
    form._photo = m.mediaBase64;
    require('./chatLog').keepMedia(m, 'shop photo');

    // THE CAMERA MAY HAVE ANSWERED THE NEXT QUESTION ALREADY. A photo taken
    // at the shop often carries a GPS fix, and when it does, asking for a
    // pin is asking for something we are holding.
    //
    // Usually it does not: WhatsApp strips EXIF from anything sent as a
    // photo. It survives when the picture is sent as a DOCUMENT. So this
    // fires sometimes and the pin is still asked for the rest of the time.
    const fix = require('./exif').gpsFrom(m.mediaBase64);
    if (stamped) {
      const step = advance(form, t);
      const said = t(
        `Got it — the location is printed on the photo${stamped.address ? ' (' + stamped.address + ')' : ''}.\n\n`,
        `Photo pe hi location hai${stamped.address ? ' (' + stamped.address + ')' : ''} — alag se bhejne ki zarurat nahi.\n\n`,
      );
      return step.done ? step : { ...step, reply: said + step.reply };
    }
    if (fix && form.answers.lat === undefined) {
      form.answers.lat = fix.lat;
      form.answers.lng = fix.lng;
      form.answers.locationFrom = 'photo';
      store.log('create', `${form.chatId}: location read from the photo (${fix.lat.toFixed(5)}, ${fix.lng.toFixed(5)})`);
      const step = advance(form, t);
      const said = t(
        'Got it — I took the location from the photo itself.\n\n',
        'Photo se hi location mil gayi — alag se bhejne ki zarurat nahi.\n\n',
      );
      return step.done ? step : { ...step, reply: said + step.reply };
    }
    return advance(form, t);
  }

  if (!said) {
    return { reply: t(askOf(field, form), askOf(field, form)), done: false, form };
  }

  // THE CONTACT PERSON'S PHONE. Usually the number they are typing from,
  // which is why "same" is an answer worth having — but often it is the
  // manager's, not the owner's, so it cannot just be assumed.
  if (field.type === 'phone') {
    const same = /^(same|wahi|yahi|yeh hi|ye hi|yahi number|same number|wahi number)$/i.test(said);
    const digits = same ? form.answers.phone : String(said).replace(/[^0-9]/g, '');
    // 10 local digits, or 12 with the 91. Anything else is a typo, and a
    // typo here is a number nobody can ring.
    const norm = digits.length === 10 ? '91' + digits : digits;
    if (!/^91[6-9][0-9]{9}$/.test(norm)) {
      return {
        reply: t(
          'That does not look like a mobile number. Send 10 digits, or "same" for this one.',
          'Ye mobile number nahi lag raha. 10 digit bhejiye, ya "same" likh dijiye.',
        ),
        done: false,
        form,
      };
    }
    // The first field, when an agent is opening this for someone else,
    // sets the account's OWN number — not a contact number.
    if (field.key === 'phoneFor') {
      // The customer's number, not the one this is being typed from.
      if (norm === form.phone) {
        return {
          reply: t(
            "That is your own number — send the CUSTOMER's WhatsApp number (10 digits).",
            'Ye aapka apna number hai — CUSTOMER ka WhatsApp number bhejiye (10 digit).',
          ),
          done: false,
          form,
        };
      }
      // NOR ANY OTHER STAFF MEMBER'S (24 Sep, live: MIYA JI MOTORS was opened
      // with Shubham Maurya's own number, and from then on the bot took him
      // for that shop - "Aap Miya Ji Motors hain", his requests filed as
      // "customer", the shop's dues held against his orders).
      if (isStaffNumber(norm)) {
        store.log('create', `${form.chatId}: ${norm} is a staff number - refused as a customer's phone`);
        return {
          reply: t(
            "That number is one of our own team's — send the CUSTOMER's WhatsApp number (10 digits).",
            'Ye hamari team ka number hai — CUSTOMER ka WhatsApp number bhejiye (10 digit).',
          ),
          done: false,
          form,
        };
      }
      const taken = await refuseIfTaken(form, 'phone', norm, t);
      if (taken) return taken;
      // A CODE TO THAT NUMBER (founder, 5 Dec): a number the code cannot reach is a wrong number.
      // Not while PHONE_OTP=off.
      if (otpOn()) {
        const sent = await require('./phoneOtp').send(form, norm);
        if (!sent.sent && !sent.wait) return { reply: codeTrouble(sent, norm), done: false, form };
      }
      form.answers.phone = norm;
      return advance(form, t);
    }

    form.answers.contactPhone = norm;
    // Only worth checking when it is NOT the number they are writing from:
    // that one was looked up before the form ever opened.
    if (norm !== form.answers.phone) {
      const taken = await refuseIfTaken(form, 'contactPhone', norm, t);
      if (taken) return taken;
    }
    return advance(form, t);
  }
  // OUR OWN QUESTION IS NEVER AN ANSWER (founder, 30 Nov; live, WA-MX357BMG: Nirmal's messages carried two of the
  // bot's own questions word for word, and both were saved as answers): the question asked again, plainly.
  if (isOwnQuestion(said)) {
    store.log('create', `${form.chatId}: ${field.key} — the reply is one of our own questions ("${String(said).slice(0, 60)}"), asked again`);
    return { reply: t(`That is my question, not the answer — ${askOf(field, form, 0)}`, `Ye to mera sawal hai, jawab nahi — ${askOf(field, form)}`), done: false, form };
  }
  if (field.check) {
    const problem = field.check(said);
    if (problem) return { reply: problem, done: false, form };
  }
  form.answers[field.key] = field.clean ? field.clean(said) : said;

  // A FULL ADDRESS ANSWERS CITY, STATE AND PIN (founder, 24 Oct: "when agent
  // give full shop address then bot take all the data ... dont ask again").
  if (field.key === 'address') await addressParts(form, said);

  // THE GSTIN FILLS THE FORM IN. Five questions answered by one.
  if (field.type === 'gst') return fillFromGst(form, form.answers.gstNo, t);

  // An email the portal already has will be refused at the create. Better
  // here, where the customer can simply give another one.
  if (field.key === 'email') {
    const taken = await refuseIfTaken(form, 'email', form.answers.email, t);
    if (taken) return taken;
    if (form.emailFix) return finishEmailFix(form, t);
  }
  return advance(form, t);
}

// THE PORTAL REFUSED THE EMAIL AT THE APPROVER'S OK (founder, 19 Nov: "check himanshu msg log where he abc@gmail.com
// add email on customer creation but bot not say already exist"; live, WA-MWNI9YCK GAHLOT CAR DECOR: the email check
// could not run a minute after a restart, and at Prateek Sir's OK the portal said the email was another account's —
// he was told to edit it on the dashboard, Himanshu never heard). The one who filled the form is asked for the
// customer's own email; with it, the account is made on the OK already given (onEmailFixed, customerBot).
let emailFixed = null;
function onEmailFixed(fn) {
  emailFixed = fn;
}
// -> the chat asked, or null when that chat has another form open (then nothing is touched).
function askNewEmail(requestId, fix = {}) {
  const req = parked(requestId);
  if (!req) return null;
  const chatId = req.chatId || (req.answers && req.answers.phone ? req.answers.phone + '@cloud' : null);
  if (!chatId) return null;
  const other = open.get(chatId);
  if (other && !(other.emailFix && other.emailFix.requestId === req.answers.requestId)) return null;
  const answers = { ...req.answers };
  delete answers.email;
  open.set(chatId, { at: Date.now(), chatId, phone: req.phone || req.answers.phone, byName: req.byName || null, idx: FIELDS.findIndex((f) => f.key === 'email'), answers, emailFix: { requestId: req.answers.requestId, was: req.answers.email || null, ...fix } });
  store.log('create', `${chatId}: ${req.answers.requestId} — ${req.answers.email} refused by the portal, asked for another email`);
  return chatId;
}
function finishEmailFix(form, t) {
  const fix = form.emailFix;
  open.delete(form.chatId);
  const req = markDone(fix.requestId, {});
  if (!req) return { reply: t(`${fix.requestId} is no longer waiting — nothing to change.`, `${fix.requestId} ab pending nahi hai — kuch badalna nahi hai.`), done: false, closed: true, form };
  req.answers = { ...req.answers, email: form.answers.email };
  markDone(fix.requestId, { answers: req.answers });
  store.log('create', `${form.chatId}: ${fix.requestId} email changed ${fix.was || '-'} -> ${form.answers.email} — account to be made on the OK already given`);
  if (emailFixed) setImmediate(() => Promise.resolve(emailFixed(fix, req)).catch((e) => store.log('create', `${fix.requestId}: not made after the new email: ` + String((e && e.message) || e).slice(0, 120))));
  const firm = req.answers.name || fix.requestId;
  return { reply: t(`Thanks — ${form.answers.email} saved for ${firm}. Opening the account now; you will be told here.`, `Shukriya — ${firm} ke liye ${form.answers.email} save kar liya. Account ab khol raha hoon, yahin bata dunga.`), done: false, closed: true, form };
}

// What the address itself says of the city, state and PIN — read by the
// model, only what is written there, never a guess. Each one found is not
// asked; whatever it does not say is asked as before.
async function addressParts(form, text) {
  const a = form.answers;
  if (a.city !== undefined && a.state !== undefined && a.pin !== undefined) return;
  const ai = require('./ai');
  if (!ai.modelAvailable() && !ai._stubbed()) return;
  let r = null;
  try {
    r = await ai._model(
      'From an Indian shop address, return ONLY JSON {"city": string|null, "state": string|null, "pin": string|null}. Each value exactly as it is written in the address (a state may be written short, e.g. "UP" -> "Uttar Pradesh"); null when the address does not say it. Never guess a value the address does not contain.',
      JSON.stringify({ address: String(text || '').slice(0, 500) }),
      { timeoutMs: 8000 },
    );
  } catch (e) {
    store.log('create', `${form.chatId}: address not read for city/state/PIN — asked instead: ` + String((e && e.message) || e).slice(0, 80));
    return;
  }
  const ok = (v) => typeof v === 'string' && v.trim() && v.trim().length <= 60;
  const took = [];
  if (a.city === undefined && r && ok(r.city)) (a.city = r.city.trim()), took.push('city');
  if (a.state === undefined && r && ok(r.state)) (a.state = r.state.trim()), took.push('state');
  const pin = r && r.pin != null ? String(r.pin).replace(/\s/g, '') : '';
  if (a.pin === undefined && PIN_RE.test(pin) && String(text).replace(/\s/g, '').includes(pin)) (a.pin = pin), took.push('PIN');
  if (took.length) store.log('create', `${form.chatId}: ${took.join(', ')} taken from the address — not asked`);
}

// How many GSTINs a customer may try before this stops being a typo and
// starts being a firm we cannot verify. Counted across ALL failures —
// wrong shape, not on the register, cancelled — because from the form's
// point of view they are the same thing: no verified firm.
const MAX_GST_TRIES = 3;

// The form cannot go on, and the customer must not be left on it. Their
// side closes with an honest sentence; the request goes to the Sales Heads
// with the GSTINs that were tried, and THEY decide whether this account is
// opened by hand. Nothing is created either way — this is a hand-off, not
// a rejection the customer has to argue with.
// Who says OK to an account without GST: an agent's form goes to the account
// approvers (Arun Sir), a customer's own to the self-account approvers.
function noGstApprover(form, t) {
  const first = accountApprovers(form)[0];
  return first ? approverName(first) : t('the Sales Head', 'Sales Head');
}

// THE FORM GOES ON WITHOUT A GSTIN (founder, 8 Oct). Nothing goes to anyone
// now: every question is asked, and the one approval at the end carries "NO
// GST" at the top (summary). NO_GST_EARLY_APPROVAL=true restores the old way —
// an approval for the waiver first, then the form.
const noGstFullForm = () => String(process.env.NO_GST_EARLY_APPROVAL || 'false').toLowerCase() !== 'true';
function withoutGst(form, why, t) {
  const tried = form.gstTried || [];
  for (const g of [form.answers.gstNo, form.answers._lastGst]) if (g && !tried.includes(g)) tried.push(g);
  if (tried.length) form.answers.gstTried = tried;
  delete form.answers.gstNo;
  delete form.answers._lastGst;
  delete form.answers._firm;
  form.answers.gstVerified = false;
  form.answers.gstProblem = why;
  form.gstWaived = true; // the GST question is not asked again
  store.log('create', `${form.chatId}: no verified GST (${why}) — the rest of the form, one approval at the end`);
  const who = noGstApprover(form, t);
  const lead =
    why === 'no-gst'
      ? t(`Noted — no GST, so the account is made without it. Let us fill the rest of the form; when it is complete it goes to ${who} for approval.`, `Theek hai — GST nahi hai, account bina GST ke banega. Baaki form bhar lete hain; poora hone par ${who} ko approval ke liye jayega.`)
      : t(`That GST number could not be verified, so the account is made without GST; once the form is complete it goes to ${who} for approval.`, `Ye GST number verify nahi ho paya, isliye account bina GST ke banega; form poora hone par ${who} ko approval ke liye jayega.`);
  const next = advance(form, t);
  return { ...next, reply: next.reply ? lead + '\n\n' + next.reply : lead };
}

function escalate(form, why, t) {
  // An unverified GSTIN is never kept as THE GSTIN — an account must not
  // carry a number nobody confirmed. It is recorded as something that was
  // tried, which is what the approver needs to see.
  const tried = form.gstTried || [];
  for (const g of [form.answers.gstNo, form.answers._lastGst]) if (g && !tried.includes(g)) tried.push(g);
  if (tried.length) form.answers.gstTried = tried;
  delete form.answers.gstNo;
  delete form.answers._lastGst;
  delete form.answers._firm;
  form.answers.gstVerified = false;
  form.answers.requestId = 'WA-' + Date.now().toString(36).toUpperCase();
  if (form._photo) require('./shopPhotos').save(form.answers.requestId, form._photo, form.answers.shopPhoto && form.answers.shopPhoto.mime);
  form.answers.kind = 'gst-review';
  form.answers.gstProblem = why;
  Object.assign(form.answers, commercialDefaults(form));
  open.delete(form.chatId);
  store.log('create', `${form.chatId}: GST not verified (${why}) — ${form.answers.requestId} to the Sales Heads`);
  // SAID AS IT IS (6 Oct, live: Surender's "gst number nahi hai" was answered
  // "Ye GST number verify nahi ho paya … aapko call aayega" — as if his GST
  // number had been refused). No GST at all is not a GST that failed: the
  // agent is told it has gone to the approver and the form carries on here
  // on their OK.
  if (why === 'no-gst') {
    const who = noGstApprover(form, t);
    return {
      reply: form.byName
        ? t(
            `Noted — no GST number. An account without GST needs ${who}'s OK, so I have asked ${who} (${form.answers.requestId}). As soon as ${who} says OK, I will ask you the rest of the form here.`,
            `Theek hai — GST number nahi hai. Bina GST ke account ke liye ${who} ka OK chahiye, maine ${who} ko bhej diya hai (${form.answers.requestId}). ${who} ka OK aate hi baaki form yahin poochunga.`,
          )
        : t(
            'Noted — no GST number. An account without GST needs our team\'s OK; I have asked them, and will carry on here as soon as they say OK.',
            'Theek hai — GST number nahi hai. Bina GST ke account ke liye hamari team ka OK chahiye; maine bhej diya hai, OK aate hi yahin aage badhenge.',
          ),
      done: false,
      review: true,
      form,
    };
  }
  return {
    reply: t(
      'I could not verify that GST number, so I cannot open the account from here. Our team is checking it and will call you.',
      'Ye GST number verify nahi ho paya, isliye main yahan se account nahi khol sakta. Hamari team check kar rahi hai, aapko call aayega.',
    ),
    done: false,
    review: true,
    form,
  };
}

// THE SHOP HAS NO BOARD (founder, 5 Dec: "if sales agent say board nhi … bot send agents customer creation approver
// … if the approver approve the shop without board then bot continue the customer creation form like before, if
// approver reject then bot stop the customer creation form"). The form is kept whole and waits; the approver gets the
// photo the agent sent (if any) and OK / NO. -> a step with review: true (customerBot.reviewNewCustomer sends it).
function boardReview(form, t) {
  const rid = 'WA-' + Date.now().toString(36).toUpperCase();
  const photo = form._noBoardPhoto || null;
  if (photo) require('./shopPhotos').save(rid, photo.b64, photo.mime);
  const snap = JSON.parse(JSON.stringify({ ...form, _photo: undefined, _noBoardPhoto: undefined, snap: undefined }));
  form.snap = snap;
  form.answers.requestId = rid;
  form.answers.kind = 'board-review';
  store.log('create', `${form.chatId}: agent says the shop has no board — ${rid} to the account approver`);
  const who = noGstApprover(form, t);
  return {
    reply: t(
      `Noted — the shop has no board. An account without a shop board needs ${who}'s OK, so I have asked ${who} (${rid}). As soon as ${who} says OK, the form carries on here.`,
      `Theek hai — shop pe board nahi hai. Bina board ke account ke liye ${who} ka OK chahiye, maine ${who} ko bhej diya hai (${rid}). OK aate hi form yahin aage badhega.`,
    ),
    done: false,
    review: true,
    photo,
    form,
  };
}

// THE SHOP HAS NO BOARD, THE WHOLE FORM FIRST (founder, 8 Dec: "The Shop Board flow should work exactly like the GST
// flow … Do not send the approval request immediately … Once all applicable customer details have been collected,
// send the complete customer creation request to the approver"). Marked "Without Shop Board"; a photo the agent
// already sent (shop, no board) is kept as the shop photo, else a shop photo is asked without a board.
const noBoardFullForm = () => String(process.env.NO_BOARD_EARLY_APPROVAL || 'false').toLowerCase() !== 'true';
function withoutBoard(form, t) {
  form.boardOk = true; // the board is not asked again
  form.answers.shopBoard = 'Without Shop Board';
  form.answers.photoNote = 'no shop board';
  const photo = form._noBoardPhoto;
  delete form._noBoardPhoto;
  if (photo && photo.b64) {
    form._photo = photo.b64;
    form.answers.shopPhoto = { mime: photo.mime, bytes: photo.b64.length };
  }
  store.log('create', `${form.chatId}: agent says the shop has no board — Without Shop Board, the rest of the form, one approval at the end`);
  const who = noGstApprover(form, t);
  const lead = t(
    `Noted — the shop has no board (Without Shop Board). Let us fill the rest of the form; when it is complete it goes to ${who} for approval.`,
    `Theek hai — shop pe board nahi hai (Without Shop Board). Baaki form bhar lete hain; poora hone par ${who} ko approval ke liye jayega.`,
  );
  const field = fieldAt(form.idx);
  if (!form.answers.shopPhoto && field && field.type === 'photo') {
    open.set(form.chatId, form);
    return { reply: lead + '\n\n' + askFor(field, form), done: false, form };
  }
  const next = advance(form, t);
  return { ...next, reply: next.reply ? lead + '\n\n' + next.reply : lead };
}

// What the approver reads for a shop with no board.
function boardSummary(form, t) {
  const a = form.answers;
  const agentNo = a.createdByPhone ? ' (+' + a.createdByPhone + ')' : '';
  return [
    `*Shop pe board nahi hai — OK chahiye* — ${a.requestId}`,
    '',
    a.name ? `Firm: ${a.name}` : null,
    [a.address, a.city, a.state, a.pin].filter(Boolean).length ? `Address: ${[a.address, a.city, a.state, a.pin].filter(Boolean).join(', ')}` : null,
    a.phone ? `Customer number: +${a.phone}${a.phoneVerified ? ' ✅ (code se verify)' : ''}` : null,
    a.gstNo ? `GST: ${a.gstNo}` : null,
    `Agent: ${form.byName || a.createdByName || 'sales agent'}${agentNo}`,
    '',
    `${form.byName || a.createdByName || 'The agent'} is opening this customer's account, but the shop has no board.${form._noBoardPhoto ? ' The shop photo is above.' : ''}`,
    '',
    t(
      `Swipe this message and reply *OK* to carry on without a board, or *NO* to stop the form. (Or type *OK ${a.requestId}* / *NO ${a.requestId}*.)`,
      `Is message pe swipe karke *OK* likhiye to bina board ke form aage badhega, ya *NO* — form band ho jayega. (Ya *OK ${a.requestId}* / *NO ${a.requestId}* likhiye.)`,
    ),
  ]
    .filter((l) => l !== null)
    .join('\n');
}

// The approver's OK: the agent's form, open again where it stopped, with no board asked. The photo the agent sent is
// taken as the shop photo; with none, the photo (without a board) is asked. -> the next question, or null.
function resumeAfterBoard(req, who, t) {
  const snap = req && req.snap;
  if (!snap || !snap.answers) return null;
  const form = JSON.parse(JSON.stringify(snap));
  const rid = req.answers.requestId;
  delete form.answers.kind;
  delete form.answers.requestId;
  form.boardOk = true;
  form.at = Date.now();
  form.answers.boardWaiver = rid;
  form.answers.photoNote = `no shop board — OK by ${who} (${rid})`;
  const found = require('./shopPhotos').savedFor(rid);
  if (found) {
    try {
      const b64 = require('fs').readFileSync(found.file).toString('base64');
      form._photo = b64;
      form.answers.shopPhoto = { mime: found.mime, bytes: b64.length };
    } catch (_) {
      /* the photo is asked again */
    }
  }
  const field = fieldAt(form.idx);
  store.log('create', `${req.chatId}: no shop board OK'd by ${who} (${rid}) — form reopened${form.answers.shopPhoto ? ', its photo taken' : ''}`);
  if (form.answers.shopPhoto && field && field.type === 'photo') return advance(form, t).reply;
  open.set(req.chatId, form);
  return field ? askFor(field, form) : null;
}

// A GSTIN that did not verify. Either ask again, or — once the tries are
// used up — hand it to a person.
function gstFail(form, why, message, t) {
  delete form.answers.gstNo;
  form.gstTries = (form.gstTries || 0) + 1;
  form.gstTried = form.gstTried || [];
  const last = form.answers._lastGst;
  if (last && !form.gstTried.includes(last)) form.gstTried.push(last);
  form.answers.gstTried = form.gstTried;

  // Three numbers that would not verify: the same as no GST — the rest of the
  // form, and one approval at the end that says so (founder, 8 Oct).
  if (form.gstTries >= MAX_GST_TRIES) return noGstFullForm() ? withoutGst(form, why, t) : escalate(form, why, t);

  const left = MAX_GST_TRIES - form.gstTries;
  open.set(form.chatId, form);
  return {
    reply: `${message} (${left} ${left === 1 ? 'koshish' : 'koshishein'} baaki)`,
    done: false,
    form,
  };
}

// THE PORTAL WILL NOT HOLD IT TWICE.
//
// Asked while the customer is still here to answer, rather than at the
// create — which happens after they have answered everything and a Sales
// Head has approved it, and where the only thing left to do is apologise.
//
// A check that could NOT be made is not a pass: it is recorded on the form
// so the approver reads "email not checked" instead of assuming it was.
const DUP_LABEL = { gstNo: 'GST number', email: 'email', contactPhone: 'number', phone: 'number' };

async function refuseIfTaken(form, field, value, t) {
  const portal = require('../integrations/dealerPortal');
  let r;
  try {
    // findDuplicate asks the portal, and the portal only knows 'phone' —
    // a contact number is looked up exactly like any other mobile.
    const asks = field === 'contactPhone' ? 'phone' : field;
    r = await portal.findDuplicate({ [asks]: value });
  } catch (e) {
    store.log('create', form.chatId + ': duplicate check threw — ' + String((e && e.message) || e).slice(0, 80));
    return null;
  }

  const note = (k) => {
    form.notChecked = form.notChecked || [];
    if (!form.notChecked.includes(k)) form.notChecked.push(k);
  };
  for (const u of (r && r.unchecked) || []) note(u);

  if (!r || r.dup !== true) {
    if (r && r.dup === null) note(field);
    return null;
  }

  const what = DUP_LABEL[field] || field;
  const whose = r.name ? ' (' + r.name + ')' : '';
  delete form.answers[field];
  store.log('create', form.chatId + ': ' + field + ' ' + value + ' is already on the portal' + whose);

  // A GSTIN on the portal IS an account - one firm, one GSTIN - so there is
  // nothing to open and the form ends here rather than asking for "a
  // different one". A sales agent is told whose it is, so they can take the
  // order on that account. A customer is not: the name behind a GST number is
  // not something anyone who types one in should be able to read.
  if (field === 'gstNo') {
    open.delete(form.chatId);
    // OUR VENDOR'S GSTIN (19 Dec, PARNAMI ENTERPRISES): there is no customer to take the order on — the portal team
    // has to make that vendor a customer too. Said to the agent as it is.
    if (form.byName && r.vendor) {
      return {
        reply: t(
          `This GST number is on the Dealer Portal as our vendor (supplier)${r.name ? ' *' + r.name + '*' : ''}, not as a customer, and the portal allows one account per GST. Ask the portal team to mark that vendor as a customer too — then fill the new account again.`,
          `Ye GST number Dealer Portal pe hamare vendor (supplier)${r.name ? ' *' + r.name + '*' : ''} ke naam se hai, customer ke naam se nahi — aur portal ek GST pe ek hi account banne deta hai. Portal team se us vendor ko customer bhi banwaiye, phir naya account dobara bhariye.`,
        ),
        done: false,
        closed: true,
        form,
      };
    }
    if (form.byName) {
      return {
        reply: t(
          `This GST number is already registered${r.name ? ' as ' + r.name : ''} — no new account needed. Take the order on that account.`,
          `Ye GST number pehle se registered hai${r.name ? ' — ' + r.name + ' ke naam se' : ''}. Naya account nahi banega, usi account pe order lijiye.`,
        ),
        done: false,
        closed: true,
        form,
      };
    }
    // A CUSTOMER typing a GST number that is already an account is NOT that
    // account (founder, 28 Sep): the order would be billed to whoever the
    // number belongs to, and anyone can type anyone's GSTIN. So nothing is
    // offered on it - no "send the part number, I will place the order" -
    // and the form stays at the GST question for their OWN one. The firm's
    // owner writing from a new number is told how that is done, without being
    // shown whose account it is.
    open.set(form.chatId, form);
    return {
      reply: t(
        'This GST number is already registered with another account, so a new account cannot be opened on it. Please send YOUR OWN valid 15-character GST number. If that firm is yours and you are writing from a new number, our sales team can add this number to your account.',
        'Ye GST number pehle se kisi aur account pe registered hai, is par naya account nahi khul sakta. Apna khud ka sahi 15 character ka GST number bhejiye. Agar ye firm aapki hi hai aur aap naye number se message kar rahe hain, to hamari sales team ye number aapke account mein jod degi.',
      ),
      done: false,
      form,
    };
  }
  // THE CUSTOMER'S OWN NUMBER, from a sales agent: that customer already
  // exists, so there is no account to open — the form closes and the agent
  // goes on to that customer's order (8 Oct, live, Alam: SAI CAR ACCESSORIES'
  // number was refused "send a different one" four times while he only
  // wanted to place their order, and every answer went back into the form).
  if (field === 'phone' && form.byName) {
    open.delete(form.chatId);
    return {
      reply: t(
        `${r.name || 'This customer'} is already our customer (${value.slice(-10)}) — no new account needed. The new-account form is closed.`,
        `${r.name || 'Ye customer'} pehle se hamara customer hai (${value.slice(-10)}) — naya account nahi banega. New account form band kar diya.`,
      ),
      done: false,
      closed: true,
      existing: { phone: value, name: r.name || null },
      form,
    };
  }
  // AN EMAIL ANOTHER PORTAL ACCOUNT HAS (18 Nov): the portal would refuse the account, so another one now.
  if (field === 'email') {
    return {
      reply: t(
        `${value} is already on another account on our portal, so it cannot be used. Please send the customer's own email.`,
        `${value} pehle se portal pe kisi aur account ka email hai, isse account nahi banega. Customer ka apna email bhejiye.`,
      ),
      done: false,
      form,
    };
  }
  return {
    reply: t(
      'That ' + what + ' is already registered with us' + whose + '. Please send a different one.',
      'Ye ' + what + ' pehle se hamare paas registered hai' + whose + '. Koi doosra bhejiye.',
    ),
    done: false,
    form,
  };
}

async function fillFromGst(form, gstin, t) {
  const gst = require('../integrations/gst');
  // A zero typed for an O, a 1 for an I (6 Oct, live): put right when the
  // GSTIN's own check digit confirms it (integrations/gst.repair).
  const fixed = gst.repair(gstin);
  if (fixed) {
    store.log('create', `${form.chatId}: GSTIN ${gstin} read as ${fixed} (look-alike characters; check digit agrees)`);
    gstin = fixed;
  }
  form.answers._lastGst = gstin;

  // ALREADY A CUSTOMER? Asked of the portal BEFORE the GST register, because
  // the portal is free and the register is a paid credit. A GSTIN the portal
  // holds can never become a new account, so looking it up first only paid
  // to learn nothing (06CIYPK2053H1ZZ, twice on 22 Sep). Only a well-shaped
  // GSTIN is asked about: a typo is caught below without either.
  if (gst.looksValid(String(gstin || '').toUpperCase())) {
    const takenFirst = await refuseIfTaken(form, 'gstNo', String(gstin).toUpperCase(), t);
    if (takenFirst) {
      if (!takenFirst.closed) open.set(form.chatId, form);
      return takenFirst;
    }
  }

  const firm = await gst.lookup(gstin);

  // Wrong shape. Caught before the network, so a typo never costs a credit.
  if (firm && firm.error === 'shape') {
    return gstFail(form, 'shape', t(
      // No sample number: 28 Sep, live, a customer sent the sample back as
      // their own GSTIN.
      'That is not a GST number — a GST number has 15 characters (2 digits, 10 letters and digits of the PAN, then 3 more). Please check and send yours again.',
      'Ye GST number nahi lag raha — GST number 15 character ka hota hai (2 digit, phir PAN ke 10 character, phir 3 aur). Check karke apna dobara bhejiye.',
    ), t);
  }

  if (firm && firm.error === 'notfound') {
    return gstFail(form, 'notfound', t(
      'That GSTIN is not on the GST database. Check it and send again.',
      'Ye GSTIN GST database mein nahi mila. Check karke dobara bhejiye.',
    ), t);
  }

  // THE GST SERVICE IS SLOW OR DOWN (asked three times already, integrations/gst): not the number, and not the
  // customer's fault. They are asked to send it again in a few minutes — no try spent, nothing to a person (founder,
  // 19 Nov; live, RUDRANSH AUTOMOTIVE). Down on three of their sends: to a person, as before.
  if (firm && firm.error === 'down') {
    form.gstDown = (form.gstDown || 0) + 1;
    store.log('create', `${form.chatId}: GST service not answering for ${gstin} (${form.gstDown}) — asked to send it again`);
    if (form.gstDown >= 3) return escalate(form, 'unavailable', t);
    delete form.answers.gstNo;
    open.set(form.chatId, form);
    return {
      reply: t(
        'The GST check service is not answering right now — the number is not the problem. Please send the same GST number again in 2-3 minutes.',
        'GST check karne wali service abhi jawab nahi de rahi — number mein koi galti nahi hai. 2-3 minute baad wahi GST number dobara bhej dijiye ji.',
      ),
      done: false,
      form,
    };
  }
  // Not configured: it goes to a person, as before.
  if (!firm) return escalate(form, 'unavailable', t);

  // A cancelled registration must not open an account: the order would be
  // billed against a GSTIN the tax portal has already closed. Not a typo,
  // so there is nothing to try again — straight to a person.
  if (!gst.isLive(form.answers._firm = firm)) {
    store.log('create', `${form.chatId}: GSTIN ${gstin} is ${firm.status}, not Active`);
    form.answers.gstStatus = firm.status;
    return escalate(form, `status:${firm.status}`, t);
  }

  // VERIFIED — but is this firm already a customer? A GSTIN the portal
  // already holds will be refused at the create, so it is asked about
  // here, where the customer can still say "oh, use the other one".
  const taken = await refuseIfTaken(form, 'gstNo', firm.gstin || gstin, t);
  if (taken) {
    if (!taken.closed) open.set(form.chatId, form);
    return taken;
  }

  // Everything the register knows is filled in, and only what it cannot
  // know is still asked.
  const a = form.answers;
  delete a._lastGst;
  delete a._firm;
  a.gstNo = firm.gstin || gstin;
  a.gstVerified = true;
  a.name = firm.name;
  a.legalName = firm.legalName;
  a.address = firm.address;
  a.city = firm.city || undefined;
  a.state = firm.state || undefined;
  a.pin = firm.pin || undefined;
  // THE REGISTER LEFT THE STATE OR CITY OUT (founder, 28 Oct: M/S FIVE STAR
  // ENTERPRISES had neither, and its home branch was then guessed from "RAJ
  // NAGAR" in a Delhi address). The state is the GSTIN's own state code; the
  // rest is read from the whole address — the home branch is set from these.
  if (!a.state) a.state = require('./dataEntryRequests').stateFromGst(a.gstNo) || undefined;
  if (a.address && (!a.city || !a.state || !a.pin)) await addressParts(form, a.address);
  // Characters 3-12 of a GSTIN ARE the PAN. Reading it off a verified
  // GSTIN is not a guess, and it removes a question.
  const pan = a.gstNo.slice(2, 12).toUpperCase();
  if (PAN_RE.test(pan)) a.panNo = pan;
  // The GST register's "constitution" is Proprietorship / Private Limited —
  // a legal form, NOT the retailer/wholesaler/garage/fleet the sales desk
  // means by business type. Kept for the approver to read, never used to
  // answer that question.
  if (firm.businessType) a.constitution = firm.businessType;
  if (firm.taxpayerType) a.taxpayerType = firm.taxpayerType;

  form.fromGst = ['name', 'address', 'city', 'state', 'pin', 'panNo'].filter((k) => a[k]);
  store.log('create', `${form.chatId}: GSTIN ${a.gstNo} verified — filled ${form.fromGst.length} field(s) — ${firm.name}`);

  const step = advance(form, t);
  // Say what was found BEFORE the next question, so a wrong GSTIN is caught
  // by the person who knows, rather than by the approver an hour later.
  const found = t(`Got it — ${gst.describe(firm)}\n\n`, `Mil gaya — ${gst.describe(firm)}\n\n`);
  // AN AGENT CONFIRMS WHAT THE REGISTER GAVE before the next question
  // (founder, 16 Oct: every question asked, nothing taken silently).
  if (form.byName && !step.done) {
    form.gstCheck = { next: step.reply };
    open.set(form.chatId, form);
    const got = [`Firm: ${a.name}`, a.panNo ? `PAN: ${a.panNo}` : null, a.address ? `Address: ${a.address}` : null, [a.city ? `City: ${a.city}` : null, a.state ? `State: ${a.state}` : null, a.pin ? `PIN: ${a.pin}` : null].filter(Boolean).join(' · ')].filter(Boolean).join('\n');
    return { reply: t('Found — the GST register has:\n', 'Mil gaya — GST se ye details aayi hain:\n') + got + '\n\n' + t('Is all of this right? (yes / write what is wrong, correctly)', 'Ye sab sahi hai? (haan / jo galat hai woh sahi likhiye)'), done: false, form };
  }
  return step.done ? step : { ...step, reply: found + step.reply };
}

// What the agent sees before the account goes for approval (founder, 16 Oct).
// ONE LABELLED LINE PER DETAIL (founder, 24 Oct, Dinesh Pal Singh: the
// packed "Bina gst · 918000929772 / GST — · retailer" lines read as a mess,
// and the city was written twice — once in his address, once after it).
function summaryText(form, t) {
  const a = form.answers;
  const money = (v) => 'Rs.' + Number(v || 0).toLocaleString('en-IN');
  const phone = (v) => {
    const d = String(v || '').replace(/\D/g, '').slice(-10);
    return d.length === 10 ? `+91 ${d.slice(0, 5)} ${d.slice(5)}` : String(v || '—');
  };
  const has = (whole, part) => Boolean(part) && String(whole || '').toLowerCase().includes(String(part).toLowerCase());
  const addr = [a.address, has(a.address, a.city) ? null : a.city, has(a.address, a.state) ? null : a.state].filter(Boolean).join(', ') + (a.pin && !has(a.address, a.pin) ? ' ' + a.pin : '');
  const cap = (v) => (v ? String(v).charAt(0).toUpperCase() + String(v).slice(1) : v);
  const bank = a.bankDetails ? (typeof a.bankDetails === 'object' ? [a.bankDetails.account, a.bankDetails.ifsc, a.bankDetails.bank].filter(Boolean).join(' · ') : a.bankDetails) : null;
  const row = (en, hi, v) => (v ? `*${t(en, hi)}:* ${v}` : null);
  const lines = [
    row('Firm', 'Firm', a.name || '—'),
    row('Mobile', 'Mobile', a.phone ? phone(a.phone) + (a.phoneVerified ? ' ✅' : '') : null),
    row('GST', 'GST', a.gstNo || t('none (account without GST)', 'nahi hai (bina GST account)')),
    row('Shop board', 'Shop board', a.shopBoard),
    row('Business type', 'Business type', cap(a.businessType)),
    row('Contact person', 'Contact person', a.contactPerson ? a.contactPerson + (a.contactPhone ? ' · ' + phone(a.contactPhone) : '') : null),
    row('Email', 'Email', a.email),
    row('PAN', 'PAN', a.panNo),
    row('Address', 'Address', addr),
    `*${t('Shop photo', 'Shop photo')}:* ${a.shopPhoto || form._photo ? '✅' : '—'}   *${t('Location', 'Location')}:* ${a.lat !== undefined ? '✅' : '—'}`,
    row('Credit limit', 'Credit limit', a.creditLimit ? money(a.creditLimit) : null),
    row('Collection days', 'Collection days', a.creditLimit && a.collectionDays ? t(`${a.collectionDays} days`, `${a.collectionDays} din`) : null),
    row('Owner DOB', 'Owner DOB', a.dob),
    row('Bank', 'Bank', bank),
    row('Remarks', 'Remarks', a.remarks && String(a.remarks).trim().toLowerCase() !== 'skip' ? a.remarks : null),
  ].filter(Boolean);
  return t('📋 *New customer — all the details*\n\n', '📋 *Naye customer ki details*\n\n') + lines.join('\n') + '\n\n' + t('Send it for approval? (yes / no)', 'Approval ke liye bhej dun? (haan / nahi)');
}

// Which detail the agent wants to change at the summary, as the form names it.
const FIELD_WORDS = {
  gstNo: 'GST number', name: 'firm / shop name', businessType: 'business type', contactPerson: 'contact person name', contactPhone: 'contact phone', panNo: 'PAN',
  email: 'email', address: 'address', city: 'city', state: 'state', pin: 'PIN code', shopPhoto: 'shop photo', location: 'location',
  creditLimit: 'credit limit', collectionDays: 'collection / bill days', dob: 'date of birth', bankDetails: 'bank details', remarks: 'remarks',
};

// The details after the GSTIN, re-asked one by one when the agent says the
// register got something wrong — each showing what the register said.
const GST_KEYS = ['name', 'address', 'city', 'state', 'pin', 'panNo'];

// The agent's reply to "Ye sab sahi hai?" and to the summary. -> a reply, or null.
async function answerCheck(form, m, said, t) {
  const reader = require('./replyReader');
  const phone = store.normPhone((m && m.from) || form.phone);
  const flow = `opening a new customer account, filled in by sales agent ${form.byName}`;
  if (form.gstCheck) {
    const q = t('Is all of this right? (yes / write what is wrong, correctly)', 'Ye sab sahi hai? (haan / jo galat hai woh sahi likhiye)');
    const read = await reader.readFormReply({ flow, step: 'Whether the firm details just read from the GST register (name, address, city, state, PIN, PAN) are right. value: "yes" if they are right; otherwise "no" (something is wrong). Necessary.', question: q, reply: said, phone });
    if (read && read.intent === 'new') return null;
    if (read && read.intent === 'help') return { reply: (read.say ? read.say + '\n\n' : '') + q, done: false, form };
    if (read && read.intent === 'unclear') return { reply: read.say || q, done: false, form };
    const yes = read ? read.intent === 'answer' && /^(yes|haan|ha|sahi)/i.test(String(read.value)) : /^(haan|ha|han|yes|sahi|ok|theek)/i.test(said);
    const next = form.gstCheck.next;
    delete form.gstCheck;
    if (yes) {
      open.set(form.chatId, form);
      return { reply: next, done: false, form };
    }
    // Something is wrong: each detail the register gave, asked one by one.
    form.gstFound = {};
    for (const k of GST_KEYS) {
      if (form.answers[k] !== undefined) form.gstFound[k] = form.answers[k];
      delete form.answers[k];
    }
    form.fromGst = [];
    form.idx = FIELDS.findIndex((f) => f.key === 'gstNo');
    store.log('create', `${form.chatId}: agent says the GST details are not right — asking them one by one`);
    const step = advance(form, t);
    return { ...step, reply: t('OK — let us go through them one by one.\n\n', 'Theek hai — ek ek karke dekh lete hain.\n\n') + step.reply };
  }
  if (form.summaryAsk) {
    const q = summaryText(form, t);
    // "skip" is the form's own word ("skip" chalega): never a no here, whatever the model reads (live: it read a no).
    if (/^skip$/i.test(said.trim())) return sendSummary(form, t);
    // "SKIP" / "KUCH NAHI" HERE MEANS NOTHING TO CHANGE — SEND IT (founder, 9 Dec; live, Anil, Kamla motors: "Skip" at
    // the summary was read as no, and at "kaunsi detail badalni hai?" there was no way out but naming a detail).
    const read = await reader.readFormReply({
      flow,
      step: 'Whether to send this new account for approval now. value: "yes" or "no". "yes" also when they say there is nothing to change or add — "skip", "kuch nahi", "kuch nahi badalna", "sab sahi hai", "bhej do", "theek hai". "no" ONLY when they want to change a detail. Necessary.',
      question: q,
      reply: said,
      phone,
    });
    if (read && read.intent === 'new') return null;
    if (read && read.intent === 'help') return { reply: (read.say ? read.say + '\n\n' : '') + q, done: false, form };
    if (read && read.intent === 'quit') return null;
    const v = read && read.intent === 'skip' ? 'yes' : read && read.intent === 'answer' ? String(read.value).toLowerCase() : /^(haan|ha|han|yes|ok|bhej|sahi|skip)/i.test(said) ? 'yes' : /^(nahi|nhi|no|na)/i.test(said) ? 'no' : '';
    if (v.startsWith('yes')) return sendSummary(form, t);
    if (!v.startsWith('no')) return { reply: (read && read.say) || q, done: false, form };
    delete form.summaryAsk;
    form.summaryEdit = true;
    open.set(form.chatId, form);
    return { reply: t('OK — which detail should change? (e.g. email, city, credit limit)', 'Theek hai — kaunsi detail badalni hai? (jaise: email, city, credit limit)'), done: false, form };
  }
  if (form.summaryEdit) {
    const q = t('Which detail should change? (e.g. email, city, credit limit)', 'Kaunsi detail badalni hai? (jaise: email, city, credit limit)');
    if (/^skip$/i.test(said.trim())) return (delete form.summaryEdit, sendSummary(form, t));
    const read = await reader.readFormReply({
      flow,
      step: `Which one detail of the account form they want to change. value: exactly one of these keys: ${Object.entries(FIELD_WORDS).map(([k, w]) => `${k} (${w})`).join(', ')}. Or value NONE when they say nothing needs changing — "skip", "kuch nahi", "sab sahi hai", "bhej do", "theek hai, bhej do".`,
      question: q,
      reply: said,
      phone,
    });
    if (read && read.intent === 'help') return { reply: (read.say ? read.say + '\n\n' : '') + q, done: false, form };
    // NOTHING TO CHANGE ("skip", "kuch nahi" — founder, 9 Dec): the summary as it stands goes for approval.
    if ((read && (read.intent === 'skip' || (read.intent === 'answer' && /^none$/i.test(String(read.value).trim())))) || (!read && /^skip$/i.test(said.trim()))) {
      delete form.summaryEdit;
      store.log('create', `${form.chatId}: nothing to change at the summary — sent as it is`);
      return sendSummary(form, t);
    }
    let key = read && read.intent === 'answer' ? String(read.value).trim() : null;
    if (!FIELD_WORDS[key]) key = Object.keys(FIELD_WORDS).find((k) => said.toLowerCase().includes(FIELD_WORDS[k].split(' ')[0].toLowerCase())) || null;
    if (!key) return { reply: (read && read.say) || q, done: false, form };
    delete form.summaryEdit;
    if (key === 'gstNo') for (const k of GST_KEYS) delete form.answers[k];
    if (key === 'location' || key === 'shopPhoto') {
      delete form.answers.lat;
      delete form.answers.lng;
      delete form.answers.location;
    }
    if (key === 'shopPhoto') delete form._photo;
    delete form.answers[key];
    form.idx = FIELDS.findIndex((f) => f.key === key);
    open.set(form.chatId, form);
    store.log('create', `${form.chatId}: agent changes ${key} at the summary`);
    return { reply: askOf(FIELDS[form.idx], form), done: false, form };
  }
  return null;
}

// The agent's yes at the summary (or "nothing to change"): sent for approval.
async function sendSummary(form, t) {
  // THE EMAIL NOT CHECKED WHEN IT WAS GIVEN (the portal slow, a restart — 19 Nov, WA-MWNI9YCK): asked again now,
  // before it goes for approval; another account's -> the email question once more.
  if (form.answers.email && (form.notChecked || []).includes('email')) {
    form.notChecked = form.notChecked.filter((k) => k !== 'email');
    const taken = await refuseIfTaken(form, 'email', form.answers.email, t);
    if (taken) {
      delete form.summaryAsk;
      form.idx = FIELDS.findIndex((f) => f.key === 'email');
      open.set(form.chatId, form);
      return taken;
    }
  }
  delete form.summaryAsk;
  delete form.summaryEdit;
  form.summaryOk = true;
  return advance(form, t);
}

// A GPS stamp read off the photo goes on the form, once.
function takeStampedGps(form, look) {
  const g = look && look.gps;
  if (!g || form.answers.lat !== undefined) return null;
  form.answers.lat = g.lat;
  form.answers.lng = g.lng;
  form.answers.locationFrom = 'stamp';
  if (g.address) form.answers.stampAddress = g.address;
  store.log('create', `${form.chatId}: location read off the photo's GPS stamp (${g.lat}, ${g.lng})`);
  return g;
}

// The code to the customer's number (core/phoneOtp): on unless PHONE_OTP=off.
function otpOn() {
  return (process.env.PHONE_OTP || 'on').trim().toLowerCase() !== 'off';
}

// What the agent is told when the code could not go.
function codeTrouble(r, phone) {
  const otp = require('./phoneOtp');
  if (r.wrong) return otp.wrongNumber(phone);
  if (r.tooMany) return `Is number pe ${otp.MAX_SENDS} code ja chuke hain. Customer ka sahi WhatsApp number bhejiye (10 digit).`;
  if (r.wait) return `Code abhi bheja hai — ${r.wait} second ruk kar "dobara bhejo" likhiye.`;
  return 'Abhi customer ko code nahi ja paaya — thodi der mein customer ka number dobara bhejiye.';
}

// The code step. undefined: not handled here (falls through to the usual reading).
async function answerCode(form, m, said, t) {
  const otp = require('./phoneOtp');
  const re = (lead) => ({ reply: (lead ? lead + '\n\n' : '') + otp.ask(form), done: false, form });
  if (!said || (m && (m.mediaBase64 || m.location))) return re();
  if (QUIT.test(said) || (said.length <= 90 && QUIT_IN.test(said))) return undefined;
  const backTo = () => {
    delete form.answers.phone;
    // form.otp stays: the same number typed again keeps its code (phoneOtp.send counts sends per number).
    form.idx = FIELDS.findIndex((f) => f.key === 'phoneFor');
    open.set(form.chatId, form);
  };
  // A NEW NUMBER at the code step: the agent is correcting it — sent like the first one.
  const num = said.replace(/[\s-]/g, '').match(/(?<!\d)(?:\+?91)?([6-9]\d{9})(?!\d)/);
  // A code next to a number ("4821, number 98765 00001") is the code; the same number again is "send it again".
  const codeToo = otp.codeIn(said.replace(/\+?\d[\d\s-]{8,}\d/g, ' '));
  const again = num && form.otp && '91' + num[1] === form.otp.to;
  if (num && !codeToo && !again) {
    backTo();
    return answer(form.chatId, m, num[1], t);
  }
  if (!form.otp) {
    const r = await otp.send(form, form.answers.phone);
    if (!r.sent) {
      if (r.wrong || r.tooMany) backTo();
      return { reply: codeTrouble(r, form.answers.phone), done: false, form };
    }
    return re();
  }
  const c = codeToo ? otp.check(form, codeToo[1]) : null;
  if (c && c.ok) {
    const next = advance(form, t);
    if (next.reply) next.reply = '✅ Customer ka number verify ho gaya.\n\n' + next.reply;
    return next;
  }
  if (c && c.wrong) return { reply: `Ye code galat hai — ${c.left} try baaki. Customer se code dobara poochkar likhiye.`, done: false, form };
  if ((c && (c.expired || c.locked)) || again || otp.RESEND.test(said)) {
    const r = await otp.send(form, form.otp.to);
    if (r.sent) return re(c && c.locked ? 'Code 3 baar galat — naya code bheja hai.' : c && c.expired ? 'Code ka time nikal gaya — naya code bheja hai.' : 'Naya code bheja hai.');
    const to = form.otp.to;
    if (r.wrong || r.tooMany) backTo();
    return { reply: codeTrouble(r, to), done: false, form };
  }
  return re();
}

// A field's question — with what the GST register said, when the agent is
// going through those details again ("same" keeps it).
// The question as this form asks it: a sales agent's shop photo question (askAgent), or, after the approver's OK to a
// shop with no board, the photo without it (askBoardOk).
function askOf(field, form, i = 1) {
  if (field.key === 'phoneOtp') return require('./phoneOtp').ask(form);
  const byAgent = form && form.answers && form.answers.createdByPhone;
  const own = field.askBoardOk && form && form.boardOk ? field.askBoardOk : field.askAgent && byAgent ? field.askAgent : field.ask;
  return own[i];
}
// An agent's form: the shop board is required until an approver says OK to a shop without one.
const boardRequired = (form) => Boolean(form && form.answers && form.answers.createdByPhone && !form.boardOk);
function askFor(field, form) {
  const was = form && form.gstFound && form.gstFound[field.key];
  return askOf(field, form) + (was !== undefined ? `\n(GST pe: ${was} — sahi hai to "same" likhiye)` : '');
}

function advance(form, t) {
  form.idx += 1;
  // Skip anything the GSTIN already answered. Asking a customer to type a
  // city we just read off the GST register is how a form gets abandoned.
  while (
    fieldAt(form.idx) &&
    ((form.answers[fieldAt(form.idx).key] !== undefined && fieldAt(form.idx).key !== 'remarks') ||
      (fieldAt(form.idx).when && !fieldAt(form.idx).when(form)))
  ) {
    form.idx += 1;
  }
  const next = fieldAt(form.idx);
  if (next) {
    open.set(form.chatId, form);
    return { reply: askFor(next, form), done: false, form };
  }
  // AN AGENT SEES EVERYTHING ONCE MORE and says to send it (founder, 16 Oct).
  if (form.byName && !form.summaryOk) {
    form.summaryAsk = true;
    open.set(form.chatId, form);
    return { reply: summaryText(form, t), done: false, form };
  }
  // Every field is in. The commercial terms join it here, from config.
  Object.assign(form.answers, commercialDefaults(form), { kind: 'customer' });
  form.answers.requestId = 'WA-' + Date.now().toString(36).toUpperCase();
  // The shop photo, kept for good under the request's id (core/shopPhotos).
  if (form._photo) require('./shopPhotos').save(form.answers.requestId, form._photo, form.answers.shopPhoto && form.answers.shopPhoto.mime);
  open.set(form.chatId, form);
  store.log('create', `${form.chatId}: form complete — ${form.answers.name} (${form.answers.requestId})`);
  return { reply: null, done: true, form };
}

// A GST that would not verify. The approver gets the little that is known
// and the numbers that were tried, and decides whether a person opens this
// account by hand. Nothing has been created.
function reviewSummary(form, t) {
  const a = form.answers;
  const why = {
    shape: 'the number was never a valid GSTIN',
    notfound: 'not on the GST database',
    'no-gst': 'the customer says they have no GST number',
    unavailable: 'the GST service could not be reached',
  }[a.gstProblem] || `registration is ${String(a.gstProblem || '').replace(/^status:/, '')}, not Active`;
  const agentNo = a.createdByPhone ? ' (+' + a.createdByPhone + ')' : '';
  return [
    a.gstProblem === 'no-gst' ? `*No GST — OK chahiye* — ${a.requestId}` : `*GST not verified* — ${a.requestId}`,
    '',
    a.name ? `Firm: ${a.name}` : null,
    a.address ? `Address: ${a.address}` : null,
    a.phone ? `Customer number: +${a.phone}${a.phoneVerified ? ' ✅ (code se verify)' : ''}` : null,
    form.byName ? `Agent: ${form.byName}${agentNo}` : form.forSomeoneElse ? `Bheja: +${form.phone} (kisi aur ke liye)` : 'Bheja: customer khud',
    '',
    `Problem: ${why}`,
    a.gstTried && a.gstTried.length ? `Tried: ${a.gstTried.join(', ')}` : null,
    '',
    t(
      `Swipe this message and reply *OK* to let them fill the form without GST, or *NO* and we will call them instead. (Or type *OK ${a.requestId}* / *NO ${a.requestId}*.)`,
      `Is message pe swipe karke *OK* likhiye to bina GST ke form bhar lenge, ya *NO* — phir hum call kar lenge. (Ya *OK ${a.requestId}* / *NO ${a.requestId}* likhiye.)`,
    ),
  ]
    .filter((l) => l !== null)
    .join('\n');
}

// An approver said yes to a firm whose GST would not verify. The form
// reopens in the CUSTOMER's chat at the question after the GSTIN, and the
// account carries gstVerified: false so nobody downstream assumes it was.
function resumeWithoutGst(req, t) {
  const form = {
    at: Date.now(),
    chatId: req.chatId,
    phone: req.answers.phone,
    byName: req.byName || null,
    idx: 0,
    gstWaived: true,
    forSomeoneElse: req.forSomeoneElse || undefined,
    answers: {
      phone: req.answers.phone,
      gstVerified: false,
      gstWaiver: req.answers.requestId,
      // WHO OPENED IT goes on with the form (6 Oct, live: every account Ronak
      // opened without GST — Dev Auto, Pintu, Allahabad, Asif, Shiv Motors —
      // reached the portal with no sales representative, so the portal shows
      // it unmapped, while his GST accounts carry "Ronak").
      ...(req.answers.createdByName ? { createdByName: req.answers.createdByName, createdByPhone: req.answers.createdByPhone } : {}),
      ...(req.answers.openedFor ? { openedFor: req.answers.openedFor } : {}),
      // THE BASICS GIVEN BEFORE THE OK are not asked again.
      ...(req.answers.name ? { name: req.answers.name } : {}),
      ...(req.answers.address ? { address: req.answers.address } : {}),
    },
  };
  form.idx = FIELDS.findIndex((f) => (!f.when || f.when(form)) && form.answers[f.key] === undefined);
  open.set(req.chatId, form);
  store.log('create', req.chatId + ': GST waived on ' + req.answers.requestId + ' — form reopened');
  return t(askOf(FIELDS[form.idx], form), askOf(FIELDS[form.idx], form));
}

// What the approver reads. Every field, in the order of the paper form, so
// it can be checked against one.
function summary(form, t) {
  const a = form.answers;
  if (a.kind === 'gst-review') return reviewSummary(form, t);
  if (a.kind === 'board-review') return boardSummary(form, t);
  const line = (label, v) => (v === undefined || v === null || v === '' ? null : `${label}: ${v}`);
  // NO GST, SAID FIRST (founder, 8 Oct): the approver sees before anything else
  // that this firm has no (verified) GST and wants an account without it.
  const noGst = a.gstVerified === false && !a.gstNo;
  const whyNoGst = { 'no-gst': 'the customer has no GST number', shape: 'the GST number given was not a valid GSTIN', notfound: 'the GST number given is not on the GST register', unavailable: 'the GST service could not be reached' }[a.gstProblem] || (a.gstProblem ? 'GST registration is ' + String(a.gstProblem).replace(/^status:/, '') : 'no GST number');
  return [
    noGst ? `*⚠️ NO GST — ${a.name || 'this firm'} wants to become a customer WITHOUT GST* — ${a.requestId}` : `*New customer* — ${a.requestId}`,
    noGst ? `Why: ${whyNoGst}${a.gstTried && a.gstTried.length ? ' (tried: ' + a.gstTried.join(', ') + ')' : ''}. OK opens the account without GST.` : null,
    // NO SHOP BOARD, SAID FIRST too (founder, 8 Dec): the approver's OK opens it without a board.
    a.shopBoard === 'Without Shop Board' ? '*⚠️ WITHOUT SHOP BOARD — the shop has no board.* OK opens the account without it.' : null,
    form.byName ? `Bheja: ${form.byName}` : form.forSomeoneElse ? `Bheja: ${form.phone} (kisi aur ke liye)` : `Bheja: customer khud (${a.phone})`,
    '',
    line('Firm', a.name),
    line('Business type', a.businessType),
    line('Contact', a.contactPerson),
    line('Mobile', a.phone ? a.phone + (a.phoneVerified ? ' ✅ (code se verify)' : '') : null),
    a.contactPhone && a.contactPhone !== a.phone ? 'Contact phone: ' + a.contactPhone : null,
    line('GSTIN', a.gstNo ? `${a.gstNo}${a.gstVerified ? ' (verified)' : ''}` : null),
    a.gstVerified === false ? (a.gstWaiver ? `GSTIN: NOT VERIFIED — waived on ${a.gstWaiver}` : 'GSTIN: NONE — account without GST') : null,
    line('Constitution', a.constitution),
    line('PAN', a.panNo),
    line('Email', a.email),
    line('Owner DOB', a.dob),
    line('Bank', a.bankDetails),
    '',
    line('Address', a.address),
    line('City', a.city),
    line('State', a.state),
    line('PIN', a.pin),
    // HOME BRANCH, from the location (founder, 25 Sep): Rajasthan -> Mansarovar,
    // anywhere else -> Bijwasan. The account is opened with it (dataEntryRequests.branchFor).
    (() => {
      const de = require('./dataEntryRequests');
      return 'Home branch: ' + de.branchName(de.branchFor(a)) + ' (from location)';
    })(),
    a.lat ? `Location: ${a.lat}, ${a.lng} — https://maps.google.com/?q=${a.lat},${a.lng}` : a.locationNote ? 'Location: ' + a.locationNote : null,
    '',
    a.shopBoard ? 'Shop board: ' + a.shopBoard : null,
    a.bannerText ? 'Board reads: ' + a.bannerText : null,
    a.photoNote ? 'Photo: ' + a.photoNote : null,
    a.locationFrom === 'photo' ? 'Location: read from the photo EXIF' : null,
    a.locationFrom === 'stamp' ? 'Location: printed on the photo (GPS stamp)' + (a.stampAddress ? ' — ' + a.stampAddress : '') : null,
    form.notChecked && form.notChecked.length
      ? 'NOT checked against the portal: ' + form.notChecked.join(', ')
      : null,
    a.createdByName ? 'Opened by: ' + a.createdByName + (a.openedFor ? ' (for ' + a.openedFor + ')' : '') : null,
    '',
    line('Credit limit', a.creditLimit != null ? 'Rs ' + Number(a.creditLimit).toLocaleString('en-IN') : null),
    // Collection days only (founder, 30 Sep): the credit days line ("Credit
    // billing: 1 invoice at a time") is the same on every account.
    line('Collection days', a.collectionDays),
    line('Remarks', a.remarks),
    '',
    t(
      `Reply *OK ${a.requestId}* to create, or *NO ${a.requestId}* to reject.`,
      `*OK ${a.requestId}* bhejiye banane ke liye, ya *NO ${a.requestId}* reject karne ke liye.`,
    ),
    t(
      'Already has an account? Swipe-reply to this message with "already hai".',
      'Account pehle se hai? Is message pe swipe karke "already hai" likh dijiye.',
    ),
    editedText(form),
  ]
    .filter((l) => l !== null)
    .join('\n');
}

// "OK WA-ABC123" / "NO WA-ABC123" from an approver.
function readDecision(text) {
  // Stripped of WhatsApp markup FIRST — the bot asks for the format in bold,
  // and copying bold text brings the asterisks back with it. See core/waText.
  // A REASON MAY FOLLOW (7 Oct, QA: "NO WA-QA985 GST galat hai" was taken as
  // a note, not a rejection, and the approver was asked to decide again).
  const m = require('./waText')
    .unformat(String(text || '').trim())
    // An advance order's own approval is "ORD-1733-ADV", not ORD-1733 (founder, 10 Nov; live, Prateek Sir's
    // "OK ORD-1733-ADV" was read as ORD-1733, already placed, and the loss request never went).
    .match(/^(ok+|okay|yes|haan|approve|approved|no|nahi|nhi|reject|rejected)\s*[,:-]?\s*((?:WA|DSC|DSB|ORD|CLD|BLK)-[A-Z0-9]+(?:-ADV)?)(?![A-Z0-9-])[\s,.:;-]*([\s\S]*)$/i);
  if (!m) return null;
  const why = String(m[3] || '').trim();
  return { yes: /^(ok+|okay|yes|haan|approve|approved)$/i.test(m[1]), requestId: m[2].toUpperCase(), ...(why ? { why: why.slice(0, 200) } : {}) };
}

// "ok", "ok'", "haan", "approved", "no" - a decision with no request id. The
// caller decides whether it can only mean one request (26 Sep, live: Shad's
// "ok'" on DSC-OCDJ was answered "koi order pending nahi hai").
function readBareDecision(text) {
  const s = require('./waText').unformat(String(text || '')).trim().replace(/[\s.!'"`’‘👍✅🙏]+$/u, '');
  if (/^(ok+|okk+|okay|ok ji|ok sir|yes|y|haan+|han|ha|ji|ji haan|approve|approved|done|theek hai|thik hai|sahi hai|kar do|kardo)$/i.test(s)) return { yes: true };
  if (/^(no|n|nahi+|nhi|na|reject|rejected|mat karo)$/i.test(s)) return { yes: false };
  return null;
}

// A customer approver is an approver too: their "OK WA-…" is read as one.
function isApprover(phone) {
  const p = store.normPhone(phone);
  return Boolean(config.creation.approvers[p] || accountApprovers().includes(p) || agentApproverNumbers().includes(p));
}
// WHO APPROVES A NEW CUSTOMER (founder, 5 Oct): one an AGENT opened (the form
// carries his name, byName) -> ACCOUNT_APPROVER_NUMBERS, Arun Sir; one the
// customer opened THEMSELVES -> SELF_ACCOUNT_APPROVER_NUMBERS, Prateek Sir.
// Each list empty falls back as before (the other, then the Sales Heads).
// Without a form or request: everyone who approves either kind.
// The approvers set for this agent (config.creation.approversForAgent — Himanshu's go to Prateek Sir), or null.
// `who` is the agent's number or chat id.
function approversForAgent(who) {
  const map = config.creation.approversForAgent || {};
  const d = String(who || '').split('@')[0].replace(/\D/g, '');
  if (!d) return null;
  // The agent's old and new numbers too, so a portal number sync keeps his approvers (17 Nov).
  let tens = [d.slice(-10)];
  try { tens = require('./salesAgents').numbersOf(d); } catch (_) {}
  let hit = map[store.normPhone(d)] || map[d];
  for (const t of tens) {
    if (hit || t.length !== 10) break;
    hit = Object.entries(map).find(([k]) => k.slice(-10) === t)?.[1];
  }
  return hit && Object.keys(hit).length ? Object.keys(hit).map((p) => store.normPhone(p)) : null;
}
// Every number in approversForAgent, for "is this an approver at all" — and every agent sub-category's approvers on
// the dashboard (customer creation and discount).
function agentApproverNumbers() {
  const routes = require('./approvalRoutes');
  const fromRoutes = ['customer_creation', 'discount'].flatMap((c) => Object.values((routes.all()[c] || {}).subs || {}).filter((s) => (s.agents || []).length).flatMap((s) => Object.keys(s.approvers || {})));
  return [...new Set([...Object.values(config.creation.approversForAgent || {}).flatMap((o) => Object.keys(o || {})), ...fromRoutes].map((p) => store.normPhone(p)))];
}
// A name for an approver, from any approver list.
function anyApproverName(p) {
  for (const o of Object.values(config.creation.approversForAgent || {})) if (o && o[p]) return o[p];
  return null;
}

// Set on the dashboard (core/approvalRoutes, "Customer creation": by agent / by customer, and an agent's own
// sub-category); until then the .env lists as before.
function accountApprovers(form) {
  const routes = require('./approvalRoutes');
  const keys = (o) => Object.keys(o || {}).map((p) => store.normPhone(p));
  if (form === undefined || form === null) return [...new Set(keys(routes.approversOf('customer_creation')))];
  return keys(accountRoute(form).approvers);
}
// The route of one account request: who approves it and who is told of the decision.
function accountRoute(form) {
  const f = form || {};
  return require('./approvalRoutes').route('customer_creation', f.byName ? { sub: 'agent', agent: f.phone || f.chatId } : { sub: 'customer' });
}
function isAccountApprover(phone, form) {
  return accountApprovers(form).includes(store.normPhone(phone));
}
function approverName(phone) {
  const p = store.normPhone(phone);
  return config.creation.approvers[p] || require('./approvalRoutes').nameOf(p) || (config.creation.accountApprovers || {})[p] || (config.creation.selfAccountApprovers || {})[p] || anyApproverName(p) || p;
}

// Forms waiting on a yes, by request id. Kept out of the per-chat slot
// because the approver answers from THEIR chat, not the customer's.
//
// A YEAR, not the one-day default (1 Oct, live: GUPTA MOTOR PARTS). The
// customer filled the whole form, WA-MUPHU0RV went in at 12:11, nobody
// answered it, and the janitor dropped it 24 hours later. After that Arun Sir
// replying "OK WA-MUPHU0RV" was told "nahi mila - shayad pehle hi ho chuka
// hai": not found, probably already done. It had never been done, and there
// was no longer anything to approve. A request waits until a person DECIDES
// it, however long that takes - it is a customer wanting to buy from us, and
// the dashboard goes on showing it as waiting the whole time.
const awaiting = chatState.slot('customerCreate.awaiting', { maxAgeMs: 365 * 24 * 60 * 60 * 1000 });

function park(form) {
  awaiting.set(form.answers.requestId, { at: Date.now(), chatId: form.chatId, phone: form.phone, answers: form.answers, byName: form.byName, ...(form.snap ? { snap: form.snap } : {}) });
  open.delete(form.chatId);
}
// WHAT AN APPROVAL HAS DONE SO FAR, kept on the waiting request (founder, 18 Nov: a restart at 15:15 cut Prateek Sir's
// OK on WA-MWLXOI6J after the account was made and the customer told — the agent, two Tez people and the dashboard
// never heard, and the request was gone). The request stays until the approval is finished; an OK again carries on
// from here: { customerTold, tezTold: [], agentTold }.
function markDone(requestId, patch) {
  const id = String(requestId || '').toUpperCase();
  const req = awaiting.get(id);
  if (!req) return null;
  Object.assign(req, patch || {});
  awaiting.set(id, req);
  return req;
}
// A request already taken off the list put back, from the approval log's facts, to finish its approval:
// { requestId, username (the account made), customerTold, tezTold }. -> the request | null
function restoreFromLog(requestId, { username, customerTold = false, tezTold = [] } = {}) {
  const id = String(requestId || '').toUpperCase();
  if (awaiting.get(id)) return awaiting.get(id);
  const log = require('./approvalLog');
  const ev = log.forId ? log.forId(id) : [];
  const rq = (ev || []).find((e) => e.kind === 'account' && e.event === 'requested');
  if (!rq || !username) return null;
  const agent = rq.agentPhone ? store.normPhone(rq.agentPhone) : null;
  const answers = {
    requestId: id,
    name: rq.customer,
    phone: rq.phone,
    gstNo: rq.gst || null,
    businessType: rq.businessType || null,
    contactPerson: rq.contactPerson || null,
    contactPhone: rq.contactPhone || null,
    email: rq.email || null,
    address: rq.address || null,
    createdByName: rq.openedBy || rq.by || null,
    createdByPhone: agent,
    openedFor: rq.openedFor || null,
    collectionDays: rq.collectionDays,
    creditLimit: rq.creditLimit,
  };
  if (rq.location && /,/.test(rq.location)) {
    const [lat, lng] = rq.location.split(',').map((x) => Number(x.trim()));
    if (Number.isFinite(lat) && Number.isFinite(lng)) Object.assign(answers, { lat, lng });
  }
  const req = { at: Date.now(), chatId: agent ? agent + '@cloud' : store.normPhone(rq.phone) + '@cloud', phone: agent || rq.phone, answers, byName: rq.openedBy || null, createTried: [username], customerTold: customerTold ? Date.now() : null, tezTold: tezTold.map((p) => store.normPhone(p)), restored: true };
  awaiting.set(id, req);
  store.log('create', `${id}: put back from the approval log to finish its approval (account ${username})`);
  return req;
}
// A field of a waiting request corrected by hand (15 Oct: WA-MV8D51SN's
// "Jammu & Kashmir" refused by the portal) — saved, then created as usual.
function amend(requestId, patch) {
  const id = String(requestId || '').toUpperCase();
  const req = awaiting.get(id);
  if (!req) return null;
  req.answers = { ...req.answers, ...(patch || {}) };
  awaiting.set(id, req);
  return req;
}

// A REQUEST'S DETAILS CHANGED BY THE SUPER ADMIN, before it is approved
// (founder, 30 Oct: "before customer creation approval get approved I can edit
// the customer information and then it resends the approval msg ... it shows
// the edited info, not in bold, at the end"). Identity fields — the mobile,
// GSTIN and PAN — are not here: they were checked, and a change is a new request.
const EDITABLE = {
  name: 'Firm',
  businessType: 'Business type',
  contactPerson: 'Contact',
  contactPhone: 'Contact phone',
  email: 'Email',
  address: 'Address',
  city: 'City',
  state: 'State',
  pin: 'PIN',
  creditLimit: 'Credit limit',
  collectionDays: 'Collection days',
  bannerText: 'Board reads',
  remarks: 'Remarks',
};
// -> { fields: [{ key, label, value }], edits: [...] } | null when it is not waiting.
function editableOf(requestId) {
  const form = parked(requestId);
  if (!form || !form.answers || form.answers.kind === 'gst-review' || form.answers.kind === 'board-review') return null;
  return {
    id: String(requestId).toUpperCase(),
    fields: Object.entries(EDITABLE).map(([key, label]) => ({ key, label, value: form.answers[key] == null ? '' : String(form.answers[key]) })),
    edits: Object.values(form.edits || {}),
  };
}
// changes: { key: newValue }. Each value is checked as the form checks it.
// -> { ok: true, changed: [{ key, label, from, to }] } | { ok: false, error }.
function editFields(requestId, changes, by) {
  const id = String(requestId || '').toUpperCase();
  const form = parked(id);
  if (!form || !form.answers) return { ok: false, error: `${id} is not waiting for approval` };
  const next = {};
  for (const [key, raw] of Object.entries(changes || {})) {
    if (!EDITABLE[key]) return { ok: false, error: `${key} cannot be edited here` };
    let v = String(raw == null ? '' : raw).trim();
    if (v === String(form.answers[key] == null ? '' : form.answers[key])) continue;
    const field = FIELDS.find((f) => f.key === key);
    if (v === '') {
      if (field && field.req) return { ok: false, error: `${EDITABLE[key]} cannot be empty` };
      next[key] = undefined;
      continue;
    }
    if (key === 'pin' && !/^\d{6}$/.test(v)) return { ok: false, error: 'PIN must be 6 digits' };
    if (key === 'contactPhone') {
      const d = v.replace(/\D/g, '').slice(-10);
      if (!/^[6-9]\d{9}$/.test(d)) return { ok: false, error: 'Contact phone must be a 10-digit mobile number' };
      v = '91' + d;
    }
    if (key === 'creditLimit' || key === 'collectionDays') {
      const n = Number(v.replace(/[, ]/g, ''));
      if (!Number.isFinite(n) || n < 0) return { ok: false, error: `${EDITABLE[key]} must be a number` };
      next[key] = n;
      continue;
    }
    if (field && field.check) {
      const problem = field.check(v);
      if (problem) return { ok: false, error: `${EDITABLE[key]}: ${problem}` };
    }
    next[key] = field && field.clean ? field.clean(v) : v;
  }
  const changed = [];
  form.edits = form.edits || {};
  for (const [key, to] of Object.entries(next)) {
    const from = form.answers[key];
    const first = form.edits[key] ? form.edits[key].from : from;
    changed.push({ key, label: EDITABLE[key], from: from == null ? '' : String(from), to: to == null ? '' : String(to) });
    if (String(first == null ? '' : first) === String(to == null ? '' : to)) delete form.edits[key];
    else form.edits[key] = { key, label: EDITABLE[key], from: first == null ? '' : String(first), to: to == null ? '' : String(to), at: new Date().toISOString(), by: by || null };
    if (to === undefined) delete form.answers[key];
    else form.answers[key] = to;
  }
  if (!changed.length) return { ok: false, error: 'nothing changed' };
  awaiting.set(id, form);
  store.log('create', `${id}: edited by ${by || 'the super admin'} — ${changed.map((c) => `${c.label}: "${c.from}" -> "${c.to}"`).join('; ').slice(0, 300)}`);
  return { ok: true, changed };
}
// What was edited, for the end of the approver's message — plain text, not bold.
function editedText(form) {
  const e = Object.values((form && form.edits) || {});
  if (!e.length) return null;
  const at = new Date(Math.max(...e.map((x) => Date.parse(x.at) || 0))).toLocaleString('en-IN', { timeZone: config.tz || 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
  return ['', `✏️ Edited info (changed on the dashboard, ${at}):`, ...e.map((x) => `${x.label}: ${x.from || '—'} → ${x.to || '—'}`)].join('\n');
}

function parked(requestId) {
  return awaiting.get(String(requestId || '').toUpperCase()) || null;
}
// HOW MANY TIMES THIS REQUEST HAS BEEN NUDGED.
//
// Counted here rather than mutated by the caller, because the parked request
// lives in chatState and a bare mutation is only in memory until something
// writes it — a restart would reset the count and the approver would be sent
// the same bolded message a third time.
//
// Per REQUEST, not per person: two firms waiting on the same approver do not
// share a grudge.
function noteNudge(requestId) {
  const id = String(requestId || '').toUpperCase();
  const req = awaiting.get(id);
  if (!req) return 0;
  req.nudges = (req.nudges || 0) + 1;
  awaiting.set(id, req); // write it through, so a restart does not forget
  return req.nudges;
}

// WHEN IT WAS LAST PUT IN FRONT OF THE APPROVER AGAIN (16 Oct: the undelivered
// check measured from the first send only, so each resend was marked
// undelivered again — WA-MUWBCUGE went to Arun Sir ~20 times on 15 Oct).
function noteResent(requestId) {
  const id = String(requestId || '').toUpperCase();
  const req = awaiting.get(id);
  if (!req) return;
  req.resentAt = Date.now();
  awaiting.set(id, req);
}

// Every account request still waiting on a Sales Head.
function parkedIds() {
  return [...awaiting.keys()];
}
function unpark(requestId) {
  awaiting.delete(String(requestId || '').toUpperCase());
}
// Every other request still open for the same number, once it has an account
// (15 Oct: WA-MUWOHWXP stayed open after the number was opened another way).
function unparkOthersFor(phone, keepId) {
  const p = store.normPhone(phone || '');
  if (!p) return [];
  const gone = [];
  for (const [id, req] of [...awaiting.entries()]) {
    if (id === String(keepId || '').toUpperCase()) continue;
    if (req && req.answers && store.normPhone(req.answers.phone || '') === p) {
      awaiting.delete(id);
      gone.push(id);
    }
  }
  return gone;
}
// A discount rule the agent set up, kept on the request until it is approved.
function addDiscount(requestId, rule) {
  const id = String(requestId || '').toUpperCase();
  const req = awaiting.get(id);
  if (!req) return false;
  req.discounts = [...(req.discounts || []), rule];
  awaiting.set(id, req);
  return true;
}

// Which of OUR messages carried which request, by WhatsApp id. 22 Sep, live:
// the Sales Head swiped onto the summary and wrote "Ye toh already created
// hai" — no OK, no NO, so it fell through to "koi order pending nahi hai",
// the customer heard nothing and the request sat there. A swipe tells us
// only the id of the message it quotes; this is what turns that back into
// a request.
// A swipe-reply "ok" on a request summary must find its request after a day too.
const summaries = chatState.slot('customerCreate.summaries', { maxAgeMs: 30 * 24 * 60 * 60 * 1000 }); // wamid -> requestId
function noteSummary(wamid, requestId) {
  if (wamid && typeof wamid === 'string') summaries.set(wamid, String(requestId || '').toUpperCase());
}
function requestForMessage(wamid) {
  return (wamid && summaries.get(wamid)) || null;
}
// "WA-MUCA1E42 pehle se hai" — typed rather than swiped.
function requestIdIn(text) {
  const m = String(text || '').match(/\bWA-[A-Z0-9]{4,}\b/i);
  return m ? m[0].toUpperCase() : null;
}
// The approver saying this firm is already on the portal. Anything else
// they write is not a decision, and is never guessed at as one.
function saysAlreadyExists(text) {
  return /already|pehle\s*(se|hi)|pahle\s*(se|hi)|exist|duplicate|bana\s*hua|bani\s*hui|bana\s*(hai|h)\b|ban\s*chuka|khula\s*hua|created|account\s*(hai|h)\b/i.test(
    String(text || ''),
  );
}

// A card or board sent before the form opened, read into it now. -> the step's reply, or null.
async function cardFromPhoto(chatId, m, t) {
  const form = pending(chatId);
  return form ? answerCardPhoto(form, m, t) : null;
}

// THE ONE WHO FILLED THE FORM IS TOLD TOO when the approved number already has an account (founder, 12 Nov: "if
// customer already exist then why bot not told to rahul ?"; live, 11 Nov 19:23: WA-MWC6I98B, Ishan Husain, was
// closed with a line to Arun Sir only, and Rahul Sinha went on as if a new account were coming).
// -> { to, text } | null. A customer who filled it for themselves is told they have an account; a salesperson is
// told whose it is, and that the agent and home branch were not set by us.
function existingAccountNote(req, have, approverChat = null) {
  const chat = req && req.chatId;
  if (!chat || !have) return null;
  const num = (x) => String(x || '').split('@')[0].replace(/^sim-/, '').replace(/\D/g, '').slice(-10);
  if (approverChat && num(chat) === num(approverChat)) return null;
  const ten = num(req.answers && req.answers.phone);
  const t = require('./lang').for(chat);
  if (ten && num(chat) === ten) {
    return {
      to: chat,
      text: t(
        'Good news — you already have an account with us, so no new one is needed. Send the part number and quantity and I will place the order.',
        'Aapka account pehle se bana hua hai sir — naya banane ki zaroorat nahi. Part number aur quantity bhejiye, order laga deta hoon.',
      ),
    };
  }
  const shown = ten.length === 10 ? '+91 ' + ten.slice(0, 5) + ' ' + ten.slice(5) : 'is number';
  const name = have.name || (req.answers && req.answers.name) || 'is customer';
  return {
    to: chat,
    text: t(
      `${req.id} (${(req.answers && req.answers.name) || name}): ${shown} already has an account — *${name}*. No new account was opened; orders and discounts go on that account. Its agent and home branch were not set by us — please get them checked.`,
      `${req.id} (${(req.answers && req.answers.name) || name}): ${shown} ka account pehle se hai — *${name}*. Naya account nahi bana; order aur discount usi account pe honge. Is account ka agent aur home branch humne set nahi kiya — check karwa lijiye.`,
    ),
  };
}

module.exports = {
  OWN_ONLY,
  boardReview,
  resumeAfterBoard,
  boardRequired,
  isStaffNumber,
  _isOwnQuestion: (s) => isOwnQuestion(s),
  _businessTypeOf: (s) => businessTypeOf(s),
  askNewEmail,
  onEmailFixed,
  approversForAgent,
  agentApproverNumbers,
  existingAccountNote,
  cardFromPhoto,
  _fromCard: fromCard,
  editableOf,
  editFields,
  editedText,
  EDITABLE,
  emailProblem,
  inGroup,
  GROUP_REFUSAL,
  _summaryText: summaryText,
  _addressParts: addressParts,
  _FIELDS: FIELDS,
  amend,
  noteResent,
  unparkOthersFor,
  markDone,
  restoreFromLog,
  wantsToStart,
  wantsSomeoneElse,
  declinedCreate,
  agentName,
  start,
  answer,
  pending,
  cancel,
  waitingFor,
  lapsedFor,
  forgetLapsed,
  parkedFor,
  takeEarlyShopPhoto,
  pause,
  paused,
  resume,
  dropPaused,
  keepExtraPhoto,
  holdLoosePhoto,
  takeLoosePhotos,
  summary,
  reviewSummary,
  resumeWithoutGst,
  readDecision,
  readBareDecision,
  isApprover,
  isAccountApprover,
  accountApprovers,
  accountRoute,
  approverName,
  park,
  parked,
  parkedIds,
  noteNudge,
  unpark,
  addDiscount,
  noteSummary,
  requestForMessage,
  requestIdIn,
  saysAlreadyExists,
  FIELDS,
  _internals: { withoutBoard, saysNoGst, GSTIN_RE, PAN_RE, PIN_RE, commercialDefaults, MAX_GST_TRIES, notAnAnswer },
};
