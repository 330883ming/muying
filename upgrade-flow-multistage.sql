-- ============================================================
-- 流程管理：多级审批流转（申请单按「流程配置」逐级审批）
-- 幂等：可重复执行
-- ============================================================
SET NAMES utf8mb4;

-- ---------- 1. 申请表增加流程/阶段字段 ----------
-- config_id / config_name：命中的流程配置（0 表示未匹配到配置，走手工选审批人的单级审批）
-- stage_now：当前处理中的阶段号；stage_total：总阶段数
DROP PROCEDURE IF EXISTS tmp_flow_add_col;
DELIMITER //
CREATE PROCEDURE tmp_flow_add_col()
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_flow_trip' AND COLUMN_NAME = 'config_id') THEN
    ALTER TABLE t_flow_trip
      ADD COLUMN config_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
      ADD COLUMN config_name VARCHAR(60) NOT NULL DEFAULT '',
      ADD COLUMN stage_now INT NOT NULL DEFAULT 0,
      ADD COLUMN stage_total INT NOT NULL DEFAULT 0;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_flow_expense' AND COLUMN_NAME = 'config_id') THEN
    ALTER TABLE t_flow_expense
      ADD COLUMN config_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
      ADD COLUMN config_name VARCHAR(60) NOT NULL DEFAULT '',
      ADD COLUMN stage_now INT NOT NULL DEFAULT 0,
      ADD COLUMN stage_total INT NOT NULL DEFAULT 0;
  END IF;
END //
DELIMITER ;
CALL tmp_flow_add_col();
DROP PROCEDURE IF EXISTS tmp_flow_add_col;

-- ---------- 2. 审批任务表：一条申请 = N 条阶段任务 ----------
CREATE TABLE IF NOT EXISTS t_flow_task (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  kind VARCHAR(10) NOT NULL COMMENT 'trip / expense',
  apply_id BIGINT UNSIGNED NOT NULL,
  stage_no INT NOT NULL DEFAULT 1,
  stage_name VARCHAR(40) NOT NULL DEFAULT '',
  approver_login VARCHAR(40) NOT NULL,
  approver_name VARCHAR(40) NOT NULL DEFAULT '',
  status VARCHAR(20) NOT NULL DEFAULT '待审批' COMMENT '待审批/已通过/已驳回/已跳过',
  remark VARCHAR(255) NOT NULL DEFAULT '',
  approve_by VARCHAR(40) NOT NULL DEFAULT '',
  approve_at DATETIME DEFAULT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_task (kind, apply_id, stage_no),
  KEY idx_task_appr (approver_login, status),
  KEY idx_task_apply (kind, apply_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------- 3. 给存量单据补「单级审批」任务，避免老数据显示不出进度 ----------
INSERT INTO t_flow_task (kind, apply_id, stage_no, stage_name, approver_login, approver_name, status, remark, approve_by, approve_at)
SELECT 'trip', t.id, 1, '审批', t.approver_login, t.approver_name,
       CASE t.status WHEN '已通过' THEN '已通过' WHEN '已驳回' THEN '已驳回' WHEN '已撤销' THEN '已跳过' ELSE '待审批' END,
       t.approve_remark, t.approve_by, t.approve_at
FROM t_flow_trip t
WHERE NOT EXISTS (SELECT 1 FROM t_flow_task k WHERE k.kind = 'trip' AND k.apply_id = t.id);

INSERT INTO t_flow_task (kind, apply_id, stage_no, stage_name, approver_login, approver_name, status, remark, approve_by, approve_at)
SELECT 'expense', t.id, 1, '审批', t.approver_login, t.approver_name,
       CASE t.status WHEN '已通过' THEN '已通过' WHEN '已驳回' THEN '已驳回' WHEN '已撤销' THEN '已跳过' ELSE '待审批' END,
       t.approve_remark, t.approve_by, t.approve_at
FROM t_flow_expense t
WHERE NOT EXISTS (SELECT 1 FROM t_flow_task k WHERE k.kind = 'expense' AND k.apply_id = t.id);

-- ---------- 4. 存量单据的阶段计数字段补齐 ----------
UPDATE t_flow_trip    SET stage_total = 1, stage_now = CASE WHEN status = '待审批' THEN 1 ELSE 2 END WHERE stage_total = 0;
UPDATE t_flow_expense SET stage_total = 1, stage_now = CASE WHEN status = '待审批' THEN 1 ELSE 2 END WHERE stage_total = 0;
