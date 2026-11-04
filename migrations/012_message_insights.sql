-- 012_message_insights — Module 2, Message Intelligence (founder, 3 Nov).
--
-- What the engine would decide about each incoming message, to be compared with what the bot did.
-- A new table only. core/convo writes here only when CONVERSATION_INTELLIGENCE is "shadow"; nothing
-- the bot says or does reads it. core/convo also runs this the first time it is needed.

CREATE TABLE IF NOT EXISTS bot_conv_insights (
  msg_key         TEXT        PRIMARY KEY,
  chat_key        TEXT        NOT NULL,
  thread_id       BIGINT,
  at              TIMESTAMPTZ NOT NULL,
  sender_role     TEXT        NOT NULL,       -- admin | sales_head | agent | accounts | staff | customer | unknown
  role_source     TEXT,
  audience        TEXT        NOT NULL,       -- bot | customer | employee | person | group | unknown
  audience_target TEXT,
  audience_sure   BOOLEAN     NOT NULL DEFAULT FALSE,
  intent          TEXT        NOT NULL,
  intent_sure     BOOLEAN     NOT NULL DEFAULT FALSE,
  intent_source   TEXT        NOT NULL DEFAULT 'rules',
  attachment      TEXT,
  continuation    TEXT,
  confirmation    TEXT,                       -- yes | no | ambiguous | null
  answers_pending BOOLEAN     NOT NULL DEFAULT FALSE,
  answers_msg_id  TEXT,
  needs_response  TEXT        NOT NULL,       -- yes | no | clarify
  reasons         JSONB       NOT NULL DEFAULT '{}',
  version         INTEGER     NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS bot_conv_insights_at ON bot_conv_insights (at);
CREATE INDEX IF NOT EXISTS bot_conv_insights_chat ON bot_conv_insights (chat_key, at);
