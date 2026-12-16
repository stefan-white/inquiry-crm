ALTER TABLE `sales_matter_activities`
  ADD COLUMN `mail_feedback_key` CHAR(64) NULL,
  ADD COLUMN `feedback_delivery_key` CHAR(64) NULL,
  ADD UNIQUE INDEX `uk_matter_feedback_evidence` (`matter_id`, `mail_feedback_key`);
