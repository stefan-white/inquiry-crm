ALTER TABLE `first_contact_mail_supplements`
    ADD COLUMN `confirmed_at` DATETIME(3) NULL,
    ADD COLUMN `evidence` VARCHAR(500) NULL;
