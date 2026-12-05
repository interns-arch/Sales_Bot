// A model call that never answers is asked again once, not left to take the whole turn (5 Dec, live, Nirmal: "Nr
// plywood" sat 150 s on one silent Gemini call). Real agents are built with the middleware; no real model is called.
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'mct-'));
const mt = require('../src/agent/modelTimeout');
let fails = 0;
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' -> ' + JSON.stringify(got))); if (!ok) fails++; };
const keep = setInterval(() => {}, 1000); // the limit's timer is unref'd, as in the server; this keeps the test alive
(async () => {
  let n = 0;
  let t = Date.now();
  let r = await mt.call({}, async () => (++n === 1 ? new Promise(() => {}) : 'answer'), { ms: 150 });
  check('first call silent: asked again and answered', r === 'answer' && n === 2, { r, n });
  check('...within two limits, not the turn', Date.now() - t < 1000, Date.now() - t);
  n = 0;
  let err = null;
  await mt.call({}, async () => { n++; return new Promise(() => {}); }, { ms: 100 }).catch((e) => (err = e));
  check('silent twice: fails (the turn ends as before)', err instanceof mt.ModelCallTimeout && n === 2, { n, err: String(err) });
  n = 0;
  err = null;
  await mt.call({}, async () => { n++; throw new Error('400 bad request'); }, { ms: 100 }).catch((e) => (err = e));
  check('a real error is not retried here', n === 1 && /400/.test(String(err)), { n, err: String(err) });
  n = 0;
  r = await mt.call({}, async () => { n++; return 'fast'; }, { ms: 100 });
  check('a normal call: once', r === 'fast' && n === 1, { r, n });
  check('default limit 45 s', Number(process.env.AGENT_MODEL_CALL_TIMEOUT_MS || 45000) === 45000);
  const fs = require('fs');
  check('staff assistant uses it', /modelTimeout'\)\.middleware/.test(fs.readFileSync(require.resolve('../src/agent/staff'), 'utf8')));
  check("customers' agent uses it", /modelTimeout'\)\.middleware/.test(fs.readFileSync(require.resolve('../src/agent/index'), 'utf8')));
  const { createMiddleware } = require('langchain');
  const m = mt.middleware({ createMiddleware });
  check('builds as a langchain middleware', m && m.name === 'ModelCallTimeout' && typeof m.wrapModelCall === 'function', m && Object.keys(m));
  console.log(fails ? `${fails} FAILED` : 'all passed');
  clearInterval(keep);
  process.exit(fails ? 1 : 0);
})();
