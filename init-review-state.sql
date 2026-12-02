/* ============================================================
   商品评论状态机：给 t_comment 增加「用户追加回复」字段
   ------------------------------------------------------------
   一条商品评价的生命周期（状态机）：
     无评论 → 有评论 → 有回复 → 追加回复
     · 无评论：该商品没有任何「已通过」评价
     · 有评论：评价已通过，商家还没回复（reply 为空）
     · 有回复：商家/客服回复了这条评价（reply 非空）
     · 追加回复：用户对商家回复再回一句，形成一来一回的对话（reply2 非空）
   字段：
     reply2     VARCHAR(500)  用户追加回复内容（对话式再回复）
     reply2_at  DATETIME      追加回复时间
     reply_at   DATETIME      商家回复时间（reply 为空时也为 NULL）
   幂等：可重复执行，只补缺失列 + 补历史商家回复时间 + 刷演示追评。
   执行：双击「初始化评论状态机.bat」，或
   mysql -uroot -p mama_shop < init-review-state.sql
   ============================================================ */

DROP PROCEDURE IF EXISTS sp_review_state;
DELIMITER $$
CREATE PROCEDURE sp_review_state()
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_comment' AND COLUMN_NAME = 'reply_at') THEN
    ALTER TABLE t_comment ADD COLUMN reply_at DATETIME NULL COMMENT '商家回复时间' AFTER reply;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_comment' AND COLUMN_NAME = 'reply2') THEN
    ALTER TABLE t_comment ADD COLUMN reply2 VARCHAR(500) NOT NULL DEFAULT ''
      COMMENT '用户对商家回复的追加回复（对话式再回复）' AFTER reply_at;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_comment' AND COLUMN_NAME = 'reply2_at') THEN
    ALTER TABLE t_comment ADD COLUMN reply2_at DATETIME NULL COMMENT '用户追加回复时间' AFTER reply2;
  END IF;

  /* 历史数据：已有商家回复但没有回复时间时，用审核时间兜底（没有则用创建时间） */
  UPDATE t_comment
     SET reply_at = COALESCE(audit_at, created_at)
   WHERE target_type = 'goods' AND reply <> '' AND reply_at IS NULL;
END$$
DELIMITER ;
CALL sp_review_state();
DROP PROCEDURE IF EXISTS sp_review_state;

/* ---------- 演示数据：给已有商家回复的评价加几条「追加回复」，展示终态 ----------
   只补 reply2 为空的，避免重复执行时覆盖用户真实追评。 */
UPDATE t_comment SET reply2 = '谢谢店家解答！按这个方法冲泡宝宝确实更适应了，已回购。',
       reply2_at = DATE_ADD(created_at, INTERVAL 2 DAY)
 WHERE target_type = 'goods' AND status = '已通过' AND id = 52 AND reply2 = '';

UPDATE t_comment SET reply2 = '收到，今晚就按建议换夜用款试试，感谢～',
       reply2_at = DATE_ADD(created_at, INTERVAL 1 DAY)
 WHERE target_type = 'goods' AND status = '已通过' AND id = 71 AND reply2 = '';

SELECT '评论状态机字段就绪' AS result,
       COUNT(*) AS goods_reviews,
       SUM(reply <> '') AS replied,
       SUM(reply2 <> '') AS followup
  FROM t_comment WHERE target_type = 'goods' AND status = '已通过';
