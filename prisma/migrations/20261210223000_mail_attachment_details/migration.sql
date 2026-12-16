ALTER TABLE `mail_messages` ADD COLUMN `attachment_details` JSON NULL;
ALTER TABLE `mail_folder_messages` ADD COLUMN `attachment_details` JSON NULL;
