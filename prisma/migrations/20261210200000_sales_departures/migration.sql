ALTER TABLE `operator_forward_receipts`
  ADD COLUMN `customer_id` BIGINT UNSIGNED NULL,
  ADD INDEX `idx_operator_forward_customer` (`customer_id`, `occurred_at`);

CREATE TABLE `sales_departures` (
  `user_id` BIGINT UNSIGNED NOT NULL,
  `effective_at` DATETIME(3) NOT NULL,
  `recorded_by` BIGINT UNSIGNED NOT NULL,
  `recorded_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`user_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `sales_departure_customers` (
  `user_id` BIGINT UNSIGNED NOT NULL,
  `customer_id` BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (`user_id`, `customer_id`),
  CONSTRAINT `fk_departure_customer_scope` FOREIGN KEY (`user_id`) REFERENCES `sales_departures` (`user_id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
