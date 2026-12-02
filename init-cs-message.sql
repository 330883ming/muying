-- 客服会话消息表初始化脚本（运营后台「客服管理 - 客服接待」人工回复窗口）
-- 目标：MySQL 8.0 · 库 mama_shop · 字符集 utf8mb4
-- 执行：mysql -u root -p -D mama_shop < init-cs-message.sql
-- 可重复执行：建表 IF NOT EXISTS、加字段先查 information_schema、历史消息只迁移一次

USE mama_shop;

/* 1. 消息表：一条会话下用户 / 机器人 / 人工客服的多轮消息 */
CREATE TABLE IF NOT EXISTS t_cs_message (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '自增ID（越大越新）',
  session_id  INT UNSIGNED    NOT NULL                COMMENT '关联 t_cs_session.id',
  sender      VARCHAR(12)     NOT NULL DEFAULT 'user' COMMENT '发送方：user用户 / agent人工客服 / bot机器人 / system系统',
  content     TEXT            NOT NULL                COMMENT '消息内容',
  agent_name  VARCHAR(40)     NOT NULL DEFAULT ''     COMMENT '客服昵称（sender=agent 时有值）',
  read_flag   TINYINT         NOT NULL DEFAULT 0      COMMENT '运营端是否已读：0未读 1已读',
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_msg_session (session_id, id),
  KEY idx_msg_unread (session_id, read_flag)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='客服会话消息表';

/* 2. t_cs_session 补充：最后一条消息、时间、未读数（列表页角标用） */
SET @db = DATABASE();

SET @s = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=@db AND TABLE_NAME='t_cs_session' AND COLUMN_NAME='last_msg')=0,
  'ALTER TABLE t_cs_session ADD COLUMN last_msg VARCHAR(255) NOT NULL DEFAULT '''' COMMENT ''最后一条消息预览''',
  'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @s = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=@db AND TABLE_NAME='t_cs_session' AND COLUMN_NAME='last_msg_at')=0,
  'ALTER TABLE t_cs_session ADD COLUMN last_msg_at DATETIME NULL DEFAULT NULL COMMENT ''最后一条消息时间''',
  'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @s = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=@db AND TABLE_NAME='t_cs_session' AND COLUMN_NAME='unread')=0,
  'ALTER TABLE t_cs_session ADD COLUMN unread INT NOT NULL DEFAULT 0 COMMENT ''用户未读消息数''',
  'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

/* 3. 迁移历史 chat(JSON) → 消息行：每个会话只迁一次，避免重复执行翻倍 */
INSERT INTO t_cs_message (session_id, sender, content, created_at)
SELECT s.id,
       IF(jt.role = 'me', 'user', 'bot'),
       jt.text,
       s.created_at
FROM t_cs_session s
JOIN JSON_TABLE(
       COALESCE(NULLIF(s.chat, ''), '[]'),
       '$[*]' COLUMNS (role VARCHAR(16) PATH '$.role', text TEXT PATH '$.text')
     ) AS jt
WHERE s.chat IS NOT NULL
  AND s.chat NOT IN ('', '[]')
  AND jt.text IS NOT NULL AND jt.text <> ''
  AND NOT EXISTS (SELECT 1 FROM t_cs_message m WHERE m.session_id = s.id);

/* 4. 回填会话的最后消息 / 未读数 */
UPDATE t_cs_session s
SET s.last_msg = COALESCE(
      (SELECT LEFT(m.content, 200) FROM t_cs_message m WHERE m.session_id = s.id ORDER BY m.id DESC LIMIT 1),
      s.last_msg),
    s.last_msg_at = COALESCE(
      (SELECT MAX(m.created_at) FROM t_cs_message m WHERE m.session_id = s.id),
      s.last_msg_at),
    s.unread = (SELECT COUNT(*) FROM t_cs_message m WHERE m.session_id = s.id AND m.sender = 'user' AND m.read_flag = 0)
WHERE EXISTS (SELECT 1 FROM t_cs_message m WHERE m.session_id = s.id);

SELECT CONCAT('客服消息表就绪：消息 ', (SELECT COUNT(*) FROM t_cs_message), ' 条，会话 ',
  (SELECT COUNT(*) FROM t_cs_session), ' 个') AS result;
