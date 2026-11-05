-- 019_doc_links: Module 9 in shadow. Each SO and bill PDF the bot sent, with its message id, and how a bill would link back to its SO. Additive; nothing the bot does reads it.

CREATE TABLE IF NOT EXISTS bot_doc_links (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  msg_key     TEXT        NOT NULL UNIQUE,
  chat_key    TEXT        NOT NULL,
  message_id  TEXT,
  doc_type    TEXT        NOT NULL,
  order_id    TEXT        NOT NULL,
  so_name     TEXT,
  invoice_no  TEXT,
  delivery    TEXT,
  at          TIMESTAMPTZ NOT NULL,
  verdict     TEXT,
  plan        JSONB
);
CREATE INDEX IF NOT EXISTS bot_doc_links_chat_order_idx ON bot_doc_links (chat_key, order_id);
CREATE INDEX IF NOT EXISTS bot_doc_links_at_idx ON bot_doc_links (at DESC);
