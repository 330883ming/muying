-- 报销规则（规则配置）+ AI 审批结论表
-- 幂等：表不存在才建，规则按名称去重插入，重复执行不会产生重复行
USE mama_shop;

CREATE TABLE IF NOT EXISTS t_ai_rule (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  rule_name      VARCHAR(60)  NOT NULL DEFAULT '' COMMENT '规则名称',
  rule_type      VARCHAR(20)  NOT NULL DEFAULT 'limit' COMMENT 'limit 限额 / paper 票据 / time 时效 / compliance 合规 / other',
  scope          VARCHAR(20)  NOT NULL DEFAULT 'all' COMMENT '适用费用类型：all 全部，或 差旅/招待/办公/交通/其他',
  limit_amt      DECIMAL(12,2) NOT NULL DEFAULT 0 COMMENT '单笔限额，0=不限',
  limit_days     INT          NOT NULL DEFAULT 0 COMMENT '费用发生到提交的最长天数，0=不限',
  need_invoice   TINYINT      NOT NULL DEFAULT 0 COMMENT '1=必须上传发票附件',
  need_detail    TINYINT      NOT NULL DEFAULT 0 COMMENT '1=必须填写费用说明',
  level          VARCHAR(10)  NOT NULL DEFAULT 'warn' COMMENT 'block 直接驳回 / warn 提示复核',
  detail         VARCHAR(300) NOT NULL DEFAULT '' COMMENT '规则说明，AI 判定时读这段',
  status         TINYINT      NOT NULL DEFAULT 1 COMMENT '1 启用 / 0 停用',
  sort_no        INT          NOT NULL DEFAULT 0,
  created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_ar_scope (scope, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='报销规则';

CREATE TABLE IF NOT EXISTS t_flow_ai_review (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  kind        VARCHAR(10)  NOT NULL DEFAULT 'expense' COMMENT 'trip / expense',
  apply_id    BIGINT UNSIGNED NOT NULL DEFAULT 0,
  decision    VARCHAR(10)  NOT NULL DEFAULT 'review' COMMENT 'pass 可通过 / review 人工复核 / reject 建议驳回',
  score       INT          NOT NULL DEFAULT 0 COMMENT '0-100 合规分',
  hit_count   INT          NOT NULL DEFAULT 0,
  summary     VARCHAR(600) NOT NULL DEFAULT '',
  detail      MEDIUMTEXT   NULL COMMENT '命中规则与建议 JSON',
  model       VARCHAR(40)  NOT NULL DEFAULT '',
  src         VARCHAR(10)  NOT NULL DEFAULT 'model' COMMENT 'model 模型判定 / local 本地规则',
  reviewer    VARCHAR(60)  NOT NULL DEFAULT '',
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_far (kind, apply_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='AI 审批结论';

INSERT INTO t_ai_rule (rule_name, rule_type, scope, limit_amt, limit_days, need_invoice, need_detail, level, detail, status, sort_no)
SELECT * FROM (
  SELECT '差旅单笔限额' AS a, 'limit' AS b, '差旅' AS c, 3000 AS d, 0 AS e, 1 AS f, 1 AS g, 'block' AS h,
         '单次差旅报销金额不超过 3000 元；超出的部分必须有部门负责人的书面说明，否则不予报销。' AS i, 1 AS j, 10 AS k
  UNION ALL SELECT '招待费限额', 'limit', '招待', 800, 0, 1, 1, 'warn',
         '单次招待费用不超过 800 元/人，需注明招待对象、人数与事由；超标需提前申请。', 1, 20
  UNION ALL SELECT '办公用品限额', 'limit', '办公', 1500, 0, 1, 0, 'warn',
         '单次办公用品采购不超过 1500 元，大批量采购走统一采购流程。', 1, 30
  UNION ALL SELECT '交通费限额', 'limit', '交通', 800, 0, 1, 0, 'warn',
         '单次交通费不超过 800 元，市内交通优先公共交通；打车需说明事由。', 1, 40
  UNION ALL SELECT '发票必备', 'paper', 'all', 0, 0, 1, 0, 'block',
         '所有报销必须上传发票图片或电子发票 PDF，票面金额需与申请金额一致；无票一律退回补票。', 1, 50
  UNION ALL SELECT '费用说明必填', 'compliance', 'all', 0, 0, 0, 1, 'warn',
         '费用说明需写清时间、地点、事由与费用构成，只有「报销」「费用」等笼统描述视为说明不完整。', 1, 60
  UNION ALL SELECT '报销时效 30 天', 'time', 'all', 0, 30, 0, 0, 'warn',
         '费用发生日期到提交日期不得超过 30 天，跨月费用需在说明里写明原因。', 1, 70
  UNION ALL SELECT '大额报销复核', 'limit', 'all', 5000, 0, 1, 1, 'warn',
         '单笔金额超过 5000 元需附审批说明与采购/合同依据，AI 只做提示，一律转人工复核。', 1, 80
) seed
WHERE NOT EXISTS (SELECT 1 FROM t_ai_rule WHERE rule_name = seed.a);
