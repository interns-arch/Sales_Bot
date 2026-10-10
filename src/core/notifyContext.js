'use strict';
// WHAT THE OTHER APP TOLD A CUSTOMER THROUGH US (founder, 10 Oct: "it will get
// the context of the order ... you have to send the template to the number,
// then bot will handle as a customer"). POST /api/notify/customer sends the
// template; what it was about is kept here against the customer's number, and
// their next message reaches the agent with a note in front of it — so "kab
// tak aayega?" is answered about THAT order, not with "which order?".
const store = require('../store');
const chatState = require('./chatState');

const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const sent = chatState.slot('notify.sent', { maxAgeMs: KEEP_MS }); // phone -> [{ at, template, text, context, shown }]

const clip = (s, n) => {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

// The order's context as the app sent it: words, or an object written out.
function contextText(context) {
  if (context == null || context === '') return '';
  if (typeof context === 'string') return clip(context, 800);
  try {
    return clip(
      Object.entries(context)
        .filter(([, v]) => v != null && v !== '')
        .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`)
        .join('; '),
      800,
    );
  } catch (_) {
    return '';
  }
}

// After a template went out. `text` is what the customer read.
function record(phone, { template, text, context }) {
  const p = store.normPhone(phone);
  if (!p) return;
  const list = (sent.get(p) || []).filter((x) => Date.now() - x.at < KEEP_MS).slice(-4);
  list.push({ at: Date.now(), template: template || null, text: clip(text, 500), context: contextText(context), shown: false });
  sent.set(p, list);
}

// The note for the customer's next message: every update not yet put in front
// of the agent (marked shown), or null. Never throws.
function noteFor(phone) {
  try {
    const p = store.normPhone(phone);
    const list = p ? sent.get(p) || [] : [];
    const fresh = list.filter((x) => !x.shown && Date.now() - x.at < KEEP_MS);
    if (!fresh.length) return null;
    sent.set(p, list.map((x) => ({ ...x, shown: true })));
    return fresh
      .map((x) => {
        const when = new Date(x.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
        return `[We sent them a WhatsApp update (${when}): "${x.text}"${x.context ? ` — order details from our order system: ${x.context}` : ''}. Their message may be a reply to it; answer about this order.]`;
      })
      .join('\n');
  } catch (_) {
    return null;
  }
}

module.exports = { record, noteFor, contextText };
