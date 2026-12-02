-- 客服接待会话表初始化脚本（运营后台「客服管理 - 客服接待」）
-- 目标：MySQL 8.0 · 库 mama_shop · 字符集 utf8mb4
-- 执行：mysql -u root -p -D mama_shop < init-cs-session.sql
-- 也可双击同目录的「初始化客服接待.bat」

USE mama_shop;

CREATE TABLE IF NOT EXISTS t_cs_session (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  session_no  VARCHAR(32)  NOT NULL DEFAULT ''      COMMENT '会话编号',
  user_name   VARCHAR(60)  NOT NULL DEFAULT ''      COMMENT '用户昵称',
  scene       VARCHAR(20)  NOT NULL DEFAULT 'service' COMMENT '来源场景：service/guide',
  reason      VARCHAR(255) NOT NULL DEFAULT ''      COMMENT '转人工原因',
  miss_count  INT          NOT NULL DEFAULT 0       COMMENT '连续超出知识库次数',
  last_q      VARCHAR(255) NOT NULL DEFAULT ''      COMMENT '最后一次未被知识库覆盖的问题',
  status      TINYINT      NOT NULL DEFAULT 0       COMMENT '状态：0待接入 1接待中 2已完成',
  agent       VARCHAR(40)  NOT NULL DEFAULT ''      COMMENT '接待客服',
  chat        MEDIUMTEXT                            COMMENT '对话上下文（JSON）',
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_cs_no (session_no),
  KEY idx_cs_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='客服接待会话表';

-- 重复执行安全：session_no 唯一，已存在的示例不会被重复插入，也不会清空真实会话
INSERT IGNORE INTO t_cs_session
  (session_no, user_name, scene, reason, miss_count, last_q, status, agent, chat) VALUES
('CS20261120001', '果果妈', 'service', '连续 2 次提问超出知识库覆盖范围', 2,
 '你们的奶粉能不能寄到海外？清关要多久？', 0, '',
 '[{"role":"me","text":"我想问下会员积分怎么兑换礼品"},{"role":"bot","text":"抱歉，这个问题需要人工核实，我帮你转接客服，请稍等。"},{"role":"me","text":"你们的奶粉能不能寄到海外？清关要多久？"},{"role":"bot","text":"抱歉，这个问题需要人工核实，我帮你转接客服，请稍等。"}]'),
('CS20261120002', '安安爸爸', 'service', '连续 2 次提问超出知识库覆盖范围', 2,
 '宝宝对牛奶蛋白过敏，你们有没有氨基酸配方的特殊奶粉？', 0, '',
 '[{"role":"me","text":"能不能开发票到公司抬头"},{"role":"bot","text":"抱歉，这个问题需要人工核实，我帮你转接客服，请稍等。"},{"role":"me","text":"宝宝对牛奶蛋白过敏，你们有没有氨基酸配方的特殊奶粉？"},{"role":"bot","text":"抱歉，这个问题需要人工核实，我帮你转接客服，请稍等。"}]'),
('CS20261120003', '小满妈妈', 'service', '连续 2 次提问超出知识库覆盖范围', 2,
 '我下单地址填错了，但已经付款了，还能改吗？', 0, '',
 '[{"role":"me","text":"你们支持货到付款吗"},{"role":"bot","text":"抱歉，这个问题需要人工核实，我帮你转接客服，请稍等。"},{"role":"me","text":"我下单地址填错了，但已经付款了，还能改吗？"},{"role":"bot","text":"抱歉，这个问题需要人工核实，我帮你转接客服，请稍等。"}]');

SELECT CONCAT('客服接待会话初始化完成，共 ', COUNT(*), ' 条') AS result FROM t_cs_session;
