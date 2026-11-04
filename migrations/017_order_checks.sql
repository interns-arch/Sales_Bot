-- 017_order_checks: Module 7 in shadow. What the portal says of an order when asked, and each time the bot says one was punched, booked or billed. Additive; nothing the bot does reads it.

CREATE TABLE IF NOT EXISTS bot_order_checks (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  msg_key      TEXT        NOT NULL,
  chat_key     TEXT        NOT NULL,
  customer_id  BIGINT,
  at           TIMESTAMPTZ NOT NULL,
  kind         TEXT        NOT NULL,
  ref          TEXT,
  reader       TEXT,
  result       TEXT        NOT NULL,
  orders       JSONB       NOT NULL DEFAULT '[]',
  proposed     TEXT,
  said         TEXT,
  verdict      TEXT,
  answered_at  TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (msg_key, kind)
);
CREATE INDEX IF NOT EXISTS bot_order_checks_open_idx ON bot_order_checks (chat_key, at DESC) WHERE verdict IS NULL;
CREATE INDEX IF NOT EXISTS bot_order_checks_at_idx ON bot_order_checks (at DESC);
