CREATE TABLE `first_contact_customer_deadlines` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `task_id` BIGINT UNSIGNED NOT NULL,
  `deadline_at` DATETIME(3) NOT NULL,
  `evidence` VARCHAR(500) NOT NULL,
  `recorded_by` BIGINT UNSIGNED NOT NULL,
  `recorded_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `idx_customer_deadline_task` (`task_id`, `id`),
  CONSTRAINT `fk_customer_deadline_task` FOREIGN KEY (`task_id`) REFERENCES `first_contact_tasks` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
