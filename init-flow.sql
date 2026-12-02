-- 流程管理：出差申请 / 报销申请
-- 两张表，结构对称，用 approver_login 区分「我收到的」，用 apply_by 区分「我申请的」
SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS t_flow_trip (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  apply_no       VARCHAR(32)  NOT NULL COMMENT '申请单号 TRIP20261202-0001',
  title          VARCHAR(120) NOT NULL DEFAULT '' COMMENT '出差事由标题',
  apply_by       VARCHAR(40)  NOT NULL COMMENT '申请人登录账号',
  apply_name     VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '申请人姓名',
  department     VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '所属部门',
  destination    VARCHAR(80)  NOT NULL DEFAULT '' COMMENT '出差地点',
  start_date     DATE         DEFAULT NULL COMMENT '开始日期',
  end_date       DATE         DEFAULT NULL COMMENT '结束日期',
  days           INT          NOT NULL DEFAULT 0 COMMENT '出差天数',
  transport      VARCHAR(20)  NOT NULL DEFAULT '高铁' COMMENT '交通方式',
  budget         DECIMAL(10,2) NOT NULL DEFAULT 0 COMMENT '预算金额',
  reason         VARCHAR(500) NOT NULL DEFAULT '' COMMENT '出差事由',
  approver_login VARCHAR(40)  NOT NULL COMMENT '审批人登录账号',
  approver_name  VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '审批人姓名',
  status         VARCHAR(20)  NOT NULL DEFAULT '待审批' COMMENT '待审批/已通过/已驳回/已撤销',
  approve_remark VARCHAR(255) NOT NULL DEFAULT '' COMMENT '审批意见',
  approve_by     VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '实际处理人',
  approve_at     DATETIME     DEFAULT NULL COMMENT '审批时间',
  config_id      BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '命中的流程配置 ID（0=未匹配，走手选审批人）',
  config_name    VARCHAR(60)  NOT NULL DEFAULT '' COMMENT '流程配置名称',
  stage_now      INT          NOT NULL DEFAULT 0 COMMENT '当前审批阶段号',
  stage_total    INT          NOT NULL DEFAULT 0 COMMENT '总审批阶段数',
  created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_trip_no (apply_no),
  KEY idx_trip_apply (apply_by, status),
  KEY idx_trip_appr (approver_login, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='出差申请';

CREATE TABLE IF NOT EXISTS t_flow_expense (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  apply_no       VARCHAR(32)  NOT NULL COMMENT '报销单号 BX20261202-0001',
  title          VARCHAR(120) NOT NULL DEFAULT '' COMMENT '报销事由标题',
  apply_by       VARCHAR(40)  NOT NULL COMMENT '申请人登录账号',
  apply_name     VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '申请人姓名',
  department     VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '所属部门',
  category       VARCHAR(20)  NOT NULL DEFAULT '差旅' COMMENT '差旅/招待/办公/交通/其他',
  amount         DECIMAL(10,2) NOT NULL DEFAULT 0 COMMENT '报销金额',
  occur_date     DATE         DEFAULT NULL COMMENT '费用发生日期',
  invoice_cnt    INT          NOT NULL DEFAULT 0 COMMENT '发票张数',
  attachments    TEXT         NULL COMMENT '发票附件 JSON：[{url,name,size,kind}]',
  detail         VARCHAR(500) NOT NULL DEFAULT '' COMMENT '费用说明',
  approver_login VARCHAR(40)  NOT NULL COMMENT '审批人登录账号',
  approver_name  VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '审批人姓名',
  status         VARCHAR(20)  NOT NULL DEFAULT '待审批' COMMENT '待审批/已通过/已驳回/已撤销',
  approve_remark VARCHAR(255) NOT NULL DEFAULT '' COMMENT '审批意见',
  approve_by     VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '实际处理人',
  approve_at     DATETIME     DEFAULT NULL COMMENT '审批时间',
  config_id      BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '命中的流程配置 ID（0=未匹配，走手选审批人）',
  config_name    VARCHAR(60)  NOT NULL DEFAULT '' COMMENT '流程配置名称',
  stage_now      INT          NOT NULL DEFAULT 0 COMMENT '当前审批阶段号',
  stage_total    INT          NOT NULL DEFAULT 0 COMMENT '总审批阶段数',
  created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_exp_no (apply_no),
  KEY idx_exp_apply (apply_by, status),
  KEY idx_exp_appr (approver_login, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='报销申请';

-- ---------- 审批任务：一条申请对应 N 条阶段任务，逐级流转靠这张表 ----------
CREATE TABLE IF NOT EXISTS t_flow_task (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  kind           VARCHAR(10)  NOT NULL COMMENT 'trip / expense',
  apply_id       BIGINT UNSIGNED NOT NULL COMMENT '申请单 id',
  stage_no       INT          NOT NULL DEFAULT 1 COMMENT '第几级',
  stage_name     VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '阶段名称（取自流程配置）',
  approver_login VARCHAR(40)  NOT NULL,
  approver_name  VARCHAR(40)  NOT NULL DEFAULT '',
  status         VARCHAR(20)  NOT NULL DEFAULT '待审批' COMMENT '待审批/已通过/已驳回/已跳过',
  remark         VARCHAR(255) NOT NULL DEFAULT '',
  approve_by     VARCHAR(40)  NOT NULL DEFAULT '',
  approve_at     DATETIME     DEFAULT NULL,
  created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_task (kind, apply_id, stage_no),
  KEY idx_task_appr (approver_login, status),
  KEY idx_task_apply (kind, apply_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='审批阶段任务';

-- ---------- 演示数据（重复执行不会重复插入） ----------
INSERT IGNORE INTO t_flow_trip
 (apply_no,title,apply_by,apply_name,department,destination,start_date,end_date,days,transport,budget,reason,approver_login,approver_name,status,approve_remark,approve_by,approve_at,created_at) VALUES
 ('TRIP20261128-0001','杭州供应商验厂','emp0002','林美','运营中心','浙江杭州','2026-11-28','2026-11-30',3,'高铁',2400.00,'走访纸尿裤新供应商，确认产能与质检流程','emp0001','陈小芽','已通过','验厂必要，按标准差旅报销','陈小芽','2026-11-27 10:12:00','2026-11-26 16:40:00'),
 ('TRIP20261201-0002','上海母婴展选品','emp0001','陈小芽','运营中心','上海','2026-12-05','2026-12-07',3,'高铁',3600.00,'参加母婴展，洽谈奶粉与辅食新品','emp0002','林美','待审批','','',NULL, '2026-12-01 09:20:00'),
 ('TRIP20261202-0003','仓储中心盘点','emp0007','刘洋','仓储物流','江苏苏州','2026-12-08','2026-12-09',2,'自驾',800.00,'季度库存盘点，核对差异批次','emp0001','陈小芽','待审批','','',NULL,'2026-12-02 08:35:00'),
 ('TRIP20261120-0004','广州客服培训','emp0004','张悦','客服部','广东广州','2026-11-20','2026-11-22',3,'飞机',3200.00,'参加客服话术与售后处理培训','emp0001','陈小芽','已驳回','本月培训预算已用完，改期到下月','陈小芽','2026-11-18 14:05:00','2026-11-17 11:30:00');

INSERT IGNORE INTO t_flow_expense
 (apply_no,title,apply_by,apply_name,department,category,amount,occur_date,invoice_cnt,detail,approver_login,approver_name,status,approve_remark,approve_by,approve_at,created_at) VALUES
 ('BX20261130-0001','杭州验厂差旅报销','emp0002','林美','运营中心','差旅',2280.50,'2026-11-30',6,'高铁往返 1120，住宿 2 晚 900，市内交通 260.5','emp0001','陈小芽','已通过','票据齐全，予以报销','陈小芽','2026-12-01 09:40:00','2026-11-30 18:20:00'),
 ('BX20261201-0002','12 月社区推广物料','emp0008','孙丽','社区运营','其他',1680.00,'2026-12-01',2,'小红书达人合作样品与拍摄物料','emp0001','陈小芽','待审批','','',NULL,'2026-12-01 15:10:00'),
 ('BX20261202-0003','客服部团建餐费','emp0004','张悦','客服部','招待',960.00,'2026-12-01',1,'客服组 8 人工作餐','emp0002','林美','待审批','','',NULL,'2026-12-02 09:05:00'),
 ('BX20261125-0004','打印机耗材采购','emp0006','赵敏','数据组','办公',432.00,'2026-11-25',1,'硒鼓 2 支、A4 纸 5 包','emp0001','陈小芽','已驳回','办公用品请走统一采购流程','陈小芽','2026-11-26 10:30:00','2026-11-25 17:45:00');

-- 演示数据都是单级审批：补上阶段计数，并生成对应的审批任务，详情页才有进度可看
UPDATE t_flow_trip    SET stage_total=1, stage_now=1 WHERE stage_total=0;
UPDATE t_flow_expense SET stage_total=1, stage_now=1 WHERE stage_total=0;

INSERT IGNORE INTO t_flow_task
 (kind,apply_id,stage_no,stage_name,approver_login,approver_name,status,remark,approve_by,approve_at)
SELECT 'trip', t.id, 1, '审批', t.approver_login, t.approver_name,
       CASE t.status WHEN '已通过' THEN '已通过' WHEN '已驳回' THEN '已驳回'
                     WHEN '已撤销' THEN '已跳过' ELSE '待审批' END,
       t.approve_remark, t.approve_by, t.approve_at
FROM t_flow_trip t
WHERE NOT EXISTS (SELECT 1 FROM t_flow_task k WHERE k.kind='trip' AND k.apply_id=t.id);

INSERT IGNORE INTO t_flow_task
 (kind,apply_id,stage_no,stage_name,approver_login,approver_name,status,remark,approve_by,approve_at)
SELECT 'expense', t.id, 1, '审批', t.approver_login, t.approver_name,
       CASE t.status WHEN '已通过' THEN '已通过' WHEN '已驳回' THEN '已驳回'
                     WHEN '已撤销' THEN '已跳过' ELSE '待审批' END,
       t.approve_remark, t.approve_by, t.approve_at
FROM t_flow_expense t
WHERE NOT EXISTS (SELECT 1 FROM t_flow_task k WHERE k.kind='expense' AND k.apply_id=t.id);

-- ---------- 角色授权：让演示账号能看到新菜单 ----------
DELETE FROM t_role_perm WHERE page_id IN ('flowTrip','flowExpense') AND role_id IN (2,3,4);

INSERT INTO t_role_perm (role_id,page_id,group_id,page_name,ops) VALUES
 (2,'flowTrip','flow','出差申请',JSON_ARRAY('查看','新增','编辑','删除','审批','导出')),
 (2,'flowExpense','flow','报销申请',JSON_ARRAY('查看','新增','编辑','删除','审批','导出')),
 (3,'flowTrip','flow','出差申请',JSON_ARRAY('查看','新增')),
 (3,'flowExpense','flow','报销申请',JSON_ARRAY('查看','新增')),
 (4,'flowTrip','flow','出差申请',JSON_ARRAY('查看')),
 (4,'flowExpense','flow','报销申请',JSON_ARRAY('查看'));
