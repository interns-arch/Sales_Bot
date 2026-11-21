'use strict';
// A stock check that never answers gives its place back (21 Nov: two hung checks blocked every stock check for 3 hours).
process.env.DEALER_PORTAL_BASE_URL = '';
process.env.GEMINI_API_KEY = '';
process.env.DATABASE_URL = '';
const keepAlive = setInterval(() => {}, 1000);
process.env.DEALER_PORTAL_TIMEOUT_MS = '100';
process.env.PORTAL_SLOT_MARGIN_MS = '100';
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'slot-'));
const portal = require('../src/integrations/dealerPortal');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
(async () => {
  portal._setAnalyzeApi(() => new Promise(() => {})); // never answers
  const t0 = Date.now();
  const hung = await Promise.allSettled([1, 2, 3].map(() => portal._analyzeCall('/PUSH_ORDER/commercial-analyze', {})));
  ok(hung.every((r) => r.status === 'rejected' && /timeout/i.test(r.reason.message)), 'three hung checks all fail as a timeout');
  ok(Date.now() - t0 < 2000, 'and do not wait forever (' + (Date.now() - t0) + ' ms)');
  portal._setAnalyzeApi(async () => ({ items: ['x'] }));
  const r = await Promise.race([portal._analyzeCall('/PUSH_ORDER/commercial-analyze', {}), new Promise((res) => setTimeout(() => res('STUCK'), 1000))]);
  ok(r && r.items, 'the next check gets a place and answers');
  // A turn that has given up takes its check out of the line (core/turnDeadline).
  const td = require('../src/core/turnDeadline');
  let release;
  portal._setAnalyzeApi(() => new Promise((r) => (release = r)));
  const holders = [portal._analyzeCall('/x', {}), portal._analyzeCall('/x', {})]; // both places taken
  const t1 = Date.now();
  const late = await td.run(150, () => portal._analyzeCall('/x', {})).then(() => 'ran', (e) => e.message);
  ok(/timeout/i.test(late) && Date.now() - t1 < 1000, 'a waiting check leaves the line when its turn ends (' + (Date.now() - t1) + ' ms)');
  await Promise.allSettled(holders);
  // The shared queue: waiting has a limit, and a waiter that gives up is not run later.
  const limiter = require('../src/core/limiter');
  let free;
  const hold = limiter.run('t', 1, () => new Promise((r) => (free = r)));
  let ranLate = false;
  const w = await limiter.run('t', 1, async () => { ranLate = true; }, { maxWaitMs: 100, what: 'test' }).then(() => 'ran', (e) => e.message);
  ok(/timeout/i.test(w), 'a queue wait over its limit fails as a timeout');
  free(); await hold; await new Promise((r) => setTimeout(r, 20));
  ok(!ranLate && limiter.stats('t').waiting === 0 && limiter.stats('t').active === 0, 'and it left the line: nothing runs for it later');
  ok(await limiter.run('t', 1, async () => 'yes') === 'yes', 'the queue still works after');
  ok(await td.detach(async () => td.left()) === Infinity && await td.run(5000, () => require('../src/core/patience').run(async () => td.left())) === Infinity, 'a background list has no turn deadline');
  portal._setAnalyzeApi(null);
  console.log(fails ? fails + ' failed' : 'all passed');
  clearInterval(keepAlive);
  process.exit(fails ? 1 : 0);
})();
