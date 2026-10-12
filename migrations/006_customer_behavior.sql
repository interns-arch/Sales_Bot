-- 006_customer_behavior — objective customer-behaviour events (core/behavior).
--
-- Founder, 7 Oct: remember useful, observable patterns per customer — language,
-- text / photo / voice, parts and brands bought, quantities, price / stock /
-- discount asks, alternatives taken or turned down, hand-offs to a person.
-- Only events that happened; the profile is counted from them on read.
--
-- core/behavior/events creates this table itself when it is missing, so a
-- deploy needs no manual step; this file is the record of it.

CREATE TABLE IF NOT EXISTS bot_customer_events (
  id          bigserial PRIMARY KEY,
  phone       text,                       -- 91XXXXXXXXXX, never a staff number
  account_id  bigint,                     -- dealer portal account id, when known
  type        text        NOT NULL,       -- message | part_enquiry | order_placed | ...
  chat_id     text,
  data        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bot_customer_events_phone   ON bot_customer_events (phone, at DESC);
CREATE INDEX IF NOT EXISTS bot_customer_events_account ON bot_customer_events (account_id, at DESC);
