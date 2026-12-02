/* ============================================================
   角色权限 + AI 配置（模型槽位 / 运营小助手）落库
   ------------------------------------------------------------
   之前只有 t_ai_config（七个场景的对话配置）落了库，另三块还在浏览器：
     · 角色权限管理     → 新增 t_role + t_role_perm
     · 运营小助手角色   → 新增 t_ai_assist_role
     · 大模型槽位 / 密钥 → 新增 t_ai_model
   员工表补 role_id，与角色表正式关联（原 role 字符串保留兼容）。

   设计要点：
     · t_role_perm 以「页面」为最小单位，ops 存该页面的操作权限数组（JSON），
       与运营端菜单逐级对应；父模块不单独授权，隐藏父模块由子页面全无权限推导。
     · 超级管理员 all_perm=1，不写权限行，服务端直接判全权。
     · 模型密钥只在本机原型里落库；生产应由后端代理持有并加密，接口不回显日志。
   可重复执行（IF NOT EXISTS / ON DUPLICATE KEY），不会翻倍、不会覆盖已改内容。
   执行：mysql -uroot -p mama_shop < init-role-ai.sql
   ============================================================ */

SET NAMES utf8mb4;

/* ---------- 1) 角色主表 ---------- */
CREATE TABLE IF NOT EXISTS t_role (
  id           INT UNSIGNED  NOT NULL AUTO_INCREMENT COMMENT '角色 ID，1-4 为内置角色',
  name         VARCHAR(40)   NOT NULL                COMMENT '角色名称（运营端顶部身份下拉取此值）',
  code         VARCHAR(40)   NULL DEFAULT NULL       COMMENT '角色编码：super/ops/cs/viewer/self_x',
  description  VARCHAR(200)  NOT NULL DEFAULT ''     COMMENT '角色说明',
  is_system    TINYINT       NOT NULL DEFAULT 0      COMMENT '1 系统内置，不可删除 / 改名',
  all_perm     TINYINT       NOT NULL DEFAULT 0      COMMENT '1 拥有全部权限（超级管理员）',
  perm_ver     INT           NOT NULL DEFAULT 6      COMMENT '推荐权限版本，升级时用于判断是否重置',
  status       TINYINT       NOT NULL DEFAULT 1      COMMENT '1 启用 / 0 停用',
  sort         INT           NOT NULL DEFAULT 0      COMMENT '排序，越小越靠前',
  created_at   DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_role_name (name),
  UNIQUE KEY uk_role_code (code),
  KEY idx_role_sort (sort)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='运营后台角色（系统设置-角色权限管理）';

/* ---------- 2) 角色 × 页面权限 ---------- */
CREATE TABLE IF NOT EXISTS t_role_perm (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  role_id    INT UNSIGNED    NOT NULL              COMMENT 't_role.id',
  page_id    VARCHAR(40)     NOT NULL              COMMENT '页面 id，与运营端菜单页面一致，如 goods/aftersale',
  group_id   VARCHAR(40)     NOT NULL DEFAULT ''   COMMENT '所属父模块 id，如 goods/order',
  page_name  VARCHAR(40)     NOT NULL DEFAULT ''   COMMENT '页面名称快照，便于直接查库',
  ops        JSON            NULL                  COMMENT '该页面被授予的操作权限数组，如 ["查看","导出"]',
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_role_page (role_id, page_id),
  KEY idx_perm_page (page_id),
  CONSTRAINT fk_perm_role FOREIGN KEY (role_id) REFERENCES t_role (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='角色页面权限：一行一个页面，ops 为操作权限数组';

/* ---------- 3) 运营小助手：按角色一套人设 ---------- */
CREATE TABLE IF NOT EXISTS t_ai_assist_role (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  role_key      VARCHAR(40)  NOT NULL              COMMENT '角色标识：__default__ 兜底，其余取角色名',
  role_name     VARCHAR(40)  NOT NULL DEFAULT ''   COMMENT '角色显示名，兜底行为「未配置角色」',
  role_def      VARCHAR(2000) NOT NULL DEFAULT ''  COMMENT '角色定义：AI 是谁 / 负责什么',
  constraint_text VARCHAR(2000) NOT NULL DEFAULT '' COMMENT '约束：硬性边界与回答规则',
  prompt        TEXT                              COMMENT '提示词：语气风格 / 回答方式',
  greeting      VARCHAR(600) NOT NULL DEFAULT ''   COMMENT '开场白',
  note          VARCHAR(200) NOT NULL DEFAULT ''   COMMENT '界面上的说明小字',
  quick         JSON         NULL                  COMMENT '快捷提问，最多 6 条',
  status        TINYINT      NOT NULL DEFAULT 1,
  sort          INT          NOT NULL DEFAULT 0,
  saved_by      VARCHAR(60)  NOT NULL DEFAULT '',
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_assist_role (role_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='运营小助手按角色的 AI 人设配置（AI 配置-运营小助手）';

/* ---------- 4) 大模型槽位 ---------- */
CREATE TABLE IF NOT EXISTS t_ai_model (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  slot         VARCHAR(40)  NOT NULL              COMMENT '槽位标识，与前端模型 id 一致：deepseek/qwen/...',
  display_name VARCHAR(60)  NOT NULL DEFAULT ''   COMMENT '模型显示名',
  api_base     VARCHAR(255) NOT NULL DEFAULT ''   COMMENT '接口地址（Base URL）',
  api_ver      VARCHAR(80)  NOT NULL DEFAULT ''   COMMENT '模型版本 / 名称',
  api_path     VARCHAR(120) NOT NULL DEFAULT '/v1/chat/completions' COMMENT '请求路径',
  api_key      VARCHAR(255) NOT NULL DEFAULT ''   COMMENT '密钥（仅本机原型；生产应由后端代理持有）',
  temperature  DECIMAL(3,2) NOT NULL DEFAULT 0.70,
  max_tokens   INT          NOT NULL DEFAULT 4096,
  timeout_sec  INT          NOT NULL DEFAULT 30,
  ctx_len      INT          NOT NULL DEFAULT 10   COMMENT '上下文轮数',
  concurrency  INT          NOT NULL DEFAULT 5    COMMENT '并发数',
  retry_num    INT          NOT NULL DEFAULT 1    COMMENT '失败重试次数',
  is_default   TINYINT      NOT NULL DEFAULT 0    COMMENT '1 默认槽位',
  probe        TINYINT      NOT NULL DEFAULT 1    COMMENT '1 保存前探测连通性',
  connected    TINYINT      NOT NULL DEFAULT 0    COMMENT '1 已连通',
  validated    TINYINT      NOT NULL DEFAULT 0    COMMENT '1 密钥校验通过',
  note         VARCHAR(200) NOT NULL DEFAULT '',
  status       TINYINT      NOT NULL DEFAULT 1,
  last_test_at DATETIME     NULL                  COMMENT '最近测试时间',
  created_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_model_slot (slot)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='大模型槽位配置（系统设置-模型配置，密钥仅本机原型）';

/* ---------- 5) 员工表补角色外键 ---------- */
DROP PROCEDURE IF EXISTS sp_emp_role;
DELIMITER $$
CREATE PROCEDURE sp_emp_role()
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_employee' AND COLUMN_NAME = 'role_id') THEN
    ALTER TABLE t_employee ADD COLUMN role_id INT UNSIGNED NULL DEFAULT NULL
      COMMENT '所属角色 t_role.id，与 role 字符串并存' AFTER role;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_employee' AND INDEX_NAME = 'idx_emp_role_id') THEN
    ALTER TABLE t_employee ADD KEY idx_emp_role_id (role_id);
  END IF;
END $$
DELIMITER ;
CALL sp_emp_role();
DROP PROCEDURE sp_emp_role;

/* ---------- 6) 内置角色种子（权限行由运营端首次同步写入，这里只保证角色存在） ---------- */
INSERT INTO t_role (id, name, code, description, is_system, all_perm, perm_ver, status, sort) VALUES
(1, '超级管理员', 'super',  '拥有全部菜单与操作权限（系统内置，不可修改）', 1, 1, 6, 1, 1),
(2, '运营管理员', 'ops',    '负责商品、订单、活动、社区、客服与知识库运营', 1, 0, 6, 1, 2),
(3, '客服专员',   'cs',     '处理订单退款、人工接待、用户咨询与违规内容',   1, 0, 6, 1, 3),
(4, '数据查看员', 'viewer', '只读查看订单、商品、用户、AI 统计与接待报表', 1, 0, 6, 1, 4)
ON DUPLICATE KEY UPDATE
  code = VALUES(code), is_system = VALUES(is_system), sort = VALUES(sort);

/* ---------- 7) 模型槽位种子（密钥留空，由运营端填写后保存） ---------- */
INSERT INTO t_ai_model (slot, display_name, api_base, api_ver, api_path, is_default, note) VALUES
('deepseek', 'DeepSeek-V3',   'https://api.deepseek.com/v1', 'deepseek-chat', '/chat/completions', 1, '官方接口，导购/客服默认使用'),
('qwen',     '通义千问 Qwen-Max', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-max', '/chat/completions', 0, '阿里云百炼兼容模式，测肤等图像场景')
ON DUPLICATE KEY UPDATE
  display_name = VALUES(display_name), api_base = VALUES(api_base), api_ver = VALUES(api_ver);

/* ---------- 7.5) 员工表里的自建角色补建 ----------
   早期角色管理只存浏览器，员工表里可能存在「吉祥物」这类自建角色；
   按名字补进 t_role（非内置、排序靠后），否则 role_id 永远填不上。 */
INSERT INTO t_role (name, code, description, is_system, all_perm, perm_ver, status, sort)
SELECT DISTINCT e.role, NULL, '从员工表迁移的自建角色', 0, 0, 6, 1, 90
FROM t_employee e
LEFT JOIN t_role r ON r.name = e.role
WHERE e.role <> '' AND r.id IS NULL;

/* ---------- 8) 员工角色回填 ---------- */
UPDATE t_employee e
JOIN t_role r ON r.name = e.role
SET e.role_id = r.id
WHERE e.role_id IS NULL;

/* ---------- 9) 结果 ---------- */
SELECT 't_role' AS tbl, COUNT(*) AS n FROM t_role
UNION ALL SELECT 't_role_perm', COUNT(*) FROM t_role_perm
UNION ALL SELECT 't_ai_assist_role', COUNT(*) FROM t_ai_assist_role
UNION ALL SELECT 't_ai_model', COUNT(*) FROM t_ai_model
UNION ALL SELECT 't_ai_config', COUNT(*) FROM t_ai_config;
