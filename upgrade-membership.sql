-- ============================================================
-- 会员等级三档化升级（普通用户 / 会员 / 白金会员）
-- 依据积分自动定级：>=800 白金会员，>=300 会员，其余 普通用户
-- 可重复执行。
-- ============================================================
USE mama_shop;

-- 1. 默认值改为 普通用户
ALTER TABLE t_users ALTER COLUMN level SET DEFAULT '普通用户';

-- 2. 历史等级统一按积分归档为三档
UPDATE t_users
   SET level = CASE
         WHEN points >= 800 THEN '白金会员'
         WHEN points >= 300 THEN '会员'
         ELSE '普通用户'
       END
 WHERE level NOT IN ('普通用户','会员','白金会员')
    OR level IS NULL OR level = '';

-- 3. 核对
SELECT level, COUNT(*) AS cnt FROM t_users GROUP BY level;
