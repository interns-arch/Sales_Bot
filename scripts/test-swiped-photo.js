#!/usr/bin/env node
'use strict';
// A SHORT MESSAGE SWIPED ONTO A PHOTO IS THAT PHOTO WITH THOSE WORDS (Anil Trading Impex, 5 Dec). Offline: Whapi and
// the conversation database are stand-ins.   node scripts/test-swiped-photo.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-swipephoto-'));
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN', 'SWIPED_PHOTO']) process.env[k] = '';
process.env.DATA_DIR = scratch;
process.env.SHARED_DIR = scratch;

let fails = 0;
const check = (n, ok, d) => { console.log((ok ? '  PASS ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(d).slice(0, 400))); if (!ok) fails++; };

(async () => {
  const sp = require('../src/core/swipedPhoto');
  const photos = { pWZyuaRnc: { id: 'media-1', mime_type: 'image/jpeg' } };
  const whapi = { swipedPhoto: async (id) => photos[id] || null };
  const msg = (o = {}) => ({ w: { group: '120363425838938126', sender: '919811111111', text: '5pc', quotedId: 'pWZyuaRnc', kind: null, ...o }, m: { chatId: 'wag-120363425838938126@whapi', body: o.text || '5pc', hasMedia: false, mediaType: 'text', contextId: o.quotedId === undefined ? 'pWZyuaRnc' : o.quotedId } });

  // 1. The Anil case.
  let { w, m } = msg();
  check('"5pc" swiped onto a photo: becomes that photo with "5pc"', (await sp.attach(w, m, whapi)) && w.kind === 'image' && w.media.id === 'media-1' && m.hasMedia && m.mediaType === 'image' && m.body === '5pc' && m.swipedPhoto === 'pWZyuaRnc', { w, m });
  ({ w, m } = msg({ quotedId: 'a-text-message' }));
  check('swiped onto a text: left as it is', !(await sp.attach(w, m, whapi)) && !w.kind && !m.hasMedia);
  ({ w, m } = msg({ quotedId: null }));
  check('no swipe: left as it is', !(await sp.attach(w, m, whapi)) && !m.hasMedia);
  ({ w, m } = msg({ text: 'x'.repeat(61) }));
  check('a long message: left as it is', !(await sp.attach(w, m, whapi)) && !m.hasMedia);
  ({ w, m } = msg({ kind: 'image' }));
  check('already a photo: left as it is', !(await sp.attach(w, m, whapi)));
  ({ w, m } = msg({ sender: '' }));
  check('no sender (shared group mode): left as it is', !(await sp.attach(w, m, whapi)));
  ({ w, m } = msg());
  check('Whapi fails: left as it is, no throw', !(await sp.attach(w, m, { swipedPhoto: async () => { throw new Error('down'); } })) && !m.hasMedia);
  process.env.SWIPED_PHOTO = 'off';
  ({ w, m } = msg());
  check('SWIPED_PHOTO=off: left as it is', !(await sp.attach(w, m, whapi)));
  process.env.SWIPED_PHOTO = '';

  // 2. The real Whapi helper: our bot's own photo, and a text, are not taken.
  const realWhapi = require('../src/integrations/whapi');
  process.env.WHAPI_TOKEN = 'test';
  process.env.WHAPI_URL = 'http://whapi.test';
  const answers = {
    staffPhoto: { id: 'staffPhoto', type: 'image', from_me: false, image: { id: 'm-2', mime_type: 'image/jpeg' } },
    ourPhoto: { id: 'ourPhoto', type: 'image', from_me: true, image: { id: 'm-3', mime_type: 'image/jpeg' } },
    aText: { id: 'aText', type: 'text', from_me: false, text: { body: 'hi' } },
  };
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    const id = decodeURIComponent(String(url).split('/messages/')[1] || '');
    return answers[id] ? { ok: true, json: async () => answers[id] } : { ok: false, status: 404, json: async () => ({}) };
  };
  check('Whapi: a member\'s photo is given', (await realWhapi.swipedPhoto('staffPhoto'))?.id === 'm-2');
  check('Whapi: our bot\'s own photo is not (a signed bill, an SO)', (await realWhapi.swipedPhoto('ourPhoto')) === null);
  check('Whapi: a text is not', (await realWhapi.swipedPhoto('aText')) === null);
  check('Whapi: an unknown id is not', (await realWhapi.swipedPhoto('gone')) === null);
  global.fetch = realFetch;

  // 3. Swiped onto our person's photo: held only while our person is in the talk (2 hours).
  const live = require('../src/core/convo/live');
  const gc = require('../src/core/groupCustomer');
  gc.get = () => ({ buyerId: 1, name: 'Anil Trading Impex' });
  gc.isInternal = () => false;
  gc.isStaffNumber = () => false;
  gc.addressedToBot = () => false;
  const now = Date.now();
  const held = [];
  const repo = (age) => ({ holdMessage: async (x) => (held.push(x), true), messageById: async () => ({ dir: 'in', sender_kind: 'staff', sender_name: 'Cartrend', at: new Date(now - age) }) });
  process.env.CONVERSATION_LIVE = 'decide';
  const base = { chatId: 'wag-120363425838938126@whapi', whapiGroup: '120363425838938126', contextId: 'pWZyuaRnc', id: 'rPriA3RDEy', from: '919811111111', body: '5pc' };
  const isOn = live.isLive('decide');
  if (!isOn) console.log('  (Step 9 is off in this setup: the hold rule is checked only where it is on)');
  else {
    check('our person\'s photo of 2 days ago: not held, the bot reads it now', (await live.holdForDecision({ ...base, swipedPhoto: 'pWZyuaRnc' }, { repo: repo(41 * 3600 * 1000), now })) === false && !held.length, held);
    // Since 15 Dec (founder, Kalra Motor: "Bot answers them") a swipe onto our person's message is the bot's.
    held.length = 0;
    check('15 Dec: "Available?" swiped onto Cartrend\'s photo of 10 minutes ago — the bot answers, not held', (await live.holdForDecision({ ...base, body: 'Available?', swipedPhoto: 'pWZyuaRnc' }, { repo: repo(10 * 60 * 1000), now })) === false && !held.length, held);
    check('15 Dec: "Bill item 9 8 6 4 1" swiped onto Cartrend\'s text — the bot answers', (await live.holdForDecision({ ...base, id: 'x3', body: 'Bill item 9 8 6 4 1' }, { repo: repo(3 * 60 * 1000), now })) === false && !held.length, held);
    process.env.SWIPE_ON_STAFF_WAITS = 'on';
    check('SWIPE_ON_STAFF_WAITS=on: our person\'s photo of 10 minutes ago: held for them, as before', (await live.holdForDecision({ ...base, swipedPhoto: 'pWZyuaRnc' }, { repo: repo(10 * 60 * 1000), now })) === true, held);
    check('SWIPE_ON_STAFF_WAITS=on: a text of our person\'s, 2 days old: held, as before', (await live.holdForDecision({ ...base, id: 'x2' }, { repo: repo(41 * 3600 * 1000), now })) === true);
    delete process.env.SWIPE_ON_STAFF_WAITS;
  }

  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(scratch, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
