-- ============================================================
--  AI 效果统计 · AI 客服（售前 / 售中 / 售后）
--  一张轻量埋点表，记录 App 端 AI 客服的三类行为：
--    open     打开客服对话
--    chat     发送一次提问（咨询）
--    transfer 转人工（工单创建成功）
--  统计口径：按 scene + stage + 时间范围聚合，按用户分组。
-- ============================================================
CREATE TABLE IF NOT EXISTS `t_ai_stat_event` (
  `id`         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT            COMMENT '事件ID',
  `scene`      VARCHAR(20)     NOT NULL DEFAULT 'service'         COMMENT '场景：service=AI客服 guide=AI导购 skin=AI测肤 find=AI找同款',
  `stage`      VARCHAR(10)     NOT NULL DEFAULT ''                COMMENT '服务阶段：pre=售前 in=售中 after=售后（非客服场景为空）',
  `event`      VARCHAR(16)     NOT NULL DEFAULT 'open'            COMMENT '事件：open=打开 chat=咨询 transfer=转人工',
  `user_key`   VARCHAR(64)     NOT NULL DEFAULT ''                COMMENT '用户标识（App 登录手机号，未登录为匿名访客号）',
  `user_name`  VARCHAR(60)     NOT NULL DEFAULT ''                COMMENT '用户昵称（冗余存一份，改名后历史仍可读）',
  `detail`     VARCHAR(255)    NOT NULL DEFAULT ''                COMMENT '备注：咨询取提问摘要，转人工取原因',
  `created_at` DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '发生时间',
  PRIMARY KEY (`id`),
  KEY `idx_ev_scene` (`scene`,`stage`,`created_at`),
  KEY `idx_ev_user`  (`scene`,`user_key`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='AI 使用埋点：打开 / 咨询 / 转人工';
