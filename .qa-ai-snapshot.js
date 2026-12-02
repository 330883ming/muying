/* AI 助手数据快照一致性测试
   目的：快照里的品牌/分类统计必须与商品库全量一致，不能因为是 TopN 截断而让某些品牌「消失」，
   否则模型会回答「没有该品牌商品」，与商品管理列表对不上。
   运行：node .qa-ai-snapshot.js（需本地代理 8787 与 MySQL 可用） */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9351;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-snapqa-' + Date.now());
const URL_APP = 'http://127.0.0.1:8787/admin.html';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let child;

(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--window-size=1600,1000', '--force-device-scale-factor=1', URL_APP], { stdio: 'ignore' });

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

  for (let i = 0; i < 60; i++) { try { if (await ev(`return document.readyState`) === 'complete') break; } catch (_) {} await sleep(200); }
  await sleep(400);
  await ev(`localStorage.setItem('mama_op_session', JSON.stringify({login_name:'admin',name:'超级管理员',employee_no:'E001',role:'超级管理员',at:Date.now()})); location.reload(); return 1;`);
  await sleep(1800);
  for (let i = 0; i < 60; i++) { try { if (await ev(`return document.readyState`) === 'complete') break; } catch (_) {} await sleep(200); }
  await sleep(700);

  const r = await ev(`
    opHideLogin(); opApplyIdentity();
    const q = '小皮的商品都有哪些';
    const snap = await acSnapshot(q);
    const snapNoQ = await acSnapshot();
    const snapOdd = await acSnapshot('今天订单状态怎么样');
    const raw = await acPost("/db/goods");
    const g = Array.isArray(raw.goods) ? raw.goods : [];
    const brandOf = x => String(x.brand == null ? "" : x.brand).trim() || "未标注";
    const catOf = x => String(x.category == null ? "" : x.category).trim() || "未分类";
    const cnt = (arr, f) => arr.reduce((m,x)=>{ const k=f(x); m[k]=(m[k]||0)+1; return m; },{});
    const bm = cnt(g, brandOf), cm = cnt(g, catOf);

    // 品牌段：从「品牌(款数」截到下一个「；」
    const bi = snap.indexOf("品牌(款数");
    const brandSeg = bi < 0 ? "" : snap.slice(bi, snap.indexOf("；", bi) > 0 ? snap.indexOf("；", bi) : bi + 2000);
    const catSeg = (() => { const ci = snap.indexOf("分类(款数"); return ci < 0 ? "" : snap.slice(ci, snap.indexOf("；", ci)); })();

    const missingBrand = Object.keys(bm).filter(b => brandSeg.indexOf(b) < 0);
    const missingCat = Object.keys(cm).filter(c => catSeg.indexOf(c) < 0);

    // 明细：每个品牌应出现「·品牌¥」的次数 == 该品牌商品数
    const detailBrandCounts = {};
    Object.keys(bm).forEach(b => { detailBrandCounts[b] = snap.split("·" + b + "¥").length - 1; });
    const detailMismatch = Object.keys(bm).filter(b => detailBrandCounts[b] !== bm[b]);

    // 小皮（款式少于排名前 5、历史上被 TopN 吃掉的那类品牌）专项
    const xp = { inBrandSeg: brandSeg.indexOf("小皮×" + bm["小皮"]) >= 0, detail: detailBrandCounts["小皮"], total: bm["小皮"] };
    const xpNames = g.filter(x => brandOf(x) === "小皮").map(x => x.name);

    // 按提问预检索：问「小皮的商品」应精确摘出全部 5 款；问无关问题不应误命中
    const hitOf = s => (s.split("；").filter(x => x.indexOf("【系统按提问预检索") >= 0)[0] || "");
    const hitXp = hitOf(snap);
    const xpInHit = g.filter(x => brandOf(x) === "小皮").filter(x => hitXp.indexOf(x.name.replace(/[（(].*$/, "").trim()) >= 0).length;
    const hitOdd = hitOf(snapOdd);
    const hitWhenNoQuery = hitOf(snapNoQ);

    return { goods: g.length, brands: Object.keys(bm).length, cats: Object.keys(cm).length,
      snapLen: snapNoQ.length, snapQ: snap.length, missBrand: missingBrand, missCat: missingCat, detailMismatch, detailBrandCounts, xp, xpNames,
      hitXp: hitXp.slice(0, 260), xpInHit, hitOdd: hitOdd.slice(0, 120), hitWhenNoQuery,
      brandSeg: brandSeg.slice(0, 160), catSeg: catSeg.slice(0, 160) };
  `);

  check('品牌全量：' + r.brands + ' 个品牌无遗漏', r.missBrand.length === 0, '缺失 ' + JSON.stringify(r.missBrand));
  check('分类全量：' + r.cats + ' 个分类无遗漏', r.missCat.length === 0, '缺失 ' + JSON.stringify(r.missCat));
  check('明细分品牌计数与商品库一致（' + r.goods + ' 款）', r.detailMismatch.length === 0,
    '不一致 ' + JSON.stringify(r.detailMismatch.map(b => b + ':' + r.detailBrandCounts[b])));
  check('小皮在品牌段标注款数（小皮×' + r.xp.total + '）', r.xp.inBrandSeg, r.brandSeg);
  check('小皮商品在明细中全部命中（' + r.xp.detail + '/' + r.xp.total + '）', r.xp.detail === r.xp.total && r.xp.total > 0, r.xpNames.join('、'));
  check('快照未超出合理体积（' + r.snapLen + ' 字符）', r.snapLen < 14000, String(r.snapLen));
  check('问「小皮的商品」→ 预检索命中全部 ' + r.xp.total + ' 款', r.xpInHit === r.xp.total && r.xp.total > 0, '命中 ' + r.xpInHit + '，段内容：' + r.hitXp);
  check('问无关问题（订单状态）→ 不误命中商品品牌', r.hitOdd === '', r.hitOdd);
  check('不传提问时快照不额外膨胀', r.snapQ > r.snapLen && r.snapQ - r.snapLen < 800, r.snapLen + ' → ' + r.snapQ);

  console.log('\n==== AI 快照与商品库一致性测试 ====');
  results.forEach((x, i) => console.log((x.p ? 'PASS  ' : 'FAIL  ') + (i + 1) + '. ' + x.n + (x.p ? '' : '\n        → ' + x.extra)));
  console.log('\n合计 ' + results.length + ' 项，通过 ' + results.filter(x => x.p).length + '，失败 ' + results.filter(x => !x.p).length);

  if (child) child.kill();
  process.exit(results.every(x => x.p) ? 0 : 1);
})().catch(e => { console.error('ERR', e.message); if (child) child.kill(); process.exit(1); });
