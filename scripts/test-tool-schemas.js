'use strict';
// Every tool the staff AI and the customer agent hold must turn into a Gemini function declaration Gemini takes.
// 11 Dec: a "number or text" field (z.union) on discount_setup -> anyOf in the declaration -> every staff AI call
// failed for an hour ("Error fetching from …generateContent"), Ronak's and Himanshu's messages to the old desk.
// Offline: converts with the adapter the agent uses; nothing is sent.   node scripts/test-tool-schemas.js
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const { ChatGoogleGenerativeAI } = require('@langchain/google-genai');
const llm = new ChatGoogleGenerativeAI({ apiKey: 'offline-test', model: 'gemini-3.5-flash-lite' });
const convertToGenerativeAITools = (ts) => llm.invocationParams({ tools: ts }).tools;
const mods = ['staffOrders', 'staffApprovals', 'learning', 'creditException', 'beat', 'stockList', 'agentMapping', 'orders', 'workflows', 'parts', 'enquiry', 'advance', 'askAgent', 'collectionDays', 'commerce'];
const tools = [];
for (const name of mods) {
  let m;
  try { m = require('../src/agent/tools/' + name); } catch (e) { continue; }
  for (const v of Object.values(m)) for (const t of Array.isArray(v) ? v : [v]) if (t && t.name && t.schema && typeof t.invoke === 'function' && !tools.includes(t)) tools.push(t);
}
let pass = 0, fail = 0;
const bad = [];
const walk = (s, where) => {
  if (!s || typeof s !== 'object') return;
  for (const k of ['anyOf', 'oneOf', 'allOf']) if (k in s) bad.push(where + ': ' + k);
  if (Array.isArray(s.type)) bad.push(where + ': type ' + JSON.stringify(s.type));
  for (const [k, v] of Object.entries(s.properties || {})) walk(v, where + '.' + k);
  if (s.items) walk(s.items, where + '[]');
};
for (const t of tools) {
  try {
    const [{ functionDeclarations: [d] }] = convertToGenerativeAITools([t]);
    const before = bad.length;
    walk(d.parameters, t.name);
    if (bad.length === before) pass++; else fail++;
  } catch (e) { fail++; bad.push(t.name + ': ' + e.message.slice(0, 120)); }
}
console.log(`${tools.length} tools converted`);
for (const b of bad) console.log('  FAIL ' + b);
const ds = tools.find((t) => t.name === 'discount_setup');
console.log(ds ? '  ok   discount_setup is among them' : '  FAIL discount_setup not found');
if (!ds) fail++;
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
