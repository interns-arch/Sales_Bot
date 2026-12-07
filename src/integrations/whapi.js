'use strict';
// THE GROUP, THROUGH WHAPI (founder, 28 Oct: "we are not going to use sensibot
// for the number +91 92170 30421, we are going to use whapi"). The phone linked
// to Whapi channel GRNARN-P5C9Z is in the groups; what a group writes reaches
// the bot as a Whapi webhook (relay /webhook/whapi -> wa/relayPoller), and the
// bot's answer is posted back here. Same shape as integrations/sensibot: one
// shared chat per group, "wag-<group>@whapi".
//
//   WHAPI_TOKEN         the channel's API token (Authorization: Bearer)
//   WHAPI_GROUP_ID      the groups the bot answers, comma-separated (120363…);
//                       "new" in the list also answers every group the number
//                       is added to after the baseline (founder, 28 Oct)
//   WHAPI_WEBHOOK_KEY   the ?key= in the webhook URL set on Whapi
//   WHAPI_URL           https://gate.whapi.cloud (default)
const store = require('../store');

function settings() {
  const tokens = String(process.env.WHAPI_GROUP_ID || '')
    .split(',')
    .map((g) => g.trim())
    .filter(Boolean);
  return {
    token: String(process.env.WHAPI_TOKEN || '').trim(),
    url: String(process.env.WHAPI_URL || 'https://gate.whapi.cloud').trim().replace(/\/$/, ''),
    groups: tokens.map((g) => g.replace(/\D/g, '')).filter(Boolean),
    newGroups: tokens.some((g) => /^new$/i.test(g)),
    key: String(process.env.WHAPI_WEBHOOK_KEY || '').trim(),
  };
}
const allGroups = () => String(process.env.WHAPI_GROUPS_ALL || 'true').trim().toLowerCase() !== 'false';
const enabled = () => {
  const s = settings();
  return Boolean(s.token && (s.groups.length || s.newGroups));
};

// EVERY GROUP THE NUMBER IS ADDED TO FROM NOW ON (founder, 28 Oct: "run on all
// group where i add +91 92170 30421" — new groups only; the 428 it was already
// in stay silent unless named). The groups it is in when "new" is first turned
// on are read once, whole, and kept in state.json (whapi.baseline); any group
// not on that list is a new one. Until the list is read, no group is new —
// never the other way round.
function baseline() {
  const b = store.load().whapi;
  return b && Array.isArray(b.baseline) ? new Set(b.baseline) : null;
}
let reading = null;
async function ensureBaseline() {
  const s = settings();
  if (!s.newGroups || !s.token || baseline()) return baseline();
  if (reading) return reading;
  reading = (async () => {
    const ids = [];
    for (let offset = 0, total = 1; offset < total && offset < 20000; ) {
      const r = await fetch(`${s.url}/groups?count=100&offset=${offset}`, { headers: { Authorization: 'Bearer ' + s.token }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      total = Number(j.total) || 0;
      const page = j.groups || [];
      for (const g of page) ids.push(String(g.id || '').replace(/@g\.us$/, '').replace(/\D/g, ''));
      if (!page.length) break;
      offset += page.length;
    }
    const st = store.load();
    st.whapi = { ...(st.whapi || {}), baseline: [...new Set(ids.filter(Boolean))], baselineAt: new Date().toISOString() };
    store.save();
    store.log('whapi', `groups already joined: ${st.whapi.baseline.length} — these stay silent; every group the number joins after this is answered`);
    return baseline();
  })()
    .catch((e) => {
      store.log('whapi', 'could not read the groups already joined (no new group is answered until it is): ' + String((e && e.message) || e).slice(0, 120));
      return null;
    })
    .finally(() => {
      reading = null;
    });
  return reading;
}
function start() {
  if (!settings().newGroups) return;
  ensureBaseline();
  const t = setInterval(() => (baseline() ? clearInterval(t) : ensureBaseline()), 10 * 60 * 1000);
  if (t.unref) t.unref();
}

// The groups Whapi answers — SensiBot leaves these alone (wa/relayPoller).
// EVERY GROUP THE NUMBER IS IN (founder, 29 Oct: "group bot must reply on all
// existing group it already in with number +91 92170 30421"): the groups it
// was already in too, not only the listed ones and the new ones. WHAPI_GROUPS_ALL=false
// goes back to the list (and "new").
function answers(group) {
  if (!enabled() && !(settings().token && allGroups())) return false;
  const g = String(group || '').replace(/\D/g, '');
  if (!g) return false;
  // The collection group is where payment photos are posted, never a chat to answer.
  if (g === require('../config').payments.collectionGroup) return false;
  if (allGroups()) return true;
  const s = settings();
  if (s.groups.includes(g)) return true;
  if (!s.newGroups) return false;
  const b = baseline();
  return Boolean(b) && !b.has(g);
}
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

// THE MESSAGE BEING ANSWERED, per group (founder, 28 Oct): every reply quotes
// it, so in a busy group everyone sees which question it belongs to. For ten
// minutes — a notice hours later quotes nothing.
const replyingTo = new Map(); // group digits -> { id, at }
function replyTo(group, id) {
  const g = String(group || '').replace(/\D/g, '');
  if (g && id) replyingTo.set(g, { id: String(id), at: Date.now() });
}
function quotedFor(group) {
  const r = replyingTo.get(String(group || '').replace(/\D/g, ''));
  return r && Date.now() - r.at < 10 * 60 * 1000 ? r.id : null;
}

// WHAPI REFUSES EVERYTHING when its plan runs out (29–30 Oct, live: "trial
// version limit exceeded", HTTP 402 — 136 group replies never reached the
// groups, and nobody knew). A refusal for the plan, the key or the number is
// passed to whoever listens (customerBot tells the admins).
let refusedHook = null;
const onRefused = (fn) => {
  refusedHook = fn;
};
function refused(status, data) {
  if (![401, 402, 403].includes(Number(status)) || !refusedHook) return;
  try {
    refusedHook({ status: Number(status), message: String((data && data.error && data.error.message) || (data && data.message) || '').slice(0, 160) });
  } catch (_) {
    /* an alert is never a gate */
  }
}

// -> the WhatsApp message id, or null. Never throws: a group post that fails
// must not stop what raised it.
// A GROUP THE SUPER ADMIN TOOK OVER (core/takeover): nothing automatic is posted,
// by any path — some posts come here without passing the transport. The admin's
// own send (takeover.asAdmin) goes through.
const takenOver = (to) => require('../core/takeover').blocks(`wag-${to}@whapi`);

// THE SAME WORDS TWICE IN A GROUP (founder, 4 Nov; live, 28 in a week: a photo and its text are two
// turns, and the model can answer both alike, as KGN's "Gaadi ka naam..." 4 s apart). The second is not
// posted. A short line may repeat, and a person writing by hand is never stopped.
const SAME_MS = 2 * 60 * 1000;
const SAME_MIN_CHARS = 15;
const lastPosted = new Map(); // group -> [{ body, at, id }], newest last
const sameWords = (x) => String(x || '').replace(/^\s*(?:ORD|INQ|REQ)-[\w-]+\s*:\s*/i, '').replace(/\s+/g, ' ').trim().toLowerCase();
function sameRecent(to, body) {
  const now = Date.now();
  const list = (lastPosted.get(to) || []).filter((p) => now - p.at < SAME_MS);
  const key = sameWords(body);
  return list.find((p) => sameWords(p.body) === key) || null;
}
function notePosted(to, rec) {
  const list = (lastPosted.get(to) || []).filter((p) => Date.now() - p.at < SAME_MS);
  list.push(rec);
  lastPosted.set(to, list.slice(-6));
}

// `mentions`: numbers tagged in the text as "@<number>" (WhatsApp shows each reader their own name for it).
async function postToGroup(text, { group, mentions } = {}) {
  const s = settings();
  const to = String(group || s.groups[0] || '').replace(/\D/g, '');
  const body = String(text || '').trim();
  if (!s.token || !to || !body) return null;
  if (takenOver(to)) {
    store.log('whapi', `not posted — group ${to} is taken over by a person`);
    return null;
  }
  // NOT TWICE, EVEN WITH ANOTHER POST BETWEEN (founder, 13 Nov, "Fix all"; live, Bansal Auto Parts 15:13: the shocker
  // card, the radiator card, then the shocker card again; Sales Order 12:24: "ORD-1804: Company ko loss…" and the same
  // words without the order number). The last few posts are compared, an order number in front left out.
  const said = sameRecent(to, body);
  const byHand = Boolean(require('../core/takeover').adminName());
  if (!byHand && said && body.length >= SAME_MIN_CHARS) {
    store.log('whapi', `not posted again — the same words went to group ${to} moments ago: ${body.split('\n')[0].slice(0, 60)}`);
    return said.id;
  }
  try {
    const res = await fetch(`${s.url}/messages/text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.token },
      body: JSON.stringify({ to: to + '@g.us', body, ...(quotedFor(to) ? { quoted: quotedFor(to) } : {}), ...(mentions && mentions.length ? { mentions } : {}) }),
      signal: AbortSignal.timeout(20000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.sent === false) {
      store.log('whapi', `group post refused (HTTP ${res.status}): ${JSON.stringify(data).slice(0, 200)}`);
      refused(res.status, data);
      return null;
    }
    store.log('whapi', `posted to group ${to}: ${body.split('\n')[0].slice(0, 80)}`);
    const id = (data.message && data.message.id) || 'wag-' + Date.now();
    notePosted(to, { body, at: Date.now(), id });
    return id;
  } catch (e) {
    store.log('whapi', 'group post failed: ' + String((e && e.message) || e).slice(0, 120));
    return null;
  }
}
// DELETE FOR EVERYONE (founder, 5 Dec: "in superadmin dashboard … delete msg for everyone"). A message on the Whapi line —
// one we sent, or anyone's in a group where our number is admin. WhatsApp allows it only for about two days after sending;
// past that Whapi refuses and the reason comes back. -> { ok } | { ok: false, status, why }
async function deleteMessage(id) {
  const s = settings();
  const msgId = String(id || '').trim();
  if (!s.token) return { ok: false, why: 'the group line is not set up' };
  if (!msgId || /^wag-d+$/.test(msgId)) return { ok: false, why: 'this message has no WhatsApp id' };
  try {
    const res = await fetch(`${s.url}/messages/${encodeURIComponent(msgId)}`, { method: 'DELETE', headers: { Authorization: 'Bearer ' + s.token }, signal: AbortSignal.timeout(20000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) {
      const why = (data.error && (data.error.message || data.error.details)) || data.message || 'HTTP ' + res.status;
      store.log('whapi', `delete ${msgId} refused (HTTP ${res.status}): ${JSON.stringify(data).slice(0, 200)}`);
      return { ok: false, status: res.status, why: String(why).slice(0, 160) };
    }
    store.log('whapi', `message ${msgId} deleted for everyone`);
    return { ok: true };
  } catch (e) {
    return { ok: false, why: String((e && e.message) || e).slice(0, 160) };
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

// A MESSAGE'S FILE, BY THE MESSAGE'S ID (founder, 5 Nov: the dashboard shows every group photo,
// voice note and file, older ones too). -> { url, headers, mime, fileName } | null
async function messageMedia(id) {
  const s = settings();
  if (!s.token || !id) return null;
  const r = await fetch(`${s.url}/messages/${encodeURIComponent(id)}`, { headers: { Authorization: 'Bearer ' + s.token }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) return null;
  const j = await r.json().catch(() => ({}));
  const media = j && j[j.type];
  if (!media || typeof media !== 'object') return null;
  const link = /^https:\/\//.test(String(media.link || '')) ? media.link : null;
  if (!link && !media.id) return null;
  const url = link || `${s.url}/media/${encodeURIComponent(media.id)}`;
  return { url, headers: link ? {} : { Authorization: 'Bearer ' + s.token }, mime: String(media.mime_type || '').split(';')[0], fileName: String(media.filename || media.file_name || '') };
}

// THE PHOTO A MESSAGE WAS SWIPED ONTO (Anil Trading Impex, 5 Dec: our person posted 16 part photos on 3 Dec and asked
// the quantities; the customer swiped "5pc", "4pc", "10pc" … onto six of them, and the bot saw only the numbers).
// -> the photo as fetchMedia takes it ({ id | link, mime_type }), or null: not a photo, our bot's own, or unreadable.
async function swipedPhoto(id) {
  const s = settings();
  if (!s.token || !id) return null;
  try {
    const r = await fetch(`${s.url}/messages/${encodeURIComponent(id)}`, { headers: { Authorization: 'Bearer ' + s.token }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) return null;
    const j = await r.json().catch(() => ({}));
    if (!j || j.type !== 'image' || j.from_me || !j.image || typeof j.image !== 'object') return null;
    if (!j.image.id && !/^https:\/\//.test(String(j.image.link || ''))) return null;
    return j.image;
  } catch (_) {
    return null;
  }
}

// WHO A MENTION IS (founder, 5 Nov: "show his name not random id"). WhatsApp writes "@" and an
// id that is not a phone number; Whapi knows whose it is. Kept 30 days; not found, asked again
// after a day. -> a name, or ''. Only for the dashboard: nothing sent to anyone uses it.
const mentionNames = require('../core/chatState').slot('whapi.mentionNames', { maxAgeMs: 30 * 24 * 60 * 60 * 1000 });
const looksLikePhone = (d) => d.length >= 10 && d.length <= 13;
async function personName(id) {
  const d = String(id || '').replace(/\D/g, '');
  if (!d) return '';
  const hit = mentionNames.get(d);
  if (hit && (hit.name || Date.now() - (hit.at || 0) < 24 * 60 * 60 * 1000)) return hit.name || '';
  const s = settings();
  if (!s.token) return '';
  const ask = async (who) => {
    const r = await fetch(`${s.url}/contacts/${encodeURIComponent(who)}`, { headers: { Authorization: 'Bearer ' + s.token }, signal: AbortSignal.timeout(8000) });
    return r.ok ? r.json().catch(() => null) : null;
  };
  try {
    const j = (await ask(d + '@lid')) || (looksLikePhone(d) ? await ask(d) : null);
    const name = String((j && (j.name || j.pushname)) || '').trim();
    mentionNames.set(d, { name, at: Date.now() });
    return name;
  } catch (_) {
    return ''; // the service did not answer: asked again next time
  }
}
// "@150027972378634 please check" -> "@Shubham please check"
async function namesInText(text) {
  const said = String(text || '');
  const ids = [...new Set((said.match(/@\d{10,}/g) || []).map((x) => x.slice(1)))];
  if (!ids.length) return said;
  const names = new Map(await Promise.all(ids.map(async (d) => [d, await personName(d).catch(() => '')])));
  return said.replace(/@(\d{10,})/g, (_, d) => '@' + (names.get(d) || (looksLikePhone(d) ? '+' + d : 'Group member')));
}

// A group's own name, as WhatsApp shows it (for the dashboard), read once a day.
const names = new Map();
// Not found or not read: not asked again for 10 minutes (the dashboard refreshes every few seconds).
const missed = new Map();
async function groupName(group) {
  const g = String(group || '').replace(/\D/g, '');
  if (!g) return '';
  const hit = names.get(g);
  if (hit && Date.now() - hit.at < 24 * 60 * 60 * 1000) return hit.name;
  if (!hit && Date.now() - (missed.get(g) || 0) < 10 * 60 * 1000) return '';
  const s = settings();
  try {
    const r = await fetch(`${s.url}/groups/${g}@g.us`, { headers: { Authorization: 'Bearer ' + s.token }, signal: AbortSignal.timeout(10000) });
    const j = await r.json().catch(() => ({}));
    const name = String(j.name || j.subject || '').trim();
    if (name) names.set(g, { name, at: Date.now() });
    else missed.set(g, Date.now());
    return name || (hit && hit.name) || '';
  } catch (_) {
    missed.set(g, Date.now());
    return (hit && hit.name) || '';
  }
}

// One Whapi webhook body -> the group messages in it the bot should answer:
// [{ group, text, kind: 'image'|'document'|'ptt'|null, media, sender, senderName, id }].
// Our own messages (from_me), other groups, 1:1 chats and anything without
// words or a file are left out.
function messagesOf(body) {
  const out = [];
  for (const m of (body && body.messages) || []) {
    if (!m || m.from_me) continue;
    const chat = String(m.chat_id || '');
    if (!/@g\.us$/.test(chat)) continue;
    const group = chat.replace(/@g\.us$/, '').replace(/\D/g, '');
    const type = String(m.type || '');
    // THE COLLECTION GROUP (founder, 31 Oct: "ok approved and reject button
    // done can done by any member"): only a decision on a payment or cheque is
    // taken from it — a tapped button (its id is "OK PAY-…" / "NO CHQ-…") or
    // the same words typed. Everything else there is people talking.
    if (group && group === require('../config').payments.collectionGroup) {
      const r = type === 'reply' && m.reply ? m.reply.buttons_reply || m.reply.list_reply || null : null;
      const said = r ? String(r.id || '').replace(/^[A-Za-z0-9]+:/, '') : type === 'text' ? String((m.text && m.text.body) || '') : '';
      if (/\b(PAY|CHQ)-[A-Z0-9]+\b/i.test(said)) out.push({ group, text: said.trim(), kind: null, media: null, sender: String(m.from || ''), senderName: String(m.from_name || ''), id: m.id || null, collection: true, tapped: Boolean(r) });
      continue;
    }
    if (!answers(group)) continue;
    // A REACTION (founder, 2 Nov, Kalra Motors' 👍 never reached the bot). Whapi: type "action",
    // action { type: "reaction", target, emoji }; no emoji means it was taken back.
    if (type === 'action' && m.action && m.action.type === 'reaction') {
      if (m.action.target && m.action.emoji) out.push({ group, text: '', kind: null, media: null, sender: String(m.from || ''), senderName: String(m.from_name || ''), id: m.id || null, reaction: { messageId: String(m.action.target), emoji: String(m.action.emoji) } });
      continue;
    }
    // A MESSAGE DELETED FOR EVERYONE (founder, 7 Dec, Anil Trading Impex review: Anil deleted "ye chahiye" while the bot
    // waited for the rest of his messages, and the bot still answered it). Whapi: type "action", action { type: "delete",
    // target }. The wait drops it (wa/relayPoller); once answered, nothing is taken back.
    if (type === 'action' && m.action && m.action.type === 'delete') {
      if (m.action.target) out.push({ group, text: '', kind: null, media: null, sender: String(m.from || ''), senderName: String(m.from_name || ''), id: m.id || null, deleted: String(m.action.target) });
      continue;
    }
    // A VOICE NOTE IS HEARD (founder, 3 Nov, Kalra Motors: "only avaialbale order ka daalo" by
    // voice reached the dashboard's log and never the bot). Read as one in a 1:1 chat is.
    const isVoice = type === 'voice' || type === 'ptt' || type === 'audio';
    const kind = type === 'image' ? 'image' : type === 'document' ? 'document' : isVoice ? 'ptt' : null;
    const media = kind ? m[type] || null : null;
    const text = type === 'text' ? String((m.text && m.text.body) || '') : media ? String(media.caption || '') : '';
    if (!kind && !text.trim()) continue;
    // The message it swipe-replies to, when it does (Whapi's context.quoted_id).
    const quotedId = (m.context && (m.context.quoted_id || m.context.id)) || null;
    out.push({ group, text: text.trim(), kind, media, sender: String(m.from || ''), senderName: String(m.from_name || ''), id: m.id || null, quotedId });
  }
  return out;
}

// THE REST OF A WEBHOOK BODY, for the dashboard's chat log only (founder,
// 31 Oct: "chat log in dashboard don't have complete chat log"): the group
// messages messagesOf() does not hand to the bot — a voice note, video,
// location or sticker, the collection group's talk, and what someone typed on
// the group phone itself (from_me, not sent through the API: the bot's own
// sends are logged when it sends them). `handled`: the ids passed on.
// -> [{ group, dir, kind, text, sender, senderName, id }]
function othersOf(body, handled) {
  const out = [];
  const seen = new Set((handled || []).filter(Boolean).map(String));
  for (const m of (body && body.messages) || []) {
    if (!m || (m.id && seen.has(String(m.id)))) continue;
    const chat = String(m.chat_id || '');
    if (!/@g\.us$/.test(chat)) continue;
    if (m.from_me && (!m.source || m.source === 'api')) continue;
    const group = chat.replace(/@g\.us$/, '').replace(/\D/g, '');
    const type = String(m.type || '');
    const media = m[type] && typeof m[type] === 'object' ? m[type] : {};
    const caption = String(media.caption || '');
    const kind = type === 'voice' || type === 'audio' || type === 'ptt' ? 'voice' : type === 'image' || type === 'sticker' ? 'photo' : type === 'document' || type === 'video' ? 'file' : 'text';
    const text =
      type === 'text' ? String((m.text && m.text.body) || '')
        : type === 'location' || type === 'live_location' ? `[location] ${media.latitude || ''},${media.longitude || ''}${media.name ? ' ' + media.name : ''}`
          : type === 'reply' && m.reply ? String((m.reply.buttons_reply || m.reply.list_reply || {}).title || '')
            : kind === 'text' ? (type ? `[${type}]` : '')
              : caption || (type === 'video' ? '[video]' : type === 'sticker' ? '[sticker]' : '');
    if (!text && kind === 'text') continue;
    out.push({ group, dir: m.from_me ? 'out' : 'in', kind, type, text, sender: String(m.from || ''), senderName: String(m.from_name || ''), id: m.id || null });
  }
  return out;
}

// A NEW GROUP, made by the number itself (core/customerGroup): -> its digits.
async function createGroup(subject, participants) {
  const s = settings();
  if (!s.token) throw new Error('Whapi is not set up');
  const res = await fetch(`${s.url}/groups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.token },
    // Whoever must never be in a group is left out here too (config.neverInGroups).
    body: JSON.stringify({ subject: String(subject).slice(0, 100), participants: participants.map((p) => String(p).replace(/\D/g, '')).filter(require('../config').notBarredFromGroups) }),
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => ({}));
  const id = String(data.group_id || data.id || (data.group && data.group.id) || '').replace(/@g\.us$/, '').replace(/\D/g, '');
  if (!res.ok || !id) throw new Error('group not made (HTTP ' + res.status + '): ' + JSON.stringify(data).slice(0, 160));
  return id;
}
// -> "https://chat.whatsapp.com/…" for a group the number is admin of.
async function inviteLink(group) {
  const s = settings();
  const res = await fetch(`${s.url}/groups/${encodeURIComponent(String(group).replace(/\D/g, '') + '@g.us')}/invite`, {
    headers: { Authorization: 'Bearer ' + s.token },
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  const code = data.invite_code || data.code || data.invite || (data.link ? String(data.link).split('/').pop() : '');
  if (!res.ok || !code) throw new Error('no invite link (HTTP ' + res.status + '): ' + JSON.stringify(data).slice(0, 160));
  return 'https://chat.whatsapp.com/' + code;
}
// A FILE TO THE GROUP — the PDF, the photo, the voice note itself, not just its
// caption. Sent inline as a data URL. -> the message id, or null; never throws.
// THE SAME SO / BILL ALREADY POSTED BY OUR TEAM (founder, 1 Dec: "why bot not see what agent send before while it on
// takeover and when i handback it reply which sales agent already send"; Car Shoppe: during Ronak's takeover the SO PDF
// the bot held was posted by the agent; the bot's copy waits to go after the handback). The SO number or the bill
// number in the file's name -> the keys a copy of it would carry. A file with neither (a draft) -> [].
function docKeys(filename) {
  const f = String(filename || '');
  const n = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const bill = /^\s*Bill\s+(.+?)\s+-\s+Order\b/i.exec(f);
  if (bill && n(bill[1]).length >= 4) return [n(bill[1])];
  const so = /^\s*SO\s+(\d{5,})\b/i.exec(f);
  if (so) return [so[1]];
  return [];
}
// -> the team's message in this group in the last TEAM_DOC_HOURS (12) carrying the same SO / bill number, or null.
// Whapi's own record of the group, so a file sent while the bot was held back counts too. Any doubt: null (posted).
async function teamPosted(to, filename, s = settings()) {
  const keys = docKeys(filename);
  if (!keys.length || !s.token) return null;
  try {
    const r = await fetch(`${s.url}/messages/list/${to}@g.us?count=60`, { headers: { Authorization: 'Bearer ' + s.token }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const j = await r.json().catch(() => ({}));
    const since = Date.now() / 1000 - (Number(process.env.TEAM_DOC_HOURS) > 0 ? Number(process.env.TEAM_DOC_HOURS) : 12) * 3600;
    const n = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    for (const m of j.messages || []) {
      if (!m || m.from_me || !(Number(m.timestamp) >= since) || !m.document) continue;
      // Our staff only: a customer sending the file back is no reason to hold ours.
      if (!require('../core/groupCustomer').isStaffNumber(String(m.from || '').replace(/\D/g, ''))) continue;
      const said = n(m.document.filename || '');
      if (keys.some((k) => said.includes(k))) return { by: m.from_name || m.from || 'our team', name: m.document.filename || m.document.caption || '' };
    }
  } catch (_) {
    /* a check, never a gate */
  }
  return null;
}

async function sendFile(group, buffer, mime, filename, caption, kind = 'document', opts = {}) {
  const s = settings();
  const to = String(group || '').replace(/\D/g, '');
  if (takenOver(to)) {
    store.log('whapi', `file not posted — group ${to} is taken over by a person`);
    return null;
  }
  if (!s.token || !to || !buffer) return caption ? reply(group, caption) : null;
  if ((kind || 'document') === 'document' && !opts.plain) {
    const had = await teamPosted(to, filename, s);
    if (had) {
      // Counted as delivered, so no caller tries it again.
      store.log('whapi', `file not posted — ${had.by} already posted it in group ${to}: ${String(had.name).slice(0, 80)}`);
      return 'team-posted-' + Date.now();
    }
  }
  // A VOICE NOTE (the green mic bubble) is "voice"; "audio" is an audio file (founder, 5 Dec: dashboard voice notes).
  const type = kind === 'image' ? 'image' : kind === 'voice' ? 'voice' : kind === 'audio' ? 'audio' : kind === 'video' ? 'video' : 'document';
  const m = String(mime || 'application/octet-stream').split(';')[0];
  const name = filename ? `;name=${encodeURIComponent(String(filename))}` : '';
  const body = { to: to + '@g.us', media: `data:${m}${name};base64,${Buffer.from(buffer).toString('base64')}` };
  if (caption && type !== 'audio' && type !== 'voice') body.caption = String(caption).slice(0, 1000);
  if (opts.mentions && opts.mentions.length) body.mentions = opts.mentions;
  // opts.quoted: the message this file answers, however old. Whapi may refuse an old one: then plain.
  const quoted = opts.plain ? null : opts.quoted || quotedFor(to);
  if (quoted) body.quoted = quoted;
  const plainAgain = () => sendFile(group, buffer, mime, filename, caption, kind, { plain: true, mentions: opts.mentions, strict: opts.strict });
  if (type === 'document' && filename) body.filename = String(filename);
  try {
    const res = await fetch(`${s.url}/messages/${type}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.token },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.sent === false) {
      store.log('whapi', `${type} to group ${to} refused (HTTP ${res.status}): ${JSON.stringify(data).slice(0, 200)}`);
      if (opts.quoted) return plainAgain();
      refused(res.status, data);
      return caption && !opts.strict ? reply(group, caption) : null; // the words at least, unless the file or nothing
    }
    store.log('whapi', `${type} posted to group ${to}: ${filename || m} (${Math.round(buffer.length / 1024)} KB)`);
    return (data.message && data.message.id) || 'wag-' + Date.now();
  } catch (e) {
    store.log('whapi', `${type} to group ${to} failed: ` + String((e && e.message) || e).slice(0, 120));
    if (opts.quoted) return plainAgain();
    return caption && !opts.strict ? reply(group, caption) : null;
  }
}

// A text to one number from the group number (when the sales number cannot reach them).
// TAP BUTTONS IN A GROUP (founder, 31 Oct: approve / reject a payment in the
// collection group). Up to three; each tap comes back as a "reply" whose id is
// the button's id (messagesOf). A refused post falls back to the words, with
// what to type instead. -> the message id, or null; never throws.
async function sendButtons(group, text, buttons, fallback) {
  const s = settings();
  const to = String(group || '').replace(/\D/g, '');
  if (!s.token || !to || !buttons || !buttons.length) return null;
  try {
    const res = await fetch(`${s.url}/messages/interactive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.token },
      body: JSON.stringify({
        to: to + '@g.us',
        type: 'button',
        body: { text: String(text).slice(0, 1000) },
        action: { buttons: buttons.slice(0, 3).map((b) => ({ type: 'quick_reply', title: String(b.title).slice(0, 25), id: String(b.id).slice(0, 256) })) },
      }),
      signal: AbortSignal.timeout(20000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.sent === false) {
      store.log('whapi', `buttons to group ${to} refused (HTTP ${res.status}): ${JSON.stringify(data).slice(0, 200)}`);
      refused(res.status, data);
      return fallback ? postToGroup(fallback, { group: to }) : null;
    }
    store.log('whapi', `buttons posted to group ${to}: ${buttons.map((b) => b.id).join(' / ')}`);
    return (data.message && data.message.id) || 'wag-' + Date.now();
  } catch (e) {
    store.log('whapi', 'buttons failed: ' + String((e && e.message) || e).slice(0, 120));
    return fallback ? postToGroup(fallback, { group: to }) : null;
  }
}

// IS THIS NUMBER ON WHATSAPP? (founder, 5 Dec: the account code goes to the customer's number; a number with no
// WhatsApp is a wrong number.) Whapi's "check phones". -> true | false | null (could not tell: carry on and send).
async function onWhatsApp(phone) {
  const s = settings();
  if (!s.token) return null;
  const digits = String(phone || '').replace(/\D/g, '');
  try {
    const res = await fetch(`${s.url}/contacts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.token },
      body: JSON.stringify({ blocking: 'wait', force_check: false, contacts: [digits] }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json().catch(() => ({}));
    const row = res.ok && Array.isArray(data.contacts) ? data.contacts.find((c) => String(c.input || '').replace(/\D/g, '') === digits) || data.contacts[0] : null;
    if (!row || !row.status) return null;
    if (/^valid$/i.test(row.status)) return true;
    if (/^invalid$/i.test(row.status)) return false;
    return null;
  } catch (e) {
    store.log('whapi', 'number check failed: ' + String((e && e.message) || e).slice(0, 100));
    return null;
  }
}

async function sendDirect(phone, text) {
  const s = settings();
  const res = await fetch(`${s.url}/messages/text`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.token },
    body: JSON.stringify({ to: String(phone).replace(/\D/g, ''), body: String(text) }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.sent === false) throw new Error('HTTP ' + res.status + ' ' + JSON.stringify(data).slice(0, 120));
  return (data.message && data.message.id) || true;
}

// A group named in WHAPI_GROUP_ID (the test groups): answered in full, as before.
const listed = (group) => settings().groups.includes(String(group || '').replace(/\D/g, ''));

// Would these words be held back as already posted to this group moments ago? (agent/index: the agent writes again.)
const alreadyPosted = (group, body) => {
  const b = String(body || '').trim();
  return b.length >= SAME_MIN_CHARS && Boolean(sameRecent(String(group || '').replace(/\D/g, ''), b));
};

module.exports = { deleteMessage, swipedPhoto, _docKeys: docKeys, _teamPosted: teamPosted, _notePosted: notePosted, alreadyPosted, messageMedia, personName, namesInText, quotedFor, onRefused, enabled, answers, listed, keyOk, groupOf, postToGroup, reply, fetchMedia, messagesOf, othersOf, start, ensureBaseline, createGroup, inviteLink, sendDirect, onWhatsApp, sendFile, sendButtons, groupName, replyTo, _settings: settings };
