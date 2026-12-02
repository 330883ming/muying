/* ============================================================
   购物车形态演示：限购字段 + 专用演示商品 + 活动
   ------------------------------------------------------------
   购物车要展示九种形态：
     1) 无商品         —— 清空购物车（前端「清空」即可）
     2) 有商品(正常)    —— 演示商品 226
     3) 同店多商品      —— 226 / 227 同属商家 1
     4) 多店多商品      —— 226(店1) / 228(店2) / 229(店3) …
     5) 参加优惠        —— 227 绑定满减活动
     6) 已下架          —— 230 status=0
     7) 已售罄          —— 229 stock=0
     8) 限购            —— 228 limit_qty=2
     9) 活动即将到期    —— 231 绑定 48 小时内结束的活动
   演示商品用 id 226 起，绝不改动现有 1~225，避免影响其它功能。
   幂等：可重复执行（INSERT IGNORE + 幂等 UPDATE）。
   执行：双击「初始化购物车演示.bat」，或
   mysql -uroot -p mama_shop < init-cart-demo.sql
   ============================================================ */

/* ---------- 1) 限购字段 ---------- */
DROP PROCEDURE IF EXISTS sp_cart_demo;
DELIMITER $$
CREATE PROCEDURE sp_cart_demo()
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_goods' AND COLUMN_NAME = 'limit_qty') THEN
    ALTER TABLE t_goods ADD COLUMN limit_qty INT NOT NULL DEFAULT 0
      COMMENT '每单限购数量，0=不限购' AFTER stock;
  END IF;
END$$
DELIMITER ;
CALL sp_cart_demo();
DROP PROCEDURE IF EXISTS sp_cart_demo;

/* ---------- 2) 演示商品：id 226~231，分属 5 个商家 ----------
   用 INSERT IGNORE，重复执行不会覆盖用户之后的真实修改（状态字段另用下面的幂等 UPDATE 兜底）。 */
INSERT IGNORE INTO t_goods
  (id, merchant_id, name, spec, category, brand, tags, price, stock, limit_qty, favorite, share, comments, image, status)
VALUES
  (226, 1, '购物车演示 普通商品', '标准装', '奶粉', '贝优芽', '演示,正常', 88.00, 100, 0, 12, 3, 6, '', 1),
  (227, 1, '购物车演示 满减优惠', '标准装', '奶粉', '贝优芽', '演示,优惠', 128.00, 100, 0, 25, 8, 10, '', 1),
  (228, 2, '购物车演示 限购商品', '标准装', '辅食', '贝优芽', '演示,限购', 59.00, 50, 2, 18, 5, 7, '', 1),
  (229, 3, '购物车演示 已售罄', '标准装', '纸尿裤', '贝优芽', '演示,售罄', 99.00, 0, 0, 30, 9, 12, '', 1),
  (230, 4, '购物车演示 已下架', '标准装', '洗护', '贝优芽', '演示,下架', 45.00, 80, 0, 6, 2, 3, '', 0),
  (231, 5, '购物车演示 即将到期', '标准装', '玩具', '贝优芽', '演示,到期', 199.00, 40, 0, 40, 15, 20, '', 1);

/* 状态字段兜底：即使商品已存在，也确保演示状态正确（仅演示商品） */
UPDATE t_goods SET merchant_id=1, status=1, stock=100, limit_qty=0 WHERE id=226;
UPDATE t_goods SET merchant_id=1, status=1, stock=100, limit_qty=0 WHERE id=227;
UPDATE t_goods SET merchant_id=2, status=1, stock=50,  limit_qty=2 WHERE id=228;
UPDATE t_goods SET merchant_id=3, status=1, stock=0,   limit_qty=0 WHERE id=229;
UPDATE t_goods SET merchant_id=4, status=0, stock=80,  limit_qty=0 WHERE id=230;
UPDATE t_goods SET merchant_id=5, status=1, stock=40,  limit_qty=0 WHERE id=231;

/* ---------- 3) 演示活动 ----------
   MJ-DEMO1：227 满减（进行中）
   PT-DEMO2：231 即将到期（48 小时内结束，活动价） */
INSERT IGNORE INTO t_activity
  (id, code, title, type, start_at, end_at, status, audience, brand, category, goods, visible,
   threshold, off_amount, discount, gift_amount, people, price, stock, coupon_amount)
VALUES
  (9001, 'MJ-DEMO1', '演示满减 满100减20', '满减', '2026-11-01 00:00:00', '2026-12-31 23:59:59', 1,
   '普通用户', '全部品牌', '全部分类', '购物车演示 满减优惠', 1, 100.00, 20.00, 0.00, 0.00, 0, 0.00, 0, 0.00),
  (9002, 'PT-DEMO2', '演示秒杀 即将结束', '限时抢购', '2026-11-01 00:00:00',
   DATE_ADD(NOW(), INTERVAL 36 HOUR), 1,
   '普通用户', '全部品牌', '全部分类', '购物车演示 即将到期', 1, 0.00, 0.00, 0.00, 0.00, 0, 129.00, 20, 0.00);

/* 活动结束时间每次执行都刷新为「36 小时后」，保证「即将到期」形态长期有效 */
UPDATE t_activity SET end_at = DATE_ADD(NOW(), INTERVAL 36 HOUR), status = 1 WHERE id = 9002;

SELECT '购物车演示数据就绪' AS result,
       (SELECT COUNT(*) FROM t_goods WHERE id BETWEEN 226 AND 231) AS demo_goods,
       (SELECT COUNT(*) FROM t_activity WHERE id IN (9001,9002)) AS demo_acts;
