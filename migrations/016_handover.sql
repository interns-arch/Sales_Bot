-- 016_handover: Module 6 in shadow. Who is handling each conversation, what waits for them, and what the bot would do when they stop. Additive; nothing the bot does reads it.

CREATE TABLE IF NOT EXISTS bot_handover_states (
  scope_key     TEXT        PRIMARY KEY,
  chat_key      TEXT        NOT NULL,
  thread_id     BIGINT,
  state         TEXT        NOT NULL,
  person        TEXT,
  since         TIMESTAMPTZ,
  last_at       TIMESTAMPTZ,
  pending       JSONB       NOT NULL DEFAULT '[]',
  replied_to    JSONB       NOT NULL DEFAULT '[]',
  staff_replies JSONB       NOT NULL DEFAULT '[]',
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bot_handover_states_chat_idx ON bot_handover_states (chat_key);

CREATE TABLE IF NOT EXISTS bot_handover_events (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  scope_key   TEXT        NOT NULL,
  chat_key    TEXT        NOT NULL,
  msg_key     TEXT        NOT NULL,
  at          TIMESTAMPTZ NOT NULL,
  event       TEXT        NOT NULL,
  state_from  TEXT        NOT NULL,
  state_to    TEXT        NOT NULL,
  detail      JSONB       NOT NULL DEFAULT '{}',
  UNIQUE (msg_key, event)
);
CREATE INDEX IF NOT EXISTS bot_handover_events_at_idx ON bot_handover_events (at DESC);
