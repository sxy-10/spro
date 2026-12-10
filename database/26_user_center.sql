-- S2 用户中心。沿用 23_notification.sql 的通知表和 S1 的事件键。
ALTER TABLE user_notification MODIFY category ENUM('ORDER','SECKILL','PAYMENT','REFUND','SYSTEM','IM') NOT NULL;
ALTER TABLE user_favorite ADD COLUMN is_public TINYINT(1) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS user_footprint (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  target_type ENUM('CITY','POI','PRODUCT') NOT NULL DEFAULT 'CITY',
  target_id BIGINT UNSIGNED NULL,
  city VARCHAR(50) NOT NULL,
  province VARCHAR(50) NULL,
  visited_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  note VARCHAR(500) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  KEY idx_footprint_user (user_id, visited_at, id),
  FOREIGN KEY (user_id) REFERENCES sys_user(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS user_subscription (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  topic_type ENUM('PRODUCT','CITY','SECKILL') NOT NULL,
  target_id VARCHAR(100) NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  UNIQUE KEY uk_user_subscription (user_id, topic_type, target_id),
  FOREIGN KEY (user_id) REFERENCES sys_user(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS user_ticket (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  order_id BIGINT UNSIGNED NOT NULL,
  ticket_no VARCHAR(40) NOT NULL UNIQUE,
  status ENUM('ISSUED','USED','VOID') NOT NULL DEFAULT 'ISSUED',
  issued_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  used_at DATETIME NULL,
  expires_at DATETIME NULL,
  UNIQUE KEY uk_ticket_order (order_id),
  KEY idx_ticket_user (user_id, issued_at),
  FOREIGN KEY (user_id) REFERENCES sys_user(id) ON DELETE CASCADE,
  FOREIGN KEY (order_id) REFERENCES tour_order(id) ON DELETE CASCADE
) ENGINE=InnoDB;

INSERT IGNORE INTO user_ticket (user_id, order_id, ticket_no, issued_at)
SELECT user_id, id, CONCAT('TR-',id), paid_at FROM tour_order
WHERE paid_at IS NOT NULL AND status IN ('PAID','CONFIRMED','COMPLETED','REFUNDING');

CREATE TABLE IF NOT EXISTS order_review (
  order_id BIGINT UNSIGNED PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  product_id BIGINT UNSIGNED NULL,
  rating TINYINT UNSIGNED NOT NULL CHECK (rating BETWEEN 1 AND 5),
  content VARCHAR(1000) NOT NULL,
  images_json JSON NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_review_product (product_id, created_at),
  FOREIGN KEY (order_id) REFERENCES tour_order(id),
  FOREIGN KEY (user_id) REFERENCES sys_user(id),
  FOREIGN KEY (product_id) REFERENCES travel_product(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rating_agg (
  target_type ENUM('PRODUCT','POI') NOT NULL,
  target_id BIGINT UNSIGNED NOT NULL,
  avg_rating DECIMAL(4,2) NOT NULL,
  review_count INT UNSIGNED NOT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (target_type,target_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS chat_feedback (
  message_id BIGINT UNSIGNED PRIMARY KEY,
  helpful TINYINT(1) NOT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (message_id) REFERENCES chat_message(id) ON DELETE CASCADE
) ENGINE=InnoDB;

INSERT IGNORE INTO sys_permission (name, code, resource_type, sort)
VALUES ('查询收藏','favorite:query','MENU',0), ('添加收藏','favorite:add','MENU',0),
       ('编辑收藏','favorite:update','MENU',0), ('取消收藏','favorite:delete','MENU',0),
       ('查询足迹','footprint:query','MENU',0), ('记录足迹','footprint:add','MENU',0),
       ('查询订阅','subscription:query','MENU',0), ('添加订阅','subscription:add','MENU',0),
       ('更新订阅','subscription:update','MENU',0), ('取消订阅','subscription:delete','MENU',0),
       ('查询票券','ticket:query','MENU',0), ('查询通知','notification:query','MENU',0),
       ('标记通知','notification:update','MENU',0), ('提交评价','review:add','MENU',0);

INSERT IGNORE INTO sys_role_permission (role_id,permission_id)
SELECT r.id,p.id FROM sys_role r CROSS JOIN sys_permission p
WHERE r.code='TOURIST' AND SUBSTRING_INDEX(p.code, ':', 1)
  IN ('favorite','footprint','subscription','ticket','notification','review');
