CREATE TABLE industry_supplements (
 user_id BIGINT UNSIGNED NOT NULL,profile_key CHAR(64) NOT NULL,decision JSON NOT NULL,
 PRIMARY KEY(user_id,profile_key)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE customer_lead_evidence (
 lead_id BIGINT UNSIGNED PRIMARY KEY, customer_id BIGINT UNSIGNED NOT NULL,KEY idx_customer_lead_evidence(customer_id)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE customer_aliases (
 former_id BIGINT UNSIGNED PRIMARY KEY,customer_id BIGINT UNSIGNED NOT NULL,KEY idx_customer_alias(customer_id)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
