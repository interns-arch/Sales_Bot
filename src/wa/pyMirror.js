'use strict';
// A COPY OF EVERY MESSAGE FOR THE PYTHON PORT (founder, 25 Oct: "user msg is
// send to both code and send to customer by JS code for now. and then slowly
// move to python code").
//
// In BOT_MIGRATION_MODE=shadow the Python bot gets, for every inbound WhatsApp
// message, an event (contract: autoflow-python/docs/event-contract.md) holding
// the raw Meta message and what WE made of it; and for every text we send, the
// text and how it was cleaned and cut. Python runs its own port of the same
// code and logs every difference. It sends nothing to anyone. JS stays the only
// bot that answers and acts.
//
// NOTHING HERE MAY SLOW OR BREAK A REPLY. A copy is put on a small in-memory
// queue and the caller returns at once. The queue is drained in the background,
// a few at a time, each post cut off after PY_MIRROR_TIMEOUT_MS. While Python
// restarts, copies wait and are retried with backoff (2 s, 4 s, 8 s … ) - but
// at most queueMax of them, for at most maxAgeMs, maxAttempts times each; past
// that they are dropped and counted, never piled up. Python is idempotent on
// eventId, so a copy that arrives twice is counted once there.
const crypto = require('crypto');
const config = require('../config');
const store = require('../store');
const { clean } = require('../core/safeText');

const INBOUND_SCHEMA = 'autoflow.shadow.inbound/1';
const OUTBOUND_SCHEMA = 'autoflow.shadow.outbound/1';
const MODES = new Set(['js_only', 'shadow']);
const PARALLEL = 4;
const QUIET_MS = 10 * 60 * 1000;

const queue = []; // { route, payload, eventId, firstAt, attempts, dueAt }
let inFlight = 0;
let timer = null;
let lastWarn = 0;
let warnedMode = false;
const stats = { queued: 0, accepted: 0, duplicate: 0, retried: 0, failed: 0, dropped: 0, lastError: null, lastAcceptedAt: null };
// The latest inbound event per chat, so a reply's copy names the message it answers (best effort).
const lastInbound = new Map();

function mode() {
  const m = config.migration.mode;
  if (MODES.has(m)) return m;
  if (!warnedMode) {
    warnedMode = true;
    store.log('pymirror', `BOT_MIGRATION_MODE=${m} is not a stage that exists - running js_only`);
  }
  return 'js_only';
}

const on = () => mode() === 'shadow' && Boolean(config.pyMirror.url);

function warn(why) {
  stats.lastError = why;
  if (Date.now() - lastWarn < QUIET_MS) return;
  lastWarn = Date.now();
  store.log('pymirror', `copy to Python not delivered (${why}); ${stats.dropped} dropped, ${stats.failed} given up so far`);
}

function enqueue(route, payload) {
  if (queue.length >= config.pyMirror.queueMax) {
    stats.dropped++;
    warn(`queue full (${config.pyMirror.queueMax})`);
    return;
  }
  queue.push({ route, payload, eventId: payload.eventId, firstAt: Date.now(), attempts: 0, dueAt: 0 });
  stats.queued++;
  schedule(0);
}

function schedule(ms) {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    drain();
  }, ms);
  if (timer.unref) timer.unref(); // never keeps the process alive
}

// 2 s, 4 s, 8 s … capped at 60 s.
const backoff = (n) => Math.min(60000, 2000 * 2 ** (n - 1));
// Worth trying again: no answer at all, or the service saying "not now".
const retryable = (status) => status === 0 || status === 429 || status >= 500;

function drain() {
  const now = Date.now();
  for (let i = 0; i < queue.length && inFlight < PARALLEL; ) {
    const item = queue[i];
    if (now - item.firstAt > config.pyMirror.maxAgeMs) {
      queue.splice(i, 1);
      stats.failed++;
      warn('too old to deliver');
      continue;
    }
    if (item.dueAt > now) {
      i++;
      continue;
    }
    queue.splice(i, 1);
    send(item);
  }
  if (queue.length) {
    const next = Math.min(...queue.map((x) => x.dueAt)) - Date.now();
    schedule(Math.max(50, next));
  }
}

function send(item) {
  inFlight++;
  item.attempts++;
  let status = 0;
  fetch(config.pyMirror.url + item.route, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-mirror-secret': config.pyMirror.secret, 'x-correlation-id': item.payload.correlationId || '' },
    body: JSON.stringify(item.payload),
    signal: AbortSignal.timeout(config.pyMirror.timeoutMs),
  })
    .then(async (res) => {
      status = res.status;
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const body = await res.json().catch(() => ({}));
      if (body && body.duplicate) stats.duplicate++;
      else stats.accepted++;
      stats.lastAcceptedAt = new Date().toISOString();
    })
    .catch((e) => {
      const why = status ? 'HTTP ' + status : String((e && e.cause && e.cause.code) || (e && e.name) || e);
      if (retryable(status) && item.attempts < config.pyMirror.maxAttempts) {
        item.dueAt = Date.now() + backoff(item.attempts);
        stats.retried++;
        if (queue.length < config.pyMirror.queueMax) queue.push(item);
        else stats.dropped++;
        stats.lastError = why;
      } else {
        stats.failed++;
        warn(why);
      }
    })
    .finally(() => {
      inFlight--;
      if (queue.length) schedule(50);
    });
}

const idOf = (botKey, providerId, kind) =>
  providerId ? `${botKey}:${kind}:${providerId}` : `${botKey}:${kind}:noid:${crypto.randomUUID()}`;

// What a media message carries: Meta's media id (fetched only through the JS
// bot's own token, never handed to Python), its type and checksum. No bytes, no URL.
function mediaOf(msg) {
  const kind = ['image', 'audio', 'document', 'video', 'sticker'].find((k) => msg && msg[k]);
  if (!kind) return null;
  const x = msg[kind];
  return {
    kind,
    providerMediaId: x.id || null,
    mimeType: x.mime_type || null,
    sha256: x.sha256 || null,
    fileName: x.filename || null,
    voice: kind === 'audio' ? Boolean(x.voice) : null,
  };
}

// One inbound Meta message: the raw message, the parts of the webhook value it
// was read with, and what handleWebhook made of it (before media download).
function inbound(botKey, msg, value, m) {
  if (!on()) return;
  try {
    const { mediaBase64, mediaMime, ...js } = m; // never ship file bytes
    const eventId = idOf(botKey, msg && msg.id, 'in');
    lastInbound.set(js.chatId, eventId);
    if (lastInbound.size > 2000) lastInbound.delete(lastInbound.keys().next().value);
    enqueue('/v1/events/inbound', {
      schema: INBOUND_SCHEMA,
      eventId,
      correlationId: eventId,
      bot: botKey,
      providerMessageId: (msg && msg.id) || null,
      receivedAt: new Date().toISOString(),
      sentAt: js.sentAt || null,
      conversationId: js.chatId,
      sender: js.from,
      isGroup: Boolean(js.isGroup),
      messageType: (msg && msg.type) || null,
      text: js.body || '',
      media: mediaOf(msg),
      context: { replyToId: js.contextId || null, forwarded: js.forwarded || null },
      raw: msg,
      value: { metadata: value && value.metadata, contacts: value && value.contacts },
      js,
    });
  } catch (e) {
    warn('could not build event');
  }
}

// One text the bot sent: what it was asked to send, what clean() made of it,
// and the pieces WhatsApp got.
function outbound(botKey, chatId, text, sentId) {
  if (!on() || typeof text !== 'string') return;
  try {
    const cleaned = clean(text);
    const { _pieces } = require('./cloudTransport');
    const chat = String(chatId || '');
    const key = /@/.test(chat) ? chat : chat + '@cloud';
    enqueue('/v1/events/outbound', {
      schema: OUTBOUND_SCHEMA,
      eventId: idOf(botKey, typeof sentId === 'string' ? sentId : null, 'out'),
      correlationId: lastInbound.get(key) || lastInbound.get(chat) || null,
      bot: botKey,
      conversationId: chat,
      sentAt: new Date().toISOString(),
      raw: text,
      cleaned,
      pieces: _pieces(cleaned),
    });
  } catch (e) {
    warn('could not build reply copy');
  }
}

function status() {
  return { mode: mode(), target: config.pyMirror.url ? 'set' : 'unset', queue: queue.length, inFlight, ...stats };
}

function _resetForTests() {
  queue.length = 0;
  inFlight = 0;
  if (timer) clearTimeout(timer);
  timer = null;
  lastWarn = 0;
  warnedMode = false;
  lastInbound.clear();
  for (const k of Object.keys(stats)) stats[k] = typeof stats[k] === 'number' ? 0 : null;
}

module.exports = { inbound, outbound, status, mode, INBOUND_SCHEMA, OUTBOUND_SCHEMA, _resetForTests };
