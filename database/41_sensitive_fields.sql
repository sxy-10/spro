-- 扩容容纳 AES-GCM 密文。查找值单独存储，实际数据由 Node 迁移脚本使用部署密钥转换。
ALTER TABLE sys_user MODIFY COLUMN phone VARCHAR(160) CHARACTER SET ascii COLLATE ascii_bin NULL;
ALTER TABLE sys_user ADD COLUMN phone_lookup CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL;
ALTER TABLE sys_user ADD UNIQUE INDEX uk_user_phone_lookup (phone_lookup);
ALTER TABLE tour_order MODIFY COLUMN contact_phone VARCHAR(160) CHARACTER SET ascii COLLATE ascii_bin NULL;
ALTER TABLE tour_order ADD COLUMN contact_phone_lookup CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL;
ALTER TABLE tour_order ADD INDEX idx_order_contact_phone_lookup (contact_phone_lookup);
SET @sql := IF(EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='tour_team_member' AND COLUMN_NAME='member_phone'
), 'ALTER TABLE tour_team_member MODIFY COLUMN member_phone VARCHAR(160) CHARACTER SET ascii COLLATE ascii_bin NULL', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
