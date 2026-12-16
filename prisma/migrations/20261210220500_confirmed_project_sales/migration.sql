CREATE TABLE `procurement_project_sales` (
  `project_id` BIGINT UNSIGNED NOT NULL,
  `source` VARCHAR(24) NOT NULL,
  `reference` VARCHAR(500) NOT NULL,
  `concluded_at` DATETIME(3) NOT NULL,
  `confirmed_by` BIGINT UNSIGNED NOT NULL,
  `confirmed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`project_id`),
  CONSTRAINT `fk_procurement_sale_project` FOREIGN KEY (`project_id`) REFERENCES `procurement_projects` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
