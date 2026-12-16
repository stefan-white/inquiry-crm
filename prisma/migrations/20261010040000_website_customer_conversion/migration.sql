CREATE TABLE `website_lead_conversions` (
 `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
 `source_id` BIGINT UNSIGNED NOT NULL,
 `lead_id` BIGINT UNSIGNED NOT NULL,
 `operator_id` BIGINT UNSIGNED NOT NULL,
 `operation_key` VARCHAR(160) NOT NULL,
 `payload_hash` CHAR(64) NOT NULL,
 `qualification_version` INTEGER UNSIGNED NOT NULL,
 `mode` VARCHAR(16) NOT NULL,
 `customer_id` BIGINT UNSIGNED NOT NULL,
 `customer_name` VARCHAR(128) NOT NULL,
 `confirmed_input` JSON NOT NULL,
 `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY (`id`),
 UNIQUE KEY `uk_website_conversion_source` (`source_id`),
 UNIQUE KEY `uk_website_conversion_lead` (`lead_id`),
 UNIQUE KEY `uk_website_conversion_operation` (`operator_id`,`operation_key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
