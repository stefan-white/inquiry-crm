-- Old and imported receipts have no retry date. Never enqueue historical assignments.
ALTER TABLE `operator_forward_receipts`
  ADD COLUMN `retry_at` DATETIME(3) NULL,
  ADD COLUMN `retry_count` TINYINT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN `forward_digest` CHAR(64) NULL,
  ADD INDEX `idx_operator_forward_retry` (`account_id`,`generation`,`retry_at`,`archive_id`);
