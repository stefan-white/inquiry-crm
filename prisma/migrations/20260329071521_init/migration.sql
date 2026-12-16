-- CreateTable
CREATE TABLE `users` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `username` VARCHAR(64) NOT NULL,
    `password_hash` VARCHAR(255) NOT NULL,
    `email` VARCHAR(128) NOT NULL,
    `nickname` VARCHAR(64) NULL,
    `phone` VARCHAR(32) NULL,
    `avatar_url` VARCHAR(512) NULL,
    `status` TINYINT UNSIGNED NOT NULL DEFAULT 1,
    `role` VARCHAR(16) NOT NULL DEFAULT 'user',
    `last_login_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,

    UNIQUE INDEX `uk_username`(`username`),
    UNIQUE INDEX `uk_email`(`email`),
    INDEX `idx_status`(`status`),
    INDEX `idx_deleted_at`(`deleted_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `customers` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `user_id` BIGINT UNSIGNED NOT NULL,
    `customer_name` VARCHAR(128) NOT NULL,
    `company_name` VARCHAR(255) NULL,
    `contact_name` VARCHAR(128) NULL,
    `email` VARCHAR(128) NULL,
    `phone` VARCHAR(64) NULL,
    `country` VARCHAR(64) NULL,
    `city` VARCHAR(64) NULL,
    `source_channel` VARCHAR(32) NULL,
    `interested_product` VARCHAR(255) NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT '新客户',
    `remark` TEXT NULL,
    `last_followup_at` DATETIME(3) NULL,
    `next_followup_at` DATETIME(3) NULL,
    `is_overdue` TINYINT UNSIGNED NOT NULL DEFAULT 0,
    `risk_level` VARCHAR(16) NULL,
    `last_ai_analysis_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,

    INDEX `idx_user_id`(`user_id`),
    INDEX `idx_status`(`status`),
    INDEX `idx_risk_level`(`risk_level`),
    INDEX `idx_next_followup_at`(`next_followup_at`),
    INDEX `idx_last_followup_at`(`last_followup_at`),
    INDEX `idx_deleted_at`(`deleted_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `followup_records` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `user_id` BIGINT UNSIGNED NOT NULL,
    `customer_id` BIGINT UNSIGNED NOT NULL,
    `followup_at` DATETIME(3) NOT NULL,
    `followup_method` VARCHAR(32) NULL,
    `content` TEXT NULL,
    `customer_feedback` TEXT NULL,
    `followup_result` VARCHAR(32) NULL,
    `next_followup_at` DATETIME(3) NULL,
    `remark` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,

    INDEX `idx_user_id`(`user_id`),
    INDEX `idx_customer_id`(`customer_id`),
    INDEX `idx_followup_at`(`followup_at`),
    INDEX `idx_deleted_at`(`deleted_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ai_analysis_records` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `user_id` BIGINT UNSIGNED NOT NULL,
    `customer_id` BIGINT UNSIGNED NOT NULL,
    `risk_level` VARCHAR(16) NULL,
    `risk_score` DECIMAL(5, 2) NULL,
    `core_reason` TEXT NULL,
    `judgment_basis` TEXT NULL,
    `suggested_action` TEXT NULL,
    `followup_direction` TEXT NULL,
    `call_status` VARCHAR(16) NOT NULL DEFAULT 'success',
    `quota_consumed` INTEGER UNSIGNED NOT NULL DEFAULT 1,
    `raw_request` JSON NULL,
    `raw_response` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,

    INDEX `idx_user_id`(`user_id`),
    INDEX `idx_customer_id`(`customer_id`),
    INDEX `idx_call_status`(`call_status`),
    INDEX `idx_created_at`(`created_at`),
    INDEX `idx_deleted_at`(`deleted_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `user_quotas` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `user_id` BIGINT UNSIGNED NOT NULL,
    `total_quota` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `used_quota` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,

    UNIQUE INDEX `uk_user_id`(`user_id`),
    INDEX `idx_deleted_at`(`deleted_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `quota_change_logs` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `user_id` BIGINT UNSIGNED NOT NULL,
    `operator_id` BIGINT UNSIGNED NOT NULL,
    `change_type` VARCHAR(16) NOT NULL,
    `change_amount` INTEGER NOT NULL,
    `before_quota` INTEGER UNSIGNED NOT NULL,
    `after_quota` INTEGER UNSIGNED NOT NULL,
    `reason` VARCHAR(255) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,

    INDEX `idx_user_id`(`user_id`),
    INDEX `idx_operator_id`(`operator_id`),
    INDEX `idx_change_type`(`change_type`),
    INDEX `idx_created_at`(`created_at`),
    INDEX `idx_deleted_at`(`deleted_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
