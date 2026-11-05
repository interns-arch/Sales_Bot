-- 013_conversation_tasks down: only these tables. Nothing the bot does reads them.

DROP TABLE IF EXISTS bot_conv_task_links;
DROP TABLE IF EXISTS bot_conv_tasks;
