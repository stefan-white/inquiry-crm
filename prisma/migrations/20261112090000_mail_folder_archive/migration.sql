CREATE TABLE mail_folder_messages (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, user_id BIGINT UNSIGNED NOT NULL, account_id BIGINT UNSIGNED NOT NULL,
 connection_version INT UNSIGNED NOT NULL, folder_key CHAR(64) NOT NULL, folder VARCHAR(512) NOT NULL, kind VARCHAR(16) NOT NULL,
 validity BIGINT UNSIGNED NOT NULL, uid INT UNSIGNED NOT NULL, message_id VARCHAR(512) NOT NULL, subject TEXT NOT NULL,
 sender VARCHAR(255) NOT NULL, recipients JSON NOT NULL, occurred_at DATETIME(3) NOT NULL, text LONGTEXT NOT NULL, html LONGTEXT NOT NULL,
 UNIQUE KEY uk_folder_uid (account_id,connection_version,folder_key,validity,uid), KEY idx_archive_browse(user_id,account_id,kind,occurred_at)
) DEFAULT CHARSET=utf8mb4;
