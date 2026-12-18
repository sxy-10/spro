-- 使用业务事件原有的去重键补齐历史记录，保留现有通知的已读状态。
INSERT INTO user_notification (user_id, category, title, content, biz_no, event_key, created_at)
SELECT user_id,
       CASE WHEN order_source='SECKILL' THEN 'SECKILL' ELSE 'ORDER' END,
       CASE WHEN order_source='SECKILL' THEN '秒杀订单已创建' ELSE '订单已创建' END,
       CONCAT('订单 ', order_no, ' 已创建。打开订单查看详情。'),
       order_no,
       CASE WHEN order_source='SECKILL' AND req_id IS NOT NULL THEN CONCAT('seckill:', req_id, ':created')
            ELSE CONCAT('order:', order_no, ':created') END,
       created_at
  FROM tour_order
ON DUPLICATE KEY UPDATE id=user_notification.id;

INSERT INTO user_notification (user_id, category, title, content, biz_no, event_key, created_at)
SELECT user_id, 'PAYMENT', '支付成功', CONCAT('订单 ', order_no, ' 已支付。'),
       order_no, CONCAT('payment:', id, ':paid'), paid_at
  FROM tour_order
 WHERE paid_at IS NOT NULL
ON DUPLICATE KEY UPDATE id=user_notification.id;

INSERT INTO user_notification (user_id, category, title, content, biz_no, event_key, created_at)
SELECT p.user_id, 'IM', '收到新的咨询消息', '打开人工咨询查看新消息。',
       CAST(m.conversation_id AS CHAR), CONCAT('im:', m.conversation_id, ':', m.seq, ':', p.user_id),
       m.created_at
  FROM im_participant p
  JOIN im_message m ON m.conversation_id=p.conversation_id AND m.seq>p.last_read_seq
 WHERE m.sender_id<>p.user_id
ON DUPLICATE KEY UPDATE id=user_notification.id;
