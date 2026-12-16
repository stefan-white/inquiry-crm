ALTER TABLE `mail_folder_messages`
  ADD COLUMN `reply_header_key` CHAR(64) CHARACTER SET ascii COLLATE ascii_bin
    GENERATED ALWAYS AS (SHA2(NULLIF(TRIM(JSON_UNQUOTE(JSON_EXTRACT(`recipients`, '$.inReplyTo'))), 'null'), 256)) VIRTUAL,
  ADD INDEX `idx_matter_reply_header` (`account_id`, `connection_version`, `reply_header_key`, `kind`);
