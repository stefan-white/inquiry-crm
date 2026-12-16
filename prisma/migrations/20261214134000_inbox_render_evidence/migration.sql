CREATE TABLE `inbox_render_evidence` (
  `wrapped_id` BIGINT UNSIGNED NOT NULL,
  `original_id` BIGINT UNSIGNED NOT NULL,
  `archive_id` BIGINT UNSIGNED NOT NULL,
  `binding_digest` CHAR(64) NOT NULL,
  `source_digest` CHAR(64) NOT NULL,
  `verified_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`wrapped_id`, `original_id`, `archive_id`, `binding_digest`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
