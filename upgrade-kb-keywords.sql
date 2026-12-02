-- 知识库关键词口语化补全：让用户的自然提问能命中已有条目
-- 原则：匹配不上是知识数据问题，补关键词即可，不改代码规则
-- 执行：mysql -h127.0.0.1 -uroot -p -D mama_shop < upgrade-kb-keywords.sql

USE mama_shop;

UPDATE t_kb_in SET keywords='订单,发货时间,发货,多久发货,现货,预售'
WHERE id=4;

UPDATE t_kb_after SET keywords='售后,退款到账,退款,到账,多久到账,时间'
WHERE id=13;

UPDATE t_kb_in SET keywords='发票,开票,电子发票,专票,抬头,邮箱,怎么开发票'
WHERE id=24;

UPDATE t_kb_pre SET keywords='优惠,活动,有什么活动,优惠券,满减,满赠,拼团,秒杀,活动规则'
WHERE id=26;

SELECT id, question, keywords FROM t_kb_in WHERE id IN (4,24)
UNION ALL SELECT id, question, keywords FROM t_kb_after WHERE id=13
UNION ALL SELECT id, question, keywords FROM t_kb_pre WHERE id=26;
