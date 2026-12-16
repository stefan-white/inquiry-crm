ALTER TABLE first_contact_tasks
  ADD COLUMN source_message_id BIGINT UNSIGNED NULL,
  ADD COLUMN assigned_at DATETIME(3) NULL,
  ADD COLUMN assigned_by BIGINT UNSIGNED NULL;
