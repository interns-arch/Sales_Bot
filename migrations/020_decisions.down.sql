-- 020_decisions down: only these tables. A held message not yet answered would be lost, so run conv-live.sh off first and let them finish.

DROP TABLE IF EXISTS bot_conv_held;
DROP TABLE IF EXISTS bot_conv_decisions;
