-- 023_inventory_costs: purchase costs and the profit check (Inventory
-- Intelligence M18). Additive only; needs 022 first.
--
-- NOT applied by any deploy or by the bot at boot. Apply by hand, after 022,
-- only with the founder's go-ahead (same reason as 022: _migrations is out of
-- step on the live database).
--
-- CONFIDENTIAL: purchase cost, margin and order value. Only Super Admin routes
-- read these tables; staff tools, the staff PDF and customer paths never do.
-- Cost source (founder, 7 Dec): the portal's own purchase cost (base_price),
-- taken from the priced checks the bot already makes — no extra portal call.
-- A cost a person enters is the inv_policies key 'unit_cost' and wins.

-- One row per part per day per source: the cost the portal answered that day
-- (qty-weighted over its allocations). History kept; the newest is used.
CREATE TABLE IF NOT EXISTS inv_part_costs (
  part_key     TEXT          NOT NULL,
  source       TEXT          NOT NULL CHECK (source IN ('portal_base_price')),
  day          DATE          NOT NULL,
  unit_cost    NUMERIC(12,2) NOT NULL CHECK (unit_cost > 0),
  seen_n       INT           NOT NULL DEFAULT 1,
  observed_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  PRIMARY KEY (part_key, source, day)
);

-- M18: the money check of each 'order' recommendation. Append-only per run.
CREATE TABLE IF NOT EXISTS inv_profit (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id            BIGINT      NOT NULL REFERENCES inv_runs (id),
  recommendation_id BIGINT      NOT NULL REFERENCES inv_recommendations (id),
  part_key          TEXT        NOT NULL,
  budget_status     TEXT        NOT NULL CHECK (budget_status IN ('in_budget', 'over_budget', 'no_budget', 'not_costed')),
  numbers           JSONB       NOT NULL DEFAULT '{}'::jsonb,
  flags             JSONB       NOT NULL DEFAULT '[]'::jsonb,
  warnings          JSONB       NOT NULL DEFAULT '[]'::jsonb,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (run_id, recommendation_id)
);
