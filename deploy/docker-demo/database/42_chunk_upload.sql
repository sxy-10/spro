-- 42_chunk_upload.sql
-- 棒5 · 板块7 文件分片与断点续传：分块上传会话 + 分片记录。
-- 三项评分共用这一套表：
--   (1) 分块校验重传：upload_chunk.chunk_hash 逐片校验，坏片只重传该片
--   (2) 分片乱序重组：part_number 主键，乱序到达也能按序合并
--   (3) 断点续传/秒传/去重：upload_session.uploaded_chunks 记录进度；file_hash 索引做秒传/去重
-- 设计说明：分片落盘在 uploads/chunks/{upload_id}/{part_number}.part，DB 只存元数据与路径。
-- 合并完成后写入 chat_attachment（复用既有附件表），session status 置 DONE。

CREATE TABLE IF NOT EXISTS upload_session (
  upload_id        CHAR(36)       NOT NULL COMMENT 'UUID，前端分片请求携带',
  user_id          BIGINT UNSIGNED NOT NULL,
  file_name        VARCHAR(255)   NOT NULL,
  mime_type        VARCHAR(100)   NOT NULL,
  size_bytes       BIGINT UNSIGNED NOT NULL COMMENT '整文件字节数',
  file_hash        CHAR(64)       NOT NULL COMMENT '整文件 SHA-256，秒传与去重依据',
  chunk_size       INT UNSIGNED   NOT NULL COMMENT '单片字节数',
  total_chunks     INT UNSIGNED   NOT NULL COMMENT '总片数',
  uploaded_chunks  INT UNSIGNED   NOT NULL DEFAULT 0 COMMENT '已校验通过的片数，断点续传进度',
  status           VARCHAR(16)    NOT NULL DEFAULT 'UPLOADING' COMMENT 'UPLOADING / DONE / EXPIRED',
  attachment_id    CHAR(36)       NULL COMMENT '合并完成后指向 chat_attachment.attachment_id；秒传命中复用',
  created_at       DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (upload_id),
  -- 秒传/去重：同用户同 hash 的已完成会话可直接复用附件
  KEY idx_session_user_hash (user_id, file_hash, status),
  KEY idx_session_user_created (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='分块上传会话：秒传/断点续传进度';

CREATE TABLE IF NOT EXISTS upload_chunk (
  upload_id      CHAR(36)       NOT NULL,
  part_number    INT UNSIGNED   NOT NULL COMMENT '分片序号，从 0 开始',
  chunk_hash     CHAR(64)       NOT NULL COMMENT '单片 SHA-256，校验重传依据',
  size_bytes     INT UNSIGNED   NOT NULL,
  storage_path   VARCHAR(500)   NOT NULL COMMENT '分片落盘相对路径',
  created_at     DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (upload_id, part_number),
  CONSTRAINT fk_upload_chunk_session FOREIGN KEY (upload_id)
    REFERENCES upload_session (upload_id) ON DELETE CASCADE ON UPDATE NO ACTION
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='分块上传分片记录：主键(upload_id,part_number)保证乱序/重复上传幂等';
