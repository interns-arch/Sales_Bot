-- 022_inventory_intelligence: tables for the advisory stock-planning engine
-- (docs/inventory-intelligence). Additive only: new inv_* tables, nothing
-- existing is altered or read-locked.
--
-- NOT applied by any deploy or by the bot at boot. On the live database the
-- _migrations table is out of step (only 001–004 recorded), so `npm run
-- migrate` there would try 005–021 again. Apply this file alone, by hand,
-- only with the founder's go-ahead.
--
-- Money columns (cost) are confidential: only super-admin routes read them.
-- Nothing here is invented: a column with no source stays NULL, and every
-- derived row carries where its numbers came from.

-- M1: one row per part, keyed on the canonical part key (upper-case letters
-- and digits of the part number — the same key monthTrend and inquiries use).
CREATE TABLE IF NOT EXISTS inv_parts (
  part_key      TEXT        PRIMARY KEY,
  part_no       TEXT        NOT NULL,          -- as last seen, for display
  name          TEXT,
  brand         TEXT,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inv_parts_brand_idx ON inv_parts (brand);

-- M1: another spelling of a part number that means the same part
-- (supersession, supplier number). Phrases stay in bot_part_aliases.
CREATE TABLE IF NOT EXISTS inv_part_aliases (
  alias_key   TEXT        PRIMARY KEY,
  part_key    TEXT        NOT NULL REFERENCES inv_parts (part_key),
  source      TEXT        NOT NULL,             -- 'manual', 'portal', 'supersession'
  note        TEXT,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (alias_key <> part_key)
);
CREATE INDEX IF NOT EXISTS inv_part_aliases_part_idx ON inv_part_aliases (part_key);

-- M2: immutable demand events. idem_key makes every writer safe to repeat.
CREATE TABLE IF NOT EXISTS inv_demand_events (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idem_key     TEXT        NOT NULL UNIQUE,
  event_type   TEXT        NOT NULL CHECK (event_type IN
                 ('enquiry', 'enquiry_answered', 'so_confirmed', 'so_cancelled', 'so_fulfilled', 'stockout')),
  source       TEXT        NOT NULL,            -- 'bot', 'portal', 'backfill'
  source_id    TEXT,                            -- bot order id, portal SO, enquiry id
  part_key     TEXT        NOT NULL,
  customer_ref TEXT,                            -- account id / chat key, never a name
  qty          NUMERIC(12,2) NOT NULL CHECK (qty >= 0),
  qty_known    BOOLEAN     NOT NULL DEFAULT true, -- false when the customer gave no qty
  outcome      TEXT,                            -- enquiry: 'available', 'partial', 'na', 'ordered', 'declined'
  warehouse    TEXT,
  attrs        JSONB       NOT NULL DEFAULT '{}'::jsonb,
  occurred_at  TIMESTAMPTZ NOT NULL,
  recorded_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inv_demand_events_part_idx ON inv_demand_events (part_key, occurred_at);
CREATE INDEX IF NOT EXISTS inv_demand_events_type_idx ON inv_demand_events (event_type, occurred_at);
CREATE INDEX IF NOT EXISTS inv_demand_events_cust_idx ON inv_demand_events (customer_ref, part_key, occurred_at);

-- M3: enquiry ↔ sales order links, with the evidence behind each.
CREATE TABLE IF NOT EXISTS inv_demand_links (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enquiry_id  BIGINT      NOT NULL REFERENCES inv_demand_events (id),
  so_id       BIGINT      NOT NULL REFERENCES inv_demand_events (id),
  linked_qty  NUMERIC(12,2) NOT NULL CHECK (linked_qty >= 0),
  method      TEXT        NOT NULL CHECK (method IN ('session', 'order_id', 'evidence')),
  score       NUMERIC(5,4) NOT NULL CHECK (score >= 0 AND score <= 1),
  status      TEXT        NOT NULL DEFAULT 'auto' CHECK (status IN ('auto', 'review', 'confirmed', 'rejected')),
  evidence    JSONB       NOT NULL DEFAULT '{}'::jsonb,
  decided_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (enquiry_id, so_id)
);
CREATE INDEX IF NOT EXISTS inv_demand_links_so_idx ON inv_demand_links (so_id);

-- M7: weekly demand per part. Derived and rebuilt from events, never edited
-- (core/inventoryIntelligence/history.js; rules in docs/inventory-intelligence).
--   so_qty          confirmed SO qty minus what was cancelled, in the confirm week
--   cancelled       SO qty cancelled (by confirm week)
--   fulfilled       NULL until a per-line fulfilment source exists
--   qualified_lost  short enquiries with no SO from the same customer for the
--                   part within the window, capped at the shortfall
--   lost_pending    short enquiries still inside the window (may yet convert)
--   unconverted     enquiries that had stock and were not ordered — pipeline, NOT demand
--   demand          so_qty + qualified_lost: the forecasting series
CREATE TABLE IF NOT EXISTS inv_demand_buckets (
  part_key        TEXT        NOT NULL,
  week            DATE        NOT NULL,          -- Monday, Asia/Kolkata
  enquired        NUMERIC(12,2) NOT NULL DEFAULT 0,
  so_qty          NUMERIC(12,2) NOT NULL DEFAULT 0,
  cancelled       NUMERIC(12,2) NOT NULL DEFAULT 0,
  fulfilled       NUMERIC(12,2),
  qualified_lost  NUMERIC(12,2) NOT NULL DEFAULT 0,
  lost_pending    NUMERIC(12,2) NOT NULL DEFAULT 0,
  unconverted     NUMERIC(12,2) NOT NULL DEFAULT 0,
  demand          NUMERIC(12,2) NOT NULL DEFAULT 0,
  enquiries_n     INT         NOT NULL DEFAULT 0,
  orders_n        INT         NOT NULL DEFAULT 0,
  customers_n     INT         NOT NULL DEFAULT 0,
  built_run_id    BIGINT,
  PRIMARY KEY (part_key, week)
);

-- M4: stock on hand per part per warehouse per day (history starts the day
-- this is switched on; there is no older source).
CREATE TABLE IF NOT EXISTS inv_stock_snapshots (
  part_key     TEXT        NOT NULL,
  warehouse    TEXT        NOT NULL,
  day          DATE        NOT NULL,
  on_hand      NUMERIC(12,2) NOT NULL,
  reserved     NUMERIC(12,2),                   -- NULL = unknown, never 0 by default
  mrp          NUMERIC(12,2),
  source       TEXT        NOT NULL,            -- 'stock_csv', 'portal_live'
  captured_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (part_key, warehouse, day)
);

-- M5: purchase lines as the portal reports them.
--   source 'portal_incoming': one row per PO × consignment × part, from the
--     incoming-shipments list (dispatched / received / damaged / remaining qty
--     per part, supplier, ETA). The portal gives no receipt DATE, so
--     received_at is the day received_qty was first SEEN above 0
--     (received_at_source 'observed'); a line already received when first
--     seen has received_at NULL and received_at_source 'before_tracking'.
--   source 'portal_part_status': partStatus.purchase_orders (qty and date, no
--     PO number — po_no is 'date:<po_date>', consignment_no '').
CREATE TABLE IF NOT EXISTS inv_purchase_lines (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source              TEXT        NOT NULL,
  po_no               TEXT        NOT NULL,
  consignment_no      TEXT        NOT NULL DEFAULT '',
  part_key            TEXT        NOT NULL,
  supplier            TEXT,                      -- internal only, never to customers
  qty                 NUMERIC(12,2),             -- ordered (part_status) or dispatched (incoming)
  po_date             DATE,
  eta                 DATE,
  eta_source          TEXT,                      -- 'portal', 'policy', NULL
  status              TEXT,
  received_qty        NUMERIC(12,2),
  damaged_qty         NUMERIC(12,2),
  remaining_qty       NUMERIC(12,2),
  received_at         DATE,
  received_at_source  TEXT,                      -- 'observed', 'before_tracking', NULL
  unit_cost           NUMERIC(12,2),             -- confidential
  raw                 JSONB       NOT NULL DEFAULT '{}'::jsonb,
  first_seen_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  seen_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source, po_no, consignment_no, part_key)
);
CREATE INDEX IF NOT EXISTS inv_purchase_lines_part_idx ON inv_purchase_lines (part_key, po_date);

-- Policies: versioned, entered by staff. scope = 'global', 'class:A', 'brand:X', 'part:KEY'.
CREATE TABLE IF NOT EXISTS inv_policies (
  scope       TEXT        NOT NULL,
  key         TEXT        NOT NULL,             -- 'service_level', 'review_days', 'moq', 'pack_size', 'unit_cost', 'lead_days' …
  version     INT         NOT NULL,
  value       JSONB       NOT NULL,
  note        TEXT,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, key, version)
);

-- M20: every job run, so each recommendation can be traced to its inputs.
CREATE TABLE IF NOT EXISTS inv_runs (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind        TEXT        NOT NULL,
  status      TEXT        NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'failed', 'partial')),
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  input_hash  TEXT,
  counts      JSONB       NOT NULL DEFAULT '{}'::jsonb,
  error       TEXT,
  version     TEXT                                   -- code sha
);
CREATE INDEX IF NOT EXISTS inv_runs_kind_idx ON inv_runs (kind, started_at DESC);

-- M8: ABC / XYZ / demand pattern per run per part. Append-only.
-- abc on demand × MRP (no approved cost basis yet); 'unpriced' when no MRP is
-- known, 'N' when no demand. xyz / pattern 'insufficient' with too little history.
CREATE TABLE IF NOT EXISTS inv_part_classes (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id         BIGINT      NOT NULL REFERENCES inv_runs (id),
  part_key       TEXT        NOT NULL,
  abc            TEXT        NOT NULL,          -- 'A','B','C','N','unpriced'
  xyz            TEXT        NOT NULL,          -- 'X','Y','Z','insufficient','none'
  pattern        TEXT        NOT NULL,          -- 'smooth','erratic','intermittent','lumpy','insufficient','none'
  weeks          INT         NOT NULL,
  nonzero_weeks  INT         NOT NULL,
  total_demand   NUMERIC(14,2) NOT NULL,
  mean_week      NUMERIC(14,4),
  cv             NUMERIC(10,4),
  adi            NUMERIC(10,4),
  cv2            NUMERIC(10,4),
  mrp            NUMERIC(12,2),
  value          NUMERIC(16,2),
  value_share    NUMERIC(8,6),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (run_id, part_key)
);
CREATE INDEX IF NOT EXISTS inv_part_classes_part_idx ON inv_part_classes (part_key, created_at DESC);

-- M9: forecasts per run per part. Append-only. params holds the test window,
-- the pattern and every candidate tried with its score.
CREATE TABLE IF NOT EXISTS inv_forecasts (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id      BIGINT      NOT NULL REFERENCES inv_runs (id),
  part_key    TEXT        NOT NULL,
  method      TEXT        NOT NULL,
  params      JSONB       NOT NULL DEFAULT '{}'::jsonb,
  per_week    NUMERIC(12,4),
  mae         NUMERIC(12,4),
  wape        NUMERIC(8,4),
  bias        NUMERIC(12,4),
  rmse        NUMERIC(12,4),                    -- one-step error spread on the test weeks (M12)
  weeks       INT,
  confidence  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (run_id, part_key)
);

-- M19: recommendations per run per part. Advisory only; never a purchase order.
CREATE TABLE IF NOT EXISTS inv_recommendations (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id      BIGINT      NOT NULL REFERENCES inv_runs (id),
  part_key    TEXT        NOT NULL,
  action      TEXT        NOT NULL,             -- 'order', 'watch', 'hold', 'reduce', 'insufficient_data'
  rec_qty     NUMERIC(12,2),
  numbers     JSONB       NOT NULL DEFAULT '{}'::jsonb,  -- every figure with its working
  reasons     JSONB       NOT NULL DEFAULT '[]'::jsonb,
  warnings    JSONB       NOT NULL DEFAULT '[]'::jsonb,
  inputs      JSONB       NOT NULL DEFAULT '{}'::jsonb,
  confidence  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (run_id, part_key)
);
CREATE INDEX IF NOT EXISTS inv_recommendations_part_idx ON inv_recommendations (part_key, created_at DESC);

-- A person's decision on a recommendation. Append-only.
CREATE TABLE IF NOT EXISTS inv_decisions (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  recommendation_id BIGINT      NOT NULL REFERENCES inv_recommendations (id),
  decision          TEXT        NOT NULL CHECK (decision IN ('accepted', 'rejected', 'modified')),
  qty               NUMERIC(12,2),
  reason            TEXT,
  decided_by        TEXT        NOT NULL,
  decided_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inv_decisions_rec_idx ON inv_decisions (recommendation_id);

-- M24: forecast against what happened. Append-only.
CREATE TABLE IF NOT EXISTS inv_evaluations (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  forecast_id BIGINT      NOT NULL REFERENCES inv_forecasts (id),
  part_key    TEXT        NOT NULL,
  period_from DATE        NOT NULL,
  period_to   DATE        NOT NULL,
  forecast    NUMERIC(12,4) NOT NULL,
  actual      NUMERIC(12,4) NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (forecast_id, period_from)
);
