'use strict';
// THE GROUP, THROUGH WHAPI (founder, 28 Oct: "we are not going to use sensibot
// for the number +91 92170 30421, we are going to use whapi"). The phone linked
// to Whapi channel GRNARN-P5C9Z is in the groups; what a group writes reaches
// the bot as a Whapi webhook (relay /webhook/whapi -> wa/relayPoller), and the
// bot's answer is posted back here. Same shape as integrations/sensibot: one
// shared chat per group, "wag-<group>@whapi".
//
//   WHAPI_TOKEN         the channel's API token (Authorization: Bearer)
//   WHAPI_GROUP_ID      the groups the bot answers, comma-separated (120363…)
//   WHAPI_WEBHOOK_KEY   the ?key= in the webhook URL set on Whapi
//   WHAPI_URL           https://gate.whapi.cloud (default)
const store = require('../store');

function settings() {
  return {
    token: String(process.env.WHAPI_TOKEN || '').trim(),
    url: String(process.env.WHAPI_URL || 'https://gate.whapi.cloud').trim().replace(/\/$/, ''),
    groups: String(process.env.WHAPI_GROUP_ID || '')
      .split(',')
      .map((g) => g.replace(/\D/g, ''))
      .filter(Boolean),
    key: String(process.env.WHAPI_WEBHOOK_KEY || '').trim(),
  };
}
const enabled = () => {
  const s = settings();
  return Boolean(s.token && s.groups.length);
};
// The groups Whapi answers — SensiBot leaves these alone (wa/relayPoller).
const answers = (group) => enabled() && settings().groups.includes(String(group || '').replace(/\D/g, ''));
const keyOk = (k) => {
  const want = settings().key;
  return Boolean(want) && String(k || '') === want;
};

// "wag-120363…@whapi" (or a bare number we know is one of its groups) -> the group's digits.
function groupOf(x) {
  const s = String(x || '');
  if (s.startsWith('wag-')) return s.slice(4).split('@')[0].replace(/\D/g, '') || null;
  return null;
}

// -> the WhatsApp message id, or null. Never throws: a group post that fails
// must not stop what raised it.
async function postToGroup(text, { group } = {}) {
  const s = settings();
  const to = String(group || s.groups[0] || '').replace(/\D/g, '');
  const body = String(text || '').trim();
  if (!s.token || !to || !body) return null;
  try {
    const res = await fetch(`${s.url}/messages/text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.token },
      body: JSON.stringify({ to: to + '@g.us', body }),
      signal: AbortSignal.timeout(20000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.sent === false) {
      store.log('whapi', `group post refused (HTTP ${res.status}): ${JSON.stringify(data).slice(0, 200)}`);
      return null;
    }
    store.log('whapi', `posted to group ${to}: ${body.split('\n')[0].slice(0, 80)}`);
    return (data.message && data.message.id) || 'wag-' + Date.now();
  } catch (e) {
    store.log('whapi', 'group post failed: ' + String((e && e.message) || e).slice(0, 120));
    return null;
  }
}
const reply = (group, text) => (text && String(text).trim() ? postToGroup(text, { group }) : Promise.resolve(null));

// A photo or file in the group: the link Whapi gives (auto-download on), else
// the media by its id from Whapi itself. Up to 15 MB.
async function fetchMedia(media) {
  const s = settings();
  const link = media && media.link;
  const url = link && /^https:\/\//.test(link) ? link : media && media.id ? `${s.url}/media/${encodeURIComponent(media.id)}` : null;
  if (!url) throw new Error('no file in it');
  const fromWhapi = url.startsWith(s.url);
  const r = await fetch(url, { headers: fromWhapi ? { Authorization: 'Bearer ' + s.token } : {}, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 15 * 1024 * 1024) throw new Error('file too large');
  const mime = (media.mime_type || r.headers.get('content-type') || 'application/octet-stream').split(';')[0];
  return { base64: buf.toString('base64'), mime, fileName: media.filename || media.file_name || '' };
}

// One Whapi webhook body -> the group messages in it the bot should answer:
// [{ group, text, kind: 'image'|'document'|null, media, sender, senderName, id }].
// Our own messages (from_me), other groups, 1:1 chats and anything without
// words or a file are left out.
function messagesOf(body) {
  const out = [];
  for (const m of (body && body.messages) || []) {
    if (!m || m.from_me) continue;
    const chat = String(m.chat_id || '');
    if (!/@g\.us$/.test(chat)) continue;
    const group = chat.replace(/@g\.us$/, '').replace(/\D/g, '');
    if (!answers(group)) continue;
    const type = String(m.type || '');
    const kind = type === 'image' ? 'image' : type === 'document' ? 'document' : null;
    const media = kind ? m[type] || null : null;
    const text = type === 'text' ? String((m.text && m.text.body) || '') : media ? String(media.caption || '') : '';
    if (!kind && !text.trim()) continue;
    out.push({ group, text: text.trim(), kind, media, sender: String(m.from || ''), senderName: String(m.from_name || ''), id: m.id || null });
  }
  return out;
}

module.exports = { enabled, answers, keyOk, groupOf, postToGroup, reply, fetchMedia, messagesOf, _settings: settings };
