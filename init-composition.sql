-- 商品成分表初始化脚本（运营后台「商品管理 - 商品成分信息」子菜单）
-- 目标：MySQL 8.0 · 库 mama_shop · 字符集 utf8mb4
-- 执行：mysql -u root -p -D mama_shop < init-composition.sql
-- 也可双击同目录的「初始化商品成分.bat」

USE mama_shop;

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

-- 按现有商品分类批量生成示例成分（已存在的 goods_id 不覆盖，保留运营端手填内容）
INSERT INTO t_goods_composition
  (goods_id, name, ingredients, nutrition, allergen, origin, shelf_life, `usage`, notice)
SELECT g.id, g.name,
  CASE
    WHEN g.category LIKE '%奶粉%' THEN '生牛乳、乳清蛋白粉、乳糖、益生菌、维生素A、维生素D、钙'
    WHEN g.category LIKE '%辅食%' THEN '大米、南瓜、胡萝卜、铁、锌、维生素B族'
    WHEN g.category LIKE '%纸尿裤%' OR g.category LIKE '%尿裤%' THEN '无纺布、高分子吸水树脂、透气底膜、弹性腰围'
    WHEN g.category LIKE '%洗护%' OR g.category LIKE '%护肤%' THEN '水、甘油、椰油酰谷氨酸钠、泛醇、积雪草提取物'
    ELSE '主要原料（示例）、维生素、矿物质'
  END,
  '每 100g 含：蛋白质 12g、脂肪 18g、碳水化合物 55g、钙 400mg（示例数据）',
  CASE WHEN g.category LIKE '%奶粉%' THEN '含乳制品；对牛奶蛋白过敏者慎用' ELSE '暂无已知过敏原（示例）' END,
  '中国 · 黑龙江',
  '24 个月',
  '按包装建议用量冲调 / 食用，开封后密封冷藏',
  '请置于阴凉干燥处，避免阳光直射；开封后 4 周内食用完毕'
FROM t_goods g
WHERE NOT EXISTS (SELECT 1 FROM t_goods_composition c WHERE c.goods_id = g.id);

SELECT CONCAT('商品成分表就绪，已录入 ', COUNT(*), ' 条') AS result FROM t_goods_composition;
