'use strict';
// A WRONG MRP, REPORTED ON WHATSAPP AND FIXED BY A PERSON.
//
// Founder, 3 Oct: "If any field sales person or customer identify a MRP issue
// then they can message in WhatsApp bot and then it should go to Shubham
// kumar, Alam Sir, ujjwal to check and fix MRP".
//
//   reporter: "16510M65L10 ka MRP galat hai, box pe 445 hai"  (or a label photo)
//   bot  -> reporter:  MRP-0007, sent to the team to check
//   bot  -> the team:  the part, the MRP the portal has now, their words, the photo
//   team -> bot:       "MRP-0007 done" / "MRP-0007 sahi hai" (or a swipe-reply)
//   bot  -> reporter:  fixed (with the new MRP when the team gave one) or
//                      checked and correct; the rest of the team: closed by X
//
// The bot never decides an MRP itself. Whether it is right is a fact about a
// box in somebody's hand, and only a person can check that against the
// portal. So a report is never answered "MRP sahi hai" by the bot, and never
// dropped: it waits until someone on the team closes it.
const config = require('../config');
const store = require('../store');
const chatState = require('./chatState');

const DAY = 24 * 60 * 60 * 1000;
// Open and closed reports, by id. Ninety days: a report nobody has closed is
// still somebody's job, and a closed one is still worth finding by its number.
const issues = chatState.slot('mrpIssues', { maxAgeMs: 90 * DAY });
// The team's copy of a report (its WhatsApp message id) -> the report id, so a
// swipe-reply "ho gaya" closes the right one without the number being typed.
const byMessage = chatState.slot('mrpIssues.byMessage', { maxAgeMs: 90 * DAY });
// A report with no part number and no photo: asked once, and whatever comes
// next is filed with it.
const asking = chatState.slot('mrpIssues.asking');
const ASK_MS = 30 * 60 * 1000;

// ---------------------------------------------------------------- reading

const MRP_RE = /\bm\.?\s?r\.?\s?p\b/i;
// Said only when something is wrong.
const STRONG_RE =
  /\b(galat|galt|glt|wrong|incorrect|mismatch|error|issue|problem|sahi\s*(nahi|nhi|nai)|thi?ee?k\s*(nahi|nhi|nai)|match\s*(nahi|nhi|nai))\b/i;
// Said when something is wrong, and also in an ordinary question about price
// ("MRP change hoga kya?", "discount MRP pe alag hai?") — so these count only
// in a statement that is not about a discount.
const WEAK_RE =
  /\b(update|change|badal\w*|alag|different|purana|old|fix|correct\s*kar\w*|kam\s*(hai|h|likha)|zyada|jyada|jada|zada)\b/i;
const NOT_A_REPORT_RE = /\b(discount|disc|rate\s*kya|kitna|kitne|batao|bataiye|list)\b/i;

function looksLikeReport(text) {
  const s = String(text || '');
  if (!MRP_RE.test(s)) return false;
  // A LIST IS NOT ONE MRP REPORT (founder, 5 Dec; live, Motorrific group: Vimit's 10 lines of damaged / short / extra
  // parts against bills, one of them "MRP Mismatch / Label Issue", went to the MRP team as MRP-0008 for "part
  // CT-DL-26-27"). Three lines or more: the agent reads it as a whole and a person takes it, as such lists were.
  if (s.split(/\r?\n/).filter((l) => l.trim()).length >= 3) return false;
  if (STRONG_RE.test(s)) return true;
  return WEAK_RE.test(s) && !s.includes('?') && !NOT_A_REPORT_RE.test(s);
}

const ID_RE = /\bMRP-(\d{3,})\b/i;
function idIn(text) {
  const m = String(text || '').match(ID_RE);
  return m ? 'MRP-' + m[1] : null;
}

// "sahi hai" — checked, nothing to change. Read BEFORE done, because "MRP sahi
// hai, kuch change nahi kiya" holds a word that looks like work being done.
const CHECKED_RE =
  /(sahi\s*(hai|h)\b|correct\s*(hai|h)\b|already\s*(sahi|correct|theek|thik)|no\s*change|change\s*nahi|galat\s*nahi|wrong\s*nahi|mrp\s*(sahi|correct|theek|thik)\b)/i;
const DONE_RE =
  /(\bdone\b|ho\s*gaya|ho\s*gya|hogaya|hogya|\bfixed\b|fix\s*kar|update\s*kar|\bupdated\b|thi?ee?k\s*kar|sahi\s*kar|kar\s*diya|kar\s*dia|kr\s*diya|kr\s*dia|change\s*kar|badal\s*di|✅|👍)/i;
// A new MRP the team typed: only with a ₹ / Rs / MRP in front of it, so the
// digits of a part number are never read as a price.
const NEW_MRP_RE = /(?:₹|\brs\.?|\bmrp)\s*[:=-]?\s*(\d[\d,]*(?:\.\d{1,2})?)/i;

function readClose(text) {
  const s = String(text || '').replace(ID_RE, ' ');
  if (CHECKED_RE.test(s)) return { how: 'checked' };
  if (DONE_RE.test(s)) {
    const m = s.match(NEW_MRP_RE);
    const v = m ? Number(m[1].replace(/,/g, '')) : null;
    return { how: 'fixed', newMrp: v > 0 ? v : null };
  }
  return null;
}

// ---------------------------------------------------------------- the team

function team() {
  return Object.entries(config.creation.mrpTeam || {}).map(([phone, name]) => ({ phone: store.normPhone(phone), name: name || phone }));
}
function isTeam(phone) {
  const p = store.normPhone(phone);
  return Boolean(p) && team().some((m) => m.phone === p);
}
function nameOf(phone) {
  const p = store.normPhone(phone);
  const m = team().find((x) => x.phone === p);
  return (m && m.name) || p;
}

// ---------------------------------------------------------------- the record

function nextId() {
  return 'MRP-' + String(store.nextSeq('mrp')).padStart(4, '0');
}

// -> the filed issue
function file({ chatId, replyTo, from, reporterName, staff, partNo, text, photo, portalMrp }) {
  const issue = {
    id: nextId(),
    at: Date.now(),
    status: 'open',
    chatId,
    replyTo: replyTo || chatId,
    from: store.normPhone(from),
    reporterName: reporterName || null,
    staff: Boolean(staff),
    partNo: partNo ? String(partNo).toUpperCase() : null,
    text: String(text || '').slice(0, 600),
    hasPhoto: Boolean(photo),
    portalMrp: portalMrp || null,
    sentTo: [],
    pendingTo: [],
  };
  issues.set(issue.id, issue);
  store.log('mrp', `${issue.id} filed by ${issue.from}${issue.partNo ? ' for ' + issue.partNo : ''}: "${issue.text.slice(0, 80)}"`);
  return issue;
}
function get(id) {
  return issues.get(String(id || '').toUpperCase()) || null;
}
function put(issue) {
  issue.at = Date.now();
  issues.set(issue.id, issue);
}
function all() {
  return [...issues.entries()].map(([, v]) => v).filter(Boolean);
}
function open() {
  return all().filter((v) => v.status === 'open');
}
function noteMessage(wamid, id) {
  if (wamid && typeof wamid === 'string') byMessage.set(wamid, id);
}
function forMessage(wamid) {
  return (wamid && byMessage.get(wamid)) || null;
}

// What the team reads. Says who is waiting, which part, what the portal has
// now, what they were told, and the exact reply that closes it.
function teamText(issue) {
  const who = issue.reporterName ? `${issue.reporterName} (+${issue.from})` : '+' + issue.from;
  return [
    `🏷️ *MRP check* — ${issue.id}`,
    `Reported by: ${who}${issue.staff ? ' — our sales team' : ' — customer'}`,
    issue.partNo ? `Part: ${issue.partNo}` : 'Part: (not given — see their words' + (issue.hasPhoto ? ' and the photo' : '') + ')',
    issue.partNo ? `Portal MRP now: ${issue.portalMrp ? '₹' + issue.portalMrp : 'not found on the portal'}` : null,
    `They said: "${issue.text || '(photo only)'}"`,
    '',
    `Check it, fix it on the portal, then reply *${issue.id} done* (add the new MRP, e.g. "${issue.id} done MRP 445").`,
    `If the MRP is already right, reply *${issue.id} sahi hai*.`,
  ]
    .filter((l) => l !== null)
    .join('\n');
}

// The MRP when it was reported against the MRP the portal shows once closed
// (founder, 5 Oct: "bot check the new mrp and update new mrp on dashboard and
// if same/increase/decrease remark"). -> { kind, diff, text } or null when
// either figure was not read.
function change(before, after) {
  const a = Number(before);
  const b = Number(after);
  if (!(a > 0) || !(b > 0)) return null;
  const diff = Math.round((b - a) * 100) / 100;
  const rs = (v) => '₹' + Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const pct = Math.round((Math.abs(diff) / a) * 1000) / 10;
  if (diff === 0) return { kind: 'same', diff: 0, text: 'same' };
  if (diff > 0) return { kind: 'increased', diff, text: `increased by ${rs(diff)} (${pct}%)` };
  return { kind: 'decreased', diff, text: `decreased by ${rs(diff)} (${pct}%)` };
}

// What the reporter is told when it closes.
function closedText(issue, t) {
  const part = issue.partNo || t('the part', 'part');
  if (issue.status === 'checked') {
    return t(
      `${issue.id}: our team checked the MRP of ${part} — what the system shows is correct, so nothing was changed.`,
      `${issue.id}: hamari team ne ${part} ka MRP check kar liya — system mein jo hai wahi sahi hai, isliye kuch badla nahi.`,
    );
  }
  const was = issue.portalMrp && issue.newMrp && Math.round(Number(issue.portalMrp)) !== Math.round(Number(issue.newMrp)) ? issue.portalMrp : null;
  const nm = issue.newMrp
    ? ' ' + (was ? t(`New MRP: ₹${issue.newMrp} (was ₹${was}).`, `Naya MRP: ₹${issue.newMrp} (pehle ₹${was} tha).`) : t(`New MRP: ₹${issue.newMrp}.`, `Naya MRP: ₹${issue.newMrp}.`))
    : '';
  return t(`${issue.id}: the MRP of ${part} has been corrected.${nm} Thank you for telling us.`, `${issue.id}: ${part} ka MRP theek kar diya gaya hai.${nm} Batane ke liye shukriya.`);
}

module.exports = {
  change,
  looksLikeReport,
  idIn,
  readClose,
  team,
  isTeam,
  nameOf,
  file,
  get,
  put,
  all,
  open,
  noteMessage,
  forMessage,
  teamText,
  closedText,
  asking: {
    get: (chatId) => {
      const a = asking.get(chatId);
      return a && Date.now() - (a.at || 0) < ASK_MS ? a : null;
    },
    set: (chatId, v) => asking.set(chatId, { ...v, at: Date.now() }),
    clear: (chatId) => asking.delete(chatId),
  },
};
