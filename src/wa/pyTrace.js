'use strict';
// A RECORDING OF HOW THE BOT HANDLED ONE MESSAGE, FOR THE PYTHON PORT.
//
// The Python bot (autoflow-python) is a rewrite of this one, tested in shadow
// (founder, 25 Oct: "built Python separately (complete function), running as a
// shadow, JS still replying"). To compare the two on EVERYTHING - not only how
// a message is read, but what was looked up, what the model said, what was
// sent and what was written down - each message's run is recorded here and
// replayed there:
//
//   started   the time, and the state as it was before the handler ran
//   calls     every HTTP call (Dealer Portal, Gemini, GST, Odoo …) and its answer
//   db        every database query and its rows
//   clock     every Date.now() and Math.random() the handler read
//   sends     everything it sent (text, choices, files, templates, typing)
//   changes   what changed in state.json, path by path
//
// Python runs its port on the same message, gets the SAME answers back from a
// replay of `calls` and `db` (it has no network and no credentials of its
// own), and compares what it sent, asked and changed with this record. The
// model's answer is replayed too, so even replies written by the model can be
// compared word for word.
//
// Only in BOT_MIGRATION_MODE=shadow. It changes nothing the handler does:
// fetch, Date.now and Math.random return what they always return, the record
// is posted after the handler has finished, and any failure in here is
// swallowed. NO SECRET LEAVES IN A RECORDING: keys in URLs, Authorization
// headers and whatever sits under a token / password / secret key are blanked,
// and every secret VALUE in the environment - and every value learned from
// under such a key, like a login's token - is scrubbed wherever it appears
// (review 25 Oct: Odoo sends its API key inside the RPC args, Shopify a
// form-encoded secret; no key name gives those away).
const { AsyncLocalStorage } = require('async_hooks');
const config = require('../config');
const store = require('../store');

const SCHEMA = 'autoflow.shadow.trace/1';
const BODY_MAX = 256 * 1024; // a body longer than this is kept as its length and a fingerprint
const SKIP_STATE = new Set(['logs', 'seenMessages']); // bookkeeping, not behaviour
// Copying and comparing a big state.json on every message costs the reply
// time (review 25 Oct: 2.7 MB took 150 ms). Past this size the run is recorded
// without its state; Python then skips the state comparison for it.
const STATE_MAX = (Number(process.env.PY_TRACE_STATE_MAX_MB) || 2) * 1024 * 1024;
// A key whose value is never recorded, whatever is under it. (Not "pin": in
// this business that is a postal PIN code.) autoflow-python/runtime/replay.py
// uses the same rule.
const SECRET_KEY = /token|passw|^pass$|^pwd$|secret|api[_-]?keys?$|apikey|authori[sz]ation|refresh|otp|jwt|session|^access$|^sig$|signature|credential|private[_-]?key|cookie/i;
// Keys whose string value is a credential worth LEARNING - scrubbed from every
// later recording. Narrower than SECRET_KEY (re-test 25 Oct: learning a
// session's "active" blanked that word in the next customer's message).
// Not "signature": Gemini's thoughtSignature is a long blob, blanked where it
// sits but not worth scrubbing everywhere (round 3).
const CREDENTIAL_KEY = /(^|_)(access|refresh|id|auth|bearer|session)?_?token$|^token$|^jwt$|^access$|^refresh$|passw|^pass$|secret|api[_-]?key$|apikey|authori[sz]ation|^sig$|cookie|private[_-]?key/i;
const LEARN_MAX_LEN = 4096; // longer is not a credential anyone types; it is still blanked where it sits
// Settings whose VALUES must never appear anywhere in a recording.
const SECRET_ENV = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|_PIN$|LOGINS|CREDENTIAL|DATABASE_URL/i;
const learned = new Set(); // credentials seen in traffic (a login's token), scrubbed everywhere after
const LEARNED_MAX = 100;

const als = new AsyncLocalStorage();
let installed = false;
let active = 0;
let warnedBig = false;

function on() {
  const mirror = require('./pyMirror');
  return mirror.mode() === 'shadow' && Boolean(config.pyMirror.url);
}

// ---------------------------------------------------------------- redaction
// Every secret value in the environment, and its pieces: a staff-logins list
// ("user:pass,user:pass" or JSON) and the password inside a database URL.
function envSecrets() {
  const out = new Set();
  const add = (v) => {
    v = String(v || '').trim();
    if (v.length >= 6) out.add(v);
  };
  for (const [k, v] of Object.entries(process.env)) {
    if (!v || !SECRET_ENV.test(k) || /^PY_MIRROR_(URL|TIMEOUT|QUEUE|MAX)/.test(k)) continue;
    add(v);
    if (/LOGINS/i.test(k)) {
      try {
        const j = JSON.parse(v);
        JSON.stringify(j, (key, x) => (typeof x === 'string' ? (add(x), x) : x));
      } catch (_) {
        for (const part of v.split(/[,;\s]+/)) for (const bit of part.split(':')) add(bit);
      }
    }
    if (/DATABASE_URL/i.test(k)) {
      try {
        add(decodeURIComponent(new URL(v).password));
      } catch (_) {
        /* not a URL */
      }
    }
  }
  return out;
}

// Each secret value -> '<redacted>' in a whole recording: as typed, as written
// inside JSON, URL-encoded both ways (encodeURIComponent and URLSearchParams'
// "+"), and cut short - from any 12 characters of its start, as far as it goes
// on, as a body sliced at a length would leave it.
//
// PLAIN TEXT SEARCH, NO REGEX (round 3, CRITICAL: a pattern built from a
// 2,500-character learned token aborted Node with an out-of-memory error the
// bot cannot catch). indexOf for the first 12 characters, then a character by
// character comparison: time and memory grow with the text, nothing else.
function scrub(text) {
  const forms = new Set();
  for (const v of [...envSecrets(), ...learned]) {
    if (v.length < 6) continue;
    for (const f of [v, JSON.stringify(v).slice(1, -1), encodeURIComponent(v), new URLSearchParams({ x: v }).toString().slice(2)]) if (f) forms.add(f);
  }
  let s = text;
  for (const f of [...forms].sort((a, b) => b.length - a.length)) {
    const head = f.length >= 16 ? f.slice(0, 12) : f;
    let at = s.indexOf(head);
    if (at < 0) continue;
    let out = '';
    let from = 0;
    while (at >= 0) {
      let len = head.length;
      if (f.length >= 16) while (len < f.length && s[at + len] === f[len]) len++;
      out += s.slice(from, at) + '<redacted>';
      from = at + len;
      at = s.indexOf(head, from);
    }
    s = out + s.slice(from);
  }
  return s;
}

// A credential worth remembering: long, and mixing letters and digits ("Bearer",
// "active", a postal code are not).
const looksLikeCredential = (v) => typeof v === 'string' && v.length >= 16 && v.length <= LEARN_MAX_LEN && /[A-Za-z]/.test(v) && /\d/.test(v);

function learn(key, v) {
  if (!CREDENTIAL_KEY.test(String(key)) || !looksLikeCredential(v)) return;
  learned.delete(v);
  learned.add(v);
  while (learned.size > LEARNED_MAX) learned.delete(learned.values().next().value);
}

function redactUrl(u) {
  try {
    const url = new URL(String(u));
    for (const k of [...url.searchParams.keys()]) {
      if (SECRET_KEY.test(k) || k === 'key') {
        learn(k, url.searchParams.get(k));
        url.searchParams.set(k, '<redacted>');
      }
    }
    return url.toString();
  } catch (_) {
    return String(u).replace(/([?&](?:key|token|secret|api_key|sig)=)[^&]*/gi, '$1<redacted>');
  }
}

function redactJson(v) {
  if (Array.isArray(v)) return v.map(redactJson);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      if (SECRET_KEY.test(k) && x !== null && x !== '' && typeof x !== 'boolean') {
        learn(k, x); // a credential's value is scrubbed wherever else it turns up
        out[k] = '<redacted>';
      } else out[k] = redactJson(x);
    }
    return out;
  }
  return v;
}

function fingerprint(s) {
  return require('crypto').createHash('sha256').update(s).digest('hex').slice(0, 16);
}

// A body as text, secrets blanked; JSON stays JSON so Python can compare it.
function bodyOf(text, type) {
  if (text == null) return null;
  const s = String(text);
  if (s.length > BODY_MAX) return { truncated: true, length: s.length, sha: fingerprint(s) };
  if (/json/i.test(type || '') || /^[\s]*[{[]/.test(s)) {
    try {
      return { json: redactJson(JSON.parse(s)) };
    } catch (_) {
      /* not JSON after all */
    }
  }
  // A form body: client_id=…&client_secret=…
  if (/^[\w.%-]+=[^&\s]*(&[\w.%-]+=[^&\s]*)*$/.test(s)) {
    try {
      const p = new URLSearchParams(s);
      for (const k of [...p.keys()]) {
        if (SECRET_KEY.test(k)) {
          learn(k, p.get(k));
          p.set(k, '<redacted>');
        }
      }
      return { form: Object.fromEntries(p) };
    } catch (_) {
      /* not a form after all */
    }
  }
  return { text: s };
}

// ---------------------------------------------------------------- recording
function install() {
  if (installed) return;
  installed = true;

  const realFetch = globalThis.fetch;
  globalThis.fetch = async function tracedFetch(input, init) {
    const t = als.getStore();
    const url = typeof input === 'string' ? input : (input && input.url) || String(input);
    if (!t || t.closed || (config.pyMirror.url && url.startsWith(config.pyMirror.url))) return realFetch(input, init);
    // Headers are never recorded, but a token they carry is learned, so it is
    // scrubbed if an answer echoes it (round 3: a session token only ever seen
    // in a header leaked through a plain-text answer).
    try {
      const h = new Headers((init && init.headers) || (input && input.headers) || {});
      for (const name of ['authorization', 'x-api-key', 'api-key', 'x-auth-token', 'cookie']) {
        const v = h.get(name);
        if (v) for (const part of v.split(/[\s,;=]+/)) learn('authorization', part);
      }
    } catch (_) {
      /* unusual headers: nothing learned */
    }
    const rec = { seq: t.seq++, method: ((init && init.method) || (input && input.method) || 'GET').toUpperCase(), url: redactUrl(url) };
    try {
      const body = init && init.body;
      rec.request = typeof body === 'string' ? bodyOf(body, '') : body ? { binary: true } : null;
    } catch (_) {
      rec.request = null;
    }
    t.calls.push(rec);
    let res;
    try {
      res = await realFetch(input, init);
    } catch (e) {
      rec.error = String((e && e.cause && e.cause.code) || (e && e.name) || e);
      throw e;
    }
    rec.status = res.status;
    const type = res.headers.get('content-type') || '';
    rec.contentType = type;
    if (/^(image|audio|video|application\/(pdf|octet-stream|vnd))/i.test(type)) {
      rec.response = { binary: true, length: Number(res.headers.get('content-length')) || null };
    } else {
      res
        .clone()
        .text()
        .then((s) => (rec.response = bodyOf(s, type)))
        .catch(() => (rec.response = null));
    }
    return res;
  };

  const db = require('../core/kb/db');
  const realQuery = db.query;
  db.query = async function tracedQuery(text, params, fallback) {
    const t = als.getStore();
    const out = await realQuery.call(this, text, params, fallback);
    if (t && !t.closed) {
      t.db.push({
        seq: t.seq++,
        sql: String(text),
        params: params || [],
        rows: out && out.rows ? out.rows : null,
        rowCount: out && typeof out.rowCount === 'number' ? out.rowCount : null,
        fallback: out === fallback,
      });
    }
    return out;
  };

  const realNow = Date.now;
  Date.now = function tracedNow() {
    const v = realNow();
    const t = als.getStore();
    if (t && !t.closed && t.clock.length < 5000) t.clock.push(v);
    return v;
  };
  const realRandom = Math.random;
  Math.random = function tracedRandom() {
    const v = realRandom();
    const t = als.getStore();
    if (t && !t.closed && t.random.length < 5000) t.random.push(v);
    return v;
  };
}

// What went out through the transport while this message was being handled.
function noteSend(method, args, result) {
  const t = als.getStore();
  if (!t || t.closed) return;
  const plain = args.map((a) => (Buffer.isBuffer(a) ? { binary: true, length: a.length } : typeof a === 'function' ? '<fn>' : a));
  t.sends.push({ seq: t.seq++, method, args: plain, result: typeof result === 'string' ? result : null });
}

// ---------------------------------------------------------------- state diff
// Path by path. Arrays: element by element while both have it, then what was
// added; a shrunk array is recorded whole.
function diff(a, b, path, out) {
  if (a === b) return;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (b.length < a.length) return out.push({ path, before: a, after: b });
    for (let i = 0; i < a.length; i++) diff(a[i], b[i], path.concat(i), out);
    for (let i = a.length; i < b.length; i++) out.push({ path: path.concat(i), before: undefined, after: b[i] });
    return;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (path.length === 0 && SKIP_STATE.has(k)) continue;
      diff(a[k], b[k], path.concat(k), out);
    }
    return;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ path, before: a, after: b });
}

function snapshot() {
  try {
    const s = store.load();
    const copy = {};
    for (const k of Object.keys(s)) if (!SKIP_STATE.has(k)) copy[k] = s[k];
    const text = JSON.stringify(copy);
    if (text.length > STATE_MAX) {
      if (!warnedBig) {
        warnedBig = true;
        store.log('pytrace', `state.json is ${Math.round(text.length / 1048576)} MB - runs are recorded without state (PY_TRACE_STATE_MAX_MB)`);
      }
      return null;
    }
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

// ---------------------------------------------------------------- one run
// Wraps the handlers for one inbound message. Returns what fn returns.
async function run(botKey, msg, m, fn) {
  if (!on()) return fn();
  install();
  const t = {
    seq: 0,
    startedAt: Date.now(),
    calls: [],
    db: [],
    clock: [],
    random: [],
    sends: [],
    overlapped: active > 0,
    closed: false,
  };
  const before = snapshot();
  t.stateSkipped = before === null;
  // The same id as the message's copy (wa/pyMirror), so the two can be joined.
  const id = require('./pyMirror').inboundIdOf(m, msg && msg.id);
  // The message as the handlers got it: they add to it (receivedAt, groupId …).
  let given = null;
  try {
    const { mediaBase64, mediaMime, ...rest } = m;
    given = JSON.parse(JSON.stringify(rest));
    given.media = mediaBase64 ? { mime: mediaMime || null, length: mediaBase64.length, sha: fingerprint(mediaBase64) } : null;
  } catch (_) {
    given = null;
  }
  active++;
  let result;
  let thrown = null;
  try {
    result = await als.run(t, fn);
  } catch (e) {
    thrown = e;
  }
  active--;
  if (active > 0) t.overlapped = true;
  t.durationMs = Date.now() - t.startedAt;
  // What this run changed, read NOW: a moment later the next message's run
  // may have changed more (25 Oct, caught by the Python replay test).
  const changes = [];
  try {
    const after = before ? snapshot() : null;
    if (before && after) diff(before, after, [], changes);
  } catch (_) {
    /* recorded without changes */
  }
  // Posted a little later: a response body read in the background may still be arriving.
  setTimeout(() => finish(botKey, id, given, t, changes, thrown), 250).unref?.();
  if (thrown) throw thrown;
  return result;
}

function finish(botKey, id, message, t, changes, thrown) {
  try {
    t.closed = true;
    if (!message) return;
    const record = {
      schema: SCHEMA,
      eventId: `${botKey}:trace:${id}`,
      correlationId: `${botKey}:in:${id}`,
      bot: botKey,
      startedAt: t.startedAt,
      durationMs: t.durationMs,
      overlapped: t.overlapped,
      stateSkipped: t.stateSkipped,
      error: thrown ? String((thrown && thrown.message) || thrown).slice(0, 300) : null,
      message,
      stateBefore: changes.map((c) => ({ path: c.path, value: c.before === undefined ? null : c.before, absent: c.before === undefined })),
      calls: t.calls,
      db: t.db,
      clock: t.clock,
      random: t.random,
      sends: t.sends,
      changes: changes.map((c) => ({ path: c.path, value: c.after === undefined ? null : c.after, absent: c.after === undefined })),
    };
    // Last line of defence: no secret value leaves, wherever it ended up.
    require('./pyMirror').enqueueTrace(JSON.parse(scrub(JSON.stringify(record))));
  } catch (e) {
    store.log('pytrace', 'could not record a run: ' + String((e && e.message) || e).slice(0, 120));
  }
}

module.exports = { run, noteSend, on, scrub, SCHEMA, _diff: diff, _redactJson: redactJson, _redactUrl: redactUrl };
