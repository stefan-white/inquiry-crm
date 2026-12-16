CREATE TABLE `operator_forward_cursors` (
  `account_id` BIGINT UNSIGNED NOT NULL,
  `generation` INT UNSIGNED NOT NULL,
  `activated_at` DATETIME(3) NOT NULL,
  `after_archive_id` BIGINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (`account_id`,`generation`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `operator_forward_receipts` (
  `archive_id` BIGINT UNSIGNED NOT NULL,
  `user_id` BIGINT UNSIGNED NOT NULL,
  `account_id` BIGINT UNSIGNED NOT NULL,
  `generation` INT UNSIGNED NOT NULL,
  `task_id` BIGINT UNSIGNED NULL,
  `request_href` VARCHAR(256) NULL,
  `primary_user_id` BIGINT UNSIGNED NULL,
  `notified_user_ids` JSON NOT NULL,
  `occurred_at` DATETIME(3) NOT NULL,
  `status` VARCHAR(24) NOT NULL,
  PRIMARY KEY (`archive_id`),
  INDEX `idx_operator_forward_owner` (`user_id`,`occurred_at`,`archive_id`),
  INDEX `idx_operator_forward_task` (`task_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
