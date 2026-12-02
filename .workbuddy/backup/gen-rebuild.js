/* 一次性工具：读取导出的 t_goods，按品类+特征分配品牌，生成重建 SQL
   生成物：rebuild-goods.sql（DELETE + 223 条 INSERT，事务包裹）
   原则：id / 名称 / 规格 / 价格 / 库存 / 标签 全部保持原值，只补 brand 列 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '../..');

const TSV = path.join(ROOT, '.workbuddy/backup/goods-export.tsv');
const OUT = path.join(ROOT, 'rebuild-goods.sql');

const rows = fs.readFileSync(TSV, 'utf8').replace(/\r/g, '').trim().split('\n').map(line => {
  const c = line.split('\t');
  return {
    id: +c[0], name: c[1], spec: c[2], cat: c[3], brand: c[4] || '', tags: c[5] || '',
    price: c[6], stock: c[7], fav: c[8], share: c[9], comments: c[10],
    image: c[11] || '', status: c[12], created: c[13]
  };
});

/* 各品类品牌池：先按名称特征走专用池，未命中用默认池 */
const RULES = {
  '奶粉': [
    [/羊奶粉/, ['佳贝艾特', '可瑞康', '蓝河']],
    [/水解/, ['雀巢', '美赞臣']],
    [/早产儿/, ['美赞臣', '惠氏']],
    [/有机/, ['贝拉米', '合生元', '雅培']],
    [/^A2/i, ['A2']],
    [/成长/, ['飞鹤', '雅培', '惠氏']],
    [/新生儿|1段/, ['爱他美', '飞鹤', '美赞臣', '惠氏', '雅培']]
  ],
  '尿裤': [
    [/拉拉裤/, ['帮宝适', '好奇', '尤妮佳']],
    [/夜用/, ['花王', '大王']],
    [/试用装/, ['帮宝适', '好奇', 'babycare']]
  ],
  '辅食': [
    [/米粉/, ['嘉宝', '亨氏', '英氏']],
    [/果泥|肉泥/, ['亨氏', '小皮', '嘉宝']],
    [/面条|面粉/, ['英氏', '方广', '伊威']],
    [/饼干|溶豆/, ['嘉宝', '小皮']],
    [/肉松/, ['伊威', '方广']],
    [/核桃油|胚芽米/, ['英氏', '方广', '伊威']],
    [/辅食机/, ['小白熊', 'babycare']],
    [/碗|勺/, ['b.box', '贝亲']]
  ],
  '玩具': [
    [/故事机/, ['火火兔', '洪恩']],
    [/积木|拼图/, ['费雪', '澳贝', 'Hape']],
    [/牙胶|手抓球/, ['曼哈顿', '澳贝', '贝亲']],
    [/健身架|摇铃/, ['费雪', '澳贝', '汇乐']]
  ],
  '洗护': [
    [/面霜|润肤乳|护臀霜|湿疹修护/, ['艾维诺', '妙思乐', '丝塔芙', '戴可思', '松达']],
    [/洗发沐浴|泡泡浴/, ['红色小象', '青蛙王子', '强生']],
    [/洗衣液|湿巾|棉柔巾/, ['红色小象', '全棉时代', '戴可思']],
    [/防晒/, ['艾维诺', '妙思乐']],
    [/牙膏/, ['青蛙王子', '红色小象', '舒客宝贝']],
    [/浴巾/, ['全棉时代', '良良']],
    [/清洗剂/, ['贝亲', '红色小象']]
  ],
  '喂养': [
    [/清洗剂|奶瓶刷/, ['贝亲', '红色小象']],
    [/奶瓶/, ['贝亲', '新安怡', '可么多么', '世喜']],
    [/奶嘴/, ['贝亲', '新安怡']],
    [/吸管杯|保温碗|勺叉/, ['b.box', '贝亲']]
  ],
  '出行': [
    [/安全座椅/, ['Britax', 'Cybex', '好孩子']],
    [/推车/, ['好孩子', 'Aprica', 'Cybex']],
    [/背带|腰凳/, ['好孩子', '可优比']],
    [/妈咪包/, ['babycare', '可优比']]
  ],
  '家电': [
    [/调奶器|暖奶器/, ['小白熊', '波咯咯', 'babycare']],
    [/消毒柜/, ['小白熊', 'babycare']],
    [/辅食机/, ['小白熊', 'babycare']],
    [/理发器/, ['小白熊', '贝亲']],
    [/加湿器/, ['小白熊', 'babycare']],
    [/牙刷/, ['babysmile', '贝亲']]
  ],
  '早教': [
    [/洞洞书|布书|贴纸书|卡片/, ['乐乐趣', '中信童书']],
    [/点读笔/, ['洪恩', '火火兔']],
    [/音乐/, ['费雪', '洪恩']]
  ],
  '家纺': [
    [/床中床|定型枕/, ['蒂爱', '可优比']],
    [/凉席|薄被|隔尿垫|浴巾/, ['良良', '全棉时代']]
  ]
};
const DEFAULT_POOL = {
  '奶粉': ['爱他美', '飞鹤', '美赞臣', '惠氏', '雅培', '雀巢', '合生元', '君乐宝', '贝因美'],
  '尿裤': ['帮宝适', '好奇', '花王', '尤妮佳', '大王', 'babycare'],
  '辅食': ['嘉宝', '亨氏', '英氏', '小皮'],
  '玩具': ['费雪', '澳贝', '汇乐', 'B.Toys'],
  '洗护': ['红色小象', '戴可思', '松达', '青蛙王子'],
  '服饰': ['全棉时代', '英氏', '童泰', '小米米', 'babylove'],
  '喂养': ['贝亲', '新安怡', '世喜', 'b.box'],
  '出行': ['好孩子', 'Britax', 'Cybex', 'Aprica'],
  '家电': ['小白熊', 'babycare', '波咯咯', '贝亲'],
  '早教': ['乐乐趣', '费雪', '洪恩', '火火兔'],
  '家纺': ['全棉时代', '良良', '蒂爱', '可优比']
};

function pickPool(r) {
  const rules = RULES[r.cat] || [];
  for (const [re, pool] of rules) if (re.test(r.name)) return pool;
  return DEFAULT_POOL[r.cat] || ['other'];
}

/* 同名商品分到不同品牌：组内轮转，且每组起始位置错开，避免全品类都从第一个品牌开始 */
const counted = new Map();
const groupSeq = new Map();
let seq = 0;
for (const r of rows) {
  const key = r.cat + '|' + r.name;
  if (!counted.has(key)) { counted.set(key, 0); groupSeq.set(key, seq++); }
  const n = counted.get(key);
  counted.set(key, n + 1);
  const pool = pickPool(r);
  r.brand = pool[(n + groupSeq.get(key)) % pool.length];
}

const q = s => "'" + String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
const values = rows.map(r => '(' + [
  r.id, q(r.name), q(r.spec), q(r.cat), q(r.brand), q(r.tags),
  r.price, r.stock, r.fav, r.share, r.comments, q(r.image), r.status, q(r.created)
].join(',') + ')').join(',\n');

const sql = `-- 商品数据重建：清空后重新写入 223 条（原生带品牌）
-- 生成时间：${new Date().toLocaleString('zh-CN')}
-- 原则：id / 名称 / 规格 / 价格 / 库存 / 标签 保持原值，只补 brand 列
-- 执行：mysql -u root -p --default-character-set=utf8mb4 -D mama_shop < rebuild-goods.sql
-- 也可双击同目录的「重建商品数据.bat」
-- 事务包裹：中途出错会整体回滚，不会留下半张表

USE mama_shop;

START TRANSACTION;

DELETE FROM t_goods;

INSERT INTO t_goods
  (id, name, spec, category, brand, tags, price, stock, favorite, share, comments, image, status, created_at)
VALUES
${values};

COMMIT;

SELECT CONCAT('商品数据重建完成：', COUNT(*), ' 条；品牌已填 ',
  SUM(CASE WHEN brand <> '' THEN 1 ELSE 0 END), ' 条；标签已生成 ',
  SUM(CASE WHEN tags <> '' THEN 1 ELSE 0 END), ' 条') AS result
FROM t_goods;

SELECT brand, COUNT(*) c FROM t_goods GROUP BY brand ORDER BY c DESC;
`;

fs.writeFileSync(OUT, sql, 'utf8');

/* 控制台自检：品牌分布 + 抽样 */
const dist = {};
rows.forEach(r => { dist[r.brand] = (dist[r.brand] || 0) + 1; });
console.log('rows=' + rows.length + ' brands=' + Object.keys(dist).length);
console.log('品牌分布:', Object.entries(dist).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + ':' + v).join('  '));
['1', '2', '3', '13', '28', '92', '120', '138', '162', '181'].forEach(id => {
  const r = rows.find(x => String(x.id) === id);
  if (r) console.log(String(r.id).padStart(3) + '  ' + r.cat + ' | ' + r.name + ' → ' + r.brand);
});
