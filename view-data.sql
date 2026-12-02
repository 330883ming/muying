-- mama_shop 数据速览（utf8mb4）
-- 双击「查看数据.bat」执行本脚本；控制台已切换到 UTF-8 (chcp 65001)，中文不会乱码

SELECT '== 各表数据量 ==' AS '';

SELECT (SELECT COUNT(*) FROM t_goods)    AS '商品',
       (SELECT COUNT(*) FROM t_orders)   AS '订单',
       (SELECT COUNT(*) FROM t_users)    AS '用户',
       (SELECT COUNT(*) FROM t_activity) AS '活动';

SELECT '== 商品表 t_goods（全部） ==' AS '';

SELECT id, name, spec, category, price, stock, favorite, comments, status
FROM t_goods ORDER BY id;

SELECT '== 订单表 t_orders ==' AS '';

SELECT id, order_no, user_name, qty, amount, pay_method, status
FROM t_orders ORDER BY id;

SELECT '== 用户表 t_users ==' AS '';

SELECT id, nickname, phone, baby_month, level, points
FROM t_users ORDER BY id;

SELECT '== 活动表 t_activity ==' AS '';

SELECT id, title, type, status FROM t_activity ORDER BY id;
