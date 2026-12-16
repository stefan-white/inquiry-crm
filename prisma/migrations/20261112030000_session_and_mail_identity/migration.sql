ALTER TABLE users ADD COLUMN session_version INT UNSIGNED NOT NULL DEFAULT 0;
-- NULL means the previous generation is unknown: rescan once before trusting the old UID.
ALTER TABLE mail_accounts ADD COLUMN uid_validity BIGINT UNSIGNED NULL,
  ADD COLUMN connection_version INT UNSIGNED NOT NULL DEFAULT 0;
ALTER TABLE mail_messages DROP INDEX uk_message_id,
  ADD UNIQUE INDEX uk_mail_account_message (account_id, message_id);
