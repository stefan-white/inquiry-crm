CREATE TABLE `sales_matters` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `customer_id` BIGINT UNSIGNED NOT NULL,
  `source_lead_id` BIGINT UNSIGNED NULL,
  `title` VARCHAR(140) NOT NULL,
  `summary` VARCHAR(1000) NOT NULL,
  `received_at` DATETIME(3) NOT NULL,
  `assignee_id` BIGINT UNSIGNED NOT NULL,
  `accepted_at` DATETIME(3) NULL,
  `first_contact_at` DATETIME(3) NULL,
  `proposed_id` BIGINT UNSIGNED NULL,
  `transfer_reason` VARCHAR(500) NULL,
  `revision` INT UNSIGNED NOT NULL DEFAULT 0,
  UNIQUE INDEX `sales_matters_source_lead_id_key`(`source_lead_id`),
  INDEX `sales_matters_customer_id_idx`(`customer_id`),
  INDEX `sales_matters_assignee_id_idx`(`assignee_id`),
  INDEX `sales_matters_proposed_id_idx`(`proposed_id`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `sales_matter_activities` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `matter_id` BIGINT UNSIGNED NOT NULL,
  `actor_id` BIGINT UNSIGNED NOT NULL,
  `kind` VARCHAR(24) NOT NULL,
  `occurred_at` DATETIME(3) NOT NULL,
  `recorded_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `channel` VARCHAR(24) NULL,
  `note` VARCHAR(1000) NOT NULL,
  `evidence` VARCHAR(500) NULL,
  INDEX `sales_matter_activities_matter_id_occurred_at_id_idx`(`matter_id`, `occurred_at`, `id`),
  PRIMARY KEY (`id`),
  CONSTRAINT `sales_matter_activities_matter_id_fkey` FOREIGN KEY (`matter_id`) REFERENCES `sales_matters`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `sales_matter_actions` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `matter_id` BIGINT UNSIGNED NOT NULL,
  `responsible_id` BIGINT UNSIGNED NULL,
  `kind` VARCHAR(24) NOT NULL,
  `title` VARCHAR(140) NOT NULL,
  `wait_for` VARCHAR(24) NOT NULL,
  `due_at` DATETIME(3) NOT NULL,
  `original_due_at` DATETIME(3) NOT NULL,
  `commitment_evidence` VARCHAR(500) NULL,
  `completed_by_id` BIGINT UNSIGNED NULL,
  INDEX `sales_matter_actions_matter_id_completed_by_id_due_at_idx`(`matter_id`, `completed_by_id`, `due_at`),
  PRIMARY KEY (`id`),
  CONSTRAINT `sales_matter_actions_matter_id_fkey` FOREIGN KEY (`matter_id`) REFERENCES `sales_matters`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `sales_matter_actions_completed_by_id_fkey` FOREIGN KEY (`completed_by_id`) REFERENCES `sales_matter_activities`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
