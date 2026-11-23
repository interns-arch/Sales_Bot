'use strict';
// A PAYMENT GOES TO THE COLLECTION GROUP ONCE (founder, 14 Nov: "i want bot don't send duplicate payment in collection
// group, tell the person who send 2nd time anywhere that this payment info we already send to finance from
// place (bot get the image first) and never send duplicate payment image"; live: one Navi UPI Rs 2,000, ref
// 006727567094, went as PAY-J0LF for Ashish Motor and again the next day as PAY-2YSF for Sapna Motors).
//
// The same payment is: the same UPI ref / cheque no. (spaces and dashes aside, at least 6 characters, the same kind,
// and not two different amounts — two banks' cheque 000123 are two cheques), or the very same image (its bytes).
// Looked for in every PAY- request held (30 days, core/payments), every payment in the register (kept for good,
// core/paymentRegister) and every agent cheque (CHQ-, core/chequeSubmissions). Whatever its status: a payment once
// sent is never sent again; the person sending it again is told where it went first.
const crypto = require('crypto');

const refKey = (n) => String(n || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const hashOf = (base64) => (base64 ? crypto.createHash('sha1').update(String(base64)).digest('hex') : null);
const hashesOf = (photos) => (photos || []).map((p) => hashOf(p && p.base64)).filter(Boolean);

function sameNumber(a, b) {
  const k = refKey(a && a.number);
  if (k.length < 6 || k !== refKey(b && b.number)) return false;
  if (a.kind && b.kind && a.kind !== b.kind) return false;
  if (a.amount != null && b.amount != null && Math.abs(Number(a.amount) - Number(b.amount)) >= 1) return false;
  return true;
}

// SEVERAL PAYMENTS IN ONE PHOTO (founder, 17 Nov; live, Kalra Motors' "Kindly collect these two cheques": both had
// gone before, one misread, and the photo went again). Each is looked for on its own:
//   - all sent before (or the very same image): the FIRST hit, as for one payment — nothing goes again;
//   - some new: null, and every item says sentBefore (its first hit) or nothing; the photo's own fields become the
//     first NEW payment's, so what the accounts team reads is the new money.
function find({ ocr = null, photos = [], hashes = null } = {}) {
  const items = ocr && Array.isArray(ocr.items) && ocr.items.length > 1 ? ocr.items : null;
  if (!items) return findOne({ ocr, photos, hashes });
  const want = hashes || hashesOf(photos);
  const byImage = want.length ? findOne({ ocr: null, hashes: want }) : null;
  if (byImage) return byImage;
  for (const it of items) it.sentBefore = findOne({ ocr: it, hashes: [] }) || null;
  const fresh = items.filter((it) => !it.sentBefore);
  if (!fresh.length) return [...items].map((it) => it.sentBefore).sort((a, b) => a.at - b.at)[0];
  const first = fresh[0];
  Object.assign(ocr, { kind: first.kind, amount: first.amount, number: first.number, bank: first.bank, date: first.date });
  return null;
}

// -> { id, customer, at, where: { type, name }, by } of the FIRST time, or null.
function findOne({ ocr = null, photos = [], hashes = null } = {}) {
  const want = hashes || hashesOf(photos);
  const usable = ocr && ocr.kind !== 'cash' && refKey(ocr.number).length >= 6;
  if (!usable && !want.length) return null;
  const hits = [];
  const sawHash = (list) => want.length && (list || []).some((h) => want.includes(h));
  // The register: where each payment came from, kept for good.
  let reg = [];
  try {
    reg = require('./paymentRegister').all();
  } catch (_) {
    reg = [];
  }
  for (const l of reg) {
    if ((usable && (sameNumber(ocr, l) || (l.items || []).some((x) => sameNumber(ocr, x)))) || sawHash(l.hashes)) hits.push({ id: l.id, customer: l.customer, at: Date.parse(l.at) || 0, where: l.where || null, chatId: (l.where && l.where.chatId) || null, by: (l.sentBy && l.sentBy.name) || null });
  }
  // Held requests: every number and image they saw, and the one on them now.
  try {
    for (const r of require('./payments').requests.values()) {
      if (!r || !r.id) continue;
      const nums = [...(r.refs || []).map((x) => ({ number: x.key, kind: x.kind, amount: x.amount, at: x.at })), ...(r.ocr && r.ocr.number ? [{ ...r.ocr, at: r.shotAt || r.at }] : [])];
      const n = usable ? nums.find((x) => sameNumber(ocr, x)) : null;
      if (n || sawHash(r.hashes)) hits.push({ id: r.id, customer: r.customer, at: (n && n.at) || r.shotAt || r.at || 0, where: null, chatId: r.chatId, by: null });
    }
  } catch (_) {
    /* no requests */
  }
  // Agent cheques (CHQ-).
  try {
    for (const c of require('./chequeSubmissions').all()) {
      if (!c || !c.id) continue;
      if ((usable && c.ocr && sameNumber(ocr, c.ocr)) || (c.photoHash && want.includes(c.photoHash))) {
        hits.push({ id: c.id, customer: c.customer && c.customer.name, at: c.at || 0, where: null, chatId: c.agent && c.agent.chatId, by: (c.agent && c.agent.name) || null });
      }
    }
  } catch (_) {
    /* no cheques */
  }
  if (!hits.length) return null;
  hits.sort((a, b) => a.at - b.at);
  const first = hits[0];
  // Where it came from: the register's line for that id if any carries it, else its chat.
  const line = reg.find((l) => l.id === first.id && l.where);
  const chat = String(first.chatId || '');
  const where = first.where || (line && line.where) || (chat ? (/@whapi|@g\.us|@sensibot/.test(chat) ? { type: 'group', name: null } : { type: 'direct', name: null }) : null);
  return { ...first, where, by: first.by || (line && line.sentBy && line.sentBy.name) || null };
}

const day = (ms) => new Date(ms || Date.now()).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
function photoLine(ocr) {
  if (!ocr) return '';
  if (Array.isArray(ocr.items) && ocr.items.length > 1) return ocr.items.map((x) => photoLine({ ...x, items: null })).join(' + ');
  const kind = { cheque: 'Cheque', upi: 'UPI', bank: 'Bank transfer' }[ocr.kind] || 'Payment';
  return [kind + (ocr.amount != null ? ' ₹' + Number(ocr.amount).toLocaleString('en-IN') : ''), ocr.number ? (ocr.kind === 'cheque' ? 'cheque no. ' : 'ref ') + ocr.number : null].filter(Boolean).join(' · ');
}

// What the person sending it again is told. Our staff: where it went first, who sent it, its id. A customer: the
// plain words — when we got it, and from their own chat or group if it came from there; never a staff group's name
// or a staff member's name.
function text(hit, ocr, { toCustomer = false, ownChat = null } = {}) {
  const what = photoLine(ocr);
  if (toCustomer) {
    const mine = hit.where && ownChat && hit.chatId === ownChat;
    const from = mine ? (hit.where.type === 'group' ? ' aapke group se' : ' aapke WhatsApp se') : '';
    return `✅ Ye payment${what ? ' (' + what + ')' : ''} hume ${day(hit.at)} ko${from} pehle hi mil chuka hai — accounts team ko bhej diya gaya tha. Dobara bhejne ki zarurat nahi, shukriya!`;
  }
  const place = hit.where ? (hit.where.type === 'group' ? (hit.where.name ? `*${hit.where.name}* group se` : 'ek WhatsApp group se') : 'customer ke direct chat se') : 'pehle';
  return `ℹ️ Ye payment${what ? ' (' + what + ')' : ''} finance ko pehle hi bheja ja chuka hai — ${day(hit.at)} ko ${place}${hit.by ? ', ' + hit.by + ' ne bheja tha' : ''}${hit.customer ? ', customer *' + hit.customer + '*' : ''} (${hit.id}). Collection group mein dobara nahi bheja.`;
}

module.exports = { find, text, hashOf, hashesOf, refKey, _sameNumber: sameNumber };
