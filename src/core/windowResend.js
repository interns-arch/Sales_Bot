'use strict';
// A MESSAGE TO OUR PEOPLE THAT WHATSAPP WOULD NOT DELIVER, SENT AGAIN IN A TEMPLATE (founder, 10 Nov; live, Roshan
// Mishra: Car Shoppe's ₹99 credit note, ENQ-0085 and ENQ-0086 — he had not written to the bot since 6 Nov, so the
// text of each was refused, 131047, and he got only the template's "Customer enquiry — details follow"). Every text
// the bot sends to a number is remembered for two hours by its WhatsApp id. When WhatsApp reports it failed for the
// 24-hour rule and the number is one of our staff, the same words go once more inside the order_update template,
// which WhatsApp delivers outside the 24 hours: {{1}} its first line, {{2}} the rest, on one line. Customers are not
// sent templates this way (their messages have their own rules).
//
//   note(wamid, to, text)        after a send
//   onFailed(bot, { id, code })  from the webhook's failed status
const store = require('../store');

const KEEP_MS = 2 * 60 * 60 * 1000;
const TEMPLATE = 'order_update';
const sent = new Map(); // wamid -> { to, text, at }

function note(id, to, text) {
  if (!id || !to || !text) return;
  const now = Date.now();
  for (const [k, v] of sent) if (now - v.at > KEEP_MS) sent.delete(k);
  sent.set(String(id), { to: store.normPhone(to), text: String(text), at: now });
}

// A template's text may not hold a new line, a tab or four spaces in a row, and is held to 1024 characters.
const flat = (s) => String(s || '').replace(/[\t\r]+/g, ' ').replace(/\s*\n+\s*/g, ' | ').replace(/ {2,}/g, ' ').trim();
function squeeze(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const first = flat(lines[0] || '').replace(/[*_~]/g, '');
  const label = first.length > 60 ? first.slice(0, 57) + '…' : first || 'Update';
  let body = flat(lines.slice(1).join('\n')) || flat(lines[0] || '');
  if (body.length > 1000) body = body.slice(0, 999) + '…';
  return { label, body };
}

const isStaff = (to) => {
  try {
    return require('./groupCustomer').isStaffNumber(to);
  } catch (_) {
    return false;
  }
};

async function onFailed(bot, info) {
  if (!info || Number(info.code) !== 131047) return false;
  const s = sent.get(String(info.id));
  if (!s) return false;
  sent.delete(String(info.id)); // once
  // No templates (founder, 30 Nov): the refused words wait for their next message (core/heldMessages) — unless they
  // have written since (bots/customerBot sends what was refused then).
  if (!/^on$/i.test(String(process.env.WA_TEMPLATES || '').trim())) {
    const held = require('./heldMessages');
    if (!held.enabled() || require('./escalation').windowOpen(s.to)) return false;
    held.hold(bot && bot.key, s.to, { kind: 'text', text: s.text });
    return true;
  }
  if (!isStaff(s.to) || !bot || !bot.transport || !bot.transport.sendTemplate) return false;
  const { label, body } = squeeze(s.text);
  try {
    await bot.transport.sendTemplate(s.to, TEMPLATE, 'en', [{ type: 'body', parameters: [{ type: 'text', text: label }, { type: 'text', text: body }] }]);
    store.log('window', `${s.to}: the text was refused (24 hours) — sent again in a template: ${label}`);
    return true;
  } catch (e) {
    store.log('window', `${s.to}: template not sent either: ${String((e && e.message) || e).slice(0, 100)}`);
    return false;
  }
}

module.exports = { note, onFailed, squeeze, _sent: sent };
