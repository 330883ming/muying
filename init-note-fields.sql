-- 种草（t_notes）字段补全：封面 / 标签 / 发布时间
-- 与 App 端「写种草」表单一一对应；脚本幂等，可重复执行
USE mama_shop;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_notes' AND COLUMN_NAME = 'cover');
SET @s := IF(@c = 0,
  'ALTER TABLE t_notes ADD COLUMN cover VARCHAR(255) NOT NULL DEFAULT '''' COMMENT ''封面图（相对路径）'' AFTER images',
  'SELECT ''cover exists'' AS msg');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_notes' AND COLUMN_NAME = 'tags');
SET @s := IF(@c = 0,
  'ALTER TABLE t_notes ADD COLUMN tags VARCHAR(200) NOT NULL DEFAULT '''' COMMENT ''标签，逗号分隔'' AFTER content',
  'SELECT ''tags exists'' AS msg');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_notes' AND COLUMN_NAME = 'publish_at');
SET @s := IF(@c = 0,
  'ALTER TABLE t_notes ADD COLUMN publish_at DATETIME NULL DEFAULT NULL COMMENT ''定时发布时间，NULL 表示立即'' AFTER created_at',
  'SELECT ''publish_at exists'' AS msg');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 历史数据回填：没有封面的，取 images 第一张
UPDATE t_notes
SET cover = COALESCE(JSON_UNQUOTE(JSON_EXTRACT(images, '$[0]')), '')
WHERE cover = '' AND JSON_LENGTH(images) > 0;

SELECT id, title, cover, tags, status, publish_at FROM t_notes ORDER BY id DESC LIMIT 3;
