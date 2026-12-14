'use strict';
// AN APPROVER'S MESSAGE WHATSAPP TOOK, THEN FAILED, GOES AGAIN (founder, 14 Dec: "check why prateek sir not getting any
// loss billing approval notification"; live 14 Dec: LOSS-13/14/15 and four more were accepted by Meta at 11:46–12:00 IST
// and failed at 12:06 with 131042 "errors related to your payment method" — the bot had logged them "sent to 1
// approver(s)", and nothing went again; delivery was back at 12:11).
//
// Every message the Cloud API takes for an approver (loss, discount and credit-note approvers, the admins) is kept here
// for a while by its WhatsApp id with the request body itself. When the webhook later says it FAILED for a passing reason
// (Meta's general error, a payment / billing hold, service unavailable, too many messages), it is queued and posted
// again, the same body, every 5 minutes until it goes — at most 6 times, and never after 6 hours (an approval card that
// old has been dealt with on the portal). A failure that means what it says (no 24-hour window, not on WhatsApp) is left
// to core/deliveryWatch, as before.
//
//   RESEND_FAILED=off     nothing kept, nothing sent again
//   RESEND_FAILED_TO      more numbers to watch, comma-separated
const config = require('../config');
const store = require('../store');
const chatState = require('./chatState');

const KEEP_MS = 6 * 60 * 60 * 1000;
const EVERY_MS = 5 * 60 * 1000;
const MAX_TRIES = 6;
// Meta's passing failures: general error, payment / billing, service unavailable, rate limits.
const PASSING = new Set([131000, 131042, 131016, 130429, 131056, 1, 2]);

const sentBodies = chatState.slot('resendFailed.sent', { maxAgeMs: KEEP_MS }); // wamid -> { to, path, body, at, tries, first }
const queue = chatState.slot('resendFailed.queue', { maxAgeMs: KEEP_MS }); // wamid -> { to, path, body, at, tries, first, code }
let timer = null;
let running = false;

const on = () => !/^(off|false|0|no)$/i.test(String(process.env.RESEND_FAILED || '').trim());
const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);

function watched() {
  const out = new Set();
  const add = (p) => ten(p).length === 10 && out.add(ten(p));
  try {
    Object.keys(require('./lossBilling').approvers() || {}).forEach(add);
  } catch (_) {
    /* no loss approvers set */
  }
  Object.keys(config.discountApprovers || {}).forEach(add);
  Object.keys(config.creditNoteApprovers || {}).forEach(add);
  (config.adminNumbers || []).forEach(add);
  String(process.env.RESEND_FAILED_TO || '').split(',').forEach(add);
  return out;
}

// A message the Cloud API took (cloudTransport._post). Kept only for a watched number, and never a read mark / typing.
function remember(id, path, body, prior = null) {
  if (!on() || !id || !body || !body.to || body.status === 'read' || !/\/messages$/.test(String(path || ''))) return;
  if (!watched().has(ten(body.to))) return;
  sentBodies.set(String(id), { to: String(body.to), path, body, at: Date.now(), tries: prior ? prior.tries : 0, first: prior ? prior.first : Date.now() });
}

// The webhook's failed status (cloudTransport.onDeliveryFailed). -> true when queued to go again.
function onFailed({ id, to, code, why }) {
  if (!on() || !id) return false;
  const s = sentBodies.get(String(id));
  if (!s) return false;
  sentBodies.delete(String(id));
  if (!PASSING.has(Number(code))) return false;
  if (s.tries >= MAX_TRIES || Date.now() - s.first > KEEP_MS) {
    store.log('resend', `+${to}: a message failed again (${code}) — given up after ${s.tries} resend(s)`);
    return false;
  }
  queue.set(String(id), { ...s, code: Number(code) || null, failedAt: Date.now() });
  store.log('resend', `+${to}: a message WhatsApp took then failed (${code} ${String(why || '').slice(0, 60)}) — sent again in up to 5 min`);
  return true;
}

// One round: oldest first; one refused at the send stops the round (Meta still refusing).
async function runOnce(transport) {
  const r = { sent: 0, failed: 0, dropped: 0 };
  if (!on() || running || !transport || !transport._post) return r;
  running = true;
  try {
    const items = [...queue.entries()].map(([id, v]) => ({ id, ...v })).sort((a, b) => a.first - b.first);
    for (const it of items) {
      queue.delete(it.id);
      if (Date.now() - it.first > KEEP_MS) {
        r.dropped++;
        store.log('resend', `+${it.to}: a failed message is older than 6 hours — not sent again`);
        continue;
      }
      try {
        const data = await transport._post(it.path, it.body);
        const nid = data && data.messages && data.messages[0] && data.messages[0].id;
        // Kept again under its new id: a second later failure queues it once more.
        remember(nid, it.path, it.body, { tries: (it.tries || 0) + 1, first: it.first });
        r.sent++;
        store.log('resend', `+${it.to}: failed message sent again (try ${(it.tries || 0) + 1}, first sent ${new Date(it.first).toISOString().slice(11, 16)} UTC)`);
      } catch (e) {
        queue.set(it.id, { ...it, tries: (it.tries || 0) + 1 });
        r.failed++;
        store.log('resend', `+${it.to}: still refused — ` + String((e && e.message) || e).slice(0, 100));
        break;
      }
    }
  } finally {
    running = false;
  }
  return r;
}

// Called once per Cloud transport.
function attach(transport) {
  if (!transport || transport._resendAttached) return;
  transport._resendAttached = true;
  if (transport.onDeliveryFailed) transport.onDeliveryFailed((f) => onFailed(f));
  if (process.env.NODE_ENV === 'test' || timer) return;
  timer = setInterval(() => runOnce(transport).catch((e) => store.log('resend', 'round failed: ' + String((e && e.message) || e).slice(0, 100))), EVERY_MS);
  if (timer.unref) timer.unref();
}

module.exports = { attach, remember, onFailed, runOnce, watched, on, _queue: queue, _sent: sentBodies };
