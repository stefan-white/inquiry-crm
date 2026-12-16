ALTER TABLE `operator_forward_receipts`
  ADD COLUMN `matter_id` BIGINT UNSIGNED NULL,
  ADD INDEX `idx_operator_forward_matter` (`matter_id`);
