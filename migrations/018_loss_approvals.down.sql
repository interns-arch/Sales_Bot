-- 018_loss_approvals down: only these tables. Nothing the bot does reads them.

DROP TABLE IF EXISTS bot_loss_events;
DROP TABLE IF EXISTS bot_loss_cases;
