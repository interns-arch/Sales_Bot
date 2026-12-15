-- 022_inventory_intelligence down: only the inv_* tables, children first.
-- Nothing outside src/core/inventoryIntelligence reads them.

DROP TABLE IF EXISTS inv_evaluations;
DROP TABLE IF EXISTS inv_decisions;
DROP TABLE IF EXISTS inv_recommendations;
DROP TABLE IF EXISTS inv_forecasts;
DROP TABLE IF EXISTS inv_part_classes;
DROP TABLE IF EXISTS inv_runs;
DROP TABLE IF EXISTS inv_policies;
DROP TABLE IF EXISTS inv_purchase_lines;
DROP TABLE IF EXISTS inv_stock_snapshots;
DROP TABLE IF EXISTS inv_demand_buckets;
DROP TABLE IF EXISTS inv_demand_links;
DROP TABLE IF EXISTS inv_demand_events;
DROP TABLE IF EXISTS inv_part_aliases;
DROP TABLE IF EXISTS inv_parts;
