ALTER TABLE first_contact_tasks
  MODIFY anchor_id BIGINT UNSIGNED NULL,
  ADD website_lead_id BIGINT UNSIGNED NULL,
  ADD brief VARCHAR(500) NULL,
  ADD accepted_at DATETIME(3) NULL,
  ADD contacted_at DATETIME(3) NULL,
  ADD contact_method VARCHAR(32) NULL,
  ADD next_at DATETIME(3) NULL,
  ADD next_step VARCHAR(500) NULL,
  ADD followed_at DATETIME(3) NULL,
  ADD followup_note VARCHAR(500) NULL,
  ADD UNIQUE KEY uk_first_contact_website (website_lead_id),
  ADD KEY idx_first_contact_next (assignee_id, followed_at, next_at);

INSERT INTO first_contact_tasks (source_user_id,group_key,website_lead_id,peer,lane,basis)
SELECT l.user_id, CONCAT('web:',l.id),l.id,
  COALESCE(NULLIF(TRIM(l.email),''),NULLIF(TRIM(l.phone),''),l.title),
  s.site_key,'官网人工审核'
FROM leads l
JOIN website_lead_sources s ON s.lead_id=l.id AND s.owner_id=l.user_id
JOIN website_lead_qualifications q ON q.source_id=s.id AND q.version=s.qualification_version
WHERE l.deleted_at IS NULL AND l.source_type='website' AND q.outcome='qualified'
  AND (l.receiver_id IS NULL OR l.receiver_id=l.user_id);
