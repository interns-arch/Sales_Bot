-- 005_poc_numbers — a customer's secondary (POC) numbers, kept on the dashboard.
--
-- Founder, 5 Oct: "one customer has multiple number to order the part and bot
-- recognize all number in that customer as customer secondary number", and
-- "POC secondary number not stored on database make it store the secondary
-- database". One row per secondary number; the account it belongs to is the
-- dealer portal's account id. A number belongs to one customer only.
--
-- core/pocBook creates this table itself when it is missing (CREATE TABLE IF
-- NOT EXISTS), so a deploy needs no manual step; this file is the record of it.

CREATE TABLE IF NOT EXISTS bot_poc_numbers (
  phone         text PRIMARY KEY,          -- 91XXXXXXXXXX
  account_id    bigint NOT NULL,           -- dealer portal account id
  account_name  text,
  account_phone text,                      -- the account's own (main) mobile
  branch_id     integer,
  gst_no        text,
  label         text,                      -- who it is: "Ramesh — shop manager"
  added_at      timestamptz NOT NULL DEFAULT now(),
  added_by      text
);
CREATE INDEX IF NOT EXISTS bot_poc_numbers_account ON bot_poc_numbers (account_id);
