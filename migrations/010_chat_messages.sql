-- 010_chat_messages — every WhatsApp message in and out, for the dashboard's
-- chat history (founder, 31 Oct: "i want complete history of chat from day one
-- of all customer/agent").
--
-- core/chatLog writes each message here as well as to SHARED_DIR/chats.jsonl;
-- the dashboard reads every chat and its whole history from this table. The
-- history before it existed was put in by scripts/import-chat-history.js.
-- `uniq` is the same for the same message wherever it was read from, so an
-- import run twice adds nothing. `source`: live, file, pc (the PC bot's days),
-- log (a button / template send the chat log did not record, from the daily
-- log, shortened).
--
-- core/chatLog also runs this (CREATE … IF NOT EXISTS) the first time it is
-- needed, so the table exists without waiting for `npm run migrate`.

CREATE TABLE IF NOT EXISTS bot_chat_messages (
  uniq      TEXT        PRIMARY KEY,
  at        TIMESTAMPTZ NOT NULL,
  chat_key  TEXT        NOT NULL,
  dir       TEXT        NOT NULL,
  source    TEXT        NOT NULL DEFAULT 'live',
  e         JSONB       NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_chat_messages_chat ON bot_chat_messages (chat_key, at);
CREATE INDEX IF NOT EXISTS bot_chat_messages_at ON bot_chat_messages (at);
