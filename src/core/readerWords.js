'use strict';
// OUR STOCK LINES IN THE CHAT'S OWN WORDS (founder, 7 Dec, "Fix 8"; live, every group: "❌ Not available — comes in
// about 7 days" in a Hinglish chat). The tools give one fixed English line per part (agent/tools/partFacts "say") and
// the reply check holds the model to it word for word; so it is put into Hinglish here, the last step before sending
// (wa/cloudTransport), only for a chat that speaks Hinglish, the same numbers kept. Only our own fixed lines are
// touched — never anything a customer wrote.
const NOT_AVAILABLE = /❌ Not available — comes in about (\d+) days\.?/g;
const PARTIAL = /🟡 Partially available — (\d+) of (\d+) in stock now, the other (\d+) in about (\d+) days\.?/g;

function hinglish(text, to) {
  if (typeof text !== 'string' || !text || !/comes in about|Partially available —/.test(text)) return text;
  let hi = false;
  try {
    hi = require('./lang').for(to)('en', 'hi') === 'hi';
  } catch (_) {
    hi = false;
  }
  if (!hi) return text;
  return text
    .replace(NOT_AVAILABLE, (_, d) => `❌ Abhi stock mein nahi — lagbhag ${d} din mein aa jayega.`)
    .replace(PARTIAL, (_, now, of, rest, d) => `🟡 ${of} mein se ${now} abhi stock mein, baaki ${rest} lagbhag ${d} din mein.`);
}

module.exports = { hinglish };
