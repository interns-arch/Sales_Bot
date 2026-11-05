#!/usr/bin/env node
'use strict';
// THE PYTHON PORT GETS A COPY; ONLY JS ANSWERS.
//
// 25 Oct (founder): "user msg is send to both code and send to customer by JS
// code for now". The lines these tests hold, against a fake Python on this PC:
// every message reaches Python, the customer still gets exactly one reply from
// JS, and nothing Python does - being down, slow or erroring - changes that.
// Meta is never called (its send is stubbed) and state lives in a scratch dir.
//
//   npm run test:pymirror
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'autoflow-pymirror-test-'));
process.env.SHARED_DIR = path.join(process.env.DATA_DIR, 'shared');
process.env.BOT_MIGRATION_MODE = 'js_only';
process.env.PY_MIRROR_URL = '';
const config = require('../src/config');
const { CloudTransport } = require('../src/wa/cloudTransport');
const { _watched: watched } = require('../src/wa/transport');
const pyMirror = require('../src/wa/pyMirror');

// ---- a fake Python: records events, answers like the real one ----
function fakePython({ delayMs = 0, status = null } = {}) {
  const got = { inbound: [], outbound: [], trace: [], state: [] };
  const seenIds = new Set();
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      setTimeout(() => {
        if (status) {
          res.writeHead(status);
          return res.end('{}');
        }
        const ev = JSON.parse(body);
        const dup = seenIds.has(ev.eventId);
        seenIds.add(ev.eventId);
        if (!dup) got[req.url.split('/').pop()].push({ ev, secret: req.headers['x-mirror-secret'] });
        res.writeHead(dup ? 200 : 202, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ accepted: true, duplicate: dup }));
      }, delayMs);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, got, url: 'http://127.0.0.1:' + server.address().port })));
}

// ---- the real transport, with Meta stubbed and one handler that replies once ----
let wamid = 0;
function bot() {
  const t = new CloudTransport('customer', 'test');
  t._downloadMedia = async () => ({ base64: 'QUJD', mime: 'image/jpeg' });
  t.sends = [];
  t._post = async (url, payload) => {
    t.sends.push(payload);
    return { messages: [{ id: 'wamid.OUT' + t.sends.length }] };
  };
  const w = watched(t, 'customer');
  w.onMessage(async (m) => {
    await w.sendText(m.from, 'Reply to: ' + (m.body || m.mediaType) + ' — Dealer Portal GET /x -> HTTP 404');
    return true;
  });
  return t;
}
const text = (body, id) => ({ from: '919811000001', id: id || 'wamid.IN' + ++wamid, timestamp: '1761370000', type: 'text', text: { body } });
const webhook = (msg) => ({ entry: [{ changes: [{ field: 'messages', value: { contacts: [{ wa_id: msg.from, profile: { name: 'Test' } }], messages: [msg] } }] }] });
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await settle(100);
  }
  return false;
};

function shadowTo(url, extra = {}) {
  pyMirror._resetForTests();
  config.migration.mode = 'shadow';
  Object.assign(config.pyMirror, { url, secret: 'test-secret', timeoutMs: 1000, queueMax: 500, maxAgeMs: 15 * 60000, maxAttempts: 6 }, extra);
}

let bad = 0;
function check(label, ok, detail) {
  if (!ok) bad++;
  console.log((ok ? '  ok   ' : '  WRONG') + '  ' + label + (ok || !detail ? '' : '  -> ' + detail));
}

(async () => {
  // 1. Both receive it; only JS replies.
  {
    const py = await fakePython();
    shadowTo(py.url);
    const t = bot();
    await t.handleWebhook(webhook(text('brake pad swift 2 set')));
    await until(() => py.got.inbound.length && py.got.outbound.length);
    const ev = py.got.inbound[0] && py.got.inbound[0].ev;
    check('1. a text: JS sends exactly one reply', t.sends.length === 1, t.sends.length);
    check('1. Python gets the message as a v1 event', ev && ev.schema === 'autoflow.shadow.inbound/1' && ev.eventId === 'customer:in:' + ev.providerMessageId && ev.text === 'brake pad swift 2 set');
    check('1. ...with the shared secret', py.got.inbound[0] && py.got.inbound[0].secret === 'test-secret');
    const out = py.got.outbound[0] && py.got.outbound[0].ev;
    check('1. Python gets the reply copy, tied to the message', out && out.correlationId === ev.eventId && out.cleaned.indexOf('HTTP 404') < 0 && out.pieces.length === 1);
    py.server.close();
  }

  // 2. Python offline: JS replies normally and fast.
  {
    shadowTo('http://127.0.0.1:9'); // nothing listens there
    const t = bot();
    const t0 = Date.now();
    await t.handleWebhook(webhook(text('rate batao')));
    const ms = Date.now() - t0;
    check('2. Python offline: the customer still gets the reply', t.sends.length === 1);
    check('2. ...without waiting for Python (' + ms + ' ms)', ms < 300, ms);
    await settle(500);
    check('2. ...and the failed copy waits for a retry, not lost', pyMirror.status().queue + pyMirror.status().retried >= 1, JSON.stringify(pyMirror.status()));
  }

  // 3. Python slow: reply latency unaffected.
  {
    const py = await fakePython({ delayMs: 3000 });
    shadowTo(py.url, { timeoutMs: 500 });
    const t = bot();
    const t0 = Date.now();
    await t.handleWebhook(webhook(text('slow python')));
    const ms = Date.now() - t0;
    check('3. Python slow (3 s): reply sent in ' + ms + ' ms', t.sends.length === 1 && ms < 300, ms);
    py.server.close();
    py.server.closeAllConnections && py.server.closeAllConnections();
  }

  // 4 + 12. Meta retries a webhook, in sequence and at the same time.
  {
    const py = await fakePython();
    shadowTo(py.url);
    const t = bot();
    const msg = text('same message', 'wamid.RETRY1');
    await t.handleWebhook(webhook(msg));
    await t.handleWebhook(webhook(msg));
    const msg2 = text('same message, twice at once', 'wamid.RETRY2');
    await Promise.all([t.handleWebhook(webhook(msg2)), t.handleWebhook(webhook(msg2))]);
    await until(() => py.got.inbound.length >= 2);
    await settle(400);
    check('4. a retried webhook: one reply, not two', t.sends.length === 2, t.sends.length);
    check('4. ...and one copy to Python', py.got.inbound.filter((x) => x.ev.providerMessageId === 'wamid.RETRY1').length === 1);
    check('12. the same message twice at once: one reply, one copy', py.got.inbound.filter((x) => x.ev.providerMessageId === 'wamid.RETRY2').length === 1);
    py.server.close();
  }

  // 5. A photo: Meta's media id goes to Python, never the bytes or a URL.
  {
    const py = await fakePython();
    shadowTo(py.url);
    const t = bot();
    await t.handleWebhook(webhook({ from: '919811000002', id: 'wamid.IMG1', timestamp: '1761370000', type: 'image', image: { id: 'MEDIA1', mime_type: 'image/jpeg', sha256: 'abc', caption: '55311M76G21 2 pc' } }));
    await until(() => py.got.inbound.length);
    const ev = py.got.inbound[0] && py.got.inbound[0].ev;
    check('5. a photo: JS replies once', t.sends.length === 1);
    check('5. Python gets its media id and caption, no bytes', ev && ev.media && ev.media.providerMediaId === 'MEDIA1' && ev.text === '55311M76G21 2 pc' && !JSON.stringify(ev).includes('QUJD') && !('mediaBase64' in ev.js));
    py.server.close();
  }

  // 6. A voice note.
  {
    const py = await fakePython();
    shadowTo(py.url);
    const t = bot();
    await t.handleWebhook(webhook({ from: '919811000003', id: 'wamid.VOICE1', timestamp: '1761370000', type: 'audio', audio: { id: 'MEDIA2', voice: true, mime_type: 'audio/ogg' } }));
    await until(() => py.got.inbound.length);
    const ev = py.got.inbound[0] && py.got.inbound[0].ev;
    check('6. a voice note: one reply; Python told it is a voice note', t.sends.length === 1 && ev && ev.media.voice === true && ev.js.voice === true);
    py.server.close();
  }

  // 13 (JS side). Python restarts: copies made while it was down arrive once it is back.
  {
    const port = await new Promise((r) => {
      const s = http.createServer().listen(0, '127.0.0.1', () => {
        const p = s.address().port;
        s.close(() => r(p));
      });
    });
    shadowTo('http://127.0.0.1:' + port);
    const t = bot();
    await t.handleWebhook(webhook(text('while python restarts')));
    await settle(300);
    const py = await fakePython();
    py.server.close();
    // bring the fake Python up on the port the bot is pointing at
    const back = http.createServer(py.server.listeners('request')[0]);
    await new Promise((r) => back.listen(port, '127.0.0.1', r));
    const arrived = await until(() => py.got.inbound.length === 1 && py.got.outbound.length === 1, 20000);
    check('13. Python back after a restart: the waiting copies arrive, once', arrived, JSON.stringify(pyMirror.status()));
    back.close();
  }

  // 14 + 15. Switching the flag: js_only <-> shadow never doubles or drops a reply.
  {
    const py = await fakePython();
    shadowTo(py.url);
    const t = bot();
    await t.handleWebhook(webhook(text('in shadow')));
    config.migration.mode = 'js_only'; // rollback
    await t.handleWebhook(webhook(text('after rollback')));
    config.migration.mode = 'shadow';
    await t.handleWebhook(webhook(text('shadow again')));
    config.migration.mode = 'python_replies'; // a stage that does not exist
    await t.handleWebhook(webhook(text('unknown stage')));
    await settle(800);
    check('14. every message answered exactly once across switches', t.sends.length === 4, t.sends.length);
    check('15. rollback to js_only: no copies while it is on', py.got.inbound.map((x) => x.ev.text).join('|') === 'in shadow|shadow again', py.got.inbound.map((x) => x.ev.text).join('|'));
    check('14. an unknown stage runs as js_only', pyMirror.mode() === 'js_only');
    py.server.close();
  }

  // Python erroring (500) and a full queue: bounded, never thrown at the bot.
  {
    const py = await fakePython({ status: 500 });
    shadowTo(py.url, { maxAttempts: 2, queueMax: 3 });
    const t = bot();
    for (let i = 0; i < 6; i++) await t.handleWebhook(webhook(text('burst ' + i)));
    await settle(5000);
    const s = pyMirror.status();
    check('Python erroring + queue full: all 6 customers answered', t.sends.length === 6);
    check('...copies dropped or given up, queue bounded (' + JSON.stringify({ q: s.queue, d: s.dropped, f: s.failed }) + ')', s.queue <= 3 && s.dropped + s.failed >= 6);
    py.server.close();
  }

  // The recording of a whole run (wa/pyTrace): calls, queries, clock, sends,
  // state changes - with secrets blanked.
  {
    const py = await fakePython();
    const portal = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ price: 450, stock: 3, access_token: 'SECRET-TOKEN-1' }));
    });
    await new Promise((r) => portal.listen(0, '127.0.0.1', r));
    shadowTo(py.url);
    const db = require('../src/core/kb/db');
    db._setPoolForTests({ query: async () => ({ rows: [{ part_no: '55311M76G21' }], rowCount: 1 }), connect: async () => ({}) });
    const realUrl = config.kb.databaseUrl;
    config.kb.databaseUrl = 'postgres://stub-for-test'; // db.query only runs when one is set
    const store = require('../src/store');
    const t = new CloudTransport('customer', 'test');
    t._downloadMedia = async () => null;
    t.sends = [];
    t._post = async (url, payload) => {
      t.sends.push(payload);
      return { messages: [{ id: 'wamid.OUT' + t.sends.length }] };
    };
    const w = watched(t, 'customer');
    w.onMessage(async (m) => {
      const r = await fetch('http://127.0.0.1:' + portal.address().port + '/api/v1/parts/search?q=x&key=SECRET-KEY-2', { method: 'POST', body: JSON.stringify({ q: m.body, password: 'SECRET-PW-3' }) });
      await r.json();
      const q = await db.query('SELECT part_no FROM bot_parts WHERE norm_part_no = $1', ['55311M76G21']);
      store.load().traceTest = { at: Date.now(), part: q.rows[0].part_no, r: Math.random() };
      await w.sendText(m.from, 'Mil gaya: ' + q.rows[0].part_no);
      return true;
    });
    await t.handleWebhook(webhook(text('55311M76G21 rate', 'wamid.TRACE1')));
    await until(() => py.got.trace.length && py.got.state.length);
    const tr = py.got.trace[0] && py.got.trace[0].ev;
    const raw = JSON.stringify(py.got.trace);
    check('trace: the run is recorded as a v1 trace tied to the message', tr && tr.schema === 'autoflow.shadow.trace/1' && tr.correlationId === 'customer:in:wamid.TRACE1');
    check('trace: the portal call and its answer are in it', tr && tr.calls.length === 1 && tr.calls[0].method === 'POST' && tr.calls[0].response.json.price === 450 && tr.calls[0].request.json.q === '55311M76G21 rate');
    check('trace: no secret reaches Python (key, password, token blanked)', !/SECRET-(TOKEN|KEY|PW)/.test(raw), raw.match(/SECRET-\w+-\d/g));
    check('trace: the query and its rows are in it', tr && tr.db.length === 1 && tr.db[0].rows[0].part_no === '55311M76G21');
    check('trace: the clock and random numbers it read are in it', tr && tr.clock.length >= 1 && tr.random.length === 1);
    check('trace: the reply sent is in it', tr && tr.sends.some((x) => x.method === 'sendText' && /Mil gaya: 55311M76G21/.test(x.args[1])));
    const ch = tr && tr.changes.find((c) => c.path[0] === 'traceTest');
    check('trace: the state change is in it, with what was there before', ch && ch.value.part === '55311M76G21' && tr.stateBefore.find((c) => c.path[0] === 'traceTest').absent === true);
    check('state: a full copy of state.json goes to Python for its replica', py.got.state[0] && py.got.state[0].ev.schema === 'autoflow.shadow.state/1' && !('logs' in py.got.state[0].ev.state));
    const st = py.got.state[0] && py.got.state[0].ev.settings;
    const stRaw = JSON.stringify(st || {});
    const leakedEnv = Object.entries(process.env).filter(([k, v]) => /KEY|TOKEN|SECRET|PASSWORD/i.test(k) && v && v.length >= 8 && stRaw.includes(v)).map(([k]) => k);
    check('state: the settings come with it (config + plain environment)', st && Array.isArray(st.config.adminNumbers) && typeof st.env === 'object');
    check('state: ...with no credential in them', leakedEnv.length === 0 && !Object.keys((st && st.env) || {}).some((k) => /TOKEN|SECRET|PASSWORD|API_KEY/i.test(k)), leakedEnv);
    config.kb.databaseUrl = realUrl;
    db._setPoolForTests(null);
    delete store.load().traceTest;
    portal.close();
    py.server.close();
  }

  // NO SECRET IN A RECORDING, WHEREVER IT SITS (review 25 Oct, HIGH): Odoo
  // sends its API key inside the RPC args, Shopify a form-encoded client
  // secret, a login answers with a token that later shows up in plain text.
  {
    const py = await fakePython();
    let echo = '';
    const svc = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        res.writeHead(200, { 'content-type': req.url.includes('login') ? 'application/json' : 'text/plain' });
        res.end(req.url.includes('login') ? JSON.stringify({ data: { access_token: 'DYN_TOKEN_789xyz', user: 'x' } }) : 'echo ' + echo + ' ' + process.env.ODOO_API_KEY);
      });
    });
    await new Promise((r) => svc.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + svc.address().port;
    process.env.ODOO_API_KEY = 'ODOO_KEY_LEAK_123';
    process.env.DEALER_PORTAL_STAFF_LOGINS = 'jagdish:STAFF_PW_LEAK_1,arun:STAFF_PW_LEAK_2';
    shadowTo(py.url);
    const t = new CloudTransport('customer', 'test');
    t._downloadMedia = async () => null;
    t._post = async () => ({ messages: [{ id: 'wamid.S' }] });
    const w = watched(t, 'customer');
    w.onMessage(async (m) => {
      await (await fetch(base + '/jsonrpc', { method: 'POST', body: JSON.stringify({ params: { service: 'object', method: 'execute_kw', args: ['db', 2, process.env.ODOO_API_KEY, 'res.partner'] } }) })).text();
      await (await fetch(base + '/oauth', { method: 'POST', body: new URLSearchParams({ client_id: 'id1', client_secret: 'SHOP_SECRET_LEAK_4' }).toString() })).text();
      await (await fetch(base + '/x', { method: 'POST', body: JSON.stringify({ apiKeys: ['ARR_KEY_LEAK_5'], token: { value: 'NESTED_TOK_LEAK_6' }, jwt: 'JWT_LEAK_7' }) })).text();
      const login = await (await fetch(base + '/login', { method: 'POST', body: JSON.stringify({ username: 'jagdish', password: 'STAFF_PW_LEAK_1' }) })).json();
      echo = login.data.access_token;
      await (await fetch(base + '/later?sig=SIG_LEAK_8', { method: 'POST', body: 'plain text with ' + login.data.access_token })).text();
      await w.sendText(m.from, 'ok');
      return true;
    });
    await t.handleWebhook(webhook(text('secrets', 'wamid.SECRETS1')));
    await until(() => py.got.trace.length);
    await settle(400);
    const raw = JSON.stringify(py.got.trace) + JSON.stringify(py.got.state);
    const leaks = raw.match(/[A-Z_]*LEAK[A-Z_0-9]*|DYN_TOKEN_789xyz/g);
    check('trace: no secret in any form (env value, form body, nested, learned token, URL sig)', !leaks, leaks && [...new Set(leaks)]);
    check('trace: the calls themselves are still recorded', py.got.trace[0] && py.got.trace[0].ev.calls.length === 5);
    delete process.env.ODOO_API_KEY;
    delete process.env.DEALER_PORTAL_STAFF_LOGINS;
    svc.close();
    py.server.close();
  }

  // THE SCRUB TAKES SECRETS, NOT WORDS (re-test 25 Oct): a session's "active"
  // or a token_type "Bearer" must not be learned and blanked in later messages;
  // a secret URL-encoded the URLSearchParams way, or cut short, must still go.
  {
    const py = await fakePython();
    const svc = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ session: { status: 'active' }, token_type: 'Bearer', pin: '110001', access_token: 'ya29A1b2C3d4E5f6G7h8' }));
    });
    await new Promise((r) => svc.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + svc.address().port;
    process.env.GST_API_KEY = "gst!key(1)~x 9ZQ";
    process.env.WA_CLOUD_TOKEN = 'EAAT_WA_TOKEN_LEAK_0123456789abcdef';
    shadowTo(py.url);
    const store = require('../src/store');
    const t = new CloudTransport('customer', 'test');
    t._downloadMedia = async () => null;
    t._post = async () => ({ messages: [{ id: 'wamid.S' }] });
    const w = watched(t, 'customer');
    w.onMessage(async (m) => {
      if (m.body === 'first') {
        await (await fetch(base + '/me', { method: 'POST', body: '{}' })).json();
      } else {
        await (await fetch(base + '/note', { method: 'POST', body: 'is my account active? pin 110001' })).text();
        await (await fetch(base + '/gst', { method: 'POST', body: new URLSearchParams({ q: process.env.GST_API_KEY }).toString() + '&note=x' })).text();
        await (await fetch(base + '/cut', { method: 'POST', body: 'cut access_token=' + process.env.WA_CLOUD_TOKEN.slice(0, 24) })).text();
        await (await fetch(base + '/later', { method: 'POST', body: 'their token ya29A1b2C3d4E5f6G7h8 again' })).text();
        store.load().scrubTest = { status: 'active', note: 'active of the cheque' };
      }
      await w.sendText(m.from, 'ok');
      return true;
    });
    await t.handleWebhook(webhook(text('first', 'wamid.SCRUB1')));
    await t.handleWebhook(webhook(text('second', 'wamid.SCRUB2')));
    await until(() => py.got.trace.length >= 2);
    await settle(400);
    const second = py.got.trace.find((x) => x.ev.correlationId === 'customer:in:wamid.SCRUB2');
    const raw = JSON.stringify(second && second.ev);
    check('scrub: ordinary words stay (active, pin code) after a session / token_type answer', /is my account active\? pin 110001/.test(raw) && /active of the cheque/.test(raw), raw && raw.slice(0, 300));
    check('scrub: a secret in URLSearchParams form, a cut-short token and a learned login token all go', !/gst%21key|gst!key|EAAT_WA_TOKEN_LEAK|ya29A1b2C3d4E5f6G7h8/.test(raw), (raw || '').match(/gst\S{0,20}|EAAT\S{0,20}|ya29\S{0,10}/g));
    delete store.load().scrubTest;
    delete process.env.GST_API_KEY;
    delete process.env.WA_CLOUD_TOKEN;
    svc.close();
    py.server.close();
  }

  // A HUGE CREDENTIAL CANNOT TAKE THE BOT DOWN (round 3, CRITICAL: one learned
  // 2,500-character token made the scrub pattern abort Node). And a token seen
  // only in an Authorization header is still kept out of the recording.
  {
    const py = await fakePython();
    const huge = 'a1' + 'Zq9'.repeat(1200); // 3,602 characters
    const svc = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': req.url.includes('login') ? 'application/json' : 'text/plain' });
      res.end(req.url.includes('login') ? JSON.stringify({ access_token: huge }) : 'you are Bearer-authenticated as hdrTok9876543210abcdef');
    });
    await new Promise((r) => svc.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + svc.address().port;
    shadowTo(py.url);
    const t = new CloudTransport('customer', 'test');
    t._downloadMedia = async () => null;
    t._post = async () => ({ messages: [{ id: 'wamid.S' }] });
    const w = watched(t, 'customer');
    w.onMessage(async (m) => {
      const j = await (await fetch(base + '/login', { method: 'POST', body: '{}' })).json();
      await (await fetch(base + '/echo', { method: 'POST', body: 'token was ' + j.access_token.slice(0, 900), headers: { Authorization: 'Bearer hdrTok9876543210abcdef' } })).text();
      await w.sendText(m.from, 'ok');
      return true;
    });
    const t0 = Date.now();
    await t.handleWebhook(webhook(text('huge', 'wamid.HUGE1')));
    await until(() => py.got.trace.length);
    await settle(400);
    const raw = JSON.stringify(py.got.trace);
    check('scrub: a 3,600-character credential does not crash the bot and is scrubbed', raw.length > 0 && !raw.includes('Zq9Zq9Zq9Zq9'), raw.match(/Zq9\S{0,20}/));
    check('scrub: a token seen only in an Authorization header is scrubbed from the answer', !raw.includes('hdrTok9876543210abcdef'));
    check('scrub: ...and quickly (' + (Date.now() - t0) + ' ms for the whole run)', Date.now() - t0 < 3000);
    svc.close();
    py.server.close();
  }

  // FEATURE 3 REVIEW: a PIN-like secret never cuts digits out of numbers; the
  // settings hold only what Python reads; the checkpoint and the janitor's
  // sweep are in the recording.
  {
    const pyTrace = require('../src/wa/pyTrace');
    process.env.WA_2FA_PIN = '811000';
    const s = pyTrace.scrub('{"at":1761811000123,"n":"919811000901","pin":"811000","x":"a811000b"}');
    check('scrub: a PIN is removed where it stands alone, never from inside a number', s === '{"at":1761811000123,"n":"919811000901","pin":"<redacted>","x":"a<redacted>b"}', s);
    const s2 = pyTrace.scrub('{"t":"my pin is 811000","u":"/x?pin=811000&y=1"}');
    check('scrub: ...also inside text and URLs', s2 === '{"t":"my pin is <redacted>","u":"/x?pin=<redacted>&y=1"}', s2);
    process.env.DEALER_PORTAL_PASSWORD = 'pw81x23';
    const s3 = pyTrace.scrub('{"t":"portal password pw81x23 hai"}');
    check('scrub: a short password inside chat text goes too', s3 === '{"t":"portal password <redacted> hai"}', s3);
    delete process.env.DEALER_PORTAL_PASSWORD;
    const st = pyTrace.safeSettings();
    const raw = JSON.stringify(st);
    check('settings: phone lists survive a PIN-like secret', JSON.stringify(st.config.adminNumbers) === JSON.stringify(config.adminNumbers));
    delete process.env.WA_2FA_PIN;
    process.env.LEARNING_TEACHER = '919811000905:Teacher';
    const st2 = pyTrace.safeSettings();
    check('settings: only the environment Python reads', Object.keys(st2.env).every((k) => ['CREDIT_EXCEPTION_TO', 'LEARNING_TEACHER', 'ALWAYS_HINGLISH', 'DEFAULT_LANG', 'CONVERSATION_KEEP', 'CREATION_TEST_REQUESTERS', 'RESTOCK_SKIP_NUMBERS', 'GROUP_DEFAULT_MEMBERS', 'BEHAVIOR_SKIP_NUMBERS', 'BOT_MIGRATION_MODE', 'TZ'].includes(k)) && st2.env.LEARNING_TEACHER === '919811000905:Teacher', Object.keys(st2.env));
    const dp = JSON.stringify(st2.config.dealerPortal || {});
    check('settings: no portal usernames, URLs or machine paths', !/"(username|baseUrl)":"(?!<omitted>|")/.test(dp) && st2.config.dataDir === '<omitted>' && !/[A-Z]:\\\\|\/home\//.test(raw), dp.slice(0, 200));
    delete process.env.LEARNING_TEACHER;

    const py = await fakePython();
    shadowTo(py.url);
    const store = require('../src/store');
    const cs = require('../src/core/chatState');
    store.load().chatState = { ...(store.load().chatState || {}), 'test.stale': { old: { at: Date.now() - 3 * 86400000 } } };
    const t = new CloudTransport('customer', 'test');
    t._downloadMedia = async () => null;
    t._post = async () => ({ messages: [{ id: 'wamid.M' }] });
    const w = watched(t, 'customer');
    const echoSrv = http.createServer((req, res) => res.end('{}'));
    await new Promise((r) => echoSrv.listen(0, '127.0.0.1', r));
    w.onMessage(async (m) => {
      cs.slot('test.stale').get('x'); // the first touch since load: the janitor sweeps
      store.load().markTest = 1;
      await w.sendText(m.from, 'before the mark');
      // Started before the mark, issued a moment after it (as the behaviour insert is).
      (async () => {
        await null;
        await fetch('http://127.0.0.1:' + echoSrv.address().port + '/background').catch(() => null);
      })();
      pyTrace.mark('prologue.end');
      store.load().markTest = 2;
      await w.sendText(m.from, 'after the mark');
      return true;
    });
    await t.handleWebhook(webhook(text('mark me', 'wamid.MARK1')));
    await until(() => py.got.trace.length);
    const tr = py.got.trace[0] && py.got.trace[0].ev;
    const mk = tr && tr.marks && tr.marks[0];
    const sendSeqs = tr ? tr.sends.filter((x) => x.method === 'sendText').map((x) => x.seq) : [];
    check('mark: the checkpoint holds the state as it was there', mk && mk.step === 'prologue.end' && mk.changes.some((c) => c.path[0] === 'markTest' && c.value === 1));
    check('mark: and sits between the sends before and after it', mk && sendSeqs[0] < mk.seq && mk.seq < sendSeqs[1], { mk: mk && mk.seq, sendSeqs });
    const sweep = tr && (tr.janitor || []).find((j) => j.slot === 'test.stale');
    check("janitor: the sweep's dropped entries are recorded, with the phase it ran in", sweep && sweep.keys.includes('old') && sweep.phase === 'run', tr && tr.janitor);
    const bg = tr && tr.calls.find((c) => c.url.endsWith('/background'));
    const after = tr && tr.sends.find((x) => x.method === 'sendText' && x.args[1] === 'after the mark');
    check('mark: work started before the checkpoint keeps its phase, even when issued after it', bg && bg.phase === 'run' && bg.seq > mk.seq, bg && { phase: bg.phase, seq: bg.seq, mark: mk.seq });
    check('mark: what follows the checkpoint is in the next phase', after && after.phase === 'after:prologue.end');
    echoSrv.close();
    delete store.load().markTest;
    py.server.close();
  }

  // Stage 0: js_only (the default) sends nothing anywhere.
  {
    const py = await fakePython();
    pyMirror._resetForTests();
    config.migration.mode = 'js_only';
    config.pyMirror.url = py.url;
    const t = bot();
    await t.handleWebhook(webhook(text('default stage')));
    await settle(400);
    check('stage 0 (js_only): reply sent, nothing copied', t.sends.length === 1 && py.got.inbound.length === 0 && pyMirror.status().queued === 0);
    py.server.close();
  }

  console.log(bad ? '\n' + bad + ' wrong' : '\nall correct');
  process.exit(bad ? 1 : 0);
})();
