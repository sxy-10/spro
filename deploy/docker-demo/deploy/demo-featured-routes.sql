-- Docker demo catalog for the three routes with bundled covers in the tourist app.
SET NAMES utf8mb4;
USE travel_agent_db;
START TRANSACTION;

INSERT INTO travel_product (
  product_no, agency_id, title, destination, default_days, style_tag,
  base_price_rmb, status, audit_status, visitor_count, created_by, description
)
SELECT 'prod_demo_tengchong', 1, '云南腾冲银杏村4日温泉养生游', '云南/腾冲', 4, '温泉养生',
       2680.00, 'ON_SALE', 'APPROVED', 340, 1, '云南/腾冲精品推荐线路'
WHERE NOT EXISTS (
  SELECT 1 FROM travel_product WHERE product_no = 'prod_demo_tengchong'
);

UPDATE travel_product
SET visitor_count = GREATEST(visitor_count, CASE product_no
  WHEN 'prod_001' THEN 360
  WHEN 'prod_002' THEN 350
  WHEN 'prod_demo_tengchong' THEN 340
END)
WHERE product_no IN ('prod_001', 'prod_002', 'prod_demo_tengchong');

INSERT IGNORE INTO route_stock (route_id, travel_date, total_seats, locked_seats, sold_seats)
WITH RECURSIVE offsets (day_offset) AS (
  SELECT 1
  UNION ALL
  SELECT day_offset + 1 FROM offsets WHERE day_offset < 14
)
SELECT p.id, DATE_ADD(CURRENT_DATE, INTERVAL offsets.day_offset DAY), 40, 0, 0
FROM travel_product p CROSS JOIN offsets
WHERE p.product_no IN ('prod_001', 'prod_002', 'prod_demo_tengchong');

COMMIT;
