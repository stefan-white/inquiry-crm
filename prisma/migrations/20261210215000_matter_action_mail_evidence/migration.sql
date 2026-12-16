ALTER TABLE `sales_matter_actions`
  ADD COLUMN `mail_evidence_key` CHAR(64) NULL,
  ADD UNIQUE INDEX `uk_matter_action_mail_evidence` (`matter_id`, `mail_evidence_key`);
