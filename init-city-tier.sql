-- 城市等级（规则配置 → 城市等级）
-- 报销标准按「城市等级」存，等级本身可自定义：名称、包含哪些城市、是否兜底都能改。
-- 幂等：表不存在才建；已有等级数据就完全不动，避免冲掉手工改过的城市清单。
USE mama_shop;

CREATE TABLE IF NOT EXISTS t_city_tier (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tier_code   VARCHAR(8)   NOT NULL COMMENT '标准表引用的等级代码，0 本地 / 9 不分城市 为内置语义',
  tier_name   VARCHAR(30)  NOT NULL DEFAULT '' COMMENT '显示名称，如 一线 / 新一线 / 二线',
  cities      TEXT         COMMENT '包含的城市，英文逗号分隔；空=不细分城市',
  is_fallback TINYINT      NOT NULL DEFAULT 0 COMMENT '1 兜底等级：没被任何等级列出的城市按这一档',
  remark      VARCHAR(200) NOT NULL DEFAULT '',
  status      TINYINT      NOT NULL DEFAULT 1 COMMENT '1 启用 / 0 停用',
  sort_no     INT          NOT NULL DEFAULT 0,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_tier_code (tier_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='城市等级（可自定义名称与城市清单）';

INSERT INTO t_city_tier (tier_code, tier_name, cities, is_fallback, remark, status, sort_no)
SELECT s.a, s.b, s.c, s.d, s.e, 1, s.f
FROM (
  SELECT '1' AS a, '一线' AS b, '北京,上海,广州,深圳' AS c, 0 AS d, '一线城市，住宿与交通标准最高' AS e, 10 AS f
  UNION ALL SELECT '2', '二线',
    '天津,重庆,杭州,宁波,南京,苏州,无锡,成都,武汉,西安,济南,青岛,福州,厦门,泉州,长沙,郑州,沈阳,大连,合肥,南昌,南宁,昆明,贵阳,石家庄,太原,哈尔滨,长春,呼和浩特,乌鲁木齐,兰州,海口,三亚,银川,西宁,拉萨,东莞,佛山,珠海',
    0, '省会 / 新一线 / 计划单列市', 20
  UNION ALL SELECT '3', '三线及以下', '', 1, '没有单独列进上面等级的城市，都按这一档执行', 30
) s
WHERE NOT EXISTS (SELECT 1 FROM t_city_tier);
