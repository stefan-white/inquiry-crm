ALTER TABLE `sales_matters`
  MODIFY `customer_id` BIGINT UNSIGNED NULL,
  ADD COLUMN `intake_key` CHAR(64) NULL,
  ADD COLUMN `counterparty` VARCHAR(140) NULL,
  ADD COLUMN `contact_email` VARCHAR(128) NULL,
  ADD COLUMN `legacy_task_id` BIGINT UNSIGNED NULL,
  ADD COLUMN `legacy_follow_activity_id` BIGINT UNSIGNED NULL,
  ADD UNIQUE INDEX `sales_matters_intake_key_key` (`intake_key`),
  ADD UNIQUE INDEX `sales_matters_legacy_task_id_key` (`legacy_task_id`),
  ADD CONSTRAINT `sales_matters_legacy_task_id_fkey` FOREIGN KEY (`legacy_task_id`) REFERENCES `first_contact_tasks` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
