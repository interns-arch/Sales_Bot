'use strict';
// EVERY PAYMENT, KEPT (founder, 14 Nov: "i want bot store all image of payment and chaque with its id and also other
// info who send that payment, where if group name of group, if in direct msg also mention").
//
// One line per payment sent to the collection group, in <shared>/payments.jsonl:
//   { at, id, customer, account, kind, amount, number, bank, date, sentBy: { phone, name, role }, where: { type:
//     'group' | 'direct', name, chatId }, wrote, photos: [file names] }
// and its photos in <shared>/payment-photos/<PAY-id>-<n>-<time>.<ext>. That folder is NOT the chat media folder:
// nothing prunes it, so the photos stay whatever the 8 GB media cap does. A payment sent again (a second
// screenshot on the same PAY-) is a second line with the same id. Never throws: a full disk costs the record,
// never the payment.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');

const EXT = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
const file = () => path.join(config.sharedDir, 'payments.jsonl');
const photoDir = () => path.join(config.sharedDir, 'payment-photos');

function savePhotos(id, photos) {
  const names = [];
  if (!Array.isArray(photos) || !photos.length) return names;
  fs.mkdirSync(photoDir(), { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  photos.forEach((p, i) => {
    if (!p || !p.base64) return;
    const ext = EXT[String(p.mime || '').toLowerCase().split(';')[0]] || 'jpg';
    const name = `${id}-${i + 1}-${stamp}.${ext}`;
    fs.writeFileSync(path.join(photoDir(), name), Buffer.from(p.base64, 'base64'));
    names.push(name);
  });
  return names;
}

// -> the line written, or null.
function record({ req, photos = [], from, senderName = '', role = '', chatId = '', groupName = null, isGroup = false, wrote = '' } = {}) {
  try {
    if (!req || !req.id) return null;
    const o = req.ocr || {};
    const line = {
      at: new Date().toISOString(),
      id: req.id,
      customer: req.customer || null,
      account: req.buyerId || null,
      kind: o.kind || (req.cash ? 'cash' : null),
      amount: o.amount != null ? Number(o.amount) : null,
      number: o.number || null,
      bank: o.bank || null,
      date: o.date || null,
      // Every payment in the photo, so a later photo of any of them is known (17 Nov).
      ...(Array.isArray(o.items) && o.items.length > 1 ? { items: o.items.map((x) => ({ kind: x.kind, amount: x.amount, number: x.number, bank: x.bank, date: x.date, sentBefore: x.sentBefore ? x.sentBefore.id : null })) } : {}),
      sentBy: { phone: store.normPhone(from || '') || null, name: senderName || null, role: role || null },
      where: isGroup ? { type: 'group', name: groupName || 'a WhatsApp group', chatId } : { type: 'direct', name: 'direct chat with the bot', chatId },
      wrote: String(wrote || '').trim().slice(0, 300) || null,
      photos: savePhotos(req.id, photos),
      hashes: require('./paymentDupes').hashesOf(photos),
    };
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.appendFileSync(file(), JSON.stringify(line) + '\n');
    return line;
  } catch (e) {
    store.log('payments', `${req && req.id}: not kept in the payment register: ${String((e && e.message) || e).slice(0, 100)}`);
    return null;
  }
}

// Every line, newest last; `id` narrows it to one PAY-.
function all(id = null) {
  try {
    const lines = fs.readFileSync(file(), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
    return id ? lines.filter((l) => l.id === String(id).toUpperCase()) : lines;
  } catch (_) {
    return [];
  }
}

module.exports = { record, all, file, photoDir };
