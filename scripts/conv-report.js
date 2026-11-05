#!/usr/bin/env node
'use strict';
// WHAT THE MESSAGE ENGINE WOULD DO, AGAINST WHAT THE BOT DID. Read only: the session is set read-only,
// so Postgres itself refuses any write. Run on the server, inside the bot's container:
//   node scripts/conv-report.js [hours, default 24]
//
// "Replied" means a message of ours in the same chat within 3 minutes, or one quoting it. This is
// agreement between two systems, not accuracy: only a person reading the cases can say who is right.
require('dotenv').config();
const { Client } = require('pg');
const config = require('../src/config');

async function main() {
  const hours = Number(process.argv[2]) > 0 ? Number(process.argv[2]) : 24;
  const c = new Client({ connectionString: config.kb.databaseUrl, ssl: config.kb.ssl ? { rejectUnauthorized: false } : undefined });
  await c.connect();
  await c.query('BEGIN READ ONLY');
  const q = async (sql, p = [hours]) => (await c.query(sql, p)).rows;
  const since = "i.at > now() - ($1 || ' hours')::interval";
  const REPLIED = `EXISTS (SELECT 1 FROM bot_conv_messages o WHERE o.chat_key = i.chat_key AND o.dir = 'out' AND o.sender_kind = 'bot' AND ((o.at > i.at AND o.at < i.at + interval '3 minutes') OR o.quoted_id = m.msg_id))`;
  const JOIN = 'FROM bot_conv_insights i JOIN bot_conv_messages m ON m.msg_key = i.msg_key';

  const show = (name, rows) => {
    console.log('\n' + name);
    console.table(rows);
  };
  console.log(`Last ${hours} hours`);
  show('Sender role', await q(`SELECT sender_role, count(*)::int n FROM bot_conv_insights i WHERE ${since} GROUP BY 1 ORDER BY n DESC`));
  show('Audience', await q(`SELECT audience, audience_sure sure, count(*)::int n FROM bot_conv_insights i WHERE ${since} GROUP BY 1,2 ORDER BY n DESC`));
  show('Intent', await q(`SELECT intent, intent_sure sure, intent_source src, count(*)::int n FROM bot_conv_insights i WHERE ${since} GROUP BY 1,2,3 ORDER BY n DESC`));
  show('Confirmations', await q(`SELECT confirmation, answers_pending, count(*)::int n FROM bot_conv_insights i WHERE ${since} AND confirmation IS NOT NULL GROUP BY 1,2 ORDER BY n DESC`));
  show('Would it answer, against what the bot did', await q(`SELECT needs_response engine, ${REPLIED} bot_replied, count(*)::int n ${JOIN} WHERE ${since} GROUP BY 1,2 ORDER BY 1,2`));
  show('Bot replied, engine would stay silent: possible unnecessary replies', await q(`SELECT to_char(i.at,'DD Mon HH24:MI') at, right(i.chat_key,6) chat, i.sender_role who, left(m.text,50) said, i.reasons->>'response' why ${JOIN} WHERE ${since} AND i.needs_response = 'no' AND ${REPLIED} ORDER BY i.at DESC LIMIT 15`));
  show('Bot silent, engine would answer: possible missed messages', await q(`SELECT to_char(i.at,'DD Mon HH24:MI') at, right(i.chat_key,6) chat, i.sender_role who, left(m.text,50) said, i.intent ${JOIN} WHERE ${since} AND i.needs_response = 'yes' AND NOT ${REPLIED} ORDER BY i.at DESC LIMIT 15`));
  show('Tasks: what each message was placed as', await q(`SELECT l.decision, count(*)::int n FROM bot_conv_task_links l JOIN bot_conv_messages m ON m.msg_key = l.msg_key JOIN bot_conv_insights i ON i.msg_key = l.msg_key WHERE ${since} GROUP BY 1 ORDER BY n DESC`));
  show('Tasks by kind', await q(`SELECT kind, stage, count(*)::int n FROM bot_conv_tasks i WHERE i.last_at > now() - ($1 || ' hours')::interval GROUP BY 1,2 ORDER BY n DESC LIMIT 15`));
  show('Would ask which task', await q(`SELECT to_char(i.at,'DD Mon HH24:MI') at, right(i.chat_key,6) chat, left(m.text,50) said, jsonb_array_length(l.candidates) could_be ${JOIN} JOIN bot_conv_task_links l ON l.msg_key = i.msg_key WHERE ${since} AND l.decision = 'ask' ORDER BY i.at DESC LIMIT 15`));
  if ((await q("SELECT to_regclass('bot_customer_memory') AS t", []))[0].t) {
    show('Memory', await q(`SELECT kind, status, count(*)::int facts, count(DISTINCT customer_id)::int customers, sum(evidence_count)::int mentions FROM bot_customer_memory i WHERE i.last_at > now() - ($1 || ' hours')::interval GROUP BY 1,2 ORDER BY 1,2`));
  }
  if ((await q("SELECT to_regclass('bot_part_searches') AS t", []))[0].t) {
    show('Part search', await q(`SELECT search_case, COALESCE(verdict, 'no reply naming a part') verdict, count(*)::int n FROM bot_part_searches i WHERE i.at > now() - ($1 || ' hours')::interval GROUP BY 1,2 ORDER BY 1,3 DESC`));
    show('Exact parts with other revisions', await q(`SELECT count(*)::int asked, count(*) FILTER (WHERE jsonb_array_length(result->'sameFamily') > 0)::int with_revisions FROM bot_part_searches i WHERE search_case = 'exact_in_stock' AND i.at > now() - ($1 || ' hours')::interval`));
  }
  if ((await q("SELECT to_regclass('bot_handover_events') AS t", []))[0].t) {
    show('Handover', await q(`SELECT event, state_from, state_to, count(*)::int n FROM bot_handover_events i WHERE i.at > now() - ($1 || ' hours')::interval GROUP BY 1,2,3 ORDER BY 4 DESC`));
    show('The bot spoke while a person was on it', await q(`SELECT event, COALESCE(detail->>'ourReference','false') our_reference, count(*)::int n FROM bot_handover_events i WHERE event IN ('bot_spoke_during_handover','bot_answered_handled') AND i.at > now() - ($1 || ' hours')::interval GROUP BY 1,2 ORDER BY 3 DESC`));
    show('Waiting on a person now', await q(`SELECT state, count(*)::int conversations, sum(jsonb_array_length(pending))::int messages, min(since) oldest FROM bot_handover_states WHERE state <> 'bot' AND jsonb_array_length(pending) > 0 GROUP BY 1`, []));
  }
  if ((await q("SELECT to_regclass('bot_order_checks') AS t", []))[0].t) {
    show('Order questions', await q(`SELECT result, COALESCE(verdict, 'no reply naming a stage') verdict, count(*)::int n FROM bot_order_checks i WHERE kind = 'asked' AND i.at > now() - ($1 || ' hours')::interval GROUP BY 1,2 ORDER BY 3 DESC`));
    show('What the bot said happened, against the portal', await q(`SELECT result said, verdict, count(*)::int n FROM bot_order_checks i WHERE kind = 'claim' AND i.at > now() - ($1 || ' hours')::interval GROUP BY 1,2 ORDER BY 3 DESC`));
  }
  if ((await q("SELECT to_regclass('bot_loss_events') AS t", []))[0].t) {
    show('Loss billing, what really happened', await q(`SELECT event, count(*)::int n FROM bot_loss_events i WHERE i.at > now() - ($1 || ' hours')::interval GROUP BY 1 ORDER BY 2 DESC`));
    show('Loss words in a customer chat (must be 0)', await q(`SELECT count(*)::int n FROM bot_loss_events i WHERE event = 'disclosure' AND i.at > now() - ($1 || ' hours')::interval`));
  }
  if ((await q("SELECT to_regclass('bot_doc_links') AS t", []))[0].t) {
    show('SO and bill PDFs', await q(`SELECT doc_type, COALESCE(verdict, '-') verdict, count(*)::int n, count(message_id)::int with_id FROM bot_doc_links i WHERE i.at > now() - ($1 || ' hours')::interval GROUP BY 1,2 ORDER BY 1,3 DESC`));
    show('Why a bill would not reply', await q(`SELECT plan->>'why' why, count(*)::int n FROM bot_doc_links i WHERE verdict IN ('fallback','duplicate') AND i.at > now() - ($1 || ' hours')::interval GROUP BY 1 ORDER BY 2 DESC`));
  }
  show('Captions read as a confirmation (must be 0)', await q(`SELECT count(*)::int n ${JOIN} WHERE ${since} AND m.is_caption AND i.confirmation IN ('yes','no')`));
  await c.query('ROLLBACK');
  await c.end();
}

main().then(() => process.exit(0)).catch((e) => {
  console.error('Report failed:', e.message);
  process.exit(1);
});
