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
  const got = { inbound: [], outbound: [] };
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
        if (!dup) (req.url.endsWith('/inbound') ? got.inbound : got.outbound).push({ ev, secret: req.headers['x-mirror-secret'] });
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
