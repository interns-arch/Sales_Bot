'use strict';
// ANYTHING ABOUT A CREDIT NOTE GOES TO THE CREDIT NOTE GROUP (founder, 11 Nov: "when in any group or customer group or
// customer msg in 1 o1 chat ask about credit note , want to create a credit note , anything related credit note bot
// send in group Issue Credit Notes Directly"; live, Car Shoppe's ₹99 CN
// went to one agent, whose WhatsApp had shut, and nobody acted for four days). The customer, who wrote, where, their
// words, and a photo sent with it. CREDIT_NOTE_GROUP_ID says which group; empty turns it off.
//
//   post(bot?, { chatId, phone, customer, words, message }) -> true when it is in the group
const config = require('../config');
const store = require('../store');

const groupId = () => String(process.env.CREDIT_NOTE_GROUP_ID ?? '120363431318298831').replace(/\D/g, '');
// THE FINANCE HEAD IS TAGGED ON EVERY ONE (founder, 11 Nov). By number only: his name is written nowhere — not here,
// not in a message; WhatsApp shows each reader their own name for the number. CREDIT_NOTE_MENTION, comma-separated.
const mentionNumbers = () => String(process.env.CREDIT_NOTE_MENTION ?? '919958896978').split(/[,\s]+/).map((x) => x.replace(/\D/g, '')).filter(Boolean);
// The same words from the same chat, once (the model may call twice; a customer may repeat it in the same breath).
const SAME_MS = 6 * 60 * 60 * 1000;
const PHOTO_MS = 10 * 60 * 1000;
const sent = require('./chatState').slot('cnGroup.sent', { maxAgeMs: 24 * 60 * 60 * 1000 }); // "chat|words" -> at

const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 120);
const pretty = (p) => {
  const d = String(p || '').replace(/\D/g, '');
  return d.length === 12 ? `+${d.slice(0, 2)} ${d.slice(2, 7)} ${d.slice(7)}` : d ? '+' + d : '';
};

// The photo that came with it: on this message, or the same chat's last few minutes (a photo and its words are two
// messages). -> { buffer, mime } or null.
function photoOf(chatId, message, now) {
  if (message && message.mediaBase64 && /^image\//.test(message.mediaMime || 'image/jpeg')) return { buffer: Buffer.from(message.mediaBase64, 'base64'), mime: message.mediaMime || 'image/jpeg' };
  try {
    const rows = require('./chatLog').messages(chatId, { limit: 40 });
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      if (now - Date.parse(r.at) > PHOTO_MS) break;
      if (r.dir !== 'in' || !r.media || !/^image\//.test(r.mime || 'image/jpeg')) continue;
      const file = require('path').join(config.sharedDir, 'media', r.media);
      return { buffer: require('fs').readFileSync(file), mime: r.mime || 'image/jpeg' };
    }
  } catch (_) {
    /* the words still go */
  }
  return null;
}

function textOf({ chatId, phone, customer, words, by, groupName }) {
  const name = customer && customer.name;
  const account = customer && (customer.buyerId || customer.accountId);
  return [
    '📝 *Credit note*',
    `Customer: ${name || 'not known'}${account ? ` (account ${account})` : ''}`,
    `${by ? `By: ${by}` : 'From'}${by ? '' : ': ' + (pretty(phone) || 'not known')}${/@whapi|@g\.us|@sensibot/.test(String(chatId)) ? ` · in group${groupName ? ' ' + groupName : ''}` : by ? '' : ' · direct chat'}`,
    '',
    String(words || '').trim().slice(0, 900),
  ].join('\n');
}

// A line about a request already in the group (made, refused): no customer block, no tag.
async function note(text) {
  const group = groupId();
  if (!group || !String(text || '').trim()) return false;
  const id = await require('../integrations/whapi').postToGroup(text, { group });
  if (id) require('./chatLog').groupMessage({ group, dir: 'out', text, id });
  return Boolean(id);
}
const isTheGroup = (chatId) => Boolean(groupId()) && String(chatId || '').replace(/\D/g, '') === groupId();

async function post({ chatId, phone, customer, words, by = null, message = null, voice = null, now = Date.now() }) {
  const group = groupId();
  if (!group || !String(words || '').trim()) return false;
  if (String(chatId || '').replace(/\D/g, '') === group) return true; // said in that group: it is already there
  const key = `${chatId}|${squash(words)}`;
  const was = sent.get(key);
  if (was && now - was < SAME_MS) return true;
  const whapi = require('../integrations/whapi');
  let groupName = null;
  try {
    const g = whapi.groupOf(chatId);
    if (g) groupName = await whapi.groupName(g).catch(() => null);
  } catch (_) {
    groupName = null;
  }
  const mentions = mentionNumbers();
  const text = [textOf({ chatId, phone, customer, words, by, groupName }), ...(mentions.length ? ['', mentions.map((n) => '@' + n).join(' ')] : [])].join('\n');
  const photo = photoOf(chatId, message, now);
  const id = photo ? await whapi.sendFile(group, photo.buffer, photo.mime, 'credit-note.jpg', text, 'image', { mentions }) : await whapi.postToGroup(text, { group, mentions });
  if (!id) {
    store.log('credit-note', `${chatId}: not posted to the credit note group`);
    return false;
  }
  sent.set(key, now);
  // An agent's voice note, as recorded, right under it.
  if (voice && voice.base64) await whapi.sendFile(group, Buffer.from(voice.base64, 'base64'), voice.mime || 'audio/ogg', 'voice.ogg', null, 'audio').catch(() => null);
  require('./chatLog').groupMessage({ group, dir: 'out', ...(photo ? { kind: 'photo' } : {}), text, id });
  store.log('credit-note', `${chatId}: sent to the credit note group${photo ? ' with its photo' : ''}: ${String(words).slice(0, 80).replace(/\n/g, ' ')}`);
  return true;
}

module.exports = { post, note, isTheGroup, textOf, groupId, _sent: sent };
