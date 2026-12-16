CREATE TABLE `inquiry_ai_queue` (
  `user_id` BIGINT UNSIGNED NOT NULL,
  `prompt_version` VARCHAR(32) NOT NULL,
  `seal` CHAR(64) NOT NULL,
  `mkey` CHAR(64) NOT NULL,
  `account_id` BIGINT UNSIGNED NOT NULL,
  `generation` INT UNSIGNED NOT NULL,
  `source` VARCHAR(16) NOT NULL,
  `source_id` BIGINT UNSIGNED NOT NULL,
  `occurred_at` DATETIME(3) NOT NULL,
  `attempts` TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `last_attempt_at` DATETIME(3) NULL,
  `failure` VARCHAR(24) NULL,
  INDEX `idx_inquiry_queue_time` (`user_id`, `occurred_at`, `source_id`),
  PRIMARY KEY (`user_id`, `prompt_version`, `seal`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
