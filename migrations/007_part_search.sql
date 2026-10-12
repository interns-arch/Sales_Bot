-- 007_part_search — fuzzy part numbers and model-code search on the catalogue index.
--
-- QA review Phase 2 (7 Oct): a part number with a typo anywhere in it is found by
-- trigram similarity, and "68p ka radiator" searches norm_part_no by the model code
-- (^[0-9]{5}M68P) — both use this index. core/parts creates the extension and the
-- index itself on first use (CREATE … IF NOT EXISTS), so a deploy needs no manual
-- step; this file is the record of it.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS bot_parts_norm_trgm_idx ON bot_parts USING gin (norm_part_no gin_trgm_ops);
