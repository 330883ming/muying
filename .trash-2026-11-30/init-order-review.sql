/* ============================================================
   商品评论：t_order_review
   ------------------------------------------------------------
   · 一条评论 = 某个订单里的一件商品，goods_id 直接关联 t_goods 主键；
     goods_name 只是下单时的名称快照，展示与统计一律以 goods_id 为准。
   · 唯一键 (order_no, goods_id)：同一订单的同一件商品只能评价一次；
     外键指向 t_goods(id) ON DELETE CASCADE，商品被删除时评论随之清理。
   · App 端只允许「本人订单 + 订单包含该商品」提交评价（服务端校验），
     新评价默认「待审核」，运营端通过后才在商品详情与 AI 导购里生效。
   · 商品表 t_goods.comments 由本表「已通过」条数回写，不再保留手填的假数据。
   执行：双击「初始化商品评论.bat」，或
   mysql -uroot -p mama_shop < init-order-review.sql
   ============================================================ */

/* ---------- 1) 建表（全新库直接得到正确结构） ---------- */
CREATE TABLE IF NOT EXISTS t_order_review (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '评论ID',
  order_no    VARCHAR(40)     NOT NULL DEFAULT '' COMMENT '关联订单号',
  user_name   VARCHAR(60)     NOT NULL DEFAULT '' COMMENT '用户昵称',
  phone       VARCHAR(20)     NOT NULL DEFAULT '' COMMENT '手机号',
  goods_id    BIGINT UNSIGNED NOT NULL COMMENT '商品主键（t_goods.id）',
  goods_name  VARCHAR(120)    NOT NULL DEFAULT '' COMMENT '商品名称快照',
  rating      TINYINT         NOT NULL DEFAULT 5 COMMENT '评分 1~5 星',
  content     VARCHAR(500)    NOT NULL DEFAULT '' COMMENT '评价内容',
  imgs        VARCHAR(500)    NOT NULL DEFAULT '' COMMENT '晒图，逗号分隔',
  status      VARCHAR(20)     NOT NULL DEFAULT '待审核' COMMENT '待审核 / 已通过 / 已驳回',
  reply       VARCHAR(500)    NOT NULL DEFAULT '' COMMENT '商家回复',
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '评价时间',
  audit_at    DATETIME        NULL COMMENT '审核时间',
  PRIMARY KEY (id),
  UNIQUE KEY uk_rv_order_goods (order_no, goods_id),
  KEY idx_rv_goods (goods_id, status, created_at),
  KEY idx_rv_status (status, created_at),
  CONSTRAINT fk_rv_goods FOREIGN KEY (goods_id) REFERENCES t_goods (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='商品评论（按商品主键关联）';

/* ---------- 2) 老库迁移：清理未关联主键的演示数据 ---------- */
/* 旧演示评论的 goods_name 是手填的商品名，和 goods_id 指向的商品对不上，无法判断评的是哪件商品。
   只在第一次执行本脚本时清一次：用迁移标记表控制，避免以后商品改名（goods_name 是下单/评价时的快照）
   被误当成脏数据删掉。 */
CREATE TABLE IF NOT EXISTS t_schema_migration (
  name       VARCHAR(64) NOT NULL COMMENT '迁移标识',
  applied_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '执行时间',
  PRIMARY KEY (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='一次性数据迁移标记';

SET @done_review_fix := (SELECT COUNT(*) FROM t_schema_migration WHERE name = 'review_link_goods_id');

DELETE r FROM t_order_review r
  LEFT JOIN t_goods g ON g.id = r.goods_id
  WHERE @done_review_fix = 0
    AND (g.id IS NULL OR (r.goods_name <> '' AND r.goods_name <> g.name));

INSERT IGNORE INTO t_schema_migration (name) VALUES ('review_link_goods_id');

/* 唯一键从 (order_no, goods_name, user_name) 换成 (order_no, goods_id)：
   同一订单的同一件商品只允许一条评价，与本表按主键关联的口径一致。 */
SET @has_old_uk := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_order_review' AND INDEX_NAME = 'uk_review_once');
SET @s := IF(@has_old_uk > 0, 'ALTER TABLE t_order_review DROP INDEX uk_review_once', 'DO 0');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @has_new_uk := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_order_review' AND INDEX_NAME = 'uk_rv_order_goods');
SET @s := IF(@has_new_uk > 0, 'DO 0',
  'ALTER TABLE t_order_review ADD UNIQUE KEY uk_rv_order_goods (order_no, goods_id)');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @has_idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_order_review' AND INDEX_NAME = 'idx_rv_goods');
SET @s := IF(@has_idx > 0, 'DO 0',
  'ALTER TABLE t_order_review ADD KEY idx_rv_goods (goods_id, status, created_at)');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @has_fk := (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_order_review'
    AND CONSTRAINT_NAME = 'fk_rv_goods' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
SET @s := IF(@has_fk > 0, 'DO 0',
  'ALTER TABLE t_order_review ADD CONSTRAINT fk_rv_goods FOREIGN KEY (goods_id) REFERENCES t_goods (id) ON DELETE CASCADE');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

/* ---------- 3) 演示订单：评价必须来自真实购买，先补已完成订单 ---------- */
/* 只补演示账号的历史已完成订单；order_no 固定，重复执行不会翻倍。 */

INSERT INTO t_orders
  (order_no, user_name, phone, items, qty, goods_amount, discount, freight, amount, pay_method, status, address, created_at)
SELECT 'MM2026100990001', '小满妈妈', '13800000001', JSON_ARRAY(JSON_OBJECT('id',2,'name','A2 幼儿配方奶粉 2段','q',1),JSON_OBJECT('id',3,'name','超薄透气纸尿裤 L码','q',1),JSON_OBJECT('id',5,'name','宝宝辅食米粉 高钙配方','q',1),JSON_OBJECT('id',7,'name','婴儿安抚牙胶 食品级硅胶','q',1),JSON_OBJECT('id',9,'name','婴儿洗衣液 无添加温和','q',1),JSON_OBJECT('id',12,'name','宝宝碗勺套装 吸盘碗','q',1),JSON_OBJECT('id',16,'name','宝宝洞洞书绘本 0-3岁','q',1),JSON_OBJECT('id',22,'name','婴儿理发器 静音防水','q',1)), 8,
  729.00, 0.00, 0.00, 729.00, '微信支付', '已完成', '浙江省杭州市西湖区文三路 90 号 3 幢 1201',
  DATE_SUB(NOW(), INTERVAL 52 DAY)
WHERE NOT EXISTS (SELECT 1 FROM t_orders t WHERE t.order_no = 'MM2026100990001');

INSERT INTO t_orders
  (order_no, user_name, phone, items, qty, goods_amount, discount, freight, amount, pay_method, status, address, created_at)
SELECT 'MM2026100690002', '小满妈妈', '13800000001', JSON_ARRAY(JSON_OBJECT('id',4,'name','新生儿配方奶粉 1段','q',1),JSON_OBJECT('id',6,'name','拉拉裤 XL码 超薄透气','q',1),JSON_OBJECT('id',8,'name','宝宝辅食机 蒸煮搅拌一体','q',1),JSON_OBJECT('id',1,'name','婴儿有机棉连体衣','q',1),JSON_OBJECT('id',13,'name','婴儿湿疹修护面霜','q',1),JSON_OBJECT('id',10,'name','儿童安全座椅 0-4岁','q',1),JSON_OBJECT('id',14,'name','婴儿高景观推车 可坐可躺','q',1),JSON_OBJECT('id',19,'name','婴儿纯棉口水巾 10条装','q',1)), 8,
  3637.00, 0.00, 0.00, 3637.00, '微信支付', '已完成', '浙江省杭州市西湖区文三路 90 号 3 幢 1201',
  DATE_SUB(NOW(), INTERVAL 55 DAY)
WHERE NOT EXISTS (SELECT 1 FROM t_orders t WHERE t.order_no = 'MM2026100690002');

INSERT INTO t_orders
  (order_no, user_name, phone, items, qty, goods_amount, discount, freight, amount, pay_method, status, address, created_at)
SELECT 'MM2026101790011', '糖糖妈咪', '13800000002', JSON_ARRAY(JSON_OBJECT('id',2,'name','A2 幼儿配方奶粉 2段','q',1),JSON_OBJECT('id',3,'name','超薄透气纸尿裤 L码','q',1),JSON_OBJECT('id',5,'name','宝宝辅食米粉 高钙配方','q',1),JSON_OBJECT('id',7,'name','婴儿安抚牙胶 食品级硅胶','q',1),JSON_OBJECT('id',9,'name','婴儿洗衣液 无添加温和','q',1),JSON_OBJECT('id',12,'name','宝宝碗勺套装 吸盘碗','q',1),JSON_OBJECT('id',16,'name','宝宝洞洞书绘本 0-3岁','q',1),JSON_OBJECT('id',22,'name','婴儿理发器 静音防水','q',1)), 8,
  729.00, 0.00, 0.00, 729.00, '微信支付', '已完成', '江苏省南京市鼓楼区中山北路 12 号 2 单元 602',
  DATE_SUB(NOW(), INTERVAL 44 DAY)
WHERE NOT EXISTS (SELECT 1 FROM t_orders t WHERE t.order_no = 'MM2026101790011');

INSERT INTO t_orders
  (order_no, user_name, phone, items, qty, goods_amount, discount, freight, amount, pay_method, status, address, created_at)
SELECT 'MM2026101490012', '糖糖妈咪', '13800000002', JSON_ARRAY(JSON_OBJECT('id',4,'name','新生儿配方奶粉 1段','q',1),JSON_OBJECT('id',6,'name','拉拉裤 XL码 超薄透气','q',1),JSON_OBJECT('id',8,'name','宝宝辅食机 蒸煮搅拌一体','q',1),JSON_OBJECT('id',1,'name','婴儿有机棉连体衣','q',1),JSON_OBJECT('id',13,'name','婴儿湿疹修护面霜','q',1),JSON_OBJECT('id',10,'name','儿童安全座椅 0-4岁','q',1),JSON_OBJECT('id',14,'name','婴儿高景观推车 可坐可躺','q',1),JSON_OBJECT('id',19,'name','婴儿纯棉口水巾 10条装','q',1)), 8,
  3637.00, 0.00, 0.00, 3637.00, '微信支付', '已完成', '江苏省南京市鼓楼区中山北路 12 号 2 单元 602',
  DATE_SUB(NOW(), INTERVAL 47 DAY)
WHERE NOT EXISTS (SELECT 1 FROM t_orders t WHERE t.order_no = 'MM2026101490012');

INSERT INTO t_orders
  (order_no, user_name, phone, items, qty, goods_amount, discount, freight, amount, pay_method, status, address, created_at)
SELECT 'MM2026102590021', '爸爸', '15617487133', JSON_ARRAY(JSON_OBJECT('id',2,'name','A2 幼儿配方奶粉 2段','q',1),JSON_OBJECT('id',3,'name','超薄透气纸尿裤 L码','q',1),JSON_OBJECT('id',5,'name','宝宝辅食米粉 高钙配方','q',1),JSON_OBJECT('id',7,'name','婴儿安抚牙胶 食品级硅胶','q',1),JSON_OBJECT('id',9,'name','婴儿洗衣液 无添加温和','q',1),JSON_OBJECT('id',12,'name','宝宝碗勺套装 吸盘碗','q',1),JSON_OBJECT('id',16,'name','宝宝洞洞书绘本 0-3岁','q',1),JSON_OBJECT('id',22,'name','婴儿理发器 静音防水','q',1)), 8,
  729.00, 0.00, 0.00, 729.00, '账户余额', '已完成', '上海市浦东新区张杨路 500 弄 8 号 501',
  DATE_SUB(NOW(), INTERVAL 36 DAY)
WHERE NOT EXISTS (SELECT 1 FROM t_orders t WHERE t.order_no = 'MM2026102590021');

INSERT INTO t_orders
  (order_no, user_name, phone, items, qty, goods_amount, discount, freight, amount, pay_method, status, address, created_at)
SELECT 'MM2026102290022', '爸爸', '15617487133', JSON_ARRAY(JSON_OBJECT('id',4,'name','新生儿配方奶粉 1段','q',1),JSON_OBJECT('id',6,'name','拉拉裤 XL码 超薄透气','q',1),JSON_OBJECT('id',8,'name','宝宝辅食机 蒸煮搅拌一体','q',1),JSON_OBJECT('id',1,'name','婴儿有机棉连体衣','q',1),JSON_OBJECT('id',13,'name','婴儿湿疹修护面霜','q',1),JSON_OBJECT('id',10,'name','儿童安全座椅 0-4岁','q',1),JSON_OBJECT('id',14,'name','婴儿高景观推车 可坐可躺','q',1),JSON_OBJECT('id',19,'name','婴儿纯棉口水巾 10条装','q',1)), 8,
  3637.00, 0.00, 0.00, 3637.00, '账户余额', '已完成', '上海市浦东新区张杨路 500 弄 8 号 501',
  DATE_SUB(NOW(), INTERVAL 39 DAY)
WHERE NOT EXISTS (SELECT 1 FROM t_orders t WHERE t.order_no = 'MM2026102290022');

/* ---------- 4) 演示评价：每条都挂在上面订单 + 商品主键上 ---------- */
/* goods_name 从 t_goods 取，保证与主键一致；重复执行按 (order_no, goods_id) 去重。 */

INSERT INTO t_order_review
  (order_no, user_name, phone, goods_id, goods_name, rating, content, imgs, status, reply, created_at, audit_at)
SELECT s.order_no, s.user_name, s.phone, g.id, g.name, s.rating, s.content, '', s.status, s.reply, s.created_at, s.audit_at
FROM (
  SELECT 'MM2026100990001' AS order_no, '小满妈妈' AS user_name,
    '13800000001' AS phone, 2 AS goods_id, 5 AS rating,
    'A2 幼儿配方奶粉 2段冲开很细腻，不结块，宝宝喝完没有胀气，会继续回购。' AS content, '已通过' AS status, '谢谢信任，罐底有批次码，有任何问题随时找客服～' AS reply,
    DATE_SUB(NOW(), INTERVAL 50 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 50 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026100990001' AS order_no, '小满妈妈' AS user_name,
    '13800000001' AS phone, 3 AS goods_id, 5 AS rating,
    '腰围弹性好，宝宝动来动去也不勒，超薄透气纸尿裤 L码这个厚度夏天用刚好。' AS content, '已通过' AS status, '夜用建议 2-3 小时换一次，宝宝肤质敏感的话可以先试用装。' AS reply,
    DATE_SUB(NOW(), INTERVAL 50 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 50 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026100990001' AS order_no, '小满妈妈' AS user_name,
    '13800000001' AS phone, 5 AS goods_id, 5 AS rating,
    '宝宝辅食米粉 高钙配方味道比较淡，适合刚开始加辅食的宝宝，记得由稀到稠慢慢来。' AS content, '已通过' AS status, '第一周建议由稀到稠，一次一勺起步，宝宝适应后再加量。' AS reply,
    DATE_SUB(NOW(), INTERVAL 50 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 50 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026100990001' AS order_no, '小满妈妈' AS user_name,
    '13800000001' AS phone, 7 AS goods_id, 4 AS rating,
    '婴儿安抚牙胶 食品级硅胶没有异味，边角圆润，宝宝抓着啃也放心。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 50 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 50 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026100990001' AS order_no, '小满妈妈' AS user_name,
    '13800000001' AS phone, 9 AS goods_id, 5 AS rating,
    '味道很淡，洗完不假滑，婴儿洗衣液 无添加温和已经回购第三次了。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 50 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 50 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026100990001' AS order_no, '小满妈妈' AS user_name,
    '13800000001' AS phone, 12 AS goods_id, 4 AS rating,
    '宝宝碗勺套装 吸盘碗味道比较淡，适合刚开始加辅食的宝宝，记得由稀到稠慢慢来。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 50 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 50 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026100990001' AS order_no, '小满妈妈' AS user_name,
    '13800000001' AS phone, 16 AS goods_id, 5 AS rating,
    '宝宝洞洞书绘本 0-3岁画质清晰，宝宝每天都要翻，全套 6 册这套内容够看很久。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 50 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 50 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026100990001' AS order_no, '小满妈妈' AS user_name,
    '13800000001' AS phone, 22 AS goods_id, 5 AS rating,
    '续航比预期好，婴儿理发器 静音防水充电式 / 蓝粉充一次能用好几次。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 50 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 50 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026100690002' AS order_no, '小满妈妈' AS user_name,
    '13800000001' AS phone, 4 AS goods_id, 5 AS rating,
    '新生儿配方奶粉 1段冲开很细腻，不结块，宝宝喝完没有胀气，会继续回购。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 53 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 53 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026100690002' AS order_no, '小满妈妈' AS user_name,
    '13800000001' AS phone, 6 AS goods_id, 5 AS rating,
    '腰围弹性好，宝宝动来动去也不勒，拉拉裤 XL码 超薄透气这个厚度夏天用刚好。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 53 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 53 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026100690002' AS order_no, '小满妈妈' AS user_name,
    '13800000001' AS phone, 8 AS goods_id, 4 AS rating,
    '宝宝辅食机 蒸煮搅拌一体味道比较淡，适合刚开始加辅食的宝宝，记得由稀到稠慢慢来。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 53 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 53 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026100690002' AS order_no, '小满妈妈' AS user_name,
    '13800000001' AS phone, 1 AS goods_id, 5 AS rating,
    '婴儿有机棉连体衣纯棉手感软，洗过两次没变形，66cm / 浅粉码数偏正。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 53 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 53 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026100690002' AS order_no, '小满妈妈' AS user_name,
    '13800000001' AS phone, 13 AS goods_id, 5 AS rating,
    '味道很淡，洗完不假滑，婴儿湿疹修护面霜已经回购第三次了。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 53 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 53 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026100690002' AS order_no, '小满妈妈' AS user_name,
    '13800000001' AS phone, 10 AS goods_id, 5 AS rating,
    '整体满意，儿童安全座椅 0-4岁用了一个月没出问题，宝宝也愿意坐。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 53 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 53 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026100690002' AS order_no, '小满妈妈' AS user_name,
    '13800000001' AS phone, 14 AS goods_id, 4 AS rating,
    '婴儿高景观推车 可坐可躺安装不复杂，卡扣很紧，宝宝坐上去不晃。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 53 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 53 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026100690002' AS order_no, '小满妈妈' AS user_name,
    '13800000001' AS phone, 19 AS goods_id, 5 AS rating,
    '面料透气，宝宝穿了没起疹子，婴儿纯棉口水巾 10条装这个颜色也好看。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 53 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 53 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026101790011' AS order_no, '糖糖妈咪' AS user_name,
    '13800000002' AS phone, 2 AS goods_id, 5 AS rating,
    '一直喝A2 幼儿配方奶粉 2段，这次赶上活动囤了两罐，日期很新鲜，400g / 罐这个规格出门带着也方便。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 42 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 42 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026101790011' AS order_no, '糖糖妈咪' AS user_name,
    '13800000002' AS phone, 3 AS goods_id, 4 AS rating,
    '吸量可以，超薄透气纸尿裤 L码面层摸起来软，宝宝没有红屁屁。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 42 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 42 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026101790011' AS order_no, '糖糖妈咪' AS user_name,
    '13800000002' AS phone, 5 AS goods_id, 5 AS rating,
    '宝宝辅食米粉 高钙配方配料表干净，冲调后口感细，宝宝第一口就接受了。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 42 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 42 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026101790011' AS order_no, '糖糖妈咪' AS user_name,
    '13800000002' AS phone, 7 AS goods_id, 5 AS rating,
    '婴儿安抚牙胶 食品级硅胶颜色鲜艳，宝宝能玩很久，适合 3-18 个月大小刚好抓握。' AS content, '已通过' AS status, '牙胶可放冰箱冷藏后使用，缓解出牙不适效果更好。' AS reply,
    DATE_SUB(NOW(), INTERVAL 42 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 42 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026101790011' AS order_no, '糖糖妈咪' AS user_name,
    '13800000002' AS phone, 9 AS goods_id, 4 AS rating,
    '婴儿洗衣液 无添加温和起泡细腻，冲洗方便，敏感肌宝宝也能用。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 42 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 42 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026101790011' AS order_no, '糖糖妈咪' AS user_name,
    '13800000002' AS phone, 12 AS goods_id, 5 AS rating,
    '宝宝碗勺套装 吸盘碗配料表干净，冲调后口感细，宝宝第一口就接受了。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 42 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 42 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026101790011' AS order_no, '糖糖妈咪' AS user_name,
    '13800000002' AS phone, 16 AS goods_id, 4 AS rating,
    '纸张厚实不容易撕坏，宝宝洞洞书绘本 0-3岁边角也做了圆角，放心给宝宝自己翻。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 42 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 42 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026101790011' AS order_no, '糖糖妈咪' AS user_name,
    '13800000002' AS phone, 22 AS goods_id, 3 AS rating,
    '婴儿理发器 静音防水噪音比想象中大，晚上用会吵到宝宝。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 42 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 42 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026101490012' AS order_no, '糖糖妈咪' AS user_name,
    '13800000002' AS phone, 4 AS goods_id, 4 AS rating,
    '一直喝新生儿配方奶粉 1段，这次赶上活动囤了两罐，日期很新鲜，800g / 罐这个规格出门带着也方便。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 45 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 45 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026101490012' AS order_no, '糖糖妈咪' AS user_name,
    '13800000002' AS phone, 6 AS goods_id, 5 AS rating,
    '吸量可以，拉拉裤 XL码 超薄透气面层摸起来软，宝宝没有红屁屁。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 45 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 45 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026101490012' AS order_no, '糖糖妈咪' AS user_name,
    '13800000002' AS phone, 8 AS goods_id, 5 AS rating,
    '宝宝辅食机 蒸煮搅拌一体配料表干净，冲调后口感细，宝宝第一口就接受了。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 45 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 45 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026101490012' AS order_no, '糖糖妈咪' AS user_name,
    '13800000002' AS phone, 1 AS goods_id, 4 AS rating,
    '面料透气，宝宝穿了没起疹子，婴儿有机棉连体衣这个颜色也好看。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 45 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 45 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026101490012' AS order_no, '糖糖妈咪' AS user_name,
    '13800000002' AS phone, 13 AS goods_id, 5 AS rating,
    '婴儿湿疹修护面霜起泡细腻，冲洗方便，敏感肌宝宝也能用。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 45 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 45 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026101490012' AS order_no, '糖糖妈咪' AS user_name,
    '13800000002' AS phone, 10 AS goods_id, 4 AS rating,
    '儿童安全座椅 0-4岁安装不复杂，卡扣很紧，宝宝坐上去不晃。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 45 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 45 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026101490012' AS order_no, '糖糖妈咪' AS user_name,
    '13800000002' AS phone, 14 AS goods_id, 5 AS rating,
    '婴儿高景观推车 可坐可躺收起来体积不大，后备箱放得下，避震 / 灰粉这款配色也耐看。' AS content, '待审核' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 45 DAY) AS created_at,
    NULL AS audit_at
  UNION ALL
  SELECT 'MM2026101490012' AS order_no, '糖糖妈咪' AS user_name,
    '13800000002' AS phone, 19 AS goods_id, 4 AS rating,
    '婴儿纯棉口水巾 10条装做工细致，线头少，就是建议买大一码，宝宝长得快。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 45 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 45 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026102590021' AS order_no, '爸爸' AS user_name,
    '15617487133' AS phone, 2 AS goods_id, 4 AS rating,
    '换了A2 幼儿配方奶粉 2段之后宝宝接受度不错，就是刚开始要少量试，别一次加太多。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 34 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 34 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026102590021' AS order_no, '爸爸' AS user_name,
    '15617487133' AS phone, 3 AS goods_id, 5 AS rating,
    '超薄透气纸尿裤 L码L / 54片晚上用一整夜没漏，早上起来小屁屁也干爽。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 34 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 34 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026102590021' AS order_no, '爸爸' AS user_name,
    '15617487133' AS phone, 5 AS goods_id, 3 AS rating,
    '有需要的姐妹加我微信 abc123，内部价拿货，比店里便宜。' AS content, '已驳回' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 34 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 34 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026102590021' AS order_no, '爸爸' AS user_name,
    '15617487133' AS phone, 7 AS goods_id, 5 AS rating,
    '做工比想象中好，婴儿安抚牙胶 食品级硅胶清洗也方便，就是价格稍贵。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 34 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 34 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026102590021' AS order_no, '爸爸' AS user_name,
    '15617487133' AS phone, 9 AS goods_id, 4 AS rating,
    '婴儿洗衣液 无添加温和温和不刺激，宝宝用了没有泛红，1.8L / 瓶一瓶能用挺久。' AS content, '待审核' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 34 DAY) AS created_at,
    NULL AS audit_at
  UNION ALL
  SELECT 'MM2026102590021' AS order_no, '爸爸' AS user_name,
    '15617487133' AS phone, 12 AS goods_id, 3 AS rating,
    '想拼单的私聊我，拉你进内部福利群。' AS content, '已驳回' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 34 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 34 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026102590021' AS order_no, '爸爸' AS user_name,
    '15617487133' AS phone, 16 AS goods_id, 5 AS rating,
    '宝宝洞洞书绘本 0-3岁内容编排不错，就是字有点小，需要家长陪着读。' AS content, '待审核' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 34 DAY) AS created_at,
    NULL AS audit_at
  UNION ALL
  SELECT 'MM2026102590021' AS order_no, '爸爸' AS user_name,
    '15617487133' AS phone, 22 AS goods_id, 2 AS rating,
    '婴儿理发器 静音防水噪音比想象中大，晚上用会吵到宝宝。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 34 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 34 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026102290022' AS order_no, '爸爸' AS user_name,
    '15617487133' AS phone, 4 AS goods_id, 5 AS rating,
    '换了新生儿配方奶粉 1段之后宝宝接受度不错，就是刚开始要少量试，别一次加太多。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 37 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 37 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026102290022' AS order_no, '爸爸' AS user_name,
    '15617487133' AS phone, 6 AS goods_id, 3 AS rating,
    '拉拉裤 XL码 超薄透气吸量一般，夜里用还是有点返潮，白天用没问题。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 37 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 37 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026102290022' AS order_no, '爸爸' AS user_name,
    '15617487133' AS phone, 8 AS goods_id, 4 AS rating,
    '买过好几次宝宝辅食机 蒸煮搅拌一体了，多功能 / 白色分量刚好，出门带着不占地方。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 37 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 37 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026102290022' AS order_no, '爸爸' AS user_name,
    '15617487133' AS phone, 1 AS goods_id, 5 AS rating,
    '婴儿有机棉连体衣做工细致，线头少，就是建议买大一码，宝宝长得快。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 37 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 37 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026102290022' AS order_no, '爸爸' AS user_name,
    '15617487133' AS phone, 13 AS goods_id, 3 AS rating,
    '婴儿湿疹修护面霜香味有点重，宝宝用完脸上有点干，敏感肌慎选。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 37 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 37 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026102290022' AS order_no, '爸爸' AS user_name,
    '15617487133' AS phone, 10 AS goods_id, 3 AS rating,
    '儿童安全座椅 0-4岁太重了，一个人带娃出门搬不动，后悔没买轻便款。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 37 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 37 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026102290022' AS order_no, '爸爸' AS user_name,
    '15617487133' AS phone, 14 AS goods_id, 4 AS rating,
    '整体满意，婴儿高景观推车 可坐可躺用了一个月没出问题，宝宝也愿意坐。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 37 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 37 DAY) AS audit_at
  UNION ALL
  SELECT 'MM2026102290022' AS order_no, '爸爸' AS user_name,
    '15617487133' AS phone, 19 AS goods_id, 5 AS rating,
    '婴儿纯棉口水巾 10条装纯棉手感软，洗过两次没变形，6层纱布 / 混色码数偏正。' AS content, '已通过' AS status, '' AS reply,
    DATE_SUB(NOW(), INTERVAL 37 DAY) AS created_at,
    DATE_SUB(NOW(), INTERVAL 37 DAY) AS audit_at
) s
JOIN t_goods g ON g.id = s.goods_id
WHERE NOT EXISTS (
  SELECT 1 FROM t_order_review r WHERE r.order_no = s.order_no AND r.goods_id = g.id
);

/* ---------- 5) 商品评论数回写：以「已通过」条数为准 ---------- */
UPDATE t_goods g
  LEFT JOIN (SELECT goods_id, COUNT(*) AS n FROM t_order_review WHERE status = '已通过' GROUP BY goods_id) r
    ON r.goods_id = g.id
  SET g.comments = COALESCE(r.n, 0);

/* 校验：评论是否都挂到了真实商品上（应返回 0） */
SELECT COUNT(*) AS orphan_reviews FROM t_order_review r LEFT JOIN t_goods g ON g.id = r.goods_id WHERE g.id IS NULL;
