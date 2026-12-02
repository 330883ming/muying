/* App 端「AI 导购」品牌一致性测试
   覆盖：目录带品牌、全量品牌汇总、按提问预检索、本地兜底按品牌筛、模型否认品牌纠错。
   运行：node .qa-app-brand.js（需本地代理 8787 与 MySQL 可用） */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9357;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-appbrand-' + Date.now());
const URL_APP = 'http://127.0.0.1:8787/index.html';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let child;

(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--window-size=430,900', '--force-device-scale-factor=1', URL_APP], { stdio: 'ignore' });

  let target;
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
      if (target) break;
    } catch (_) {}
    await sleep(250);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pending = new Map();
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
  };
  const send = (method, params) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params: params || {} })); });
  await send('Runtime.enable');
  await send('Page.enable');

  async function ev(expr) {
    const r = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception && (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value) || r.exceptionDetails.text);
    return r.result.value;
  }

  const results = [];
  const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });

  for (let i = 0; i < 80; i++) { try { if (await ev(`return document.readyState`) === 'complete') break; } catch (_) {} await sleep(250); }
  await sleep(2600);

  const r = await ev(`
    const m = {};
    PRODUCTS.forEach(p => { const b = appBrandOf(p); m[b] = (m[b] || 0) + 1; });
    const brandTotal = Object.keys(m).length;

    // 1) 目录每行 9 段且第 3 段是品牌
    const cat = aiCatalog();
    const rows = cat.split(String.fromCharCode(10));
    const bad = rows.filter(l => l.split("|").length !== 9);
    const noBrand = rows.filter(l => !l.split("|")[2] || l.split("|")[2] === "未标注");

    // 2) 品牌汇总全量 + 计数一致
    const bt = aiBrandText();
    const seg = bt.slice(bt.indexOf("：") + 1).split("、");
    const parsedCnt = {};
    seg.forEach(x => { const mm = x.match(/^(.+?)×([0-9]+)$/); if (mm) parsedCnt[mm[1]] = +mm[2]; });
    const missing = Object.keys(m).filter(b => !(b in parsedCnt));
    const wrongCnt = Object.keys(m).filter(b => parsedCnt[b] !== m[b]);

    // 3) 已知商品名不含品牌词，但需按 brand 字段归属正确
    const p3 = P(3);
    const brandOf3 = p3 ? appBrandOf(p3) : "";

    // 4) 预检索：问品牌 → 命中段含该品牌全部商品 id
    const sys = aiSystemPrompt("花王的商品");
    const hi = sys.indexOf("【系统按提问预检索");
    const hit = hi < 0 ? "" : sys.slice(hi, sys.indexOf("【活动数据", hi) > 0 ? sys.indexOf("【活动数据", hi) : hi + 800);
    const hw = PRODUCTS.filter(p => appBrandOf(p) === "花王");
    const hwHit = hw.filter(p => hit.indexOf(p.id + "号") >= 0).length;
    const sysOdd = aiSystemPrompt("今天天气怎么样");

    // 5) 大小写不敏感
    const sysCase = aiSystemPrompt("babycare 有什么");

    // 6) 本地兜底按品牌筛
    const lr = aiLocalRule("花王的商品");
    const lrBrands = (lr.ids || []).map(id => P(id)).filter(Boolean).map(p => appBrandOf(p));
    const lrAllHw = lrBrands.length > 0 && lrBrands.every(b => b === "花王");

    // 7) 模型否认品牌的纠错
    const denied = aiBrandDenyFix("花王的商品", { text: "抱歉，小芽目前没有收录「花王」品牌的商品。", ids: [] });
    const normal = aiBrandDenyFix("花王的商品", { text: "这几款纸尿裤很受欢迎～", ids: [3] });
    const unrelated = aiBrandDenyFix("推荐点奶粉", { text: "暂无相关商品", ids: [] });
    const deniedBrands = (denied.ids || []).map(id => P(id)).filter(Boolean).map(p => appBrandOf(p));

    // 8) 品类硬过滤会剔掉跨品类的品牌商品（证明「品牌问句跳过品类过滤」这个例外是必要的）
    const hwIds = PRODUCTS.filter(p => appBrandOf(p) === "花王").map(p => p.id);
    const crossCat = aiConstrainIds(hwIds, ["奶粉"], "花王的奶粉");

    return {
      products: PRODUCTS.length, brandTotal, badRows: bad.length, noBrandRows: noBrand.length,
      brandSegSample: bt.slice(0, 120), missing, wrongCnt,
      brandOf3, rowSample: rows[0],
      hitHit: hit.slice(0, 220), hwTotal: hw.length, hwHit,
      oddHasHit: sysOdd.indexOf("【系统按提问预检索") >= 0,
      caseHasHit: sysCase.indexOf("【系统按提问预检索") >= 0,
      lrIds: lr.ids, lrAllHw,
      deniedText: denied.text, deniedCount: (denied.ids || []).length, deniedBrands,
      normalText: normal.text, normalIds: normal.ids,
      unrelatedText: unrelated.text,
      hwTotalIds: hwIds.length, crossKept: crossCat.ids.length
    };
  `);

  check('商品目录每行均为 9 段（id|名称|品牌|分类|价格|规格|评论|收藏|转发）', r.badRows === 0, '异常行 ' + r.badRows + ' / 示例 ' + r.rowSample);
  check('目录每行都带品牌（' + r.products + ' 款）', r.noBrandRows === 0, '缺品牌 ' + r.noBrandRows + ' 行');
  check('品牌汇总全量：' + r.brandTotal + ' 个无遗漏', r.missing.length === 0, '缺失 ' + JSON.stringify(r.missing));
  check('品牌汇总款数与商品库逐一对齐', r.wrongCnt.length === 0, '不一致 ' + JSON.stringify(r.wrongCnt));
  check('名称不含品牌词的商品按 brand 字段归属（3 号=' + r.brandOf3 + '）', r.brandOf3 === '花王', r.brandOf3);
  check('问「花王的商品」→ 预检索命中全部 ' + r.hwTotal + ' 款', r.hwHit === r.hwTotal && r.hwTotal > 0, r.hwHit + '/' + r.hwTotal + ' · ' + r.hitHit);
  check('问无关问题（天气）→ 不误命中', r.oddHasHit === false, String(r.oddHasHit));
  check('英文品牌大小写不敏感（babycare）', r.caseHasHit === true, String(r.caseHasHit));
  check('本地兜底按品牌筛（' + r.lrIds.length + ' 款且全为花王）', r.lrAllHw === true, JSON.stringify(r.lrIds));
  check('模型答「没有收录花王」→ 纠错为真实 ' + r.deniedCount + ' 款', r.deniedCount > 0 && r.deniedBrands.every(b => b === '花王'), r.deniedText);
  check('正常回答不被纠错改写', r.normalText === '这几款纸尿裤很受欢迎～' && r.normalIds[0] === 3, r.normalText);
  check('未提品牌的否认不介入', r.unrelatedText === '暂无相关商品', r.unrelatedText);
  check('品类硬过滤确实会剔掉跨品类品牌商品（所以品牌问句必须跳过它）', r.hwTotalIds > 0 && r.crossKept === 0, '花王 ' + r.hwTotalIds + ' 款 → 保留 ' + r.crossKept);
  const src = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  check('品牌问句在代码中跳过品类过滤且优先按品牌补卡片',
    src.indexOf('brandQ.length ? {ids, dropped:0') > 0 && src.indexOf('if(!ids.length && brandQ.length && !pureChat)') > 0,
    '缺少品牌例外分支');

  console.log('\n==== App 端 AI 导购品牌一致性测试 ====');
  results.forEach((x, i) => console.log((x.p ? 'PASS  ' : 'FAIL  ') + (i + 1) + '. ' + x.n + (x.p ? '' : '\n        → ' + x.extra)));
  console.log('\n合计 ' + results.length + ' 项，通过 ' + results.filter(x => x.p).length + '，失败 ' + results.filter(x => !x.p).length);

  if (child) child.kill();
  process.exit(results.every(x => x.p) ? 0 : 1);
})().catch(e => { console.error('ERR', e.message); if (child) child.kill(); process.exit(1); });
