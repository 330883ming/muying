const fs = require("fs");
const html = fs.readFileSync("index.html", "utf8");
function slice(a, b) {
  const i = html.indexOf(a), j = html.indexOf(b, i);
  if (i < 0 || j < 0) throw new Error("slice fail: " + a);
  return html.slice(i, j);
}
const head = `
let aiHistory = [];
const PRODUCTS = [
  {id:1,name:"辅食A",cat:"辅食",price:19,spec:"100g",comments:196,favorite:10,share:5},
  {id:2,name:"辅食B",cat:"辅食",price:22,spec:"100ml",comments:376,favorite:20,share:8},
  {id:3,name:"辅食C",cat:"辅食",price:26,spec:"60g",comments:15,favorite:30,share:9},
  {id:4,name:"辅食D",cat:"辅食",price:39,spec:"200g",comments:41,favorite:40,share:12},
  {id:5,name:"辅食E",cat:"辅食",price:45,spec:"200g",comments:55,favorite:50,share:13},
  {id:6,name:"辅食F",cat:"辅食",price:58,spec:"200g",comments:66,favorite:60,share:14},
  {id:7,name:"奶粉A",cat:"奶粉",price:176.9,spec:"600g",comments:60,favorite:70,share:15},
  {id:8,name:"奶粉B",cat:"奶粉",price:188.9,spec:"800g",comments:202,favorite:80,share:16},
  {id:9,name:"奶粉C",cat:"奶粉",price:191,spec:"800g",comments:60,favorite:81,share:17},
  {id:10,name:"奶粉D",cat:"奶粉",price:214.9,spec:"400g",comments:294,favorite:82,share:18},
  {id:11,name:"奶粉E",cat:"奶粉",price:256,spec:"800g",comments:151,favorite:83,share:19},
  {id:12,name:"奶粉F",cat:"奶粉",price:600,spec:"800g",comments:69,favorite:84,share:20},
  {id:13,name:"推车A",cat:"出行",price:1787,spec:"四轮",comments:66,favorite:85,share:21},
  {id:14,name:"安全座椅",cat:"出行",price:1580,spec:"0-4岁",comments:5,favorite:86,share:22},
  {id:15,name:"推车B",cat:"出行",price:800,spec:"折叠",comments:46,favorite:87,share:23},
  {id:9,name:"婴儿洗衣液 无添加温和",cat:"洗护",price:45,spec:"1.8L / 瓶",comments:30,favorite:5,share:2},
  {id:77,name:"宝宝果泥（6个月+）",cat:"辅食",price:81.9,spec:"苹果味",comments:99,favorite:60,share:14},
  {id:81,name:"宝宝溶豆（12个月+）",cat:"辅食",price:77.9,spec:"原味",comments:31,favorite:61,share:15}
];
function P(id){ return PRODUCTS.find(p => p.id === Number(id)); }
function aiGuideFields(){ return {system:"按价格从低到高排序"}; }
`;
const src = head
  + slice("const AI_TOPIC_MAP = [", "const AI_VOICE")
  + slice("function aiCatOf(p){", "/* 用户要“全部 / 所有 / 多少种 / 有哪些”")
  + slice("function aiWantsAll(text){", "/* 比价意图")
  + slice("function aiPriceDir(text){", "/* 本地关键词规则")
  + slice("function aiQuestion(t){", "/* 预览面板 CSP")
  + slice("const AI_SORT_FIELDS = {", "function aiProdHTML");
const tests = `
let fails = 0;
function ok(cond, msg){ if(!cond){ fails++; console.log("FAIL " + msg); } else console.log("ok   " + msg); }
function ctx(t){
  const plan = aiSortPlan(t);
  const own = aiThisTopics(t);
  const topics = own.length ? own : aiRecentTopics(t);
  return {plan, topics, own};
}
function eq(a, b, msg){ ok(a === b, msg + "（实际 " + a + "）"); }

let p = ctx("辅食");
eq(aiTopicOnly("辅食"), true, "裸品类识别");
eq(aiTopicOnly("那辅食呢"), true, "那辅食呢也按裸品类");
eq(p.topics.join(","), "辅食", "裸品类上下文");

aiPushHistory("辅食", "推荐", p.plan, p.topics, "topic");

let s1 = ctx("价格最高的6款");
eq(s1.plan.field, "price", "排序字段=价格");
eq(s1.plan.dir, "desc", "排序方向=降序");
eq(s1.plan.limit, 6, "数量=6");
eq(s1.topics.join(","), "辅食", "价格最高6款承接辅食");
aiPushHistory("价格最高的6款", "推荐", s1.plan, s1.topics, "sort");

let s2 = ctx("按评论排");
eq(s2.plan.field, "comments", "评论排序字段");
eq(s2.topics.join(","), "辅食", "评论排序承接辅食");

let s3 = ctx("6款");
eq(s3.plan.limit, 6, "6款数量");
eq(s3.topics.join(","), "辅食", "6款承接辅食");

let b1 = aiBudgetPick("600元以下", aiSortPlan("600元以下"));
eq(b1.topics.join(","), "辅食", "600以下承接辅食");
eq(b1.budget.max, 600, "600以下上限");

let b1b = aiBudgetPick("600块钱以下", aiSortPlan("600块钱以下"));
eq(b1b.budget.max, 600, "600块钱以下上限");

let b2 = aiBudgetPick("价格在500-1000的", aiSortPlan("价格在500-1000的"));
eq(b2.topics.join(","), "辅食", "价格区间承接辅食");
eq(b2.budget.min, 500, "区间下限");
eq(b2.budget.max, 1000, "区间上限");

let b3 = aiBudgetPick("全店价格在500-1000的", aiSortPlan("全店价格在500-1000的"));
eq(b3.topics.length, 0, "全店预算不继承品类");

let pr1 = aiPricePick("最便宜的一款奶粉", aiThisTopics("最便宜的一款奶粉"));
eq(pr1.list.length, 1, "最便宜的一款=1款");
let pr2 = aiPricePick("最便宜的6款奶粉", aiThisTopics("最便宜的6款奶粉"));
eq(pr2.list.length, 6, "最便宜的6款=6款");
let pr3 = aiPricePick("最便宜的玩具", aiThisTopics("最便宜的玩具"));
eq(pr3.list.length, 0, "无玩具不回退全店");

let b4 = aiBudgetPick("不超过200元的玩具", aiSortPlan("不超过200元的玩具"));
eq(b4.list.length, 0, "无玩具预算不回退全店");

let c1 = ctx("你好");
eq(c1.topics.length, 0, "新意图切割上下文");
let c2 = ctx("宝宝红屁屁怎么办");
eq(c2.topics.join(","), "尿裤", "新品类切换");

/* ---------- 数量解析：两款 / 三款 / 月龄不误判 ---------- */
eq(aiLimitFromText("两款"), 2, "两款=2");
eq(aiLimitFromText("三款"), 3, "三款=3");
eq(aiLimitFromText("六款"), 6, "六款=6");
eq(aiLimitFromText("价格最低的两款奶粉"), 2, "价格最低的两款=2");
eq(aiLimitFromText("6款"), 6, "6款=6");
eq(aiLimitFromText("6个月宝宝喝的奶粉"), 0, "6个月不算数量");
eq(aiLimitFromText("3个多月的宝宝"), 0, "3个多月不算数量");
eq(aiLimitFromText("几款都行"), 0, "几款不算精确数量");

/* ---------- 比价数量 ---------- */
let pr4 = aiPricePick("价格最低的两款奶粉", aiThisTopics("价格最低的两款奶粉"));
eq(pr4.list.length, 2, "价格最低的两款奶粉=2款");
eq(pr4.one, false, "两款不是一款");
let pr5 = aiPricePick("最便宜的两款奶粉", aiThisTopics("最便宜的两款奶粉"));
eq(pr5.list.length, 2, "最便宜的两款奶粉=2款");
/* 评论最低说的是评论数，不能被当成价格比价 */
eq(aiPriceDir("评论最低的两款奶粉"), "", "评论最低不走比价");
eq(aiPriceDir("价格最低的两款奶粉"), "min", "价格最低走比价");

/* ---------- 追问「两款」承接上一轮奶粉 + 价格升序 + 数量 2 ---------- */
aiHistory = [];
aiPushHistory("辅食", "推荐", {field:"price", dir:"asc", source:"default", limit:0}, ["辅食"], "topic");
let q1 = ctx("价格最低的两款奶粉");
eq(q1.topics.join(","), "奶粉", "比价句品类=奶粉");
aiPushHistory("价格最低的两款奶粉", "两款", {field:"price", dir:"asc", source:"user", limit:2}, q1.topics, "price");
let q2 = ctx("两款");
eq(q2.plan.limit, 2, "追问两款=2款");
eq(q2.plan.field, "price", "追问两款承接价格字段");
eq(q2.plan.dir, "asc", "追问两款承接价格升序");
eq(q2.plan.source, "history", "追问两款承接上文");
eq(q2.topics.join(","), "奶粉", "追问两款承接奶粉");

/* 换品类要切断：明确换成玩具，就不能沿用奶粉 */
let q3 = ctx("价格最低的两款玩具");
eq(q3.topics.join(","), "玩具", "换品类切断奶粉");
let q4 = aiPricePick("价格最低的两款玩具", q3.topics);
eq(q4.list.length, 0, "无玩具商品不回退奶粉/全店");

/* ---------- 预算范围：泛称「商品」按全店，追问语气才承接 ---------- */
eq(aiScopeAllCats("200-1000的商品"), true, "「…的商品」按全店");
eq(aiScopeAllCats("全店200-1000"), true, "「全店」按全店");
eq(aiScopeAllCats("所有产品"), true, "「所有产品」按全店");
eq(aiScopeAllCats("600元以下的呢"), false, "「…的呢」承接上文");
eq(aiScopeAllCats("200-1000的奶粉"), false, "带品类不算全店");

/* 当前上文是奶粉，问「200-1000的商品」必须放开到全店 */
aiHistory = [];
aiPushHistory("300-500元的奶粉", "10款", {field:"price", dir:"asc", source:"default", limit:0}, ["奶粉"], "budget");
let sc1 = aiBudgetPick("200-1000的商品", aiSortPlan("200-1000的商品"));
eq(sc1.topics.length, 0, "200-1000的商品=全店范围");
eq(sc1.budget.min, 200, "200-1000下限");
eq(sc1.budget.max, 1000, "200-1000上限");
ok(sc1.list.some(p => aiCatOf(p) !== "奶粉"), "全店结果包含非奶粉品类");
ok(sc1.list.every(p => Number(p.price) >= 200 && Number(p.price) <= 1000), "全店结果都在区间内");

/* 追问语气仍承接奶粉 */
let sc2 = aiBudgetPick("200-1000的呢", aiSortPlan("200-1000的呢"));
eq(sc2.topics.join(","), "奶粉", "「200-1000的呢」承接奶粉");
ok(sc2.list.every(p => aiCatOf(p) === "奶粉"), "承接后只含奶粉");

/* 明确带品类更不会被放开 */
let sc3 = aiBudgetPick("200-1000的奶粉", aiSortPlan("200-1000的奶粉"));
eq(sc3.topics.join(","), "奶粉", "带品类锁定奶粉");

/* ---------- 上下文要保留预算区间，供下一句「全部」承接 ---------- */
aiHistory = [];
aiPushHistory("200-1000的商品", "先列12款", Object.assign({}, sc1.plan, {budget:sc1.budget}), sc1.topics, "budget");
let lc = aiLastCtx();
ok(!!lc && !!lc.budget, "上下文保留预算区间");
eq(lc.budget.min, 200, "承接预算下限=200");
eq(lc.budget.max, 1000, "承接预算上限=1000");
eq(lc.topics.length, 0, "全店预算上下文不带品类");
aiPushHistory("吃了吗", "您好", {field:"price", dir:"asc", source:"default", limit:0}, [], "chat");
let lc2 = aiLastCtx();
ok(!lc2.budget, "普通对话不携带预算");

/* ---------- 评论 / 收藏 / 转发的阈值筛选 ---------- */
let mg1 = aiMetricSignal("评论超过一千的商品");
ok(!!mg1, "评论超过一千能识别");
eq(mg1 && mg1.field, "comments", "字段=评论");
eq(mg1 && mg1.min, 1000, "评论超过一千=1000");
eq(mg1 && mg1.max, null, "评论超过一千无上限");
eq(aiMetricSignal("评论超过1000的商品").min, 1000, "阿拉伯写法=1000");
eq(aiMetricSignal("好评1000以上").min, 1000, "好评1000以上=1000");
eq(aiMetricSignal("评论过千").min, 1000, "过千=1000");
eq(aiMetricSignal("收藏过百").field, "favorite", "收藏字段");
eq(aiMetricSignal("收藏过百").min, 100, "收藏过百=100");
let mg2 = aiMetricSignal("评论500-1000");
eq(mg2.min, 500, "评论区间下限");
eq(mg2.max, 1000, "评论区间上限");
eq(aiMetricSignal("评论少于100").max, 100, "评论少于100上限");
eq(aiMetricSignal("评论最多的6款"), null, "纯排序不带阈值");
/* 不能把评论数当价格 */
eq(aiBudgetSignal("评论超过1000的商品"), null, "评论数字不进价格预算");
eq(aiBudgetSignal("1000元以上的奶粉").min, 1000, "价格预算仍正常");

/* 测试数据里最高评论 376，问 1000 必须 0 款并给参考 */
let mc1 = aiMetricPick("评论超过一千的商品");
eq(mc1.topics.length, 0, "「…的商品」按全店");
eq(mc1.list.length, 0, "评论超过1000=0款（不凑数）");
eq(mc1.fallback[0].id, 2, "参考款=评论最高的辅食B");
let mc2 = aiMetricPick("评论超过200的商品");
eq(mc2.list.length, 3, "评论超过200=3款");
eq(mc2.list[0].comments, 376, "按评论从高到低排序");
eq(mc2.list[2].comments, 202, "第三款评论202");
let mc3 = aiMetricPick("评论超过300的奶粉");
eq(mc3.topics.join(","), "奶粉", "评论阈值限定奶粉");
eq(mc3.list.length, 0, "奶粉无评论超300");
eq(mc3.fallback.length, 3, "空结果给3款参考");

/* ================= 统一条件解析层：同类说法穷举 ================= */
function th(t){ const s = aiThresholdParse(t); return s ? s.min + "|" + s.max : "null"; }
eq(th("价格超过两千的商品"), "2000|null", "价格超过两千");
eq(th("超过两千"), "2000|null", "超过两千");
eq(th("两千以上"), "2000|null", "两千以上");
eq(th("两千以下"), "null|2000", "两千以下");
eq(th("不低于两千"), "2000|null", "不低于两千");
eq(th("不少于两千"), "2000|null", "不少于两千");
eq(th("不超过两千"), "null|2000", "不超过两千");
eq(th("至少两千"), "2000|null", "至少两千");
eq(th("不足两千"), "null|2000", "不足两千");
eq(th("一千到两千"), "1000|2000", "中文区间");
eq(th("两千到三千"), "2000|3000", "中文区间2");
eq(aiNumFromToken("两千五"), 2500, "两千五=2500");
eq(aiNumFromToken("1.5千"), 1500, "1.5千=1500");
eq(aiNumFromToken("一万"), 10000, "一万=10000");
eq(th("600块钱以下"), "null|600", "600块钱以下");
eq(th("500-1000"), "500|1000", "阿拉伯区间");
eq(th("1000条评论以上"), "1000|null", "1000条评论以上");
eq(aiBudgetSignal("6-12个月"), null, "月龄不是价格区间");
eq(aiBudgetSignal("0-3岁"), null, "岁数不是价格区间");
eq(th("最少两款"), "null", "数量不是阈值");
eq(th("6款"), "null", "6款不是价格");
eq(th("价格从低到高6款"), "null", "排序+数量不是阈值");

/* 价格侧：中文金额必须有下限，不能退化成排序 */
let bz1 = aiBudgetSignal("价格超过两千的商品");
ok(!!bz1 && bz1.min === 2000 && bz1.max === null, "价格超过两千=≥2000");
let bz2 = aiBudgetSignal("两千以上的奶粉");
ok(!!bz2 && bz2.min === 2000, "两千以上的奶粉=≥2000");
let bz3 = aiBudgetSignal("一千以下的玩具");
ok(!!bz3 && bz3.max === 1000, "一千以下=≤1000");

/* 评论侧：与价格共用同一套阈值 */
eq(aiMetricSignal("评论1000以上").min, 1000, "评论1000以上");
eq(aiMetricSignal("1000条评论以上").min, 1000, "1000条评论以上");
eq(aiMetricSignal("评论两千以上").min, 2000, "评论两千以上");
let mv = aiMetricSignal("评论两千到三千");
eq(mv.min, 2000, "评论中文区间下限");
eq(mv.max, 3000, "评论中文区间上限");

/* 不支持的字段：识别为筛选但明确拒绝，不退化排序 */
eq(aiLooksLikeThreshold("销量超过1000"), true, "销量阈值被识别为筛选");
eq(aiLooksLikeThreshold("库存低于50"), true, "库存阈值被识别为筛选");
eq(aiLooksLikeThreshold("价格从低到高6款"), false, "排序句不算阈值");
eq(aiLooksLikeThreshold("最少的6款"), false, "排序+数量不算阈值");
eq(aiLooksLikeThreshold("你好"), false, "闲聊不算阈值");

/* 「左右 / 上下」按 ±20% 处理 */
eq(th("500左右"), "400|600", "500左右=400-600");
eq(th("一千上下"), "800|1200", "一千上下=800-1200");
let ap1 = aiBudgetSignal("500左右的奶粉");
ok(!!ap1 && ap1.min === 400 && ap1.max === 600, "500左右的奶粉=400-600");

/* ================= 组合矩阵：数字写法 × 比较词 × 字段 ================= */
let mxTotal = 0, mxFail = 0;
function mo(cond, msg){ mxTotal++; if(!cond){ mxFail++; console.log("FAIL " + msg); } }
const NUMS = [["500",500],["1000",1000],["两千",2000],["两千五",2500],["1.5千",1500]];
const GTE_TPL = ["超过{n}的", "{n}以上", "至少{n}", "{n}起"];
const LTE_TPL = ["{n}以下", "不超过{n}", "少于{n}"];
for(const [raw, v] of NUMS){
  for(const tpl of GTE_TPL){
    const s = tpl.split("{n}").join(raw);
    const b = aiBudgetSignal(s);
    mo(b && b.min === v && b.max === null, "价格下限「" + s + "」应为 ≥" + v + "，实际 " + JSON.stringify(b));
    const m = aiMetricSignal("评论" + s);
    mo(m && m.field === "comments" && m.min === v && m.max === null, "评论下限「评论" + s + "」应为 ≥" + v + "，实际 " + JSON.stringify(m && {min:m.min,max:m.max}));
  }
  for(const tpl of LTE_TPL){
    const s = tpl.split("{n}").join(raw);
    const b = aiBudgetSignal(s);
    mo(b && b.max === v && b.min === null, "价格上限「" + s + "」应为 ≤" + v + "，实际 " + JSON.stringify(b));
    const m = aiMetricSignal("收藏" + s);
    mo(m && m.field === "favorite" && m.max === v && m.min === null, "收藏上限「收藏" + s + "」应为 ≤" + v + "，实际 " + JSON.stringify(m && {min:m.min,max:m.max}));
  }
  /* 价格句绝不能落到评论字段 */
  mo(aiMetricSignal("价格超过" + raw) === null, "价格句不进评论筛选「价格超过" + raw + "」");
  /* 评论句绝不能落到价格预算 */
  mo(aiBudgetSignal("评论超过" + raw) === null, "评论句不进价格预算「评论超过" + raw + "」");
  /* 数量不是阈值 */
  mo(aiBudgetSignal("最少" + raw + "款") === null, "数量不是价格「最少" + raw + "款」");
}
console.log("矩阵 " + (mxTotal - mxFail) + "/" + mxTotal + " 通过");
ok(mxFail === 0, "组合矩阵无失败");

/* ---------- 编号抽取：金额 / 小数不能当商品编号 ---------- */
const replyTxt = "给两岁宝宝选苹果味辅食，推荐这款：77 宝宝果泥（6个月+）苹果味 ¥81.9，口感细腻可直接吃，也能拌进米粉或酸奶里～";
let idTxt = aiIdsInText(replyTxt, ["辅食"]);
ok(JSON.stringify(idTxt) === "[77]", "¥81.9 不拆成编号 81/9，只留 77，实际 " + JSON.stringify(idTxt));
ok(aiIdsInText("推荐 45号 婴儿洗衣液", ["辅食"]).length === 0, "带“号”也受品类约束，洗衣液不进辅食");
ok(aiIdsInText("价格 ¥45 的辅食", ["辅食"]).length === 0, "¥45 是金额不是编号");
ok(aiIdsInText("单价 81.9 元", ["辅食"]).length === 0, "小数 81.9 不当编号");
ok(aiIdsInText("6个月+宝宝 77 号果泥", ["辅食"]).indexOf(77) >= 0, "真编号仍能抽到");

/* ---------- 卡片一致性：品类 + 口味 ---------- */
let cc = aiConstrainIds([77, 81, 9], ["辅食"], "给两岁宝宝选苹果味辅食");
ok(JSON.stringify(cc.ids) === "[77]", "洗衣液与口味不符的溶豆被剔除，实际 " + JSON.stringify(cc.ids));
ok(cc.dropped === 1, "品类不符剔除 1 款（洗衣液），实际 " + cc.dropped);
ok(cc.flavorDropped === 1, "口味不符剔除 1 款（原味溶豆），实际 " + cc.flavorDropped);
let cc2 = aiConstrainIds([77, 81, 9], ["辅食"], "推荐几款辅食");
ok(cc2.ids.length === 2 && cc2.ids.indexOf(9) < 0, "没点口味时只按品类过滤，实际 " + JSON.stringify(cc2.ids));
ok(aiConstrainIds([77, 81], ["辅食"], "苹果味辅食").ids.indexOf(81) < 0, "点明苹果味时不留原味");
ok(aiConstrainIds([9], ["辅食"], "辅食").ids.length === 0, "全不符时返回空，交给品类补充");
ok(aiConstrainIds([81], ["辅食"], "苹果味辅食").ids.length === 0, "口味全不符也返回空，不用原味顶替");
ok(JSON.stringify(aiFlavorWords("榴莲味辅食")) === '["榴莲味"]', "任意口味词都认（榴莲味）");
ok(JSON.stringify(aiFlavorWords("原味溶豆")) === '["原味"]', "原味是有效口味");
ok(aiFlavorWords("口味清淡").length === 0, "「口味」不是具体口味");
ok(aiFlavorWords("味道清淡，别太美味").length === 0, "味道/美味不触发口味过滤");

/* ---------- 其他分支也要按口味收窄，不能只在模型分支生效 ---------- */
aiHistory = [];
let bpF = aiBudgetPick("100元以下的苹果味辅食", aiSortPlan("100元以下的苹果味辅食"));
ok(bpF && bpF.list.length === 1 && bpF.list[0].id === 77, "预算分支按口味收窄，实际 " + JSON.stringify(bpF && bpF.list.map(p=>p.id)));
aiHistory = [];
let ppF = aiPricePick("最便宜的苹果味辅食", ["辅食"]);
ok(ppF && ppF.list.length === 1 && ppF.list[0].id === 77, "比价分支按口味收窄，实际 " + JSON.stringify(ppF && ppF.list.map(p=>p.id)));
let nf = aiNarrowByFlavor([{id:1,name:"辅食A",cat:"辅食",spec:"100g"}], "苹果味辅食");
ok(aiNarrowByFlavor([{id:1,name:"辅食A",cat:"辅食",spec:"100g"}], "苹果味辅食").miss === true, "口味无命中时保留原池并标记 miss");

/* ---------- 数字与单位之间的空格：共 2 款 / 拼 3 岁 不能当商品编号 ---------- */
ok(JSON.stringify(aiThisTopics("拼图")) === '["玩具"]', "「拼图」归入玩具品类");
const puzzle = "拼图类在售共 2 款，按价格从低到高：6 儿童拼图（1 - 3岁）¥41.9，20 片动物款，拼 3 岁更多延展玩法";
ok(JSON.stringify(aiIdsInText(puzzle, [])) === "[6]", "带空格的单位/区间不当编号，只留真编号 6，实际 " + JSON.stringify(aiIdsInText(puzzle, [])));
ok(aiIdsInText("共 2 款", []).length === 0, "「共 2 款」的 2 不是编号");
ok(aiIdsInText("拼 3 岁", []).length === 0, "「拼 3 岁」的 3 不是编号");
ok(aiIdsInText("A2 幼儿奶粉", []).length === 0, "英文字母相邻的数字不是编号");
ok(JSON.stringify(aiIdsInText("133 儿童拼图", [])) === "[]", "超出目录的编号直接丢弃");

console.log(fails ? "FAILED " + fails : "ALL PASS");
if(fails) process.exit(1);
`;
eval(src + tests);
