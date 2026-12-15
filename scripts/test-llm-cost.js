// LLM cost counting (founder, 9 Dec: "fix it" — the LLM Usage tab to match the Google bill).
// node scripts/test-llm-cost.js — no network, no database, no Gemini.
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'llmcost-'));
process.env.DATABASE_URL = '';
process.env.PYTHON = 'no-such-python-for-this-test'; // the helper cannot start: the bot's own table prices
const u = require('../src/core/llmUsage');

let pass = 0;
let fail = 0;
const check = (name, ok, got) => {
  if (ok) pass++;
  else fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' — ' + JSON.stringify(got)}`);
};
const near = (a, b) => Math.abs(a - b) < 1e-9;

(async () => {
  console.log('[1] Gemini usage read');
  const g = u.fromGemini({ usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 50, thoughtsTokenCount: 200, cachedContentTokenCount: 600 }, candidates: [{ groundingMetadata: { webSearchQueries: ['a', 'b', 'c'] } }] });
  check('input counts the cached part too', g.inputTokens === 1000, g);
  check('output = answer + thinking', g.outputTokens === 250, g);
  check('cached tokens kept', g.cachedTokens === 600, g);
  check('Google searches counted', g.searchQueries === 3, g);
  check('no search, no cache: zeros', JSON.stringify(u.fromGemini({ usageMetadata: { promptTokenCount: 5 } })) === JSON.stringify({ inputTokens: 5, outputTokens: 0, cachedTokens: 0, searchQueries: 0 }), u.fromGemini({ usageMetadata: { promptTokenCount: 5 } }));

  console.log('[2] Agent calls (LangChain) — thinking and cache');
  const rows = [];
  u._setSinkForTests((r) => rows.push(r));
  const cb = u.langchainCallback('staff agent', 'gemini-3.5-flash-lite');
  cb.handleLLMEnd({ generations: [[{ message: { usage_metadata: { input_tokens: 1000, output_tokens: 10, total_tokens: 1310, input_token_details: { cache_read: 900 } } } }]] }, 'r1');
  check('thinking counted from the total (1310 - 1000)', rows[0].outputTokens === 310, rows[0]);
  check('cache read kept', rows[0].cachedTokens === 900, rows[0]);
  cb.handleLLMEnd({ generations: [[{ message: { usage_metadata: { input_tokens: 100, output_tokens: 7 } } }]] }, 'r2');
  check('no total: output as given', rows[1].outputTokens === 7, rows[1]);
  u._setSinkForTests(null);

  console.log('[3] Prices');
  check('table: 1M in, 0.1M out, nothing cached = $0.55', near(u.tablePrice('gemini-3.5-flash-lite', 1e6, 1e5, 0), 0.55), u.tablePrice('gemini-3.5-flash-lite', 1e6, 1e5, 0));
  check('table: 800k of 1M cached = $0.334', near(u.tablePrice('gemini-3.5-flash-lite', 1e6, 1e5, 8e5), 0.334), u.tablePrice('gemini-3.5-flash-lite', 1e6, 1e5, 8e5));
  check('table: "gemini/" prefix found', near(u.tablePrice('gemini/gemini-3.5-flash-lite', 1e6, 0, 0), 0.3), null);
  check('table: unknown model -> null', u.tablePrice('some-other-model', 1e6, 0, 0) === null, null);
  const p = await u.price('gemini-3.5-flash-lite', 1e6, 1e5, 8e5);
  check('helper down: priced from the bot table, not left empty', near(p.costUsd, 0.334) && p.pricedBy === 'bot table', p);

  console.log(`\n${fail ? fail + ' failed, ' : 'all passed, '}${pass} passed`);
  process.exit(fail ? 1 : 0);
})();
