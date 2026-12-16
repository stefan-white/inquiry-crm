CREATE TABLE `first_contact_mail_supplements` (
    `archive_id` BIGINT UNSIGNED NOT NULL,
    `task_id` BIGINT UNSIGNED NOT NULL,

    PRIMARY KEY (`archive_id`),
    INDEX `idx_first_contact_supplement_task` (`task_id`),
    CONSTRAINT `fk_first_contact_supplement_task`
        FOREIGN KEY (`task_id`) REFERENCES `first_contact_tasks` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
