CREATE TABLE first_contact_tasks (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, source_user_id BIGINT UNSIGNED NOT NULL,
 group_key VARCHAR(70) NOT NULL, anchor_id BIGINT UNSIGNED NOT NULL, peer VARCHAR(255) NOT NULL,
 assignee_id BIGINT UNSIGNED NULL, lane VARCHAR(128) NOT NULL, basis VARCHAR(32) NOT NULL,
 done_at DATETIME(3) NULL, done_by BIGINT UNSIGNED NULL, note VARCHAR(500) NULL,
 UNIQUE KEY uk_first_contact_group(source_user_id,group_key), KEY idx_first_contact_assignee(assignee_id,done_at)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
