CREATE TABLE `departments` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(128) NOT NULL,
  `parent_id` BIGINT UNSIGNED NULL,
  `manager_id` BIGINT UNSIGNED NULL,
  `sort_order` INTEGER UNSIGNED NOT NULL DEFAULT 0,
  `status` TINYINT UNSIGNED NOT NULL DEFAULT 1,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  `deleted_at` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  INDEX `idx_department_parent_id` (`parent_id`),
  INDEX `idx_department_manager_id` (`manager_id`),
  INDEX `idx_department_status` (`status`),
  INDEX `idx_department_deleted_at` (`deleted_at`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `users`
  ADD COLUMN `team_role` VARCHAR(16) NOT NULL DEFAULT 'sales' AFTER `role`,
  ADD COLUMN `department_id` BIGINT UNSIGNED NULL AFTER `team_role`,
  ADD COLUMN `manager_id` BIGINT UNSIGNED NULL AFTER `department_id`,
  ADD INDEX `idx_user_team_role` (`team_role`),
  ADD INDEX `idx_user_department_id` (`department_id`),
  ADD INDEX `idx_user_manager_id` (`manager_id`);

INSERT INTO `departments` (`name`, `manager_id`, `sort_order`, `created_at`, `updated_at`)
SELECT
  '管理部',
  NULL,
  0,
  CURRENT_TIMESTAMP(3),
  CURRENT_TIMESTAMP(3)
WHERE NOT EXISTS (
  SELECT 1
  FROM `departments` d
  WHERE d.`deleted_at` IS NULL
    AND d.`name` = '管理部'
);

UPDATE `users` u
SET
  u.`department_id` = COALESCE(
    u.`department_id`,
    (
      SELECT d.`id`
      FROM `departments` d
      WHERE d.`deleted_at` IS NULL
        AND d.`name` = '管理部'
      ORDER BY d.`id`
      LIMIT 1
    )
  ),
  u.`team_role` = CASE
    WHEN u.`role` = 'admin' THEN 'owner'
    ELSE COALESCE(NULLIF(u.`team_role`, ''), 'sales')
  END
WHERE u.`deleted_at` IS NULL;
