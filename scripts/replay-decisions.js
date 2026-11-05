#!/usr/bin/env node
'use strict';
// STEP 9 ON REAL DAYS: the group chat log run through Modules 1, 2 and 6 and the one decision, set beside
// what the bot really did. No model, no database, no portal, and nothing is sent: this file blanks every
// credential before anything is loaded, and only reads the log. It writes nothing but its own report.
//
//   DATA_DIR=<a copy> SHARED_DIR=<a copy> node scripts/replay-decisions.js [days] [log file]
//
// Run it on a COPY of the data folder: the store may save its state where DATA_DIR points.
for (const k of Object.keys(process.env)) if (/^(DATABASE_URL|DEALER_PORTAL|GEMINI|WA_|WHAPI|SENSIBOT|CUSTOMER_BOT_NUMBER|WEBHOOK_RELAY|OPENAI|VAHAN)/.test(k)) process.env[k] = '';
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
process.env.CONVERSATION_ENGINE = 'shadow';
process.env.CONVERSATION_INTELLIGENCE = 'shadow';
process.env.CONVERSATION_HANDOVER = 'shadow';
process.env.CONVERSATION_DECISIONS = 'shadow';
for (const k of ['CONVERSATION_TASKS', 'CONVERSATION_MEMORY', 'CONVERSATION_PART_SEARCH', 'CONVERSATION_ORDER_STATUS', 'CONVERSATION_LOSS', 'CONVERSATION_DOC_LINKS', 'CONVERSATION_LIVE', 'CONVERSATION_INTELLIGENCE_MODEL']) process.env[k] = '';

const fs = require('fs');
const path = require('path');

const ANSWER_MS = 10 * 60 * 1000;

async function main() {
  const days = Number(process.argv[2]) > 0 ? Number(process.argv[2]) : 7;
  const config = require('../src/config');
  const file = process.argv[3] || path.join(config.sharedDir, 'chats.jsonl');
  const since = Date.now() - days * 24 * 60 * 60 * 1000;
  const engine = require('../src/core/convo/engine');
  const memRepo = require('../src/core/convo/memRepo');
  const repo = memRepo.create();
  engine._useRepo(repo);
  let now = since;
  engine._useClock(() => now);
  const gc = require('../src/core/groupCustomer');

  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const rows = [];
  for (const l of lines) {
    if (!l.trim()) continue;
    let r;
    try {
      r = JSON.parse(l);
    } catch (_) {
      continue;
    }
    const at = typeof r.at === 'number' ? r.at : Date.parse(r.at);
    // The bot's own group replies carry no `group` mark, only the chat id.
    if (!(at >= since) || !(r.group || /^wag-/.test(String(r.chatId || '')))) continue;
    rows.push({ ...r, at });
  }
  rows.sort((a, b) => a.at - b.at);

  // `group` in the log is only a yes: the group is in the chat id.
  const groupOf = (r) => String(r.chatId || '').split('@')[0].replace(/\D/g, '');
  let id = 0;
  for (const r of rows) {
    now = r.at;
    const group = groupOf(r);
    if (r.dir === 'in') engine.groupMessage({ group, dir: 'in', kind: r.kind || 'text', type: r.kind, text: r.text || '', sender: r.phone || '', senderName: r.sender || r.name || '', id: r.id || r.wamid || 'r' + ++id });
    else engine.groupMessage({ group, dir: 'out', kind: r.kind || 'text', type: r.kind, text: r.text || '', id: r.id || r.wamid || 'r' + ++id, admin: r.admin || undefined });
    await engine.settled();
  }

  const decisions = repo._decisions();
  const texts = new Map();
  for (const key of new Set(decisions.map((d) => d.chat_key))) for (const m of await repo.chatMessages(key, 100000)) texts.set(m.msg_key, m);
  const byAction = {};
  const table = {};
  const examples = {};
  const only = (x) => !gc.isInternal(`wag-${x.chat_key.slice(2)}@whapi`) && !!gc.get(`wag-${x.chat_key.slice(2)}@whapi`);
  const linked = decisions.filter(only);
  for (const d of linked) {
    byAction[d.action] = (byAction[d.action] || 0) + 1;
    const spoke = d.bot_spoke_at != null && d.bot_spoke_at - d.at <= ANSWER_MS;
    const who = ['customer', 'unknown'].includes(d.sender_role) ? 'customer' : 'our person';
    const key = `${who} | ${d.action}${d.sure ? ' (sure)' : ''} | bot ${spoke ? 'spoke' : 'quiet'}`;
    table[key] = (table[key] || 0) + 1;
    (examples[key] = examples[key] || []);
    if (examples[key].length < 12) {
      const m = texts.get(d.msg_key);
      examples[key].push({ role: d.sender_role, why: d.why, text: m ? String(m.text || '').slice(0, 70) : null, kind: m ? m.kind : null });
    }
  }
  // Customers the rules would answer, and the bot did not within ANSWER_MS: to read in the live log.
  const quiet = linked
    .filter((d) => ['customer', 'unknown'].includes(d.sender_role) && ['reply', 'search', 'ask', 'escalate'].includes(d.action) && !(d.bot_spoke_at != null && d.bot_spoke_at - d.at <= ANSWER_MS))
    .map((d) => {
      const m = texts.get(d.msg_key) || {};
      return { chat: d.chat_key, at: d.at, action: d.action, who: m.sender_name || null, phone: m.sender_phone || null, kind: m.kind || null, text: String(m.text || '').slice(0, 120), why: d.why };
    });
  const out = { quiet, days, messages: rows.length, groupsLinkedDecisions: linked.length, allDecisions: decisions.length, byAction, table, examples };
  console.log(JSON.stringify(out, null, 1));
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
