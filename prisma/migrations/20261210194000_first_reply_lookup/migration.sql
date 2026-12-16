ALTER TABLE `inquiry_mail_events`
  ADD INDEX `idx_first_mail_reply` (`account_id`,`generation`,`reply_parent`,`type`);
