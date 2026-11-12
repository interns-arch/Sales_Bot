'use strict';
// The reply check reads what the customer asks NOW, not an earlier line of the group (founder, 12 Nov; live, Samrat).
process.env.DATA_DIR = require('path').join(require('os').tmpdir(), 'ct-asked-now-' + process.pid);
require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['DEALER_PORTAL_BASE_URL', 'WHAPI_TOKEN', 'GEMINI_API_KEY']) process.env[k] = '';
const ai = require('../src/core/ai');
const agent = require('../src/agent');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };
(async () => {
  const group = '[THIS GROUP, just before: khushunagpal: Disc pad 55R original | us: 55810M55R01 Brake Pad ...]\n';
  const asked = agent._askedNow(group + '16100m76m00', { body: '16100m76m00' });
  check('this message last, named as the question', /WHAT THEY ASK NOW[^\n]*\n16100m76m00$/.test(asked), asked);
  check('the earlier group lines kept, as background only', /EARLIER IN THE CHAT \(background only — NOT what they are asking now\)[\s\S]*Disc pad 55R original/.test(asked), asked);
  check('the question survives the checker cutting to the last 3000 characters', require('../src/agent/verifier')._lastOf(agent._askedNow('x'.repeat(9000), { body: '16100m76m00' })).endsWith('16100m76m00'));
  check('a photo: what was read from it is the question', /Read from their photo: 0102AW600651N, 0116CW600021N$/.test(agent._askedNow(group, { body: 'please confirm', _photoLines: [{ item: '0102AW600651N' }, { item: '0116CW600021N' }] })));
  check('no message: the turn text as before', agent._askedNow('hello', null) === 'hello');
  // checkReply hands it to the checker
  let seen = null;
  ai._setModel(async (system, user) => { if (/theyWrote/.test(system) || /theyWrote/.test(user)) { try { seen = JSON.parse(user); } catch (_) {} } return { ok: true }; });
  const human = { getType: () => 'human', content: group + '16100m76m00' };
  const tool = { getType: () => 'tool', content: JSON.stringify({ partNo: '16100M76M00', mrp: 3400, rate: 2890, available: 0 }) };
  await agent._checkReply('*16100M76M00* — MRP ₹3,400 − 15% = ₹2,890 ❌ Not available', [human, tool], { chatId: 'wag-120363408165863782@whapi', message: { body: '16100m76m00' } }).catch((e) => (seen = { err: String(e.message) }));
  check('the reply check is given this message as the question', seen && /WHAT THEY ASK NOW[^\n]*\n16100m76m00$/.test(seen.theyWrote || ''), seen);
  ai._setModel(null);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
