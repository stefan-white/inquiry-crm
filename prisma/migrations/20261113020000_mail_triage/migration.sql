CREATE TABLE mail_triage (
 message_id BIGINT UNSIGNED PRIMARY KEY, account_id BIGINT UNSIGNED NOT NULL,
 user_id BIGINT UNSIGNED NOT NULL, generation INT UNSIGNED NOT NULL,
 kind VARCHAR(16) NOT NULL, peer VARCHAR(255) NOT NULL, thread_key CHAR(64) NOT NULL,
 occurred_at DATETIME(3) NOT NULL, reason VARCHAR(100) NOT NULL,
 KEY idx_triage_box(user_id,account_id,generation,kind)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
