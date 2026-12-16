-- A password rotation invalidates running connections, but does not replace the historical mailbox.
ALTER TABLE mail_accounts ADD COLUMN archive_generation INT UNSIGNED NOT NULL DEFAULT 0;
UPDATE mail_accounts SET archive_generation = connection_version WHERE connection_version <> 0;
