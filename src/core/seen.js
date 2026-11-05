'use strict';
// One message, processed once.
//
// Meta retries a webhook it thinks was not acknowledged, and the relay offers a
// message again when the bot never confirmed it. Nothing in the bot stopped a
// repeat: the same "Brake Pad 5" could land twice and double the cart, and the
// same "yes" could punch twice. The message id (`wamid…`) is the only thing
// that identifies a message across those retries, so it is written down.
//
// When it is written down matters. A restart in the middle of a message used to
// run it again when the relay offered it a second time (4 Nov, live, ORD-1661: a
// deploy cut off Shubham Singh's "hnn" just after the draft SO went; 32 seconds later
// the same "hnn" came back, was read as his yes to that draft, and punched the order).
// A message half done may have sent or changed anything, so it is never run twice:
//   claim(id)  - 'new': ours. 'duplicate': seen, or being handled now.
//                'cut': a restart stopped it half way; the person is asked to resend
//   done(id)   - handled; recorded in state.json so a retry is dropped
// A duplicate arriving while the first copy is still being handled is stopped
// by the in-flight set; one arriving after is stopped by the record.
const store = require('../store');

const TTL_MS = 24 * 60 * 60 * 1000; // Meta stops retrying long before this
const MAX = 5000;
const inFlight = new Set();

function all() {
  const st = store.load();
  if (!st.seenMessages) st.seenMessages = {};
  return st.seenMessages;
}

function prune(m) {
  const cutoff = Date.now() - TTL_MS;
  for (const k of Object.keys(m)) if (!(m[k] > cutoff)) delete m[k];
  const keys = Object.keys(m);
  if (keys.length > MAX) {
    // Oldest first, keep the newest MAX.
    keys.sort((a, b) => m[a] - m[b]);
    for (const k of keys.slice(0, keys.length - MAX)) delete m[k];
  }
}

const keyOf = (key, id) => String(key || 'wa') + ':' + String(id);

// Begun and not finished, kept across a restart (a deploy's stop writes it first).
function started() {
  const st = store.load();
  if (!st.startedMessages) st.startedMessages = {};
  return st.startedMessages;
}

// A message with no id cannot be deduped - it is let through, because dropping a
// real customer message is worse than a rare duplicate.
function claim(key, id) {
  if (!id) return 'new';
  const k = keyOf(key, id);
  if (inFlight.has(k) || all()[k]) {
    store.log('seen', 'duplicate message ignored: ' + String(id).slice(-14));
    return 'duplicate';
  }
  const s = started();
  if (s[k]) {
    store.log('seen', 'message cut off by a restart, not run again: ' + String(id).slice(-14));
    done(key, id);
    return 'cut';
  }
  inFlight.add(k);
  s[k] = Date.now();
  prune(s);
  store.save();
  return 'new';
}

// Ours to handle?
const begin = (key, id) => claim(key, id) === 'new';

// Handled - whether it went well or not. A handler that threw once would
// throw again, and a retry that half-worked would reply twice.
function done(key, id) {
  if (!id) return;
  const k = keyOf(key, id);
  inFlight.delete(k);
  delete started()[k];
  const m = all();
  m[k] = Date.now();
  prune(m);
  store.save();
}

// true the FIRST time this id is seen, false every time after (begin + done
// in one step, for callers that handle a message synchronously).
function firstTime(key, id) {
  if (!begin(key, id)) return false;
  done(key, id);
  return true;
}

function forget(key, id) {
  const k = keyOf(key, id);
  inFlight.delete(k);
  delete started()[k];
  delete all()[k];
  store.save();
}

// Tests only: what a restart forgets.
const _restart = () => inFlight.clear();

module.exports = { claim, begin, done, firstTime, forget, TTL_MS, _restart };
