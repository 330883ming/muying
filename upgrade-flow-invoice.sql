-- 报销单发票附件：给 t_flow_expense 补 attachments 字段（存 [{url,name,size,kind}] 的 JSON）
-- 可重复执行：字段已存在就跳过，不会破坏数据
USE mama_shop;
SET NAMES utf8mb4;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_flow_expense' AND COLUMN_NAME = 'attachments');

SET @ddl := IF(@col = 0,
  'ALTER TABLE t_flow_expense ADD COLUMN attachments TEXT NULL COMMENT ''发票附件 JSON：[{url,name,size,kind}]'' AFTER invoice_cnt',
  'SELECT ''attachments 字段已存在，跳过'' AS note');

PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SELECT id, apply_no, title, invoice_cnt, attachments FROM t_flow_expense ORDER BY id DESC LIMIT 5;
