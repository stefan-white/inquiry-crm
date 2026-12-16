CREATE TABLE `leads` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` BIGINT UNSIGNED NOT NULL,
  `source_type` VARCHAR(32) NOT NULL DEFAULT 'manual',
  `source_id` BIGINT UNSIGNED NULL,
  `lead_no` VARCHAR(32) NOT NULL,
  `title` VARCHAR(255) NOT NULL,
  `company_name` VARCHAR(255) NULL,
  `contact_name` VARCHAR(128) NULL,
  `email` VARCHAR(128) NULL,
  `phone` VARCHAR(64) NULL,
  `country` VARCHAR(64) NULL,
  `interested_product` VARCHAR(255) NULL,
  `score` TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `stage` VARCHAR(16) NOT NULL DEFAULT 'normal',
  `status` VARCHAR(16) NOT NULL DEFAULT 'open',
  `receiver_id` BIGINT UNSIGNED NULL,
  `customer_id` BIGINT UNSIGNED NULL,
  `converted_at` DATETIME(3) NULL,
  `remark` TEXT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  `deleted_at` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uk_lead_no` (`lead_no`),
  UNIQUE INDEX `uk_lead_source` (`user_id`, `source_type`, `source_id`),
  INDEX `idx_lead_user_id` (`user_id`),
  INDEX `idx_lead_stage` (`stage`),
  INDEX `idx_lead_status` (`status`),
  INDEX `idx_lead_receiver_id` (`receiver_id`),
  INDEX `idx_lead_customer_id` (`customer_id`),
  INDEX `idx_lead_source` (`source_type`, `source_id`),
  INDEX `idx_lead_created_at` (`created_at`),
  INDEX `idx_lead_deleted_at` (`deleted_at`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `leads` (
  `user_id`,
  `source_type`,
  `source_id`,
  `lead_no`,
  `title`,
  `company_name`,
  `contact_name`,
  `email`,
  `country`,
  `interested_product`,
  `score`,
  `stage`,
  `status`,
  `receiver_id`,
  `customer_id`,
  `remark`,
  `created_at`,
  `updated_at`
)
SELECT
  m.`user_id`,
  'mail',
  m.`id`,
  CONCAT('LD', DATE_FORMAT(COALESCE(m.`received_at`, m.`created_at`), '%y%m%d'), LPAD(m.`id`, 6, '0')),
  LEFT(COALESCE(NULLIF(m.`subject`, ''), NULLIF(ar.`suggested_customer_name`, ''), NULLIF(m.`from_name`, ''), m.`from_address`, '邮件线索'), 255),
  COALESCE(NULLIF(ar.`suggested_company_name`, ''), NULLIF(c.`company_name`, '')),
  COALESCE(NULLIF(ar.`suggested_contact_name`, ''), NULLIF(m.`from_name`, '')),
  COALESCE(NULLIF(ar.`suggested_email`, ''), NULLIF(m.`from_address`, '')),
  COALESCE(NULLIF(ar.`suggested_country`, ''), NULLIF(c.`country`, '')),
  NULLIF(ar.`suggested_interested_product`, ''),
  LEAST(
    100,
    GREATEST(
      0,
      COALESCE(CAST(ar.`intent_score` AS UNSIGNED), IF(rr.`has_lead_value` = 1, 65, 0))
    )
  ),
  CASE
    WHEN ar.`suggest_convert_customer` = 1 OR CAST(ar.`intent_score` AS DECIMAL(5, 2)) >= 70 OR rr.`has_lead_value` = 1 THEN 'MQL'
    ELSE 'normal'
  END,
  'open',
  m.`user_id`,
  m.`customer_id`,
  NULLIF(CONCAT_WS('\n', NULLIF(rr.`summary`, ''), NULLIF(ar.`mail_summary`, ''), NULLIF(ar.`next_action`, '')), ''),
  COALESCE(m.`received_at`, m.`created_at`),
  CURRENT_TIMESTAMP(3)
FROM `mail_messages` m
LEFT JOIN `mail_rule_reviews` rr ON rr.`message_id` = m.`id`
LEFT JOIN (
  SELECT ar1.*
  FROM `mail_ai_reviews` ar1
  INNER JOIN (
    SELECT `message_id`, MAX(`id`) AS `id`
    FROM `mail_ai_reviews`
    WHERE `status` = 'success'
    GROUP BY `message_id`
  ) latest ON latest.`id` = ar1.`id`
) ar ON ar.`message_id` = m.`id`
LEFT JOIN `customers` c ON c.`id` = m.`customer_id` AND c.`deleted_at` IS NULL
WHERE m.`deleted_at` IS NULL
  AND (
    rr.`has_lead_value` = 1
    OR ar.`suggest_convert_customer` = 1
    OR CAST(ar.`intent_score` AS DECIMAL(5, 2)) >= 70
  )
  AND NOT EXISTS (
    SELECT 1
    FROM `leads` l
    WHERE l.`user_id` = m.`user_id`
      AND l.`source_type` = 'mail'
      AND l.`source_id` = m.`id`
  );
