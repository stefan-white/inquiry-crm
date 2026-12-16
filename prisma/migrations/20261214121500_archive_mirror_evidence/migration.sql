CREATE TABLE `archive_mirror_evidence` (
  `personal_id` BIGINT UNSIGNED NOT NULL,
  `managed_id` BIGINT UNSIGNED NOT NULL,
  `binding_digest` CHAR(64) NOT NULL,
  `source_digest` CHAR(64) NOT NULL,
  `verified_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`personal_id`, `managed_id`, `binding_digest`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
