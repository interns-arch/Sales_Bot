#!/usr/bin/env node
'use strict';
// DELETE FOR EVERYONE, SUPER ADMIN ONLY, GROUPS (founder, 5 Dec). Offline: Whapi is a stand-in; nothing is sent.
//   node scripts/test-delete-message.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-delmsg-'));
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
Object.assign(process.env, {
  DATA_DIR: scratch,
  SHARED_DIR: scratch,
  CONSOLE_PORT: String(38000 + (process.pid % 900)),
  DASHBOARD_PORT: '',
  DASHBOARD_KEY: 'dash-key-for-test',
  SUPER_ADMIN_KEY: 'super-key-for-test',
  WHAPI_TOKEN: 'whapi-test',
  WHAPI_URL: 'http://whapi.test',
  DEALER_PORTAL_BASE_URL: '',
  GEMINI_API_KEY: '',
  DATABASE_URL: '',
  WA_CLOUD_TOKEN: '',
});
process.env.PORT = process.env.CONSOLE_PORT;

let fails = 0;
const check = (n, ok, d) => { console.log((ok ? '  PASS ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(d).slice(0, 400))); if (!ok) fails++; };

// Whapi stand-in: DELETE /messages/:id.
const realFetch = global.fetch;
const deletes = [];
let whapiSays = { status: 200, body: { success: true } };
global.fetch = async (url, opts = {}) => {
  if (String(url).startsWith('http://whapi.test/messages/') && opts.method === 'DELETE') {
    deletes.push(decodeURIComponent(String(url).split('/messages/')[1]));
    return { ok: whapiSays.status < 300, status: whapiSays.status, json: async () => whapiSays.body };
  }
  return realFetch(url, opts);
};

(async () => {
  const chatLog = require('../src/core/chatLog');
  const G = 'wag-120363405102327543@whapi';
  const P = '919810266244@cloud';
  chatLog.historyMessages = async (id) =>
    id === G
      ? [
          { at: new Date().toISOString(), dir: 'out', chatId: G, phone: '120363405102327543', group: true, kind: 'text', text: 'Ji, 71711M76M00 ke liye stock confirm karke batata hoon ji.', wamid: 'PsoLywbggqNk5N0-wkABq53hFRSm9w' },
          { at: new Date().toISOString(), dir: 'in', chatId: G, phone: '919810266244', group: true, kind: 'text', text: '1pc de do', id: 'OoBif1jQAjvGuw-ggQBq53hFRSm9w' },
        ]
      : [{ at: new Date().toISOString(), dir: 'out', chatId: P, phone: '919810266244', kind: 'text', text: 'hello', wamid: 'wamid.HBgM123' }];
  const notes = [];
  chatLog.note = (bot, chatId, phone, text) => notes.push({ chatId, text });
  require('../src/console/server').start({ customer: { transport: { mode: 'CLOUD', status: () => ({}) } } });
  await new Promise((r) => setTimeout(r, 400));
  const base = `http://127.0.0.1:${process.env.CONSOLE_PORT}`;
  const call = async (chat, body, key) => {
    const r = await realFetch(`${base}/api/chats/${encodeURIComponent(chat)}/delete-message`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dashboard-key': key }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const view = async (chat, key) => (await realFetch(`${base}/api/chats/${encodeURIComponent(chat)}`, { headers: { 'x-dashboard-key': key } })).json();

  let r = await call(G, { msgId: 'PsoLywbggqNk5N0-wkABq53hFRSm9w', by: 'Ronak' }, 'dash-key-for-test');
  check('an admin (not Super Admin): refused, nothing deleted', r.status === 403 && !deletes.length, r);
  r = await call(P, { msgId: 'wamid.HBgM123', by: 'Prateek' }, 'super-key-for-test');
  check('a one-to-one chat (Meta): refused with the reason, nothing deleted', r.status === 400 && /one-to-one/.test(r.body.error) && !deletes.length, r);
  r = await call(G, { msgId: 'nope', by: 'Prateek' }, 'super-key-for-test');
  check('a message not in the chat: 404', r.status === 404 && !deletes.length, r);
  r = await call(G, { msgId: 'PsoLywbggqNk5N0-wkABq53hFRSm9w' }, 'super-key-for-test');
  check('no name: refused', r.status === 400 && !deletes.length, r);

  r = await call(G, { msgId: 'PsoLywbggqNk5N0-wkABq53hFRSm9w', by: 'Prateek' }, 'super-key-for-test');
  check('Super Admin, the bot\'s group message: deleted on WhatsApp', r.status === 200 && r.body.ok && deletes[0] === 'PsoLywbggqNk5N0-wkABq53hFRSm9w', { r, deletes });
  check('...noted in the chat with who and the words', notes.length === 1 && /Prateek deleted a message for everyone: "Ji, 71711M76M00/.test(notes[0].text), notes);
  const v = await view(G, 'super-key-for-test');
  const m0 = v.messages.find((m) => m.msgId === 'PsoLywbggqNk5N0-wkABq53hFRSm9w');
  check('...the thread shows it deleted, by whom', m0 && m0.deletedBy === 'Prateek' && v.superAdmin === true, m0);
  r = await call(G, { msgId: 'PsoLywbggqNk5N0-wkABq53hFRSm9w', by: 'Prateek' }, 'super-key-for-test');
  check('...a second click does not call WhatsApp again', r.body.already && deletes.length === 1, r);

  whapiSays = { status: 400, body: { error: { message: 'Message is too old to revoke' } } };
  r = await call(G, { msgId: 'OoBif1jQAjvGuw-ggQBq53hFRSm9w', by: 'Prateek' }, 'super-key-for-test');
  check('WhatsApp refuses (too old): the reason is shown, not marked deleted', r.status === 502 && /too old/.test(r.body.error) && /2 days/.test(r.body.error), r);
  const v2 = await view(G, 'super-key-for-test');
  check('...and the message is not shown as deleted', !v2.messages.find((m) => m.msgId === 'OoBif1jQAjvGuw-ggQBq53hFRSm9w').deletedBy);
  const v3 = await view(G, 'dash-key-for-test');
  check('an admin\'s view: not Super Admin (no button)', v3.superAdmin === false);

  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(scratch, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
