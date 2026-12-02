-- 活动表升级 + 演示数据（单表 t_activity，用 type 字段区分六类活动）
-- 用法：mysql -u root -p -D mama_shop --default-character-set=utf8mb4 < upgrade-activity.sql
-- 可重复执行：列/索引先判存在，数据按 code UPSERT，不会重复插入。

DROP PROCEDURE IF EXISTS sp_upgrade_activity;
DELIMITER //
CREATE PROCEDURE sp_upgrade_activity()
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND COLUMN_NAME='code') THEN
    ALTER TABLE t_activity ADD COLUMN `code` VARCHAR(30) NOT NULL DEFAULT '' COMMENT '活动编号' AFTER id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND COLUMN_NAME='audience') THEN
    ALTER TABLE t_activity ADD COLUMN `audience` VARCHAR(40) NOT NULL DEFAULT '普通用户' COMMENT '适用人群：普通用户/会员/白金会员';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND COLUMN_NAME='brand') THEN
    ALTER TABLE t_activity ADD COLUMN `brand` VARCHAR(60) NOT NULL DEFAULT '全部品牌' COMMENT '适用品牌';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND COLUMN_NAME='category') THEN
    ALTER TABLE t_activity ADD COLUMN `category` VARCHAR(60) NOT NULL DEFAULT '全部分类' COMMENT '适用分类';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND COLUMN_NAME='goods') THEN
    ALTER TABLE t_activity ADD COLUMN `goods` VARCHAR(255) NOT NULL DEFAULT '全场商品' COMMENT '绑定商品';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND COLUMN_NAME='visible') THEN
    ALTER TABLE t_activity ADD COLUMN `visible` TINYINT NOT NULL DEFAULT 1 COMMENT '1显示 0隐藏';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND COLUMN_NAME='threshold') THEN
    ALTER TABLE t_activity ADD COLUMN `threshold` DECIMAL(10,2) NOT NULL DEFAULT 0 COMMENT '满额门槛';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND COLUMN_NAME='off_amount') THEN
    ALTER TABLE t_activity ADD COLUMN `off_amount` DECIMAL(10,2) NOT NULL DEFAULT 0 COMMENT '减免金额';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND COLUMN_NAME='discount') THEN
    ALTER TABLE t_activity ADD COLUMN `discount` DECIMAL(5,2) NOT NULL DEFAULT 0 COMMENT '折扣';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND COLUMN_NAME='gift_amount') THEN
    ALTER TABLE t_activity ADD COLUMN `gift_amount` DECIMAL(10,2) NOT NULL DEFAULT 0 COMMENT '赠券面额';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND COLUMN_NAME='people') THEN
    ALTER TABLE t_activity ADD COLUMN `people` INT NOT NULL DEFAULT 0 COMMENT '成团人数';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND COLUMN_NAME='price') THEN
    ALTER TABLE t_activity ADD COLUMN `price` DECIMAL(10,2) NOT NULL DEFAULT 0 COMMENT '活动价';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND COLUMN_NAME='stock') THEN
    ALTER TABLE t_activity ADD COLUMN `stock` INT NOT NULL DEFAULT 0 COMMENT '库存';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND COLUMN_NAME='coupon_amount') THEN
    ALTER TABLE t_activity ADD COLUMN `coupon_amount` DECIMAL(10,2) NOT NULL DEFAULT 0 COMMENT '券面额';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND COLUMN_NAME='updated_at') THEN
    ALTER TABLE t_activity ADD COLUMN `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间';
  END IF;
  -- 老库遗留行补编号；原 id=1 升级为满减首条，由下面的种子数据覆盖完整规则
  UPDATE t_activity SET code = CASE WHEN id=1 THEN 'MJ-001' ELSE CONCAT('OLD-', LPAD(id,3,'0')) END WHERE code='';
  IF NOT EXISTS (SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND INDEX_NAME='uk_activity_code') THEN
    ALTER TABLE t_activity ADD UNIQUE KEY uk_activity_code (code);
  END IF;
  -- status 由旧中文状态统一改为数字：1 上架 / 0 下架
  IF EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND COLUMN_NAME='status' AND DATA_TYPE='varchar') THEN
    UPDATE t_activity SET status = CASE WHEN status IN ('已下架','下架','下线','结束','0') THEN '0' ELSE '1' END;
    ALTER TABLE t_activity MODIFY COLUMN status TINYINT NOT NULL DEFAULT 1 COMMENT '1上架 0下架';
  END IF;
  -- 老库 audience 列默认值仍是已废弃的「全部人群」时，统一改为「普通用户」
  IF EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_activity' AND COLUMN_NAME='audience' AND IFNULL(COLUMN_DEFAULT,'') <> '普通用户') THEN
    ALTER TABLE t_activity MODIFY COLUMN audience VARCHAR(40) NOT NULL DEFAULT '普通用户' COMMENT '适用人群：普通用户/会员/白金会员';
  END IF;
END//
DELIMITER ;
CALL sp_upgrade_activity();
DROP PROCEDURE IF EXISTS sp_upgrade_activity;

INSERT INTO t_activity
  (code,title,type,audience,brand,category,goods,start_at,end_at,status,visible,
   threshold,off_amount,discount,gift_amount,people,price,stock,coupon_amount)
VALUES
('MJ-001','新客礼盒 满199减60','满减','普通用户','爱他美','奶粉','爱他美 卓萃 幼儿配方奶粉 3段','2026-11-01 00:00:00','2026-12-31 23:59:59',1,1,199,60,0,0,0,0,0,0),
('MJ-003','奶粉专场 满500减100','满减','白金会员','爱他美','奶粉','爱他美 卓萃 幼儿配方奶粉 3段','2026-11-01 00:00:00','2026-12-15 23:59:59',1,1,500,100,0,0,0,0,0,0),
('MJ-004','纸尿裤囤货 满299减50','满减','普通用户','帮宝适','纸尿裤','帮宝适 一级帮 婴儿纸尿裤','2026-11-10 00:00:00','2026-11-30 23:59:59',1,1,299,50,0,0,0,0,0,0),
('MJ-005','辅食尝鲜 满99减20','满减','普通用户','小皮','辅食','小皮 有机果泥 苹果蓝莓','2026-10-20 00:00:00','2026-11-20 23:59:59',1,1,99,20,0,0,0,0,0,0),
('MJ-007','孕产温暖季 满299减60','满减','普通用户','十月结晶','孕产','十月结晶 孕妇哺乳月子服','2026-12-01 00:00:00','2026-12-31 23:59:59',1,1,299,60,0,0,0,0,0,0),
('MZ-001','会员日 满300享8折','满折','会员','全部品牌','全部分类','全场商品','2026-11-10 00:00:00','2026-11-30 23:59:59',1,1,300,0,8,0,0,0,0,0),
('MZ-002','奶粉会员专享 满500享85折','满折','白金会员','a2','奶粉','a2 至初 幼儿配方奶粉 3段','2026-11-15 00:00:00','2026-12-15 23:59:59',1,1,500,0,8.5,0,0,0,0,0),
('MZ-004','童装换季 满299享8折','满折','普通用户','好孩子','童装','好孩子 婴儿连体衣 纯棉哈衣','2026-10-25 00:00:00','2026-11-15 23:59:59',1,1,299,0,8,0,0,0,0,0),
('MZ-005','玩具狂欢 满399享7折','满折','普通用户','费雪','玩具','费雪 安抚海马 声光玩偶','2026-12-12 00:00:00','2026-12-18 23:59:59',1,0,399,0,7,0,0,0,0,0),
('MZ-006','喂养用品 满199享9折','满折','普通用户','贝亲','喂养','贝亲 宽口径玻璃奶瓶','2026-11-01 00:00:00','2026-11-10 23:59:59',0,0,199,0,9,0,0,0,0,0),
('ZQ-002','奶粉满赠 满499赠50元券','满赠券','普通用户','佳贝艾特','奶粉','佳贝艾特 悦白 幼儿羊奶粉 3段','2026-11-01 00:00:00','2026-12-20 23:59:59',1,1,499,0,0,50,0,0,0,0),
('ZQ-003','纸尿裤买赠 满399赠30元券','满赠券','普通用户','好奇','纸尿裤','好奇 铂金装 婴儿纸尿裤','2026-11-18 00:00:00','2026-12-10 23:59:59',1,1,399,0,0,30,0,0,0,0),
('ZQ-004','辅食满赠 满159赠15元券','满赠券','普通用户','嘉宝','辅食','嘉宝 婴儿营养米粉 原味','2026-11-05 00:00:00','2026-11-25 23:59:59',1,1,159,0,0,15,0,0,0,0),
('ZQ-006','玩具满赠 满299赠40元券','满赠券','普通用户','澳贝','玩具','澳贝 婴儿手摇铃套装','2026-11-01 00:00:00','2026-11-15 23:59:59',0,0,299,0,0,40,0,0,0,0),
('PT-001','有机棉连体衣 2人团','拼团','会员','好孩子','童装','好孩子 婴儿连体衣 纯棉哈衣','2026-11-15 00:00:00','2026-11-30 23:59:59',1,1,0,0,0,0,2,59,0,0),
('PT-003','爱他美奶粉 3人团','拼团','普通用户','爱他美','奶粉','爱他美 卓萃 幼儿配方奶粉 3段','2026-11-20 00:00:00','2026-12-10 23:59:59',1,1,0,0,0,0,3,359,0,0),
('PT-004','好奇纸尿裤 2人团','拼团','普通用户','好奇','纸尿裤','好奇 铂金装 婴儿纸尿裤','2026-11-22 00:00:00','2026-12-05 23:59:59',1,1,0,0,0,0,2,89,0,0),
('PT-005','小皮果泥 4人团','拼团','普通用户','小皮','辅食','小皮 有机果泥 苹果蓝莓','2026-11-10 00:00:00','2026-11-20 23:59:59',1,1,0,0,0,0,4,39,0,0),
('PT-006','费雪玩偶 2人团','拼团','普通用户','费雪','玩具','费雪 安抚海马 声光玩偶','2026-12-01 00:00:00','2026-12-20 23:59:59',1,0,0,0,0,0,2,99,0,0),
('MS-002','爱他美奶粉 限时秒杀','秒杀','普通用户','爱他美','奶粉','爱他美 卓萃 幼儿配方奶粉 3段','2026-11-24 00:00:00','2026-11-24 23:59:59',1,1,0,0,0,0,0,299,50,0),
('MS-004','小皮果泥 秒杀','秒杀','普通用户','小皮','辅食','小皮 有机果泥 苹果蓝莓','2026-11-20 00:00:00','2026-11-22 23:59:59',1,1,0,0,0,0,0,29,300,0),
('MS-005','妙思乐洗护 秒杀','秒杀','会员','妙思乐','洗护','妙思乐 婴儿洗发沐浴二合一','2026-12-01 00:00:00','2026-12-03 23:59:59',1,0,0,0,0,0,0,59,80,0),
('MS-006','贝亲奶瓶 秒杀','秒杀','普通用户','贝亲','喂养','贝亲 宽口径玻璃奶瓶','2026-11-01 00:00:00','2026-11-05 23:59:59',0,0,0,0,0,0,0,79,120,0),
('YH-001','新人券 满199减20','优惠券','普通用户','全部品牌','全部分类','全场商品','2026-11-01 00:00:00','2026-12-31 23:59:59',1,1,199,0,0,0,0,0,0,20),
('YH-003','满599减80','优惠券','白金会员','全部品牌','全部分类','全场商品','2026-11-01 00:00:00','2026-12-31 23:59:59',1,0,599,0,0,0,0,0,0,80),
('YH-004','奶粉专享券 满500减100','优惠券','白金会员','爱他美','奶粉','爱他美 卓萃 幼儿配方奶粉 3段','2026-11-01 00:00:00','2026-12-31 23:59:59',1,1,500,0,0,0,0,0,0,100),
('YH-005','纸尿裤券 满199减30','优惠券','普通用户','好奇','纸尿裤','好奇 铂金装 婴儿纸尿裤','2026-11-15 00:00:00','2026-12-15 23:59:59',1,1,199,0,0,0,0,0,0,30),
('YH-006','辅食无门槛券','优惠券','普通用户','嘉宝','辅食','嘉宝 婴儿营养米粉 原味','2026-11-20 00:00:00','2026-11-30 23:59:59',1,1,0,0,0,0,0,0,0,10),
('YH-007','玩具满减券 满399减60','优惠券','普通用户','费雪','玩具','费雪 安抚海马 声光玩偶','2026-12-01 00:00:00','2026-12-31 23:59:59',1,0,399,0,0,0,0,0,0,60),
('YH-008','孕产专享券 满299减50','优惠券','普通用户','十月结晶','孕产','十月结晶 孕妇哺乳月子服','2026-11-01 00:00:00','2026-11-15 23:59:59',0,0,299,0,0,0,0,0,0,50)
ON DUPLICATE KEY UPDATE
    code=VALUES(code),
    title=VALUES(title),
    type=VALUES(type),
    audience=VALUES(audience),
    brand=VALUES(brand),
    category=VALUES(category),
    goods=VALUES(goods),
    start_at=VALUES(start_at),
    end_at=VALUES(end_at),
    status=VALUES(status),
    visible=VALUES(visible),
    threshold=VALUES(threshold),
    off_amount=VALUES(off_amount),
    discount=VALUES(discount),
    gift_amount=VALUES(gift_amount),
    people=VALUES(people),
    price=VALUES(price),
    stock=VALUES(stock),
    coupon_amount=VALUES(coupon_amount),
    updated_at=NOW();

-- 人群口径统一为三档（普通用户/会员/白金会员，包含关系：普通用户 ⊃ 会员 ⊃ 白金会员）
-- 「全部人群」档位已废弃，其对应活动一并删除（含用户自建），避免重跑脚本时回流
DELETE FROM t_activity WHERE audience='全部人群';
-- 其它历史人群值归一为「普通用户」，活动本身保留
UPDATE t_activity SET audience='普通用户'
 WHERE audience IN ('新客','老客','孕妈','0-6月宝宝','7-12月宝宝','1-3岁宝宝');

SELECT type, COUNT(*) AS cnt FROM t_activity GROUP BY type ORDER BY FIELD(type,'满减','满折','满赠券','拼团','秒杀','优惠券');
