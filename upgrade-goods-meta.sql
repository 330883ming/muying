-- 商品表升级：新增 brand（品牌）与 tags（外观标签）
-- 目标：MySQL 8.0 · 库 mama_shop · 字符集 utf8mb4
-- 执行：mysql -u root -p --default-character-set=utf8mb4 -D mama_shop < upgrade-goods-meta.sql
-- 也可双击同目录的「升级商品品牌标签.bat」
-- 特性：可重复执行（加列/索引先查 information_schema；回填只填空值，不覆盖人工录入）
-- 说明：不新建任何表，全部在既有 t_goods 上改造

USE mama_shop;

SET @db = DATABASE();

/* ========== 1. 加字段：brand ========== */
SET @s = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=@db AND TABLE_NAME='t_goods' AND COLUMN_NAME='brand')=0,
  'ALTER TABLE t_goods ADD COLUMN brand VARCHAR(40) NOT NULL DEFAULT '''' COMMENT ''品牌（规范中文名，空=未录入）'' AFTER category',
  'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

/* ========== 2. 加字段：tags ========== */
SET @s = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=@db AND TABLE_NAME='t_goods' AND COLUMN_NAME='tags')=0,
  'ALTER TABLE t_goods ADD COLUMN tags VARCHAR(255) NOT NULL DEFAULT '''' COMMENT ''外观/属性标签，逗号分隔：纯棉,连体衣,浅粉'' AFTER brand',
  'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

/* ========== 3. 加索引：品牌检索 ========== */
SET @s = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA=@db AND TABLE_NAME='t_goods' AND INDEX_NAME='idx_goods_brand')=0,
  'ALTER TABLE t_goods ADD KEY idx_goods_brand (brand)',
  'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

/* ========== 4. 回填品牌：名称前缀 / 英文别名 → 规范中文名 ==========
   只填空值，人工已填的不动。以后运营录入带品牌的新商品，重跑本脚本即可自动归一化。 */
UPDATE t_goods SET brand = CASE
  WHEN name LIKE '爱他美%'  OR name LIKE '%Aptamil%'   THEN '爱他美'
  WHEN name LIKE '飞鹤%'    OR name LIKE '%飞鹤%'       THEN '飞鹤'
  WHEN name LIKE '帮宝适%'  OR name LIKE '%Pampers%'    THEN '帮宝适'
  WHEN name LIKE '好奇%'    OR name LIKE '%Huggies%'    THEN '好奇'
  WHEN name LIKE '花王%'    OR name LIKE '%Merries%'    THEN '花王'
  WHEN name LIKE '尤妮佳%'  OR name LIKE '%Moony%'      THEN '尤妮佳'
  WHEN name LIKE '美赞臣%'  OR name LIKE '%MeadJohnson%' THEN '美赞臣'
  WHEN name LIKE '惠氏%'    OR name LIKE '%Wyeth%'      THEN '惠氏'
  WHEN name LIKE '雅培%'    OR name LIKE '%Abbott%'     THEN '雅培'
  WHEN name LIKE '雀巢%'    OR name LIKE '%Nestle%'     THEN '雀巢'
  WHEN name LIKE 'A2%'      OR name LIKE 'a2%'          THEN 'A2'
  WHEN name LIKE '合生元%'  OR name LIKE '%Biostime%'   THEN '合生元'
  WHEN name LIKE '君乐宝%'                              THEN '君乐宝'
  WHEN name LIKE '贝因美%'                              THEN '贝因美'
  WHEN name LIKE '大王%'    OR name LIKE '%GOO.N%'      THEN '大王'
  WHEN name LIKE '贝亲%'    OR name LIKE '%Pigeon%'     THEN '贝亲'
  WHEN name LIKE '新安怡%'  OR name LIKE '%Avent%'      THEN '新安怡'
  WHEN name LIKE '美德乐%'  OR name LIKE '%Medela%'     THEN '美德乐'
  WHEN name LIKE '世喜%'                                THEN '世喜'
  WHEN name LIKE '可么多么%' OR name LIKE '%Comotomo%'  THEN '可么多么'
  WHEN name LIKE '好孩子%'  OR name LIKE '%Goodbaby%'   THEN '好孩子'
  WHEN name LIKE 'babycare%' OR name LIKE 'BABYCARE%'   THEN 'babycare'
  WHEN name LIKE '可优比%'                              THEN '可优比'
  WHEN name LIKE '艾维诺%'  OR name LIKE '%Aveeno%'     THEN '艾维诺'
  WHEN name LIKE '妙思乐%'  OR name LIKE '%Mustela%'    THEN '妙思乐'
  WHEN name LIKE '丝塔芙%'  OR name LIKE '%Cetaphil%'   THEN '丝塔芙'
  WHEN name LIKE '红色小象%'                            THEN '红色小象'
  WHEN name LIKE '戴可思%'                              THEN '戴可思'
  WHEN name LIKE '松达%'                                THEN '松达'
  WHEN name LIKE '青蛙王子%'                            THEN '青蛙王子'
  WHEN name LIKE '强生%'    OR name LIKE '%Johnson%'    THEN '强生'
  ELSE brand END
WHERE brand = '';

/* ========== 5. 生成 tags：关键词命中（材质 / 款式 / 颜色） ==========
   关键词按「越具体越靠前」排列，命中多个时按顺序拼接；只填空值。 */
SET SESSION group_concat_max_len = 8192;

DROP TEMPORARY TABLE IF EXISTS tmp_goods_tag;
CREATE TEMPORARY TABLE tmp_goods_tag (
  id   BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  kws  VARCHAR(255) NOT NULL DEFAULT ''
);

INSERT INTO tmp_goods_tag (id, kws)
SELECT g.id, GROUP_CONCAT(k.kw ORDER BY k.n SEPARATOR ',')
FROM t_goods g
JOIN JSON_TABLE('[
  "配方奶粉","羊奶粉","水解奶粉","早产儿奶粉","成长奶粉","有机奶粉","有机",
  "纸尿裤","拉拉裤","夜用","试用装",
  "高铁米粉","米粉","果泥","肉泥","营养面条","磨牙饼干","溶豆","肉松","核桃油","胚芽米","果蔬面粉",
  "洗发沐浴","润肤乳","护臀霜","保湿面霜","面霜","湿疹修护","洗衣液","手口湿巾","棉柔巾","泡泡浴","防晒霜","牙膏","浴巾",
  "牙胶","摇铃","安抚玩偶","积木","洗澡玩具","健身架","拼图","故事机","手抓球","音乐启蒙",
  "连体衣","睡袋","袜子","胎帽","口水巾","包被","爬服","和尚服",
  "玻璃奶瓶","PPSU 奶瓶","奶瓶","奶嘴","吸管杯","保温碗","勺叉","清洗剂","奶瓶刷",
  "高景观推车","轻便推车","推车","安全座椅","背带","腰凳","妈咪包",
  "调奶器","消毒柜","暖奶器","辅食机","理发器","加湿器","电动牙刷",
  "洞洞书","布书","认知卡片","点读笔","贴纸书",
  "床中床","隔尿垫","定型枕","薄被","凉席",
  "纯棉","有机棉","纱布","硅胶","食品级","玻璃","PPSU","无添加","冰丝",
  "超薄","透气","防胀气","可水洗","加厚","便携","可折叠","恒温",
  "浅粉","浅蓝","米白","星月蓝","胡萝卜","白色","浅黄","灰色","黑色","深蓝","蓝粉","粉色","混色","云朵粉"
]', '$[*]' COLUMNS(n FOR ORDINALITY, kw VARCHAR(40) PATH '$')) k
  ON g.name LIKE CONCAT('%', k.kw, '%') OR g.spec LIKE CONCAT('%', k.kw, '%')
GROUP BY g.id;

UPDATE t_goods g
LEFT JOIN tmp_goods_tag t ON t.id = g.id
SET g.tags = CONCAT_WS(',', NULLIF(g.category,''), NULLIF(COALESCE(t.kws,''),''))
WHERE g.tags = '';

DROP TEMPORARY TABLE tmp_goods_tag;

/* ========== 6. 生成 tags：段位 / 月龄 / 尺码 / 规格（正则抽取） ========== */
UPDATE t_goods SET tags = CONCAT_WS(',', NULLIF(tags,''),
  REGEXP_SUBSTR(name, '[1-4]段'),
  REPLACE(REGEXP_SUBSTR(name, '[0-9]+个月[[:space:]]*-[[:space:]]*[0-9]+[[:space:]]*岁'), ' ', ''),
  REPLACE(REGEXP_SUBSTR(name, '[0-9]+[[:space:]]*-[[:space:]]*[0-9]+[[:space:]]*(个月|岁)'), ' ', ''),
  REGEXP_SUBSTR(name, '[0-9]+个月[+]'),
  REGEXP_SUBSTR(name, '[0-9]+岁以上'),
  CASE WHEN spec REGEXP '^(NB|XL|L|M|S)[[:space:]]*/'
       THEN TRIM(SUBSTRING_INDEX(spec, '/', 1)) END,
  REPLACE(REGEXP_SUBSTR(spec, '[0-9.]+[[:space:]]*(ml|g|L|kg|cm|片|抽|张|册|件|包|条|双)'), ' ', '')
) WHERE tags <> '';

/* ========== 7. 结果核对 ========== */
SELECT CONCAT('商品表升级完成：共 ', COUNT(*), ' 条；品牌已填 ',
  SUM(CASE WHEN brand <> '' THEN 1 ELSE 0 END), ' 条；标签已生成 ',
  SUM(CASE WHEN tags <> '' THEN 1 ELSE 0 END), ' 条') AS result
FROM t_goods;
