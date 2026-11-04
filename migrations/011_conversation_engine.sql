-- 011_conversation_engine — Module 1, Global Conversation Engine (founder, 3 Nov).
--
-- Who said what, when, in which conversation and in answer to which message, for
-- 1:1 chats and groups alike. New tables only: bot_chat_messages (the dashboard's
-- history) is not touched. core/convo writes here only when CONVERSATION_ENGINE is
-- "shadow" or "on"; nothing the bot says or does reads it yet.
--
-- core/convo also runs this (CREATE ... IF NOT EXISTS) the first time it is needed.

CREATE TABLE IF NOT EXISTS bot_conv_threads (
  id            BIGSERIAL   PRIMARY KEY,
  chat_key      TEXT        NOT NULL,          -- g:<group digits> or c:<phone digits>
  chat_type     TEXT        NOT NULL,          -- group | individual
  customer_id   BIGINT,                        -- the portal's account, when known
  customer_name TEXT,
  owner_phone   TEXT,                          -- who started it; null for a notice from us
  owner_name    TEXT,
  status        TEXT        NOT NULL DEFAULT 'open',
  started_at    TIMESTAMPTZ NOT NULL,
  last_at       TIMESTAMPTZ NOT NULL,
  message_count INTEGER     NOT NULL DEFAULT 0,
  summary       TEXT        NOT NULL DEFAULT '',
  parts         JSONB       NOT NULL DEFAULT '[]',  -- [{ partNo, msgId, by, at }]
  unresolved    JSONB       NOT NULL DEFAULT '[]',  -- [{ msgId, by, at, text }] waiting for an answer
  pending_bot   JSONB,                              -- { msgId, at, text } our question, not yet answered
  participants  JSONB       NOT NULL DEFAULT '{}'   -- phone -> { name, kind }
);
CREATE INDEX IF NOT EXISTS bot_conv_threads_chat ON bot_conv_threads (chat_key, last_at DESC);
CREATE INDEX IF NOT EXISTS bot_conv_threads_customer ON bot_conv_threads (customer_id, last_at DESC);

CREATE TABLE IF NOT EXISTS bot_conv_messages (
  msg_key       TEXT        PRIMARY KEY,       -- the same message always has the same key
  msg_id        TEXT,                          -- WhatsApp's id, when there is one
  chat_key      TEXT        NOT NULL,
  chat_type     TEXT        NOT NULL,
  group_id      TEXT,
  customer_id   BIGINT,
  thread_id     BIGINT      REFERENCES bot_conv_threads (id) ON DELETE SET NULL,
  at            TIMESTAMPTZ NOT NULL,
  dir           TEXT        NOT NULL,          -- in | out
  sender_phone  TEXT,
  sender_name   TEXT,
  sender_kind   TEXT        NOT NULL,          -- customer | staff | bot | admin
  kind          TEXT        NOT NULL,          -- text | image | voice | document | video | ...
  text          TEXT        NOT NULL DEFAULT '',
  is_caption    BOOLEAN     NOT NULL DEFAULT FALSE, -- the words were on a photo or file
  quoted_id     TEXT,
  mentions      JSONB       NOT NULL DEFAULT '[]',
  delivery      TEXT                             -- out only: sent | failed
);
CREATE INDEX IF NOT EXISTS bot_conv_messages_chat ON bot_conv_messages (chat_key, at);
CREATE INDEX IF NOT EXISTS bot_conv_messages_thread ON bot_conv_messages (thread_id, at);
CREATE INDEX IF NOT EXISTS bot_conv_messages_id ON bot_conv_messages (chat_key, msg_id);
