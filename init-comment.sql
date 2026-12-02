/* ============================================================
   全部评论：t_comment（一张表 + target_type 区分评论对象）
   ------------------------------------------------------------
   target_type：goods 商品 / article 文章 / note 种草 / post 帖子 / feed 动态
   · 商品评论：target_id = t_goods.id（生成列 goods_id 建了外键，商品删除自动清理），
     order_no 记关联订单，rating 记 1~5 星；同一订单同一商品只能评一次
     （唯一键 uk_cm_order_target）。
   · 内容评论：target_id = 对应内容表主键，order_no / rating / goods_id 均为 NULL，
     target_title 存标题快照，内容改名或下架后仍能看出评的是哪一篇。
   · App 端只允许「本人订单 + 订单包含该商品」提交商品评价（服务端校验），
     新评论默认「待审核」，运营端通过后才对外展示。
   · 商品表 t_goods.comments 由「target_type='goods' 且已通过」的条数回写。
   · 老库升级：脚本会把旧的 t_order_review 全量搬进本表，然后删除旧表。
   执行：双击「初始化评论数据.bat」，或
   mysql -uroot -p mama_shop < init-comment.sql
   ============================================================ */

/* ---------- 1) 统一评论表（全新库直接得到最终结构） ---------- */
CREATE TABLE IF NOT EXISTS t_comment (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  target_type  VARCHAR(20)     NOT NULL DEFAULT 'article' COMMENT 'goods 商品 / article 文章 / note 种草 / post 帖子 / feed 动态',
  target_id    BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '评论对象主键：goods → t_goods.id，其余 → 对应内容表 id',
  target_title VARCHAR(200)    NOT NULL DEFAULT '' COMMENT '商品名 / 内容标题快照',
  order_no     VARCHAR(40)     NULL DEFAULT NULL COMMENT '商品评论的订单号；内容评论为 NULL',
  user_name    VARCHAR(60)     NOT NULL DEFAULT '' COMMENT '评论人昵称',
  user_key     VARCHAR(80)     NOT NULL DEFAULT '' COMMENT '评论人标识（手机号或 App 用户标识）',
  rating       TINYINT         NULL DEFAULT NULL COMMENT '商品评分 1~5；内容评论为 NULL',
  content      VARCHAR(1000)   NOT NULL DEFAULT '',
  imgs         JSON            NULL COMMENT '评论图，JSON 数组',
  likes        INT             NOT NULL DEFAULT 0 COMMENT '点赞数（内容评论用）',
  status       VARCHAR(20)     NOT NULL DEFAULT '待审核' COMMENT '待审核 / 已通过 / 已驳回',
  reply        VARCHAR(500)    NOT NULL DEFAULT '' COMMENT '商家 / 官方回复',
  audit_at     DATETIME        NULL,
  created_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  goods_id     BIGINT UNSIGNED GENERATED ALWAYS AS (IF(target_type = 'goods', target_id, NULL)) STORED
               COMMENT '商品评论的商品主键（生成列，仅 goods 有值，外键指向 t_goods）',
  PRIMARY KEY (id),
  UNIQUE KEY uk_cm_order_target (order_no, target_id),
  KEY idx_type_status (target_type, status, created_at),
  KEY idx_target (target_type, target_id),
  KEY idx_cm_goods (goods_id, status, created_at),
  CONSTRAINT fk_cm_goods FOREIGN KEY (goods_id) REFERENCES t_goods (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='全部评论（target_type 区分商品 / 文章 / 种草 / 帖子 / 动态）';

/* ---------- 2) 老库升级：补列、补索引、搬旧表 ---------- */
DROP PROCEDURE IF EXISTS sp_unify_comment;
DELIMITER $$
CREATE PROCEDURE sp_unify_comment()
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_comment' AND COLUMN_NAME = 'order_no') THEN
    ALTER TABLE t_comment ADD COLUMN order_no VARCHAR(40) NULL DEFAULT NULL
      COMMENT '商品评论的订单号；内容评论为 NULL' AFTER target_title;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_comment' AND COLUMN_NAME = 'rating') THEN
    ALTER TABLE t_comment ADD COLUMN rating TINYINT NULL DEFAULT NULL
      COMMENT '商品评分 1~5；内容评论为 NULL' AFTER user_key;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_comment' AND COLUMN_NAME = 'goods_id') THEN
    ALTER TABLE t_comment ADD COLUMN goods_id BIGINT UNSIGNED
      GENERATED ALWAYS AS (IF(target_type = 'goods', target_id, NULL)) STORED
      COMMENT '商品评论的商品主键（生成列，仅 goods 有值）' AFTER created_at;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_comment' AND INDEX_NAME = 'uk_cm_order_target') THEN
    ALTER TABLE t_comment ADD UNIQUE KEY uk_cm_order_target (order_no, target_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_comment' AND INDEX_NAME = 'idx_cm_goods') THEN
    ALTER TABLE t_comment ADD KEY idx_cm_goods (goods_id, status, created_at);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_comment'
        AND CONSTRAINT_NAME = 'fk_cm_goods' AND CONSTRAINT_TYPE = 'FOREIGN KEY') THEN
    ALTER TABLE t_comment ADD CONSTRAINT fk_cm_goods
      FOREIGN KEY (goods_id) REFERENCES t_goods (id) ON DELETE CASCADE;
  END IF;

  /* 老表的列注释还写着「内容评论」，这里统一改成一张表五种类型的说明 */
  IF (SELECT TABLE_COMMENT FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_comment')
     <> '全部评论（target_type 区分商品 / 文章 / 种草 / 帖子 / 动态）' THEN
    ALTER TABLE t_comment
      MODIFY COLUMN target_type VARCHAR(20) NOT NULL DEFAULT 'article'
        COMMENT 'goods 商品 / article 文章 / note 种草 / post 帖子 / feed 动态',
      MODIFY COLUMN target_id BIGINT UNSIGNED NOT NULL DEFAULT 0
        COMMENT '评论对象主键：goods → t_goods.id，其余 → 对应内容表 id',
      MODIFY COLUMN target_title VARCHAR(200) NOT NULL DEFAULT ''
        COMMENT '商品名 / 内容标题快照',
      MODIFY COLUMN user_key VARCHAR(80) NOT NULL DEFAULT ''
        COMMENT '评论人标识（手机号或 App 用户标识）',
      MODIFY COLUMN reply VARCHAR(500) NOT NULL DEFAULT ''
        COMMENT '商家 / 官方回复',
      COMMENT = '全部评论（target_type 区分商品 / 文章 / 种草 / 帖子 / 动态）';
  END IF;

  /* 旧商品评论表整体搬过来后删除，库里只留一张评论表 */
  IF EXISTS (SELECT 1 FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_order_review') THEN
    INSERT INTO t_comment
      (target_type, target_id, target_title, order_no, user_name, user_key,
       rating, content, imgs, status, reply, created_at, audit_at)
    SELECT 'goods', r.goods_id, COALESCE(NULLIF(g.name, ''), r.goods_name),
      r.order_no, r.user_name, r.phone, r.rating, r.content,
      CASE WHEN r.imgs IS NULL OR r.imgs = '' THEN JSON_ARRAY()
           ELSE CAST(CONCAT('["', REPLACE(r.imgs, ',', '","'), '"]') AS JSON) END,
      r.status, r.reply, r.created_at, r.audit_at
    FROM t_order_review r
    LEFT JOIN t_goods g ON g.id = r.goods_id
    WHERE r.goods_id > 0
      AND NOT EXISTS (SELECT 1 FROM t_comment c
        WHERE c.target_type = 'goods' AND c.order_no = r.order_no AND c.target_id = r.goods_id);
    DROP TABLE t_order_review;
  END IF;
END$$
DELIMITER ;
CALL sp_unify_comment();
DROP PROCEDURE sp_unify_comment;

/* ---------- 3) 内容评论演示数据（文章 / 种草 / 帖子 / 动态） ---------- */
INSERT INTO t_comment
  (target_type, target_id, target_title, user_name, user_key, content, imgs, likes, status, reply, audit_at, created_at)
SELECT * FROM (
  SELECT 'article' AS target_type, 1 AS target_id,
    '0-6 个月喂养时间表：按月龄对照，不用再问人' AS target_title,
    '小满妈妈' AS user_name, '13800000001' AS user_key,
    '按这个表喂了一个月，夜里醒的次数明显少了，谢谢整理！' AS content,
    '[]' AS imgs, 12 AS likes, '已通过' AS status, '能帮上就好，后面添加辅食还有一篇 30 天计划～' AS reply,
    DATE_SUB(NOW(), INTERVAL 26 HOUR) AS audit_at, DATE_SUB(NOW(), INTERVAL 30 HOUR) AS created_at
  UNION ALL SELECT 'article', 2, '辅食添加 30 天计划：从第一口米粉到自主进食',
    '糖糖妈咪', '13800000002', '第 5 天加南瓜泥，宝宝居然主动张嘴了，这个节奏真不错', '[]', 9, '已通过', '',
    DATE_SUB(NOW(), INTERVAL 3 DAY), DATE_SUB(NOW(), INTERVAL 3 DAY)
  UNION ALL SELECT 'article', 2, '辅食添加 30 天计划：从第一口米粉到自主进食',
    '新手妈妈小舟', '', '米粉用多少度的水冲？文中没写清楚，怕冲成疙瘩', '[]', 2, '待审核', '', NULL,
    DATE_SUB(NOW(), INTERVAL 5 HOUR)
  UNION ALL SELECT 'article', 5, '宝宝湿疹反复？先排查这 5 个日常诱因',
    '果果妈咪', '15617487133', '我家也是反复，换了洗衣液、把地毯收了之后好很多', '[]', 7, '已通过', '',
    DATE_SUB(NOW(), INTERVAL 2 DAY), DATE_SUB(NOW(), INTERVAL 2 DAY)
  UNION ALL SELECT 'article', 6, '囤货清单：这 8 类母婴用品真的不用买贵的',
    '团子麻麻', '13800000001', '想囤货的姐妹加我微信 abc123，内部价', '[]', 0, '已驳回', '', NULL,
    DATE_SUB(NOW(), INTERVAL 9 HOUR)
  UNION ALL SELECT 'article', 25, '牛逼',
    '一颗小奶糖', '', '标题能不能正经点，这是育儿社区不是贴吧', '[]', 1, '待审核', '', NULL,
    DATE_SUB(NOW(), INTERVAL 2 HOUR)
  UNION ALL SELECT 'note', 1, '6 个月第一口米粉，我踩过的 3 个坑',
    '米粒儿妈妈', '13800000001', '同款米粉，按你说的先稀后稠，宝宝接受度好多了', '[]', 15, '已通过',
    '对，第一周宁可稀一点，别急着加量～', DATE_SUB(NOW(), INTERVAL 4 DAY), DATE_SUB(NOW(), INTERVAL 4 DAY)
  UNION ALL SELECT 'note', 2, '花王、尤妮佳、帮宝适，我家夜用实测一个月',
    '双胎妈妈阿May', '', '夜用确实花王最能装，双胎一晚上两片就够', '[]', 21, '已通过', '',
    DATE_SUB(NOW(), INTERVAL 6 DAY), DATE_SUB(NOW(), INTERVAL 6 DAY)
  UNION ALL SELECT 'note', 3, '断夜奶第 7 天，终于睡了整觉',
    '新手妈妈小舟', '', '第 3 天破功了，半夜哭到干呕，求经验', '[]', 3, '待审核', '', NULL,
    DATE_SUB(NOW(), INTERVAL 8 HOUR)
  UNION ALL SELECT 'note', 5, '双胎推车实测：能塞进后备箱的只有这两款',
    '糖糖妈咪', '13800000002', '求型号！我家后备箱也小', '["assets/goods/appliance.png"]', 6, '已通过',
    '文里两款都标了型号，第二款收起来更短一些', DATE_SUB(NOW(), INTERVAL 26 HOUR), DATE_SUB(NOW(), INTERVAL 28 HOUR)
  UNION ALL SELECT 'note', 7, '辅食机用了半年，我后悔买贵的那台',
    '果果妈咪', '15617487133', '贵的真的更好用吗？正在纠结要不要一步到位', '[]', 4, '待审核', '', NULL,
    DATE_SUB(NOW(), INTERVAL 14 HOUR)
  UNION ALL SELECT 'post', 1, '宝宝 4 个月夜里频繁醒，是猛长期还是缺钙？',
    '米粒儿妈妈', '13800000001', '我们家也是 4 个月开始频繁醒，儿保医生说这个月龄正常，别急着补钙', '[]', 11, '已通过', '',
    DATE_SUB(NOW(), INTERVAL 2 DAY), DATE_SUB(NOW(), INTERVAL 2 DAY)
  UNION ALL SELECT 'post', 2, '8 个月能吃蛋黄吗？家里老人说会过敏',
    '团子麻麻', '13800000001', '8 个月可以吃了，先从四分之一开始，观察三天没问题再加量', '[]', 8, '已通过', '',
    DATE_SUB(NOW(), INTERVAL 3 DAY), DATE_SUB(NOW(), INTERVAL 3 DAY)
  UNION ALL SELECT 'post', 4, '杭州西湖区，周末有没有一起遛娃的？',
    '爸爸', '', '同西湖区，加个微信约起来 xiaoxiao888', '[]', 0, '已驳回', '', NULL,
    DATE_SUB(NOW(), INTERVAL 20 HOUR)
  UNION ALL SELECT 'post', 9, '宝宝睡觉总踢被子，睡袋有用吗',
    '一颗小奶糖', '', '睡袋真的有用，买了分腿的之后一晚上不用起来盖被子', '[]', 5, '待审核', '', NULL,
    DATE_SUB(NOW(), INTERVAL 6 HOUR)
  UNION ALL SELECT 'feed', 1, '今天第一次给团子做南瓜米糊，吃了一半糊了一脸，但是好开心。',
    '果果妈咪', '15617487133', '哈哈哈同款糊一脸，围兜都救不回来', '[]', 3, '已通过', '',
    DATE_SUB(NOW(), INTERVAL 2 DAY), DATE_SUB(NOW(), INTERVAL 2 DAY)
  UNION ALL SELECT 'feed', 2, '夜奶终于断了，纪念一下这个历史性时刻！',
    '新手妈妈小舟', '', '恭喜！接整觉，我家还在三点准时开饭', '[]', 4, '已通过', '',
    DATE_SUB(NOW(), INTERVAL 26 HOUR), DATE_SUB(NOW(), INTERVAL 26 HOUR)
  UNION ALL SELECT 'feed', 3, '新手妈妈求助：宝宝 3 个月，白天一放下就醒，是不是我抱太多',
    '双胎妈妈阿May', '', '可能是惊跳反射，裹襁褓 + 白噪音试试，不一定是抱多了', '[]', 2, '待审核', '', NULL,
    DATE_SUB(NOW(), INTERVAL 11 HOUR)
  UNION ALL SELECT 'feed', 5, '果果今天自己拿勺子吃饭了，虽然桌上比嘴里多。',
    '小满妈妈', '13800000001', '太棒了，我们家还在扔勺子阶段', '[]', 6, '已通过', '',
    DATE_SUB(NOW(), INTERVAL 4 DAY), DATE_SUB(NOW(), INTERVAL 4 DAY)
) seed
WHERE NOT EXISTS (SELECT 1 FROM t_comment WHERE target_type <> 'goods');

/* ---------- 4) 商品评价：先补真实已完成订单，再挂评价 ---------- */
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

INSERT INTO t_comment
  (target_type, target_id, target_title, order_no, user_name, user_key, rating, content, imgs, status, reply, created_at, audit_at)
SELECT 'goods', g.id, g.name, s.order_no, s.user_name, s.phone, s.rating, s.content,
  JSON_ARRAY(), s.status, s.reply, s.created_at, s.audit_at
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
  SELECT 1 FROM t_comment c
  WHERE c.target_type = 'goods' AND c.order_no = s.order_no AND c.target_id = g.id
);

/* ---------- 5) 商品评论数回写：只算 target_type='goods' 且已通过 ---------- */
UPDATE t_goods g
  LEFT JOIN (SELECT target_id, COUNT(*) AS n FROM t_comment
    WHERE target_type = 'goods' AND status = '已通过' GROUP BY target_id) r
    ON r.target_id = g.id
  SET g.comments = COALESCE(r.n, 0);

/* ---------- 6) 自检 ---------- */
SELECT '全部评论' AS 项目, COUNT(*) AS 条数 FROM t_comment
UNION ALL SELECT CONCAT('  ', target_type), COUNT(*) FROM t_comment GROUP BY target_type
UNION ALL SELECT CONCAT('  ', status), COUNT(*) FROM t_comment GROUP BY status;

SELECT COUNT(*) AS 无主商品评论 FROM t_comment c
  LEFT JOIN t_goods g ON g.id = c.goods_id
  WHERE c.target_type = 'goods' AND g.id IS NULL;
