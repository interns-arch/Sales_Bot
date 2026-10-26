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
//
// A WEAK SECRET - all digits, or under 10 characters (a PIN) - is scrubbed only
// where it is a whole JSON string ("811000"), never as part of something
// longer (feature 3 review: WA_2FA_PIN's digits were cut out of phone numbers
// and timestamps, so staff numbers were wrong and a state copy failed to parse).
const isWeak = (v) => /^\d+$/.test(v) || v.length < 10;
function scrub(text) {
  const forms = new Set();
  const whole = new Set();
  for (const v of [...envSecrets(), ...learned]) {
    if (v.length < 6) continue;
    if (isWeak(v)) {
      whole.add(JSON.stringify(v));
      continue;
    }
    for (const f of [v, JSON.stringify(v).slice(1, -1), encodeURIComponent(v), new URLSearchParams({ x: v }).toString().slice(2)]) if (f) forms.add(f);
  }
  let s = text;
  for (const w of whole) {
    const v = JSON.parse(w);
    if (!/^\d+$/.test(v)) {
      // A short password: anywhere, as typed and inside JSON (re-test F).
      for (const f of new Set([v, w.slice(1, -1)])) if (s.includes(f)) s = s.split(f).join('<redacted>');
      continue;
    }
    // A PIN: wherever it stands on its own - never where it touches other digits,
    // which would cut it out of a phone number or a timestamp.
    let out = '';
    let from = 0;
    for (let at = s.indexOf(v); at >= 0; at = s.indexOf(v, at + 1)) {
      const before = s[at - 1];
      const after = s[at + v.length];
      if ((before >= '0' && before <= '9') || (after >= '0' && after <= '9') || at < from) continue;
      out += s.slice(from, at) + '<redacted>';
      from = at + v.length;
    }
    s = out + s.slice(from);
  }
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

const LOGIN_NAME = /^(username|user_?name|login|email)$/i;
function redactJson(v) {
  if (Array.isArray(v)) return v.map(redactJson);
  if (v && typeof v === 'object') {
    const out = {};
    const login = Object.keys(v).some((k) => /passw|^pass$|^pwd$/i.test(k));
    for (const [k, x] of Object.entries(v)) {
      if (login && LOGIN_NAME.test(k) && typeof x === 'string' && x !== '') out[k] = '<redacted>';
      else if (SECRET_KEY.test(k) && x !== null && x !== '' && typeof x !== 'boolean') {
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

// Keys that look like secrets anywhere in a raw JSON text, and the string values
// under them learned (scrubbed everywhere after). Parsing alone misses a key
// written twice: {"refresh_token":"x","refresh_token":null} parses to null.
const RAW_PAIR = /"((?:[^"\\]|\\.){1,200})"\s*:\s*("(?:[^"\\]|\\.)*")?/g;
// -> { found, unlearned }: unlearned when a secret key holds something that is not
// a plain string (a number, an object) - the text is then never kept raw.
const EMPTY_VALUE = /^\s*(null|""|true|false)\s*[,}\]]/;
function rawSecrets(s) {
  const out = { found: false, unlearned: false };
  if (typeof s !== 'string' || s.length > BODY_MAX || s.indexOf('"') === -1) return out;
  for (const m of s.matchAll(RAW_PAIR)) {
    if (!SECRET_KEY.test(m[1])) continue;
    out.found = true;
    let v;
    try {
      v = m[2] ? JSON.parse(m[2]) : undefined;
    } catch (_) {
      v = undefined;
    }
    if (typeof v === 'string') {
      if (v && !learn('authorization', v) && !learned.has(v)) out.unlearned = true;
    } else if (!EMPTY_VALUE.test(s.slice(m.index + m[0].length))) out.unlearned = true;
  }
  return out;
}

// A STEP of the portal client (feature 4 review #5): the calls made inside carry
// it, so Python's replay matches a login to a login and a refresh to a refresh,
// and a refresh JS's own timer made is told apart from one the message caused.
function withStep(step, fn) {
  const ctx = als.getStore();
  if (!ctx || !ctx.t || ctx.t.closed) return fn();
  return als.run({ ...ctx, step: ctx.step ? ctx.step + '/' + step : step }, fn);
}

// ---------------------------------------------------------------- recording
function install() {
  if (installed) return;
  installed = true;

  const realFetch = globalThis.fetch;
  globalThis.fetch = async function tracedFetch(input, init) {
    const ctx = als.getStore();
    const t = ctx && ctx.t;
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
    const rec = { seq: t.seq++, phase: ctx.phase, ...(ctx.step ? { step: ctx.step } : {}), method: ((init && init.method) || (input && input.method) || 'GET').toUpperCase(), url: redactUrl(url) };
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
      rec.errorMessage = String((e && e.message) || ''); // the code reads it (feature 4: /abort|timeout/)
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
        .then((s) => {
          const b = bodyOf(s, type);
          const secretKeys = rawSecrets(s);
          if (b && b.text !== undefined) {
            // What JSON.parse says about it: res.json() throws exactly this (review #3).
            try {
              JSON.parse(s);
            } catch (e) {
              b.parseError = String((e && e.message) || e);
            }
          }
          // A refusal's text goes into the error the code raises (dealerPortal: "-> HTTP 422
          // {...}"); JSON is kept parsed, so its first 200 characters are kept as they came -
          // only when nothing in it was a secret (feature 4).
          if (!res.ok && b && b.json !== undefined && !secretKeys.unlearned) {
            try {
              if (JSON.stringify(b.json) === JSON.stringify(JSON.parse(s))) b.head = s.slice(0, 200);
            } catch (_) {
              /* no head */
            }
          }
          rec.response = b;
        })
        .catch(() => (rec.response = null));
    }
    return res;
  };

  const db = require('../core/kb/db');
  const realQuery = db.query;
  // Noted when it is ASKED, not when it answers (feature 3: a background insert
  // could finish after the run closed, so whether it was in a recording
  // depended on timing). The rows are filled in when they come.
  db.query = async function tracedQuery(text, params, fallback) {
    const ctx = als.getStore();
    const t = ctx && ctx.t;
    const rec = t && !t.closed ? { seq: t.seq++, phase: ctx.phase, sql: String(text), params: params || [], rows: null, rowCount: null, fallback: false, pending: true } : null;
    if (rec) t.db.push(rec);
    const out = await realQuery.call(this, text, params, fallback);
    if (rec) {
      rec.rows = out && out.rows ? out.rows : null;
      rec.rowCount = out && typeof out.rowCount === 'number' ? out.rowCount : null;
      rec.fallback = out === fallback;
      delete rec.pending;
    }
    return out;
  };

  const realNow = Date.now;
  Date.now = function tracedNow() {
    const v = realNow();
    const ctx = als.getStore();
    const t = ctx && ctx.t;
    if (t && !t.closed && t.clock.length < 5000) t.clock.push(v);
    return v;
  };
  const realRandom = Math.random;
  Math.random = function tracedRandom() {
    const v = realRandom();
    const ctx = als.getStore();
    const t = ctx && ctx.t;
    if (t && !t.closed && t.random.length < 5000) t.random.push(v);
    return v;
  };
}

// What went out through the transport while this message was being handled.
function noteSend(method, args, result) {
  const ctx = als.getStore();
    const t = ctx && ctx.t;
  if (!t || t.closed) return;
  const plain = args.map((a) => (Buffer.isBuffer(a) ? { binary: true, length: a.length } : typeof a === 'function' ? '<fn>' : a));
  t.sends.push({ seq: t.seq++, phase: ctx.phase, method, args: plain, result: typeof result === 'string' ? result : null });
}

// A CHECKPOINT in the handler (feature 3 review): everything this run had
// sent, asked and changed up to here, so Python - which stops at the first
// step it has not ported - is compared with all of it, omissions included,
// not only with what it happened to do. A no-op outside a recorded run.
function mark(step) {
  const ctx = als.getStore();
    const t = ctx && ctx.t;
  if (!t || t.closed || t.marks.some((x) => x.step === step)) return;
  const changes = [];
  if (t.before) {
    try {
      const now = snapshot();
      if (now) diff(t.before, now, [], changes);
    } catch (_) {
      /* the checkpoint is recorded without changes */
    }
  }
  t.marks.push({
    step,
    seq: t.seq++,
    // What runs from here on - and only that - carries this phase. Work started
    // before the mark keeps the phase it started in, even when it finishes later
    // (feature 3: the behaviour insert is issued a moment after the handler moved on).
    phase: 'after:' + step,
    stateSkipped: !t.before,
    changes: changes.map((c) => ({ path: c.path, value: c.after === undefined ? null : c.after, absent: c.after === undefined })),
  });
  als.enterWith({ t, phase: 'after:' + step });
}

// The chatState janitor dropped these stale entries during this run. Its
// timing is kept in memory (chatState.js), so Python replays it from here.
function noteJanitor(slot, keys) {
  const ctx = als.getStore();
  const t = ctx && ctx.t;
  if (!t || t.closed) return;
  // With the phase it ran in: a sweep after a checkpoint is not expected before it (feature 3 re-test).
  t.janitor.push({ slot, keys, phase: ctx.phase });
}

// WHAT THE RUN READ FROM THIS PROCESS'S MEMORY (feature 4): a Dealer Portal
// session as it stood (has a token, until when, a refresh token, a renewal in
// flight - never the values), a cached answer served because the portal could
// not be reached, a cached user lookup. Python has no such memory; it replays
// these in order, as it replays the clock. `value` undefined = nothing there.
function noteMemory(kind, key, value) {
  const ctx = als.getStore();
  const t = ctx && ctx.t;
  if (!t || t.closed) return;
  let v = null;
  try {
    v = value === undefined ? null : redactJson(JSON.parse(JSON.stringify(value)));
  } catch (_) {
    v = null;
  }
  t.memory.push({ seq: t.seq++, phase: ctx.phase, kind, key: String(key), hit: value !== undefined, value: v });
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
    marks: [],
    janitor: [],
    memory: [],
    overlapped: active > 0,
    closed: false,
  };
  const before = snapshot();
  t.before = before;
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
    result = await als.run({ t, phase: 'run' }, fn);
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
      marks: t.marks,
      janitor: t.janitor,
      memory: t.memory,
      changes: changes.map((c) => ({ path: c.path, value: c.after === undefined ? null : c.after, absent: c.after === undefined })),
    };
    t.before = null;
    // Last line of defence: no secret value leaves, wherever it ended up.
    require('./pyMirror').enqueueTrace(JSON.parse(scrub(JSON.stringify(record))));
  } catch (e) {
    store.log('pytrace', 'could not record a run: ' + String((e && e.message) || e).slice(0, 120));
  }
}

// THE SETTINGS THE BOT RUNS ON, for the Python port (feature 3): who is staff,
// which numbers are listened to, the teams and flags - resolved config, and
// the environment the code reads directly (CREDIT_EXCEPTION_TO, LEARNING_TEACHER
// …). Credentials never: secret keys blanked, every secret value scrubbed.
//
// AND ONLY WHAT PYTHON NEEDS (feature 3 review): the environment is an
// allow-list of the names Python reads, not everything minus secrets (that
// carried the OS environment, portal and Odoo usernames, client ids); in the
// integration sections of the config every string but a phone number is
// omitted (keys stay: staff numbers are keys), and so are this machine's paths.
const ENV_FOR_PYTHON = [
  'CREDIT_EXCEPTION_TO', 'LEARNING_TEACHER', 'ALWAYS_HINGLISH', 'DEFAULT_LANG', 'CONVERSATION_KEEP',
  'CREATION_TEST_REQUESTERS', 'RESTOCK_SKIP_NUMBERS', 'GROUP_DEFAULT_MEMBERS', 'BEHAVIOR_SKIP_NUMBERS', 'BOT_MIGRATION_MODE', 'TZ',
];
const INTEGRATIONS = ['dealerPortal', 'relay', 'mailbox', 'odoo', 'gst', 'vahan', 'site', 'cloud', 'shopify', 'procureHub', 'twilio', 'ivr', 'gmail', 'gemini', 'kb'];
const PHONEISH = /^\+?\d[\d\s-]{8,}$/;
function omitStrings(v, keepTruthy) {
  if (Array.isArray(v)) return v.map((x) => omitStrings(x, keepTruthy));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, omitStrings(x, keepTruthy)]));
  if (typeof v === 'string') return PHONEISH.test(v.trim()) || v === '' ? v : '<omitted>';
  return v;
}
function safeSettings() {
  const cfg = redactJson(JSON.parse(JSON.stringify(config)));
  // A setting that is set stays truthy ('<omitted>'), an empty one stays '': Python
  // asks "is a database / model configured", never for the value.
  for (const k of INTEGRATIONS) if (k in cfg) cfg[k] = omitStrings(cfg[k]);
  for (const k of ['dataDir', 'sharedDir']) if (k in cfg) cfg[k] = '<omitted>';
  if (cfg.pyMirror) cfg.pyMirror = omitStrings(cfg.pyMirror);
  if (cfg.payments) for (const k of ['upiId', 'upiName', 'qrImage']) if (cfg.payments[k]) cfg.payments[k] = '<omitted>';
  // The portal client's own settings, none of them secret (feature 4): its paths
  // (not its host - Python matches calls by path) and the token timing, which
  // the secret-key rule would blank ("tokenLifetimeMs").
  try {
    const dp = config.dealerPortal || {};
    cfg.portalClient = {
      basePath: dp.baseUrl ? new URL(dp.baseUrl).pathname.replace(/\/$/, '') : '',
      loginPath: dp.loginPath || '',
      refreshPath: dp.refreshPath || '',
      tokenLifetimeMs: Number(dp.tokenLifetimeMs) || null,
      refreshBeforeMs: Number(dp.refreshBeforeMs) || null,
    };
  } catch (_) {
    cfg.portalClient = null;
  }
  const env = {};
  for (const k of ENV_FOR_PYTHON) if (process.env[k] !== undefined) env[k] = process.env[k];
  return JSON.parse(scrub(JSON.stringify({ config: cfg, env })));
}

module.exports = { run, noteSend, mark, noteJanitor, noteMemory, withStep, on, scrub, safeSettings, SCHEMA, _diff: diff, _redactJson: redactJson, _redactUrl: redactUrl };
