ALTER TABLE `customers`
  ADD COLUMN `owner_id` BIGINT UNSIGNED NULL AFTER `user_id`,
  ADD COLUMN `whatsapp` VARCHAR(64) NULL AFTER `phone`,
  ADD COLUMN `website` VARCHAR(255) NULL AFTER `whatsapp`,
  ADD COLUMN `customer_source` VARCHAR(64) NULL AFTER `source_channel`,
  ADD COLUMN `level` VARCHAR(16) NULL AFTER `status`,
  ADD COLUMN `category` VARCHAR(64) NULL AFTER `level`,
  ADD COLUMN `last_activity_at` DATETIME(3) NULL AFTER `last_ai_analysis_at`,
  ADD COLUMN `activity_summary` VARCHAR(500) NULL AFTER `last_activity_at`,
  ADD COLUMN `followup_count` INTEGER UNSIGNED NOT NULL DEFAULT 0 AFTER `activity_summary`,
  ADD COLUMN `public_sea_due_at` DATETIME(3) NULL AFTER `followup_count`;

CREATE INDEX `idx_owner_id` ON `customers` (`owner_id`);
CREATE INDEX `idx_customer_level` ON `customers` (`level`);
CREATE INDEX `idx_customer_category` ON `customers` (`category`);
CREATE INDEX `idx_customer_source` ON `customers` (`customer_source`);
CREATE INDEX `idx_last_activity_at` ON `customers` (`last_activity_at`);
CREATE INDEX `idx_public_sea_due_at` ON `customers` (`public_sea_due_at`);

UPDATE `customers`
SET
  `owner_id` = `user_id`,
  `customer_source` = COALESCE(`customer_source`, `source_channel`),
  `last_activity_at` = COALESCE(`last_followup_at`, `last_ai_analysis_at`, `created_at`),
  `activity_summary` = CASE
    WHEN `last_followup_at` IS NOT NULL THEN '已有跟进记录'
    WHEN `last_ai_analysis_at` IS NOT NULL THEN '已有智能规则分析'
    ELSE `activity_summary`
  END;

UPDATE `customers` c
SET `followup_count` = (
  SELECT COUNT(*)
  FROM `followup_records` f
  WHERE f.`customer_id` = c.`id`
    AND f.`deleted_at` IS NULL
);
