'use strict';
// ONE AI CALL MAY NOT TAKE THE WHOLE TURN (founder, 5 Dec; live, Nirmal: "Nr plywood" at 11:07:09 sat 150 s with no
// tool called — one Gemini call never answered — and he got "ek baar dobara bhej dijiye"). Each model call in a turn
// gets MODEL_CALL_MS; a call that has not answered by then is asked once more, and only a second silence fails the
// turn. The silent call is left to finish on its own; its answer is not used.
const store = require('../store');

const MODEL_CALL_MS = () => Number(process.env.AGENT_MODEL_CALL_TIMEOUT_MS || 45000);
const TRIES = 2;

class ModelCallTimeout extends Error {}

async function withLimit(fn, ms) {
  let timer = null;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new ModelCallTimeout(`the model did not answer in ${Math.round(ms / 1000)} s`)), ms);
    if (timer.unref) timer.unref();
  });
  try {
    return await Promise.race([Promise.resolve().then(fn), late]);
  } finally {
    clearTimeout(timer);
  }
}

// -> what handler(request) gives, asked again once when the first call is silent.
async function call(request, handler, { ms = MODEL_CALL_MS(), tries = TRIES, who = 'agent' } = {}) {
  for (let i = 1; ; i++) {
    try {
      return await withLimit(() => handler(request), ms);
    } catch (e) {
      if (!(e instanceof ModelCallTimeout) || i >= tries) throw e;
      store.log(who, `model call silent for ${Math.round(ms / 1000)} s — asked again (${i + 1}/${tries})`);
    }
  }
}

function middleware({ createMiddleware }, who = 'agent') {
  return createMiddleware({ name: 'ModelCallTimeout', wrapModelCall: (request, handler) => call(request, handler, { who }) });
}

module.exports = { middleware, call, ModelCallTimeout };
