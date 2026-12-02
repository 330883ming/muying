-- 报销标准（规则配置 → 报销标准）
-- 结构：报销类型 × 本地/外地 × 城市等级（0 本地 / 1 一线 / 2 二线 / 3 三线及以下 / 9 不分城市）
-- 幂等：表不存在才建；同类型+范围+等级且未指定城市的通用标准已存在就跳过
USE mama_shop;

CREATE TABLE IF NOT EXISTS t_exp_std (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  std_type    VARCHAR(20)  NOT NULL DEFAULT 'hotel' COMMENT 'hotel 住宿 / traffic 差旅交通 / citytraffic 市内交通 / meal 餐饮补贴 / host 招待费 / office 办公用品 / other 其他',
  trip_scope  VARCHAR(10)  NOT NULL DEFAULT 'out' COMMENT 'local 本地 / out 外地 / none 不分城市',
  city_tier   VARCHAR(4)   NOT NULL DEFAULT '2' COMMENT '0 本地 / 1 一线 / 2 二线 / 3 三线及以下 / 9 不分城市',
  province    VARCHAR(20)  NOT NULL DEFAULT '' COMMENT '空=该等级通用；填了则只对该城市生效',
  city        VARCHAR(20)  NOT NULL DEFAULT '',
  amount      DECIMAL(12,2) NOT NULL DEFAULT 0 COMMENT '标准上限（元）',
  unit        VARCHAR(20)  NOT NULL DEFAULT '元/人/天' COMMENT '计量单位',
  level       VARCHAR(10)  NOT NULL DEFAULT 'warn' COMMENT 'block 直接驳回 / warn 提示复核',
  remark      VARCHAR(200) NOT NULL DEFAULT '',
  status      TINYINT      NOT NULL DEFAULT 1 COMMENT '1 启用 / 0 停用',
  sort_no     INT          NOT NULL DEFAULT 0,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_es (std_type, trip_scope, city_tier)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='报销标准（类型×城市等级）';

INSERT INTO t_exp_std (std_type, trip_scope, city_tier, province, city, amount, unit, level, remark, status, sort_no)
SELECT s.a, s.b, s.c, '', '', s.d, s.e, s.f, s.g, 1, 0
FROM (
  SELECT 'hotel' AS a, 'local' AS b, '0' AS c, 300 AS d, '元/人/晚' AS e, 'warn' AS f,
         '常驻地同城住宿按本地标准，超标需部门负责人说明' AS g
  UNION ALL SELECT 'hotel', 'out', '1', 600, '元/人/晚', 'block', '一线城市（北上广深）住宿标准'
  UNION ALL SELECT 'hotel', 'out', '2', 450, '元/人/晚', 'block', '二线城市（省会及新一线）住宿标准'
  UNION ALL SELECT 'hotel', 'out', '3', 320, '元/人/晚', 'warn',  '三线及以下城市住宿标准'
  UNION ALL SELECT 'traffic', 'local', '0', 200, '元/人/次', 'warn', '常驻地市内因公出行，优先公共交通'
  UNION ALL SELECT 'traffic', 'out', '1', 1200, '元/人/次', 'block', '一线城市往返城际交通（高铁二等座 / 经济舱）'
  UNION ALL SELECT 'traffic', 'out', '2', 900, '元/人/次', 'block', '二线城市往返城际交通'
  UNION ALL SELECT 'traffic', 'out', '3', 700, '元/人/次', 'warn',  '三线及以下城市往返城际交通'
  UNION ALL SELECT 'citytraffic', 'local', '0', 50, '元/人/天', 'warn', '常驻地市内交通，打车需说明事由'
  UNION ALL SELECT 'citytraffic', 'out', '1', 100, '元/人/天', 'warn', '一线城市市内交通（地铁 / 公交 / 打车）'
  UNION ALL SELECT 'citytraffic', 'out', '2', 80, '元/人/天', 'warn',  '二线城市市内交通'
  UNION ALL SELECT 'citytraffic', 'out', '3', 60, '元/人/天', 'warn',  '三线及以下城市市内交通'
  UNION ALL SELECT 'meal', 'local', '0', 80, '元/人/天', 'warn', '常驻地因公误餐补贴'
  UNION ALL SELECT 'meal', 'out', '1', 150, '元/人/天', 'warn', '一线城市出差餐补'
  UNION ALL SELECT 'meal', 'out', '2', 120, '元/人/天', 'warn', '二线城市出差餐补'
  UNION ALL SELECT 'meal', 'out', '3', 100, '元/人/天', 'warn', '三线及以下城市出差餐补'
  UNION ALL SELECT 'host', 'local', '0', 200, '元/人/次', 'warn', '本地招待客户，需注明对象与人数'
  UNION ALL SELECT 'host', 'out', '1', 300, '元/人/次', 'warn', '一线城市招待标准'
  UNION ALL SELECT 'host', 'out', '2', 250, '元/人/次', 'warn', '二线城市招待标准'
  UNION ALL SELECT 'host', 'out', '3', 200, '元/人/次', 'warn', '三线及以下城市招待标准'
  UNION ALL SELECT 'office', 'none', '9', 1500, '元/次', 'warn', '办公用品单次采购上限，大批量走统一采购'
  UNION ALL SELECT 'other', 'none', '9', 1000, '元/次', 'warn', '其他费用的默认上限，超标准转人工复核'
) s
WHERE NOT EXISTS (
  SELECT 1 FROM t_exp_std x
  WHERE x.std_type = s.a AND x.trip_scope = s.b AND x.city_tier = s.c AND x.province = '' AND x.city = ''
);
