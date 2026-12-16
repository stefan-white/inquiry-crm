CREATE TABLE `followup_dispositions` (
  `owner_id` BIGINT UNSIGNED NOT NULL,
  `inquiry_hash` CHAR(64) NOT NULL,
  `inquiry_key` TEXT NOT NULL,
  `inquiry_day` DATE NOT NULL,
  `action` VARCHAR(24) NOT NULL,
  `note` VARCHAR(500) NOT NULL,
  `revision` INTEGER UNSIGNED NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`owner_id`, `inquiry_hash`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
