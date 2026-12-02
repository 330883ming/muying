-- 知识库命中精修：收窄过泛关键词 + 补口语变体
-- 问题1：t_kb_pre#26「现在有什么活动」关键词含拼团/秒杀/满减，抢了专门条目的命中
-- 问题2：t_kb_pre#34 缺「怎么玩」；t_kb_after#34 缺「抬头/写错」
-- 执行：mysql -h127.0.0.1 -uroot -p -D mama_shop < upgrade-kb-keywords2.sql

USE mama_shop;

-- 收窄：general 活动咨询只保留泛问法，具体活动类型交给 21/22/23/34 等专门条目
UPDATE t_kb_pre SET keywords='优惠,活动,有什么活动,现在有什么活动,优惠活动,活动规则'
WHERE id=26;

-- 补口语：拼团怎么玩 / 怎么拼
UPDATE t_kb_pre SET keywords='拼团,秒杀,成团,开团,参团,抢购,怎么参加,怎么玩,怎么拼'
WHERE id=34;

-- 补口语：发票抬头写错了
UPDATE t_kb_after SET keywords='发票开错,重开发票,发票抬头,抬头,写错,改发票,发票信息'
WHERE id=34;

SELECT 'pre' AS stage, id, keywords FROM t_kb_pre WHERE id IN (26,34)
UNION ALL SELECT 'after', id, keywords FROM t_kb_after WHERE id=34;
