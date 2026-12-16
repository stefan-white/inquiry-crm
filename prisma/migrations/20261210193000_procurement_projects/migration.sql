CREATE TABLE `procurement_projects` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `customer_id` BIGINT UNSIGNED NOT NULL,
  `title` VARCHAR(140) NOT NULL,
  `locations` JSON NOT NULL,
  `created_by` BIGINT UNSIGNED NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_project_customer_identity` (`id`,`customer_id`),
  KEY `idx_project_customer` (`customer_id`,`id`),
  CONSTRAINT `fk_procurement_project_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `sales_matters`
  ADD COLUMN `project_id` BIGINT UNSIGNED NULL,
  ADD INDEX `idx_sales_matter_project` (`project_id`,`customer_id`),
  ADD CONSTRAINT `fk_sales_matter_project` FOREIGN KEY (`project_id`,`customer_id`)
    REFERENCES `procurement_projects` (`id`,`customer_id`) ON DELETE RESTRICT ON UPDATE CASCADE;
