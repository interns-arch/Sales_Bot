'use strict';
// How long our person's last message in a group keeps the customer's replies theirs (TEAM_TALKING_MIN, 15).
const TEAM_TALKING_MS = () => (Number(process.env.TEAM_TALKING_MIN) > 0 ? Number(process.env.TEAM_TALKING_MIN) : 15) * 60 * 1000;
// Customer Sales Bot — the replacement for the person currently answering
// customer WhatsApp groups by hand.
//
// listens in whitelisted groups + DMs
//   -> reads orders as text, photo or spreadsheet
//   -> asks the DEALER PORTAL what is available (no local stock at all)
//   -> holds a draft order, lets the customer modify it in chat
//   -> final YES punches the sales order into the Dealer Portal
//
// Anything it cannot resolve goes to a human once, and the answer is learned
// permanently (core/knowledge.js) so the same question is never asked twice.
// Every requested line is logged for sale-loss reporting (core/inquiries.js).
const config = require('../config');
const store = require('../store');
const ai = require('../core/ai');
const sheet = require('../core/sheet');
const availability = require('../core/availability');
const orders = require('../core/orders');
const knowledge = require('../core/knowledge');
const inquiries = require('../core/inquiries');
const customers = require('../core/customers');
const agent = require('../agent');
const staffAgent = require('../agent/staff');
const incoming = require('../agent/incoming');
const customerCreate = require('../core/customerCreate');
const portal = require('../integrations/dealerPortal');
const escalation = require('../core/escalation');
const parts = require('../core/parts');
const kb = require('../core/kb');
const clarify = require('../core/clarify');
const lang = require('../core/lang');
const partHunt = require('../core/partHunt');
const choiceQueue = require('../core/choiceQueue');
const askQty = require('../core/askQty');
const conversation = require('../core/conversation');
const smallTalk = require('../core/smallTalk');
const documents = require('../core/documents');
const lists = require('../core/lists');
const speech = require('../integrations/speech');
const profiles = require('../core/profiles');
const voiceOrder = require('../core/voiceOrder');
const voiceNote = require('../core/voiceNote');
const focus = require('../core/focus');
const vehicle = require('../core/vehicle');
const vahan = require('../integrations/vahan');
const salesOrder = require('../core/salesOrder');
const partApprovals = require('../core/partApprovals');
const soReview = require('../core/soReview');
const cartDraft = require('../core/cartDraft');
const lookup = require('../core/customerLookup');
const rates = require('../core/rates');
const punchRefused = require('../core/punchRefused');
const partish = require('../core/partish');
const { createTransport } = require('../wa/transport');
const route = require('../pipeline/route');
const { handleMedia, readForAgent, NOT_MEDIA } = require('../pipeline/media');

// How this trade says hello. Kept here rather than in the chat layer because
// it is the single most common opening message and must never depend on a
// model call, a network hop, or an API key being present.
// Answer a greeting with the SAME greeting. "hi" gets "Hi", "jai shree ram"
// gets "Jai Shree Ram" — which is what a person does, and what the founder
// asked for. Their own spelling is kept; only the capitals are tidied, and
// "ji" stays lowercase because nobody writes "Hello Ji".
function mirrorGreeting(text) {
  return String(text)
    .trim()
    .replace(/[!.?]+$/, '')
    .replace(/\s+/g, ' ')
    .split(' ')
    // "Jai Shree Ram" and "Radhe Radhe" take capitals; "Good morning" does not,
    // and nobody writes "Hello Ji".
    .map((w, i) =>
      /^(ji|morning|afternoon|evening|mrng)$/i.test(w) && i > 0
        ? w.toLowerCase()
        : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(),
    )
    .join(' ');
}

// After a greeting, wait. If the customer says nothing more, THEN offer to
// help — a person would not follow "hi" straight into "send me part numbers".
// Any message from them cancels it.
const NUDGE_MS = Math.max(3, parseInt(process.env.GREETING_NUDGE_SEC || '75', 10)) * 1000;
const nudges = new Map();

// Chats where we have asked "cancel the whole order?" and are waiting for the
// answer. Short-lived on purpose: a yes ten minutes later is about something
// else entirely.
// On disk (core/chatState): a restart between the question and the yes must
// not turn that yes into an order.
const pendingCancel = require('../core/chatState').slot('cancelAsk');
// "You already have an account — is this one for someone else?", just asked.
//
// That question used to carry two buttons, and the button carried the meaning:
// a tap on "Nahi, rehne do" was the only "no" ever read as an answer to it,
// because a bare "nahi" typed into a chat is an answer to whatever ELSE is open
// — a cart, a closest-match part — and stealing it here would break those.
// There are no buttons any more; the customer just answers. So the question is
// remembered for a few minutes, and "haan" / "nahi" typed while it is the open
// question are read as the answer to it. Any other message means they have
// moved on, and the question is dropped.
const createAsk = require('../core/chatState').slot('createAsk');
// "Pichla form side mein rakh dun?" waiting for its yes / no (chatId -> { said, firm, at }).
const formSwitch = require('../core/chatState').slot('formSwitch', { maxAgeMs: 24 * 60 * 60 * 1000 });
// An order waiting on its customer's or agent's OK (requestOrderConfirm):
// phone -> { orderId, phones, at }. Kept until they answer (a week).
const orderConfirms = require('../core/chatState').slot('orders.selfConfirm', { maxAgeMs: 7 * 24 * 60 * 60 * 1000 });
// Words that name a car part — what makes a message a technical question for
// the specialist (agentUnavailable). An oil grade ("20w40") counts too.
const PART_WORDS = /\b(filter|pad|pads|brake|clutch|radiator|bumper|light|lamp|headlight|tail\s*light|bulb|horn|horan|wiper|mirror|oil|belt|bearing|shocker|shock|absorber|sensor|pump|gasket|seal|plug|coil|battery|mat|mats|cover|glass|door|handle|lock|cable|hose|pipe|tyre|tire|rim|mudguard|mud\s*flap|grill|grille|garnish|fender|bonnet|silencer|axle|mount|mounting|bush|link|rod|kit|assy|assembly|piston|ring|valve|nozzle|injector|alternator|starter|motor|fan|compressor|condenser|evaporator|gear|spring|strut|disc|drum|shoe|caliper|cylinder|tank|cap|emblem|logo|wheel|hub|joint|boot|steering|rack|arm|sump|timing|chain|sprocket|panel|spoiler|visor|regulator|actuator|thermostat|relay|fuse|switch|wire|wiring|harness|bracket|clip|clamp|bolt|nut|washer|liner|lining|windshield|windscreen|dicky|boot\s*lid|perfume|coolant|lubricant|grease|\d{1,2}w\d{2})\b/i;
// A question for the accounts team (Anurag) rather than the parts specialist.
const ACCOUNTS_Q = /\b(payment|pay|paid|ledger|balance|due|dues|outstanding|invoice|bill|billing|credit\s*note|debit\s*note|cheque|pdc|refund|udhaar|udhar|statement|tds|hold|ruka|ruki|ruke|settle|settlement)\b/i;
// A Tez Expert saying a new customer is made on Tez ERP (customerBot.handleTezDone).
// A Tez person's OK / NO on the new-customer card (17 Nov) — only with the WA- id or swiped onto it.
const TEZ_OK = /\b(ok+|okay|okk|yes|haan|ha|ji|theek|thik)\b/i;
const TEZ_NO = /\b(no|nahi|nhi|nai|reject(ed)?|cancel(led)?|mat)\b/i;
const TEZ_DONE = /\b(done|ho\s*gaya|ho\s*gya|ho\s*gaye|ho\s*gye|ban\s*gaya|ban\s*gya|ban\s*gaye|ban\s*gye|bana\s*diya|bana\s*diye|kar\s*diya|kar\s*diye|kr\s*diya|kr\s*diye|created|create\s*(kar|kr)\s*(diya|diye|di)|complete[d]?)\b/i;
// The numbered "which one?" list put to an approver: their "1", "2" picks from it.
const pickLists = require('../core/chatState').slot('approvals.pickList'); // approver phone -> { at, ids, yes }
// Everything a chat remembers about the work in hand, all keyed on the chat:
// cleared when a staff member says hi (freshStaffStart).
const FRESH_SLOTS = [
  'sales.session', 'sales.discussing', 'sales.lookedUp', 'sales.lastList', 'sales.lists', 'sales.fileAnalysis', 'salesOrder.heldItems',
  'quotable', 'rateOptions', 'spokenCar', 'nearAsk', 'createAsk', 'cancelAsk', 'customerCreate',
  'askQty.pending', 'askQty.recent', 'clarify.pending', 'clarify.lastAsked', 'choiceQueue', 'focus', 'vehicle', 'voiceOrder',
  'etaConsent', 'advance.offers', 'formSwitch',
];

// A NOTICE KEPT UNTIL IT ARRIVES (the new-customer details to Tez Expert):
// "notice:<request>|<phone>" -> { text, at } until delivered; then
// { done: true } so it is never queued twice (customerBot.deliverQueuedNotices).
const noticeTexts = require('../core/chatState').slot('notice.texts');
// AN ORDER / LOSS APPROVAL AS IT WAS SENT, kept for three days, so one WhatsApp would not deliver goes again when the
// approver writes (founder, 10 Nov; live, Car Place, ORD-1733-ADV). "ref|phone" -> { text, at }
const approvalTexts = require('../core/chatState').slot('approval.texts', { maxAgeMs: 3 * 24 * 60 * 60 * 1000 });
// approver phone -> the day (IST) his still-open requests were last sent again (resendPendingNextDay)
const dailyResend = require('../core/chatState').slot('approvals.dailyResend', { maxAgeMs: 3 * 24 * 60 * 60 * 1000 });

// The new customer, in full, for Tez Expert (config.creation.accountCreatedTeam).
// `a` is the form's answers - or the approval log's facts, which name them
// differently (customer / gst / address) - both are read.
// `tez: false` is the same card for the people told of the decision — without the Tez ERP heading and the "done" line
// (founder, 17 Nov: the decision message is to be this "New customer created" card, not the short "New customer:" one).
function accountCreatedText(a, username, openedBy, approvedBy, { tez = true } = {}) {
  const line = (k, v) => (v ? `${k}: ${v}` : null);
  return [
    // What Tez Expert is to do with it, first and in bold (founder, 5 Oct).
    tez ? '*CREATE THIS CUSTOMER ON TEZ ERP*' : null,
    tez ? '' : null,
    `🆕 *New customer created* — ${a.name || a.customer || a.phone}`,
    line('Request', a.requestId || a.id),
    line('WhatsApp', a.phone ? '+' + store.normPhone(a.phone) : null),
    line('GSTIN', a.gstNo || a.gst),
    line('Business type', a.businessType),
    line('Contact person', a.contactPerson),
    line('Contact phone', a.contactPhone),
    line('Email', a.email),
    line('Address', a.city || a.state || a.pin ? [a.address, a.city, a.state, a.pin].filter(Boolean).join(', ') : a.address),
    line('Portal login', username),
    // THE AGENT AND THE CREDIT TERMS, for the ERP entry (founder, 6 Oct: "the
    // msg must have, credit days, agent name, agent number").
    line('Agent name', a.createdByName || a.openedBy || (openedBy && !/^(the customer|sales team)$/i.test(openedBy) ? openedBy : null) || 'none (customer opened it)'),
    line('Agent number', a.createdByPhone || a.agentPhone ? '+' + store.normPhone(a.createdByPhone || a.agentPhone) : null),
    line('Credit days', a.collectionDays != null && a.collectionDays !== '' ? `${a.collectionDays} days` : null),
    line('Credit limit', a.creditLimit != null && a.creditLimit !== '' ? 'Rs.' + Number(a.creditLimit).toLocaleString('en-IN') : null),
    line('Approved by', approvedBy),
    tez ? '' : null,
    // What to send back, so the dashboard shows it and the others know (6 Oct).
    tez && (a.requestId || a.id) ? `Tez ERP pe bana dene ke baad *OK ${a.requestId || a.id}* likhiye (ya is message pe swipe karke *OK*). Nahi banana ho to *NO ${a.requestId || a.id} wajah* likhiye.` : null,
  ]
    .filter((l) => l !== null && l !== false && l !== undefined)
    .join('\n');
}
const CREATE_ASK_MS = 10 * 60 * 1000;

// Every message of a chat by its WhatsApp id, for a while - the last 40 each
// way. WhatsApp tells us WHICH message a swipe-reply quotes, never what it
// said. 13 Sep, live: "Hai kya?" swiped onto the customer's own list of parts
// got "Samajh nahi paya", and a "3." swiped onto an old list became a
// quantity of the part discussed since.
const quotable = require('../core/chatState').slot('quotable');
// The priced short list a rate question was answered with, so "2" picks from
// it. chatId -> { base, parts: [{ partNo, name }], at }
const rateOptions = require('../core/chatState').slot('rateOptions');
const discountSetup = require('../core/discountSetup');
const collectionDays = require('../core/collectionDays');
const bulkDiscount = require('../core/bulkDiscount');
const replyReader = require('../core/replyReader');

// PHOTOS SENT TOGETHER ARE ANSWERED TOGETHER (answerCustomer): how long after
// the last one to wait for another. 0 answers each photo on its own.
const albumWaitMs = () => parseInt(process.env.PHOTO_ALBUM_WAIT_MS == null ? '8000' : process.env.PHOTO_ALBUM_WAIT_MS, 10) || 0;
const albums = new Map(); // chatId -> { items: [{ m, text, attachment }], timer, reply, t }
// AN ALBUM WAITS FOR ITS LAST PHOTO (founder, 7 Dec, "Fix 1–4"; live, RAHUL CAR SHINGAR, 11:13: seven photos were
// read one by one, each read took longer than the 8 s wait, and they were answered as four albums — four answers
// and four "check kar raha hoon"). While a photo of the same chat is still on its way in (wa/relayPoller counts
// them, core/mediaPending), the album waits; never more than ALBUM_MAX_WAIT_MS (3 min) from its first photo.
const albumMaxMs = () => Math.max(10000, Number(process.env.ALBUM_MAX_WAIT_MS) || 180000);
// "Ji, check kar raha hoon" once per chat in this long (minutes), whatever number of turns run.
const holdingOnceMs = () => Math.max(1, Number(process.env.HOLDING_ONCE_MIN) || 10) * 60 * 1000;
const holdingSaid = new Map(); // chatId -> when the "one moment" line last went

// WHAT EACH STEP OF THE DISCOUNT SETUP WANTS, for Gemini to read the reply
// against (core/replyReader.readFormReply). The value it pulls out is then
// read by the step exactly as if it had been typed that way.
const YESNO = (what) => `A yes or a no: ${what}. value: "yes" or "no".`;
// The advance order question (core/advanceOrders.YESNO_STEP — the agent's eta_offer reads with the same words).
const ADVANCE_YESNO = require('../core/advanceOrders').YESNO_STEP;
// Their words on a photo or a file are about that photo or file, not our question.
const captionOnly = (m) => Boolean(m.hasMedia && !['ptt', 'audio'].includes(m.mediaType));
const DISCOUNT_STEP = {
  customer: (st) =>
    st.candidates
      ? 'Which customer: the list number of one shown (1-6), or a 10-digit mobile number, a GSTIN or a shop name. value: that number, GSTIN or name alone (a mobile as digits only).'
      : 'Which customer the discount is for: a 10-digit mobile number, a GSTIN or a shop name. value: that alone (a mobile as digits only).',
  confirmCustomer: (st) =>
    YESNO(`is ${(st.row && st.row.name) || 'the customer shown'} the right customer, and go on setting up their discount`) +
    ' If instead they send a different mobile or GST number, it is an answer with that number (digits / GSTIN only) as the value.',
  pickRule: (st) => `Which existing discount rule to change: its list number (1 to ${(st.rules || []).length}), or a new rule. value: the number, or "new".`,
  changePrice: () => 'The lowest price in rupees the part may be sold at. value: the number only.',
  changeValue: () => 'The new discount, in percent. value: the number only, e.g. 12.5.',
  confirmChange: () => YESNO('send this discount change for approval'),
  type: () => 'Whether the new rule is for a whole brand or one part number. value: "brand" or "part".',
  target: (st) =>
    st.draft && st.draft.kind === 'brand'
      ? 'The brand the discount is on (a car or parts maker, e.g. Maruti, Bosch, Cartrends). value: the brand name alone.'
      : 'The part number the discount is on. value: the part number alone, as written.',
  price: () => 'The lowest price in rupees the part may be sold at. value: the number only.',
  valueMode: () => 'How the agent wants to set the discount: as a percentage, or as the sale rate in rupees. value: "percent" or "rate" (keep a number if they gave one, with its % or ₹).',
  changeMode: () => 'How the agent wants to set the new discount: as a percentage, or as the sale rate in rupees. value: "percent" or "rate" (keep a number if they gave one, with its % or ₹).',
  saleRate: () => 'The rate in rupees the part is to be sold at, below its MRP. value: the number only.',
  value: () => 'How much discount, in percent. value: the number only, e.g. 10.',
  minQty: () => 'Optional. The minimum quantity for the discount to apply; nothing given means 1 (that is a skip). value: a whole number.',
  maxQty: () => 'Optional. The maximum quantity the discount applies to, if any (none is a skip). value: a whole number.',
  minAmount: () => 'Optional. The minimum order amount in rupees for the discount to apply, if any (none is a skip). value: the number only.',
  maxAmount: () => 'Optional. The maximum order amount in rupees the discount applies to, if any (none is a skip). value: the number only.',
  duration: () =>
    'How long the rule lasts from approval. value: like "30 days", "3 months", "1 year" (a bare number is days), or "always" for no end date.',
  bulkDuration: () =>
    'How long ONE discount rule (named in the question) lasts from approval. value: like "30 days", "3 months", "1 year" (a bare number is days), or "always" for no end date. A part order, a price or stock question, or anything else is "new".',
  confirm: () => YESNO('send this discount rule to the Dealer Portal for approval (a no starts the rule again)'),
  more: () => YESNO('set up another discount rule for this customer (a no means finished)'),
};
const approvalLog = require('../core/approvalLog');
const mrpIssues = require('../core/mrpIssues');
const creditNotes = require('../core/creditNotes');
const payments = require('../core/payments');
const lossBilling = require('../core/lossBilling');
const advanceOrders = require('../core/advanceOrders');
// The day whose loss-refused advance orders are sent again after a start (resendAdvanceLoss; founder, 29 Oct).
const ADVANCE_LOSS_RESEND_DAY = '2026-10-29';
const deliveryWatch = require('../core/deliveryWatch');
// The car a customer last NAMED in words, for the half hour after. "Swift
// Dzire bumper price", then "mera gaadi 2018 model hai, kaun sa rear bumper"
// - the second never says the car again, and searching "rear bumper" alone
// offered a Chevrolet Corsa (22 Sep, live). chatId -> { words, at }
const spokenCar = require('../core/chatState').slot('spokenCar');
// Part numbers the portal does not know, but has a CLOSE match for, being
// offered one at a time: "71761M67LA0 nahi mila - 71761M67LA05PK chahiye?"
// 22 Sep, live: eighteen such lines each went to a person and came back as
// eighteen "abhi confirm nahi ho paya" - while sixteen of them had an obvious
// match on the portal. chatId -> { at, queue, done, total, ctx }
const nearAsk = require('../core/chatState').slot('nearAsk');
const NEAR_MAX_MS = 3 * 60 * 60 * 1000;
// "5 pcs" is five pieces. "2 box" is two boxes, however many each holds - a
// box (pkt, packet, dabba) counts as one (founder, 22 Sep).
const BOX_RE = /\b(box|boxes|bx|pkt|pkts|packet|packets|pack|packs|dabba|dabbe|dibba|dibbe)\b/i;
function unitFor(text, asked) {
  const want = String(asked || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const line = String(text || '')
    .split(/\n/)
    .find((l) => l.toUpperCase().replace(/[^A-Z0-9]/g, '').includes(want));
  return line && BOX_RE.test(line) ? 'box' : 'pcs';
}
// 71761M67LA05PK -> 5. A catalogue number ending in <n>PK is a pack of n.
function packOf(partNo) {
  const m = /(\d{1,2})PK$/i.exec(String(partNo || ''));
  return m ? Number(m[1]) : 0;
}
const NEAR_YES = /^(haan+|han+|ha+|hn|yes+|y|ok+|okay|ji|ji haan|sahi|sahi hai|theek|thik|theek hai|chalega|done|haan ji|yes please)\b.{0,15}$/i;
const NEAR_NO = /^(nahi+|nahin|nhi|nai|no+|n|na|mat|nahi chahiye|no thanks)\b.{0,15}$/i;
function withSpokenCar(chatId, item) {
  const words = String(item || '').replace(/[()[\]{},;:!?"]/g, ' ').split(/\s+/).filter(Boolean);
  const models = words.filter((w) => partish.isCarWord(w) && !partish.isMaker(w));
  if (models.length) {
    spokenCar.set(chatId, { words: models.join(' '), at: Date.now() });
    return item;
  }
  const had = spokenCar.get(chatId);
  if (!had || Date.now() - had.at > 30 * 60 * 1000) return item;
  return `${item} ${had.words}`;
}
// "Is part ka naam kya hai", "ye kaunsa part hai", "what is this part".
const PART_INFO_RE = /\b(naam|name)\b.*\b(kya|batao|bataiye|hai|is)\b|\bkaun\s*sa\s+part\b|\bkaunsa\s+part\b|\bwhat\s+(is\s+)?(this|the)\s+part\b/i;
// Words that make a short message its own question, never a pick.
const NOT_A_PICK_RE = /\b(price|rate|mrp|daam|kitne|kitna|kitni|naam|name|kya|kyu|kaise|kab|account|customer|order|cancel|status)\b|\?/i; // chatId -> { at, items: [{ id, dir, text }] }
// Is this inbound message one of OUR recent messages, sent back?
//
// Compared on the words, not the characters, because forwarding adds
// decoration and WhatsApp rewraps long lines. The test is containment in both
// directions: nearly all of our message is in theirs, and nearly all of
// theirs is in ours. A customer quoting one line of a sixty-item list fails
// the second half and is handled normally, which is what picking from a list
// looks like.
const ECHO_MIN_CHARS = 40; // shorter than this is a real reply, not a forward
const ECHO_OVERLAP = 0.85;

function echoWords(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

function isOurOwnMessageBack(chatId, body) {
  const text = String(body || '').trim();
  if (text.length < ECHO_MIN_CHARS) return false;
  const theirs = echoWords(text);
  if (theirs.length < 8) return false;
  const theirSet = new Set(theirs);

  for (const turn of conversation.turns(chatId)) {
    if (turn.role !== 'us') continue;
    const ours = echoWords(turn.text);
    if (ours.length < 8) continue;
    const ourSet = new Set(ours);
    let shared = 0;
    for (const w of ourSet) if (theirSet.has(w)) shared++;
    // nearly all of ours inside theirs, AND nearly all of theirs inside ours
    const coversOurs = shared / ourSet.size;
    let back = 0;
    for (const w of theirSet) if (ourSet.has(w)) back++;
    const coversTheirs = back / theirSet.size;
    // OUR WORDS WITH THEIRS ADDED is a message, not an echo (founder, 29 Oct,
    // live, Shubham Maurya: our "ORD-1487: Dealer Portal wapas aa gaya …"
    // pasted back with "Iska cart dikhao pahle" was dropped as an echo, and
    // got no reply at all). Three words of their own make it theirs.
    if (theirSet.size - back >= 3) continue;
    if (coversOurs >= ECHO_OVERLAP && coversTheirs >= ECHO_OVERLAP) return true;
  }
  return false;
}

function rememberMsg(chatId, id, dir, text) {
  if (!chatId || !id || typeof id !== 'string') return;
  const row = quotable.get(chatId) || { at: 0, items: [] };
  row.items.push({ id, dir, text: String(text || '').slice(0, 1500), at: Date.now() });
  if (row.items.length > 40) row.items.splice(0, row.items.length - 40);
  row.at = Date.now();
  quotable.set(chatId, row);
}
// IS THIS REPLY ABOUT THAT QUESTION? Swiped onto it, or - not swiped - they
// have said nothing else since we asked it. A "kar do" to the cart in hand
// is not a yes to an ETA question asked hours ago for another customer
// (14 Oct, live, Shubham: Cool Care's "hnn kar do" booked Car Place's
// advance order).
function aboutOurQuestion(m, isIt) {
  const row = quotable.get(m.chatId);
  const items = row ? row.items : [];
  if (m.contextId) return items.some((x) => x.id === m.contextId && x.dir === 'us' && isIt(x.text || ''));
  let i = items.length - 1;
  for (; i >= 0; i--) if (items[i].dir === 'us' && isIt(items[i].text || '')) break;
  if (i < 0) return false;
  return !items.slice(i + 1).some((x) => x.dir !== 'us' && x.id !== m.id);
}
// A NEWER QUESTION OF OURS SINCE THAT ONE (core/lastAsked; founder, 1 Dec, Ronak: "haan" to "Isi customer ka discount
// setup karein?" booked an advance order asked 13 minutes before). Their yes / no belongs to the newer one, unless they
// swiped onto the older question itself. -> true when the older question should leave this answer alone.
function askedSince(m, since, isOurs) {
  if (m.contextId) {
    const q = quotedMsg(m.chatId, m.contextId);
    if (q && q.dir === 'us') return !isOurs(q.text || '');
  }
  const newer = require('../core/lastAsked').newerThan(m.chatId, since, isOurs);
  if (newer) store.log('customer', `${m.chatId}: "${String(m.body || '').slice(0, 40)}" left for the newer question — ${String(newer.text).split('\n').slice(-1)[0].slice(0, 80)}`);
  return Boolean(newer);
}
function quotedMsg(chatId, id) {
  const row = quotable.get(chatId);
  return row && id ? row.items.find((x) => x.id === id) || null : null;
}
// THE SAME ANSWER TWICE IN A ROW (founder's goal, 2 Nov: "don't send two msg"; live, CTM group
// 11:39: the album and "Front dick" answered together, then the queued "Front dick" got its own
// turn and the model wrote the same long answer again, 4 s later). A short line may repeat.
function justSaid(chatId, text, now = Date.now()) {
  const row = quotable.get(chatId);
  const ours = row ? row.items.filter((x) => x.dir === 'us') : [];
  const last = ours[ours.length - 1];
  const same = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 1400);
  return Boolean(last) && same(text).length >= 80 && now - last.at < 60 * 1000 && same(last.text) === same(text);
}
// The id of the last message we sent this chat: the question on their screen.
function lastOursId(chatId) {
  const row = quotable.get(chatId);
  const ours = row ? row.items.filter((x) => x.dir === 'us') : [];
  return ours.length ? ours[ours.length - 1].id : null;
}
// The part numbers in a message, one per line where a line starts with one -
// the hyphenated kind too ("26300-02752 40 pcs"), which has no letter in it
// and was left out of the answer to a swiped "Hai kya?" (13 Sep, live).
function partsIn(text) {
  const seen = new Set();
  const out = [];
  const add = (p) => {
    const k = String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (k.length >= 5 && !seen.has(k)) {
      seen.add(k);
      out.push(String(p).trim());
    }
  };
  for (const raw of String(text || '').split('\n')) {
    const head = raw.trim().split(/\s+/)[0] || '';
    // Digits only (2630002752) when a quantity follows it on the line.
    const digitsWithQty = /^\d{7,13}\s+(?:[-x×*:=]\s*)?\d{1,4}\s*(?:pcs?|pieces?|nos?|pise|p|qty)?\b/i.test(raw.trim());
    if (partish.isPartNumber(head) || availability.groupedPart(head) || digitsWithQty) add(head);
    else add(ai.partNumberIn(raw));
  }
  return out;
}

function lastBotMsgId(chatId) {
  const row = quotable.get(chatId);
  const ours = row ? row.items.filter((x) => x.dir === 'us') : [];
  return ours.length ? ours[ours.length - 1].id : null;
}

// "Send draft so", "draft dikhao", "draft bhejo".
const DRAFT_ASK =
  /\b(?:send|bhej\w*|dikha\w*|show|give|share)\b[^\n]{0,20}\bdraft\b|\bdraft\b[^\n]{0,20}\b(?:send|bhej\w*|dikha\w*|show|give|share|de\s*do|do)\b/i;

// "Kya hua", "koi update", "reply karo" - the customer is waiting on us.
const WHAT_HAPPENED =
  /^(?:(?:kya|kia|kyaa)\s*(?:hua|huwa|hoa|howa)|kuch\s*(?:hua|huwa|update)|koi\s*update|any\s*updates?|updates?|wh?at\s*happen(?:ed|d)?|reply\s*(?:karo|kro|do|dijiye)?|jawab\s*(?:do|dijiye)?)(?:\s*(?:ji|sir|bhai|bhaiya))?[\s?.!]*$/i;

// A bare acknowledgement: the only kind of message the bot may leave
// unanswered ("aur silent kbhi na ho bot" - founder, 13 Sep).
const JUST_ACK =
  /^\s*(?:ok+|okay|k+|achh?a+|accha+|thi?e?k(?:\s*hai)?|ji|haan\s*ji|hm+|done|noted|thanks?|thank\s*you|thanku|ty|welcome|\u{1F44D}|\u{1F64F}|\u{1F44C})(?:\s*(?:ji|sir|bhai|bhaiya))?[\s.!\u{1F44D}\u{1F64F}\u{1F44C}]*$/iu;

// "only", "sirf", "bas": a yes to part of the list.
const ONLY_WORD = /\b(only|sirf|srf|bas|just|keval|kewal)\b/i;

// "8 ORDER KRDO" UNDER "Ye order punch kar dun?" (8 Oct, live, Bhupendra:
// P001061 x16 in the cart, 8 in stock — read as nothing, and the chat layer
// answered "8 pieces ka order punch kar diya hai" with nothing punched). A
// quantity plus "order / punch kar do", while the ask is on screen, is a yes
// when that quantity is exactly what the punch would send — the in-stock
// quantity of the lines that can be punched. Any other number is a change,
// and is not taken as a yes.
const QTY_YES = /^\s*(\d{1,4})\s*(?:pcs?|pieces?|nos?)?\s*(?:ka\s+|hi\s+)*(?:order|punch|bill)\s*(?:ka?r|kr)\s*(?:do|de|dijiye|dena|doo)\b[\s.!]*$/i;
function namesPunchQty(order, text) {
  const m = String(text || '').match(QTY_YES);
  if (!m || !order || !order.confirmAskedAt || !(order.lines || []).length) return false;
  const willPunch = order.lines
    .filter((l) => l.source !== 'unidentified' && l.source !== 'unknown' && l.source !== 'unavailable')
    .reduce((s, l) => s + Math.min(Number(l.qty) || 0, Number(l.available) || 0), 0);
  return willPunch > 0 && Number(m[1]) === willPunch;
}
// "only avl item punch krna hai", "sirf available part", "jo stock mein hai"
// (26 Sep, live: Shubham asked five times; ORD-1069 still went to Prateek sir
// with all 58 lines).
const ONLY_AVAILABLE = /\b(avl|avail\w*|in[\s-]?stock|stock\s*(wale|vale|mein|me)|jo\s+(hai|h|stock))\b/i;
// "image", "photo do iski", "pic bhejo", "iska image" — a staff member asking
// to SEE the part. Short messages only (the caller checks): "photo of the shop
// for the account form" is not this.
const IMAGE_ASK = /\b(image|images|img|photo|photos|pic|pics|picture|foto|tasveer|tasvir)\b/i;
// "pending enquiry", "held orders", "ruki enquiry", "enquiry list", a bare
// "recall" — the enquiries held on a payment (core/pendency).
const PENDING_ENQ = /^\s*(pending|held|ruki|ruke|rukey|hold)\s+(enquir\w*|inquir\w*|enqu\w*|orders?|list)\s*$|^\s*(enquiry|inquiry)\s+(list|pending)\s*$|^\s*recall\s*$/i;
// "recall ORD-1101", "recall 2", "recall mehta auto".
const RECALL_ASK = /^\s*recall\s+(.+)$/i;
const RECALL_YES = /^\s*(haan|han|ha|haa|yes|y|ok|okay|ji|punch|confirm|kar\s*do|kardo|laga\s*do|lagado)\b/i;
const RECALL_NO = /^\s*(nahi|nhi|nai|no|n|cancel|ruko|abhi\s+nahi)\b/i;
// The last held list a chat was shown (so "recall 2" means its second line),
// and the recall waiting for its "haan".
const recallLists = require('../core/chatState').slot('recall.lists');
const recallPending = require('../core/chatState').slot('recall.pending');
// A held order older than this is asked about once paid, not punched (isStaleHeld).
const HELD_ASK_AFTER_MS = 24 * 60 * 60 * 1000;
// A customer's own held cart gets a new draft and waits for their yes, so nothing goes in unseen: it
// may wait longer. Older than this, its agent is asked (founder, 4 Nov).
const HELD_REDRAFT_MS = 7 * 24 * 60 * 60 * 1000;

// A real part number somewhere in it - letters and digits, or a digits-only
// Hyundai/Toyota number.
const hasPartNumber = (s) => Boolean(ai.partNumberIn(String(s || ''))) || /\b\d{7,13}\b/.test(String(s || ''));

// "Confirm sir?" after EVERY part is not how anyone talks — a customer
// sending eight part numbers was asked eight times. The counter man answers
// each part as it comes and asks once, when you stop. So the ask waits for a
// pause, and any further message cancels it.
const CONFIRM_NUDGE_MS = Math.max(5, parseInt(process.env.CONFIRM_NUDGE_SEC || '40', 10)) * 1000;
const confirmNudges = new Map();

function cancelConfirmNudge(chatId) {
  const timer = confirmNudges.get(chatId);
  if (timer) {
    clearTimeout(timer);
    confirmNudges.delete(chatId);
  }
}
const CANCEL_ASK_MS = 5 * 60 * 1000;
setInterval(() => {
  const now = Date.now();
  for (const [chatId, at] of pendingCancel) if (now - at > CANCEL_ASK_MS) pendingCancel.delete(chatId);
}, 60 * 1000).unref();

function cancelNudge(chatId) {
  const t = nudges.get(chatId);
  if (t) {
    clearTimeout(t);
    nudges.delete(chatId);
  }
}

// Strip the question itself, so what is left is the part they asked about:
// "16510M65L10 ka rate kya hai" -> "16510M65L10".
const RATE_STRIP =
  /\b(rate|rates|price|prices|cost|mrp|kimat|keemat|daam|kya|kitna|kitni|hai|ka|ki|ke|batao|bataiye|bhejo|bhej do|send|share|do|what|is|the|of|for)\b/gi;

// The model cannot run at all (out of credit, quota, key) — to a customer and
// to staff alike (founder, 8 Oct).
const SYSTEM_DOWN = (t) =>
  t('Sorry — our system is down right now. Please try again in a little while.', 'Maaf kijiye — abhi hamara system down hai. Thodi der baad dobara try kariye.');

const GREETING =
  /^\s*(hi+|hey+|hello+|helo|hlo|namaste|namaskar|namashkar|ram ram|jai shree ?ram|jai sree ?ram|jai shri ?ram|radhe radhe|salaam|salam|assalam[ou] ?alaikum|gd (mrng|morning|evening)|good (morning|afternoon|evening)|shubh prabhat|sir ?ji|bhai ?ji|hello ?ji|hi ?ji)\s*[!.?]*\s*$/i;

// A reply as the messages a person would send: split on blank lines into two
// or three short parts, never inside a list (a line ending in ":" stays with
// what follows it, and a part that is itself a list stays whole). Anything
// longer, or a single part, is one message as written.
const BUBBLE_PACE = Number(process.env.BUBBLE_PACE || 1); // tests: 0
function bubbles(text) {
  const t = String(text || '').trim();
  const raw = t.split(/\n[ \t]*\n/).map((s) => s.trim()).filter(Boolean);
  if (raw.length < 2) return [t];
  const parts = [];
  for (const p of raw) {
    const prev = parts[parts.length - 1];
    const listy = /^\s*(?:[-*•]|\d+[.)]|[A-Z0-9]{5,}\s*[—–-])/m.test(p);
    if (prev && (/:\s*$/.test(prev) || listy)) parts[parts.length - 1] = prev + '\n\n' + p;
    else parts.push(p);
  }
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => p.length > 700)) return [t];
  return parts;
}

// A LOSS ORDER, IN THE FOUNDER'S WORDS (31 Oct, REQ-20261031-4677F7: "Chamge this Language"), for
// our sales team: no portal, no "loss billing", no names. A customer never hears this.
const LOSS_PART = (t, loss) => { const p = require('../core/lossBilling').partLine(loss); return t(p.en, p.hi); };
const LOSS_WAIT = (t) => t('Please wait, this needs approval from the Finance Department. I am asking them.', 'Rukiye Finance Department se approval lena hoga, puchta hoon unse.');

class CustomerBot {
  constructor() {
    this.key = 'customer';
    // A customer in a group has a conversation of their own, keyed
    // "<group>~<phone>" (core/groupChat); whatever is sent to that key is
    // posted in the group.
    this.transport = require('../core/groupChat').wrapTransport(createTransport(this.key));
    require('../integrations/whapi').onRefused((info) => this.alertGroupsDown(info).catch(() => {}));
  }

  async start() {
    // pipeline/shadow watches beside the handler when AI_SHADOW=true, and
    // otherwise just calls it. It never changes what the handler returns.
    // Everything this message sets off on the Dealer Portal goes on its sender's own login, when he has one (core/portalActor).
    this.transport.onMessage((m) => require('../core/portalActor').run(m && m.from, () => require('../pipeline/shadow').around(this, m, () => this.handleMessage(m))));
    // Payment photos waiting when the bot restarted (core/groupPayment): back in memory now, before any
    // new message, and those nobody was asked about go shortly.
    const waitingPayments = require('../core/groupPayment').loadSaved();
    const saved = setTimeout(() => this.sendSavedGroupPayments(waitingPayments).catch(() => null), 30000);
    if (saved.unref) saved.unref();
    const askedPayments = setInterval(() => this.tickGroupPayments().catch((e) => store.log(this.key, `payment reminder failed: ${String((e && e.message) || e).slice(0, 100)}`)), 60 * 1000);
    if (askedPayments.unref) askedPayments.unref();
    // An approval WhatsApp would not deliver is reported (core/deliveryWatch).
    if (this.transport.onDeliveryFailed) this.transport.onDeliveryFailed((info) => deliveryWatch.onFailed(this, info));
    // ...and when the refusal comes after they have already written (their 24 hours open again), it goes now: the
    // "Hi" came first and found nothing to send (founder, 10 Nov; live, Prateek Sir: "Hi" at 12:51:06, the refusal
    // of ORD-1733-ADV at 12:51:20).
    if (this.transport.onDeliveryFailed) {
      this.transport.onDeliveryFailed((info) => {
        if (Number(info && info.code) !== 131047 || !escalation.windowOpen(info.to)) return;
        const p = store.normPhone(info.to);
        setTimeout(() => this.resendUndelivered({ from: p, chatId: p + '@cloud' }).catch(() => 0), 2000);
      });
    }
    // A text to our people refused for the 24 hours goes again inside a template (core/windowResend; founder, 10 Nov).
    if (this.transport.onDeliveryFailed) this.transport.onDeliveryFailed((info) => require('../core/windowResend').onFailed(this, info));
    // CUSTOMER ENQUIRIES, followed to the end (core/enquiries): WhatsApp's
    // delivered / read ticks, the two-hour check, the next-day reminder.
    if (this.transport.onStatus) this.transport.onStatus((s) => require('../core/enquiries').onStatus(s));
    require('../core/enquiries').backfill();
    advanceOrders.backfillRefusals();
    // Today's advance orders refused for loss billing, sent again the new way (once).
    setTimeout(() => this.resendAdvanceLoss(ADVANCE_LOSS_RESEND_DAY).catch((e) => store.log(this.key, 'advance loss resend failed: ' + String((e && e.message) || e).slice(0, 120))), 2 * 60 * 1000).unref();
    require('../core/enquiries').start(this);
    // Discount rules waiting for the Super Admin on the portal: the agent is
    // told when one is approved (core/discountWatch).
    require('../core/discountWatch').start(this);
    // Accounts agents opened, waiting for their agent group on the portal
    // (core/agentGroups): tried again every six hours.
    require('../core/agentGroups').start();
    // Loss-billing orders waiting on the Dealer Portal's approval (core/lossPortal).
    require('../core/lossPortal').start(this);
    // Loss billing and discount requests raised on the Dealer Portal: the 30-minute backup read (core/portalApprovals).
    require('../core/portalApprovals').start(this);
    require('../core/heldMessages').start(); // kept messages older than 7 days dropped, hourly
    // A cart waiting for a yes or a no in a group (core/cartNudge).
    require('../core/cartNudge').start(this);
    // A stock enquiry summed up once the chat goes quiet (core/enquirySession; ENQUIRY_FLOW).
    require('../core/enquirySession').start(this);
    // Parts they bought before, now in stock, every few days (core/repeatSuggest; REPEAT_SUGGEST off | dry | on).
    require('../core/repeatSuggest').start(this);
    // What waited for our person, once they go quiet (core/convo/live: only when switched on).
    require('../core/convo/live').start(this);
    // A group's long memory and how people talk in it (core/groupMemory; GROUP_MEMORY).
    require('../core/groupMemory').start();
    // Taught codes the portal has renamed (core/knowledge; once).
    try {
      require('../core/knowledge').migrateRetiredCodes();
    } catch (e) {
      store.log('knowledge', 'code move failed: ' + String((e && e.message) || e).slice(0, 80));
    }
    // A chat taken over for 24 hours goes back to the bot by itself (core/takeover).
    require('../core/takeover').start(this);
    // Brand stock lists from the warehouse's stock mail (core/stockLists).
    require('../core/stockLists').start(this);
    // Orders punched and then cancelled on the portal: marked, and the
    // customer (and the salesman) told (core/cancelWatch).
    require('../core/cancelWatch').start(this);
    // Orders held on a due balance: released by themselves once the portal
    // shows it paid (a payment made straight to the bank, never "payment done").
    if (!this._heldTimer && config.payments.heldCheckMinutes > 0) {
      this._heldTimer = setInterval(() => this.checkHeldOrders().catch(() => {}), config.payments.heldCheckMinutes * 60000);
      if (this._heldTimer.unref) this._heldTimer.unref();
    }
    // Account requests that went out while the approver's window was shut.
    // A long list being checked when the bot went down picks up where it
    // stopped (core/listJob, phase 5) — once the transport is up.
    setTimeout(() => { try { require('../core/listJob').resume(this); } catch (e) { store.log(this.key, 'list resume failed: ' + String((e && e.message) || e).slice(0, 80)); } }, 20 * 1000).unref();
    setTimeout(() => this.catchUpUndelivered().catch((e) => store.log(this.key, 'undelivered catch-up failed: ' + String((e && e.message) || e).slice(0, 80))), 30 * 1000).unref();
    // A cheque that bounces or is rejected: the staff are told (core/chequeWatch).
    require('../core/chequeWatch').start(this);
    // Collection-days requests are not taken any more (founder, 16 Oct); any
    // still waiting are closed.
    {
      const gone = require('../core/collectionDays').closeAllOpen();
      if (gone.length) store.log(this.key, `collection-days requests closed (need the Super Admin): ${gone.join(', ')}`);
    }
    // Requests the Dealer Portal could not take because it was down, run again
    // once it answers (core/portalQueue).
    {
      const pq = require('../core/portalQueue');
      // THE NEW EMAIL CAME (customerCreate.askNewEmail): the account is made on the OK already given; the approver
      // hears the outcome in his chat as he would have at his OK.
      customerCreate.onEmailFixed(async (fix) => {
        const chatId = fix.approverChat || (fix.from ? fix.from + '@cloud' : null);
        if (!chatId || !fix.decision) return;
        const t = lang.for(chatId);
        const reply = async (text) => {
          try {
            await escalation.ensureWindow(this.transport, store.normPhone(String(chatId).split('@')[0]), `${fix.requestId} — account`, fix.requestId).catch(() => {});
            const id = await this.transport.sendToChat(chatId, text);
            this.recordOutgoing(chatId, id, text);
          } catch (e) {
            store.log(this.key, `${fix.requestId}: approver not told: ${String((e && e.message) || e).slice(0, 80)}`);
          }
        };
        await this.decideNewCustomer({ chatId, from: fix.from, body: 'OK ' + fix.requestId, _emailFix: true }, fix.decision, reply, t);
      });
      pq.register('accountCreate', async (bot, item) => {
        const d = item.data;
        if (!customerCreate.parked(d.decision.requestId)) return; // done meanwhile
        const t = lang.for(item.chatId);
        const reply = (text) => pq.say(bot, item, text);
        await bot.decideNewCustomer({ chatId: item.chatId, from: d.from, body: 'OK ' + d.decision.requestId, _fromQueue: true }, d.decision, reply, t);
      });
      // A LOSS-BILLING REQUEST the portal did not take yet (17 Oct): sent again
      // until it does; no WhatsApp approval is ever asked instead.
      pq.register('lossSubmit', async (bot, item) => {
        const order = store.orders().find((o) => o.id === item.data.orderId);
        if (!order || order.status !== 'lossQueued') return; // decided or gone meanwhile
        const lp = await require('../core/lossPortal').submit(bot, order, { loss: order.lossDetail || order.loss || null });
        if (lp.placed) {
          order.lossPortalPlaced = true;
          store.save();
          return;
        }
        if (lp.sent) return bot.tellAgentLoss(order);
        // Credit control would refuse the punch: held, not sent (core/lossPortal) — the agent is told.
        if (lp.held) {
          order.status = 'lossCreditHold';
          order.creditBlocked = { at: Date.now(), reasons: [], orderValue: null };
          store.save();
          require('../core/fyi').creditBlocked(bot.transport, { orderId: order.id, customerName: order.portalCustomer && order.portalCustomer.name, buyerId: order.portalCustomer && order.portalCustomer.buyerId });
          if (order.chatId) await pq.say(bot, item, `${order.id}: loss billing request roka hai — ${String(lp.why || '').replace(/^credit control:\s*/, 'customer ka credit control: ')}. Ye clear hone ke baad order dobara confirm kijiye.`);
          return;
        }
        // The supplier is short (core/vendorShort): the agent is asked; no more tries.
        if (await require('../core/vendorShort').ask(bot, order, lp.why).catch(() => false)) return;
        // THE PORTAL'S REASON, KEPT (24 Oct, live, ORD-1394: three retries
        // refused and nobody could say why).
        store.log('loss', `${order.id}: loss request not taken on try ${item.tries} — ${String(lp.why || 'no reason given').slice(0, 400)}`);
        item.data.lastWhy = String(lp.why || '').slice(0, 400);
        const again = new Error(lp.why || 'loss request not taken yet');
        again.portalDown = true; // stay queued: tried again on the next round
        throw again;
      }, {
        // Three refusals, then one more try 5 minutes later; still refused:
        // one plain message — no codes, no errors (founder, 24 Oct).
        lastTryAfterMs: 5 * 60 * 1000,
        giveUp: async (bot, item) => {
          const order = store.orders().find((o) => o.id === item.data.orderId);
          if (!order || order.status !== 'lossQueued') return;
          order.status = 'lossFailed';
          store.save();
          const cust = (order.portalCustomer && order.portalCustomer.name) || 'customer';
          const admin = require('../core/lossPortal').failedText(order, item.tries, item.data.lastWhy);
          for (const p of [...new Set([...(require('../config').adminNumbers || []), ...Object.keys(require('../core/lossBilling').approvers())])]) await bot.transport.sendText(p, admin).catch(() => null);
          await pq.say(bot, item, `${order.id} (${cust}): ye loss billing request approval ke liye nahi ja paayi. Order place nahi hua hai — admin ko bata diya hai.`, { important: true });
        },
      });
      // An approved discount the portal did not take: written again, as the
      // approver's own OK; he hears it once it is on (decideDiscount).
      pq.register('discountWrite', async (bot, item) => {
        const d = item.data;
        if (!discountSetup.find(d.requestId)) return; // decided or gone meanwhile
        const t = lang.for(item.chatId);
        const reply = (text) => pq.say(bot, item, text);
        await bot.decideDiscount({ chatId: item.chatId, from: d.from, body: 'OK ' + d.requestId, _fromQueue: true }, { requestId: d.requestId, yes: true }, reply, t);
      });
      // A CART THE PORTAL HAD NOT ANSWERED FOR (22 Oct, live, Ronak): its parts
      // asked again; once all are priced, the full cart goes to the chat.
      // Parts asked about while the portal was down (agent/tools/commerce).
      pq.register('partRecheck', require('../agent/tools/commerce').recheckParts);
      pq.register('cartRecheck', async (bot, item) => {
        const order = store.orders().find((o) => o.id === item.data.orderId);
        if (!order || order.status !== 'draft' || !orders.unchecked(order).length) return;
        const r = await orders.recheckUnchecked(order);
        if (r.still) {
          if (item.tries < 3) throw Object.assign(new Error('the portal has not answered for the parts yet'), { portalDown: true });
          store.log('portal-queue', `${order.id}: ${r.still} part(s) still not answered for — left for the next look at the cart`);
          return;
        }
        const staffChat = salesOrder.isSalesPerson(String(item.chatId).split('@')[0]);
        const pc = require('../core/partCard');
        const body = pc.render(order.lines, lang.for(item.chatId), { staff: staffChat });
        const who = (order.portalCustomer && order.portalCustomer.name) || '';
        const head = staffChat && who ? `🛒 *${who}* ka cart — sab parts ki details aa gayi:` : 'Aapke cart ke sab parts ki details aa gayi:';
        await pq.say(bot, item, `${head}

${body}

Order place karun?`);
      });
      pq.register('orderPunch', async (bot, item) => {
        const order = store.orders().find((o) => o.id === item.data.orderId);
        if (!order || order.soNumber) return;
        // NO DOUBLE PUNCH: the first try may have gone through with its answer lost.
        let soNumber = await portal.punchedAlready(order, item.at).catch(() => null);
        if (soNumber) {
          order.soNumber = soNumber;
          order.status = 'confirmed';
          store.save();
          store.log('portal-queue', `${order.id}: already on the portal as order ${soNumber} — not punched again`);
        }
        const t = lang.for(item.chatId);
        // A customer never hears of the portal (founder, 15 Oct).
        const staffChat = salesOrder.isSalesPerson(String(item.chatId).split('@')[0]);
        // NOT PLACED AFTER ALL: a queued order (out of the cart while it waited)
        // comes back as that customer's cart — set aside, as when another
        // customer is chosen, so the agent's work in hand is not touched; it is
        // their cart again when they choose that customer (staffOrders
        // use_customer). A customer's own chat with no cart open gets it back
        // as the cart.
        const backAsCart = () => {
          if (order.status !== 'queued') return;
          order.status = staffChat || orders.findDraft(order.chatId) ? 'parked' : 'draft';
          store.save();
        };
        if (!soNumber) {
          try {
            const res = await orders.confirm(order);
            soNumber = res && res.soNumber;
            // OUR OWN LOSS CHECK STOPPED IT (founder, 29 Oct, live, ORD-1487,
            // Bhimra Motors: the retry found the line below cost and the agent
            // heard "not placed — place karo again", with nothing sent for
            // approval). It goes for loss approval exactly as on a first punch;
            // the agent hears which parts, a customer only that it follows.
            if (!soNumber && res && res.loss) {
              await bot.requestOrderApproval(order, { loss: res.loss }).catch((e) => store.log('portal-queue', `${order.id}: loss approval not raised on the retry: ` + String((e && e.message) || e).slice(0, 120)));
              store.log('portal-queue', `${order.id}: below cost on the retry — sent for loss approval (${order.status})`);
              if (staffChat) {
                if (order.lossNoticeAt) return null; // the "🔻 Loss billing" notice is on its way (tellAgentLoss)
                const said = bot.lossSaid ? bot.lossSaid(order, t) : null;
                return pq.say(bot, item, said || `${order.id}: ${LOSS_PART(t, res.loss || order.lossDetail)}. ${LOSS_WAIT(t)} Approve hote hi order number yahin aayega.`);
              }
              return pq.say(bot, item, 'Aapka order ek aakhri check ke baad place hoga — order number yahin bhej denge.');
            }
          } catch (e) {
            if (e && e.portalDown) throw e; // the portal down again: stays queued
            // THE PORTAL ANSWERED AND SAID NO (founder, 29 Oct: "when it
            // restart bot send confirmation or rejection message"): its own
            // reason, in plain words — loss billing goes the loss way, as on a
            // first punch. Nothing is placed; the cart is kept.
            const who = (order.portalCustomer && order.portalCustomer.name) || '';
            if (e && e.code === 'LOSS_BILLING_DETECTED') {
              const loss = require('../core/lossPortal').lossFromRefusal(order, e);
              if (loss) order.lossDetail = { lines: loss.lines.map(({ raw, ...x }) => x), total: loss.total };
              if (loss && bot.lossGoesFirst(order)) {
                const asked = await bot.requestOrderApproval(order, { loss, refusal: e }).catch(() => 0);
                if (asked) return pq.say(bot, item, t('Your order goes through one final check now — you get the order number as soon as it is placed.', 'Aapka order ab ek final check se guzar raha hai — place hote hi order number yahin milega.'));
              }
              const lp = await require('../core/lossPortal').submit(bot, order, { loss, refusal: e }).catch(() => ({ sent: false }));
              if (lp.sent) {
                const said = bot.lossSaid ? bot.lossSaid(order, t) : null;
                return pq.say(bot, item, said || `${order.id}${who ? ' (' + who + ')' : ''}: ${LOSS_PART(t, loss || order.lossDetail)}. ${LOSS_WAIT(t)} Approve hote hi order number yahin aayega.`);
              }
            }
            order.punchRefused = { at: new Date().toISOString(), why: 'portal: ' + require('../core/portalWhy').portalWhy(e).en, by: 'queue retry' };
            backAsCart();
            store.log('portal-queue', `${order.id}: the portal refused it on the retry — ${String((e && e.message) || e).slice(0, 160)}`);
            const why = require('../core/portalWhy').portalWhy(e);
            // A customer's own order: the admins hear why, the customer only that the team will call.
            if (!staffChat) for (const p of require('../config').adminNumbers || []) await bot.transport.sendText(p, `⚠️ ${order.id}${who ? ' — ' + who : ''} (+${String(item.chatId).split('@')[0]}): the Dealer Portal is back but did not take this order — ${why.en}. The customer was told our team will call them.`).catch(() => null);
            return pq.say(
              bot,
              item,
              staffChat
                ? t(`❌ ${order.id}${who ? ' — ' + who : ''}: the Dealer Portal is back, but it did not take the order — ${why.en}. Nothing is placed; the cart is kept for ${who || 'this customer'} — choose them again, fix it and say "place karo".`, `❌ ${order.id}${who ? ' — ' + who : ''}: Dealer Portal wapas aa gaya, par order nahi liya — ${why.hi}. Kuch place nahi hua, ${who || 'is customer'} ka cart rakha hai — unhe dobara chun kar, theek karke "place karo" bhejiye.`)
                : `Aapka order abhi place nahi ho paya — hamari team aapse baat karegi. Cart rakha hai.`,
              { important: true },
            );
          }
        }
        if (!soNumber) {
          backAsCart();
          const whoNow = (order.portalCustomer && order.portalCustomer.name) || '';
          return pq.say(bot, item, staffChat ? t(`${order.id}: the Dealer Portal is back, but the order is not placed yet — the cart is kept for ${whoNow || 'this customer'}; choose them again and say "place karo".`, `${order.id}: Dealer Portal wapas aa gaya, par order abhi place nahi hua — ${whoNow || 'is customer'} ka cart rakha hai; unhe dobara chun kar "place karo" bhejiye.`) : `Aapka order abhi place nahi ho paya — cart rakha hai. Dobara "order kar do" bhejiye.`);
        }
        // The draft was agreed before it was queued: confirmed now, the confirmed SO follows.
        const who = (order.portalCustomer && order.portalCustomer.name) || '';
        const ap = await require('../core/cartDraft').afterPunch(bot, item.chatId, order, soNumber, { who, customer: !staffChat, phone: String(item.chatId).split('@')[0] });
        return pq.say(bot, item, ap.formSays);
      });
      // CONFIRM SO after the punch (core/cartDraft, core/soReview): only the ones
      // not confirmed yet, and one already confirmed on the portal counts.
      pq.register('confirmSO', async (bot, item) => {
        const d = item.data;
        const left = [];
        for (const id of d.ids || []) {
          const o = await portal.order(id).catch(() => null);
          if (o && String(o.do_status || '').toLowerCase() === 'confirmed') continue;
          const ours = store.orders().find((x) => String(x.soNumber || '').split(/[,\s]+/).includes(String(id))) || null;
          try {
            await portal.confirmSO(id, ours);
          } catch (e) {
            if (/already/i.test(String((e && e.message) || ''))) continue;
            left.push(id);
            d.ids = [...left, ...(d.ids || []).slice((d.ids || []).indexOf(id) + 1)];
            store.save();
            throw e; // stays queued with what is left
          }
        }
        const t = lang.for(item.chatId);
        const lbl = await require('../core/cartDraft').labelOf(item.data.all || d.ids || []);
        await pq.say(bot, item, d.customer ? `✅ Aapka order confirm ho gaya — ${lbl}. Allocation shuru.` : `✅ ${lbl} confirm ho gaya${d.who ? ' — ' + d.who : ''}. Allocation shuru.`);
        await require('../core/soReview')._sendPdfs(bot, item.chatId, { orderIds: item.data.all || d.ids || [], customerName: d.who || '' }, t, 'confirmed').catch(() => 0);
      });
      // CANCEL SO: one already cancelled on the portal counts.
      pq.register('cancelSO', async (bot, item) => {
        for (const id of [...(item.data.ids || [])]) {
          const o = await portal.order(id).catch(() => null);
          if (!(o && /cancel/i.test(String(o.status || '')))) {
            const ours = store.orders().find((x) => String(x.soNumber || '').split(/[,\s]+/).includes(String(id))) || null;
            await portal.cancelOrder(id, ours); // the portal down again: stays queued
          }
          item.data.ids = item.data.ids.filter((x) => x !== id);
          store.save();
        }
        await pq.say(bot, item, `SO ${(item.data.all || []).join(', ')} portal se cancel ho gaya.`);
      });
      // A NEW PART from the data-entry desk (core/partApprovals).
      pq.register('partCreate', async (bot, item) => {
        await require('../core/partApprovals')._createQueued(bot, item);
      });
      // A loss order still waiting with no request and no job left for it
      // (24 Oct, live, ORD-1394: the queue gave up after three refusals) is
      // tried once more on start, its reason now logged.
      for (const o of store.orders().filter((x) => x.status === 'lossQueued')) {
        if (!pq.list().some((x) => x.key === 'loss:' + o.id)) pq.add({ kind: 'lossSubmit', key: 'loss:' + o.id, chatId: o.chatId || null, label: o.id, data: { orderId: o.id } });
      }
      // A punch the portal broke on: asked again once it works (core/punchAsk).
      require('../core/punchAsk').register(pq);
      pq.start(this);
      // Dispatched and delivered, told to the customer by itself (core/orderUpdates).
      require('../core/orderUpdates').start(this);
      // A payment finance approved on the Dealer Portal, told to the group / customer and agent (core/portalPayments).
      require('../core/portalPayments').start(this);
      // A customer group Whapi would not make is tried again by itself (core/customerGroup, 20 Nov).
      require('../core/customerGroup').start(this);
      // Every dealer customer in their own group: linked, or made, 15 a day (core/autoGroup, 15 Dec).
      require('../core/autoGroup').start(this);
      // Priority customers: their orders and hand-offs told to the admins (core/priorityCustomers, 17 Dec).
      require('../core/priorityCustomers').start(this);
      // Long memory: finished conversations written down as episodes, and each customer's profile (core/memory, 17 Dec).
      require('../core/memory').start();
    }
    // A cheque an agent sent: looked for on the portal while accounts enter it.
    this.startChequeSubWatch();
    // Customers' secondary numbers (core/pocBook), from the database, before the first message.
    require('../core/pocBook').ready().catch(() => false);
    await this.transport.start();
  }

  // Who the sender is lives in pipeline/route. These stay on the bot because
  // escalation (inquiryOnly) and the tests (isStaff) ask the bot directly.
  listensTo(m) {
    return route.listensTo(m);
  }

  // WHAT THE HISTORY SUGGESTS THIS IS ABOUT — and nothing more.
  //
  // Years of exported chats tell us what a dealer calls a part ("barek oil
  // cap", "wiper bottel") and which part number our people gave them. They do
  // NOT tell us what is in stock today: an example saying "4 pcs hai" is from
  // June and its numbers are stripped before storage (core/history/extract,
  // responsePattern).
  //
  // So history is allowed to do exactly one thing here: name the part. The
  // portal then answers for it, through the same availability path as every
  // other line, and the customer hears today's answer.
  //
  // -> true when the customer has been answered, false to carry on to a person
  async historyPart(m, text, reply) {
    const history = require('../core/history');
    if (!history.enabled()) return null;
    let matches = [];
    try {
      matches = await history.similar(text, {
        customerId: store.normPhone(m.from),
        agentId: this.inquiryOnly(store.normPhone(m.from), m.chatId) ? store.normPhone(m.from) : null,
      });
    } catch (err) {
      store.log(this.key, 'history lookup failed: ' + String((err && err.message) || err).slice(0, 80));
      return null;
    }
    const withPart = matches.find((x) => x.partNo);
    if (!withPart) return null;

    const availability = require('../core/availability');
    let line = null;
    try {
      const resolved = await availability.resolve([{ item: withPart.partNo, qty: 1 }]);
      line = resolved && resolved[0];
    } catch (err) {
      store.log(this.key, 'history part could not be priced: ' + String((err && err.message) || err).slice(0, 80));
      return null;
    }
    // The portal does not recognise it either. History was a lead, not a fact,
    // and a lead that does not check out goes to a person like anything else.
    if (!line || line.source === 'unknown' || line.source === 'unidentified') return null;

    store.log(
      this.key,
      `history example #${withPart.id} (${withPart.similarity.toFixed(2)}) suggested ${withPart.partNo} - portal answered`,
    );
    // The phrase is now worth keeping in the bot's own store, so the next
    // customer does not need the history lookup at all.
    knowledge.learnAlias(text.slice(0, 80), line.partNo || withPart.partNo, 'historical_chat');
    await reply(availability.describe(line, m.chatId));
    return true;
  }

  inquiryOnly(phone, chatId) {
    return route.inquiryOnly(phone, chatId);
  }

  isStaff(phone) {
    return route.isStaff(phone);
  }

  async handleMessage(m) {
    // Someone is talking in a group with a cart waiting: the count starts again (core/cartNudge).
    // The customer's side wrote (not our staff, not a reaction): their message waits for our answer, and no reminder
    // goes until we give one (founder, 7 Dec, "Fix 1–4").
    if (m && m.whapiGroup && !m._resumed) {
      const gcn = require('../core/groupCustomer');
      const customerSide = Boolean((m.body || m.hasMedia) && !m.reaction && !this.isOperator(m) && !gcn.isStaffNumber(m.from) && !gcn.neverReply(m.from));
      require('../core/cartNudge').touch(m.chatId, m.body, Date.now(), { customer: customerSide });
    }
    // Still writing: the enquiry's summaries wait for the quiet (core/enquirySession).
    if (m && m.chatId && !m._resumed) require('../core/enquirySession').touch(m.chatId);
    // An Approve / Reject in the collection group (integrations/whapi takes
    // only those from it): decided here, by whoever in it tapped or wrote it.
    if (m.collectionGroup) return require('../core/takeover').asCollection(() => this.collectionDecision(m));
    // THE SALES INVOICE GROUP: bills only, the bot reads nothing there (core/invoiceGroup.isIt, 21 Dec).
    if (m && m.chatId && require('../core/invoiceGroup').isIt(m.chatId)) {
      store.log(this.key, `${m.chatId}: Sales Invoice group — bills only, no reply`);
      return;
    }
    // A GROUP A PERSON HAS TAKEN OVER (wa/transport): only its payment work goes
    // on (founder, 2 Nov); anything else stays held for the handover.
    if (m._collectionOnly) {
      const takeover = require('../core/takeover');
      return takeover.asCollection(async () => {
        await this.groupPaymentPhoto(m);
        if (m._paymentHandled) takeover.unhold(m);
        return true;
      });
    }
    // For the bot at all? A chat it listens to, not one of our own numbers,
    // not a Cartrends person talking in a group (pipeline/route).
    if (!route.forBot(m)) return false;

    // A CUSTOMER IN A GROUP gets a conversation of their own (founder, 29
    // Sep): their cart, their account form, the agent's memory of them — never
    // the group's, shared with every other customer in it. The reply is still
    // posted in the group (core/groupChat). Staff in a group keep the group's
    // own chat, as before.
    // A WHAPI GROUP IS ONE CUSTOMER (core/groupCustomer, founder, 28 Oct): the
    // customer, their POCs and our staff share the group's one conversation
    // and cart. Staff are heard only when they write to the bot; the group's
    // customer is linked by itself, or by a staff member naming them.
    if (m.whapiGroup && !m._desk) {
      const gc = require('../core/groupCustomer');
      // FIX 1 (founder, 29 Oct, group review): a group with no customer in it -
      // our staff's own groups, a vendor's - hears the bot only when someone
      // calls it ("bot", "@bot"). The groups in WHAPI_GROUP_ID are answered in full.
      const listedGroup = require('../integrations/whapi').listed(m.whapiGroup);
      // A voice note is judged by what it says, like typed words: read once, here
      // (kept on the message, so the media path does not pay again).
      const isVoiceNote = Boolean(m.hasMedia && ['ptt', 'audio'].includes(m.mediaType) && m.mediaBase64);
      if (isVoiceNote && m._transcript === undefined) m._transcript = (await speech.transcribe(m.mediaBase64, m.mediaMime).catch(() => null)) || null;
      const words = (isVoiceNote && m._transcript) || m.body;
      const quiet = (why, role) => {
        store.log(this.key, `${m.chatId}: ${why} — no reply`);
        conversation.record(m.chatId, role, String(words || ''), m.profileName || m.from);
        return true;
      };
      // AN AGENT'S NUMBER IS NEVER THE CUSTOMER (founder, 7 Dec, SAI CAR DECOR: Himanshu's old …9429 posted part
      // photos and was answered as the customer). An old agent number, or one on NEVER_REPLY_NUMBERS, gets nothing;
      // any other agent number is our staff here, not the customer.
      if (gc.neverReply(m.from)) return quiet(`${m.from} is an old agent number (never answered in a group)`, 'admin');
      // In the groups of several different customers: one of our people, even on no list (core/groupMembers).
      const manyGroups = !this.isOperator(m) && !gc.isStaffNumber(m.from) && (await require('../core/groupMembers').inManyCustomerGroups(m.from).catch(() => false));
      if (manyGroups) store.log(this.key, `${m.chatId}: ${m.from} is in the groups of several customers — taken as our team`);
      const ours = this.isOperator(m) || gc.isStaffNumber(m.from) || manyGroups;
      // A REACTION (founder, 2 Nov, Kalra Motors): only a customer's, on what the bot wrote;
      // or anyone's answer to the question about their own payment.
      if (m.reaction) {
        if ((await this.groupPaymentPhoto(m)) === true) return true;
        const on = quotedMsg(m.chatId, m.reaction.messageId);
        if (!on || on.dir !== 'us' || ours) {
          store.log(this.key, `${m.chatId}: ${m.from} reacted ${m.reaction.emoji} — not a customer on our message, no reply`);
          return true;
        }
      }
      // A PAYMENT PHOTO, IN ANY GROUP, FROM ANYONE (core/groupPayment; founder, 2
      // Nov). A staff photo in a group that is not one customer's (founder, 31
      // Oct: "if it has part info then search about part ... if its random image
      // bot not react"): a part is searched as if they had asked, anything else
      // gets nothing.
      // THE CREDIT NOTE GROUP (core/cnGroup; founder, 11 Nov): requests are only there now, so "done CNR-0007 <CN
      // number>" is read there, from any member; the agent and the customer are told as before.
      if (require('../core/cnGroup').isTheGroup(m.chatId)) {
        const cnId = creditNotes.idIn(m.body);
        const cnSaid = cnId ? creditNotes.readDecision(m.body) : null;
        const cnReq = cnSaid && cnSaid.kind === 'done' ? creditNotes.get(cnId) : null;
        if (cnReq) {
          const said = async (x) => {
            const id = await this.transport.sendToChat(m.chatId, x);
            this.recordOutgoing(m.chatId, id, x);
            return true;
          };
          return this.decideCreditNote(cnReq, cnSaid, store.normPhone(m.from), said, lang.for(m.chatId), { inGroup: true });
        }
      }
      const staffPhoto = await this.groupPaymentPhoto(m);
      if (staffPhoto === true) return true;
      // A STAFF PARTS PHOTO WITH WORDS ON IT is read like any staff message: is it for the bot, or for the customer or a
      // colleague? (founder, 17 Dec: "check orix group why bot reply on agent alam"; live, Orix 🤝 Cartrends: Alam's parts
      // page with "Front Skid plate plz verify" — asking the customer to confirm the part — got stock for 10 part numbers.)
      // Without words, or with no model to read them, it is searched as before (founder, 13 Nov).
      const photoWords = staffPhoto === 'part' && String(m.body || '').trim() && (require('../core/ai').modelAvailable() || require('../core/ai')._stubbed());
      const partPhoto = staffPhoto === 'part' && !photoWords;
      // Staff's next line just after the bot answered may be for it (founder, 5 Nov; live, Tata Mahindra
      // group: a photo, then "6 pcs", got no reply). The model reads it below, as in any group.
      const lastSaid = conversation.turns(m.chatId).slice(-1)[0];
      const afterBot = Boolean(lastSaid && lastSaid.role === 'us' && Date.now() - (lastSaid.at || 0) < 10 * 60 * 1000);
      // A GROUP NOBODY LINKED: its customer looked for among its members (core/groupMembers, 24 Nov; live,
      // CARTRENDS🤝NOIDA BUMPER REPAIR: the customer's own number was in it, and Roshan Mishra's lists went unanswered).
      if (!gc.get(m.chatId) && /@whapi$/.test(String(m.chatId || ''))) {
        await require('../core/groupMembers').linkByMembers(m.chatId).catch((e) => store.log(this.key, `${m.chatId}: linking by members failed: ` + String((e && e.message) || e).slice(0, 100)));
      }
      if (!partPhoto && !afterBot && ours && !gc.get(m.chatId) && !listedGroup && !salesOrder.activeCustomer(m.chatId) && !gc.addressedToBot(words)) return quiet(`staff ${m.from} in a group with no customer, not calling the bot`, 'admin');
      if (ours) {
        // Our team is talking here: the cart reminders wait (core/teamActive).
        require('../core/teamActive').note(m.chatId);
        // A PHOTO OR A MESSAGE THAT TAGS A COLLEAGUE OR THE CUSTOMER is for them (founder, 11 Nov; live, Car Shoppe,
        // 11:47: Ronak's photo with "@… Sir please check bill kar de avl item ka" got "Photo se aapka order: 8 parts").
        if (gc.tagsSomeoneElse(words)) {
          store.log(this.key, `${m.chatId}: staff ${m.from} tagged someone else, not the bot — no reply`);
          conversation.record(m.chatId, 'admin', String(words || ''), m.profileName || m.from);
          return true;
        }
        // OUR OWN WORDS, PASTED FOR THE CUSTOMER (founder, 12 Dec; live 11 Dec, Vinod Automobile Reg group: Seema pasted
        // the cart the bot had given her in her own chat, and the bot answered it with the customer card and the part
        // again). A staff message that is a copy of what the bot sent that person in the last 6 hours is her answer to
        // the customer, never a request.
        const flat = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const pasted = flat(words);
        if (!partPhoto && pasted.length >= 40) {
          const own = conversation.turns(store.normPhone(m.from) + '@cloud').filter((x) => x.role === 'us' && Date.now() - (x.at || 0) < 6 * 60 * 60 * 1000);
          const head = pasted.slice(0, 120);
          if (own.some((x) => { const t = flat(x.text); return t.length >= 40 && (t.includes(head) || pasted.includes(t.slice(0, 120))); })) {
            store.log(this.key, `${m.chatId}: staff ${m.from} pasted what the bot sent them, for the customer — no reply`);
            conversation.record(m.chatId, 'admin', String(words || ''), m.profileName || m.from);
            return true;
          }
        }
        const lastBot = [...conversation.turns(m.chatId)].reverse().find((x) => x.role === 'us');
        if (!partPhoto && !(await gc.forBot(photoWords ? `[sent with a photo of a parts list or parts page] ${words}` : words, lastBot && lastBot.text, require('../core/groupContext').recentLines(m.chatId, words).join(' | ')))) {
          store.log(this.key, `${m.chatId}: staff ${m.from} talking in the group, not to the bot — no reply`);
          conversation.record(m.chatId, 'admin', String(words || ''), m.profileName || m.from);
          return true;
        }
        if (gc.get(m.chatId)) salesOrder.activate(m.chatId, gc.get(m.chatId));
      } else if (!gc.get(m.chatId)) {
        const who = await customers.resolve(m.from).catch(() => null);
        if (who && who.found) gc.set(m.chatId, who, null, m.from);
      } else if (!gc.get(m.chatId).phone) {
        const who = await customers.resolve(m.from).catch(() => null);
        if (who && who.found && Number(who.buyerId) === Number(gc.get(m.chatId).buyerId)) gc.notePhone(m.chatId, m.from);
      }
      // Their no to an advance order on its way (core/advanceNo), before they are taken to be
      // talking to a person (live, 3 Nov: N Kalra's "No, Leave" under "Advance mein book ho gaya").
      if (!ours && (!m.hasMedia || isVoiceNote) && (await require('../core/advanceNo').read(this, m, words))) {
        conversation.record(m.chatId, 'customer', String(words || ''), m.profileName || m.from);
        return true;
      }
      if (!ours && !listedGroup) {
        // Still no customer: a vendor, or someone with no account - not called by name, not answered.
        if (!gc.get(m.chatId) && !gc.addressedToBot(words)) return quiet(`${m.from} in a group with no customer account, not calling the bot`, 'customer');
        // FIX 2 (founder, 29 Oct, group review): the customer talking to one of our
        // people - an @mention, a nudge, an "ok" or "thanks" to them - gets no reply.
        const lastBot = [...conversation.turns(m.chatId)].reverse().find((x) => x.role === 'us');
        const recent = require('../core/groupContext').block(m.chatId, String(words || ''));
        const lastTurn = conversation.turns(m.chatId).slice(-1)[0];
        const justAfterBot = Boolean(lastTurn && lastTurn.role === 'us' && Date.now() - (lastTurn.at || 0) < 10 * 60 * 1000);
        // Read as for a person. If nobody takes it up, the bot looks again after the quiet time (core/convo/live, `waiting`).
        // A GREETING ALONE IS THE BOT'S (founder, 28 Nov: "check chawala motor group by bot response on that group";
        // live, Chawla Motors X Cartrends, a day-old group: the customer's "Hi" was read as for a person, closed half an
        // hour later as "not waiting on us", and answered by hand two hours on). Unless our team wrote here in the last
        // hour (core/teamActive): then the hello is to them.
        const teamHere = require('../core/teamActive').active(m.chatId) || conversation.turns(m.chatId).some((x) => x.role === 'admin' && Date.now() - (x.at || 0) < require('../core/teamActive').activeMs());
        const greeting = !m.hasMedia && agent.isGreetingOnly(words) && !teamHere;
        if (greeting) store.log(this.key, `${m.chatId}: ${m.from} greeted the group, nobody from us here in the last hour — the bot answers`);
        // OUR TEAM IS TALKING WITH THEM (founder, 1 Dec: "check car shoppe group why bot reply when sales team
        // messageing"; live, Car Shoppe, 10:41–10:43 IST: after "Kindly share your fresh order @…", "checking sir" and a
        // colleague tagged, the bot answered the customer's "ॐ साईं राम जी", "has it been invoiced" and "kitna payment
        // bacha hai"). Our person wrote here in the last 15 minutes and the bot has not spoken since: the customer is
        // answering them. Kept for later (core/convo/live `waiting`): if nobody takes it up, the bot looks again.
        const teamAt = require('../core/teamActive').lastAt(m.chatId);
        const teamTalking = !m._resumed && teamAt > 0 && Date.now() - teamAt < TEAM_TALKING_MS() && teamAt > ((lastBot && lastBot.at) || 0);
        if (teamTalking && (!m.hasMedia || (isVoiceNote && m._transcript))) {
          await require('../core/convo/live').holdForLater(m, words);
          return quiet(`${m.from} answering our team (wrote ${Math.round((Date.now() - teamAt) / 60000)} min ago), not the bot`, 'customer');
        }
        if (!greeting && !m._resumed && (!m.hasMedia || (isVoiceNote && m._transcript)) && !(await gc.customerForBot(words, lastBot && lastBot.text, recent, { justAfterBot }))) {
          await require('../core/convo/live').holdForLater(m, words);
          return quiet(`${m.from} talking to a person in the group, not to the bot`, 'customer');
        }
      }
    }
    if (m.isGroup && !m.groupId && !this.isOperator(m) && !m.whapiGroup) {
      m.groupId = m.chatId;
      m.chatId = require('../core/groupChat').memberKey(m.chatId, store.normPhone(m.from));
      require('../core/groupChat').noteName(m.chatId, m.profileName);
    }

    // m._desk: the STAFF AGENT (agent/staff) driving the desk. The message is
    // its instruction, not the staff member's words: nothing about it is
    // recorded, no typing is shown, the chat's language is not re-read from
    // it, and every reply goes to m._capture for the agent to read instead of
    // to WhatsApp.
    const viaAgent = Boolean(m._desk);

    // They wrote, so their 24h window is open: an approval sent to them in
    // the next day goes as plain text, with no template in front of it.
    if (!m.isGroup && !viaAgent) escalation.noteInbound(m.from);
    // Everything kept while their chat was closed goes now, before the answer (core/heldMessages; founder, 30 Nov:
    // "only he send hi then bot send all msg which is in queue").
    if (!m.isGroup && !viaAgent && this.transport.mode === 'CLOUD') await require('../core/heldMessages').flush(this.transport, m.from).catch((e) => store.log(this.key, 'kept messages not sent: ' + String((e && e.message) || e).slice(0, 100)));
    // The Python port's first checkpoint: the steps below act on what is held
    // for this number, and Python stops at the first that does (wa/pyTrace).
    require('../wa/pyTrace').mark('prologue.held');
    // A queued job's small result, kept while their window was shut (core/portalQueue).
    if (!m.isGroup && !viaAgent) require('../core/portalQueue').deliverHeld(this, m.chatId, m.from).catch(() => 0);
    // A field agent's beat kept while their window was shut (core/beatRoute): it goes first.
    if (!m.isGroup && !viaAgent) await require('../core/beatRoute').deliverHeld(this, m.chatId, m.from).catch(() => false);
    // An agent's day summary of order updates kept while their window was shut (core/orderUpdates).
    if (!m.isGroup && !viaAgent) await require('../core/orderUpdates').deliverHeld(this, m.chatId, m.from).catch(() => false);
    // An SO or bill PDF kept for a customer or agent while their window was shut (core/customerDocs).
    if (!m.isGroup && !viaAgent) await require('../core/customerDocs').deliverHeld(this, m.chatId, m.from).catch(() => 0);
    // A customer with an enquiry out writing again: noted, and their agent told.
    if (!m.isGroup && !viaAgent && !m.sensibotGroup && !require('../core/staffDirectory').whoIsSync(m.from).staff) require('../core/enquiries').customerWrote(this, m).catch(() => {});
    // An approver writing opens their window: whatever never reached them goes
    // now, before their message is read (their "OK WA-…" can then follow).
    if (!m.isGroup && !viaAgent) await this.resendUndelivered(m).catch(() => 0);
    // AFTER his message is answered, not in the middle of it (15 Oct, live:
    // Prateek Sir's answer to #241 had WA-MV8D51SN's reminder land between it
    // and its "✅ done"). What is still open is read when it goes.
    if (!m.isGroup && !viaAgent) this.afterReply(m.chatId, () => this.resendPendingNextDay(m).catch(() => 0));
    // Prateek Sir's Done / Reject on an order over the credit limit (core/creditException).
    const crx = !viaAgent && !m.isGroup ? await require('../core/creditException').decide(this, m).catch(() => null) : null;
    if (crx) {
      await this.transport.sendText(m.from, crx).catch(() => null);
      return true;
    }
    // Prateek Sir's OK / NO on a loss billing or discount request raised on the Dealer Portal (core/portalApprovals).
    const pa = !viaAgent && !m.isGroup ? await require('../core/portalApprovals').decide(this, m).catch((e) => (store.log(this.key, 'portal approval reply failed: ' + String((e && e.message) || e).slice(0, 120)), null)) : null;
    if (pa) {
      await this.transport.sendText(m.from, pa).catch(() => null);
      return true;
    }
    // Shubham Maurya's tap on a lesson's Approve / Reject (core/learning).
    const lessonTap = !viaAgent && require('../core/learning').buttonDecision(m);
    if (lessonTap) {
      await this.transport.sendText(m.from, lessonTap).catch(() => null);
      return true;
    }
    if (!m.isGroup && !viaAgent) await this.deliverQueuedNotices(m).catch(() => 0);
    // An MRP report that may not have reached this team member, or a "fixed"
    // that may not have reached the person who reported it: sent now.
    if (!m.isGroup && !viaAgent) await this.deliverQueuedMrp(m).catch(() => 0);
    if (!m.isGroup && !viaAgent) await this.deliverQueuedCreditNotes(m).catch(() => 0);
    if (!m.isGroup && !viaAgent) await this.deliverQueuedCheques(m).catch(() => 0);
    // An agent's own day-end pendency that WhatsApp would not deliver last
    // evening (their window was shut): sent now, the same day only.
    if (!m.isGroup && !viaAgent) {
      const digest = require('../core/pendency').takeQueued(m.from);
      if (digest) await this.transport.sendText(m.from, digest).catch(() => null);
    }

    // Whatever recording the last message left behind is finished with. A
    // voice note's clip is held only for as long as its own words are being
    // handled (core/voiceNote), so a question raised two messages later never
    // arrives with somebody else's audio underneath it.
    voiceNote.clear(m.chatId);

    // Blue-tick their message and show "typing..." straight away, before the
    // portal call, the vision read or anything else that takes a second. The
    // customer sees the same thing they would from a person at the counter:
    // read, and someone is writing. Never awaited — a failed indicator must
    // not delay the actual reply.
    if (this.transport.sendTyping && m.id && !viaAgent) {
      Promise.resolve(this.transport.sendTyping(m.id)).catch(() => {});
    }

    // Which language does THIS customer write in? Read from the message they
    // just sent (a caption counts), remembered per chat, and used by every
    // reply below. A bare "16510M65L10 10" says nothing either way, so the
    // language they last showed us stands.
    // Not from an answer to the account form: "Hardware and electrical", a
    // name, an email are data, not a language (5 Oct, live, Nirmal: "and"
    // turned his chat to English, and every reply after it was English).
    if (!viaAgent && !customerCreate.pending(m.chatId)) lang.note(m.chatId, m.body || '', { staff: salesOrder.isSalesPerson(m.from) || Boolean(customerCreate.agentName(m.from)) });
    // WHAT THEY DID, as a fact (core/behavior): text / photo / voice, the
    // language, a price, stock, discount or person asked for. Staff are not.
    if (!viaAgent && !m._resumed) {
      try {
        require('../core/behavior').message(m);
      } catch (_) {
        /* a record, never a gate */
      }
    }
    const t = lang.for(m.chatId);

    // OUR OWN WORDS, SENT BACK TO US.
    //
    // 23 Sep: the bot listed sixty wiper blades, the customer forwarded that
    // list straight back, and the bot read its own message as an order and
    // put two of them in the cart. Whatever they meant by forwarding it, they
    // did not type it, and it is not an instruction.
    //
    // Only a WHOLE message of ours counts. Quoting one line to choose it —
    // "1. CTWBSI26P-24INCH" — is how a customer picks from a list, and that
    // has to keep working.
    if (!viaAgent && isOurOwnMessageBack(m.chatId, m.body)) {
      store.log(this.key, `ignored an echo of our own message from ${m.from}`);
      return true;
    }

    // Both sides of the thread are remembered, so "pakka?" and "This also"
    // mean something on the next message instead of arriving out of nowhere.
    // Said as what it was — "(photo) 3pise", "(reacted 👍)", "(edited a message)
    // 25 pcs" — not as bare words, so a caption is never mistaken for a typed
    // message later on. `receivedAt` marks where this message sits in that
    // record, so the agent's catch-up can leave it out (it is being answered).
    // A message held during a human takeover (core/takeover), answered at the
    // handover: it is in the record already, from when it came in.
    m.receivedAt = m._resumed && m._heldAt ? m._heldAt : Date.now();
    if (!viaAgent && !m._resumed) {
      conversation.record(m.chatId, 'customer', incoming.forLog(m));
      rememberMsg(m.chatId, m.id, 'customer', m.body || '');
    }

    // They carried on talking, so the "send me a part number" nudge is no
    // longer wanted — whatever they said next IS the conversation.
    cancelNudge(m.chatId);
    cancelConfirmNudge(m.chatId);
    // The Python port's checkpoint: what this message did up to here is
    // compared in full in shadow (wa/pyTrace); a no-op otherwise.
    require('../wa/pyTrace').mark('prologue.end');

    // Style for THIS customer — length, honorifics, emoji, their word for
    // "pcs". Never the facts: polish() throws its own work away if a digit or
    // a part number moved. See core/profiles.js.
    const say = (text) => profiles.polish(m.from, text);

    const reply = async (text) => {
      // The staff agent reads the desk's reply and writes its own.
      if (viaAgent && typeof m._capture === 'function') {
        m._capture(text);
        return true;
      }
      const out = say(text);
      const sentId = await this.transport.sendToChat(m.chatId, out);
      conversation.record(m.chatId, 'us', out);
      rememberMsg(m.chatId, sentId, 'us', out);
      return true;
    };

    // A yes/no to an ETA offer (core/advanceOrders) - customer or salesman -
    // is taken before anything else reads it.
    // AN AGENT'S ANSWER ON A CUSTOMER ENQUIRY (core/enquiries): "Main le raha
    // hoon", "Kisi aur ko do", a name to pass it to, or what happened after he
    // spoke to the customer — tapped, swiped onto it, ENQ-… named, or under
    // the question we asked last.
    if (!viaAgent && !m.isGroup && (await require('../core/enquiries').agentReply(this, m, reply, { lastOurs: lastOursId(m.chatId) }))) return true;
    // A MESSAGE THAT WAITED FOR OUR PERSON IS NOT A YES (founder, 6 Nov; live, Samrat Motors, order 3501:
    // "Okk, Tbhi kh rha hu" — agreeing with our team to wait — was replayed 30 minutes later and read as a
    // yes to the bot's advance order question of 09:52). No question of ours is answered by it here.
    const late = Boolean(m._resumed);
    if (!late && (await this.answerEtaOffer(m, reply, t))) return true;
    // Their yes/no to "supplier ke paas sirf N hain — N ka book karun?" (core/vendorShort).
    if (!late && !m.isGroup && (await this.answerVendorShort(m, reply, t))) return true;
    // Their yes/no to "ETA order?" (core/etaConsent).
    if (!viaAgent && !late && (await this.answerEtaConsent(m, reply, t))) return true;
    // A sales agent's picks for the parts the bot could not confirm (core/agentPick).
    if (!viaAgent && !late && (await this.answerAgentPick(m, reply, t))) return true;
    // Their yes/no to "purchase se pata karun?" after an inquiry (core/etaInquiry).
    if (!viaAgent && !late && (await this.answerEtaInquiry(m, reply, t))) return true;
    // Their no to an advance order on its way (a group's was read before the group's checks).
    if (!viaAgent && !m.isGroup && !this.isOperator(m) && !m.hasMedia && (await require('../core/advanceNo').read(this, m, m.body))) return true;

    // THE PORTAL WORKS AGAIN, AND THEY WERE ASKED (core/punchAsk): "haan" punches that order, "nahi" keeps it. Read
    // before a cart "no" and before an old draft SO's review, which would take the same words for their own question.
    if (!viaAgent && !m.hasMedia) {
      const pa = require('../core/punchAsk').waiting(m.chatId);
      const said = pa ? require('../core/punchAsk').answerOf(m.body) : null;
      if (said === 'yes') return this.punchAsked(m, pa.orderId, reply, t);
      if (said === 'no') {
        require('../core/punchAsk').done(m.chatId);
        return reply(t(`Okay — ${pa.orderId} stays saved, not punched.`, `Theek hai — ${pa.orderId} save rahega, punch nahi kiya.`));
      }
    }

    // A plain no to "Order punch kar dun?": the cart is emptied here, not left to the model (core/cartNo).
    if (!viaAgent && !m.hasMedia) {
      const emptied = require('../core/cartNo').read(m.chatId, m.body);
      if (emptied) return reply(emptied);
    }

    // A WRONG MRP (founder, 3 Oct): reported by a customer or our own sales
    // team, sent to the MRP team to check and fix, and closed by their
    // "MRP-0007 done". Read here, above both the customer agent and the staff
    // agent, so neither can answer "MRP sahi hai" for something only a person
    // holding the box can check.
    if (!viaAgent && (await this.handleMrp(m, reply, t))) return true;

    // CREDIT DAYS ARE ALWAYS 1 (founder, 7 Oct): asked by a customer or by our
    // staff, the answer is the same and comes from here, never the model. Not
    // while the account form is open — its answers are data.
    if (!customerCreate.pending(m.chatId) && require('../core/creditTerms').isCreditDaysAsk(m.body)) {
      const staffAsk = this.isOperator(m) || salesOrder.isSalesPerson(m.from) || Boolean(customerCreate.agentName(m.from));
      store.log(this.key, `${m.from}: asked about credit days ("${String(m.body).slice(0, 60)}") — always 1, cannot be changed`);
      return reply(require('../core/creditTerms').answer(t, { staff: staffAsk }));
    }

    // A CREDIT NOTE an agent asks for (founder, 3 Oct): the agent's short
    // form, and Prateek Sir's / Arun Sir's / the accounts team's answers.
    // (Via the staff agent too: it passes the agent's words to the desk.)
    if (await this.handleCreditNote(m, reply, t)) return true;

    // A CHEQUE an agent photographs for a customer (founder, 5 Oct): to
    // accounts, and — once the PDC is on the portal — back to the agent and
    // the customer, with the order that waited on it.
    if (await this.handleChequeSubmission(m, reply, t)) return true;

    // "OK" / "nahi" to an order sent to them for confirmation (founder, 7 Oct).
    if (await this.handleOrderSelfConfirm(m, reply, t)) return true;

    // A TEZ EXPERT SAYING A NEW CUSTOMER IS MADE ON TEZ ERP (founder, 6 Oct).
    if (await this.handleTezDone(m, reply, t)) return true;

    // CUSTOMERS TALK TO THE AGENT — AND ONLY TO THE AGENT.
    //
    // Every word a customer reads is written by the model, from what its tools
    // return. There is no template path for them any more: a photo, a voice
    // note, an order list, a number plate, an account form, a greeting — all
    // of it reaches the agent as facts, and the agent writes the reply. The
    // agent's words go out as it wrote them, without the style post-processing
    // (profiles.polish) the templates were run through.
    //
    // EVERYTHING BELOW THIS LINE IS STAFF TOOLING: admins, the helper, the
    // Sales Heads approving accounts, salesmen punching orders for a customer,
    // the sales team asking on a customer's behalf. Those are commands with
    // powers — ledgers, approvals, any customer's orders — that the customer's
    // agent must never have, and they stay exactly as they were.
    // AN ANSWER TO "KAUNSA PART?" — a list's lines with several matches,
    // asked one by one (core/choiceQueue), customer or staff alike: "1",
    // "2nd", a part number, "skip", "sab 1st". Anything else goes on as usual.
    if (choiceQueue.get(m.chatId) && !m.hasMedia) {
      const said = String(m.body || '').trim();
      const answer = choiceQueue.read(m.chatId, said);
      if (answer) return this.answerChoice(m, answer, reply, t);
    }

    if (!this.isOperator(m)) {
      const asWritten = async (text) => {
        const sentId = await this.transport.sendToChat(m.chatId, text);
        conversation.record(m.chatId, 'us', text);
        rememberMsg(m.chatId, sentId, 'us', text);
        return true;
      };
      // DISCOUNTS ARE SET UP BY THE SALES TEAM, not by customers (founder,
      // 25 Sep). A customer asking for one is answered by the agent, which
      // passes it to a person; a setup left open from before is dropped.
      if (discountSetup.pending(m.chatId)) discountSetup.cancel(m.chatId);
      return this.answerCustomer(m, asWritten, t);
    }

    // A STAFF MEMBER SAYING HI STARTS CLEAN (founder, 30 Sep: "if any agent
    // working on any customer work but he need to do work for other customer
    // then when agent say hi then context refresh start with no previous
    // context"). Live, Ujjwal: after "Hii", "Ledger" and "I want to Ledger of
    // customer" still sent ujjwal test 1's ledger.
    // A message that OPENS with a greeting does too (16 Oct, live, Jagdish:
    // "Hi Naya customer" kept the old discount question, which then took his
    // "Skip"); the rest of it is handled as usual, from a clean start.
    if (!m._desk && !m.hasMedia && !m._fresh && this.isOperator(m) && (agent.isGreetingOnly(m.body) || agent.isGreetingOnly(String(m.body || '').trim().split(/\s+/)[0]))) {
      m._fresh = this.freshStaffStart(m.chatId);
    }

    // AN ANSWER THAT ARRIVED TOO LATE (3 Oct, live, Arun Sir: "Retailer",
    // forty hours after the form had asked him for the business type). The
    // form was long swept away, so the word reached the staff agent, which
    // answered "Account ban gaya hai sir" — for an account that was never
    // created and a customer still not on the portal. The truth is said here,
    // ABOVE the staff agent, because it is the agent that would otherwise
    // guess; and once only, so no later message is answered about a dead form.
    const lapsedForm = customerCreate.lapsedFor(m.chatId);
    if (lapsedForm && !m.hasMedia) {
      const late = String(m.body || '').trim();
      const words = late.split(/\s+/).filter(Boolean).length;
      // Either they are told now, or they have plainly moved on to other work
      // and must never be told — so the note goes either way.
      customerCreate.forgetLapsed(m.chatId);
      const looksLikeAnAnswer =
        late && words <= 3 && !ai.partNumberIn(late) && !agent.isGreetingOnly(late) && !/\b(ORD|DSC|WA|SO)-[A-Z0-9]{3,}\b/i.test(late);
      if (looksLikeAnAnswer) {
        const firm = lapsedForm.name || null;
        store.log(this.key, `${m.from}: "${late.slice(0, 40)}" answered an account form that had run out of time (${firm || 'unnamed'}) — told so, never confirmed`);
        return reply(
          t(
            `Sorry — that account form had already timed out, so ${firm || 'the account'} was NOT created and is not on our system. Shall I start it again? It only takes a minute.`,
            `Maaf kijiye — us account form ka samay nikal gaya tha, isliye ${firm || 'account'} bana NAHI hai aur system pe nahi hai. Dobara shuru kar dun? Ek minute hi lagega.`,
          ),
        );
      }
    }

    // STAFF, UNDERSTOOD AND ANSWERED BY THE STAFF AGENT (agent/staff), which
    // drives everything below through the desk tool. Approvals, the helper's
    // answers, buttons and media stay with the desk directly (staff.takes).
    // A DRAFT SO WAITING FOR THEIR CHECK (core/soReview; the staff agent's
    // place_order opens it, 13 Oct): "haan" / "2 hata do" / "cancel" goes to
    // the review first — the agent never saw that question.
    // A BARE NUMBER PICKED FROM A LIST WE SENT AFTER IT is the list's (15 Oct,
    // live, Ronak: "1" for BHARAT MOTOR read as "cancel SO 2428", THE
    // GARAGE's draft still open from 20 minutes earlier).
    const pickFromList = /^\d{1,2}$/.test(String(m.body || '').trim()) && aboutOurQuestion(m, (x) => /(^|\n)\s*1[.)]\s/.test(x) && !/Sahi hai\?|All good\?/.test(x));
    if (!viaAgent && !m.isGroup && !pickFromList && (soReview.get(m.chatId) || {}).fromAgent && (await soReview.handle(this, m, String(m.body || '').trim(), reply, t))) return true;
    if (!viaAgent && staffAgent.takes(this, m)) {
      const done = await this.askStaffAgent(m);
      if (done !== null) return done;
    }

    // "IMAGE DO ISKI" (3 Oct, live, Shubham Maurya). "image" reached the desk,
    // nothing knew it, and he was told "team se bolkar iski photo mangwata
    // hoon" — a promise nobody was asked to keep. The photo is ours to send:
    // the part named, else the one(s) just discussed, from our Shopify store,
    // sent even if it went a minute ago, because it was asked for.
    if (!m.hasMedia && IMAGE_ASK.test(String(m.body || '')) && String(m.body || '').trim().split(/\s+/).length <= 6 && !customerCreate.pending(m.chatId)) {
      const named = ai.partNumberIn(String(m.body || ''));
      const parts = named ? [named] : [...new Set((focus.get(m.chatId) || []).map((i) => i.partNo).filter(Boolean))].slice(0, 3);
      if (!parts.length) return reply(t('Which part? Send its part number.', 'Kis part ki photo? Part number bhej dijiye.'));
      const res = await require('../agent/tools/web').sendProductImages({ configurable: { chatId: m.chatId, bot: this } }, parts, { force: true }).catch(() => null);
      const shown = (res && res.shown) || [];
      const none = parts.filter((p) => !shown.includes(String(p).toUpperCase()));
      store.log(this.key, `${m.from}: photo asked for ${parts.join(', ')} — sent ${shown.join(', ') || 'none'}`);
      if (shown.length && !none.length) return reply(t(`Photo sent: ${shown.join(', ')}.`, `Photo bhej di: ${shown.join(', ')}.`));
      if (shown.length) return reply(t(`Photo sent: ${shown.join(', ')}. ${none.join(', ')} has no photo on our store.`, `Photo bhej di: ${shown.join(', ')}. ${none.join(', ')} ki photo hamare store pe nahi hai.`));
      return reply(t(`${none.join(', ')} has no photo on our store (cartrends.in).`, `${none.join(', ')} ki photo hamare store (cartrends.in) pe nahi hai.`));
    }

    // ENQUIRIES HELD ON A PAYMENT (founder, 3 Oct): "pending enquiry" lists
    // them; "recall ORD-…" brings one back once the payment is cleared; a
    // "haan" then punches it (core/pendency, releaseHeldOrder).
    if (!m.hasMedia) {
      const said = String(m.body || '').trim();
      if (PENDING_ENQ.test(said)) {
        const list = require('../core/pendency').heldFor(m.from);
        recallLists.set(m.chatId, { at: Date.now(), ids: list.map((h) => h.id) });
        return reply(require('../core/pendency').listText(list, t, { showDue: require('../core/dueShare').mayShow(m.chatId) }));
      }
      const rc = said.match(RECALL_ASK);
      if (rc) return this.handleRecall(m, rc[1], reply, t);
      const pend = recallPending.get(m.chatId);
      if (pend && Date.now() - pend.at < 30 * 60 * 1000) {
        if (RECALL_YES.test(said)) return this.punchRecalled(m, pend.orderId, reply, t, pend);
        if (RECALL_NO.test(said)) {
          recallPending.delete(m.chatId);
          return reply(t(`Okay — ${pend.orderId} stays saved.`, `Theek hai — ${pend.orderId} save rahegi.`));
        }
      }
    }

    // A CUSTOMER FORM IN PROGRESS owns every message until it is finished,
    // and that has to be decided BEFORE anything else reads them. Two of its
    // answers are not text at all: the shop photograph would otherwise be
    // read as a photo of a part and sent to a person, and a dropped pin
    // carries no text so it would fall out of the handler entirely.
    // ...unless it is plainly another job: a discount asked for while the form
    // waits. 29 Sep, live, Shubham Maurya: "9122781913 iska discount setup
    // karna hai" was taken as the new account's number ("already registered").
    // A FORM SET ASIDE for another job (below) is taken up again once that job
    // is done or dropped, where it stopped. Looked at before the pause, so the
    // message that set it aside does not bring it straight back.
    if (!customerCreate.pending(m.chatId) && !discountSetup.pending(m.chatId) && customerCreate.paused(m.chatId)) {
      const back = customerCreate.resume(m.chatId);
      const f = back ? customerCreate.FIELDS[back.idx] : null;
      if (f) {
        const q = Array.isArray(f.ask) ? t(f.ask[0], f.ask[1] || f.ask[0]) : '';
        await this.transport
          .sendToChat(m.chatId, t(`Back to the new customer form${back.answers.name ? ' — ' + back.answers.name : ''}:\n${q}`, `Naya customer form phir se chalu${back.answers.name ? ' — ' + back.answers.name : ''}:\n${q}`))
          .catch(() => null);
        // "rehne do", "ok", "cancel" here closed the OTHER job; they are not
        // the form's answer, nor a cancel of the form just brought back.
        if (/^(cancel|stop|rehne\s*do|rhne\s*do|chhodo|chodo|nahi|nhi|no|ok+|okay|theek|thik|done|ho\s*gaya)\b/i.test(String(m.body || '').trim())) return true;
      }
    }
    if (customerCreate.pending(m.chatId) && !m.hasMedia && discountSetup.wantsSetup(String(m.body || ''))) {
      store.log(this.key, `${m.from}: account form paused for a discount request: "${String(m.body || '').slice(0, 60)}"`);
      customerCreate.pause(m.chatId);
    }
    // A YES OR NO TO "ORDER MEIN DAAL DOON?" is the order's, not the form's
    // (8 Oct, live, Alam: his "YES" to the parts he had just sent was read by
    // an open account form, which asked for the customer's number again).
    const yesForOrder = Boolean(voiceOrder.get(m.chatId)) && !m.hasMedia && (NEAR_YES.test(String(m.body || '').trim()) || NEAR_NO.test(String(m.body || '').trim()));
    // A DECISION ON A REQUEST ("OK WA-…", "NO DSC-…", or the Approve / Reject button) is never a form answer (founder,
    // 18 Nov; live: Prateek Sir's "Want to Create Customer" opened a form at 15:24, and his Approve and "OK WA-MWLVXYJA"
    // at 16:43 were read as the customer's number). It goes on to the approvals below; the form waits.
    const decidesRequest = /\b(WA|DSC|DSB|CLD|ORD|CRX|CN|PAY)-[A-Z0-9-]{3,}\b/i.test(String(m.body || '')) && (Boolean(customerCreate.readDecision(String(m.body || '').trim())) || Boolean(m.buttonId));
    if (customerCreate.pending(m.chatId) && !yesForOrder && !decidesRequest) {
      const said = String((m.body || '')).trim();
      // "PICHLA FORM SIDE MEIN RAKH DUN?" (founder, 16 Oct; live, Jagdish:
      // "Decorum", "Decorum car a", "New customer" at the shop-photo step were
      // each met with "photo bhejiye", for five hours). An agent's typed words
      // at the photo or location step that the form cannot take are asked
      // about once: set this form aside and go on with what he wrote?
      const swAsk = formSwitch.get(m.chatId);
      if (swAsk && !m.hasMedia) {
        const yn = voiceOrder.readAnswer(said.toLowerCase());
        if (yn === 'yes') {
          formSwitch.delete(m.chatId);
          customerCreate.pause(m.chatId);
          await reply(t(`OK — the ${swAsk.firm} form is set aside; it comes back where it stopped once this is done.`, `Theek hai — ${swAsk.firm} ka form side mein rakh diya; ye kaam hote hi wahin se wapas aayega.`));
          return this.handleMessage({ ...m, id: (m.id || 'sw') + ':aside', body: swAsk.said, _fromSwitch: true });
        }
        formSwitch.delete(m.chatId);
        if (yn === 'no') {
          const f = customerCreate.FIELDS[(customerCreate.pending(m.chatId) || {}).idx];
          return reply(t(`OK, carrying on with ${swAsk.firm}.\n`, `Theek hai, ${swAsk.firm} ka form chalu hai.\n`) + (f && Array.isArray(f.ask) ? t(f.ask[0], f.ask[1] || f.ask[0]) : ''));
        }
      }
      const before = customerCreate.pending(m.chatId);
      const beforeField = before ? customerCreate.FIELDS[before.idx] : null;
      const atMediaStep = beforeField && (beforeField.type === 'photo' || beforeField.type === 'location' || beforeField.key === 'shopPhoto' || beforeField.key === 'location');
      if (atMediaStep && !m.hasMedia && said && !m._fromSwitch && salesOrder.isSalesPerson(m.from)) {
        const step0 = await customerCreate.answer(m.chatId, m, said, t);
        const now = customerCreate.pending(m.chatId);
        if (step0 && !step0.done && now && now.idx === before.idx) {
          const firm = (now.answers && (now.answers.name || (now.answers.phone ? '+' + now.answers.phone : null))) || 'is customer';
          formSwitch.set(m.chatId, { said, firm, at: Date.now() });
          return reply(t(`The ${firm} form is waiting for the shop ${beforeField.type === 'location' ? 'location' : 'photo'}. Set the ${firm} form aside and start on this?  (yes / no)`, `${firm} ka form shop ki ${beforeField.type === 'location' ? 'location' : 'photo'} ke liye ruka hai. Pichla form (${firm}) side mein rakh dun aur naya shuru karun? (haan / nahi)`));
        }
        if (step0 && step0.done) return this.finishNewCustomer(m, step0.form, reply, t);
        if (step0) return reply(step0.reply);
      }
      const step = await customerCreate.answer(m.chatId, m, said, t);
      if (step && step.done) return this.finishNewCustomer(m, step.form, reply, t);
      // The customer's number is already a customer: the form is closed and
      // the agent is ordering for THAT customer now (8 Oct, live, Alam).
      if (step && step.existing && salesOrder.isSalesPerson(m.from)) return this.orderForExisting(m, step, reply, t);
      // The GSTIN would not verify. The customer is off the form; the Sales
      // Heads get to decide whether this account is opened by hand.
      if (step && step.review) return this.reviewNewCustomer(m, step, reply, t);
      if (step) return reply(step.reply);
      // AN AGENT'S PHOTO WITH THE FORM OPEN (5 Oct, live, Nirmal: shop and
      // visiting-card photos at the contact-phone and collection-days steps
      // were each read as a parts list — "Couldn't read part numbers", five
      // times). A shop front is taken as the shop photo; anything else is
      // kept for the approver. Never the parts reader, and the question the
      // form is on is asked again.
      if (m.hasMedia && m.mediaBase64 && /^image\//.test(String(m.mediaMime || 'image/'))) {
        const reply2 = await this.formPhotoFromAgent(m, t);
        if (reply2) return reply(reply2);
      }
    }

    // THE AGENT SETTING UP THE NEW ACCOUNT'S DISCOUNT. Checked before media
    // and the order parser: "12" here is a percentage, not a quantity.
    // A VOICE NOTE waits for its words (live, 11 Dec, Shubham Maurya: "Brand ford nahi rahega, usko Maruti kar do" and
    // "Nahi mat bhejo" at the card were read here as empty, before they were heard — "Haan ya Nahi?" three times).
    const isVoice = m.hasMedia && ['ptt', 'audio'].includes(String(m.mediaType));
    if (discountSetup.pending(m.chatId) && !isVoice) {
      const said = String(m.body || '').trim();
      // A STAFF REPLY TO A NEW RULE'S EARLY QUESTIONS goes to the staff assistant first, as a voice note does below
      // (founder, 15 Dec, GOODWILL MOTORS, twice: "CT5W30SS50L es item ko 13000 main sale krna hia 30 days ke liye" to
      // "Brand wise ya Part wise?" was read here for the part alone — then "% or ₹?" and the rate asked again). The
      // assistant reads all of it: part/brand + % or ₹ (+ how long) is the card at once (discount_setup quick); a bare
      // answer goes back to the form as typed. No assistant for this chat, or it gives nothing: the form, as before.
      const st0 = discountSetup.get(m.chatId);
      const EARLY = ['confirmCustomer', 'type', 'target', 'price', 'valueMode', 'saleRate', 'value'];
      // A ONE-WORD REPLY ("2", "13000/-", "53.50%", a part number alone) is the form's own answer: no assistant turn for
      // it (live 15 Dec 16:59, Rajeev: his "2" to "% ya ₹?" went to the assistant, its reply check hung a minute, and he
      // got "dobara bhejiye").
      // At "Isi customer ka discount setup karein?" only a reply with a figure in it (the rule itself): "haan ji" stays here.
      const oneWord = said.split(/\s+/).filter(Boolean).length <= 1 || (st0 && st0.step === 'confirmCustomer' && !/\d/.test(said));
      if (!viaAgent && !m._viaTool && !m.buttonId && said && !oneWord && st0 && !st0.bulk && EARLY.includes(st0.step) && process.env.DISCOUNT_REPLY_TO_AGENT !== 'off' && staffAgent.takes(this, m)) {
        store.log(this.key, `${m.chatId}: discount reply at "${st0.step}" to the staff assistant: "${said.slice(0, 60)}"`);
        const done = await this.askStaffAgent(m);
        if (done !== null) return done;
      }
      const done = await this.answerDiscount(m, said, reply, t);
      if (done) return done;
    }

    // Voice, PDF, spreadsheet, photo (pipeline/media). A message that is none
    // of those comes back as NOT_MEDIA and carries on below as text.
    const media = await handleMedia(this, m, reply, t);
    if (media !== NOT_MEDIA) return media;

    // A STAFF VOICE NOTE ASKING FOR A DISCOUNT goes to the staff assistant, as if typed (live, 11 Dec, Ronak: his
    // spoken "Maruti pe 10% discount karna hai 90 din ke liye" for Customer Testing went to the old step-by-step setup
    // here — "discount setup karein?", then the rules list — not the one-message card). Only this: other voice notes
    // stay with the desk (agent/staff: media is left out on purpose).
    // With a discount setup open, the spoken words are its answer or its change — to the assistant too (it can edit
    // the card), else to the setup itself, as typed.
    const dscOpen = discountSetup.pending(m.chatId);
    if (!viaAgent && m._fromVoice && !m.isGroup && (dscOpen || discountSetup.wantsSetup(String(m.body || '')))) {
      const asText = Object.assign(m, { hasMedia: false, mediaType: 'text' });
      if (staffAgent.takes(this, asText)) {
        store.log(this.key, `${m.from}: spoken discount ${dscOpen ? 'reply' : 'request'} to the staff assistant: "${String(m.body).slice(0, 60)}"`);
        const done = await this.askStaffAgent(asText);
        if (done !== null) return done;
      }
      if (dscOpen) {
        const done = await this.answerDiscount(asText, String(m.body || '').trim(), reply, t);
        if (done) return done;
      }
    }

    // "26300_02752 40 pcs", "16510m68k10.48 pcs" - straightened out once, here,
    // so every reader below (DM, group, sales desk) sees the same order line.
    if (m.body) m.body = ai.normalizeOrderText(m.body);
    const text = (m.body || '').trim();

    if (!text) return false;

    // AN APPROVER SAYING YES. "OK WA-ABC123" from a Sales Head is the only
    // thing that creates an account — checked before everything else, since
    // a request id is not a part number and must never be looked up as one.
    {
      // THE ACCOUNTANT on a payment: "OK PAY-… <amount>" / "NO PAY-…".
      const payDecision = payments.readDecision(text);
      if (payDecision && payments.isAccountant(m.from)) return this.decidePayment(m, payDecision, reply, t);
      const decision = customerCreate.readDecision(text);
      // A UNIVERSAL DISCOUNT (BLK-…, the dashboard's Bulk discount): its own approvers (19 Nov).
      if (decision && /^BLK-/.test(decision.requestId)) return this.decideBulkRule(m, decision, reply, t);
      // A DISCOUNT is decided by its own approvers (30 Sep: Arun Sir), who
      // need not be Sales Heads otherwise; decideDiscount checks who.
      const discountApprover = this.discountApproverNumbers().includes(store.normPhone(m.from));
      if (decision && /^DS[CB]-/.test(decision.requestId) && (discountApprover || customerCreate.isApprover(m.from))) return this.decideDiscount(m, decision, reply, t);
      // COLLECTION DAYS (13 Oct): Arun Sir decides, as he does discounts.
      if (decision && /^CLD-/.test(decision.requestId) && discountApprover) return this.decideCollectionDays(m, decision, reply, t);
      // A LOSS BILLING order is decided by its own approver (Prateek Sir);
      // decideOrder checks which kind of order it is and who may decide it.
      const lossApprover = lossBilling.isApprover(m.from);
      if (decision && /^ORD-/.test(decision.requestId) && (lossApprover || customerCreate.isApprover(m.from))) return this.decideOrder(m, decision, reply, t);
      if (!decision && (discountApprover || lossApprover) && !customerCreate.isApprover(m.from)) {
        const bareD = customerCreate.readBareDecision(text);
        const openD = bareD ? this.openApprovals().filter((id) => this.mayDecide(id, m.from)) : [];
        if (bareD && openD.length === 1) {
          const d = { yes: bareD.yes, requestId: openD[0] };
          return /^DS[CB]-/.test(d.requestId) ? this.decideDiscount(m, d, reply, t) : /^CLD-/.test(d.requestId) ? this.decideCollectionDays(m, d, reply, t) : this.decideOrder(m, d, reply, t);
        }
      }
      if (decision && customerCreate.isApprover(m.from)) {
        const fixedId = this.closestOpenId(decision.requestId, m.from);
        if (fixedId !== decision.requestId) {
          store.log(this.key, `${m.from}: "${decision.requestId}" read as ${fixedId} (one character off)`);
          decision.requestId = fixedId;
        }
        if (/^DS[CB]-/.test(decision.requestId)) return this.decideDiscount(m, decision, reply, t);
        if (/^ORD-/.test(decision.requestId)) return this.decideOrder(m, decision, reply, t);
        // A NEW CUSTOMER is approved only by the customer approvers (founder,
        // 29 Sep: Arun Sir). Anyone else is told whose it is, and nothing moves.
        const wa = customerCreate.parked(decision.requestId);
        if (!customerCreate.isAccountApprover(m.from, wa || undefined)) return reply(this.accountApproverOnly(t, wa));
        return this.decideNewCustomer(m, decision, reply, t);
      }
      if (decision) {
        store.log(this.key, `${m.from} tried to approve ${decision.requestId} but is not an approver`);
        return reply(t('Only the Sales Head can approve that.', 'Ye sirf Sales Head approve kar sakte hain.'));
      }
      // Anything else an approver says ABOUT a request - swiped onto its
      // summary, or naming its id. 22 Sep, live: "Ye toh already created
      // hai" swiped onto the summary was answered "koi order pending nahi
      // hai", and the customer was never told.
      if (customerCreate.isApprover(m.from)) {
        // A BARE "ok" / "haan" / "no" (26 Sep, live: Shad's "ok'" on
        // DSC-OCDJ got "koi order pending nahi hai"). Swiped onto a request,
        // it decides that one; typed on its own, it decides the request only
        // when exactly one is open - with several, it asks which.
        const open = this.openApprovals().filter((id) => this.mayDecide(id, m.from));
        const decideOne = async (d, why) => {
          store.log(this.key, `"${text}" from ${m.from}: ${why} - ${d.requestId} taken as ${d.yes ? 'OK' : 'NO'}`);
          pickLists.delete(store.normPhone(m.from));
          const out = /^DS[CB]-/.test(d.requestId)
            ? await this.decideDiscount(m, d, reply, t)
            : /^ORD-/.test(d.requestId)
              ? await this.decideOrder(m, d, reply, t)
              : await this.decideNewCustomer(m, d, reply, t);
          // THE NEXT ONE, straight away: "ok", "ok", "ok" goes through them all.
          await this.showNextPending(m, t).catch(() => null);
          return out;
        };
        // "1", "2" ... answering the numbered "which one?" list — and "Ok 1",
        // "ok  1", "1 ok", "no 2" (7 Oct, live, Arun Sir: "Ok  1" was read as
        // an order and Mohit Auto Bike Point's account sat waiting). A yes or
        // no word with the number decides which way; a bare number goes the
        // way the list was asked.
        const num = text.match(/^\s*(?:(ok+|okay|haan|han|ha|yes|approve|approved|no|nahi|nhi|reject)\s*[,.]?\s*)?(\d{1,2})\s*[.)]?\s*(?:(ok+|okay|haan|yes|approve|no|nahi|reject))?\s*[.!]*\s*$/i);
        const listed = pickLists.get(store.normPhone(m.from));
        if (num && listed && Date.now() - listed.at < 30 * 60 * 1000) {
          const id = listed.ids[Number(num[2]) - 1];
          const word = String(num[1] || num[3] || '').toLowerCase();
          const yes = word ? !/^(no|nahi|nhi|reject)$/.test(word) : listed.yes;
          if (id && open.includes(id)) return decideOne({ yes, requestId: id }, `picked no. ${num[2]} from the list`);
        }
        // "1" with no list open: the ONE request just put in front of them
        // ("Next (11 waiting): … Mohit Auto Bike Point") — 7 Oct, live, Arun
        // Sir's "1" there was asked for a customer's mobile number.
        if (num && Number(num[2]) === 1 && !(listed && Date.now() - listed.at < 30 * 60 * 1000)) {
          const last = deliveryWatch.lastRequestSentTo(m.from);
          const word = String(num[1] || num[3] || '').toLowerCase();
          if (last && open.includes(last.ref) && Date.now() - last.at < 30 * 60 * 1000) return decideOne({ yes: !/^(no|nahi|nhi|reject)$/.test(word), requestId: last.ref }, 'answered "1" under the request last sent to them');
        }
        const bare = customerCreate.readBareDecision(text);
        if (bare) {
          const swiped = m.contextId && customerCreate.requestForMessage(m.contextId);
          // A new customer is not theirs to decide unless they are a customer approver.
          let pick = swiped && open.includes(swiped) ? [swiped] : open;
          // A BARE "ok" ANSWERS THE REQUEST JUST PUT IN FRONT OF THEM (6 Oct,
          // live: Arun Sir's "ok" under Mohit Auto Bike Point's request got "6
          // requests are waiting — which one?", and nothing was approved).
          if (pick.length > 1) {
            const last = deliveryWatch.lastRequestSentTo(m.from);
            if (last && open.includes(last.ref) && Date.now() - last.at < 30 * 60 * 1000) pick = [last.ref];
          }
          if (pick.length === 1) return decideOne({ yes: bare.yes, requestId: pick[0] }, swiped ? 'swiped onto it' : open.length === 1 ? 'the only open request' : 'the request last sent to them');
          if (pick.length > 1) {
            pickLists.set(store.normPhone(m.from), { at: Date.now(), ids: pick, yes: bare.yes });
            const w = bare.yes ? 'OK' : 'NO';
            return reply(
              t(
                `${pick.length} requests are waiting — which one? Reply with its number (1, 2 …):\n${pick.map((id, i) => `${i + 1}. ${this.approvalLabel(id)} — *${w} ${id}*`).join('\n')}`,
                `${pick.length} request pending hain — kaunsa? Number bhejiye (1, 2 …):\n${pick.map((id, i) => `${i + 1}. ${this.approvalLabel(id)} — *${w} ${id}*`).join('\n')}`,
              ),
            );
          }
        }
        const rid = (m.contextId && customerCreate.requestForMessage(m.contextId)) || customerCreate.requestIdIn(text);
        if (rid && /^WA-/.test(rid)) return this.noteOnNewCustomer(m, rid, text, reply, t);
      }
    }

    // The "someone else's account?" question, if it is the one open.
    const askedCreate = createAsk.get(m.chatId);
    let createAnswer = null;
    if (askedCreate) {
      if (Date.now() - (askedCreate.at || 0) > CREATE_ASK_MS) createAsk.delete(m.chatId);
      else if (customerCreate.wantsSomeoneElse(text) || NEAR_YES.test(text)) createAnswer = 'yes';
      else if (customerCreate.declinedCreate(text) || NEAR_NO.test(text)) createAnswer = 'no';
      // Said another way ("hn bna do", "ofcourse"): Gemini reads it against
      // the question. A message of its own is not an answer.
      else if (askedCreate.question && text.split(/\s+/).length <= 8) {
        const a = await replyReader.readYesNo({ question: askedCreate.question, reply: text, options: { yes: 'open a new customer account', no: 'do not open one' }, phone: store.normPhone(m.from) }).catch(() => 'other');
        if (a === 'yes' || a === 'no') createAnswer = a;
        else createAsk.delete(m.chatId);
      }
      // Anything else: they have moved on. A "haan" ten messages later is
      // about something else entirely.
      else createAsk.delete(m.chatId);
    }


    // "CREATE CUSTOMER". Asked for in words, rather than waiting for an
    // unregistered order to trigger it. 21 Sep, live: "Create coustomer"
    // was searched in the catalogue and answered with sixty headlight
    // restorers, because nothing above this line knew what it meant.
    // The other button on "you already have an account". Only meaningful
    // when we just asked - "nahi" on its own is an answer to whatever else
    // is open, and stealing it here would break every other question.
    if ((m.buttonId && customerCreate.declinedCreate(text)) || createAnswer === 'no') {
      createAsk.delete(m.chatId);
      return reply(t('No problem. Send me a part number whenever you need one.', 'Theek hai. Jab bhi koi part chahiye, bata dijiye.'));
    }

    // Said another way than the word list knows: Gemini reads it (29 Sep, live:
    // Nirmal's "Costamber creat karni h" got small talk instead of the form).
    // Only for the sales team - a customer is answered by the agent - and only
    // when the list did not already say yes.
    const listSaysCreate = createAnswer === 'yes' || customerCreate.wantsToStart(text) || customerCreate.wantsSomeoneElse(text);
    const geminiSaysCreate =
      !listSaysCreate && !customerCreate.pending(m.chatId) && (customerCreate.agentName(m.from) || salesOrder.isSalesPerson(m.from)) && !ai.partNumberIn(text)
        ? (await replyReader.wantsNewAccount(text, { phone: store.normPhone(m.from) }).catch(() => null)) === true
        : false;
    if (listSaysCreate || geminiSaysCreate) {
      createAsk.delete(m.chatId);
      // A SALES AGENT is never told they already have an account: opening
      // one for a customer standing at their counter is their job, and the
      // account goes on the portal under their name.
      const agent = customerCreate.agentName(m.from) || (salesOrder.isSalesPerson(m.from) ? 'sales team' : null);
      const forElse = createAnswer === 'yes' || customerCreate.wantsSomeoneElse(text);

      // A CUSTOMER OPENS NO ACCOUNT FOR ANYONE ELSE (founder, 5 Dec).
      if (!agent && forElse && !customerCreate.isStaffNumber(store.normPhone(m.from))) {
        store.log(this.key, `${m.from} asked to open an account for someone else - customers cannot`);
        return reply(t(customerCreate.OWN_ONLY[0], customerCreate.OWN_ONLY[1]));
      }
      if (!agent && !forElse) {
        const already = await customers.resolve(m.from).catch(() => ({ found: null }));
        // The portal being down is NOT "no account". 22 Sep, live: the
        // portal answered HTTP 500 (its connection pool was exhausted) and
        // every number looked unregistered. Opening a form here would ask a
        // customer who ALREADY has an account for twelve answers, and the
        // creation at the end would fail anyway.
        if (already && already.found === null) {
          store.log(this.key, `${m.from} asked to open an account but the portal is not answering`);
          return reply(
            t(
              "Our system isn't responding right now — give me a few minutes and ask again.",
              'System abhi respond nahi kar raha — thodi der baad phir bolieye, turant bana denge.',
            ),
          );
        }
        if (already && already.found === true) {
          // They are already a customer, so this is almost always an
          // account for somebody else — a friend's garage, a second shop.
          // Saying only "you already have one" ends a conversation that
          // was about to open an account.
          store.log(this.key, `${m.from} asked to create an account but already has one (${already.name})`);
          // Asked as a question and answered in words: "haan" or "nahi" in the
          // next few minutes is read as the answer (see createAsk above).
          // Not offered for someone else any more (founder, 5 Dec: customers open no account for anyone).
          return reply(
            t(
              `You already have an account with us${already.name ? ' — ' + already.name : ''}. ${customerCreate.OWN_ONLY[0]}`,
              `Aapka account pehle se hai${already.name ? ' — ' + already.name : ''}. ${customerCreate.OWN_ONLY[1]}`,
            ),
          );
        }
      }
      store.log(this.key, `${m.from} asked to open an account${forElse ? ' for someone else' : ''}${agent ? ' (agent: ' + agent + ')' : ''}`);
      const opened0 = customerCreate.start(m.chatId, m.from, t, { forSomeoneElse: forElse });
      // Photos sent just before "new party create" (held by the photo reader).
      let opened = opened0;
      const before = customerCreate.takeLoosePhotos(m.chatId);
      if (before.length && customerCreate.pending(m.chatId)) {
        let shop = false;
        let fromCard = null;
        for (const ph of before) {
          const early = await customerCreate.takeEarlyShopPhoto(m.chatId, { mediaBase64: ph.b64, mediaMime: ph.mime }).catch(() => null);
          if (early && !early.already) shop = true;
          else customerCreate.keepExtraPhoto(m.chatId, { mediaBase64: ph.b64, mediaMime: ph.mime });
          // A VISITING CARD OR SHOP BOARD fills the form (founder, 10 Nov), and its details are asked to be confirmed.
          if (!fromCard) fromCard = await customerCreate.cardFromPhoto(m.chatId, { mediaBase64: ph.b64, mediaMime: ph.mime }, t).catch(() => null);
        }
        store.log(this.key, `${m.from}: ${before.length} photo(s) sent before the form taken into it${shop ? ' (shop photo among them)' : ''}`);
        opened = t(`(The ${before.length} photo(s) you sent are with this form${shop ? ' — the shop photo is done' : ''}.)\n\n`, `(Aapki bheji ${before.length} photo form ke saath rakh li${shop ? ' — shop ki photo ho gayi' : ''}.)\n\n`) + (fromCard && fromCard.reply ? fromCard.reply : opened0);
      }
      // THE NUMBER IN THE REQUEST (founder, 28 Sep): "customer bana do
      // 9812345678" is that customer's account - their number is the form's
      // first answer, not asked for again. The form's own checks still run on
      // it (already a customer? then it says so and asks for another).
      // ...or the number the bot asked about ("…koi customer nahi mila. Iska
      // naya account khol dun?" - "Ha").
      const key = (agent || forElse) && (salesOrder.findKeyIn(text) || (createAnswer === 'yes' && askedCreate && askedCreate.phone ? { phone: askedCreate.phone } : null));
      if (key && key.phone && customerCreate.pending(m.chatId)) {
        const step = await customerCreate.answer(m.chatId, { ...m, body: key.phone.slice(-10) }, key.phone.slice(-10), t);
        if (step && step.reply) {
          store.log(this.key, `${m.from}: account form for ${key.phone.slice(-10)}, the number in the request`);
          return reply(t(`Opening an account for ${key.phone.slice(-10)}.`, `${key.phone.slice(-10)} ka account bana rahe hain.`) + '\n\n' + step.reply);
        }
      }
      return reply(opened);
    }

    // AN EXISTING CUSTOMER'S DISCOUNT, CHANGED. Asked for in words; the
    // change goes to the Sales Head before the portal is touched.
    if (discountSetup.wantsSetup(text) && !discountSetup.pending(m.chatId)) {
      store.log(this.key, `${m.from} asked to change a discount: "${text.slice(0, 60)}"`);
      return this.startDiscountChange(m, text, reply, t);
    }

    // A NUMBER PLATE. "DL7CW1692" is a car, not a part — and before this it
    // satisfied every test for a part number, went to the portal, found
    // nothing and reached a person as an unknown part. Looked up once, the
    // car is remembered for the day, and "is gaadi ka bumper" after it
    // searches the catalogue for THAT car instead of every bumper we sell.
    if (vahan.isOnlyPlate(text)) {
      const car = await vahan.lookup(text);
      if (car) {
        vehicle.remember(m.chatId, car);
        store.log(this.key, `plate ${car.plate} -> ${vahan.describe(car)}`);
        return reply(
          t(
            `${vahan.describe(car)}. Which part do you need?`,
            `${vahan.describe(car)}. Kaunsa part chahiye?`,
          ),
        );
      }
      // The registry did not answer — a wrong plate, or the lookup is down.
      // Neither is the customer's problem, and neither is worth a person:
      // ask for the car the way the desk always has.
      store.log(this.key, `plate "${text}" not resolved`);
      return reply(
        t(
          "I could not pull that number up. Which car is it - make and model?",
          'Wo number nahi mila. Gaadi kaunsi hai - company aur model bata dijiye?',
        ),
      );
    }

    // A greeting is answered, always. Left to the chat layer, a model reads
    // "hi" as the same kind of nothing as "ok" and stays quiet — which is how a
    // customer said hello twice on the live line and got silence both times.
    // A supplier answers the door.
    if (GREETING.test(text)) {
      store.log(this.key, `greeting: "${text}"`);
      // Kalra wrote "sir" zero times in eighteen days. Mirroring a greeting at
      // someone whose median message is ten characters is friction, so for a
      // profile that does not greet we skip straight to the useful line.
      if (profiles.forPhone(m.from).greet === false) {
        return reply(
          t(
            "Send me the part number and quantity - I'll check right away.",
            'Part number aur quantity bhej dijiye, main abhi check karta hoon.',
          ),
        );
      }
      let greetingReply = mirrorGreeting(text);
      // Staff by their own name. Prateek sir's number is also on a customer
      // account (Fixit Auto), and greeting a Sales Head as "Fixit Auto Private
      // Limited" is wrong. Only a customer is greeted by their account's name.
      const staffName = (customerCreate.isApprover(m.from) && customerCreate.approverName(m.from)) || customerCreate.agentName(m.from);
      if (staffName) {
        greetingReply += ' ' + staffName;
      } else if (!this.isOperator(m)) {
        const cHit = store.customers().find((c) => store.normPhone(c.phone) === store.normPhone(m.from));
        if (cHit && cHit.name) greetingReply += ' ' + cHit.name;
      }
      // A staff member's fresh start (freshStaffStart): what was dropped, and
      // a fresh ask.
      if (m._fresh && this.isOperator(m)) {
        greetingReply +=
          (m._fresh.length ? '\n' + t(`Closed what was open: ${m._fresh.join('; ')}.`, `Pichla kaam band kar diya: ${m._fresh.join('; ')}.`) : '') +
          '\n' + t('Starting fresh — which customer shall we work on?', 'Naya shuru karte hain — kis customer ka kaam hai?');
      }
      await reply(greetingReply);
      // In a group the Cartrends people carry it on from here: no nudge.
      if (m.isGroup) return true;
      // ...and only if they leave it there, offer to help.
      const chatId = m.chatId;
      const nudge = setTimeout(() => {
        nudges.delete(chatId);
        const open = orders.findDraft(chatId);
        this.transport
          .sendToChat(
            chatId,
            open && open.lines.length
              ? t(
                  'Anything else to add to the order?',
                  'Order mein aur kuch add karna hai?',
                )
              : t(
                  "Send me the part number and quantity - I'll check right away.",
                  'Part number aur quantity bhej dijiye, main abhi check karta hoon.',
                ),
          )
          .catch((e) => store.log(this.key, 'nudge failed: ' + String((e && e.message) || e).slice(0, 90)));
      }, NUDGE_MS);
      // Never let a stray timer hold the process open.
      if (nudge.unref) nudge.unref();
      nudges.set(chatId, nudge);
      return true;
    }

    // Since a normal reply only acknowledges the items just sent, the customer
    // needs a way to see the whole cart. Checked before parsing, because "list"
    // on its own carries no part number and would otherwise read as chit-chat.
    // The answer to "Poora order cancel kar dun? Ya bas koi ek part hatana
    // hai?". Checked before the cart request below, which also listens for
    // "poora": 13 Sep, live, "Poora" showed the cart, and "Poora kr do
    // cancel" got "Thoda aur detail bata dijiye?".
    // ONLY WHILE IT IS THE QUESTION ON SCREEN (8 Oct, live, Shubham Maurya:
    // "order cancel karna hai ya koi part hatana hai?", then the cart was
    // rebuilt and the bot asked "Order finalize karein?" — his "Ha" to that
    // cancelled ORD-1135). Anything the bot has said since closes it.
    if (pendingCancel.has(m.chatId)) {
      const askedAt = pendingCancel.get(m.chatId);
      if (conversation.turns(m.chatId).some((x) => x.role === 'us' && x.at > askedAt + 15000)) {
        pendingCancel.delete(m.chatId);
        store.log(this.key, `${m.chatId}: the cancel question was overtaken by later messages — closed, "${text.slice(0, 20)}" is not its answer`);
      }
    }
    if (pendingCancel.has(m.chatId) && Date.now() - pendingCancel.get(m.chatId) <= CANCEL_ASK_MS) {
      const said = voiceOrder.readAnswer(text);
      const onePart = /\b(ek|one|sirf|bas|only|koi)\b[^\n]*\b(part|item|line|cheez|saman|samaan)\b/i.test(text);
      const namesPart = Boolean(partish.partNumber(text));
      const whole = !onePart && !namesPart && (said === 'yes' || /\b(poora|pura|puraa|poura|sab|saara|sara|whole|all|full|entire|cancel)\b/i.test(text));
      if (whole) {
        pendingCancel.delete(m.chatId);
        const doomed = orders.findDraft(m.chatId);
        if (doomed) {
          orders.cancel(doomed);
          store.log(this.key, `"${text}" to the cancel question - ${doomed.id} cancelled`);
          return reply(
            t(
              `Order ${doomed.id} cancelled.`,
              `Order ${doomed.id} cancel kar diya.`,
            ),
          );
        }
      } else if (onePart && !namesPart) {
        pendingCancel.delete(m.chatId);
        return reply(t('Which part should come out? Send its number or name.', 'Kaunsa part hatana hai? Uska number ya naam bata dijiye.'));
      } else if (said === 'no') {
        pendingCancel.delete(m.chatId);
        return reply(t('OK, the order stays as it is.', 'Theek hai, order waisa hi rahega.'));
      }
    }

    // "PHIRSE CART BNAO" — start the cart again (8 Oct, live, Shubham
    // Maurya: nothing did this, the chat reply said "cart clear kar di hai",
    // and the next part was added onto the old line: x2 instead of x1).
    if (/^(?:(?:phir\s*se|phirse|dobara|dubara|naya|nya|new|fresh)\s+(?:cart|order|list)(?:\s+(?:bana\w*|bna\w*|banao|bnao|start|shuru|karo|kro|do))*|(?:cart|order|list)\s+(?:clear|khali|khaali|empty|saaf|reset)(?:\s+(?:kar|kr|karo|kro|do|dijiye))*)[\s.!]*$/i.test(text)) {
      const old = orders.findDraft(m.chatId);
      pendingCancel.delete(m.chatId);
      if (old && old.lines.length) {
        const n = old.lines.length;
        orders.cancel(old);
        store.log(this.key, `"${text}" — cart ${old.id} (${n} item(s)) cleared to start again`);
        return reply(t(`The old cart (${old.id}, ${n} item${n > 1 ? 's' : ''}) is cleared — send the parts for the new one.`, `Purana cart (${old.id}, ${n} item) hata diya — naye cart ke parts bhejiye.`));
      }
      return reply(t('The cart is empty — send the parts.', 'Cart khaali hai — parts bhejiye.'));
    }

    if (/^(list|order|cart|poora|full)$/i.test(text)) {
      const d = orders.findDraft(m.chatId);
      if (!d || !d.lines.length)
        return reply(t('You have no open order right now.', 'Abhi koi order draft nahi hai.'));
      const listId = await this.transport.sendToChat(
        m.chatId,
        say(`Order ${d.id}:\n${orders.summary(d)}\n\n${t('Confirm sir?', 'Confirm karun sir?')}`),
      );
      lists.remember(m.chatId, listId, d.lines);
      return true;
    }

    // The sales desk and the data-entry approvers first (pipeline/route): "1"
    // and "haan" mean something exact while a customer is being picked or a
    // part name approved.
    if (await route.handleRoles(this, m, text, reply, t)) return true;

    // "only 10" / "sirf 2 aur 5" on its own, about the list we asked to confirm
    // (14 Sep, live: it was looked up as a part called "only").
    {
      const open = orders.findDraft(m.chatId);
      if (open && open.lines.length && open.confirmAskedAt && text.length <= 60 && /^\s*(only|sirf|srf|bas|just|keval|kewal)\b/i.test(text) && /\d/.test(text)) {
        return this.keepOnly(m, text, reply, t, open);
      }
      if (open && open.lines.length && text.length <= 80 && ONLY_WORD.test(text) && ONLY_AVAILABLE.test(text)) {
        return this.keepAvailable(m, text, reply, t, open);
      }
      // RIGHT AFTER A SHEET, "WHAT IS AVAILABLE?" KEEPS ONLY WHAT IS IN STOCK (founder, 17 Dec: "when he say give only
      // avilable part the bot should give only avilable part"; live, Prateek Sir: "Tell me what is available" under the
      // 129-item availability file got "Kis part ke liye check karun sir?"). The model reads the ask (core/sheetJobs).
      if (open && open.lines.length && text.length <= 160 && require('../core/sheetJobs').last(m.chatId) && (await require('../core/sheetJobs').asksAvailable(text))) {
        return this.keepAvailable(m, text, reply, t, open);
      }
    }

    // Orders named by their number: "ORD-1036 aur ORD-1037 bhi cancel kar do"
    // (founder, 13 Sep, live - it was answered "koi open order nahi hai",
    // because those carts sit on other chats). An admin may cancel any open
    // cart; anyone else only the ones on their own chat. These are the bot's
    // own carts - nothing here touches an order already punched on the portal.
    {
      const ids = [...new Set((text.match(/\bORD-?\s?\d{3,6}\b/gi) || []).map((x) => 'ORD-' + x.replace(/\D/g, '')))];
      if (ids.length && /\b(cancel+(ed)?|hata\w*|band|delete|nikal\w*)\b/i.test(text)) {
        const admin = config.adminNumbers.includes(store.normPhone(m.from));
        const said = [];
        for (const id of ids) {
          const o = store.orders().find((x) => x.id === id);
          if (!o) said.push(t(`${id} - not found`, `${id} - nahi mila`));
          else if (o.status !== 'draft') said.push(t(`${id} - already ${o.status}`, `${id} - pehle se ${o.status} hai`));
          else if (!admin && o.chatId !== m.chatId) said.push(t(`${id} - not an order on this chat`, `${id} - is chat ka order nahi hai`));
          else {
            orders.cancel(o);
            said.push(t(`${id} - cancelled`, `${id} - cancel kar diya`));
          }
        }
        store.log(this.key, `cancel by order number from ${m.from}: ${ids.join(', ')}`);
        return reply(said.join('\n'));
      }
      // "ORD-1043", "details of ORD-1043": that cart, as it stands. 14 Sep,
      // live: both were answered with the SO waiting for review on the chat.
      if (ids.length && text.replace(/\bORD-?\s?\d{3,6}\b/gi, '').replace(/\b(details?|of|status|show|kya|hai|ka|ki|batao|order|the|for|and|aur)\b/gi, '').replace(/[\s,.?!-]/g, '').length === 0) {
        const admin = config.adminNumbers.includes(store.normPhone(m.from)) || salesOrder.isSalesPerson(m.from);
        const said = [];
        for (const id of ids) {
          const o = store.orders().find((x) => x.id === id);
          if (!o || (!admin && o.chatId !== m.chatId)) {
            said.push(t(`${id} - not found`, `${id} - nahi mila`));
            continue;
          }
          const state =
            o.status === 'draft'
              ? t('open, not placed yet', 'khula hai, abhi lagaya nahi')
              : o.status === 'confirmed'
                ? t(`placed - SO ${o.soNumber}`, `lag gaya - SO ${o.soNumber}`)
                : o.status;
          const who = o.portalCustomer && o.portalCustomer.name ? ' · ' + o.portalCustomer.name : '';
          said.push(`${id}${who} - ${state}\n${orders.summary(o)}`);
        }
        store.log(this.key, `order details by number for ${m.from}: ${ids.join(', ')}`);
        return reply(said.join('\n\n'));
      }
    }

    // A customer asking about their OWN account - balance, ledger, credit
    // notes, "Billed or not?". Founder, 12 Sep: "SBKE LIYE KRO..BOT AUR
    // SALESMAN, ADMIN". On the Kalra replay every one of these went to a
    // person while the desk answered with a ledger PDF and a figure.
    // Answered only for the account the NUMBER belongs to - never anyone
    // else's - and it falls through to a person when the number is not on the
    // portal.
    {
      const own = lookup.parseOwn(text);
      if (own) {
        let said = null;
        try {
          said = await lookup.answerOwn(m.from, own.intent, t);
        } catch (e) {
          store.log(this.key, 'own-account answer failed: ' + String((e && e.message) || e).slice(0, 120));
        }
        if (said) {
          store.log(this.key, m.from + ' asked about their own account (' + own.intent + ')');
          return reply(said);
        }
      }
    }

    // A draft SO is waiting to be checked: "haan" confirms it, "2 hata do"
    // corrects it, "cancel" takes it back (core/soReview). Before the
    // normal parsing, because those words mean something exact here.
    if (await soReview.handle(this, m, text, reply, t)) return true;

    // "nahi" / "cancel" to the draft SO of the cart (core/cartDraft).
    if (cartDraft.get(m.chatId)) {
      const shownFor = cartDraft.get(m.chatId).orderId;
      const draftOrder = [orders.findDraft(m.chatId)].find((o) => o && o.id === shownFor);
      if (draftOrder && /^\s*cancel/i.test(text)) {
        orders.cancel(draftOrder);
        cartDraft.clear(m.chatId);
        return reply(salesOrder.activeCustomer(m.chatId) ? cartDraft.TEXT.cancelled : cartDraft.TEXT.cancelledCustomer);
      }
      if (draftOrder && /^\s*(nahi+|nhi|nahin|no|galat)\b/i.test(text)) {
        const round = cartDraft.no(m.chatId) || 1;
        return reply(round <= 1 ? cartDraft.TEXT.whatToChange : cartDraft.TEXT.changeOrCancel);
      }
    }

    // "Send draft so" with no draft SO under review yet (soReview owns that
    // one, above). 13 Sep, live: this reached the chat model, which made an
    // answer up. The cart is the truth: show it with the question, or say
    // there is nothing yet.
    if (DRAFT_ASK.test(text)) {
      const open = orders.findDraft(m.chatId);
      const forCustomer = salesOrder.activeCustomer(m.chatId);
      if (open && open.lines.length) {
        if (forCustomer) {
          open.confirmAskedAt = new Date().toISOString();
          store.save();
          return reply(salesOrder.precheck(open, forCustomer, t));
        }
        if (await this.askToConfirmNow(m, t)) return true;
      }
      return reply(
        t(
          'No draft yet - once the order is made I will show it to you before punching.',
          'Abhi koi draft nahi hai - order banne par punch se pehle poora dikha dunga.',
        ),
      );
    }

    // Answering "is that right?" about something we heard in a voice note.
    // Checked before everything else: a bare "haan" is meaningless to the
    // order parser, and by this point it has a precise meaning.
    if (voiceOrder.get(m.chatId)) {
      const said = voiceOrder.readAnswer(text);
      if (said === 'yes') {
        const held = voiceOrder.take(m.chatId);
        store.log(this.key, `voice order confirmed: ${held.lines.map((l) => l.item).join(', ')}`);
        return this.processOrderLines(
          m,
          held.lines.map((l) => ({ item: l.item, qty: l.qty })),
          reply,
        );
      }
      if (said === 'no') {
        const held = voiceOrder.take(m.chatId);
        // A typed message we read back: there is no recording for a person to
        // hear. Nothing was added, so say exactly that.
        if (held && held.kind === 'text') {
          store.log(this.key, 'read-back of a typed message rejected - nothing added');
          return reply(
            t(
              'Okay, not added. Send the part number and quantity the way you want it.',
              'Theek hai, nahi joda. Jaisa chahiye waise part number aur quantity bhej dijiye.',
            ),
          );
        }
        store.log(this.key, 'voice order rejected by the customer — sending it to a person');
        // We heard it wrong and they said so. That is exactly the case a
        // person should see, with what we thought we heard.
        await escalation.create(this, {
          chatId: m.chatId,
          customerPhone: m.from,
          customerMessageId: m.id || null,
          item: 'voice note',
          qty: 1,
          kind: 'order',
          reason: 'VOICE',
          transcript: held.transcript,
        });
        return reply(
          t(
            'Sorry — I heard that wrong. Someone will check the recording and reply.',
            'Maaf kijiye, main galat samjha. Koi abhi recording sun kar jawab dega.',
          ),
        );
      }
      // Anything else is a new message. Drop the held lines rather than let
      // them sit and get confirmed by an unrelated "ok" ten minutes later.
      voiceOrder.clear(m.chatId);
    }

    // "Is part ka naam kya hai" - swiped onto a reply, or about the part just
    // discussed. 22 Sep, live: it was glued onto an old "Kaunsi gaadi?" and
    // asked the same question back. The answer is the part: its name, price
    // and stock.
    if (PART_INFO_RE.test(text)) {
      const q = m.contextId ? quotedMsg(m.chatId, m.contextId) : null;
      const from = q ? partsIn(q.text) : focus.names(m.chatId);
      const nos = [...new Set(from.map((p) => ai.partNumberIn(p) || p).filter((p) => partish.isPartNumber(p)))].slice(0, 3);
      if (nos.length) {
        clarify.clear(m.chatId);
        store.log(this.key, `"${text}" -> about ${nos.join(', ')}`);
        return this.quoteForOrder(m, nos.map((p) => ({ partNo: p })), reply, t);
      }
    }
    // A question about "the part" while our priced list is the last thing
    // on screen: the list IS the answer - names and prices are in it.
    {
      const offered = rateOptions.get(m.chatId);
      if (offered && Date.now() - offered.at < 30 * 60 * 1000 && (PART_INFO_RE.test(text) || /^(price|rate|mrp|daam)\b.{0,20}$|^(kitne|kitna|kitni) ka\b/i.test(text))) {
        return reply(
          t(
            `Each part's price is in the list above - send its number (1-${offered.parts.length}) and I will give you the details.`,
            `Upar list mein har part ka naam aur price hai - number bhejiye (1-${offered.parts.length}), poori detail de deta hoon.`,
          ),
        );
      }
    }
    // "Is part ka naam kya hai" with no part anywhere is a question, never a
    // part name to search the catalogue for.
    if (PART_INFO_RE.test(text)) {
      return reply(
        t(
          'Which part? Send the part number, or swipe-reply on the message about it.',
          'Kaunsa part? Part number bhejiye, ya us message pe swipe karke puchiye.',
        ),
      );
    }

    // HAAN / NAHI to a closest-match part we are offering, one by one.
    {
      const near = nearAsk.get(m.chatId);
      if (near && Date.now() - near.at > NEAR_MAX_MS) nearAsk.delete(m.chatId);
      else if (near && near.queue.length) {
        const yes = m.buttonId === 'NEAR_YES' || (!m.buttonId && NEAR_YES.test(text));
        const no = m.buttonId === 'NEAR_NO' || (!m.buttonId && NEAR_NO.test(text));
        if (yes || no) return this.answerNear(m, yes, reply, t);
      }
    }

    // A pick from the priced list a rate question was answered with. Before
    // the quantity readers: the "2" is which part, not how many.
    {
      const offered = rateOptions.get(m.chatId);
      if (offered && Date.now() - offered.at > 30 * 60 * 1000) rateOptions.delete(m.chatId);
      else if (offered) {
        const n = /^(\d{1,3})\s*(?:[.)]|inch|inches|"|no|number)?\s*$/i.exec(text);
        const byNo = offered.parts.find((o) => rates.norm(o.partNo) === rates.norm(text));
        // A range is picked by its size ("16"), a list by its line ("2").
        const byKey = n ? offered.parts.find((o) => o.key && o.key === String(Number(n[1]))) : null;
        const pick = byNo || byKey || (n ? offered.parts[Number(n[1]) - 1] : null);
        if (pick) {
          rateOptions.delete(m.chatId);
          clarify.clear(m.chatId);
          store.log(this.key, `rate: picked ${pick.partNo} from the priced list`);
          return this.quoteForOrder(m, [{ partNo: pick.partNo, name: pick.name, requested: offered.base, price: pick.price }], reply, t);
        }
      }
    }

    // "Leave 9no. Item", "4th. No. Item 3pc", "2-9-14-16 ye no saman hata do".
    // Kalra Motor did this seven times in eighteen days and the bot could not
    // read a word of it. Checked before anything else, because a line number is
    // not a part and must never reach the order parser.
    if (lists.looksLikeListEdit(text)) {
      const handled = await this.editListByNumber(m, text, reply, t);
      if (handled) return true;
    }

    // We asked how many, and this is the answer. Checked before parsing, since
    // a bare "2" or "1 each" is not an order line and would otherwise be read
    // as chit-chat and answered with silence.
    const waitingQty = askQty.get(m.chatId);
    if (waitingQty) {
      const qs = askQty.readAnswer(text, waitingQty.items.length);
      if (qs) {
        askQty.clear(m.chatId);
        store.log(this.key, `qty answer "${text}" -> ${qs.join('/')} for ${waitingQty.items.length} item(s)`);
        return this.processOrderLines(
          m,
          waitingQty.items.map((it, i) => ({ ...it, qty: qs[i] })),
          reply,
        );
      }
    }

    // Nobody asked, but the customer is still giving a quantity: they sent a
    // photo, we answered it, and now they say "Add 2pc". That is the quantity
    // for the part we just answered about — the single commonest thing this
    // bot used to ignore. Only counts when the message is NOTHING BUT a
    // quantity, so a fresh part number is never swallowed by it.
    // A swipe-reply onto one of OUR older messages is about that message, not
    // about what we just said - so a bare number in it is not a quantity for
    // the latest part.
    const oldSwipe = Boolean(m.contextId) && m.contextId !== lastBotMsgId(m.chatId);
    const justAnswered = askQty.lastAnswered(m.chatId);
    if (justAnswered && !oldSwipe) {
      const qs = askQty.readAnswer(text, justAnswered.items.length);
      if (qs) {
        askQty.forget(m.chatId);
        store.log(
          this.key,
          `late qty "${text}" -> ${qs.join('/')} on the last ${justAnswered.items.length} item(s)`,
        );
        return this.processOrderLines(
          m,
          justAnswered.items.map((it, i) => ({ ...it, qty: qs[i] })),
          reply,
          null,
          { fromPhoto: true }, // set the quantity, never add to it
        );
      }
    }

    // "alto" on its own means nothing — unless we just asked "kaunsi gaadi?".
    // Then it is the answer, and it belongs onto the question we already have
    // rather than being parsed as a fresh order.
    // Swiped onto an older message: about that message, not an answer to the
    // question we asked last.
    // Not an answer to "Kaunsi gaadi?": a question of its own ("price kitna
    // hai", "naam kya hai") or something else entirely ("account bna do").
    // 22 Sep, live: all three were added to "rear bumper" and searched.
    if (clarify.get(m.chatId) && (NOT_A_PICK_RE.test(text) || customerCreate.wantsToStart(text))) {
      store.log(this.key, `"${text}" is not an answer to the open question - moving on`);
      clarify.clear(m.chatId);
    }
    if (!oldSwipe && clarify.isAnswerTo(m.chatId, text)) {
      const p = clarify.refine(m.chatId, text);
      const hits = await availability.byName(p.base);
      if (hits.top.length === 1) {
        clarify.clear(m.chatId);
        store.log(this.key, `"${p.base}" -> ${hits.top[0].partNo} after clarifying`);
        // They asked what it costs. Answer that, and ask how many - putting
        // one in the cart would be an order nobody placed.
        if (p.rate) {
          return this.quoteForOrder(m, [{ partNo: hits.top[0].partNo, name: hits.top[0].name, requested: p.base }], reply, t);
        }
        return this.processOrderLines(
          m,
          [{ item: hits.top[0].partNo, qty: p.qty, ref: p.ref, key: p.key }],
          reply,
        );
      }
      if (hits.top.length > 1 && p.rate) {
        return this.offerPriced(m, p, hits.top, hits.total || hits.top.length, reply, t);
      }
      if (hits.top.length > 1) {
        const q = clarify.nextQuestion(hits.top, p.asked, m.chatId);
        if (q) {
          clarify.ask(m.chatId, p, q);
          return reply(q.text);
        }
        return reply(clarify.offer(m.chatId, p, hits.top));
      }
      // narrowed to nothing — the extra word was wrong, back to the last list
      clarify.clear(m.chatId);
      return reply(
        t(
          `Couldn't find "${p.base}" - can you describe it another way, or share the part number?`,
          `"${p.base}" nahi mila - thoda alag tarike se bataiye, ya part number ho to bhej dijiye?`,
        ),
      );
    }

    // "5 p", "4", "2pc" with nothing asked - but a part was just discussed.
    // 13 Sep, live: "16510m65l10 -5" was answered with stock, then "5 p" got
    // silence. The counter reads that as five of the part just talked about.
    // Only when that is certain - one part in the discussion, and it is a real
    // part number. Two parts, or only a name, and the customer is asked.
    // A question swiped onto a message that carries part numbers - usually
    // the customer's own list ("26300-02752 40 pcs / 16510m65L10 100 pcs" ->
    // "Hai kya?"). The parts are in the quoted message; the question is about
    // them. A price question falls through with those parts in focus.
    const quoted = m.contextId ? quotedMsg(m.chatId, m.contextId) : null;
    if (quoted && text.length <= 60 && !partish.partNumber(text)) {
      const parts = partsIn(quoted.text);
      if (parts.length) {
        const aboutMoney = /\b(rate|price|mrp|kitne ka|kitne ki|discount|gst)\b/i.test(text);
        const aboutStock = /\b(hai kya|h kya|avl|available|availability|stock|milega|mil jayega|hai ki nahi|hai ki nhi|ye part)\b|\?\s*$/i.test(text);
        if (aboutStock && !aboutMoney) {
          store.log(this.key, `"${text}" swiped onto a message with ${parts.length} part(s) - answering for those`);
          return reply(await this.answerInquiry(parts, m));
        }
        focus.remember(m.chatId, parts.map((p) => ({ item: p, partNo: ai.partNumberIn(p) || null })));
      }
    }

    // A bare number swiped onto an older message: not a quantity for the part
    // in front of us, and not something to stay silent about either.
    if (oldSwipe && ai.bareQty(text)) {
      const n = ai.bareQty(text);
      store.log(this.key, `"${text}" swiped onto an older message - asking what it is for`);
      return reply(
        t(
          `${n} for which one? That was an older message - send it again with the part number or the customer's name.`,
          `${n} kiske liye? Wo purana message tha - part number ya customer ke naam ke saath dobara bhej dijiye.`,
        ),
      );
    }

    {
      const qty = ai.bareQty(text);
      const discussed = qty && !oldSwipe ? focus.get(m.chatId) : null;
      if (qty && discussed) {
        const numbered = discussed.filter((x) => x.partNo && (partish.isPartNumber(x.partNo) || /^\d{7,13}$/.test(x.partNo)));
        if (discussed.length === 1 && numbered.length === 1) {
          // Already in the order: the number is its new quantity, not more of
          // it ("1 kr do" after x2 means 1, not 3).
          const open = orders.findDraft(m.chatId);
          if (open && (await orders.setQty(open, numbered[0].partNo, qty))) {
            store.log(this.key, `bare qty "${text}" -> ${numbered[0].partNo} set to ${qty} (already in the order)`);
            this.askToConfirmLater(m, t);
            const changed = open.lines.filter((l) => availability.sameItem(l.partNo || l.item, numbered[0].partNo));
            return reply(orders.ack(changed, open));
          }
          store.log(this.key, `bare qty "${text}" -> ${numbered[0].partNo} x${qty} (the part just discussed)`);
          return this.processOrderLines(m, [{ item: numbered[0].partNo, qty }], reply);
        }
        store.log(this.key, `bare qty "${text}" with ${discussed.length} part(s) discussed - asking which`);
        if (discussed.length > 1) {
          const names = discussed.map((x) => x.partNo || x.item);
          return reply(
            t(
              `${qty} of which one - ${names.join(' or ')}? Send it with the part number, like ${names[0]} ${qty}.`,
              `${qty} piece kiske - ${names.join(' ya ')}? Part number ke saath bhej dijiye, jaise ${names[0]} ${qty}.`,
            ),
          );
        }
        return reply(
          t(
            `${qty} of ${discussed[0].item} - which exact part? Send its part number with the quantity, like 16510M65L10 ${qty}.`,
            `${discussed[0].item} ke ${qty} piece - exact part number bhej dijiye, jaise 16510M65L10 ${qty}.`,
          ),
        );
      }
    }

    // "Kya hua", "koi update", "reply karo" - the customer is waiting on us.
    // Silence here is the worst answer there is, and a chat model guessing
    // ("order note ho gaya") is the second worst. Say where things really
    // stand: the open order, the part we were discussing, or nothing.
    if (WHAT_HAPPENED.test(text)) {
      store.log(this.key, `"${text}" - telling them where things stand`);
      const draft = orders.findDraft(m.chatId);
      if (draft && draft.lines.length && !this.inquiryOnly(m.from, m.chatId) && (await this.askToConfirmNow(m, t))) {
        return true;
      }
      return reply(this.whereWeAre(m, t));
    }

    const parsed = await ai.parseCustomerMessage(text, availability.catalogNames());
    if (parsed.intent !== 'confirm' && namesPunchQty(orders.findDraft(m.chatId), text)) {
      store.log(this.key, `"${text}" names the quantity the ask would punch — a yes`);
      parsed.intent = 'confirm';
    }

    switch (parsed.intent) {
      // Rates are not quoted over WhatsApp — the founder's rule, and the
      // reason the bot never prints a price. Answering "which part do you
      // need?" to "rate kya hai" pretends we might.
      case 'rate': {
        // WHICH part are they asking about? The one in this message, or
        // failing that whatever is in their cart. Asking "send the part
        // number" to someone who just sent one is the thing that makes a
        // bot feel like a bot.
        const cart = orders.findDraft(m.chatId);
        const inMsg = (await ai.parseCustomerMessage(text.replace(RATE_STRIP, " "), availability.catalogNames()));
        // "Es ki MRP kya h" names nothing - it points at the part we were just
        // discussing. M/S Maan Motors asked exactly that about a coolant on
        // 11 Sep and was asked "Kis part ka?" back. So: what they named; else,
        // if the message points back ("es ki", "iska", "ye"), what we were just
        // discussing; else their cart, as it always was; else what we discussed.
        // A bare "rate kya hai" points nowhere, and after "OF-2002 hata do" the
        // cart is the right guess, not the part they just took out of it. A
        // "part" that is only a pointer ("iska", "Eski saleing") is not a part.
        const named = (inMsg.lines || []).map((l) => l.item).filter((x) => x && !focus.isOnlyPointer(x));
        const discussed = focus.names(m.chatId);
        const inCart = cart && cart.lines.length ? cart.lines.map((l) => l.requested || l.item) : [];
        // "oil filter ka rate kya hai" names the part by what it IS, not its
        // number, so the parser finds nothing to price and the customer got
        // "Kis part ka?". Ask the catalogue first: one match is that part;
        // several means the name is real and the person answering can say
        // which. No match falls through to the usual order below.
        //
        // 22 Sep, live: a voice note, "Maruti Suzuki Swift Dzire ka front
        // bumper kitne ka hai?", transcribed word for word. The parser named
        // the part, so the catalogue was never asked; the rate lookup knows
        // only part numbers, and the customer was told "our team will send
        // it" for a part the portal had, with its price. A NAMED part is
        // looked up by name too, and a person is asked only if the catalogue
        // cannot say which part it is.
        const phrase = named.length ? '' : focus.stripPointers(text.replace(RATE_STRIP, ' '));
        const lookups = named.length ? named : phrase.length >= 3 ? [phrase] : [];
        const found = [];
        let unresolved = 0;
        for (const item of lookups) {
          const no = ai.partNumberIn(item);
          if (no || !availability.isNameQuery(item)) {
            if (no) found.push({ partNo: no });
            else unresolved++;
            continue;
          }
          let top = [];
          let hits = null;
          try {
            hits = await availability.byName(vehicle.narrow(m.chatId, withSpokenCar(m.chatId, item)));
            top = (hits && hits.top) || [];
          } catch (e) {
            store.log(this.key, 'rate: catalogue lookup failed for "' + item + '": ' + String((e && e.message) || e).slice(0, 80));
          }
          if (top.length === 1 && availability.matchTrustworthy(item, top[0])) {
            store.log(this.key, `rate: "${item}" -> ${top[0].partNo} by name (only match)`);
        // Keep what it cost us to find. The next customer asking this way
        // is a vector lookup, not another search (core/parts.remember).
        parts.remember({ partNo: top[0].partNo, name: top[0].name }).catch(() => {});
            found.push({ partNo: top[0].partNo, name: top[0].name, requested: item });
          } else if (top.length >= 1) {
            // Front or rear, which car: ask the way the counter would, and
            // remember it was a price they wanted.
            store.log(this.key, `rate: "${item}" -> ${top.length} catalogue matches; showing them priced`);
            return this.offerPriced(m, { base: item, qty: 1, rate: true }, top, (hits && hits.total) || top.length, reply, t);
          } else {
            unresolved++;
          }
        }
        if (found.length && !unresolved && found.some((f) => f.name)) {
          return this.quoteForOrder(m, found, reply, t);
        }
        const known = named.length
          ? named
          : focus.pointsBack(text) && discussed.length
              ? discussed
              : inCart.length
                ? inCart
                : discussed;

        if (!known.length) {
          return reply(
            t(
              "Which part? Share the number and I'll get you the rate.",
              'Kis part ka? Number bata dijiye, rate bhej deta hoon.',
            ),
          );
        }

        // The rate. Looked for in this order: the list already on screen (the
        // portal priced it when the order was quoted), then the portal itself
        // for a customer it knows, then Odoo's MRP. Our purchase cost is never
        // one of the answers.
        // A salesman asking on a customer's behalf gets THAT customer's rate:
        // on 13 Sep "Mrp of this?" after an analysis for Kalra Motors priced the
        // founder's own account instead.
        const onBehalf = route.onBehalfOf(m);
        const rateCtx = onBehalf || (await customers.resolve(m.from).catch(() => null));
        const acct = onBehalf ? { name: onBehalf.name } : await require('../core/customerLookup').ownRow(m.from).catch(() => null);
        const quoted = await rates
          .quote(known.map((k) => ai.partNumberIn(k) || k), {
            name: acct && acct.name,
            ctx: rateCtx && rateCtx.found ? rateCtx : null,
            lines: onBehalf ? [] : (cart && cart.lines) || [],
            label: onBehalf ? onBehalf.name : null,
          }, t)
          .catch((e) => {
            store.log(this.key, 'rate quote failed: ' + String((e && e.message) || e).slice(0, 110));
            return null;
          });
        if (quoted) {
          store.upsertCustomer(m.from);
          return reply(quoted);
        }

        // The portal could not price it. Before a person is asked, check
        // whether one has already answered this — payment terms, a standing
        // discount, "what is the rate for X" answered last week. A rate
        // question was the one give-up path that never consulted what the bot
        // had been taught.
        if (kb.enabled()) {
          // Not `known` — that is the list of parts in this scope.
          const taught = await kb.answer(text, {
            chatId: m.chatId,
            customerId: store.normPhone(m.from),
            agentId: this.inquiryOnly(store.normPhone(m.from), m.chatId) ? store.normPhone(m.from) : null,
          });
          if (taught.answered) {
            store.log(this.key, `rate question answered from knowledge #${taught.entry.id}`);
            return reply(taught.text);
          }
        }

        // Rates come from a person who knows the account. Send it to the
        // same helper everything else goes to, with the parts attached.
        const raised = await escalation.create(this, {
          chatId: m.chatId,
          customerPhone: m.from,
          customerMessageId: m.id || null,
          item: known.slice(0, 5).join(", "),
          qty: 1,
          kind: 'inquiry',
          reason: 'RATE',
        });
        store.log(this.key, `rate asked for ${known.length} part(s)`);
        return reply(
          raised
            ? t(
                `Rate for ${known.slice(0, 3).join(", ")} — our team will send it to you shortly.`,
                `${known.slice(0, 3).join(", ")} ka rate team abhi bhej degi.`,
              )
            : t(
                'Our team will send you the rate shortly.',
                'Rate team abhi bhej degi.',
              ),
        );
      }
      case 'status':
        return reply(await this.orderStatus(m));

      case 'inquiry': {
        // "iska stock hai?" came back as a part named "iska" and went to the
        // portal as one. A pointer is not a part: drop it, and if that leaves
        // nothing, answer about what we were just discussing.
        const items = (parsed.items || []).filter((x) => !focus.isOnlyPointer(x));
        if (!items.length && (parsed.items || []).length && focus.get(m.chatId)) {
          return reply(await this.answerInquiry(focus.names(m.chatId), m));
        }
        // "GST kitna lagega" - the tax came with the price when this list was
        // made (commercial-analyze), so it is already on the line. Answering
        // it from there is the whole point of keeping the portal's full reply.
        if (/\b(gst|tax)\b/i.test(text)) {
          const cart = orders.findDraft(m.chatId);
          const priced = ((cart && cart.lines) || []).filter((l) => l.taxPercent);
          if (priced.length) {
            const rates = [...new Set(priced.map((l) => l.taxPercent))];
            const one = priced[0];
            // The rate already has the GST in it - never "+ GST" (13 Sep, checked on an Odoo bill).
            const amount = one.rate ? ' ' + (one.partNo || one.item) + ' — ₹' + one.rate + t(' per pc, GST included.', ' per pc, GST included.') : '';
            store.log(this.key, 'GST answered from the priced list');
            return reply(
              rates.length === 1
                ? t(rates[0] + '% GST.' + amount, 'GST ' + rates[0] + '% lagta hai.' + amount)
                : t(
                    'GST: ' + priced.map((l) => (l.partNo || l.item) + ' ' + l.taxPercent + '%').join(', '),
                    'GST: ' + priced.map((l) => (l.partNo || l.item) + ' ' + l.taxPercent + '%').join(', '),
                  ),
            );
          }
        }

        // No part number anywhere in it ("You deal in rane also?", "Ye vala
        // hai ki nhi"): the gates would search the catalogue for the words or
        // ask a person. The model decides first - unless it points at the part
        // we were just discussing, or a person already taught the answer.
        if (
          !items.some(hasPartNumber) &&
          !hasPartNumber(text) &&
          !(focus.pointsBack(text) && focus.get(m.chatId)) &&
          !(!items.length && knowledge.findNote(text))
        ) {
          if (await this.followModel(m, text, reply, t)) return true;
        }

        if (!items.length) {
          // Did a human already answer this exact question once? Then answer
          // from memory instead of asking them again.
          const known = knowledge.findNote(text);
          if (known) return reply(known.answer);

          // The message carries no part number at all — it is conversation
          // ("Available hai ki nhi ye batao"). Asking a human about a phrase
          // like that wastes their time, and looking it up would put nonsense
          // in front of the portal. Ask for the part number instead.
          //
          // No items AND nothing that could be a part IS the no-part case. The
          // `noPart` flag alone is set on only one parser path, so "Please send
          // me correct information" and "Available?" fell through and were sent
          // to a human as if they were parts to identify.
          if (parsed.noPart) {
            // "ye kitna hai", "iska kya scene hai" - pointing at the part we were
            // just discussing, not starting a new conversation.
            if (focus.pointsBack(text) && focus.get(m.chatId)) {
              return reply(await this.answerInquiry(focus.names(m.chatId), m));
            }
            // No part to look up — so this is conversation wearing an inquiry's
            // clothes: "Can you arrange this?", "kitna time lagega". Answering
            // every one of them with "which part do you need?" is the robotic
            // habit this layer exists to remove. If it has nothing to say, the
            // old line still stands.
            if (await this.converse(m, text, reply)) return true;
            const draft = orders.findDraft(m.chatId);
            if (draft && draft.lines.length) {
              return reply(
                t(
                  `Your current list:\n${orders.summary(draft)}\n\nFor any other part, send its part number.`,
                  `Aapki current list:\n${orders.summary(draft)}\n\nKisi aur part ke liye uska number bhej dijiye.`,
                ),
              );
            }
            return reply(
              t(
                'Which part do you need? Part number and quantity is enough - like 43401M68P01 2',
                'Kaunsa part chahiye? Part number aur quantity bata dijiye - jaise 43401M68P01 2',
              ),
            );
          }

          // Before troubling a person: does the CATALOGUE recognise any of this?
          // A phrase our own parts list has never heard of ("Please send me
          // correct information", "When to expect?", "Wait") is conversation,
          // not a part. Escalating those buried the helper in questions that had
          // no answer — and a helper who is spammed stops replying at all.
          const phrase = text
            .replace(/[?.!,]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          const hits = phrase.length >= 4 ? await availability.byName(vehicle.narrow(m.chatId, phrase)) : { total: 0, top: [] };

          if (hits.top.length === 1) {
            return this.processOrderLines(m, [{ item: hits.top[0].partNo, qty: 1 }], reply);
          }
          if (hits.top.length > 1) {
            const q = clarify.nextQuestion(hits.top, [], m.chatId);
            if (q) {
              clarify.ask(m.chatId, { base: phrase, qty: 1 }, q);
              return reply(q.text);
            }
            return reply(clarify.offer(m.chatId, { base: phrase, qty: 1 }, hits.top));
          }

          // Nothing in the catalogue. Only a phrase that still looks like a
          // part request is worth a human's time.
          if (availability.looksLikePartNumber(phrase)) {
            await escalation.create(this, {
              chatId: m.chatId,
              customerPhone: m.from,
              customerMessageId: m.id || null,
              item: phrase,
              partNo: availability.extractPartNo(phrase),
              qty: 1,
              kind: 'inquiry',
            });
            return true;
          }
          if (focus.pointsBack(text) && focus.get(m.chatId)) {
            return reply(await this.answerInquiry(focus.names(m.chatId), m));
          }
          // Nothing here was a part after all — "order kr skta hoon?", "delivery
          // karte ho", "kya kya milta hai". Those are questions with answers,
          // and replying "send the part number" to all of them is the canned
          // dead end that made this feel like a machine. The line below stays
          // as the fallback for when there is genuinely nothing to say.
          if (await this.converse(m, text, reply)) return true;
          return reply(
            t(
              "Tell me the part number or name and the quantity - I'll check right away.",
              'Part number ya naam aur quantity bata dijiye, turant check kar deta hoon.',
            ),
          );
        }
        return reply(await this.answerInquiry(items, m));
      }

      case 'order':
        // No line carries a part number ("Need 5pc", "6pc needed"): the gates
        // would look up "Need" and ask a person. The model, with the chat in
        // view, decides first.
        if (!(parsed.lines || []).some((l) => hasPartNumber(l.item)) && !hasPartNumber(text)) {
          if (await this.followModel(m, text, reply, t)) return true;
        }
        return this.processOrderLines(m, parsed.lines || [], reply);

      case 'set_qty': {
        if (!hasPartNumber(parsed.item) && !hasPartNumber(text) && !orders.findDraft(m.chatId)) {
          if (await this.followModel(m, text, reply, t)) return true;
        }
        const order = orders.findDraft(m.chatId);
        if (order && (await orders.setQty(order, parsed.item, parsed.qty))) {
          const changed = order.lines.filter((l) => availability.sameItem(l.item, parsed.item));
          return reply(orders.ack(changed, order));
        }
        // Not a quantity change after all ("AC Gas to 4" with no such line in
        // the draft) — treat it as a new order line rather than rejecting the
        // customer with "couldn't find that".
        return this.processOrderLines(m, [{ item: parsed.item, qty: parsed.qty }], reply);
      }

      case 'remove': {
        const order = orders.findDraft(m.chatId);
        if (!order) return reply(t('There is no open order to remove anything from.', 'Abhi koi open order nahi hai jisme se hataun.'));
        // "ye wala rehne do" reaches here with nothing to remove, and answered
        // with the literal `"" aapke order mein nahi mila`.
        if (!String(parsed.item || '').trim()) {
          return reply(
            t(
              'Which part should I remove?',
              'Kaunsa part hatana hai?',
            ),
          );
        }
        // Two different parts under that name: none is taken out, they say which (founder, 18 Dec: "remove only that part").
        const fits = orders.linesFor(order, parsed.item);
        if (orders.severalParts(fits)) {
          return reply(t('Which one should come out?', 'Inme se kaunsa hatana hai?') + '\n' + fits.map((l) => '• ' + (l.partNo || l.item)).join('\n'));
        }
        const buyer = (order.portalCustomer && order.portalCustomer.buyerId) || null;
        require('../core/enquirySession').remove(m.chatId, buyer, [parsed.item, ...fits.map((l) => l.partNo || l.item)]);
        if (orders.removeItem(order, parsed.item)) {
          // No count and no inline "confirm?" — that ask comes once, at the
          // end, from askToConfirmLater. An empty order is different: that IS
          // the news, and nothing else would say it.
          this.askToConfirmLater(m, t);
          return reply(
            order.lines.length
              ? t('Removed.', 'Hata diya.')
              : t('Removed. Your order is now empty.', 'Hata diya. Order ab khaali hai.'),
          );
        }
        return reply(
          t(`Couldn't find "${parsed.item}" in your order.`, `"${parsed.item}" aapke order mein nahi mila.`),
        );
      }

      case 'confirm': {
        // A yes to "cancel the whole order?" is a cancel, not an order.
        // The age is checked here too: the minute sweep has not run yet when a
        // restart brings back an old ask.
        if (pendingCancel.has(m.chatId) && Date.now() - pendingCancel.get(m.chatId) <= CANCEL_ASK_MS) {
          pendingCancel.delete(m.chatId);
          const doomed = orders.findDraft(m.chatId);
          if (doomed) {
            orders.cancel(doomed);
            return reply(
              t(
                `Order ${doomed.id} cancelled.`,
                `Order ${doomed.id} cancel kar diya.`,
              ),
            );
          }
        }

        // In a GROUP, "ok" / "ha" / "done" / "thik hai" are far more likely
        // a reply to a human than an order confirmation. Only an unmistakable
        // yes may place an order there — nothing is ordered on a filler word.
        if (
          m.isGroup &&
          !/^(yes+|confirm(ed)?|confirm karo|haan+|pakka|final|book it|place (the )?order)\b/i.test(text)
        ) {
          // Not a yes - but still a message. "Baki bill kardo" in a group got
          // nothing at all (sandbox, 13 Sep). A bare "ok" stays unanswered.
          return this.afterGates(m, text, reply, t);
        }
        // A number that only asks - the sales team, and admins since 13 Sep -
        // places nothing until a customer is picked. An old draft still sitting
        // on its chat (ORD-1040, 28 lines on the founder's "Anuj" account) must
        // not be punched by a "haan" meant for something else.
        if (this.inquiryOnly(m.from, m.chatId)) return this.afterGates(m, text, reply, t);
        const order = orders.findDraft(m.chatId);
        // A bare "yes" with no draft: still a message, answered (never silence).
        if (!order || !order.lines.length) return this.afterGates(m, text, reply, t);

        // "yes only 6", "sirf 2 aur 5", "only 72321M68P00": a yes to PART of
        // the list. 14 Sep, live: "yes only 6" punched all six lines as SO 686
        // (cancelled at once).
        if (ONLY_WORD.test(text)) return this.keepOnly(m, text, reply, t, order);

        // THE ASK WAS OVERTAKEN. 14 Sep, live: the list was asked at 14:09;
        // then "only 10" got "I am checking this part", "what happen" got a
        // chat line - and the "ok" at 14:23, answering THOSE, punched all ten
        // lines as SO 687. Once the bot has said anything else since asking, a
        // yes is answered by showing the list and asking again.
        if (order.confirmAskedAt && !cartDraft.agreed(order) && !cartDraft.shown(m.chatId, order) && !cartDraft.directPunch(m.chatId)) {
          const askedAt = Date.parse(order.confirmAskedAt);
          const since = conversation
            .turns(m.chatId)
            .filter((x) => x.role === 'us' && typeof x.at === 'number' && x.at > askedAt + 5000);
          if (since.length) {
            cancelConfirmNudge(m.chatId);
            order.confirmAskedAt = new Date().toISOString();
            store.save();
            store.log(this.key, `yes on ${order.id}, but ${since.length} other message(s) went out since the ask - asking again`);
            return reply(
              t(`${orders.summary(order)}\n\nShall I place this order?`, `${orders.summary(order)}\n\nYe order punch kar dun?`),
            );
          }
        }

        // NO ASK, NO ORDER. On 12 Sep the "Confirm karun?" lived only in a
        // setTimeout; a deploy restarted the bot, the question never went
        // out, and the customer's next "Ok" - meaning "ok, noted" - punched
        // SO 626. The ask is now recorded on the draft and saved, so the
        // first yes after a lost ask asks again instead of ordering.
        if (!order.confirmAskedAt) {
          order.confirmAskedAt = new Date().toISOString();
          store.save();
          cancelConfirmNudge(m.chatId);
          store.log(this.key, `yes on ${order.id} with no ask sent - asking first`);
          return reply(
            t(
              `${orders.summary(order)}\n\nShall I place this order?`,
              `${orders.summary(order)}\n\nYe order punch kar dun?`,
            ),
          );
        }

        // An order must be punched against a REAL buyer on the portal. If we
        // cannot name one, refuse — never invent a buyer, and never fall back
        // to the bot's own account, which would file the order against
        // Cartrends instead of the customer.
        const buyer = order.portalCustomer || (await customers.resolve(m.from));
        if (buyer.found === false) {
          // Said once. On 13 Sep, live, the same paragraph went out three
          // times in a row - to "Hn", "Ok" and "Thik hai.. mt kro".
          const toldAlready = conversation
            .turns(m.chatId)
            .filter((x) => x.role === 'us')
            .slice(-4)
            .some((x) => /register nahi hai|not registered/i.test(x.text));
          if (toldAlready) {
            return reply(
              t(
                'Noted - your list is saved, and the order goes in as soon as the account is set up.',
                'Theek hai sir - list save hai, account bante hi order lag jayega.',
              ),
            );
          }
          // Waiting for someone to ring them back is how an order dies. The
          // form the sales desk fills in on paper is asked here instead, one
          // question at a time — and it still ends at the Sales Head, who is
          // the only one who may set credit and discount.
          store.log(this.key, `unregistered ${m.from} confirmed an order — starting the customer form`);
          return reply(
            t(
              'Your account is not registered yet, so I cannot place the order — but I can open it now.\n\n',
              'Aapka account abhi register nahi hai, isliye order punch nahi kar paunga — par abhi bana dete hain.\n\n',
            ) + customerCreate.start(m.chatId, m.from, t),
          );
        }
        if (buyer.found === null) {
          return reply(
            t(
              "Our system isn't responding right now - could you OK it again in a few minutes?",
              'System abhi respond nahi kar raha - thodi der mein ek baar phir OK kar dijiye?',
            ),
          );
        }
        if (buyer.canConfirm === false) {
          return reply(
            t(
              'Your account is not enabled for placing orders yet. Our team will contact you shortly.',
              'Aapke account se abhi order punch nahi ho sakta. Hamari team jald aapse sampark karegi.',
            ),
          );
        }
        order.portalCustomer = buyer;

        // WHO is punching it. The portal keeps "which agent sold what" in
        // actor_user_id, and it knows the mobile→user mapping itself. A number
        // it does not know simply carries no actor, exactly as before.
        // And the number itself, kept on the order: an agent with his OWN
        // portal login punches on it (founder, 30 Sep), and a held or
        // Sales-Head-approved order is punched hours later, from code that no
        // longer has the message in hand.
        order.punchedBy = m.from;
        require('../core/salesAgents').stampOrder(order);
        store.save();
        try {
          const actor = await portal.userForMobile(m.from);
          if (actor && actor.userId) {
            order.actorUserId = actor.userId;
            order.actorName = actor.username || null;
            store.save();
          }
        } catch (e) {
          store.log(this.key, 'actor lookup failed: ' + String((e && e.message) || e).slice(0, 90));
        }

        // ONE INVOICE ON CREDIT (founder, 26 Sep): a salesman's order for a
        // customer who still owes Rs 1 or more is held — the customer gets the
        // amount and the QR, the accountant confirms the payment, and then the
        // order goes on by itself (to the Sales Heads while placing is off).
        const heldFor = salesOrder.activeCustomer(m.chatId);
        // THEIR OWN ORDER, on the desk (founder, 30 Sep: "if customer has due
        // balance then send customer a gentle remainder ... and hold the order
        // until payment received"): held the same way, told gently here.
        if (!heldFor && !this.isOperator(m) && order.portalCustomer && order.portalCustomer.buyerId) {
          const hold = await this.holdForPayment(order, order.portalCustomer).catch(() => null);
          if (hold) return reply(this.gentleDueText(order.portalCustomer, hold, t, m.chatId));
        }
        if (heldFor && order.portalCustomer && order.portalCustomer.buyerId) {
          const pc = order.portalCustomer;
          const custPhone = String(pc.phone || (pc.raw && (pc.raw.phone || pc.raw.mobile)) || '').replace(/\D/g, '').slice(-10);
          const hold = await this.holdForPayment(order, pc, {
            customerPhone: custPhone.length === 10 ? '91' + custPhone : null,
            agent: customerCreate.agentName(m.from) || null,
          }).catch(() => null);
          // NO AMOUNT TO THE AGENT unless core/dueShare allows it (founder, 28 Nov: "only stop sharing due balnce to customer
          // and agent from everywhere"): held, the customer has the reminder and QR, follow it up.
          if (hold && !require('../core/dueShare').mayShow(m.chatId)) {
            return reply(
              t(
                `${heldFor.name} has an earlier payment pending, so ${order.id} is on hold until it is paid${custPhone.length === 10 ? '; a gentle reminder and the payment QR went to the customer' : ''}. Please follow up the payment. Once our accountant confirms it, it goes ahead by itself and you get the order number here. The enquiry is saved: if the payment is cleared another way, send "recall ${order.id}" to punch it.`,
                `${heldFor.name} ka pichla payment abhi baaki hai, isliye ${order.id} payment tak hold pe hai${custPhone.length === 10 ? '; customer ko vinamra reminder aur payment QR bhej diya' : ''}. Kripya payment follow up kar lijiye. Accountant ke confirm karte hi order apne aap aage jayega aur order number yahin milega. Enquiry save hai: payment kisi aur tarah clear ho to "recall ${order.id}" likhiye, punch ho jayega.`,
              ),
            );
          }
          if (hold && hold.chequeAmount > 0) {
            // A cheque is in but does not cover it all: the total, the
            // cheque, and what is still to pay (founder, 29 Sep).
            return reply(
              t(
                `${heldFor.name} — the cheque is counted, but the due is not cleared yet:

${payments.breakdown(hold.detail, t)}

${order.id} is on hold until the remaining ${payments.money(hold.due)} is paid${custPhone.length === 10 ? '; the breakdown and the payment QR went to the customer' : ''}. Once our accountant confirms the payment it goes ahead by itself, and you get the order number here. The enquiry is saved: if the payment is cleared another way, send "recall ${order.id}" to punch it.`,
                `${heldFor.name} — cheque gin liya hai, par baaki abhi pura nahi hua:

${payments.breakdown(hold.detail, t)}

Baaki ${payments.money(hold.due)} pay hone tak ${order.id} hold pe hai${custPhone.length === 10 ? '; ye detail aur payment QR customer ko bhej diya' : ''}. Accountant ke confirm karte hi order apne aap aage jayega aur order number yahin milega. Enquiry save hai: payment kisi aur tarah clear ho to "recall ${order.id}" likhiye, punch ho jayega.`,
              ),
            );
          }
          if (hold) {
            return reply(
              t(
                `${heldFor.name} still owes ${payments.money(hold.due)} — with one invoice on credit, no new order until it is paid. ${order.id} is on hold${custPhone.length === 10 ? '; a gentle reminder with the amount and the payment QR went to the customer' : ''}. Once our accountant confirms the payment it goes ahead by itself, and you get the order number here. The enquiry is saved: if the payment is cleared another way, send "recall ${order.id}" to punch it.`,
                `${heldFor.name} ka ${payments.money(hold.due)} abhi baaki hai — ek invoice credit billing hai, isliye pay hone tak naya order nahi. ${order.id} hold pe hai${custPhone.length === 10 ? '; customer ko amount aur payment QR ke saath ek vinamra reminder bhej diya' : ''}. Accountant ke confirm karte hi order apne aap aage jayega aur order number yahin milega. Enquiry save hai: payment kisi aur tarah clear ho to "recall ${order.id}" likhiye, punch ho jayega.`,
              ),
            );
          }
        }

        // DRAFT SO FIRST (founder, 17 Oct; core/cartDraft): the yes to the cart
        // brings the draft SO PDF, nothing punched; the "haan" to that same
        // draft is what punches and confirms it.
        // ORDERED THIS RECENTLY? A customer is asked; our staff are told who (core/repeatOrder).
        const onCustomer = salesOrder.activeCustomer(m.chatId);
        // A customer's own cart: what is already in a recent order is taken out, and they are told (core/repeatOrder).
        if (!cartDraft.agreed(order) && !onCustomer && !this.isOperator(m)) {
          const gone = await require('../core/repeatOrder').dropRepeats(order, m.chatId, t).catch(() => null);
          if (gone) await reply(gone.text);
          if (gone && gone.empty) {
            order.status = 'cancelled';
            order.cancelledWhy = 'every part already in a recent order';
            store.save();
            cartDraft.clear(m.chatId);
            return true;
          }
        }
        if (!cartDraft.agreed(order) && (onCustomer || !this.isOperator(m))) {
          const again = await require('../core/repeatOrder').question(order, t, onCustomer ? { phone: m.from, customer: onCustomer } : null).catch(() => null);
          if (again) return reply(again);
        }
        if (!cartDraft.agreed(order) && !cartDraft.seen(m.chatId, order)) {
          const forDraft = salesOrder.activeCustomer(m.chatId);
          const d = await cartDraft.send(this, m.chatId, order, { customer: forDraft || order.portalCustomer, by: forDraft ? customerCreate.agentName(m.from) || null : null });
          if (d.empty && (await cartDraft.offerAdvance(this, m.chatId, order))) return reply(cartDraft.TEXT.advanceAsked);
          if (d.empty) return reply(cartDraft.TEXT.empty);
          const asked = await reply(d.sent ? cartDraft.TEXT.draftAbove : d.lines.map((l, i) => `${i + 1}. ${l.partNo} × ${l.qty}`).join(String.fromCharCode(10)) + String.fromCharCode(10, 10) + cartDraft.TEXT.inWords(d.again)); order.confirmAskedAt = new Date().toISOString(); // the haan answers the draft
          store.save();
          return asked;
        }
        // THE PUNCH CHECK (founder, 13 Nov; core/punchCheck): their words to the draft read again, on their own.
        if (!cartDraft.agreed(order)) {
          const pc = await require('../core/punchCheck').check({ message: m, order, customerName: (onCustomer && onCustomer.name) || (order.portalCustomer && order.portalCustomer.name), chatId: m.chatId });
          if (!pc.go)
            return reply(
              t(
                'Nothing is placed yet. If the draft above is right, just say "yes"; otherwise tell me what to change.',
                'Abhi order punch nahi kiya. Upar wala draft sahi hai to "haan" likhiye, warna bataiye kya badalna hai.',
              ),
            );
        }
        cartDraft.agree(order);
        try {
          const result = await orders.confirm(order);

          // Two "yes" in the same second - a duplicate webhook, or a double
          // tap. The first one is already at the portal; a second punch would
          // be a second sales order.
          if (result.busy) {
            return reply(t('One moment — I am placing it now.', 'Ek minute — laga raha hoon.'));
          }
          // No customer on the order: the portal would bill nobody.
          if (result.noCustomer) {
            return reply(t('Which customer is this order for? Send their name first.', 'Ye order kis customer ka hai? Pehle customer ka naam bhejiye.'));
          }

          // LOSS BILLING (founder, 30 Sep): below our cost, so it waits for
          // Prateek Sir's OK. The customer never hears about cost or loss.
          if (result.loss) {
            const forCustomerL = salesOrder.activeCustomer(m.chatId);
            const sentL = await this.requestOrderApproval(order, { ...(forCustomerL ? { by: customerCreate.agentName(m.from) || m.from } : {}), loss: result.loss });
            if (forCustomerL) {
              return reply(
                sentL
                  ? this.lossSaid(order, t) || t(
                      `${forCustomerL.name}'s order (${order.id}) sells below our cost on ${result.loss.lines.length} line(s) (loss ${lossBilling.money(result.loss.total)}), so it has gone to ${lossBilling.approverNames(order)} for loss billing approval. It is punched on the portal only once approved — you get the order number here.`,
                      `${forCustomerL.name} ka order (${order.id}) ${result.loss.lines.length} line pe cost se kam pe hai (loss ${lossBilling.money(result.loss.total)}), isliye loss billing approval ke liye ${lossBilling.approverNames(order)} ko bhej diya. Approve hone pe hi portal pe punch hoga — order number yahin milega.`,
                    )
                  : t(`${order.id} sells below our cost and could not be sent for approval — nothing was punched.`, `${order.id} cost se kam pe hai aur approval ke liye nahi ja paya — kuch punch nahi hua.`),
              );
            }
            return reply(
              t(
                'Thank you, your order is received. It goes through one final check with our team, and I will send you the order number as soon as it is placed.',
                'Shukriya, aapka order mil gaya hai. Hamari team ek final check kar rahi hai — place hote hi order number bhej dunga.',
              ),
            );
          }

          // Testing mode: the draft is kept exactly as it is, so the same YES
          // will place it the moment ORDER_CONFIRM_ENABLED is turned on.
          if (result.blocked) {
            // A SALESMAN'S ORDER while placing is switched off goes to the
            // Sales Heads, like a customer's: "OK ORD-…" places it and the
            // portal order number comes back here. 26 Sep, live: it was
            // answered "abhi testing chal rahi hai" and dropped.
            const forCustomer = salesOrder.activeCustomer(m.chatId);
            if (forCustomer && order.portalCustomer && order.portalCustomer.buyerId) {
              const sent = await this.requestOrderApproval(order, { by: customerCreate.agentName(m.from) || m.from });
              if (sent) {
                return reply(
                  this.chequeCoveredNote(order, t) +
                    t(
                      config.dealerPortal.selfConfirm ? `${forCustomer.name}'s order (${order.id}) is above for you to confirm — reply OK and it is punched.` : `${forCustomer.name}'s order (${order.id}) has gone to the Sales Head for approval. Once approved it is placed on the portal and you get the order number here.`,
                      config.dealerPortal.selfConfirm ? `${forCustomer.name} ka order (${order.id}) upar hai — OK likhiye, punch ho jayega.` : `${forCustomer.name} ka order (${order.id}) Sales Head ko approval ke liye bhej diya. Approve hote hi portal pe place hoga aur order number yahin milega.`,
                    ),
                );
              }
            }
            const salesNote = salesOrder.whenBlocked(m.chatId, order, t);
            if (salesNote) return reply(salesNote);
            return reply(
              t(
                `I have noted your order (${result.lines} item). Our team will confirm and update you.`,
                `Aapka order note kar liya hai (${result.lines} item). Team confirm karke aapko update karegi.`,
              ),
            );
          }

          // Stock moved (or the quote aged out) — show the CURRENT figures and
          // wait for a fresh yes. Never place an order on the same message
          // that refreshed the numbers: the customer must agree to the figure
          // they were actually shown.
          if (result.stale) {
            if (result.expired) {
              return reply(
                t(
                  'That order has been open too long, so the quantities are no longer reliable. ' +
                    'Please send the items again and I will check fresh stock for you.',
                  'Ye order kaafi der se khula tha, isliye quantity ab pakki nahi hai. ' +
                    'Item dobara bhej dijiye, main fresh check kar deta hoon.',
                ),
              );
            }
            // Re-quoting IS the ask: it shows the new figures and asks
            // about them, so the next yes agrees to what was shown.
            order.confirmAskedAt = new Date().toISOString();
            store.save();
            return reply(
              t(
                `⚠️ Stock changed since I checked${result.ageMin ? ` (${result.ageMin} min ago)` : ''}. Here it is right now:\n` +
                  `${orders.summary(order)}\n\nShall I confirm with these quantities?`,
                `⚠️ Jab se check kiya tha, stock badal gaya hai${result.ageMin ? ` (${result.ageMin} min pehle)` : ''}. Abhi ye hai:\n` +
                  `${orders.summary(order)}\n\nIn quantity ke saath confirm kar dun?`,
              ),
            );
          }

          // Nothing in stock: no SO at all (founder, 14 Sep - only what is
          // there is punched). The list stays open.
          if (result.nothingInStock) {
            const names = (result.skipped || []).map((l) => l.requested || l.item).join(', ');
            // THE ADVANCE ORDER QUESTION (8 Oct, live, Shubham Maurya:
            // 45201M76T01 for Customer Testing — "SO nahi banaya"). Their yes
            // books it on the portal; the same step the approval path takes.
            if (config.advanceAskFirst) {
              this.markPlacedBy(order, m);
              await this.offerEta(order, { skipped: result.skipped || order.lines, short: [] }, null).catch(() => null);
            }
            return reply(
              t(
                `None of these is in stock right now, so no SO was made: ${names}.`,
                `Inme se koi part abhi stock mein nahi hai, isliye SO nahi banaya: ${names}.`,
              ),
            );
          }

          const { soNumber, placed } = result;
          // A pending list becomes one sales order per customer order number,
          // so the customer needs all of them back against their own numbers
          // — that is how they will match the bills.
          // The draft was checked before the punch: confirmed now, allocation
          // starts, and the confirmed SO PDF follows (core/cartDraft).
          const forCustomer = salesOrder.activeCustomer(m.chatId);
          const ap = await cartDraft.afterPunch(this, m.chatId, order, soNumber, { who: forCustomer ? forCustomer.name : (order.portalCustomer && order.portalCustomer.name) || '', customer: !forCustomer, phone: m.from });
          let msg =
            ap.formSays +
            (placed && placed.length > 1 ? '\n' + placed.map((p) => `ORDER ${p.ref} → *${p.soNumber}* (${p.lines} item)`).join('\n') : '');
          // The SO holds only what is in stock (founder, 14 Sep), and the
          // message is just "Draft SO X taiyar hai" - the draft that follows
          // shows what is in it. No "reserved, coming on order", no "jitna
          // stock hai utna hi SO mein", no "stock mein nahi" ("ye sb mt likho").
          const { punchedLines = [] } = result;
          // And what the portal really took, against what was sent (SO 687:
          // the bot believed ten lines went in).
          const took = (placed || []).every((p) => Array.isArray(p.portalLines)) ? (placed || []).flatMap((p) => p.portalLines) : null;
          if (took) {
            const key = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
            const notTaken = punchedLines
              .map((p) => ({ p, got: took.filter((x) => key(x.partNo) === key(p.partNo)).reduce((s, x) => s + (Number(x.qty) || 0), 0) }))
              .filter((x) => x.got < x.p.qty);
            if (notTaken.length) {
              const listed = notTaken
                .map((x) => `${x.p.partNo} - ${x.got ? t(`only ${x.got} of ${x.p.qty} ordered`, `${x.p.qty} mein se sirf ${x.got} order hue`) : t('NOT ordered', 'order NAHI hua')}`)
                .join('\n');
              msg += t(`\n\n⚠️ These could not be ordered:\n${listed}`, `\n\n⚠️ Ye order nahi ho paye:\n${listed}`);
              store.log(this.key, `SO ${soNumber}: portal did not take ${notTaken.map((x) => x.p.partNo + ' ' + x.got + '/' + x.p.qty).join(', ')}`);
            }
          }
          const also = this.crossSellFor(order.lines);
          if (also.length) {
            msg += t(
              `\n\n🛠 *You may also need:* ${also.join(', ')} — send quantities and we'll add them.`,
              `\n\n🛠 *Ye bhi lag sakta hai:* ${also.join(', ')} — quantity bhej dijiye, add kar dunga.`,
            );
          }
          // A salesman is told the SO is punched and for whom; a customer
          // gets their own message. Then both see the same thing.
          if (!salesOrder.afterPunch(m.chatId, result, t)) store.upsertCustomer(m.from);
          await reply(msg);
          // Nothing is allocated yet: the order sits on the portal with
          // do_status "pending" while the draft SO is checked
          // (core/soReview). The next yes is what starts the packing, and
          // the confirmed SO comes back after it.
          // What could not go in — not in stock, or the rest of a short line —
          // is offered as an advance order on the portal, as on the approval path.
          if (config.advanceAskFirst && ((result.skipped || []).length || (result.short || []).length)) {
            this.markPlacedBy(order, m);
            await this.offerEta(order, result, soNumber).catch(() => null);
          }
          return true;
        } catch (e) {
          store.log(this.key, 'confirm failed: ' + e.message);
          // NEVER tell the customer an order exists when the portal refused,
          // and never say the team was told unless it was. A credit hold is
          // a decision somebody here can clear, so it is named and sent to
          // the people who can clear it (core/punchRefused).
          const blockedFor = salesOrder.activeCustomer(m.chatId);
          return reply(
            await punchRefused.handle(this, e, {
              phone: m.from,
              chatId: m.chatId,
              order,
              customerName: blockedFor ? blockedFor.name : (order.portalCustomer && order.portalCustomer.name) || null,
              t,
            }),
          );
        }
      }

      // "rehne do", "abhi rehne do", "nahi chahiye" — it might mean one item,
      // the whole order, or just this conversation. It binned a two-item cart
      // on the live line. Now it asks, and the next yes does it.
      case 'maybe_cancel': {
        const order = orders.findDraft(m.chatId);
        // Nothing to cancel: still a message, answered like any other.
        if (!order || !order.lines.length) return this.afterGates(m, text, reply, t);
        pendingCancel.set(m.chatId, Date.now());
        return reply(
          t(
            'Cancel the whole order? Or is it just one part you want out?',
            'Poora order cancel kar dun? Ya bas koi ek part hatana hai?',
          ),
        );
      }

      case 'cancel': {
        const order = orders.findDraft(m.chatId);
        // Nothing to cancel is still an answer (13 Sep, live: "cancel order"
        // twice, after ORD-1040 was already gone, got silence). A customer
        // picked for an order with nothing in it yet is what they mean.
        if (!order) {
          // Only parts asked about, no cart yet: those are what they cancel (core/cartClear).
          const whose = salesOrder.activeCustomer(m.chatId) || (await customers.resolve(m.from).catch(() => null));
          if (require('../core/cartClear').clear(m.chatId, whose && whose.buyerId).cleared) {
            require('../core/offeredParts').forget(m.chatId);
            return reply(t('Cancelled. Send the parts for a new cart.', 'Cancel kar diya. Naye cart ke parts bhejiye.'));
          }
          const picked = salesOrder.activeCustomer(m.chatId);
          if (picked) {
            salesOrder.clear(m.chatId);
            store.log(this.key, `cancel with no cart - closed the order for ${picked.name}`);
            return reply(
              t(
                `Closed the order for ${picked.name} - nothing had been added to it.`,
                `${picked.name} ka order band kar diya - usme koi part nahi joda tha.`,
              ),
            );
          }
          return reply(t('There is no open order to cancel.', 'Abhi koi open order nahi hai jise cancel karun.'));
        }
        pendingCancel.delete(m.chatId);
        orders.cancel(order);
        return reply(
          t(
            `Order ${order.id} cancelled.`,
            `Order ${order.id} cancel kar diya.`,
          ),
        );
      }

      default:
        // Nothing in the order pipeline matched. That used to end here in
        // silence, which on a live chat reads as broken — the counter man
        // answers "Wait" and "Can you arrange this?" in four words. Groups get
        // the same (founder, 13 Sep: every change for everyone); Cartrends
        // staff in a group never reach here - pipeline/route drops them.
        // What the Understand model makes of it, with the chat in view. An
        // order it understood is read back before anything is added; an order
        // it could not pin to a real part gets a clear line, not silence.
        return this.afterGates(m, text, reply, t);
    }
  }

  // A message no gate had an answer for: what the Understand model reads in
  // it, then the chat layer, then where things stand. Never silence.
  async afterGates(m, text, reply, t) {
    {
      const understood = await this.understood(m, text, reply, t);
      if (understood === true) return true;
      if (understood === 'unclear') return reply(this.whereWeAre(m, t, { unclear: true }));
    }
    if (await this.converse(m, text, reply)) return true;
    // "aur silent kbhi na ho bot" (founder, 13 Sep). "??" left unanswered
    // is a customer waiting; only a bare "ok" / "achha" needs nothing.
    if (JUST_ACK.test(text)) return false;
    // The helpers answer the bot's questions; a stray line from them is
    // not a customer waiting, and "send the part number" to them is noise.
    // Unless the helper is also an admin or on the sales team: then they are
    // asking, like anyone on the desk (13 Sep, live - the founder's number is a
    // helper too, and his bare "83401M82P11" got nothing).
    {
      const p = store.normPhone(m.from);
      if ((p === config.escalationNumber || p === config.voiceEscalationNumber) && !salesOrder.isSalesPerson(m.from)) return false;
    }
    store.log(this.key, `"${text.slice(0, 40)}" - nothing else to say, telling them where things stand`);
    return reply(this.whereWeAre(m, t));
  }

  // After the customer stops adding parts, ask once. Not after every line.
  // THE ask: the list, and then the question. On 12 Sep this asked
  // "11 items in the order. Confirm sir?" while four of those eleven were
  // left over from a list the customer had started 19 minutes earlier. They
  // said yes to a number and bought four parts they had forgotten about.
  // Whatever is about to be ordered is shown before it is ordered.
  async askToConfirmNow(m, t) {
    const chatId = m.chatId;
    const tt = t || lang.for(chatId);
    const open = orders.findDraft(chatId);
    if (!open || !open.lines.length) return false;
    const text =
      salesOrder.draftAsk(chatId, open, tt) ||
      tt(`${orders.summary(open)}\n\nConfirm sir?`, `${orders.summary(open)}\n\nConfirm karun sir?`);
    try {
      const askId = await this.transport.sendToChat(chatId, text);
      rememberMsg(chatId, askId, 'us', text);
      // Written down, and saved: a restart cannot lose the fact that the
      // customer was asked, and nothing is punched without it.
      open.confirmAskedAt = new Date().toISOString();
      store.save();
      return true;
    } catch (e) {
      store.log(this.key, 'confirm ask failed: ' + String((e && e.message) || e).slice(0, 90));
      return false;
    }
  }

  // Asked once, after the customer stops adding parts - not after each line.
  askToConfirmLater(m, t) {
    const chatId = m.chatId;
    if (this.inquiryOnly(m.from, m.chatId)) return;
    cancelConfirmNudge(chatId);
    const since = Date.now();
    const timer = setTimeout(() => {
      confirmNudges.delete(chatId);
      // Already asked in the meantime (a salesman's pre-check, "kya hua"):
      // the same question twice reads as nobody listening.
      const open = orders.findDraft(chatId);
      if (open && open.confirmAskedAt && Date.parse(open.confirmAskedAt) >= since) return;
      this.askToConfirmNow(m, t).catch(() => {});
    }, CONFIRM_NUDGE_MS);
    if (timer.unref) timer.unref();
    confirmNudges.set(chatId, timer);
  }

  // The staff agent undoing a cart change the desk made (agent/staff desk).
  dropConfirmNudge(chatId) {
    cancelConfirmNudge(chatId);
  }

  // A part number the bot HEARD. It is read back and waits for a yes before
  // it becomes an order — see core/voiceOrder.js for why.
  //
  // Returns true if the customer has been asked; false to let the voice note
  // go to a person as it always did.
  async heardOrder(m, transcript, reply, t) {
    const parsed = ai.parseLinesBlock(transcript) || [];
    if (!parsed.length) return false;

    // Every part must be IN THE CATALOGUE. A mis-heard digit almost always
    // produces a number that is in no catalogue, so the common failure lands
    // on a person by itself rather than being read back as though it were
    // real. `partNo` alone is not the test — the resolver echoes back whatever
    // it was given for a part it does not recognise, with source
    // 'unidentified'. A catalogued part that is merely out of stock is fine:
    // that is an order with an ETA, not a wrong number.
    const KNOWN = new Set(['portal', 'unavailable', 'partial']);
    const confirmed = [];
    for (const line of parsed) {
      const hit = await availability.resolveOne(line.item, line.qty || 1);
      if (!hit || !hit.partNo || !KNOWN.has(hit.source)) {
        store.log(
          this.key,
          `heard "${line.item}" but the catalogue does not know it (${(hit && hit.source) || 'no hit'}) — to a person`,
        );
        return false;
      }
      confirmed.push({ item: hit.partNo, qty: line.qty || 1, qtyMissing: !!line.qtyMissing });
    }

    voiceOrder.remember(m.chatId, confirmed, transcript);
    const listed = confirmed
      .map((l) => `${l.item}${l.qtyMissing ? '' : ` x${l.qty}`}`)
      .join('\n');
    store.log(this.key, `heard an order in a voice note: ${listed.replace(/\n/g, ', ')}`);
    // Just the lines and one word. "From your voice note I understood" is the
    // bot explaining its own machinery; the customer only needs to check the
    // number against what they said.
    return reply(t(`${listed}\nright?`, `${listed}\nsahi hai?`));
  }

  // Apply "Leave 9no. Item" / "4th. No. Item 3pc" against the numbered list
  // the customer is replying to. WhatsApp tells us WHICH message they
  // quoted, so there is no guessing about which list "item 9" means; with no
  // quote we use the last list sent in that chat, within the hour.
  async editListByNumber(m, text, reply, t) {
    const edit = lists.parseEdit(text);
    if (!edit) return false;
    const remembered = lists.forReply(m.chatId, m.contextId);
    const order = orders.findDraft(m.chatId);

    // No list to count against. Say so rather than guess a line number —
    // silently removing the wrong part is the one unrecoverable mistake here.
    if (!remembered || !order || !order.lines.length) {
      store.log(this.key, `list edit "${text.slice(0, 40)}" but no list to apply it to`);
      return reply(
        t(
          'Which item? Tell me the part number or name.',
          'Kaunsa item sir? Part ka number ya naam bata dijiye.',
        ),
      );
    }

    const numbered = remembered.lines;
    const outOfRange = [...edit.drop, ...Object.keys(edit.setQty).map(Number)].filter(
      (n) => n < 1 || n > numbered.length,
    );
    const removed = [];
    const changed = [];

    // Highest line first, so removing line 4 does not renumber line 9 before
    // we get to it.
    for (const n of [...edit.drop].sort((a, b) => b - a)) {
      const line = numbered[n - 1];
      if (!line) continue;
      if (orders.removeItem(order, line.partNo || line.item)) {
        removed.push(`${n}. ${line.item}`);
        require('../core/enquirySession').remove(m.chatId, (order.portalCustomer && order.portalCustomer.buyerId) || null, [line.partNo || line.item]);
      }
    }
    for (const [nStr, qty] of Object.entries(edit.setQty)) {
      const line = numbered[Number(nStr) - 1];
      if (!line) continue;
      if (await orders.setQty(order, line.partNo || line.item, qty)) changed.push(`${nStr}. ${line.item} x${qty}`);
    }

    // A line that is on the list but no longer in the order — they took it
    // out a message ago. Saying nothing about it looks like it worked.
    const gone = [
      ...edit.drop.filter((n) => numbered[n - 1] && !removed.some((r) => r.startsWith(`${n}. `))),
      ...Object.keys(edit.setQty)
        .map(Number)
        .filter((n) => numbered[n - 1] && !changed.some((c) => c.startsWith(`${n}. `))),
    ].filter((n) => !outOfRange.includes(n));

    if (!removed.length && !changed.length) {
      if (gone.length) {
        return reply(
          t(
            `Item ${gone.join(', ')} is not in the order any more.`,
            `Item ${gone.join(', ')} to pehle hi hat chuka hai.`,
          ),
        );
      }
      if (outOfRange.length) {
        return reply(
          t(
            `That list had ${numbered.length} items - there's no item ${outOfRange.join(', ')}.`,
            `Us list mein ${numbered.length} hi item the, item ${outOfRange.join(', ')} tha hi nahi.`,
          ),
        );
      }
      return reply(
        t(
          "Couldn't find those in the order - which ones did you mean?",
          'Wo item order mein nahi mile - kaunse wale the?',
        ),
      );
    }

    store.log(
      this.key,
      `list edit: removed ${removed.length}, changed ${changed.length}, from "${text.slice(0, 50)}"`,
    );
    const parts = [];
    if (removed.length) parts.push(t(`Removed:\n${removed.join("\n")}`, `Hata diya:\n${removed.join("\n")}`));
    if (changed.length) parts.push(t(`Changed:\n${changed.join("\n")}`, `Badal diya:\n${changed.join("\n")}`));
    if (gone.length) {
      parts.push(
        t(
          `Item ${gone.join(', ')} is not in the order any more.`,
          `Item ${gone.join(', ')} ab order mein hai hi nahi.`,
        ),
      );
    }
    if (outOfRange.length) {
      parts.push(
        t(
          `No item ${outOfRange.join(", ")} on that list (it had ${numbered.length}).`,
          `Us list mein item ${outOfRange.join(", ")} tha hi nahi (${numbered.length} the).`,
        ),
      );
    }
    // Only when the order is now empty. A running count after every edit is
    // the same mid-conversation noise the ack used to print.
    if (!order.lines.length) parts.push(t('The order is now empty.', 'Order ab khaali hai.'));
    this.askToConfirmLater(m, t);
    return reply(parts.join('\n\n'));
  }

  // The Understand model (pipeline/understand) for a message the gates could
  // not place, like "same wala 3 aur bhej do". It sees the chat, the cart and
  // what was just discussed. What it understood is READ BACK and waits for a
  // yes - the safety a heard voice note gets - so a wrong reading costs the
  // customer one "nahi", never a wrong order. A part number that did not come
  // from the chat is dropped inside understand before it reaches here.
  //
  // true = read back; 'unclear' = it is an order we cannot pin down; false =
  // not an order, let the chat layer answer.
  async understood(m, text, reply, t, given = null) {
    // Everyone, the sales team included: for a number that only asks, the
    // yes after the read-back goes through processOrderLines, which answers
    // availability and builds no cart.
    let d = given;
    if (!d) {
      // With no number in the message and nothing discussed or in the cart,
      // there is nothing for it to resolve - that is plain conversation.
      if (!/\d/.test(text) && !focus.get(m.chatId) && !orders.findDraft(m.chatId)) return false;
      d = await this.modelReading(m);
      if (!d) return false;
    }
    if (d.intent !== 'order') return false;
    const lines = d.lines.map((l) => ({ item: partish.partNumber(String(l.item || '')), qty: parseInt(l.qty, 10) }));
    // A part it placed but no quantity: that is a question, answered the way a
    // typed part number with no quantity is - what we have, then "how many?".
    // Nothing goes in the cart until they say.
    if (lines.length && lines.every((l) => l.item && !(l.qty > 0))) {
      store.log(this.key, `understood "${text.slice(0, 50)}" as ${lines.map((l) => l.item).join(', ')} with no quantity - asking how many`);
      await this.processOrderLines(m, lines.map((l) => ({ item: l.item, qty: 1, qtyMissing: true })), reply);
      return true;
    }
    if (!lines.length || lines.some((l) => !l.item || !(l.qty > 0 && l.qty <= 999))) {
      store.log(this.key, `understood "${text.slice(0, 50)}" as an order but not which part or how many (${String(d.why || 'no part number').slice(0, 80)})`);
      return 'unclear';
    }
    voiceOrder.remember(m.chatId, lines, text, 'text');
    const listed = lines.map((l) => `${l.item} x${l.qty}`).join('\n');
    store.log(this.key, `understood "${text.slice(0, 50)}" as ${listed.replace(/\n/g, ', ')} - reading it back`);
    return reply(t(`${listed}\nadd this to the order?`, `${listed}\norder mein daal doon?`));
  }

  // What the Understand model makes of this message - asked once, shared with
  // the shadow log. null when it is off or failed: the gates then do exactly
  // what they did before.
  async modelReading(m) {
    const understandMod = require('../pipeline/understand');
    if (!require('../core/ai').modelAvailable() && !understandMod._stubbed()) return null;
    try {
      const r = await require('../pipeline/shadow').decide(m);
      return r.decision;
    } catch (e) {
      store.log(this.key, 'understand failed: ' + String((e && e.message) || e).slice(0, 100));
      return null;
    }
  }

  // Phase 4, founder 13 Sep, from the replay verdicts. Where the gates were
  // about to hand a message to a person, or to drop an order, the model's
  // reading wins: conversation is answered in words (31 right, 2 wrong), an
  // order is read back and waits for a yes (10 right, 0 wrong). Anything else
  // - or no model - and the gates carry on as before.
  async followModel(m, text, reply, t) {
    const d = await this.modelReading(m);
    if (!d) return false;
    if (d.intent === 'chat' || d.intent === 'greet') {
      store.log(this.key, `model: "${text.slice(0, 50)}" is conversation (${String(d.why || '').slice(0, 60)}) - answering, nobody asked`);
      return this.chatAnswer(m, text, reply, t);
    }
    if (d.intent === 'order') return (await this.understood(m, text, reply, t, d)) === true;
    // "Is it done?" / "So bn gya?" - the real status, never a chat line or a person.
    if (d.intent === 'orderStatus') {
      store.log(this.key, `model: "${text.slice(0, 50)}" asks where an order stands`);
      return reply(await this.orderStatus(m));
    }
    return false;
  }

  // The one catalogue part each written number most likely means: the same
  // number with a pack suffix ("71761M67LA0" -> "71761M67LA05PK"), or the
  // number with its last character dropped. Only a part that BEGINS with what
  // was written counts - never a guess from a similar-looking one.
  async closestMatches(asked) {
    const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const out = new Map();
    for (const a of asked.slice(0, 30)) {
      const want = norm(a);
      if (want.length < 6) continue;
      try {
        const rows = ((await portal.searchByName(want)) || {}).top || [];
        const hits = rows.filter((r) => r.partNo && (norm(r.partNo).startsWith(want) || want.startsWith(norm(r.partNo))));
        // In stock first: searchByName already sorts that way.
        if (hits.length) out.set(a, { partNo: hits[0].partNo, name: hits[0].name, available: hits[0].available });
      } catch (e) {
        store.log(this.key, 'closest match search failed for ' + a + ': ' + String((e && e.message) || e).slice(0, 80));
      }
    }
    return out;
  }

  // Offer the next closest match, with Haan / Nahi buttons where the line
  // has them. `lead` goes above it: what was found, or the answer to the last.
  async askNear(m, lead, reply, t) {
    const st = nearAsk.get(m.chatId);
    if (!st || !st.queue.length) return false;
    const q = st.queue[0];
    let price = '';
    try {
      const got = await rates.prices([q.partNo], { ctx: st.ctx });
      const p = got.get(rates.norm(q.partNo));
      if (p) price = rates.priceText(p, t);
    } catch (e) {
      /* the question still stands without a price */
    }
    const stock = Number(q.available) > 0 ? t('in stock', 'stock hai') : t('on order', 'order pe');
    const n = st.done + 1;
    const pack = packOf(q.partNo);
    const packNote = pack ? t(` (pack of ${pack})`, ` (${pack} ka pack)`) : '';
    const unit = q.unit === 'box' ? 'box' : 'pcs';
    const body =
      `(${n}/${st.total}) ${t(`${q.asked} did not match exactly. Closest part:`, `${q.asked} exact nahi mila. Milta-julta part:`)}\n` +
      `*${q.partNo}*${packNote}${q.name ? ' — ' + q.name : ''}\n` +
      `${price ? price + ' · ' : ''}${stock}\n\n` +
      t(`${q.qty} ${unit} of this one?`, `Yahi chahiye, ${q.qty} ${unit}?`);
    // It already ends in the question ("Yahi chahiye, 5 pcs?"), and a person
    // answers a question: no "Reply Yes or No" under it, and no buttons.
    return reply(lead ? lead + '\n\n' + body : body);
  }

  async answerNear(m, yes, reply, t) {
    const st = nearAsk.get(m.chatId);
    const q = st.queue.shift();
    st.done += 1;
    st.at = Date.now();
    let lead;
    if (yes) {
      const [line] = await availability.resolve([{ item: q.partNo, qty: q.qty, ref: q.ref, key: q.key }], st.ctx).catch(() => []);
      if (line && line.source !== 'unidentified' && line.source !== 'unknown') {
        const order = orders.getOrCreateDraft(m.chatId, m.from);
        if (st.ctx) order.portalCustomer = st.ctx;
        const unit = q.unit === 'box' ? 'box' : 'pcs';
        orders.addLines(order, [{ ...line, requested: q.asked, unit }]);
        inquiries.recordAsked([line], { customer: m.from, chatId: m.chatId });
        lead = t(`Added ${q.partNo} x${q.qty} ${unit}.`, `${q.partNo} x${q.qty} ${unit} order mein daal diya.`);
      } else {
        lead = t(`Sorry, ${q.partNo} could not be added right now.`, `Sorry, ${q.partNo} abhi add nahi ho paya.`);
      }
    } else {
      lead = t(`Sorry, ${q.asked} is not available.`, `Sorry, ${q.asked} available nahi hai.`);
    }
    store.log(this.key, `closest match ${q.asked} -> ${q.partNo}: ${yes ? 'yes' : 'no'}`);
    cancelConfirmNudge(m.chatId);
    if (st.queue.length) {
      nearAsk.set(m.chatId, st);
      return this.askNear(m, lead, reply, t);
    }
    nearAsk.delete(m.chatId);
    return this.finishNear(m, st, lead, reply, t);
  }

  // Every question answered: the whole order, priced, with pieces, and the
  // one question that is left.
  async finishNear(m, st, lead, reply, t) {
    const order = orders.findDraft(m.chatId);
    if (!order || !order.lines.length) {
      return reply((lead ? lead + '\n\n' : '') + t('Nothing is in the order yet.', 'Order mein abhi koi part nahi hai.'));
    }
    const lines = order.lines.map((l) => ({ partNo: l.partNo || l.item, qty: l.qty, unit: l.unit, available: l.available, source: l.source }));
    const list = await rates.priceList(lines, { ctx: st.ctx }, t).catch(() => '');
    const text =
      (lead ? lead + '\n\n' : '') +
      t(`Your order (${order.lines.length} items):`, `Aapka order (${order.lines.length} item):`) +
      '\n' +
      (list || orders.summary(order)) +
      '\n\n' +
      t('Shall I place this order?', 'Ye order confirm karun sir?');
    order.confirmAskedAt = new Date().toISOString();
    store.save();
    return reply(text);
  }

  // The portal part numbers that begin with what was written: a handwritten
  // "71751M69R00" is the catalogue's 71751M69R005PK (13 Sep, live). Offered,
  // never ordered - a 5PK is a pack of five, not the same line.
  // With the stock of each, for the quantity asked (founder, 14 Sep: "closest
  // mai bhi avl de do"): "71751M69R005PK (only 4 available)". Priced for the
  // customer in `ctx` when there is one.
  async nearParts(asked, { ctx = null, t = (en) => en, qtys = new Map() } = {}) {
    const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const found = new Map();
    for (const a of asked.slice(0, 15)) {
      const want = norm(a);
      if (want.length < 6) continue;
      try {
        const rows = ((await portal.searchByName(want)) || {}).top || [];
        const hits = [...new Set(rows.map((r) => r.partNo).filter((p) => p && (norm(p).startsWith(want) || want.startsWith(norm(p)))))];
        if (hits.length) found.set(a, hits.slice(0, 3));
      } catch (e) {
        store.log(this.key, 'closest part search failed for ' + a + ': ' + String((e && e.message) || e).slice(0, 80));
      }
    }
    // One stock call for all of them, each at the quantity that was asked for.
    const wanted = [];
    for (const [a, hits] of found) for (const p of hits) wanted.push({ asked: a, partNo: p, qty: parseInt(qtys.get(a), 10) > 0 ? parseInt(qtys.get(a), 10) : 1 });
    const stock = new Map();
    if (wanted.length) {
      try {
        const rows = await availability.resolve(wanted.map((w) => ({ item: w.partNo, qty: w.qty })), ctx);
        rows.forEach((r, i) => stock.set(wanted[i].asked + '|' + wanted[i].partNo, { r, need: wanted[i].qty }));
      } catch (e) {
        store.log(this.key, 'closest part stock check failed: ' + String((e && e.message) || e).slice(0, 80));
      }
    }
    const out = new Map();
    for (const [a, hits] of found) {
      out.set(
        a,
        hits.map((p) => {
          const s = stock.get(a + '|' + p);
          if (!s || !s.r || s.r.source === 'unidentified' || s.r.source === 'unknown') return p;
          const have = Number(s.r.available) || 0;
          if (s.r.source === 'unavailable' || have <= 0) return p + t(' (on order)', ' (on order)');
          return p + (have >= s.need ? t(' (available)', ' (available)') : t(` (only ${have} available)`, ` (sirf ${have} available)`));
        }),
      );
    }
    return out;
  }

  // Keep only the lines named - by list number or part number - show the list,
  // and ask again. Never punches on the message that changed the list.
  async keepOnly(m, text, reply, t, order) {
    const n = order.lines.length;
    if (ONLY_AVAILABLE.test(text)) return this.keepAvailable(m, text, reply, t, order);
    const nums = [...new Set((text.match(/\b\d{1,2}\b/g) || []).map(Number).filter((x) => x >= 1 && x <= n))];
    const pn = ai.partNumberIn(text);
    const named = pn ? order.lines.filter((l) => String(l.partNo || l.item).toUpperCase() === String(pn).toUpperCase()) : [];
    const keep = named.length ? named : nums.map((x) => order.lines[x - 1]);
    if (!keep.length) {
      return reply(
        t(
          `Which ones? The list has ${n} items - send their numbers, like "only 2 and 5".`,
          `Kaunse wale? List mein ${n} item hain - number bhej dijiye, jaise "sirf 2 aur 5".`,
        ),
      );
    }
    for (const l of order.lines.filter((x) => !keep.includes(x))) orders.removeItem(order, l.partNo || l.item);
    cancelConfirmNudge(m.chatId);
    order.confirmAskedAt = new Date().toISOString();
    store.save();
    store.log(this.key, `"${text}" - kept ${keep.length} of ${n} line(s) on ${order.id}, asking again`);
    return reply(
      t(`Only these, then:\n${orders.summary(order)}\n\nShall I place this order?`, `Sirf ye rakhe:\n${orders.summary(order)}\n\nYe order punch kar dun?`),
    );
  }

  // "Only available items": drop every line with nothing in stock and cut the
  // rest down to what is there, so the list - and the approval Prateek sir
  // gets - is exactly what will be punched.
  async keepAvailable(m, text, reply, t, order) {
    const n = order.lines.length;
    const have = (l) => l.source !== 'unidentified' && l.source !== 'unknown' && l.source !== 'unavailable' && (Number(l.available) || 0) > 0;
    if (!order.lines.some(have)) {
      store.log(this.key, `"${text}" - nothing in stock on ${order.id}`);
      return reply(t(`None of the ${n} items is in stock right now, so there is nothing to place.`, `Sir, ${n} mein se abhi koi bhi item stock mein nahi hai - punch karne ko kuch nahi hai.`));
    }
    const dropped = order.lines.filter((l) => !have(l));
    // Kept for the customer's "placed" message: what could not be punched.
    order.leftOut = order.leftOut || [];
    // ...and as lines, so they can be offered to the customer with an ETA.
    order.leftOutLines = order.leftOutLines || [];
    for (const l of dropped) order.leftOut.push(`${l.partNo || l.item} × ${l.qty}`);
    for (const l of dropped) if (l.source === 'unavailable') order.leftOutLines.push({ partNo: l.partNo || l.item, item: l.item, qty: Number(l.qty) || 1, price: l.rate != null ? l.rate : l.price, mrp: l.mrp });
    for (const l of dropped) orders.removeItem(order, l.partNo || l.item);
    let cut = 0;
    for (const l of order.lines) {
      const a = Number(l.available) || 0;
      if (a > 0 && Number(l.qty) > a) {
        order.leftOut.push(`${l.partNo || l.item} × ${Number(l.qty) - a} (only ${a} in stock)`);
        order.leftOutLines.push({ partNo: l.partNo || l.item, item: l.item, qty: Number(l.qty) - a, price: l.rate != null ? l.rate : l.price, mrp: l.mrp });
        l.qty = a;
        cut++;
      }
    }
    cancelConfirmNudge(m.chatId);
    order.confirmAskedAt = new Date().toISOString();
    store.save();
    store.log(this.key, `"${text}" - kept ${order.lines.length} available line(s) of ${n} on ${order.id} (${dropped.length} dropped, ${cut} cut to stock)`);
    const note = t(
      `Removed ${dropped.length} item(s) not in stock${cut ? `; ${cut} cut to the quantity in stock` : ''}.`,
      `${dropped.length} item jo stock mein nahi hain hata diye${cut ? `; ${cut} ki quantity stock jitni kar di` : ''}.`,
    );
    // A cart from a sheet comes back as a sheet: the available lines only, as an Excel file (17 Dec).
    const sj = require('../core/sheetJobs');
    const fromSheet = sj.last(m.chatId);
    if (fromSheet && this.transport.sendDocument) {
      try {
        const name = String(fromSheet.file || 'order').replace(/ - availability\.xlsx$/i, '').replace(/\.[^.]+$/, '') + ' - available only.xlsx';
        await this.transport.sendDocument(
          m.chatId,
          sheet.buildReplySheet(order),
          name,
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          t(`Only the available items: ${order.lines.length} of ${n}.\n${note}\nShall I send this for approval?`, `Sirf available items: ${n} mein se ${order.lines.length}.\n${note}\nYe approval ke liye bhej dun?`),
        );
        const c = sj.done(m.chatId, { file: name, lines: order.lines });
        conversation.record(m.chatId, 'us', `📄 [Excel file sent: ${name} — only the ${c.items} available items]`);
        return true;
      } catch (e) {
        store.log(this.key, 'available-only sheet failed, sending text: ' + String((e && e.message) || e).slice(0, 120));
      }
    }
    return reply(
      t(
        `Only the available items, then:\n${orders.summary(order)}\n\n${note}\nShall I send this for approval?`,
        `Sirf available items:\n${orders.summary(order)}\n\n${note}\nYe approval ke liye bhej dun?`,
      ),
    );
  }

  // Cartrends' own people: admins and the sales team.
  isOwnTeam(m) {
    return config.adminNumbers.includes(store.normPhone(m.from)) || salesOrder.isSalesPerson(m.from);
  }

  // Conversation the model said nobody needs to be asked about. Answered in
  // words when the chat layer has something safe to say; otherwise with where
  // things stand. Never silence, and never "team ko bata diya" - nobody was.
  async chatAnswer(m, text, reply, t) {
    const tt = t || lang.for(m.chatId);
    let out = null;
    try {
      out = await smallTalk.respond(m.chatId, text, m.from, { noHuman: true });
    } catch (e) {
      store.log(this.key, 'chat answer failed: ' + String((e && e.message) || e).slice(0, 100));
    }
    if (out && out.action === 'reply') {
      store.log(this.key, `chat reply: "${out.text.slice(0, 60)}"`);
      return reply(out.text);
    }
    if (JUST_ACK.test(text)) return true;
    // It wanted to promise something nobody was asked to do. In a group the
    // Cartrends people read the message themselves, so a plain acknowledgement
    // is the honest answer.
    if ((m.isGroup || this.isOwnTeam(m)) && out && (out.refused === 'promises something' || out.refused === 'wanted a person')) {
      return reply(tt('Okay sir.', 'Theek hai sir.'));
    }
    return reply(this.whereWeAre(m, tt, { unclear: Boolean(out && out.refused && out.refused !== 'wanted a person' && out.refused !== 'promises something') }));
  }

  // Where this chat stands, in one line: for "kya hua", and in place of a
  // silence. Never claims more than is true - no order is mentioned unless
  // there is one. With one part number just discussed it asks how many, and
  // that becomes the open question, so "4" next is the quantity.
  // The form is full. It goes to the Sales Head — with the shop photo,
  // because that is the half of it a person actually checks — and nothing
  // is created until they answer.
  async finishNewCustomer(m, form, reply, t) {
    // Opened by an agent -> Arun Sir; by the customer themselves -> Prateek
    // Sir (founder, 5 Oct).
    const approvers = customerCreate.accountApprovers(form);
    if (!approvers.length) {
      // Deliberate: without someone to say yes, the credit terms on this
      // account would be nobody's decision.
      store.log(this.key, `form ${form.answers.requestId} complete but NO approver is configured`);
      customerCreate.cancel(m.chatId);
      return reply(
        t(
          'Thank you — I have everything. Our team will set the account up.',
          'Shukriya — sab mil gaya. Hamari team account bana degi.',
        ),
      );
    }

    customerCreate.park(form);
    const text = customerCreate.summary(form, t);
    const id = form.answers.requestId;
    let reached = 0;
    for (const phone of approvers) {
      try {
        // Outside the 24h window a plain text is silently dropped (escalation.ensureWindow).
        await escalation.ensureWindow(this.transport, phone, 'Account approval coming — details follow');
        const sentId =
          form._photo && this.transport.sendImage
            ? await this.transport.sendImage(phone, Buffer.from(form._photo, 'base64'), form.answers.shopPhoto.mime, text)
            : await this.sendForApproval(phone, text, id);
        if (form._photo) await this.sendFormExtras(phone, form, `${id} — extra photo`);
        customerCreate.noteSummary(sentId, id);
        if (form._photo) customerCreate.noteSummary(await this.sendApprovalButtons(phone, id, form.answers.name), id);
        deliveryWatch.track(sentId, { ref: id, to: phone, requesterChat: this.isOperator(m) ? m.chatId : null });
        reached++;
      } catch (e) {
        // KEPT, NOT LOST (1 Oct, live: GUPTA MOTOR PARTS). This used to be one
        // log line nobody reads, and the customer was told "sent for approval"
        // for a request no approver ever saw. Marking it undelivered is what
        // puts it in resendUndelivered's hands — it goes out by itself the
        // moment that approver next writes to the bot.
        const why = String((e && e.message) || e).slice(0, 90);
        store.log(this.key, `⚠️ ${id}: could not reach approver ${phone}: ${why}`);
        deliveryWatch.markUndelivered(id, store.normPhone(phone), 'the send failed when the form was finished: ' + why);
      }
    }
    store.log(this.key, `${id} sent to ${reached}/${approvers.length} approver(s)`);
    approvalLog.record({ kind: 'account', id, event: 'requested', by: form.byName || form.answers.createdByName || 'customer (' + m.from + ')', ...approvalLog.accountFacts(form.answers) });
    // NOBODY GOT IT. Saying "sent for approval" here is the lie that cost us
    // GUPTA MOTOR PARTS: the request sat unseen, and everyone who could have
    // chased it believed a Sales Head had it. The admins are told now, and the
    // person who filled the form is told what is actually true.
    if (!reached) {
      await this.alertAccountNotSent(form, approvers);
      await reply(
        t(
          `Thank you — everything is saved (${id}), but I could not reach our Sales Head just now, so it is NOT approved or created yet. It goes to them the moment they are reachable, and our team has been told. You will hear as soon as the account is open.`,
          `Shukriya — sab save ho gaya (${id}), par Sales Head tak abhi pahuncha nahi paya, isliye account abhi approve ya bana NAHI hai. Jaise hi sampark hoga, unke paas chala jayega — hamari team ko bata diya hai. Account khulte hi aapko bata dunga.`,
        ),
      );
      if (form.byName) return this.startDiscountSetup(m, form, reply, t);
      return true;
    }
    await reply(
      t(
        `Thank you — sent for approval (${id}). You will hear as soon as it is open.`,
        `Shukriya — approval ke liye bhej diya (${id}). Account khulte hi bata dunga.`,
      ),
    );
    // A SALES-TEAM AGENT who opened it sets its discount now, while the
    // approval runs (founder, 25 Sep: only the sales team sets discounts). A
    // customer registering themselves is not asked. Every rule still goes to
    // the Sales Head before the portal is touched.
    if (form.byName) return this.startDiscountSetup(m, form, reply, t);
    return true;
  }


  // ---------------------------------------------------------- credit notes
  //
  // core/creditNotes holds the record, the form's questions and the wording;
  // this is the WhatsApp side. -> true when the message was one of these.
  async handleCreditNote(m, reply, t) {
    let text = String(m.body || '').trim();
    const p = store.normPhone(m.from);

    // ---- an answer from Prateek Sir, Arun Sir or the accounts team ----
    if (!m._desk && (creditNotes.isApprover(p) || creditNotes.isAccounts(p))) {
      const id = creditNotes.idIn(text) || creditNotes.forMessage(m.contextId);
      if (id) {
        const req = creditNotes.get(id);
        if (!req) return reply(t(`${id} not found.`, `${id} nahi mila.`));
        const d = creditNotes.readDecision(text);
        if (!d) {
          return reply(
            creditNotes.isApprover(p)
              ? t(`${id}: reply "OK ${id}" to approve, or "NO ${id} <reason>".`, `${id}: approve ke liye "OK ${id}", mana karne ke liye "NO ${id} <wajah>" likhiye.`)
              : t(`${id}: once it is made in Odoo, reply "done ${id} <CN number>".`, `${id}: Odoo mein ban jaye to "done ${id} <CN number>" likhiye.`),
          );
        }
        return this.decideCreditNote(req, d, p, reply, t);
      }
    }

    // Everything below is an AGENT's: customers do not raise credit notes here.
    if (!this.isOperator(m)) return false;

    // A VOICE NOTE (founder, 5 Oct: "agent credit note request can be send by
    // in any form voice note, text"): read once here — the transcript is kept
    // on the message, so the media path never pays to read it twice — and
    // taken only when it is about a credit note, or answers the form open.
    const isVoice = Boolean(m.hasMedia && ['ptt', 'audio'].includes(m.mediaType) && m.mediaBase64);
    if (m.hasMedia && !isVoice) return false;
    let voice = null;
    const f = creditNotes.formFor(m.chatId);
    if (isVoice) {
      if (m._transcript === undefined) m._transcript = (await require('../integrations/speech').transcribe(m.mediaBase64, m.mediaMime).catch(() => null)) || null;
      const heard = m._transcript;
      if (!f && !(heard && creditNotes.mentionsCreditNote(heard))) return false;
      if (f && f.step !== 'customer' && !(f.mode === 'free' && f.step === 'confirm')) {
        if (!heard) return reply(t("I couldn't make out that voice note — please type it.", 'Voice note samajh nahi aaya — likh kar bhejiye.'));
      }
      voice = { base64: m.mediaBase64, mime: m.mediaMime || 'audio/ogg' };
      text = heard || '';
      require('../core/chatLog').keepMedia(m, 'credit note voice note'); // one of the kinds kept (6 Oct)
    }

    // ---- the form in progress ----
    // A "hi" is a fresh start (freshStaffStart closes the form), never an answer.
    if (f && !voice && agent.isGreetingOnly(text)) return false;
    if (f) {
      // A new request in a voice note while a form waits: the voice note is the request.
      if (voice && creditNotes.mentionsCreditNote(text) && !(f.mode === 'free' && f.step === 'customer')) {
        creditNotes.dropForm(m.chatId);
        return this.startFreeCreditNote(m, { request: null, transcript: text || null, voice }, reply, t);
      }
      if (/^(cancel|chhodo|chodo|rehne\s*do|stop|band\s*karo)\b/i.test(text)) {
        creditNotes.dropForm(m.chatId);
        return reply(t('Okay — credit note request dropped.', 'Theek hai — credit note request band kar di.'));
      }
      return this.answerCreditNoteForm(m, f, text, reply, t);
    }

    // ---- a new request ----
    if (voice) return this.startFreeCreditNote(m, { request: null, transcript: text || null, voice }, reply, t);
    if (!creditNotes.looksLikeAsk(text)) return false;
    // The whole request in one message — customer, what happened, how much —
    // is filed as the agent wrote it, not asked again step by step.
    if (creditNotes.hasDetail(text)) return this.startFreeCreditNote(m, { request: text, transcript: null, voice: null }, reply, t);
    const named = text
      .replace(/\b(credit\s*note|cn|c\.n\.|request|req|chahiye|chaiye|chahie|banana|banani|bana\s*do|banao|bnao|dena|de\s*do|dedo|issue|raise|create|lagana|ka|ki|ke|for|of|a|the|please|pls|sir|ji|customer|party|hai|h)\b/gi, ' ')
      .replace(/[^A-Za-z0-9&.\s+-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const form = { step: 'customer', customer: null, bill: null, reason: null, amount: null, options: null };
    const inHand = salesOrder.activeCustomer(m.chatId);
    if (named.length >= 3) {
      const r = await this.resolveCreditNoteCustomer(named);
      if (r.options) {
        creditNotes.saveForm(m.chatId, { ...form, options: r.options });
        return reply(t('Which one?\n', 'Kaunsa?\n') + r.options.map((o, i) => `${i + 1}. ${o.name}${o.phone ? ' (+' + o.phone + ')' : ''}`).join('\n'));
      }
      form.customer = r.customer;
    } else if (inHand && inHand.name) {
      form.customer = { name: inHand.name, accountId: inHand.buyerId || null, phone: inHand.phone || null, found: true };
    }
    if (form.customer) form.step = 'bill';
    creditNotes.saveForm(m.chatId, form);
    store.log(this.key, `${m.from}: credit note request started${form.customer ? ' for ' + form.customer.name : ''}`);
    return reply((form.customer ? t(`Credit note for ${form.customer.name}.\n`, `${form.customer.name} ka credit note.\n`) : '') + creditNotes.question(form.step, t));
  }

  // A REQUEST MADE IN ONE GO — a message with its details, or a voice note.
  // The customer is found from it (a mobile number in it, else the customer
  // in hand, else a name the portal knows only one account for), or asked;
  // then the agent confirms once and it is sent as it was made.
  async startFreeCreditNote(m, { request, transcript, voice }, reply, t) {
    const said = request || transcript || '';
    const form = { mode: 'free', step: 'customer', customer: null, options: null, request: request || null, transcript: transcript || null, voice: voice || null };
    const ph = (String(said).match(/(?:\+?91[\s-]?)?([6-9]\d{4}[\s-]?\d{5})\b/) || [])[1];
    const inHand = salesOrder.activeCustomer(m.chatId) || salesOrder.lastLookedUp(m.chatId);
    if (ph) {
      const r = await this.resolveCreditNoteCustomer(ph.replace(/\D/g, ''));
      form.customer = r.customer || null;
    } else if (inHand && inHand.name) {
      form.customer = { name: inHand.name, accountId: inHand.buyerId || inHand.id || null, phone: inHand.phone ? store.normPhone(inHand.phone) : null, found: true };
    } else {
      // The first words after "credit note request" are most often the name:
      // tried two words, then one, and taken only when exactly one account answers.
      const words = creditNotes.detailOf(said).split(/\s+/).filter((w) => /^[\p{L}&.]{3,}$/u.test(w));
      for (const n of [2, 1]) {
        if (words.length < n) continue;
        const r = await this.resolveCreditNoteCustomer(words.slice(0, n).join(' ')).catch(() => ({}));
        if (r.customer && r.customer.found) {
          form.customer = r.customer;
          break;
        }
      }
    }
    store.log(this.key, `${m.from}: credit note request by ${voice ? 'voice note' : 'message'}${form.customer ? ' for ' + form.customer.name : ' — customer to be asked'}${transcript ? ': "' + transcript.slice(0, 80) + '"' : ''}`);
    if (!form.customer) {
      creditNotes.saveForm(m.chatId, form);
      return reply(
        (voice && !transcript ? t('Got your voice note — it goes as it is.\n', 'Voice note mil gaya — waise hi jayega.\n') : '') +
          t('Credit note for which customer? Send their name or mobile number.', 'Credit note kis customer ka? Naam ya mobile number bhejiye.'),
      );
    }
    form.step = 'confirm';
    creditNotes.saveForm(m.chatId, form);
    return reply(creditNotes.summary(form, t) + '\n\n' + (await this.creditNoteSendAsk(t, form)));
  }

  // The customer's home branch, read once from the portal: a Mansarovar
  // customer's request goes to the Mansarovar team too (creditNotes.recipients).
  async creditNoteBranch(f) {
    const c = f && f.customer;
    if (!c || !c.accountId || c.homeBranch !== undefined) return;
    const b = await portal.homeBranchOf(c.accountId, c.name).catch(() => null);
    c.homeBranch = b ? b.id : null;
  }

  async creditNoteSendAsk(t, f = null) {
    await this.creditNoteBranch(f);
    return t('Send it to the credit note group? (yes / no)', 'Credit note group mein bhej dun? (haan / nahi)');
  }

  // A customer by number or name -> { customer } or { options } (two or more
  // accounts answer the name: the agent picks, the bot never guesses).
  async resolveCreditNoteCustomer(s) {
    const ph = (String(s).match(/(?:\+?91)?([6-9]\d{9})\b/) || [])[1];
    if (ph) {
      const who = await customers.resolve('91' + ph).catch(() => null);
      if (who && who.found) return { customer: { name: who.name, accountId: who.buyerId || null, phone: '91' + ph, found: true } };
      return { customer: { name: '+91' + ph, accountId: null, phone: '91' + ph, found: false } };
    }
    let rows = [];
    try {
      rows = (await portal.searchAccounts(s)) || [];
    } catch (_) {
      rows = [];
    }
    const words = s.toLowerCase().split(/\s+/).filter((w) => w.length > 1);
    const hits = rows.filter((r) => words.every((w) => String(r.name || '').toLowerCase().includes(w)));
    const list = (hits.length ? hits : rows).slice(0, 5).map((r) => ({ name: r.name, accountId: r.id, phone: String(r.mobile || r.phone || '').replace(/\D/g, '').slice(-10) || null, found: true }));
    if (list.length === 1) return { customer: list[0] };
    if (list.length > 1) {
      const exact = list.filter((r) => String(r.name).toLowerCase() === s.toLowerCase());
      if (exact.length === 1) return { customer: exact[0] };
      return { options: list };
    }
    return { customer: { name: s, accountId: null, phone: null, found: false } };
  }

  async answerCreditNoteForm(m, f, text, reply, t) {
    if (f.mode === 'free') {
      if (f.step === 'customer') {
        if (f.options && /^\d{1,2}$/.test(text) && f.options[Number(text) - 1]) f.customer = f.options[Number(text) - 1];
        else {
          if (!text) return reply(t('Credit note for which customer? Send their name or mobile number.', 'Credit note kis customer ka? Naam ya mobile number bhejiye.'));
          const r = await this.resolveCreditNoteCustomer(text);
          if (r.options) {
            creditNotes.saveForm(m.chatId, { ...f, options: r.options });
            return reply(t('Which one?\n', 'Kaunsa?\n') + r.options.map((o, i) => `${i + 1}. ${o.name}${o.phone ? ' (+' + o.phone + ')' : ''}`).join('\n'));
          }
          f.customer = r.customer;
        }
        f.options = null;
        f.step = 'confirm';
        creditNotes.saveForm(m.chatId, f);
        return reply(creditNotes.summary(f, t) + '\n\n' + (await this.creditNoteSendAsk(t, f)));
      }
      if (/^(haan|han|ha|haa|yes|y|ok|okay|ji|bhej\s*do|send)\b/i.test(text)) return this.submitCreditNote(m, f, reply, t);
      if (/^(nahi|nhi|no|n|cancel)\b/i.test(text)) {
        creditNotes.dropForm(m.chatId);
        return reply(t('Okay — not sent.', 'Theek hai — nahi bheja.'));
      }
      return reply(await this.creditNoteSendAsk(t, f));
    }
    if (f.step === 'customer') {
      if (f.options && /^\d{1,2}$/.test(text) && f.options[Number(text) - 1]) {
        f.customer = f.options[Number(text) - 1];
      } else {
        const r = await this.resolveCreditNoteCustomer(text);
        if (r.options) {
          creditNotes.saveForm(m.chatId, { ...f, options: r.options });
          return reply(t('Which one?\n', 'Kaunsa?\n') + r.options.map((o, i) => `${i + 1}. ${o.name}${o.phone ? ' (+' + o.phone + ')' : ''}`).join('\n'));
        }
        f.customer = r.customer;
      }
      f.options = null;
      f.step = 'bill';
    } else if (f.step === 'bill') {
      f.bill = /^(skip|nahi|nhi|no|pata\s*nahi|-)\b/i.test(text) ? null : text.slice(0, 80);
      f.step = 'reason';
    } else if (f.step === 'reason') {
      const r = creditNotes.readReason(text);
      if (!r) return reply(creditNotes.question('reason', t));
      f.reason = r;
      f.step = 'amount';
    } else if (f.step === 'amount') {
      if (!text) return reply(creditNotes.question('amount', t));
      f.amount = text.slice(0, 200);
      f.step = 'confirm';
      creditNotes.saveForm(m.chatId, f);
      return reply(creditNotes.summary(f, t) + '\n\n' + (await this.creditNoteSendAsk(t, f)));
    } else if (f.step === 'confirm') {
      if (/^(haan|han|ha|haa|yes|y|ok|okay|ji|bhej\s*do|send)\b/i.test(text)) return this.submitCreditNote(m, f, reply, t);
      if (/^(nahi|nhi|no|n|cancel)\b/i.test(text)) {
        creditNotes.dropForm(m.chatId);
        return reply(t('Okay — not sent.', 'Theek hai — nahi bheja.'));
      }
      return reply(t('Send it? (yes / no)', 'Bhej dun? (haan / nahi)'));
    }
    creditNotes.saveForm(m.chatId, f);
    return reply(creditNotes.question(f.step, t));
  }

  async submitCreditNote(m, f, reply, t) {
    creditNotes.dropForm(m.chatId);
    let agentName = null;
    try {
      agentName = require('../core/staffDirectory').whoIsSync(m.from).name || null;
    } catch (_) {
      agentName = null;
    }
    await this.creditNoteBranch(f);
    const req = creditNotes.file(f, { phone: store.normPhone(m.from), name: agentName, chatId: m.chatId });
    approvalLog.record({
      kind: 'creditNote',
      id: req.id,
      event: 'requested',
      by: agentName || m.from,
      customer: req.customer.name,
      detail: req.reason ? `${req.reason.label}; ${req.amount}${req.bill ? '; bill ' + req.bill : ''}` : null,
      request: req.request || req.transcript || null,
      voice: req.hasVoice || undefined,
    });
    // ONLY IN THE CREDIT NOTE GROUP, NOT TO ANYONE ONE BY ONE (core/cnGroup; founder, 11 Nov: "dont send credit note
    // msg to individual send only in group").
    const posted = await require('../core/cnGroup').post({ chatId: m.chatId, phone: store.normPhone(m.from), customer: req.customer, by: agentName || store.normPhone(m.from), words: creditNotes.requestText(req, 'accounts'), voice: req.hasVoice ? req.voice : null }).catch(() => false);
    req.voice = null;
    creditNotes.put(req);
    store.log(this.key, `${req.id} ${posted ? 'posted in' : 'NOT posted in'} the credit note group`);
    return reply(
      posted
        ? t(`${req.id} sent to the credit note group. The answer comes back here.`, `${req.id} credit note group mein bhej diya. Jawab yahin aayega.`)
        : t(`${req.id} is saved, but it could not go to the credit note group just now. Please try again in a little while.`, `${req.id} save hai, par credit note group mein abhi nahi ja paya. Thodi der baad dobara bhejiye.`),
    );
  }

  // One message about a credit note request. A recipient whose 24-hour
  // window is shut may not get it (WhatsApp drops it silently), so it is also
  // kept and sent again when they next write. -> true when surely delivered.
  async sendCreditNoteMsg(req, to, text, isRequest = false, withVoice = false) {
    const open = escalation.windowOpen(to);
    const ids = [];
    let failed = null;
    try {
      if (!open) await escalation.ensureWindow(this.transport, to, 'Credit note — details follow');
      const sentId = await this.transport.sendText(to, text);
      ids.push(sentId);
      if (isRequest) creditNotes.noteMessage(sentId, req.id);
      // The agent's own voice note, exactly as recorded, right under its report.
      if (withVoice && req.voice && this.transport.sendAudio) {
        const vid = await this.transport.sendAudio(to, Buffer.from(req.voice.base64, 'base64'), req.voice.mime || 'audio/ogg');
        ids.push(vid);
        if (isRequest) creditNotes.noteMessage(vid, req.id);
      }
    } catch (e) {
      failed = String((e && e.message) || e).slice(0, 120);
      store.log(this.key, `${req.id}: could not send to ${to}: ${failed.slice(0, 80)}`);
    }
    if (isRequest) this.trackCreditNoteCopy(req, to, open && !failed ? 'sent' : 'queued', ids, failed);
    if (!open) {
      req.pendingMsgs = [...(req.pendingMsgs || []), { to: store.normPhone(to), text, isRequest, withVoice: Boolean(withVoice && req.voice) }];
      creditNotes.put(req);
      return false;
    }
    return true;
  }

  // One recipient's copy of a request, for the dashboard's step list.
  trackCreditNoteCopy(req, to, event, ids = [], why = null) {
    const p = store.normPhone(to);
    const r = creditNotes.recipients(req).find((x) => x.phone === p);
    try {
      const dw = require('../core/deliveryWatch');
      for (const id of ids) if (id) dw.track(id, { ref: 'notice:cn:' + req.id, to: p });
    } catch (_) {
      /* tracking never stops a credit note */
    }
    approvalLog.record({ kind: 'creditNote', id: req.id, event, to: p, toName: (r && r.name) || null, role: (r && r.role) || null, customer: req.customer.name, detail: why || null });
  }

  async deliverQueuedCreditNotes(m) {
    const p = store.normPhone(m.from);
    if (!p) return 0;
    let n = 0;
    for (const req of creditNotes.all()) {
      const waiting = (req.pendingMsgs || []).filter((x) => x.to === p);
      if (!waiting.length) continue;
      req.pendingMsgs = (req.pendingMsgs || []).filter((x) => x.to !== p);
      creditNotes.put(req);
      // Only what answers the agent who asked: a request is no longer sent to anyone one by one (founder, 11 Nov).
      const mine = waiting.filter((x) => !x.isRequest && req.agent && store.normPhone(req.agent.phone) === p);
      for (const x of mine) {
        try {
          const id = await this.transport.sendText(p, '(Pehle pahunch nahi paya tha)\n\n' + x.text);
          if (x.isRequest) creditNotes.noteMessage(id, req.id);
          const ids = [id];
          if (x.withVoice && req.voice && this.transport.sendAudio) {
            const vid = await this.transport.sendAudio(p, Buffer.from(req.voice.base64, 'base64'), req.voice.mime || 'audio/ogg');
            ids.push(vid);
            if (x.isRequest) creditNotes.noteMessage(vid, req.id);
          }
          if (x.isRequest) this.trackCreditNoteCopy(req, p, 'delivered late', ids);
          n++;
        } catch (_) {
          /* tried again next time */
        }
      }
      if (req.voice && !(req.pendingMsgs || []).some((x) => x.withVoice)) {
        req.voice = null;
        creditNotes.put(req);
      }
    }
    return n;
  }

  async decideCreditNote(req, d, p, reply, t, opts = {}) {
    const who = creditNotes.nameOf(p);
    const c = req.customer.name;
    const cnGroup = require('../core/cnGroup');
    const tellAgent = (text) => this.sendCreditNoteMsg(req, req.agent.phone, text);
    if (d.kind === 'ok' || d.kind === 'no') {
      if (!creditNotes.isApprover(p)) {
        if (!creditNotes.needsApproval()) return reply(t(`${req.id} needs no approval — accounts make it in Odoo and reply "done ${req.id} <CN number>".`, `${req.id} ko approval nahi chahiye — accounts Odoo mein bana kar "done ${req.id} <CN number>" likhenge.`));
        return reply(t(`Approving ${req.id} is for the credit note approvers.`, `${req.id} approve karna approvers ka kaam hai.`));
      }
      if (req.status !== 'requested') return reply(t(`${req.id} was already ${req.status}${req.decidedBy ? ' by ' + req.decidedBy : ''}.`, `${req.id} pehle hi ${req.status} ho chuka hai${req.decidedBy ? ' (' + req.decidedBy + ')' : ''}.`));
      req.status = d.kind === 'ok' ? 'approved' : 'rejected';
      req.decidedBy = who;
      req.why = d.why || null;
      req.log.push({ at: Date.now(), event: req.status, by: who, why: req.why });
      creditNotes.put(req);
      approvalLog.record({ kind: 'creditNote', id: req.id, event: req.status, by: who, customer: c, detail: req.why || null });
      if (d.kind === 'ok') {
        await tellAgent(`✅ ${req.id} (${c}) — ${who} ne approve kar diya. Accounts ab Odoo mein credit note banayega.`);
        await cnGroup.note(`✅ ${req.id} (${c}${req.amount ? ', ' + req.amount : ''}) — approve ho gaya. Odoo mein bana kar likhiye: *done ${req.id} <CN number>*`).catch(() => false);
      } else {
        await tellAgent(`❌ ${req.id} (${c}) — ${who} ne mana kar diya${req.why ? ': ' + req.why : ''}.`);
        await cnGroup.note(`${req.id} (${c}) — mana ho gaya${req.why ? ': ' + req.why : ''}.`).catch(() => false);
      }
      store.log(this.key, `${req.id} ${req.status} by ${who}`);
      return reply(t(`${req.id} ${req.status} — the agent and the others are told.`, `${req.id} ${req.status === 'approved' ? 'approve' : 'reject'} — agent aur baaki sab ko bata diya.`));
    }
    // done
    if (!opts.inGroup && !creditNotes.isAccounts(p) && !creditNotes.isApprover(p)) return reply(t('Only the accounts team marks a credit note done.', 'Credit note done sirf accounts team likhti hai.'));
    if (req.status === 'requested' && creditNotes.needsApproval()) {
      const by = creditNotes.recipients().filter((r) => r.role === 'approver').map((r) => r.name).join(' / ');
      return reply(t(`${req.id} is not approved yet — ${by} first.`, `${req.id} abhi approve nahi hua — pehle ${by} ka OK chahiye.`));
    }
    if (req.status === 'rejected') return reply(t(`${req.id} was rejected${req.decidedBy ? ' by ' + req.decidedBy : ''} — nothing to issue.`, `${req.id} reject ho chuka hai${req.decidedBy ? ' (' + req.decidedBy + ')' : ''} — banana nahi hai.`));
    if (req.status === 'issued') return reply(t(`${req.id} was already marked done${req.cnNumber ? ' — ' + req.cnNumber : ''}.`, `${req.id} pehle hi done hai${req.cnNumber ? ' — ' + req.cnNumber : ''}.`));
    req.status = 'issued';
    req.cnNumber = d.cnNumber || null;
    req.issuedBy = who;
    req.log.push({ at: Date.now(), event: 'issued', by: who, cn: req.cnNumber });
    creditNotes.put(req);
    approvalLog.record({ kind: 'creditNote', id: req.id, event: 'issued', by: who, customer: c, detail: req.cnNumber || null });
    await tellAgent(`🧾 ${req.id} (${c}) — credit note ban gaya${req.cnNumber ? ': ' + req.cnNumber : ''} (${who}).`);
    // THE CUSTOMER IS TOLD TOO — in their group, else them and their agent
    // (founder, 30 Oct; core/customerDocs). In words: the portal has no credit note PDF.
    const cust = req.customer || {};
    await require('../core/customerDocs')
      .share(this, {
        key: 'cn:' + req.id,
        buyerId: cust.accountId || null,
        firm: cust.name || '',
        customerPhone: cust.phone || null,
        make: { kind: 'text', text: `🧾 *${cust.name || 'Aapka'}* — aapka credit note ban gaya hai${req.cnNumber ? ': *' + req.cnNumber + '*' : ''}${req.bill ? ' (bill / order ' + req.bill + ')' : ''}.` },
        label: `Credit note${req.cnNumber ? ' ' + req.cnNumber : ''}`,
        have: [req.agent && req.agent.phone],
      })
      .catch((e) => store.log(this.key, `${req.id}: customer not told: ` + String((e && e.message) || e).slice(0, 100)));
    store.log(this.key, `${req.id} issued by ${who}${req.cnNumber ? ' as ' + req.cnNumber : ''}`);
    return reply(t(`${req.id} marked done — the agent is told.`, `${req.id} done — agent ko bata diya.`));
  }

  // ---------------------------------------------------------- cheques from the field
  //
  // core/chequeSubmissions holds the record and the wording; this is the
  // WhatsApp side. -> true when the message was one of these and is answered.
  async handleChequeSubmission(m, reply, t) {
    const chq = require('../core/chequeSubmissions');
    const p = store.normPhone(m.from);
    const text = String(m.body || '').trim();
    if (!p || m._desk) return false;

    // ---- accounts: "done CHQ-0007" (or a swipe-reply "done") — look now ----
    if (chq.isAccounts(p)) {
      const id = chq.idIn(text) || chq.forMessage(m.contextId);
      if (id && (chq.isDone(text) || chq.idIn(text))) {
        const rec = chq.get(id);
        if (!rec) return reply(t(`${id} not found.`, `${id} nahi mila.`));
        if (rec.status !== 'with accounts') return reply(t(`${id} is already done — the agent and the customer were told.`, `${id} pehle hi ho chuka hai — agent aur customer ko bata diya tha.`));
        const found = await this.checkChequeSub(rec).catch(() => false);
        if (found) return reply(t(`${id}: the PDC is on the portal — the agent and the customer are told.`, `${id}: PDC portal pe mil gaya — agent aur customer ko bata diya.`));
        return reply(
          t(
            `${id}: no new PDC for ${rec.customer.name} on the portal yet. Enter it there and it is picked up by itself (or send "done ${id}" again).`,
            `${id}: ${rec.customer.name} ka naya PDC portal pe abhi nahi dikha. Portal pe entry kijiye — apne aap pakad lega (ya phir "done ${id}" bhejiye).`,
          ),
        );
      }
    }

    // ---- "haan" / "nahi" to punching the order that waited on the cheque ----
    // Open for 12 hours: a "haan" next week is about something else.
    const conf = chq.confirms.get(p);
    if (conf && Date.now() - (conf.at || 0) > 12 * 60 * 60 * 1000) this.dropChequeConfirm(conf);
    else if (conf && text && !m.hasMedia) {
      if (/^(haan|han|ha|haa|hn|yes|y|ok|okay|ji|haan\s*ji|punch|confirm|kar\s*do|kardo|laga\s*do|lagado|bhej\s*do)\b/i.test(text)) return this.punchAfterCheque(m, conf, reply, t);
      if (/^(nahi|nhi|nai|no|n|cancel|ruko|abhi\s+nahi|mat\s+karo)\b/i.test(text)) {
        this.dropChequeConfirm(conf);
        approvalLog.record({ kind: 'cheque', id: conf.id, event: 'order not punched', by: this.chequeWho(p), detail: conf.orderIds.join(', ') });
        return reply(t(`Okay — ${conf.orderIds.join(', ')} is kept; send "recall ${conf.orderIds[0]}" when you want it.`, `Theek hai — ${conf.orderIds.join(', ')} save rahega; jab chahiye "recall ${conf.orderIds[0]}" likhiye.`));
      }
    }

    // Everything below is an agent's.
    if (!this.isOperator(m)) return false;

    // ---- the customer a held cheque photo is for ----
    const ask = chq.asks.get(m.chatId);
    // A "hi" is a fresh start (freshStaffStart drops the question), never an answer.
    if (ask && !m.hasMedia && text && !agent.isGreetingOnly(text)) {
      if (/^(cancel|chhodo|chodo|rehne\s*do|stop)\b/i.test(text)) {
        chq.asks.delete(m.chatId);
        return reply(t('Okay — the cheque photo is dropped.', 'Theek hai — cheque photo chhod di.'));
      }
      let row = null;
      if (ask.options && /^\d{1,2}$/.test(text) && ask.options[Number(text) - 1]) row = ask.options[Number(text) - 1];
      else {
        const key = salesOrder.readCustomerKey(text) || salesOrder.findKeyIn(text);
        if (!key) return reply(t("Send the customer's 10-digit mobile number (or \"cancel\").", 'Customer ka 10 digit mobile number bhejiye (ya "cancel").'));
        const rows = await salesOrder.findByKey(key).catch(() => []);
        if (!rows.length) return reply(t('No customer on that number — check it and send again.', 'Is number pe koi customer nahi mila — number check karke phir bhejiye.'));
        if (rows.length > 1) {
          chq.asks.set(m.chatId, { ...ask, options: rows.slice(0, 5) });
          return reply(t('Which one?\n', 'Kaunsa?\n') + rows.slice(0, 5).map((r, i) => `${i + 1}. ${r.name}`).join('\n'));
        }
        row = rows[0];
      }
      chq.asks.delete(m.chatId);
      return this.fileChequeSub(m, row, ask.photo, ask.caption, reply, t);
    }

    // ---- a photo with "cheque" in its caption ----
    const isImage = m.hasMedia && (m.mediaType === 'image' || /^image\//.test(String(m.mediaMime || ''))) && m.mediaBase64;
    if (isImage && chq.mentionsCheque(text) && !customerCreate.pending(m.chatId)) {
      return this.chequeFromAgent(m, { base64: m.mediaBase64, mime: m.mediaMime || 'image/jpeg' }, text, reply, t);
    }
    return false;
  }

  // An agent's photo of a cheque: whose it is, then to accounts. Also called
  // from the photo reader when it sees a payment document (pipeline/media).
  async chequeFromAgent(m, photo, caption, reply, t) {
    const chq = require('../core/chequeSubmissions');
    require('../core/chatLog').keepMedia(m, 'cheque'); // one of the kinds kept (6 Oct)
    let row = null;
    const key = caption ? salesOrder.findKeyIn(caption) || salesOrder.readCustomerKey(caption) : null;
    if (key) {
      const rows = await salesOrder.findByKey(key).catch(() => []);
      if (rows.length === 1) row = rows[0];
      else if (rows.length > 1) {
        chq.asks.set(m.chatId, { at: Date.now(), photo, caption, options: rows.slice(0, 5) });
        return reply(t('Cheque photo received. Which customer?\n', 'Cheque photo mil gayi. Kis customer ka?\n') + rows.slice(0, 5).map((r, i) => `${i + 1}. ${r.name}`).join('\n'));
      }
    }
    if (!row) {
      const inHand = salesOrder.activeCustomer(m.chatId) || salesOrder.lastLookedUp(m.chatId);
      if (inHand && (inHand.buyerId || inHand.id)) row = { id: inHand.buyerId || inHand.id, name: inHand.name, phone: inHand.phone || inHand.mobile || (inHand.raw && (inHand.raw.mobile || inHand.raw.phone)) || null };
    }
    if (!row) {
      chq.asks.set(m.chatId, { at: Date.now(), photo, caption, options: null });
      store.log(this.key, `${m.from}: cheque photo — asking whose`);
      return reply(t("Cheque photo received. Whose cheque is it? Send the customer's mobile number.", 'Cheque photo mil gayi. Ye cheque kis customer ka hai? Customer ka mobile number bhejiye.'));
    }
    return this.fileChequeSub(m, row, photo, caption, reply, t);
  }

  chequeWho(phone) {
    try {
      return require('../core/staffDirectory').whoIsSync(phone).name || '+' + store.normPhone(phone);
    } catch (_) {
      return '+' + store.normPhone(phone);
    }
  }

  async fileChequeSub(m, row, photo, caption, reply, t) {
    const chq = require('../core/chequeSubmissions');
    const portal = require('../integrations/dealerPortal');
    const buyerId = row.id || row.buyerId || null;
    const ten = String(row.mobile || row.phone || '').replace(/\D/g, '').slice(-10);
    const customer = { name: row.name, buyerId, phone: ten.length === 10 ? '91' + ten : null };
    // The cheques already on the account: the next one is the one accounts enter.
    const known = buyerId ? await portal.pdcCheques(buyerId, { limit: 50 }).catch(() => []) : [];
    const due = buyerId ? await payments.dueOf({ name: row.name, buyerId }).catch(() => null) : null;
    const agentName = this.chequeWho(m.from);
    // The amount and number on the cheque, read off the photo (founder, 31 Oct) — first, so a cheque already sent
    // is not filed again (founder, 14 Nov, core/paymentDupes).
    const chqOcr = await ai.readPaymentPhoto(photo.base64, photo.mime).catch(() => null);
    const dupes = require('../core/paymentDupes');
    const dupe = dupes.find({ ocr: chqOcr, photos: [photo] });
    if (dupe) {
      store.log(this.key, `${m.chatId}: cheque from ${m.from} is ${dupe.id} again — not sent`);
      return reply(dupes.text(dupe, chqOcr, { toCustomer: false, ownChat: m.chatId }));
    }
    const rec = chq.file({ agent: { phone: store.normPhone(m.from), name: agentName, chatId: m.chatId }, customer, photo, caption, due: due ? due.due : null, knownTxns: (known || []).map((c) => c.txn_id) });
    rec.ocr = chqOcr;
    rec.photoHash = dupes.hashOf(photo.base64);
    chq.put(rec);
    approvalLog.record({ kind: 'cheque', id: rec.id, event: 'sent to accounts', by: agentName, customer: customer.name, phone: customer.phone, detail: caption || null, due: due ? due.due : null, ocrAmount: rec.ocr ? rec.ocr.amount : null, ocrNumber: rec.ocr ? rec.ocr.number : null });
    const text = chq.accountsText(rec);
    let sure = 0;
    // To the collection group only (founder, 30 Oct).
    const cg = config.payments.collectionGroup;
    if (cg) {
      const id = await require('../integrations/whapi').sendFile(cg, Buffer.from(photo.base64, 'base64'), photo.mime, null, text, 'image');
      if (id) require('../core/chatLog').groupMessage({ group: cg, dir: 'out', kind: 'photo', text: '[photo] ' + text, id });
      if (id) {
        sure++;
        await this.collectionButtons(rec.id, customer.name, rec.ocr);
      } else store.log(this.key, `${rec.id}: the collection group refused the cheque photo`);
    }
    // The group refused it (Whapi down): to the accountants, so it is not lost.
    for (const acc of sure ? [] : Object.keys(config.payments.accountants || {})) {
      const open = escalation.windowOpen(acc);
      try {
        if (!open) await escalation.ensureWindow(this.transport, acc, 'Cheque to enter — details follow');
        const id = this.transport.sendImage ? await this.transport.sendImage(acc, Buffer.from(photo.base64, 'base64'), photo.mime, text) : await this.transport.sendText(acc, text);
        chq.noteMessage(id, rec.id);
        deliveryWatch.track(id, { ref: 'notice:' + rec.id, to: acc });
        if (open) sure++;
        else rec.pendingTo.push(store.normPhone(acc));
      } catch (e) {
        store.log(this.key, `${rec.id}: could not send to accounts ${acc}: ${String((e && e.message) || e).slice(0, 80)}`);
        rec.pendingTo.push(store.normPhone(acc));
      }
    }
    if (!rec.pendingTo.length) rec.photo = null;
    chq.put(rec);
    const names = cg ? 'the collection group' : Object.values(config.payments.accountants || {}).join(', ') || 'accounts';
    require('../core/fyi').copy(this.transport, 'Cheque', text, { photo });
    store.log(this.key, `${rec.id}: cheque for ${customer.name} sent to ${names} (${sure} surely)`);
    return reply(
      t(
        `${rec.id} — the cheque photo for ${customer.name} has gone to ${names}. Once it is entered as a PDC on the portal, you and the customer are told${due && !payments.settled(due.due) && require('../core/dueShare').mayShow(m.chatId) ? ` (due now ${payments.money(due.due)})` : ''}.`,
        `${rec.id} — ${customer.name} ki cheque photo ${names} ko bhej di. Portal pe PDC entry hote hi aapko aur customer ko bata dunga${due && !payments.settled(due.due) && require('../core/dueShare').mayShow(m.chatId) ? ` (abhi due ${payments.money(due.due)})` : ''}.`,
      ),
    );
  }

  // Accounts whose window was shut get the cheque photo when they next write.
  async deliverQueuedCheques(m) {
    const chq = require('../core/chequeSubmissions');
    const p = store.normPhone(m.from);
    if (!p || !chq.isAccounts(p)) return 0;
    let n = 0;
    for (const rec of chq.open()) {
      if (!(rec.pendingTo || []).includes(p)) continue;
      try {
        const text = '(Pehle pahunch nahi paya tha)\n\n' + chq.accountsText(rec);
        const id = rec.photo && this.transport.sendImage ? await this.transport.sendImage(p, Buffer.from(rec.photo.base64, 'base64'), rec.photo.mime, text) : await this.transport.sendText(p, text);
        chq.noteMessage(id, rec.id);
        rec.pendingTo = rec.pendingTo.filter((x) => x !== p);
        if (!rec.pendingTo.length) rec.photo = null;
        chq.put(rec);
        n++;
      } catch (_) {
        /* tried again next time */
      }
    }
    return n;
  }

  startChequeSubWatch() {
    if (this._chqTimer) return;
    const every = Math.max(30, parseInt(process.env.CHEQUE_SUB_CHECK_SEC || '120', 10)) * 1000;
    const run = async () => {
      const chq = require('../core/chequeSubmissions');
      for (const rec of chq.open()) await this.checkChequeSub(rec).catch((e) => store.log(this.key, `${rec.id}: PDC check failed: ${String((e && e.message) || e).slice(0, 80)}`));
    };
    this._chqTimer = setInterval(() => run().catch(() => {}), every);
    if (this._chqTimer.unref) this._chqTimer.unref();
  }

  // Is the cheque on the portal yet? -> true when found (and everyone told).
  async checkChequeSub(rec) {
    if (!rec || rec.status !== 'with accounts' || !rec.customer.buyerId) return false;
    const chq = require('../core/chequeSubmissions');
    const rows = await require('../integrations/dealerPortal').pdcCheques(rec.customer.buyerId, { limit: 50 });
    const c = chq.newCheque(rec, rows);
    if (!c) return false;
    await this.chequeEntered(rec, c);
    return true;
  }

  async chequeEntered(rec, c) {
    const chq = require('../core/chequeSubmissions');
    rec.status = 'entered';
    rec.entered = { txnId: c.txn_id, number: c.pdc_number || null, amount: Number(c.pdc_amount) || 0, bank: c.bank_name || null, status: c.status || null, by: c.created_user_name || null, at: Date.now() };
    rec.log.push({ at: Date.now(), event: 'PDC entered', by: c.created_user_name || null });
    chq.put(rec);
    require('../core/cheques').forget(rec.customer.buyerId);
    const d = await payments.dueOf({ name: rec.customer.name, buyerId: rec.customer.buyerId }).catch(() => null);
    const due = d ? { due: d.due, clear: payments.settled(d.due) } : null;
    // The order that waited on this payment, with today's stock and price.
    const held = store.orders().filter((o) => o && o.status === 'awaitingPayment' && o.portalCustomer && Number(o.portalCustomer.buyerId) === Number(rec.customer.buyerId));
    const heldLines = [];
    if (due && due.clear) {
      for (const order of held) {
        const fresh = await availability.resolve(order.lines.map((l) => ({ item: l.partNo || l.item, qty: l.qty, ref: l.ref, key: l.key })), order.portalCustomer).catch(() => null);
        if (fresh && fresh.length === order.lines.length) {
          order.lines = fresh.map((r, i) => ({ ...order.lines[i], ...r, qty: order.lines[i].qty }));
          store.save();
        }
        heldLines.push(`*${order.id}*`);
        for (const l of order.lines) {
          const have = Number(l.available) || 0;
          const stock = l.source === 'unidentified' || l.source === 'unknown' ? 'not on the portal' : have >= l.qty ? 'available' : have > 0 ? `only ${have} available` : 'on order';
          heldLines.push(`• ${l.partNo || l.item} x${l.qty} — ${stock}${Number(l.price) ? ' — ' + payments.money(l.price) : ''}`);
        }
      }
    }
    const words = chq.enteredText(rec, c, due, heldLines);
    approvalLog.record({
      kind: 'cheque',
      id: rec.id,
      event: 'PDC entered',
      by: c.created_user_name || null,
      customer: rec.customer.name,
      amount: Number(c.pdc_amount) || null,
      detail: `${c.pdc_number ? 'no. ' + c.pdc_number + ' · ' : ''}${c.bank_name || ''}`.trim() || null,
      dueAfter: due ? due.due : null,
      held: heldLines.length ? held.map((o) => o.id) : [],
    });
    const custPhone = rec.customer.phone;
    // The customer in their own group, when they have one (founder, 31 Oct).
    const custGroup = rec.customer.buyerId ? require('../core/groupCustomer').groupFor(rec.customer.buyerId) : null;
    const targets = [{ phone: rec.agent.phone, chatId: rec.agent.chatId, who: 'agent' }];
    if (custGroup) targets.push({ phone: custPhone || null, chatId: custGroup, who: 'group' });
    else if (custPhone && custPhone !== rec.agent.phone) targets.push({ phone: custPhone, chatId: custPhone + '@cloud', who: 'customer' });
    for (const x of targets) {
      const tt = lang.for(x.chatId);
      try {
        if (x.who === 'customer' && !escalation.windowOpen(x.phone)) await escalation.ensureWindow(this.transport, x.phone, `Cheque submitted — ${rec.customer.name}`).catch(() => {});
        const id = x.who === 'customer' ? await this.transport.sendText(x.phone, tt(words.en, words.hi)) : await this.transport.sendToChat(x.chatId, tt(words.en, words.hi));
        chq.noteMessage(id, rec.id);
      } catch (e) {
        store.log(this.key, `${rec.id}: could not tell the ${x.who}: ${String((e && e.message) || e).slice(0, 80)}`);
      }
      if (heldLines.length && x.phone) chq.confirms.set(x.phone, { id: rec.id, orderIds: held.map((o) => o.id), phones: targets.map((y) => y.phone).filter(Boolean), at: Date.now() });
    }
    store.log(this.key, `${rec.id}: PDC ${c.txn_id} (${payments.money(c.pdc_amount)}) on the portal for ${rec.customer.name} — agent and customer told${due ? (due.clear ? ', nothing due' : ', still due ' + payments.money(due.due)) : ''}${heldLines.length ? ', asked to punch ' + held.map((o) => o.id).join(', ') : ''}`);
  }

  dropChequeConfirm(conf) {
    const chq = require('../core/chequeSubmissions');
    for (const ph of conf.phones || []) chq.confirms.delete(ph);
  }

  // "haan" from the agent or the customer: the held order(s) are punched, and both hear it.
  async punchAfterCheque(m, conf, reply, t) {
    const chq = require('../core/chequeSubmissions');
    this.dropChequeConfirm(conf);
    const rec = chq.get(conf.id);
    const who = this.chequeWho(m.from);
    const results = [];
    for (const orderId of conf.orderIds) {
      const order = store.orders().find((o) => o.id === orderId);
      if (!order || order.status !== 'awaitingPayment') {
        results.push({ en: `${orderId} is no longer waiting on a payment.`, hi: `${orderId} ab payment pe ruka nahi hai.` });
        continue;
      }
      const req = order.paymentId ? payments.find(order.paymentId) : null;
      if (req && req.status !== 'settled') {
        req.status = 'settled';
        req.settledBy = who;
        payments.save(req);
        approvalLog.record({ kind: 'payment', id: req.id, event: 'settled', by: who, customer: req.customer, detail: `cheque ${conf.id} entered; ${order.id} confirmed` });
      }
      const words = await this.releaseHeldOrder(order, { by: who });
      results.push(words ? { en: `${order.id}: ${words.en}`, hi: `${order.id}: ${words.hi}` } : { en: `${order.id} could not be placed just now — it is saved; send "recall ${order.id}".`, hi: `${order.id} abhi place nahi ho paya — save hai; "recall ${order.id}" likhiye.` });
      approvalLog.record({ kind: 'cheque', id: conf.id, event: 'order punched', by: who, customer: rec ? rec.customer.name : null, detail: `${order.id}: ${words ? words.en : 'could not be placed'}` });
    }
    if (rec) {
      rec.punched = { by: who, at: Date.now(), orders: conf.orderIds };
      chq.put(rec);
    }
    const en = results.map((x) => x.en).join('\n');
    const hi = results.map((x) => x.hi).join('\n');
    // The other side hears it too.
    for (const ph of conf.phones || []) {
      if (ph === store.normPhone(m.from)) continue;
      const chatId = rec && ph === rec.agent.phone ? rec.agent.chatId : ph + '@cloud';
      const tt = lang.for(chatId);
      const msg = tt(`${who} confirmed it.\n${en}`, `${who} ne confirm kiya.\n${hi}`);
      await (rec && ph === rec.agent.phone ? this.transport.sendToChat(chatId, msg) : this.transport.sendText(ph, msg)).catch(() => null);
    }
    store.log(this.key, `${conf.id}: ${who} confirmed — ${conf.orderIds.join(', ')} punched`);
    return reply(t(en, hi));
  }

  // ---------------------------------------------------------- MRP reports
  //
  // core/mrpIssues holds the record and the wording; this is the WhatsApp side:
  // the report coming in, the team's copy going out, and the team's "done"
  // coming back to the person who reported it. -> true when the message was
  // one of these and is answered; false and nothing touched otherwise.
  async handleMrp(m, reply, t) {
    const text = String(m.body || '').trim();
    const p = store.normPhone(m.from);
    // A customer the agent decides for reports a wrong MRP, or asks about one,
    // through its tools (report_wrong_mrp, mrp_report_status) — not a pattern.
    // The MRP team's own "MRP-0007 done" stays here.
    if (require('../core/agentic').customerDecides(m.from) && !this.isOperator(m) && !mrpIssues.isTeam(p)) return false;
    const id = mrpIssues.idIn(text) || (mrpIssues.isTeam(p) && mrpIssues.forMessage(m.contextId)) || null;

    // ---- a report number: the team closing it, or anyone asking after it ----
    if (id) {
      const issue = mrpIssues.get(id);
      if (!issue) return reply(t(`${id} not found.`, `${id} nahi mila.`));
      if (!mrpIssues.isTeam(p)) {
        const state =
          issue.status === 'open'
            ? t('is with our team, being checked.', 'hamari team ke paas hai, check ho raha hai.')
            : issue.status === 'checked'
              ? t('was checked — the MRP was already right.', 'check ho gaya — MRP pehle se sahi tha.')
              : t('is done — the MRP was corrected.', 'ho gaya — MRP theek kar diya gaya.');
        return reply(`${id}${issue.partNo ? ' (' + issue.partNo + ')' : ''} ${state}`);
      }
      const close = mrpIssues.readClose(text);
      if (!close) {
        return reply(`${id}${issue.partNo ? ' — ' + issue.partNo : ''}: ${issue.status === 'open' ? `ho jaye to "${id} done" likhiye (naya MRP ho to "${id} done MRP 445"); pehle se sahi ho to "${id} sahi hai".` : 'yeh pehle hi close ho chuka hai.'}`);
      }
      if (issue.status !== 'open') {
        return reply(`${id} pehle hi ${issue.closedByName || 'team'} ne close kar diya tha — ${issue.status === 'checked' ? 'MRP sahi tha' : 'MRP theek kiya gaya'}.`);
      }
      return this.closeMrp(issue, close, p, reply);
    }

    // ---- the part number we asked for ----
    const photo = m.mediaBase64 && /^image\//i.test(String(m.mediaMime || '')) ? { b64: m.mediaBase64, mime: m.mediaMime } : null;
    const waiting = mrpIssues.asking.get(m.chatId);
    if (waiting) {
      mrpIssues.asking.clear(m.chatId);
      // A greeting starts something else; "rehne do" drops it.
      if (!photo && agent.isGreetingOnly(text)) return false;
      if (!photo && /^(rehne\s*do|rahne\s*do|chhodo|chodo|cancel|skip|nahi|nhi|no)\b/i.test(text)) return reply(t('Okay, dropped.', 'Theek hai, chhod diya.'));
      return this.fileMrp(m, { text: [waiting.text, text].filter(Boolean).join(' / '), partNo: ai.partNumberIn(text) || waiting.partNo || null, photo }, reply, t);
    }

    // ---- a new report ----
    if (!mrpIssues.looksLikeReport(text)) return false;
    const partNo = ai.partNumberIn(text);
    if (!partNo && !photo) {
      mrpIssues.asking.set(m.chatId, { text });
      return reply(t('Which part has the wrong MRP? Send the part number — a photo of the label works too.', 'Kaunse part ka MRP galat hai? Part number bhej dijiye — label ki photo bhi chalegi.'));
    }
    return this.fileMrp(m, { text, partNo, photo }, reply, t);
  }

  async fileMrp(m, { text, partNo, photo }, reply, t) {
    // What the portal has now, so the team sees both numbers side by side.
    // Best effort, a few seconds at most: the report goes either way.
    let portalMrp = null;
    if (partNo) {
      try {
        const rates = require('../core/rates');
        const got = await Promise.race([rates.prices([partNo], null), new Promise((r) => setTimeout(() => r(null), 8000))]);
        const hit = got && got.get(rates.norm(partNo));
        portalMrp = (hit && hit.mrp) || null;
      } catch (_) {
        /* the team checks the portal themselves */
      }
    }
    const staff = this.isOperator(m);
    let reporterName = null;
    try {
      reporterName = require('../core/staffDirectory').whoIsSync(m.from).name || null;
    } catch (_) {
      /* a name is a courtesy */
    }
    const issue = mrpIssues.file({ chatId: m.chatId, from: m.from, reporterName: reporterName || m.profileName || null, staff, partNo, text, photo, portalMrp });
    approvalLog.record({ kind: 'mrp', id: issue.id, event: 'reported', by: issue.reporterName || issue.from, part: issue.partNo, portalMrp, detail: issue.text.slice(0, 160) });
    const sure = await this.sendMrpToTeam(issue, photo);
    // Our people by name to our own staff only; a customer hears "our MRP team" (founder: no staff names to customers).
    // In a customer's group the customer reads the reply whoever asked (founder, 7 Dec, "Fix 8"; live, Motorrific,
    // 5 Dec: "Hamari team (Accounts Team,, Ujjwal)") — no names there.
    const theirGroup = Boolean(m.whapiGroup && require('../core/groupCustomer').get(m.chatId));
    const names = staff && !theirGroup ? mrpIssues.team().map((x) => x.name).join(', ') : '';
    return reply(
      sure
        ? t(
            `Thank you — noted as ${issue.id}${partNo ? ' (' + partNo + ')' : ''}. ${names ? `Our team (${names})` : 'Our MRP team'} will check the MRP and correct it; you will hear here once it is done.`,
            `Shukriya — ${issue.id}${partNo ? ' (' + partNo + ')' : ''} note kar liya. ${names ? `Hamari team (${names})` : 'Hamari MRP team'} MRP check karke theek karegi; ho jaate hi aapko yahin bata dunga.`,
          )
        : t(
            `Thank you — noted as ${issue.id}${partNo ? ' (' + partNo + ')' : ''}. Our MRP team is not reachable this moment; it goes to them as soon as they are, and you will hear here once it is checked.`,
            `Shukriya — ${issue.id}${partNo ? ' (' + partNo + ')' : ''} note kar liya. MRP team abhi online nahi hai; jaise hi hogi unke paas chala jayega, aur check hote hi aapko yahin bata dunga.`,
          ),
    );
  }

  // To every member of the MRP team. One whose 24-hour window is shut may not
  // get it (WhatsApp drops a plain text silently, and templates are not
  // billed), so it is also kept for them and sent again when they next write.
  // -> how many surely got it.
  async sendMrpToTeam(issue, photo) {
    let sure = 0;
    const text = mrpIssues.teamText(issue);
    for (const mem of mrpIssues.team()) {
      const open = escalation.windowOpen(mem.phone);
      try {
        if (!open) await escalation.ensureWindow(this.transport, mem.phone, 'MRP check coming — details follow');
        const sentId =
          photo && this.transport.sendImage
            ? await this.transport.sendImage(mem.phone, Buffer.from(photo.b64, 'base64'), photo.mime, text)
            : await this.transport.sendText(mem.phone, text);
        mrpIssues.noteMessage(sentId, issue.id);
        issue.sentTo.push(mem.phone);
        if (open) sure++;
        else issue.pendingTo.push(mem.phone);
      } catch (e) {
        store.log(this.key, `${issue.id}: could not send to ${mem.name}: ${String((e && e.message) || e).slice(0, 80)}`);
        issue.pendingTo.push(mem.phone);
      }
    }
    // The photo is kept only while somebody still has to be sent it.
    if (issue.pendingTo.length && photo) issue.photo = photo;
    mrpIssues.put(issue);
    store.log(this.key, `${issue.id} sent to the MRP team: ${sure} surely, ${issue.pendingTo.length} kept for when they write`);
    return sure;
  }

  async closeMrp(issue, close, p, reply) {
    issue.status = close.how;
    issue.newMrp = close.newMrp || null;
    // THE NEW MRP, FROM THE PORTAL (founder, 5 Oct: "when mrp team update the
    // mrp and when send done then update that agent with new mrp"). Read live
    // once it is fixed, so the reporter hears what the portal now says even
    // when the team only wrote "done". The portal's figure is the one told;
    // the team's own is kept only when the portal cannot be read.
    // Read for "sahi hai" too: the dashboard shows what the portal says after
    // every close, and whether it went up, down or stayed the same.
    if (issue.partNo) {
      let now = null;
      try {
        const rates = require('../core/rates');
        const got = await Promise.race([rates.prices([issue.partNo], null), new Promise((r) => setTimeout(() => r(null), 8000))]);
        const hit = got && got.get(rates.norm(issue.partNo));
        now = (hit && hit.mrp) || null;
      } catch (_) {
        /* the team's figure, if they gave one */
      }
      issue.mrpAfter = now || null;
      issue.mrpReadAt = now ? new Date().toISOString() : null;
      if (now && close.how !== 'checked') {
        if (issue.newMrp && Math.round(Number(issue.newMrp)) !== Math.round(Number(now))) {
          store.log(this.key, `${issue.id}: team said MRP ${issue.newMrp}, the portal shows ${now}`);
          issue.mrpMismatch = { team: issue.newMrp, portal: now };
        }
        issue.newMrp = now;
      }
    }
    const moved = mrpIssues.change(issue.portalMrp, issue.mrpAfter);
    issue.mrpChange = moved ? moved.text : null;
    issue.closedBy = p;
    issue.closedByName = mrpIssues.nameOf(p);
    issue.closedAt = new Date().toISOString();
    issue.pendingTo = [];
    delete issue.photo;
    // Told now; if their window has shut since they reported it, told again
    // the next time they write, so the answer is never lost.
    const rt = lang.for(issue.chatId);
    try {
      await this.transport.sendToChat(issue.chatId, mrpIssues.closedText(issue, rt));
    } catch (e) {
      store.log(this.key, `${issue.id}: could not tell the reporter: ${String((e && e.message) || e).slice(0, 80)}`);
    }
    issue.reporterPending = !escalation.windowOpen(issue.from);
    mrpIssues.put(issue);
    approvalLog.record({
      kind: 'mrp',
      id: issue.id,
      event: close.how,
      by: issue.closedByName,
      part: issue.partNo,
      newMrp: issue.newMrp,
      oldMrp: issue.portalMrp || null,
      mrpAfter: issue.mrpAfter || null,
      mrpReadAt: issue.mrpReadAt || null,
      change: moved ? moved.kind : null,
      remark: moved ? moved.text : null,
    });
    store.log(this.key, `${issue.id} ${close.how} by ${issue.closedByName}${issue.newMrp ? ' — new MRP ' + issue.newMrp : ''}${moved ? ' (' + moved.text + ')' : ''}`);
    // The rest of the team, so nobody checks the same box twice.
    const what = close.how === 'checked' ? 'MRP sahi tha, kuch nahi badla' : 'MRP theek kar diya' + (issue.newMrp ? ' (₹' + issue.newMrp + ')' : '');
    for (const mem of mrpIssues.team()) {
      if (mem.phone === p || !escalation.windowOpen(mem.phone)) continue;
      await this.transport.sendText(mem.phone, `${issue.id}${issue.partNo ? ' (' + issue.partNo + ')' : ''} — ${issue.closedByName} ne close kar diya: ${what}.`).catch(() => null);
    }
    const mrpNow =
      close.how !== 'checked' && issue.newMrp
        ? ` — naya MRP ₹${issue.newMrp}${moved ? (moved.kind === 'same' ? ' (pehle jaisa hi)' : ` (pehle ₹${issue.portalMrp}, ${moved.kind === 'increased' ? 'badha' : 'ghata'} ₹${Math.abs(moved.diff)})`) : ''}`
        : '';
    const unchanged =
      close.how !== 'checked' && moved && moved.kind === 'same' && !issue.mrpMismatch
        ? `\n⚠️ Portal pe MRP abhi bhi ₹${issue.mrpAfter} hai — report ke waqt bhi yahi tha. Badla nahi hai to portal pe theek karke dobara "${issue.id} done" bhejiye.`
        : '';
    const warn = issue.mrpMismatch ? `
⚠️ Aapne ₹${issue.mrpMismatch.team} likha, portal pe abhi ₹${issue.mrpMismatch.portal} dikh raha hai — agent ko portal wala bataya hai. Galat ho to portal pe theek karke dobara "${issue.id} done" bhejiye.` : '';
    const noPart = close.how !== 'checked' && !issue.newMrp ? `
(Naya MRP portal se nahi padh paya — "${issue.id} done MRP 445" likhenge to agent ko MRP bhi bata dunga.)` : '';
    return reply(`${issue.id} close${mrpNow} — ${issue.reporterName || 'jinhone bataya tha'} ko bata diya${issue.reporterPending ? ' (unka WhatsApp window band hai, agle message pe phir bhej dunga)' : ''}.${warn}${unchanged}${noPart}`);
  }

  // Whatever about MRP reports is still owed to the person writing now: a
  // report that may not have reached this team member, or the answer to one
  // they reported themselves.
  async deliverQueuedMrp(m) {
    const p = store.normPhone(m.from);
    if (!p) return 0;
    let n = 0;
    if (mrpIssues.isTeam(p)) {
      for (const issue of mrpIssues.open()) {
        if (!(issue.pendingTo || []).includes(p)) continue;
        try {
          const text = '(Pehle pahunch nahi paya tha)\n\n' + mrpIssues.teamText(issue);
          const sentId =
            issue.photo && this.transport.sendImage
              ? await this.transport.sendImage(p, Buffer.from(issue.photo.b64, 'base64'), issue.photo.mime, text)
              : await this.transport.sendText(p, text);
          mrpIssues.noteMessage(sentId, issue.id);
          issue.pendingTo = issue.pendingTo.filter((x) => x !== p);
          if (!issue.pendingTo.length) delete issue.photo;
          mrpIssues.put(issue);
          n++;
          store.log(this.key, `${issue.id}: sent to ${mrpIssues.nameOf(p)} now that they wrote`);
        } catch (e) {
          store.log(this.key, `${issue.id}: could not send to ${p} again: ${String((e && e.message) || e).slice(0, 80)}`);
        }
      }
    }
    for (const issue of mrpIssues.all()) {
      if (!issue.reporterPending || issue.from !== p) continue;
      try {
        await this.transport.sendToChat(issue.chatId, mrpIssues.closedText(issue, lang.for(issue.chatId)));
        issue.reporterPending = false;
        mrpIssues.put(issue);
        n++;
      } catch (_) {
        /* tried again on their next message */
      }
    }
    return n;
  }

  // AN ACCOUNT REQUEST THAT REACHED NO APPROVER — said out loud, to the
  // admins, with the request id and the firm, so somebody can approve it by
  // hand. A customer who filled in a whole form is waiting at the other end
  // of this (1 Oct, live: GUPTA MOTOR PARTS waited two days unseen).
  async alertAccountNotSent(form, approvers) {
    const a = form.answers || {};
    const text = [
      '⚠️ *A new-account request reached NO approver* — nobody has seen it.',
      `Request: ${a.requestId}`,
      `Customer: ${a.name || '-'}${a.phone ? ' (+' + a.phone + ')' : ''}`,
      a.gst ? `GSTIN: ${a.gst}` : null,
      `Filled by: ${form.byName || 'the customer themselves'}`,
      `Tried: ${approvers.join(', ') || '(no approver configured)'}`,
      'It is kept and goes to them automatically the moment they write to the bot. Nothing is created on the portal until it is approved.',
    ]
      .filter(Boolean)
      .join('\n');
    for (const n of config.adminNumbers || []) {
      try {
        await escalation.ensureWindow(this.transport, n, 'Bot alert — details follow');
        await this.transport.sendText(n, text);
      } catch (e) {
        store.log(this.key, `account-not-sent alert to ${n} failed: ${String((e && e.message) || e).slice(0, 80)}`);
      }
    }
    store.log(this.key, `⚠️ ${a.requestId} (${a.name || '-'}) reached NO approver — admins alerted`);
  }

  // The Odoo partner the portal linked to this number's account. The portal
  // links it within seconds of creating the account, so it is asked a few
  // times before being reported missing.
  // -> { partnerId } or { partnerId: null, why }
  async odooLinkOf(phone, { tries = 4, waitMs = 5000 } = {}) {
    let why = null;
    for (let i = 0; i < tries; i++) {
      if (i) await new Promise((r) => setTimeout(r, waitMs));
      try {
        customers.forget(phone);
        const c = await portal.lookupCustomer(phone);
        const id = c && c.raw && Number(c.raw.odoo_partner_id);
        if (id > 0) return { partnerId: id };
        why = c && c.found ? 'no odoo_partner_id on the account' : 'the account is not found by its number yet';
      } catch (e) {
        why = String((e && e.message) || e).slice(0, 80);
      }
    }
    return { partnerId: null, why };
  }

  // A GSTIN that would not verify. Nothing is created and the customer is
  // not left arguing with a form — the Sales Heads are told what was tried
  // and decide whether this firm is opened by hand.
  async reviewNewCustomer(m, step, reply, t) {
    const form = step.form;
    const approvers = customerCreate.accountApprovers(form);
    if (!approvers.length) {
      store.log(this.key, `${form.answers.requestId} could not verify GST and NO approver is configured`);
      return reply(step.reply);
    }
    customerCreate.park(form);
    const text = customerCreate.summary(form, t);
    for (const phone of approvers) {
      try {
        // Outside the 24h window a plain text is silently dropped (escalation.ensureWindow).
        await escalation.ensureWindow(this.transport, phone, 'Account approval coming — details follow');
        // A shop with no board (customerCreate.boardReview): the photo the agent sent goes with it, the text as its caption.
        const photo = step.photo && this.transport.sendImage ? step.photo : null;
        const sentId = photo ? await this.transport.sendImage(phone, Buffer.from(photo.b64, 'base64'), photo.mime, text) : await this.sendForApproval(phone, text, form.answers.requestId);
        if (photo) customerCreate.noteSummary(await this.sendApprovalButtons(phone, form.answers.requestId, form.answers.name), form.answers.requestId);
        customerCreate.noteSummary(sentId, form.answers.requestId);
        deliveryWatch.track(sentId, { ref: form.answers.requestId, to: phone, requesterChat: this.isOperator(m) ? m.chatId : null });
      } catch (e) {
        // Kept the same way a finished form is, so it goes out by itself when
        // that approver next writes instead of being one unread log line.
        const why = String((e && e.message) || e).slice(0, 90);
        store.log(this.key, `⚠️ ${form.answers.requestId} (GST review): could not reach approver ${phone}: ${why}`);
        deliveryWatch.markUndelivered(form.answers.requestId, store.normPhone(phone), 'the send failed on a GST review: ' + why);
      }
    }
    store.log(this.key, `${form.answers.requestId} (GST review) sent to ${approvers.length} approver(s)`);
    return reply(step.reply);
  }

  // "OK WA-ABC123" from the Sales Head. The only path that creates an
  // account on the portal.
  async decideNewCustomer(m, decision, reply, t) {
    const req = customerCreate.parked(decision.requestId);
    if (!req) {
      return reply(t(`${decision.requestId} not found — it may already be done.`, `${decision.requestId} nahi mila — shayad pehle hi ho chuka hai.`));
    }
    const who = customerCreate.approverName(m.from);

    // THE NUMBER HAS AN ACCOUNT ALREADY (15 Oct, live: WA-MUWOHWXP, a GST
    // review from 6 Oct for 9899882991 — opened as Dinesh Motors on 9 Oct —
    // was resent daily, Arun Sir said OK, and the old form reopened in
    // Ronak's chat). Nothing is reopened or created: the request is closed
    // and the approver is told which account it is.
    // (Against the real portal only — a mock one says every number has one.)
    // (Not when this request's own try made it: that approval is carried on — 18 Nov, a restart cut one half way.)
    if (decision.yes && req.answers && req.answers.phone && !portal.isMock && !(req.createTried && req.createTried.length)) {
      const have = await require('../core/customers').resolve(store.normPhone(req.answers.phone)).catch(() => null);
      if (have && have.found && have.buyerId) {
        customerCreate.unpark(decision.requestId);
        store.log(this.key, `${decision.requestId}: +${req.answers.phone} already has an account (${have.name}, ${have.buyerId}) — request closed, nothing reopened`);
        const note = customerCreate.existingAccountNote({ ...req, id: req.id || decision.requestId }, have, m.chatId || m.from);
        if (note) {
          try {
            const id = await this.transport.sendToChat(note.to, note.text);
            this.recordOutgoing(note.to, id, note.text);
            store.log(this.key, `${decision.requestId}: ${note.to} told the account already exists`);
          } catch (e) {
            store.log(this.key, `${decision.requestId}: could not tell ${note.to}: ` + String((e && e.message) || e).slice(0, 80));
          }
        }
        return reply(t(`${decision.requestId} is closed — +${req.answers.phone} already has an account: ${have.name}. Nothing more to do.`, `${decision.requestId} band kar diya — +${req.answers.phone} ka account pehle se hai: ${have.name}. Aur kuch nahi karna.`));
      }
    }

    // A SHOP WITH NO BOARD (founder, 5 Dec; customerCreate.boardReview): OK carries the agent's form on where it
    // stopped, with no board asked; NO stops the form. Nothing is created either way here.
    if (req.answers.kind === 'board-review') {
      customerCreate.unpark(decision.requestId);
      const formChat = req.chatId || req.answers.phone;
      const firm = req.answers.name || (req.answers.phone ? '+' + req.answers.phone : decision.requestId);
      const ft = lang.for(formChat);
      const toAgent = async (text) => {
        try {
          const id = await this.transport.sendToChat(formChat, text);
          this.recordOutgoing(formChat, id, text);
        } catch (e) {
          store.log(this.key, `${decision.requestId}: could not tell ${formChat}: ${String((e && e.message) || e).slice(0, 80)}`);
        }
      };
      if (!decision.yes) {
        const why = decision.why ? ': ' + decision.why : '';
        store.log(this.key, `${decision.requestId} (no shop board) rejected by ${who} — form stopped`);
        approvalLog.record({ kind: 'account', id: decision.requestId, event: 'rejected', by: who, note: 'no shop board' + why, ...approvalLog.accountFacts(req.answers) });
        await toAgent(ft(`❌ ${firm} (${decision.requestId}) — ${who} did not OK the account without a shop board${why}. The customer form is stopped.`, `❌ ${firm} (${decision.requestId}) — ${who} ne bina board ke account ka OK nahi diya${why}. Customer form band kar diya.`));
        return reply(t('Rejected — the customer form is stopped and the agent is told.', 'Reject kar diya — customer form band, agent ko bata diya.'));
      }
      const next = customerCreate.resumeAfterBoard(req, who, ft);
      store.log(this.key, `${decision.requestId} (no shop board) OK'd by ${who}`);
      approvalLog.record({ kind: 'account', id: decision.requestId, event: 'no board OK', by: who, ...approvalLog.accountFacts(req.answers) });
      await toAgent(ft(`✅ ${who} has OK'd ${firm} without a shop board (${decision.requestId}). Let us carry on —`, `✅ ${who} ne ${firm} ka account bina board ke OK kar diya (${decision.requestId}). Form aage badhate hain —`) + (next ? '\n\n' + next : ''));
      return reply(t(`Done — ${req.byName || 'the agent'} carries on the form without a board.`, `Ho gaya — ${req.byName || 'agent'} ka form bina board ke aage badhega.`));
    }

    // A GST REVIEW, not a finished form. There is nothing to create yet:
    // yes means "let them fill the rest in without a verified GSTIN", and
    // the form reopens in the customer's chat where it stopped.
    if (req.answers.kind === 'gst-review') {
      customerCreate.unpark(decision.requestId);
      if (!decision.yes) {
        store.log(this.key, decision.requestId + ' (GST review) rejected by ' + who);
        const why = decision.why ? ': ' + decision.why : '';
        approvalLog.record({ kind: 'account', id: decision.requestId, event: 'rejected', by: who, note: 'GST review' + why, ...approvalLog.accountFacts(req.answers) });
        await this.transport.sendText(
          req.answers.phone,
          t(
            'Our team needs to check a few things before opening the account — someone will call you.',
            'Account kholne se pehle team ko kuch check karna hai — aapko call aayega.',
          ),
        );
        // THE AGENT WHO OPENED IT is told too (7 Oct, QA: only the customer was).
        if (req.byName) await this.tellAccountAgent(req, (tt) => tt(`❌ ${req.answers.name || req.answers.phone} (${decision.requestId}) — ${who} did not OK opening it without GST${why}. The customer was told we will call.`, `❌ ${req.answers.name || req.answers.phone} (${decision.requestId}) — ${who} ne bina GST ke kholne ka OK nahi diya${why}. Customer ko bata diya ki call karenge.`));
        await this.tellAccountDecision(m, `❌ ${req.answers.name || req.answers.phone} (${decision.requestId}) — GST not verified, rejected by ${who}${why}. The customer was told we will call.`, req);
        return reply(t('Rejected. The customer was told we will call.', 'Reject kar diya. Customer ko bata diya ki call karenge.'));
      }
      store.log(this.key, decision.requestId + ' (GST review) waived by ' + who);
      const first = customerCreate.resumeWithoutGst(req, t);
      // TO THE CHAT THE FORM IS OPEN IN (7 Oct, live: Arun Sir's OK on
      // Ronak's WA-MUWPYC61 sent the next question to the CUSTOMER's number;
      // Ronak, whose chat the form reopened in, heard nothing). An agent's
      // form: the agent, told who said OK and for whom. A customer's own: them.
      const formChat = req.chatId || req.answers.phone;
      const ft = lang.for(formChat);
      const firm = req.answers.name || (req.answers.phone ? '+' + req.answers.phone : decision.requestId);
      // THE AGENT GETS THE WHOLE STORY (founder, 15 Oct: "give the proper
      // details to the raunak or for any agent that this has been pending like
      // that with full detail") — which request, for which number, since when,
      // what is already filled — before the next question.
      const agentLead = () => {
        const at = typeof req.at === 'number' ? req.at : Date.parse(req.at || '');
        const days = Number.isFinite(at) ? Math.floor((Date.now() - at) / 86400000) : null;
        const when = Number.isFinite(at) ? new Date(at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: config.tz || 'Asia/Kolkata' }) : null;
        const a = req.answers || {};
        const filled = [
          ['Firm', a.name],
          ['Business type', a.businessType],
          ['Contact', a.contactPerson],
          ['Email', a.email],
          ['Address', [a.address, a.city, a.state, a.pin].filter(Boolean).join(', ')],
        ].filter(([, v]) => v);
        return [
          `✅ *${who} ne ${firm} ka account bina GST ke kholne ka OK de diya* — ${decision.requestId}`,
          '',
          `Customer number: +${String(a.phone || '').replace(/^\+/, '')}`,
          when ? `Request: ${when} ko aapne shuru ki thi${days >= 1 ? ` (${days} din pehle)` : ''}` : null,
          filled.length ? 'Abhi tak bhara hua:\n' + filled.map(([k, v]) => `• ${k}: ${v}`).join('\n') : 'Abhi tak kuch nahi bhara gaya.',
          days >= 1 ? '\nYe customer ab nahi chahiye ya account pehle se khul chuka hai, to *cancel* likhiye.' : null,
          '',
          'Form aage badhate hain —',
        ]
          .filter((x) => x !== null)
          .join('\n');
      };
      const lead = req.byName ? agentLead() : ft('Thank you for waiting. Let us carry on —', 'Intezaar ke liye shukriya. Aage badhte hain —');
      try {
        await escalation.ensureWindow(this.transport, store.normPhone(String(formChat).split('@')[0]), `${decision.requestId} — form continues`, decision.requestId).catch(() => {});
        const id = await this.transport.sendToChat(formChat, lead + '\n\n' + first);
        this.recordOutgoing(formChat, id, lead + '\n\n' + first);
      } catch (e) {
        store.log(this.key, `${decision.requestId}: could not tell ${formChat} the form is open again: ${String((e && e.message) || e).slice(0, 80)}`);
      }
      approvalLog.record({ kind: 'account', id: decision.requestId, event: 'gst waived', by: who, ...approvalLog.accountFacts(req.answers) });
      return reply(t(`Done — the form is open again without GST; ${req.byName ? req.byName : 'the customer'} has the next question.`, `Ho gaya — bina GST ke form phir se khul gaya; agla sawal ${req.byName ? req.byName : 'customer'} ko chala gaya.`));
    }

    if (!decision.yes) {
      customerCreate.unpark(decision.requestId);
      for (const r of discountSetup.forAccount(decision.requestId)) discountSetup.drop(r.id);
      // THE REASON he gave ("NO WA-… GST galat hai") goes to the agent and the log.
      const why = decision.why ? ': ' + decision.why : '';
      store.log(this.key, `${decision.requestId} rejected by ${who}${why}`);
      approvalLog.record({ kind: 'account', id: decision.requestId, event: 'rejected', by: who, ...(decision.why ? { note: decision.why } : {}), ...approvalLog.accountFacts(req.answers) });
      await escalation.ensureWindow(this.transport, req.answers.phone, 'Your account — details follow', req.answers.name || 'Account').catch(() => {});
      await this.transport.sendText(
        req.answers.phone,
        t(
          'Our team needs a little more information before opening the account — someone will call you.',
          'Account ke liye thodi aur jaankari chahiye — team aapko call karegi.',
        ),
      );
      await this.tellAccountAgent(req, (tt) => tt(`❌ The account request for ${req.answers.name || req.answers.phone} (${decision.requestId}) was not approved by ${who}${why}. The customer has been told.`, `❌ ${req.answers.name || req.answers.phone} ka account request (${decision.requestId}) ${who} ne approve nahi kiya${why}. Customer ko bata diya hai.`));
      await this.tellAccountDecision(m, `❌ New customer *${req.answers.name || req.answers.phone}* (${decision.requestId}) — rejected by ${who}${why}.${req.byName ? ' Opened by ' + req.byName + '.' : ''} The customer${req.byName ? ' and the agent have' : ' has'} been told.`, req);
      return reply(t(`Rejected. ${req.answers.name} was told.`, `Reject kar diya. ${req.answers.name} ko bata diya.`));
    }

    // THE GSTIN ASKED AGAIN, JUST BEFORE THE ACCOUNT IS MADE (founder, 19 Nov; live, RUDRANSH AUTOMOTIVE: the form's
    // check could not be made while the portal was down). Already another account's: nothing is created, the approver
    // is told whose. (Not when this request's own earlier try made it — that approval is carried on.)
    // OUR VENDOR'S GSTIN (founder, 19 Dec: PARNAMI ENTERPRISES, WA-MXPTO9LG — the GSTIN is our supplier's on the
    // portal, and five OKs each failed "already on the portal" while the bot found no such customer): said as it is,
    // and the request is no longer put in front of the approver every day until the portal team makes that vendor a
    // customer too. An OK after that creates it as usual.
    const vendorBlocked = async (name) => {
      const firm = req.answers.name || decision.requestId;
      const first = !req.vendorBlock;
      customerCreate.markDone(decision.requestId, { vendorBlock: { name: name || null, at: Date.now() } });
      store.log(this.key, `${decision.requestId}: GSTIN ${req.answers.gstNo} is our vendor ${name || ''}'s on the portal — not created`);
      if (first) {
        await this.tellAccountAgent(req, (tt) =>
          tt(
            `${firm} (${decision.requestId}) could not be opened yet: its GST ${req.answers.gstNo} is on the Dealer Portal as our vendor (supplier)${name ? ' *' + name + '*' : ''}. The portal team has to mark that vendor as a customer too; then the account is opened on the same request.`,
            `${firm} (${decision.requestId}) abhi nahi khula: iska GST ${req.answers.gstNo} Dealer Portal pe hamare vendor (supplier)${name ? ' *' + name + '*' : ''} ke naam se hai. Portal team us vendor ko customer bhi bana de, tab isi request pe account khul jayega.`,
          ),
        ).catch(() => {});
      }
      return reply(
        t(
          `${decision.requestId} was NOT created: GST ${req.answers.gstNo} is on the Dealer Portal as our vendor (supplier)${name ? ' *' + name + '*' : ''}, not as a customer — the portal allows one account per GST. Ask the portal team to mark that vendor as a customer too, then send *OK ${decision.requestId}* again. Until then it will not be sent to you every day.`,
          `${decision.requestId} nahi bana: GST ${req.answers.gstNo} Dealer Portal pe hamare vendor (supplier)${name ? ' *' + name + '*' : ''} ke naam se hai, customer ke naam se nahi — portal ek GST pe ek hi account banne deta hai. Portal team se us vendor ko customer bhi banwaiye, phir dobara *OK ${decision.requestId}* bhejiye. Tab tak ye roz dobara nahi bhejunga.`,
        ),
      );
    };
    if (decision.yes && req.answers && req.answers.gstNo && portal.gstIsVendor(req.answers.gstNo)) {
      const g = await portal.gstTakenNow(req.answers.gstNo).catch(() => ({ dup: null }));
      if (g && g.dup === true && g.vendor) return vendorBlocked(g.name);
    }
    if (decision.yes && req.answers && req.answers.gstNo && req.answers.gstVerified !== false && !(req.createTried && req.createTried.length)) {
      const g = await portal.gstTakenNow(req.answers.gstNo).catch(() => ({ dup: null }));
      if (g && g.dup === true && g.vendor) return vendorBlocked(g.name);
      if (g && g.dup === true) {
        store.log(this.key, `${decision.requestId}: GSTIN ${req.answers.gstNo} is already ${g.name || 'another account'} on the portal — not created`);
        return reply(
          t(
            `${decision.requestId} was NOT created: GST ${req.answers.gstNo} is already on the Dealer Portal as *${g.name || 'another account'}*. If this is the same firm, add this number to that account instead. Send *NO ${decision.requestId} already hai* to close it.`,
            `${decision.requestId} nahi banaya: GST ${req.answers.gstNo} pehle se Dealer Portal pe *${g.name || 'kisi aur account'}* ke naam se hai. Wahi firm hai to ye number usi account mein jodiye. Band karne ke liye *NO ${decision.requestId} already hai* bhejiye.`,
          ),
        );
      }
    }

    // The account itself. buildAccount works out the username, password,
    // branch and user type exactly as the email path does, so an account
    // opened from WhatsApp is indistinguishable from one opened from a form.
    const dataEntry = require('../core/dataEntryRequests');
    const account = dataEntry.buildAccount({ ...req.answers, kind: 'customer' });
    try {
      // A FREE USERNAME (founder, 16 Oct): the GST name stays; when its login
      // is taken, the city, the area, the contact's name or the state is added
      // — letters only. Taken ones are skipped before the create, and a
      // "username already exists" from the portal moves on to the next one.
      const baseUsername = account.username;
      {
        const tries = dataEntry.usernameCandidates(req.answers);
        // NO SECOND ACCOUNT (core/portalQueue): a login this request tried before
        // and that is taken now was made by that try, its answer lost.
        let made = null;
        for (const u of req.createTried || []) if (await portal.usernameTaken(u).catch(() => false)) made = u;
        // ...and asked by the customer's NUMBER too: the list of logins can be hours old (18 Dec, WA-MXRI18YG: the first
        // OK made delta_industries and its answer was lost; the second was told its email was "another account's").
        const triedBefore = new Set((req.createTried || []).map((u) => String(u).toLowerCase()));
        const numberTaken = async () => {
          const d = await portal.findDuplicate({ phone: store.normPhone(req.answers.phone).slice(-10) }).catch(() => null);
          return d ? d.dup : null;
        };
        let onNumber = null;
        if (!made && triedBefore.size) {
          onNumber = await numberTaken();
          if (onNumber === true) made = req.createTried[req.createTried.length - 1];
        }
        let i = 0;
        while (!made && i < tries.length - 1 && (await portal.usernameTaken(tries[i]))) i++;
        for (;;) {
          if (made) {
            account.username = made;
            store.log(this.key, `${decision.requestId}: ${made} is already on the portal from an earlier try — not created again`);
            break;
          }
          account.username = tries[i] || account.username;
          req.createTried = [...new Set([...(req.createTried || []), account.username])];
          store.save();
          try {
            await portal.createCustomer(account);
            break;
          } catch (err) {
            // No answer in time: it may have been made all the same. Looked up before anyone is told it failed.
            if (/abort|timeout/i.test(String((err && err.message) || err)) && (await numberTaken()) === true) {
              store.log(this.key, `${decision.requestId}: no answer to the create, but ${account.username} is on the portal — carried on`);
              break;
            }
            // "Username or email already exists": the EMAIL is looked at first — five usernames tried against a taken
            // email all fail the same way (18 Nov, live, WA-MWLVXYJA, purchase@cartrends.in).
            if (/email[^"]*already exists|or email/i.test(String((err && err.message) || err)) && account.email) {
              const dup = await portal.findDuplicate({ email: account.email }).catch(() => null);
              if (dup && dup.dup === true) {
                const login = String(dup.login || '').toLowerCase();
                // This request's own earlier try holds it: that account is this one.
                if (login && triedBefore.has(login) && onNumber !== false) {
                  account.username = dup.login;
                  store.log(this.key, `${decision.requestId}: ${dup.login} holds the email — made by an earlier try, carried on`);
                  break;
                }
                // The same firm's own account (founder, 18 Dec): no other email is asked, the request is closed.
                if (login && login === String(baseUsername || '').toLowerCase()) throw Object.assign(new Error(`FIRM_EXISTS ${dup.login}`), { login: dup.login });
                throw new Error(`EMAIL_TAKEN ${account.email}`);
              }
            }
            // A FIRM NAME ANOTHER CUSTOMER ALREADY HAS (founder, 20 Nov: "if same firm name come then add _single digit
            // number like in this case_2"; live: WA-MWOV6P57 RAJ MOTORS — "Name already exists", and Prateek Sir was told
            // the customer was already on the portal). The same account is made as "RAJ MOTORS_2", then _3 … _9.
            if (/name already exists/i.test(String((err && err.message) || err)) && !/user ?name|email/i.test(String((err && err.message) || err))) {
              const base = account.baseName || account.name;
              const n = account.baseName ? Number(String(account.name).slice(base.length + 1)) + 1 : 2;
              if (n > 9) throw err;
              account.baseName = base;
              account.name = `${base}_${n}`;
              req.portalName = account.name;
              store.save();
              store.log(this.key, `${decision.requestId}: firm name "${n === 2 ? base : base + '_' + (n - 1)}" is taken on the portal — trying "${account.name}"`);
              continue;
            }
            const taken = /username[^"]*already exists/i.test(String((err && err.message) || err)) && i < tries.length - 1;
            if (!taken) throw err;
            store.log(this.key, `${decision.requestId}: username ${account.username} taken on the portal — trying ${tries[i + 1]}`);
            i++;
          }
        }
        if (account.username !== baseUsername) store.log(this.key, `${decision.requestId}: ${baseUsername} was taken — created as ${account.username}`);
      }
      // The request stays until the approval is finished (below): an OK again after a restart carries on (18 Nov).
      {
        const others = customerCreate.unparkOthersFor(req.answers.phone, decision.requestId);
        if (others.length) store.log(this.key, `${decision.requestId}: other open request(s) for +${req.answers.phone} closed: ${others.join(', ')}`);
      }
      customers.forget(req.answers.phone); // so the next order resolves the NEW account
      store.log(this.key, `${decision.requestId} approved by ${who} — created ${account.username}`);

      await escalation.ensureWindow(this.transport, req.answers.phone, 'Your account — details follow', req.answers.name || 'Account').catch(() => {});
      // THE ACCOUNT IS OPEN, WITH THEIR NAME — NOTHING ELSE (founder, 15 Oct:
      // "customer only get notification about the account creation with their
      // name nothing else"; never the credit limit or collection days).
      if (!req.customerTold) {
        // Always in Hinglish (founder, 15 Oct: "dont send english").
        const who = req.answers.contactPerson ? req.answers.contactPerson + ' ji' : req.answers.name ? req.answers.name + ' ji' : 'ji';
        const firm = req.answers.name && req.answers.name !== req.answers.contactPerson ? req.answers.name + ' ka account' : 'aapka account';
        await this.transport.sendText(
          req.answers.phone,
          `Namaste ${who}, Cartrends pe ${firm} khul gaya hai. Ab aap jab chahein order kar sakte hain — bas part number aur quantity yahin bhej dijiye, hum turant check karke bata denge. Dhanyawaad!`,
        );
        req.customerTold = Date.now();
        customerCreate.markDone(decision.requestId, { customerTold: req.customerTold });
      }
      // THE NEW CUSTOMER'S DETAILS to Tez Expert (founder, 29 Sep: Alam ji
      // and Shubham Kumar - config.creation.accountCreatedTeam).
      await this.tellAccountCreatedTeam(req, account, who).catch((e) => store.log(this.key, 'account-created notice failed: ' + String((e && e.message) || e).slice(0, 80)));
      // The agent's discount rules, now that there is an account to hang
      // them on: those already approved are created; the rest are created
      // when their own OK comes.
      const waiting = discountSetup.forAccount(decision.requestId);
      // The agent who opened it hears it too - with the rules below when
      // there are some, on its own otherwise.
      if (!waiting.length && !req.agentTold) {
        customerCreate.markDone(decision.requestId, { agentTold: Date.now() });
        await this.tellAccountAgent(req, (tt) => tt(`✅ ${req.answers.name || req.answers.phone}'s account is open (${account.username}) — approved by ${who}. The customer has been told.`, `✅ ${req.answers.name || req.answers.phone} ka account khul gaya (${account.username}) — ${who} ne approve kiya. Customer ko bata diya hai.`));
      }
      if (waiting.length) {
        const lines = [];
        for (const r of waiting) {
          if (r.status !== 'approved') {
            lines.push(`⏳ ${r.rule.ruleName} — ${t('waiting for its own approval', 'approval ka wait')} (${r.id})`);
            continue;
          }
          const made = await this.createDiscountFor(r);
          if (made.ok) discountSetup.drop(r.id);
          lines.push(
            !made.ok
              ? `⚠️ ${made.name} — ${made.why}`
              : made.live
                ? '✅ ' + made.name
                : `📨 ${made.name} — ${t('on the Dealer Portal for a Super Admin to approve', 'Dealer Portal pe Super Admin ke approval ke liye')} (rule #${made.ruleId})`,
          );
        }
        try {
          await this.transport.sendToChat(req.chatId, t(`${req.answers.name} is approved. Discount rules:\n${lines.join('\n')}`, `${req.answers.name} approve ho gaya. Discount rules:\n${lines.join('\n')}`));
        } catch (e) {
          /* the rules exist either way */
        }
      }
      // The older "account ban gaya" list, only when nobody is set to hear of
      // customer decisions: those go ONLY to Prateek Sir, the agent and the
      // customer now (founder, 29 Sep; tellAccountDecision below).
      const oldNotify = Object.keys(customerCreate.accountRoute(req).notify || {}).length ? [] : Object.keys(config.creation.notify);
      for (const phone of oldNotify) {
        if (store.normPhone(phone) === store.normPhone(m.from)) continue;
        try {
          await this.transport.sendText(phone, `${req.answers.name} ka account ban gaya (${account.username}) — ${who} ne approve kiya.`);
        } catch (e) {
          /* a notification nobody received must not fail the creation */
        }
      }
      // ON ODOO TOO. The portal creates the Odoo partner itself when it opens
      // an account (MIYA JI MOTORS: partner 51815, six seconds before the
      // account; SHREE SHYAM ENTERPRISES: 51818). An account with no partner
      // can take orders that never become an Odoo SO, so it is checked here
      // and the Sales Head is told plainly if it is missing.
      let odoo = await this.odooLinkOf(req.answers.phone);
      // The portal did not make it: the bot makes it — or finds the one that
      // is already there by GSTIN or phone — and asks the portal again, which
      // links a partner it can match on its own.
      if (!odoo.partnerId) {
        try {
          const made = await require('../integrations/odoo').ensurePartner(account);
          store.log(this.key, `${decision.requestId}: Odoo partner ${made.id} ${made.created ? 'created by the bot' : 'found by ' + made.matchedBy}`);
          const again = await this.odooLinkOf(req.answers.phone, { tries: 3 });
          odoo = again.partnerId
            ? again
            : { partnerId: null, made: made.id, why: `created on Odoo as partner ${made.id}, but the portal has not linked it to the account yet` };
        } catch (e) {
          odoo.why = 'Odoo: ' + String((e && e.message) || e).slice(0, 80);
        }
      }
      const odooNote = odoo.partnerId
        ? t(` On Odoo as partner ${odoo.partnerId}.`, ` Odoo pe bhi hai (partner ${odoo.partnerId}).`)
        : t(
            `\n⚠️ Not on Odoo yet — the portal has not linked an Odoo customer to it${odoo.why ? ` (${odoo.why})` : ''}. Orders will not reach Odoo until it is linked.`,
            `\n⚠️ Odoo pe abhi nahi hai — portal ne Odoo customer link nahi kiya${odoo.why ? ` (${odoo.why})` : ''}. Link hone tak order Odoo tak nahi jayenge.`,
          );
      store.log(this.key, `${decision.requestId}: Odoo ${odoo.partnerId ? 'partner ' + odoo.partnerId : 'NOT linked' + (odoo.why ? ' — ' + odoo.why : '')}`);
      // HOME BRANCH, from the location (founder, 25 Sep): Rajasthan ->
      // Mansarovar, anywhere else -> Bijwasan. The account was opened with it;
      // checked on the portal and set there if it did not take.
      let branchNote = '';
      try {
        const want = account.branchId || dataEntry.branchFor(req.answers);
        const created = (await portal.searchAccounts(req.answers.name).catch(() => [])).find((r) => String(r.phone || '').slice(-10) === String(req.answers.phone || '').slice(-10));
        if (created && want) {
          let now = await portal.homeBranchOf(created.id, created.name).catch(() => null);
          if (now && now.id !== Number(want)) {
            const fixed = await portal.setHomeBranch(created.id, created.name, want).catch(() => null);
            now = (fixed && fixed.now) || now;
          }
          branchNote = t(` Home branch: ${dataEntry.branchName(now ? now.id : want)}.`, ` Home branch: ${dataEntry.branchName(now ? now.id : want)}.`);
        }
        // THE AGENT WHO OPENED IT is its agent on the portal too
        // (dealerPortal.setAgentGroup): without the group it shows "Agent: —"
        // and is missing from the agent's reports.
        // Refused by the portal today: kept and tried again (core/agentGroups).
        // ITS WHATSAPP GROUP (core/customerGroup, founder, 28 Oct): "<Firm> X
        // Cartrends" with the customer, their POC and our staff, and the invite
        // link to each. In the background — the account is open either way.
        if (created) {
          const firm = created.name || req.answers.name;
          require('../core/customerGroup')
            .create(this, { accountId: created.id, firm, answers: req.answers, branchId: want, askedBy: req.chatId && String(req.chatId).replace(/\D/g, '').slice(-10) !== String(req.answers.phone || '').replace(/\D/g, '').slice(-10) ? req.chatId : null })
            .then((g) => {
              if (!g || g.skipped) return;
              if (g.waiting) return this.tellAccountAgent(req, (tt) => tt(`⏳ The WhatsApp group for ${firm} will be made by itself — WhatsApp has stopped new groups for now. I will tell you here when it is ready.`, `⏳ ${firm} ka WhatsApp group khud ban jayega — WhatsApp ne abhi naye group rok diye hain. Bante hi yahan bata dunga.`));
              if (g.failed && !g.groupId) return this.tellAccountAgent(req, (tt) => tt(`⚠️ The WhatsApp group for ${firm} could not be made — please make it by hand.`, `⚠️ ${firm} ka WhatsApp group nahi ban paya — haath se bana dijiye.`));
              const missed = (g.failed || []).length ? ` (${g.failed.length} number(s) could not be sent the link: ${g.failed.map((p) => '+' + p).join(', ')})` : '';
              return this.tellAccountAgent(req, (tt) => tt(`👥 WhatsApp group *${g.name}* made — the invite link went to the customer, their POC and the staff${missed}.\n${g.link || ''}`, `👥 WhatsApp group *${g.name}* ban gaya — invite link customer, POC aur staff ko bhej diya${missed}.\n${g.link || ''}`));
            })
            .catch((e) => store.log(this.key, `${decision.requestId}: customer group: ${String((e && e.message) || e).slice(0, 100)}`));
        }
        if (created && req.answers.createdByName && req.answers.createdByPhone)
          await require('../core/agentGroups')
            .assign(created.id, created.name, req.answers.createdByName, req.answers.createdByPhone)
            .catch((e) => store.log(this.key, `${decision.requestId}: agent group not set: ${String((e && e.message) || e).slice(0, 80)}`));
      } catch (e) {
        store.log(this.key, `${decision.requestId}: home branch not checked: ${String((e && e.message) || e).slice(0, 80)}`);
      }
      approvalLog.record({ kind: 'account', id: decision.requestId, event: 'approved', by: who, username: account.username, odooPartner: odoo.partnerId || null, ...approvalLog.accountFacts(req.answers) });
      // THE FULL "NEW CUSTOMER CREATED" CARD, as Tez Expert gets it but without the ERP heading and "done" line
      // (founder, 17 Nov; before: a short "✅ New customer:" summary, 6 Oct).
      {
        const a = req.answers;
        await this.tellAccountDecision(
          m,
          accountCreatedText({ requestId: decision.requestId, ...a }, account.username, req.byName || a.createdByName || (req.forSomeoneElse ? 'sales team' : 'the customer'), who, { tez: false }),
          req,
        );
      }
      customerCreate.unpark(decision.requestId);
      const userNote = account.username !== baseUsername ? t(` The username ${baseUsername} was already someone else's, so ${account.username} was used.`, ` Username ${baseUsername} pehle se kisi aur ke paas tha, isliye ${account.username} rakha.`) : '';
      // Made under another name because the firm name was taken: the approver is told the name it has on the portal.
      const nameNote = req.portalName && req.portalName !== req.answers.name ? t(`
The name "${req.answers.name}" was already another customer's on the portal, so it is "${req.portalName}".`, `
"${req.answers.name}" naam portal pe pehle se kisi aur customer ka tha, isliye account "${req.portalName}" naam se bana hai.`) : '';
      return reply(t(`Done — ${req.answers.name} is open (${account.username}).`, `Ho gaya — ${req.answers.name} ka account khul gaya (${account.username}).`) + nameNote + userNote + branchNote + odooNote);
    } catch (e) {
      // The request STAYS parked: a failed create is worth another try, and
      // losing the form would mean asking the customer everything again.
      const why = String((e && e.message) || e).slice(0, 160);
      store.log(this.key, `${decision.requestId} create FAILED: ${why}`);
      // THE PORTAL IS DOWN: the approval waits in the queue and is run again
      // when it answers (core/portalQueue) — said in plain words.
      if (e && e.portalDown) {
        if (m._fromQueue) throw e;
        require('../core/portalQueue').add({ kind: 'accountCreate', key: 'create:' + decision.requestId, chatId: m.chatId, label: decision.requestId, data: { from: m.from, decision, name: req.answers.name || null } });
        // The portal answers everything else: it is this request, not the portal.
        if (await require('../core/portalQueue')._portalUp()) {
          return reply(t(`The Dealer Portal did not create ${req.answers.name || decision.requestId} just now. Your approval is saved — I will try again in a few minutes, and if it still does not go through the admins will be told to check its details.`, `Dealer Portal ne abhi ${req.answers.name || decision.requestId} ka account nahi banaya. Aapka approval save hai — thodi der mein dobara try karunga; phir bhi na bana to admin ko details check karne ke liye bata dunga.`));
        }
        return reply(t(`The Dealer Portal is not answering right now, so ${req.answers.name || decision.requestId} is not created yet. Your approval is saved — it will be created by itself as soon as the portal is back, and you will be told here.`, `Dealer Portal abhi jawab nahi de raha, isliye ${req.answers.name || decision.requestId} abhi nahi bana. Aapka approval save hai — portal chalte hi apne aap ban jayega aur yahin bata dunga.`));
      }
      // "GST Number already exists" and the GSTIN is our vendor's: said so (above), not "it is already on the portal".
      if (/GST Number already exists/i.test(why) && req.answers && req.answers.gstNo) {
        const g = await portal.gstTakenNow(req.answers.gstNo).catch(() => ({ dup: null }));
        if (g && g.dup === true && g.vendor) return vendorBlocked(g.name);
      }
      // THE FIRM ALREADY HAS AN ACCOUNT with this email (founder, 18 Dec): said so, and the request closed.
      if (/^FIRM_EXISTS/.test(why)) {
        const firm = req.answers.name || decision.requestId;
        customerCreate.unpark(decision.requestId);
        customers.forget(req.answers.phone);
        await this.tellAccountAgent(req, (tt) => tt(`${firm} (${decision.requestId}) already has an account on the Dealer Portal with the email ${req.answers.email} (login ${e.login}). No new account was made; order on that one. If +${req.answers.phone} is a new number, it has to be added to that account.`, `${firm} (${decision.requestId}) ka account pehle se Dealer Portal pe hai, isi email ${req.answers.email} se (login ${e.login}). Naya account nahi bana; order usi account pe kijiye. +${req.answers.phone} naya number hai to use usi account mein judwana hoga.`));
        return reply(t(`${firm} already has an account on the Dealer Portal (login ${e.login}) with the same email, so no new one was made. ${decision.requestId} is closed.`, `${firm} ka account pehle se Dealer Portal pe hai (login ${e.login}, yahi email), isliye naya nahi banaya. ${decision.requestId} band kar diya.`));
      }
      // ANOTHER ACCOUNT'S EMAIL (19 Nov, WA-MWNI9YCK): the one who filled the form is asked for the customer's own;
      // with it the account is made on this OK (customerCreate.onEmailFixed) — nobody edits it on the dashboard.
      if (/EMAIL_TAKEN/.test(why) && !m._emailFix) {
        const askedIn = customerCreate.askNewEmail(decision.requestId, { by: who, from: m.from, approverChat: m.chatId, decision });
        if (askedIn) {
          const firm = req.answers.name || decision.requestId;
          const was = req.answers.email || '';
          const ft = lang.for(askedIn);
          const ask = ft(
            `⚠️ *${firm}* (${decision.requestId}) — ${who} approved it, but ${was} is already on another account on our portal, so the account could not be opened.

Please send the customer's own email — the account opens as soon as you do.`,
            `⚠️ *${firm}* (${decision.requestId}) — ${who} ne approve kar diya, par ${was} pehle se portal pe kisi aur account ka email hai, isliye account nahi khula.

Customer ka apna email bhejiye — bhejte hi account khul jayega.`,
          );
          try {
            await escalation.ensureWindow(this.transport, store.normPhone(String(askedIn).split('@')[0]), `${decision.requestId} — email needed`, decision.requestId).catch(() => {});
            const id = await this.transport.sendToChat(askedIn, ask);
            this.recordOutgoing(askedIn, id, ask);
          } catch (e2) {
            store.log(this.key, `${decision.requestId}: could not ask ${askedIn} for another email: ${String((e2 && e2.message) || e2).slice(0, 80)}`);
          }
          const toWhom = req.byName || 'the customer';
          return reply(t(`${was} is already another account's email on the portal, so ${firm} is not open yet. ${toWhom} has been asked for the customer's own email — the account opens on your OK as soon as it comes.`, `${was} pehle se portal pe kisi aur account ka email hai, isliye ${firm} abhi nahi khula. ${toWhom} se customer ka apna email maanga hai — aate hi aapke OK pe account khul jayega.`));
        }
      }
      const pw = require('../core/portalWhy').portalWhy(e);
      return reply(t(`Could not create it: ${pw.en}.\nThe request is still here — try *OK ${decision.requestId}* again.`, `Nahi ban paya: ${pw.hi}.\nRequest abhi bhi hai — dobara *OK ${decision.requestId}* bhejiye.`));
    }
  }

  // A NEW CUSTOMER APPROVED OR REJECTED (founder, 29 Sep): Prateek Sir is told
  // (config.creation.accountDecisionNotify), besides the agent and the
  // customer - never the one who decided.
  // Who is told: the request's notify list on the dashboard (core/approvalRoutes, Customer creation).
  async tellAccountDecision(m, text, req = null) {
    for (const phone of Object.keys(customerCreate.accountRoute(req).notify || {})) {
      if (store.normPhone(phone) === store.normPhone(m.from)) continue;
      try {
        await escalation.ensureWindow(this.transport, phone, 'New customer decided — details follow').catch(() => {});
        await this.transport.sendText(phone, text);
      } catch (e) {
        store.log(this.key, `could not tell ${phone} of the customer decision: ${String((e && e.message) || e).slice(0, 80)}`);
      }
    }
  }

  // An approver's words on a request that are not OK or NO. "Already has an
  // account" closes it and tells the customer to carry on ordering; anything
  // else is NOT passed to the customer (it may be meant for the desk, not for
  // them) and the approver is asked for the answer that does something.
  async noteOnNewCustomer(m, requestId, text, reply, t) {
    const req = customerCreate.parked(requestId);
    if (!req) {
      return reply(t(`${requestId} is no longer pending — it may already be done.`, `${requestId} ab pending nahi hai — shayad pehle hi ho chuka hai.`));
    }
    const who = customerCreate.approverName(m.from);
    const firm = req.answers.name || req.answers.phone;

    if (customerCreate.saysAlreadyExists(text)) {
      customerCreate.unpark(requestId);
      customers.forget(req.answers.phone); // the next order looks the account up afresh
      store.log(this.key, `${requestId} closed by ${who}: account already exists ("${text.slice(0, 80)}")`);
      await this.transport.sendText(
        req.answers.phone,
        t(
          'Good news — you already have an account with us, so no new one is needed. Send the part number and quantity and I will place the order.',
          'Aapka account pehle se bana hua hai sir — naya banane ki zaroorat nahi. Part number aur quantity bhejiye, order laga deta hoon.',
        ),
      );
      for (const phone of customerCreate.accountApprovers(req)) {
        if (store.normPhone(phone) === store.normPhone(m.from)) continue;
        try {
          await this.transport.sendText(phone, `${requestId} (${firm}) band — ${who}: account pehle se hai.`);
        } catch (e) {
          /* the other approver missing this must not undo the close */
        }
      }
      return reply(
        t(
          `Closed ${requestId} — ${firm} was told they already have an account.`,
          `${requestId} band kar diya — ${firm} ko bata diya ki account pehle se hai.`,
        ),
      );
    }

    store.log(this.key, `${who} wrote on ${requestId} without a decision: "${text.slice(0, 80)}"`);

    // THE SECOND NUDGE DROPS THE BOLD.
    //
    // 24 Sep: the first nudge asked for "*OK WA-MUF9D6Q6*". He copied what he
    // was shown — which is what anybody does — and copying bold text brings
    // the asterisks with it. The reply was refused, so the same bolded nudge
    // went again, and he copied it again. Three rounds, nine minutes, a
    // customer's account unopened, over punctuation the bot had added itself.
    //
    // The parser now strips the markup (core/waText), so that loop cannot
    // recur. This is the other half: once asking nicely has failed once, show
    // the command as PLAIN TEXT, with nothing in it that can be copied wrong.
    //
    // The count lives on the parked request and is written through, so it
    // survives a restart — otherwise the third message after a deploy would
    // be the bolded one again.
    const nudges = customerCreate.noteNudge(requestId);

    if (nudges <= 1) {
      return reply(
        t(
          `${requestId} (${firm}) is still waiting. Reply *OK ${requestId}* to create, *NO ${requestId}* to reject, or "already hai" if they have an account.`,
          `${requestId} (${firm}) abhi pending hai. Banane ke liye *OK ${requestId}*, reject ke liye *NO ${requestId}*, ya account pehle se hai to "already hai" likhiye.`,
        ),
      );
    }

    // Plain. No asterisks, no underscores, nothing WhatsApp will render —
    // so whatever comes back is exactly what was shown.
    return reply(
      t(
        `${requestId} (${firm}) is still waiting.\n\nCopy one of these exactly:\n\nOK ${requestId}\nNO ${requestId}\n\nOr say "already hai" if they already have an account.`,
        `${requestId} (${firm}) abhi pending hai.\n\nInme se ek exactly copy kar dijiye:\n\nOK ${requestId}\nNO ${requestId}\n\nYa "already hai" likhiye agar account pehle se hai.`,
      ),
    );
  }

  // Several parts fit what they asked the price of: the Dzire has had four
  // front bumpers. Show the first few - in stock first - each with its price,
  // and let them pick by number, part number, or by saying which car ("2nd
  // gen", "2019"). A question with no prices ("Kaunsa? Front Side / Front")
  // answers nothing they asked.
  async offerPriced(m, state, top, total, reply, t, limit = 5) {
    const shown = top.slice(0, limit);
    const onBehalf = route.onBehalfOf(m);
    const rateCtx = onBehalf || (await customers.resolve(m.from).catch(() => null));
    const priced = await rates.prices(shown.map((x) => x.partNo), { ctx: rateCtx && rateCtx.found ? rateCtx : null });
    // The car and fitment, not the part name they already said: the name is
    // "Bumper| Front Side | Swift 2nd Gen / Dzire 2nd Gen | Petrol / Diesel".
    const fits = (name) => {
      const segs = String(name || '').split('|').map((s) => s.trim()).filter(Boolean);
      return (segs.length > 1 ? segs.slice(1) : segs).join(' · ');
    };
    const lines = shown.map((x, i) => {
      const p = priced.get(rates.norm(x.partNo));
      const stock = x.available > 0 ? t('in stock', 'stock hai') : t('on order', 'order pe');
      return `${i + 1}. ${x.partNo} — ${fits(x.name)}\n    ${p ? rates.priceText(p, t) + ' · ' : ''}${stock}`;
    });
    askQty.clear(m.chatId);
    askQty.forget(m.chatId);
    rateOptions.set(m.chatId, {
      base: state.base,
      parts: shown.map((x) => {
        const p = priced.get(rates.norm(x.partNo));
        return { partNo: x.partNo, name: x.name, price: p ? rates.priceText(p, t) : null, key: x.key || null };
      }),
      at: Date.now(),
    });
    // Kept too, so "2nd gen" narrows the same search instead of starting over.
    clarify.offer(m.chatId, state, top);
    const more = total > shown.length ? t(` (${total} fit - the first ${shown.length})`, ` (${total} milte hain - pehle ${shown.length})`) : '';
    return reply(
      `${state.base}${more}:\n\n${lines.join('\n')}\n\n` +
        t('Which one? Send the number - or the model / year of the car.', 'Kaunsa chahiye? Number bhejiye - ya gaadi ka model / saal bata dijiye.'),
    );
  }

  // A part they asked the price of, found by name: what it is, whether we
  // have it, their rate, and "how many?" - so the next message is the order.
  // A rate the portal and Odoo both lack still goes to a person.
  async quoteForOrder(m, found, reply, t) {
    rateOptions.delete(m.chatId);
    const partNos = [...new Set(found.map((f) => f.partNo))];
    const resolved = await availability.resolve(partNos.map((p) => ({ item: p, qty: 1 }))).catch(() => []);
    if (resolved.length) {
      inquiries.recordMany(resolved, { customer: m.from, chatId: m.chatId });
      focus.remember(m.chatId, resolved);
    }
    const onBehalf = route.onBehalfOf(m);
    const rateCtx = onBehalf || (await customers.resolve(m.from).catch(() => null));
    const acct = onBehalf ? { name: onBehalf.name } : await require('../core/customerLookup').ownRow(m.from).catch(() => null);
    const cart = orders.findDraft(m.chatId);
    const quoted = await rates
      .quote(partNos, {
        name: acct && acct.name,
        ctx: rateCtx && rateCtx.found ? rateCtx : null,
        lines: onBehalf ? [] : (cart && cart.lines) || [],
        label: onBehalf ? onBehalf.name : null,
      }, t)
      .catch((e) => {
        store.log(this.key, 'rate quote failed: ' + String((e && e.message) || e).slice(0, 110));
        return null;
      });

    for (const f of found) {
      if (f.name) continue;
      const r = await availability.byName(f.partNo).catch(() => null);
      const hit = ((r && r.top) || []).find((x) => rates.norm(x.partNo) === rates.norm(f.partNo));
      if (hit) f.name = hit.name;
    }
    const what = found.filter((f) => f.name).map((f) => `${f.partNo} — ${f.name}`).join('\n');
    const stock = resolved.map((l) => availability.describe(l, m.chatId)).join('\n');
    askQty.ask(m.chatId, partNos.map((p) => ({ item: p })));

    let price = quoted;
    // The price we showed in the list a minute ago still stands. 22 Sep: the
    // portal timed out once on the pick, and the customer who had just read
    // "MRP ₹2,650" was told the rate would follow.
    if (!quoted && found.every((f) => f.price)) {
      price = found.map((f) => `${f.partNo} - ${f.price}`).join('\n');
    } else if (!quoted) {
      await escalation.create(this, {
        chatId: m.chatId,
        customerPhone: m.from,
        customerMessageId: m.id || null,
        item: partNos.join(', '),
        qty: 1,
        kind: 'inquiry',
        reason: 'RATE',
      });
      price = t('Rate: confirming it, will send shortly.', 'Rate: confirm karke abhi bhejta hoon.');
    } else {
      store.upsertCustomer(m.from);
    }
    store.log(this.key, `rate: quoted ${partNos.join(', ')} by name${quoted ? '' : price !== quoted && found.every((f) => f.price) ? ' (price from the list)' : ' (no price found - asked a person)'}`);
    return reply(
      [what, price, stock ? 'Stock: ' + stock : null, t('How many do you need?', 'Kitne piece chahiye?')]
        .filter(Boolean)
        .join('\n\n'),
    );
  }

  // ---- discount rules (core/discountSetup) ----
  //
  // Set up by the agent for a new account, or changed for one that exists -
  // and in every case approved by the Sales Head ("OK DSC-…") before the
  // portal is touched (founder, 22 Sep). A part-wise rule is set in %, like
  // a brand rule (founder, 29 Sep - no longer by the lowest sale price): the
  // portal's MRP is shown, the % is asked, and the price it sells at is shown.
  // STAFF, NOT CUSTOMERS. Admins, the helper and the voice helper, the
  // Sales Heads who approve accounts, the account-opening team, salesmen, the
  // sales team who ask on a customer's behalf. Their messages are commands to
  // the staff tooling; everyone else is a customer, and talks to the agent.
  isOperator(m) {
    const p = store.normPhone(m.from);
    if (!p) return false;
    return Boolean(
      route.isStaff(p) ||
        (config.salesTeamNumbers || []).includes(p) ||
        (config.inquiryOnlyNumbers || []).includes(p) ||
        salesOrder.isSalesPerson(p) ||
        customerCreate.isApprover(p) ||
        Object.keys((config.creation && config.creation.discountApprovers) || {})
          .map((x) => store.normPhone(x))
          .includes(p) ||
        lossBilling.isApprover(p) ||
        payments.isAccountant(p) ||
        // A TEZ EXPERT IS STAFF (6 Oct, live: Shubham Kumar's number is also the
        // portal's "Customer Testing" account, so he was answered as a customer
        // and every message the model could not answer went to Prateek Sir).
        Object.keys(require('../core/approvalRoutes').tezTeam()).map((x) => store.normPhone(x)).includes(p) ||
        customerCreate.agentName(p),
    );
  }

  // A CUSTOMER'S MESSAGE, start to finish. Read whatever came with it —
  // photo, document, voice note — into facts (pipeline/media.readForAgent,
  // which answers nothing), and give the whole thing to the agent.
  async answerCustomer(m, reply, t) {
    const formTook = await this.answerFormMedia(m, reply, t);
    if (formTook !== null) return formTook;
    const read = await readForAgent(this, m);
    let text = String(read.text || '').trim();
    // "26300_02752 40 pcs", "16510m68k10.48 pcs" — straightened out the same
    // way it always was, so the part-number tools read the same thing.
    if (text) text = ai.normalizeOrderText(text);
    if (!text && !read.attachment && !incoming.isEvent(m)) return false;

    // SEVERAL PHOTOS ARE ONE MESSAGE (29 Sep, live: four screenshots of one
    // order list got four replies, one of them only "senior se confirm karke
    // batata hoon"). A photo is read at once but answered only when no more
    // come for PHOTO_ALBUM_WAIT_MS (8 s) - then all of them together, in one reply.
    const att = read.attachment;
    // A PHOTO OF OUR OWN BILL from a customer (core/billReturns.fromPhoto, 7 Dec — Goel Auto Spares): a return written
    // on it goes to the returns people; a bill with nothing written is asked about. Never read as a new order.
    if (att && att.kind === 'photo' && att.docType === 'invoice' && m.mediaBase64 && !(this.isOperator(m) || salesOrder.isSalesPerson(m.from) || customerCreate.agentName(m.from))) {
      const bill = await require('../core/billReturns')
        .fromPhoto(this, { buffer: Buffer.from(m.mediaBase64, 'base64'), mime: m.mediaMime, chatId: m.chatId, caption: m.body }, t)
        .catch((e) => (store.log(this.key, `${m.chatId}: bill photo not checked for a return: ${String((e && e.message) || e).slice(0, 100)}`), null));
      if (bill && bill.reply) {
        if (albums.has(m.chatId)) await this.flushAlbum(m.chatId);
        return reply(bill.reply);
      }
    }
    if (att && att.kind === 'photo' && !att.forForm && albumWaitMs() > 0) return this.collectPhoto(m, text, att, reply, t);
    // Anything else while photos are being collected: they are answered first,
    // so nothing is answered out of order.
    if (albums.has(m.chatId)) await this.flushAlbum(m.chatId);
    return this.answerRead(m, text, att, reply, t);
  }

  // AN OPEN ACCOUNT FORM TAKES ITS PHOTO AND PIN DIRECTLY — never through the
  // model. 1 Oct, live (Gupta Motor Parts, 919039686814): the form asked for
  // the shop photo, the customer sent two GPS-stamped shop fronts, and the
  // agent called identify_part_from_photo on both — they went to the
  // specialist as parts, the form never finished, nothing reached the Sales
  // Head, and the agent then told the customer a made-up request id was
  // "with the Sales Head". Which tool a picture goes to is not the model's
  // call while a form is waiting for one.
  //   * a photo or a pin at the photo / location / GST step: the form's own
  //     answer (it checks the shop, reads the GPS stamp, reads a GST
  //     certificate);
  //   * a shop-front photo at any other step: kept as the shop photo now, and
  //     the question they are on is asked again;
  //   * something WhatsApp could not show us: the same question again —
  //     never a person (it was escalation #99 that day).
  // Anything else, and anything the form says is not its answer, goes on to
  // the agent exactly as before (null).
  async answerFormMedia(m, reply, t) {
    const field = customerCreate.waitingFor(m.chatId);
    const image = Boolean(m.mediaBase64 && /^image\//.test(m.mediaMime || ''));
    if (!field) {
      // The form is filed and with the Sales Head; one more shop front sent
      // after it is still not a part. Looked at only for a chat with a request
      // from the last day, and only a shop is answered here.
      const filed = image && customerCreate.parkedFor(m.chatId);
      if (!filed || Date.now() - (filed.at || 0) > 24 * 60 * 60 * 1000) return null;
      const look = await require('../core/ai').readShopPhoto(m.mediaBase64, m.mediaMime).catch(() => null);
      if (!look || !look.isShop) return null;
      store.log(this.key, `${m.chatId}: a shop photo after ${filed.requestId} was filed - not read as a part`);
      return reply(
        t(
          `We already have your shop photo, thank you. Your account request (${filed.requestId}) is with our Sales Head; you will hear as soon as it is open.`,
          `Shop ki photo hamare paas aa chuki hai, shukriya. Aapki account request (${filed.requestId}) Sales Head ke paas hai — account khulte hi bata dunga.`,
        ),
      );
    }
    const pin = Boolean(m.location && Number.isFinite(Number(m.location.lat)));
    const said = String(m.body || '').trim();

    if (m.unsupported && !said) {
      store.log(this.key, `${m.chatId}: a message WhatsApp could not show us, while the form waits for ${field.key} - asked again`);
      return reply(
        t(
          `That message did not come through to us. ${field.ask[1]}`,
          `Aapka pichhla message hum tak nahi pahuncha. ${field.ask[1]}`,
        ),
      );
    }

    if ((image && ['photo', 'location', 'gst'].includes(field.type)) || (pin && field.type === 'location')) {
      // A photo is still held, so a question about it later can carry it.
      if (image) require('../agent/incoming').holdPhoto(m.chatId, { base64: m.mediaBase64, mime: m.mediaMime });
      const step = await customerCreate.answer(m.chatId, { ...m, mediaType: image ? 'image' : 'location' }, said, t);
      if (!step) return null;
      store.log(this.key, `${m.chatId}: ${image ? 'photo' : 'location'} went straight to the account form (${field.key})`);
      if (step.done) return this.finishNewCustomer(m, step.form, reply, t);
      if (step.review) return this.reviewNewCustomer(m, step, reply, t);
      return reply(step.reply);
    }

    if (image) {
      const early = await customerCreate.takeEarlyShopPhoto(m.chatId, m);
      if (!early) return null;
      if (early.already) store.log(this.key, `${m.chatId}: another shop photo while the form waits for ${field.key} - the form has one already`);
      return reply(
        t(
          `${early.already ? 'We already have the shop photo' : 'Got the shop photo' + (early.located ? ' (with its location)' : '')}, thank you.\n\n${field.ask[1]}`,
          `${early.already ? 'Shop ki photo mil chuki hai' : 'Shop ki photo mil gayi' + (early.located ? ' (location bhi)' : '')}, shukriya.\n\n${field.ask[1]}`,
        ),
      );
    }
    return null;
  }

  // A SHOP OR VISITING-CARD PHOTO FROM AN AGENT, no form open: asked whether
  // to open a new customer for it. His "haan" opens the form (the createAsk
  // answer above), and the form takes the photo he sent.
  askOpenForPhoto(m, kind, reply, t) {
    const q =
      kind === 'card'
        ? t('This looks like a visiting card. Open a new customer (party) for it? (yes / no)', 'Ye visiting card lag raha hai. Iska naya customer (party) bana dun? (haan / nahi)')
        : t("This looks like a shop's photo. Open a new customer (party) for it? (yes / no)", 'Ye shop ki photo lag rahi hai. Iska naya customer (party) bana dun? (haan / nahi)');
    createAsk.set(m.chatId, { at: Date.now(), question: q });
    store.log(this.key, `${m.from}: ${kind} photo — asked whether to open a new customer`);
    return reply(q);
  }

  // An agent's photo while the account form is open, that the form's own
  // step did not take. -> the reply, or null when there is no form.
  async formPhotoFromAgent(m, t) {
    const field = customerCreate.waitingFor(m.chatId);
    if (!field) return null;
    const ask = Array.isArray(field.ask) ? t(field.ask[0], field.ask[1] || field.ask[0]) : '';
    const early = await customerCreate.takeEarlyShopPhoto(m.chatId, m).catch(() => null);
    if (early && !early.already) {
      return t(`Got the shop photo${early.located ? ' (with its location)' : ''}, thank you.\n\n${ask}`, `Shop ki photo mil gayi${early.located ? ' (location bhi)' : ''}, shukriya.\n\n${ask}`);
    }
    const n = customerCreate.keepExtraPhoto(m.chatId, m);
    store.log(this.key, `${m.from}: photo kept with the account form at ${field.key} (${n} extra)`);
    return t(`Photo received — kept with this form; the approver sees it with the shop photo.\n\n${ask}`, `Photo mil gayi — form ke saath rakh li, approver ko shop photo ke saath jayegi.\n\n${ask}`);
  }

  // Extra photos of a new account (visiting card…), after the shop photo.
  async sendFormExtras(to, form, label) {
    for (const x of (form && form._extra) || []) {
      await this.transport.sendImage(to, Buffer.from(x.b64, 'base64'), x.mime, label).catch(() => null);
    }
  }

  // One photo into the chat's album; the timer restarts with each.
  collectPhoto(m, text, attachment, reply, t) {
    let a = albums.get(m.chatId);
    if (!a) {
      a = { items: [], first: Date.now() };
      albums.set(m.chatId, a);
    }
    a.items.push({ m, text, attachment });
    a.reply = reply;
    a.t = t;
    clearTimeout(a.timer);
    const arm = () => {
      a.timer = setTimeout(() => {
        // Another photo of this chat still being fetched or read: wait for it (bounded by albumMaxMs).
        const coming = require('../core/mediaPending').count(m.chatId);
        if (coming > 0 && Date.now() - (a.first || 0) < albumMaxMs() && albums.get(m.chatId) === a) {
          store.log(this.key, `${m.chatId}: album waits — ${coming} more photo(s) on the way`);
          return arm();
        }
        this.flushAlbum(m.chatId).catch((e) => store.log(this.key, `photo album for ${m.chatId} failed: ${String((e && e.message) || e).slice(0, 100)}`));
      }, albumWaitMs());
      if (a.timer.unref) a.timer.unref();
    };
    arm();
    store.log(this.key, `${m.chatId}: photo ${a.items.length} held for the album (${(attachment.lines || []).length} line(s) read)`);
    return true;
  }

  // The album, answered as one message: every line read from every photo.
  async flushAlbum(chatId) {
    const a = albums.get(chatId);
    if (!a) return false;
    albums.delete(chatId);
    clearTimeout(a.timer);
    const last = a.items[a.items.length - 1];
    if (a.items.length === 1) return this.answerRead(last.m, last.text, last.attachment, a.reply, a.t);
    const lines = [];
    let unread = 0;
    for (const it of a.items) {
      if (it.attachment.lines && it.attachment.lines.length) lines.push(...it.attachment.lines);
      else unread++;
    }
    // What each photo was and the photos themselves: a few screenshots of one
    // payment all go to accounts (paymentScreenshot).
    const docTypes = a.items.map((it) => it.attachment.docType || null);
    const photos = a.items.filter((it) => it.m.mediaBase64).map((it) => ({ base64: it.m.mediaBase64, mime: it.m.mediaMime || 'image/jpeg' }));
    const attachment = { kind: 'photo', album: a.items.length, unread, lines, docTypes, photos };
    const text = a.items
      .map((it) => it.text)
      .filter(Boolean)
      .join('\n');
    store.log(this.key, `${chatId}: ${a.items.length} photos answered together (${lines.length} line(s), ${unread} unreadable)`);
    return this.answerRead(last.m, text, attachment, a.reply, a.t);
  }

  async answerRead(m, text, attachment, reply, t) {
    const read = { attachment };
    // A PAYMENT SCREENSHOT goes to accounts by itself, not on the model's
    // word: the agent is only told it went, and thanks them.
    const shot = await this.paymentScreenshot(m, text, attachment).catch((e) => {
      store.log(this.key, `${m.chatId}: payment screenshot not forwarded: ${String((e && e.message) || e).slice(0, 100)}`);
      return null;
    });
    // Sent before (core/paymentDupes): they are told where it went first, and that is the whole answer.
    if (shot && shot.duplicate) {
      const staffSent = this.isOperator(m) || salesOrder.isSalesPerson(m.from) || Boolean(customerCreate.agentName(m.from));
      return reply(require('../core/paymentDupes').text(shot.duplicate, shot.ocr, { toCustomer: !staffSent, ownChat: m.chatId }));
    }
    if (shot) {
      read.attachment = { ...attachment, paymentShot: { id: shot.req.id, sent: shot.sent, held: shot.req.orderId || null } };
      if (!agent.enabled()) {
        return reply(
          shot.sent
            ? t(
                'Thank you! Your payment screenshot has gone to our accounts team. You will hear from us as soon as they confirm it.',
                'Shukriya! Aapka payment screenshot hamari accounts team ko bhej diya hai. Confirm hote hi aapko bata denge.',
              )
            : t('Thank you! We have your payment screenshot — our team will confirm it shortly.', 'Shukriya! Payment screenshot mil gaya — team jaldi confirm karegi.'),
        );
      }
    }
    if (agent.enabled()) {
      const done = await this.askAgent(m, text, reply, t, read.attachment);
      if (done !== null) return done;
    }
    return this.agentUnavailable(m, text, reply, t, read.attachment);
  }

  // THE ONE FIXED LINE A CUSTOMER CAN STILL GET. The model could not run at
  // all — no key, Gemini down — or wrote a price no tool gave it. There is no
  // template path behind the agent any more, so a person is asked, with the
  // message (and its photo), and the customer is told so in one line. When he
  // answers, escalation gives his words to the customer.
  async agentUnavailable(m, text, reply, t, attachment) {
    // THE MODEL IS DOWN (credits, quota, key): the admins are told once, with
    // why — not Prateek sir once per customer message. 26 Sep, live: Gemini
    // answered 402 "prepayment credits are depleted" and every "Hi" became a
    // question to him.
    await this.alertModelDown().catch(() => {});

    // OUT OF CREDIT / QUOTA / KEY: everyone is told to try again shortly —
    // nothing goes to a person (founder, 8 Oct: "if credit of gemini end bot
    // show try again. we are down"). The admins were alerted just above.
    if (agent.modelDown && agent.modelDown()) {
      store.log(this.key, `model is down — ${m.from} told to try again: "${String(text || '').slice(0, 40)}"`);
      return reply(SYSTEM_DOWN(t));
    }

    // A GREETING or a courtesy is answered here, never sent to a person.
    const said = String(text || '').trim();
    if (!attachment && said && (GREETING.test(said) || /^(ok+|okay|thik|theek|theek hai|thik hai|thanks?|thank you|thx|dhanyawad|shukriya|haan|ha|ji|hmm+|👍)[\s!.]*$/i.test(said))) {
      store.log(this.key, `agent could not answer ${m.from} — greeting answered without it: "${said.slice(0, 30)}"`);
      return reply(
        GREETING.test(said)
          ? t('Hello! Send me the part number and quantity — I will check it for you.', 'Namaste! Part number aur quantity bhejiye — main check karke batata hoon.')
          : t('👍', '👍'),
      );
    }

    // ONLY A TECHNICAL QUESTION GOES TO THE SPECIALIST (founder, 6 Oct:
    // "prateek sir only get technical question through bot"). A photo, a
    // voice note, a part number, a part or a car named: him. Anything else —
    // "Q", "Nhi", "mera naam kya h", "account delete kar do" — the bot answers.
    const partish = require('../core/partish');
    const technical =
      Boolean(attachment && ['photo', 'voice', 'document'].includes(attachment.kind)) ||
      (said &&
        (partish.isPartNumber(said) ||
          Boolean(partish.partNumber(said)) ||
          partish.isVehicle(said) ||
          said.split(/\s+/).some((w) => partish.isCarWord(w)) ||
          PART_WORDS.test(said)));
    // An accounts question goes to the accounts team (Anurag), not the specialist.
    if (!technical && said && ACCOUNTS_Q.test(said)) {
      const who = await customers.resolve(m.from).catch(() => null);
      const sent = await this.toAccounts({ chatId: m.chatId, phone: m.from, name: (who && who.found && who.name) || m.profileName || null }, said, null).catch(() => null);
      if (sent && sent.sent) {
        return reply(t('Thank you — I have passed this to our accounts team; they will get back to you.', 'Shukriya — maine ye hamari accounts team ko bhej diya hai, wo aapse sampark karenge.'));
      }
    }
    if (!technical) {
      store.log(this.key, `agent could not answer ${m.from} — not technical, answered without a person: "${said.slice(0, 60)}"`);
      return reply(
        t(
          'I can help with parts, stock and prices, orders, your ledger and bills. Send me the part number or name and the quantity, or tell me what you need.',
          'Main parts, stock aur price, order, ledger aur bill mein madad kar sakta hoon. Part number ya naam aur quantity bhejiye, ya bataiye kya chahiye.',
        ),
      );
    }

    // A LIST OF PARTS IS NOT HANDED OVER WHOLE (founder, 16 Nov: "if he already teach bot about the part then why bot ask
    // him again and again"; live, Bansal Auto Parts, #721: Sandeep's 6 lines were all found, 3 option cards went, then the
    // turn ran out of time on a slow portal and the whole list went to Prateek Sir). Three or more part lines from a known
    // customer go to the list job (core/listJob): every line is checked, the complete list comes to the chat, and only a
    // line that cannot be settled is asked of a person.
    if (!attachment && said && require('../core/listJob').readsAsList(said, 3)) {
      const gc = require('../core/groupCustomer');
      const who = (m.whapiGroup || /@whapi|@g\.us/.test(String(m.chatId || '')) ? gc.get(m.chatId) : null) || (await customers.resolve(m.from).catch(() => null));
      const customer = who && who.found !== false && who.buyerId ? who : null;
      const list = customer ? require('../core/listJob').readList(said, []) : null;
      const started = list && list.items.length ? require('../core/listJob').start(this, { chatId: m.chatId, phone: store.normPhone(m.from), customer, list: list.items, received: list.received, unreadable: list.unreadable, asker: customer.name || null }) : null;
      if (started && started.started) {
        store.log(this.key, `agent could not answer ${m.from} — their ${started.lines}-line list went to the list job, not to a person`);
        return reply(
          t(
            `Checking all ${started.lines} lines — the complete list (part number, name, stock, price) comes here once every part is checked.`,
            `Sabhi ${started.lines} lines check kar raha hoon — poori list (part number, naam, stock, rate) yahin aa jayegi, har part check hote hi.`,
          ),
        );
      }
    }

    // A PHOTO WHOSE PARTS WERE READ is not handed over either (founder, 17 Nov: "why bot unable to read the part from
    // image and send enq. to pratik sir?"; live, Kalra Motor group, 11:49 UTC: the box label read as 41602M69R21, then
    // the turn ran out of time on a slow portal and the photo went to Prateek Sir as E746). The read part numbers go to
    // the list job, like a typed list: checked again, answered in the chat, a person asked only for what stays unsettled.
    const photoRead = attachment && attachment.kind === 'photo' && !attachment.paymentShot && Array.isArray(attachment.lines)
      ? attachment.lines
          .map((l) => ({ text: String((l && (l.partNo || l.item || l.text)) || '').trim(), qty: Math.max(1, Math.floor(Number(l && l.qty)) || 1) }))
          .filter((x) => x.text)
      : [];
    if (photoRead.length) {
      const gc = require('../core/groupCustomer');
      const who = (m.whapiGroup || /@whapi|@g\.us/.test(String(m.chatId || '')) ? gc.get(m.chatId) : null) || (await customers.resolve(m.from).catch(() => null));
      const customer = who && who.found !== false && who.buyerId ? who : null;
      const started = customer ? require('../core/listJob').start(this, { chatId: m.chatId, phone: store.normPhone(m.from), customer, list: photoRead, asker: customer.name || null }) : null;
      if (started && started.started) {
        store.log(this.key, `agent could not answer ${m.from} — the ${photoRead.length} part(s) read from their photo went to the list job, not to a person`);
        return reply(
          t(
            `Checking ${photoRead.map((x) => x.text).join(', ')} — stock and rate come here once checked.`,
            `${photoRead.map((x) => x.text).join(', ')} check kar raha hoon — stock aur rate yahin aa jayega.`,
          ),
        );
      }
    }

    const what = text || (attachment ? incoming.describeAttachment(attachment) : incoming.forLog(m));
    store.log(this.key, `agent could not answer ${m.from} — handed to a person: "${String(what).slice(0, 60)}"`);
    try {
      await escalation.create(this, {
        chatId: m.chatId,
        customerPhone: m.from,
        customerName: m.profileName || null,
        customerMessageId: m.id || null,
        item: String(what).slice(0, 300),
        qty: 1,
        kind: 'inquiry',
        reason: 'NOT_A_PART',
        // The model ran out of time or failed — not "not a parts question"
        // (8 Oct, live test: an alloy-wheel list was labelled that way).
        botFailed: true,
        photo: incoming.heldPhoto(m.chatId) || undefined,
      });
    } catch (e) {
      store.log(this.key, 'could not hand the message to a person: ' + String((e && e.message) || e).slice(0, 80));
    }
    return reply(t('One moment — let me get someone to check this for you.', 'Ek minute — main kisi se check karwa ke batata hoon.'));
  }

  // Once per 6 hours while the model cannot run: the admins, with the reason.
  async alertModelDown() {
    const f = agent.lastFailure && agent.lastFailure();
    if (!f || !f.down) return;
    const slot = require('../core/chatState').slot('agent.downAlert');
    const last = slot.get('last') || 0;
    if (Date.now() - last < 6 * 60 * 60 * 1000) return;
    slot.set('last', Date.now());
    const credits = /credits? (are )?depleted|402|billing|prepay/i.test(f.message);
    // Plain words only (founder, 17 Oct: no backend in any message) — the
    // raw error is in the log line below.
    const text = [
      '⚠️ Bot ka AI band hai — customers ko sahi jawab nahi mil raha.',
      'Wajah: ' + require('../core/portalWhy').plainWhy(f.message).hi + '.',
      credits ? 'Kya karein: Google AI Studio ki billing mein credit daal dijiye.' : 'Kya karein: Gemini ki setting check karwa lijiye.',
      "Tab tak: jo likhega use 'system abhi band hai, thodi der baad try kijiye' bataya ja raha hai; approvals chal rahe hain.",
    ].join('\n');
    for (const n of config.adminNumbers || []) {
      try {
        await escalation.ensureWindow(this.transport, n, 'Bot alert — details follow');
        await this.transport.sendText(n, text);
      } catch (e) {
        store.log(this.key, `model-down alert to ${n} failed: ${String((e && e.message) || e).slice(0, 80)}`);
      }
    }
    store.log(this.key, 'model is down — admins alerted: ' + f.message.slice(0, 120));
  }

  // THE GROUP NUMBER CANNOT POST (31 Oct: Whapi's trial ran out on 29 Oct and
  // two days of group replies — "Cartrends🤝 Lucky Auto Spare Parts" among
  // them — showed on the dashboard but never reached the groups). Once per 6
  // hours while it lasts: the admins, in plain words.
  async alertGroupsDown(info) {
    const slot = require('../core/chatState').slot('whapi.downAlert');
    const last = slot.get('last') || 0;
    if (Date.now() - last < 6 * 60 * 60 * 1000) return;
    slot.set('last', Date.now());
    const plan = Number(info && info.status) === 402 || /trial|limit|plan|payment|billing/i.test(String((info && info.message) || ''));
    const text = [
      '⚠️ WhatsApp groups mein bot ke messages nahi ja rahe — group wala number (Whapi) message bhejne se mana kar raha hai.',
      plan ? 'Wajah: Whapi ka plan / trial khatam ho gaya hai.' : 'Wajah: Whapi ne number ya key mana kar di hai.',
      plan ? 'Kya karein: Whapi ka plan renew / upgrade kar dijiye.' : 'Kya karein: Whapi dashboard mein number aur key check karwa lijiye.',
      'Tab tak: groups mein jawab nahi pahunchenge; 1:1 chats chal rahi hain.',
    ].join('\n');
    for (const n of config.adminNumbers || []) {
      try {
        await escalation.ensureWindow(this.transport, n, 'Bot alert — details follow');
        await this.transport.sendText(n, text);
      } catch (e) {
        store.log(this.key, `groups-down alert to ${n} failed: ${String((e && e.message) || e).slice(0, 80)}`);
      }
    }
    store.log(this.key, `group posting refused (HTTP ${info && info.status}) — admins alerted: ${String((info && info.message) || '').slice(0, 120)}`);
  }

  // ONE STAFF MESSAGE TO THE STAFF AGENT. -> true when answered, null when
  // the desk should answer it the old way (the model could not run and had
  // done nothing yet). Once the desk has acted, it is never asked twice: if
  // the model then fails, the desk's own words are sent.
  // SENT RIGHT AFTER THE AGENT'S REPLY (13 Oct): a message a tool wants to
  // follow the reply — the ETA question after "order placed" — waits here.
  // Flushed when the reply has gone; if no reply goes, it goes on its own
  // after 20 s, so it is never lost.
  afterReply(chatId, fn) {
    if (!this._afterReply) this._afterReply = new Map();
    const q = this._afterReply.get(chatId) || { fns: [], timer: null };
    q.fns.push(fn);
    if (!q.timer) {
      q.timer = setTimeout(() => this.flushAfterReply(chatId).catch(() => {}), 20000);
      if (q.timer.unref) q.timer.unref();
    }
    this._afterReply.set(chatId, q);
  }
  async flushAfterReply(chatId) {
    const q = this._afterReply && this._afterReply.get(chatId);
    if (!q) return;
    this._afterReply.delete(chatId);
    clearTimeout(q.timer);
    for (const fn of q.fns) await Promise.resolve().then(fn).catch(() => {});
  }

  async askStaffAgent(m) {
    const send = async (text) => {
      const id = await this.transport.sendToChat(m.chatId, text);
      conversation.record(m.chatId, 'us', text);
      rememberMsg(m.chatId, id, 'us', text);
      await this.flushAfterReply(m.chatId);
      return true;
    };
    const formBefore = customerCreate.pending(m.chatId);
    const idxBefore = formBefore ? formBefore.idx : null;
    // A TURN STUCK AFTER THE MODEL (founder, 28 Nov; live, Amit Kumar: "Haan" and "Create hua" got a reply from the
    // model, then nothing was sent and the chat sat 6 minutes, twice). One step (agent/staff stage) still running after
    // STAFF_STEP_STUCK_MS ends the turn: the form's question again, or "send it once more" — never the unchecked reply.
    let watch = null;
    const stuck = new Promise((resolve) => {
      const limit = Number(process.env.STAFF_STEP_STUCK_MS || 60000);
      watch = setInterval(() => {
        const st = m._stage;
        if (st && Date.now() - st.at > limit) resolve({ stuck: st.name, handled: false, deskCalls: 0, deskSaid: [] });
      }, 2000);
      if (watch.unref) watch.unref();
    });
    const res = await Promise.race([
      staffAgent.handle(this, m).catch((e) => {
        store.log(this.key, 'staff agent threw: ' + String((e && e.message) || e).slice(0, 120));
        return { handled: false, deskCalls: 0, deskSaid: [] };
      }),
      stuck,
    ]);
    clearInterval(watch);
    if (res.stuck) {
      m._stageGaveUp = true;
      const form = customerCreate.pending(m.chatId);
      const next = form && !form.gstCheck && !form.summaryAsk && !form.summaryEdit ? customerCreate.waitingFor(m.chatId) : null;
      const t = lang.for(m.chatId);
      store.log(this.key, `${m.chatId}: staff turn stuck at "${res.stuck}" for over a minute after the model — ${next && Array.isArray(next.ask) ? "the form's question sent again (" + next.key + ')' : '"send it once more" sent'}`);
      if (next && Array.isArray(next.ask)) return send(t(next.ask[0], next.ask[1] || next.ask[0]));
      return send(t('Sir, this could not be finished just now. Please send it once more.', 'Sir, ye abhi poora nahi ho paya. Ek baar dobara bhej dijiye.'));
    }
    // THE FORM MOVED ON: its next question goes out exactly as the desk asked
    // it (5 Oct, live, Nirmal: "30000" was taken as the credit limit, the desk
    // asked for collection days, and the agent sent back an old line about
    // the shop photo instead — he sent three more photos and asked what was
    // left).
    if (formBefore) {
      const formAfter = customerCreate.pending(m.chatId);
      const moved = !formAfter || formAfter.idx !== idxBefore;
      const words = (res.deskSaid || []).filter((w) => w && !/^\(the desk said nothing/.test(w));
      if (moved && words.length) {
        if (res.reply && res.reply.trim() !== words[words.length - 1].trim()) store.log(this.key, `staff agent reply replaced by the form's own next question: "${String(res.reply).slice(0, 80)}"`);
        return send(words[words.length - 1]);
      }
      // THE FORM MOVED ON AND THE AGENT SENT NOTHING (founder, 14 Nov; live, Rajeev: "Skip" at bank details moved
      // Billu Auto Works' form to its last question, the model answered "(no reply)", and he was left waiting with
      // the form open). Its next question goes out itself.
      const next = formAfter && moved ? customerCreate.waitingFor(m.chatId) : null;
      if (next && Array.isArray(next.ask) && !(res.handled && res.reply)) {
        store.log(this.key, `${m.chatId}: the form moved on to ${next.key} and the staff agent sent nothing — the form's question sent`);
        const t = lang.for(m.chatId);
        return send(t(next.ask[0], next.ask[1] || next.ask[0]));
      }
    }
    if (res.handled && res.reply) return send(res.reply);
    if (res.handled && res.silent) return true;
    if (res.deskCalls > 0) {
      const words = (res.deskSaid || []).filter(Boolean);
      store.log(this.key, `staff agent gave no usable reply after ${res.deskCalls} desk call(s) — the desk's own words are sent`);
      if (words.length) return send(words.join('\n\n'));
      return true;
    }
    // The model is down (credit, quota, key): the same "try again" the
    // customers get. Approvals, buttons and media never come here.
    if (agent.modelDown && agent.modelDown()) {
      store.log(this.key, `model is down — staff ${m.from} told to try again`);
      await this.alertModelDown().catch(() => {});
      const t = lang.for(m.chatId);
      return send(SYSTEM_DOWN(t));
    }
    store.log(this.key, `staff agent could not run for ${m.from} — the desk answers directly`);
    return null;
  }

  // ONE MESSAGE TO THE AGENT, and whatever it says back.
  //
  // -> the reply's result when the agent answered (the caller returns it), or
  //    null when it could not run.
  async askAgent(m, text, reply, t, attachment) {
    // A Whapi group's own customer (core/groupCustomer), whoever in it wrote.
    const groupCust = m.whapiGroup ? require('../core/groupCustomer').get(m.chatId) : null;
    const who = groupCust || (await customers.resolve(m.from).catch(() => null));
    // In a group, replies are addressed by the name their account carries.
    if (m.groupId && who && who.found && who.name) require('../core/groupChat').noteName(m.chatId, who.name);
    // Their observed habits, ready for the agent's prompt (core/behavior).
    await require('../core/behavior').profile.warm({ phone: m.from, accountId: who && who.found ? who.buyerId : null });
    // A LONG TURN IS NOT SILENCE (QA review, 7 Oct): WhatsApp's typing dots
    // last 25 s, so they are kept up; and a turn still running after
    // holdingAfterMs gets one natural "ek minute" — a hunt on the web can take
    // most of a minute.
    const typing = this.transport.sendTyping && m.id ? setInterval(() => Promise.resolve(this.transport.sendTyping(m.id)).catch(() => {}), 20000) : null;
    // FIX 3 (founder, 29 Oct, group review): in a group the "2-3 minute" line
    // went out 17 times, often a second before the answer - only when slow.
    const holdMs = m.whapiGroup ? Math.max(config.agent.holdingAfterMs, Number(process.env.GROUP_HOLDING_AFTER_MS || 45000)) : config.agent.holdingAfterMs;
    const hold = holdMs > 0 ? setTimeout(() => {
      // ONCE, NOT ONCE PER TURN (founder, 7 Dec, "Fix 1–4"; live, GUPTA, RAHUL CAR SHINGAR, NATIONAL: four or five
      // "check kar raha hoon" in a row, one for every photo's turn). A chat that heard it in the last
      // HOLDING_ONCE_MIN (10) minutes, or got any answer from us in the last minute, is not told again.
      const said = holdingSaid.get(m.chatId) || 0;
      const lastUs = [...conversation.turns(m.chatId)].reverse().find((x) => x.role === 'us');
      if (Date.now() - said < holdingOnceMs() || (lastUs && Date.now() - (lastUs.at || 0) < 60 * 1000)) {
        store.log(this.key, `${m.chatId}: still working after ${Math.round(holdMs / 1000)}s — "one moment" already said, not again`);
        return;
      }
      holdingSaid.set(m.chatId, Date.now());
      if (holdingSaid.size > 2000) holdingSaid.delete(holdingSaid.keys().next().value);
      store.log(this.key, `${m.chatId}: still working after ${Math.round(holdMs / 1000)}s — "one moment" sent`);
      // In a group the answer is checked before it goes and may take minutes
      // (founder, 28 Oct): said once, so nobody waits wondering.
      const holding = m.whapiGroup
        ? t('Checking this — it can take 2–3 minutes; the full answer comes here.', 'Ji, check kar raha hoon — 2-3 minute lag sakte hain, poora jawab yahin bhejta hoon.')
        : t('One moment — checking this for you.', 'Ek minute ji, check kar raha hoon.');
      Promise.resolve(reply(holding)).catch(() => {});
    }, holdMs) : null;
    // WHAT A PHOTO OR DOCUMENT READ AS, for the tools: a photo of a part list goes through take_list like a typed one
    // (agent/tools/workflows customerListFirst).
    if (attachment && Array.isArray(attachment.lines) && attachment.lines.length) m._photoLines = attachment.lines;
    let res;
    try {
      res = await agent.handle({
        bot: this,
        chatId: m.chatId,
        phone: m.from,
        customer: who && who.found ? who : null,
        // The words WITH what WhatsApp said about them — a swipe-reply and what
        // it quoted, a caption, a reaction, an edit — what an attachment
        // contained, and anything said in the chat since the agent last spoke
        // (agent/incoming).
        text: incoming.forAgent(m, { text, quoted: (id) => quotedMsg(m.chatId, id), before: m.receivedAt, attachment }),
        // The message itself, for the tools that need more than its words: the
        // account form takes a shop photo or a dropped pin straight from it.
        message: m,
      });
    } finally {
      if (typing) clearInterval(typing);
      if (hold) clearTimeout(hold);
    }
    if (!res.handled) return null;

    let out = true;
    // THE AGENT IS WAITING FOR THE SPECIALIST. The conversation is parked
    // mid-turn and checkpointed. The customer gets the line the MODEL wrote
    // when it asked — sent from here, because the model is not running any
    // more. The fixed line is only for a model that left it out. The answer
    // goes out when he replies (agent.resume).
    if (res.paused) {
      out = await reply(
        res.holding ||
          t(
            'Let me get this checked by our specialist — I will confirm shortly.',
            'Ye main apne specialist se check karwa leta hoon — thodi der mein confirm karta hoon.',
          ),
      );
    } else if (res.reply) {
      // AS A PERSON TEXTS (QA review Phase 3): a reply the model wrote as two
      // or three short parts, a blank line apart, goes as that many messages,
      // with the typing dots and a reading-speed pause between them.
      // In a group, ONE message per answer (founder, 29 Oct, group review fix 3).
      const parts = m.whapiGroup ? [String(res.reply).trim()] : bubbles(res.reply);
      const repeat = justSaid(m.chatId, profiles.polish(m.from, parts[parts.length - 1]));
      if (repeat) store.log(this.key, `${m.chatId}: the same answer again within a minute — not sent`);
      for (let i = 0; i < parts.length && !repeat; i++) {
        if (i) {
          if (this.transport.sendTyping && m.id) Promise.resolve(this.transport.sendTyping(m.id)).catch(() => {});
          await new Promise((r) => setTimeout(r, Math.min(1600, 500 + parts[i].length * 12) * BUBBLE_PACE));
        }
        out = await reply(parts[i]);
      }
    }
    // A message a tool queued to follow the reply — the ETA question after
    // their order (13 Oct) — goes now, after it.
    await this.flushAfterReply(m.chatId).catch(() => {});
    // How long they waited, message to answer (core/metrics).
    const since = Number(m.sentAt) || Number(m.receivedAt) || null;
    if (since) require('../core/metrics').record('reply', { chat: m.chatId, ms: Date.now() - since, paused: Boolean(res.paused) });
    // Everything up to and including this reply is in the agent's own memory
    // now; the next catch-up starts after it.
    incoming.markSeen(m.chatId);
    return out;
  }

  // A message sent outside a customer's turn — the agent's answer once the
  // specialist has replied — recorded like every other reply, so it is in the
  // chat's history and a swipe-reply onto it can be read.
  recordOutgoing(chatId, id, text) {
    conversation.record(chatId, 'us', text);
    rememberMsg(chatId, id, 'us', text);
  }

  // Every question in this flow already asks itself in words — "Brand wise ya
  // Part wise?", "Ye rule approval ke liye bhejun?" — and every step reads a
  // typed answer. So the question goes out as it is: no buttons, and no menu
  // of bullet points under it. Callers still pass `buttons`; it is ignored
  // here, so the step logic, and a tap on an old button still sitting in
  // someone's chat, keep working.
  async askDiscount(m, text) {
    // What was last asked, for Gemini to read the next reply against.
    const st = discountSetup.get(m.chatId);
    if (st) {
      st.lastAsked = String(text || '').slice(0, 600);
      // Which of the agent's messages this approval question was put in
      // (answerDiscount: a yes in that same turn is not his).
      if (['confirm', 'confirmChange', 'bulkConfirm'].includes(st.step)) st.askedOn = String(m.id || '').split(':desk')[0];
      discountSetup.save(m.chatId, st);
    }
    if (m._capture) {
      m._capture(text);
      return true;
    }
    const id = await this.transport.sendToChat(m.chatId, text);
    conversation.record(m.chatId, 'us', text);
    rememberMsg(m.chatId, id, 'us', text);
    return true;
  }

  discountTypeButtons(t) {
    return [
      { id: 'DSC_BRAND', title: t('Brand wise', 'Brand wise') },
      { id: 'DSC_PART', title: t('Part wise', 'Part wise') },
      { id: 'DSC_LATER', title: t('Not now', 'Abhi nahi') },
    ];
  }

  // Every request waiting on a Sales Head: accounts, discounts, orders.
  // Only the last three days: one left unanswered last week must not make
  // every bare "ok" ambiguous.
  // "Customer approvals are with Arun Sir" - to an approver who is not one.
  // `form`: the request in question — its own approver is named.
  accountApproverOnly(t, form) {
    // Named as the account-approver lists name them (an agent's account, then
    // a customer's own), before any other list.
    const own = form ? (form.byName ? config.creation.accountApprovers : config.creation.selfAccountApprovers) || {} : { ...(config.creation.selfAccountApprovers || {}), ...(config.creation.accountApprovers || {}) };
    const names = customerCreate
      .accountApprovers(form || undefined)
      .map((p) => own[p] || customerCreate.approverName(p))
      .join(', ');
    return t(`New-customer approvals are with ${names} now — nothing was changed.`, `Naye customer ka approval ab ${names} karte hain — kuch change nahi hua.`);
  }

  // A FRESH START FOR A STAFF CHAT: the customer being worked on, every
  // question the desk was waiting on, the lists it offered, an unconfirmed
  // cart, a half-filled account form or discount setup, and the staff agent's
  // conversation. Orders already sent (for approval, held on a payment,
  // placed) are the order's, not the chat's, and stay as they are.
  // -> the unfinished work that was dropped, in words.
  // A STAFF MEMBER'S "HI" IS A FRESH START (founder, 30 Sep, and again 5 Oct:
  // "i still want on hi bot start fresh with fresh context when agent say
  // hi"). Everything open in the chat is closed and named in the greeting:
  // the customer in hand, the account form (and one set aside), a discount
  // setup, a credit note request, a cheque waiting for its customer, the
  // cart, an SO waiting on "sahi hai?". Only a "hi" (or "cancel", or the job
  // finishing) closes a job — never a clock. -> what was closed.
  freshStaffStart(chatId) {
    const dropped = [];
    const active = salesOrder.activeCustomer(chatId);
    if (active && active.name) dropped.push(active.name);
    const form = customerCreate.pending(chatId) || customerCreate.paused(chatId);
    if (form) dropped.push('account form' + (form.answers && form.answers.name ? ' for ' + form.answers.name : ''));
    customerCreate.dropPaused(chatId);
    if (discountSetup.pending(chatId)) {
      dropped.push('discount setup');
      discountSetup.cancel(chatId);
    }
    const cn = creditNotes.formFor(chatId);
    if (cn) {
      dropped.push('credit note request' + (cn.customer ? ' for ' + cn.customer.name : ''));
      creditNotes.dropForm(chatId);
    }
    // The parts the agent was asked to confirm (core/agentPick): closed too
    // (24 Oct, live, Ronak: a 12-part question from the day before stayed
    // open through four "hi"s, and every part number he sent was read as an
    // answer to it — "Noted. Abhi baaki: 1 … 11").
    const agentPick = require('../core/agentPick');
    const pick = agentPick.get(chatId);
    if (pick) {
      dropped.push(`parts question (${(pick.items || []).length} part(s))`);
      agentPick._picks.delete(chatId);
    }
    const chq = require('../core/chequeSubmissions');
    if (chq.asks.get(chatId)) {
      dropped.push('cheque photo waiting for its customer');
      chq.asks.delete(chatId);
    }
    // A draft SO still waiting on "Sahi hai?" stays as punched; the question
    // is closed, so no later "no" can delete it (30 Sep, live, Ronak: SO 1630).
    const review = soReview.get(chatId);
    if (review) {
      dropped.push(`SO ${review.orderIds.join(', ')} left as punched, not confirmed`);
      soReview.clear(chatId);
    }
    const draft = orders.findDraft(chatId);
    if (draft && draft.status === 'draft' && draft.lines.length) {
      dropped.push(`cart of ${draft.lines.length} item(s)`);
      orders.cancel(draft);
    }
    // Carts set aside when another customer was chosen (staffOrders use_customer).
    for (const p of store.orders().filter((o) => o.chatId === chatId && o.status === 'parked')) {
      dropped.push(`cart of ${p.lines.length} item(s) for ${(p.portalCustomer && p.portalCustomer.name) || 'another customer'}`);
      orders.cancel(p);
    }
    const st = store.load().chatState || {};
    for (const name of FRESH_SLOTS) if (st[name] && Object.prototype.hasOwnProperty.call(st[name], chatId)) delete st[name][chatId];
    for (const timers of [nudges, confirmNudges]) {
      if (timers.has(chatId)) {
        clearTimeout(timers.get(chatId));
        timers.delete(chatId);
      }
    }
    staffAgent.fresh(chatId);
    store.save();
    store.log(this.key, `${chatId} said hi — fresh start${dropped.length ? ', dropped: ' + dropped.join('; ') : ''}`);
    return dropped;
  }

  // Whether this number decides this request - so a bare "ok" is taken for
  // the one request that is theirs, not somebody else's.
  mayDecide(id, phone) {
    const rid = String(id || '').toUpperCase();
    if (/^WA-/.test(rid)) return customerCreate.isAccountApprover(phone, customerCreate.parked(rid) || undefined);
    if (/^(DS[CB]|CLD)-/.test(rid)) return this.discountApproversOf(rid).includes(store.normPhone(phone));
    if (/^ORD-/.test(rid)) {
      const o = store.orders().find((x) => String(x.id).toUpperCase() === rid);
      return o && o.approvalKind === 'loss' ? lossBilling.isApprover(phone, o) : customerCreate.isApprover(phone);
    }
    return customerCreate.isApprover(phone);
  }

  openApprovals(now = Date.now()) {
    const fresh = (at) => {
      const ms = typeof at === 'number' ? at : Date.parse(at || '');
      return Number.isFinite(ms) && now - ms < 3 * 86400000;
    };
    const ids = [];
    for (const id of customerCreate.parkedIds()) {
      const p = customerCreate.parked(id);
      if (p && fresh(p.at)) ids.push(String(id).toUpperCase());
    }
    // A DISCOUNT stays open until Arun Sir decides it, however old (founder,
    // 10 Oct: "resend arun sir all the pending approval request of discount").
    // 12 Oct, live: with the 3-day cut, DSC-55YW, -TALH, -MI78, -E4YW, -HA1H
    // and Surender's five from 5 Oct were still pending but never came back
    // to him, and could not be decided through pending_approvals either.
    for (const [id, r] of discountSetup.requests) {
      if (!r || r.status === 'approved' || r.status === 'rejected') continue;
      if (r.accountRequestId && customerCreate.parked(r.accountRequestId)) continue; // not sent yet: waits on its account
      if (r.batchId) continue; // decided with its batch (below)
      ids.push(String(id).toUpperCase());
    }
    // A bulk batch is one decision (core/bulkDiscount).
    for (const b of bulkDiscount.open()) ids.push(String(b.id).toUpperCase());
    // A collection-days change waits for Arun Sir however old (core/collectionDays).
    for (const r of collectionDays.open()) ids.push(String(r.id).toUpperCase());
    for (const o of store.orders()) if (o.status === 'approval' && fresh(o.approvalAskedAt)) ids.push(String(o.id).toUpperCase());
    // A loss request waiting on the Dealer Portal, when the bot holds the Super Admin login: decided here, done there
    // (core/lossPortal decide; founder, 28 Nov).
    if (require('../integrations/dealerPortal').hasApprover()) for (const o of store.orders()) if (o.status === 'lossPortal' && o.lossPortal && o.lossPortal.requestNumber && !o.lossPortal.decidedAt && fresh(o.lossPortal.at)) ids.push(String(o.id).toUpperCase());
    return [...new Set(ids)];
  }

  // The portal's rule that a new one clashes with: same customer, same part
  // (or brand, or all parts) — whatever its status or dates.
  // The customer's approved rule (as listed in the form) on the same brand or part as the new one. A flat-amount
  // rule is not changed here (pickRule sends it to the portal), so it is not offered.
  sameRuleOf(st, d) {
    const norm = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!st || !d || !d.target || !Array.isArray(st.rules)) return null;
    const type = d.kind === 'brand' ? 'BRAND' : d.kind === 'part' ? 'ITEM' : null;
    if (!type) return null;
    return st.rules.find((r) => String(r.type || '').toUpperCase() === type && norm(type === 'BRAND' ? r.brand : r.partNo) === norm(d.target) && String(r.mode || '').toUpperCase() !== 'FLAT') || null;
  }

  // opts.current: only a rule still in force (not rejected, end date not past) — 11 Dec, live, Ronak: Customer Testing's
  // MARUTI 10% and FORD 2% had ended on 3 Dec, and the card offered "MARUTI — 10% → 10%", a change that keeps the
  // old, past end date (the portal takes a new rule beside an ended one).
  async conflictingRule(req, opts = {}) {
    const r = req.rule || {};
    const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const rules = await portal.listDiscountRules();
    const ended = (x) => x.valid_to && new Date(x.valid_to).getTime() < Date.now();
    const mine = rules.filter((x) => Number(x.dealer_id) === Number(req.dealerId) && (!opts.current || (String(x.approval_status || '').toUpperCase() !== 'REJECTED' && !ended(x))));
    const kind = (x) => String(x.rule_type || '').toUpperCase();
    if (r.kind === 'part') return mine.find((x) => kind(x) === 'ITEM' && norm(x.part_no) === norm(r.target)) || null;
    if (r.kind === 'brand') return mine.find((x) => kind(x) === 'BRAND' && norm(x.brand) === norm(r.target)) || null;
    return mine.find((x) => !x.part_no && !x.brand) || null;
  }

  // A REQUEST ID WITH A SLIP IN IT (6 Oct, live: "Ok wa-muwbcug3" for
  // WA-MUWBCUGE got "not found — it may already be done"): the one open
  // request it is a character away from. Two that close, or none: as typed.
  closestOpenId(id, phone) {
    const want = String(id || '').toUpperCase();
    const open = this.openApprovals().filter((x) => this.mayDecide(x, phone));
    if (open.includes(want)) return want;
    const dist = (a, b) => {
      const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
      for (let j = 1; j <= b.length; j++) d[0][j] = j;
      for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      return d[a.length][b.length];
    };
    const near = open.filter((x) => x.split('-')[0] === want.split('-')[0] && dist(x, want) <= 1);
    return near.length === 1 ? near[0] : want;
  }

  // One line naming a request, for the "which one?" list.
  approvalLabel(id) {
    const rid = String(id || '').toUpperCase();
    if (/^WA-/.test(rid)) {
      const p = customerCreate.parked(rid);
      const a = (p && p.answers) || {};
      return (a.kind === 'gst-review' ? 'GST waiver: ' : a.kind === 'board-review' ? 'No shop board: ' : 'New customer: ') + (a.name || a.phone || rid);
    }
    if (rid.startsWith('DSB-')) {
      const b = bulkDiscount.get(rid);
      return 'Bulk discount: ' + [b && b.customer, b ? (b.requestIds || []).length + ' rules' : null].filter(Boolean).join(' · ');
    }
    if (/^DSC-/.test(rid)) {
      const r = discountSetup.find(rid);
      const who = r && r.customer && (r.customer.name || r.customer);
      const part = r && r.rule && r.rule.target;
      return 'Discount: ' + [typeof who === 'string' ? who : null, part, r && r.rule && r.rule.value != null ? r.rule.value + '%' : null].filter(Boolean).join(' · ');
    }
    if (/^ORD-/.test(rid)) {
      const o = store.orders().find((x) => String(x.id).toUpperCase() === rid);
      return 'Order: ' + ((o && o.portalCustomer && o.portalCustomer.name) || rid);
    }
    return rid;
  }

  // AFTER A DECISION, THE NEXT ONE WAITING ON THIS APPROVER, in full — so a
  // bare "ok" answers it in turn (deliveryWatch remembers it was put in front
  // of them).
  async showNextPending(m, t) {
    const open = this.openApprovals().filter((id) => this.mayDecide(id, m.from));
    if (!open.length) return false;
    const id = open[0];
    let body = null;
    if (/^WA-/.test(id)) {
      const p = customerCreate.parked(id);
      if (p) body = customerCreate.summary(p, t);
    } else if (id.startsWith('DSB-')) {
      const b = bulkDiscount.get(id);
      if (b) await discountSetup.fillPartNames(bulkDiscount.requestsOf(b));
      if (b) body = bulkDiscount.approvalText(b);
    } else if (/^DSC-/.test(id)) {
      const r = discountSetup.find(id);
      if (r) await discountSetup.fillPartNames([r]);
      if (r) body = discountSetup.approvalText(r);
    } else if (/^CLD-/.test(id)) {
      const r = collectionDays.find(id);
      if (r) body = collectionDays.approvalText(r);
    }
    if (!body) body = this.approvalLabel(id) + `\n\n*OK ${id}* / *NO ${id}*`;
    const head = t(`Next (${open.length} waiting):`, `Agla (${open.length} pending):`);
    const sentId = await this.sendForApproval(m.from, head + '\n\n' + body, id);
    deliveryWatch.track(sentId, { ref: id, to: m.from });
    customerCreate.noteSummary(sentId, id);
    return true;
  }

  // AN APPROVAL REQUEST GOES WITH ✅ Done / ❌ Rejected BUTTONS (founder, 9 Oct).
  // A tap arrives as "OK <id>" / "NO <id>" — what the approver could type —
  // so it is read like the typed answer. A transport without buttons (the
  // whatsapp-web line) sends the plain text, which already says what to type.
  async sendForApproval(phone, text, requestId, titles = null) {
    if (requestId && typeof this.transport.sendApproval === 'function') return this.transport.sendApproval(phone, text, requestId, titles);
    return this.transport.sendText(phone, text);
  }

  // The buttons alone, under a request that went as a photo (an account's shop
  // photo carries the summary as its caption, and a photo takes no buttons).
  async sendApprovalButtons(phone, requestId, label) {
    if (typeof this.transport.sendApproval !== 'function') return null;
    return this.transport.sendApproval(phone, `${requestId}${label ? ` (${label})` : ''} — approve?`, requestId).catch(() => null);
  }

  // track = { ref, requesterChat }: an approval request, watched for delivery
  // (core/deliveryWatch) - the one who asked hears if a Sales Head never got it.
  async toApprovers(text, track = null, to = null) {
    let sent = 0;
    for (const phone of to || Object.keys(config.creation.approvers)) {
      try {
        // Outside the 24h window a plain text is silently dropped (escalation.ensureWindow).
        await escalation.ensureWindow(this.transport, phone, 'Discount approval coming — details follow');
        const id = track && track.ref ? await this.sendForApproval(phone, text, track.ref) : await this.transport.sendText(phone, text);
        if (track) deliveryWatch.track(id, { ...track, to: phone });
        if (track && track.ref) approvalTexts.set(track.ref + '|' + store.normPhone(phone), { text, at: Date.now() });
        // A swipe-reply onto it names this request (customerCreate.requestForMessage).
        if (track && track.ref) customerCreate.noteSummary(id, track.ref);
        sent++;
      } catch (e) {
        store.log(this.key, `could not reach approver ${phone}: ${String((e && e.message) || e).slice(0, 90)}`);
      }
    }
    return sent;
  }

  // A NEW ACCOUNT, just sent for approval: whoever filled the form sets the
  // discount now. Asked through `reply`, so on the agent's path the question
  // comes back to the agent as a fact and it asks it in its own words.
  async startDiscountSetup(m, form, reply, t) {
    const by = form.byName || `customer (${m.from})`;
    discountSetup.save(m.chatId, {
      mode: 'new',
      accountRequestId: form.answers.requestId,
      phone: form.answers.phone,
      customer: form.answers.name || form.answers.phone,
      setBy: by,
      step: 'type',
      draft: {},
      count: 0,
    });
    store.log(this.key, `${form.answers.requestId}: asking ${by} for the discount rule`);
    return reply(
      t(
        `Now the discount for ${form.answers.name || 'this customer'}. Brand-wise or part-wise? It is sent for approval, and starts the day it is approved.\n\nNo discount to set now? Reply *skip*.`,
        `Ab ${form.answers.name || 'is customer'} ka discount rule set kar lete hain. Brand wise ya Part wise? Approval ke baad lagu hoga.\n\nAbhi discount set nahi karna? *skip* likhiye.`,
      ),
    );
  }

  // AN EXISTING CUSTOMER'S DISCOUNT, changed. The customer asks for their own;
  // an agent or the desk says whose.
  // ONLY THE SALES TEAM SETS UP A DISCOUNT, and only for a customer that
  // exists (founder, 25 Sep). The agent names the customer by phone or GST
  // number (or name), is shown everything the portal has on them, and says
  // yes before the setup starts. A customer that is not on the portal yet is
  // opened first ("customer bana do"), which asks for its discount at the end.
  async startDiscountChange(m, text, reply, t) {
    const agent = customerCreate.agentName(m.from);
    const staff = Boolean(agent) || salesOrder.isSalesPerson(m.from) || this.isOwnTeam(m);
    if (!staff) {
      return reply(
        t(
          'Discounts are set up by our sales team — please speak to your sales representative.',
          'Discount hamari sales team set karti hai — apne sales representative se baat kijiye.',
        ),
      );
    }
    const st = { mode: 'change', step: 'customer', draft: {}, count: 0, setBy: agent || m.profileName || m.from };
    // THE CUSTOMER IN THE REQUEST ITSELF (founder, 28 Sep): "discount create
    // karna hai 9122781913" is that customer's - their rules come back at once,
    // with no "whose discount?" and no "this one?", because the desk just said.
    const key = salesOrder.findKeyIn(text);
    if (key) {
      const rows = await salesOrder.findByKey(key).catch(() => []);
      if (rows.length === 1) {
        st.row = rows[0];
        st.step = 'confirmCustomer';
        discountSetup.save(m.chatId, st);
        const card = await salesOrder.customerCard(rows[0], t, { viewer: m.from, chatId: m.chatId });
        store.log(this.key, `${m.from}: discount for ${rows[0].name}, named by number in the request`);
        return this.answerDiscount({ ...m, body: 'haan', buttonId: 'DSC_YES' }, 'haan', (x) => reply(card + '\n\n' + x), t);
      }
      if (rows.length > 1) {
        st.candidates = rows.slice(0, 9);
        discountSetup.save(m.chatId, st);
        return reply(t('Which account?\n', 'Kaunsa account?\n') + st.candidates.map((r, i) => `${i + 1}. ${r.name}${r.state_name ? ' (' + r.state_name + ')' : ''}`).join('\n'));
      }
      const what = key.phone ? key.phone.slice(-10) : key.gst || "account " + key.accountId;
      discountSetup.save(m.chatId, st);
      return reply(t(`No customer on the portal with ${what}. Send the right customer's number.`, `${what} pe portal mein koi customer nahi mila. Sahi customer ka number bhejiye.`));
    }
    // The customer the desk is already on - being ordered for, or just looked
    // up - is offered, with one yes/no, instead of asking for the number again.
    // THE CUSTOMER THE AGENT CHOSE is taken as it is, with no "…ka discount setup karein?" (founder, 11 Dec: "if agent
    // select customer then why bot again for confirmation fix this"; live, Ronak: Customer Testing chosen, then asked
    // that twice). Only one looked up and not chosen is still asked.
    const picked = salesOrder.activeCustomer(m.chatId);
    if (picked && picked.buyerId) {
      st.row = { ...(picked.raw || {}), id: picked.buyerId, name: picked.name };
      st.step = 'confirmCustomer';
      discountSetup.save(m.chatId, st);
      store.log(this.key, `${m.from}: discount for ${picked.name}, the customer already chosen — not asked again`);
      return this.answerDiscount({ ...m, body: 'haan', buttonId: 'DSC_YES' }, 'haan', reply, t);
    }
    const known = salesOrder.lastLookedUp(m.chatId);
    if (known && known.id) return this.confirmDiscountCustomer(m, st, known, reply, t);
    discountSetup.save(m.chatId, st);
    return reply(
      salesOrder.mobileOnly()
        ? t("Whose discount? Send the customer's 10-digit mobile number.", 'Kis customer ka discount? Customer ka 10 digit mobile number bhejiye.')
        : t(
            "Whose discount? Send the customer's phone number or GST number (or the name).",
            'Kis customer ka discount? Customer ka phone number ya GST number bhejiye (ya naam).',
          ),
    );
  }

  // The customer, in full, and one question: this one?
  async confirmDiscountCustomer(m, st, row, reply, t) {
    st.row = row;
    st.step = 'confirmCustomer';
    discountSetup.save(m.chatId, st);
    const card = await salesOrder.customerCard(row, t, { viewer: m.from, chatId: m.chatId });
    return reply(card + '\n\n' + t('Set up the discount for this customer? (yes / no)', 'Isi customer ka discount setup karein? (haan / nahi)'));
  }

  // ONE MESSAGE, ONE CARD (founder, 11 Dec: "after customer selection agent can simply say … maruti pe 10% discount
  // set kardo then bot skip the default value and make confirmation card … same goes with part-wise discount if bot
  // find exact part no."). The customer already chosen; a brand the portal knows exactly, or a part number it finds
  // exactly; the % given. Min qty 1, no max, no amount limits, no end date — the card shows them, and the agent's own
  // haan sends it (the 'confirm' step, gated as ever). A rule the customer already has on it becomes a change, shown
  // and sent the same way. -> { quick: true } with the card sent, or { quick: false, why, brandOptions? } and nothing.
  async quickDiscount(m, row, want, reply, t) {
    const money = discountSetup.money;
    // ADDING TO THE CARD THAT IS OPEN (founder, 11 Dec; live, Ronak: MARUTI 10% + FORD 10% on the card, then "HighQ pe
    // 30% 90 din ke liye aur Easy Star 1350" — the new card had only HI-Q and the oil, MARUTI and FORD gone). Rules
    // asked while a quick card for the same customer is open go onto it: one said again takes its new value, the
    // others keep theirs and the duration agreed. Removing or changing one is "edit"; "nahi" / cancel closes the card.
    {
      const open = discountSetup.get(m.chatId);
      const norm = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (open && open.quick && row && Number(open.accountId) === Number(row.id) && ['confirm', 'confirmChange', 'duration', 'bulkConfirm', 'bulkDuration'].includes(open.step)) {
        const prior = /^bulk/.test(open.step) ? (open.bulk && open.bulk.ok) || [] : open.draft && open.draft.target ? [{ d: open.draft, durSet: open.step !== 'duration' }] : [];
        const fresh = (Array.isArray(want && want.rules) && want.rules.length ? want.rules : [want]).filter((x) => x && x.target);
        const key = (k, x) => (k === 'part' ? 'P' : 'B') + norm(x);
        const said = new Set(fresh.map((x) => key(x.kind === 'part' ? 'part' : 'brand', x.target)));
        // Said again (a new % or ₹ for one on the card): its duration stays unless this message gives one.
        const was = (x) => prior.find((p) => key(p.d.kind, p.d.target) === key(x.kind === 'part' ? 'part' : 'brand', x.target)) || null;
        const freshW = fresh.map((x) => (was(x) ? { ...x, _was: was(x) } : x));
        const kept = prior.filter((x) => !said.has(key(x.d.kind, x.d.target))).map((x) => ({ kind: x.d.kind, target: x.d.target, percent: x.d.minPrice ? undefined : x.d.value, salePrice: x.d.minPrice || undefined, minQty: x.d.minQty, _prior: x }));
        if (fresh.length && (kept.length || (/^bulk/.test(open.step) && freshW.some((x) => x._was)))) {
          store.log(this.key, `${m.chatId}: ${fresh.length} rule(s) for ${row.name} onto the open card (${kept.length} kept)`);
          return this.quickDiscountBatch(m, row, [...freshW, ...kept], want.duration, t);
        }
        // The one rule on a single card said again (a new % or ₹): the single card, its duration kept unless said anew.
        const same = fresh.length === 1 && freshW[0]._was;
        if (same && same.durSet && same.d.durationLabel && !want.durationKnown && !(want.duration && this.durationSaid(m, want.duration))) want = { ...fresh[0], durationKnown: { days: same.d.days || null, label: same.d.durationLabel } };
      }
    }
    // SEVERAL IN ONE MESSAGE ("maruti 10%, hyundai 8%, milex 33%") — one card, one haan, one batch (founder, 11 Dec).
    const many = Array.isArray(want && want.rules) ? want.rules.filter((x) => x && x.target) : [];
    if (many.length > 1) return this.quickDiscountBatch(m, row, many, want.duration, t);
    if (many.length === 1) want = { ...many[0], duration: want.duration || many[0].duration };
    // A SALE PRICE IN ₹ for a part (founder, 11 Dec: "add ₹ price too") — turned into a % against the portal's MRP.
    const price = want && want.salePrice != null && want.salePrice !== '' ? Number(want.salePrice) : null;
    let pct = Number(want && want.percent);
    if (price == null && !(pct > 0 && pct < 100)) return { quick: false, why: 'the discount must be a % between 0 and 100' };
    if (!row || !row.id) return { quick: false, why: 'no customer is chosen' };
    const kind = want.kind === 'part' ? 'part' : 'brand';
    if (price != null && kind === 'brand') return { quick: false, why: 'a brand takes a % only, not a price in ₹' };
    const asked = String(want.target || '').trim();
    if (!asked) return { quick: false, why: `which ${kind} was not said` };
    const norm = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const minQ = Number(want.minQty);
    if (want.minQty != null && !(minQ >= 1 && minQ <= 100000)) return { quick: false, why: 'the minimum quantity must be a whole number, 1 or more' };
    const d = { kind, value: pct, minQty: minQ >= 1 ? Math.round(minQ) : 1, maxQty: null, minAmount: null, maxAmount: null };
    if (kind === 'brand') {
      const f = await require('../core/discountCheck').findBrand(asked);
      if (f.options) return { quick: false, why: `"${asked}" matches more than one brand`, brandOptions: f.options.slice(0, 9) };
      if (!f.pick) return { quick: false, why: `"${asked}" is not a brand on the portal${f.near && f.near.length ? ' — did you mean ' + f.near.slice(0, 4).join(' / ') + '? ask them' : ''}`, brandOptions: f.near && f.near.length ? f.near : undefined };
      d.target = f.pick;
    } else {
      const [line] = await availability.resolve([{ item: asked, qty: 1 }]).catch(() => []);
      const found = line && line.source !== 'unidentified' && line.source !== 'unknown' && line.partNo;
      if (!found || norm(line.partNo) !== norm(asked)) {
        // A PART NAMED, NOT NUMBERED (live 15 Dec, Ronak: "abro engine flush iska sale rate 50 rkhna hai 30 days" — Abro
        // calls it "Motor Flush"): the portal's closest parts, for them to pick one; quick again with its number.
        const partOptions = await this.discountPartOptions(asked).catch(() => []);
        return { quick: false, why: `part number "${asked}" is not found exactly on the portal`, ...(partOptions.length ? { partOptions } : {}) };
      }
      d.target = line.partNo;
      d.partName = discountSetup.partNameOf(line, d.target) || null;
      // MRP: the price call, else the MRP the part search just gave, else the price call once more (live 15 Dec, Ronak,
      // GOODWILL MOTORS: "CT5W30SS50L … 13000 ka sale rate" refused "no MRP" while the search had MRP ₹27,958 — one
      // price call failed; the same call worked two minutes later).
      const mrp = (await this.mrpOf(d.target, Number(row.id))) || (Number(line.mrp) > 0 ? Number(line.mrp) : null) || (await this.mrpOf(d.target, Number(row.id)));
      if (mrp) d.mrp = mrp;
      if (price != null) {
        if (!d.mrp) return { quick: false, why: `the portal has no MRP for ${d.target}, so a price in ₹ cannot be turned into a % — give a % instead` };
        const p = discountSetup.pctFromPrice(d.mrp, price);
        if (p === null) return { quick: false, why: `the price ₹${price} must be below the MRP (₹${d.mrp})` };
        pct = p;
        d.value = p;
        d.minPrice = price;
      }
    }
    const accountId = Number(row.id);
    const dl = await portal.dealerIdForAccount(accountId, row).catch((e) => ({ dealerId: null, why: require('../core/portalWhy').plainWhy(e).en }));
    if (!dl.dealerId) return { quick: false, why: `a discount cannot be set for ${row.name}: ${dl.why}` };
    const agent = customerCreate.agentName(m.from);
    const st = {
      mode: 'change',
      step: 'confirm',
      draft: d,
      count: 0,
      quick: true,
      setBy: agent || m.profileName || m.from,
      customer: row.name,
      accountId,
      dealerId: dl.dealerId,
      odooPartnerId: dl.odooPartnerId || null,
      lookedUpRow: { ...row },
    };
    st.rules = await this.loadDiscountRules(st);
    d.ruleName = discountSetup.ruleName(st.customer, d.target, d.value);
    salesOrder.rememberLookedUp(m.chatId, row);
    const same = this.sameRuleOf(st, d);
    if (same && Number(same.value) === Number(pct)) return { quick: false, why: `${st.customer} already has ${d.target} at ${pct}% — nothing to change` };
    // HOW LONG IS ALWAYS ASKED unless the message said it (founder, 11 Dec: "duration questions is mandatory if its not
    // in message then bot ask this question"). A change keeps its rule's own dates, so it is not asked there.
    // want.durationKnown: the duration already agreed on the card being edited (editDiscount) — kept, not asked again.
    const dur = want.durationKnown || (want.duration && this.durationSaid(m, want.duration) ? this.saneDuration(want.duration) : null);
    if (want.duration && !dur) store.log(this.key, `${m.chatId}: quick discount — duration "${want.duration}" not taken (not in the agent's own words, or out of range); asking`);
    if (!same && !dur) {
      st.step = 'duration';
      discountSetup.save(m.chatId, st);
      store.log(this.key, `${m.chatId}: quick discount ${d.kind} ${d.target} ${pct}% for ${st.customer} — asking how long`);
      await this.askDiscount(
        m,
        t(`${d.target} — ${pct}% for ${st.customer}.\nFor how long? (e.g. 30 days, 3 months, 1 year, or "always")`, `${d.target} — ${pct}% (${st.customer}).\nKitne time ke liye? (jaise 30 din, 3 mahine, 1 saal, ya "hamesha")`),
        undefined,
        t,
      );
      return { quick: true, askedDuration: true };
    }
    if (dur) {
      d.days = dur.days;
      d.durationLabel = dur.label;
    }
    if (same) {
      st.rule = same;
      st.step = 'confirmChange';
      discountSetup.save(m.chatId, st);
      store.log(this.key, `${m.chatId}: quick discount ${d.target} ${pct}% for ${st.customer} — already has rule #${same.id} at ${same.value}%, shown as a change`);
      const priced = d.mrp ? `\nMRP ${money(d.mrp)}: ${money(discountSetup.priceAt(d.mrp, same.value))} → ${money(discountSetup.priceAt(d.mrp, pct))}` : '';
      await this.askDiscount(
        m,
        t(
          `${st.customer} already has a ${d.target} rule: ${same.value}%. There can be only one, so this changes it to *${pct}%*.${priced}\n\nSend this change for approval?`,
          `${st.customer} ka ${d.target} pe pehle se ${same.value}% ka rule hai. Ek ${kind === 'part' ? 'part' : 'brand'} pe ek hi rule hota hai — isi ko *${pct}%* kar dete hain.${priced}\n\nYe change approval ke liye bhejun?`,
        ),
        [
          { id: 'DSC_YES', title: t('Yes', 'Haan') },
          { id: 'DSC_NO', title: t('No', 'Nahi') },
        ],
        t,
      );
      return { quick: true, change: true };
    }
    discountSetup.save(m.chatId, st);
    store.log(this.key, `${m.chatId}: quick discount ${d.kind} ${d.target} ${pct}% for ${st.customer} — defaults taken, card shown`);
    const priced = d.mrp ? `\nMRP ${money(d.mrp)} → ${money(discountSetup.priceAt(d.mrp, d.value))}` : '';
    await this.askDiscount(m, discountSetup.describe(d, t) + priced + '\n\n' + t('Send this rule to the Dealer Portal for approval?', 'Ye rule Dealer Portal pe approval ke liye bhejun?'), [
      { id: 'DSC_YES', title: t('Yes', 'Haan') },
      { id: 'DSC_NO', title: t('No, start again', 'Nahi, dobara') },
    ], t);
    return { quick: true };
  }

  // Several brands / exact parts with their % in one message: each checked as one rule (core/discountCheck — the
  // portal's brand, the part and its MRP, a rule already there becomes a change); a part not found EXACTLY is left
  // out and said so, never swapped for a near one. How long is asked once for the new rules unless the message said
  // it; then ONE card, and the agent's own haan sends them as one batch (bulkDiscountSend: OK DSB-… decides all).
  async quickDiscountBatch(m, row, wants, duration, t) {
    if (!row || !row.id) return { quick: false, why: 'no customer is chosen' };
    const accountId = Number(row.id);
    const dl = await portal.dealerIdForAccount(accountId, row).catch((e) => ({ dealerId: null, why: require('../core/portalWhy').plainWhy(e).en }));
    if (!dl.dealerId) return { quick: false, why: `a discount cannot be set for ${row.name}: ${dl.why}` };
    const norm = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const input = wants.slice(0, 20).map((w, i) => ({ row: i + 1, kind: w.kind === 'part' ? 'part' : 'brand', target: String(w.target).trim(), percent: w.percent, salePrice: w.kind === 'part' ? w.salePrice : undefined, minQty: w.minQty }));
    const priorOf = (r) => (wants[r - 1] && wants[r - 1]._prior) || null;
    const wasOf = (r) => (wants[r - 1] && wants[r - 1]._was) || null;
    const durSaid = duration && this.durationSaid(m, duration) ? this.saneDuration(duration) : null;
    // A brand given a price in ₹: left out and said so (a brand takes a % only).
    const brandPriced = wants.slice(0, 20).map((w, i) => ({ w, row: i + 1 })).filter((x) => x.w.kind !== 'part' && x.w.salePrice != null && x.w.salePrice !== '' && !(Number(x.w.percent) > 0));
    const checked = await bulkDiscount.checkAll(input, { row: { id: accountId, name: row.name }, dealer: { dealerId: dl.dealerId }, bot: this });
    const asked = (x) => input.find((r) => r.row === x.row) || {};
    const ok = [];
    // One already on the open card and said again under another name (HighQ / HI-Q): the new one counts, quietly.
    const bad = checked.bad.filter((b) => !brandPriced.some((x) => x.row === b.row) && !(priorOf(b.row) && /already in this sheet above/.test(String(b.why)))).map((b) => ({ target: b.target, why: String(b.why).replace(/is already in this sheet above/, 'is said twice — the first one is taken') }));
    for (const w of wants.slice(20)) bad.push({ target: w.target, why: 'only 20 rules at a time — send this one again after' });
    for (const x of brandPriced) bad.push({ target: x.w.target, why: 'a brand takes a % only, not a price in ₹' });
    for (const x of checked.ok) {
      const a = asked(x);
      if (x.d.kind === 'part' && norm(x.d.target) !== norm(a.target)) bad.push({ target: a.target, why: 'not found exactly as a part number' });
      else {
        // From the open card, at the same value: its duration stays as agreed.
        // From the open card: its duration stays as agreed — also when only its % / ₹ was said again, unless this
        // message gives a new one (11 Dec, live, Ronak: "Easy Star 1390 rupaye karna hai" asked "kitne time?" again).
        const p = priorOf(x.row) || (!durSaid && wasOf(x.row));
        if (p && !x.change && p.durSet) Object.assign(x, { durSet: true }), Object.assign(x.d, { days: p.d.days, durationLabel: p.d.durationLabel });
        ok.push(x);
      }
    }
    if (!ok.length) return { quick: false, why: 'none of them can be set: ' + bad.map((b) => `${b.target} — ${b.why}`).join('; ') };
    const st = {
      mode: 'change',
      step: 'bulkConfirm',
      draft: {},
      count: 0,
      quick: true,
      setBy: customerCreate.agentName(m.from) || m.profileName || m.from,
      customer: row.name,
      accountId,
      dealerId: dl.dealerId,
      odooPartnerId: dl.odooPartnerId || null,
      lookedUpRow: { ...row },
      bulk: { ok, bad, by: 'message' },
    };
    salesOrder.rememberLookedUp(m.chatId, row);
    const dur = duration && this.durationSaid(m, duration) ? this.saneDuration(duration) : null;
    // The duration in this message is for the rules said in it — one already on the open card keeps its own, or is asked.
    if (dur) this.setBatchDuration(st, dur, true, (x) => !priorOf(x.row));
    if (this.batchNeedsDuration(st).length) {
      // ONE BY ONE (founder, 11 Dec: "bot ask one by one duration question for each brand").
      st.step = 'bulkDuration';
      discountSetup.save(m.chatId, st);
      store.log(this.key, `${m.chatId}: quick discount batch for ${row.name} — ${ok.length} ready, ${bad.length} not; asking how long, rule by rule`);
      const list = ok.map((x, i) => `${i + 1}. ${bulkDiscount.ruleLine(x)}`).join('\n');
      await this.askDiscount(m, `*${row.name}*\n${list}\n\n` + this.batchDurationAsk(st, t), undefined, t);
      return { quick: true, askedDuration: true, ready: ok.length, notTaken: bad };
    }
    discountSetup.save(m.chatId, st);
    store.log(this.key, `${m.chatId}: quick discount batch for ${row.name} — ${ok.length} ready, ${bad.length} not; card shown`);
    await this.askDiscount(m, this.quickBatchCard(st, t), [
      { id: 'DSC_YES', title: t('Yes', 'Haan') },
      { id: 'DSC_NO', title: t('No', 'Nahi') },
    ], t);
    return { quick: true, ready: ok.length, notTaken: bad };
  }

  // CHANGING THE CARD (founder, 11 Dec: "bot should be agentic and understand the msg do what agent saying with
  // guardrails"; live, Shubham Maurya at the FORD 7% card: "Brand ford nahi rahega, usko Maruti kar do"). What the
  // agent changes — brand or part, %, ₹ price, how long, min qty; on a card of several, which one, or removing / adding
  // one — is put through the same checks as when it was first asked (the portal's brand, the exact part, 0–100%, a
  // price below MRP, a duration in his own words, one rule per brand or part). A change that fails keeps the old card.
  // The new card is shown, and only his own haan after it sends.
  // ch: { which?, remove?, kind?, target?, percent?, salePrice?, duration?, minQty? }
  // -> { ok: true, card shown } | { ok: false, why } (nothing changed)
  async editDiscount(m, ch, t) {
    const st = discountSetup.get(m.chatId);
    if (!st) return { ok: false, why: 'no discount is being set up' };
    ch = ch || {};
    if (st.bulk && st.bulk.by === 'message' && ['bulkDuration', 'bulkConfirm'].includes(st.step)) return this.editDiscountBatch(m, st, ch, t);
    const d = st.draft || {};
    if (!['confirm', 'confirmChange', 'duration', 'valueMode', 'value', 'minQty', 'maxQty', 'minAmount', 'maxAmount'].includes(st.step) || !d.target || !st.accountId) {
      return { ok: false, why: 'there is no rule on a card to change yet — answer the question the setup is on' };
    }
    if (ch.remove) return { ok: false, why: 'one rule only — to drop it, say no (nothing is sent)' };
    const kind = ch.kind || d.kind;
    const target = ch.target || d.target;
    const sameThing = String(target).toUpperCase().replace(/[^A-Z0-9]/g, '') === String(d.target).toUpperCase().replace(/[^A-Z0-9]/g, '') && kind === d.kind;
    const want = { kind, target, minQty: ch.minQty != null ? ch.minQty : d.minQty || 1 };
    if (ch.percent != null) want.percent = ch.percent;
    else if (ch.salePrice != null) want.salePrice = ch.salePrice;
    else if (d.minPrice && sameThing && kind === 'part') want.salePrice = d.minPrice;
    else want.percent = d.value;
    if (ch.duration) want.duration = ch.duration;
    else if (d.durationLabel) want.durationKnown = { days: d.days == null ? null : d.days, label: d.durationLabel };
    const row = st.lookedUpRow && st.lookedUpRow.id ? st.lookedUpRow : { id: st.accountId, name: st.customer };
    const before = JSON.parse(JSON.stringify(st));
    discountSetup.cancel(m.chatId);
    const r = await this.quickDiscount(m, row, want, null, t).catch((e) => ({ quick: false, why: String((e && e.message) || e).slice(0, 120) }));
    if (!r.quick) {
      discountSetup.save(m.chatId, before);
      store.log(this.key, `${m.chatId}: discount card change refused (${r.why}) — the card stays as it was`);
      return { ok: false, why: r.why, ...(r.brandOptions ? { brandOptions: r.brandOptions } : {}) };
    }
    if (ch.duration && !want.durationKnown && r.askedDuration) store.log(this.key, `${m.chatId}: discount card change — "${ch.duration}" not in his own words, how long asked`);
    store.log(this.key, `${m.chatId}: discount card changed: ${JSON.stringify(ch).slice(0, 160)}`);
    return { ok: true, askedDuration: Boolean(r.askedDuration), change: Boolean(r.change) };
  }

  // The same, on a card of several (quickDiscountBatch). which: the rule's number on the card, or its brand / part.
  async editDiscountBatch(m, st, ch, t) {
    const norm = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const ok = st.bulk.ok;
    let i = -1;
    if (ch.which != null && /^\d+$/.test(String(ch.which).trim())) i = Number(ch.which) - 1;
    else if (ch.which) i = ok.findIndex((x) => norm(x.d.target) === norm(ch.which));
    if (i < 0 && ch.target && !ch.which) i = ok.findIndex((x) => norm(x.d.target) === norm(ch.target));
    const adding = i < 0 && ch.target && !ch.which && !ch.remove;
    if (!adding && (i < 0 || i >= ok.length)) return { ok: false, why: `which rule? say its number on the card (1 to ${ok.length}) or its brand / part` };
    const before = JSON.parse(JSON.stringify(st));
    const fail = (why) => (discountSetup.save(m.chatId, before), { ok: false, why });
    if (ch.remove) {
      const gone = ok.splice(i, 1)[0];
      if (!ok.length) {
        discountSetup.cancel(m.chatId);
        store.log(this.key, `${m.chatId}: discount batch — the last rule removed, nothing left, closed`);
        await this.askDiscount(m, t('Removed — no rule left, so nothing will be sent.', 'Hata diya — koi rule nahi bacha, kuch nahi bhejenge.'), undefined, t);
        return { ok: true, closed: true };
      }
      store.log(this.key, `${m.chatId}: discount batch — ${gone.d.target} removed`);
    } else {
      const old = adding ? null : ok[i];
      const kind = ch.kind || (old ? old.d.kind : 'brand');
      const target = ch.target || (old && old.d.target);
      if (adding && ch.percent == null && ch.salePrice == null) return fail(`how much for ${ch.target}? a % (or a ₹ price for a part)`);
      const input = { row: 1, kind, target };
      if (ch.percent != null) input.percent = ch.percent;
      else if (ch.salePrice != null) input.salePrice = ch.salePrice;
      else if (old && old.d.minPrice && kind === 'part') input.salePrice = old.d.minPrice;
      else input.percent = old.d.value;
      if (ch.minQty != null) input.minQty = ch.minQty;
      else if (old) input.minQty = old.d.minQty;
      const checked = await bulkDiscount.checkAll([input], { row: { id: st.accountId, name: st.customer }, dealer: { dealerId: st.dealerId }, bot: this });
      const x = checked.ok[0];
      if (!x) return fail((checked.bad[0] && checked.bad[0].why) || 'that cannot be set');
      if (x.d.kind === 'part' && norm(x.d.target) !== norm(target)) return fail(`part number "${target}" is not found exactly on the portal`);
      if (ok.some((y, j) => j !== i && y.d.kind === x.d.kind && norm(y.d.target) === norm(x.d.target))) return fail(`${x.d.target} is already on the card`);
      const sameThing = old && norm(old.d.target) === norm(x.d.target);
      if (sameThing && old.durSet && !ch.duration) {
        x.d.days = old.d.days;
        x.d.durationLabel = old.d.durationLabel;
        x.durSet = true;
      }
      if (adding) ok.push(x);
      else ok[i] = x;
    }
    if (ch.duration && !ch.remove) {
      const x = adding ? ok[ok.length - 1] : ok[i];
      const dur = this.durationSaid(m, ch.duration) ? this.saneDuration(ch.duration) : null;
      if (dur && !x.change) {
        x.d.days = dur.days;
        x.d.durationLabel = dur.label;
        x.durSet = true;
      } else if (!dur) store.log(this.key, `${m.chatId}: discount batch change — "${ch.duration}" not in his own words or out of range, asked`);
    }
    store.log(this.key, `${m.chatId}: discount batch card changed: ${JSON.stringify(ch).slice(0, 160)}`);
    if (this.batchNeedsDuration(st).length) {
      st.step = 'bulkDuration';
      discountSetup.save(m.chatId, st);
      const list = ok.map((x, k) => `${k + 1}. ${bulkDiscount.ruleLine(x)}`).join('\n');
      await this.askDiscount(m, `*${st.customer}*\n${list}\n\n` + this.batchDurationAsk(st, t), undefined, t);
      return { ok: true, askedDuration: true };
    }
    st.step = 'bulkConfirm';
    discountSetup.save(m.chatId, st);
    await this.askDiscount(m, this.quickBatchCard(st, t), [
      { id: 'DSC_YES', title: t('Yes', 'Haan') },
      { id: 'DSC_NO', title: t('No', 'Nahi') },
    ], t);
    return { ok: true };
  }

  // A duration read from words, within reason: up to 5 years, or none ("16510M68K10 ke 5 pc" is not 16510 days).
  saneDuration(text) {
    const dur = discountSetup.readDuration(text);
    if (!dur) return null;
    if (dur.days != null && (dur.days < 1 || dur.days > 1825)) return null;
    return dur;
  }

  // Did the agent himself say this duration? Its number(s), or an "always" word, in his own message. Outside the
  // assistant (no _said) it is his own by definition.
  durationSaid(m, dur) {
    if (!m || !m._said) return true;
    // Their own words: this message, and what they wrote in this chat in the last 15 minutes (live 15 Dec, Ronak: "…13000
    // ka sale rate … 30 days ke liye" was refused for the MRP, then his "53.50%" alone — and "30 days" was asked again).
    const earlier = (() => {
      try {
        const since = Date.now() - 15 * 60 * 1000;
        return conversation
          .turns(m.chatId)
          .filter((x) => x && x.role !== 'us' && x.at >= since)
          .map((x) => x.text)
          .join('\n');
      } catch (_) {
        return '';
      }
    })();
    const own = String(m._said).toLowerCase();
    const ownAll = (own + '\n' + earlier).toLowerCase();
    const nums = String(dur || '').match(/\d+(?:\.\d+)?/g);
    // A number counts only with a time word after it ("30 din", "3 mahine") — or as his whole reply to the duration
    // question ("30"). The 10 of "maruti 10%" is not 10 days.
    const unit = '\\s*(din|dino|day|days|d|mahin\\w*|month\\w*|mon|mth|saal|sal|year\\w*|yr\\w*|varsh|haft\\w*|week\\w*|wk)\\b';
    if (nums) return nums.every((n) => new RegExp('^\\s*' + n.replace('.', '\\.') + '\\s*$').test(own) || new RegExp('(^|[^0-9.])' + n.replace('.', '\\.') + unit).test(ownAll));
    return /(hamesha|always|forever|no end|unlimited|koi limit|lifetime|permanent|skip)/.test(ownAll);
  }

  // The new rules of a batch still without a duration given, in order (a change keeps its own dates).
  batchNeedsDuration(st) {
    return st.bulk.ok.filter((x) => !x.change && !x.durSet);
  }

  // "(1/3) MILEX — 33%: kitne time ke liye?" — the next rule without a duration.
  batchDurationAsk(st, t) {
    const all = st.bulk.ok.filter((x) => !x.change);
    const x = this.batchNeedsDuration(st)[0];
    if (!x) return '';
    const n = all.indexOf(x) + 1;
    const how = x.d.minPrice ? `₹${x.d.minPrice}` : `${x.d.value}%`;
    return t(
      `(${n}/${all.length}) *${x.d.target}* — ${how}: for how long? (e.g. 30 days, 3 months, 1 year, or "always")`,
      `(${n}/${all.length}) *${x.d.target}* — ${how}: kitne time ke liye? (jaise 30 din, 3 mahine, 1 saal, ya "hamesha")`,
    );
  }

  // How long, on every NEW rule of the batch (a change keeps its rule's own dates).
  // onlyMissing: the rules that have none yet (those kept from an open card keep theirs).
  setBatchDuration(st, dur, onlyMissing = false, only = null) {
    for (const x of st.bulk.ok) {
      if (x.change || (onlyMissing && x.durSet) || (only && !only(x))) continue;
      x.d.days = dur.days;
      x.d.durationLabel = dur.label;
      x.durSet = true;
    }
    st.bulk.durationLabel = dur.label;
  }

  // The one card for a batch from one message: every rule, its validity, and what was left out.
  quickBatchCard(st, t) {
    const { ok, bad } = st.bulk;
    const labels = [...new Set(ok.filter((x) => !x.change).map((x) => x.d.durationLabel))];
    const durationLabel = labels.length === 1 ? labels[0] : null;
    const lines = ok.map((x, i) => `${i + 1}. ${bulkDiscount.ruleLine(x)}`);
    return [
      `*${st.customer}* — ${t(`${ok.length} discount rule(s)`, `${ok.length} discount rule`)}`,
      ...lines,
      t('Min qty 1 each · valid from approval', 'Har rule: min qty 1 · approval ke din se') + (durationLabel ? `, ${durationLabel}` : ''),
      ...(bad.length ? ['', t('NOT taken:', 'Ye nahi liye:'), ...bad.map((b) => `• ${b.target}: ${b.why}`)] : []),
      '',
      t(`Send these ${ok.length} for approval?`, `Ye ${ok.length} approval ke liye bhej dun?`),
    ].join('\n');
  }

  // The customer's approved, unexpired rules on the portal, as the setup keeps them (showDiscountRules, quickDiscount).
  async loadDiscountRules(st) {
    let rules = [];
    try {
      rules = (await portal.listDiscountRules()).filter((r) => Number(r.dealer_id) === Number(st.dealerId) && r.is_active !== false);
    } catch (e) {
      store.log(this.key, 'discount rules could not be read: ' + String((e && e.message) || e).slice(0, 80));
    }
    rules = rules.filter((r) => String(r.approval_status || '').toUpperCase() === 'APPROVED' && !(r.valid_to && new Date(r.valid_to).getTime() < Date.now()));
    return rules.slice(0, 9).map((r) => ({
      id: r.rule_id || r.id,
      name: r.rule_name,
      type: r.rule_type,
      brand: r.brand,
      partNo: r.part_no,
      value: Number(r.discount_value),
      mode: r.discount_mode,
      minQty: r.min_qty || null,
      maxQty: r.max_qty || null,
      validFrom: r.valid_from || null,
      validTo: r.valid_to || null,
    }));
  }

  async showDiscountRules(m, st, reply, t) {
    let rules = [];
    try {
      rules = (await portal.listDiscountRules()).filter((r) => Number(r.dealer_id) === Number(st.dealerId) && r.is_active !== false);
    } catch (e) {
      store.log(this.key, 'discount rules could not be read: ' + String((e && e.message) || e).slice(0, 80));
    }
    // ONLY WHAT THE SUPER ADMIN APPROVED IS THE CUSTOMER'S DISCOUNT (founder,
    // 8 Oct: "if in portal discount rejected then discount not shown in
    // anywhere, discount only show when it approve by super admin"; live,
    // Ronak: Moto Speed's "MARUTI ACCESSORIES 30% — 30%", rule #3855, rejected,
    // was listed among their rules as if they had it). Rejected, still pending
    // and expired rules are not listed.
    rules = rules.filter((r) => String(r.approval_status || '').toUpperCase() === 'APPROVED' && !(r.valid_to && new Date(r.valid_to).getTime() < Date.now()));
    st.rules = rules.slice(0, 9).map((r) => ({
      id: r.rule_id || r.id,
      name: r.rule_name,
      type: r.rule_type,
      brand: r.brand,
      partNo: r.part_no,
      value: Number(r.discount_value),
      mode: r.discount_mode,
      minQty: r.min_qty || null,
      maxQty: r.max_qty || null,
      validFrom: r.valid_from || null,
      validTo: r.valid_to || null,
    }));
    if (!st.rules.length) {
      st.step = 'type';
      discountSetup.save(m.chatId, st);
      return this.askDiscount(
        m,
        t(`${st.customer} has no discount rule yet. A new one — brand-wise or part-wise?`, `${st.customer} ka abhi koi discount rule nahi hai. Naya rule — Brand wise ya Part wise?`),
        this.discountTypeButtons(t),
        t,
      );
    }
    st.step = 'pickRule';
    discountSetup.save(m.chatId, st);
    const list = st.rules
      .map((r, i) => `${i + 1}. ${r.name || r.brand || r.partNo || 'All parts'} — ${r.value}${String(r.mode).toUpperCase() === 'FLAT' ? ' (flat ₹)' : '%'}`)
      .join('\n');
    return reply(
      t(
        `${st.customer}'s discount rules:\n${list}\n\nWhich one to change? Send its number — or "new" for a new rule.`,
        `${st.customer} ke discount rules:\n${list}\n\nKaunsa change karna hai? Number bhejiye — ya naye rule ke liye "naya".`,
      ),
    );
  }

  // A CHANGE TO A RULE THAT EXISTS, sent as soon as the new figure is known.
  // There used to be one more "Send for approval?" first, and a customer who
  // wrote anything else next — "Maruti part btao" — had it read as a no: the
  // change was dropped and the Sales Head never heard of it (25 Sep, live).
  // The Super Admin's approval on the portal is the check; this one only
  // lost requests.
  async sendDiscountChange(m, st, submit, reply, t) {
    const r = st.rule;
    const d = st.draft;
    discountSetup.cancel(m.chatId);
    const askedByCustomer = /^customer/.test(String(st.setBy || ''));
    const { sent } = await submit('change', {
      ruleId: r.id,
      oldValue: r.value,
      oldName: r.name,
      oldRule: { minQty: r.minQty, maxQty: r.maxQty, validFrom: r.validFrom, validTo: r.validTo },
      customerPhone: askedByCustomer ? m.from : null,
    });
    const head = `${r.name || d.target}: ${r.value}% → ${d.value}%.`;
    if (!sent.ok) return reply(head + '\n' + t(`Could not put it on the portal: ${sent.why}. Please try again.`, `Portal pe nahi daal paya: ${sent.why}. Dobara try kijiye.`));
    return reply(head + '\n' + this.discountSentText(sent, t));
  }

  // The portal's MRP for a part, for the price question.
  // Parts the portal has for words a staff member used instead of a part number: the whole phrase, then each word, ranked
  // by how many of their words the part's name and number hold (a brand word counts). -> [{ partNo, name }], at most 6.
  async discountPartOptions(asked) {
    const words = String(asked || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
    if (!words.length) return [];
    const seen = new Map();
    const add = (r) => {
      for (const x of (r && r.top) || []) if (x && x.partNo && !seen.has(x.partNo)) seen.set(x.partNo, { partNo: x.partNo, name: String(x.name || '').split('|').map((y) => y.trim()).filter(Boolean).join(' · ').slice(0, 90) });
    };
    add(await portal.searchByName(String(asked)).catch(() => null));
    for (const w of words) add(await portal.searchByName(w).catch(() => null));
    const score = (o) => words.filter((w) => (o.name + ' ' + o.partNo).toLowerCase().includes(w)).length;
    const all = [...seen.values()].map((o) => ({ ...o, hits: score(o) })).filter((o) => o.hits > 0);
    const best = Math.max(0, ...all.map((o) => o.hits));
    return all.filter((o) => o.hits === best).slice(0, 6).map(({ partNo, name }) => ({ partNo, name }));
  }

  async mrpOf(partNo, accountId) {
    try {
      const got = await rates.prices([partNo], { ctx: accountId ? { buyerId: accountId } : null });
      const p = got.get(rates.norm(partNo));
      return p && p.mrp ? Number(p.mrp) : null;
    } catch (e) {
      return null;
    }
  }

  // A yes/no step of the discount setup, answered in the agent's own words:
  // the model reads the reply against the question (core/replyReader). A
  // tapped button needs no reading.
  // -> { answer: 'yes'|'no'|'unclear'|'new', say? } — `say` is Gemini's own
  // line back when it cannot tell, used instead of the same question again.
  async readDiscountYesNo(m, said, question, options) {
    if (m.buttonId === 'DSC_YES' || m.buttonId === 'DSC_MORE_YES') return { answer: 'yes' };
    if (m.buttonId === 'DSC_NO' || m.buttonId === 'DSC_MORE_NO') return { answer: 'no' };
    // Already read at the top of answerDiscount: only an answer gets here,
    // and its value is the yes or the no.
    if (m._read) {
      const v = String(m._read.value || '').toLowerCase();
      return { answer: v === 'yes' || v === 'no' ? v : 'unclear' };
    }
    return replyReader.readReply({ question, reply: said, options, phone: store.normPhone(m.from) });
  }

  // "Discount kaise set karna hai — percentage (%) mein ya sale rate (₹) mein?"
  discountModeQuestion(target, mrp, t) {
    const head = target && mrp ? `${target} — MRP ${discountSetup.money(mrp)}.\n` : '';
    return head + t('How do you want to set the discount?\n1. Percentage (%)\n2. Sale rate (₹)', 'Discount kaise set karna hai?\n1. Percentage (%) mein\n2. Sale rate (₹) mein');
  }

  async answerDiscount(m, said, reply, t) {
    const st = discountSetup.get(m.chatId);
    const d = st.draft;
    const money = discountSetup.money;
    // THE AGENT'S OWN HAAN, TO A SUMMARY HE HAS SEEN (founder, 31 Oct: "bot
    // never directly send discount approval before showing to agent and
    // taking his haan"). 30 Oct, live, Rahul Sinha: he wrote only "CUSTOMER NE
    // 6400 PAYMENTS KIYE HAI PURA ITEMS KA"; the staff assistant answered the
    // whole form itself — part, rate, four skips, "hamesha" and "haan" — in
    // one turn, and DSC-SCAR went to Arun Sir unseen. A step that sends rules
    // for approval takes its yes from the assistant only when the question was
    // put in an earlier message of the agent's and his own words now say yes.
    const GATED = ['confirm', 'confirmChange', 'bulkConfirm'];
    const turnOf = (msg) => String((msg && msg.id) || '').split(':desk')[0];
    // ONE RULE PER BRAND OR PART (founder, 16 Nov; live, Ronak: "naya" MARUTI 14% for Auto Master, who has MARUTI
    // 12%, rule 6085 — approved by Arun Sir, and the portal refused it). Asked for the % of a new rule the customer
    // already has one for, the agent is told, and it becomes a change to that rule.
    const sameRule = () => (st.rule ? null : this.sameRuleOf(st, d));
    const asChange = (rule) => {
      st.rule = rule;
      st.step = 'changeValue';
      discountSetup.save(m.chatId, st);
      store.log(this.key, `${m.chatId}: ${st.customer} already has rule #${rule.id} on ${d.target} (${rule.value}%) — the new rule becomes a change to it`);
      return t(
        `${st.customer} already has a ${d.target} rule: ${rule.value}%. There can be only one, so I will change that one.`,
        `${st.customer} ka ${d.target} pe pehle se ${rule.value}% ka rule hai. Ek ${d.kind === 'part' ? 'part' : 'brand'} pe ek hi rule ho sakta hai — isi ko badal dete hain.`,
      );
    };
    const next = (step, text, buttons) => {
      const same = ['value', 'valueMode'].includes(step) ? sameRule() : null;
      if (same) return this.askDiscount(m, asChange(same) + '\n' + t('New discount %?', 'Naya discount %?'), undefined, t);
      st.step = step;
      discountSetup.save(m.chatId, st);
      return this.askDiscount(m, text, buttons, t);
    };
    if ((m._desk || m._viaTool) && !m.buttonId && GATED.includes(st.step)) {
      const shownBefore = Boolean(st.askedOn) && st.askedOn !== turnOf(m);
      const own = shownBefore && m._said ? await this.readDiscountYesNo({ ...m, _read: null, buttonId: null }, m._said, st.lastAsked || '', { yes: 'send it for approval', no: 'do not send it' }).catch(() => null) : null;
      const theirs = own && own.answer;
      if (theirs === 'no') said = m._said;
      else if (theirs !== 'yes') {
        store.log(this.key, `${m.chatId}: discount ${st.step} — the assistant's "${String(said).slice(0, 30)}" is not the agent's own yes (${shownBefore ? 'he wrote "' + String(m._said || '').slice(0, 40) + '"' : 'summary not shown to him yet'}) — shown, not sent`);
        return next(st.step, st.lastAsked || t('Send this rule for approval? Yes or no.', 'Ye rule approval ke liye bhejun? Haan ya Nahi.'));
      }
    }
    const skipHint = t(' ("skip" if none)', ' (nahi hai to "skip")');

    // BULK, FROM AN EXCEL FILE (founder, 9 Oct): at the brand / part question
    // a sheet of rules instead of one (core/bulkDiscount); "format" sends the
    // template; then one yes sends them all for approval as one batch.
    if (['type', 'target', 'bulkConfirm'].includes(st.step) && bulkDiscount.isSheetFile(m)) return this.bulkDiscountFile(m, st, reply, t);
    if (['type', 'target'].includes(st.step) && ['format', 'template', 'sample', 'excel format', 'excel template', 'bulk', 'excel'].includes(String(said || '').trim().toLowerCase())) return this.sendBulkTemplate(m, st, reply, t);
    // The card of several rules from one message (quickDiscountBatch): read like the single card — a bare yes or no,
    // else the model; a message of its own ("16510M68K10 ke 5 pc") is not an answer and goes on, the card waits.
    if (st.step === 'bulkConfirm' && st.bulk && st.bulk.by === 'message' && !m.buttonId && !/^(haan+|han|ha|yes|ok|okay|ji|bhej do|bhejo|send)[\s.!]*$/i.test(said) && !/^(nahi+|nhi|no|na|mat bhejo|cancel)[\s.!]*$/i.test(said)) {
      const { answer: ans, say } = await this.readDiscountYesNo(m, said, st.lastAsked || '', { yes: 'send these rules for approval', no: 'do not send them' });
      if (ans === 'new') return null;
      if (ans === 'yes') return this.bulkDiscountSend(m, st, reply, t);
      if (ans === 'no') {
        discountSetup.cancel(m.chatId);
        return reply(t('Okay — nothing sent.', 'Theek hai — kuch nahi bheja.'));
      }
      return next('bulkConfirm', say || t(`Send these ${st.bulk.ok.length} for approval? Yes or no.`, `Ye ${st.bulk.ok.length} approval ke liye bhej dun? Haan ya Nahi.`));
    }
    if (st.step === 'bulkConfirm') {
      if (discountSetup.YES.test(said) || m.buttonId === 'DSC_YES') return this.bulkDiscountSend(m, st, reply, t);
      if (discountSetup.NO.test(said) || discountSetup.LATER.test(said) || m.buttonId === 'DSC_NO') {
        discountSetup.cancel(m.chatId);
        return reply(t('Okay — nothing sent.', 'Theek hai — kuch nahi bheja.'));
      }
      if (st.bulk && st.bulk.by === 'message') return next('bulkConfirm', t(`Send these ${st.bulk.ok.length} for approval? Yes or no.`, `Ye ${st.bulk.ok.length} approval ke liye bhej dun? Haan ya Nahi.`));
      return reply(t('Send these for approval? (yes / no) — or send a corrected file.', 'Ye approval ke liye bhej dun? (haan / nahi) — ya theek ki hui file bhejiye.'));
    }

    // "BRAND WISE OR PART WISE?" ANSWERED WITH THE BRAND ITSELF (8 Oct, live,
    // Ronak: "MARUTI ACCESSORIES - 30%", "MARUTI ACCESSORIES", "Brand -
    // MARUTI ACCESSORIES" — each met with the same question again, four times).
    // A brand the portal knows is brand-wise with that brand; a part number is
    // part-wise with that part; a % with it is the discount.
    // A BARE YES to "Brand wise ya Part wise? … skip" (16 Oct, live, Jagdish:
    // his "Ha" went past the question to the agent): yes, a discount — which
    // kind. A no is a skip, taken below.
    if (st.step === 'type' && said && !m.buttonId && require('../core/voiceOrder').readAnswer(String(said).trim().toLowerCase()) === 'yes') {
      return next('type', t('OK — brand-wise or part-wise? (No discount now? Reply *skip*.)', 'Theek hai — Brand wise ya Part wise? (Abhi discount nahi? *skip* likhiye.)'), this.discountTypeButtons(t));
    }
    if (st.step === 'type' && said && !m.buttonId) {
      const rest = String(said).replace(/^\s*(brand|part|item)\s*(wise|vise)?\s*[-:–]?\s*/i, '').trim();
      const pct = rest.match(/(\d{1,2}(?:\.\d+)?)\s*%/);
      const name = rest.replace(/[-–:,]?\s*\d{1,2}(?:\.\d+)?\s*%.*$/, '').trim();
      if (name && name.length >= 2) {
        const pn = ai.partNumberIn(name);
        if (pn && !/^\s*brand/i.test(said)) {
          d.kind = 'part';
          st.step = 'target';
          discountSetup.save(m.chatId, st);
          store.log(this.key, `${m.chatId}: discount type read from "${said}" — part-wise, ${pn}`);
          return this.answerDiscount(m, pn, reply, t);
        }
        if (!/^\s*part|^\s*item/i.test(said)) {
          const brands = await portal.listBrands(name).catch(() => []);
          const pick = brands.find((b) => b.toLowerCase() === name.toLowerCase()) || (brands.length === 1 ? brands[0] : null);
          if (pick) {
            d.kind = 'brand';
            d.target = pick;
            store.log(this.key, `${m.chatId}: discount type read from "${said}" — brand-wise, ${pick}${pct ? ', ' + pct[1] + '%' : ''}`);
            if (pct) {
              st.step = 'value';
              discountSetup.save(m.chatId, st);
              return this.answerDiscount(m, pct[1], reply, t);
            }
            return next('value', t(`${d.target} — how much discount, in %?`, `${d.target} — kitna discount (%)?`));
          }
        }
      }
    }

    // HOW LONG, SAID BEFORE IT IS ASKED (15 Dec, real-model run: "15 din" to "Brand wise ya Part wise?" got "Arre 15 din
    // nahi ji"): kept for the duration question (which is then not asked), and the same question asked again.
    if (said && !m.buttonId && ['type', 'target', 'valueMode', 'value', 'price', 'saleRate'].includes(st.step)
      && /^\s*(\d+(\.\d+)?\s*(din|dino|days?|hafte|hafta|weeks?|mahin[ae]|months?|saal|years?)|hamesha|always)(\s+(ke liye|k liye|tak|ji))*\s*$/i.test(said)) {
      const early = discountSetup.readDuration(said);
      if (early !== undefined) {
        d.earlyDuration = early;
        discountSetup.save(m.chatId, st);
        store.log(this.key, `${m.chatId}: discount "${said}" at ${st.step} is how long — kept, asked again`);
        return next(st.step, t(`Noted: ${early.label}.\n`, `Time noted: ${early.label}.\n`) + (st.lastAsked || t('Brand-wise or part-wise?', 'Brand wise ya Part wise?')));
      }
    }

    // GEMINI READS THE REPLY (founder, 29 Sep): against what this step wants
    // and the chat so far. What it makes of it replaces the patterns below;
    // the value it pulls out goes through each step's own checks, as typed.
    // A tapped button needs no reading; no model, and the patterns read it.
    let quit = discountSetup.LATER.test(said) || m.buttonId === 'DSC_LATER';
    let read = null;
    if (!m.buttonId && said && DISCOUNT_STEP[st.step]) {
      read = await replyReader.readFormReply({
        flow: 'discount rule setup for a customer',
        step: DISCOUNT_STEP[st.step](st),
        question: st.lastAsked,
        reply: said,
        phone: store.normPhone(m.from),
      });
    }
    if (read) {
      quit = read.intent === 'quit';
      if (read.intent === 'new') {
        // At "another rule?" the setup is over either way (see 'more').
        if (st.step === 'more') discountSetup.cancel(m.chatId);
        return null;
      }
      if (read.intent === 'unclear') return next(st.step, read.say || st.lastAsked || t('Sorry, once more?', 'Samajh nahi aaya — ek baar phir bhejiye?'));
      // "ZAROORI HAI?" — told kindly whether this detail is needed, then the
      // same question again (founder, 16 Oct).
      if (read.intent === 'help') return next(st.step, (read.say ? read.say + '\n\n' : '') + (st.lastAsked || ''));
      if (read.intent === 'skip') said = 'skip';
      if (read.intent === 'answer') said = read.value;
      m._read = read;
    }

    // "SKIP" AT THE FIRST QUESTION ENDS IT (founder, 6 Oct: "when bot ask for
    // discount setup on spot if agent say skip it skip that process"). On
    // Ronak's accounts "skip", "SKip all" and "baad main krte hai" were each
    // asked "Brand wise ya Part wise?" again. Later in a rule, "skip" still
    // means "none" for that one field (min qty, end date…).
    if (!quit && st.step === 'type' && (discountSetup.SKIP.test(said) || /\b(skip|baad\s*(me|mein|main|mai|m)\b|later|abhi\s*nahi|abhi\s*nhi|rehne\s*do|rhne\s*do|nahi\s*chahiye|nhi\s*chahiye|not\s*now)/i.test(String(said || '')) || (read && read.intent === 'skip'))) {
      quit = true;
    }
    if (quit) {
      discountSetup.cancel(m.chatId);
      store.log(this.key, `discount setup left (${st.count} rule(s) sent for approval)`);
      return reply(
        st.count
          ? t(`Done — ${st.count} discount rule(s) are on the Dealer Portal for a Super Admin's approval.`, `Theek hai — ${st.count} discount rule Dealer Portal pe Super Admin ke approval ke liye hain.`)
          : t('No discount rule, then. It can be set later.', 'Theek hai, koi discount rule nahi. Baad mein set ho sakta hai.'),
      );
    }
    // A price question or a part order in the middle is not an answer here.
    // (Only when Gemini did not read it: it tells a question from an answer.)
    if (!read && !m.buttonId && /\b(kitne|kitna|rate|stock|hai kya)\b|\?\s*$/i.test(said) && !['confirm', 'confirmChange'].includes(st.step)) return null;

    // Several rules from one message (quickDiscountBatch): how long, ONE RULE AT A TIME (founder, 11 Dec). Read by the
    // model above like every step — an order or a question here goes on (intent "new"), never taken as days.
    if (st.step === 'bulkDuration') {
      // The agent's own words, not the assistant's: a duration he did not write is not taken.
      if (m._viaTool && m._said && !this.durationSaid(m, said)) said = m._said;
      if (discountSetup.NO.test(said) || discountSetup.LATER.test(said)) {
        discountSetup.cancel(m.chatId);
        return reply(t('Okay — nothing sent.', 'Theek hai — kuch nahi bheja.'));
      }
      const dur = this.saneDuration(said);
      if (!dur) return next('bulkDuration', t('Like 30 days, 3 months, 1 year — or "always".', 'Jaise 30 din, 3 mahine, 1 saal — ya "hamesha".') + '\n' + this.batchDurationAsk(st, t));
      const x = this.batchNeedsDuration(st)[0];
      if (x) {
        x.d.days = dur.days;
        x.d.durationLabel = dur.label;
        x.durSet = true;
      }
      if (this.batchNeedsDuration(st).length) return next('bulkDuration', this.batchDurationAsk(st, t));
      return next('bulkConfirm', this.quickBatchCard(st, t), [
        { id: 'DSC_YES', title: t('Yes', 'Haan') },
        { id: 'DSC_NO', title: t('No', 'Nahi') },
      ]);
    }

    // The request, filed and sent to ARUN SIR for approval on WhatsApp
    // (founder, 30 Sep). On his OK it goes to the Dealer Portal and Prateek
    // Sir is asked to approve it there as Super Admin (decideDiscount).
    // -> { req, sent }
    const submit = async (type, extra) => {
      // Kept fresh while they work on this customer (the memory lasts 30 min).
      if (st.lookedUpRow) salesOrder.rememberLookedUp(m.chatId, st.lookedUpRow);
      const req = discountSetup.file({
        type,
        rule: { ...d },
        customer: st.customer,
        // Two different ids (integrations/portalContracts): the ACCOUNT the
        // agent picked, and the DEALER the portal's rules are made against.
        accountId: st.accountId || null,
        dealerId: st.dealerId || null,
        odooPartnerId: st.odooPartnerId || null,
        accountRequestId: st.accountRequestId || null,
        // The customer's own number: told when the portal decides (discountWatch).
        phone: st.phone || (st.row && (st.row.phone || st.row.mobile)) || null,
        by: st.setBy,
        byPhone: store.normPhone(m.from),
        chatId: m.chatId,
        ...extra,
      });
      approvalLog.record({ kind: 'discount', id: req.id, event: 'requested', by: st.setBy || null, customer: st.customer, detail: `${type === 'change' ? 'change ' + (extra && extra.oldValue) + '% → ' : ''}${d.kind || ''} ${d.target || ''} ${d.value}%`.trim() });
      const sent = await this.discountToApprover(req, m.chatId);
      store.log(this.key, `${req.id}: discount ${type} for ${st.customer} (${d.target || ''} ${d.value}%) ${sent.ok ? 'sent to ' + sent.approvers + ' for approval' : 'NOT sent: ' + sent.why}`);
      return { req, sent };
    };

    // Straight to the % ("MARUTI 14%" at the brand question): the same, and the % given is the new one.
    if (['value', 'valueMode'].includes(st.step)) {
      const same = sameRule();
      if (same) {
        const head = asChange(same);
        const v = discountSetup.readNumber(said);
        if (v === null || v <= 0 || v >= 100) return this.askDiscount(m, head + '\n' + t('New discount %?', 'Naya discount %?'), undefined, t);
        d.value = v;
        await reply(head);
        return this.sendDiscountChange(m, st, submit, reply, t);
      }
    }
    switch (st.step) {
      // ---- whose (agent or desk changing a customer's discount) ----
      case 'customer': {
        const n = /^(\d{1,2})[.)]?$/.exec(said);
        let row = n && st.candidates ? st.candidates[Number(n[1]) - 1] : null;
        if (!row) {
          // By phone or GST number first — one account — and by name otherwise.
          const key = salesOrder.readCustomerKey(said);
          let rows = [];
          if (key) rows = await salesOrder.findByKey(key).catch(() => []);
          // Searching by mobile only: a name or a GSTIN is not searched.
          else if (salesOrder.mobileOnly()) return next('customer', salesOrder.askMobile(t));
          else rows = ((await salesOrder.findCustomers(said).catch(() => ({ top: [] }))).top || []);
          if (!rows.length) {
            return next(
              'customer',
              key
                ? t(
                    `No customer on the portal with ${key.phone ? key.phone.slice(-10) : key.gst || "account " + key.accountId}. Open the account first ("customer bana do") — its discount is asked for at the end — or send another number.`,
                    `${key.phone ? key.phone.slice(-10) : key.gst || "account " + key.accountId} pe portal mein koi customer nahi hai. Pehle customer banaiye ("customer bana do") — discount wahi end mein poochha jayega — ya dusra number bhejiye.`,
                  )
                : t(`No customer called "${said}". Send the phone number or GST number.`, `"${said}" naam ka customer nahi mila. Phone number ya GST number bhejiye.`),
            );
          }
          if (rows.length > 1) {
            st.candidates = rows.slice(0, 6);
            return next('customer', t('Which one?', 'Kaunsa?') + '\n' + st.candidates.map((c, i) => `${i + 1}. ${salesOrder.label(c)}`).join('\n'));
          }
          row = rows[0];
        }
        delete st.candidates;
        return this.confirmDiscountCustomer(m, st, row, reply, t);
      }
      // ---- the agent has seen the customer's details: this one? ----
      case 'confirmCustomer': {
        // Another phone or GST number here is another customer.
        if (!m.buttonId && salesOrder.readCustomerKey(said)) {
          st.step = 'customer';
          delete st.row;
          discountSetup.save(m.chatId, st);
          return this.answerDiscount(m, said, reply, t);
        }
        const { answer: ans, say } = await this.readDiscountYesNo(m, said, t(`Set up the discount for ${st.row.name}?`, `${st.row.name} ka discount setup karein?`), {
          yes: `this is the right customer, go on with the discount setup for ${st.row.name}`,
          no: 'wrong customer, or do not set it up',
        });
        // THE RULE ITSELF IS NEVER A "NO" (15 Dec, real-model run: "CT5W30SS50L es item ko 13000 main sale krna hia 30 days
        // ke liye" to "Isi customer ka discount setup karein?" was read as no, and the right customer was asked again).
        // A reply with a figure and more than a word goes on with this customer.
        const ruleSaid = /\d/.test(said) && said.split(/\s+/).filter(Boolean).length >= 2 && !/\b(nahi|nhi|no|galat|wrong|mat)\b/i.test(said);
        if (ans === 'no' && ruleSaid) store.log(this.key, `${m.chatId}: "${said.slice(0, 40)}" read as no at confirmCustomer, but it is a rule — not taken as no`);
        if (ans === 'no' && !ruleSaid) {
          delete st.row;
          return next(
            'customer',
            salesOrder.mobileOnly()
              ? t("Then send the right customer's 10-digit mobile number.", 'Theek hai — sahi customer ka 10 digit mobile number bhejiye.')
              : t("Then send the right customer's phone number or GST number.", 'Theek hai — sahi customer ka phone number ya GST number bhejiye.'),
          );
        }
        // A message of its own is answered elsewhere; the customer waits.
        if (ans === 'new') return null;
        if (ans !== 'yes') {
          return next('confirmCustomer', say || t(`Set up the discount for ${st.row.name}? yes or no`, `${st.row.name} ka discount setup karein? haan ya nahi`));
        }
        // The row is an ACCOUNT (its id is the account id). A rule is made
        // against the customer's DEALER record: found through the Odoo
        // partner both carry, or the setup stops - never the account id put
        // where a dealer id goes (26 Sep, live: Houseneed's rule landed on
        // dealer 227, Dhakad Car Decor).
        st.accountId = Number(st.row.id);
        const dl = await portal.dealerIdForAccount(st.accountId, st.row).catch((e) => ({ dealerId: null, why: require('../core/portalWhy').plainWhy(e).en }));
        if (!dl.dealerId) {
          const name = st.row.name;
          discountSetup.cancel(m.chatId);
          store.log(this.key, `${m.from}: no discount for ${name} (account ${st.accountId}): ${dl.why}`);
          return reply(
            t(
              `I can't set a discount for ${name}: ${dl.why}. Discount rules are made against the customer's dealer record on the portal — please ask the portal team to link this account to its dealer, then try again.`,
              `${name} ka discount set nahi ho sakta: ${dl.why}. Discount rule portal pe customer ke dealer record pe banta hai — portal team se is account ko uske dealer se link karwaiye, phir dobara try kijiye.`,
            ),
          );
        }
        st.dealerId = dl.dealerId;
        st.odooPartnerId = dl.odooPartnerId;
        st.customer = st.row.name;
        // THE CUSTOMER IN HAND (founder, 30 Sep): a discount set up for them,
        // then "order karna hai" is their order - not "which customer?". Only
        // a "hi" starts over (freshStaffStart).
        salesOrder.rememberLookedUp(m.chatId, st.row);
        st.lookedUpRow = { ...st.row };
        delete st.row;
        store.log(this.key, `${m.from} confirmed ${st.customer} (account ${st.accountId} -> dealer ${st.dealerId}) for a discount setup`);
        return this.showDiscountRules(m, st, reply, t);
      }
      // ---- which rule ----
      case 'pickRule': {
        if (/^(naya|new|nayi|add)\b/i.test(said)) {
          return next('type', t('A new rule — brand-wise or part-wise?', 'Naya rule — Brand wise ya Part wise?'), this.discountTypeButtons(t));
        }
        const n = discountSetup.readNumber(said);
        const rule = n ? st.rules[n - 1] : null;
        if (!rule) return next('pickRule', t(`Send a number from 1 to ${st.rules.length}, or "new".`, `1 se ${st.rules.length} tak number bhejiye, ya "naya".`));
        if (String(rule.mode).toUpperCase() === 'FLAT') {
          discountSetup.cancel(m.chatId);
          return reply(t('That is a flat-amount rule; please change it on the portal.', 'Ye flat amount wala rule hai — ise portal pe change kijiye.'));
        }
        st.rule = rule;
        d.kind = rule.type === 'ITEM' ? 'part' : rule.type === 'BRAND' ? 'brand' : 'dealer';
        d.target = rule.partNo || rule.brand || 'ALL PARTS';
        if (d.kind === 'part') {
          const mrp = await this.mrpOf(rule.partNo, st.accountId);
          if (mrp) {
            d.mrp = mrp;
            return next(
              'changeMode',
              t(
                `${rule.partNo} — MRP ${money(mrp)}. Now ${rule.value}% off: sells at ${money(discountSetup.priceAt(mrp, rule.value))}.\n`,
                `${rule.partNo} — MRP ${money(mrp)}. Abhi ${rule.value}% discount: ${money(discountSetup.priceAt(mrp, rule.value))} mein bikta hai.\n`,
              ) + this.discountModeQuestion(null, null, t),
            );
          }
        }
        return next('changeValue', t(`Now ${rule.value}%. New discount %?`, `Abhi ${rule.value}% hai. Naya discount %?`));
      }
      // Only a change left open by the build before this one (which asked for
      // the lowest sale price) still stops here.
      case 'changePrice': {
        const price = discountSetup.readNumber(said);
        const pct = discountSetup.pctFromPrice(d.mrp, price);
        if (pct === null) return next('changePrice', t(`A price below the MRP (${money(d.mrp)}), in ₹.`, `MRP (${money(d.mrp)}) se kam price, ₹ mein.`));
        d.value = pct;
        d.minPrice = price;
        return this.sendDiscountChange(m, st, submit, reply, t);
      }
      // PERCENTAGE OR SALE RATE — the answer to discountModeQuestion. A value
      // given straight away ("12%", "₹1500") is taken as it is.
      case 'valueMode':
      case 'changeMode': {
        const change = st.step === 'changeMode';
        const how = discountSetup.readMode(said);
        // "1" / "2" pick the way; only a figure given WITH it ("12%", "₹1500")
        // is the value itself.
        const v = /^\s*[12]\s*[.)]?\s*$/.test(said) ? null : discountSetup.readNumber(said);
        if (how === 'percent' && v) {
          st.step = change ? 'changeValue' : 'value';
          discountSetup.save(m.chatId, st);
          return this.answerDiscount(m, said, reply, t);
        }
        if (how === 'rate' && v) {
          st.step = change ? 'changePrice' : 'saleRate';
          discountSetup.save(m.chatId, st);
          return this.answerDiscount(m, said, reply, t);
        }
        if (how === 'percent') return next(change ? 'changeValue' : 'value', t('How much discount, in %?', 'Kitna discount (%)?'));
        if (how === 'rate') return next(change ? 'changePrice' : 'saleRate', t(`Sale rate, in ₹? (below the MRP ${money(d.mrp)})`, `Sale rate kitna (₹)? (MRP ${money(d.mrp)} se kam)`));
        return next(st.step, this.discountModeQuestion(null, null, t));
      }
      case 'saleRate': {
        const price = discountSetup.readNumber(said);
        const pct = discountSetup.pctFromPrice(d.mrp, price);
        if (pct === null) return next('saleRate', t(`A sale rate below the MRP (${money(d.mrp)}), in ₹ — like ${money(Math.round(d.mrp * 0.85))}.`, `MRP (${money(d.mrp)}) se kam sale rate, ₹ mein — jaise ${money(Math.round(d.mrp * 0.85))}.`));
        d.value = pct;
        d.saleRate = price;
        store.log(this.key, `${m.from}: discount by sale rate — ${money(price)} on MRP ${money(d.mrp)} = ${pct}%`);
        return next(
          'minQty',
          t(`${money(price)} against MRP ${money(d.mrp)} = ${pct}% discount.\nMinimum quantity? (default 1 — "skip")`, `${money(price)} / MRP ${money(d.mrp)} = ${pct}% discount.\nMinimum quantity? (default 1 — "skip" likh dijiye)`),
        );
      }
      case 'changeValue': {
        const v = discountSetup.readNumber(said);
        if (v === null || v <= 0 || v >= 100) return next('changeValue', t('Send the discount as a percentage, like 12.', 'Discount % mein bhejiye, jaise 12.'));
        d.value = v;
        return this.sendDiscountChange(m, st, submit, reply, t);
      }
      // Only a setup left open by the build before this one still stops here.
      // A yes sends it and a no drops it; anything else — "Maruti part btao"
      // — is not an answer, goes on to be answered, and the change waits.
      // (25 Sep, live: that message was read as a no and the change died.)
      case 'confirmChange': {
        const { answer: ans, say } = await this.readDiscountYesNo(m, said, t('Send this change for approval?', 'Ye change approval ke liye bhejun?'), { yes: 'send the discount change', no: 'do not send it' });
        if (ans === 'no') {
          discountSetup.cancel(m.chatId);
          return reply(t('Not sent. Nothing was changed.', 'Theek hai, nahi bheja. Kuch change nahi hua.'));
        }
        if (ans === 'unclear') return next('confirmChange', say || t('Send this change for approval? Yes or no.', 'Ye change approval ke liye bhejun? Haan ya Nahi.'));
        if (ans !== 'yes') return null;
        return this.sendDiscountChange(m, st, submit, reply, t);
      }

      // ---- a new rule ----
      case 'type': {
        const brand = m.buttonId === 'DSC_BRAND' || /^brand/i.test(said);
        const part = m.buttonId === 'DSC_PART' || /^part|^item/i.test(said);
        if (!brand && !part) return next('type', t('Brand-wise or part-wise?', 'Brand wise ya Part wise?'), this.discountTypeButtons(t));
        d.kind = brand ? 'brand' : 'part';
        // Several at once: an Excel file (core/bulkDiscount).
        const bulkHint = st.accountRequestId ? '' : t('\n(Many at once? Send an Excel file — "format" for the template.)', '\n(Bahut saare ek saath? Excel file bhejiye — template ke liye "format" likhiye.)');
        return next('target', (brand ? t('Which brand?', 'Kaunsa brand?') : t('Which part number?', 'Kaunsa part number?')) + bulkHint);
      }
      case 'target': {
        if (!said) return next('target', d.kind === 'brand' ? t('Which brand?', 'Kaunsa brand?') : t('Which part number?', 'Kaunsa part number?'));
        if (d.kind === 'brand') {
          // As the portal writes it: "cartrend" is CARTRENDS there.
          let brands = [];
          try {
            brands = await portal.listBrands(said);
          } catch (e) {
            store.log(this.key, 'brand list failed: ' + String((e && e.message) || e).slice(0, 80));
          }
          // A NUMBER FROM THE LIST JUST SHOWN picks that brand.
          const listed = /^\s*\d{1,2}\s*$/.test(said) && st.brandOptions ? st.brandOptions[Number(said) - 1] : null;
          if (listed) brands = [listed];
          const exact = listed || brands.find((b) => b.toLowerCase() === said.toLowerCase());
          const pick = exact || (brands.length === 1 ? brands[0] : null);
          if (!pick && brands.length > 1) {
            st.brandOptions = brands.slice(0, 8);
            return next('target', t(`These brands match "${said}":\n`, `${said} naam se ye brands hain:\n`) + st.brandOptions.map((b, i) => `${i + 1}. ${b}`).join('\n') + '\n' + t('Which one? (send the number)', 'Kaunsa? (number bhejiye)'));
          }
          delete st.brandOptions;
          if (!pick) return next('target', t(`"${said}" is not a brand on the portal. Send the brand name again.`, `"${said}" portal pe brand nahi mila. Brand ka naam dobara bhejiye.`));
          d.target = pick;
          return next('value', t(`${d.target} — how much discount, in %?`, `${d.target} — kitna discount (%)?`));
        }
        // A NUMBER FROM THE PARTS JUST LISTED picks that part; a part's NAME
        // ("cartrend ke horn") lists the parts it matches, numbered (founder,
        // 16 Oct — Jagdish's "Cartrend ke horn" was taken as a brand).
        let listedPart = /^\s*\d{1,2}\s*$/.test(said) && st.partOptions ? st.partOptions[Number(said) - 1] : null;
        // A PART NUMBER THE PORTAL FINDS IS TAKEN AS IT IS (live, 1 Dec, Himanshu, NAGPAL CAR ACCESSORIES:
        // the all-digit Tata number 544554430110 is not read as a part number, so the name search listed
        // that one part again on every reply — "1" and the number itself — and the rule was never set).
        const samePart = (p) => p && String(p.partNo || '').replace(/[^a-z0-9]/gi, '').toUpperCase() === said.replace(/[^a-z0-9]/gi, '').toUpperCase();
        if (!listedPart && st.partOptions) listedPart = st.partOptions.find(samePart) || null;
        // THE WHOLE WORD AS SENT (live, 3 Dec, Shree Shyam Garage: "GL4-75W90-2.51-6" was cut at the dot to
        // "GL4-75W90-2", not on the portal, asked again three times). The word holding the number read is used;
        // the portal's catalogue (availability.resolve) decides whether it is a part.
        const cut = ai.partNumberIn(said);
        const wholeWord = cut ? said.split(/\s+/).find((w) => w.toUpperCase().includes(cut.toUpperCase())) : null;
        const pn = listedPart ? listedPart.partNo : wholeWord || cut || said.trim();
        // A bare number with no list shown is not a part — asked again.
        if (!listedPart && /^\s*\d{1,2}\s*$/.test(said)) {
          return next('target', st.lastAsked || t('Which part number?', 'Kaunsa part number?'));
        }
        // THE PART'S NAME searched on the portal: an exact part number is taken, else the matches are listed.
        const byName = async () => {
          const found = await portal.searchByName(said, 8).catch(() => null);
          const top = ((found && found.top) || []).filter((p) => p && p.partNo);
          const opts = top.map((p) => ({
            partNo: p.partNo,
            name: String(p.name || '').split('|').slice(0, 2).map((x) => x.trim()).filter(Boolean).join(' '),
            mrp: p.mrp || null,
          }));
          if (opts.find(samePart)) return { part: opts.find(samePart) };
          if (!opts.length) return null;
          st.partOptions = opts;
          return { ask: next('target', t(`These parts match "${said}":\n`, `${said} ke ye parts hain:\n`) + st.partOptions.map((p, i) => `${i + 1}. ${p.partNo}${p.name ? ' — ' + p.name : ''}${p.mrp ? ' · MRP ' + money(p.mrp) : ''}`).join('\n') + '\n' + t('Which one? (send the number)', 'Kaunsa? (number bhejiye)')) };
        };
        if (!listedPart && !ai.partNumberIn(said)) {
          const r = await byName();
          if (r && r.ask) return r.ask;
          if (r && r.part) listedPart = r.part;
        }
        // Picked from the portal's own search: it is on the portal.
        let [line] = listedPart ? [{ partNo: listedPart.partNo, name: listedPart.name }] : await availability.resolve([{ item: pn, qty: 1 }]).catch(() => []);
        const missed = (l) => !l || l.source === 'unidentified' || l.source === 'unknown';
        // The whole word not on the portal ("No81830m73rb3"): the number read inside it is tried.
        if (!listedPart && missed(line) && cut && cut !== pn) {
          const [again] = await availability.resolve([{ item: cut, qty: 1 }]).catch(() => []);
          if (!missed(again)) line = again;
        }
        // A NUMBER READ INSIDE A NAME, not on the portal (live, 8 Dec: "Auto cool Motul1 ltr" was cut to "Motul1";
        // the portal's own part number is "AUTO COOL MOTUL1 LTR"): the whole text is searched by name.
        if (!listedPart && missed(line) && ai.partNumberIn(said) && /\s/.test(said.trim())) {
          const r = await byName();
          if (r && r.ask) return r.ask;
          if (r && r.part) [line] = [{ partNo: r.part.partNo, name: r.part.name }];
        }
        if (missed(line)) {
          return next('target', t(`${pn} is not on the portal. Send the part number again.`, `${pn} portal pe nahi mila. Part number dobara bhejiye.`));
        }
        delete st.partOptions;
        d.target = line.partNo || pn;
        d.partName = discountSetup.partNameOf(line, d.target) || null;
        // The price it may be sold at, against the portal's own MRP.
        const mrp = await this.mrpOf(d.target, st.accountId);
        if (mrp) {
          d.mrp = mrp;
          // PERCENTAGE OR SALE RATE (founder, 8 Oct: "give agent an option
          // like part wise discount setup in sale rate or in percentage").
          return next('valueMode', this.discountModeQuestion(d.target, mrp, t));
        }
        return next('value', t(`${d.target} — the portal has no MRP for it. How much discount, in %?`, `${d.target} — portal pe MRP nahi mila. Kitna discount (%)?`));
      }
      // Only a setup left open by the build before this one (which asked for
      // the lowest sale price) still stops here.
      case 'price': {
        const price = discountSetup.readNumber(said);
        const pct = discountSetup.pctFromPrice(d.mrp, price);
        if (pct === null) return next('price', t(`A price below the MRP (${money(d.mrp)}), in ₹.`, `MRP (${money(d.mrp)}) se kam price, ₹ mein.`));
        d.value = pct;
        d.minPrice = price;
        return next(
          'minQty',
          t(`${money(price)} against MRP ${money(d.mrp)} is ${pct}% off.\nMinimum quantity? (default 1 — "skip")`, `${money(price)} / MRP ${money(d.mrp)} = ${pct}% discount.\nMinimum quantity? (default 1 — "skip" likh dijiye)`),
        );
      }
      case 'value': {
        const v = discountSetup.readNumber(said);
        if (v === null || v <= 0 || v >= 100) return next('value', t('Send the discount as a percentage, like 12.', 'Discount % mein bhejiye, jaise 12.'));
        d.value = v;
        const sells = d.mrp
          ? t(`${v}% off MRP ${money(d.mrp)}: sells at ${money(discountSetup.priceAt(d.mrp, v))}.\n`, `MRP ${money(d.mrp)} pe ${v}% discount: ${money(discountSetup.priceAt(d.mrp, v))} mein bikega.\n`)
          : '';
        return next('minQty', sells + t('Minimum quantity? (default 1 — "skip" if none)', 'Minimum quantity? (default 1 — nahi hai to "skip")'));
      }
      case 'minQty': {
        // A TIME AT A QUANTITY OR AMOUNT STEP (15 Dec, real-model run: "15 din" became "Min qty: 15"): kept as how long,
        // and the same question asked again — never read as the number asked for.
        if (/\b(din|dino|days?|hafte|hafta|weeks?|mahin[ae]|months?|saal|years?|hamesha|always)\b/i.test(said)) {
          const early = discountSetup.readDuration(said);
          if (early !== undefined) d.earlyDuration = early;
          store.log(this.key, `${m.chatId}: discount "${said.slice(0, 30)}" at ${st.step} is a time${early !== undefined ? ' — kept as how long' : ''}, asked again`);
          return next(st.step, (early !== undefined ? t(`Noted: ${early.label}.\n`, `Time noted: ${early.label}.\n`) : '') + (st.lastAsked || t('A number, or "skip".', 'Number mein, ya "skip".')));
        }
        const v = discountSetup.SKIP.test(said) ? 1 : discountSetup.readNumber(said);
        if (!v || v < 1) return next('minQty', t('Minimum quantity as a number, or "skip" for 1.', 'Minimum quantity number mein, ya 1 ke liye "skip".'));
        d.minQty = Math.round(v);
        return next('maxQty', t('Maximum quantity?', 'Maximum quantity?') + skipHint);
      }
      case 'maxQty': {
        // A TIME AT A QUANTITY OR AMOUNT STEP (15 Dec, real-model run: "15 din" became "Min qty: 15"): kept as how long,
        // and the same question asked again — never read as the number asked for.
        if (/\b(din|dino|days?|hafte|hafta|weeks?|mahin[ae]|months?|saal|years?|hamesha|always)\b/i.test(said)) {
          const early = discountSetup.readDuration(said);
          if (early !== undefined) d.earlyDuration = early;
          store.log(this.key, `${m.chatId}: discount "${said.slice(0, 30)}" at ${st.step} is a time${early !== undefined ? ' — kept as how long' : ''}, asked again`);
          return next(st.step, (early !== undefined ? t(`Noted: ${early.label}.\n`, `Time noted: ${early.label}.\n`) : '') + (st.lastAsked || t('A number, or "skip".', 'Number mein, ya "skip".')));
        }
        const v = discountSetup.SKIP.test(said) ? null : discountSetup.readNumber(said);
        if (!discountSetup.SKIP.test(said) && (!v || v < d.minQty)) return next('maxQty', t(`A number of at least ${d.minQty}, or "skip".`, `Kam se kam ${d.minQty}, ya "skip".`));
        d.maxQty = v ? Math.round(v) : null;
        return next('minAmount', t('Minimum order amount (₹)?', 'Minimum order amount (₹)?') + skipHint);
      }
      case 'minAmount': {
        // A TIME AT A QUANTITY OR AMOUNT STEP (15 Dec, real-model run: "15 din" became "Min qty: 15"): kept as how long,
        // and the same question asked again — never read as the number asked for.
        if (/\b(din|dino|days?|hafte|hafta|weeks?|mahin[ae]|months?|saal|years?|hamesha|always)\b/i.test(said)) {
          const early = discountSetup.readDuration(said);
          if (early !== undefined) d.earlyDuration = early;
          store.log(this.key, `${m.chatId}: discount "${said.slice(0, 30)}" at ${st.step} is a time${early !== undefined ? ' — kept as how long' : ''}, asked again`);
          return next(st.step, (early !== undefined ? t(`Noted: ${early.label}.\n`, `Time noted: ${early.label}.\n`) : '') + (st.lastAsked || t('A number, or "skip".', 'Number mein, ya "skip".')));
        }
        const v = discountSetup.SKIP.test(said) ? null : discountSetup.readNumber(said);
        if (!discountSetup.SKIP.test(said) && !v) return next('minAmount', t('An amount in ₹, or "skip".', 'Amount ₹ mein, ya "skip".'));
        d.minAmount = v || null;
        return next('maxAmount', t('Maximum order amount (₹)?', 'Maximum order amount (₹)?') + skipHint);
      }
      case 'maxAmount': {
        // A TIME AT A QUANTITY OR AMOUNT STEP (15 Dec, real-model run: "15 din" became "Min qty: 15"): kept as how long,
        // and the same question asked again — never read as the number asked for.
        if (/\b(din|dino|days?|hafte|hafta|weeks?|mahin[ae]|months?|saal|years?|hamesha|always)\b/i.test(said)) {
          const early = discountSetup.readDuration(said);
          if (early !== undefined) d.earlyDuration = early;
          store.log(this.key, `${m.chatId}: discount "${said.slice(0, 30)}" at ${st.step} is a time${early !== undefined ? ' — kept as how long' : ''}, asked again`);
          return next(st.step, (early !== undefined ? t(`Noted: ${early.label}.\n`, `Time noted: ${early.label}.\n`) : '') + (st.lastAsked || t('A number, or "skip".', 'Number mein, ya "skip".')));
        }
        const v = discountSetup.SKIP.test(said) ? null : discountSetup.readNumber(said);
        if (!discountSetup.SKIP.test(said) && (!v || (d.minAmount && v < d.minAmount))) return next('maxAmount', t('An amount in ₹ above the minimum, or "skip".', 'Minimum se zyada amount ₹ mein, ya "skip".'));
        d.maxAmount = v || null;
        // How long already said at an earlier step: taken, no question.
        if (d.earlyDuration) {
          const e = d.earlyDuration;
          delete d.earlyDuration;
          st.step = 'duration';
          discountSetup.save(m.chatId, st);
          return this.answerDiscount({ ...m, _viaTool: false, _desk: false, _said: undefined, buttonId: null }, e.days == null ? 'hamesha' : `${e.days} din`, reply, t);
        }
        return next('duration', t('For how long? (e.g. 30 days, 3 months, 1 year, or "always")', 'Kitne time ke liye? (jaise 30 din, 3 mahine, 1 saal, ya "hamesha")'));
      }
      case 'duration': {
        // How long is the agent's own word, never the assistant's (15 Dec, real-model run: "hamesha" the agent never
        // wrote made a rule with no end date). Not in what he wrote: asked again.
        const notTheirs = (m._viaTool || m._desk) && m._said && !this.durationSaid(m, said);
        if (notTheirs) store.log(this.key, `${m.chatId}: discount duration "${String(said).slice(0, 30)}" not in the agent's own words — asked again`);
        const dur = notTheirs ? undefined : discountSetup.readDuration(said);
        if (dur === undefined) return next('duration', t('Like 30 days, 3 months, 1 year — or "always".', 'Jaise 30 din, 3 mahine, 1 saal — ya "hamesha".'));
        d.days = dur.days;
        d.durationLabel = dur.label;
        d.ruleName = discountSetup.ruleName(st.customer, d.target, d.value);
        const priced = d.mrp ? `\nMRP ${money(d.mrp)} → ${money(discountSetup.priceAt(d.mrp, d.value))}` : '';
        return next('confirm', discountSetup.describe(d, t) + priced + '\n\n' + t('Send this rule to the Dealer Portal for approval?', 'Ye rule Dealer Portal pe approval ke liye bhejun?'), [
          { id: 'DSC_YES', title: t('Yes', 'Haan') },
          { id: 'DSC_NO', title: t('No, start again', 'Nahi, dobara') },
        ]);
      }
      case 'confirm': {
        const { answer: ans, say } = await this.readDiscountYesNo(m, said, discountSetup.describe(d, t) + '\n' + t('Send this rule to the Dealer Portal for approval?', 'Ye rule Dealer Portal pe approval ke liye bhejun?'), {
          yes: 'send this rule for approval',
          no: 'do not send it, start the rule again',
        });
        if (ans === 'no') {
          // A card from one message (quickDiscount): no is "don't send" — closed, not the old questions from the start
          // (live, 11 Dec, Shubham Maurya: "Nahi" at FORD 7% got "dobara — Brand wise ya Part wise?").
          if (st.quick) {
            discountSetup.cancel(m.chatId);
            store.log(this.key, `${m.chatId}: quick discount ${d.target} ${d.value}% — not sent (his no)`);
            return reply(t('Okay — not sent. Tell me what to change and I will make the card again.', 'Theek hai — nahi bheja. Kuch badalna ho to bataiye, card dobara bana deta hoon.'));
          }
          st.draft = {};
          return next('type', t('Again, then — brand-wise or part-wise?', 'Theek hai, dobara — Brand wise ya Part wise?'), this.discountTypeButtons(t));
        }
        // A message of its own ("Maruti ka headlight kitne ka hai?") is not
        // an answer: it goes on, and the rule waits for its yes. A reply the
        // model cannot place gets its own line back, not the same question.
        if (ans === 'new') return null;
        if (ans !== 'yes') {
          return next('confirm', say || t('Send this rule for approval? Yes or no.', 'Ye rule approval ke liye bhejun? Haan ya Nahi.'), [
            { id: 'DSC_YES', title: t('Yes', 'Haan') },
            { id: 'DSC_NO', title: t('No, start again', 'Nahi, dobara') },
          ]);
        }
        const { sent } = await submit('new', {});
        if (!sent.ok) {
          return next('confirm', t(`Could not put it on the portal: ${sent.why}\nSend it again? Yes or no.`, `Portal pe nahi daal paya: ${sent.why}\nDobara bhejun? Haan ya Nahi.`), [
            { id: 'DSC_YES', title: t('Yes', 'Haan') },
            { id: 'DSC_NO', title: t('No, start again', 'Nahi, dobara') },
          ]);
        }
        st.count += 1;
        st.draft = {};
        return next('more', this.discountSentText(sent, t) + '\n\n' + t('Another rule for this customer?', 'Is customer ke liye aur rule?'), [
          { id: 'DSC_MORE_YES', title: t('Add another', 'Aur add karo') },
          { id: 'DSC_MORE_NO', title: t('Done', 'Bas itna') },
        ]);
      }
      case 'more': {
        // "done", "bas", "itna hi" mean STOP here, even though "done" is a yes
        // at the confirm step. With a button it never mattered which word was
        // typed; answered in words, "done" would have started another rule.
        const { answer: ans, say } =
          m.buttonId === 'DSC_MORE_NO' || /^(done|bas|bas itna|itna hi|that'?s all|no more|enough)\b/i.test(said)
            ? { answer: 'no' }
            : await this.readDiscountYesNo(m, said, t('Another rule for this customer?', 'Is customer ke liye aur rule?'), {
                yes: 'add another discount rule for this customer',
                no: 'finished, no more rules',
              });
        if (ans === 'yes') {
          return next('type', t('Brand-wise or part-wise?', 'Brand wise ya Part wise?'), this.discountTypeButtons(t));
        }
        if (ans === 'unclear') return next('more', say || t('Another rule for this customer? Yes or no.', 'Is customer ke liye aur rule? Haan ya Nahi.'));
        discountSetup.cancel(m.chatId);
        // "Maruti ka right headlight chahiye" is not an answer to "another
        // rule?" (25 Sep, live: it was swallowed and answered "Ho gaya — 1
        // discount rule…"). The setup is over; the message goes on.
        if (ans !== 'no') return null;
        return reply(
          t(
            `Done — ${st.count} discount rule(s) sent to Arun Sir for approval; once he approves, each goes to the Dealer Portal${st.accountRequestId ? ' (after the account is open)' : ''} for the Super Admin. I will tell you at every step.`,
            `Ho gaya — ${st.count} discount rule Arun Sir ko approval ke liye bhej diye; unke approve karte hi Dealer Portal pe${st.accountRequestId ? ' (account khulne ke baad)' : ''} Super Admin ke paas jayenge. Har step pe bata dunga.`,
          ),
        );
      }
      default:
        discountSetup.cancel(m.chatId);
        return null;
    }
  }

  // One approved rule, created on the portal against the customer as the
  // portal has them - looked up by phone for an account that was new.
  async createDiscountFor(req) {
    // The ACCOUNT the request is for. Requests filed before 26 Sep kept it
    // in `dealerId` (the bug this fixes): without an odooPartnerId, that
    // number is the account id.
    let accountId = req.accountId || (!req.odooPartnerId ? req.dealerId : null) || null;
    let name = req.customer;
    if (!accountId && req.phone) {
      try {
        const c = await portal.lookupCustomer(req.phone);
        if (c && c.found) {
          accountId = c.buyerId; // selected_buyer_id: an ACCOUNT id
          name = c.name || name;
        }
      } catch (e) {
        store.log(this.key, 'discount: customer lookup failed: ' + String((e && e.message) || e).slice(0, 80));
      }
    }
    if (!accountId) return { ok: false, name: req.rule.ruleName, why: 'customer not found on the portal yet' };
    let target;
    try {
      target = await portal.dealerIdForAccount(accountId);
    } catch (e) {
      return { ok: false, name: req.rule.ruleName, why: require('../core/portalWhy').plainWhy(e).en };
    }
    if (!target.dealerId) return { ok: false, name: req.rule.ruleName, why: target.why };
    const body = discountSetup.toPortal({ ...req.rule, requestId: req.id, setBy: req.by }, target, name);
    // Written PENDING; then, with the Super Admin login set (DEALER_PORTAL_APPROVER_*), approved on the portal at once
    // on the WhatsApp approver's OK (founder, 28 Nov: "use this login as prateek sir approve discount … it approve
    // from dealer portal"; live, DSC-IGWP: Prateek Sir's OK left rule 6190 PENDING). Without the login: left for the
    // Super Admin to approve there by hand, as before (founder, 28 Sep).
    body.approval_status = 'PENDING';
    try {
      // On the agent's own portal login, so the portal shows who created it.
      const agentPhone = req.byPhone || store.normPhone(String(req.chatId || '').split('@')[0].replace(/^sim-/, ''));
      // NO SECOND RULE (core/portalQueue): one made by an earlier try is found by its request id.
      const before = req.portalTriedAt ? (await portal.listDiscountRules().catch(() => [])).find((r) => r && r.rule_metadata && r.rule_metadata.requestId === req.id) : null;
      req.portalTriedAt = req.portalTriedAt || Date.now();
      const made = before || (await portal.createDiscountRule(body, { by: agentPhone }));
      const id = made && (made.rule_id || made.id);
      let live = String((made && made.approval_status) || '').toUpperCase() === 'APPROVED';
      if (id && !live) live = await this.superApproveRule(id, req.id, req);
      if (id && !live && req.chatId) require('../core/discountWatch').watch(id, { chatId: req.chatId, name: body.rule_name, customerPhone: await this.discountCustomerPhone(req, accountId), customerName: name, requestId: req.id, batchId: req.batchId || null });
      return { ok: true, name: body.rule_name, ruleId: id, live };
    } catch (e) {
      store.log(this.key, `${req.id}: discount rule not created on the portal: ${String((e && e.message) || e).slice(0, 300)}`);
      // Said apart from the words: `why` is plain English, and the 409 in it is gone (see discountToPortal).
      const conflict = /HTTP 409|Conflicting discount rule/i.test(String((e && e.message) || e));
      return { ok: false, name: body.rule_name, why: require('../core/portalWhy').plainWhy(e).en, conflict };
    }
  }

  // ---- BULK DISCOUNTS FROM AN EXCEL FILE (founder, 9 Oct) — core/bulkDiscount ----

  // "format": our template, for the kind chosen (both when none is yet).
  async sendBulkTemplate(m, st, reply, t) {
    const kinds = st.draft && st.draft.kind ? [st.draft.kind] : ['brand', 'part'];
    if (!this.transport.sendDocument) return reply(t('Files cannot be sent here.', 'Yahan file nahi bhej sakte.'));
    for (const k of kinds) {
      const buf = bulkDiscount.template(k);
      await this.transport.sendDocument(m.chatId, buf, `Discount template - ${k === 'brand' ? 'brand wise' : 'part wise'}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', t(`Fill one row per ${k === 'brand' ? 'brand' : 'part'} and send it back`, `Har ${k === 'brand' ? 'brand' : 'part'} ki ek row bhariye aur wapas bhejiye`));
    }
    return reply(
      t(
        `Template sent. One row per ${kinds.length === 1 ? kinds[0] : 'brand or part'}: the discount % (or, part-wise, the sale rate), and only if needed min/max quantity, min/max amount, valid days. Send the filled file here.`,
        `Template bhej diya. Har ${kinds.length === 1 ? kinds[0] : 'brand ya part'} ki ek row: discount % (ya part wise mein sale rate), aur zaroorat ho to min/max qty, min/max amount, valid days. Bhari hui file yahin bhejiye.`,
      ),
    );
  }

  // The sheet: read, every row checked, and the agent shown what is ready.
  async bulkDiscountFile(m, st, reply, t) {
    if (st.accountRequestId) return reply(t('A bulk file is for an existing customer. For this new account, set the rules one by one.', 'Bulk file existing customer ke liye hai. Is naye account ke rule ek-ek karke set kijiye.'));
    if (!st.dealerId || !st.accountId) return reply(t('Choose the customer first.', 'Pehle customer chuniye.'));
    let table = [];
    try {
      table = bulkDiscount.tableOf(Buffer.from(m.mediaBase64, 'base64'));
    } catch (e) {
      return reply(t('That file could not be opened — send it as .xlsx or .csv.', 'Ye file khul nahi rahi — .xlsx ya .csv bhejiye.'));
    }
    if (!table.length) return reply(t('The file is empty.', 'File khali hai.'));
    await reply(t(`Reading ${table.length} row(s)…`, `${table.length} row padh raha hoon…`));
    const kind = st.draft && st.draft.kind ? st.draft.kind : null;
    const read = await bulkDiscount.readRules(table, kind);
    const checked = await bulkDiscount.checkAll(read.rules, { row: { id: st.accountId, name: st.customer }, dealer: { dealerId: st.dealerId }, bot: this });
    for (const s of read.skipped || []) checked.bad.push({ row: s.row, target: null, why: s.why });
    checked.bad.sort((a, b) => (a.row || 0) - (b.row || 0));
    st.bulk = { ok: checked.ok, bad: checked.bad, by: read.by, file: m.fileName || null };
    if (checked.ok.length) st.step = 'bulkConfirm';
    if (checked.ok.length) st.askedOn = String(m.id || '').split(':desk')[0];
    discountSetup.save(m.chatId, st);
    store.log(this.key, `${m.chatId}: bulk discount file for ${st.customer} — ${checked.ok.length} ready, ${checked.bad.length} not (read by ${read.by})`);
    const text = bulkDiscount.summaryText(st.customer, checked, t, read.by);
    return reply(
      text +
        '\n\n' +
        (checked.ok.length
          ? t(`Send these ${checked.ok.length} for approval? (yes / no) — or send a corrected file.`, `Ye ${checked.ok.length} approval ke liye bhej dun? (haan / nahi) — ya theek ki hui file bhejiye.`)
          : t('Correct the file and send it again ("format" for the template).', 'File theek karke dobara bhejiye (template ke liye "format").')),
    );
  }

  // The yes: every ready rule filed under one batch, and the batch to the
  // discount approver as ONE message (OK / NO DSB-… decides them all).
  async bulkDiscountSend(m, st, reply, t) {
    const ok = (st.bulk && st.bulk.ok) || [];
    if (!ok.length) return reply(t('Nothing to send.', 'Bhejne ko kuch nahi hai.'));
    const row = st.lookedUpRow || {};
    const batch = bulkDiscount.file({ customer: st.customer, accountId: st.accountId, dealerId: st.dealerId, odooPartnerId: st.odooPartnerId || null, phone: row.phone || row.mobile || null, by: st.setBy || null, byPhone: store.normPhone(m.from), chatId: m.chatId }, ok);
    discountSetup.cancel(m.chatId);
    const to = this.discountApproverNumbers(batch);
    const names = this.approverNames();
    await discountSetup.fillPartNames(bulkDiscount.requestsOf(batch));
    const text = bulkDiscount.approvalText(batch);
    let reached = 0;
    for (const phone of to) {
      try {
        await escalation.ensureWindow(this.transport, phone, 'Bulk discount approval coming — details follow').catch(() => {});
        const id = await this.sendForApproval(phone, text, batch.id);
        deliveryWatch.track(id, { ref: batch.id, to: phone, requesterChat: m.chatId });
        customerCreate.noteSummary(id, batch.id);
        reached++;
      } catch (e) {
        deliveryWatch.markUndelivered(batch.id, phone, String((e && e.message) || e).slice(0, 120));
        store.log(this.key, `${batch.id}: could not send to ${phone}: ` + String((e && e.message) || e).slice(0, 80));
      }
    }
    const who = to.map((p) => names[p] || '+' + p).join(', ');
    return reply(
      t(
        `${batch.id}: ${ok.length} discount rule(s) for ${st.customer} sent to ${who} for approval. Nothing is on the portal until they say OK; then each goes to the Super Admin.`,
        `${batch.id}: ${st.customer} ke ${ok.length} discount rule ${who} ko approval ke liye bhej diye. Unke OK tak portal pe kuch nahi; phir har rule Super Admin ke paas jayega.`,
      ) + (reached ? '' : t(' (They could not be reached just now — it goes when they write.)', ' (Abhi nahi pahunch paye — unke likhte hi chala jayega.)')),
    );
  }

  // "OK DSB-…" / "NO DSB-…": every rule in the batch at once. An OK puts each
  // on the portal for the Super Admin, exactly as a single rule's OK does
  // (discountToPortal); the agent and Prateek Sir each get one message.
  async decideDiscountBatch(m, decision, reply, t) {
    const batch = bulkDiscount.get(decision.requestId);
    if (!batch || batch.status !== 'pending') return reply(t(`${decision.requestId} not found — it may already be decided.`, `${decision.requestId} nahi mila — shayad pehle hi decide ho chuka hai.`));
    const me = store.normPhone(m.from);
    const approvers = this.discountApproverNumbers(batch);
    const names = this.approverNames();
    if (!approvers.includes(me)) return reply(t(`Only ${approvers.map((p) => names[p] || '+' + p).join(', ')} can decide ${batch.id}.`, `${batch.id} sirf ${approvers.map((p) => names[p] || '+' + p).join(', ')} decide kar sakte hain.`));
    const who = names[me] || customerCreate.approverName(m.from);
    deliveryWatch.delivered(batch.id, me);
    const reqs = bulkDiscount.requestsOf(batch);
    const tellAgent = async (text) => {
      if (!batch.chatId) return;
      try {
        const id = await this.transport.sendToChat(batch.chatId, text);
        this.recordOutgoing(batch.chatId, id, text);
      } catch (_) {
        /* the decision stands either way */
      }
    };
    let superAsked = false; // Prateek Sir has the batch's card: no second notice to him
    const notify = async (text) => {
      for (const p of this.discountNotifyOf(batch)) {
        if (store.normPhone(p) === me) continue;
        if (superAsked && require('../core/portalApprovals').isDecider(p)) continue;
        try {
          await escalation.ensureWindow(this.transport, p, 'Bulk discount — details follow').catch(() => {});
          await this.transport.sendText(p, text);
        } catch (_) {
          /* told on the dashboard either way */
        }
      }
    };
    if (!decision.yes) {
      for (const r of reqs) discountSetup.drop(r.id);
      bulkDiscount.close(batch.id, 'rejected');
      approvalLog.record({ kind: 'discount', id: batch.id, event: 'rejected', by: who, customer: batch.customer, detail: `bulk: ${reqs.length} rule(s)${decision.why ? ' — ' + decision.why : ''}` });
      await tellAgent(t(`❌ Bulk discount ${batch.id} (${reqs.length} rules for ${batch.customer}) was not approved by ${who}${decision.why ? ': ' + decision.why : ''}. Nothing was set on the portal.`, `❌ Bulk discount ${batch.id} (${batch.customer} ke ${reqs.length} rule) ${who} ne approve nahi kiye${decision.why ? ': ' + decision.why : ''}. Portal pe kuch set nahi hua.`));
      await notify(`❌ *Rejected by ${who}* — bulk discount ${batch.id}\nCustomer: *${batch.customer}* · ${reqs.length} rule(s)${batch.by ? ' · asked by ' + batch.by : ''}${decision.why ? '\nReason: ' + decision.why : ''}\nNothing was set on the Dealer Portal.`);
      return reply(t(`Rejected ${batch.id} (${reqs.length} rules).`, `${batch.id} reject kar diya (${reqs.length} rule).`));
    }
    const done = [];
    const failed = [];
    // Every rule of the batch on ONE card to Prateek Sir (superApproveRule).
    this._superBatch = { id: batch.id, refs: [] };
    for (const r of reqs) {
      r.okBy = who;
      r.okByPhone = me;
      r.batchId = r.batchId || batch.id;
      const sent = await this.discountToPortal(r, who).catch((e) => ({ ok: false, why: require('../core/portalWhy').plainWhy(e).en }));
      if (sent.ok) {
        done.push({ r, sent });
        approvalLog.record({ kind: 'discount', id: r.id, event: 'approved', by: who, customer: r.customer, detail: `${r.rule.target} ${r.rule.value}% — bulk ${batch.id}; rule #${sent.ruleId} on the portal for the Super Admin` });
      } else failed.push({ r, why: sent.why });
    }
    const sb = this._superBatch;
    this._superBatch = null;
    let superCard = null;
    if (sb && sb.refs.length) {
      superCard = await require('../core/portalApprovals')
        .askSuper(this, { refs: sb.refs.map((x) => x.ruleId), customer: batch.customer, lines: sb.refs.map((x) => `#${x.ruleId} ${(x.req.rule || {}).target || ''} ${(x.req.rule || {}).value != null ? (x.req.rule || {}).value + '%' : ''}`.trim()), okBy: who, byName: batch.by || null, label: batch.id })
        .catch(() => null);
    }
    bulkDiscount.close(batch.id, 'approved');
    // LIVE OR WAITING, AS THE PORTAL SAYS (founder, 1 Dec; live, DSB-Y1UV / DSB-6EB3: rules 6204–6206 were approved on
    // the portal with the Super Admin login at once, and every message still said "Super Admin ke liye hain").
    const ids = done.map((x) => '#' + x.sent.ruleId).join(', ');
    const live = done.filter((x) => x.sent.live);
    const waiting = done.filter((x) => !x.sent.live);
    const liveIds = live.map((x) => '#' + x.sent.ruleId).join(', ');
    const waitIds = waiting.map((x) => '#' + x.sent.ruleId).join(', ');
    const failedLines = failed.map((x) => `• ${x.r.rule.target}: ${x.why}`).join('\n');
    superAsked = Boolean(superCard);
    const en = [
      live.length ? `${live.length} rule(s) approved on the Dealer Portal and live now (${liveIds}).` : '',
      waiting.length ? `${waiting.length} rule(s) wait for the Super Admin on the Dealer Portal (${waitIds}); the discount applies once approved.` : '',
    ].filter(Boolean).join(' ');
    const hi = [
      live.length ? `${live.length} rule Dealer Portal pe approve ho gaye, discount abhi se lagega (${liveIds}).` : '',
      waiting.length ? `${waiting.length} rule Dealer Portal pe Super Admin ke approval ke liye hain (${waitIds}); approve hote hi discount lagega.` : '',
    ].filter(Boolean).join(' ');
    await tellAgent(
      t(
        `✅ ${who} approved bulk discount ${batch.id} for ${batch.customer}: ${en || '—'}${failed.length ? `\n\n${failed.length} could not be put on the portal:\n${failedLines}` : ''}`,
        `✅ ${who} ne ${batch.customer} ka bulk discount ${batch.id} approve kar diya: ${hi || '—'}${failed.length ? `\n\n${failed.length} portal pe nahi gaye:\n${failedLines}` : ''}`,
      ),
    );
    await notify(`✅ *Approved by ${who}* — bulk discount ${batch.id}\nCustomer: *${batch.customer}* · ${done.length} rule(s)${batch.by ? ' · asked by ' + batch.by : ''}\nOn the Dealer Portal: ${ids || '—'}${live.length ? `\nApproved there with the Super Admin login — live now: ${liveIds}` : ''}${waiting.length ? `\nPlease approve or reject on the Dealer Portal (Super Admin): ${waitIds}` : ''}${failed.length ? `\nNot put on the portal (${failed.length}):\n${failedLines}` : ''}`);
    return reply(
      t(
        `Approved ${batch.id}: ${[live.length ? `${live.length} live on the portal` : '', waiting.length ? `${waiting.length} waiting for the Super Admin` : ''].filter(Boolean).join(', ') || '0 on the portal'}${failed.length ? `, ${failed.length} failed` : ''}.`,
        `${batch.id} approve: ${[live.length ? `${live.length} rule portal pe live` : '', waiting.length ? `${waiting.length} Super Admin ke liye` : ''].filter(Boolean).join(', ') || 'portal pe kuch nahi'}${failed.length ? `, ${failed.length} nahi gaye` : ''}.`,
      ),
    );
  }

  // WHO DECIDES A DISCOUNT ON WHATSAPP (config.creation.discountApprovers -
  // Arun Sir). Empty: the Sales Heads, as before.
  // `by`: the request (its byPhone / chatId) or the agent's number. Himanshu's go to Prateek Sir
  // (config.creation.approversForAgent). Without `by`: everyone who decides any discount.
  discountApproverNumbers(by) {
    // Set on the dashboard (core/approvalRoutes, "Discount setup", and an agent's own sub-category).
    const routes = require('../core/approvalRoutes');
    const keys = (o) => Object.keys(o || {}).map((p) => store.normPhone(p));
    if (by === undefined) return [...new Set(keys(routes.approversOf('discount')))];
    return keys(routes.route('discount', { agent: this.discountAgentOf(by) }).approvers);
  }
  // The agent behind a discount request (its number or chat), or what was passed.
  discountAgentOf(by) {
    return by && typeof by === 'object' ? by.byPhone || by.chatId || null : by || null;
  }
  // Who is told of a discount decision: the dashboard's notify list for it.
  discountNotifyOf(by) {
    return Object.keys(require('../core/approvalRoutes').route('discount', { agent: this.discountAgentOf(by) }).notify || {});
  }
  // The approvers of one DSC- / DSB- / CLD- request, by its id.
  discountApproversOf(id) {
    const rid = String(id || '').toUpperCase();
    const req = /^DSB-/.test(rid) ? bulkDiscount.get(rid) : /^CLD-/.test(rid) ? collectionDays.find(rid) : discountSetup.find(rid);
    return this.discountApproverNumbers(req || null);
  }
  approverNames() {
    const extra = Object.assign({}, ...Object.values(config.creation.approversForAgent || {}));
    return { ...extra, ...require('../core/approvalRoutes').people(), ...(config.creation.approvers || {}), ...(config.creation.discountApprovers || {}) };
  }

  // A COLLECTION-DAYS CHANGE TO ARUN SIR (founder, 13 Oct), the way a
  // discount request goes: kept and resent if his window is shut.
  //   -> { approvers, reached }
  async collectionDaysToApprover(req) {
    const to = this.discountApproverNumbers(req);
    const names = this.approverNames();
    const text = collectionDays.approvalText(req);
    let reached = 0;
    for (const phone of to) {
      try {
        await escalation.ensureWindow(this.transport, phone, 'Collection days approval coming — details follow').catch(() => {});
        const id = await this.sendForApproval(phone, text, req.id);
        deliveryWatch.track(id, { ref: req.id, to: phone, requesterChat: req.chatId || null });
        customerCreate.noteSummary(id, req.id);
        reached++;
      } catch (e) {
        deliveryWatch.markUndelivered(req.id, phone, String((e && e.message) || e).slice(0, 120));
        store.log(this.key, `${req.id}: could not send to ${phone}: ` + String((e && e.message) || e).slice(0, 80));
      }
    }
    return { approvers: to.map((p) => names[p] || '+' + p).join(', '), reached };
  }

  // "OK CLD-7F3K" / "NO CLD-7F3K" from Arun Sir: only his OK writes the new
  // collection days to the portal; the agent who asked is told either way.
  async decideCollectionDays(m, decision, reply, t) {
    const req = collectionDays.find(decision.requestId);
    if (req && req.status === 'closed') return reply(t(`${decision.requestId} was closed — collection days can only be changed by the Super Admin on the portal for now.`, `${decision.requestId} band kar diya gaya hai — collection days abhi sirf Super Admin portal pe change kar sakte hain.`));
    if (!req || req.status !== 'pending') return reply(t(`${decision.requestId} not found — it may already be decided.`, `${decision.requestId} nahi mila — shayad pehle hi decide ho chuka hai.`));
    const me = store.normPhone(m.from);
    const approvers = this.discountApproverNumbers(req);
    const names = this.approverNames();
    if (!approvers.includes(me)) return reply(t(`Only ${approvers.map((p) => names[p] || '+' + p).join(', ')} can decide ${req.id}.`, `${req.id} sirf ${approvers.map((p) => names[p] || '+' + p).join(', ')} decide kar sakte hain.`));
    const who = names[me] || customerCreate.approverName(m.from);
    deliveryWatch.delivered(req.id, me);
    const tell = async (en, hi) => {
      if (!req.chatId) return;
      const text = lang.for(req.chatId)(en, hi);
      try {
        const id = await this.transport.sendToChat(req.chatId, text);
        this.recordOutgoing(req.chatId, id, text);
      } catch (_) {
        /* the decision stands either way */
      }
    };
    if (!decision.yes) {
      collectionDays.close(req.id, 'rejected', who);
      approvalLog.record({ kind: 'collectionDays', id: req.id, event: 'rejected', by: who, customer: req.customer, detail: (decision.why || '').slice(0, 120) || null });
      await tell(
        `❌ ${who} did not approve ${req.id}: ${req.customer} stays at ${req.oldDays != null ? req.oldDays : 'its current'} collection days${decision.why ? ' — ' + decision.why : ''}.`,
        `❌ ${who} ne ${req.id} approve nahi kiya: ${req.customer} ke collection days ${req.oldDays != null ? req.oldDays : 'pehle jaise'} hi rahenge${decision.why ? ' — ' + decision.why : ''}.`,
      );
      await reply(t(`Rejected ${req.id}. ${req.by || 'The agent'} has been told.`, `${req.id} reject kar diya. ${req.by || 'Agent'} ko bata diya.`));
      return this.showNextPending(m, t).catch(() => false);
    }
    let out = null;
    let why = null;
    try {
      out = await portal.setCollectionDays(req.accountId, req.newDays);
    } catch (e) {
      store.log(this.key, `${req.id}: portal error: ${String((e && e.message) || e).slice(0, 300)}`);
      why = require('../core/portalWhy').portalWhy(e);
    }
    if (!out || !out.ok) {
      const shows = out && out.now != null ? out.now : null;
      why = why || { en: `the portal still shows ${shows != null ? shows : 'something else'}`, hi: `portal pe abhi bhi ${shows != null ? shows : 'kuch aur'} dikh raha hai` };
      approvalLog.record({ kind: 'collectionDays', id: req.id, event: 'failed', by: who, customer: req.customer, detail: why.en });
      store.log(this.key, `${req.id}: approved but not changed on the portal: ${why.en}`);
      await tell(
        `${who} approved ${req.id}, but the portal did not take it (${why.en}). It is still waiting — try again later or ask the portal team.`,
        `${who} ne ${req.id} approve kar diya, par portal ne change nahi liya (${why.hi}). Request abhi bhi khula hai — baad mein dobara try karenge ya portal team se baat kijiye.`,
      );
      return reply(t(`Approved, but the portal did not take it: ${why.en}. ${req.id} stays open — send OK ${req.id} again to retry.`, `Approve kiya, par portal ne nahi liya: ${why.hi}. ${req.id} khula hai — dobara try ke liye OK ${req.id} bhejiye.`));
    }
    collectionDays.close(req.id, 'approved', who);
    approvalLog.record({ kind: 'collectionDays', id: req.id, event: 'approved', by: who, customer: req.customer, detail: `${out.before != null ? out.before : '—'} → ${out.now} days, set on the portal` });
    await tell(
      `✅ ${who} approved ${req.id}: the change for ${req.customer} is done.`,
      `✅ ${who} ne ${req.id} approve kar diya: ${req.customer} ka change ho gaya.`,
    );
    await reply(t(`Approved ${req.id}: ${req.customer} is now ${out.now} collection days on the portal.`, `${req.id} approve: ${req.customer} ke collection days ab portal pe ${out.now} hain.`));
    return this.showNextPending(m, t).catch(() => false);
  }

  // THE REQUEST TO ARUN SIR (founder, 30 Sep). Nothing goes to the portal
  // until he says OK. A request that does not reach him (no 24-hour window)
  // is kept and sent when he writes (resendUndelivered).
  //   -> { ok, approvers, waitingApprover: true } | { ok: false, why }
  // A UNIVERSAL DISCOUNT (core/bulkRules) to its approvers on WhatsApp — Approval categories › Universal discount.
  async bulkRuleToApprovers(rec) {
    const route = require('../core/approvalRoutes').route('universal_discount');
    const to = Object.keys(route.approvers || {});
    if (!to.length) return { ok: false, why: 'nobody is set to approve a universal discount (Approval categories › Universal discount)' };
    const text = require('../core/bulkRules').approvalText(rec);
    const reached = [];
    for (const phone of to) {
      try {
        await escalation.ensureWindow(this.transport, phone, 'Discount approval coming — details follow').catch(() => {});
        const id = await this.sendForApproval(phone, text, rec.id);
        deliveryWatch.track(id, { ref: rec.id, to: phone });
        reached.push(route.approvers[phone] || '+' + phone);
      } catch (e) {
        deliveryWatch.markUndelivered(rec.id, phone, String((e && e.message) || e).slice(0, 120));
        store.log(this.key, `${rec.id}: could not send to ${phone}: ` + String((e && e.message) || e).slice(0, 80));
      }
    }
    require('../core/bulkRules').noteSent(rec.id, reached);
    store.log(this.key, `${rec.id}: universal discount sent to ${reached.join(', ') || 'nobody'}`);
    return { ok: reached.length > 0, approvers: reached };
  }
  async decideBulkRule(m, decision, reply, t) {
    const br = require('../core/bulkRules');
    const rec = br.find(decision.requestId);
    if (!rec) return reply(t(`${decision.requestId} not found.`, `${decision.requestId} nahi mila.`));
    const routes = require('../core/approvalRoutes');
    const route = routes.route('universal_discount');
    const me = store.normPhone(m.from);
    if (!Object.keys(route.approvers || {}).map((p) => store.normPhone(p)).includes(me)) {
      const whoCan = Object.values(route.approvers || {}).join(', ') || 'the Universal discount approvers';
      return reply(t(`Only ${whoCan} can decide ${rec.id}.`, `${rec.id} sirf ${whoCan} decide kar sakte hain.`));
    }
    const who = route.approvers[me] || customerCreate.approverName(m.from);
    deliveryWatch.delivered(rec.id, me);
    const what = `${rec.partNo} ${rec.value}% for all customers`;
    if (!decision.yes) {
      const out = br.reject(rec.id, who, decision.why);
      if (!out.ok) return reply(t(`${rec.id} is ${out.why}.`, `${rec.id} ${out.why}.`));
      approvalLog.record({ kind: 'discount', id: rec.id, event: 'rejected', by: who, customer: 'All customers', detail: what + (decision.why ? ' — ' + decision.why : '') });
      await routes.tellDecision(this.transport, route, 'Universal discount decision', `❌ ${rec.id} (${what}) rejected by ${who}${decision.why ? ': ' + decision.why : ''}.`, { except: [me] }).catch(() => 0);
      return reply(t(`Rejected ${rec.id}. Nothing was put on the Dealer Portal.`, `${rec.id} reject kar diya. Dealer Portal pe kuch nahi gaya.`));
    }
    const out = await br.approve(rec.id, who);
    if (!out.ok) return reply(t(`${rec.id}: approved, but the Dealer Portal did not take it just now (${out.why}). Send OK ${rec.id} again in a while.`, `${rec.id} approve hua, par Dealer Portal ne abhi nahi liya (${out.why}). Thodi der baad OK ${rec.id} dobara bhejiye.`));
    approvalLog.record({ kind: 'discount', id: rec.id, event: 'approved', by: who, customer: 'All customers', detail: what });
    const liveNow = Boolean(out.rule.liveOnPortal);
    await routes.tellDecision(this.transport, route, 'Universal discount decision', `✅ ${rec.id} (${what}) approved by ${who} — ${liveNow ? `approved and live on the Dealer Portal (rule ${out.rule.ruleId || '?'})` : `on the Dealer Portal (rule ${out.rule.ruleId || '?'}) for the Super Admin's final approval`}.`, { except: [me] }).catch(() => 0);
    if (liveNow) return reply(t(`Approved ${rec.id}: rule ${out.rule.ruleId || '?'} is approved and live on the Dealer Portal.`, `${rec.id} approve: Dealer Portal pe rule ${out.rule.ruleId || '?'} approve ho kar live ho gaya.`));
    return reply(t(`Approved ${rec.id}: on the Dealer Portal (rule ${out.rule.ruleId || '?'}) for the Super Admin's final approval.`, `${rec.id} approve: Dealer Portal pe (rule ${out.rule.ruleId || '?'}) Super Admin ke final approval ke liye chala gaya.`));
  }

  async discountToApprover(req, requesterChat) {
    const to = this.discountApproverNumbers(req.byPhone || req.chatId ? req : requesterChat || null);
    if (!to.length) return { ok: false, why: 'no discount approver is set in the bot' };
    const names = this.approverNames();
    await discountSetup.fillPartNames([req]);
    const text = discountSetup.approvalText(req);
    let reached = 0;
    for (const phone of to) {
      try {
        await escalation.ensureWindow(this.transport, phone, 'Discount approval coming — details follow').catch(() => {});
        const id = await this.sendForApproval(phone, text, req.id);
        deliveryWatch.track(id, { ref: req.id, to: phone, requesterChat: requesterChat || null });
        customerCreate.noteSummary(id, req.id);
        reached++;
      } catch (e) {
        deliveryWatch.markUndelivered(req.id, phone, String((e && e.message) || e).slice(0, 120));
        store.log(this.key, `${req.id}: could not send to ${phone}: ` + String((e && e.message) || e).slice(0, 80));
      }
    }
    return { ok: true, waitingApprover: true, approvers: to.map((p) => names[p] || '+' + p).join(', '), reached };
  }

  // "OK DSC-7F3K" / "NO DSC-7F3K" from ARUN SIR (config.creation.
  // discountApprovers). His decision goes to Prateek Sir (discountSetupNotify):
  // approved - the rule is on the Dealer Portal and Prateek Sir is asked to
  // approve or reject it there as Super Admin; rejected - nothing is written.
  // The agent is told either way; the customer only once the Super Admin
  // approves it on the portal (core/discountWatch).
  async decideDiscount(m, decision, reply, t) {
    // A bulk batch (core/bulkDiscount): every rule in it at once.
    if (String(decision.requestId || '').toUpperCase().startsWith('DSB-')) return this.decideDiscountBatch(m, decision, reply, t);
    const req = discountSetup.find(decision.requestId);
    if (!req) return reply(t(`${decision.requestId} not found — it may already be done.`, `${decision.requestId} nahi mila — shayad pehle hi ho chuka hai.`));
    const me = store.normPhone(m.from);
    const approvers = this.discountApproverNumbers(req);
    const names = this.approverNames();
    if (!approvers.includes(me)) {
      const whoCan = approvers.map((p) => names[p] || '+' + p).join(', ');
      return reply(t(`Only ${whoCan} can approve or reject discount ${req.id}.`, `Discount ${req.id} sirf ${whoCan} approve ya reject kar sakte hain.`));
    }
    const who = names[me] || customerCreate.approverName(m.from);
    deliveryWatch.delivered(req.id, me);
    const what = req.type === 'change' ? `${req.customer}: ${req.oldValue}% → ${req.rule.value}%` : `${req.rule.ruleName || req.customer}`;
    const tell = async (text) => {
      if (!req.chatId) return;
      try {
        const id = await this.transport.sendToChat(req.chatId, text);
        this.recordOutgoing(req.chatId, id, text);
      } catch (e) {
        /* the decision stands either way */
      }
    };

    if (!decision.yes) {
      discountSetup.drop(req.id);
      store.log(this.key, `${req.id} (discount) rejected by ${who}`);
      approvalLog.record({ kind: 'discount', id: req.id, event: 'rejected', by: who, customer: req.customer, detail: what });
      await tell(t(`❌ Discount request ${req.id} (${what}) was not approved by ${who}${decision.why ? ': ' + decision.why : ''}. Nothing was set on the portal.`, `❌ Discount request ${req.id} (${what}) ${who} ne approve nahi kiya${decision.why ? ': ' + decision.why : ''}. Portal pe kuch set nahi hua.`));
      // Not the customer (founder, 8 Oct: a discount is shown only once the
      // Super Admin approves it — a rejected one, nowhere). The agent talks
      // to them.
      await this.tellDiscountSetup(req, { rejectedBy: who }, req.by).catch(() => {});
      return reply(t(`Rejected ${req.id}. ${req.by || 'The agent'} and Prateek Sir were told.`, `${req.id} reject kar diya. ${req.by || 'Agent'} aur Prateek Sir ko bata diya.`));
    }

    // APPROVED BY ARUN SIR: on the portal now, for the Super Admin.
    req.okBy = who;
    req.okByPhone = me;
    discountSetup.requests.set(req.id, req);
    const sent = await this.discountToPortal(req, who);
    if (req._superCard) sent.superCard = req._superCard;
    // HIS OK IS FINAL (founder, 16 Oct: "arun sir has already approved then
    // why we need approval again"; DSC-IWO6). A portal write that fails is
    // retried by itself (core/portalQueue) and he is told once it is on —
    // never asked to send OK again.
    if (!sent.ok) {
      if (m._fromQueue) {
        const err = new Error(sent.why || 'not on the portal yet');
        err.portalDown = true; // keep it queued
        throw err;
      }
      require('../core/portalQueue').add({ kind: 'discountWrite', key: 'discount:' + req.id, chatId: m.chatId, label: req.id, data: { requestId: req.id, from: m.from } });
      store.log(this.key, `${req.id} approved by ${who}; the portal write failed (${String(sent.why || '').slice(0, 80)}) — queued, retried by itself`);
      return reply(t(`✅ Approved ${req.id}. Putting it on the Dealer Portal did not work just now — I will keep trying by myself and tell you here once it is on. No need to send OK again.`, `✅ ${req.id} approve ho gaya. Portal pe daalne mein abhi dikkat aayi — main khud dobara try karta rahunga aur ho jaate hi yahin bata dunga. Dobara OK bhejne ki zaroorat nahi.`));
    }
    approvalLog.record({ kind: 'discount', id: req.id, event: 'approved', by: who, customer: req.customer, detail: `${what} — approved on WhatsApp; ${sent.waitsForAccount ? 'goes to the portal with the account' : 'rule #' + sent.ruleId + ' on the portal for the Super Admin'}` });
    await tell(t(`✅ ${who} approved ${req.id} (${what}).`, `✅ ${who} ne ${req.id} (${what}) approve kar diya.`) + '\n' + this.discountSentText(sent, t));
    await this.tellDiscountSetup(req, { ...sent, approvedBy: who }, req.by).catch(() => {});
    return reply(
      t(
        `Approved ${req.id}. ${sent.waitsForAccount ? 'It goes to the Dealer Portal when the account is open.' : sent.live ? `Rule #${sent.ruleId} is approved and live on the Dealer Portal — orders get the discount from now.` : `It is on the Dealer Portal as rule #${sent.ruleId}; Prateek Sir has been asked to approve it there as Super Admin.`}`,
        `${req.id} approve ho gaya. ${sent.waitsForAccount ? 'Account khulte hi Dealer Portal pe jayega.' : sent.live ? `Dealer Portal pe rule #${sent.ruleId} approve ho kar live ho gaya — ab se order pe discount lagega.` : `Dealer Portal pe rule #${sent.ruleId} ban gaya; Prateek Sir ko Super Admin pe approve karne ke liye bol diya hai.`}`,
      ),
    );
  }

  // ONE DISCOUNT REQUEST, WRITTEN TO THE DEALER PORTAL (founder, 28 Sep): a
  // new rule or the changed %, left PENDING for the Super Admin, who approves
  // it on the portal by hand. From then on orders get it: the portal applies
  // an APPROVED rule at order punch, and the rule starts at midnight the day
  // before (discountSetup.opensFrom), so it counts the moment it is approved.
  // core/discountWatch tells the agent when that happens.
  //   -> { ok, ruleId, name, live, waitsForAccount } | { ok: false, why }
  async discountToPortal(req, by) {
    const what = req.type === 'change' ? `${req.customer}: ${req.oldValue}% → ${req.rule.value}%` : `${req.rule.ruleName || req.customer}`;
    if (req.type === 'change') {
      let now;
      try {
        now = (await portal.listDiscountRules()).find((x) => String(x.rule_id || x.id) === String(req.ruleId));
      } catch (e) {
        return { ok: false, why: require('../core/portalWhy').plainWhy(e).en };
      }
      if (!now) {
        discountSetup.drop(req.id);
        return { ok: false, why: `rule #${req.ruleId} is no longer on the portal` };
      }
      // THE SAME RULE, only its % changed — never a new rule. Sent back whole,
      // so a PUT that treats a missing field as "clear it" cannot blank its
      // brand, dates or limits.
      const keep = ['rule_type', 'part_no', 'brand', 'dealer_id', 'discount_mode', 'min_qty', 'max_qty', 'min_amount', 'max_amount', 'is_active', 'valid_from', 'valid_to', 'priority', 'rule_metadata'];
      const body = {};
      for (const k of keep) if (now[k] !== undefined) body[k] = now[k];
      body.discount_value = req.rule.value;
      body.valid_from = discountSetup.opensFrom(now.valid_from);
      // A RULE WHOSE END DATE HAS PASSED (the portal refused a second rule, so this one is changed instead): it runs
      // again from today for what was approved — its days, or no end — never kept at the old, past date.
      if (now.valid_to && new Date(now.valid_to).getTime() < Date.now()) {
        const end = req.rule.days ? new Date(Date.now() + req.rule.days * 24 * 60 * 60 * 1000) : null;
        if (end) end.setHours(23, 59, 59, 0);
        body.valid_to = end ? new Date(end.getTime() - end.getTimezoneOffset() * 60000).toISOString().slice(0, 19) : null;
        body.valid_from = discountSetup.opensFrom(undefined);
        store.log(this.key, `${req.id}: rule ${req.ruleId} had ended (${String(now.valid_to).slice(0, 10)}) — runs again ${end ? 'till ' + body.valid_to.slice(0, 10) : 'with no end date'}`);
      }
      body.rule_name = discountSetup.ruleName(req.customer, req.rule.target, req.rule.value, req.by);
      // setBy: the agent who asked (the dashboard's "created by"); the
      // WhatsApp approver beside it.
      body.rule_metadata = { ...(now.rule_metadata || {}), source: 'whatsapp-bot', requestId: req.id, changedFrom: req.oldValue, setBy: req.by || by || null, okOnWhatsApp: by || null };
      let updated;
      try {
        updated = await portal.updateDiscountRule(req.ruleId, body);
      } catch (e) {
        const why = String((e && e.message) || e).slice(0, 120);
        store.log(this.key, `${req.id} discount update FAILED: ${why}`);
        return { ok: false, why };
      }
      discountSetup.drop(req.id);
      let live = String((updated && updated.approval_status) || 'PENDING').toUpperCase() === 'APPROVED';
      if (!live) live = await this.superApproveRule(req.ruleId, req.id, req);
      if (!live && req.chatId) require('../core/discountWatch').watch(req.ruleId, { chatId: req.chatId, name: body.rule_name, what, customerPhone: await this.discountCustomerPhone(req, req.accountId), customerName: req.customer, requestId: req.id, batchId: req.batchId || null });
      store.log(this.key, `${req.id}: rule ${req.ruleId} changed to ${req.rule.value}% on the portal — ${live ? 'APPROVED' : 'waiting for the Super Admin'}`);
      approvalLog.record({ kind: 'discount', id: req.id, event: 'sent to portal', by: by || null, customer: req.customer, detail: `${what} (rule #${req.ruleId})` });
      return { ok: true, ruleId: req.ruleId, name: body.rule_name, live };
    }

    // A new rule for an account that is itself still waiting: written to the
    // portal the moment the account opens (the account approval path).
    if (req.accountRequestId && customerCreate.parked(req.accountRequestId)) {
      req.status = 'approved';
      discountSetup.requests.set(req.id, req);
      store.log(this.key, `${req.id} waits for account ${req.accountRequestId} before it goes to the portal`);
      return { ok: true, name: req.rule.ruleName || what, waitsForAccount: req.accountRequestId };
    }
    const made = await this.createDiscountFor(req);
    if (!made.ok) {
      // A RULE FOR THIS CUSTOMER AND PART IS ALREADY THERE (6 Oct, live: Arun
      // Sir's "OK DSC-3TRP" got "409 Conflicting discount rule exists for part
      // — try OK again", twice; again could never work). The approved % goes
      // onto that rule instead.
      // RULE 6085 (founder, 16 Nov, "explain this"; live, DSC-PC12: Auto Master's approved MARUTI 14% met their
      // MARUTI 12% rule, and since the portal's words were made plain ("a discount rule for this already exists")
      // this test no longer saw the 409 — tried three times and the admins were told to check state and PIN).
      if ((made.conflict || /409|conflict|rule for this already exists/i.test(String(made.why || ''))) && !req._asChange) {
        const existing = await this.conflictingRule(req).catch(() => null);
        if (existing) {
          store.log(this.key, `${req.id}: a rule for it exists (#${existing.rule_id || existing.id}, ${existing.discount_value}%) — changing that one to ${req.rule.value}%`);
          Object.assign(req, { type: 'change', ruleId: existing.rule_id || existing.id, oldValue: Number(existing.discount_value), _asChange: true });
          discountSetup.requests.set(req.id, req);
          return this.discountToPortal(req, by);
        }
      }
      store.log(this.key, `${req.id} discount create FAILED: ${made.why}`);
      return { ok: false, why: made.why };
    }
    discountSetup.drop(req.id);
    store.log(this.key, `${req.id}: ${made.name} written to the portal as rule ${made.ruleId} — ${made.live ? 'APPROVED' : 'waiting for the Super Admin'}`);
    approvalLog.record({ kind: 'discount', id: req.id, event: 'sent to portal', by: by || null, customer: req.customer, detail: `${made.name} (rule #${made.ruleId})` });
    return { ok: true, ruleId: made.ruleId, name: made.name, live: made.live };
  }

  // A DISCOUNT SET UP OR CHANGED BY AN AGENT (founder, 29 Sep): Prateek Sir is
  // told what was set, for whom and by whom (config.creation.
  // discountSetupNotify). A notice only - the rule is approved or rejected on
  // the Dealer Portal by a Super Admin, not here, so it asks for no reply.
  async tellDiscountSetup(req, sent, by) {
    // Prateek Sir has the DISC-n card with Approve / Reject (superApproveRule): no second notice to him.
    const to = this.discountNotifyOf(req).filter((p) => !(sent && sent.superCard && require('../core/portalApprovals').isDecider(p)));
    if (!to.length) return;
    const r = req.rule || {};
    const on = r.kind === 'brand' ? `Brand ${r.target}` : r.kind === 'part' ? `Part ${r.target}` : 'All parts';
    const limits = [r.minQty > 1 ? `min qty ${r.minQty}` : null, r.maxQty ? `max qty ${r.maxQty}` : null, r.minAmount ? `min ₹${r.minAmount}` : null, r.maxAmount ? `max ₹${r.maxAmount}` : null, req.type === 'change' ? null : r.durationLabel ? `valid ${r.durationLabel}` : null].filter(Boolean);
    // Arun Sir's decision on WhatsApp (founder, 30 Sep), said first.
    const verdict = sent.rejectedBy
      ? `❌ *Rejected by ${sent.rejectedBy}* — ${req.id}`
      : sent.approvedBy
        ? `✅ *Approved by ${sent.approvedBy}* — ${req.id}`
        : null;
    const where = sent.rejectedBy
      ? 'Nothing was set on the Dealer Portal.'
      : sent.waitsForAccount
        ? `Goes to the Dealer Portal when the new account ${sent.waitsForAccount} is approved.`
        : `On the Dealer Portal as rule #${sent.ruleId}${sent.live ? ' — already APPROVED there.' : ' — waiting for a Super Admin.'}`;
    const ask = sent.rejectedBy
      ? 'For your information.'
      : sent.live || sent.waitsForAccount
        ? 'For your information.'
        : `Please approve or reject rule #${sent.ruleId} on the Dealer Portal (Super Admin) — customers get the discount once it is approved there.`;
    // Who the customer is, in a few lines, so he can judge the discount from
    // this message alone (founder, 30 Sep). A new account has no portal row
    // yet: its number is all there is.
    const brief = req.accountId
      ? await salesOrder.customerBrief({ id: req.accountId, name: req.customer }).catch(() => null)
      : req.phone || req.customerPhone
        ? 'Phone ' + (req.phone || req.customerPhone)
        : null;
    const text = [
      verdict,
      `🏷️ *Discount ${req.type === 'change' ? 'change' : 'setup'}* by ${by || 'an agent'}`,
      `Customer: *${req.customer}*`,
      brief,
      `${on} — ${req.type === 'change' ? `${req.oldValue}% → *${r.value}%*` : `*${r.value}%*`}${limits.length ? ' (' + limits.join(', ') + ')' : ''}`,
      r.mrp ? `MRP ₹${r.mrp} → ₹${discountSetup.priceAt(r.mrp, r.value)}` : null,
      where,
      '',
      ask,
    ]
      .filter((l) => l !== null)
      .join('\n');
    for (const phone of to) {
      try {
        await escalation.ensureWindow(this.transport, phone, 'Discount setup — details follow').catch(() => {});
        const id = await this.transport.sendText(phone, text);
        // Refused (no window): kept and sent when he writes (deliverQueuedNotices).
        noticeTexts.set('notice:' + req.id + '|' + store.normPhone(phone), { text, at: Date.now() });
        deliveryWatch.track(id, { ref: 'notice:' + req.id, to: phone });
      } catch (e) {
        store.log(this.key, `could not tell ${phone} of discount ${req.id}: ${String((e && e.message) || e).slice(0, 80)}`);
      }
    }
    store.log(this.key, `${req.id}: discount ${req.type} notice sent to ${to.join(', ')}`);
  }

  // A NEW CUSTOMER, CREATED: everything about them, to the team that looks
  // after new accounts (config.creation.accountCreatedTeam). -> how many told.
  async tellAccountCreatedTeam(req, account, approvedBy) {
    const team = require('../core/approvalRoutes').tezTeam();
    const a = req.answers || {};
    const text = accountCreatedText(a, account && account.username, req.byName || a.createdByName || (req.forSomeoneElse ? 'sales team' : 'the customer'), approvedBy);
    let told = 0;
    const already = (req.tezTold || []).map((p) => store.normPhone(p));
    for (const [phone, name] of Object.entries(team)) {
      if (already.includes(store.normPhone(phone))) continue; // sent before a restart cut the approval (18 Nov)
      try {
        await escalation.ensureWindow(this.transport, phone, 'New customer created — details follow', a.name || 'New customer').catch(() => {});
        const id = await this.transport.sendText(phone, text);
        req.tezTold = [...new Set([...(req.tezTold || []), store.normPhone(phone)])];
        if (a.requestId) customerCreate.markDone(a.requestId, { tezTold: req.tezTold });
        // Refused by WhatsApp (no 24-hour window, no billing for templates):
        // kept, and sent the moment they write (deliverQueuedNotices).
        noticeTexts.set('notice:' + a.requestId + '|' + store.normPhone(phone), { text, at: Date.now() });
        deliveryWatch.track(id, { ref: 'notice:' + a.requestId, to: phone });
        told++;
      } catch (e) {
        store.log(this.key, `new-customer details not sent to ${name || phone}: ` + String((e && e.message) || e).slice(0, 80));
      }
    }
    store.log(this.key, `${a.requestId}: new-customer details sent to ${told} of ${Object.keys(team).length} (${Object.values(team).join(', ')})`);
    return told;
  }

  // AN ACCOUNTS QUESTION, TO THE ACCOUNTS TEAM (founder, 6 Oct: "if any
  // thing related to accounts team send anurag"): who asked, their number,
  // what they asked and what the bot already checked. Anurag contacts them;
  // nothing waits on a reply here. -> { sent, names }
  async toAccounts(who, question, tried) {
    const acc = (config.payments && config.payments.accountants) || {};
    const lines = [
      '💬 *Accounts question* — from the WhatsApp bot',
      `From: ${who.name ? who.name + ' ' : ''}(+${store.normPhone(who.phone)})`,
      `They asked: "${String(question).slice(0, 300)}"`,
      tried ? `Bot already checked: ${String(tried).slice(0, 200)}` : null,
      '',
      'Please reply to them directly on WhatsApp / call them.',
    ].filter((l) => l !== null);
    const names = [];
    for (const [phone, name] of Object.entries(acc)) {
      try {
        await escalation.ensureWindow(this.transport, phone, 'Accounts question — details follow', who.name || 'Customer').catch(() => {});
        const id = await this.transport.sendText(phone, lines.join('\n'));
        deliveryWatch.track(id, { ref: 'notice:accounts:' + store.normPhone(who.phone), to: phone });
        names.push(name || phone);
      } catch (e) {
        store.log(this.key, `accounts question not sent to ${name || phone}: ` + String((e && e.message) || e).slice(0, 80));
      }
    }
    store.log(this.key, `accounts question from ${who.phone} sent to ${names.join(', ') || 'nobody'}: "${String(question).slice(0, 60)}"`);
    return { sent: names.length > 0, names };
  }

  // MADE ON TEZ ERP (founder, 6 Oct: "when tej expert say done on customer
  // which he created on tez erp this info also store in dashboard ... and
  // other tez expert get msg that this customer created on erp by tez expert
  // who done"). A Tez Expert's "done WA-…", or "done" swiped onto the details
  // the bot sent, or a bare "done" with one customer waiting for them: it is
  // recorded (the dashboard's Customers tab shows it), the other Tez Experts
  // are told, and the one who said it hears it is noted.
  // -> true when this message was that, false otherwise.
  async handleTezDone(m, reply, t) {
    const team = require('../core/approvalRoutes').tezTeam();
    const p = store.normPhone(m.from);
    if (!team[p] || m.isGroup) return false;
    const text = String(m.body || '').trim();
    if (!text) return false;
    // OK / NO NAMING THE REQUEST (founder, 17 Nov: "on reply ok or reject ... it update on dashboard"). Only with the
    // WA- id or swiped onto the card: a bare "ok" / "no" from them may be about anything.
    const swipedNotice = m.contextId ? String(deliveryWatch.refFor(m.contextId) || '') : '';
    const pointed = /\bWA-[A-Z0-9]{4,}\b/i.test(text) || /^notice:WA-/i.test(swipedNotice);
    const saysNo = pointed && TEZ_NO.test(text) && !TEZ_DONE.test(text.replace(TEZ_NO, ' '));
    const saysOk = pointed && !saysNo && TEZ_OK.test(text);
    if (!saysNo && !saysOk && !TEZ_DONE.test(text)) return false;
    // A request still waiting for its approver is theirs to decide, if this person is one of them.
    const namedId = (text.match(/\bWA-[A-Z0-9]{4,}\b/i) || [])[0];
    if (namedId && customerCreate.parked(namedId.toUpperCase()) && customerCreate.isAccountApprover(p, customerCreate.parked(namedId.toUpperCase()))) return false;
    const name = team[p];
    const events = approvalLog.between(new Date(Date.now() - 45 * 24 * 60 * 60 * 1000), new Date(Date.now() + 60000)).filter((e) => e.kind === 'account');
    const byId = new Map();
    for (const e of events) {
      if (!byId.has(e.id)) byId.set(e.id, []);
      byId.get(e.id).push(e);
    }
    const approved = [...byId.entries()].filter(([, l]) => l.some((e) => e.event === 'approved'));
    const waiting = approved.filter(([, l]) => !l.some((e) => e.event === 'tez created' || e.event === 'tez rejected'));
    const facts = (id) => {
      const l = byId.get(id) || [];
      const ap = l.find((e) => e.event === 'approved') || {};
      const rq = l.find((e) => e.event === 'requested') || {};
      return { customer: ap.customer || rq.customer || id, phone: ap.phone || rq.phone || null };
    };
    // Which customer: named, swiped onto, or the only one waiting.
    const named = (text.match(/\bWA-[A-Z0-9]{4,}\b/i) || [])[0];
    const swiped = m.contextId ? String(deliveryWatch.refFor(m.contextId) || '').replace(/^notice:/, '') : '';
    // "SARE … X KO CHOR KE" — all of them but the ones named (6 Oct, live:
    // Shubham Kumar's "Javed ko chor ke sare tez erp pe create kar diye hai").
    if (!saysNo && !named && !swiped && waiting.length > 1 && /\b(sare|saare|sab|sabhi|all|baki|baaki)\b/i.test(text)) {
      const said = text.toLowerCase();
      const firstWord = (x) =>
        String(facts(x).customer || '')
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .find((w) => w.length >= 3 && !/^(the|and|motors?|auto|automobiles?|parts?|car|bike|point|service|center|centre|enterprises?|traders?)$/.test(w));
      const left = waiting.filter(([x]) => {
        const w = firstWord(x);
        return w && said.includes(w);
      });
      const doneIds = waiting.map(([x]) => x).filter((x) => !left.some(([y]) => y === x));
      if (doneIds.length) {
        for (const x of doneIds) approvalLog.record({ kind: 'account', id: x, event: 'tez created', by: name, customer: facts(x).customer, phone: facts(x).phone });
        store.log(this.key, `${name}: ${doneIds.length} customer(s) made on Tez ERP (${doneIds.join(', ')}), not ${left.map(([x]) => x).join(', ') || '-'}`);
        const names = doneIds.map((x) => facts(x).customer);
        const pending = left.map(([x]) => facts(x).customer);
        const told = [];
        for (const [other, otherName] of Object.entries(team)) {
          if (store.normPhone(other) === p) continue;
          try {
            await escalation.ensureWindow(this.transport, other, 'Customers made on Tez ERP — details follow', names[0]).catch(() => {});
            const sid = await this.transport.sendText(other, `✅ Tez ERP pe bana diye, ${name} ne:\n${names.map((n) => '• ' + n).join('\n')}${pending.length ? `\n\nAbhi baaki: ${pending.join(', ')}` : ''}`);
            deliveryWatch.track(sid, { ref: 'notice:tez:batch', to: other });
            told.push(otherName || other);
          } catch (e) {
            store.log(this.key, `could not tell ${otherName || other} of the Tez ERP batch: ` + String((e && e.message) || e).slice(0, 80));
          }
        }
        const still = left.map(([x]) => facts(x).customer + ' (' + x + ')').join(', ');
        return reply(
          t(
            `Noted ✅ — on Tez ERP:\n${names.map((n) => '• ' + n).join('\n')}${still ? `\n\nStill to do: ${still}` : ''}${told.length ? '\n' + told.join(', ') + ' told.' : ''}`,
            `Note kar liya ✅ — Tez ERP pe ban gaye:\n${names.map((n) => '• ' + n).join('\n')}${still ? `\n\nAbhi baaki: ${still}` : ''}${told.length ? '\n' + told.join(', ') + ' ko bata diya.' : ''}`,
          ),
        );
      }
    }
    let id = named ? named.toUpperCase() : /^WA-/i.test(swiped) ? swiped.toUpperCase() : waiting.length === 1 ? waiting[0][0] : null;
    if (named && !byId.has(id)) {
      // One character off, as approvers type them.
      const near = approved.map(([x]) => x).filter((x) => x.length === id.length && [...x].filter((ch, i) => ch !== id[i]).length <= 1);
      if (near.length === 1) id = near[0];
    }
    if (!id) {
      if (!waiting.length) return false; // a "done" about something else
      const list = waiting.slice(-10).map(([x]) => `• ${facts(x).customer} — *done ${x}*`).join('\n');
      return reply(
        t(
          `Which customer is made on Tez ERP? ${waiting.length} are waiting:\n${list}`,
          `Kaunsa customer Tez ERP pe bana? ${waiting.length} pending hain:\n${list}`,
        ),
      );
    }
    if (!byId.has(id) || !approved.some(([x]) => x === id)) {
      return reply(t(`${id} is not a customer the bot opened.`, `${id} bot ka khola hua customer nahi hai.`));
    }
    const f = facts(id);
    const already = (byId.get(id) || []).find((e) => e.event === 'tez created');
    if (already) {
      return reply(t(`${f.customer} (${id}) was already marked made on Tez ERP by ${already.by}.`, `${f.customer} (${id}) pehle hi ${already.by} ne Tez ERP pe bana diya tha.`));
    }
    // NOT MADE ON TEZ ERP: kept with the reason (the dashboard shows it), the other Tez people and those told of
    // customer decisions hear it. An OK later still marks it made.
    if (saysNo) {
      const why = text.replace(/\bWA-[A-Z0-9]{4,}\b/gi, ' ').replace(TEZ_NO, ' ').replace(/^[\s,.:\-–—]+|[\s,.:\-–—]+$/g, '').replace(/\s+/g, ' ').trim().slice(0, 200);
      approvalLog.record({ kind: 'account', id, event: 'tez rejected', by: name, customer: f.customer, phone: f.phone, note: why || null });
      store.log(this.key, `${id}: ${f.customer} NOT made on Tez ERP — ${name}${why ? ': ' + why : ''}`);
      const msg = `❌ *${f.customer}* (${id}) — Tez ERP pe nahi banaya, ${name} ne.${why ? '\nWajah: ' + why : ''}`;
      const told = [];
      const routes = require('../core/approvalRoutes');
      for (const [other, otherName] of Object.entries({ ...team, ...routes.notifyOf('customer_creation') })) {
        if (store.normPhone(other) === p) continue;
        try {
          await escalation.ensureWindow(this.transport, other, `${f.customer} not made on Tez ERP — details follow`, f.customer).catch(() => {});
          const sid = await this.transport.sendText(other, msg);
          deliveryWatch.track(sid, { ref: 'notice:tez:' + id, to: other });
          told.push(otherName || other);
        } catch (e) {
          store.log(this.key, `${id}: could not tell ${otherName || other} it was not made on Tez ERP: ` + String((e && e.message) || e).slice(0, 80));
        }
      }
      return reply(
        t(
          `Noted ❌ — ${f.customer} (${id}) not made on Tez ERP${why ? ' (' + why + ')' : ''}.${told.length ? ' ' + told.join(', ') + ' told.' : ''}`,
          `Note kar liya ❌ — ${f.customer} (${id}) Tez ERP pe nahi bana${why ? ' (' + why + ')' : ''}.${told.length ? ' ' + told.join(', ') + ' ko bata diya.' : ''}`,
        ),
      );
    }
    approvalLog.record({ kind: 'account', id, event: 'tez created', by: name, customer: f.customer, phone: f.phone });
    store.log(this.key, `${id}: ${f.customer} made on Tez ERP by ${name}`);
    // The other Tez Experts, so nobody makes it twice.
    const told = [];
    for (const [other, otherName] of Object.entries(team)) {
      if (store.normPhone(other) === p) continue;
      try {
        const msg = `✅ *${f.customer}* (${id}) — Tez ERP pe bana diya, ${name} ne. Ise dobara banane ki zarurat nahi.`;
        await escalation.ensureWindow(this.transport, other, `${f.customer} made on Tez ERP — details follow`, f.customer).catch(() => {});
        const sid = await this.transport.sendText(other, msg);
        deliveryWatch.track(sid, { ref: 'notice:tez:' + id, to: other });
        told.push(otherName || other);
      } catch (e) {
        store.log(this.key, `${id}: could not tell ${otherName || other} it is on Tez ERP: ` + String((e && e.message) || e).slice(0, 80));
      }
    }
    return reply(
      t(
        `Noted ✅ — ${f.customer} (${id}) is on Tez ERP.${told.length ? ' ' + told.join(', ') + ' told.' : ''}`,
        `Note kar liya ✅ — ${f.customer} (${id}) Tez ERP pe ban gaya.${told.length ? ' ' + told.join(', ') + ' ko bata diya.' : ''}`,
      ),
    );
  }

  // NOTICES THAT NEVER ARRIVED (the new-customer details to Tez Expert), sent
  // the moment that person writes. 29 Sep, live: Alam ji's REGAL99 notice was
  // refused - 131042 no billing for the template, 131047 no 24-hour window -
  // while Shubham Kumar, who had written recently, got it.
  async deliverQueuedNotices(m) {
    const p = store.normPhone(m.from);
    if (!p) return 0;
    let sent = 0;
    for (const u of deliveryWatch.allUndelivered()) {
      if (!String(u.ref).startsWith('notice:') || !Object.keys(u.to || {}).includes(p)) continue;
      const kept = noticeTexts.get(u.ref + '|' + p);
      if (!kept || kept.done || !kept.text) {
        deliveryWatch.delivered(u.ref, p);
        continue;
      }
      try {
        const text = lang.for(m.chatId)('(Sent earlier, but WhatsApp could not deliver it then)\n\n', '(Pehle bheja tha, par tab pahunch nahi paya)\n\n') + kept.text;
        const id = await this.transport.sendText(p, text);
        deliveryWatch.track(id, { ref: u.ref, to: p });
        deliveryWatch.delivered(u.ref, p);
        noticeTexts.set(u.ref + '|' + p, { done: true, at: Date.now() });
        sent++;
        store.log(this.key, `${u.ref}: sent to ${p} now that they wrote — it had not reached them`);
      } catch (e) {
        store.log(this.key, `${u.ref}: could not send to ${p} again: ` + String((e && e.message) || e).slice(0, 80));
      }
    }
    return sent;
  }

  // AN APPROVER WHO WRITES TO THE BOT, with requests that never reached them
  // (core/deliveryWatch): each still-open account request is sent again now,
  // while their 24-hour window is open. 29 Sep, founder: an agent's customer
  // waited because Arun Sir had not written for a day.
  async resendUndelivered(m) {
    const p = store.normPhone(m.from);
    if (!p || !(customerCreate.isApprover(p) || this.discountApproverNumbers().includes(p) || lossBilling.isApprover(p))) return 0;
    const t = lang.for(m.chatId);
    let sent = 0;
    for (const u of deliveryWatch.allUndelivered()) {
      if (!Object.keys(u.to || {}).includes(p) || String(u.ref).startsWith('notice:')) continue;
      // AN ORDER OR LOSS-BILLING APPROVAL that never reached him (founder, 10 Nov; live, Car Place: ORD-1733-ADV to
      // Prateek Sir was refused for the 24 hours, he wrote "Hi" a minute later and was shown something else).
      // Sent again as it went, while the order still waits for it.
      if (/^ORD-/i.test(u.ref)) {
        const order = store.orders().find((o) => o.id === u.ref);
        const kept = approvalTexts.get(u.ref + '|' + p);
        if (!order || order.status !== 'approval' || !kept || !kept.text) {
          deliveryWatch.delivered(u.ref, p);
          continue;
        }
        try {
          const id = await this.sendForApproval(p, t('Waiting for you (it could not be delivered earlier):\n\n', 'Aapke liye ruka hua tha (pehle pahunch nahi paya tha):\n\n') + kept.text, u.ref);
          deliveryWatch.track(id, { ref: u.ref, to: p });
          customerCreate.noteSummary(id, u.ref);
          deliveryWatch.delivered(u.ref, p);
          sent++;
          store.log(this.key, `${u.ref}: sent again to ${p} — it had not reached them`);
        } catch (e) {
          store.log(this.key, `${u.ref}: could not send again to ${p}: ` + String((e && e.message) || e).slice(0, 80));
        }
        continue;
      }
      // A DISCOUNT REQUEST that never reached him (30 Sep: Arun Sir approves them).
      if (/^CLD-/i.test(u.ref)) {
        const creq = collectionDays.find(u.ref);
        if (!creq || creq.status !== 'pending') {
          deliveryWatch.delivered(u.ref, p);
          continue;
        }
        try {
          const id = await this.sendForApproval(p, t('Waiting for you (it could not be delivered earlier):\n\n', 'Aapke liye ruka hua tha (pehle pahunch nahi paya tha):\n\n') + collectionDays.approvalText(creq), u.ref);
          deliveryWatch.track(id, { ref: u.ref, to: p, requesterChat: creq.chatId || null });
          deliveryWatch.delivered(u.ref, p);
          sent++;
        } catch (e) {
          store.log(this.key, `${u.ref}: could not send again to ${p}: ` + String((e && e.message) || e).slice(0, 80));
        }
        continue;
      }
      if (/^DSC-/i.test(u.ref)) {
        const dreq = discountSetup.find(u.ref);
        if (!dreq || dreq.status === 'approved') {
          deliveryWatch.delivered(u.ref, p);
          continue;
        }
        try {
          await discountSetup.fillPartNames([dreq]);
          const text = t('Waiting for you (it could not be delivered earlier):\n\n', 'Aapke liye ruka hua tha (pehle pahunch nahi paya tha):\n\n') + discountSetup.approvalText(dreq);
          const id = await this.sendForApproval(p, text, u.ref);
          deliveryWatch.track(id, { ref: u.ref, to: p, requesterChat: dreq.chatId || null });
          deliveryWatch.delivered(u.ref, p);
          sent++;
          store.log(this.key, `${u.ref}: sent again to ${p} — it had not reached them`);
        } catch (e) {
          store.log(this.key, `${u.ref}: could not send again to ${p}: ` + String((e && e.message) || e).slice(0, 80));
        }
        continue;
      }
      const form = customerCreate.parked(u.ref);
      if (!form) {
        deliveryWatch.delivered(u.ref, p); // decided or gone: nothing to send
        continue;
      }
      try {
        const text = t('Waiting for you (it could not be delivered earlier):\n\n', 'Aapke liye ruka hua tha (pehle pahunch nahi paya tha):\n\n') + customerCreate.summary(form, t);
        const id =
          form._photo && this.transport.sendImage && form.answers.shopPhoto
            ? await this.transport.sendImage(p, Buffer.from(form._photo, 'base64'), form.answers.shopPhoto.mime, text)
            : await this.sendForApproval(p, text, u.ref);
        if (form._photo) await this.sendFormExtras(p, form, `${u.ref} — extra photo`);
        customerCreate.noteSummary(id, u.ref);
        if (form._photo && form.answers.shopPhoto) customerCreate.noteSummary(await this.sendApprovalButtons(p, u.ref, form.answers.name), u.ref);
        customerCreate.noteResent(u.ref);
        deliveryWatch.track(id, { ref: u.ref, to: p, requesterChat: form.chatId || null });
        deliveryWatch.delivered(u.ref, p);
        sent++;
        store.log(this.key, `${u.ref}: sent again to ${p} — it had not reached them`);
      } catch (e) {
        store.log(this.key, `${u.ref}: could not send again to ${p}: ` + String((e && e.message) || e).slice(0, 80));
      }
    }
    return sent;
  }

  // EVERYTHING STILL WAITING ON HIM, AGAIN THE NEXT DAY (founder, 10 Oct:
  // "resend arun sir all the pending approval request of discount and customer
  // when he say hii to next day if he rejected that approval then dont send
  // again"). His first message of the day brings back each account and
  // discount request from an earlier day that is still open for him —
  // approved or rejected ones are no longer open (openApprovals), so they
  // never come back. Once a day; orders are not part of it.
  //
  // { now: true } — EVERYTHING still open for him, sent at once, whatever
  // day it was asked (founder, 12 Oct: "resend the approval to arun sir which
  // is not done or failed on approval"; resendOpenNow). -> { sent, ids }
  async resendPendingNextDay(m, { now = false } = {}) {
    const p = store.normPhone(m.from);
    if (!p || !(customerCreate.isApprover(p) || this.discountApproverNumbers().includes(p))) return now ? { sent: 0, ids: [] } : 0;
    const day = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: config.tz || 'Asia/Kolkata' });
    const today = day(Date.now());
    if (!now) {
      if (dailyResend.get(p) === today) return 0;
      dailyResend.set(p, today);
    }
    const sentAt = (id) => {
      const at = /^WA-/.test(id) ? (customerCreate.parked(id) || {}).at : /^DSB-/.test(id) ? (bulkDiscount.get(id) || {}).at : /^CLD-/.test(id) ? (collectionDays.find(id) || {}).at : (discountSetup.find(id) || {}).at;
      const ms = typeof at === 'number' ? at : Date.parse(at || '');
      return Number.isFinite(ms) ? ms : null;
    };
    // An account request whose number has an account by now is closed, not
    // sent again (15 Oct, live: WA-MUWOHWXP, opened as Dinesh Motors on 9 Oct,
    // was resent daily until Arun Sir said OK).
    for (const id of portal.isMock ? [] : this.openApprovals().filter((x) => /^WA-/.test(x))) {
      const form = customerCreate.parked(id);
      const ph = form && form.answers && form.answers.phone;
      if (!ph) continue;
      const have = await require('../core/customers').resolve(store.normPhone(ph)).catch(() => null);
      if (have && have.found && have.buyerId) {
        customerCreate.unpark(id);
        store.log(this.key, `${id}: +${ph} already has an account (${have.name}) — closed, not sent again`);
      }
    }
    const ids = this.openApprovals()
      .filter((id) => /^(WA|DSC|DSB|CLD)-/.test(id) && this.mayDecide(id, p))
      // Waiting on the portal team to make a vendor a customer (vendorBlocked): not sent every day — the console's
      // "send again" still sends it.
      .filter((id) => {
        if (now || !/^WA-/.test(id)) return true;
        const f = customerCreate.parked(id);
        const gst = f && f.answers && f.answers.gstNo;
        return !(gst && portal.gstIsVendor(gst));
      })
      .filter((id) => {
        const ms = sentAt(id);
        return now || (ms && day(ms) !== today);
      });
    if (!ids.length) return now ? { sent: 0, ids: [] } : 0;
    const t = lang.for(m.chatId);
    const lead = t('Still waiting for your approval:\n\n', 'Abhi bhi aapke approval ka intezaar hai:\n\n');
    let sent = 0;
    for (const id of ids) {
      try {
        let msgId = null;
        if (/^DSC-/.test(id)) await discountSetup.fillPartNames([discountSetup.find(id)]);
        else if (/^DSB-/.test(id)) await discountSetup.fillPartNames(bulkDiscount.requestsOf(bulkDiscount.get(id)));
        if (/^CLD-/.test(id)) msgId = await this.sendForApproval(p, lead + collectionDays.approvalText(collectionDays.find(id)), id);
        else if (/^DSC-/.test(id)) msgId = await this.sendForApproval(p, lead + discountSetup.approvalText(discountSetup.find(id)), id);
        else if (/^DSB-/.test(id)) msgId = await this.sendForApproval(p, lead + bulkDiscount.approvalText(bulkDiscount.get(id)), id);
        else {
          const form = customerCreate.parked(id);
          const text = lead + customerCreate.summary(form, t);
          msgId =
            form._photo && this.transport.sendImage && form.answers.shopPhoto
              ? await this.transport.sendImage(p, Buffer.from(form._photo, 'base64'), form.answers.shopPhoto.mime, text)
              : await this.sendForApproval(p, text, id);
          if (form._photo && form.answers.shopPhoto) customerCreate.noteSummary(await this.sendApprovalButtons(p, id, form.answers.name), id);
        }
        customerCreate.noteSummary(msgId, id);
        deliveryWatch.track(msgId, { ref: id, to: p });
        sent++;
      } catch (e) {
        store.log(this.key, `${id}: could not send again to ${p}: ` + String((e && e.message) || e).slice(0, 80));
      }
    }
    store.log(this.key, `${p} ${now ? 'resend asked from the console' : 'wrote on a new day'}: ${sent} request(s) still waiting sent again (${ids.join(', ')})`);
    return now ? { sent, ids } : sent;
  }

  // ONE REQUEST, SENT AGAIN FROM THE DASHBOARD (founder, 30 Oct: "make a feature
  // in dashboard to resend approval which is ignored by Arun Sir / Prateek Sir
  // or by any chance due to dealer portal error — customer creation approval
  // and discount request"). Goes to the approvers of that kind (or to the one
  // named in `to`), each inside his 24-hour window — outside it a plain message
  // is dropped without a word, so he is named as not reached instead.
  // -> { ok, id, sent: [names], notReached: [{ name, why }] } | { ok: false, why }
  async resendOne(id, to) {
    const rid = String(id || '').toUpperCase();
    if (!/^(WA|DSC|DSB|CLD)-/.test(rid)) return { ok: false, why: 'only a customer-creation or discount request can be sent again' };
    if (!this.openApprovals().includes(rid)) return { ok: false, why: `${rid} is not waiting for anyone (already decided, or closed)` };
    const who = to
      ? [store.normPhone(to)]
      : /^WA-/.test(rid)
      ? customerCreate.accountApprovers(customerCreate.parked(rid) || undefined)
      : this.discountApproversOf(rid);
    const targets = [...new Set(who.filter(Boolean))].filter((p) => this.mayDecide(rid, p));
    if (!targets.length) return { ok: false, why: `${to || 'no one'} cannot decide ${rid}` };
    const sent = [];
    const notReached = [];
    for (const p of targets) {
      const name = customerCreate.approverName(p);
      if (!escalation.windowOpen(p)) {
        notReached.push({ name, why: 'his 24-hour window is closed — it goes when he next writes to the bot' });
        continue;
      }
      try {
        const t = lang.for(p + '@cloud');
        const lead = t('Still waiting for your approval:\n\n', 'Abhi bhi aapke approval ka intezaar hai:\n\n');
        let msgId;
        if (/^CLD-/.test(rid)) msgId = await this.sendForApproval(p, lead + collectionDays.approvalText(collectionDays.find(rid)), rid);
        else if (/^DSC-/.test(rid)) {
          await discountSetup.fillPartNames([discountSetup.find(rid)]);
          msgId = await this.sendForApproval(p, lead + discountSetup.approvalText(discountSetup.find(rid)), rid);
        } else if (/^DSB-/.test(rid)) {
          await discountSetup.fillPartNames(bulkDiscount.requestsOf(bulkDiscount.get(rid)));
          msgId = await this.sendForApproval(p, lead + bulkDiscount.approvalText(bulkDiscount.get(rid)), rid);
        } else {
          const form = customerCreate.parked(rid);
          const text = lead + customerCreate.summary(form, t);
          msgId =
            form._photo && this.transport.sendImage && form.answers.shopPhoto
              ? await this.transport.sendImage(p, Buffer.from(form._photo, 'base64'), form.answers.shopPhoto.mime, text)
              : await this.sendForApproval(p, text, rid);
          if (form._photo && form.answers.shopPhoto) customerCreate.noteSummary(await this.sendApprovalButtons(p, rid, form.answers.name), rid);
        }
        customerCreate.noteSummary(msgId, rid);
        deliveryWatch.track(msgId, { ref: rid, to: p });
        sent.push(name);
      } catch (e) {
        notReached.push({ name, why: String((e && e.message) || e).slice(0, 80) });
      }
    }
    store.log(this.key, `${rid}: sent again from the dashboard — reached ${sent.join(', ') || 'no one'}${notReached.length ? '; not reached ' + notReached.map((x) => x.name).join(', ') : ''}`);
    return { ok: sent.length > 0, id: rid, sent, notReached, ...(sent.length ? {} : { why: notReached.map((x) => `${x.name}: ${x.why}`).join('; ') }) };
  }

  // Every open approval to this approver NOW — only inside his 24-hour window,
  // since outside it WhatsApp drops a plain message without a word (and the
  // window-opening template is refused while Meta billing is on hold).
  // -> { ok, to, windowOpen, sent, ids } | { ok: false, why }
  async resendOpenNow(phone) {
    const p = store.normPhone(phone);
    if (!p || !(customerCreate.isApprover(p) || this.discountApproverNumbers().includes(p))) return { ok: false, why: `${phone} is not an approver` };
    if (!escalation.windowOpen(p)) return { ok: false, to: p, windowOpen: false, why: 'his 24-hour window is closed — it goes when he next writes to the bot' };
    const r = await this.resendPendingNextDay({ from: p, chatId: p + '@cloud' }, { now: true });
    return { ok: true, to: p, windowOpen: true, ...r };
  }

  // REQUESTS SENT BEFORE FAILURES WERE KEPT (runs once, after boot): an
  // account request still waiting, sent to an approver who had not written to
  // the bot in the 24 hours before it - WhatsApp will have refused it (the
  // template needs billing, 28 Sep). It is marked, so the dashboard says so;
  // and if that approver has written in the last 22 hours, it goes now.
  async catchUpUndelivered() {
    const chatLog = require('../core/chatLog');
    const DAY = 24 * 60 * 60 * 1000;
    const lastIn = (p) => chatLog.messages(p, { limit: 400 }).filter((e) => e.dir === 'in').map((e) => Date.parse(e.at)).filter(Boolean);
    const approvers = customerCreate.accountApprovers().map((p) => store.normPhone(p));
    let marked = 0;
    for (const id of customerCreate.parkedIds()) {
      const form = customerCreate.parked(id);
      if (!form) continue;
      // From the LATEST time it was put in front of them, not the first.
      const sentAt = Math.max(Number(form.parkedAt || form.at) || 0, Number(form.resentAt) || 0);
      for (const ap of customerCreate.accountApprovers(form).map((p) => store.normPhone(p))) {
        if (deliveryWatch.undeliveredFor(id).includes(ap)) continue;
        const before = lastIn(ap).filter((x) => x <= sentAt).pop();
        if (!before || sentAt - before > DAY) {
          deliveryWatch.markUndelivered(id, ap, 'the approver had not written to the bot in the 24 hours before it was sent');
          marked++;
        }
      }
    }
    let resent = 0;
    for (const ap of approvers) {
      const latest = lastIn(ap).pop();
      if (latest && Date.now() - latest < 22 * 60 * 60 * 1000) resent += await this.resendUndelivered({ from: ap, chatId: ap + '@cloud' }).catch(() => 0);
    }
    // NEW-CUSTOMER NOTICES from the last three days that went to a Tez Expert
    // member whose window was shut (29 Sep: Alam ji and REGAL99): queued, and
    // sent when they write.
    const team = Object.keys(require('../core/approvalRoutes').tezTeam()).map((p) => store.normPhone(p));
    const since = new Date(Date.now() - 3 * DAY).toISOString();
    for (const e of approvalLog.between(since, '2100-01-01').filter((x) => x.kind === 'account' && x.event === 'approved')) {
      const at = Date.parse(e.at) || 0;
      const req = approvalLog.between('2000-01-01', '2100-01-01').find((x) => x.kind === 'account' && x.id === e.id && x.event === 'requested') || {};
      for (const ph of team) {
        const key = 'notice:' + e.id + '|' + ph;
        if (noticeTexts.get(key)) continue; // already kept, sent or done
        const before = lastIn(ph).filter((x) => x <= at).pop();
        if (before && at - before < DAY) continue; // their window was open: it went
        noticeTexts.set(key, { text: accountCreatedText({ ...e, requestId: e.id }, e.username, req.by || e.openedBy || null, e.by), at: Date.now() });
        deliveryWatch.markUndelivered('notice:' + e.id, ph, 'their 24-hour window was shut when it was sent');
        marked++;
        const latest = lastIn(ph).pop();
        if (latest && Date.now() - latest < 22 * 60 * 60 * 1000) resent += await this.deliverQueuedNotices({ from: ph, chatId: ph + '@cloud' }).catch(() => 0);
      }
    }
    if (marked || resent) store.log(this.key, `account requests that never reached the approver: ${marked} marked, ${resent} sent again now`);
    return { marked, resent };
  }

  // THE AGENT WHO OPENED AN ACCOUNT, told of the decision: the chat the form
  // was filled in, when that is not the customer's own.
  async tellAccountAgent(req, textFor) {
    const chat = req && req.chatId;
    if (!chat) return false;
    const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);
    if (ten(String(chat).split('@')[0]) === ten(req.answers && req.answers.phone)) return false;
    try {
      const text = textFor(lang.for(chat));
      const id = await this.transport.sendToChat(chat, text);
      this.recordOutgoing(chat, id, text);
      return true;
    } catch (e) {
      store.log(this.key, `could not tell the agent about ${req.answers && req.answers.requestId}: ` + String((e && e.message) || e).slice(0, 80));
      return false;
    }
  }

  // THE CUSTOMER a discount request is for, as a number to tell when the
  // portal decides it (founder, 29 Sep: "the approved msg goes to agent but
  // not to customer"). The request's own number, else the account's on the
  // portal. Never the agent's own number.
  async discountCustomerPhone(req, accountId) {
    const norm = (p) => {
      const ten = String(p || '').replace(/\D/g, '').slice(-10);
      return ten.length === 10 ? '91' + ten : null;
    };
    let p = norm(req.phone) || norm(req.customerPhone);
    if (!p && accountId) p = await portal.accountPhone(accountId).catch(() => null);
    const agentPhone = norm(String(req.chatId || '').split('@')[0]);
    return p && p !== agentPhone ? p : null;
  }

  // A RULE APPROVED ON THE PORTAL WITH THE SUPER ADMIN LOGIN, on the WhatsApp approver's OK (founder, 28 Nov). Only
  // when that login is set; a refusal leaves it PENDING for the Super Admin, as before. -> true when it is APPROVED.
  // AFTER ARUN SIR'S OK, PRATEEK SIR'S (founder, 30 Nov: "i want when arun sir approve the discount bot send that
  // approval to prateek sir for super admin approval on that discount"). The rule stays PENDING on the portal and
  // Prateek Sir gets a DISC-n card (core/portalApprovals); his OK approves it with the Super Admin login, and
  // core/discountWatch tells the agent and the customer. Approved on the portal at once only when the WhatsApp OK was
  // already his. A bulk batch's rules go on one card (decideDiscountBatch). `req`: the discount request.
  async superApproveRule(ruleId, label, req = null) {
    if (!ruleId || !portal.hasApprover()) return false;
    const pa = require('../core/portalApprovals');
    if (req && !(req.okByPhone && pa.isDecider(req.okByPhone))) {
      if (req.batchId && this._superBatch && this._superBatch.id === req.batchId) {
        this._superBatch.refs.push({ ruleId, req });
        return false;
      }
      const r = req.rule || {};
      const card = await pa.askSuper(this, { refs: [ruleId], customer: req.customer, value: r.value != null ? Number(r.value) : null, oldValue: req.type === 'change' && req.oldValue != null ? Number(req.oldValue) : null, brand: r.kind === 'brand' ? r.target : null, partNo: r.kind === 'part' ? r.target : null, okBy: req.okBy || null, byName: req.by || null, label: req.id }).catch((e) => (store.log(this.key, `${label}: Super Admin card not sent: ${String((e && e.message) || e).slice(0, 120)}`), null));
      if (card) {
        req._superCard = card;
        return false;
      }
      store.log(this.key, `${label}: no Super Admin approver could be asked — rule ${ruleId} left PENDING on the portal`);
      return false;
    }
    const r = await portal.approveDiscountRule({ rule_id: ruleId, approval_status: 'PENDING' }).catch((e) => ({ approved: false, why: String((e && e.message) || e) }));
    store.log(this.key, `${label || 'discount'}: rule ${ruleId} ${r.approved ? 'approved on the portal with the Super Admin login' : 'NOT approved on the portal — ' + String(r.why || '').slice(0, 160)}`);
    return Boolean(r.approved);
  }

  // What the agent is told once a request is on the portal.
  discountSentText(sent, t) {
    // With Arun Sir on WhatsApp first (discountToApprover).
    if (sent.waitingApprover) {
      return t(
        `Sent to ${sent.approvers} for approval. Once approved it goes to the Dealer Portal, and customers get the discount when the Super Admin approves it there — I will tell you at each step.`,
        `${sent.approvers} ko approval ke liye bhej diya. Approve hote hi Dealer Portal pe jayega, aur Super Admin wahan approve karte hi customer ko discount milega — har step pe bata dunga.`,
      );
    }
    if (sent.waitsForAccount) {
      return t(
        `Saved: ${sent.name}. It goes to the Dealer Portal for approval as soon as account ${sent.waitsForAccount} is open.`,
        `Save ho gaya: ${sent.name}. Account ${sent.waitsForAccount} khulte hi Dealer Portal pe approval ke liye chala jayega.`,
      );
    }
    if (sent.live) {
      return t(`✅ ${sent.name} (rule #${sent.ruleId}) is live on the Dealer Portal — orders get the discount from now.`, `✅ ${sent.name} (rule #${sent.ruleId}) Dealer Portal pe live hai — ab se order pe discount lagega.`);
    }
    return t(
      `Sent to the Dealer Portal for approval: ${sent.name} (rule #${sent.ruleId}). Orders get the discount as soon as a Super Admin approves it there — I will tell you when.`,
      `Dealer Portal pe approval ke liye bhej diya: ${sent.name} (rule #${sent.ruleId}). Super Admin approve karte hi order pe discount lagega — approve hote hi bata dunga.`,
    );
  }

  // ---- payment before a new order (core/payments) ----

  // At the order's "yes": does this customer still owe money? -> null when
  // the order may go on, or { req, due, qrSent } when it is held.
  // `opts.customerPhone`: the order is a SALESMAN'S (founder, 26 Sep: credit
  // billing is one invoice — no new order until the balance is paid, whoever
  // places it). The payment request, the QR and "your balance is settled" go
  // to the CUSTOMER's WhatsApp; the agent hears when the order goes on.
  // "Total due ₹X, cheque ₹X received - covered" in front of the news that the
  // order went ahead, when a cheque is why it was not held.
  chequeCoveredNote(order, t) {
    const c = order && order.chequeCovered;
    if (!c) return '';
    return (
      t('The due is covered by the cheque, so the order goes ahead:', 'Cheque se baaki pura ho gaya, isliye order aage badh gaya:') +
      '\n' +
      payments.breakdown({ owed: c.owed, chequeAmount: c.chequeAmount, cheques: c.cheques, due: 0 }, t) +
      '\n\n'
    );
  }

  async holdForPayment(order, customer, opts = {}) {
    const due = await payments.dueOf(customer).catch(() => null);
    if (!due || payments.settled(due.due)) {
      // CLEARED BY A CHEQUE (founder, 29 Sep): Odoo still shows a due, but the
      // cheques they gave cover it - the order goes ahead, and whoever is told
      // it went is told why (order.chequeCovered).
      if (due && due.chequeAmount > 0 && due.owed >= 1) {
        order.chequeCovered = { owed: due.owed, chequeAmount: due.chequeAmount, cheques: due.cheques };
        store.log(this.key, `${order.id}: ${customer.name} owes ${payments.money(due.owed)} in Odoo, covered by cheque(s) of ${payments.money(due.chequeAmount)} - not held`);
      }
      // NOTHING OWED, BUT THE ORDER IS BIGGER THAN THE CREDIT LIMIT (13 Oct,
      // ORD-1195: Rs.1,95,840 against a nil due went to the portal, which
      // refused it on credit control). Asked for by the agent's order tool
      // only (opts.checkLimit): the order desk reads any answer as a hold.
      if (opts.checkLimit) {
        const value = (order.lines || []).reduce((s, l) => {
          if (l.source === 'unidentified' || l.source === 'unknown' || l.source === 'unavailable') return s;
          const qty = Math.min(Number(l.qty) || 0, Number(l.available) > 0 ? Number(l.available) : Number(l.qty) || 0);
          return s + qty * (Number(l.rate) || Number(l.price) || Number(l.mrp) || 0);
        }, 0);
        const room = await payments.creditRoom(customer, value).catch(() => null);
        if (room && !room.ok && room.why === 'limit') {
          store.log(this.key, `${order.id}: nothing owed, but the order (${payments.money(room.orderValue)}) is over the credit free (${payments.money(room.available)} of ${payments.money(room.limit)}) - not punched`);
          return { overCreditLimit: room };
        }
      }
      return null;
    }
    // ROOM ON CREDIT (founder, 7 Oct): something is due, but this order fits in
    // the credit limit still free and no bill is past its collection days —
    // it goes ahead, and the due is collected on its days as usual.
    const orderValue = (order.lines || []).reduce((s, l) => {
      if (l.source === 'unidentified' || l.source === 'unknown' || l.source === 'unavailable') return s;
      const qty = Math.min(Number(l.qty) || 0, Number(l.available) > 0 ? Number(l.available) : Number(l.qty) || 0);
      return s + qty * (Number(l.rate) || Number(l.price) || Number(l.mrp) || 0);
    }, 0);
    let room = await payments.creditRoom(customer, orderValue).catch(() => null);
    // THE PORTAL'S OWN CREDIT CONTROL, ASKED BEFORE PUNCHING (15 Oct, live,
    // Shree Sai Nath Motors: Rs.11,386 due, the order fit the credit free, so
    // it went to the portal — which refused it, ONE_DAY_OPEN_EXPOSURE, and the
    // customer heard "credit limit ka issue"). Money is due and the portal
    // would block: it is held as a payment. opts.force: it already refused.
    if (room && room.ok) {
      const cc = opts.force ? { allowed: false, block_reasons: ['portal refused'] } : await require('../integrations/dealerPortal').creditControl(customer.buyerId, orderValue).catch(() => null);
      if (cc && cc.allowed === false && !cc.bypassed) {
        store.log(this.key, `${order.id}: ${customer.name} owes ${payments.money(due.due)} and the portal's credit control blocks (${(cc.block_reasons || []).join(', ') || 'blocked'}) - held for the payment`);
        room = { ...room, ok: false, why: 'portal', reasons: cc.block_reasons || [] };
      }
    }
    if (room && room.ok) {
      order.creditRoom = room;
      store.log(this.key, `${order.id}: ${customer.name} owes ${payments.money(due.due)} but the order (${payments.money(room.orderValue)}) fits the credit free (${payments.money(room.available)} of ${payments.money(room.limit)}), nothing overdue - not held`);
      approvalLog.record({ kind: 'payment', id: 'CREDIT-' + order.id, event: 'on credit', by: 'bot', customer: customer.name, detail: `due ${payments.money(due.due)}; order ${payments.money(room.orderValue)}; free ${payments.money(room.available)} of ${payments.money(room.limit)}; left ${payments.money(room.left)}`, amount: room.orderValue });
      return null;
    }
    if (room) require('../core/fyi').creditBlocked(this.transport, { orderId: order.id, customerName: customer.name, buyerId: customer.buyerId, orderValue: room.orderValue });
    if (room) store.log(this.key, `${order.id}: held on credit — ${room.why}${room.why === 'limit' ? ' (order ' + payments.money(room.orderValue) + ', free ' + payments.money(room.available) + ' of ' + payments.money(room.limit) + ')' : room.why === 'credit days' ? ' (' + payments.money(room.overdue || 0) + ' overdue, ' + (room.overdueBills || 0) + ' bill(s))' : ''}`);
    const custChat = opts.customerPhone ? store.normPhone(opts.customerPhone) + '@cloud' : null;
    if (custChat) {
      const ct = lang.for(custChat);
      const text = this.heldDueText(customer, { chequeAmount: due.chequeAmount, agent: opts.agent, due: due.due, detail: due, chatId: custChat }, ct);
      try {
        await escalation.ensureWindow(this.transport, store.normPhone(opts.customerPhone), 'Payment due — details follow', customer.name);
        // THE CUSTOMER HEARS OF THE PAYMENT ONLY (founder, 15 Oct: "customer
        // should only get to know about their pending payment and qr not the
        // credit limit or any loss billing"): the amount and the QR.
        const id = await this.transport.sendToChat(custChat, text);
        this.recordOutgoing(custChat, id, text);
      } catch (e) {
        store.log(this.key, `${order.id}: could not tell ${customer.name} about the due: ${String((e && e.message) || e).slice(0, 80)}`);
      }
    }
    const req = payments.open({
      chatId: custChat || order.chatId,
      phone: custChat ? store.normPhone(opts.customerPhone) : String(order.chatId || '').split('@')[0],
      customer: customer.name,
      buyerId: customer.buyerId,
      due: due.due,
      orderId: order.id,
    });
    order.status = 'awaitingPayment';
    order.paymentId = req.id;
    // What the credit said, for a request to Prateek Sir if they cannot pay (core/creditException).
    order.creditHold = { due: due.due, room: room || null };
    if (opts.customerPhone) order.customerPhone = store.normPhone(opts.customerPhone);
    // KEPT AS AN ENQUIRY (founder, 3 Oct): when it was held, for the day-end
    // pendency and "recall ORD-…" (core/pendency).
    order.heldAt = order.heldAt || Date.now();
    store.save();
    store.log(this.key, `${order.id} held: ${customer.name} owes ${payments.money(due.due)} (${req.id})`);
    approvalLog.record({ kind: 'payment', id: req.id, event: 'requested', by: 'bot (order ' + order.id + ')', customer: customer.name, phone: req.phone, detail: 'due ' + payments.money(due.due) + ' before ' + order.id, amount: due.due });
    const qrSent = await this.sendPaymentQr(req, due.due);
    await this.tellHeldCart(order, req.chatId);
    if (opts.alsoCustomer) await this.tellCustomerDue(order, customer, req, due.due);
    this.tellAgentDue(order, customer, due.due, orderValue).catch(() => {});
    return { req, due: due.due, owed: due.owed, chequeAmount: due.chequeAmount || 0, cheques: due.cheques || [], detail: due, qrSent, room };
  }

  // AN AGENT'S ORDER HELD FOR A DUE: THE CUSTOMER IS TOLD TOO (founder, 2 Nov: "tell customer
  // how much due he has, send QR, ask for the screenshot"; live: ORD-1593's Rs 18,377 and QR
  // reached only Ronak). In their group when they have one, else on their own number.
  async tellCustomerDue(order, customer, req, amount) {
    const raw = customer.raw || {};
    const ten = String(customer.phone || raw.phone || raw.mobile || '').replace(/\D/g, '').slice(-10);
    const chat = require('../core/groupCustomer').groupFor(customer.buyerId) || (ten.length === 10 ? '91' + ten + '@cloud' : null);
    if (!chat || chat === req.chatId) return false;
    const ct = lang.for(chat);
    const text = this.heldDueText(customer, { due: amount, chatId: chat }, ct);
    try {
      if (/@cloud$/.test(chat)) await escalation.ensureWindow(this.transport, chat.split('@')[0], 'Payment due — details follow', customer.name).catch(() => {});
      const id = await this.transport.sendToChat(chat, text);
      this.recordOutgoing(chat, id, text);
      await this.sendPaymentQr({ ...req, chatId: chat }, amount);
      req.customerChat = chat;
      payments.save(req);
      order.dueCustomerChat = chat;
      store.save();
      store.log(this.key, `${order.id}: ${customer.name} told of the due in ${chat}`);
      return true;
    } catch (e) {
      store.log(this.key, `${order.id}: could not tell ${customer.name} about the due: ` + String((e && e.message) || e).slice(0, 80));
      return false;
    }
  }

  // THE CUSTOMER'S AGENT FOLLOWS IT UP (founder, 15 Oct: "agent should get a
  // msg about the customer pending payment so they can follow up regarding
  // the payment"). A customer's own order held for a payment: the agent who
  // looks after them (core/customerAgent) is told in his own chat, once per
  // order. Not when an agent placed it — he is in the chat already.
  async tellAgentDue(order, customer, due, orderValue) {
    if (!order || order.agentDueToldAt) return;
    const placer = String(order.chatId || '').split('@')[0];
    if (salesOrder.isSalesPerson(placer)) return;
    let agent = await require('../core/customerAgent').agentFor(customer.buyerId, customer.name);
    let unmapped = false;
    // No agent mapped: Ronak follows it up (founder, 15 Oct), and the Sales
    // Heads are told as before.
    if (!agent || !agent.phone) {
      unmapped = true;
      await this.toApprovers(
        `📌 *Payment follow-up* — ${customer.name}
Order ${order.id}${orderValue ? ' (' + payments.money(orderValue) + ')' : ''} is waiting for ${require('../core/dueShare').toAdmins() ? payments.money(due) : 'a payment'} pending from earlier. The payment QR has been sent to them.
⚠️ No sales agent is mapped to this customer on the portal — please follow up, or assign an agent.${order.creditHold && order.creditHold.room && order.creditHold.room.why === 'advance' ? '\n' + payments.roomText(order.creditHold.room, (en) => en) : ''}`,
        { ref: order.id },
      ).catch(() => {});
      agent = require('../core/customerAgent').fallback();
    }
    order.agentDueToldAt = new Date().toISOString();
    store.save();
    const chat = agent.phone + '@cloud';
    const t = lang.for(chat);
    const advanceLine = order.creditHold && order.creditHold.room && order.creditHold.room.why === 'advance' ? '\n\n⚠️ ' + payments.roomText(order.creditHold.room, t) : '';
    // No amount to the agent unless core/dueShare allows it (founder, 28 Nov).
    const text = !require('../core/dueShare').mayShow(chat)
      ? t(
          `📌 *Payment follow-up* — ${customer.name}${unmapped ? '\n⚠️ No agent is mapped to this customer — so it comes to you.' : ''}\nThey placed order ${order.id}, but an earlier payment is still pending, so the order is waiting for it. The payment reminder and QR have been sent to them — please follow up. The order goes ahead by itself once it is paid.`,
          `📌 *Payment follow-up* — ${customer.name}${unmapped ? '\n⚠️ Is customer pe koi agent mapped nahi hai — isliye aapko bheja gaya hai.' : ''}\nInhone order ${order.id} lagaya hai, par pichla payment abhi baaki hai, isliye order payment tak ruka hai. Customer ko reminder aur payment QR bhej diya hai — kripya follow up kar lijiye. Payment aate hi order apne aap aage badh jayega.`,
        )
      : t(
      `📌 *Payment follow-up* — ${customer.name}${unmapped ? '\n⚠️ No agent is mapped to this customer — so it comes to you.' : ''}\nThey placed order ${order.id}${orderValue ? ' (' + payments.money(orderValue) + ')' : ''}, but ${payments.money(due)} from earlier is still pending, so the order is waiting for the payment. The payment QR has been sent to them — please follow up. The order goes ahead by itself once it is paid.`,
      `📌 *Payment follow-up* — ${customer.name}${unmapped ? '\n⚠️ Is customer pe koi agent mapped nahi hai — isliye aapko bheja gaya hai.' : ''}\nInhone order ${order.id}${orderValue ? ' (' + payments.money(orderValue) + ')' : ''} lagaya hai, par pichla ${payments.money(due)} abhi pending hai, isliye order payment tak ruka hai. Customer ko payment QR bhej diya hai — kripya follow up kar lijiye. Payment aate hi order apne aap aage badh jayega.`,
    );
    try {
      await escalation.ensureWindow(this.transport, agent.phone, 'Payment follow-up — details follow', customer.name).catch(() => {});
      const id = await this.transport.sendToChat(chat, text + advanceLine);
      this.recordOutgoing(chat, id, text + advanceLine);
      store.log(this.key, `${order.id}: agent ${agent.name} (${agent.phone}) told ${customer.name} owes ${payments.money(due)}`);
    } catch (e) {
      store.log(this.key, `${order.id}: agent ${agent.name} not told of the due: ` + String((e && e.message) || e).slice(0, 80));
    }
  }

  // A customer's own order held for an earlier balance: said gently.
  // The pending amount and the QR only — never the credit limit or why it
  // is stuck (founder, 15 Oct).
  gentleDueText(customer, hold, t, chatId = null) {
    return this.gentleDueBase(customer, hold, t, chatId);
  }

  gentleDueBase(customer, hold, t, chatId = null) {
    return this.heldDueText(customer, { chequeAmount: hold.chequeAmount, qrSent: hold.qrSent, due: hold.due, detail: hold.detail, chatId }, t);
  }

  // AN ORDER HELD FOR AN OLD DUE, AS THE CUSTOMER HEARS IT: NO AMOUNT (founder, 28 Nov: "where bot send this number
  // and why it give due balnce as i said not to tell customer" — NOIDA BODY PARTS' group got "Baaki: Rs.34,370.41"
  // and "Total due ₹72,150.41 …"; 27 Nov: customers never hear what is due). That an earlier payment is pending, the
  // QR, and that the order goes ahead once paid — no total, no cheque sum, no balance. The agent, the admins and
  // the accountant still get the figures.
  heldDueText(customer, { chequeAmount = 0, agent = null, qrSent = true, due = null, detail = null, chatId = null } = {}, t) {
    // WITH THE FIGURES only where core/dueShare allows it (DUE_TO_CUSTOMERS=on, or an admin / accountant chat).
    if (due != null && chatId && require('../core/dueShare').mayShow(chatId)) return this.heldDueWithAmount(customer, { chequeAmount, agent, qrSent, due, detail }, t);
    const name = customer && customer.name ? customer.name : '';
    const by = agent ? { en: ' (placed by ' + agent + ')', hi: ' (' + agent + ' ne lagaya)' } : { en: '', hi: '' };
    const cheque = chequeAmount > 0 ? { en: ' Your cheque has been received — thank you.', hi: ' Aapka cheque mil gaya hai — shukriya.' } : { en: '', hi: '' };
    return t(
      `Thank you for your order${by.en}${name ? ', ' + name : ''}.${cheque.en} A gentle reminder: an earlier payment is still pending on your account. We are keeping the order ready — it goes ahead the moment the payment is received. ${qrSent ? 'Please pay with the QR' : 'Please pay'} and send the payment screenshot here. Thank you!`,
      `Order${by.hi} ke liye shukriya${name ? ' ' + name + ' ji' : ''}.${cheque.hi} Ek vinamra yaad-dihani: aapke account mein pichla payment abhi baaki hai. Order hum taiyaar rakh rahe hain — payment milte hi turant aage badha denge. ${qrSent ? 'QR se pay karke' : 'Pay karke'} payment ka screenshot yahin bhej dijiye. Dhanyawaad!`,
    );
  }

  // The held-order note WITH the amounts, as it was before 28 Nov — used only when core/dueShare allows it.
  heldDueWithAmount(customer, { chequeAmount = 0, agent = null, qrSent = true, due = 0, detail = null } = {}, t) {
    const name = customer && customer.name ? customer.name : '';
    const by = agent ? { en: ' (placed by ' + agent + ')', hi: ' (' + agent + ' ne lagaya)' } : { en: '', hi: '' };
    if (chequeAmount > 0 && detail) {
      return t(
        `Thank you for your order${by.en}${name ? ', ' + name : ''}. Your cheque has been received and counted.

${payments.breakdown(detail, t)}

We are keeping the order ready — it goes ahead the moment the remaining ${payments.money(due)} is received. ${qrSent ? 'The payment QR is above; p' : 'P'}lease send the payment screenshot here once paid. Thank you!`,
        `Order${by.hi} ke liye shukriya${name ? ' ' + name + ' ji' : ''}. Aapka cheque mil gaya hai aur gin liya gaya hai.

${payments.breakdown(detail, t)}

Order hum taiyaar rakh rahe hain — baaki ${payments.money(due)} milte hi turant aage badha denge. ${qrSent ? 'Payment QR upar hai; ' : ''}kripya pay karke payment ka screenshot yahin bhej dijiye. Dhanyawaad!`,
      );
    }
    return t(
      `Thank you for your order${by.en}${name ? ', ' + name : ''}. A gentle reminder: ${payments.money(due)} from earlier is still pending on your account. We are keeping the order ready, and it goes ahead the moment the payment is received. ${qrSent ? 'The payment QR is above; p' : 'P'}lease send the payment screenshot here once paid. Thank you!`,
      `Order${by.hi} ke liye shukriya${name ? ' ' + name + ' ji' : ''}. Ek vinamra yaad-dihani: aapke account mein pichla ${payments.money(due)} abhi baaki hai. Order hum taiyaar rakh rahe hain — payment milte hi turant aage badha denge. ${qrSent ? 'Payment QR upar hai; ' : ''}kripya pay karke payment ka screenshot yahin bhej dijiye. Dhanyawaad!`,
    );
  }

  // Is this chat one of our own people (an agent, staff, an admin)? They see the figures; a customer never.
  isStaffChat(chatId) {
    const ten = String(chatId || '').split('@')[0].replace(/\D/g, '');
    if (/^wag-/.test(String(chatId || ''))) return false;
    try {
      if (salesOrder.isSalesPerson(ten)) return true;
      if (require('../core/staffDirectory').whoIsSync(ten).staff) return true;
    } catch (_) {}
    return (config.adminNumbers || []).some((n) => String(n).replace(/\D/g, '').slice(-10) === ten.slice(-10));
  }

  // The QR for the amount, into the customer's chat. -> true when one went.
  async sendPaymentQr(req, amount) {
    // A customer's QR carries no amount (a UPI app would show it) and its caption names none (founder, 28 Nov); our
    // own people's keeps both.
    // Figures only where core/dueShare allows (admins, accountants; customers / agents only when switched on).
    const staff = require('../core/dueShare').mayShow(req.chatId);
    const q = await payments.qr(staff ? amount : 0, `${req.customer} ${req.id}`).catch(() => null);
    if (!q || !this.transport.sendImage) return false;
    const t = lang.for(req.chatId);
    const caption = staff
      ? t(`Pending: ${payments.money(amount)} (${req.id}). Please scan to pay and send the payment screenshot here. Thank you`, `Baaki: ${payments.money(amount)} (${req.id}). Kripya scan karke pay kijiye aur payment ka screenshot yahin bhej dijiye. Dhanyawaad`)
      : t(`Payment QR (${req.id}). Please scan to pay and send the payment screenshot here. Thank you`, `Payment QR (${req.id}). Kripya scan karke pay kijiye aur payment ka screenshot yahin bhej dijiye. Dhanyawaad`);
    try {
      const id = await this.transport.sendImage(req.chatId, q.buffer, q.mime, caption);
      this.recordOutgoing(req.chatId, id, caption);
      return true;
    } catch (e) {
      store.log(this.key, `${req.id}: payment QR not sent: ${String((e && e.message) || e).slice(0, 80)}`);
      return false;
    }
  }

  // A PAYMENT SCREENSHOT FROM A CUSTOMER (founder, 6 Oct: "when customer get
  // payment remainder bot aske them to send payment screenshot and this screen
  // shot send to anurag with customer summary"). The reminder asks for it
  // (core/collectionReminders); when it comes, the photo goes to the
  // accountants (Anurag) with who the customer is, their agent, what they
  // were reminded of, what the portal shows due and any held order — as a
  // PAY- request he answers "OK PAY-… <amount>" / "NO PAY-…" exactly as
  // before. A photo is taken as one when vision reads it as a payment, the
  // caption says so, or — a reminder having gone to this number this week —
  // it is not an order, a bill or a shop.
  // -> { sent, req } or null when it is not a payment screenshot.
  async paymentScreenshot(m, caption, attachment) {
    if (!attachment || attachment.kind !== 'photo' || m.groupId) return null;
    const reminder = require('../core/collectionReminders').reminderFor(m.from);
    // A payment asked for (a reminder, or an order held for one): a photo that is
    // not an order, a bill or a shop is taken as the screenshot.
    if (!payments.isPaymentShot(attachment, caption, Boolean(reminder || payments.forChat(m.chatId)))) return null;
    const sentPhotos = attachment.photos && attachment.photos.length ? attachment.photos : m.mediaBase64 ? [{ base64: m.mediaBase64, mime: m.mediaMime || 'image/jpeg' }] : [];
    if (!sentPhotos.length) return null;
    // ONLY A PHOTO THAT IS A PAYMENT, HERE TOO (founder, 4 Nov; live, KGN Radiators: a
    // car's registration card sent to order a part went to the collection group as a
    // payment, because a request was open on the chat). Each photo must read as a
    // cheque, a UPI or bank app screenshot, or a bank slip, as in a group (31 Oct); the
    // rest stay out. A photo that could not be read goes as before, so no payment is lost.
    const reads = await Promise.all(sentPhotos.map((p) => ai.readPaymentPhoto(p.base64, p.mime || 'image/jpeg').catch(() => null)));
    const isPayment = (o) => Boolean(o) && ['cheque', 'upi', 'bank'].includes(o.kind);
    const photos = sentPhotos.filter((_, i) => !reads[i] || isPayment(reads[i]));
    if (photos.length < sentPhotos.length) store.log(this.key, `${m.chatId}: ${sentPhotos.length - photos.length} of ${sentPhotos.length} photo(s) from ${m.from} not a payment — not sent to the collection group`);
    if (!photos.length) return null;
    require('../core/chatLog').keepMedia(m, 'payment screenshot'); // one of the kinds kept (6 Oct)
    // WHOSE PAYMENT (founder, 30 Oct): in a customer's own group, that
    // customer; in any other group, the customer the message names; else the
    // sender's own account.
    const own = m.whapiGroup ? require('../core/groupCustomer').get(m.chatId) : null;
    let named = null;
    if (!own && m.whapiGroup && String(caption || '').trim().length >= 3) {
      const r = await this.resolveCreditNoteCustomer(String(caption).trim()).catch(() => null);
      if (r && r.customer && r.customer.found && r.customer.accountId) named = { name: r.customer.name, buyerId: r.customer.accountId };
    }
    const who = own || named ? null : await customers.resolve(m.from).catch(() => null);
    const customer = own ? { name: own.name, buyerId: own.buyerId } : named || (who && who.found && who.buyerId ? { name: who.name, buyerId: who.buyerId } : reminder && reminder.accountId ? { name: reminder.name, buyerId: reminder.accountId } : null);
    // No account on this number: nobody's balance to settle — the agent
    // handles it (a person is asked).
    if (!customer) return null;
    return this.sendPaymentToAccounts(m, customer, photos, { caption, reminder, ocr: reads.find(isPayment) || null, by: 'customer (' + store.normPhone(m.from) + ')' });
  }

  // A PAYMENT PHOTO IN ANY GROUP (core/groupPayment; founder, 2 Nov: "collection
  // of payment feature work on all group", taken over or not, "bot don't ask to
  // confirm customer"): what they gave goes to the collection group at once,
  // answered on the photo. Only a photo with no word about whose it is waits for
  // their next words. -> true when the message was the photo or the answer about
  // it; 'part' when a staff photo carries parts (searched as usual, its reading
  // kept on m._photoLines); false for anything else.
  async groupPaymentPhoto(m) {
    const gp = require('../core/groupPayment');
    const whapi = require('../integrations/whapi');
    const gc = require('../core/groupCustomer');
    const group = whapi.groupOf(m.chatId) || m.whapiGroup;
    // In our own group everyone counts as staff: whose payment is what they write,
    // never the account a sender's number happens to have.
    const staff = this.isOperator(m) || gc.isInternal(m.chatId) || gc.isStaffNumber(m.from);
    const own = gc.get(m.chatId);
    const say = async (text, photoId = m.id) => {
      if (photoId) whapi.replyTo(group, photoId);
      const id = await this.transport.sendToChat(m.chatId, text);
      conversation.record(m.chatId, 'us', text);
      rememberMsg(m.chatId, id, 'us', text);
      const h = gp.get(gp.keyOf(m.chatId, m.from));
      if (h && id) h.ourIds = [...(h.ourIds || []), String(id)].slice(-5);
      return true;
    };
    // Their 👍 on "kya ye ... ka hai?": as if they wrote haan. Any other reaction is not for here.
    if (m.reaction) {
      let reactedKey = gp.keyOf(m.chatId, m.from);
      let asked = gp.get(reactedKey);
      if ((!asked || !asked.options) && staff) {
        const theirs = gp.askedFor({ chatId: m.chatId, from: m.from, contextId: String(m.reaction.messageId) });
        if (theirs && theirs.swipe) {
          asked = theirs.h;
          reactedKey = theirs.key;
        }
      }
      if (!asked || !asked.options || asked.options.length !== 1 || !(asked.ourIds || []).includes(String(m.reaction.messageId)) || !gp.isYesReaction(m.reaction.emoji)) return false;
      m._paymentHandled = true;
      store.log(this.key, `${m.chatId}: ${m.from} reacted ${m.reaction.emoji} on the question: ${asked.options[0].name}`);
      await this.sendHeldGroupPayment(m, say, asked.options[0], reactedKey);
      return true;
    }
    const heard = () => conversation.record(m.chatId, staff ? 'admin' : 'customer', String(m.body || (m.hasMedia ? '[photo]' : '')), m.profileName || m.from);
    const isImage = m.hasMedia && m.mediaBase64 && (m.mediaType === 'image' || /^image\//.test(String(m.mediaMime || '')));
    if (isImage) {
      const caption = String(m.body || '').trim();
      const PAY_WORDS = /\b(payment|paid|pay|cheque|check|chq|upi|neft|rtgs|imps|transfer|deposit|jama|received|recd|bheja|bhej\s*diya|ka|ki|ke|hai|ji)\b/gi;
      const saysPaid = /\b(payment|paid|pay|cheque|chq|upi|neft|rtgs|imps|deposit|jama)\b/i.test(caption);
      // WHAT THE PHOTO IS, read once: parts, a payment, or nothing for us.
      const read = (await ai.parseOrderImage(m.mediaBase64, m.mediaMime || 'image/jpeg').catch(() => null)) || [];
      if (read.docType !== 'payment' && !saysPaid) {
        // In a customer's group, or from a customer: not a payment, so the chat goes on as usual.
        if (own || !staff) {
          if (read.length) m._photoLines = read;
          return false;
        }
        // ONLY A PARTS PHOTO IS SEARCHED (founder, 13 Nov, "Fix all"; live: an Amazon return label became a question about a
        // Hyundai heater, and numbers on an oil price photo became "Portal pe nahi mila: 5130, 4035, 120750"). Our staff's
        // invoices, labels, challans and price lists are for the people in the group.
        const notParts = ['invoice', 'gatepass', 'challan', 'label', 'catalog', 'shop', 'card'].includes(String(read.docType || ''));
        if (!read.length || notParts) {
          // Called by name ("bot ye kya hai?"): answered as usual.
          if (gc.addressedToBot(m.body)) return false;
          if (notParts) store.log(this.key, `${m.chatId}: photo from ${m.from} is a ${read.docType}, not a parts request — no reply`);
          store.log(this.key, `${m.chatId}: photo from ${m.from} — not a payment and no part on it — no reply`);
          conversation.record(m.chatId, 'admin', String(m.body || '[photo]'), m.profileName || m.from);
          return true;
        }
        m._photoLines = read;
        store.log(this.key, `${m.chatId}: photo from ${m.from} carries ${read.length} part line(s) — searched`);
        return 'part';
      }
      // ONLY A PHOTO THAT IS A PAYMENT (founder, 31 Oct: "bot verify that this
      // photo is payment image (upi, cheque etc.) if it payment image then only
      // send"): the photo itself must read as a cheque, a UPI / bank app
      // screenshot or a bank slip. A caption saying "payment" is not enough —
      // the agent is told the photo is not one; any other photo gets nothing.
      const ocr = await ai.readPaymentPhoto(m.mediaBase64, m.mediaMime || 'image/jpeg').catch(() => null);
      // A QR code to pay (founder, 7 Nov; Suresh Kumar's group, PAY-35QV): nothing was paid. From our staff,
      // nothing is said; from a customer, the chat goes on as usual.
      if (ocr && ocr.kind === 'qr') {
        store.log(this.key, `${m.chatId}: photo from ${m.from} is a QR code to pay, not a payment — not sent`);
        if (!staff) return false;
        heard();
        return true;
      }
      if (!(ocr && ['cheque', 'upi', 'bank'].includes(ocr.kind))) {
        if (!saysPaid || !staff || own) return false;
        heard();
        m._paymentHandled = true;
        store.log(this.key, `${m.chatId}: photo from ${m.from} says payment but is not one (${ocr ? ocr.kind : 'not read'}) — not sent`);
        const warn = '⚠️ Ye photo payment ki nahi lag rahi (UPI / cheque / bank slip nahi dikh raha) — isliye collection group ko nahi bheji. Payment ka saaf screenshot ya cheque ki photo bhejiye.';
        return say(warn);
      }
      heard();
      m._paymentHandled = true;
      // THE SAME PHOTO ONCE (1 Nov and 31 Oct, live: each photo came in twice, 5 s
      // apart). With no question before it, the second would be a second payment.
      if (!gp.firstTime(m.mediaBase64)) {
        store.log(this.key, `${m.chatId}: payment photo from ${m.from} already sent — no reply`);
        return true;
      }
      // SENT BEFORE, FROM ANYWHERE (founder, 14 Nov, core/paymentDupes): told at once where it went first — nobody is
      // asked whose it is, nothing goes to the collection group.
      const dupe = require('../core/paymentDupes').find({ ocr, photos: [{ base64: m.mediaBase64 }] });
      if (dupe) {
        store.log(this.key, `${m.chatId}: payment photo from ${m.from} is ${dupe.id} again — not sent`);
        return say(require('../core/paymentDupes').text(dupe, ocr, { toCustomer: !staff, ownChat: m.chatId }));
      }
      require('../core/chatLog').keepMedia(m, 'payment screenshot');
      const rec = { photoId: m.id || null, from: m.from, photo: { base64: m.mediaBase64, mime: m.mediaMime || 'image/jpeg' }, caption, ocr };
      store.log(this.key, `${m.chatId}: payment photo from ${m.from} (${gp.photoLine(ocr)})`);
      // Whose: the group's customer, a customer's own number, or the words they gave.
      let payer = own ? { name: own.name, accountId: own.buyerId, phone: own.phone || null, found: true } : null;
      if (!payer && !staff) {
        const who = await customers.resolve(m.from).catch(() => null);
        if (who && who.found && who.buyerId) payer = { name: who.name, accountId: who.buyerId, phone: store.normPhone(m.from), found: true };
      }
      if (payer) return this.fileGroupPayment(m, rec, payer, say);
      // The name in the caption, without the payment words and the amount (a mobile number stays).
      const named = caption.replace(PAY_WORDS, ' ').replace(/(?:₹|\brs\.?)\s*[\d,]+/gi, ' ').replace(/\b\d{1,7}(?:[.,]\d+)?\b/g, ' ').replace(/\s+/g, ' ').trim();
      if (named.length >= 3) {
        // With any photos waiting for words: these are the words.
        gp.hold(gp.keyOf(m.chatId, m.from), rec);
        return this.flushGroupPayment(m, say, named);
      }
      // No words with it: kept a moment for the words that often follow, and sent
      // whatever comes. Nobody is asked.
      gp.hold(gp.keyOf(m.chatId, m.from), rec);
      this.armGroupPayment(m, say, gp.timing.wordsMs);
      return true;
    }
    let held = gp.keyOf(m.chatId, m.from);
    let h = gp.get(held);
    const text = String(m.body || '').trim();
    // A swipe on another photo's question answers that one (an older photo of theirs set aside, or someone else's).
    const swiped = !m.hasMedia ? gp.swipedTo(m) : null;
    if (swiped && swiped.key !== held) {
      held = swiped.key;
      h = swiped.h;
    }
    if (!h || !gp.isAnswer(h, m, h.ourIds || [])) {
      // ASKED AND STILL WAITING (founder, 5 Nov): the sender later on, or any of our people.
      const asked = h && h.options ? { key: held, h, swipe: false } : staff && !m.hasMedia ? gp.askedFor(m) : null;
      const choice = asked && !m.hasMedia ? gp.pickOption(text, asked.h) : null;
      if (choice) {
        heard();
        m._paymentHandled = true;
        store.log(this.key, `${m.chatId}: ${m.from} confirmed the payment photo from ${asked.h.from}: ${choice.name}`);
        return this.sendHeldGroupPayment(m, say, choice, asked.key);
      }
      if (!asked || !asked.swipe) return staff ? this.groupCashNote(m, own, say, heard) : false;
      held = asked.key;
      h = asked.h;
    }
    // THEIR ANSWER TO "WHICH CUSTOMER?"
    if (h.options) {
      const n = /^\d{1,2}$/.test(text) ? h.options[Number(text) - 1] : null;
      const yes = h.options.length === 1 && gp.YES.test(text) ? h.options[0] : null;
      const no = gp.NO.test(text) && text.split(/\s+/).length <= 3;
      // "Nahi": not this one, and still not sent. A cash note goes as they wrote it, as before.
      if (no && !n && !yes && !h.cash) {
        heard();
        m._paymentHandled = true;
        h.options = [];
        h.askedAt = Date.now();
        gp.persist();
        await say(gp.askText(h.ocr), h.photoId);
        return true;
      }
      if (n || yes || no) {
        heard();
        m._paymentHandled = true;
        return this.sendHeldGroupPayment(m, say, n || yes || null, held);
      }
      if ((gp.YES.test(text)) && text.split(/\s+/).length <= 3) return false;
    }
    // "ok", "haan" is talk, not a customer's name.
    if ((gp.YES.test(text) || gp.NO.test(text)) && text.split(/\s+/).length <= 3) return false;
    // A short reply may not be a name (founder, 3 Nov, Future Force: Nirmal's "Q" means "kyu";
    // it was searched as a name, and five customers with a Q in theirs were offered). Asking
    // back: told why, asked again, and the wait starts over. Anything else: what they were
    // asked stands.
    // Asked about it already: the reply is read whatever its length (an order list or the agent's own name is no answer).
    const read = h.options !== undefined || text.split(/\s+/).length <= 2 ? await gp.readAnswerFull(text, h, { agentName: staff ? this.chequeWho(m.from) : null }) : { kind: 'customer', pick: null };
    const kind = read.kind;
    if (kind === 'other') return false;
    // "1st one", "pehla wala": the model says which of the list (core/groupPayment.readAnswerFull, 23 Nov).
    if (kind === 'customer' && read.pick && (h.options || [])[read.pick - 1]) {
      heard();
      m._paymentHandled = true;
      store.log(this.key, `${m.chatId}: "${text.slice(0, 40)}" read as option ${read.pick} — ${h.options[read.pick - 1].name}`);
      return this.sendHeldGroupPayment(m, say, h.options[read.pick - 1], held);
    }
    if (kind === 'self') {
      heard();
      m._paymentHandled = true;
      h.askedAt = Date.now();
      gp.persist();
      await say(`Ye aapka apna naam hai 🙂 — payment kis *customer* ki hai?\n\n${gp.questionFor(h)}`, h.photoId);
      return true;
    }
    if (kind === 'asking') {
      heard();
      m._paymentHandled = true;
      h.askedAt = Date.now();
      gp.persist();
      await say(gp.whyText(h), h.photoId);
      return true;
    }
    heard();
    m._paymentHandled = true;
    if (gp.CANCEL.test(text)) {
      await say('Theek hai — payment photo chhod di.', h.photoId);
      gp.drop(held);
      return true;
    }
    // Words that name no customer are no answer: the payment keeps waiting, and the message is read as any other.
    if (!(await this.flushGroupPayment(m, say, text, held))) {
      m._paymentHandled = false;
      return false;
    }
    return true;
  }

  // CASH AN AGENT COLLECTED, written in a group: to the collection group, whose customer as
  // for a photo, and on the dashboard's Cash collected tab. -> true when it was that.
  async groupCashNote(m, own, say, heard) {
    const gp = require('../core/groupPayment');
    const text = String(m.body || '').trim();
    if (!text || m.hasMedia || !gp.mentionsCash(text)) return false;
    const note = await gp.readCashNote(text);
    if (!note) return false;
    heard();
    m._paymentHandled = true;
    // The same words twice (Whapi hands each message over twice): one collection.
    const once = 'cash:' + store.normPhone(m.from) + ':' + text;
    if (!gp.firstTime(once)) return true;
    // THE SAME CASH IN A LATER MESSAGE (founder, 3 Nov: "bot update this twice"; live: Ashok's
    // note at 05:58 pm, then the same Rs 6,357 in his evening visit report, in another group).
    const before = this.cashAlreadyNoted(m.from, note);
    if (before) {
      store.log(this.key, `${m.chatId}: cash ${payments.money(note.amount)} from ${m.from} for ${note.customer} is ${before.id} — not filed again`);
      return say(`ℹ️ ${note.customer} ka ${payments.money(note.amount)} cash pehle hi collection group ko gaya hua hai (${before.id}) — dobara nahi bheja. Naya cash hai to accounts ko bata dijiye.`);
    }
    const rec = { photoId: m.id || null, from: m.from, photo: null, caption: text, ocr: { kind: 'cash', amount: note.amount, date: note.date }, cash: true, once };
    store.log(this.key, `${m.chatId}: cash from ${m.from}: ${gp.photoLine(rec.ocr)}${note.customer ? ' · ' + note.customer : ''}`);
    if (own) return this.fileGroupPayment(m, rec, { name: own.name, accountId: own.buyerId, phone: own.phone || null, found: true }, say);
    gp.hold(gp.keyOf(m.chatId, m.from), rec);
    return this.flushGroupPayment(m, say, note.customer || '');
  }

  // The same agent, the same amount, the same customer in the last 2 days, not rejected. No
  // customer named: nothing to tell them apart by, so it is not taken for the same one.
  cashAlreadyNoted(from, note) {
    if (!note.customer) return null;
    const gp = require('../core/groupPayment');
    const now = Date.now();
    const phone = store.normPhone(from);
    const events = approvalLog.between(new Date(now - 2 * 24 * 60 * 60 * 1000), new Date(now));
    return (
      events.find((e) => {
        if (e.kind !== 'cash' || e.event !== 'collected' || e.agentPhone !== phone || Number(e.amount) !== Number(note.amount)) return false;
        const req = payments.find(e.id);
        if (req && req.decided && !req.decided.yes) return false;
        return gp.sameName(note.customer, e.customer);
      }) || null
    );
  }

  // To the collection group, with Approve / Reject, as a PAY- request; its record is what
  // the Cash collected tab shows. -> { sent, req }
  async sendCashToAccounts(m, customer, { caption = '', ocr, by = null, agentName = null, customerPhone = null, alike = null, connectAgent = false, photoId = null } = {}) {
    const detail = await payments.dueOf(customer).catch(() => null);
    let req = customer.buyerId ? payments.forBuyer(customer.buyerId) : null;
    if (!req) req = payments.open({ chatId: m.chatId, phone: customerPhone, customer: customer.name, buyerId: customer.buyerId, due: detail ? detail.due : null, orderId: null, fresh: true });
    else if (detail) req.due = detail.due;
    req.cheques = (detail && detail.cheques) || [];
    Object.assign(req, { status: 'checking', claim: String(caption || '').trim() || null, shotAt: Date.now(), ocr, cash: true, byAgent: true, ...(photoId ? { photoId } : {}) });
    payments.save(req);
    let agent = null;
    try {
      agent = (require('../core/agentMap').forAccount(customer.buyerId) || {}).agent || null;
    } catch (_) {
      agent = null;
    }
    const text = payments.screenshotText(req, { cash: true, agent, detail, sentBy: by ? by.replace(/^agent /, '') : null, alike, connectAgent });
    let sent = 0;
    const cg = config.payments.collectionGroup;
    if (cg) {
      const id = await require('../integrations/whapi').postToGroup(text, { group: cg });
      if (id) {
        require('../core/chatLog').groupMessage({ group: cg, dir: 'out', text, id });
        await this.collectionButtons(req.id, customer.name, req.ocr);
        sent = 1;
      } else store.log(this.key, `${req.id}: the collection group refused the cash note`);
    }
    for (const acc of sent ? [] : Object.keys(config.payments.accountants || {})) {
      try {
        await escalation.ensureWindow(this.transport, acc, 'Cash to check — details follow');
        deliveryWatch.track(await this.transport.sendText(acc, text), { ref: req.id, to: acc });
        sent++;
      } catch (e) {
        store.log(this.key, `${req.id}: could not reach accountant ${acc}: ${String((e && e.message) || e).slice(0, 80)}`);
      }
    }
    if (sent) approvalLog.record({ kind: 'cash', id: req.id, event: 'collected', by: agentName, agentPhone: store.normPhone(m.from), customer: customer.name, accountId: customer.buyerId || null, amount: ocr.amount, date: ocr.date || null, detail: String(caption || '').slice(0, 300), chat: m.chatId });
    await this.keepPayment(m, req, [], { by: agentName ? 'agent ' + agentName : by, agentSaid: true, caption });
    store.log(this.key, `${req.id}: cash ${payments.money(ocr.amount)} from ${agentName || m.from} for ${customer.name} — ${sent ? 'sent' : 'NOT sent'}`);
    return { sent: sent > 0, req };
  }

  // The photos waiting in this group go now, with these words or none.
  async flushGroupPayment(m, say, words = '', key = require('../core/groupPayment').keyOf(m.chatId, m.from)) {
    const gp = require('../core/groupPayment');
    const h = gp.get(key);
    if (this._groupPayTimers) clearTimeout(this._groupPayTimers.get(key));
    if (!h) return false;
    const text = String(words || '').trim();
    const gcx = require('../core/groupCustomer');
    const agent = this.isOperator(m) || gcx.isInternal(m.chatId) || gcx.isStaffNumber(m.from);
    const found = text && (agent || !h.cash) ? await this.findPayerForAgent(text, m.from) : null;
    // A question already out and these words answer it: a person has said whose. Otherwise a photo is asked about,
    // whatever its words say; only a cash note with a clear name goes as it is.
    const answering = h.options !== undefined;
    // ASKED, AND THESE WORDS NAME NO CUSTOMER (founder, 6 Nov: "why bot send to collection group without
    // confirmation"; live, PAY-K5KU: Rs 2,000 cash for Choudhary Motors, two accounts by that name, and the agent's
    // next line, "Plz send also tshirt/ Pan/ Pad/ Key Ring with this Order", went as the customer). With a list out,
    // words that fit none of it are no answer: nothing goes, and the question stands (asked again after 30 minutes,
    // the admins told after 3 hours). Asked only "whose?", with no list, a name they write goes as before.
    if (answering && (h.options || []).length && !(found && (found.c || (found.options && found.options.length)))) {
      store.log(this.key, `${m.chatId}: "${text.slice(0, 60)}" names no customer — the payment still waits for an answer`);
      return false;
    }
    const options = found && found.options ? found.options : !answering && !h.cash ? (found && found.c ? await this.payerDetails([found.c]) : []) : null;
    // Written down before the question goes: a restart in between must not send it.
    if (options) {
      h.options = options;
      h.words = text;
      h.askedAt = Date.now();
      h.firstAskedAt = h.firstAskedAt || h.askedAt;
      gp.persist();
      await say(gp.questionFor(h), h.photoId);
      return true;
    }
    gp.drop(key);
    for (const rec of [...(h.earlier || []), h]) await this.fileGroupPayment(m, { ...rec, words: text }, found && found.c ? found.c : text, (s) => say(s, rec.photoId));
    return true;
  }

  // What was waiting for their answer goes: for this customer, or as they wrote it.
  async sendHeldGroupPayment(m, say, chosen = null, key = require('../core/groupPayment').keyOf(m.chatId, m.from)) {
    const gp = require('../core/groupPayment');
    const h = gp.get(key);
    if (this._groupPayTimers) clearTimeout(this._groupPayTimers.get(key));
    if (!h) return false;
    gp.drop(key);
    const words = String(h.words || '');
    for (const rec of [...(h.earlier || []), h]) await this.fileGroupPayment(m, { ...rec, words, alike: chosen ? null : h.options || null }, chosen || words, (s) => say(s, rec.photoId));
    return true;
  }

  // A photo with no words yet: a moment for the words, then it goes. Nobody was asked about it.
  armGroupPayment(m, say, ms) {
    const gp = require('../core/groupPayment');
    const key = gp.keyOf(m.chatId, m.from);
    this._groupPayTimers = this._groupPayTimers || new Map();
    clearTimeout(this._groupPayTimers.get(key));
    const go = () => this.flushGroupPayment(m, say);
    const later = setTimeout(() => go().catch((e) => store.log(this.key, `${m.chatId}: group payment not sent: ` + String((e && e.message) || e).slice(0, 100))), ms);
    if (later.unref) later.unref();
    this._groupPayTimers.set(key, later);
  }

  // NOBODY HAS ANSWERED ABOUT A PAYMENT PHOTO (founder, 5 Nov). Asked again once, the admins told once, in
  // working hours. Nothing here ever sends the photo: it waits for someone to say whose it is.
  async tickGroupPayments(now = Date.now()) {
    const gp = require('../core/groupPayment');
    const hour = Number(new Date(now + 5.5 * 60 * 60 * 1000).toISOString().slice(11, 13));
    if (hour < 9 || hour >= 21) return 0;
    let n = 0;
    for (const { key, h } of gp.allAsked()) {
      const chatId = key.split('~')[0];
      const first = h.firstAskedAt || h.askedAt || h.at;
      if (!h.askedAgain && now - (h.askedAt || first) >= gp.timing.askAgainMs) {
        h.askedAgain = true;
        h.askedAt = now;
        gp.persist();
        const whapi = require('../integrations/whapi');
        const group = whapi.groupOf(chatId);
        const text = `⏰ Ye payment abhi collection group ko nahi gayi — pehle confirm kijiye.\n\n${gp.questionFor(h)}`;
        const id = await require('../core/takeover').asCollection(async () => {
          if (group && h.photoId) whapi.replyTo(group, h.photoId);
          return this.transport.sendToChat(chatId, text);
        });
        if (id) {
          h.ourIds = [...(h.ourIds || []), String(id)].slice(-5);
          gp.persist();
        }
        store.log(this.key, `${chatId}: payment photo from ${h.from} still not confirmed: asked again`);
        n++;
      }
      if (!h.adminTold && now - first >= gp.timing.tellAdminsMs) {
        h.adminTold = true;
        gp.persist();
        // The group's own name, as on WhatsApp (founder, 5 Nov: it said "group 94856").
        const whapiNow = require('../integrations/whapi');
        const groupNow = whapiNow.groupOf(chatId);
        const name = (groupNow && (await whapiNow.groupName(groupNow).catch(() => ''))) || (require('../core/groupCustomer').get(chatId) || {}).name || 'WhatsApp group';
        const line = gp.photoLine(h.ocr);
        const text = `⚠️ Payment photo${line ? ' (' + line + ')' : ''} 3 ghante se confirm nahi hui, isliye collection group ko nahi gayi.\n${name} — bheji: ${this.chequeWho(h.from)}\nUs group mein customer confirm karwa dijiye.`;
        for (const a of config.adminNumbers || []) {
          try {
            await escalation.ensureWindow(this.transport, a, 'Bot alert — details follow');
            await this.transport.sendText(a, text);
          } catch (e) {
            store.log(this.key, `payment reminder to ${a} failed: ${String((e && e.message) || e).slice(0, 80)}`);
          }
        }
        store.log(this.key, `${chatId}: payment photo from ${h.from} not confirmed in 3 hours: admins told`);
        n++;
      }
    }
    return n;
  }

  // Waiting when the bot restarted, not asked about yet: a photo is asked about now, and a cash note goes as
  // written. What someone was asked about stays, and so does anything taken up since the restart.
  async sendSavedGroupPayments(rows = []) {
    const gp = require('../core/groupPayment');
    for (const { key, h } of rows) {
      if (gp.get(key) !== h || h.options) continue;
      const chatId = key.split('~')[0];
      if (!h.cash) {
        const whapi = require('../integrations/whapi');
        const group = whapi.groupOf(chatId);
        const m = { chatId, from: h.from, whapiGroup: group, isGroup: true, id: h.photoId };
        const say = async (text, photoId) => {
          if (group && photoId) whapi.replyTo(group, photoId);
          return this.transport.sendToChat(chatId, text);
        };
        store.log(this.key, `${chatId}: payment photo from ${h.from} was waiting at the restart — asked about`);
        await require('../core/takeover').asCollection(() => this.flushGroupPayment(m, say, String(h.words || ''), key));
        continue;
      }
      gp.drop(key);
      const m = { chatId, from: h.from, whapiGroup: require('../integrations/whapi').groupOf(chatId), isGroup: true, id: h.photoId };
      const say = async (text) => this.transport.sendToChat(chatId, text);
      store.log(this.key, `${chatId}: payment photo from ${h.from} was waiting at the restart — sent as written`);
      for (const rec of [...(h.earlier || []), h]) await this.fileGroupPayment(m, { ...rec, words: h.words || '', alike: h.options || null }, String(h.words || ''), say).catch((e) => store.log(this.key, `${chatId}: saved payment not sent: ` + String((e && e.message) || e).slice(0, 100)));
    }
  }

  // WHOSE, FROM AN AGENT'S WORDS: { c } when clear, { options } to confirm, {} for neither.
  // Their own mapped customers first, then the portal for anything related.
  async findPayerForAgent(words, from) {
    const gp = require('../core/groupPayment');
    const r = await this.resolveCreditNoteCustomer(words).catch(() => null);
    const exact = r && r.customer && r.customer.found !== false && r.customer.accountId ? r.customer : null;
    if (exact && /[6-9]\d{9}/.test(words)) return { c: exact };
    const mine = gp.matchForAgent(words, from, this.chequeWho(from));
    const row = (x) => ({ name: x.name, accountId: x.id, phone: x.phone || null, found: true });
    if (mine.exact) {
      // Others on the portal fit the same words: not clear after all (founder, 2 Nov, "Sai car
      // accessories": #4763 under the agent, but #8400 and #582 on the portal too).
      const others = [...((r && r.options) || []), ...(exact ? [exact] : [])].filter((o) => o.accountId && Number(o.accountId) !== Number(mine.exact.id));
      if (!others.length) return { c: row(mine.exact) };
      return { options: await this.payerDetails([row(mine.exact), ...others.map((o) => ({ ...o, found: true }))].slice(0, 5)) };
    }
    // THE NAME AS THEY WROTE IT, ON THE PORTAL, BEFORE THEIR OWN CUSTOMERS THAT ONLY SHARE A WORD (founder, 7 Nov:
    // "when nirmal send collection payment with name shiv govind motors ... why bot not show him about customer";
    // live, Jaipur group: "Shiv govind motor" is account 8172 on the portal, not mapped to Nirmal, and he got
    // five of his own "Shiv …" customers instead, none of them it). Asked about by itself, when none of theirs
    // has every word; first in the list when some do.
    if (mine.options.length) {
      const said = String(words || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length >= 3);
      const fitsAll = (x) => said.length && said.every((w) => String(x.name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').some((n) => n.startsWith(w)));
      const theirsToo = exact && mine.options.some((x) => Number(x.id) === Number(exact.accountId));
      if (exact && !theirsToo && !mine.options.some(fitsAll)) return { options: await this.payerDetails([{ ...exact, found: true }]) };
      return { options: await this.payerDetails([...(exact && !theirsToo ? [{ ...exact, found: true }] : []), ...mine.options.map(row)].slice(0, 5)) };
    }
    if (exact) return { options: await this.payerDetails([{ ...exact, found: true }]) };
    if (r && r.options && r.options.length) return { options: await this.payerDetails(r.options.map((o) => ({ ...o, found: true }))) };
    // Nothing fits as written: close names on the portal, for the agent to choose.
    const mapped = Object.values((require('../core/agentMap').load() || {}).byAccount || {});
    const q = gp.searchWord(words);
    const searched = q ? await portal.searchAccounts(q).catch(() => []) : [];
    const close = gp.closeNames(words, [...mapped, ...(searched || [])]);
    if (close.length) return { options: await this.payerDetails(close.map((x) => ({ name: x.name, accountId: x.id, phone: x.phone || x.mobile || null, found: true }))) };
    return {};
  }

  // Phone, address and agent of each customer offered: the agent from the portal's mapping,
  // the address from the account search. What cannot be read is left out, never guessed.
  async payerDetails(options) {
    const agentMap = require('../core/agentMap');
    return Promise.all(
      options.map(async (o) => {
        const mapped = agentMap.forAccount(o.accountId) || {};
        const rows = await portal.searchAccounts(o.name).catch(() => []);
        const hit = (rows || []).find((x) => Number(x.id) === Number(o.accountId)) || {};
        return { ...o, phone: o.phone || hit.mobile || hit.phone || mapped.phone || null, address: hit.address || [mapped.city, mapped.state, mapped.pin].filter(Boolean).join(', ') || null, agent: mapped.agent || null };
      }),
    );
  }

  // What the agent is shown about a customer: their agent and what is due.
  async groupPaymentInfo(c) {
    const due = await payments.dueOf({ name: c.name, buyerId: c.accountId }).catch(() => null);
    let agentName = null;
    try {
      const mapped = require('../core/agentMap').forAccount(c.accountId);
      agentName = (mapped && mapped.agent) || null;
    } catch (_) {
      agentName = null;
    }
    return { due: due ? due.due : null, agent: agentName };
  }

  // To the collection group, with no question. `who`: the customer, or the words
  // the agent gave — one customer they fit is theirs; several, or none, and the
  // words themselves go, for the people who check it.
  async fileGroupPayment(m, rec, who, say) {
    const gp = require('../core/groupPayment');
    const words = typeof who === 'string' ? who : null;
    let c = words === null ? who : null;
    let alike = rec.alike || null;
    const own = words === null && !rec.words && require('../core/groupCustomer').get(m.chatId);
    const gcy = require('../core/groupCustomer');
    const agent = this.isOperator({ ...m, from: rec.from }) || gcy.isInternal(m.chatId) || gcy.isStaffNumber(rec.from);
    const agentName = agent ? this.chequeWho(rec.from) : null;
    if (words !== null && words.trim()) {
      // Whose an agent's words mean was settled before this (findPayerForAgent): as written.
      const r = agent ? null : await this.resolveCreditNoteCustomer(words).catch(() => null);
      const exact = r && r.customer && r.customer.found && r.customer.accountId;
      if (exact) c = r.customer;
      else {
        alike = alike || (r && r.options) || null;
        c = { name: words, accountId: null, phone: (r && r.customer && r.customer.phone) || null, found: false };
      }
    } else if (words !== null) c = { name: 'Customer not named', accountId: null, phone: null, found: false, unnamed: true };
    const said = [rec.caption, words, rec.words].filter((x, i, all) => x && all.indexOf(x) === i).join(' — ');
    // The same payment already went to accounts, from anywhere (core/paymentDupes): not a second payment.
    const twice = !rec.cash ? require('../core/paymentDupes').find({ ocr: rec.ocr, photos: rec.photo ? [rec.photo] : [] }) : null;
    if (twice) {
      store.log(this.key, `${m.chatId}: ${gp.photoLine(rec.ocr)} is ${twice.id} already — not sent again`);
      return say(require('../core/paymentDupes').text(twice, rec.ocr, { toCustomer: !agent, ownChat: m.chatId }));
    }
    const info = c.accountId ? await this.groupPaymentInfo(c) : null;
    const toAccounts = rec.cash
      ? this.sendCashToAccounts({ ...m, from: rec.from }, { name: c.name, buyerId: c.accountId }, { caption: rec.caption, ocr: rec.ocr, by: `agent ${agentName} (+${store.normPhone(rec.from)})`, agentName, customerPhone: c.phone || null, alike, connectAgent: !c.accountId, photoId: rec.photoId || null })
      : null;
    const r = await (toAccounts || this.sendPaymentToAccounts({ ...m, from: rec.from }, { name: c.name, buyerId: c.accountId }, [rec.photo], { caption: said, ocr: rec.ocr, fresh: !own, by: agent ? `agent ${agentName} (+${store.normPhone(rec.from)})` : null, agentSaid: agent, customerPhone: c.phone || null, alike, connectAgent: agent && !c.accountId, photoId: rec.photoId || null })).catch((e) => {
      store.log(this.key, `${m.chatId}: group payment not sent: ` + String((e && e.message) || e).slice(0, 100));
      return null;
    });
    if (r && r.duplicate) return say(require('../core/paymentDupes').text(r.duplicate, rec.ocr, { toCustomer: !agent, ownChat: m.chatId }));
    if (!r || !r.sent) {
      gp.forget(rec.photo ? rec.photo.base64 : rec.once);
      if (rec.cash) return say(`⚠️ ${c.name} ka cash ${payments.money(rec.ocr.amount)} collection group tak nahi pahuncha — accounts ko haath se bata dijiye.`);
      return say(`⚠️ ${c.name} ka payment collection group tak nahi pahuncha — accounts ko ye photo haath se bhej dijiye.`);
    }
    // In a customer's group they read it too: the plain words.
    if (own || !agent) return say(gp.receivedText());
    // The portal's due only where core/dueShare allows it — not in an agent's own chat or group (founder, 28 Nov).
    return say(gp.sentText(c, info && !require('../core/dueShare').mayShow(m.chatId, { groupName: m.chatName || '' }) ? { ...info, due: null } : info, rec.ocr, r.req.id));
  }

  // EVERY PAYMENT, KEPT (core/paymentRegister): its photos under its PAY- id, who sent it and where — the group's
  // name, or the direct chat. Never stops the payment.
  async keepPayment(m, req, photos, { by = null, agentSaid = false, caption = '' } = {}) {
    try {
      const isGroup = Boolean(m.whapiGroup || m.isGroup || m.groupId || /@whapi|@g\.us|@sensibot/.test(String(m.chatId || '')));
      let groupName = null;
      if (isGroup) {
        const whapi = require('../integrations/whapi');
        groupName = (m.whapiGroup || /^wag-/.test(String(m.chatId || '')) ? await whapi.groupName(whapi.groupOf(m.chatId)).catch(() => null) : null) || m.chatName || null;
        if (groupName === 'WhatsApp group') groupName = null;
      }
      const phone = store.normPhone(m.from);
      const staffName = (() => {
        try {
          return customerCreate.agentName(phone) || null;
        } catch (_) {
          return null;
        }
      })();
      const fromBy = by ? String(by).replace(/^agent\s+/, '').replace(/\s*\(\+?\d+\)\s*$/, '').replace(/^customer$/, '') : '';
      require('../core/paymentRegister').record({
        req,
        photos,
        from: phone,
        senderName: (fromBy && !/^customer/.test(fromBy) ? fromBy : '') || staffName || m.profileName || '',
        role: agentSaid || staffName ? 'staff' : 'customer',
        chatId: m.chatId,
        groupName,
        isGroup,
        wrote: caption,
      });
    } catch (e) {
      store.log(this.key, `${req && req.id}: payment register skipped: ${String((e && e.message) || e).slice(0, 80)}`);
    }
  }

  // A PAYMENT PHOTO, ITS CUSTOMER KNOWN: a PAY- request, to the collection
  // group with the customer's summary and Approve / Reject. `fresh`: its own
  // request, not merged with another open on the same chat (a staff group
  // carries many customers' payments). -> { sent, req }
  async sendPaymentToAccounts(m, customer, photos, { caption = '', reminder = null, ocr = null, fresh = false, by = null, agentSaid = false, customerPhone = null, alike = null, connectAgent = false, photoId = null } = {}) {
    // THE SAME PAYMENT ONCE (founder, 14 Nov, core/paymentDupes): its UPI ref / cheque no. or the very same image was
    // sent before, from anywhere — nothing goes to the collection group; the caller tells the sender where it went.
    const read = ocr || (await ai.readPaymentPhoto(photos[0].base64, photos[0].mime).catch(() => null)) || null;
    const dupe = require('../core/paymentDupes').find({ ocr: read, photos });
    if (dupe) {
      store.log(this.key, `${m.chatId}: payment from ${m.from} is ${dupe.id} again (${read && read.number ? 'no. ' + read.number : 'same image'}) — not sent to the collection group`);
      return { sent: false, duplicate: dupe, ocr: read };
    }
    ocr = read;
    const detail = await payments.dueOf(customer).catch(() => null);
    let req = (customer.buyerId && payments.forBuyer(customer.buyerId)) || (fresh ? null : payments.forChat(m.chatId));
    if (!req) req = payments.open({ chatId: m.chatId, phone: agentSaid ? customerPhone : store.normPhone(m.from), customer: customer.name, buyerId: customer.buyerId, due: detail ? detail.due : null, orderId: null, fresh });
    else if (detail) req.due = detail.due;
    req.cheques = (detail && detail.cheques) || [];
    req.status = 'checking';
    req.claim = String(caption || '').trim() || null;
    req.shotAt = Date.now();
    // Its answer goes back on this photo (decidePayment).
    if (photoId) req.photoId = photoId;
    if (agentSaid) req.byAgent = true;
    req.screenshots = (req.screenshots || 0) + photos.length;
    // The amount on it, read off the photo (founder, 31 Oct) — beside it for
    // whoever approves, and what an Approve tap counts as received.
    req.ocr = ocr || req.ocr || null;
    payments.noteRef(req, req.ocr);
    payments.noteHashes(req, require('../core/paymentDupes').hashesOf(photos));
    payments.save(req);
    let agentName = null;
    try {
      const mapped = require('../core/agentMap').forAccount(customer.buyerId);
      agentName = (mapped && mapped.agent) || null;
    } catch (_) {
      agentName = null;
    }
    const text = payments.screenshotText(req, { agent: agentName, reminder, detail, screenshots: photos.length, sentBy: agentSaid && by ? by.replace(/^agent /, '') : null, alike, connectAgent });
    let sent = 0;
    // To the collection group only, not the accountants one by one (founder, 30 Oct).
    const cg = config.payments.collectionGroup;
    if (cg) {
      const whapi = require('../integrations/whapi');
      const from = m.whapiGroup ? `\nSent in: ${(await whapi.groupName(whapi.groupOf(m.chatId)).catch(() => null)) || 'a WhatsApp group'}` : '';
      for (let i = 0; i < photos.length; i++) {
        const cap = i === 0 ? text + from : `${req.id} — ${customer.name} (${i + 1}/${photos.length})`;
        const id = await whapi.sendFile(cg, Buffer.from(photos[i].base64, 'base64'), photos[i].mime, null, cap, 'image');
        if (id) require('../core/chatLog').groupMessage({ group: cg, dir: 'out', kind: 'photo', text: '[photo] ' + cap, id });
        if (id) sent = 1;
      }
      if (!sent) store.log(this.key, `${req.id}: the collection group refused the payment photo`);
      else await this.collectionButtons(req.id, customer.name, req.ocr);
    }
    // The group refused it (Whapi down): to the accountants, so it is not lost.
    for (const acc of sent ? [] : Object.keys(config.payments.accountants || {})) {
      try {
        await escalation.ensureWindow(this.transport, acc, 'Payment screenshot to check — details follow');
        for (let i = 0; i < photos.length; i++) {
          const cap = i === 0 ? text : `${req.id} — ${customer.name} (${i + 1}/${photos.length})`;
          const sentId = this.transport.sendImage
            ? await this.transport.sendImage(acc, Buffer.from(photos[i].base64, 'base64'), photos[i].mime, cap)
            : i === 0
              ? await this.transport.sendText(acc, text)
              : null;
          if (i === 0) deliveryWatch.track(sentId, { ref: req.id, to: acc });
        }
        sent++;
      } catch (e) {
        store.log(this.key, `${req.id}: could not reach accountant ${acc}: ${String((e && e.message) || e).slice(0, 80)}`);
      }
    }
    require('../core/fyi').copy(this.transport, 'Payment', text, { photo: photos[0] });
    await this.keepPayment(m, req, photos, { by, agentSaid, caption });
    store.log(this.key, `${req.id}: payment screenshot from ${customer.name} (${m.from}) — sent to ${sent} accountant(s)${reminder ? ', after the reminder for ' + reminder.collectDate : ''}`);
    approvalLog.record({ kind: 'payment', id: req.id, event: 'claimed', by: by || 'customer (' + store.normPhone(m.from) + ')', customer: customer.name, detail: 'payment screenshot' + (req.claim ? ': ' + req.claim.slice(0, 100) : ''), amount: req.due });
    return { sent: sent > 0, req };
  }

  // The customer says they have paid: the accountant is asked to check.
  // -> { sent, req } | { nothingDue } | { unknown }
  async paymentClaimed(chatId, phone, customer, claim) {
    let req = payments.forChat(chatId);
    // Their screenshot went to accounts a moment ago (paymentScreenshot): a
    // "payment kar diya" after it is the same payment, not a second one.
    if (req && req.status === 'checking' && req.shotAt && Date.now() - req.shotAt < 30 * 60 * 1000) return { sent: true, req };
    if (!req) {
      // No held order, but they are paying what they owe: check it anyway.
      const due = await payments.dueOf(customer).catch(() => null);
      if (!due) return { unknown: true };
      if (payments.settled(due.due)) return { nothingDue: true };
      req = payments.open({ chatId, phone: store.normPhone(phone), customer: customer.name, buyerId: customer.buyerId, due: due.due, orderId: null });
    }
    req.status = 'checking';
    req.claim = claim || null;
    payments.save(req);
    const text = payments.accountantText(req, claim);
    const photo = incoming.heldPhoto(chatId); // a payment screenshot, if they sent one
    let sent = 0;
    // To the collection group, with its approve / reject (founder, 2 Nov; live: it
    // went to one accountant, whose WhatsApp window was closed, and nobody saw it).
    const cg = config.payments.collectionGroup;
    if (cg) {
      const whapi = require('../integrations/whapi');
      const id = photo ? await whapi.sendFile(cg, Buffer.from(photo.base64, 'base64'), photo.mime, null, text, 'image') : await whapi.postToGroup(text, { group: cg });
      if (id) {
        require('../core/chatLog').groupMessage({ group: cg, dir: 'out', ...(photo ? { kind: 'photo' } : {}), text: (photo ? '[photo] ' : '') + text, id });
        await this.collectionButtons(req.id, req.customer, req.ocr);
        sent = 1;
      } else store.log(this.key, `${req.id}: the collection group refused the payment message`);
    }
    for (const acc of sent ? [] : Object.keys(config.payments.accountants || {})) {
      try {
        await escalation.ensureWindow(this.transport, acc, 'Payment to check — details follow');
        const sentId =
          photo && this.transport.sendImage ? await this.transport.sendImage(acc, Buffer.from(photo.base64, 'base64'), photo.mime, text) : await this.transport.sendText(acc, text);
        deliveryWatch.track(sentId, { ref: req.id, to: acc });
        sent++;
      } catch (e) {
        store.log(this.key, `${req.id}: could not reach accountant ${acc}: ${String((e && e.message) || e).slice(0, 80)}`);
      }
    }
    store.log(this.key, `${req.id}: ${req.customer} says paid — sent ${cg && sent ? 'to the collection group' : 'to ' + sent + ' accountant(s)'}`);
    approvalLog.record({ kind: 'payment', id: req.id, event: 'claimed', by: 'customer (' + store.normPhone(phone) + ')', customer: req.customer, detail: claim ? String(claim).slice(0, 120) : 'says paid', amount: req.due });
    return { sent: sent > 0, req };
  }

  // APPROVE / REJECT UNDER A PAYMENT OR CHEQUE PHOTO in the collection group
  // (founder, 31 Oct). Each button's id is the words it stands for, so a tap
  // and a typed "OK PAY-…" are read the same way (collectionDecision).
  async collectionButtons(id, customerName, ocr) {
    const cg = config.payments.collectionGroup;
    if (!cg) return null;
    const amt = ocr && ocr.amount ? ' · ' + payments.money(ocr.amount) : '';
    require('../core/chatLog').groupMessage({ group: cg, dir: 'out', text: `${id} — ${customerName}${amt}\n[✅ Approve] [❌ Reject]` });
    return require('../integrations/whapi').sendButtons(
      cg,
      `${id} — ${customerName}${amt}`,
      [
        { id: `OK ${id}`, title: '✅ Approve' },
        { id: `NO ${id}`, title: '❌ Reject' },
      ],
      `${id} — ${customerName}${amt}\nReply *OK ${id}* to approve or *NO ${id}* to reject.`,
    );
  }

  // A DECISION IN THE COLLECTION GROUP (founder, 31 Oct: "ok approved and
  // reject button done can done by any member"): from anyone in it, by a tap
  // or in words. Answered in the group; the customer is told in their own
  // group, else 1:1.
  async collectionDecision(m) {
    const text = String(m.body || '').trim();
    const t = (en) => en; // the collection group is staff: English
    const reply = async (s) => {
      const id = await this.transport.sendToChat(m.chatId, s).catch(() => null);
      this.recordOutgoing(m.chatId, id, s);
      return true;
    };
    let by = String(m.profileName || '').trim();
    try {
      by = require('../core/staffDirectory').whoIsSync(m.from).name || by;
    } catch (_) {
      /* the name WhatsApp gave */
    }
    by = by || '+' + store.normPhone(m.from);
    const pay = payments.readDecision(text);
    if (pay) {
      const req = payments.find(pay.requestId);
      // Two people tapping the same photo: the first decides.
      if (req && req.decided && m.tapped) return reply(`${req.id} was already ${req.decided.yes ? 'approved' : 'rejected'} by ${req.decided.by}.`);
      // An Approve tap carries no amount: the one read off the photo.
      if (req && pay.yes && !pay.amount && req.ocr && req.ocr.amount) pay.amount = req.ocr.amount;
      if (req) {
        req.decided = { yes: pay.yes, by, at: Date.now() };
        payments.save(req);
      }
      store.log(this.key, `${pay.requestId}: ${pay.yes ? 'approved' : 'rejected'} in the collection group by ${by}${m.tapped ? ' (button)' : ''}`);
      return this.decidePayment({ ...m, _by: by }, pay, reply, t);
    }
    const chq = require('../core/chequeSubmissions');
    const id = chq.idIn(text);
    if (!id) return true;
    const rest = text.replace(/\bCHQ-\d+\b/i, ' ').trim();
    const yes = /^(ok|okay|approve[d]?|yes|haan|done|received|mila)\b/i.test(rest);
    const no = /^(no|reject(ed)?|nahi|nhi|bounce[d]?|not\s+received)\b/i.test(rest);
    if (!yes && !no) return reply(`${id}: reply *OK ${id}* to approve or *NO ${id}* to reject.`);
    return this.decideCheque(chq.get(id), id, yes, by, Boolean(m.tapped), reply);
  }

  // The customer of a payment, told where they talk to us: their group, else
  // their own chat (a template first when their 24 hours are up). -> the chat.
  async tellPayer(buyerId, phone, words, label) {
    const group = buyerId ? require('../core/groupCustomer').groupFor(buyerId) : null;
    const p = phone ? store.normPhone(phone) : null;
    const to = group || (p ? p + '@cloud' : null);
    if (!to) return null;
    const text = lang.for(to)(words.en, words.hi);
    try {
      if (!group && !escalation.windowOpen(p)) await escalation.ensureWindow(this.transport, p, label).catch(() => {});
      const id = await this.transport.sendToChat(to, text);
      this.recordOutgoing(to, id, text);
      return to;
    } catch (e) {
      store.log(this.key, `${label}: could not tell the customer: ${String((e && e.message) || e).slice(0, 80)}`);
      return null;
    }
  }

  // A CHEQUE APPROVED OR REJECTED in the collection group (founder, 31 Oct):
  // the customer and the agent hear it at once, with what is still due after
  // it. Approved, the PDC is still looked for: once it is on the portal they
  // hear the new balance (chequeEntered).
  async decideCheque(rec, id, yes, by, tapped, reply) {
    const chq = require('../core/chequeSubmissions');
    if (!rec) return reply(`${id} not found.`);
    if (rec.decided && tapped) return reply(`${id} was already ${rec.decided.yes ? 'approved' : 'rejected'} by ${rec.decided.by}.`);
    if (rec.status === 'rejected' && yes) return reply(`${id} was rejected by ${(rec.decided && rec.decided.by) || 'someone'} — send the cheque again if it is good.`);
    rec.decided = { yes, by, at: Date.now() };
    rec.log.push({ at: Date.now(), event: yes ? 'approved' : 'rejected', by });
    if (!yes) rec.status = 'rejected';
    chq.put(rec);
    const c = rec.customer || {};
    const amt = rec.ocr && rec.ocr.amount ? rec.ocr.amount : null;
    const what = { en: 'cheque' + (amt ? ' of ' + payments.money(amt) : ''), hi: 'cheque' + (amt ? ' (' + payments.money(amt) + ')' : '') };
    const no = rec.ocr && rec.ocr.number ? ' no. ' + rec.ocr.number : '';
    const d = c.buyerId ? await payments.dueOf({ name: c.name, buyerId: c.buyerId }).catch(() => null) : null;
    // Approved and not on the portal yet: the due there, less this cheque.
    const after = d ? (yes && amt ? Math.max(0, Math.round((d.due - amt) * 100) / 100) : d.due) : null;
    approvalLog.record({ kind: 'cheque', id, event: yes ? 'approved' : 'rejected', by, customer: c.name, amount: amt, detail: rec.ocr && rec.ocr.number ? 'no. ' + rec.ocr.number : null, dueAfter: after });
    if (yes && rec.status === 'with accounts' && (await this.checkChequeSub(rec).catch(() => false))) {
      return reply(`${id} approved by ${by} — the PDC is already on the portal; ${c.name} and the agent are told the new balance.`);
    }
    // The due only where core/dueShare allows (founder, 28 Nov): the customer with DUE_TO_CUSTOMERS=on.
    const dueLine = (en) =>
      after == null || !require('../core/dueShare').toCustomers() ? '' : en ? (payments.settled(after) ? (yes ? ' After it, nothing is due.' : '') : ` ${yes ? 'After it, ' : ''}${payments.money(after)} is ${yes ? 'still ' : ''}due.`) : payments.settled(after) ? (yes ? ' Iske baad kuch baaki nahi.' : '') : ` ${yes ? 'Iske baad ' : 'Abhi '}${payments.money(after)} baaki hai.`;
    const words = yes
      ? // ONLY WHAT CAME IN (founder, 27 Nov: "don't send remaining due balance… only say X amount is settled").
        { en: `✅ ${c.name}: your ${what.en}${no} has been received, thank you.`, hi: `✅ ${c.name}: aapka ${what.hi}${no} mil gaya hai, shukriya.` }
      : { en: `❌ ${c.name}: your ${what.en}${no} could not be accepted. Your agent will talk to you about it.${dueLine(true)}`, hi: `❌ ${c.name}: aapka ${what.hi}${no} accept nahi ho paya. Aapke agent aapse baat karenge.${dueLine(false)}` };
    const told = await this.tellPayer(c.buyerId, c.phone, words, `Cheque — ${c.name}`);
    // The agent who sent it, unless they are in the customer's group already.
    if (rec.agent && rec.agent.chatId && told !== rec.agent.chatId) {
      const at = lang.for(rec.agent.chatId);
      const msg = at(`${yes ? '✅' : '❌'} ${id} (${c.name}) — cheque ${yes ? 'approved' : 'rejected'} by ${by}.${after != null && require('../core/dueShare').mayShow(rec.agent.chatId) ? ' Due ' + (yes ? 'after it' : 'now') + ': ' + payments.money(after) + '.' : ''}`, `${yes ? '✅' : '❌'} ${id} (${c.name}) — cheque ${yes ? 'approve' : 'reject'} kiya ${by} ne.${after != null && require('../core/dueShare').mayShow(rec.agent.chatId) ? ' ' + (yes ? 'Iske baad' : 'Abhi') + ' due: ' + payments.money(after) + '.' : ''}`);
      const mid = await this.transport.sendToChat(rec.agent.chatId, msg).catch(() => null);
      this.recordOutgoing(rec.agent.chatId, mid, msg);
    }
    store.log(this.key, `${id}: cheque for ${c.name} ${yes ? 'approved' : 'rejected'} by ${by} — customer ${told ? 'told in ' + told : 'NOT told'}`);
    return reply(`${id} ${yes ? 'approved' : 'rejected'} by ${by} — ${told ? c.name + ' told' : c.name + ' could not be told (no number)'}${rec.agent && rec.agent.name ? ', agent ' + rec.agent.name + ' told' : ''}.${yes ? ' Enter it as a PDC on the portal; they hear the new balance when it is there.' : ''}`);
  }

  // "OK PAY-7F3K 22002" / "NO PAY-7F3K" from the accountant.
  async decidePayment(m, decision, reply, t) {
    // What the portal still shows, said as an amount only with DUE_TO_COLLECTION=on (core/dueShare; founder, 30 Nov).
    const leftSay = (v) => (require('../core/dueShare').toCollection() ? payments.money(v) : 'a balance');
    const req = payments.find(decision.requestId);
    if (!req) return reply(t(`${decision.requestId} not found.`, `${decision.requestId} nahi mila.`));
    if (req.status === 'settled') return reply(t(`${req.id} is already settled.`, `${req.id} pehle hi settle ho chuka hai.`));
    // m._by: the collection group member who decided it (collectionDecision).
    const who = m._by || payments.accountantName(m.from);
    // THE CUSTOMER HEARS IT IN THEIR GROUP, when they have one (founder, 31 Oct).
    const custChat = (req.buyerId && require('../core/groupCustomer').groupFor(req.buyerId)) || req.customerChat || req.chatId;
    const ct = lang.for(custChat);
    // THE ANSWER ON THE PAYMENT PHOTO ITSELF (founder, 2 Nov: "if payment received bot reply
    // on that original image"). An agent's group hears it from here, not as if it were the
    // customer: "aapka balance settle ho gaya" is for them.
    const whapi = require('../integrations/whapi');
    const photoGroup = req.photoId ? whapi.groupOf(req.chatId) : null;
    if (photoGroup) whapi.replyTo(photoGroup, req.photoId);
    const agentsChat = Boolean(req.byAgent) && custChat === req.chatId;
    if (photoGroup && (req.byAgent || custChat !== req.chatId)) {
      // No due after it (founder, 27 Nov): only what came in.
      const note = decision.yes
        ? `✅ Payment mil gaya${decision.amount ? ' — ' + payments.money(decision.amount) : ''} · ${req.customer} (${req.id})`
        : `❌ Payment nahi mila — ${req.customer} (${req.id}). Accounts ne reject kiya.`;
      const noted = await this.transport.sendToChat(req.chatId, note).catch(() => null);
      if (noted) this.recordOutgoing(req.chatId, noted, note);
    }
    const tell = async (text) => {
      if (agentsChat) return;
      try {
        const id = await this.transport.sendToChat(custChat, text);
        this.recordOutgoing(custChat, id, text);
      } catch (e) {
        store.log(this.key, `${req.id}: could not tell the customer: ${String((e && e.message) || e).slice(0, 80)}`);
      }
    };

    if (!decision.yes) {
      req.status = 'waiting';
      payments.save(req);
      approvalLog.record({ kind: 'payment', id: req.id, event: 'rejected', by: who, customer: req.customer, detail: 'payment not received', ocrAmount: req.ocr ? req.ocr.amount : null, dueAfter: req.due });
      await tell(
        ct(
          // The amount only where core/dueShare allows it (founder, 28 Nov).
          req.due != null && require('../core/dueShare').mayShow(custChat)
            ? `We have not received the payment yet. ${payments.money(req.due)} is still due — please pay it and let us know.`
            : 'We have not received the payment yet — please check and let us know.',
          req.due != null && require('../core/dueShare').mayShow(custChat)
            ? `Payment abhi tak nahi aaya hai. ${payments.money(req.due)} abhi baaki hai — pay karke bata dijiye.`
            : 'Payment abhi tak nahi aaya hai — check karke bata dijiye.',
        ),
      );
      if (req.due > 0 && !agentsChat) await this.sendPaymentQr({ ...req, chatId: custChat }, req.due);
      return reply(t(`Noted — ${req.customer} was told it has not come in.`, `Theek hai — ${req.customer} ko bata diya ki payment nahi aaya.`));
    }

    if (decision.amount) req.received.push({ amount: decision.amount, by: who, at: new Date().toISOString() });
    // NOT MATCHED TO A PORTAL CUSTOMER (the agent's own words went with it): no
    // balance to read, so a person records it on the portal.
    if (!req.buyerId) {
      req.status = 'settled';
      payments.save(req);
      approvalLog.record({ kind: 'payment', id: req.id, event: 'approved', by: who, customer: req.customer, detail: `received ${decision.amount ? payments.money(decision.amount) : '(amount not given)'}; no portal customer matched`, amount: decision.amount || null });
      await tell(ct(`✅ ${decision.amount ? payments.money(decision.amount) + ' received' : 'Payment received'}, thank you.`, `✅ ${decision.amount ? payments.money(decision.amount) + ' mil gaya' : 'Payment mil gaya'}, shukriya.`));
      return reply(t(`Noted — "${req.customer}" did not match a customer on the portal, so please record ${req.id} there by hand.`, `Note kar liya — "${req.customer}" portal ke kisi customer se match nahi hua, ${req.id} portal pe haath se record kar dijiye.`));
    }
    // The balance as the portal has it NOW — after he recorded the receipt.
    require('./../core/customers').forget(req.phone);
    const now = await payments.dueOf({ name: req.customer, buyerId: req.buyerId }).catch(() => null);
    const left = now ? now.due : null;
    approvalLog.record({ kind: 'payment', id: req.id, event: 'approved', by: who, customer: req.customer, detail: `received ${decision.amount ? payments.money(decision.amount) : '(amount not given)'}; portal due now ${left === null ? 'unknown' : payments.money(left)}`, amount: decision.amount || null, ocrAmount: req.ocr ? req.ocr.amount : null, dueAfter: left != null && decision.amount && Math.abs(left - req.due) <= 0.5 ? Math.max(0, Math.round((left - decision.amount) * 100) / 100) : left });

    if (left === null) {
      payments.save(req);
      return reply(t(`Noted. I cannot read ${req.customer}'s balance on the portal right now — send OK ${req.id} again in a minute.`, `Note kar liya. ${req.customer} ka balance portal pe abhi nahi dikh raha — ek minute mein dobara OK ${req.id} bhejiye.`));
    }
    // A NEW BILL SINCE THE PHOTO (founder, 26 Nov, Deepu Motors PAY-TEFL): Rs.1,821 was due
    // when the photo came; by the OK the portal had that payment in and a new Rs.7,383 bill,
    // and "7,383 less 1,821" told the group Rs.5,562. When the portal's due has gone UP, it is
    // not known whether this payment is in it, so nothing is taken off: the portal's figure is
    // said as it is, and accounts check the payment is on the portal.
    if (!payments.settled(left) && decision.amount && left > req.due + 0.5) {
      store.log(this.key, `${req.id}: portal due rose from ${payments.money(req.due)} to ${leftSay(left)} since the photo — said as it is, nothing taken off`);
      req.status = 'settled';
      req.due = left;
      payments.save(req);
      await tell(
        ct(
          `${payments.money(decision.amount)} received, thank you.`,
          `${payments.money(decision.amount)} mil gaya, shukriya.`,
        ),
      );
      return reply(
        t(
          `Noted ${payments.money(decision.amount)}. The portal now shows ${leftSay(left)} due for ${req.customer} — more than when the photo came, so a new bill came in since. The customer was told only what came in. If this payment is not on the portal yet, record it there.`,
          `${payments.money(decision.amount)} note kar liya. Portal pe ${req.customer} ka ab ${leftSay(left)} due hai — photo ke time se zyada, yaani naya bill aaya hai. Customer ko sirf payment milne ka bataya. Agar ye payment portal pe nahi chadha hai to chadha dijiye.`,
        ),
      );
    }
    // Money came in, but the portal has not moved yet: the receipt is still to
    // be recorded. The customer is not asked for the full amount again.
    if (!payments.settled(left) && decision.amount && Math.abs(left - req.due) <= 0.5) {
      req.status = 'checking';
      payments.save(req);
      // ONLY WHAT CAME IN (founder, 27 Nov: "don't send remaining due balance"; replaces 31 Oct's due after it).
      await tell(ct(`${payments.money(decision.amount)} received, thank you.`, `${payments.money(decision.amount)} mil gaya, shukriya.`));
      return reply(
        t(
          `Noted ${payments.money(decision.amount)}. The portal still shows ${leftSay(left)} due for ${req.customer} — record the receipt on the portal, then send *OK ${req.id}* again.`,
          `${payments.money(decision.amount)} note kar liya. Portal pe ${req.customer} ka abhi bhi ${leftSay(left)} due hai — receipt portal pe update karke dobara *OK ${req.id}* bhejiye.`,
        ),
      );
    }
    if (!payments.settled(left)) {
      req.due = left;
      req.status = 'waiting';
      payments.save(req);
      // THE HELD ORDER WAS BILLED BY HAND MEANWHILE (founder's report, 3 Nov, Sea Hawk: Alam billed
      // SO 237843 at 2:33 pm; at 4:37 pm the group was told to settle "before the new order", with
      // the QR). What is due is said, once; there is no new order to hold over them.
      const heldOrder = req.orderId ? store.orders().find((o) => o.id === req.orderId && o.status === 'awaitingPayment') : null;
      const billedSince = heldOrder ? await require('../core/repeatOrder').since(heldOrder).catch(() => []) : [];
      if (billedSince.length) {
        store.log(this.key, `${req.id}: ${heldOrder.id}'s parts were ordered since it was held — due told, no QR`);
        if (decision.amount) await tell(ct(`${payments.money(decision.amount)} received, thank you.`, `${payments.money(decision.amount)} mil gaya, shukriya.`));
        return reply(t(`The portal still shows ${leftSay(left)} due for ${req.customer}. The customer was told only what came in. ${heldOrder.id} is still held, though its parts were ordered since: please close it.`, `Portal pe ${req.customer} ka ${leftSay(left)} due hai. Customer ko sirf payment milne ka bataya. ${heldOrder.id} abhi bhi ruka hai, par uske parts ka order ho chuka hai: ise band kar dijiye.`));
      }
      // Only what came in — no due, no QR (founder, 27 Nov).
      if (decision.amount) await tell(ct(`${payments.money(decision.amount)} received, thank you.`, `${payments.money(decision.amount)} mil gaya, shukriya.`));
      return reply(
        t(
          `The portal still shows ${leftSay(left)} due for ${req.customer}. The customer was told only what came in. If the full amount has come in, record it on the portal and send *OK ${req.id}* again.`,
          `Portal pe ${req.customer} ka abhi bhi ${leftSay(left)} due dikh raha hai. Customer ko sirf payment milne ka bataya. Agar poora amount aa gaya hai to portal pe update karke dobara *OK ${req.id}* bhejiye.`,
        ),
      );
    }

    // SETTLED. The customer is told, and the held order goes on.
    req.status = 'settled';
    req.due = left;
    payments.save(req);
    approvalLog.record({ kind: 'payment', id: req.id, event: 'settled', by: who, customer: req.customer, detail: 'balance settled' });
    store.log(this.key, `${req.id}: ${req.customer} settled (portal due ${leftSay(left)}), confirmed by ${who}`);
    const order = req.orderId ? store.orders().find((o) => o.id === req.orderId) : null;
    let next = '';
    if (order && order.status === 'awaitingPayment' && (this.isStaleHeld(order) || (await require('../core/repeatOrder').since(order).catch(() => [])).length)) {
      await this.askStaleHeld(order, req.customer);
      await tell(ct('✅ Your balance is settled. Thank you!', '✅ Aapka balance settle ho gaya. Shukriya!'));
      return reply(t(`Settled — ${req.customer}. ${order.id} is not punched by itself: its agent is asked first.`, `Settle ho gaya — ${req.customer}. ${order.id} apne aap punch nahi hua: pehle agent se poocha hai.`));
    }
    if (order && order.status === 'awaitingPayment') {
      const went = await this.afterSettled(order);
      next = went;
      // A salesman's order: the agent hears it is moving again.
      if (order.chatId && order.chatId !== custChat) {
        const at = lang.for(order.chatId);
        const msg = at(
          went && went.notPlaced
            ? `✅ ${req.customer} has paid — balance settled. ${went.en}`
            : `✅ ${req.customer} has paid — balance settled. ${order.id} ${went ? 'has gone on (' + went.en + ')' : 'can go ahead now'}.`,
          went && went.notPlaced
            ? `✅ ${req.customer} ne pay kar diya — balance settle ho gaya. ${went.hi}`
            : `✅ ${req.customer} ne pay kar diya — balance settle ho gaya. ${order.id} ${went ? 'aage badh gaya (' + went.hi + ')' : 'ab aage ja sakta hai'}.`,
        );
        try {
          const id = await this.transport.sendToChat(order.chatId, msg);
          this.recordOutgoing(order.chatId, id, msg);
        } catch (e) {
          store.log(this.key, `${order.id}: could not tell the agent: ${String((e && e.message) || e).slice(0, 80)}`);
        }
      }
    }
    const paid = decision.amount ? payments.money(decision.amount) : null;
    await tell(
      ct(`✅ ${paid ? paid + ' received. ' : ''}Your balance is settled. Thank you!${next ? ' ' + next.en : ''}`, `✅ ${paid ? paid + ' mil gaya. ' : ''}Aapka balance settle ho gaya. Shukriya!${next ? ' ' + next.hi : ''}`),
    );
    if (next && next.notPlaced) return reply(t(`Settled — ${req.customer}. ${order.id} was NOT placed: the Dealer Portal did not take it.`, `Settle ho gaya — ${req.customer}. ${order.id} place NAHI hua: Dealer Portal ne nahi liya.`));
    return reply(t(`Settled — ${req.customer}.${order ? ' Their order ' + order.id + ' has gone on.' : ''}`, `Settle ho gaya — ${req.customer}.${order ? ' Unka order ' + order.id + ' aage bhej diya.' : ''}`));
  }

  // AN OLD HELD ORDER IS ASKED ABOUT, NOT PUNCHED (founder, 16 Oct: Vinod
  // Automobile's ORD-1100 of 3 Oct went on by itself as SO 2488, 13 days
  // later, one of its two parts gone, after the customer had ordered again).
  // Held longer than a day, the payment only clears the way: the agent is
  // asked, and "recall ORD-…" shows today's stock and rate and punches on
  // their haan.
  isStaleHeld(order, now = Date.now()) {
    const since = order.heldAt || Date.parse(order.createdAt || order.quotedAt || 0) || now;
    return now - since > (this.customersOwnOrder(order) ? HELD_REDRAFT_MS : HELD_ASK_AFTER_MS);
  }

  // Their own: made in the customer's chat or group, not by our agent for them.
  customersOwnOrder(order) {
    const placer = String(order.chatId || '').split('@')[0];
    return !order.requestedBy && !salesOrder.isSalesPerson(placer) && !require('../core/groupCustomer').isStaffNumber(placer);
  }

  // A CUSTOMER'S OWN ORDER BELOW COST GOES TO PRATEEK SIR FIRST (founder, 4 Nov: "when customer punch
  // there order then firstly it goes to prateek sir about the loss and when he approve on whatsapp then
  // bot make request on dealer portal"; an agent's order works as it does today, 10 Oct). Our person
  // working in the customer's group is an agent.
  //
  // EVERY ORDER BELOW COST, AN AGENT'S TOO (founder, 17 Nov: "when prateek sir approve the loss billing only then bot
  // send it on dealer portal for loss billing approval"): his Approve / Reject on WhatsApp comes first (the loss
  // approvers on the dashboard, core/approvalRoutes), then the portal request, which is still approved on the portal.
  //
  // THE PORTAL REQUEST FIRST AGAIN (founder, 1 Dec: "bot send req no. also in this card" — ORD-2177's loss card to
  // Ronak had no request number, because the REQ- is made only after Prateek Sir's OK; asked which way, he chose
  // "create portal REQ first"). The Dealer Portal request is raised at once: the agent's card carries its REQ-
  // number, and Prateek Sir's card says "Reply OK ORD-…", which approves it on the portal with his login
  // (lossPortal.decide). LOSS_APPROVER_FIRST=on brings back his WhatsApp OK before the portal request.
  lossGoesFirst(order, opts = {}) { // eslint-disable-line no-unused-vars
    if (String(process.env.LOSS_PORTAL || 'true').toLowerCase() === 'false') return false;
    if (!/^(on|true|1|yes)$/i.test(String(process.env.LOSS_APPROVER_FIRST || '').trim())) return false;
    return Boolean(order);
  }

  // HELD FOR A DUE: THEY SEE THEIR CART, AND WHAT HAPPENS NEXT (founder, 4 Nov: "bot ask for money and
  // show his cart that after the amount settle order punch"). Goes with the QR. Never in our agent's chat.
  async tellHeldCart(order, chatId) {
    if (!chatId || !this.customersOwnOrder(order)) return;
    // Card rows, newest first (founder, 19 Nov).
    const { heldRows } = require('../core/partCard');
    const t = lang.for(chatId);
    const list = [...(order.lines || [])].reverse().filter((l) => l.source !== 'unavailable' && Math.floor(Number(l.available) || 0) > 0);
    if (!list.length) return;
    const text = [
      t('🛒 *These items are held in your order:*', '🛒 *Aapke order mein ye item rok rakha hai:*'),
      heldRows(list, t, (l) => Math.min(Math.max(1, Number(l.qty) || 1), Math.floor(Number(l.available)))),
      t('As soon as the amount is settled, I will send your Draft SO. The order is punched on your yes.', 'Amount settle hote hi aapko Draft SO bhejunga. Aapke haan par order punch ho jayega.'),
    ].join('\n\n');
    try {
      const id = await this.transport.sendToChat(chatId, text);
      this.recordOutgoing(chatId, id, text);
    } catch (e) {
      store.log(this.key, `${order.id}: held cart not shown: ${String((e && e.message) || e).slice(0, 80)}`);
    }
  }

  // THE DUE IS SETTLED (founder, 4 Nov: "when his due settle bot again ask for the order with draft so
  // and wait for customer confirmation"; before: their earlier yes punched it, 2 Nov). A customer's own
  // cart: today's stock and rate, a new draft, and nothing punched until they say so. Our agent's order
  // goes on as it did.
  async afterSettled(order, { by = null } = {}) {
    if (!this.customersOwnOrder(order)) return this.releaseHeldOrder(order, { by });
    const chat = order.chatId;
    // A cart they started since: one cart, with the held parts in it.
    const newer = orders.findDraft(chat);
    let cart = order;
    if (newer && newer.id !== order.id) {
      const has = (l) => (newer.lines || []).some((x) => String(x.partNo || x.item).toUpperCase() === String(l.partNo || l.item).toUpperCase());
      newer.lines = [...(newer.lines || []), ...(order.lines || []).filter((l) => !has(l))];
      order.status = 'cancelled';
      order.mergedInto = newer.id;
      cart = newer;
    } else {
      order.status = 'draft';
      order.firstCreatedAt = order.firstCreatedAt || order.createdAt;
      order.createdAt = new Date().toISOString();
    }
    cart.quotedAt = new Date().toISOString();
    cart.releasedAt = Date.now();
    cart.releasedBy = by;
    delete cart.draftAgreed;
    const pc = cart.portalCustomer || order.portalCustomer || {};
    const got = await require('../core/availability').resolve(cart.lines.map((l) => ({ item: l.partNo || l.item, qty: l.qty })), pc).catch(() => null);
    if (got && got.length === cart.lines.length) {
      cart.lines = cart.lines.map((l, i) => (got[i] && got[i].source !== 'unknown' && got[i].source !== 'unidentified' ? { ...l, ...got[i], qty: l.qty, partNo: l.partNo || got[i].partNo, item: l.item } : l));
    }
    store.save();
    const cartDraft = require('../core/cartDraft');
    const d = await cartDraft.send(this, chat, cart, { customer: pc });
    if (d.empty) {
      const asked = await cartDraft.offerAdvance(this, chat, cart).catch(() => false);
      return { notPlaced: true, en: asked ? 'The parts in your order are out of stock now.' : 'The parts in your order are out of stock now. Our team will update you.', hi: asked ? 'Aapke order ke parts abhi stock mein nahi hain.' : 'Aapke order ke parts abhi stock mein nahi hain. Hamari team update karegi.' };
    }
    if (d.sent) return { redraft: true, en: 'Your Draft SO is above. Please check it: the order is punched on your yes.', hi: 'Aapka Draft SO upar hai. Check kar lijiye, aapke haan par order punch ho jayega.' };
    const list = d.lines.map((l, i) => `${i + 1}. ${l.partNo} × ${l.qty}`).join('\n');
    return { redraft: true, en: `${list}\nIs this right? The order is punched on your yes.`, hi: `${list}\nSahi hai? Aapke haan par order punch ho jayega.` };
  }

  async askStaleHeld(order, customer) {
    if (order.staleAskedAt) return;
    order.staleAskedAt = Date.now();
    store.save();
    const placer = order.chatId && salesOrder.isSalesPerson(String(order.chatId).split('@')[0]) ? order.chatId : null;
    const agent = require('../core/pendency').agentOf(order);
    const to = placer || (agent && agent.phone ? store.normPhone(agent.phone) + '@cloud' : null);
    const since = new Intl.DateTimeFormat('en-IN', { timeZone: config.tz, day: 'numeric', month: 'short' }).format(new Date(order.heldAt || Date.parse(order.createdAt) || Date.now()));
    const parts = (order.lines || []).map((l) => `• ${l.partNo || l.item} × ${l.qty}`).join('\n');
    // SOMEONE ORDERED IT MEANWHILE (core/repeatOrder): said, with the order and who.
    const repeat = require('../core/repeatOrder');
    const meanwhile = await repeat.since(order).catch(() => []);
    const line = (x, tt) => {
      const by = repeat.placedBy(x, to);
      return `• ${x.partNo} — order ${x.orderId}${by.name ? tt(' by ', ' — ') + by.name + tt('', ' ne lagaya') : by.customer ? tt(' by the customer', ' — customer ne khud lagaya') : by.me ? tt(' by you', ' — aapne lagaya') : ''}`;
    };
    const alsoEn = meanwhile.length ? `\n\n⚠️ Ordered since it was held:\n${meanwhile.map((x) => line(x, (a) => a)).join('\n')}` : '';
    const alsoHi = meanwhile.length ? `\n\n⚠️ Iske rukne ke baad ye order ho chuka hai:\n${meanwhile.map((x) => line(x, (a, b) => b)).join('\n')}` : '';
    const en = `✅ ${customer} has paid — balance settled.\n${order.id} has waited since ${since}, so it is NOT punched by itself:\n${parts}${alsoEn}\n\nIf they still want it, send *recall ${order.id}* — I show today's stock and rate, and punch it on your yes.`;
    const hi = `✅ ${customer} ne pay kar diya — balance settle ho gaya.\n${order.id} ${since} se ruka hai, isliye apne aap punch nahi kiya:\n${parts}${alsoHi}\n\nAbhi bhi chahiye to *recall ${order.id}* likhiye — aaj ka stock aur rate dikhakar aapke haan pe punch kar dunga.`;
    store.log(this.key, `${order.id}: ${customer} settled, but held since ${since} — not punched; asking ${to || 'the Sales Heads'}`);
    if (!to) return this.toApprovers(en).catch(() => {});
    try {
      const text = lang.for(to)(en, hi);
      const id = await this.transport.sendToChat(to, text);
      this.recordOutgoing(to, id, text);
    } catch (e) {
      store.log(this.key, `${order.id}: could not ask ${to} about the old held order: ${String((e && e.message) || e).slice(0, 80)}`);
    }
  }

  // HELD ORDERS, RE-CHECKED (founder, 30 Sep: "hold the order until payment
  // received"). The balance is read again for every order waiting on a
  // payment; once the portal shows it settled the order goes on, exactly as
  // after the accountant's OK. -> how many were released.
  // `onlyBuyer`: one account's held orders, at once (the Dealer Portal said its balance is settled, 24 Nov).
  async checkHeldOrders(now = Date.now(), { onlyBuyer = null, settledByPortal = false } = {}) {
    let released = 0;
    const held = store.orders().filter((o) => o.status === 'awaitingPayment' && o.paymentId && o.portalCustomer && o.portalCustomer.buyerId && (!onlyBuyer || Number(o.portalCustomer.buyerId) === Number(onlyBuyer)) && now - Date.parse(o.createdAt || o.quotedAt || 0) < 30 * 86400000);
    for (const order of held) {
      const req = payments.find(order.paymentId);
      if (req && req.status === 'settled') continue;
      // The portal SAID it is settled (its balance-settled call): taken as said, not read again — its balance read can
      // lag a few minutes behind.
      const due = settledByPortal ? { due: 0 } : await payments.dueOf(order.portalCustomer).catch(() => null);
      if (!due || !payments.settled(due.due)) continue;
      store.log(this.key, `${order.id}: ${order.portalCustomer.name} is settled on the portal (due ${payments.money(due.due)}) — releasing the held order`);
      if (req) {
        req.status = 'settled';
        req.due = due.due;
        payments.save(req);
        approvalLog.record({ kind: 'payment', id: req.id, event: 'settled', by: 'portal balance', customer: req.customer, detail: 'balance settled — seen on the portal' });
      }
      if (this.isStaleHeld(order, now) || (await require('../core/repeatOrder').since(order, now).catch(() => [])).length) {
        await this.askStaleHeld(order, order.portalCustomer.name);
        continue;
      }
      const went = await this.afterSettled(order);
      released++;
      const custChat = req ? req.chatId : this.customerChatOf(order) || order.chatId;
      const sendTo = async (chat, text) => {
        try {
          const id = await this.transport.sendToChat(chat, text);
          this.recordOutgoing(chat, id, text);
        } catch (e) {
          store.log(this.key, `${order.id}: could not tell ${chat} it was released: ${String((e && e.message) || e).slice(0, 80)}`);
        }
      };
      if (custChat) {
        const ct = lang.for(custChat);
        await sendTo(custChat, ct(`✅ Your payment is received and your balance is settled — thank you!${went ? ' ' + went.en : ''}`, `✅ Aapka payment mil gaya, balance settle ho gaya — shukriya!${went ? ' ' + went.hi : ''}`));
      }
      if (order.chatId && order.chatId !== custChat) {
        const at = lang.for(order.chatId);
        const name = order.portalCustomer.name;
        await sendTo(order.chatId, at(`✅ ${name} has paid — balance settled. ${order.id} ${went ? 'has gone on (' + went.en + ')' : 'can go ahead now'}.`, `✅ ${name} ne pay kar diya — balance settle ho gaya. ${order.id} ${went ? 'aage badh gaya (' + went.hi + ')' : 'ab aage ja sakta hai'}.`));
      }
    }
    return released;
  }

  // "RECALL ORD-1101" (founder, 3 Oct: "baad mei payment aane ke baad I can
  // pick up same enquiry again and punch once I clear the payment"). The
  // balance is read again — still due, it stays held and says how much; clear,
  // today's stock and price are read for exactly the parts and quantities
  // that were asked, shown, and a "haan" punches it.
  async handleRecall(m, arg, reply, t) {
    const pendency = require('../core/pendency');
    const mine = pendency.heldFor(m.from);
    const shown = recallLists.get(m.chatId);
    const ordered = shown && shown.ids ? shown.ids.map((id) => mine.find((h) => h.id === id)).filter(Boolean) : mine;
    const h = pendency.find(arg, ordered);
    if (!h) {
      const back = this.cancelledToday(m, arg);
      if (back) return this.recallCancelled(m, back, reply, t);
      return reply(t('Which enquiry? Send "pending enquiry" for the list, then "recall ORD-…".', 'Kaunsi enquiry? "pending enquiry" likhkar list dekhiye, phir "recall ORD-…" likhiye.'));
    }
    const order = store.orders().find((o) => o.id === h.id);
    if (!order || order.status !== 'awaitingPayment') {
      return reply(t(`${h.id} is no longer waiting on a payment.`, `${h.id} ab payment pe ruki nahi hai.`));
    }
    const due = await payments.dueOf(order.portalCustomer).catch(() => null);
    if (!due) return reply(t(`I could not read ${h.customer}'s balance just now — try "recall ${h.id}" again in a minute.`, `${h.customer} ka balance abhi padh nahi paya — ek minute baad phir "recall ${h.id}" likhiye.`));
    if (!payments.settled(due.due)) {
      store.log(this.key, `${m.from}: recall ${h.id} — ${h.customer} still owes ${payments.money(due.due)}, kept held`);
      return reply(
        t(
          require('../core/dueShare').mayShow(m.chatId) ? `${h.customer} still owes ${payments.money(due.due)}, so ${h.id} stays saved. Once it is cleared, send "recall ${h.id}" again.` : `${h.customer} still has an earlier payment pending, so ${h.id} stays saved. Once it is cleared, send "recall ${h.id}" again.`,
          require('../core/dueShare').mayShow(m.chatId) ? `${h.customer} ka abhi bhi ${payments.money(due.due)} baaki hai, isliye ${h.id} save rahegi. Clear hote hi phir "recall ${h.id}" likhiye.` : `${h.customer} ka pichla payment abhi baaki hai, isliye ${h.id} save rahegi. Clear hote hi phir "recall ${h.id}" likhiye.`,
        ),
      );
    }
    // Today's stock and price, for the same parts and quantities.
    const fresh = await availability
      .resolve(order.lines.map((l) => ({ item: l.partNo || l.item, qty: l.qty, ref: l.ref, key: l.key })), order.portalCustomer)
      .catch(() => null);
    if (fresh && fresh.length === order.lines.length) {
      order.lines = fresh.map((r, i) => ({ ...order.lines[i], ...r, qty: order.lines[i].qty }));
      store.save();
    }
    recallPending.set(m.chatId, { orderId: order.id, at: Date.now() });
    const lineOf = (l) => {
      const have = Number(l.available) || 0;
      const stock = l.source === 'unidentified' || l.source === 'unknown' ? t('not on the portal', 'portal pe nahi') : have >= l.qty ? 'available' : have > 0 ? t(`only ${have} available`, `sirf ${have} available`) : t('on order', 'on order');
      return `• ${l.partNo || l.item} x${l.qty} — ${stock}${Number(l.price) ? ' — ' + payments.money(l.price) : ''}`;
    };
    store.log(this.key, `${m.from}: recall ${h.id} for ${h.customer} — balance clear, asking to punch`);
    return reply(
      t(
        `✅ ${h.customer}'s balance is clear. ${order.id} with today's stock and price:\n${order.lines.map(lineOf).join('\n')}\n\nPunch it? (yes / no)`,
        `✅ ${h.customer} ka balance clear hai. ${order.id} aaj ke stock aur rate ke saath:\n${order.lines.map(lineOf).join('\n')}\n\nPunch karun? (haan / nahi)`,
      ),
    );
  }

  // Their "haan" after the portal came back (core/punchAsk): that order, as it was agreed.
  async punchAsked(m, orderId, reply, t) {
    require('../core/punchAsk').done(m.chatId);
    const order = store.orders().find((o) => o.id === orderId);
    if (!order || order.status !== 'draft') return reply(t(`${orderId} is no longer waiting to be punched.`, `${orderId} ab punch ke liye ruka nahi hai.`));
    let who = m.from;
    try {
      who = require('../core/staffDirectory').whoIsSync(m.from).name || m.from;
    } catch (_) {
      /* the number will do */
    }
    store.log(this.key, `${m.from}: "haan" to punch ${order.id} after the portal came back — punching`);
    // The draft SO it was agreed on is done with: a later "haan" is not for it.
    require('../core/soReview').clear(m.chatId);
    const words = await this.releaseHeldOrder(order, { by: who });
    return reply(words ? `${order.id}: ${t(words.en, words.hi)}` : t(`${order.id} could not be placed just now — it is saved.`, `${order.id} abhi place nahi ho paya — save hai.`));
  }

  // AN ORDER CANCELLED TODAY, BROUGHT BACK (founder, 26 Nov: "Yes, add it" — ORD-2082, Priyanka Motors, dropped by a
  // "hi" after it went for its check): "recall ORD-…" in the chat that made it, the same IST day. -> the order | null
  cancelledToday(m, arg) {
    const id = (String(arg || '').match(/\bORD-\d+\b/i) || [])[0];
    if (!id) return null;
    const order = store.orders().find((o) => String(o.id).toUpperCase() === id.toUpperCase());
    if (!order || order.status !== 'cancelled' || order.chatId !== m.chatId || order.soNumber) return null;
    const day = (ms) => new Date(ms + 5.5 * 3600000).toISOString().slice(0, 10);
    const at = Date.parse(order.cancelledAt || order.createdAt || 0);
    if (!at || day(at) !== day(Date.now())) return null;
    return order;
  }

  async recallCancelled(m, order, reply, t) {
    const who = (order.portalCustomer && order.portalCustomer.name) || '';
    // Today's stock and price, for the same parts and quantities.
    const fresh = await availability
      .resolve(order.lines.map((l) => ({ item: l.partNo || l.item, qty: l.qty, ref: l.ref, key: l.key })), order.portalCustomer)
      .catch(() => null);
    if (!fresh || fresh.length !== order.lines.length) return reply(t(`I could not read today's stock for ${order.id} just now — send "recall ${order.id}" again in a minute.`, `${order.id} ka aaj ka stock abhi padh nahi paya — ek minute baad phir "recall ${order.id}" likhiye.`));
    order.lines = fresh.map((r, i) => ({ ...order.lines[i], ...r, qty: order.lines[i].qty }));
    store.save();
    recallPending.set(m.chatId, { orderId: order.id, at: Date.now(), cancelled: true });
    const lineOf = (l) => {
      const have = Number(l.available) || 0;
      const stock = l.source === 'unidentified' || l.source === 'unknown' ? t('not on the portal', 'portal pe nahi') : have >= l.qty ? 'available' : have > 0 ? t(`only ${have} available`, `sirf ${have} available`) : t('on order', 'on order');
      return `• ${l.partNo || l.item} x${l.qty} — ${stock}${Number(l.price) ? ' — ' + payments.money(l.price) : ''}`;
    };
    store.log(this.key, `${m.from}: recall ${order.id} for ${who} — cancelled today, asking to punch`);
    return reply(
      t(
        `${order.id}${who ? ' — ' + who : ''} was cancelled today. With today's stock and price:\n${order.lines.map(lineOf).join('\n')}\n\nPunch it? (yes / no)`,
        `${order.id}${who ? ' — ' + who : ''} aaj cancel hua tha. Aaj ke stock aur rate ke saath:\n${order.lines.map(lineOf).join('\n')}\n\nPunch karun? (haan / nahi)`,
      ),
    );
  }

  async punchRecalled(m, orderId, reply, t, pend = null) {
    recallPending.delete(m.chatId);
    const order = store.orders().find((o) => o.id === orderId);
    if (pend && pend.cancelled) {
      if (!order || order.status !== 'cancelled' || order.soNumber) return reply(t(`${orderId} cannot be brought back now.`, `${orderId} ab wapas nahi aa sakta.`));
      let by = m.from;
      try {
        by = require('../core/staffDirectory').whoIsSync(m.from).name || m.from;
      } catch (_) {
        /* the number will do */
      }
      order.recalledFromCancel = { at: new Date().toISOString(), by };
      store.log(this.key, `${m.from}: recalled ${order.id} (cancelled today) — punching`);
      const words = await this.releaseHeldOrder(order, { by });
      return reply(words ? `${order.id}: ${t(words.en, words.hi)}` : t(`${order.id} could not be placed just now — send "recall ${order.id}" again.`, `${order.id} abhi place nahi ho paya — phir "recall ${order.id}" likhiye.`));
    }
    if (!order || order.status !== 'awaitingPayment') return reply(t(`${orderId} is no longer waiting on a payment.`, `${orderId} ab payment pe ruki nahi hai.`));
    let who = m.from;
    try {
      who = require('../core/staffDirectory').whoIsSync(m.from).name || m.from;
    } catch (_) {
      /* the number will do */
    }
    // The payment request it waited on is closed — on this person's word,
    // recorded, so the accountant is not later asked about a settled order.
    const req = order.paymentId ? payments.find(order.paymentId) : null;
    if (req && req.status !== 'settled') {
      req.status = 'settled';
      req.settledBy = who;
      payments.save(req);
      approvalLog.record({ kind: 'payment', id: req.id, event: 'settled', by: who, customer: req.customer, detail: 'cleared outside the bot; ' + order.id + ' recalled' });
    }
    store.log(this.key, `${m.from}: recalled ${order.id} — punching`);
    const words = await this.releaseHeldOrder(order, { by: who });
    return reply(words ? `${order.id}: ${t(words.en, words.hi)}` : t(`${order.id} could not be placed just now — it is saved; try "recall ${order.id}" again.`, `${order.id} abhi place nahi ho paya — save hai; phir "recall ${order.id}" likhiye.`));
  }

  // The order that waited on the payment: placed, or — while placing is off —
  // sent to the Sales Heads for approval. -> the words for the customer.
  async releaseHeldOrder(order, { by = null } = {}) {
    order.status = 'draft';
    // For the day-end pendency: what went ahead today, and on whose word.
    order.releasedAt = Date.now();
    order.releasedBy = by;
    // A salesman's order says so on the approval (not the agent's number as
    // the customer's).
    const placer = String(order.chatId || '').split('@')[0];
    const byAgent = salesOrder.isSalesPerson(placer) ? { by: customerCreate.agentName(placer) || placer } : {};
    store.save();
    let res = null;
    try {
      res = await orders.confirm(order, { released: true });
    } catch (e) {
      store.log(this.key, `${order.id}: placing after the payment failed: ${String((e && e.message) || e).slice(0, 100)}`);
      // THEY ALREADY AGREED (core/cartDraft): never "reply OK" a second time. The
      // portal down: it waits in the queue and goes in by itself. The portal said no:
      // loss billing the loss way, anything else to the team.
      if (config.dealerPortal.selfConfirm) {
        if (e && e.portalDown) {
          require('../core/portalQueue').add({ kind: 'orderPunch', key: 'order:' + order.id, chatId: order.chatId, label: order.id, data: { orderId: order.id } });
          order.status = 'queued';
          order.queuedAt = new Date().toISOString();
          store.save();
          return { en: `Your order ${order.id} is saved and goes in by itself; the order number comes here.`, hi: `Aapka order ${order.id} save hai, apne aap place ho jayega; order number yahin aayega.` };
        }
        if (e && e.code === 'LOSS_BILLING_DETECTED') {
          const loss = require('../core/lossPortal').lossFromRefusal(order, e);
          if (loss) order.lossDetail = { lines: loss.lines.map(({ raw, ...x }) => x), total: loss.total };
          if (loss && this.lossGoesFirst(order)) {
            const asked = await this.requestOrderApproval(order, { loss, refusal: e }).catch(() => 0);
            if (asked) return { en: `Your order ${order.id} goes through one final check now — you get the order number as soon as it is placed.`, hi: `Aapka order ${order.id} ab ek final check se guzar raha hai — place hote hi order number milega.` };
          }
          const lp = await require('../core/lossPortal').submit(this, order, { loss, refusal: e }).catch(() => ({ sent: false }));
          if (lp.sent) return { en: `Your order ${order.id} goes through one final check now — you get the order number as soon as it is placed.`, hi: `Aapka order ${order.id} ab ek final check se guzar raha hai — place hote hi order number mil jayega.` };
        }
        const why = require('../core/portalWhy').portalWhy(e);
        order.punchRefused = { at: new Date().toISOString(), why: 'portal: ' + why.en, by: 'after the payment' };
        order.status = salesOrder.isSalesPerson(placer) || orders.findDraft(order.chatId) ? 'parked' : 'draft';
        store.save();
        const who = (order.portalCustomer && order.portalCustomer.name) || '';
        await this.toApprovers(`⚠️ ${order.id}${who ? ' — ' + who : ''}: ${order.recalledFromCancel ? 'recalled' : 'paid'}, but the Dealer Portal did not take the order — ${why.en}. Nothing is placed; please see to it.`, { ref: order.id }).catch(() => {});
        return { notPlaced: true, en: `Your order ${order.id} could not be placed just now; our team is on it and will get back to you.`, hi: `Aapka order ${order.id} abhi place nahi ho paya; hamari team dekh rahi hai aur aapse baat karegi.` };
      }
      const sent = await this.requestOrderApproval(order, byAgent);
      return sent ? (config.dealerPortal.selfConfirm ? { en: `Your order ${order.id} is sent to you above — reply OK to punch it.`, hi: `Aapka order ${order.id} upar bheja hai — OK likhiye, punch ho jayega.` } : { en: `Your order ${order.id} has gone for approval.`, hi: `Aapka order ${order.id} approval ke liye bhej diya hai.` }) : null;
    }
    if (res && (res.blocked || res.loss)) {
      const sent = await this.requestOrderApproval(order, { ...byAgent, ...(res.loss ? { loss: res.loss } : {}) });
      // Cost and loss are ours: the customer hears of a final check only.
      if (sent && res.loss && order.lossPortalPlaced && order.soNumber) return { en: `Your order is placed — order no. ${order.soNumber}.`, hi: `Aapka order place ho gaya — order no. ${order.soNumber}.` };
      if (sent && res.loss) return { en: `Your order ${order.id} goes through one final check now — you get the order number as soon as it is placed.`, hi: `Aapka order ${order.id} ab ek final check se guzar raha hai — place hote hi order number mil jayega.` };
      return sent ? (config.dealerPortal.selfConfirm ? { en: `Your order ${order.id} is sent to you above — reply OK to punch it.`, hi: `Aapka order ${order.id} upar bheja hai — OK likhiye, punch ho jayega.` } : { en: `Your order ${order.id} has gone for approval.`, hi: `Aapka order ${order.id} approval ke liye bhej diya hai.` }) : null;
    }
    if (res && res.soNumber) {
      // DUE PAID, ORDER PUNCHED, SO SENT (founder, 2 Nov): confirmed as any punch
      // is, its SO PDF to the customer's chat, and what was not in stock is
      // offered as an advance order.
      const chat = this.customerChatOf(order) || order.chatId;
      const who = (order.portalCustomer && order.portalCustomer.name) || '';
      const ap = await require('../core/cartDraft').afterPunch(this, chat, order, res.soNumber, { who, customer: true }).catch((e) => (store.log(this.key, `${order.id}: SO after the payment not sent: ` + String((e && e.message) || e).slice(0, 100)), null));
      if (ap && this.flushAfterReply) await this.flushAfterReply(chat).catch(() => {});
      // An agent's order: the customer who paid gets the SO too.
      if (order.dueCustomerChat && order.dueCustomerChat !== chat) {
        await require('../core/soReview')._sendPdfs(this, order.dueCustomerChat, { orderIds: String(res.soNumber).split(/[,\s]+/).filter(Boolean), customerName: who }, lang.for(order.dueCustomerChat), 'confirmed').catch(() => 0);
      }
      if (config.advanceAskFirst && ((res.skipped || []).length || (res.short || []).length)) await this.offerEta(order, res, res.soNumber).catch(() => null);
      return { en: `Your order is placed — order no. ${res.soNumber}.`, hi: `Aapka order place ho gaya — order no. ${res.soNumber}.` };
    }
    return null;
  }

  // ---- orders approved by the Sales Head ----
  //
  // While ORDER_CONFIRM_ENABLED is off, a customer's "yes" to their cart does
  // not place it: the cart goes to the Sales Heads as "Order approval —
  // ORD-…", and "OK ORD-…" places it on the dealer portal (core/orders.confirm
  // with approvedBy). 25 Sep, live: the order was handed to a person as a
  // question instead, he answered "Allow", nothing reached the portal, and the
  // customer was told "Order place ho gaya".

  // -> how many approvers it reached. The cart is taken out of the draft
  // state while it waits, so what the customer adds next starts a new cart.
  async requestOrderApproval(order, opts = {}) {
    // To the customer / agent, not the Sales Heads (founder, 7 Oct). Loss
    // billing still needs Prateek Sir.
    if (!opts.loss && config.dealerPortal.selfConfirm) return this.requestOrderConfirm(order, opts);
    const inStock = (l) => l.source !== 'unidentified' && l.source !== 'unknown' && l.source !== 'unavailable' && (Number(l.available) || 0) > 0;
    const pc = order.portalCustomer || {};
    // order.customer is the agent's customer RECORD, not a name — printed as
    // is it read "Customer: [object Object]" (25 Sep, live).
    const oc = order.customer && typeof order.customer === 'object' ? order.customer.name : order.customer;
    // The CUSTOMER's number: for a salesman's order the chat is the agent's,
    // so the account's own phone is used when there is one.
    const chatPhone = String(order.chatId || '').split('@')[0];
    const acctPhone = String(pc.phone || (pc.raw && (pc.raw.phone || pc.raw.mobile)) || '').replace(/\D/g, '');
    // AN AGENT'S ORDER WITHOUT `by` (the staff agent's place_order; live, ORD-2153: Shubham Maurya's own number was
    // printed as the customer's): the chat is a sales person's, so it is shown as who placed it.
    const placedBy = opts.by || (salesOrder.isSalesPerson(chatPhone) ? require('../core/salesAgents').nameOf(chatPhone) || 'sales team' : null);
    const phone = placedBy ? acctPhone : chatPhone;
    const custName = pc.name || oc || phone;
    // Who asked: a salesman's order also tells the customer once it is placed.
    order.requestedBy = opts.by || null;
    // What they still owe, for the Sales Head to weigh (Odoo's receivable).
    const due = await payments.dueOf(pc).catch(() => null);
    // Only what will be punched (founder, 26 Sep: "send only available part
    // request to prateek sir"): in-stock lines at the quantity in stock; the
    // rest is a count, not a list.
    const punchable = order.lines.filter(inStock);
    const left = order.lines.length - punchable.length;
    const rows = punchable.map((l, i) => {
      const got = Math.min(Number(l.qty) || 0, Number(l.available) || 0);
      return `${i + 1}. ${l.partNo || l.item} × ${got}${availability.priceOf(l)}${got < l.qty ? ` (asked ${l.qty}, ${got} in stock)` : ''}`;
    });
    if (left) rows.push('', `(${left} other item(s) not in stock — not included)`);
    const total = punchable.reduce((s, l) => s + (Number(l.rate) || Number(l.mrp) || 0) * Math.min(Number(l.qty) || 0, Number(l.available) || 0), 0);
    // LOSS BILLING ON THE DEALER PORTAL (founder, 12 Oct; core/lossPortal):
    // the portal judges it, its approval request is raised, Prateek Sir is
    // only told. Placed outright when the portal sees no loss. Anything that
    // does not work there comes on to the WhatsApp approval below.
    // Which parts, kept on the order for whoever placed it (lossSaid).
    if (opts.loss) order.lossDetail = { lines: opts.loss.lines.map(({ raw, ...x }) => x), total: opts.loss.total };
    if (opts.loss) order.lossFirst = this.lossGoesFirst(order, opts);
    if (opts.loss && !opts.viaWhatsApp && !order.lossFirst) {
      const lp = await require('../core/lossPortal').submit(this, order, opts).catch((e) => ({ sent: false, why: String((e && e.message) || e).slice(0, 160) }));
      if (lp.placed) {
        order.lossPortalPlaced = true;
        store.save();
        return 1;
      }
      if (lp.sent) {
        this.tellAgentLoss(order);
        return 1;
      }
      // THE PORTAL'S CREDIT CONTROL SAID NO, not its loss check (founder, 13
      // Oct, ORD-1195 ARIHANT MARKETING: ₹1,95,840 over the credit limit —
      // the refusal was taken for "loss billing not taken" and Prateek Sir
      // got a WhatsApp loss approval his OK could never punch). No approval
      // is asked: the agent hears the credit position and what can be done.
      if (/credit control|CREDIT_LIMIT|CREDIT_DAYS|credit_days_blocked|credit limit/i.test(String(lp.why || ''))) {
        const cc = await portal.creditControl(pc.buyerId).catch(() => null);
        order.creditBlocked = {
          at: Date.now(),
          reasons: (cc && cc.block_reasons) || [],
          limit: cc ? cc.credit_limit : null,
          free: cc ? cc.available_credit_after_pdc : null,
          overdue: cc ? cc.uncovered_overdue_amount : null,
          orderValue: Math.round(total),
        };
        store.save();
        require('../core/fyi').creditBlocked(this.transport, { orderId: order.id, customerName: pc.name, buyerId: pc.buyerId, orderValue: Math.round(total) });
        store.log(this.key, `${order.id}: credit control blocks it on the portal (${(order.creditBlocked.reasons || []).join(', ') || 'credit'}) — no loss approval asked; the agent is told`);
        return 0;
      }
      // NEVER AN APPROVAL ON WHATSAPP (founder, 17 Oct: "only notify prateek sir
      // about loss billing dont ask for approval"). The portal request is kept
      // and sent again until the portal takes it (core/portalQueue); Prateek
      // Sir is told for information, the agent hears it is on its way. Only
      // when portal loss requests are switched off on purpose (LOSS_PORTAL=
      // false) does the old WhatsApp approval below remain.
      // THE SUPPLIER HAS FEWER THAN ASKED (core/vendorShort): no retry passes that — the agent is asked to book what there is.
      if (await require('../core/vendorShort').ask(this, order, lp.why).catch(() => false)) {
        this.askRestOnEta(order);
        return 1;
      }
      if (lp.why !== 'switched off') {
      store.log(this.key, `${order.id}: loss billing request not taken by the portal yet (${lp.why}) — queued, Prateek Sir told for information`);
      order.status = 'lossQueued';
      order.approvalKind = 'loss';
      store.save();
      this.askRestOnEta(order);
      require('../core/portalQueue').add({ kind: 'lossSubmit', key: 'loss:' + order.id, chatId: order.chatId || null, label: order.id, data: { orderId: order.id } });
      const lossInfo = [
        `🔻 *Loss billing — ${order.id}* · ${custName}${opts.by ? ` · by ${opts.by}` : ''}`,
        '',
        ...lossBilling.lossRows(opts.loss),
        `Total below cost: ${lossBilling.money(opts.loss.total)}`,
        '',
        `Dealer Portal pe approval request abhi nahi gaya (${require('../core/portalWhy').plainWhy(lp.why).hi}) — bot khud dobara bhejega. Sirf jaankari ke liye; approve/reject Dealer Portal pe hoga.`,
      ].join('\n');
      for (const p of Object.keys(lossBilling.approvers(order))) {
        await escalation.ensureWindow(this.transport, p, 'Loss billing — details follow', order.id).catch(() => {});
        await this.transport.sendText(p, lossInfo).catch(() => null);
      }
      require('../core/fyi').copy(this.transport, 'Loss billing', lossInfo);
      if (order.chatId) {
        const at = lang.for(order.chatId);
        const msg = at(
          `${order.id}: ${LOSS_PART(at, opts.loss)}. It needs approval from the Finance Department. The approval request has not gone yet, so there is no request number yet — the bot sends it again by itself and the request number comes here once it is made.`,
          `${order.id}: ${LOSS_PART(at, opts.loss)}. Finance Department se approval lena hoga. Approval request abhi nahi gayi, isliye abhi koi request number nahi bana — bot khud dobara bhejega, request number bante hi yahin bataunga.`,
        );
        await this.transport.sendToChat(order.chatId, msg).then((id) => this.recordOutgoing(order.chatId, id, msg)).catch(() => null);
      }
      return 1;
      }
    }
    // LOSS BILLING (founder, 30 Sep): the lines below our cost, to Prateek Sir
    // only; his OK is what punches it (decideOrder -> lossApprovedBy).
    const loss = opts.loss || null;
    if (loss) order.approvalKind = 'loss';
    else delete order.approvalKind;
    const lossText = loss
      ? [
          `🔻 *Loss billing approval* — ${order.id}`,
          `Customer: ${custName}${phone ? ` (+${phone})` : ''}`,
          placedBy ? `Placed by: ${placedBy} (sales team)` : null,
          due && require('../core/dueShare').toAdmins() ? (payments.settled(due.due) ? 'Due balance: nil' : `⚠️ Due balance: ${payments.money(due.due)} unpaid`) : null,
          '',
          `*Below our cost / margin (${loss.lines.length}):*`,
          ...lossBilling.lossRows(loss).flatMap((r, i) => (i ? ['', r] : [r])),
          punchable.length > loss.lines.length ? `(${punchable.length - loss.lines.length} other line(s) at or above cost)` : null,
          left ? `(${left} item(s) not in stock — not included)` : null,
          '',
          `Order ₹${Math.round(total).toLocaleString('en-IN')} incl. GST`,
          lossBilling.lossTotal(loss),
          '',
          // WHAT HIS OK REALLY DOES (founder, 28 Nov: "tell the truth what happen when prateek sir approve loss billing").
          order.lossFirst
            ? require('../integrations/dealerPortal').hasApprover()
              ? `Reply *OK ${order.id}*: the bot raises the loss request on the Dealer Portal and approves it there with your login — the portal places the order and the agent gets the order number. *NO ${order.id} reason*: nothing goes to the portal, and the agent is told.`
              : `Reply *OK ${order.id}*: the bot raises the loss request on the Dealer Portal, to be approved there; then the portal places the order. *NO ${order.id} reason*: nothing goes to the portal, and the agent is told.`
            : `Reply *OK ${order.id}* to place it on the Dealer Portal, or *NO ${order.id} reason* to reject.`,
        ]
          .filter((l) => l !== null)
          .join('\n')
      : null;
    const text = lossText || [
      `*Order approval* — ${order.id}`,
      `Customer: ${custName}${phone ? ` (+${phone})` : ''}`,
      opts.by ? `Requested by: ${opts.by} (sales team)` : null,
      due && require('../core/dueShare').toAdmins() ? (payments.settled(due.due) ? 'Due balance: nil' : `⚠️ Due balance: ${payments.money(due.due)} unpaid`) : null,
      '',
      ...rows,
      '',
      punchable.length
        ? `In-stock lines go to the portal: ₹${Math.round(total).toLocaleString('en-IN')} incl. GST.`
        : 'Nothing in this cart is in stock — an OK will not place anything yet.',
      `Reply *OK ${order.id}* to place it on the portal, or *NO ${order.id}* to reject.`,
    ]
      .filter((l) => l !== null)
      .join('\n');
    const was = order.status;
    order.status = 'approval';
    order.approvalAskedAt = new Date().toISOString();
    store.save();
    const sent = await this.toApprovers(text, { ref: order.id, requesterChat: opts.by ? order.chatId : null }, loss ? Object.keys(lossBilling.approvers(order)) : null);
    // FOR INFORMATION ONLY: the copy carries no "Reply OK" (founder, 28 Nov).
    if (loss && sent) require('../core/fyi').copy(this.transport, 'Loss billing', text.split('\n').slice(0, -1).concat(['Sirf jaankari ke liye — Prateek Sir decide karenge.']).join('\n'));
    if (!sent) {
      order.status = was;
      store.save();
    }
    store.log(this.key, `${order.id} sent to ${sent} approver(s) for ${loss ? 'LOSS BILLING ' : ''}approval`);
    if (sent) approvalLog.record({ kind: 'order', id: order.id, event: 'requested', by: opts.by ? opts.by + ' (sales team)' : 'customer (' + phone + ')', customer: custName, phone, detail: loss ? `loss billing ${lossBilling.money(loss.total)} on ${loss.lines.length} line(s)` : `${order.lines.length} line(s)`, amount: Math.round(total) });
    if (sent && loss) this.tellAgentLoss(order);
    return sent;
  }

  // THE AGENT IS TOLD, IN HIS OWN CHAT, BY THE BOT ITSELF (founder, 14 Oct:
  // "for agents only while punching order for any customer if the order is
  // going in loss billing then also send the msg or notification to the same
  // agent in the same chat ... so that the agents dont get confuse"). Not
  // left to the agent's wording: one notice, after its reply, naming the
  // parts and where it went. Never to a customer — cost is ours.
  // THE PARTS NOT IN STOCK, WHEN THE REST GOES FOR LOSS BILLING (founder, 30
  // Oct: "if available part goes in loss billing then bot ask for advance order
  // punch too"): the in-stock parts wait for the loss approval, and the parts
  // with no stock (or the missing quantity) are offered as an advance order at
  // once, as after any punch — the draft advance order PDF and "haan / nahi".
  // Once per order; never for an advance order itself.
  askRestOnEta(order) {
    if (!order || order.advance || order.restEtaAsked || !order.chatId) return false;
    const real = (order.lines || []).filter((l) => l.source !== 'unidentified' && l.source !== 'unknown');
    const has = (l) => l.source !== 'unavailable' && (Number(l.available) || 0) > 0;
    const res = {
      skipped: real.filter((l) => !has(l)),
      short: real.filter((l) => has(l) && Number(l.available) < Number(l.qty)).map((l) => ({ partNo: l.partNo || l.item, item: l.item, asked: Number(l.qty), punched: Number(l.available) })),
    };
    if (!advanceOrders.notPunched(order, res).length) return false;
    order.restEtaAsked = Date.now();
    store.save();
    store.log(this.key, `${order.id}: in loss billing — the parts not in stock are offered as an advance order`);
    this.offerEta(order, res, null, { afterReply: true }).catch((e) => store.log(this.key, `${order.id}: advance offer after loss not made: ` + String((e && e.message) || e).slice(0, 100)));
    return true;
  }

  tellAgentLoss(order) {
    const chatId = order && order.chatId;
    if (!chatId || order.lossNoticeAt) return;
    if (!salesOrder.isSalesPerson(String(chatId).split('@')[0])) return;
    order.lossNoticeAt = new Date().toISOString();
    store.save();
    const t = lang.for(chatId);
    const d = order.lossDetail || {};
    const parts = d.lines && d.lines.length ? lossBilling.agentRows(d).join('\n') : '';
    // The other parts of the order, held until the approval.
    const lossSet = new Set(((order.lossPortal && order.lossPortal.lines) || (d.lines || []).map((x) => x.partNo)).map((p) => String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, '')));
    const held = (order.lines || []).filter((l) => !lossSet.has(String(l.partNo || l.item || '').toUpperCase().replace(/[^A-Z0-9]/g, '')) && Math.min(Number(l.qty) || 0, Number(l.available) || 0) > 0).length;
    const cust = (order.portalCustomer && order.portalCustomer.name) || '';
    // THE REQUEST ID ALWAYS (founder, 26 Nov: "i want sales agent also get loss billing request id" —
    // ORD-2091's notice named neither the order nor the portal request).
    const req = order.lossPortal && order.lossPortal.requestNumber;
    const ids = [order.id, req ? t(`Request no. ${req}`, `Request no. ${req}`) : null].filter(Boolean).join(' · ');
    const head = `🔻 *${LOSS_PART(t, d)}* — ${ids}${cust ? ' · ' + cust : ''}${parts ? '\n' + parts : ''}`;
    const text = t(
      `${head}\n\n${LOSS_WAIT(t)}${held ? ` The other ${held} part(s) go in the same request: once approved, the whole order is placed as ONE order and its number comes here; if it is rejected, the whole order is cancelled.` : ' The order number comes here as soon as it is approved.'}`,
      `${head}\n\n${LOSS_WAIT(t)}${held ? ` Baaki ${held} part bhi isi request mein hain: approve hote hi poora order ek hi order mein punch hoga aur order number yahin aayega; reject hua to poora order cancel.` : ' Approve hote hi order number yahin aayega.'}`,
    );
    const send = async () => {
      try {
        const id = await this.transport.sendToChat(chatId, text);
        this.recordOutgoing(chatId, id, text);
        store.log(this.key, `${order.id}: agent ${chatId} told it went to loss billing`);
      } catch (e) {
        store.log(this.key, `${order.id}: loss notice to the agent not sent: ${String((e && e.message) || e).slice(0, 80)}`);
      }
    };
    this.afterReply(chatId, send);
  }

  // THE PORTAL REQUEST NUMBER, LATER (founder, 26 Nov, ORD-2091): the agent was told of the loss
  // before it went to the Dealer Portal (approved on WhatsApp first); its REQ- number went only to
  // the approver. The agent hears it too, once.
  tellAgentLossRequest(order) {
    const chatId = order && order.chatId;
    const req = order && order.lossPortal && order.lossPortal.requestNumber;
    if (!chatId || !req || !order.lossNoticeAt || order.lossReqToldAgent === req) return;
    if (!salesOrder.isSalesPerson(String(chatId).split('@')[0])) return;
    order.lossReqToldAgent = req;
    store.save();
    const t = lang.for(chatId);
    // ALREADY APPROVED (founder, 28 Nov: "tell the truth"): with the Super Admin login his OK approves it on the portal now.
    const approvedNow = order.lossApprovedBy && require('../integrations/dealerPortal').hasApprover();
    const text = approvedNow
      ? t(
          `${order.id}: the Finance Department approved the loss billing — it is being approved on the Dealer Portal now (request no. *${req}*). The order number comes here once the portal places it.`,
          `${order.id}: Finance Department ne loss billing approve kar diya — Dealer Portal pe approve ho raha hai (request no. *${req}*). Order place hote hi order number yahin aayega.`,
        )
      : t(
          `${order.id}: the loss billing request has gone to the Dealer Portal — request no. *${req}*. The order number comes here as soon as it is approved.`,
          `${order.id}: loss billing ki request Dealer Portal pe chali gayi — request no. *${req}*. Approve hote hi order number yahin aayega.`,
        );
    this.afterReply(chatId, async () => {
      try {
        const id = await this.transport.sendToChat(chatId, text);
        this.recordOutgoing(chatId, id, text);
        store.log(this.key, `${order.id}: agent ${chatId} told the portal request ${req}`);
      } catch (e) {
        store.log(this.key, `${order.id}: portal request number to the agent not sent: ${String((e && e.message) || e).slice(0, 80)}`);
      }
    });
  }

  // Where a loss-billing order went (core/lossPortal), for whoever placed it,
  // or null when it went the WhatsApp way.
  lossSaid(order, t) {
    if (order.lossPortalPlaced) return t(`${order.id} is placed — the Dealer Portal saw no loss. Order no. ${order.soNumber || '-'}.`, `${order.id} place ho gaya — Dealer Portal ko loss nahi dikha. Order no. ${order.soNumber || '-'}.`);
    if (order.status !== 'lossPortal' || !order.lossPortal) return null;
    const req = order.lossPortal.requestNumber ? ` (${order.lossPortal.requestNumber})` : '';
    // THE PARTS THAT CAUSE IT (founder, 13 Oct: "also tell agent which part cause the loss billing").
    const parts = order.lossDetail && order.lossDetail.lines && order.lossDetail.lines.length ? '\n' + lossBilling.agentRows(order.lossDetail).join('\n') : '';
    return t(
      `${order.id}${req}: ${LOSS_PART(t, order.lossDetail)}${parts}\n${LOSS_WAIT(t)} You get the order number here as soon as it is approved — nothing is punched yet.`,
      `${order.id}${req}: ${LOSS_PART(t, order.lossDetail)}${parts}\n${LOSS_WAIT(t)} Approve hote hi order number yahin milega — abhi punch nahi hua.`,
    );
  }

  // "OK ORD-12" / "NO ORD-12" from a Sales Head.
  async decideOrder(m, decision, reply, t, opts = {}) {
    const order = store.orders().find((o) => String(o.id).toUpperCase() === decision.requestId);
    if (!order) return reply(t(`${decision.requestId} not found.`, `${decision.requestId} nahi mila.`));
    if (order.status === 'confirmed') return reply(t(`${order.id} is already placed — portal order ${order.soNumber}.`, `${order.id} pehle hi place ho chuka hai — portal order ${order.soNumber}.`));
    // ON THE DEALER PORTAL (core/lossPortal decide): a loss approver's yes or no, pressed there on the Super Admin login.
    if (order.status === 'lossPortal' && order.approvalKind === 'loss') {
      if (!lossBilling.isApprover(m.from, order)) {
        store.log(this.key, `${m.from} tried to decide loss-billing order ${order.id} but is not a loss approver`);
        return reply(t(`${order.id} is a loss billing order — only ${lossBilling.approverNames(order)} can approve or reject it.`, `${order.id} loss billing order hai — ise sirf ${lossBilling.approverNames(order)} approve ya reject kar sakte hain.`));
      }
      const whoP = lossBilling.approverName(m.from);
      const r = await require('../core/lossPortal').decide(this, order, { yes: Boolean(decision.yes), why: decision.why || '', who: whoP });
      if (r.done) {
        const pcP = (order.portalCustomer && order.portalCustomer.name) || 'customer';
        lossBilling.tellDecision(this.transport, order, decision.yes ? `✅ Loss billing approved by ${whoP} — ${order.id} · ${pcP}.` : `❌ Loss billing rejected by ${whoP} — ${order.id} · ${pcP}.`, { except: [m.from] });
      }
      return reply(t(r.en, r.hi));
    }
    if (order.status !== 'approval') return reply(t(`${order.id} is not waiting for approval (${order.status}).`, `${order.id} approval ke liye nahi ruka hai (${order.status}).`));
    const isLoss = order.approvalKind === 'loss';
    if (isLoss && !lossBilling.isApprover(m.from, order)) {
      store.log(this.key, `${m.from} tried to decide loss-billing order ${order.id} but is not a loss approver`);
      return reply(t(`${order.id} is a loss billing order — only ${lossBilling.approverNames(order)} can approve or reject it.`, `${order.id} loss billing order hai — ise sirf ${lossBilling.approverNames(order)} approve ya reject kar sakte hain.`));
    }
    // Confirmed by the customer / agent it was sent to (requestOrderConfirm).
    const selfOk = Boolean(opts.selfBy) && order.approvalKind === 'self';
    if (!isLoss && !selfOk && !customerCreate.isApprover(m.from)) return reply(t('Only the Sales Head can approve that.', 'Ye sirf Sales Head approve kar sakte hain.'));
    const who = selfOk ? opts.selfBy : isLoss ? lossBilling.approverName(m.from) : customerCreate.approverName(m.from);
    const byWhom = isLoss ? who : 'the Sales Head';
    if (isLoss) {
      const pcN = (order.portalCustomer && order.portalCustomer.name) || (order.customer && order.customer.name) || 'customer';
      lossBilling.tellDecision(this.transport, order, decision.yes ? `✅ Loss billing approved by ${who} — ${order.id} · ${pcN}.` : `❌ Loss billing rejected by ${who} — ${order.id} · ${pcN}.`, { except: [m.from] });
    }
    const ct = lang.for(order.chatId);
    const tell = async (text) => {
      try {
        const id = await this.transport.sendToChat(order.chatId, text);
        this.recordOutgoing(order.chatId, id, text);
      } catch (e) {
        store.log(this.key, `${order.id}: could not tell the customer: ${String((e && e.message) || e).slice(0, 80)}`);
      }
    };

    if (!decision.yes) {
      order.status = 'rejected';
      order.rejectedBy = who;
      store.save();
      store.log(this.key, `${order.id} rejected by ${who}`);
      approvalLog.record({ kind: 'order', id: order.id, event: 'rejected', by: who, customer: (order.portalCustomer && order.portalCustomer.name) || null });
      const pcR = order.portalCustomer || {};
      // AN AGENT'S ORDER (founder, 29 Sep: "whatever agent do for customer and
      // it get approved or decline send msg to both"): the agent's chat, AND
      // the customer on their own number.
      if (order.requestedBy) {
        await tell(ct(`${pcR.name ? pcR.name + "'s o" : 'O'}rder ${order.id} was not approved by ${byWhom}${isLoss ? ' (loss billing)' : ''}${decision.why ? ': ' + decision.why : ''}. The customer has been told.`, `${pcR.name ? pcR.name + ' ka o' : 'O'}rder ${order.id} ${isLoss ? who : 'Sales Head'} ne approve nahi kiya${isLoss ? ' (loss billing)' : ''}${decision.why ? ': ' + decision.why : ''}. Customer ko bata diya hai.`));
        const custChatR = this.customerChatOf(order);
        if (custChatR) {
          const cr = lang.for(custChatR);
          const text = cr(
            `Dear ${pcR.name ? pcR.name + ' ji' : 'customer'}, we are sorry — your order ${order.id} could not be approved this time. Please call us or your sales representative, and we will gladly help.`,
            `${pcR.name ? pcR.name + ' ji' : 'Ji'}, maaf kijiye — aapka order ${order.id} is baar approve nahi ho paya. Humein ya apne sales representative ko call kijiye, hum zaroor madad karenge.`,
          );
          try {
            await escalation.ensureWindow(this.transport, custChatR.split('@')[0], `Order ${order.id} — details follow`, order.id);
            const id = await this.transport.sendToChat(custChatR, text);
            this.recordOutgoing(custChatR, id, text);
          } catch (e) {
            store.log(this.key, `${order.id}: could not tell the customer it was rejected: ${String((e && e.message) || e).slice(0, 80)}`);
          }
        }
      } else {
        // Sorry, and no reason: nothing of the loss reaches a customer (founder, 4 Nov).
        if (isLoss && order.lossFirst) await tell(ct('We are sorry — your order could not be punched this time. Please call us if you want to talk about it.', 'Maaf kijiye — aapka order is baar punch nahi ho paya. Baat karni ho to humein call kijiye.'));
        else await tell(ct(`Your order ${order.id} was not approved. Please call us if you want to talk about it.`, `Aapka order ${order.id} approve nahi hua. Baat karni ho to humein call kijiye.`));
      }
      return reply(t(`Rejected ${order.id}. The customer was told.`, `${order.id} reject kar diya. Customer ko bata diya.`));
    }

    let res;
    // HIS OK ON A CUSTOMER'S ORDER: the request goes to the Dealer Portal, and the portal's approval
    // still decides. If the portal sees no loss, it is simply placed and goes on below.
    if (isLoss && order.lossFirst) {
      order.lossApprovedBy = who;
      store.save();
      approvalLog.record({ kind: 'order', id: order.id, event: 'approved', by: who, customer: (order.portalCustomer && order.portalCustomer.name) || null, detail: 'loss billing, on WhatsApp: to the Dealer Portal' });
      const lp = await require('../core/lossPortal').submit(this, order, { loss: order.lossDetail || null }).catch((e) => ({ sent: false, why: String((e && e.message) || e).slice(0, 160) }));
      // HIS OK IS THE PORTAL'S APPROVAL TOO (founder, 28 Nov: "check this for loss billing also if prateek sir approve
      // then it also approve from dealer portal"): with the Super Admin login set, the request just raised is approved
      // on the portal at once on his word — the order is then placed from it (lossPortal.decide / poll). Before, this
      // path only raised it, and the approval was pressed only when a punch met the portal's loss refusal.
      if (lp.sent && lp.requestNumber && require('../integrations/dealerPortal').hasApprover()) {
        const r = await require('../core/lossPortal').decide(this, order, { yes: true, who });
        return reply(t(r.en, r.hi));
      }
      if (lp.sent) return reply(t(`${order.id}: approved. The request is on the Dealer Portal${lp.requestNumber ? ' (' + lp.requestNumber + ')' : ''}; the order goes in once it is approved there.`, `${order.id}: approve ho gaya. Request Dealer Portal pe chali gayi${lp.requestNumber ? ' (' + lp.requestNumber + ')' : ''}; wahan approve hote hi order punch hoga.`));
      if (lp.held) return reply(t(`${order.id}: approved, but the request is held — ${lp.why}. Send it again once that is cleared.`, `${order.id}: approve ho gaya, par request ruki hai — ${lp.why}. Clear hone par dobara bhejiye.`));
      if (lp.placed && lp.res) res = lp.res;
      else {
        store.log(this.key, `${order.id}: loss approved by ${who} but the portal did not take it: ${String(lp.why || '').slice(0, 600)}`);
        const why = require('../core/portalWhy').plainWhy(lp.why);
        return reply(t(`${order.id}: approved, but the Dealer Portal did not take the request: ${why.en || why}. Send *OK ${order.id}* again to retry.`, `${order.id}: approve ho gaya, par Dealer Portal ne request nahi li: ${why.hi || why}. Dobara *OK ${order.id}* bhejiye.`));
      }
    } else try {
      res = await orders.confirm(order, { approvedBy: who, ...(isLoss ? { lossApprovedBy: who } : {}) });
    } catch (e) {
      const full = String((e && e.message) || e);
      // Recorded once, by core/orders.confirm, for every punch the portal refuses.
      store.log(this.key, `${order.id} approved by ${who} but the portal refused it: ${full.slice(0, 600)}`);
      // LOSS BILLING THE PORTAL WILL NOT PASS ON A WHATSAPP OK (10 Oct, ORD-1160):
      // its own approval request, and whoever placed it is told which parts.
      if (e && e.code === 'LOSS_BILLING_DETECTED') {
        const loss = require('../core/lossPortal').lossFromRefusal(order, e);
        if (loss) order.lossDetail = { lines: loss.lines.map(({ raw, ...x }) => x), total: loss.total };
        // His WhatsApp OK on the loss first (17 Nov), unless that is the OK just given.
        if (loss && !isLoss && this.lossGoesFirst(order)) {
          order.status = 'parked';
          const asked = await this.requestOrderApproval(order, { by: order.requestedBy || undefined, loss, refusal: e }).catch(() => 0);
          if (asked) return reply(t(`${order.id}: the portal sees a loss on it, so it has gone to ${lossBilling.approverNames(order)} for loss billing approval first.`, `${order.id}: portal ko isme loss dikha, isliye pehle loss billing approval ke liye ${lossBilling.approverNames(order)} ko bheja hai.`));
        }
        const lp = await require('../core/lossPortal').submit(this, order, { loss, refusal: e }).catch(() => ({ sent: false }));
        // Credit control would refuse the punch: the loss request is held, not sent (core/lossPortal).
        if (lp.held) return reply(t(`${order.id}: the loss billing request is held — ${lp.why}. Send it again once that is cleared.`, `${order.id}: loss billing request roka hai — ${String(lp.why || '').replace(/^credit control:\s*/, 'customer ka credit control: ')}. Clear hone ke baad dobara bhejiye.`));
        if (lp.sent) {
          const said = this.lossSaid(order, ct);
          if (said && order.chatId && salesOrder.isSalesPerson(String(order.chatId).split('@')[0])) await tell(said);
          // HE HAS ALREADY SAID YES (founder, 28 Nov): with the Super Admin login the portal's own approval is pressed
          // now, on his word — he is not asked twice.
          if (isLoss && order.lossPortal && order.lossPortal.requestNumber && require('../integrations/dealerPortal').hasApprover()) {
            const r = await require('../core/lossPortal').decide(this, order, { yes: true, who });
            return reply(t(r.en, r.hi));
          }
          return reply(t(`${order.id}: the portal needs its own loss billing approval — sent there${order.lossPortal && order.lossPortal.requestNumber ? ' (' + order.lossPortal.requestNumber + ')' : ''}. Approve it on the Dealer Portal; the bot punches it then.`, `${order.id}: portal ko apna loss billing approval chahiye — wahan bhej diya${order.lossPortal && order.lossPortal.requestNumber ? ' (' + order.lossPortal.requestNumber + ')' : ''}. Dealer Portal pe approve kijiye; bot tab punch kar dega.`));
        }
      }
      // A CUSTOMER confirmed it: told gently; the order waits for the team.
      if (selfOk && !this.isOperator(m)) {
        order.status = 'approval';
        store.save();
        approvalLog.record({ kind: 'order', id: order.id, event: 'failed', by: who, customer: (order.portalCustomer && order.portalCustomer.name) || null, detail: 'portal: ' + full.slice(0, 160) });
        return reply(t(`Thank you — ${order.id} could not be placed this minute; our team is on it and you get the order number here as soon as it is in.`, `Shukriya — ${order.id} abhi place nahi ho paya; hamari team dekh rahi hai, place hote hi order number yahin milega.`));
      }
      // 25 Sep: MIYA JI MOTORS's order came back 409 "Customer credit control
      // blocked order confirmation" — a credit limit or overdue bills. That
      // is for the Sales Head to clear on the portal, so it is named as such.
      if (/credit control/i.test(full)) {
        require('../core/fyi').creditBlocked(this.transport, { orderId: order.id, customerName: order.portalCustomer && order.portalCustomer.name, buyerId: order.portalCustomer && order.portalCustomer.buyerId });
        const cc = (full.match(/"credit_control":\s*(\{[\s\S]*?\})\s*\}/) || [])[1] || '';
        const reason = (cc.match(/"(?:reason|message)":\s*"([^"]+)"/) || [])[1] || '';
        return reply(
          t(
            `The portal blocked ${order.id}: this customer is on *credit control*${reason ? ` (${reason})` : ''} — credit limit or overdue bills. Nothing was placed. Clear it on the portal, then send *OK ${order.id}* again.`,
            `Portal ne ${order.id} rok diya: customer *credit control* pe hai${reason ? ` (${reason})` : ''} — credit limit ya overdue. Kuch place nahi hua. Portal pe clear karke dobara *OK ${order.id}* bhejiye.`,
          ),
        );
      }
      const why = require('../core/portalWhy').portalWhy(e);
      return reply(t(`The portal did not take it: ${why.en}.\nNothing was placed — send *OK ${order.id}* again to retry.`, `Portal ne nahi liya: ${why.hi}.\nKuch place nahi hua — dobara *OK ${order.id}* bhejiye.`));
    }
    if (res && res.busy) return reply(t(`${order.id} is being placed right now.`, `${order.id} abhi place ho raha hai.`));
    // A Sales Head's OK on an order that turns out to sell below cost: it goes
    // on to the loss approver, and is not punched yet.
    if (res && res.loss) {
      const sentL = await this.requestOrderApproval(order, { by: order.requestedBy || undefined, loss: res.loss });
      return reply(
        sentL
          ? this.lossSaid(order, t) || t(`${order.id} sells below our cost (loss ${lossBilling.money(res.loss.total)}), so it has gone to ${lossBilling.approverNames(order)} for loss billing approval. Nothing is punched yet.`, `${order.id} cost se kam pe bik raha hai (loss ${lossBilling.money(res.loss.total)}), isliye loss billing approval ke liye ${lossBilling.approverNames(order)} ko bhej diya. Abhi punch nahi hua.`)
          : t(`${order.id} sells below our cost, and ${lossBilling.approverNames(order)} could not be reached. Nothing was punched.`, `${order.id} cost se kam pe hai, aur ${lossBilling.approverNames(order)} tak nahi pahuncha. Kuch punch nahi hua.`),
      );
    }
    if (res && res.noCustomer) return reply(t(`${order.id} has no customer account attached, so the portal cannot bill it. Nothing was placed.`, `${order.id} pe customer account nahi hai, portal bill nahi kar sakta. Kuch place nahi hua.`));
    if (res && res.nothingInStock) {
      store.log(this.key, `${order.id} approved by ${who} — nothing in stock, nothing placed`);
      // All of it is on order: the customer is offered the lot with its ETA.
      const offered = await this.offerEta(order, { skipped: res.skipped || order.lines, short: [] }, null);
      if (offered && offered.consentAsked) {
        order.status = 'eta-offered';
        order.approvedBy = who;
        store.save();
        return reply(
          t(
            `Nothing in ${order.id} is in stock, so nothing was placed now. Whoever placed it has been asked whether to get these ${offered.lines.length} part(s) on ETA; on their yes they are booked on the dealer portal as an advance order.`,
            `${order.id} mein abhi kuch stock mein nahi hai, isliye abhi kuch place nahi hua. Order lagane wale se poocha hai ki ye ${offered.lines.length} part ETA pe mangwane hain; unke haan pe dealer portal pe advance order book ho jayega.`,
          ),
        );
      }
      if (offered) {
        order.status = 'eta-offered';
        order.approvedBy = who;
        store.save();
        return reply(
          t(
            `Nothing in ${order.id} is in stock, so nothing was placed now. The customer has been asked to accept an ETA of ${advanceOrders.pretty(offered.etaDate)}; on their yes the parts are booked on the portal as an advance order.`,
            `${order.id} mein abhi kuch stock mein nahi hai, isliye abhi kuch place nahi hua. Customer se ${advanceOrders.pretty(offered.etaDate)} ki ETA ke liye poocha hai; unke haan pe portal pe advance order book ho jayega.`,
          ),
        );
      }
      return reply(t(`Nothing in ${order.id} is in stock now, so nothing was placed on the portal. It stays waiting — *OK ${order.id}* again once stock is in.`, `${order.id} mein abhi kuch stock mein nahi hai, isliye portal pe kuch place nahi hua. Stock aane pe dobara *OK ${order.id}* bhejiye.`));
    }

    order.approvedBy = who;
    store.save();
    const so = (res.placed || []).map((p) => p.soNumber).filter(Boolean).join(', ') || res.soNumber;
    const punched = (res.punchedLines || []).map((l) => `• ${l.partNo} × ${l.qty}`).join('\n');
    // Everything asked for and not punched (founder, 26 Sep: "customer knows
    // which parts order punched and which is not available"): lines with no
    // stock, the rest of short lines, and lines an agent's "only available"
    // took out of the cart before approval.
    const later = [
      ...(res.skipped || []).map((l) => `• ${l.partNo || l.item} × ${l.qty}`),
      ...(res.short || []).map((l) => `• ${l.partNo} × ${l.asked - l.punched} (only ${l.punched} in stock)`),
      ...(order.leftOut || []).map((x) => `• ${x}`),
    ];
    store.log(this.key, `${order.id} approved by ${who} — placed on the portal as ${so}`);
    approvalLog.record({ kind: 'order', id: order.id, event: 'approved', by: who, customer: (order.portalCustomer && order.portalCustomer.name) || null, detail: `portal order ${so}` });
    const pc = order.portalCustomer || {};
    const placedText = (tt, name) =>
      tt(
        `✅ ${name ? `${name} — y` : 'Y'}our order is placed — order no. ${so}.\n\n*Punched (${(res.punchedLines || []).length}):*\n${punched}${later.length ? `\n\n*Not available — could not be punched (${later.length}):*\n${later.join('\n')}` : ''}`,
        `✅ ${name ? `${name} — a` : 'A'}apka order place ho gaya — order no. ${so}.\n\n*Punch hue (${(res.punchedLines || []).length}):*\n${punched}${later.length ? `\n\n*Stock mein nahi — punch nahi ho paye (${later.length}):*\n${later.join('\n')}` : ''}`,
      );
    await tell(placedText(ct, order.requestedBy ? pc.name : null));
    // A salesman's order: the chat is the agent's, so the customer is told on
    // the phone on their account too (never on one of our own numbers).
    const custChat = this.customerChatOf(order);
    if (order.requestedBy && custChat) {
      const to = custChat.split('@')[0];
      try {
        await escalation.ensureWindow(this.transport, to, `Order ${so} placed — details follow`, so);
        const text = placedText(lang.for(custChat), pc.name);
        const id = await this.transport.sendToChat(custChat, text);
        this.recordOutgoing(custChat, id, text);
        store.log(this.key, `${order.id}: customer ${pc.name || ''} told on +${to}`);
      } catch (e) {
        store.log(this.key, `${order.id}: could not tell the customer on +${to}: ${String((e && e.message) || e).slice(0, 80)}`);
      }
    }
    // Parts on order: the customer is offered them with an ETA, and they are
    // booked in advance only on a yes.
    await this.offerEta(order, res, so);
    if (selfOk) {
      const mine = store.normPhone(m.from);
      const toldAlready = [order.chatId, custChat].filter(Boolean).some((c) => store.normPhone(String(c).split('@')[0].replace(/^sim-/, '')) === mine);
      if (toldAlready) return true;
    }
    return reply(t(`Placed — ${order.id} is portal order ${so}.\n${punched}`, `Place ho gaya — ${order.id} portal order ${so} hai.\n${punched}`));
  }


  // THE ORDER, IN FULL, TO THE CUSTOMER AND THE AGENT — their OK punches it
  // (founder, 7 Oct: "when you send for approval first send order detail with
  // customer/agent with (part no. part name, quantity everything) and when
  // customer/agent(of customer) reply ok then punch order and send him with
  // dealer portal order id"). -> how many of them it reached.
  async requestOrderConfirm(order, opts = {}) {
    const inStock = (l) => l.source !== 'unidentified' && l.source !== 'unknown' && l.source !== 'unavailable' && (Number(l.available) || 0) > 0;
    const pc = order.portalCustomer || {};
    const custName = pc.name || (order.customer && typeof order.customer === 'object' ? order.customer.name : order.customer) || '';
    const punchable = order.lines.filter(inStock);
    const left = order.lines.filter((l) => !inStock(l));
    const rs = (v) => '₹' + Math.round(Number(v) || 0).toLocaleString('en-IN');
    let total = 0;
    const rows = punchable.map((l, i) => {
      const qty = Math.min(Number(l.qty) || 0, Number(l.available) || 0);
      const rate = Number(l.rate) || Number(l.price) || Number(l.mrp) || 0;
      total += qty * rate;
      const name = String(l.name || l.partName || l.description || (l._raw && l._raw.part_name) || '').split('|').map((x) => x.trim()).filter(Boolean).slice(0, 2).join(', ');
      return `${i + 1}. ${l.partNo || l.item}${name ? ' — ' + name : ''} × ${qty}${rate ? ` @ ${rs(rate)} = ${rs(qty * rate)}` : ''}${qty < (Number(l.qty) || 0) ? ` (asked ${l.qty}, ${qty} in stock)` : ''}`;
    });
    const text = (tt) =>
      tt(
        [
          `🧾 *Please confirm your order — ${order.id}*`,
          custName ? `Customer: ${custName}` : null,
          opts.by ? `Placed by: ${opts.by}` : null,
          '',
          ...rows,
          '',
          `*Total: ${rs(total)}* (incl. GST)`,
          left.length ? `(${left.length} item(s) not in stock — not in this order)` : null,
          '',
          'If it is all correct, reply *OK* — the order is punched and you get the dealer portal order number. Reply *NO* to cancel it.',
        ]
          .filter((l) => l !== null)
          .join('\n'),
        [
          `🧾 *Order confirm kijiye — ${order.id}*`,
          custName ? `Customer: ${custName}` : null,
          opts.by ? `Lagaya: ${opts.by}` : null,
          '',
          ...rows,
          '',
          `*Total: ${rs(total)}* (GST sahit)`,
          left.length ? `(${left.length} item stock mein nahi — is order mein nahi)` : null,
          '',
          'Sab sahi hai to *OK* likhiye — order punch ho jayega aur dealer portal order number aapko milega. Nahi chahiye to *NO* likhiye.',
        ]
          .filter((l) => l !== null)
          .join('\n'),
      );
    if (!punchable.length) {
      store.log(this.key, `${order.id}: nothing in stock — not sent for confirmation`);
      return 0;
    }
    // Who: the chat it came from (the customer, or the agent who placed it)
    // and, for an agent's order, the customer on their own number.
    const targets = [];
    if (order.chatId) targets.push(order.chatId);
    const custChat = order.requestedBy || opts.by ? this.customerChatOf({ ...order, requestedBy: order.requestedBy || opts.by }) : null;
    if (custChat && !targets.includes(custChat)) targets.push(custChat);
    order.requestedBy = order.requestedBy || opts.by || null;
    const phones = [];
    const msgIds = {};
    let reached = 0;
    for (const chat of targets) {
      const phone = store.normPhone(String(chat).split('@')[0].replace(/^sim-/, ''));
      try {
        if (chat !== order.chatId) await escalation.ensureWindow(this.transport, phone, `Order ${order.id} — please confirm`, order.id).catch(() => {});
        const msg = text(lang.for(chat));
        const id = await this.transport.sendToChat(chat, msg);
        this.recordOutgoing(chat, id, msg);
        reached++;
        phones.push(phone);
        if (id) msgIds[phone] = id;
      } catch (e) {
        store.log(this.key, `${order.id}: could not send for confirmation to ${chat}: ${String((e && e.message) || e).slice(0, 80)}`);
      }
    }
    if (!reached) return 0;
    order.status = 'approval';
    order.approvalKind = 'self';
    order.approvalAskedAt = new Date().toISOString();
    order.selfConfirm = { phones, at: Date.now(), total: Math.round(total) };
    store.save();
    for (const ph of phones) orderConfirms.set(ph, { orderId: order.id, phones, at: Date.now(), msgId: msgIds[ph] || null });
    store.log(this.key, `${order.id} sent to ${phones.join(', ')} to confirm (${punchable.length} line(s), ${rs(total)})`);
    approvalLog.record({ kind: 'order', id: order.id, event: 'requested', by: opts.by ? opts.by + ' (sales team)' : 'customer', customer: custName, detail: `sent to the customer/agent to confirm: ${punchable.length} line(s)`, amount: Math.round(total) });
    return reached;
  }

  // Their OK punches it; their NO cancels it.
  async handleOrderSelfConfirm(m, reply, t) {
    const CONFIRM_FRESH_MS = 2 * 60 * 60 * 1000;
    const p = store.normPhone(m.from);
    const text = String(m.body || '').trim();
    if (!p || m.hasMedia || !text) return false;
    // The customer agent reads this answer itself (answer_order_check) for
    // those it decides for (core/agentic) — not this pattern.
    if (require('../core/agentic').customerDecides(m.from) && !this.isOperator(m)) return false;
    const conf = orderConfirms.get(p);
    if (!conf) return false;
    const order = store.orders().find((o) => o.id === conf.orderId);
    if (!order || order.status !== 'approval' || order.approvalKind !== 'self') {
      for (const ph of conf.phones || [p]) orderConfirms.delete(ph);
      return false;
    }
    // THE WHOLE MESSAGE IS THE ANSWER, or it is not one (7 Oct, QA: "ok 5 piece
    // aur add karo" punched the order as it stood, and "no 2nd wala hatao"
    // cancelled all of it). A yes or a no with only polite words around it
    // decides; anything more is a change or a question — it goes to the agent
    // and the order keeps waiting for a plain yes.
    const POLITE = '(?:\\s*(?:ji|sir|bhai|bhaiya|please|pls|plz|ok|hai|h|kar\\s*do|kardo|karo|do|now|abhi|👍|\u{1F64F}|[.!,]))*'; // folded hands, read only — never sent
    const said = text.replace(/\s+/g, ' ').trim();
    const YES_W = '(?:ok+|okay|haan|han|ha|haa|hn|yes|y|ji|confirm|confirmed|punch|kar\\s*do|kardo|laga\\s*do|lagado|sahi\\s*hai|sahi|theek\\s*hai|thik\\s*hai|done|👍)';
    const NO_W = '(?:no|nahi|nhi|nai|n|cancel|cancel\\s*kar\\s*do|mat\\s*karo|rehne\\s*do|nahi\\s*chahiye)';
    const yes = said.length <= 40 && new RegExp('^' + YES_W + '(?:\\s*' + YES_W + ')*' + POLITE + '$', 'iu').test(said);
    const no = said.length <= 40 && new RegExp('^' + NO_W + '(?:\\s*' + NO_W + ')*' + POLITE + '$', 'iu').test(said);
    if (!yes && !no) return false;
    // ONLY WHEN IT IS THE QUESTION ON SCREEN (8 Oct, live, Ronak: his "yes" to
    // "Ye do parts order mein add karne hain?" for Samrat Motors punched
    // ORD-1104 — Puneet Motors, asked 15 hours earlier; only the portal's
    // credit block stopped it). A bare yes or no decides a waiting order only
    // when the bot has said nothing in this chat since asking, and within
    // CONFIRM_FRESH_MS; a swipe-reply onto the confirmation always does.
    const swiped = Boolean(m.contextId && conf.msgId && m.contextId === conf.msgId);
    if (!swiped) {
      const since = Number(conf.at) || 0;
      const stale = Date.now() - since > CONFIRM_FRESH_MS;
      const saidSince = conversation.turns(m.chatId).some((x) => x.role === 'us' && x.at > since + 3000);
      if (stale || saidSince) {
        store.log(this.key, `${m.from}: "${said.slice(0, 20)}" not taken as the answer to ${order.id} — ${stale ? 'asked ' + Math.round((Date.now() - since) / 60000) + ' min ago' : 'other messages since'}`);
        return false;
      }
    }
    return this.answerOrderCheck(m, yes, reply, t);
  }

  // The order waiting for this number's check, or null (answer_order_check).
  orderCheckFor(phone) {
    const c = orderConfirms.get(store.normPhone(phone));
    return (c && c.orderId) || null;
  }

  // THE ANSWER TO "CHECK YOUR ORDER, REPLY OK" carried out: yes punches it
  // through the Sales Head path (decideOrder, selfBy), no cancels it. Reached
  // from the pattern above, or from the customer agent's answer_order_check.
  // -> what decideOrder / the cancel reply returns; false when no order is
  // waiting for this number's check.
  async answerOrderCheck(m, yes, reply, t) {
    const p = store.normPhone(m.from);
    const conf = orderConfirms.get(p);
    if (!conf) return false;
    const order = store.orders().find((o) => o.id === conf.orderId);
    if (!order || order.status !== 'approval' || order.approvalKind !== 'self') {
      for (const ph of conf.phones || [p]) orderConfirms.delete(ph);
      return false;
    }
    const no = !yes;
    for (const ph of conf.phones || [p]) orderConfirms.delete(ph);
    let who = null;
    try {
      who = require('../core/staffDirectory').whoIsSync(m.from).name || null;
    } catch (_) {
      who = null;
    }
    who = who || (order.portalCustomer && order.portalCustomer.name) || '+' + p;
    if (no) {
      order.status = 'cancelled';
      order.rejectedBy = who;
      store.save();
      approvalLog.record({ kind: 'order', id: order.id, event: 'rejected', by: who, customer: (order.portalCustomer && order.portalCustomer.name) || null, detail: 'not confirmed by the customer/agent' });
      for (const ph of conf.phones || []) {
        if (ph === p) continue;
        const chat = ph === store.normPhone(String(order.chatId || '').split('@')[0].replace(/^sim-/, '')) ? order.chatId : ph + '@cloud';
        await this.transport.sendToChat(chat, lang.for(chat)(`${order.id} was cancelled by ${who}.`, `${order.id} ${who} ne cancel kar diya.`)).catch(() => null);
      }
      store.log(this.key, `${order.id} cancelled by ${who} at the confirmation`);
      return reply(t(`Okay — ${order.id} is cancelled, nothing was punched.`, `Theek hai — ${order.id} cancel kar diya, kuch punch nahi hua.`));
    }
    store.log(this.key, `${order.id} confirmed by ${who} — punching`);
    return this.decideOrder(m, { yes: true, requestId: order.id }, reply, t, { selfBy: who });
  }

  // The customer's own chat for an order: the chat itself when they placed it,
  // the phone on their account when a salesman did (never one of our numbers).
  customerChatOf(order) {
    if (!order.requestedBy) return order.chatId || null;
    const pc = order.portalCustomer || {};
    const acct = String(pc.phone || (pc.raw && (pc.raw.phone || pc.raw.mobile)) || '').replace(/\D/g, '').slice(-10);
    const to = acct.length === 10 ? '91' + acct : null;
    if (!to || to === String(order.chatId || '').split('@')[0] || this.isOperator({ from: to })) return null;
    return to + '@cloud';
  }

  // Offer the parts that could not be punched to the customer, with their ETA
  // (core/advanceOrders). With no customer number on a salesman's order, the
  // salesman is asked instead. The salesman hears either way.
  // The salesman placing it from this chat, on the order, so the advance
  // order question and its answer stay with HIM — not the escalation number
  // (8 Oct: Shubham's order's ETA went to 70041 30460).
  markPlacedBy(order, m) {
    if (order.requestedBy || !salesOrder.isSalesPerson(m.from)) return;
    let name = null;
    try {
      name = require('../core/staffDirectory').whoIsSync(m.from).name || null;
    } catch (_) {
      name = null;
    }
    order.requestedBy = name || '+' + store.normPhone(m.from);
    order.chatId = order.chatId || m.chatId;
  }

  async offerEta(order, res, so, opts = {}) {
    // ONLY THE DEALER PORTAL (founder, 31 Oct: "sales bot from now only punch
    // advance order on dealer portal ... and never call procurehub bot"). The
    // parts not in stock are put to whoever placed the order; their yes books
    // the advance order on the portal. Nothing goes to ProcureHub / 30414.
    // WHO PLACED IT, when nothing was punched first (founder, 4 Dec, ORD-2273 Amit Kumar: nothing in stock, so no
    // draft and no punch stamped his number, and the advance order went on the shared sales login): the number of
    // the chat it came from, so the booking goes on that agent's own portal login (dealerPortal.punchIdentity).
    if (order && !order.punchedBy && /^\d{10,13}@cloud$/.test(String(order.chatId || ''))) {
      order.punchedBy = String(order.chatId).split('@')[0];
      require('../core/salesAgents').stampOrder(order);
      store.save();
    }
    if (opts.consented || (order.chatId && config.advanceAskFirst)) {
      // ASKED FIRST, SEPARATELY (founder, 10 Oct: "bot always ask for eta
      // order to agent/customer sepratly"). Their yes (answerEtaConsent)
      // books it; opts.consented skips the question.
      if (!opts.consented && order.chatId) {
        const lines = advanceOrders.notPunched(order, res);
        if (!lines.length) return null;
        const rec = require('../core/etaConsent').open(order.chatId, { order, res, so, customerChat: this.customerChatOf(order), lines });
        const q = require('../core/etaConsent').text(rec, lang.for(order.chatId));
        const ask = async () => {
          try {
            // THE DRAFT ADVANCE ORDER WITH THE QUESTION (founder, 29 Oct: "make
            // draft of advance order before punching"): the parts, qty, rate
            // and ETA as they would be booked; their "haan" books it.
            const { lines: eta, etaDate } = await advanceOrders.withEta(lines).catch(() => ({ lines, etaDate: null }));
            await advanceOrders.sendPdf(this, order.chatId, { ref: order.id, customer: (order.portalCustomer && order.portalCustomer.name) || null, by: order.requestedBy || null, lines: eta, etaDate, draft: true });
            const id = await this.transport.sendToChat(order.chatId, q);
            this.recordOutgoing(order.chatId, id, q);
            store.log(this.key, `${order.id}: asked ${order.chatId} whether to order ${lines.length} part(s) on ETA`);
          } catch (e) {
            store.log(this.key, `${order.id}: ETA question not sent: ${String((e && e.message) || e).slice(0, 80)}`);
          }
        };
        // During an agent's turn: after its reply, as its own message (13 Oct).
        if (opts.afterReply) this.afterReply(order.chatId, ask);
        else await ask();
        return { consentAsked: true, lines };
      }
      // THEIR YES BOOKS IT (founder, 13 Oct: "if he want to punch order then
      // tell us again for confirmation and then punch advance order"): an
      // ORDER's missing parts go on the portal as an advance order straight
      // away, at the portal's ETA (or the standard days) — no vendor round.
      return this.bookAdvanceNow(order, res, so, opts.customerChat !== undefined ? opts.customerChat : this.customerChatOf(order));
    }
    // OFF FOR NOW (founder, 29 Sep: "for now dont escalate eta to customer and
    // prateek sir"): no ETA offer to the customer, no note to whoever placed
    // the order. ETA_OFFERS=true turns it back on.
    if (!config.etaOffers) {
      store.log(this.key, `${order.id}: ETA offer skipped (ETA_OFFERS is off)`);
      return null;
    }
    const custChat = this.customerChatOf(order);
    const to = custChat || order.chatId;
    if (!to) return null;
    try {
      const o = await advanceOrders.offer(this, {
        order,
        res,
        soNumber: so,
        to,
        customerName: (order.portalCustomer && order.portalCustomer.name) || null,
        agentChat: order.requestedBy ? order.chatId : null,
        agentName: order.requestedBy || null,
      });
      if (o && order.requestedBy && custChat) {
        const at = lang.for(order.chatId);
        const text = at(
          `ℹ️ ${o.lines.length} part(s) of ${order.id} are on order. ${o.customerName || 'The customer'} has been asked to accept the ETA (${advanceOrders.pretty(o.etaDate)}); on their yes they are booked as an advance order and you will be told.`,
          `ℹ️ ${order.id} ke ${o.lines.length} part on order hain. ${o.customerName || 'Customer'} se ETA (${advanceOrders.pretty(o.etaDate)}) ke liye poocha hai; unke haan pe advance order book hoga aur aapko bata denge.`,
        );
        const id = await this.transport.sendToChat(order.chatId, text);
        this.recordOutgoing(order.chatId, id, text);
      }
      return o;
    } catch (e) {
      store.log(this.key, `${order.id}: ETA offer failed: ${String((e && e.message) || e).slice(0, 120)}`);
      return null;
    }
  }

  // THE ADVANCE ORDER, PUNCHED NOW for an order's parts not in stock, after
  // the "haan" to the ETA question. The same booking an accepted ETA offer
  // makes (etaOfferAnswered): the portal, the approval log, the Sales Heads;
  // the customer hears it on their own number when an agent placed it.
  //   -> { booked, orderNo, offer } | { bookingFailed, offer } | null
  async bookAdvanceNow(order, res, so, customerChat = null) {
    const lines = advanceOrders.notPunched(order, res);
    if (!lines.length || !order.chatId) return null;
    const { lines: eta, etaDate } = await advanceOrders.withEta(lines);
    const o = {
      id: order.id,
      orderId: order.id,
      soNumber: so || null,
      ctx: order.portalCustomer || null,
      actorUserId: order.actorUserId || null,
      punchedBy: order.punchedBy || null,
      startedBy: order.startedBy || null,
      customerName: (order.portalCustomer && order.portalCustomer.name) || null,
      lines: eta,
      etaDate,
      askedAt: Date.now(),
      agentChat: null,
      agentName: order.requestedBy || null,
      to: order.chatId,
    };
    advanceOrders._offers.set(order.chatId, o);
    const r = await this.etaOfferAnswered(order.chatId, true);
    if (r && r.booked && customerChat && customerChat !== order.chatId) {
      try {
        const text = advanceOrders.bookedText(o, r.orderNo, lang.for(customerChat));
        await require('../core/escalation').ensureWindow(this.transport, String(customerChat).split('@')[0], 'Advance order booked', o.customerName || 'Order').catch(() => {});
        const id = await this.transport.sendToChat(customerChat, text);
        this.recordOutgoing(customerChat, id, text);
        await advanceOrders.sendPdf(this, customerChat, { orderNo: r.orderNo, ref: order.id, customer: o.customerName, by: o.agentName, lines: o.lines, etaDate: o.etaDate });
      } catch (e) {
        store.log(this.key, `${order.id}: advance order booked, the customer not told: ` + String((e && e.message) || e).slice(0, 80));
      }
    }
    return r && (r.booked || r.bookingFailed) ? r : null;
  }

  // THE CUSTOMER'S ANSWER TO AN ETA OFFER, acted on - shared by the agent's
  // eta_offer tool (agent/tools/advance) and the fixed yes/no path below.
  // Returns FACTS; whoever talks to the customer words them.
  //   -> { none } | { declined, offer } | { booked, orderNo, offer } | { bookingFailed, offer }
  // AN ADVANCE ORDER BELOW OUR COST (founder, 29 Oct, ORD-1484): the portal
  // refused the booking LOSS_BILLING_DETECTED. It goes the way a normal
  // order's loss does (requestOrderApproval -> core/lossPortal): the portal's
  // approval request with the advance order attached, Prateek Sir told, the
  // agent told which parts; once approved, the order the portal created is
  // found and its number sent. Kept as its own order, "<ORD>-ADV", so the
  // first order's own record is not touched. A customer is never told of the
  // loss: only an agent's chat goes on it. -> the order, or null
  async advanceLoss(adv, err) {
    const lossPortal = require('../core/lossPortal');
    const id = `${adv.orderId}-ADV`;
    const isAgent = (c) => Boolean(c) && salesOrder.isSalesPerson(String(c).split('@')[0]);
    let order = store.orders().find((x) => x.id === id && ['approval', 'lossPortal', 'lossQueued'].includes(x.status));
    if (!order) {
      const ctx = adv.ctx || {};
      order = {
        id,
        // The agent who placed it hears it and gets its PDF: his chat, else his own number.
        chatId: isAgent(adv.agentChat) ? adv.agentChat : isAgent(adv.to) ? adv.to : isAgent(adv.punchedBy) ? store.normPhone(adv.punchedBy) + '@cloud' : null,
        status: 'approval',
        approvalKind: 'loss',
        createdAt: new Date().toISOString(),
        portalCustomer: ctx.buyerId ? { ...ctx, name: ctx.name || adv.customerName || null } : null,
        actorUserId: adv.actorUserId || null,
        punchedBy: adv.punchedBy || null,
        startedBy: adv.startedBy || null,
        // Every line counts as "to punch" (available = qty): the portal books
        // an advance order for parts nobody holds.
        lines: (adv.lines || []).map((l) => ({ ...l, partNo: l.partNo || l.item, qty: Number(l.qty) || 1, rate: l.price != null ? Number(l.price) : l.rate, available: Number(l.qty) || 1, source: 'advance' })),
        advance: { of: adv.orderId, etaDate: adv.etaDate || null, remarks: adv.remarks || null, customerChat: isAgent(adv.to) ? null : adv.to || null },
      };
      if (!order.portalCustomer) return null;
      store.orders().push(order);
      store.save();
    }
    const loss = lossPortal.lossFromRefusal(order, err) || { lines: [], total: 0 };
    const sent = await this.requestOrderApproval(order, { loss, refusal: err, ...(adv.agentName ? { by: adv.agentName } : {}) });
    store.log(this.key, `${adv.orderId}: advance order below cost — ${id} ${sent ? 'sent for loss billing approval' : 'not sent for loss billing approval'} (${order.status})`);
    if (!sent && order.status === 'approval') {
      // Not sent (credit control, say): no order left waiting; the Sales Heads book it by hand as before.
      const all = store.orders();
      const i = all.indexOf(order);
      if (i >= 0) all.splice(i, 1);
      store.save();
    }
    return sent ? order : null;
  }

  // TODAY'S ADVANCE ORDERS THAT WENT IN LOSS BILLING, SENT AGAIN (founder,
  // 29 Oct: "resend all the advance order of today which goes in loss
  // billing"). Before advanceLoss they were refused and left to be booked by
  // hand. Their ETA offer / purchase ETA still stands (a refused booking never
  // closed it), so each is booked again the way a yes books it now: placed if
  // the portal takes it, else its loss-approval request. Once per day given,
  // after a start. -> how many were sent again
  async resendAdvanceLoss(day) {
    if (!day) return 0;
    const st = store.load();
    if ((st.advanceLossResent || []).includes(day)) return 0;
    const ymd = (at) => new Date(at).toLocaleDateString('en-CA', { timeZone: config.tz || 'Asia/Kolkata' });
    const refused = approvalLog
      .between('2000-01-01', '2100-01-01')
      .filter((e) => e.kind === 'advance' && e.event === 'booking failed' && /loss billing|LOSS_BILLING/i.test(String(e.detail || '')) && ymd(e.at) === day);
    const ids = [...new Set(refused.map((e) => String(e.id)))];
    st.advanceLossResent = [...(st.advanceLossResent || []), day];
    store.save();
    const done = [];
    for (const id of ids) {
      // Already sent the new way, booked, or answered since: nothing to do.
      if (store.orders().some((o) => o.id === id + '-ADV')) continue;
      let r = null;
      const offerChat = [...advanceOrders._offers.entries()].find(([, o]) => o && o.orderId === id);
      try {
        if (offerChat) {
          r = await this.etaOfferAnswered(offerChat[0], true);
          done.push(`${id}: ${r.booked ? 'booked, advance order ' + r.orderNo : r.lossBilling ? 'sent for loss billing approval (' + r.lossOrderId + ')' : r.bookingFailed ? 'refused again — book by hand' : 'offer no longer open'}`);
        } else {
          done.push(`${id}: its ETA offer is no longer open — book by hand`);
        }
      } catch (e) {
        done.push(`${id}: not sent again (${String((e && e.message) || e).slice(0, 80)})`);
      }
    }
    store.log(this.key, `advance orders refused for loss billing on ${day}: ${ids.length} — ${done.join('; ') || 'none'}`);
    if (ids.length) await this.toApprovers(`🔁 Advance orders refused for loss billing today (${day}), sent again:\n${done.map((x) => '• ' + x).join('\n')}`).catch(() => {});
    return done.length;
  }

  async etaOfferAnswered(chatId, yes) {
    const o = advanceOrders.pending(chatId);
    if (!o) return { none: true };
    const tellAgent = async (en, hi) => {
      if (!o.agentChat || o.agentChat === chatId) return;
      try {
        const text = lang.for(o.agentChat)(en, hi);
        const id = await this.transport.sendToChat(o.agentChat, text);
        this.recordOutgoing(o.agentChat, id, text);
      } catch (_) {
        /* the customer's answer stands either way */
      }
    };
    if (!yes) {
      advanceOrders.decline(chatId);
      await tellAgent(`${o.customerName || 'The customer'} said NO to the ETA for ${o.orderId} — nothing booked.`, `${o.customerName || 'Customer'} ne ${o.orderId} ki ETA ke liye NA kaha — kuch book nahi hua.`);
      return { declined: true, offer: o };
    }
    let done;
    try {
      done = await advanceOrders.accept(this, chatId);
    } catch (e) {
      const why = String((e && e.message) || e).slice(0, 200);
      // BELOW OUR COST: the loss-approval request, as a normal order's punch
      // makes it (founder, 29 Oct, ORD-1484: "it never come in loss billing
      // req for that advance order") — not "book it by hand".
      if (e && e.code === 'LOSS_BILLING_DETECTED') {
        const loss = await this.advanceLoss(o, e).catch((x) => (store.log(this.key, `${o.orderId}: advance loss request not made: ` + String((x && x.message) || x).slice(0, 120)), null));
        if (loss) {
          advanceOrders._offers.delete(chatId);
          approvalLog.record({ kind: 'advance', id: o.orderId, event: 'loss billing', by: o.agentName || o.customerName || null, customer: o.customerName || null, detail: `below cost — ${loss.id} sent for loss billing approval` });
          return { bookingFailed: true, lossBilling: true, lossOrderId: loss.id, offer: o };
        }
      }
      // THE PORTAL'S OWN REASON, IN PLAIN WORDS (founder, 29 Oct, live, ORD-1498,
      // Shubham Singh / M/S BHAVNA SPARE PARTS: a Rs 39,391 advance order with
      // Rs 36,081 of credit free was refused on the credit limit, and he heard
      // only "portal ne nahi liya — Sales Head haath se book karenge").
      const cc = (() => {
        const d = e && e.body && (e.body.detail !== undefined ? e.body.detail : e.body);
        return (d && (d.credit_control || d.creditControl)) || null;
      })();
      const plain = cc ? require('../core/creditBlock').explain(cc) : [];
      const reason = plain.length ? plain.join(' ') : require('../core/portalWhy').portalWhy(e).en;
      store.log(this.key, `${o.orderId}: advance order refused by the portal: ${why}${cc ? ' — credit: ' + JSON.stringify({ reasons: cc.block_reasons, policy: cc.credit_policy, limit: cc.credit_limit, free: cc.available_credit_after_pdc, order: cc.current_order_amount, advanceShort: cc.advance_shortfall }) : ''}`);
      // On the dashboard's Advance orders tab as refused (16 Oct: they were missing).
      approvalLog.record({ kind: 'advance', id: o.orderId, event: 'booking failed', by: o.agentName || o.customerName || null, customer: o.customerName || null, detail: reason });
      await this.toApprovers(`⚠️ Advance order for ${o.customerName || chatId} (${o.orderId}) — the customer accepted ETA ${advanceOrders.pretty(o.etaDate)}, but the portal refused it: ${reason}\nParts:\n${o.lines.map((l) => `• ${l.partNo} × ${l.qty}`).join('\n')}\n${cc ? 'Nothing is booked until that is cleared.' : 'Please book it on the portal by hand.'}`).catch(() => {});
      return { bookingFailed: true, offer: o, why: reason, credit: Boolean(cc) };
    }
    if (!done) return { none: true };
    await tellAgent(
      `✅ ${o.customerName || 'The customer'} accepted the ETA — ${o.lines.length} part(s) of ${o.orderId} booked as advance order ${advanceOrders.soLabel(done.soNumber)} (expected ${advanceOrders.pretty(o.etaDate)}).`,
      `✅ ${o.customerName || 'Customer'} ne ETA maan li — ${o.orderId} ke ${o.lines.length} part advance order ${advanceOrders.soLabel(done.soNumber)} mein book (${advanceOrders.pretty(o.etaDate)} tak).`,
    );
    // Split by the portal into two orders: each with its own parts (live, 1 Dec, 4771 + 4772).
    const splitA = require('../integrations/dealerPortal').splitOf(done.soNumber);
    const whatA = splitA
      ? splitA.map((s) => `*${advanceOrders.soLabel(s.orderNo)}*\n${s.parts.map((p) => `• ${p.partNo} × ${p.qty}`).join('\n')}`).join('\n')
      : o.lines.map((l) => `• ${l.partNo} × ${l.qty}`).join('\n');
    await this.toApprovers(`📦 *Advance order* ${splitA ? splitA.map((s) => s.orderNo).join(' + ') : advanceOrders.soLabel(done.soNumber)} — ${o.customerName || chatId} accepted ETA ${advanceOrders.pretty(o.etaDate)} for ${o.orderId}:\n${whatA}`).catch(() => {});
    return { booked: true, orderNo: done.soNumber, offer: o };
  }

  // THE ANSWER TO "ETA ORDER?" (core/etaConsent), read by the model against
  // the question; anything that is not a yes or a no goes on as usual and
  // the question stands. A yes books the advance order on the portal.
  async answerEtaConsent(m, reply, t) {
    if (m && m._resumed) return false; // a message that waited for our person answers no question of ours
    if (m.isGroup) return false;
    const ec = require('../core/etaConsent');
    const rec = ec.get(m.chatId);
    if (!rec || captionOnly(m)) return false;
    const said = String(m.body || '').trim();
    if (!said || said.split(/\s+/).length > 12) return false;
    if (!aboutOurQuestion(m, (x) => x.includes(rec.orderId) && /order\?/i.test(x))) return false;
    if (askedSince(m, rec.at, (x) => /advance/i.test(x) && /\?/.test(x))) return false;
    const read = await replyReader
      .readFormReply({ flow: 'ordering out-of-stock parts on ETA', step: ADVANCE_YESNO, question: ec.text(rec, t), reply: said, phone: store.normPhone(m.from) })
      .catch(() => null);
    // No model behind the bot, or it could not read this one (timed out): the same plain yes/no reading an ETA offer
    // uses (founder, 18 Nov; live, Shubham Maurya: "haan" to ORD-1960's advance order — the model timed out, the yes
    // was dropped, and the assistant said the parts could not be ordered).
    const v = !read ? advanceOrders.readReply(said, m.buttonId) : read.intent === 'answer' ? String(read.value).toLowerCase() : read.intent === 'quit' ? 'no' : null;
    // A REPLY TO THE QUESTION THAT IS NEITHER YES NOR NO IS ASKED BACK, ONCE (founder, 7 Dec; live, Nirmal, ORD-2422:
    // his "Ok" to "advance order mein book kar dun?" was read as unclear and went on to the assistant, which said the
    // cart was empty; his next "Ha" no longer counted as the answer, and the advance order was never booked). The
    // question goes again, short, as the newest thing on his screen, so his next yes or no answers it.
    if (v !== 'yes' && v !== 'no' && read && read.intent === 'unclear' && !rec.askedAgain) {
      ec.askedAgain(m.chatId);
      store.log(this.key, `${rec.orderId}: "${said.slice(0, 40)}" is not a clear yes or no — the advance order question asked again`);
      return reply(ec.again(rec, t));
    }
    if (v !== 'yes' && v !== 'no') return false;
    ec.close(m.chatId);
    if (v === 'no') {
      store.log(this.key, `${rec.orderId}: ETA order declined by ${m.from}`);
      return reply(t('OK — no ETA order for these parts.', 'Theek hai — in parts ka ETA order nahi karenge.'));
    }
    const order = store.orders().find((o) => o.id === rec.orderId);
    if (!order) return reply(t(`${rec.orderId} is no longer here — please send the parts again.`, `${rec.orderId} ab nahi mila — parts dobara bhej dijiye.`));
    const a = await this.offerEta(order, rec.res, rec.so, { consented: true, customerChat: rec.customerChat });
    store.log(this.key, `${rec.orderId}: ETA order agreed by ${m.from} — ${a && a.booked ? 'advance order ' + a.orderNo : a && a.bookingFailed ? 'portal refused' : 'not booked'}`);
    return this.advanceBookedReply(m, rec.orderId, a, reply, t);
  }

  // What a "haan" to an advance order booked on the portal is answered with.
  advanceBookedReply(m, refId, a, reply, t) {
    if (a && a.booked) {
      this.afterReply(m.chatId, () => advanceOrders.sendPdf(this, m.chatId, { orderNo: a.orderNo, ref: refId, customer: a.offer.customerName, by: a.offer.agentName, lines: a.offer.lines, etaDate: a.offer.etaDate }));
      return reply(advanceOrders.bookedText(a.offer, a.orderNo, t));
    }
    const toCustomer = !require('../core/teamNames').isOurs(m.chatId);
    if (a && a.lossBilling && toCustomer) return reply(t('Thank you, your advance order is received. It goes through one final check with our team, and the order number comes here as soon as it is booked.', 'Shukriya, aapka advance order mil gaya hai. Hamari team ek final check kar rahi hai — book hote hi order number yahin aayega.'));
    if (a && a.lossBilling) return reply(t(`The advance order sells below our cost, so it has gone for loss billing approval (${a.lossOrderId}) — the parts follow in a separate message; the order number comes here once it is approved.`, `Advance order cost se kam pe hai, isliye loss billing approval ke liye bhej diya (${a.lossOrderId}) — parts alag message mein; approve hote hi order number yahin aayega.`));
    // A customer never hears of the portal or its credit control (founder, 15 Oct).
    if (a && a.bookingFailed && (toCustomer || !salesOrder.isSalesPerson(m.from))) return reply(t('Your advance order could not be booked just now — our team will call you about it.', 'Aapka advance order abhi book nahi ho paya — hamari team aapse is baare mein baat karegi.'));
    if (a && a.bookingFailed && a.credit)
      return reply(t(`❌ Advance order not booked — the Dealer Portal refused it on credit control: ${a.why} Nothing is booked; the Sales Head has been told.`, `❌ Advance order book nahi hua — Dealer Portal ne credit control pe roka: ${a.why} Kuch book nahi hua; Sales Head ko bata diya hai.`));
    if (a && a.bookingFailed) return reply(t(`The portal did not take the advance order just now${a.why ? ' (' + a.why + ')' : ''} — the Sales Head has the parts and will book it by hand.`, `Portal ne abhi advance order nahi liya${a.why ? ' (' + a.why + ')' : ''} — Sales Head ko parts bhej diye hain, wo haath se book karenge.`));
    return reply(t('Sorry — the advance order could not be booked just now. The Sales Head has been told.', 'Maaf kijiye — advance order abhi book nahi ho paya. Sales Head ko bata diya hai.'));
  }

  // THE SALES AGENT'S PICKS (core/agentPick): "1a 2b 3 16510M65L10 4 no 5
  // pata nahi". Their parts go in the cart and are learned; "pata nahi" goes
  // on to Prateek Sir. A list (take_list) then sends its complete list; a
  // single question shows the cart. Anything that is not an answer list goes
  // on as usual and the question stands.
  async answerAgentPick(m, reply, t) {
    if (m && m._resumed) return false; // a message that waited for our person answers no question of ours
    if (m.isGroup) return false;
    const agentPick = require('../core/agentPick');
    if (!agentPick.get(m.chatId)) return false;
    // AN OPEN ACCOUNT FORM OR DISCOUNT SETUP COMES FIRST (16 Oct, live: Ronak's
    // PIN "110026" for Bhupendra Motors was read as a pick for Gautam Moters'
    // parts list from three hours before, and the form stalled). The list
    // stays open and is answered once the form is done.
    if (customerCreate.pending(m.chatId) || discountSetup.pending(m.chatId)) return false;
    const r = agentPick.answer(m.chatId, m.body);
    if (!r) return false;
    if (!r.done) return reply(r.next || t(`Noted. Still waiting for: ${r.left.join(', ')}.`, `Noted. Abhi baaki: ${r.left.join(', ')}.`));
    const rec = r.rec;
    const phone = rec.phone || store.normPhone(m.from);
    let who = null;
    try {
      who = require('../core/staffDirectory').whoIsSync(m.from).name || null;
    } catch (_) {
      who = null;
    }
    agentPick.learn(r.picked, who || m.from);
    const customer = rec.customer || salesOrder.activeCustomer(m.chatId);
    const cfg = { configurable: { bot: this, chatId: m.chatId, phone, customer } };
    const listJob = require('../core/listJob');
    // A CUSTOMER'S OWN CHOICES (founder, 15 Oct: the rule before 12 Oct, for
    // lists too): what they could not choose goes on to Prateek Sir; the list
    // waits for him too, and comes complete once everything is settled.
    if (rec.forCustomer) {
      if (r.toPrateek.length) await listJob.toPrateek(this, m.chatId, r.toPrateek.map((it) => ({ item: it.item, qty: it.qty, options: it.options })));
      const done = rec.items.filter((it) => !r.toPrateek.some((x) => x.item === it.item));
      const answers = {};
      for (const p of r.picked) answers[p.item] = p.partNo;
      for (const n of r.notNeeded) answers[n.item] = 'not available';
      const out = await listJob.finish({ bot: this, chatId: m.chatId, phone, items: done.map((it) => it.item), answers, part: 'pick' });
      if (out && out.waiting) return reply(`Noted ji${r.picked.length ? ` — ${r.picked.length} part cart mein add kar diye` : ''}. Baaki parts confirm hote hi poori list yahin bhej dunga.`);
      return true;
    }
    // Nothing left for Prateek Sir, and it was a list: the complete list, by
    // the list's own finish (his parts, its quantities, "not available").
    if (rec.source === 'list' && !r.toPrateek.length) {
      const answers = {};
      for (const p of r.picked) answers[p.item] = p.partNo;
      for (const n of r.notNeeded) answers[n.item] = 'not available';
      await listJob.finish({ bot: this, chatId: m.chatId, phone, items: rec.items.map((it) => it.item), answers });
      return true;
    }
    if (r.picked.length && customer) {
      await require('../agent/tools/orders').addToOrder.invoke({ items: r.picked.map((p) => ({ partNumber: p.partNo, qty: p.qty })), confirmed: true }, cfg).catch((e) => store.log(this.key, 'agent picks not added: ' + String((e && e.message) || e).slice(0, 80)));
    }
    if (r.toPrateek.length) {
      await require('../agent/staff')._askPrateek
        .invoke({ items: r.toPrateek.map((it) => ({ item: it.item, qty: it.qty, options: it.options })), fromList: rec.source === 'list', toPrateek: true, whatYouTried: 'the sales agent did not know either' }, cfg)
        .catch((e) => store.log(this.key, 'pata nahi -> Prateek Sir failed: ' + String((e && e.message) || e).slice(0, 80)));
      return reply(
        t(
          `Noted${r.picked.length ? ` — ${r.picked.length} added to the cart` : ''}. ${r.toPrateek.length} sent to Prateek Sir; ${rec.source === 'list' ? 'the complete list comes here once he answers.' : 'his answer comes here.'}`,
          `Noted${r.picked.length ? ` — ${r.picked.length} cart mein add kar diye` : ''}. ${r.toPrateek.length} Prateek Sir ko bhej diye; ${rec.source === 'list' ? 'unke jawab ke baad poori list yahin aayegi.' : 'unka jawab yahin aayega.'}`,
        ),
      );
    }
    if (!customer) return reply(t('Noted — choose the customer first and I will add these.', 'Noted — pehle customer chun lijiye, phir ye add kar dunga.'));
    return reply(listJob.fullList(m.chatId, customer, { notAvailable: r.notNeeded.map((n) => n.item), title: 'Cart' }));
  }

  // THE ANSWER TO "ADVANCE ORDER BOOK KARUN?" after an inquiry
  // (core/etaInquiry): a yes books it on the dealer portal; anything that is
  // not a yes or a no goes on as usual and the question stands.
  async answerEtaInquiry(m, reply, t) {
    if (m && m._resumed) return false; // a message that waited for our person answers no question of ours
    const ei = require('../core/etaInquiry');
    const rec = ei.get(m.chatId);
    if (!rec || captionOnly(m)) return false;
    // In a group: only from whoever asked, within two hours. A "haan" between
    // other people there is not a yes to book anything.
    if (m.isGroup && !(rec.asker && store.normPhone(m.from) === rec.asker && Date.now() - rec.at < 2 * 60 * 60 * 1000)) return false;
    const said = String(m.body || '').trim();
    if (!said || said.split(/\s+/).length > 12) return false;
    if (askedSince(m, rec.at, (x) => /advance/i.test(x) && /\?/.test(x))) return false;
    const read = await replyReader
      .readFormReply({ flow: 'booking out-of-stock parts as an advance order', step: ADVANCE_YESNO, question: ei.text(rec, t), reply: said, phone: store.normPhone(m.from) })
      .catch(() => null);
    // The model could not read it (timed out, 18 Nov): the plain yes / no reading, as for the advance order after a punch.
    const v = !read ? advanceOrders.readReply(said, m.buttonId) : read.intent === 'answer' ? String(read.value).toLowerCase() : read.intent === 'quit' ? 'no' : null;
    if (v !== 'yes' && v !== 'no') return false;
    if (v === 'no') {
      ei.close(m.chatId);
      store.log(this.key, `${rec.id}: advance order declined by ${m.from}`);
      return reply(t('OK — no advance order for these.', 'Theek hai — inka advance order nahi karenge.'));
    }
    let a = null;
    try {
      a = await ei.accept(this, m.chatId);
    } catch (e) {
      store.log(this.key, `${rec.id}: advance order not booked: ` + String((e && e.message) || e).slice(0, 120));
    }
    store.log(this.key, `${rec.id}: advance order agreed by ${m.from} — ${a && a.booked ? 'advance order ' + a.orderNo : a && a.bookingFailed ? 'portal refused' : 'not booked'}`);
    return this.advanceBookedReply(m, rec.id, a, reply, t);
  }


  // A plain yes/no to a standing ETA offer, answered without the agent: for
  // a salesman asked on the customer's behalf (staff never reach the agent),
  // and for a customer while the agent cannot run. A customer's reply
  // otherwise goes to the agent, which calls eta_offer itself. true when it
  // was one.
  // "SIRF 3 HAIN — 3 KA BOOK KARUN?" (core/vendorShort): the agent's yes/no, read by the model like the advance offer.
  async answerVendorShort(m, reply, t) {
    if (m && m._resumed) return false; // a message that waited for our person answers no question of ours
    const vs = require('../core/vendorShort');
    const order = vs.pending(m.chatId);
    if (!order || captionOnly(m)) return false;
    const said = String(m.body || '').trim();
    if (!said || said.split(/s+/).length > 12) return false;
    const yn = await replyReader.readYesNo({ question: vs.question(order, order.vendorShort), reply: said, options: { yes: 'book only what the supplier has', no: 'do not book it' }, phone: store.normPhone(m.from) });
    if (yn !== 'yes' && yn !== 'no') return false;
    return reply(vs.answer(this, order, yn === 'yes'));
  }

  async answerEtaOffer(m, reply, t) {
    if (m && m._resumed) return false; // a message that waited for our person answers no question of ours
    const o = advanceOrders.pending(m.chatId);
    if (!o || captionOnly(m)) return false;
    if (!this.isOperator(m) && agent.enabled()) return false;
    if (!m.buttonId && !aboutOurQuestion(m, (x) => o.lines.every((l) => x.includes(l.partNo)) && /ETA/.test(x))) return false;
    const said = String(m.body || '').trim();
    // Gemini reads a typed reply against the offer (founder, 29 Sep); the
    // patterns only when there is no model. Anything else goes on to be
    // answered, and the offer stands.
    let answer = null;
    // (Not for a long message: this runs on every message while an offer is
    // open, and a paragraph is not a reply to it.)
    const read = m.buttonId || !said || said.split(/\s+/).length > 12
      ? null
      : await replyReader.readFormReply({
          flow: 'an offer to book out-of-stock parts in advance',
          step: ADVANCE_YESNO,
          question: advanceOrders.offerText(o, t),
          reply: said,
          phone: store.normPhone(m.from),
        });
    if (read) {
      if (read.intent === 'unclear' && read.say) return reply(read.say);
      if (read.intent === 'quit') answer = 'no';
      else if (read.intent === 'answer' && ['yes', 'no'].includes(String(read.value).toLowerCase())) answer = String(read.value).toLowerCase();
    } else {
      answer = advanceOrders.readReply(said, m.buttonId);
    }
    if (!answer) return false;
    const r = await this.etaOfferAnswered(m.chatId, answer === 'yes');
    if (r.none) return false;
    if (r.declined) return reply(t('No problem — nothing has been booked. Just message us whenever you need them.', 'Koi baat nahi — kuch book nahi kiya. Jab zaroorat ho, bas message kar dijiye.'));
    if (r.bookingFailed) return reply(t('Thank you! Our team is booking these for you and will confirm shortly.', 'Shukriya! Hamari team inhe aapke liye book kar rahi hai, thodi der mein confirm karenge.'));
    this.afterReply(m.chatId, () => advanceOrders.sendPdf(this, m.chatId, { orderNo: r.orderNo, ref: o.orderId, customer: o.customerName, by: o.agentName, lines: o.lines, etaDate: o.etaDate }));
    return reply(advanceOrders.bookedText(o, r.orderNo, t));
  }

  whereWeAre(m, t, { unclear = false } = {}) {
    const sorry = unclear ? t("Sorry, didn't get that. ", 'Samajh nahi paya sir. ') : '';
    // A question we asked and are still waiting on comes first: "1." after
    // "Kaunsi gaadi?" is answered by asking it again, not by "nothing pending".
    const cl = clarify.get(m.chatId);
    const clAsked = cl && require('../core/chatState').slot('clarify.lastAsked').get(m.chatId);
    if (cl && clAsked && clAsked.text) {
      return sorry + t(`${cl.base} - ${clAsked.text}`, `${cl.base} - ${clAsked.text}`);
    }
    // The sales desk - salesmen and admins - builds no cart until a customer
    // is picked, so "how many?" leads nowhere. Say what does.
    if (salesOrder.isSalesPerson(m.from) && this.inquiryOnly(m.from, m.chatId)) {
      return (
        sorry +
        t(
          salesOrder.mobileOnly()
            ? "To place an order, pick the customer first: send the customer's 10-digit mobile number."
            : "To place an order, pick the customer first: send the customer's phone number or GST number (or \"Kalra Motors ka SO bana do\").",
          salesOrder.mobileOnly()
            ? 'Order ke liye pehle customer chuniye: customer ka 10 digit mobile number bhejiye.'
            : 'Order ke liye pehle customer chuniye: customer ka phone number ya GST number bhejiye (ya "Kalra Motors ka SO bana do").',
        )
      );
    }
    // "Kitni quantity chahiye?" is over once those parts are in the cart with
    // a quantity. 26 Sep, live: it was asked again after "72321M76M01 2pcs,
    // 71822M75L00 4 pcs" had gone into the draft, on every stray message.
    const waitingQty = askQty.get(m.chatId);
    const inCart = orders.findDraft(m.chatId);
    const norm = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (
      waitingQty &&
      waitingQty.items &&
      inCart &&
      inCart.lines.length &&
      waitingQty.items.every((i) => inCart.lines.some((l) => norm(l.partNo || l.item) === norm(i.partNo || i.item)))
    ) {
      askQty.clear(m.chatId);
    } else if (waitingQty && waitingQty.items && waitingQty.items.length) {
      const names = waitingQty.items.map((i) => i.partNo || i.item).join(', ');
      return sorry + t(`How many do you need - ${names}?`, `${names} - kitni quantity chahiye?`);
    }
    const draft = orders.findDraft(m.chatId);
    if (draft && draft.lines.length) {
      return t(
        `${unclear ? "Sorry, didn't get that. " : ''}Your list has ${draft.lines.length} item - anything to add, or shall I confirm?`,
        `${unclear ? 'Samajh nahi paya sir. ' : ''}Aapki list mein ${draft.lines.length} item hain - kuch aur add karna hai, ya confirm karun?`,
      );
    }
    const discussed = focus.get(m.chatId) || [];
    const numbered = discussed.filter((x) => x.partNo && (partish.isPartNumber(x.partNo) || /^\d{7,13}$/.test(x.partNo)));
    if (discussed.length === 1 && numbered.length === 1) {
      askQty.ask(m.chatId, [{ item: numbered[0].partNo }]);
      return t(
        `${unclear ? "Sorry, didn't get that. " : ''}No order yet - how many ${numbered[0].partNo} do you need?`,
        `${unclear ? 'Samajh nahi paya sir. ' : ''}Abhi order nahi bana hai - ${numbered[0].partNo} ke kitne piece chahiye?`,
      );
    }
    return unclear
      ? t(
          "Sorry, I didn't get that - send the part number and quantity, like 16510M65L10 5.",
          'Samajh nahi paya sir - part number aur quantity bhej dijiye, jaise 16510M65L10 5.',
        )
      : t(
          "Nothing pending from my side - send the part number and quantity, like 16510M65L10 5, and I'll check right away.",
          'Abhi koi order pending nahi hai - part number aur quantity bhej dijiye, jaise 16510M65L10 5, turant check karta hoon.',
        );
  }

  // The ONLY place a model writes something a customer reads, and only for
  // messages the deterministic pipeline declined. The fences in
  // core/smallTalk.js can lose a reply; they can never invent one.
  async converse(m, text, reply) {
    let out = null;
    try {
      out = await smallTalk.respond(m.chatId, text, m.from);
    } catch (e) {
      store.log(this.key, 'converse failed: ' + String((e && e.message) || e).slice(0, 100));
    }
    if (!out) return false;
    if (out.action === 'silent') {
      // "ok", "achha", "??" - the model chose silence, and that is right.
      if (!out.refused) return false;
      // It had something to say and it was not safe to send. That is still a
      // customer waiting for an answer.
      store.log(this.key, `chat reply refused (${out.refused}) - answering with where things stand`);
      return reply(this.whereWeAre(m, lang.for(m.chatId), { unclear: true }));
    }

    if (out.action === 'human') {
      // The model reads the whole chat (Phase 4, founder 13 Sep). An order it
      // read is read back, for everyone. Conversation it says needs nobody is
      // answered in words in a GROUP, where Cartrends people read every
      // message anyway - that is where all the replay evidence came from. In
      // a DM nobody else sees "Please collect cheque tomorrow"; on 13 Sep the
      // sandbox answered it "wahi contact karenge" with no one told. So in a
      // DM money and complaints still reach a person.
      // Admins and the sales team ARE the team: "cheque le lena" from them is
      // answered, never turned into a helper question (founder, 13 Sep: admin
      // or salesman asking money things gets the answer, not the team).
      if (this.isOwnTeam(m)) {
        const d = await this.modelReading(m);
        if (d && d.intent === 'orderStatus') return reply(await this.orderStatus(m));
        store.log(this.key, `"${text.slice(0, 50)}" from our own team - answering, nobody asked`);
        return this.chatAnswer(m, text, reply, lang.for(m.chatId));
      }
      {
        const d = await this.modelReading(m);
        if (d && d.intent === 'orderStatus') return reply(await this.orderStatus(m));
        if (d && d.intent === 'order' && (await this.understood(m, text, reply, lang.for(m.chatId), d)) === true) return true;
        if (d && m.isGroup && (d.intent === 'chat' || d.intent === 'greet')) {
          store.log(this.key, `model: "${text.slice(0, 50)}" is conversation in a group - answering, nobody asked`);
          return this.chatAnswer(m, text, reply, lang.for(m.chatId));
        }
      }
      // Saying the identical sentence twice in a row is the most bot-like
      // thing there is — it happened on the live line, "Noted. Passing this to
      // our team" back to back. If we already said it, the customer is asking
      // about THAT, so let the model answer instead of repeating.
      const lastUs = [...conversation.turns(m.chatId)].reverse().find((x) => x.role === 'us');
      if (lastUs && /passing this to our team|team ko bata diya/i.test(lastUs.text)) {
        store.log(this.key, 'already handed over; not repeating it');
        return false;
      }

      // Has a person already answered this, or one just like it? The whole
      // point of the knowledge base: the second customer to ask about returns
      // gets the answer Prateek sir gave the first one, and he is not asked
      // again (founder: "agli baar usse koi same sawal poochhe to vapas
      // mujhse na poochhe").
      //
      // A miss here is never a guess — it falls through to the same person it
      // always did.
      if (kb.enabled()) {
        const known = await kb.answer(text, {
          chatId: m.chatId,
          customerId: store.normPhone(m.from),
          // When the sales team asks on a customer's behalf, THEY are the
          // agent — so anything scoped to that salesman is in play too.
          agentId: this.inquiryOnly(store.normPhone(m.from), m.chatId) ? store.normPhone(m.from) : null,
        });
        if (known.answered) {
          store.log(this.key, `answered from knowledge #${known.entry.id}: "${text.slice(0, 50)}"`);
          return reply(known.text);
        }
      }

      // Nothing learned covers it. Has anyone been asked this BEFORE, in the
      // years of chat history we imported?
      //
      // What comes back is context, never an answer: which part the question
      // is probably about. The part is then priced and counted by the portal
      // exactly like any other, so a customer hears today's stock and never
      // the figure somebody typed last June. A history example that names no
      // part teaches us nothing we can act on here, so it is skipped rather
      // than paraphrased at the customer.
      if (await this.historyPart(m, text, reply)) return true;

      // Money, billing, returns, complaints — real business the bot must not
      // answer for itself. Before this it vanished; now a person sees it.
      const asked = await escalation.create(this, {
        chatId: m.chatId,
        customerPhone: m.from,
        customerMessageId: m.id || null,
        item: text.slice(0, 80),
        qty: 1,
        kind: 'inquiry',
        reason: 'NOT_A_PART',
      });
      if (!asked) return false;
      store.log(this.key, `passed to a person: "${text.slice(0, 60)}"`);
      const t = lang.for(m.chatId);
      return reply(
        t(
          'Noted. Passing this to our team — they will get back to you.',
          'Note kar liya. Team ko bata diya hai, wo jald jawab denge.',
        ),
      );
    }

    store.log(this.key, `chat reply: "${out.text.slice(0, 60)}"`);
    return reply(out.text);
  }

  // A NEW-ACCOUNT FORM THAT TURNED OUT TO BE AN EXISTING CUSTOMER (8 Oct,
  // live, Alam: SAI CAR ACCESSORIES' number, refused "send a different one"
  // while he only wanted their order). That customer is picked — as if he had
  // named them — and any parts he sent meanwhile go on their order.
  async orderForExisting(m, step, reply, t) {
    let rows = await salesOrder.findByKey({ phone: step.existing.phone }).catch(() => []);
    if (!rows || !rows.length) return reply(step.reply);
    // The account the duplicate check named, when the number finds several.
    const named = String(step.existing.name || '').trim().toLowerCase();
    const same = named ? rows.filter((r) => String(r.name || '').trim().toLowerCase() === named) : [];
    if (same.length === 1) rows = same;
    salesOrder.start(m.chatId, rows.slice(0, 5), salesOrder.takeItems(m.chatId));
    store.log(this.key, `${m.from}: form closed — ${rows[0].name} is already a customer; ordering for them`);
    if (rows.length === 1) {
      const picked = await salesOrder.choose(m.chatId, 0).catch(() => null);
      const name = (picked && picked.customer && picked.customer.name) || rows[0].name;
      if (picked && picked.items) {
        await reply(step.reply);
        const lines = require('../core/ai').parseLinesBlock(picked.items) || [];
        if (lines.length) return this.processOrderLines(m, lines, reply, t(`Order for ${name}:`, `${name} ka order:`));
      }
      return reply(
        [
          step.reply,
          t(`Ordering for *${name}* now — send the part numbers and quantities.`, `Ab order *${name}* ke liye — part number aur quantity bhejiye.`),
        ].join('\n\n'),
      );
    }
    return reply([step.reply, t('Which one?', 'Kaunsa wala?'), rows.slice(0, 5).map((r, i) => `${i + 1}. ${r.name}`).join('\n')].join('\n\n'));
  }

  // ONE ANSWER TO "KAUNSA PART?" (core/choiceQueue): the part picked goes in
  // — the cart, the salesman's held parts, or nowhere for an enquiry — and the
  // next line is asked; after the last, the final draft (founder, 8 Oct).
  async answerChoice(m, answer, reply, t) {
    const q = choiceQueue.get(m.chatId);
    if (!q) return false;
    const ctx = q.ctx || null;
    const made = choiceQueue.settle(m.chatId, answer);
    const said = [];
    if (made.length) {
      const got = await availability.resolve(made.map((p) => ({ item: p.partNo, qty: p.qty, requested: p.partNo })), ctx).catch(() => []);
      inquiries.recordAsked(got, { customer: m.from, chatId: m.chatId });
      const usable = got.filter((l) => l && l.source !== 'unidentified' && l.source !== 'unknown');
      if (usable.length) {
        if (q.mode === 'draft') {
          const order = orders.getOrCreateDraft(m.chatId, m.from);
          if (ctx) order.portalCustomer = ctx;
          orders.addLines(order, usable);
        } else if (q.mode === 'held') {
          salesOrder.holdItems(m.chatId, usable);
        }
      }
      for (const l of got) said.push('✅ ' + availability.describe(l, m.chatId));
      store.log(this.key, `${m.chatId}: picked ${made.map((p) => p.partNo).join(', ')} (${q.mode})`);
    } else {
      store.log(this.key, `${m.chatId}: skipped "${(q.items[q.idx - 1] || {}).asked || '?'}"`);
    }
    const next = choiceQueue.question(m.chatId);
    if (next) return reply([said.join('\n'), next].filter(Boolean).join('\n\n'));

    // The last one: the final draft.
    choiceQueue.clear(m.chatId);
    if (q.mode === 'draft') {
      const order = orders.findDraft(m.chatId);
      if (!order || !order.lines.length) return reply([said.join('\n'), t('Nothing is in the cart.', 'Cart mein koi part nahi hai.')].filter(Boolean).join('\n\n'));
      const g = availability.groupedList(order.lines, m.chatId, { header: false });
      cancelConfirmNudge(m.chatId);
      order.confirmAskedAt = new Date().toISOString();
      store.save();
      const text = [said.join('\n'), t(`🛒 *Final draft — ${order.lines.length} part(s)*`, `🛒 *Final draft — ${order.lines.length} part*`), g.text, t('Confirm sir?', 'Confirm karun sir?')].filter(Boolean).join('\n\n');
      const styled = profiles.polish(m.from, text);
      const id = await this.transport.sendToChat(m.chatId, styled);
      conversation.record(m.chatId, 'us', styled);
      rememberMsg(m.chatId, id, 'us', styled);
      lists.remember(m.chatId, id, g.numbered);
      return true;
    }
    if (q.mode === 'held') {
      salesOrder.orderAsked(m.chatId);
      const n = salesOrder.heldCount(m.chatId);
      return reply(
        [
          said.join('\n'),
          t(
            `To order ${n > 1 ? 'these ' + n + ' parts' : 'this'}, which customer is it for? Send the customer's ${salesOrder.mobileOnly() ? '10-digit mobile number' : 'phone number or GST number'}.`,
            `Order karna hai to ${n > 1 ? 'ye ' + n + ' parts' : 'ye'} kis customer ke liye hai? Customer ka ${salesOrder.mobileOnly() ? '10 digit mobile number' : 'phone number ya GST number'} bhejiye.`,
          ),
        ]
          .filter(Boolean)
          .join('\n\n'),
      );
    }
    return reply(said.join('\n') || t('OK.', 'Theek hai.'));
  }

  // Requested lines -> portal availability -> draft order.
  async processOrderLines(m, requestedLines, reply, heading, opts = {}) {
    const t = lang.for(m.chatId);
    // WHO is this? The portal resolves the WhatsApp number to a real buyer,
    // so availability and the eventual order are scoped to THEM — not to the
    // bot's own account. It also tells us up front whether this customer may
    // order at all.
    const who = await customers.resolve(m.from);
    // A salesman ordering for a customer: the customer they PICKED, never the
    // account the portal has on file for the salesman's own number. Company
    // SIMs are saved as customer phones (9217030422 is Agent Hajra AND M/S
    // Maan Motors), so the sender would otherwise decide the buyer.
    const forCustomer = salesOrder.activeCustomer(m.chatId);
    if (!forCustomer && who.found === false) {
      // Not on the portal yet. Answer availability anyway (a question costs
      // nothing), but a human has to create the customer before an order.
      store.log(this.key, `order attempt from unregistered number ${m.from}`);
    } else if (!forCustomer && who.found && !who.canAnalyze) {
      return reply(
        t(
          'Your account is not enabled for online ordering yet. Our team will contact you shortly.',
          'Aapke account pe abhi online ordering chalu nahi hai. Hamari team jald aapse sampark karegi.',
        ),
      );
    }
    const ctx = forCustomer || (who.found ? who : null);

    // NAMES, before anything else. "Brake pad - 5" carries no part number, so
    // `analyze` can say nothing about it and the line used to vanish. The
    // portal's catalogue search understands names, so use it: one match is the
    // part; several mean the customer has to say which, exactly as they would
    // at a counter ("kaunsi gaadi?"). We never pick for them — the wrong brake
    // pad for the wrong car is a return, not a sale.
    const choices = [];
    const lines = [];
    // Catalogue numbers with a space in them ("CT001 GREEN"): whole, never cut
    // to their first word (8 Oct, live, Bhupendra). And typed without the
    // catalogue's spaces ("PVA30480GREEN" = "PV A30 480 GREEN", 28 Oct).
    const wholeNos = await parts.exactNumbers(requestedLines.map((l) => l && l.item).filter((x) => /\d/.test(String(x || '')))).catch(() => null);
    for (const l of requestedLines) {
      const wholeNo = wholeNos && wholeNos.get(String((l && l.item) || '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
      if (wholeNo) {
        lines.push({ ...l, item: wholeNo, requested: l.requested || l.item });
        continue;
      }
      // A line that already CARRIES a part number is a part number, even
      // when the label printed the name beside it. 12 Sep: a photo read as
      // "11610M55RA1 MOUNTING COMP ENG RH" went to the name search, came
      // back with 33 matches, and the customer was asked "Kaunsi gaadi?"
      // about a part the portal could answer for on the spot (on order,
      // ETA 7 days). The name is kept for the reply, not for the search.
      const tokenIn = ai.partNumberIn(l.item);
      if (tokenIn && tokenIn.toUpperCase() !== String(l.item).trim().toUpperCase()) {
        store.log(this.key, `"${l.item}" -> part number ${tokenIn}`);
        lines.push({ ...l, item: tokenIn, requested: l.requested || l.item });
        continue;
      }
      // A PIECE OF A NUMBER with the part's name ("04000 Air filter"): to the
      // portal as the piece, then the whole number is looked for below — a
      // search by meaning took "04000 air filter" for our own CT004010.
      const piece = partHunt.fragmentIn(l.item);
      if (piece && !tokenIn) {
        lines.push({ ...l, item: piece.fragment, requested: l.requested || l.item });
        continue;
      }
      if (!availability.isNameQuery(l.item)) {
        lines.push(l);
        continue;
      }
      // THE CATALOGUE INDEX FIRST, when one has been imported.
      //
      // The portal search is a literal phrase match, which is how "Cartend
      // wiper blade 17 number" ended up quoting a Fortuner blade: the brand
      // was dropped and one row was taken as proof. The index matches on
      // meaning instead, so the customer's words reach the right part number.
      //
      // It answers WHICH PART and nothing else — price and stock are still
      // read from the portal below, every time.
      const indexed = await parts.find(l.item).catch(() => null);
      if (indexed && indexed.partNo) {
        store.log(this.key, `"${l.item}" -> ${indexed.partNo} from the catalogue index`);
        lines.push({ ...l, item: indexed.partNo, requested: l.item });
        continue;
      }

      const hits = await availability.byName(vehicle.narrow(m.chatId, l.item));
      // One row is only an answer when it does not contradict the question.
      // "Cartend wiper blade 17 number" matched a Fortuner blade and was
      // quoted, because the brand was dropped from the search and "only one
      // match" was doing all the work. Untrusted now means SHOWN, not
      // guessed: the customer picks instead of being told the wrong thing.
      const trusted = hits.top.length === 1 && availability.matchTrustworthy(l.item, hits.top[0]);
      if (trusted) {
        store.log(this.key, `"${l.item}" -> ${hits.top[0].partNo} by name (only match)`);
        // Keep what it cost us to find. The next customer asking this way
        // is a vector lookup, not another search (core/parts.remember).
        parts.remember({ partNo: hits.top[0].partNo, name: hits.top[0].name }).catch(() => {});
        lines.push({ ...l, item: hits.top[0].partNo, requested: l.item });
      } else if (hits.top.length >= 1) {
        choices.push({ asked: l.item, total: hits.total, top: hits.top, qty: l.qty, ref: l.ref, key: l.key });
      } else {
        lines.push(l); // nothing in the catalogue — falls through to a human
      }
    }

    const resolved = await availability.resolve(lines, ctx);
    // THE PORTAL DID NOT ANSWER (31 Oct, live: eight staff sent the same
    // 35-line list at 13:06 IST, every pricing call timed out, each was told
    // "Ye 35 item check kar raha hoon, thodi der mein batata hoon" — and
    // nothing ever checked them again). The lines it did not answer are asked
    // again twice, a little apart, before anyone hears "checking".
    for (let tries = 0; tries < 2; tries++) {
      const idx = resolved.map((l, i) => (l && l.source === 'unknown' ? i : -1)).filter((i) => i >= 0);
      if (!idx.length) break;
      await new Promise((r) => setTimeout(r, 15000 * (tries + 1)));
      const again = await availability.resolve(idx.map((i) => lines[i]), ctx).catch(() => null);
      if (again) idx.forEach((i, k) => again[k] && (resolved[i] = again[k]));
      store.log(this.key, `${m.chatId}: ${idx.length} line(s) the portal did not answer, asked again — ${again ? again.filter((l) => l && l.source !== 'unknown').length : 0} answered`);
    }
    // A LINE THE PORTAL DID NOT KNOW IS SEARCHED, NOT JUST REPORTED (founder,
    // 8 Oct: "some of product are on dealer portal but not able to find fix
    // this use web search or give related product"; live the same day,
    // Mukesh's lists: "73M90-Clutch", "79M-Water", "C7000 ARM", "83402M69R00").
    //   * a piece of a number with the part's name ("C7000 ARM", "73M90
    //     Clutch") -> the whole number: our catalogue, then the web;
    //   * anything else -> the full part search (core/partHunt): a model code
    //     with a part ("79M water"), a number a character or two off
    //     ("83402M69R00" -> 83402M69R10), the web.
    // Only a number the portal knows is used. One -> it is that line; several
    // -> they choose. Every line, 4 at a time, 45 s each at most.
    const askedAs = (i) => (lines[i] && (lines[i].requested || lines[i].item)) || '';
    // "76G-Disc", "79M-Water": a model code joined to the part's name.
    const spaced = (x) => String(x || '').replace(/\b([A-Za-z0-9]{2,6})-([A-Za-z]{3,})\b/g, '$1 $2').trim();
    const lost = resolved.map((l, i) => ({ l, i })).filter(({ l, i }) => l && l.source === 'unidentified' && spaced(askedAs(i)).length >= 3); // every line, not the first 12 (founder, 31 Oct: "always search each and every part")
    const within = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), 45000))]);
    for (let k = 0; k < lost.length; k += 4) {
      await Promise.all(
        lost.slice(k, k + 4).map(async ({ l, i }) => {
          const asked = spaced(askedAs(i));
          const got = await within(
            (partHunt.fragmentIn(asked)
              ? partHunt.completeNumber({ text: asked, customer: ctx })
              : partHunt.hunt({ chatId: m.chatId, phrase: asked, customer: ctx })
            ).catch(() => null),
          );
          if (!got || !got.candidates || !got.candidates.length) return;
          store.log(this.key, `"${askedAs(i)}" not on the portal as written -> ${got.status}: ${got.candidates.map((c) => c.partNo).join(', ')}`);
          if (got.status === 'found') {
            const again = await availability.resolve([{ ...lines[i], item: got.candidates[0].partNo, requested: askedAs(i) }], ctx).catch(() => null);
            if (again && again[0] && again[0].source !== 'unidentified') resolved[i] = again[0];
            // What Prateek Sir taught has no stock, and an alternative of the
            // same name does: that one goes in its place (13 Oct).
            if (again && again[0] && !(Number(again[0].available) > 0) && got.candidates.length > 1) {
              for (const alt of got.candidates.slice(1, 4)) {
                const a = await availability.resolve([{ ...lines[i], item: alt.partNo, requested: askedAs(i) }], ctx).catch(() => null);
                if (a && a[0] && Number(a[0].available) > 0) {
                  store.log(this.key, `"${askedAs(i)}": ${got.candidates[0].partNo} has no stock — ${alt.partNo} (in stock) used instead`);
                  resolved[i] = a[0];
                  break;
                }
              }
            }
          } else {
            choices.push({ asked: askedAs(i), total: got.candidates.length, top: got.candidates.slice(0, require('../core/partHunt').OPTIONS_MAX).map((c) => ({ partNo: c.partNo, name: c.name })), qty: l.qty, ref: l.ref, key: l.key });
            resolved[i] = null;
          }
        }),
      );
    }
    for (let i = resolved.length - 1; i >= 0; i--) if (resolved[i] === null) resolved.splice(i, 1);
    // What this message was about, so "iska rate" in the next one does not
    // get "Kis part ka?". Unidentified lines too: the part a person is being
    // asked about is exactly the one the customer asks about next.
    focus.remember(m.chatId, resolved);

    // THE PRODUCT'S PHOTO, WITH THE PORTAL'S ANSWER — on the desk too (3 Oct,
    // live, Shubham Maurya: "03C103935C9B9" came back "Rs.302 (available)"
    // with no picture, because only the customer agent's tools sent photos and
    // staff go through here). One to three parts the portal knows; a list is
    // answered as a list. Capped, so a slow store never holds up the price.
    const shownParts = [...new Set(resolved.filter((l) => l && l.source !== 'unidentified' && l.source !== 'unknown' && l.partNo).map((l) => l.partNo))];
    if (require('../agent/tools/web').autoPhotos() && shownParts.length >= 1 && shownParts.length <= 3) {
      await Promise.race([
        require('../agent/tools/web').sendProductImages({ configurable: { chatId: m.chatId, bot: this } }, shownParts).catch(() => null),
        new Promise((r) => setTimeout(r, 12000)),
      ]);
    }
    // Not for a salesman's own number: it would be filed under the customer's name.
    if (!forCustomer) store.upsertCustomer(m.from, (ctx && ctx.name) || '');

    // Log EVERY line, whatever the outcome — this is the sale-loss data.
    inquiries.recordMany(resolved, { customer: m.from, chatId: m.chatId });

    // A part the PORTAL DOES NOT KNOW goes to a human once, and the answer
    // is learned forever. A part it knows but has no stock of is NOT a human
    // question — the customer simply hears "on order, ETA = 7 days".
    // Digits only (2630002752) is a part number only if the portal knows it.
    // One it does not know is most likely a mistyped number or not a part at
    // all - the customer is told, and nobody is asked to identify it.
    const digitsOnly = (l) => /^\d{7,13}$/.test(String(l.partNo || l.requested || l.item || '').replace(/[\s-]/g, ''));
    // The sales desk - salesmen and admins - is never sent to the helper about
    // a part (founder, 13 Sep: "kuch bhi wrong ya escalate nhi"). A handwritten
    // list from the founder put 13 questions in front of the other admin. The
    // desk is told what the portal has instead, with the closest part numbers.
    const desk = salesOrder.isSalesPerson(m.from);
    const notFound = resolved.filter((l) => l.source === 'unidentified' && (digitsOnly(l) || desk));
    let unknown = resolved.filter((l) => l.source === 'unidentified' && !digitsOnly(l) && !desk);

    // A CUSTOMER'S part number the portal does not know. First the close
    // match - usually the same number with "5PK" on the end - offered one
    // line at a time for a yes or a no. A number with NO match goes to a
    // person with the rest of the list, and their answer is learned
    // (founder, 22 Sep).
    const nearQueue = [];
    const noMatch = [];
    if (unknown.length && !this.inquiryOnly(m.from, m.chatId)) {
      // A real part number, not whatever was typed: resolve() copies the
      // words into partNo too ("clutch set dzire petrol").
      const isNumber = (u) => partish.isPartNumber(String(u.requested || u.item || '').trim()) || Boolean(ai.partNumberIn(String(u.requested || u.item || '')));
      const numbered = unknown.filter(isNumber);
      const close = await this.closestMatches(numbered.map((u) => u.requested || u.partNo || u.item));
      for (const u of numbered) {
        const asked = u.requested || u.partNo || u.item;
        const c = close.get(asked);
        if (c) nearQueue.push({ asked, qty: u.qtyMissing ? 1 : u.qty || 1, unit: unitFor(m.body, asked), ref: u.ref || null, key: u.key || null, partNo: c.partNo, name: c.name, available: c.available });
        else noMatch.push(asked);
      }
      unknown = unknown.filter((u) => !isNumber(u) || noMatch.includes(u.requested || u.partNo || u.item));
      noMatch.length = 0;
    }
    // Who is asking, and everything they sent, for the person being asked.
    const askWith = {
      customerName: (ctx && ctx.name) || m.profileName || m.chatName || null,
      context: m.body || null,
      ...(m.mediaBase64 && /^image\//.test(m.mediaMime || '') ? { photo: { base64: m.mediaBase64, mime: m.mediaMime } } : {}),
    };
    // Asked and answered before, in words: say that again, ask nobody.
    const taughtNow = [];
    unknown = unknown.filter((u) => {
      const n = knowledge.findNote(u.requested || u.item);
      if (n) taughtNow.push(`${u.requested || u.item}: ${n.answer}`);
      return !n;
    });
    if (taughtNow.length) {
      store.log(this.key, `${taughtNow.length} line(s) answered from what a person said before`);
      await reply(taughtNow.join('\n\n'));
    }
    for (const u of unknown) {
      await escalation.create(this, {
        chatId: m.chatId,
        customerPhone: m.from,
        customerMessageId: m.id || null,
        item: u.requested || u.item,
        // What the bot actually extracted, which is what the reader needs to
        // see. Passing only the raw line meant a photo of a label arrived as
        // "COIL ASSY IGNITION 33400 M 68K31" and the reader had to pick the
        // part number out of it themselves.
        partNo: u.partNo || null,
        reason: u.partNo ? 'NOT_IN_CATALOGUE' : 'NO_PART_NUMBER',
        qty: u.qty,
        kind: 'order',
        ...askWith,
      });
    }

    // The customer named a part that matches many. Ask ONE short question
    // drawn from what our catalogue actually distinguishes — "kaunsi gaadi?",
    // "front ya rear?" — the way the sales desk does it. Dumping 592 parts, or
    // asking them to look up a part number, is not an answer.
    let askText = '';
    // A LIST with lines that match several parts: every one of them is shown,
    // with its options, in the list's own "choose" message — asking about the
    // first and dropping the rest lost four lines of a 23-line photo (8 Oct,
    // live, Shubham Maurya). One line on its own is still asked about.
    // THE OPTIONS GO TO PRATEEK SIR HOWEVER SHORT THE LIST (founder, 12 Oct:
    // "if bot not sure about which part is correct and want to give option
    // then this option goes to prateek sir to choose"). Until then a list of
    // one or two lines asked the asker "kaunsa chahiye?". Still the asker's:
    // a single line matching MANY parts, where the question is about their
    // car or side ("kaunsi gaadi?", "front ya rear?") — facts only they have.
    const listed = requestedLines.length >= 3;
    let listChoices = choices;
    if (choices.length === 1 && !listed && (choices[0].top || []).length > 6) {
      const c = choices[0];
      const q = clarify.nextQuestion(c.top, [], m.chatId);
      if (q && !clarify.alreadyAsked(m.chatId, q.text)) {
        clarify.ask(m.chatId, { base: c.asked, qty: c.qty, ref: c.ref, key: c.key }, q);
        askText = q.text;
        listChoices = [];
      }
    }
    if (listChoices.length) store.log(this.key, `${listChoices.length} line(s) with several matches go to Prateek Sir: ${listChoices.map((c) => c.asked).join(', ').slice(0, 120)}`);

    // The not-found lines, kept as rows too: a list reply shows them in its
    // own "not on the portal" group (availability.groupedList).
    let nfRows = [];
    let nfText = '';
    if (notFound.length) {
      const nums = notFound.map((l) => l.requested || l.partNo || l.item);
      let nf;
      if (desk) {
        const near = await this.nearParts(nums, { ctx, t, qtys: new Map(notFound.map((l) => [l.requested || l.partNo || l.item, l.qty])) });
        nfRows = nums.map((n) => ({ asked: n, near: near.get(n) || [] }));
        nf = availability.groupedList([], m.chatId, { notFound: nfRows, header: false }).text;
        nfText = nf;
      } else {
        nf = t(
          `${nums.join(', ')} - not found on the portal. Please check the part number.`,
          `${nums.join(', ')} - portal pe nahi mila. Part number check kar lijiye.`,
        );
      }
      askText = askText ? nf + '\n\n' + askText : nf;
    }

    // What goes under a grouped list (its not-found and choose groups are in
    // the list itself), and what goes anywhere else (both said in full).
    // Lines with options are asked one by one after the list
    // (core/choiceQueue): the first question goes under it, and the rest
    // follow each answer; the final draft after the last (founder, 8 Oct).
    let firstQuestion = '';
    // THE ONE WHO ASKED CHOOSES (founder, 4 Nov: "when agent or customer send photo,
    // msg, voice note and when bot find the part then send to agent/customer to choose
    // not send to prateek sir"; live, Mukesh Bhagat's "clutch wire 68P" held his whole
    // order three minutes). What the bot found goes to them, with its stock, one line at
    // a time. Only a line with nothing found goes to Prateek Sir (10 Oct), his answer is
    // learned, and the order waits for him only when nothing else is waiting on them.
    const nearOf = (r) => (r.near || []).map((n) => (typeof n === 'string' ? { partNo: n.split(/\s/)[0], name: null } : { partNo: n.partNo, name: n.name || null })).filter((o) => o.partNo);
    const qtyOf = (r) => (notFound.find((l) => (l.requested || l.partNo || l.item) === r.asked) || {}).qty || 1;
    const choosable = [...listChoices, ...nfRows.filter((r) => nearOf(r).length).map((r) => ({ asked: r.asked, qty: qtyOf(r), top: nearOf(r), near: true }))];
    const unsure = nfRows.filter((r) => !nearOf(r).length).map((r) => ({ asked: r.asked, qty: qtyOf(r), options: [], reason: 'NOT_IN_CATALOGUE' }));
    // OPTIONS FOR THE CAR THEY NAMED (founder, 13 Nov, "Fix all"; live, Sales Order: "ARM REST FRONX" was offered
    // Scorpio and Hyundai arm rests). A choice for another car or maker, or the other side, is not offered; a line left
    // with none goes to Prateek Sir like any line we could not find.
    {
      const partSearch = require('../core/convo/partSearch');
      for (let i = choosable.length - 1; i >= 0; i--) {
        const x = choosable[i];
        const fits = (x.top || []).filter((o) => !partSearch.conflictsWithAsk(x.asked, o));
        if (fits.length === (x.top || []).length) continue;
        store.log(this.key, `"${String(x.asked).slice(0, 40)}": ${(x.top || []).length - fits.length} option(s) for another car, maker or side left out`);
        if (fits.length) choosable[i] = { ...x, top: fits };
        else {
          choosable.splice(i, 1);
          unsure.push({ asked: x.asked, qty: x.qty || 1, options: [], reason: 'NOT_IN_CATALOGUE' });
        }
      }
    }
    if (choosable.length) {
      const held = salesOrder.isSalesPerson(m.from) && !salesOrder.activeCustomer(m.chatId) && !(config.inquiryOnlyNumbers || []).includes(store.normPhone(m.from));
      const mode = this.inquiryOnly(m.from, m.chatId) ? (held ? 'held' : 'inquiry') : 'draft';
      choiceQueue.start(m.chatId, await choiceQueue.withStock(choosable, ctx || null), { mode, ctx: ctx || null, showCount: this.isOperator(m) });
      firstQuestion = choiceQueue.question(m.chatId) || '';
      store.log(this.key, `${choosable.length} line(s) with options go to ${m.from} to choose: ${choosable.map((x) => x.asked).join(', ').slice(0, 120)}`);
      // A line now being asked about is not also "not on the portal".
      const left = nfRows.filter((r) => !nearOf(r).length);
      if (left.length !== nfRows.length) {
        const nfNow = left.length ? availability.groupedList([], m.chatId, { notFound: left, header: false }).text : '';
        askText = nfText ? askText.replace(nfText, () => nfNow).trim() : askText;
        nfText = nfNow;
        nfRows = left;
      }
    }
    // The second run, once he has answered everything (core/partBatch), asks nobody.
    if (unsure.length && !opts.fromBatch) {
      // THE WHOLE ORDER WAITS FOR HIM (founder, 10 Oct: "untill sir not reply
      // bot don't send available stock"): nothing of it is said or carted
      // until every question is answered; then it is run again as one.
      const waits = !choosable.length;
      const batchId = waits ? require('../core/partBatch').open(m, requestedLines, heading, opts) : undefined;
      const inquiry = this.inquiryOnly(m.from, m.chatId) && !(salesOrder.isSalesPerson(m.from) && !salesOrder.activeCustomer(m.chatId));
      const sent = [];
      const askedIds = [];
      for (const u of unsure) {
        const asked = await escalation
          .create(this, {
            chatId: m.chatId,
            item: u.asked,
            qty: u.qty,
            kind: inquiry ? 'inquiry' : 'order',
            reason: u.reason,
            partNo: u.reason === 'NOT_IN_CATALOGUE' ? u.asked : null,
            ...(u.options.length ? { options: u.options } : {}),
            customerPhone: m.from,
            customerName: m.profileName || null,
            context: (m.body || '').slice(0, 400),
            batchId,
            // Two or more on one order: kept, and asked in ONE message (escalation.askGroup).
            quiet: unsure.length > 1,
          })
          .catch((e) => {
            store.log(this.key, `"${u.asked}": could not ask Prateek Sir: ${String((e && e.message) || e).slice(0, 80)}`);
            return null;
          });
        if (typeof asked === 'number') {
          askedIds.push(asked);
          if (waits) require('../core/partBatch').add(batchId, asked, u.asked);
          sent.push(`${u.asked}${u.qty > 1 ? ' x' + u.qty : ''}`);
        }
      }
      if (waits) require('../core/partBatch').drop(batchId);
      // Every question of this order in ONE message to Prateek Sir (13 Oct,
      // live: 26 questions in 35 seconds from one list, none answered).
      if (unsure.length > 1) {
        if (askedIds.length) await escalation.askGroup(this, askedIds, { who: (ctx && ctx.name) || m.profileName || null }).catch((e) => store.log(this.key, 'grouped question not sent: ' + String((e && e.message) || e).slice(0, 80)));
      }
      if (sent.length) store.log(this.key, `${sent.length} line(s) sent to Prateek Sir to choose: ${sent.join(', ').slice(0, 160)}`);
      if (sent.length && waits) {
        return reply(
          t(
            `❓ ${sent.length === 1 ? 'This part needs' : 'These ' + sent.length + ' parts need'} Prateek Sir's confirmation:\n${sent.map((x) => '• ' + x).join('\n')}\n\nAs soon as he confirms, the whole order is checked on the portal and you get the full result — in stock, on order (ETA) and not available.`,
            `❓ ${sent.length === 1 ? 'Ye part' : 'Ye ' + sent.length + ' part'} Prateek Sir se confirm kar raha hoon:\n${sent.map((x) => '• ' + x).join('\n')}\n\nUnke confirm karte hi poora order portal pe check karke result bhejunga — stock mein, on order (ETA) aur jo available nahi hai.`,
          ),
        );
      }
    }
    const chooseText = firstQuestion;
    const askInsideList = (nfText && askText.startsWith(nfText) ? askText.slice(nfText.length) : askText).trim();
    askText = [askText, chooseText].filter(Boolean).join('\n\n');
    // A grouped list, one message per group, the last one carrying `tail`.
    const sendGrouped = async (g, { lead = '', tail = '' } = {}) => {
      const msgs = g.blocks.map((b) => b.text);
      if (!msgs.length) msgs.push('');
      msgs[0] = [lead, g.header, msgs[0]].filter(Boolean).join('\n\n');
      msgs[msgs.length - 1] = [msgs[msgs.length - 1], tail].filter(Boolean).join('\n\n');
      if (m._capture) {
        m._capture(msgs.join('\n\n'));
        return [];
      }
      const ids = [];
      for (const text of msgs) {
        const styled = profiles.polish(m.from, text);
        const id = await this.transport.sendToChat(m.chatId, styled);
        conversation.record(m.chatId, 'us', styled);
        rememberMsg(m.chatId, id, 'us', styled);
        ids.push(id);
      }
      return ids;
    };

    // A line the portal could not price or place is not something the customer
    // can buy, so it does not belong in their cart. Keeping "checking" lines
    // there is how one chat ended up holding fourteen items across three hours
    // of unrelated questions, every one of them unorderable.
    const usable = resolved.filter((l) => l.source !== 'unidentified' && l.source !== 'unknown');

    // Closest matches to offer, or numbers with none: the parts that WERE
    // found go into the order now, and the questions start. The priced list
    // and "confirm?" come once the last one is answered.
    if (nearQueue.length || noMatch.length) {
      if (usable.length) {
        const order0 = orders.getOrCreateDraft(m.chatId, m.from);
        if (ctx) order0.portalCustomer = ctx;
        orders.addLines(order0, usable.map((l) => (l.qtyMissing ? { ...l, qty: 1, qtyMissing: false } : l)), { replace: opts.fromPhoto === true });
      }
      cancelConfirmNudge(m.chatId);
      const head = [];
      if (usable.length) head.push(t(`${usable.length} part(s) found and added.`, `${usable.length} part mil gaye, order mein daal diye.`));
      if (noMatch.length) {
        head.push(
          noMatch.length === 1
            ? t(`Sorry, ${noMatch[0]} is not available.`, `Sorry, ${noMatch[0]} available nahi hai.`)
            : t(`Sorry, these are not available: ${noMatch.join(', ')}`, `Sorry, ye part available nahi hain: ${noMatch.join(', ')}`),
        );
      }
      if (unknown.length) {
        const names = unknown.map((u) => u.requested || u.item);
        head.push(t(`Checking ${names.join(', ')} - will confirm shortly.`, `${names.join(', ')} check kar raha hoon, thodi der mein batata hoon.`));
      }
      if (chooseText) head.push(chooseText);
      if (!nearQueue.length) {
        store.log(this.key, `${noMatch.length} part number(s) with no match - told not available, nobody asked`);
        if (!usable.length) return reply(head.join('\n\n'));
        return this.finishNear(m, { ctx }, head.join('\n\n'), reply, t);
      }
      head.push(
        t(
          `${nearQueue.length} part number(s) did not match exactly, but a close one is available. Let us check them one by one.`,
          `${nearQueue.length} part number exact nahi mile, par milta-julta part hai. Ek ek karke confirm kar lete hain.`,
        ),
      );
      nearAsk.set(m.chatId, { at: Date.now(), queue: nearQueue, done: 0, total: nearQueue.length, ctx: ctx || null });
      store.log(this.key, `${nearQueue.length} closest match(es) to offer one by one, ${noMatch.length} not available, ${unknown.length} to a person`);
      return this.askNear(m, head.join('\n\n'), reply, t);
    }

    // Some numbers only ever ask. They are answered properly and then left
    // alone: no cart is built, nothing is remembered to confirm, and they are
    // never asked "confirm?" about an order they were never going to place.
    if (this.inquiryOnly(m.from, m.chatId) && usable.length) {
      // One grouped list (founder, 8 Oct): what is here, on order and not on
      // the portal together — the not-found group out of the question below.
      const g = availability.groupedList(usable, m.chatId, { notFound: nfRows });
      store.log(this.key, `inquiry-only number ${m.from}: answered ${usable.length} line(s), no draft`);
      const NL = String.fromCharCode(10, 10);
      // Two or more groups: one message each (founder, 8 Oct).
      const several = g.blocks.length > 1;
      // A SALESMAN with no customer picked yet: the parts are kept, and he
      // is asked whose order it is — by phone or GST number, so the portal
      // and Odoo know who is billed and where it ships (founder, 25 Sep).
      // Answered, the parts become that customer's draft.
      if (salesOrder.isSalesPerson(m.from) && !(config.inquiryOnlyNumbers || []).includes(store.normPhone(m.from))) {
        salesOrder.holdItems(m.chatId, usable);
        // Lines still to choose: "whose order?" comes after the last one.
        if (!firstQuestion) salesOrder.orderAsked(m.chatId);
        const n = salesOrder.heldCount(m.chatId);
        const ask = t(
          `To order ${n > 1 ? 'these ' + n + ' parts' : 'this'}, which customer is it for? Send the customer's ${salesOrder.mobileOnly() ? '10-digit mobile number' : 'phone number or GST number'}.`,
          `Order karna hai to ${n > 1 ? 'ye ' + n + ' parts' : 'ye'} kis customer ke liye hai? Customer ka ${salesOrder.mobileOnly() ? '10 digit mobile number' : 'phone number ya GST number'} bhejiye.`,
        );
        const tail = [askInsideList, firstQuestion || ask].filter(Boolean).join(NL);
        if (several) return sendGrouped(g, { tail }).then(() => true);
        return reply([g.text, tail].filter(Boolean).join(NL));
      }
      const tail = [askInsideList, firstQuestion].filter(Boolean).join(NL);
      if (several) return sendGrouped(g, { tail }).then(() => true);
      return reply(tail ? g.text + NL + tail : g.text);
    }
    const checking = resolved.filter((l) => l.source === 'unknown');
    if (!usable.length) {
      // Never leave the customer with silence. Before this, a message whose
      // every line went to a human got no reply at all — they sat watching an
      // empty chat while the helper was being asked behind the scenes.
      if (askText) return reply(askText);
      // Still no answer from the portal: the list is checked again in a few
      // minutes and the answer sent on its own — "thodi der mein batata hoon"
      // is kept. Twice; after that they are told plainly to send it again.
      if (checking.length && checking.length === resolved.length) {
        const round = Number(opts._portalRetry) || 0;
        if (round >= 2) {
          store.log(this.key, `${m.chatId}: portal still not answering for ${checking.length} line(s) — asked to send again`);
          return reply(
            t(
              `I could not check these ${checking.length} item(s) right now. Please send the list again in a little while.`,
              `Ye ${checking.length} item abhi check nahi ho paaye. Thodi der baad list dobara bhejiye.`,
            ),
          );
        }
        const later = { ...m, _capture: undefined, _desk: m._desk };
        let led = false;
        const lateReply = async (text) => {
          const lead = led ? '' : t(`Your list of ${requestedLines.length} item(s), checked again:`, `Aapki ${requestedLines.length} item ki list dobara check ki:`);
          led = true;
          const out = [lead, text].filter(Boolean).join('\n\n');
          const id = await this.transport.sendToChat(m.chatId, out);
          conversation.record(m.chatId, 'us', out);
          rememberMsg(m.chatId, id, 'us', out);
          return true;
        };
        setTimeout(() => {
          this.processOrderLines(later, requestedLines, lateReply, heading, { ...opts, _portalRetry: round + 1 }).catch((e) =>
            store.log(this.key, `${m.chatId}: list checked again — failed: ` + String((e && e.message) || e).slice(0, 120)),
          );
        }, 3 * 60 * 1000).unref?.();
        store.log(this.key, `${m.chatId}: portal not answering for ${checking.length} line(s) — checked again in 3 min (round ${round + 1})`);
        if (round > 0) return true; // they were told already
      }
      if (checking.length) {
        const names = checking.map((l) => availability.displayName(l));
        return reply(
          checking.length === 1
            ? t(
                `I am checking ${names[0]} and will get back to you shortly`,
                `${names[0]} check kar raha hoon, thodi der mein batata hoon`,
              )
            : t(
                `I am checking these ${names.length} items and will get back to you shortly\n${names.map((n) => '• ' + n).join('\n')}`,
                `Ye ${names.length} item check kar raha hoon, thodi der mein batata hoon\n${names.map((n) => '• ' + n).join('\n')}`,
              ),
        );
      }
      return reply(
        t(
          'I am checking this part and will confirm shortly',
          'Ye part check kar raha hoon, thodi der mein confirm karke batata hoon',
        ),
      );
    }

    // A part number with no quantity is a question, not an order for one.
    // Answer what we have, then ask how many — and keep those items out of the
    // cart until the customer says. Before this, "58330M85L00 -" became a
    // draft line and the reply carried "*YES* = confirm" under it.
    const needQty = usable.filter((l) => l.qtyMissing);
    if (needQty.length) {
      askQty.ask(
        m.chatId,
        needQty.map((l) => ({ item: l.requested || l.item, ref: l.ref, key: l.key, desc: l.desc })),
      );
      const priced = usable.filter((l) => !l.qtyMissing);
      const shown = needQty.map((l) => availability.describe(l, m.chatId)).join('\n');
      const question =
        needQty.length === 1
          ? t('How many do you need?', 'Kitni quantity chahiye?')
          : t('How many of each do you need?', 'Har item ki kitni quantity chahiye?');
      // Anything they DID give a quantity for still goes into the cart, and is
      // acknowledged above the question so the two do not read as one thing.
      if (priced.length) {
        const order2 = orders.getOrCreateDraft(m.chatId, m.from);
        if (ctx) order2.portalCustomer = ctx;
        orders.addLines(order2, priced, { replace: opts.fromPhoto === true });
        return reply([orders.ack(priced, order2, unknown), shown, question, askText].filter(Boolean).join('\n\n'));
      }
      return reply([shown, question, askText].filter(Boolean).join('\n\n'));
    }

    // THE STAFF ASSISTANT SAYING THE SAME LINES AGAIN is not more of them (8
    // Oct, live, Bhupendra: his "Final" reached the desk as "order karna hai
    // 9310303071 P001061 8" — the line already in the cart — and P001061 x8
    // became x16). Within a few minutes of the cart being quoted, lines that
    // are exactly what it holds, part for part and quantity for quantity, are
    // not added again: the cart is shown and the punch asked.
    const held = m._desk && opts.fromPhoto !== true ? orders.findDraft(m.chatId) : null;
    if (held && held.lines.length && Date.now() - Date.parse(held.quotedAt || 0) < 5 * 60 * 1000) {
      const np = (x) => availability.normPart(x.partNo || x.item || '');
      const same = usable.length && usable.every((l) => held.lines.some((h) => np(h) === np(l) && Number(h.qty) === Number(l.qty)));
      if (same) {
        if (ctx) held.portalCustomer = ctx;
        held.confirmAskedAt = new Date().toISOString();
        store.save();
        store.log(this.key, `${held.id}: the same ${usable.length} line(s) sent again — not added twice; asking to punch`);
        return reply(t(`${orders.summary(held)}\n\nShall I place this order?`, `${orders.summary(held)}\n\nYe order punch kar dun?`));
      }
    }

    const order = orders.getOrCreateDraft(m.chatId, m.from);
    // If that call retired a stale cart, say so — once. Silently dropping the
    // items they sent two days ago is how a customer ends up thinking we lost
    // their order.
    const expiredNote = orders.takeExpiredNotice(m.chatId);
    if (ctx) order.portalCustomer = ctx; // carried into analyze + confirm
    orders.addLines(order, usable, { replace: opts.fromPhoto === true });
    // So a bare "Add 2pc" in the next message knows what it is talking about.
    askQty.remember(
      m.chatId,
      usable.map((l) => ({ item: l.requested || l.item, ref: l.ref, key: l.key, desc: l.desc })),
    );

    // A customer who sent a spreadsheet gets a spreadsheet back. Seventy lines
    // in a chat bubble cannot be read, and cannot be checked against the file
    // they sent — which is the only copy they have. Only these customers; a
    // typed two-line order still gets a typed answer.
    if (opts.fromSheet && this.transport.sendDocument) {
      try {
        const buf = sheet.buildReplySheet(order);
        const name = (m.fileName || 'order').replace(/\.[^.]+$/, '') + ' - availability.xlsx';
        await this.transport.sendDocument(
          m.chatId,
          buf,
          name,
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          `${expiredNote ? expiredNote + '\n' : ''}${heading || ''}\n${order.lines.length} item — ${t('confirm?', 'confirm karun?')}`.trim(),
        );
        // Remembered, so "what is available?" next is answered from this file (core/sheetJobs, 17 Dec).
        const sj = require('../core/sheetJobs').done(m.chatId, { file: name, lines: order.lines });
        conversation.record(m.chatId, 'us', `📄 [Excel file sent: ${name} — ${sj.items} items: ${sj.inStock} in stock, ${sj.partial} partly, ${sj.none} not in stock]`);
        return true;
      } catch (e) {
        // Fall through to the text reply rather than leaving them with nothing.
        store.log(
          this.key,
          'reply sheet failed, sending text: ' + String((e && e.message) || e).slice(0, 120),
        );
      }
    }

    // Printing the WHOLE cart is right for a photo holding 27 parts — the
    // customer has no idea what the bot read off it. It is wrong for the way
    // this trade actually sends photos: one box, held up to the camera, thirty
    // times a morning. In the Kalra Motor replay 72 of 86 photos showed a
    // single part, and each reply came back averaging 7.2 lines — one of them
    // 32 — because the cart is reprinted every time. The customer sends one
    // box and gets back everything they have sent since breakfast.
    //
    // So the test is what THIS photo produced, not that it was a photo.
    const wholeCartIsTheNews = requestedLines.length >= 3 && (opts.fromPhoto || !opts.quiet);
    // The grouped list (founder, 8 Oct), one message per group — unless the
    // file carried several of the customer's own order numbers, which keep
    // their own grouping.
    const manyRefs = new Set(order.lines.map((l) => l.ref).filter(Boolean)).size > 1;
    const grouped = wholeCartIsTheNews && !manyRefs ? availability.groupedList(order.lines, m.chatId, { notFound: nfRows }) : null;
    const body = wholeCartIsTheNews
      ? `${heading || `Order ${order.id}:`}\n${grouped ? grouped.text : orders.summary(order)}${firstQuestion ? '' : `\n\n${t('Confirm sir?', 'Confirm karun sir?')}`}`
      : (heading && !opts.fromPhoto ? heading + '\n' : '') + orders.ack(usable, order, unknown);
    const msg = expiredNote ? `${expiredNote}\n\n${body}` : body;
    // Ask for the confirmation once they stop adding parts, not on every line.
    // A photo of several parts already asks, under the list: that IS the ask.
    // A second one 40 s later repeated all 30 lines (13 Sep, live).
    // Lines still to choose: the confirm comes with the final draft.
    if (firstQuestion) {
      cancelConfirmNudge(m.chatId);
    } else if (wholeCartIsTheNews && !opts.quiet) {
      cancelConfirmNudge(m.chatId);
      order.confirmAskedAt = new Date().toISOString();
      store.save();
    } else {
      this.askToConfirmLater(m, t);
    }
    // The caller sends its own fuller message (salesOrder's check before a
    // punch), so this one would only say half of it first.
    if (opts.quiet) return true;
    // In stock, on order, to choose, not on the portal: one message each,
    // "confirm?" under the last (founder, 8 Oct). Every message is numbered
    // the same way, so "9 no. hata do" swiped onto any of them works.
    if (grouped && grouped.blocks.length > 1) {
      const ids = await sendGrouped(grouped, {
        lead: [expiredNote, heading || `Order ${order.id}:`].filter(Boolean).join('\n\n'),
        tail: [askInsideList, firstQuestion || t('Confirm sir?', 'Confirm karun sir?')].filter(Boolean).join('\n\n'),
      });
      for (const id of ids) lists.remember(m.chatId, id, grouped.numbered);
      return true;
    }
    const below = grouped ? [askInsideList, firstQuestion].filter(Boolean).join('\n\n') : askText;
    const outText = below ? `${msg}\n\n${below}` : msg;
    // Same styling as reply(), reached directly: this runs in its own method,
    // outside the handleMessage closure that defines say().
    // The staff agent reads this and writes its own (handleMessage, m._capture).
    if (m._capture) {
      m._capture(outText);
      return true;
    }
    const styled = profiles.polish(m.from, outText);
    const sentId = await this.transport.sendToChat(m.chatId, styled);
    conversation.record(m.chatId, 'us', styled);
    rememberMsg(m.chatId, sentId, 'us', styled);
    // Only a NUMBERED reply can be answered with "Leave 9no. Item", and the
    // cart summary is the only numbered thing the bot sends.
    if (wholeCartIsTheNews) lists.remember(m.chatId, sentId, grouped ? grouped.numbered : order.lines);
    return true;
  }

  // Availability question, no quantities yet.
  async answerInquiry(items, m) {
    const t = lang.for(m && m.chatId);
    const chatId = (m && m.chatId) || null;

    // A part named in WORDS is not a part number. The portal's analyze only
    // understands numbers, so "Maruti Suzuki Swift ka bumper" came back
    // unidentified and the customer was told "check karke batata hoon" — no
    // price, no stock, and nobody actually checking. 21 Sep, live: three voice
    // notes about a Swift bumper in one chat, all answered that way.
    //
    // So look the name up in the catalogue first, exactly as an order line
    // already does (processOrderLines). An inquiry and an order ask the same
    // question about the same catalogue; only the quantity differs.
    const lines = [];
    for (const raw of items) {
      const item = String(raw || '').trim();
      if (!item || !availability.isNameQuery(item)) {
        lines.push({ item, qty: 1 });
        continue;
      }
      let top = [];
      try {
        const hits = await availability.byName(vehicle.narrow(chatId, chatId ? withSpokenCar(chatId, item) : item));
        top = (hits && hits.top) || [];
      } catch (e) {
        store.log(this.key, `inquiry: catalogue lookup failed for "${item}": ${String((e && e.message) || e).slice(0, 80)}`);
      }
      // One part asked about by name: answer it the way a price question is
      // answered - what it is, its price, whether we have it, how many. The
      // bare "Stock check: 13780M55R50 - hai" told them nothing they could
      // order from (22 Sep, live).
      const asText = async (x) => x;
      // Same rule as the order path: one row that contradicts the question
      // is shown, not quoted (see availability.matchTrustworthy).
      const trustedOne = top.length === 1 && availability.matchTrustworthy(item, top[0]);
      if (items.length === 1 && m && trustedOne) {
        store.log(this.key, `"${item}" -> ${top[0].partNo} by name (only match)`);
        // Keep what it cost us to find. The next customer asking this way
        // is a vector lookup, not another search (core/parts.remember).
        parts.remember({ partNo: top[0].partNo, name: top[0].name }).catch(() => {});
        return this.quoteForOrder(m, [{ partNo: top[0].partNo, name: top[0].name, requested: item }], asText, t);
      }
      if (items.length === 1 && m && top.length >= 1) {
        store.log(this.key, `"${item}" -> ${top.length} catalogue matches; showing them priced`);
        return this.offerPriced(m, { base: item, qty: 1, rate: true }, top, top.length, asText, t);
      }
      if (top.length === 1 && availability.matchTrustworthy(item, top[0])) {
        store.log(this.key, `"${item}" -> ${top[0].partNo} by name (only match)`);
        // Keep what it cost us to find. The next customer asking this way
        // is a vector lookup, not another search (core/parts.remember).
        parts.remember({ partNo: top[0].partNo, name: top[0].name }).catch(() => {});
        lines.push({ item: top[0].partNo, qty: 1, requested: item });
        continue;
      }
      if (top.length >= 1 && chatId) {
        // Several parts carry that name — front or rear, which car. Ask the
        // way the counter would rather than quoting one of them at random.
        store.log(this.key, `"${item}" -> ${top.length} catalogue matches; asking which`);
        const q = clarify.nextQuestion(top, [], chatId);
        if (q) {
          clarify.ask(chatId, { base: item, qty: 1 }, q);
          return q.text;
        }
        return clarify.offer(chatId, { base: item, qty: 1 }, top);
      }
      lines.push({ item, qty: 1 });
    }

    const resolved = await availability.resolve(lines);
    if (m) {
      inquiries.recordMany(resolved, { customer: m.from, chatId: m.chatId });
      focus.remember(m.chatId, resolved);
    }
    // A part number the portal does not have. This used to say "confirming the
    // exact part, will get back to you" - and nobody was asked, so nobody came
    // back (14 Sep, live: "71771M76T10 / 71721M74T00", then "?" and "......??"
    // got the same line again). Say what the portal has instead, with the
    // closest part numbers and their stock, as the photo reply already did.
    const unknown = resolved.filter((l) => l.source === 'unidentified' && (ai.partNumberIn(String(l.requested || l.item || '')) || /^\d{7,13}$/.test(String(l.item || ''))));
    let near = new Map();
    if (unknown.length) {
      const ctx = m ? route.onBehalfOf(m) : null;
      near = await this.nearParts(unknown.map((l) => l.requested || l.item), { ctx: ctx || null, t });
    }
    // Anything else the portal could not place - a part number with no close
    // match, or a part described in words ("cartrend wiper blade 16 number")
    // - goes to a person, with who is asking and everything they sent. What
    // that person said before about the same thing is answered straight away
    // (founder, 22 Sep). A customer on the sales desk is never sent there.
    const ask = [];
    const taught = new Map();
    if (m && !salesOrder.isSalesPerson(m.from)) {
      for (const l of resolved) {
        if (l.source !== 'unidentified') continue;
        const asked = l.requested || l.item;
        if (unknown.includes(l) && near.get(asked)) continue;
        const n = knowledge.findNote(asked);
        if (n) taught.set(l, n.answer);
        else ask.push(l);
      }
      const onBehalf = route.onBehalfOf(m);
      const who = onBehalf || (await customers.resolve(m.from).catch(() => null));
      for (const l of ask) {
        await escalation.create(this, {
          chatId: m.chatId,
          customerPhone: m.from,
          customerMessageId: m.id || null,
          item: l.requested || l.item,
          partNo: ai.partNumberIn(String(l.requested || l.item || '')) || null,
          reason: ai.partNumberIn(String(l.requested || l.item || '')) ? 'NOT_IN_CATALOGUE' : 'NO_PART_NUMBER',
          qty: l.qty || 1,
          kind: 'inquiry',
          customerName: (who && who.name) || m.profileName || m.chatName || null,
          context: m.body || null,
        });
      }
    }
    const shown = resolved
      .map((l) => {
        const asked = l.requested || l.item;
        if (taught.has(l)) return `${asked} - ${taught.get(l)}`;
        if (ask.includes(l)) return t(`${asked} - checking with the team, will confirm shortly`, `${asked} - team se check karke batata hoon`);
        if (!unknown.includes(l)) return availability.describe(l, m && m.chatId);
        const close = near.get(asked);
        return close
          ? t(`${asked} - not on the portal; closest: ${close.join(', ')}`, `${asked} - portal pe nahi mila; milta-julta: ${close.join(', ')}`)
          : t(`${asked} - not on the portal. Please check the part number.`, `${asked} - portal pe nahi mila. Part number check kar lijiye.`);
      })
      .join('\n');
    // NOT IN STOCK, ONLY ASKED ABOUT: a salesman is asked, after this answer,
    // whether to book the missing parts as an advance order on the portal
    // (core/etaInquiry).
    if (m && !m.isGroup && salesOrder.isSalesPerson(m.from)) {
      try {
        const cx = route.onBehalfOf(m);
        let who = null;
        try {
          who = require('../core/staffDirectory').whoIsSync(m.from).name || null;
        } catch (_) {
          who = null;
        }
        if (cx) require('../core/etaInquiry').offer(this, { chatId: m.chatId, customer: cx, lines: resolved, requestedBy: who || '+' + store.normPhone(m.from), customerChat: this.customerChatOf({ requestedBy: who || 'x', chatId: m.chatId, portalCustomer: cx }) });
      } catch (e) {
        store.log(this.key, 'purchase question for an inquiry not offered: ' + String((e && e.message) || e).slice(0, 80));
      }
    }
    return t(
      `Stock check:\n${shown}\n\nSend items with quantities to place an order.`,
      `Stock check:\n${shown}\n\nQuantity ke saath item bhej dijiye, order bana deta hoon.`,
    );
  }

  // Live status. FOUNDER'S RULE: only TWO statuses ever reach a customer —
  // "packed and ready for dispatch" and "delivered". More than that and
  // "customer ko pagal ho jayega".
  // "So bn gya?", "order kahan hai", "Billed or not?" - answered from the
  // PORTAL, where the order really is (founder, 13 Sep: "order status check
  // krke ans dena"). Before this it read state.json, where nothing ever marks
  // an order packed or delivered, so every placed order was "being processed"
  // forever. The list still being built and a draft SO waiting for "Sahi
  // hai?" exist only here, so those are said first.
  async orderStatus(m) {
    const t = lang.for(m.chatId);
    const draft = orders.findDraft(m.chatId);
    if (draft && draft.lines.length) {
      return t(
        `Your order is not placed yet - it is waiting for your OK:\n${orders.summary(draft)}`,
        `Order abhi lagaya nahi hai - bas aapke OK ka wait hai:\n${orders.summary(draft)}`,
      );
    }
    const review = soReview.get(m.chatId);
    if (review && (review.orderIds || []).length) {
      return t(
        `Draft SO ${review.orderIds.join(', ')} is punched and waiting for your check - all good?`,
        `Draft SO ${review.orderIds.join(', ')} punch ho gaya hai, aapke check ka wait hai - sahi hai?`,
      );
    }
    // Whose orders: the customer a salesman is speaking for, else the sender's
    // own account on the portal.
    const lookup = require('../core/customerLookup');
    const onBehalf = route.onBehalfOf(m);
    let row = null;
    try {
      row = onBehalf && onBehalf.name ? { name: onBehalf.name } : await lookup.ownRow(m.from);
    } catch (e) {
      store.log(this.key, 'order status: account lookup failed: ' + String((e && e.message) || e).slice(0, 90));
    }
    if (row && row.name) {
      store.log(this.key, `order status for ${row.name} - from the portal`);
      // WHERE THE CUSTOMER READS IT — a group, or their own chat — short and
      // plain (lookup.ordersPlain, founder 29 Oct); our agent's own chat keeps
      // the full view.
      const customerSees = m.isGroup || m.whapiGroup || m.sensibotGroup || !salesOrder.isSalesPerson(m.from);
      return customerSees ? lookup.ordersPlain(row, t) : lookup.ordersFor(row, t);
    }
    return this.localOrderStatus(m, t);
  }

  // No portal account to ask: what this chat itself placed.
  localOrderStatus(m, t) {
    const mine = store
      .orders()
      .filter((o) => o.chatId === m.chatId || store.normPhone(o.customer) === m.from);
    const order = [...mine].reverse().find((o) => o.status !== 'cancelled');
    if (!order)
      return t(
        'No recent order found for you. Send the items you need and I will get it started!',
        'Aapka koi recent order nahi mila. Jo item chahiye bhej dijiye, main shuru kar deta hoon!',
      );
    if (order.status === 'draft') {
      return t(
        `Your order ${order.id} is ready - just waiting for your OK:\n${orders.summary(order)}`,
        `Aapka order ${order.id} tayyar hai - bas aapke OK ka wait hai:\n${orders.summary(order)}`,
      );
    }
    if (order.status === 'delivered') {
      return t(
        `📦 Your order *${order.soNumber}* has been delivered. Thank you!`,
        `📦 Aapka order *${order.soNumber}* deliver ho gaya hai. Dhanyavad!`,
      );
    }
    if (order.status === 'packed') {
      return t(
        `📦 Your order *${order.soNumber}* is packed and ready for dispatch.`,
        `📦 Aapka order *${order.soNumber}* pack ho gaya hai, dispatch ke liye taiyar hai.`,
      );
    }
    return t(
      `Your order *${order.soNumber}* is being processed. I will update you as soon as it is packed and ready for dispatch.`,
      `Aapka order *${order.soNumber}* process ho raha hai. Pack hote hi aapko update kar dunga.`,
    );
  }

  // related items not already in the order (map editable in the console)
  crossSellFor(lines) {
    const map = store.load().crossSell || {};
    const suggestions = [];
    const has = (name) =>
      lines.some((l) => availability.sameItem(l.item, name)) ||
      suggestions.some((s) => availability.sameItem(s, name));
    for (const l of lines) {
      for (const [item, related] of Object.entries(map)) {
        if (!availability.sameItem(item, l.item)) continue;
        for (const r of related) if (!has(r)) suggestions.push(r);
      }
    }
    return suggestions.slice(0, 4);
  }

  // Credit Note issued for a customer -> share it on WhatsApp
  async shareCreditNote({ customerPhone, cnNumber, amount, reason }) {
    const cn = {
      id: 'CN-' + Date.now(),
      cnNumber: cnNumber || 'CN-' + store.nextSeq('order'),
      customerPhone: store.normPhone(customerPhone),
      amount,
      reason: reason || '',
      createdAt: new Date().toISOString(),
      sharedAt: null,
    };
    store.load().creditNotes.push(cn);
    await this.transport.sendText(
      cn.customerPhone,
      `📄 *Credit Note ${cn.cnNumber}* of Rs.${amount} has been issued to you` +
        (reason ? ` (${reason})` : '') +
        `. It has been adjusted in your ledger.`,
    );
    cn.sharedAt = new Date().toISOString();
    store.save();
    store.log(this.key, `credit note ${cn.cnNumber} (Rs.${amount}) shared with ${cn.customerPhone}`);
    return cn;
  }

  // marketing broadcast to every known customer
  async broadcastOffer(text) {
    const targets = store.customers().map((c) => c.phone);
    for (const phone of targets) await this.transport.sendText(phone, text);
    store.load().offers.push({
      id: 'OFF-' + Date.now(),
      text,
      sentTo: targets.length,
      createdAt: new Date().toISOString(),
    });
    store.save();
    store.log(this.key, `offer broadcast sent to ${targets.length} customer(s)`);
    return targets.length;
  }
}

module.exports = CustomerBot;
module.exports._bubbles = bubbles;
