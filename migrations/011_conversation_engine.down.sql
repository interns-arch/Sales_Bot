-- 011_conversation_engine down: only the engine's own tables. Nothing the bot does reads them yet.

DROP TABLE IF EXISTS bot_conv_messages;
DROP TABLE IF EXISTS bot_conv_threads;
