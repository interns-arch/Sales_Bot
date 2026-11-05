-- 016_handover down: only these tables. Nothing the bot does reads them.

DROP TABLE IF EXISTS bot_handover_events;
DROP TABLE IF EXISTS bot_handover_states;
