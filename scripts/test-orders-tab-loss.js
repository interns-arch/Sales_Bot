'use strict';
// The Orders tab says an order was loss billing (founder, 3 Dec: ORD-2249, approved by Prateek Sir, read
// "placed directly (no approval step)").
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-orders-loss-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const { _lossLabel: label } = require('../src/core/dashboardData');

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, JSON.stringify(extra)); } };

const lp = { requestNumber: 'REQ-20261203-41673D', approvedAt: 1, decidedBy: 'Prateek Sir' };
let x = label({ status: 'confirmed', lossPortal: lp, lossDetail: { total: 0.97 } }, 'placed');
check('ORD-2249: approved by Prateek Sir, with its request', x === 'Loss billing — approved by Prateek Sir (REQ-20261203-41673D)', x);
x = label({ status: 'confirmed', lossPortal: { requestNumber: 'REQ-1', approvedAt: 1 } }, 'placed');
check('approved on the portal itself', x === 'Loss billing — approved on the Dealer Portal (REQ-1)', x);
x = label({ status: 'lossPortal', lossPortal: { requestNumber: 'REQ-2' } }, 'waiting for approval');
check('waiting', x === 'Loss billing — waiting for approval (REQ-2)', x);
x = label({ status: 'approval', approvalKind: 'loss', lossDetail: { total: 5 } }, 'waiting for approval');
check('WhatsApp loss approval waiting', x === 'Loss billing — waiting for approval', x);
x = label({ status: 'rejected', lossPortal: { requestNumber: 'REQ-3' }, rejectedBy: 'Prateek Sir' }, 'rejected');
check('rejected', x === 'Loss billing — rejected by Prateek Sir (REQ-3)', x);
check('the portal saw no loss: not loss billing', label({ status: 'confirmed', lossDetail: { total: 2 }, approvedBy: 'portal loss check' }, 'placed') === null);
check('an ordinary order: nothing', label({ status: 'confirmed' }, 'placed') === null);

console.log(`\n${pass} passed, ${fail} failed`);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
