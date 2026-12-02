/* 售后单状态机对齐：待处理 → 处理中 → 已完成 / 已驳回
   1) t_order_aftersale 增加 prev_status：记录申请售后前的订单状态，驳回时按原路退回
   2) 老数据里的「已拒绝」统一改成「已驳回」，「已同意」并入「处理中」
   3) 历史数据里已结单（完成 / 驳回）但订单还停在「退款中」的，一次性回写：
      有未结单售后 → 退款中；全部结单 → 已完成（驳回的退回申请前状态）
   幂等：可重复执行，跑第二次不会重复加列、也不会把已正确的状态改错。
   用法：mysql -uroot -p mama_shop < init-aftersale-flow.sql */

/* ---------- 1) prev_status 列 ---------- */
DROP PROCEDURE IF EXISTS sp_afs_prev;
DELIMITER $$
CREATE PROCEDURE sp_afs_prev()
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_order_aftersale'
        AND COLUMN_NAME = 'prev_status') THEN
    ALTER TABLE t_order_aftersale ADD COLUMN prev_status VARCHAR(20) NOT NULL DEFAULT ''
      COMMENT '申请售后前的订单状态，驳回时按原路退回' AFTER status;
  END IF;
END $$
DELIMITER ;
CALL sp_afs_prev();
DROP PROCEDURE sp_afs_prev;

/* ---------- 2) 状态文案统一 ---------- */
UPDATE t_order_aftersale SET status = '已驳回' WHERE status = '已拒绝';
UPDATE t_order_aftersale SET status = '处理中' WHERE status = '已同意';

/* ---------- 3) 历史数据回写订单 ----------
   3.1 还有没结单的售后：订单必须停在「退款中」 */
UPDATE t_orders o
SET o.status = '退款中'
WHERE o.status IN ('待收货', '待评价', '已完成')
  AND EXISTS (SELECT 1 FROM t_order_aftersale a
    WHERE a.order_no = o.order_no AND a.status IN ('待处理', '处理中'));

/* 3.2 售后全部结单：订单推进到「已完成」（驳回的由运行时按 prev_status 退回，这里不猜） */
UPDATE t_orders o
SET o.status = '已完成'
WHERE o.status = '退款中'
  AND NOT EXISTS (SELECT 1 FROM t_order_aftersale a
    WHERE a.order_no = o.order_no AND a.status IN ('待处理', '处理中'));

SELECT status, COUNT(*) AS n FROM t_order_aftersale GROUP BY status ORDER BY n DESC;
