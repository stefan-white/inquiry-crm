ALTER TABLE `sales_matter_activities`
  ADD COLUMN `previous_customer_id` BIGINT UNSIGNED NULL,
  ADD COLUMN `next_customer_id` BIGINT UNSIGNED NULL;
