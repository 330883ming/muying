-- ============================================================
-- 给 t_goods 商品图片字段填充「每品类一张」的本地商品图
-- 图片由 AI 生成，存放于 assets/goods/，仅用于本地 demo
-- 幂等：可重复执行；只更新 imagery 为空或为旧占位值的行
-- ============================================================

UPDATE t_goods SET image = '/assets/goods/milkpowder.png' WHERE category = '奶粉'   AND (image = '' OR image LIKE '/assets/goods/%');
UPDATE t_goods SET image = '/assets/goods/diaper.png'     WHERE category = '尿裤'   AND (image = '' OR image LIKE '/assets/goods/%');
UPDATE t_goods SET image = '/assets/goods/food.png'       WHERE category = '辅食'   AND (image = '' OR image LIKE '/assets/goods/%');
UPDATE t_goods SET image = '/assets/goods/toy.png'        WHERE category = '玩具'   AND (image = '' OR image LIKE '/assets/goods/%');
UPDATE t_goods SET image = '/assets/goods/wash.png'       WHERE category = '洗护'   AND (image = '' OR image LIKE '/assets/goods/%');
UPDATE t_goods SET image = '/assets/goods/clothing.png'   WHERE category = '服饰'   AND (image = '' OR image LIKE '/assets/goods/%');
UPDATE t_goods SET image = '/assets/goods/feeding.png'    WHERE category = '喂养'   AND (image = '' OR image LIKE '/assets/goods/%');
UPDATE t_goods SET image = '/assets/goods/travel.png'     WHERE category = '出行'   AND (image = '' OR image LIKE '/assets/goods/%');
UPDATE t_goods SET image = '/assets/goods/appliance.png'  WHERE category = '家电'   AND (image = '' OR image LIKE '/assets/goods/%');
UPDATE t_goods SET image = '/assets/goods/education.png'  WHERE category = '早教'   AND (image = '' OR image LIKE '/assets/goods/%');
UPDATE t_goods SET image = '/assets/goods/bedding.png'    WHERE category = '家纺'   AND (image = '' OR image LIKE '/assets/goods/%');

-- 校验：各品类图片覆盖
SELECT category, COUNT(*) AS cnt, SUM(image <> '') AS with_image
FROM t_goods GROUP BY category ORDER BY category;
