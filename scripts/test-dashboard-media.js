#!/usr/bin/env node
'use strict';
// EVERY FILE ON THE DASHBOARD, AND NAMES FOR MENTIONS, OFFLINE (founder, 5 Nov).
//   node scripts/test-dashboard-media.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = path.join(os.tmpdir(), 'autoflow-dashmedia-' + process.pid);
fs.mkdirSync(scratch, { recursive: true });
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
Object.assign(process.env, { DATA_DIR: scratch, SHARED_DIR: scratch, DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHATSAPP_ACCESS_TOKEN: '', WHAPI_TOKEN: 'test', WHAPI_URL: 'https://whapi.test', WHAPI_GROUP_ID: '' });

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass++;
    console.log('  PASS ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail).slice(0, 400) : ''));
  }
};

(async () => {
  const chatLog = require('../src/core/chatLog');
  const rows = () => fs.readFileSync(path.join(scratch, 'chats.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const files = () => fs.readdirSync(path.join(scratch, 'media'));
  const PIC = Buffer.from('a picture').toString('base64');

  chatLog.incoming('customer', { id: 'wamid.1', from: '919000000001', chatId: '919000000001@cloud', mediaType: 'image', mediaBase64: PIC, mediaMime: 'image/jpeg', body: '' });
  const inRow = rows().pop();
  check('a photo that came in is kept, whatever it is', Boolean(inRow.media) && files().length === 1, inRow);
  chatLog.keepMedia({ id: 'wamid.1', from: '919000000001', chatId: '919000000001@cloud', mediaType: 'image', mediaBase64: PIC, mediaMime: 'image/jpeg' }, 'cheque');
  const label = rows().pop();
  check('...labelling it later saves no second copy', files().length === 1 && label.media === inRow.media && label.keptFor === 'cheque', label);
  const before = rows().length;
  chatLog.keepMedia({ id: 'wamid.1', from: '919000000001', chatId: '919000000001@cloud', mediaType: 'image', mediaBase64: PIC, mediaMime: 'image/jpeg' }, 'cheque');
  check('...and it is labelled once', rows().length === before);
  chatLog.outgoing('customer', '919000000001@cloud', '[file] Ledger.pdf', 'file', 'wamid.2', { buffer: Buffer.from('%PDF'), mime: 'application/pdf' });
  const outRow = rows().pop();
  check('a file the bot sent is kept', /\.pdf$/.test(outRow.media || ''), outRow);
  chatLog.outgoing('customer', '919000000001@cloud', '[file] x.pdf', 'file', null, { buffer: Buffer.from('%PDF'), mime: 'application/pdf' }, { notDelivered: 'refused' });
  check('...not one that never went', rows().pop().media === null);
  chatLog.outgoing('customer', '919000000001@cloud', '[file] a.xlsx', 'file', 'wamid.3', { buffer: Buffer.from('xx'), mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  check('...an Excel file keeps its kind', /\.xlsx$/.test(rows().pop().media || ''));

  // ---- Whapi, stubbed: nothing leaves this PC
  const whapi = require('../src/integrations/whapi');
  const asked = [];
  global.fetch = async (url) => {
    asked.push(url);
    const json = (status, body) => ({ ok: status === 200, status, json: async () => body });
    if (/contacts\/150027972378634(@|%40)lid$/.test(url)) return json(200, { name: 'Cartrends Shubham', pushname: 'Shubham', id: '919122781913' });
    if (/contacts\/22222222222222(@|%40)lid$/.test(url)) return json(200, { pushname: 'Only Pushname' });
    if (/\/messages\/MSG1$/.test(url)) return json(200, { type: 'document', document: { link: 'https://files.test/a.pdf', mime_type: 'application/pdf', filename: 'a.pdf' } });
    if (/\/messages\/MSG2$/.test(url)) return json(200, { type: 'image', image: { id: 'img-1', mime_type: 'image/jpeg' } });
    if (/\/messages\/MSG3$/.test(url)) return json(200, { type: 'text', text: { body: 'hi' } });
    return json(404, {});
  };
  check('a mention shows the name', (await whapi.namesInText('@150027972378634 please check')) === '@Cartrends Shubham please check');
  const n = asked.length;
  await whapi.namesInText('@150027972378634 again');
  check('...asked once, then remembered', asked.length === n);
  check('...the WhatsApp name when none is saved', (await whapi.namesInText('@22222222222222')) === '@Only Pushname');
  check('...an id nobody knows is never shown', (await whapi.namesInText('hello @99999999999999')) === 'hello @Group member');
  check('...a phone number nobody saved shows as a number', (await whapi.namesInText('@919000000009')) === '@+919000000009');
  check('...text with no mention is untouched, small numbers too', (await whapi.namesInText('order @450 for 919000000009')) === 'order @450 for 919000000009');
  const doc = await whapi.messageMedia('MSG1');
  check("a group file is found from its message's id", doc.url === 'https://files.test/a.pdf' && doc.mime === 'application/pdf' && doc.fileName === 'a.pdf', doc);
  const img = await whapi.messageMedia('MSG2');
  check('...through the service when it has no link', /\/media\/img-1$/.test(img.url) && /Bearer/.test(img.headers.Authorization), img.url);
  check('...and a message with no file has none', (await whapi.messageMedia('MSG3')) === null);

  console.log(`\n${pass} passed, ${fail} failed`);
  try {
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch (_) {
    /* a temp folder */
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
