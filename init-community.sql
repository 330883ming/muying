-- ============================================================
-- App 端「妈妈社区」结构与演示数据
-- 复用 init-db.sql 里已建好的 5 张表：t_circle / t_article / t_notes / t_posts / t_feeds
-- 与管理端「社区管理」五个页面一一对应：
--     文章管理 = t_article · 种草管理 = t_notes · 圈子管理 = t_circle
--     帖子管理 = t_posts  · 动态管理 = t_feeds
-- 本脚本做三件事：
--   1) 结构补齐：给 t_notes 补 circle_id / goods_id，给 t_article 补 circle_id / cover
--      （内容要能按圈子筛选、种草要能关联商品、文章要能带封面图）
--   2) 写入 6 位社区演示作者（t_users，无手机号、无密码，仅用于内容署名）
--   3) 写入 6 个圈子 / 6 篇文章 / 10 篇种草 / 10 个帖子 / 6 条动态
-- 目标：MySQL 8.0 · 库 mama_shop · 可重复执行（列存在性判断 + INSERT IGNORE 固定 id）
-- 执行：双击同目录「初始化社区数据.bat」，或
--       mysql -u root -p -D mama_shop < init-community.sql
-- ============================================================

USE mama_shop;

-- ---------------- 1. 结构补齐（列不存在才加，重复执行不报错） ----------------
SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_notes' AND COLUMN_NAME='circle_id');
SET @s := IF(@c=0,
  'ALTER TABLE t_notes ADD COLUMN circle_id BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT ''所属圈子'' AFTER user_id',
  'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_notes' AND COLUMN_NAME='goods_id');
SET @s := IF(@c=0,
  'ALTER TABLE t_notes ADD COLUMN goods_id BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT ''关联商品'' AFTER circle_id',
  'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_article' AND COLUMN_NAME='circle_id');
SET @s := IF(@c=0,
  'ALTER TABLE t_article ADD COLUMN circle_id BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT ''所属圈子'' AFTER author',
  'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_article' AND COLUMN_NAME='cover');
SET @s := IF(@c=0,
  'ALTER TABLE t_article ADD COLUMN cover VARCHAR(200) NOT NULL DEFAULT '''' COMMENT ''封面图'' AFTER circle_id',
  'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 种草补封面 / 标签 / 发布方式（与 App「写种草」表单字段一致，见 init-note-fields.sql）
SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_notes' AND COLUMN_NAME='cover');
SET @s := IF(@c=0,
  'ALTER TABLE t_notes ADD COLUMN cover VARCHAR(255) NOT NULL DEFAULT '''' COMMENT ''封面图（相对路径）'' AFTER images',
  'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_notes' AND COLUMN_NAME='tags');
SET @s := IF(@c=0,
  'ALTER TABLE t_notes ADD COLUMN tags VARCHAR(200) NOT NULL DEFAULT '''' COMMENT ''标签，逗号分隔'' AFTER content',
  'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_notes' AND COLUMN_NAME='publish_at');
SET @s := IF(@c=0,
  'ALTER TABLE t_notes ADD COLUMN publish_at DATETIME NULL DEFAULT NULL COMMENT ''定时发布时间，NULL 表示立即'' AFTER created_at',
  'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- ---------------- 2. 圈子（id 1、2 由 init-db.sql 建好，这里补齐 3-6） ----------------
INSERT IGNORE INTO t_circle (id, name, description, members, status) VALUES
  (3, '睡眠训练营', '哄睡、夜醒、接觉，一起把觉睡整', 2130, '正常'),
  (4, '同城遛娃',   '周末带娃去哪儿，同城妈妈互相约', 1560, '正常'),
  (5, '好物测评团', '真实自用感受，不吹不黑', 3420, '正常'),
  (6, '产后修复站', '腹直肌、盆底肌、情绪，都值得被认真对待', 980, '正常');

-- ---------------- 3. 社区演示作者（无手机号/密码，不进登录链路） ----------------
INSERT IGNORE INTO t_users (id, openid, nickname, phone, baby_month, level, points) VALUES
  (101, 'demo_cm_101', '团子麻麻',    '', 14, '白金会员', 920),
  (102, 'demo_cm_102', '一颗小奶糖',  '',  9, '会员',     420),
  (103, 'demo_cm_103', '双胎妈妈阿May','', 22, '白金会员', 1180),
  (104, 'demo_cm_104', '米粒儿妈妈',  '', 20, '会员',     380),
  (105, 'demo_cm_105', '新手妈妈小舟','',  3, '普通用户',  60),
  (106, 'demo_cm_106', '果果妈咪',    '', 30, '白金会员', 1460);

-- ---------------- 4. 文章（官方/达人长文） ----------------
INSERT IGNORE INTO t_article (id, title, author, circle_id, cover, category, content, views, status) VALUES
  (1, '0-6 个月喂养时间表：按月龄对照，不用再问人', '贝优芽育儿组', 1, 'assets/goods/milkpowder.png', '育儿知识',
   '很多新手妈妈的焦虑，来自“不知道这个月该吃多少”。其实 0-6 个月的喂养节奏，按月龄对照就很清楚。\n\n0-1 个月：按需喂养，一天 8-12 次，每次 60-90ml。这个阶段不要刻意拉长间隔，宝宝哭了先看是不是饿了、尿了、困了。\n\n1-3 个月：间隔逐渐拉到 3 小时左右，每次 90-120ml，一天 6-8 次。夜里如果宝宝没醒，不必叫醒喂。\n\n3-6 个月：每次 120-150ml，一天 5-6 次。开始出现“厌奶期”，表现为吃几口就扭头，这时不要强迫，换个安静环境再喂。\n\n需要提醒的是：配方奶宝宝和母乳宝宝的节奏不完全一样，母乳更容易消化，间隔可以更短。判断吃没吃够，看尿量（一天 6 片以上湿尿裤）和体重增长曲线，比看奶量数字准。',
   12800, '已发布'),
  (2, '辅食添加 30 天计划：从第一口米粉到自主进食', '辅食研究所', 2, 'assets/goods/food.png', '辅食添加',
   '第一口辅食建议在满 6 个月、挺舌反射消失、能靠坐的时候开始。第一周只用高铁米粉，从一小勺开始，冲得稀一点。\n\n第 1-7 天：米粉为主，一天一次，安排在上午，方便观察过敏反应。每次加一种新食材，连续吃 3 天再换下一种。\n\n第 8-20 天：加入根茎类泥（南瓜、胡萝卜、土豆）和绿叶菜泥，质地从稀糊过渡到稠糊。这个阶段奶仍是主食，辅食一天 1-2 次。\n\n第 21-30 天：尝试肉泥、蛋黄（从四分之一个开始）、豆腐。开始给手指食物，比如蒸软的胡萝卜条，让宝宝自己抓着吃，弄脏是必经过程。\n\n三条底线：一岁前不加盐糖蜂蜜；新食材一次只加一种；出现皮疹、呕吐、腹泻立刻停掉并记录。',
   9630, '已发布'),
  (3, '纸尿裤怎么选？吸水量、透气性、腰围三个维度实测', '好物测评团', 5, 'assets/goods/diaper.png', '用品测评',
   '我们把市面上常见的 6 款纸尿裤做了同一条件下的对比：同样倒入 150ml 生理盐水，计时吸收速度，静置 3 分钟后用纸巾按压看反渗。\n\n吸水量：夜用款普遍在 300ml 以上，日用款 150-200ml。夜里漏尿多半不是吸水量不够，而是腰围没贴合。\n\n透气性：把纸尿裤罩在装热水的杯子上，看上方玻璃片起雾时间。底膜是透气无纺布的产品，起雾明显更快，红屁股概率更低。\n\n腰围：弹力腰围的拉伸回复次数决定会不会越穿越松。选的时候看宝宝大腿根有没有勒痕，有勒痕不是换大码，而是换腰围弹性更好的款。\n\n结论：白天用轻薄款勤换，夜里用吸水量大的款；不要一次囤太多，宝宝长个阶段换码很快。',
   7420, '已发布'),
  (4, '温柔离乳 14 天：不哭闹、不涨奶的做法', '贝优芽育儿组', 1, 'assets/goods/feeding.png', '经验分享',
   '离乳最难的不是宝宝，是妈妈的心理建设和涨奶。14 天计划的核心是“先减白天、再减夜里、每次减一顿”。\n\n第 1-4 天：减掉白天最容易替代的那一顿，用杯子或吸管杯给配方奶，喂奶地点换到客厅，不要坐在原来的喂奶椅上。\n\n第 5-9 天：再减一顿，同时把夜奶的间隔拉长。宝宝夜里醒来先拍哄 5 分钟，实在不行再喂，逐步让“醒来”和“吃奶”脱钩。\n\n第 10-14 天：只剩睡前一顿，最后用爸爸哄睡替代。涨奶时少量挤出到不胀为止，不要排空，否则会刺激更多分泌。\n\n如果出现硬块、发热，及时就医，不要硬扛。离乳期间多抱抱宝宝，亲密感不能一起断掉。',
   5310, '已发布'),
  (5, '宝宝湿疹反复？先排查这 5 个日常诱因', '贝优芽育儿组', 1, 'assets/goods/wash.png', '健康护理',
   '湿疹反复，八成不是“没涂够药”，而是诱因一直在。按这 5 项逐一排查，通常一周内能看到变化。\n\n一、洗澡水太热。水温 37℃ 左右，时间 5-10 分钟，洗完 3 分钟内涂保湿霜，这是最关键的一步。\n\n二、洗衣液残留。宝宝衣物单独洗，多用一次清水漂洗，不要用柔顺剂。\n\n三、贴身衣物材质。纯棉、无标签、宽松，羊毛和化纤直接接触皮肤容易诱发。\n\n四、环境湿度。冬天开暖气房间湿度低于 30% 时，湿疹会明显加重，加湿到 45%-55%。\n\n五、食物。只在明确“吃完 2 小时内加重”时才考虑忌口，盲目忌口反而影响营养。\n\n保湿霜一天涂 3-5 次，用量要足；中重度湿疹需要在医生指导下用激素药膏，不要因为“怕激素”拖成慢性。',
   8890, '已发布'),
  (6, '囤货清单：这 8 类母婴用品真的不用买贵的', '好物测评团', 5, 'assets/goods/toy.png', '选购指南',
   '养娃两年，最后发现省钱的地方都在这 8 类。\n\n1. 婴儿衣服：长得快，一季就小，纯棉 A 类即可，不必买大牌。\n2. 口水巾、浴巾：消耗品，选吸水好的纯棉，多备几条比买贵的实用。\n3. 玩具：0-1 岁宝宝对声光玩具的新鲜感只有两周，租或买二手更划算。\n4. 辅食工具：蒸煮搅拌一体的机器，中端价位就够，贵在刀头和清洗方便。\n5. 婴儿床：认准安全标准，不必买功能复杂的，能拼大床最实用。\n6. 洗护用品：无香精无皂基就行，贵价的核心成分差异没价格差那么大。\n7. 湿巾：看成分表和厚度，不看品牌。\n8. 学步鞋：学步期光脚最好，鞋子只要软、宽、防滑。\n\n真正值得花钱的：安全座椅、推车、奶粉（按宝宝适应度选）。这三样涉及安全和口粮，不要省。',
   15200, '已发布');

-- ---------------- 5. 种草笔记（图文，可关联商品） ----------------
INSERT IGNORE INTO t_notes (id, user_id, circle_id, goods_id, title, content, images, likes, status) VALUES
  (1, 1, 2, 5, '6 个月第一口米粉，我踩过的 3 个坑',
   '第一个坑：冲太稠。第一次我按说明书“一勺兑 30ml”，结果稠得像糊墙，宝宝吃一口就吐。后来改成 60ml 水冲一勺，稀一点他才肯吞。\n\n第二个坑：用奶瓶喂。米粉必须用勺子，这是锻炼吞咽和口腔肌肉的第一步，奶瓶喂等于跳过练习。\n\n第三个坑：一次加太多种。我第一次就加了南瓜泥，结果起了小红点，停了三天才好。新食材真的三天一种，别急。\n\n现在小满吃了一个月，从一勺到小半碗，高铁米粉一直吃这个牌子，冲开没有结块。',
   '["assets/goods/food.png","assets/goods/feeding.png"]', 168, '已发布'),
  (2, 101, 5, 3, '花王、尤妮佳、帮宝适，我家夜用实测一个月',
   '团子 14 个月，夜里尿量大，之前天天早上洗床单。这次把三款夜用各用一周，记录漏尿次数。\n\n花王：吸收最快，压下去不反渗，腰围弹性好，一周 0 次漏。缺点是厚，夏天略闷。\n\n尤妮佳：薄，透气好，但夜里 8 小时后屁股有点潮，一周漏了 1 次。\n\n帮宝适：性价比高，但腰围偏硬，团子大腿根有勒痕，一周漏了 2 次。\n\n结论：夜里用花王，白天用尤妮佳勤换。囤货别囤太多，团子从 L 到 XL 只用了两个月。',
   '["assets/goods/diaper.png"]', 342, '已发布'),
  (3, 2, 1, 0, '断夜奶第 7 天，终于睡了整觉',
   '糖糖 6 个月，之前夜里醒 3-4 次，每次都要含着奶睡。我用了“渐进拉长间隔”法：\n\n第 1-2 天：夜醒先拍哄 3 分钟再喂。\n第 3-4 天：拍哄 5 分钟，能睡回去就不喂。\n第 5-6 天：只喂一次，另一次用温水替代。\n第 7 天：从 9 点睡到 5 点，中间没醒。\n\n关键是白天要吃饱，睡前那顿加 20ml。还有，爸爸参与哄睡效果比妈妈好，因为宝宝闻不到奶味。',
   '["assets/goods/bedding.png"]', 256, '已发布'),
  (4, 102, 3, 0, '哄睡 40 分钟到 8 分钟，只改了这一步',
   '以前哄睡流程是：抱摇 → 走动 → 唱歌 → 放下 → 醒 → 重来，平均 40 分钟。\n\n后来儿保医生问我：你是不是等他睡着了才放下？我说是。她说这就是问题——宝宝在怀里睡着，醒来发现环境变了，就会警觉。\n\n改成“迷糊但清醒时放下”，手留在背上轻拍，第一晚哭了 12 分钟，第二晚 6 分钟，第五晚放下就自己睡了。\n\n现在流程固定：洗澡 → 抚触 → 关灯 → 白噪音 → 放床拍 3 分钟。8 分钟能睡着。',
   '["assets/goods/bedding.png","assets/goods/toy.png"]', 428, '已发布'),
  (5, 103, 4, 10, '双胎推车实测：能塞进后备箱的只有这两款',
   '双胎出门，推车是第一道坎。我家车是普通轿车，后备箱 430L，试了 4 款：\n\n并排款：宽 72cm，电梯门勉强过，后备箱放不下，pass。\n前后款：窄，能进后备箱，但转弯半径大，商场里不好推。\n折叠并排：能对折，塞得下，但重 14kg，一个人搬上车费劲。\n轻便前后款：9kg，一秒收车，能立着放，最后选的这个。\n\n建议：先量后备箱开口高度和电梯门宽，再看推车参数，别只看重量。',
   '["assets/goods/travel.png"]', 189, '已发布'),
  (6, 1, 6, 0, '产后 42 天复查，医生说这 3 项别拖',
   '很多妈妈复查只看“子宫恢复”，其实还有三项：\n\n1. 盆底肌评估：漏尿、下坠感都是信号，越早做康复越好，别等断奶。\n2. 腹直肌分离：超过 2 指不要做卷腹，会越练越开，先做呼吸训练。\n3. 情绪量表：我那时候天天哭，以为是激素，其实是需要人帮忙。\n\n医生说了一句我记到现在：产后修复不是“恢复身材”，是恢复功能。',
   '[]', 512, '已发布'),
  (7, 104, 2, 8, '辅食机用了半年，我后悔买贵的那台',
   '第一台买了进口的，1200 块，功能一堆，实际只用“蒸”和“打泥”。清洗要拆 5 个零件，每次洗完我都想放弃做辅食。\n\n后来换了台 269 的蒸煮搅拌一体，两个按钮，拆洗 2 个零件，反而天天用。\n\n给要买的妈妈三个建议：一看刀头能不能拆洗，二看杯体是不是玻璃（塑料的容易留味），三看容量 300ml 左右最合适，太大打少量泥打不细。\n\n功能越少越会用，这就是辅食机的真相。',
   '["assets/goods/appliance.png","assets/goods/food.png"]', 297, '已发布'),
  (8, 106, 6, 9, '宝宝衣服洗不干净？换洗衣液比换洗衣机有用',
   '果果吃辅食那阵，围兜和袖口全是南瓜泥，普通洗衣液洗完还是黄的。\n\n换了无添加的婴儿洗衣液后，同样的洗衣程序，污渍明显淡了。原因很简单：成人洗衣液靠荧光增白剂“看起来白”，婴儿款靠表面活性剂真去污。\n\n两个习惯也很有用：脏了立刻用冷水冲（热水会把蛋白质固化），以及多用一次漂洗，减少残留。\n\n宝宝湿疹反复的妈妈，先检查一下洗衣液和柔顺剂，这个坑我踩过。',
   '["assets/goods/clothing.png"]', 214, '已发布'),
  (9, 105, 1, 4, '混合喂养一个月，奶量这样追回来',
   '小舟 3 个月，我产后奶量一直不够，混合喂养了一个月，现在基本能全母乳。\n\n做对的三件事：\n1. 每次先亲喂 15 分钟再补奶粉，不要反过来。\n2. 夜里坚持亲喂 2 次，夜里泌乳素最高。\n3. 喝够水，一天 2L 以上，比喝各种汤有用。\n\n做错的一件事：一开始怕宝宝饿，奶粉给太多，结果他吃饱了就不吸，奶量掉得更快。\n\n追奶这件事，急不得，但方向要对。',
   '["assets/goods/milkpowder.png"]', 176, '已发布'),
  (10, 2, 5, 1, '66cm 连体衣买了 5 件，只有这 2 件耐穿',
   '糖糖 6 个月，66cm 阶段我买了 5 件连体衣，穿到最后只有 2 件还在轮换。\n\n不耐穿的 3 件共同点：领口是套头的（每次穿像打仗）、裤裆是按扣但只有 3 颗（换尿裤要解半天）、面料偏薄（洗三次就变形）。\n\n耐穿的 2 件：前开襟斜扣、裤裆到脚踝一整排按扣、双层棉。虽然贵 20 块，但穿了两个月没变形。\n\n结论：买连体衣先看开合方式，再看面料克重，最后才看花色。',
   '["assets/goods/clothing.png"]', 233, '已发布');

-- ---------------- 6. 帖子（圈子问答/讨论） ----------------
INSERT IGNORE INTO t_posts (id, circle_id, user_id, title, content, replies, top, status) VALUES
  (1, 1, 105, '宝宝 4 个月夜里频繁醒，是猛长期还是缺钙？',
   '之前能睡 5 小时，这两周变成 2 小时一醒，闭着眼睛哭，喂了奶就睡。白天精神挺好，体重也在长。婆婆说是缺钙，让补钙。要不要去医院查一下？',
   46, 1, '正常'),
  (2, 2, 102, '8 个月能吃蛋黄吗？家里老人说会过敏',
   '儿保医生说要加蛋黄，但我妈说她和我就对鸡蛋过敏，让我一岁后再加。到底听谁的？如果要加，从多少开始？',
   23, 0, '正常'),
  (3, 3, 101, '2 岁还要抱睡，有没有温和的戒抱睡方法',
   '团子 2 岁，必须抱着走才睡，一放下就醒。我腰已经受不了了。试过让他哭，哭了 40 分钟我受不了。有没有不那么激烈的方法？',
   31, 1, '正常'),
  (4, 4, 103, '杭州西湖区，周末有没有一起遛娃的？',
   '双胎 22 个月，一个人带出门实在看不住。想找同小区的妈妈周末一起去公园，互相搭把手。我们在文三路附近。',
   18, 0, '正常'),
  (5, 1, 1, '产后掉头发严重，多久能好',
   '小满 8 个月，我从 4 个月开始掉头发，洗头一把一把掉，枕头上都是。查了说正常，但真的很焦虑，有过来的妈妈说说多久能好吗？',
   27, 0, '正常'),
  (6, 6, 106, '腹直肌分离 2 指，做哪些动作有用',
   '产后一年了，肚子还是像怀孕 4 个月。自测分离 2 指。想在家练，但不知道从哪开始，卷腹好像不能做？',
   12, 0, '正常'),
  (7, 2, 104, '辅食冷冻一周还能吃吗',
   '周末一次做一周的泥，分格冷冻。婆婆说隔夜菜都不能吃，冷冻一周更不行。但我看很多妈妈都这么做，到底可以吗？',
   9, 0, '正常'),
  (8, 5, 2, '双十一囤纸尿裤划算吗，会不会过期',
   '糖糖 6 个月，现在 L 码。双十一想囤半年的量，但担心码数不合适，也担心放久了不卫生。有经验的妈妈说说囤多少合适？',
   15, 0, '正常'),
  (9, 3, 105, '宝宝睡觉总踢被子，睡袋有用吗',
   '小舟 3 个月，一晚上要给他盖七八次被子，我一晚上睡不了几个小时。看睡袋有分腿的和不分腿的，这么小用哪种？',
   21, 0, '正常'),
  (10, 4, 104, '带 1 岁宝宝坐高铁，需要准备什么',
   '第一次带米粒儿坐高铁回老家，4 小时。怕他闹，也怕影响别人。有什么必备清单吗？',
   34, 0, '正常');

-- ---------------- 7. 动态（用户短图文，App 发布的新内容也落这张表） ----------------
INSERT IGNORE INTO t_feeds (id, user_id, content, images, likes, status) VALUES
  (1, 101, '今天第一次给团子做南瓜米糊，吃了一半糊了一脸，但是好开心。', '["assets/goods/food.png"]', 42, '正常'),
  (2, 2, '夜奶终于断了，纪念一下这个历史性时刻！', '[]', 68, '正常'),
  (3, 105, '新手妈妈求助：宝宝 3 个月，白天一放下就醒，是不是我抱太多了……', '[]', 31, '正常'),
  (4, 103, '双胎出门像搬家，但看到他们笑就值了。', '["assets/goods/travel.png"]', 87, '正常'),
  (5, 106, '果果今天自己拿勺子吃饭了，虽然桌上比嘴里多。', '["assets/goods/feeding.png"]', 54, '正常'),
  (6, 104, '囤了三箱纸尿裤，婆婆说我疯了。', '["assets/goods/diaper.png"]', 39, '正常');

-- ---------------- 8. 时间线刷新 ----------------
-- 演示数据是同一次插入的，created_at 全在同一秒，App 里会一条条都显示「刚刚」。
-- 这里按 id 给出错落的相对时间；重复执行会把时间重新推到「几分钟/几小时前」，
-- 让社区看起来像一直在更新（只影响上面这批演示 id，不动用户自己发的内容）。
UPDATE t_feeds SET created_at = NOW() - INTERVAL CASE id
  WHEN 1 THEN 8 WHEN 2 THEN 55 WHEN 3 THEN 190 WHEN 4 THEN 430
  WHEN 5 THEN 1500 ELSE 2900 END MINUTE
  WHERE id BETWEEN 1 AND 6;

UPDATE t_notes SET created_at = NOW() - INTERVAL CASE id
  WHEN 1 THEN 35 WHEN 2 THEN 120 WHEN 3 THEN 300 WHEN 4 THEN 620 WHEN 5 THEN 900
  WHEN 6 THEN 1440 WHEN 7 THEN 2160 WHEN 8 THEN 3600 WHEN 9 THEN 5000 ELSE 7200 END MINUTE
  WHERE id BETWEEN 1 AND 10;

UPDATE t_posts SET created_at = NOW() - INTERVAL CASE id
  WHEN 1 THEN 20 WHEN 2 THEN 90 WHEN 3 THEN 150 WHEN 4 THEN 260 WHEN 5 THEN 480
  WHEN 6 THEN 720 WHEN 7 THEN 1080 WHEN 8 THEN 1800 WHEN 9 THEN 2600 ELSE 4320 END MINUTE
  WHERE id BETWEEN 1 AND 10;

UPDATE t_article SET created_at = NOW() - INTERVAL CASE id
  WHEN 1 THEN 1440 WHEN 2 THEN 2880 WHEN 3 THEN 4320
  WHEN 4 THEN 5760 WHEN 5 THEN 8640 ELSE 12960 END MINUTE
  WHERE id BETWEEN 1 AND 6;

-- 结果核对
SELECT '圈子' AS 类型, COUNT(*) AS 数量 FROM t_circle
UNION ALL SELECT '文章', COUNT(*) FROM t_article
UNION ALL SELECT '种草', COUNT(*) FROM t_notes
UNION ALL SELECT '帖子', COUNT(*) FROM t_posts
UNION ALL SELECT '动态', COUNT(*) FROM t_feeds
UNION ALL SELECT '社区作者', COUNT(*) FROM t_users WHERE openid LIKE 'demo_cm_%';
