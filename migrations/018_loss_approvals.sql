-- 018_loss_approvals: Module 8 in shadow. What the private approval workflow would do for each order below cost, beside what really happened, and any loss words in a customer's chat. Additive; nothing the bot does reads it. Holds cost figures: never for a customer.

CREATE TABLE IF NOT EXISTS bot_loss_cases (
  order_id      TEXT        PRIMARY KEY,
  customer      TEXT,
  chat_id       TEXT,
  signature     TEXT        NOT NULL,
  state         TEXT        NOT NULL,
  loss          JSONB       NOT NULL DEFAULT '{}',
  approval      JSONB,
  live          JSONB       NOT NULL DEFAULT '{}',
  proposed      JSONB       NOT NULL DEFAULT '{}',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bot_loss_cases_state_idx ON bot_loss_cases (state);

CREATE TABLE IF NOT EXISTS bot_loss_events (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dedupe_key  TEXT        NOT NULL UNIQUE,
  order_id    TEXT,
  chat_key    TEXT,
  at          TIMESTAMPTZ NOT NULL,
  event       TEXT        NOT NULL,
  actor       TEXT,
  detail      JSONB       NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS bot_loss_events_at_idx ON bot_loss_events (at DESC);
CREATE INDEX IF NOT EXISTS bot_loss_events_order_idx ON bot_loss_events (order_id);
