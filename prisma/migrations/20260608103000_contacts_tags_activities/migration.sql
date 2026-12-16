CREATE TABLE `customer_contacts` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `customer_id` BIGINT UNSIGNED NOT NULL,
  `user_id` BIGINT UNSIGNED NOT NULL,
  `name` VARCHAR(128) NOT NULL,
  `email` VARCHAR(128) NULL,
  `phone` VARCHAR(64) NULL,
  `whatsapp` VARCHAR(64) NULL,
  `position` VARCHAR(128) NULL,
  `department` VARCHAR(128) NULL,
  `decision_role` VARCHAR(64) NULL,
  `work_status` VARCHAR(64) NULL,
  `is_primary` TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `last_followup_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  `deleted_at` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  INDEX `idx_customer_contact_customer_id` (`customer_id`),
  INDEX `idx_customer_contact_user_id` (`user_id`),
  INDEX `idx_customer_contact_email` (`email`),
  INDEX `idx_customer_contact_primary` (`is_primary`),
  INDEX `idx_customer_contact_deleted_at` (`deleted_at`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `tags` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` BIGINT UNSIGNED NOT NULL,
  `name` VARCHAR(64) NOT NULL,
  `color` VARCHAR(16) NOT NULL DEFAULT '#422874',
  `scope` VARCHAR(32) NOT NULL DEFAULT 'customer',
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  `deleted_at` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uk_tag_user_scope_name` (`user_id`, `scope`, `name`),
  INDEX `idx_tag_user_id` (`user_id`),
  INDEX `idx_tag_scope` (`scope`),
  INDEX `idx_tag_deleted_at` (`deleted_at`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `customer_tags` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `customer_id` BIGINT UNSIGNED NOT NULL,
  `tag_id` BIGINT UNSIGNED NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uk_customer_tag` (`customer_id`, `tag_id`),
  INDEX `idx_customer_tag_customer_id` (`customer_id`),
  INDEX `idx_customer_tag_tag_id` (`tag_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `customer_activities` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` BIGINT UNSIGNED NOT NULL,
  `customer_id` BIGINT UNSIGNED NOT NULL,
  `contact_id` BIGINT UNSIGNED NULL,
  `activity_type` VARCHAR(32) NOT NULL,
  `title` VARCHAR(255) NOT NULL,
  `content` TEXT NULL,
  `related_type` VARCHAR(32) NULL,
  `related_id` BIGINT UNSIGNED NULL,
  `occurred_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `idx_customer_activity_user_time` (`user_id`, `occurred_at`),
  INDEX `idx_customer_activity_customer_time` (`customer_id`, `occurred_at`),
  INDEX `idx_customer_activity_contact_id` (`contact_id`),
  INDEX `idx_customer_activity_type` (`activity_type`),
  INDEX `idx_customer_activity_related` (`related_type`, `related_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `customer_contacts` (
  `customer_id`,
  `user_id`,
  `name`,
  `email`,
  `phone`,
  `whatsapp`,
  `is_primary`,
  `last_followup_at`,
  `created_at`,
  `updated_at`
)
SELECT
  c.`id`,
  c.`user_id`,
  COALESCE(NULLIF(c.`contact_name`, ''), NULLIF(c.`customer_name`, ''), NULLIF(c.`email`, ''), NULLIF(c.`phone`, ''), '主联系人'),
  NULLIF(c.`email`, ''),
  NULLIF(c.`phone`, ''),
  NULLIF(c.`whatsapp`, ''),
  1,
  c.`last_followup_at`,
  c.`created_at`,
  c.`updated_at`
FROM `customers` c
WHERE c.`deleted_at` IS NULL
  AND (
    NULLIF(c.`contact_name`, '') IS NOT NULL
    OR NULLIF(c.`email`, '') IS NOT NULL
    OR NULLIF(c.`phone`, '') IS NOT NULL
    OR NULLIF(c.`whatsapp`, '') IS NOT NULL
  )
  AND NOT EXISTS (
    SELECT 1
    FROM `customer_contacts` cc
    WHERE cc.`customer_id` = c.`id`
      AND cc.`user_id` = c.`user_id`
      AND cc.`is_primary` = 1
      AND cc.`deleted_at` IS NULL
  );

INSERT INTO `customer_activities` (
  `user_id`,
  `customer_id`,
  `activity_type`,
  `title`,
  `content`,
  `related_type`,
  `related_id`,
  `occurred_at`,
  `created_at`
)
SELECT
  f.`user_id`,
  f.`customer_id`,
  'followup',
  CONCAT('客户跟进', IFNULL(CONCAT(' · ', NULLIF(f.`followup_method`, '')), '')),
  NULLIF(CONCAT_WS('\n', NULLIF(f.`content`, ''), NULLIF(f.`customer_feedback`, ''), NULLIF(f.`remark`, '')), ''),
  'followup',
  f.`id`,
  f.`followup_at`,
  f.`created_at`
FROM `followup_records` f
JOIN `customers` c ON c.`id` = f.`customer_id` AND c.`deleted_at` IS NULL
WHERE f.`deleted_at` IS NULL
  AND NOT EXISTS (
    SELECT 1
    FROM `customer_activities` ca
    WHERE ca.`related_type` = 'followup'
      AND ca.`related_id` = f.`id`
  );

INSERT INTO `customer_activities` (
  `user_id`,
  `customer_id`,
  `activity_type`,
  `title`,
  `content`,
  `related_type`,
  `related_id`,
  `occurred_at`,
  `created_at`
)
SELECT
  m.`user_id`,
  m.`customer_id`,
  'mail',
  COALESCE(NULLIF(m.`subject`, ''), '邮件往来'),
  LEFT(COALESCE(NULLIF(m.`text_content`, ''), m.`from_address`), 1000),
  'mail',
  m.`id`,
  m.`received_at`,
  m.`created_at`
FROM `mail_messages` m
JOIN `customers` c ON c.`id` = m.`customer_id` AND c.`deleted_at` IS NULL
WHERE m.`deleted_at` IS NULL
  AND m.`customer_id` IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM `customer_activities` ca
    WHERE ca.`related_type` = 'mail'
      AND ca.`related_id` = m.`id`
  );

INSERT INTO `customer_activities` (
  `user_id`,
  `customer_id`,
  `activity_type`,
  `title`,
  `content`,
  `related_type`,
  `related_id`,
  `occurred_at`,
  `created_at`
)
SELECT
  a.`user_id`,
  a.`customer_id`,
  'ai',
  'AI 客户分析',
  NULLIF(CONCAT_WS('\n', NULLIF(a.`core_reason`, ''), NULLIF(a.`suggested_action`, ''), NULLIF(a.`followup_direction`, '')), ''),
  'ai',
  a.`id`,
  a.`created_at`,
  a.`created_at`
FROM `ai_analysis_records` a
JOIN `customers` c ON c.`id` = a.`customer_id` AND c.`deleted_at` IS NULL
WHERE a.`deleted_at` IS NULL
  AND NOT EXISTS (
    SELECT 1
    FROM `customer_activities` ca
    WHERE ca.`related_type` = 'ai'
      AND ca.`related_id` = a.`id`
  );
