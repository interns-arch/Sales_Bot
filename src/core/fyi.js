'use strict';
// A COPY FOR INFORMATION ONLY (founder, 5 Nov: "all escalation msg goes to anik sir finance,
// enq., loss billing (only notification)"). Enquiries, loss billing, credit note requests,
// payment and cheque photos and credit-control blocks are copied to config.fyiNumbers.
//
// A copy asks nothing of them: nothing is tracked, so their reply answers or approves nothing,
// and those it is copied to are not in the lists that may answer (core/escalation helperNumbers,
// lossBilling.approvers, creditNotes.recipients, payments.isAccountant).
//
// Inside the 24-hour window it goes as it is, with its photo. Outside it WhatsApp drops plain
// messages, even after a template, so the words go IN the template (one paid message); a photo
// cannot go that way.
const config = require('../config');
const store = require('../store');

const TEMPLATE = (process.env.ESCALATION_TEMPLATE || 'order_update').trim();
const TEMPLATE_TEXT_MAX = 900; // WhatsApp allows about 1,024 in the whole message
const CAPTION_MAX = 1000;

const numbers = () => (config.fyiNumbers || []).map((p) => store.normPhone(p)).filter(Boolean);
// A template's value may not hold new lines or long runs of spaces.
const oneLine = (s) => String(s || '').replace(/\s*\n\s*/g, ' · ').replace(/\s{2,}/g, ' ').trim();

async function toOne(sender, phone, label, text, { photo, audio }) {
  const body = `📣 *For your information — ${label}*\n_No reply needed._\n\n${text}`;
  const open = require('./escalation').windowOpen(phone);
  if (!open && sender.sendTemplate) {
    const flat = oneLine(text);
    const said = flat.length > TEMPLATE_TEXT_MAX ? flat.slice(0, TEMPLATE_TEXT_MAX - 1) + '…' : flat;
    await sender.sendTemplate(phone, TEMPLATE, 'en', [
      { type: 'body', parameters: [{ type: 'text', text: ('FYI: ' + label).slice(0, 60) }, { type: 'text', text: said || label }] },
    ]);
    return;
  }
  if (photo && photo.base64 && sender.sendImage) await sender.sendImage(phone, Buffer.from(photo.base64, 'base64'), photo.mime || 'image/jpeg', body.slice(0, CAPTION_MAX));
  else await sender.sendText(phone, body);
  if (audio && audio.base64 && sender.sendAudio) await sender.sendAudio(phone, Buffer.from(audio.base64, 'base64'), audio.mime);
}

// Never throws and is not waited for by what it copies: a copy must not hold up or undo the
// real message. -> a promise of how many it reached.
async function copy(sender, label, text, { photo = null, audio = null, except = [] } = {}) {
  if (!sender || !text) return 0;
  const skip = new Set(except.map((p) => store.normPhone(p)));
  let reached = 0;
  for (const phone of numbers()) {
    if (skip.has(phone)) continue;
    try {
      await toOne(sender, phone, label, text, { photo, audio });
      reached++;
    } catch (e) {
      store.log('fyi', `${label}: copy to ${phone} failed: ` + String((e && e.message) || e).slice(0, 100));
    }
  }
  return reached;
}

// An order the portal's credit control blocks, once per order: the same order is tried again
// and again while it is held.
const blocksTold = new Map();
async function creditBlocked(sender, { orderId, customerName, buyerId, orderValue = 0 } = {}) {
  if (!orderId || !numbers().length || blocksTold.has(orderId)) return 0;
  blocksTold.set(orderId, Date.now());
  if (blocksTold.size > 2000) blocksTold.delete(blocksTold.keys().next().value);
  let lines = [];
  try {
    const cc = buyerId ? await require('../integrations/dealerPortal').creditControl(buyerId, orderValue) : null;
    // Admins may read the credit terms (founder, 4 Nov).
    lines = require('./creditBlock').explain(cc, { terms: true });
  } catch (_) {
    lines = [];
  }
  const text = [`🚫 *Credit control held an order* — ${orderId}`, customerName || null, ...(lines.length ? lines : ['Credit limit or overdue bills. Nothing was placed.'])].filter(Boolean).join('\n');
  return copy(sender, 'Credit control', text);
}

module.exports = {
  // One notice to one number (core/approvalRoutes notify lists).
  toOne: (sender, phone, label, text, opts = {}) => toOne(sender, phone, label, text, opts), copy, creditBlocked, _oneLine: oneLine, _blocksTold: blocksTold };
