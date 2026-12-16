CREATE TABLE mail_project_work (
 message_id BIGINT UNSIGNED PRIMARY KEY, user_id BIGINT UNSIGNED NOT NULL, account_id BIGINT UNSIGNED NOT NULL, generation INT UNSIGNED NOT NULL,
 project_key CHAR(64) NOT NULL, lead_id BIGINT UNSIGNED NULL, customer_id BIGINT UNSIGNED NULL, peer VARCHAR(255) NOT NULL,
 title VARCHAR(255) NOT NULL, instruction VARCHAR(1200) NOT NULL, verified BOOLEAN NOT NULL DEFAULT FALSE,
 INDEX idx_mail_work_project(user_id,project_key), INDEX idx_mail_work_lead(lead_id)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
