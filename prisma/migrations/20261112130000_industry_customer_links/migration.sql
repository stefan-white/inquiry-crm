CREATE TABLE industry_customer_links (
 user_id BIGINT UNSIGNED NOT NULL, profile_key CHAR(64) NOT NULL, customer_id BIGINT UNSIGNED NOT NULL,
 method VARCHAR(16) NOT NULL, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY(user_id,profile_key), KEY idx_industry_customer_link(customer_id)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
