-- 013_conversation_tasks — Module 3, Context Builder and Task Management (founder, 3 Nov).
--
-- Each enquiry, order or payment in a conversation, and which task each message belongs to. New
-- tables only. core/convo writes here only when CONVERSATION_TASKS is "shadow"; nothing the bot says
-- or does reads them. core/convo also runs this the first time it is needed.

CREATE TABLE IF NOT EXISTS bot_conv_tasks (
  id            BIGSERIAL   PRIMARY KEY,
  chat_key      TEXT        NOT NULL,
  thread_id     BIGINT,
  customer_id   BIGINT,
  owner_phone   TEXT,
  kind          TEXT        NOT NULL,          -- part_enquiry | multi_part | quotation | photo | payment | complaint | approval
  subject       TEXT,
  noun          TEXT,                          -- the thing named, in the catalogue's words
  vehicle       TEXT,
  parts         JSONB       NOT NULL DEFAULT '[]',
  ref           TEXT,                          -- PAY-..., for a decision on one of our numbers
  stage         TEXT,                          -- what WE SAID (draft_said, punched_said...), not what the portal holds
  order_ref     TEXT,                          -- the order number we said
  status        TEXT        NOT NULL DEFAULT 'open',
  created_at    TIMESTAMPTZ NOT NULL,
  last_at       TIMESTAMPTZ NOT NULL,
  message_count INTEGER     NOT NULL DEFAULT 0,
  facts         JSONB       NOT NULL DEFAULT '[]', -- [{ text, msgId, by, at }]
  asked         JSONB                              -- our last question on it, not yet answered
);
CREATE INDEX IF NOT EXISTS bot_conv_tasks_chat ON bot_conv_tasks (chat_key, last_at DESC);
CREATE INDEX IF NOT EXISTS bot_conv_tasks_customer ON bot_conv_tasks (customer_id, last_at DESC);
CREATE INDEX IF NOT EXISTS bot_conv_tasks_ref ON bot_conv_tasks (chat_key, ref);

CREATE TABLE IF NOT EXISTS bot_conv_task_links (
  msg_key    TEXT        PRIMARY KEY,
  task_id    BIGINT      REFERENCES bot_conv_tasks (id) ON DELETE SET NULL,
  chat_key   TEXT        NOT NULL,
  at         TIMESTAMPTZ NOT NULL,
  decision   TEXT        NOT NULL,             -- attach | new | ask | none
  how        TEXT,
  candidates JSONB       NOT NULL DEFAULT '[]' -- the tasks it could be, when asked
);
CREATE INDEX IF NOT EXISTS bot_conv_task_links_task ON bot_conv_task_links (task_id);
CREATE INDEX IF NOT EXISTS bot_conv_task_links_chat ON bot_conv_task_links (chat_key, at);
