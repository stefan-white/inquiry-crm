CREATE TABLE `dossier_handoffs` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `operation_key` CHAR(36) NOT NULL,
  `source_user_id` BIGINT UNSIGNED NOT NULL,
  `dossier_id` VARCHAR(64) NOT NULL,
  `identity_stamp` CHAR(64) NOT NULL,
  `customer_id` BIGINT UNSIGNED NOT NULL,
  `previous_owner_id` BIGINT UNSIGNED NULL,
  `owner_id` BIGINT UNSIGNED NOT NULL,
  `created_customer` BOOLEAN NOT NULL,
  `assigned_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `accepted_at` DATETIME(3) NULL,
  `superseded_at` DATETIME(3) NULL,
  PRIMARY KEY (`id`), UNIQUE KEY `dossier_handoffs_operation_key_key` (`operation_key`),
  KEY `idx_handoff_dossier` (`source_user_id`,`dossier_id`,`id`),
  KEY `idx_handoff_inbox` (`owner_id`,`superseded_at`,`accepted_at`),
  KEY `idx_handoff_customer` (`customer_id`,`superseded_at`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
