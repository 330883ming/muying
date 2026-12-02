-- 客服话术知识库化：补录发票、转人工、活动咨询三条
-- 目的：把 aiServiceLocal() 里硬编码的标准话术迁入知识库，运营可维护
-- 执行：mysql -h127.0.0.1 -uroot -p -D mama_shop < upgrade-kb-service-voice.sql
-- 幂等：只更新这三条，不影响其他条目

USE mama_shop;

INSERT INTO t_kb_in (id, category, question, answer, keywords, status, sort_no) VALUES
(24, '支付', '怎么开发票？多久能收到？',
 '电子发票可在订单完成后，于「我的-订单-申请发票」自助开具，一般 1-3 个工作日发送到你填写的邮箱。需要增值税专用发票或对开票信息有疑问，请点「转人工」协助处理。',
 '发票,开票,电子发票,专票,抬头,邮箱', 1, 80)
ON DUPLICATE KEY UPDATE
  category=VALUES(category), question=VALUES(question), answer=VALUES(answer),
  keywords=VALUES(keywords), status=VALUES(status), sort_no=VALUES(sort_no);

INSERT INTO t_kb_after (id, category, question, answer, keywords, status, sort_no) VALUES
(25, '账户', '转人工要等多久？',
 '人工客服会尽快接入，请保持在线，通常会先回复排队中的用户。高峰期等待时间可能稍长，你也可以先把订单号、券名或问题现象发出来，接入后客服能更快定位。',
 '转人工,人工,客服,排队,等待,多久', 1, 80)
ON DUPLICATE KEY UPDATE
  category=VALUES(category), question=VALUES(question), answer=VALUES(answer),
  keywords=VALUES(keywords), status=VALUES(status), sort_no=VALUES(sort_no);

INSERT INTO t_kb_pre (id, category, question, answer, keywords, status, sort_no) VALUES
(26, '优惠', '现在有什么优惠活动？',
 '当前可参加的活动可以在首页「活动中心」查看，系统会按你的会员等级展示适用的优惠券、满减、满赠、拼团和秒杀。选好商品到结算页，符合条件的优惠会自动计算或可手动选券；活动规则与有效期以活动页为准。',
 '优惠,活动,有什么活动,优惠券,满减,满赠,拼团,秒杀', 1, 85)
ON DUPLICATE KEY UPDATE
  category=VALUES(category), question=VALUES(question), answer=VALUES(answer),
  keywords=VALUES(keywords), status=VALUES(status), sort_no=VALUES(sort_no);

SELECT '售前' AS stage, id, question FROM t_kb_pre WHERE id=26
UNION ALL SELECT '售中', id, question FROM t_kb_in WHERE id=24
UNION ALL SELECT '售后', id, question FROM t_kb_after WHERE id=25;
