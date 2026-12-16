ALTER TABLE `sales_matter_activities`
  ADD COLUMN `delivery_evidence_key` CHAR(64) NULL,
  ADD COLUMN `delivery_file` VARCHAR(255) NULL,
  ADD UNIQUE INDEX `uk_matter_delivery_evidence` (`matter_id`, `delivery_evidence_key`);

ALTER TABLE `sales_matter_actions`
  ADD COLUMN `opened_at` DATETIME(3) NULL;
