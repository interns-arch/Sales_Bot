-- 009_slang — the words agents and customers use, taught by Shubham Maurya,
-- found by MEANING (founder, 10 Oct: "bot which learn slang or local word use
-- rag and vector db so he know the context of that word").
--
-- A word the bot did not understand is asked of Shubham (core/learning); his
-- answer is kept here with the sentences it was used in. Every message is
-- embedded and the nearest rows are put in front of the agent — so "pakka bil
-- bhejo" finds "pakka bill" = GST invoice, spelled differently, in a sentence
-- nobody wrote before. DATA_DIR/learning/slang.json is the readable copy, and
-- what is used when this database cannot be reached.
--
-- core/learning also runs this (CREATE … IF NOT EXISTS) the first time it is
-- needed, so the table exists without waiting for `npm run migrate`.

CREATE TABLE IF NOT EXISTS bot_slang (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  term          TEXT        NOT NULL,
  norm_term     TEXT        NOT NULL UNIQUE,
  meaning       TEXT        NOT NULL,
  -- The messages it was used in: the context that is embedded with it.
  examples      TEXT[]      NOT NULL DEFAULT '{}',
  taught_by     TEXT,
  embedding     vector(768),
  uses          INTEGER     NOT NULL DEFAULT 0,
  last_used_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS bot_slang_embedding_idx ON bot_slang USING hnsw (embedding vector_cosine_ops);
