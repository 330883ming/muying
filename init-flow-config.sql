-- 流程配置：流程名称 + 适用部门 + 多级阶段（阶段名称 / 审批人）
-- 可重复执行：表用 IF NOT EXISTS，演示数据用 ON DUPLICATE KEY UPDATE
USE mama_shop;
SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS t_flow_config (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  flow_name VARCHAR(60) NOT NULL DEFAULT '' COMMENT '流程名称',
  depts VARCHAR(255) NOT NULL DEFAULT '' COMMENT '适用部门，逗号分隔，取值来自 t_employee.department',
  remark VARCHAR(255) NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_fc_name (flow_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='流程配置主表';

CREATE TABLE IF NOT EXISTS t_flow_stage (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  config_id BIGINT UNSIGNED NOT NULL COMMENT '所属流程配置',
  stage_no INT NOT NULL DEFAULT 1 COMMENT '阶段顺序，从 1 开始',
  stage_name VARCHAR(40) NOT NULL DEFAULT '' COMMENT '阶段名称',
  approver_login VARCHAR(40) NOT NULL DEFAULT '' COMMENT '审批人工号，对应 t_employee.login_name',
  approver_name VARCHAR(40) NOT NULL DEFAULT '' COMMENT '审批人姓名，保存时以 t_employee.name 为准',
  PRIMARY KEY (id),
  KEY idx_fs_cfg (config_id, stage_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='流程配置的阶段与审批人';

-- ---------- 演示数据：3 条流程配置、6 个阶段 ----------
INSERT INTO t_flow_config (id, flow_name, depts, remark) VALUES
 (1, '出差申请审批流程', '运营中心,商品部', '出差单按两级审批：直属主管 → 部门负责人'),
 (2, '费用报销审批流程', '运营中心,客服部,仓储物流', '报销单先财务初审，再总经理审批'),
 (3, '商品采购报销流程', '商品部', '采购类报销需采购负责人与财务双重确认')
ON DUPLICATE KEY UPDATE flow_name=VALUES(flow_name), depts=VALUES(depts), remark=VALUES(remark);

INSERT INTO t_flow_stage (id, config_id, stage_no, stage_name, approver_login, approver_name) VALUES
 (1, 1, 1, '直属主管审批', 'emp0002', '林美'),
 (2, 1, 2, '部门负责人审批', 'emp0001', '陈小芽'),
 (3, 2, 1, '财务初审', 'emp0006', '赵敏'),
 (4, 2, 2, '总经理审批', 'emp0001', '陈小芽'),
 (5, 3, 1, '采购负责人审批', 'emp0003', '王佳'),
 (6, 3, 2, '财务复核', 'emp0006', '赵敏')
ON DUPLICATE KEY UPDATE config_id=VALUES(config_id), stage_no=VALUES(stage_no),
  stage_name=VALUES(stage_name), approver_login=VALUES(approver_login), approver_name=VALUES(approver_name);
