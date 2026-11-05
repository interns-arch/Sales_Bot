// MODULE 10: the whole simulated bot with every shadow module on, against an in-memory store.
//   node -r ./scripts/smoke-all-shadow.js scripts/smoke.js
// Run smoke.js with and without this and compare: what the bot says and does must not change.
//
// NOTHING IS LOADED HERE AHEAD OF smoke.js (4 Nov: an earlier version loaded the engine first, so the
// config read the real .env before smoke.js could blank it, and one test message went to the real
// WhatsApp API; Meta refused it with 131047). smoke.js sets its own environment, then this hooks in when
// the engine is first loaded. If a live sender is configured by then, it stops the run.
'use strict';
const Module = require('module');

for (const f of ['ENGINE', 'INTELLIGENCE', 'TASKS', 'MEMORY', 'PART_SEARCH', 'HANDOVER', 'ORDER_STATUS', 'LOSS', 'DOC_LINKS']) process.env['CONVERSATION_' + f] = 'shadow';
for (const k of Object.keys(process.env)) if (/^(WA_CLOUD_TOKEN|WA_PHONE_NUMBER_ID|WHAPI_|SENSIBOT_|WEBHOOK_RELAY_URL|GEMINI_API_KEY|DATABASE_URL|DEALER_PORTAL_)/.test(k)) process.env[k] = '';

let repo = null;
let engine = null;
const realLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  const out = realLoad.call(this, request, parent, isMain);
  if (!engine && /convo[\\/]engine$/.test(String(request)) && out && out._useRepo) {
    const cfg = realLoad.call(this, require('path').join(__dirname, '../src/config'), parent, false);
    if ((cfg.cloud && cfg.cloud.token) || (cfg.cloud && cfg.cloud.phoneNumberId)) {
      console.error('STOPPED: a live WhatsApp sender is configured. Nothing more runs.');
      process.exit(2);
    }
    engine = out;
    repo = realLoad.call(this, require('path').join(__dirname, '../src/core/convo/memRepo'), parent, false).create();
    engine._useRepo(repo);
    const reset = engine._reset;
    engine._reset = (...a) => {
      const r = reset(...a);
      engine._useRepo(repo);
      return r;
    };
  }
  return out;
};

process.on('exit', () => {
  if (!engine) return console.log('SHADOW the engine was never loaded');
  console.log(
    'SHADOW ' +
      JSON.stringify({
        stats: engine.stats(),
        tasks: repo._tasks.size,
        memory: repo._memory.size,
        partSearches: repo._partSearches.length,
        handoverEvents: repo._handoverEvents.length,
        orderChecks: repo._orderChecks.length,
        lossCases: repo._lossCases.size,
        lossEvents: repo._lossEvents.length,
        docLinks: repo._docLinks.length,
      }),
  );
  return undefined;
});
