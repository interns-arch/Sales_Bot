-- 015_part_search: Module 5 in shadow. What the rules would have shown for each part asked, and what the bot did show. Additive; nothing the bot does reads it.

CREATE TABLE IF NOT EXISTS bot_part_searches (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  msg_key       TEXT        NOT NULL,
  chat_key      TEXT        NOT NULL,
  customer_id   BIGINT,
  at            TIMESTAMPTZ NOT NULL,
  sender        TEXT,
  asked         TEXT        NOT NULL,
  search_case   TEXT        NOT NULL,
  result        JSONB       NOT NULL DEFAULT '{}',
  proposed      TEXT,
  exact_policy  TEXT        NOT NULL,
  bot_shown     JSONB,
  verdict       TEXT,
  answered_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (msg_key, asked)
);
CREATE INDEX IF NOT EXISTS bot_part_searches_open_idx ON bot_part_searches (chat_key, at DESC) WHERE verdict IS NULL;
CREATE INDEX IF NOT EXISTS bot_part_searches_at_idx ON bot_part_searches (at DESC);
