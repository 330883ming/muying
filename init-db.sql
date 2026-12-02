-- 母婴电商 App / 运营后台 数据库初始化脚本
-- 目标：MySQL 8.0  ·  端口 3306  ·  库名 mama_shop  ·  字符集 utf8mb4
-- 执行：mysql -u root -p < init-db.sql

CREATE DATABASE IF NOT EXISTS mama_shop
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_unicode_ci;

USE mama_shop;

-- 商品表（对应运营端「商品管理」列表字段）
CREATE TABLE IF NOT EXISTS t_goods (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '商品ID',
  name        VARCHAR(120)    NOT NULL                COMMENT '商品名称',
  spec        VARCHAR(80)     NOT NULL DEFAULT ''     COMMENT '规格',
  category    VARCHAR(40)     NOT NULL DEFAULT ''     COMMENT '分类',
  brand       VARCHAR(40)     NOT NULL DEFAULT ''     COMMENT '品牌（规范中文名，空=未录入）',
  tags        VARCHAR(255)    NOT NULL DEFAULT ''     COMMENT '外观/属性标签，逗号分隔：纯棉,连体衣,浅粉',
  price       DECIMAL(10,2)   NOT NULL DEFAULT 0      COMMENT '价格',
  stock       INT             NOT NULL DEFAULT 0      COMMENT '库存',
  favorite    INT             NOT NULL DEFAULT 0      COMMENT '收藏量',
  share       INT             NOT NULL DEFAULT 0      COMMENT '转发量',
  comments    INT             NOT NULL DEFAULT 0      COMMENT '评论量',
  image       VARCHAR(255)    NOT NULL DEFAULT ''     COMMENT '商品图片',
  status      TINYINT         NOT NULL DEFAULT 1      COMMENT '1上架 0下架',
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_goods_cat (category),
  KEY idx_goods_brand (brand),
  KEY idx_goods_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='商品表';

-- 商品成分表（对应运营端「商品管理 - 商品成分信息」子菜单，与 t_goods 按 goods_id 一对一）
CREATE TABLE IF NOT EXISTS t_goods_composition (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  goods_id     BIGINT UNSIGNED NOT NULL                COMMENT '关联商品ID',
  name         VARCHAR(120)    NOT NULL DEFAULT ''     COMMENT '商品名称（冗余，便于展示）',
  ingredients  TEXT                                    COMMENT '主要成分',
  nutrition    TEXT                                    COMMENT '营养成分',
  allergen     VARCHAR(255)    NOT NULL DEFAULT ''     COMMENT '过敏原提示',
  origin       VARCHAR(120)    NOT NULL DEFAULT ''     COMMENT '产地',
  shelf_life   VARCHAR(80)     NOT NULL DEFAULT ''     COMMENT '保质期',
  `usage`      TEXT                                    COMMENT '使用方法',
  notice       TEXT                                    COMMENT '注意事项',
  created_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_comp_goods (goods_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='商品成分表';

-- 订单表（对应运营端「订单管理」列表字段）
CREATE TABLE IF NOT EXISTS t_orders (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  order_no      VARCHAR(40)     NOT NULL                COMMENT '订单号',
  user_name     VARCHAR(60)     NOT NULL                COMMENT '用户',
  phone         VARCHAR(20)     NOT NULL DEFAULT ''     COMMENT '手机号',
  items         JSON            DEFAULT NULL            COMMENT '商品明细 [{id,name,q}]',
  qty           INT             NOT NULL DEFAULT 0      COMMENT '件数',
  goods_amount  DECIMAL(10,2)   NOT NULL DEFAULT 0      COMMENT '商品总额',
  discount      DECIMAL(10,2)   NOT NULL DEFAULT 0      COMMENT '优惠',
  freight       DECIMAL(10,2)   NOT NULL DEFAULT 0      COMMENT '运费',
  amount        DECIMAL(10,2)   NOT NULL DEFAULT 0      COMMENT '实付金额',
  pay_method    VARCHAR(30)     NOT NULL DEFAULT ''     COMMENT '支付方式',
  status        VARCHAR(20)     NOT NULL DEFAULT '待付款' COMMENT '订单状态',
  address       VARCHAR(255)    NOT NULL DEFAULT ''     COMMENT '收货地址',
  created_at    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_order_no (order_no),
  KEY idx_order_status (status),
  KEY idx_order_user (user_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='订单表';

-- 用户表
CREATE TABLE IF NOT EXISTS t_users (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  openid      VARCHAR(64)     NOT NULL DEFAULT '' COMMENT '微信openid',
  nickname    VARCHAR(60)     NOT NULL            COMMENT '昵称',
  phone       VARCHAR(20)     NOT NULL DEFAULT '',
  avatar      VARCHAR(255)    NOT NULL DEFAULT '',
  baby_month  INT             DEFAULT NULL        COMMENT '宝宝月龄',
  level       VARCHAR(20)     NOT NULL DEFAULT '普通用户',
  points      INT             NOT NULL DEFAULT 0   COMMENT '积分',
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_user_openid (openid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户表';

-- 活动表：单表存储六类活动，type 字段区分 满减/满折/满赠券/拼团/秒杀/优惠券
CREATE TABLE IF NOT EXISTS t_activity (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  code          VARCHAR(30)     NOT NULL DEFAULT '' COMMENT '活动编号',
  title         VARCHAR(120)    NOT NULL COMMENT '活动标题',
  type          VARCHAR(30)     NOT NULL DEFAULT '' COMMENT '类型：满减/满折/满赠券/拼团/秒杀/优惠券',
  audience      VARCHAR(40)     NOT NULL DEFAULT '普通用户' COMMENT '适用人群：普通用户/会员/白金会员（包含关系）',
  brand         VARCHAR(60)     NOT NULL DEFAULT '全部品牌' COMMENT '适用品牌',
  category      VARCHAR(60)     NOT NULL DEFAULT '全部分类' COMMENT '适用分类',
  goods         VARCHAR(255)    NOT NULL DEFAULT '全场商品' COMMENT '绑定商品',
  start_at      DATETIME        DEFAULT NULL,
  end_at        DATETIME        DEFAULT NULL,
  status        TINYINT         NOT NULL DEFAULT 1 COMMENT '1上架 0下架',
  visible       TINYINT         NOT NULL DEFAULT 1 COMMENT '1显示 0隐藏',
  threshold     DECIMAL(10,2)   NOT NULL DEFAULT 0 COMMENT '满额门槛',
  off_amount    DECIMAL(10,2)   NOT NULL DEFAULT 0 COMMENT '减免金额',
  discount      DECIMAL(5,2)    NOT NULL DEFAULT 0 COMMENT '折扣',
  gift_amount   DECIMAL(10,2)   NOT NULL DEFAULT 0 COMMENT '赠券面额',
  people        INT             NOT NULL DEFAULT 0 COMMENT '成团人数',
  price         DECIMAL(10,2)   NOT NULL DEFAULT 0 COMMENT '活动价',
  stock         INT             NOT NULL DEFAULT 0 COMMENT '库存',
  coupon_amount DECIMAL(10,2)   NOT NULL DEFAULT 0 COMMENT '券面额',
  created_at    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_activity_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='活动表';

-- 文章表
CREATE TABLE IF NOT EXISTS t_article (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  title       VARCHAR(150)    NOT NULL,
  author      VARCHAR(60)     NOT NULL DEFAULT '',
  category    VARCHAR(40)     NOT NULL DEFAULT '',
  content     TEXT,
  views       INT             NOT NULL DEFAULT 0,
  status      VARCHAR(20)     NOT NULL DEFAULT '已发布',
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='文章表';

-- 种草表
CREATE TABLE IF NOT EXISTS t_notes (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     BIGINT UNSIGNED NOT NULL DEFAULT 0,
  title       VARCHAR(150)    NOT NULL,
  content     TEXT,
  images      JSON            DEFAULT NULL,
  likes       INT             NOT NULL DEFAULT 0,
  status      VARCHAR(20)     NOT NULL DEFAULT '已发布',
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_notes_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='种草表';

-- 圈子表
CREATE TABLE IF NOT EXISTS t_circle (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name        VARCHAR(80)     NOT NULL COMMENT '圈子名称',
  description VARCHAR(255)    NOT NULL DEFAULT '',
  members     INT             NOT NULL DEFAULT 0,
  status      VARCHAR(20)     NOT NULL DEFAULT '正常',
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='圈子表';

-- 帖子表
CREATE TABLE IF NOT EXISTS t_posts (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  circle_id   BIGINT UNSIGNED NOT NULL DEFAULT 0,
  user_id     BIGINT UNSIGNED NOT NULL DEFAULT 0,
  title       VARCHAR(150)    NOT NULL DEFAULT '',
  content     TEXT,
  replies     INT             NOT NULL DEFAULT 0,
  top         TINYINT         NOT NULL DEFAULT 0 COMMENT '是否置顶',
  status      VARCHAR(20)     NOT NULL DEFAULT '正常',
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_posts_circle (circle_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='帖子表';

-- 动态表
CREATE TABLE IF NOT EXISTS t_feeds (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     BIGINT UNSIGNED NOT NULL DEFAULT 0,
  content     VARCHAR(500)    NOT NULL DEFAULT '',
  images      JSON            DEFAULT NULL,
  likes       INT             NOT NULL DEFAULT 0,
  status      VARCHAR(20)     NOT NULL DEFAULT '正常',
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_feeds_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='动态表';

-- 少量示例数据（固定 id + INSERT IGNORE，整个脚本可重复执行不会重复插入）
INSERT IGNORE INTO t_goods (id, name, spec, category, price, stock, favorite, share, comments) VALUES
  (1, '婴儿有机棉连体衣', '66cm / 浅粉', '服饰', 89.00, 120, 342, 58, 26),
  (2, 'A2 幼儿配方奶粉 2段', '400g / 罐', '奶粉', 268.00, 64, 891, 133, 75),
  (3, '超薄透气纸尿裤 L码', 'L / 54片', '尿裤', 139.00, 230, 512, 96, 41);

INSERT IGNORE INTO t_users (id, openid, nickname, phone, baby_month, level, points) VALUES
  (1, 'demo_openid_001', '小满妈妈', '13800000001', 11, '白金会员', 860),
  (2, 'demo_openid_002', '糖糖妈咪', '13800000002', 6, '会员', 320);

INSERT IGNORE INTO t_orders (id, order_no, user_name, phone, items, qty, goods_amount, discount, freight, amount, pay_method, status, address) VALUES
  (1, 'MM202611160001', '小满妈妈', '13800000001', JSON_ARRAY(JSON_OBJECT('id',1,'name','婴儿有机棉连体衣','q',1), JSON_OBJECT('id',2,'name','A2 幼儿配方奶粉 2段','q',2)), 3, 625.00, 20.00, 0.00, 605.00, '微信支付', '已发货', '上海市浦东新区示例路 100 号'),
  (2, 'MM202611160002', '糖糖妈咪', '13800000002', JSON_ARRAY(JSON_OBJECT('id',3,'name','超薄透气纸尿裤 L码','q',2)), 2, 278.00, 10.00, 8.00, 276.00, '支付宝', '待付款', '北京市朝阳区示例路 200 号');

INSERT IGNORE INTO t_circle (id, name, description, members) VALUES
  (1, '新手妈妈圈', '新手妈妈交流与答疑', 1280),
  (2, '辅食研究所', '辅食食谱与营养搭配', 864);

INSERT IGNORE INTO t_activity
  (id,code,title,type,audience,brand,category,goods,start_at,end_at,status,visible,threshold,off_amount)
VALUES
  (1,'MJ-001','新客礼盒 满199减60','满减','普通用户','爱他美','奶粉','爱他美 卓萃 幼儿配方奶粉 3段',
   '2026-11-01 00:00:00','2026-12-31 23:59:59',1,1,199,60);
-- 完整 40 条演示活动见 upgrade-activity.sql（双击「升级活动数据.bat」导入）

-- 商品表追加 20 条（固定 id + INSERT IGNORE，重复执行不会产生重复数据）
-- 注意：执行本文件必须带 --default-character-set=utf8mb4，否则中文会按 GBK 写入变乱码
INSERT IGNORE INTO t_goods (id, name, spec, category, price, stock, favorite, share, comments, image, status) VALUES
  ( 4, '新生儿配方奶粉 1段', '800g / 罐', '奶粉', 328.00, 80, 950, 180, 98, '', 1),
  ( 5, '宝宝辅食米粉 高钙配方', '258g / 盒', '辅食', 68.00, 220, 860, 150, 70, '', 1),
  ( 6, '拉拉裤 XL码 超薄透气', 'XL / 56片', '尿裤', 149.00, 260, 480, 90, 36, '', 1),
  ( 7, '婴儿安抚牙胶 食品级硅胶', '适合 3-18 个月', '玩具', 39.00, 500, 620, 110, 52, '', 1),
  ( 8, '宝宝辅食机 蒸煮搅拌一体', '多功能 / 白色', '辅食', 269.00, 45, 150, 28, 12, '', 1),
  ( 9, '婴儿洗衣液 无添加温和', '1.8L / 瓶', '洗护', 45.00, 350, 380, 60, 30, '', 1),
  (10, '儿童安全座椅 0-4岁', '正反双向安装', '出行', 1580.00, 20, 95, 12, 5, '', 1),
  (11, '婴儿睡袋 四季恒温款', '90cm / 云朵粉', '服饰', 129.00, 180, 260, 44, 20, '', 1),
  (12, '宝宝碗勺套装 吸盘碗', '食品级 PP / 4件', '辅食', 59.00, 280, 330, 55, 24, '', 1),
  (13, '婴儿湿疹修护面霜', '20g / 支', '洗护', 88.00, 150, 720, 130, 62, '', 1),
  (14, '婴儿高景观推车 可坐可躺', '避震 / 灰粉', '出行', 1099.00, 30, 180, 22, 10, '', 1),
  (15, '纸尿裤试用装 4片混合', 'NB-S-M 各规格', '尿裤', 9.90, 1000, 1500, 260, 120, '', 1),
  (16, '宝宝洞洞书绘本 0-3岁', '全套 6 册', '早教', 32.00, 420, 410, 70, 35, '', 1),
  (17, '婴儿恒温调奶器', '1.3L / 智能控温', '家电', 199.00, 60, 240, 38, 16, '', 1),
  (18, '宝宝牛肉松 无添加', '60g / 罐', '辅食', 26.00, 380, 190, 30, 15, '', 1),
  (19, '婴儿纯棉口水巾 10条装', '6层纱布 / 混色', '服饰', 35.00, 600, 540, 95, 48, '', 1),
  (20, '奶瓶清洗剂 食品级', '500ml / 泡沫型', '洗护', 32.00, 400, 260, 42, 21, '', 1),
  (21, '婴儿床中床 便携式', '0-12 个月 / 米白', '家纺', 399.00, 40, 130, 18, 8, '', 1),
  (22, '婴儿理发器 静音防水', '充电式 / 蓝粉', '家电', 79.00, 130, 350, 58, 26, '', 1),
  (23, '婴儿纯棉纱布浴巾 6层', '110x110cm / 单条', '洗护', 69.00, 300, 210, 33, 18, '', 1);

-- 以上 23 件是建库即有的最小商品集；完整的 223 件（含品牌 / 标签 / 品类图 / 评论数）
-- 由 rebuild-goods.sql 一次性重建，双击「重建商品数据.bat」即可，无需再叠加其它补数脚本。
