#!/usr/bin/env node
'use strict';
// "OK ORD-1733-ADV" IS THE ADVANCE ORDER'S OWN APPROVAL (founder, 10 Nov; live, Prateek Sir's OK was read as ORD-1733,
// already placed, and the loss request never went to the Dealer Portal). Offline.
//   npm run test:adv-decision
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-adv-decision-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
const { readDecision } = require('../src/core/customerCreate');
let failures = 0;
let passes = 0;
const check = (name, ok, detail) => {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok ? ' — ' + JSON.stringify(detail) : ''}`);
};
const id = (s) => (readDecision(s) || {}).requestId;
check('"OK ORD-1733-ADV" is ORD-1733-ADV', id('OK ORD-1733-ADV') === 'ORD-1733-ADV', readDecision('OK ORD-1733-ADV'));
check('...the button tap and a full stop too', id('ok ord-1733-adv.') === 'ORD-1733-ADV', readDecision('ok ord-1733-adv.'));
check('"NO ORD-1733-ADV galat hai": no, with the reason', readDecision('NO ORD-1733-ADV galat hai').yes === false && readDecision('NO ORD-1733-ADV galat hai').why === 'galat hai', readDecision('NO ORD-1733-ADV galat hai'));
check('"OK ORD-1733" is still ORD-1733', id('OK ORD-1733') === 'ORD-1733');
check('"OK WA-ABC12", "OK DSC-9" as before', id('OK WA-ABC12') === 'WA-ABC12' && id('OK DSC-9') === 'DSC-9');
console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
process.exit(failures ? 1 : 0);
