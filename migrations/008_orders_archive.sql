-- 008_orders_archive — closed orders older than 30 days, moved out of state.json.
--
-- QA review Phase 4 (8 Oct): every order ever made stayed in state.json (108 were
-- 691 KB of 1.6 MB on 7 Oct), and the whole file is rewritten on every change.
-- core/orderArchive moves closed ones here nightly and creates this table itself
-- when it is missing; this file is the record of it.

CREATE TABLE IF NOT EXISTS bot_orders_archive (
  id          text PRIMARY KEY,
  chat_id     text,
  status      text,
  created_at  timestamptz,
  closed_at   timestamptz,
  data        jsonb NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bot_orders_archive_created ON bot_orders_archive (created_at DESC);
