-- 021_promises: what the bot said it would confirm, until it is kept. Additive.

CREATE TABLE IF NOT EXISTS bot_conv_promises (
  id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  msg_key   TEXT        NOT NULL UNIQUE,
  chat_key  TEXT        NOT NULL,
  text      TEXT        NOT NULL DEFAULT '',
  at        TIMESTAMPTZ NOT NULL,
  next_at   TIMESTAMPTZ NOT NULL,
  attempts  INT         NOT NULL DEFAULT 0,
  done_at   TIMESTAMPTZ,
  outcome   TEXT
);
CREATE INDEX IF NOT EXISTS bot_conv_promises_due_idx ON bot_conv_promises (next_at) WHERE done_at IS NULL;
CREATE INDEX IF NOT EXISTS bot_conv_promises_chat_idx ON bot_conv_promises (chat_key) WHERE done_at IS NULL;
