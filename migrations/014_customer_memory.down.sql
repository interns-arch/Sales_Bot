-- 014_customer_memory down: only these tables. Nothing the bot does reads them. The vector extension stays: other tables use it.

DROP TABLE IF EXISTS bot_customer_discussions;
DROP TABLE IF EXISTS bot_customer_memory;
