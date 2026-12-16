CREATE TABLE collection_plans (
 account_id BIGINT UNSIGNED PRIMARY KEY, user_id BIGINT UNSIGNED NOT NULL, enabled BOOLEAN NOT NULL DEFAULT FALSE,
 enabled_at DATETIME(3) NOT NULL, next_run_at DATETIME(3) NOT NULL, claim CHAR(36),
 result VARCHAR(20) NOT NULL DEFAULT 'waiting', failures INT UNSIGNED NOT NULL DEFAULT 0,
 last_run_at DATETIME(3), last_handled INT UNSIGNED NOT NULL DEFAULT 0, last_job_id BIGINT UNSIGNED,
 connection_version INT UNSIGNED NOT NULL, inbox_after BIGINT UNSIGNED NOT NULL DEFAULT 0,
 sent_folder VARCHAR(255), sent_validity BIGINT UNSIGNED, sent_after INT UNSIGNED NOT NULL DEFAULT 0, sent_status VARCHAR(20) NOT NULL DEFAULT 'waiting', replay_at DATETIME(3) NOT NULL,
 INDEX idx_collection_due (enabled,next_run_at,account_id)
) DEFAULT CHARSET=utf8mb4;
CREATE TABLE collection_heartbeats (name VARCHAR(32) PRIMARY KEY, seen_at DATETIME(3) NOT NULL) DEFAULT CHARSET=utf8mb4;
CREATE TABLE inquiry_touches (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, lead_id BIGINT UNSIGNED NOT NULL, actor_id BIGINT UNSIGNED NOT NULL,
 note VARCHAR(500) NOT NULL, next_at DATETIME(3), created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 INDEX idx_inquiry_touch_latest (lead_id,id)
) DEFAULT CHARSET=utf8mb4;
ALTER TABLE customer_activities ADD COLUMN mail_key CHAR(64) NULL, ADD UNIQUE INDEX uk_activity_mail_key (mail_key);
