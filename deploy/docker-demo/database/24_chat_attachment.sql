-- 24_chat_attachment.sql
-- S1：智能体附件与消息关联。上传时先落附件表（message_id 为空），发送时回填 message_id。

CREATE TABLE IF NOT EXISTS chat_attachment (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  attachment_id CHAR(36)       NOT NULL,
  user_id       BIGINT UNSIGNED NULL,
  message_id    BIGINT UNSIGNED NULL,
  file_name     VARCHAR(255)   NOT NULL,
  mime_type     VARCHAR(100)   NOT NULL,
  size_bytes    INT UNSIGNED   NOT NULL,
  url           VARCHAR(500)   NOT NULL,
  created_at    DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_chat_attachment_id (attachment_id),
  KEY idx_chat_attachment_user (user_id, created_at),
  KEY idx_chat_attachment_message (message_id),
  CONSTRAINT fk_chat_attachment_message FOREIGN KEY (message_id)
    REFERENCES chat_message (id) ON DELETE SET NULL ON UPDATE NO ACTION
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='智能体对话附件：先上传后发送，message_id 发送时回填';
