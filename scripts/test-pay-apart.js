'use strict';
// Each payment photo asked about is answered on its own (founder, 11 Nov; live, Sales Experts, 10 Nov: two Usman
// photos went to collection as Sapna Motors with the Sapna photo's "haa").
process.env.DATA_DIR = require('path').join(require('os').tmpdir(), 'ct-pay-apart-' + process.pid);
require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
require('fs').mkdirSync(process.env.DATA_DIR, { recursive: true });
const gp = require('../src/core/groupPayment');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };
const G = 'wag-120363408004418411@whapi';
const AMIT = '916204992523';
const key = gp.keyOf(G, AMIT);
const usman = { name: 'Usman Automobile', id: 1 };
const sapna = { name: 'Sapna Motors', id: 2 };

// photo 1, asked "Usman?"
let h = gp.hold(key, { photoId: 'P1', from: AMIT, ocr: { amount: 942 } });
h.options = [usman]; h.ourIds = ['Q1']; gp.persist();
// photo 2, no words yet
h = gp.hold(key, { photoId: 'P2', from: AMIT, ocr: { amount: 1800 } });
check('a photo already asked about is not carried with the next', (h.earlier || []).length === 0, h.earlier);
check('...it waits on its own', gp.askedIn(G).some(({ h: x }) => x.photoId === 'P1'));
h.options = []; h.ourIds = ['Q2']; gp.persist();
// photo 3 with "Sapna motor"
h = gp.hold(key, { photoId: 'P3', from: AMIT, ocr: { amount: 2000 } });
h.options = [sapna]; h.ourIds = ['Q3']; h.askedAt = Date.now() - 31 * 60 * 1000; gp.persist();
check('three questions open, each apart', gp.askedIn(G).length === 3 && (gp.get(key).earlier || []).length === 0, gp.askedIn(G).map((x) => x.h.photoId));

// Amit's late plain "Haan": three of his open, so it is not taken as an answer
check('his late "Haan" with three of his open is not guessed', !gp.isAnswer(gp.get(key), { chatId: G, from: AMIT, body: 'Haan' }, ['Q3']));
// a swipe on the Sapna question picks that photo
const sw = gp.swipedTo({ chatId: G, contextId: 'Q3' });
check('a swipe on the Sapna question is that photo', sw && sw.h.photoId === 'P3' && sw.key === key, sw);
// confirmed and dropped: only P3 goes; the next of his comes back as his current one
gp.drop(key);
const now = gp.get(key);
check('after the Sapna answer, his 1,800 photo is his current question', now && now.photoId === 'P2', now);
check('...the Usman photo still waits on its own', gp.askedIn(G).length === 2 && gp.askedIn(G).some(({ h: x }) => x.photoId === 'P1'));
// a swipe on his own older Usman question picks it
const sw1 = gp.swipedTo({ chatId: G, contextId: 'Q1' });
check('a swipe on his own older Usman question is that photo', sw1 && sw1.h.photoId === 'P1' && sw1.key !== key, sw1);
gp.drop(sw1.key);
check('answering the set-aside one leaves his current one', gp.get(key) && gp.get(key).photoId === 'P2' && gp.askedIn(G).length === 1);

// his late "Haan" when it is his only open question counts
const one = gp.get(key);
one.options = [usman]; one.askedAt = Date.now() - 31 * 60 * 1000; gp.persist();
check('his own late "Haan", only question of his open: counts', gp.isAnswer(one, { chatId: G, from: AMIT, body: 'Haan' }, []));
check('...a long late message from him is not taken', !gp.isAnswer(one, { chatId: G, from: AMIT, body: 'Automation task login nhi ho rha hai' }, []));
check("...someone else's late Haan is not his", !gp.isAnswer(one, { chatId: G, from: '919217030415', body: 'Haa' }, []));

// photos with no words still go together with the words after them
const K2 = gp.keyOf(G, '919999999999');
gp.hold(K2, { photoId: 'A', from: '919999999999' });
const two = gp.hold(K2, { photoId: 'B', from: '919999999999' });
check('photos not yet asked about still go with the words after them', (two.earlier || []).length === 1 && two.earlier[0].photoId === 'A');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
