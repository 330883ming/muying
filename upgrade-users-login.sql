-- ============================================================
-- App 端登录支持：给 t_users 增加 login_password 列，并为演示用户设置初始密码
-- 目标：MySQL 8.0 · 库 mama_shop · 可重复执行（IF NOT EXISTS + 幂等 UPDATE）
-- 执行：双击同目录的「升级用户登录.bat」，或
--       mysql -u root -p -D mama_shop < upgrade-users-login.sql
-- 演示账号（统一初始密码 123456，与运营端员工密码一致，便于记忆）：
--   手机号 13800000001 / 密码 123456  → 小满妈妈（银卡会员）
--   手机号 13800000002 / 密码 123456  → 糖糖妈咪（普通会员）
-- 说明：演示明文密码，仅用于本地教学项目；生产环境必须改为加盐哈希存储。
-- ============================================================

USE mama_shop;

-- 列不存在才添加，重复执行不报错
SET @col_exists = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_users' AND COLUMN_NAME = 'login_password'
);
SET @add_col = IF(@col_exists = 0,
  'ALTER TABLE t_users ADD COLUMN login_password VARCHAR(64) NOT NULL DEFAULT '''' COMMENT ''登录密码（演示明文）'' AFTER phone',
  'SELECT 1');
PREPARE stmt FROM @add_col;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 为已有演示用户补初始密码 123456（只覆盖空密码，不覆盖用户自行修改过的密码）
UPDATE t_users SET login_password = '123456'
WHERE login_password = '' AND phone IN ('13800000001', '13800000002');

-- 展示结果，便于核对
SELECT id, nickname, phone, login_password, level FROM t_users ORDER BY id;
