-- V1.4-3 public sea workflow.
-- Keep existing customers private by default; manual flow writes explicit events.

ALTER TABLE `customers`
  ADD COLUMN `public_sea_status` VARCHAR(16) NOT NULL DEFAULT 'private' AFTER `followup_count`,
  ADD COLUMN `public_sea_pool_id` BIGINT UNSIGNED NULL AFTER `public_sea_status`,
  ADD COLUMN `public_sea_reason` VARCHAR(255) NULL AFTER `public_sea_pool_id`,
  ADD COLUMN `public_sea_at` DATETIME(3) NULL AFTER `public_sea_reason`;

CREATE INDEX `idx_customer_public_sea_status` ON `customers`(`public_sea_status`);
CREATE INDEX `idx_customer_public_sea_pool_id` ON `customers`(`public_sea_pool_id`);
CREATE INDEX `idx_customer_public_sea_at` ON `customers`(`public_sea_at`);

CREATE TABLE `public_sea_pools` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(128) NOT NULL,
  `description` VARCHAR(255) NULL,
  `status` TINYINT UNSIGNED NOT NULL DEFAULT 1,
  `created_by` BIGINT UNSIGNED NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  `deleted_at` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  INDEX `idx_public_sea_pool_status` (`status`),
  INDEX `idx_public_sea_pool_created_by` (`created_by`),
  INDEX `idx_public_sea_pool_deleted_at` (`deleted_at`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `public_sea_rules` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `pool_id` BIGINT UNSIGNED NULL,
  `name` VARCHAR(128) NOT NULL,
  `rule_type` VARCHAR(32) NOT NULL DEFAULT 'manual',
  `days` INT UNSIGNED NULL,
  `enabled` TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  `deleted_at` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  INDEX `idx_public_sea_rule_pool_id` (`pool_id`),
  INDEX `idx_public_sea_rule_type` (`rule_type`),
  INDEX `idx_public_sea_rule_enabled` (`enabled`),
  INDEX `idx_public_sea_rule_deleted_at` (`deleted_at`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `customer_public_sea_events` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `customer_id` BIGINT UNSIGNED NOT NULL,
  `pool_id` BIGINT UNSIGNED NULL,
  `actor_id` BIGINT UNSIGNED NOT NULL,
  `from_owner_id` BIGINT UNSIGNED NULL,
  `to_owner_id` BIGINT UNSIGNED NULL,
  `event_type` VARCHAR(32) NOT NULL,
  `reason` VARCHAR(255) NULL,
  `remark` TEXT NULL,
  `occurred_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `idx_public_sea_event_customer_time` (`customer_id`, `occurred_at`),
  INDEX `idx_public_sea_event_pool_id` (`pool_id`),
  INDEX `idx_public_sea_event_actor_id` (`actor_id`),
  INDEX `idx_public_sea_event_from_owner_id` (`from_owner_id`),
  INDEX `idx_public_sea_event_to_owner_id` (`to_owner_id`),
  INDEX `idx_public_sea_event_type` (`event_type`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `public_sea_pools` (`name`, `description`, `status`)
VALUES ('默认公海池', 'V1.4 本地默认公海池，用于人工放入、领取和分配。', 1);

INSERT INTO `public_sea_rules` (`pool_id`, `name`, `rule_type`, `days`, `enabled`)
SELECT `id`, '线索客户 7 天未跟进提醒', 'lead_no_followup', 7, 0
FROM `public_sea_pools`
WHERE `name` = '默认公海池'
ORDER BY `id`
LIMIT 1;

INSERT INTO `public_sea_rules` (`pool_id`, `name`, `rule_type`, `days`, `enabled`)
SELECT `id`, '意向客户 15 天未跟进提醒', 'intent_no_followup', 15, 0
FROM `public_sea_pools`
WHERE `name` = '默认公海池'
ORDER BY `id`
LIMIT 1;

INSERT INTO `public_sea_rules` (`pool_id`, `name`, `rule_type`, `days`, `enabled`)
SELECT `id`, '成交前 30 天未跟进提醒', 'active_no_followup', 30, 0
FROM `public_sea_pools`
WHERE `name` = '默认公海池'
ORDER BY `id`
LIMIT 1;
