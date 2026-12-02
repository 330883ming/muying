/* ============================================================
   社交数据：统一收藏表 t_favorite + 用户关注表 t_follow
   ------------------------------------------------------------
   · 收藏沿用「一张表 + target_type 区分」的设计（与 t_comment 一致）：
     target_type = goods / note / feed / article / post / circle / merchant。
     七类收藏都在 t_favorite，靠 target_type + target_id 定位目标，
     列表展示的名字/图片/作者按主键回各自业务表实时 JOIN，不落冗余字段。
   · 关注关系：follower_phone 关注 followee_id（t_users.id）。
     「我的关注」= follower_phone = 我；「我的粉丝」= followee_id = 我的用户 id。
   · 演示数据用 INSERT IGNORE + 唯一键，重复执行不会翻倍。
   执行：双击「初始化社交数据.bat」，或
   mysql -uroot -p mama_shop < init-social.sql
   ============================================================ */

SET NAMES utf8mb4;

/* ---------- 1) 统一收藏表 ---------- */
CREATE TABLE IF NOT EXISTS t_favorite (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  phone       VARCHAR(20)     NOT NULL COMMENT '收藏人手机号',
  target_type VARCHAR(12)     NOT NULL COMMENT 'goods商品/note种草/feed动态/article文章/post帖子/circle圈子/merchant商家',
  target_id   BIGINT UNSIGNED NOT NULL COMMENT '目标主键（对应各业务表 id）',
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_fav (phone, target_type, target_id),
  KEY idx_fav_phone_type (phone, target_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='统一收藏表：七类内容同一张表，target_type 区分';

/* ---------- 2) 用户关注表 ---------- */
CREATE TABLE IF NOT EXISTS t_follow (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  follower_phone VARCHAR(20)     NOT NULL COMMENT '关注者手机号',
  followee_id    BIGINT UNSIGNED NOT NULL COMMENT '被关注用户 t_users.id',
  created_at     DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_follow (follower_phone, followee_id),
  KEY idx_follow_follower (follower_phone),
  KEY idx_follow_followee (followee_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户关注关系表：我的关注 / 我的粉丝';

/* ---------- 3) 演示收藏（给测试账号 13800000001 预置七类，打开即见） ---------- */
INSERT IGNORE INTO t_favorite (phone, target_type, target_id) VALUES
('13800000001','goods',1),
('13800000001','goods',2),
('13800000001','goods',3),
('13800000001','note',2),
('13800000001','note',4),
('13800000001','feed',1),
('13800000001','feed',2),
('13800000001','article',1),
('13800000001','post',1),
('13800000001','post',2),
('13800000001','circle',1),
('13800000001','circle',3),
('13800000001','circle',5),
('13800000001','merchant',2),
('13800000001','merchant',5),
('13800000001','merchant',6);

/* ---------- 4) 演示关注 / 粉丝 ----------
   13800000001（t_users.id=1）关注 101~106 的社区作者；
   13800000002（id=2）与 15617487133（id=6）关注 1，形成「我的粉丝」。 ---------- */
INSERT IGNORE INTO t_follow (follower_phone, followee_id) VALUES
('13800000001',101),
('13800000001',102),
('13800000001',103),
('13800000001',104),
('13800000001',106),
('13800000002',1),
('15617487133',1);

/* ---------- 5) 校验输出 ---------- */
SELECT 't_favorite' AS tbl, COUNT(*) AS rows_total FROM t_favorite
UNION ALL SELECT 't_follow', COUNT(*) FROM t_follow;
