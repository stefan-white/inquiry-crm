ALTER TABLE `mail_messages`
    ADD COLUMN `delivery_at` DATETIME(3) NULL,
    ADD COLUMN `date_header` VARCHAR(255) NULL,
    ADD COLUMN `attachment_count` INT UNSIGNED NULL,
    ADD COLUMN `source_archive_generation` INT UNSIGNED NULL;

ALTER TABLE `mail_folder_messages`
    ADD COLUMN `mailbox_at` DATETIME(3) NULL,
    ADD COLUMN `date_header` VARCHAR(255) NULL,
    ADD COLUMN `attachment_count` INT UNSIGNED NULL;
