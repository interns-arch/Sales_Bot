'use strict';
// EVERY LLM CALL, COUNTED AND PRICED (founder, 8 Oct: "measure the cost of
// LLM calls and the number of LLM calls ... use the litellm library ... make
// function in python and use it in the calls that the system has").
//
// Each Gemini call the bot makes — the customer agent, the staff agent, chat
// summaries, photo and text reading, the web search, voice notes, embeddings —
// reports here what it was for and the tokens Google says it used
// (usageMetadata). The price is worked out by LiteLLM in Python
// (scripts/llm/llm_cost.py), one helper process kept running beside the bot.
// Rows go to Postgres (bot_llm_calls); with no database, to a daily JSONL file.
//
// Never in the way: recording is fire-and-forget, a dead helper or database
// only loses the cost figure or the row, never a reply.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const config = require('../config');
const store = require('../store');

const SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'llm', 'llm_cost.py');
const TIMEOUT_MS = 5000;
// Importing LiteLLM takes ~5 s on the server (8 Oct, live): the helper's first
// answers get longer.
const FIRST_TIMEOUT_MS = 30000;
let answered = false;

// ---------------------------------------------------------------- the Python helper
let worker = null;
let nextId = 1;
const waiting = new Map(); // id -> { resolve, timer }
let buffer = '';
let deadUntil = 0;

function pythonCmd() {
  return process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
}

function start() {
  if (worker || Date.now() < deadUntil) return worker;
  try {
    worker = spawn(pythonCmd(), [SCRIPT], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  } catch (e) {
    store.log('llm', 'cost helper could not start: ' + String((e && e.message) || e).slice(0, 100));
    deadUntil = Date.now() + 60000;
    worker = null;
    return null;
  }
  worker.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let msg = null;
      try {
        msg = JSON.parse(line);
      } catch (_) {
        continue;
      }
      answered = true;
      const w = waiting.get(msg.id);
      if (w) {
        clearTimeout(w.timer);
        waiting.delete(msg.id);
        w.resolve(msg);
      }
    }
  });
  worker.stderr.on('data', (d) => store.log('llm', 'cost helper: ' + String(d).trim().slice(0, 160)));
  const gone = (why) => {
    store.log('llm', 'cost helper stopped: ' + why);
    worker = null;
    deadUntil = Date.now() + 30000;
    for (const [id, w] of waiting) {
      clearTimeout(w.timer);
      w.resolve(null);
      waiting.delete(id);
    }
  };
  worker.on('exit', (code) => ((answered = false), gone('exit ' + code)));
  worker.on('error', (e) => gone(String((e && e.message) || e).slice(0, 80)));
  return worker;
}

// One request to the helper -> its answer, or null.
function ask(req) {
  const w = start();
  if (!w) return Promise.resolve(null);
  const id = nextId++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      resolve(null);
    }, answered ? TIMEOUT_MS : FIRST_TIMEOUT_MS);
    waiting.set(id, { resolve, timer });
    try {
      w.stdin.write(JSON.stringify({ ...req, id }) + '\n');
    } catch (_) {
      clearTimeout(timer);
      waiting.delete(id);
      resolve(null);
    }
  });
}

// USD for a call, by LiteLLM. -> { costUsd, pricedBy } (costUsd null: unpriced).
// CACHED INPUT AT THE CACHE PRICE (founder, 9 Dec: "fix it" — the tab is to match the Google bill): Google bills the
// part of the prompt it served from its cache at about a tenth of the input price; it was all priced at full.
// THE HELPER DOWN OR SLOW: priced from the bot's own table (config.llmUsage.prices) instead of left at ₹0 — 1,144
// calls in 30 days had no price (9 Dec).
async function price(model, inputTokens, outputTokens, cachedTokens = 0) {
  const r = await ask({ op: 'cost', model, prompt_tokens: inputTokens || 0, completion_tokens: outputTokens || 0, cached_tokens: cachedTokens || 0 });
  if (r && r.ok) return { costUsd: Number(r.cost_usd), pricedBy: r.priced_by || 'litellm' };
  const own = tablePrice(model, inputTokens, outputTokens, cachedTokens);
  return own == null ? { costUsd: null, pricedBy: (r && r.priced_by) || 'unavailable' } : { costUsd: own, pricedBy: 'bot table' };
}

// USD from the bot's own price table (USD per 1M tokens); null for a model not in it.
function tablePrice(model, inputTokens, outputTokens, cachedTokens = 0) {
  const p = (config.llmUsage.prices || {})[String(model || '').replace(/^.*\//, '')];
  if (!p) return null;
  const cached = Math.min(Number(cachedTokens) || 0, Number(inputTokens) || 0);
  const fresh = (Number(inputTokens) || 0) - cached;
  return (fresh * Number(p.input || 0) + cached * Number(p.cached == null ? p.input || 0 : p.cached) + (Number(outputTokens) || 0) * Number(p.output || 0)) / 1e6;
}

// Tokens in a text, by LiteLLM's counter. -> { tokens, countedBy }
async function countTokens(model, text) {
  const r = await ask({ op: 'tokens', model, text: String(text || '') });
  return r && r.ok ? { tokens: r.tokens, countedBy: r.counted_by } : { tokens: Math.round(String(text || '').length / 4), countedBy: 'chars/4' };
}

async function ping() {
  return ask({ op: 'ping' });
}

// ---------------------------------------------------------------- the rows
const db = () => require('./kb/db');
let tableReady = false;
async function ensureTable() {
  if (tableReady) return true;
  if (!db().configured()) return false;
  const r = await db().query(
    `CREATE TABLE IF NOT EXISTS bot_llm_calls (
       id            bigserial PRIMARY KEY,
       at            timestamptz NOT NULL DEFAULT now(),
       feature       text NOT NULL,
       model         text,
       input_tokens  integer NOT NULL DEFAULT 0,
       output_tokens integer NOT NULL DEFAULT 0,
       cost_usd      double precision,
       priced_by     text,
       ms            integer,
       ok            boolean NOT NULL DEFAULT true,
       chat          text
     );
     CREATE INDEX IF NOT EXISTS bot_llm_calls_at ON bot_llm_calls (at DESC);
     ALTER TABLE bot_llm_calls ADD COLUMN IF NOT EXISTS cached_tokens integer NOT NULL DEFAULT 0;
     ALTER TABLE bot_llm_calls ADD COLUMN IF NOT EXISTS search_queries integer NOT NULL DEFAULT 0;`,
    undefined,
    null,
  );
  tableReady = Boolean(r);
  if (tableReady) fillUnpriced().catch(() => {});
  return tableReady;
}

// CALLS LEFT WITHOUT A PRICE (the helper was down): priced once from the bot's own table, marked so.
async function fillUnpriced() {
  const r = await db().query('SELECT id, model, input_tokens, output_tokens, cached_tokens FROM bot_llm_calls WHERE cost_usd IS NULL AND (input_tokens > 0 OR output_tokens > 0) ORDER BY id LIMIT 20000', [], null);
  let n = 0;
  for (const x of (r && r.rows) || []) {
    const c = tablePrice(x.model, x.input_tokens, x.output_tokens, x.cached_tokens);
    if (c == null) continue;
    await db().query("UPDATE bot_llm_calls SET cost_usd = $1, priced_by = 'bot table (filled later)' WHERE id = $2 AND cost_usd IS NULL", [c, x.id], null);
    n++;
  }
  if (n) store.log('llm', `${n} call(s) without a price priced from the bot's table`);
}

function fileFor(d = new Date()) {
  return path.join(config.dataDir, 'llm-usage', d.toISOString().slice(0, 10) + '.jsonl');
}

async function save(row) {
  if (await ensureTable()) {
    const r = await db().query(
      'INSERT INTO bot_llm_calls (at, feature, model, input_tokens, output_tokens, cost_usd, priced_by, ms, ok, chat, cached_tokens, search_queries) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
      [row.at, row.feature, row.model, row.inputTokens, row.outputTokens, row.costUsd, row.pricedBy, row.ms, row.ok, row.chat, row.cachedTokens, row.searchQueries],
      null,
    );
    if (r) return;
  }
  try {
    const f = fileFor(new Date(row.at));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, JSON.stringify(row) + '\n');
  } catch (_) {
    /* a lost row, never a lost reply */
  }
}

// ONE CALL. { feature, model, inputTokens, outputTokens, ms, ok, chat }
// Fire-and-forget: returns at once.
let testSink = null;
function record(call) {
  if (!call || !call.feature) return;
  const row = {
    at: new Date().toISOString(),
    feature: String(call.feature).slice(0, 60),
    model: call.model ? String(call.model).slice(0, 80) : null,
    inputTokens: Math.max(0, Math.round(Number(call.inputTokens) || 0)),
    outputTokens: Math.max(0, Math.round(Number(call.outputTokens) || 0)),
    cachedTokens: Math.max(0, Math.round(Number(call.cachedTokens) || 0)),
    searchQueries: Math.max(0, Math.round(Number(call.searchQueries) || 0)),
    ms: call.ms == null ? null : Math.round(Number(call.ms)),
    ok: call.ok !== false,
    chat: call.chat ? String(call.chat).slice(0, 60) : null,
    costUsd: null,
    pricedBy: null,
  };
  if (testSink) return testSink(row);
  Promise.resolve()
    .then(async () => {
      if (row.inputTokens || row.outputTokens) Object.assign(row, await price(row.model, row.inputTokens, row.outputTokens, row.cachedTokens));
      await save(row);
    })
    .catch(() => {});
}

// Gemini's usageMetadata -> { inputTokens, outputTokens, cachedTokens, searchQueries }. inputTokens includes the
// cached part; searchQueries = the Google searches a grounded call ran (billed per query, beyond a free allowance).
function fromGemini(data) {
  const u = (data && (data.usageMetadata || data.usage_metadata)) || {};
  const searches = ((data && data.candidates) || []).reduce((s, c) => s + (((c && c.groundingMetadata) || {}).webSearchQueries || []).length, 0);
  return {
    inputTokens: Number(u.promptTokenCount || u.input_tokens || 0),
    outputTokens: Number(u.candidatesTokenCount || u.output_tokens || 0) + Number(u.thoughtsTokenCount || 0),
    cachedTokens: Number(u.cachedContentTokenCount || 0),
    searchQueries: searches,
  };
}

// A LangChain callback for a chat model: one row per model call it makes.
function langchainCallback(feature, model, chat) {
  const started = new Map();
  return {
    handleLLMStart(_llm, _prompts, runId) {
      started.set(runId, Date.now());
    },
    handleChatModelStart(_llm, _msgs, runId) {
      started.set(runId, Date.now());
    },
    handleLLMEnd(output, runId) {
      const t0 = started.get(runId);
      started.delete(runId);
      const gen = ((output && output.generations) || [])[0] || [];
      const msg = gen[0] && gen[0].message;
      const u = (msg && msg.usage_metadata) || (output && output.llmOutput && (output.llmOutput.tokenUsage || output.llmOutput.usage_metadata)) || {};
      record({
        feature,
        model,
        inputTokens: u.input_tokens || u.promptTokens || 0,
        // THINKING TOKENS (9 Dec): LangChain's output_tokens is Gemini's candidatesTokenCount only — the model's
        // thinking, billed as output, is left out; Gemini's total (prompt + answer + thinking) carries it.
        outputTokens: Math.max(u.output_tokens || u.completionTokens || 0, (Number(u.total_tokens) || 0) - (Number(u.input_tokens) || 0)),
        cachedTokens: (u.input_token_details && u.input_token_details.cache_read) || 0,
        ms: t0 ? Date.now() - t0 : null,
        ok: true,
        chat: typeof chat === 'function' ? chat() : chat,
      });
    },
    handleLLMError(_err, runId) {
      const t0 = started.get(runId);
      started.delete(runId);
      record({ feature, model, ms: t0 ? Date.now() - t0 : null, ok: false, chat: typeof chat === 'function' ? chat() : chat });
    },
  };
}

// ---------------------------------------------------------------- the report
const usd = (n) => Math.round(Number(n || 0) * 1e6) / 1e6;

// -> { from, to, days, totals, byFeature, byModel, byDay, usdToInr }
async function summary(days = 7) {
  const d = Math.max(1, Math.min(90, Number(days) || 7));
  const since = new Date(Date.now() - d * 86400000).toISOString();
  let rows = null;
  if (await ensureTable()) {
    const q = (sql) => db().query(sql, [since], null);
    const [tot, feat, mod, day, search] = await Promise.all([
      q(`SELECT count(*)::int calls, count(*) FILTER (WHERE NOT ok)::int failed, COALESCE(sum(input_tokens),0)::bigint input_tokens, COALESCE(sum(output_tokens),0)::bigint output_tokens, COALESCE(sum(cached_tokens),0)::bigint cached_tokens, COALESCE(sum(cost_usd),0) cost_usd, count(*) FILTER (WHERE cost_usd IS NULL AND (input_tokens > 0 OR output_tokens > 0))::int unpriced FROM bot_llm_calls WHERE at >= $1`),
      q(`SELECT feature, count(*)::int calls, COALESCE(sum(input_tokens),0)::bigint input_tokens, COALESCE(sum(output_tokens),0)::bigint output_tokens, COALESCE(sum(cached_tokens),0)::bigint cached_tokens, COALESCE(sum(search_queries),0)::int search_queries, COALESCE(sum(cost_usd),0) cost_usd, round(avg(ms))::int avg_ms FROM bot_llm_calls WHERE at >= $1 GROUP BY feature ORDER BY cost_usd DESC, calls DESC`),
      q(`SELECT model, count(*)::int calls, COALESCE(sum(input_tokens),0)::bigint input_tokens, COALESCE(sum(output_tokens),0)::bigint output_tokens, COALESCE(sum(cost_usd),0) cost_usd FROM bot_llm_calls WHERE at >= $1 GROUP BY model ORDER BY cost_usd DESC`),
      q(`SELECT to_char(at AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS day, count(*)::int calls, COALESCE(sum(input_tokens+output_tokens),0)::bigint tokens, COALESCE(sum(cost_usd),0) cost_usd FROM bot_llm_calls WHERE at >= $1 GROUP BY 1 ORDER BY 1`),
      // GOOGLE SEARCH QUERIES, and the ones past the month's free allowance (counted from the start of each month).
      db().query(
        `WITH s AS (SELECT at, search_queries q, sum(search_queries) OVER (PARTITION BY date_trunc('month', at AT TIME ZONE 'Asia/Kolkata') ORDER BY at, id) cum
                     FROM bot_llm_calls WHERE search_queries > 0 AND at >= (date_trunc('month', $1::timestamptz AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'))
         SELECT COALESCE(sum(q),0)::int queries, COALESCE(sum(GREATEST(0, LEAST(q, cum - $2))),0)::int paid FROM s WHERE at >= $1`,
        [since, config.llmUsage.searchFreePerMonth],
        null,
      ),
    ]);
    if (tot && feat && mod && day) {
      const n = (x) => Number(x || 0);
      const sq = (search && search.rows[0]) || { queries: 0, paid: 0 };
      const searchCostUsd = usd((n(sq.paid) * config.llmUsage.searchUsdPer1k) / 1000);
      const tokenCostUsd = usd(tot.rows[0].cost_usd);
      return shape(d, since, {
        totals: { calls: n(tot.rows[0].calls), failed: n(tot.rows[0].failed), unpriced: n(tot.rows[0].unpriced), inputTokens: n(tot.rows[0].input_tokens), outputTokens: n(tot.rows[0].output_tokens), cachedTokens: n(tot.rows[0].cached_tokens), searchQueries: n(sq.queries), searchQueriesPaid: n(sq.paid), searchCostUsd, tokenCostUsd, costUsd: usd(tokenCostUsd + searchCostUsd) },
        search: { usdPer1k: config.llmUsage.searchUsdPer1k, freePerMonth: config.llmUsage.searchFreePerMonth },
        byFeature: feat.rows.map((r) => ({ feature: r.feature, calls: n(r.calls), inputTokens: n(r.input_tokens), outputTokens: n(r.output_tokens), cachedTokens: n(r.cached_tokens), searchQueries: n(r.search_queries), costUsd: usd(r.cost_usd), avgMs: r.avg_ms == null ? null : n(r.avg_ms) })),
        byModel: mod.rows.map((r) => ({ model: r.model, calls: n(r.calls), inputTokens: n(r.input_tokens), outputTokens: n(r.output_tokens), costUsd: usd(r.cost_usd) })),
        byDay: day.rows.map((r) => ({ day: r.day, calls: n(r.calls), tokens: n(r.tokens), costUsd: usd(r.cost_usd) })),
        source: 'postgres',
      });
    }
  }
  rows = readFiles(d).filter((r) => r.at >= since);
  return shape(d, since, aggregate(rows));
}

// THE DAY'S DOLLAR RATE (9 Dec: ₹ was a fixed 84): ECB's USD→INR from frankfurter.app, read once a day; the .env
// figure (LLM_USD_TO_INR) when it cannot be read.
let rateMemo = { at: 0, rate: null, day: null };
async function inrRate() {
  if (rateMemo.rate && Date.now() - rateMemo.at < 12 * 3600000) return rateMemo;
  try {
    const r = await fetch('https://api.frankfurter.app/latest?from=USD&to=INR', { signal: AbortSignal.timeout(5000) });
    const j = r.ok ? await r.json() : null;
    const v = j && j.rates && Number(j.rates.INR);
    if (v > 50 && v < 200) rateMemo = { at: Date.now(), rate: v, day: j.date || null };
  } catch (_) {
    /* the .env figure below */
  }
  if (!rateMemo.rate) rateMemo = { at: Date.now() - 11 * 3600000, rate: null, day: null }; // try again in an hour
  return rateMemo;
}

async function shape(days, since, body) {
  const live = await inrRate();
  const rate = live.rate || config.llmUsage.usdToInr;
  return { from: since, to: new Date().toISOString(), days, usdToInr: rate, rateFrom: live.rate ? `ECB ${live.day || ''}`.trim() : 'fixed (.env)', ...body, totals: { ...body.totals, costInr: Math.round(body.totals.costUsd * rate * 100) / 100 } };
}

function readFiles(days) {
  const out = [];
  for (let i = 0; i <= days; i++) {
    const f = fileFor(new Date(Date.now() - i * 86400000));
    try {
      for (const line of fs.readFileSync(f, 'utf8').split('\n')) if (line.trim()) out.push(JSON.parse(line));
    } catch (_) {
      /* no file that day */
    }
  }
  return out;
}

function aggregate(rows) {
  const group = (key) => {
    const m = new Map();
    for (const r of rows) {
      const k = key(r);
      const g = m.get(k) || { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, ms: 0, msN: 0 };
      g.calls++;
      g.inputTokens += r.inputTokens || 0;
      g.outputTokens += r.outputTokens || 0;
      g.costUsd += r.costUsd || 0;
      if (r.ms != null) (g.ms += r.ms), g.msN++;
      m.set(k, g);
    }
    return m;
  };
  const tot = rows.reduce((s, r) => ({ calls: s.calls + 1, failed: s.failed + (r.ok === false ? 1 : 0), inputTokens: s.inputTokens + (r.inputTokens || 0), outputTokens: s.outputTokens + (r.outputTokens || 0), costUsd: s.costUsd + (r.costUsd || 0) }), { calls: 0, failed: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 });
  tot.costUsd = usd(tot.costUsd);
  return {
    totals: tot,
    byFeature: [...group((r) => r.feature)].map(([feature, g]) => ({ feature, calls: g.calls, inputTokens: g.inputTokens, outputTokens: g.outputTokens, costUsd: usd(g.costUsd), avgMs: g.msN ? Math.round(g.ms / g.msN) : null })).sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls),
    byModel: [...group((r) => r.model)].map(([model, g]) => ({ model, calls: g.calls, inputTokens: g.inputTokens, outputTokens: g.outputTokens, costUsd: usd(g.costUsd) })),
    byDay: [...group((r) => new Date(new Date(r.at).getTime() + 5.5 * 3600000).toISOString().slice(0, 10))].map(([day, g]) => ({ day, calls: g.calls, tokens: g.inputTokens + g.outputTokens, costUsd: usd(g.costUsd) })).sort((a, b) => a.day.localeCompare(b.day)),
    source: 'file',
  };
}

// The last `limit` calls, newest first.
async function recent(limit = 100) {
  const n = Math.max(1, Math.min(500, Number(limit) || 100));
  if (await ensureTable()) {
    const r = await db().query('SELECT at, feature, model, input_tokens, output_tokens, cost_usd, priced_by, ms, ok, chat, cached_tokens, search_queries FROM bot_llm_calls ORDER BY at DESC LIMIT $1', [n], null);
    if (r) return r.rows.map((x) => ({ at: x.at, feature: x.feature, model: x.model, inputTokens: x.input_tokens, outputTokens: x.output_tokens, costUsd: x.cost_usd == null ? null : usd(x.cost_usd), pricedBy: x.priced_by, ms: x.ms, ok: x.ok, chat: x.chat, cachedTokens: x.cached_tokens, searchQueries: x.search_queries }));
  }
  return readFiles(2).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, n);
}

// THE SYSTEM PROMPTS, MEASURED (founder, 8 Oct: "share the token size of the
// system prompts"): every fixed instruction text the bot sends with a call,
// counted by LiteLLM. These tokens are paid on EVERY call that carries them.
async function promptSizes() {
  const out = [];
  const add = async (name, text, usedBy) => {
    if (!text) return;
    const c = await countTokens(config.agent.model, text);
    out.push({ name, usedBy, chars: String(text).length, tokens: c.tokens, countedBy: c.countedBy });
  };
  try {
    const agent = require('../agent');
    const { SYSTEM } = require('../agent/prompt');
    const tools = agent.TOOLS || [];
    await add('Customer agent — system prompt (agent/prompt.js SYSTEM)', SYSTEM, 'every customer agent model call');
    await add('Customer agent — tool index', agent._toolIndex ? agent._toolIndex(tools) : '', 'every customer agent model call');
    const toolDefs = tools.map((t) => JSON.stringify({ name: t.name, description: t.description, schema: t.schema && t.schema._def ? Object.keys((t.schema.shape || (t.schema._def.shape && t.schema._def.shape())) || {}) : null })).join('\n');
    await add(`Customer agent — ${tools.length} tool definitions (approx.)`, toolDefs, 'every customer agent model call');
  } catch (e) {
    out.push({ name: 'Customer agent', error: String((e && e.message) || e).slice(0, 100) });
  }
  try {
    const staff = require('../agent/staff');
    await add('Staff agent — system prompt (agent/staff.js STAFF_SYSTEM)', staff.STAFF_SYSTEM, 'every staff agent model call');
  } catch (e) {
    out.push({ name: 'Staff agent', error: String((e && e.message) || e).slice(0, 100) });
  }
  const total = out.reduce((s, x) => s + (x.tokens || 0), 0);
  return { model: config.agent.model, prompts: out, totalTokens: total };
}

module.exports = {
  record,
  fromGemini,
  langchainCallback,
  price,
  tablePrice,
  countTokens,
  ping,
  summary,
  recent,
  promptSizes,
  _setSinkForTests: (fn) => {
    testSink = fn;
  },
  _aggregate: aggregate,
};
