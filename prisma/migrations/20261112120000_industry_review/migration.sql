CREATE TABLE industry_reviews (
 user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY, bindings JSON NOT NULL, summary JSON NOT NULL, generated_at DATETIME(3) NOT NULL
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE industry_profiles (
 user_id BIGINT UNSIGNED NOT NULL, `key` CHAR(64) NOT NULL, name VARCHAR(255) NOT NULL, outcome VARCHAR(16) NOT NULL,
 qualified BOOLEAN NOT NULL, missing BOOLEAN NOT NULL, last_at DATETIME(3) NOT NULL, detail JSON NOT NULL,
 PRIMARY KEY(user_id,`key`), KEY idx_industry_list(user_id,qualified,outcome,last_at)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
