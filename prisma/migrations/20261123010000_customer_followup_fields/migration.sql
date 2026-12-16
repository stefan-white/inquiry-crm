ALTER TABLE `customers`
  ADD COLUMN `followup_status` VARCHAR(16) NULL,
  ADD COLUMN `next_action` VARCHAR(255) NULL;
