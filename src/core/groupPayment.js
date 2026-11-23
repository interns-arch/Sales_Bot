'use strict';
// A PAYMENT PHOTO IN A GROUP, AND WHOSE IT IS (founder, 31 Oct; 2 Nov: "bot
// don't ask to confirm customer bot take all the info agent give and send that
// msg in collection group", in every group, taken over or not).
//
// FROM A CUSTOMER'S GROUP, OR A CUSTOMER'S OWN NUMBER: STRAIGHT TO THE COLLECTION GROUP, for that customer.
//
// ANYWHERE ELSE THE BOT ALWAYS ASKS, IN THAT GROUP, AS A REPLY ON THE PHOTO, AND IT DOES NOT GO UNTIL SOMEONE
// CONFIRMS (founder, 5 Nov: "bot always ask about the customer in same group by reply on that image or msg if
// agent or member not confirm then bot not send in collection group"; this replaces 2 Nov's "nothing is asked";
// live, Amit's Rs 2,400: asked at 11:55:01, in the collection group a second later, "yes" at 11:55:48).
//   * words that fit one customer: "kya ye X ka hai? (haan / nahi)"
//   * words that fit several: the list, with who each one is
//   * no words, or nothing fits: "kis customer ka hai?"
// A photo with no words waits a moment for the words that often follow it (live: 26 seconds, Jyoti
// Lubricants), then is asked about. "Nahi" keeps it, and asks whose. The sender or any of our people may answer.
// Nobody answers: asked again after 30 minutes, the admins told after 3 hours, and it stays until someone does.
// It is never sent by itself, and a restart keeps it. An agent's cash note is words, not a photo: as before,
// asked about only when the name is not clear.
// Held in memory for two hours (the photo is too big for state.json), and in a file of its
// own so a restart does not lose a payment.
const WAIT_MS = 2 * 60 * 60 * 1000;
// The agent's words count as the answer this long after the photo or the
// bot's last question — unless they swipe-reply to it, which always counts.
const ANSWER_MS = 30 * 60 * 1000;
// How long a photo with no words waits for them.
const timing = { wordsMs: 60 * 1000, askAgainMs: 30 * 60 * 1000, tellAdminsMs: 3 * 60 * 60 * 1000 };

const held = new Map(); // group chat id -> { photoId, from, at, askedAt, photo, caption, ocr, earlier }
const sent = new Map(); // the photo's hash -> when it was taken up
const SENT_KEEP_MS = 24 * 60 * 60 * 1000;
const hashOf = (base64) => require('crypto').createHash('sha1').update(String(base64)).digest('hex');

// Is this the first time this exact photo is seen? Marked at once: a copy may be a moment behind it.
function firstTime(base64, now = Date.now()) {
  for (const [k, at] of sent) if (now - at > SENT_KEEP_MS) sent.delete(k);
  const k = hashOf(base64);
  if (sent.has(k)) return false;
  sent.set(k, now);
  return true;
}
// It did not reach the collection group: the same photo may be sent again.
const forget = (base64) => sent.delete(hashOf(base64));

const heldFile = () => require('path').join(require('../config').dataDir, 'group-payments-held.json');
function persist() {
  try {
    const fs = require('fs');
    if (!held.size) return void fs.rmSync(heldFile(), { force: true });
    fs.writeFileSync(heldFile(), JSON.stringify([...held.entries()]));
  } catch (_) {
    /* in memory still */
  }
}
// After a restart: what was waiting, back in memory at once. Read when the bot starts, not 30 seconds
// later (live: a photo that came in those seconds was taken for one from before the restart, and sent).
function loadSaved() {
  try {
    const rows = JSON.parse(require('fs').readFileSync(heldFile(), 'utf8'));
    const out = [];
    for (const [key, h] of rows) {
      if (held.has(key)) continue;
      held.set(key, h);
      out.push({ key, h });
    }
    return out;
  } catch (_) {
    return [];
  }
}
// Every photo in this chat waiting for an answer about whose it is.
const askedIn = (chatId) => [...held.entries()].filter(([k, h]) => k.startsWith(chatId + '~') && h.options).map(([key, h]) => ({ key, h }));
const allAsked = () => [...held.entries()].filter(([, h]) => h.options).map(([key, h]) => ({ key, h }));
// ANOTHER OF OUR PEOPLE ANSWERING. A swipe says which photo; with no swipe, only if there is just one.
function askedFor({ chatId, from, contextId = null }) {
  const me = String(from || '').replace(/\D/g, '').slice(-10);
  const others = askedIn(chatId).filter(({ h }) => String(h.from || '').replace(/\D/g, '').slice(-10) !== me);
  if (contextId) {
    const hit = others.find(({ h }) => h.photoId === contextId || (h.ourIds || []).includes(String(contextId)));
    if (hit) return { ...hit, swipe: true };
  }
  return others.length === 1 ? { ...others[0], swipe: false } : null;
}
// With no swipe a word is only an answer if it says which: the number, or a name that fits one. A plain
// "ok" from someone in the group may be about anything, and must not send a payment.
function pickOption(text, h) {
  const t = String(text || '').trim();
  const options = (h && h.options) || [];
  if (!t) return null;
  if (/^\d{1,2}$/.test(t)) return options[Number(t) - 1] || null;
  if (t.length < 3 || YES.test(t) || NO.test(t) || CANCEL.test(t)) return null;
  const fits = options.filter((o) => sameName(t, o.name));
  return fits.length === 1 ? fits[0] : null;
}
// Each person's photos wait apart: two agents in one group do not answer for each other.
const keyOf = (chatId, from) => chatId + '~' + String(from || '').replace(/\D/g, '').slice(-10);

function get(chatId) {
  const h = held.get(chatId);
  // What was asked about does not run out: it is someone's money, waiting for an answer.
  if (h && !h.options && Date.now() - h.at > WAIT_MS) {
    held.delete(chatId);
    return null;
  }
  return h || null;
}
// A PHOTO ALREADY ASKED ABOUT KEEPS ITS OWN QUESTION (founder, 11 Nov; live, Sales Experts, 10 Nov: Amit's two Usman
// Automobile photos, one already asked "kya ye Usman Automobile ka hai?", were carried under his later Sapna photo,
// and one "haa" for Sapna sent all three as Sapna Motors). Only photos still waiting for words go together with the
// next; one that was asked about is set aside under a key of its own, and answered on its own.
const parkedOf = (key) => [...held.entries()].filter(([k]) => k.startsWith(key + '#')).sort((a, b) => (a[1].at || 0) - (b[1].at || 0));
function hold(chatId, rec) {
  const was = get(chatId);
  let earlier = [];
  if (was && Array.isArray(was.options)) held.set(chatId + '#' + (was.photoId || was.at || Date.now()), was);
  else if (was) earlier = [...(was.earlier || []), was];
  held.set(chatId, { askedAt: Date.now(), ...rec, earlier, at: Date.now() });
  persist();
  return held.get(chatId);
}
// Answered and gone: the sender's next photo set aside comes back as theirs, so their next answer is about it.
const drop = (chatId) => {
  const gone = held.delete(chatId);
  if (!String(chatId).includes('#')) {
    const next = parkedOf(chatId).pop();
    if (next) {
      held.delete(next[0]);
      held.set(chatId, next[1]);
    }
  }
  persist();
  return gone;
};
// A SWIPE SAYS WHICH PHOTO, whoever sent it, the sender's own older one too.
function swipedTo({ chatId, contextId = null }) {
  if (!contextId) return null;
  const hit = askedIn(chatId).find(({ h }) => h.photoId === String(contextId) || (h.ourIds || []).includes(String(contextId)));
  return hit ? { ...hit, swipe: true } : null;
}
// How many questions this sender has open in this chat.
const openOf = (chatId, from) => {
  const me = String(from || '').replace(/\D/g, '').slice(-10);
  return askedIn(chatId).filter(({ h }) => String(h.from || '').replace(/\D/g, '').slice(-10) === me).length;
};

// Is this message the agent's answer about the held photo? A swipe-reply to
// the photo (or to the bot's question on it) always is; otherwise only the
// same person, soon after, in a few words.
function isAnswer(h, m, ourIds = []) {
  if (!h || m.hasMedia) return false;
  const text = String(m.body || '').trim();
  if (!text) return false;
  if (m.contextId && (m.contextId === h.photoId || ourIds.includes(m.contextId))) return true;
  const same = String(m.from || '').replace(/\D/g, '').slice(-10) === String(h.from || '').replace(/\D/g, '').slice(-10);
  if (same && Date.now() - (h.askedAt || h.at) < ANSWER_MS) return true;
  // THEIR OWN LATE "HAAN" (live, 10 Nov: Amit's "Haan" 31 minutes after "kya ye Sapna Motors ka hai?" was not read):
  // a haan, nahi or number from the sender, when this is the only question of theirs open.
  const short = text.split(/\s+/).length <= 3 && (YES.test(text) || NO.test(text) || /^\d{1,2}$/.test(text));
  return same && short && Array.isArray(h.options) && openOf(m.chatId, m.from) <= 1;
}

// THE CUSTOMER THEIR WORDS NAME, AMONG THOSE MAPPED TO THIS AGENT on the portal. Only
// one that fits is theirs: none, or several, and nobody is guessed.
const NOISE = new Set(['m', 's', 'ms', 'pvt', 'private', 'ltd', 'limited', 'and', 'the', 'co', 'company']);
const wordsOf = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w && !NOISE.has(w));
function customerOfAgent(words, phone, staffName) {
  return matchForAgent(words, phone, staffName).exact;
}
// -> { exact: the one customer their whole name fits, options: others it could be }.
function matchForAgent(words, phone, staffName) {
  const said = wordsOf(words);
  if (!said.length) return { exact: null, options: [] };
  const map = require('./agentMap').load();
  const all = Object.values((map && map.byAccount) || {});
  const ten = String(phone || '').replace(/\D/g, '').slice(-10);
  let mine = ten.length === 10 ? all.filter((x) => String(x.agentPhone || '').slice(-10) === ten) : [];
  if (!mine.length) {
    const first = wordsOf(staffName)[0];
    mine = first ? all.filter((x) => wordsOf(x.agent)[0] === first) : [];
  }
  const whole = mine.filter((x) => {
    const n = wordsOf(x.name);
    return n.length && n.every((w) => said.includes(w));
  });
  const big = said.filter((w) => w.length >= 3);
  const inName = (x, w) => wordsOf(x.name).some((n) => n.startsWith(w));
  const part = big.length ? mine.filter((x) => !whole.includes(x) && big.every((w) => inName(x, w))) : [];
  if (whole.length === 1 && !part.length) return { exact: whole[0], options: [] };
  let options = [...whole, ...part];
  // Not all their words fit anyone: those with their first word in the name are related, THE CLOSEST FIRST (founder,
  // 16 Nov: "this customer assign to nirmal then why bot not found the customer?"; live, Jaipur group: Nirmal's
  // "Auto pluse and hardware" for his #1830 Auto Pulse Upgrade And Repair got the first five of his "Auto …"
  // customers by account number, and #1830 was the eleventh). Each is counted by how many of their words are in
  // the name, a slip of spelling too ("pluse" is pulse); two that fit beat one that shares only the first word.
  if (!options.length && big[0]) {
    const hits = (x) => {
      const n = wordsOf(x.name);
      return big.filter((w) => n.some((m) => m.startsWith(w) || nearWord(m, w))).length;
    };
    const share = (x) => {
      const n = wordsOf(x.name);
      return n.length ? n.filter((m) => big.some((w) => m.startsWith(w) || nearWord(m, w))).length / n.length : 0;
    };
    options = mine
      .map((x) => ({ x, hit: hits(x), share: share(x) }))
      .filter(({ x, hit }) => hit >= 2 || (big[0].length >= 4 && inName(x, big[0])))
      .sort((a, b) => b.hit - a.hit || b.share - a.share)
      .map(({ x }) => x);
  }
  return { exact: null, options: options.slice(0, 5) };
}
// CLOSE NAMES, when nothing fits as written (live, 2 Nov: "R.S.M Battery & Inverter ( Paschim
// vihar)" is #8227 R.S.M. BATTERY & INVERTOR, and went as "customer not confirmed"). The spelling
// may differ and a place may be added; the name's first word must be there, and most of the
// name. These are only offered: the agent chooses. -> at most 5 of rows.
function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  let prev = row;
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      // Two letters swapped is one slip ("pluse" for pulse), not two.
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j], prev[j - 2] + 1);
    }
    prev = row;
    row = next;
  }
  return row[b.length];
}
function nearWord(a, b) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5) return false;
  return a.startsWith(b) || b.startsWith(a) || editDistance(a, b) <= (Math.max(a.length, b.length) >= 8 ? 2 : 1);
}
function closeNames(words, rows) {
  const said = wordsOf(words);
  const seen = new Set();
  return (rows || [])
    .map((x) => {
      const name = wordsOf(x.name);
      return { x, name, fit: name.filter((w) => said.some((s) => nearWord(w, s))).length };
    })
    .filter(({ name, fit }) => name.length && fit >= 2 && fit / name.length >= 0.6 && said.some((s) => nearWord(name[0], s)))
    .sort((a, b) => b.fit / b.name.length - a.fit / a.name.length || b.fit - a.fit)
    .filter(({ x }) => !seen.has(Number(x.id)) && seen.add(Number(x.id)))
    .slice(0, 5)
    .map(({ x }) => x);
}
// THE SAME CUSTOMER, WRITTEN TWO WAYS ("R.S.M Battery & Inverter" and "... ( Paschim vihar)").
const sameName = (a, b) => closeNames(a, [{ id: 1, name: b }]).length > 0 || closeNames(b, [{ id: 1, name: a }]).length > 0;
// A POSITIVE REACTION on our question counts as their haan (live, 2 Nov: Ashok's 👍 on "kya ye
// R.S.M. BATTERY & INVERTOR ka hai?" was not read, and it went as "customer not confirmed").
const YES_REACTIONS = new Set(['👍', '❤️', '❤', '👌', '✅', '🙏', '🔥', '💯']);
const isYesReaction = (emoji) => YES_REACTIONS.has(String(emoji || '').replace(/[\u{1F3FB}-\u{1F3FF}]/gu, ''));

// The word to ask the portal's account search with: their first that says something.
const searchWord = (words) => wordsOf(words).find((w) => w.length >= 3) || '';

// CASH AN AGENT SAYS THEY COLLECTED (founder, 2 Nov: "bot also work on cash amount"; live:
// "R.S.M Battery & Inverter ( Paschim vihar) Rs 6357 Cash Received" got no reply). Read by
// the model, only when the word is there. -> { amount, customer, date } or null.
const mentionsCash = (text) => /(^|[^a-z])(cash|nakad|nagad)([^a-z]|$)|नकद|कैश/i.test(String(text || ''));
async function readCashNote(text) {
  const ai = require('./ai');
  if (!ai.modelAvailable() && !ai._stubbed()) return null;
  try {
    const r = await ai._model(
      'A sales agent of a car-parts shop wrote this in a WhatsApp group. Return ONLY JSON {"received": true|false, "amount": <rupees as a number, or null>, "customer": <the customer\'s name or mobile number exactly as written, or null>, "date": <YYYY-MM-DD only if a date is written, or null>}. received is true ONLY when they say cash HAS BEEN collected or received from a customer. It is false for a question, for cash that is still to come ("cash lena hai", "kal cash denge"), for a cash discount, or for a product or an order. The amount is the cash, not a rate or a part price.',
      JSON.stringify({ message: String(text || '').slice(0, 500) }),
      { timeoutMs: 8000 },
    );
    if (!r || r.received !== true || !(Number(r.amount) > 0)) return null;
    return { amount: Number(r.amount), customer: r.customer ? String(r.customer).trim() : null, date: /^\d{4}-\d{2}-\d{2}$/.test(String(r.date || '')) ? r.date : null };
  } catch (_) {
    return null;
  }
}

// "Is it this customer?", or which of these.
const confirmText = (ocr, options) => {
  const what = photoLine(ocr) ? ' (' + photoLine(ocr) + ')' : '';
  // WITH WHO THEY ARE (founder, 2 Nov: "ask about customer to select with his basic info like
  // phone number, address, agent"): names alone do not tell "Sai Car Accessories" apart.
  const about = (o) => {
    const ten = String(o.phone || '').replace(/\.0+$/, '').replace(/\D/g, '').slice(-10);
    const place = String(o.address || '').replace(/\s+/g, ' ').trim().slice(0, 70);
    return [ten.length === 10 ? '📞 +91 ' + ten : null, place ? '📍 ' + place : null, o.agent ? '👤 Agent: ' + o.agent : '👤 Agent: koi nahi'].filter(Boolean).join('\n   ');
  };
  if (ocr && ocr.kind === 'cash') {
    if (options.length === 1) return `💵 ${photoLine(ocr)}: kya ye *${options[0].name}* ka hai?\n   ${about(options[0])}\n(haan / nahi)`;
    return `💵 ${photoLine(ocr)}: kis customer ka hai?\n${options.map((o, i) => `${i + 1}. *${o.name}*\n   ${about(o)}`).join('\n')}\nNumber bhejiye.`;
  }
  if (options.length === 1) return `🧾 Payment photo${what}: kya ye *${options[0].name}* ka hai?\n   ${about(options[0])}\n(haan / nahi)`;
  return `🧾 Payment photo${what}: kis customer ka hai?\n${options.map((o, i) => `${i + 1}. *${o.name}*\n   ${about(o)}`).join('\n')}\nNumber bhejiye.`;
};

const YES = /^(haan|han|ha|haa|hn|yes|y|ok|okay|ji|haan\s*ji|sahi|sahi\s*hai|correct|theek|thik)\b/i;
const NO = /^(nahi|nhi|nai|no|n|galat|wrong|ye\s*nahi|dusra)\b/i;
const CANCEL = /^(cancel|chhodo|chodo|rehne\s*do|stop)\b/i;

const rs = (n) => 'Rs ' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const phoneOf = (p) => {
  const ten = String(p || '').replace(/\D/g, '').slice(-10);
  return ten.length === 10 ? '+91 ' + ten : null;
};

// What the photo says, in one line ("UPI Rs 5,000 · UTR 4123…").
function photoLine(ocr) {
  if (!ocr) return null;
  const kind = { cheque: 'Cheque', upi: 'UPI', bank: 'Bank transfer', cash: 'Cash' }[ocr.kind] || 'Payment';
  return [kind + (ocr.amount != null ? ' ' + rs(ocr.amount) : ''), ocr.number ? (ocr.kind === 'cheque' ? 'cheque no. ' : 'ref ') + ocr.number : null, ocr.bank].filter(Boolean).join(' · ');
}

// A SHORT REPLY TO "WHICH CUSTOMER?": A NAME, OR ASKING BACK? (founder, 3 Nov, Future Force:
// Nirmal's "Q" means "kyu", and it was searched as a name: "here Q means why so bot
// understand this".) Read by the model, with what the words were taught to mean (core/learning).
// -> 'customer' | 'asking' | 'self' | 'other'. No model: only what is long enough to be a name.
// THEIR OWN NAME IS NO CUSTOMER (founder, 13 Nov, "Fix all"; live, Future Force, PAY-MWR8: asked "kya ye Nitya
// Automobile ka hai?", Nirmal wrote "Nirmal / Agent" — himself — and the payment went to an account named Nirmal).
// Read whatever its length, with the agent's own name and what was asked: an order or other talk is 'other'.
async function readAnswer(text, h, opts = {}) {
  return (await readAnswerFull(text, h, opts)).kind;
}
// The same reading, and WHICH ONE of the list the reply picks (founder, 23 Nov; live, Yash Jain: asked "kis customer
// ka hai? 1. … 2. …" for the Rs 23,389 Vivaan payment, he wrote "1st one" — not a bare number, so it was taken as no
// answer and the payment never reached the collection group). The model reads "1st one", "pehla wala", "second",
// "upar wala": -> { kind, pick } — pick is the option's number (1-based) when the reply chooses one, else null.
async function readAnswerFull(text, h, { agentName = null } = {}) {
  const said = String(text || '').trim();
  const fallback = { kind: said.replace(/\s/g, '').length < 3 ? 'other' : 'customer', pick: null };
  const options = (h && h.options) || [];
  const ai = require('./ai');
  if (!ai.modelAvailable() && !ai._stubbed()) return fallback;
  try {
    const r = await ai._model(
      'A car-parts shop\'s bot asked a sales agent in a WhatsApp group which customer a payment belongs to. The agent replied. Return ONLY JSON {"kind":"customer"|"asking"|"self"|"other","pick":<number or null>}. pick: when the bot asked with a numbered list and the reply chooses one of it in any words ("1st one", "pehla wala", "first", "2nd wala", "upar wala" = 1, "last wala" = the last), that option\'s number; else null. customer: the reply tells which customer THIS PAYMENT is for — a yes/no to the name asked, a number from the list, or a customer\'s name or phone. asking: the agent is asking back, why they are being asked or what this is ("kyu", "why", "?"). self: the reply is the agent\'s own name or role (e.g. "<their name> agent", "main hoon", "agent") — that is who sent it, not the customer. other: anything else — an order or a parts list, a remark about another customer\'s order, talk to someone else. When unsure between customer and other, say other. Agents write Hinglish and short forms; "learned" says what some of their words mean.',
      JSON.stringify({ reply: said.slice(0, 400), agentName: agentName || null, learned: require('./learning').wordsIn(said), botAsked: confirmText(h && h.ocr, (h && h.options) || []).slice(0, 300) }),
      { timeoutMs: 8000 },
    );
    if (r && ['customer', 'asking', 'self', 'other'].includes(r.kind)) {
      const n = Number(r.pick);
      const pick = r.kind === 'customer' && Number.isInteger(n) && n >= 1 && n <= options.length ? n : null;
      return { kind: r.kind, pick };
    }
  } catch (_) {
    /* below */
  }
  return fallback;
}

// THE SAME CHEQUE OR UPI REF TWICE (founder, 13 Nov; live, Sales Order: Roshan's cheque 35055741 for Rs 6,00,000 was
// photographed twice in one batch and went to accounts twice, PAY-A4P0 and PAY-QJSP). The photo bytes differ, the
// payment does not: the same number and amount within 30 days, not rejected, is the payment already sent.
function sentBefore(ocr) {
  if (!ocr || !ocr.number || ocr.amount == null || ocr.kind === 'cash') return null;
  const norm = (x) => String(x).replace(/\s+/g, '').toLowerCase();
  for (const r of require('./payments').requests.values()) {
    const o = r && r.ocr;
    if (!o || !o.number || norm(o.number) !== norm(ocr.number) || Number(o.amount) !== Number(ocr.amount)) continue;
    if (r.decided && !r.decided.yes) continue;
    return r;
  }
  return null;
}

// Why they were asked, and the question again.
const whyText = (h) => {
  const options = (h && h.options) || [];
  const why = `Ye ${h && h.ocr && h.ocr.kind === 'cash' ? 'cash' : 'payment'} collection group ko jayega, aur sahi customer ke account mein chadhna chahiye, isliye poochh raha hoon.`;
  return options.length ? `${why}\n\n${confirmText(h.ocr, options)}` : `${why} Customer ka naam ya mobile number bhejiye.`;
};

// What is asked about this one, whichever way it stands.
const questionFor = (h) => ((h.options || []).length ? confirmText(h.ocr, h.options) : askText(h.ocr));
const askText = (ocr) => `🧾 Payment photo mil gayi${photoLine(ocr) ? ' (' + photoLine(ocr) + ')' : ''}. Ye kis customer ka hai? Customer ka naam ya mobile number bhejiye.`;
const sentText = (customer, info, ocr, reqId) =>
  [
    customer.accountId ? `✅ *${customer.name}* (account ${customer.accountId}) ka payment collection group ko bhej diya — ${reqId}.` : customer.unnamed ? `✅ Payment collection group ko bhej diya — ${reqId}.` : `✅ Payment collection group ko bhej diya — ${reqId}. Customer: "${customer.name}" (aapke likhe hue naam se).`,
    info && info.due != null ? `Due on portal: ${rs(info.due)}` : null,
    photoLine(ocr) ? (ocr.kind === 'cash' ? photoLine(ocr) : `Photo: ${photoLine(ocr)}`) : null,
  ]
    .filter(Boolean)
    .join('\n');
const receivedText = () => '✅ Payment ka screenshot mil gaya. Accounts team check karke confirm kar degi — shukriya!';

module.exports = { sentBefore, readAnswer, readAnswerFull,whyText, sameName, isYesReaction, closeNames, searchWord, mentionsCash, readCashNote, loadSaved, askedIn, allAsked, askedFor, swipedTo, openOf, pickOption, questionFor, askText, persist, keyOf, matchForAgent, confirmText, timing, customerOfAgent, get, hold, drop, firstTime, forget, isAnswer, askText, sentText, receivedText, photoLine, YES, NO, CANCEL, ANSWER_MS };
