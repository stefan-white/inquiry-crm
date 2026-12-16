ALTER TABLE `mail_messages`
  ADD COLUMN `normalized_subject` VARCHAR(255) NULL AFTER `subject`;

CREATE INDEX `idx_mail_msg_normalized_subject`
  ON `mail_messages` (`normalized_subject`);

ALTER TABLE `mail_rule_reviews`
  ADD COLUMN `has_lead_value` TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER `can_trigger_ai`;

CREATE INDEX `idx_mail_rule_review_has_lead_value`
  ON `mail_rule_reviews` (`has_lead_value`);
