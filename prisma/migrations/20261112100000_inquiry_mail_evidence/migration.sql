CREATE TABLE inquiry_mail_events (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 user_id BIGINT UNSIGNED NOT NULL, account_id BIGINT UNSIGNED NOT NULL, generation INT UNSIGNED NOT NULL,
 fingerprint CHAR(64) NOT NULL, peer VARCHAR(255) NOT NULL, type VARCHAR(12) NOT NULL, reason VARCHAR(80) NOT NULL,
 subject VARCHAR(500) NOT NULL, occurred_at DATETIME(3) NOT NULL, archive_id BIGINT UNSIGNED NULL,
 UNIQUE KEY uk_inquiry_mail_evidence(account_id,generation,fingerprint),
 KEY idx_inquiry_mail_owner(user_id,account_id,generation)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
