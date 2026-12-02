-- ============================================================
-- 运营端「系统设置 → AI 配置」落库脚本
-- 对应页面字段（以 AI 导购为例，其它场景同构）：
--   场景元信息  scene / scene_name
--   形象与开场  avatar（头像） · name（名称） · greeting（开场白）
--   模型选择    model（本场景使用的模型）
--   对话策略    quick（快捷提示语） · system_prompt（系统提示词）
--               fallback（兜底回复） · route_words（意图识别关键词）
--   数据依赖    data_tables（所选数据库表，逗号分隔）
--   落库元信息  status / version / saved_by / created_at / updated_at
-- 设计说明：
--   1) 一个场景一行（scene 唯一），七个场景共用一张表；AI 导购那行就是
--      App 首页「AI 导购」的形象、话术与数据来源；AI 内容审核那行只在后台使用，
--      quick 存审核维度、route_words 存重点监控词、data_tables 存审核对象表。
--   2) quick / route_words 这类多行文本原样存 TEXT（换行保留），读出来前端按行拆。
--   3) 数据表选择用逗号分隔存 VARCHAR，表名本身不含逗号，读时 split 即得数组。
--   4) version 每次保存 +1，便于排查「App 里怎么还是老话术」这类问题。
-- 目标：MySQL 8.0 · 库 mama_shop · 可重复执行（建表 IF NOT EXISTS + INSERT IGNORE）
-- 执行：mysql -u root -p -D mama_shop < init-ai-config.sql
-- 说明：已有库重跑本脚本只会补上缺的场景（如 audit），不会覆盖已保存的配置。
-- ============================================================

USE mama_shop;

-- ---------------- 1. 建表 ----------------
CREATE TABLE IF NOT EXISTS t_ai_config (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT           COMMENT '主键',
  scene         VARCHAR(20)  NOT NULL                             COMMENT '场景标识：guide/service/skin/match/baby/writer/audit',
  scene_name    VARCHAR(40)  NOT NULL DEFAULT ''                  COMMENT '场景名称，如 AI 导购',
  avatar        VARCHAR(255) NOT NULL DEFAULT ''                  COMMENT '头像：图片地址或 emoji',
  name          VARCHAR(60)  NOT NULL DEFAULT ''                  COMMENT 'AI 名称，如 小芽 AI 导购',
  greeting      VARCHAR(600) NOT NULL DEFAULT ''                  COMMENT '开场白',
  quick         TEXT                                              COMMENT '快捷提示语，每行一条；写作场景为可选写作角度',
  system_prompt TEXT                                              COMMENT '系统提示词（调用大模型时的 system message）',
  fallback      VARCHAR(600) NOT NULL DEFAULT ''                  COMMENT '兜底回复',
  model         VARCHAR(40)  NOT NULL DEFAULT 'inherit'           COMMENT '本场景使用的模型',
  route_words   TEXT                                              COMMENT '意图识别关键词，换行或空格分隔',
  data_tables   VARCHAR(500) NOT NULL DEFAULT ''                  COMMENT '数据依赖表名，逗号分隔',
  type_rules    LONGTEXT                                          COMMENT '内容审核专用：文章/帖子/种草/动态/商品各一套维度·规则·处置·监控词（JSON）',
  stage_rules   LONGTEXT                                          COMMENT 'AI 客服专用：售前/售中/售后各一套提示词·兜底·识别词·知识库表（JSON）',
  intent_rules  LONGTEXT                                          COMMENT 'AI 客服专用：AI 意图识别（开关·模型·分类提示词·判不出时的兜底）（JSON）',
  status        TINYINT      NOT NULL DEFAULT 1                   COMMENT '1 启用 / 0 停用',
  version       INT UNSIGNED NOT NULL DEFAULT 1                   COMMENT '配置版本，每次保存 +1',
  saved_by      VARCHAR(60)  NOT NULL DEFAULT ''                  COMMENT '最近保存人',
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP   COMMENT '创建时间',
  updated_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP
                             ON UPDATE CURRENT_TIMESTAMP          COMMENT '最近保存时间',
  PRIMARY KEY (id),
  UNIQUE KEY uk_scene (scene)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='AI 场景配置（运营端 系统设置-AI 配置）';

-- ---------------- 1.1 老库补列（可重复执行） ----------------
-- 内容审核新增「文章 / 帖子 / 种草 / 动态 / 商品」五种内容类型，每种一套提示词，
-- 以 JSON 存在 type_rules；旧库没有这列时在这里补上，已存在则跳过。
SET @has_type_rules := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_ai_config' AND COLUMN_NAME = 'type_rules');
SET @ddl := IF(@has_type_rules = 0,
  'ALTER TABLE t_ai_config ADD COLUMN type_rules LONGTEXT NULL COMMENT ''内容审核专用：文章/帖子/种草/动态/商品各一套维度·规则·处置·监控词（JSON）'' AFTER data_tables',
  'SELECT ''type_rules 已存在，跳过'' AS note');
PREPARE st FROM @ddl;
EXECUTE st;
DEALLOCATE PREPARE st;

-- AI 客服按售前 / 售中 / 售后分三套话术与三张知识库，存在 stage_rules（JSON）；
-- 旧库没有这列时在这里补上，已存在则跳过。
SET @has_stage_rules := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_ai_config' AND COLUMN_NAME = 'stage_rules');
SET @ddl := IF(@has_stage_rules = 0,
  'ALTER TABLE t_ai_config ADD COLUMN stage_rules LONGTEXT NULL COMMENT ''AI 客服专用：售前/售中/售后各一套提示词·兜底·识别词·知识库表（JSON）'' AFTER type_rules',
  'SELECT ''stage_rules 已存在，跳过'' AS note');
PREPARE st FROM @ddl;
EXECUTE st;
DEALLOCATE PREPARE st;

-- AI 客服的「意图识别」：用户提问后先让模型判售前 / 售中 / 售后，再取对应话术与知识库，
-- 存在 intent_rules（JSON）；旧库没有这列时在这里补上，已存在则跳过。
SET @has_intent_rules := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_ai_config' AND COLUMN_NAME = 'intent_rules');
SET @ddl := IF(@has_intent_rules = 0,
  'ALTER TABLE t_ai_config ADD COLUMN intent_rules LONGTEXT NULL COMMENT ''AI 客服专用：AI 意图识别（开关·模型·分类提示词·判不出时的兜底）（JSON）'' AFTER stage_rules',
  'SELECT ''intent_rules 已存在，跳过'' AS note');
PREPARE st FROM @ddl;
EXECUTE st;
DEALLOCATE PREPARE st;

-- ---------------- 2. 预置七个场景（重复执行不会覆盖已有配置） ----------------
-- AI 导购：运营端当前默认值，App 首页导购入口读这一行
INSERT IGNORE INTO t_ai_config
  (scene, scene_name, avatar, name, greeting, quick, system_prompt, fallback, model, route_words, data_tables)
VALUES
  ('guide', 'AI 导购', '🌱', '小芽 AI 导购',
   '你好呀～我是小芽，你的专属母婴导购。想给宝贝挑点什么？告诉我月龄和预算，我帮你选。',
   '推荐几款纸尿裤\n300元以内的奶粉\n6个月宝宝用什么护肤品',
   '你是母婴电商「小芽」AI 导购。用亲切、专业的语气，根据宝宝月龄、预算与使用场景推荐平台在售商品；回答控制在 120 字内，优先给出 1-3 个具体商品，不要编造不存在的型号。',
   '这个问题我还没学会呢～可以换个说法，或点「人工导购」让真人客服帮你。',
   'deepseek',
   '推荐 选购 买哪个 买什么 多少钱 性价比 预算 几款 哪个好 在售商品 挑一个 奶粉 纸尿裤 奶瓶 辅食 米粉 玩具 童装 湿巾',
   't_goods');

-- AI 客服：这一行只是三个阶段共用的形象 / 开场白 / 快捷语 / 模型；
-- 售前 / 售中 / 售后 各自的提示词、兜底、识别词与知识库表存在 stage_rules，
-- 首次在后台「AI 配置 → AI 客服」点一次「保存配置」即写入（空着时后台按内置默认值兜底）。
INSERT IGNORE INTO t_ai_config
  (scene, scene_name, avatar, name, greeting, quick, system_prompt, fallback, model, route_words, data_tables)
VALUES
  ('service', 'AI 客服', '🎧', '小芽 AI 客服',
   '您好，我是客服小芽～买之前想了解的成分、优惠，下单后的订单、物流，收货后的退换货，都可以问我。',
   '有什么优惠活动\n查一下我的订单\n怎么申请退货',
   '你是母婴电商「贝优芽」的售前客服小芽。只处理购买前的问题：商品成分与配方、适用月龄与规格、正品与保质期、优惠券与活动规则、发货与配送范围。回答只依据商品库与知识库里的真实信息，不夸大功效、不承诺疗效、不做疾病诊断。',
   '这个细节我需要再核实一下，稍等～也可以点顶部「转人工」，让客服帮你确认成分 / 库存 / 活动规则。',
   'deepseek',
   '订单 物流 快递 发货 退货 退款 换货 售后 发票 优惠券 优惠劵 运费 投诉 人工客服 查一下我的 查订单 退钱',
   't_orders,t_users');

INSERT IGNORE INTO t_ai_config
  (scene, scene_name, avatar, name, greeting, quick, system_prompt, fallback, model, route_words, data_tables)
VALUES
  ('skin', 'AI 测肤', '🧴', '小芽 AI 测肤',
   '嗨～我是测肤小助手。发一张宝宝的照片，或告诉我肤质和季节，我帮你分析护理重点。',
   '宝宝湿疹该怎么护理\n夏天用什么面霜\n敏感肌能用吗',
   '你是母婴护肤顾问。基于用户描述的肤质、月龄、季节给出护理建议；不做疾病诊断，涉及红肿、破溃、持续瘙痒时建议就医；推荐成分温和、无香精的产品。',
   '我需要更多信息才能判断，可以说说宝宝的月龄、肤质和当前症状吗？',
   'qwen-vl-plus',
   '肤质 皮肤 湿疹 红屁屁 尿布疹 过敏 面霜 润肤 护肤 敏感肌 泛红 干燥起皮 保湿 护理 拍照测 看看皮肤',
   't_goods,t_notes');

INSERT IGNORE INTO t_ai_config
  (scene, scene_name, avatar, name, greeting, quick, system_prompt, fallback, model, route_words, data_tables)
VALUES
  ('match', 'AI 找同款', '🔍', '小芽 AI 找同款',
   '把商品图片发给我，或描述你想找的款式，我帮你在店里找相似好物～',
   '找同款连体衣\n有没有平替的奶瓶\n这个牌子还有别的颜色吗',
   '你是母婴电商找同款助手。根据用户描述或图片，从商品库中匹配品类、规格、价格相近的在售商品；只推荐真实存在的商品，找不到时如实说明并给出筛选建议。',
   '暂时没找到很接近的同款，你可以说下品牌、价位或功能，我再帮你找找。',
   'qwen-vl-ocr',
   '同款 平替 类似 一样的 别的颜色 其他颜色 按图找 这个牌子还有',
   't_goods,t_orders');

INSERT IGNORE INTO t_ai_config
  (scene, scene_name, avatar, name, greeting, quick, system_prompt, fallback, model, route_words, data_tables)
VALUES
  ('baby', 'AI 育儿', '🍼', '小芽 AI 育儿',
   '我是育儿小芽～宝宝夜醒、哭闹、认生、出牙、辅食吃不好，都可以说给我听。',
   '宝宝夜里总醒怎么办\n一见生人就哭正常吗\n八个月还不爬要紧吗',
   '你是母婴育儿顾问小芽，擅长解读 0-3 岁婴幼儿的睡眠、喂养、排便、情绪与发育行为。先判断行为是否在正常范围内，再给出可执行的家庭护理步骤；不做疾病诊断、推荐药物，出现红旗信号时明确建议就医。',
   '我需要再了解一点才能判断～可以说说宝宝的月龄、这种情况持续多久了、有没有伴随发热或精神变差吗？',
   'deepseek',
   '夜醒 频繁醒 接觉 哄睡 抱睡 奶睡 落地醒 昼夜颠倒 睡眠倒退 惊跳 吐奶 溢奶 厌奶 拒奶 攒肚 便秘 绿色便 泡沫便 水样便 便血 黄疸 鼻塞 痰音 咳嗽 喘息 打喷嚏 揉鼻子 认生 分离焦虑 肠绞痛 哭闹不止 咬人 打人 发脾气 扔东西 翻身 抬头 说话晚 走路 踮脚 内八 出牙 长牙 断奶 作息 行为解读 发育',
   't_baby_symptom');

INSERT IGNORE INTO t_ai_config
  (scene, scene_name, avatar, name, greeting, quick, system_prompt, fallback, model, route_words, data_tables)
VALUES
  ('writer', 'AI 写作', '✍️', '小芽 AI 写作', '',
   '经验分享\n干货攻略\n避坑提醒\n清单盘点',
   '你是母婴社区「贝优芽」的内容写作助手，帮妈妈用户把想说的写成可直接发布的种草与文章。语气真实、口语化，像有经验的妈妈在分享：写清宝宝月龄、使用场景、具体做法和真实效果；不夸大功效、不承诺疗效、不做疾病诊断、不编造价格和检测数据；不贬低其他品牌，不用「最」「第一」这类绝对化说法。',
   '未接入大模型，已按本地模板生成草稿，建议改成自己的话再发布。',
   'deepseek', '', '');

-- AI 内容审核：只在后台使用，不进 App。greeting 留空（不是聊天场景），
-- quick = 审核维度，route_words = 重点监控词（命中即转人工复核），
-- data_tables = 审核对象表（种草 / 帖子 / 文章），fallback = 无法判定时的处置口径
INSERT IGNORE INTO t_ai_config
  (scene, scene_name, avatar, name, greeting, quick, system_prompt, fallback, model, route_words, data_tables)
VALUES
  ('audit', 'AI 内容审核', '🛡️', '小芽 AI 内容审核', '',
   '虚假宣传\n医疗功效\n敏感违禁\n广告导流\n人身攻击\n隐私泄露',
   '你是母婴社区「贝优芽」的内容审核员，负责审核用户发布的文章、种草、帖子与动态。按给定审核维度逐条判定，只依据原文，不推测作者动机：\n1) 虚假宣传：夸大效果、编造检测或销量数据、使用「最」「第一」「永久」等绝对化用语；\n2) 医疗功效：宣称治疗、治愈、替代药物或给出用药剂量；\n3) 敏感违禁：违禁品、政治敏感、色情低俗、恐怖暴力；\n4) 广告导流：站外联系方式、二维码、外链、招代理、刷单返现等硬广；\n5) 人身攻击：辱骂、地域或性别歧视、引战；\n6) 隐私泄露：他人姓名、手机号、住址、孩子就读信息。\n输出一行 JSON：{"level":"pass|review|reject","dims":["命中维度"],"reason":"不超过80字并引用原文片段","action":"一句处置建议"}。level：pass=可直接发布，review=建议人工复核，reject=建议驳回。没有命中任何维度时 dims 为空、level 为 pass，不要为了凑数编造违规点，也不要改写原文。',
   '规则未覆盖或模型不可用，已标记「人工复核」，请审核员看完原文再定。',
   'deepseek',
   '最 第一 永久 根治 治愈 药到病除 绝对安全 无副作用 微信 加V 私聊 二维码 代购 招代理 刷单 返现',
   't_notes,t_posts,t_article,t_goods');

-- ---------------- 3. 自检 ----------------
SELECT scene, scene_name, name, model, data_tables, version, updated_at
FROM t_ai_config ORDER BY id;
