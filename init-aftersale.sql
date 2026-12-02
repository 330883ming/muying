-- 售后工单表 t_order_aftersale
-- 为什么单独一个文件：这张表原先只由 proxy.js 在运行时按需补列（ALTER prev_status），
-- 但没有任何建表脚本，导致从空库重建时报「表不存在」——而 proxy.js 的报错文案还提示
-- 「请先执行数据库初始化脚本」，指向的脚本当时并不存在。此处补上权威 DDL。
--
-- 执行：双击「初始化全部数据.bat」，或
--   mysql -u root -p --default-character-set=utf8mb4 -D mama_shop < init-aftersale.sql
-- 幂等：IF NOT EXISTS，可重复执行

USE mama_shop;

CREATE TABLE IF NOT EXISTS t_order_aftersale (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '售后单ID',
  ticket_no   VARCHAR(40)     NOT NULL DEFAULT '' COMMENT '售后单号',
  order_no    VARCHAR(40)     NOT NULL DEFAULT '' COMMENT '关联订单号',
  goods_id    BIGINT UNSIGNED          DEFAULT NULL COMMENT '售后针对的商品主键 t_goods.id；退单按此商品归属商家',
  user_name   VARCHAR(60)     NOT NULL DEFAULT '' COMMENT '用户昵称',
  phone       VARCHAR(20)     NOT NULL DEFAULT '' COMMENT '手机号',
  type        VARCHAR(20)     NOT NULL DEFAULT '仅退款' COMMENT '售后类型：仅退款 / 退货退款 / 换货 / 补发',
  reason      VARCHAR(255)    NOT NULL DEFAULT '' COMMENT '申请原因',
  amount      DECIMAL(10,2)   NOT NULL DEFAULT 0.00 COMMENT '申请退款金额',
  qty         INT             NOT NULL DEFAULT 1 COMMENT '涉及件数',
  status      VARCHAR(20)     NOT NULL DEFAULT '待处理' COMMENT '状态：待处理 / 处理中 / 已同意 / 已拒绝 / 已完成',
  prev_status VARCHAR(20)     NOT NULL DEFAULT '' COMMENT '申请售后前的订单状态，驳回时按原路退回',
  remark      VARCHAR(500)    NOT NULL DEFAULT '' COMMENT '处理备注',
  agent       VARCHAR(40)     NOT NULL DEFAULT '' COMMENT '处理人',
  apply_at    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '申请时间',
  handle_at   DATETIME                 DEFAULT NULL COMMENT '处理时间',
  PRIMARY KEY (id),
  UNIQUE KEY uk_aftersale_no (ticket_no),
  KEY idx_aftersale_status (status, apply_at),
  KEY idx_afs_goods (goods_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='售后工单：运营端售后管理';
