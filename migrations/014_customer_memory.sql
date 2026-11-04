-- 014_customer_memory — Module 4, Customer Memory (founder, 3 Nov).
--
-- What a verified customer has asked for, across chats and days, with the messages it rests on.
-- New tables only. customer_id is the portal's account id: never a name. core/convo writes here only
-- when CONVERSATION_MEMORY is "shadow"; nothing the bot says or does reads it. The vectors are filled
-- only when CONVERSATION_MEMORY_EMBED is on. core/convo also runs this the first time it is needed.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS bot_customer_memory (
  id              BIGSERIAL   PRIMARY KEY,
  customer_id     BIGINT      NOT NULL,
  kind            TEXT        NOT NULL,          -- vehicle | part_enquired | part_named
  key             TEXT        NOT NULL,
  value           JSONB       NOT NULL DEFAULT '{}',
  evidence_count  INTEGER     NOT NULL DEFAULT 1,
  first_at        TIMESTAMPTZ NOT NULL,
  last_at         TIMESTAMPTZ NOT NULL,
  sources         JSONB       NOT NULL DEFAULT '[]', -- [{ msgId, chat, by, at }], the newest few
  status          TEXT        NOT NULL DEFAULT 'active', -- active | corrected
  corrected_by    TEXT,
  corrected_at    TIMESTAMPTZ,
  correction_note TEXT,
  UNIQUE (customer_id, kind, key)
);
CREATE INDEX IF NOT EXISTS bot_customer_memory_customer ON bot_customer_memory (customer_id, kind, last_at DESC);

CREATE TABLE IF NOT EXISTS bot_customer_discussions (
  thread_id   BIGINT      PRIMARY KEY,
  customer_id BIGINT      NOT NULL,
  last_at     TIMESTAMPTZ NOT NULL,
  summary     TEXT        NOT NULL,
  embedding   vector(768) NOT NULL,
  indexed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bot_customer_discussions_customer ON bot_customer_discussions (customer_id);
