CREATE INDEX idx_mail_receipt_window ON mail_messages (user_id, delivery_at, received_at);
CREATE INDEX idx_archive_receipt_window ON mail_folder_messages (user_id, kind, mailbox_at, occurred_at);
