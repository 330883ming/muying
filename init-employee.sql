-- ============================================================
-- 员工管理初始化脚本（运营后台「员工管理」）
-- 目标：MySQL 8.0 · 库 mama_shop · 字符集 utf8mb4
-- 执行：mysql -u root -p -D mama_shop < init-employee.sql
-- 也可双击同目录的「初始化员工数据.bat」
-- 重复执行会先清掉 id 1-10 再重插，不影响后续新增的员工。
-- ============================================================

USE mama_shop;

CREATE TABLE IF NOT EXISTS t_employee (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  employee_no   VARCHAR(32)  NOT NULL DEFAULT ''      COMMENT '工号',
  name          VARCHAR(40)  NOT NULL DEFAULT ''      COMMENT '姓名',
  phone         VARCHAR(20)  NOT NULL DEFAULT ''      COMMENT '手机号',
  login_name    VARCHAR(40)  NOT NULL DEFAULT ''      COMMENT '登录账号',
  login_password VARCHAR(64) NOT NULL DEFAULT ''      COMMENT '登录密码（演示明文，暂不做登录）',
  role          VARCHAR(40)  NOT NULL DEFAULT ''      COMMENT '角色',
  department    VARCHAR(40)  NOT NULL DEFAULT ''      COMMENT '部门',
  status        TINYINT      NOT NULL DEFAULT 1       COMMENT '状态：1在职 0停用',
  last_login_at DATETIME     NULL                     COMMENT '最后登录时间',
  remark        VARCHAR(255) NOT NULL DEFAULT ''      COMMENT '备注',
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_employee_no (employee_no),
  KEY idx_employee_role (role),
  KEY idx_employee_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='运营后台员工表';

DELETE FROM t_employee WHERE id BETWEEN 1 AND 10;

INSERT INTO t_employee
 (id, employee_no, name, phone, login_name, login_password, role, department, status, last_login_at, remark, created_at)
VALUES
 (1,'E001','陈小芽','13800010001','emp0001','123456','超级管理员','运营中心',1,'2026-11-23 09:42:00','账号初始创建人，拥有全部权限','2026-09-01 09:00:00'),
 (2,'E002','林美','13800010002','emp0002','123456','运营管理员','运营中心',1,'2026-11-22 18:06:00','负责日常运营与活动策划','2026-09-03 10:12:00'),
 (3,'E003','王佳','13800010003','emp0003','123456','运营管理员','商品部',1,'2026-11-22 15:30:00','负责商品录入与上下架','2026-09-05 11:20:00'),
 (4,'E004','张悦','13800010004','emp0004','123456','客服专员','客服部',1,'2026-11-23 08:55:00','AI 客服转人工主要接待人','2026-09-08 14:05:00'),
 (5,'E005','李晨','13800010005','emp0005','123456','客服专员','客服部',1,'2026-11-21 16:44:00','负责售后与退换货跟进','2026-09-08 14:20:00'),
 (6,'E006','赵敏','13800010006','emp0006','123456','数据查看员','数据组',1,'2026-11-22 11:18:00','负责订单与 AI 效果统计','2026-09-12 09:35:00'),
 (7,'E007','刘洋','13800010007','emp0007','123456','运营管理员','仓储物流',1,'2026-11-20 17:02:00','负责发货与库存核对','2026-09-15 13:50:00'),
 (8,'E008','孙丽','13800010008','emp0008','123456','运营管理员','社区运营',1,'2026-11-21 10:27:00','负责文章、圈子与种草审核','2026-09-18 15:10:00'),
 (9,'E009','周杰','13800010009','emp0009','123456','运营管理员','技术部',1,'2026-11-23 09:10:00','维护知识库与场景话术','2026-10-02 10:00:00'),
 (10,'E010','吴静','13800010010','emp0010','123456','数据查看员','财务部',0,'2026-10-30 16:20:00','已转岗，账号暂时停用','2026-10-08 09:40:00');
