-- 020_decisions: one decision per message (Step 9), beside what the bot did, and a message waiting for our person. Additive.

CREATE TABLE IF NOT EXISTS bot_conv_decisions (
  msg_key     TEXT        PRIMARY KEY,
  chat_key    TEXT        NOT NULL,
  thread_id   BIGINT,
  at          TIMESTAMPTZ NOT NULL,
  sender_role TEXT,
  action      TEXT        NOT NULL,
  sure        BOOLEAN     NOT NULL DEFAULT FALSE,
  why         TEXT,
  facts       JSONB       NOT NULL DEFAULT '{}',
  bot_spoke_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS bot_conv_decisions_chat_idx ON bot_conv_decisions (chat_key, at DESC);

CREATE TABLE IF NOT EXISTS bot_conv_held (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  msg_id      TEXT        NOT NULL UNIQUE,
  chat_key    TEXT        NOT NULL,
  group_id    TEXT        NOT NULL,
  phone       TEXT,
  name        TEXT,
  body        TEXT        NOT NULL DEFAULT '',
  why         TEXT,
  at          TIMESTAMPTZ NOT NULL,
  done_at     TIMESTAMPTZ,
  outcome     TEXT
);
CREATE INDEX IF NOT EXISTS bot_conv_held_open_idx ON bot_conv_held (at) WHERE done_at IS NULL;
