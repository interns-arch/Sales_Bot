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
  portal._setAnalyzeApi(null);
  console.log(fails ? fails + ' failed' : 'all passed');
  clearInterval(keepAlive);
  process.exit(fails ? 1 : 0);
})();
