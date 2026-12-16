CREATE TABLE `feishu_customer_bindings` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `instance` VARCHAR(64) NOT NULL,
  `customer_key` VARCHAR(128) NOT NULL,
  `customer_id` BIGINT UNSIGNED NOT NULL,
  `actor_user_id` BIGINT UNSIGNED NOT NULL,
  `workflow_status` VARCHAR(32) NOT NULL DEFAULT 'awaiting_acceptance',
  `accepted_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_feishu_customer_key` (`instance`, `customer_key`),
  KEY `idx_feishu_binding_customer` (`customer_id`),
  KEY `idx_feishu_binding_actor_status` (`actor_user_id`, `workflow_status`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `feishu_workflow_operations` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `instance` VARCHAR(64) NOT NULL,
  `operation_key` VARCHAR(160) NOT NULL,
  `payload_hash` CHAR(64) NOT NULL,
  `action` VARCHAR(32) NOT NULL,
  `actor_user_id` BIGINT UNSIGNED NOT NULL,
  `customer_id` BIGINT UNSIGNED NOT NULL,
  `result` JSON NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_feishu_workflow_operation` (`instance`, `operation_key`),
  KEY `idx_feishu_operation_customer_time` (`customer_id`, `created_at`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
