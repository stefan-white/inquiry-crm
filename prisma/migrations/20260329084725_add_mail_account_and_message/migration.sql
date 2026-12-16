-- CreateTable
CREATE TABLE `mail_accounts` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `user_id` BIGINT UNSIGNED NOT NULL,
    `email` VARCHAR(128) NOT NULL,
    `imap_host` VARCHAR(255) NOT NULL,
    `imap_port` SMALLINT UNSIGNED NOT NULL DEFAULT 993,
    `imap_secure` TINYINT UNSIGNED NOT NULL DEFAULT 1,
    `password` VARCHAR(512) NOT NULL,
    `status` TINYINT UNSIGNED NOT NULL DEFAULT 1,
    `last_sync_at` DATETIME(3) NULL,
    `last_sync_uid` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,

    INDEX `idx_mail_account_user_id`(`user_id`),
    INDEX `idx_mail_account_deleted_at`(`deleted_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `mail_messages` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `user_id` BIGINT UNSIGNED NOT NULL,
    `account_id` BIGINT UNSIGNED NOT NULL,
    `message_id` VARCHAR(512) NOT NULL,
    `uid` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `from_address` VARCHAR(255) NOT NULL,
    `from_name` VARCHAR(255) NULL,
    `to_address` JSON NULL,
    `cc_address` JSON NULL,
    `subject` VARCHAR(1000) NULL,
    `text_content` LONGTEXT NULL,
    `html_content` LONGTEXT NULL,
    `received_at` DATETIME(3) NOT NULL,
    `is_read` TINYINT UNSIGNED NOT NULL DEFAULT 0,
    `customer_id` BIGINT UNSIGNED NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,

    UNIQUE INDEX `uk_message_id`(`message_id`),
    INDEX `idx_mail_msg_user_id`(`user_id`),
    INDEX `idx_mail_msg_account_id`(`account_id`),
    INDEX `idx_mail_msg_from_address`(`from_address`),
    INDEX `idx_mail_msg_customer_id`(`customer_id`),
    INDEX `idx_mail_msg_received_at`(`received_at`),
    INDEX `idx_mail_msg_deleted_at`(`deleted_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
