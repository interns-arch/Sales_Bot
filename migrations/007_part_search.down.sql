-- Reverse of 007_part_search. Near-number and model-code searches get slower; nothing is lost.
DROP INDEX IF EXISTS bot_parts_norm_trgm_idx;
