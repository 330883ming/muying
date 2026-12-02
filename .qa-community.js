/* App 端「妈妈社区」测试
   覆盖：底部社区入口、六个顶部导航、推荐四区块、文章/种草瀑布流、帖子/圈子列表、
        动态时间线、详情弹层、点赞本地化、发布落库（t_feeds）
   运行：node .qa-community.js（需本地代理 8787 与 MySQL 可用） */
const { spawn, execFileSync } = require('child_process');
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
function mysql(sql){
  return execFileSync(MYSQL, ['-h127.0.0.1','-uroot','--default-character-set=utf8mb4','mama_shop','-e',sql],
    { env:Object.assign({},process.env,{MYSQL_PWD:'m240511'}), encoding:'utf8' });
}
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9361;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-cm-' + Date.now());
const URL_APP = 'http://127.0.0.1:8787/index.html';
const SHOT_REC = path.join(os.tmpdir(), 'wb-shot-cm-rec.png');
const SHOT_ART = path.join(os.tmpdir(), 'wb-shot-cm-article.png');
const SHOT_NOTE = path.join(os.tmpdir(), 'wb-shot-cm-note.png');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let child;

(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--window-size=430,900', '--force-device-scale-factor=2', URL_APP], { stdio: 'ignore' });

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
  async function shot(file) {
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  }
  const results = [];
  const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });
  const click = sel => ev(`const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return false; el.click(); return true;`);

  for (let i = 0; i < 80; i++) { try { if (await ev(`return document.readyState`) === 'complete') break; } catch (_) {} await sleep(250); }
  await sleep(2400);

  /* 登录（发布需要登录；也避免登录层干扰点击） */
  await ev(`
    document.querySelector("#appLoginPhone").value = "13800000001";
    document.querySelector("#appLoginPwd").value = "123456";
    document.querySelector("#appLoginBtn").click();
    return 1;
  `);
  await sleep(2000);

  /* 1) 底部导航 */
  const tabs = await ev(`
    const list = [...document.querySelectorAll(".tab")].map(t=>t.dataset.tabBtn);
    return { list, text: [...document.querySelectorAll(".tab span")].map(s=>s.textContent.trim()) };
  `);
  check('底部导航共 5 项且含「社区」', tabs.list.length === 5 && tabs.list.includes("community"), JSON.stringify(tabs));

  /* 2) 进入社区 → 推荐 */
  await click('[data-tab-btn="community"]');
  await sleep(2200);
  const rec = await ev(`
    const navs = [...document.querySelectorAll("#cmNav [data-cm-view]")].map(b=>b.textContent.trim());
    const body = document.querySelector("#cmBody");
    return {
      navs,
      active: document.querySelector("#page-community").classList.contains("is-active"),
      hero: !!body.querySelector(".cm-hero"),
      secs: [...body.querySelectorAll(".cm-sec-h b")].map(b=>b.textContent.trim()),
      ranks: body.querySelectorAll(".cm-rank-i").length,
      users: body.querySelectorAll(".cm-user").length,
      circles: body.querySelectorAll(".cm-cir").length,
      posts: body.querySelectorAll(".cm-row").length,
      err: (typeof cmState !== "undefined" ? cmState.err : "no-state"),
      items: (typeof cmState !== "undefined" ? cmState.items.length : 0)
    };
  `);
  check('顶部导航六项（推荐/文章/种草/帖子/圈子/动态）',
    rec.navs.join(",") === "推荐,文章,种草,帖子,圈子,动态", rec.navs.join(","));
  check('社区页已激活且接口无错误', rec.active === true && !rec.err, "err=" + rec.err + " items=" + rec.items);
  check('推荐含热门文章/推荐用户/最新圈子/帖子四个分区',
    ["热门文章", "推荐用户", "最新圈子", "帖子"].every(k => rec.secs.includes(k)), rec.secs.join("|"));
  check('推荐：头条 + 排行 + 用户 + 圈子 + 帖子都有内容',
    rec.hero && rec.ranks >= 3 && rec.users >= 6 && rec.circles >= 4 && rec.posts >= 4,
    `hero=${rec.hero} rank=${rec.ranks} user=${rec.users} circle=${rec.circles} post=${rec.posts}`);
  await shot(SHOT_REC);

  /* 3) 文章瀑布流 */
  await click('#cmNav [data-cm-view="article"]');
  await sleep(600);
  const art = await ev(`
    const wf = document.querySelector("#cmBody .cm-wf");
    const items = [...document.querySelectorAll("#cmBody .cm-wf-i")];
    const hs = [...document.querySelectorAll("#cmBody .cm-wf-img")].map(i=>parseInt(i.style.height));
    return { twoCol: wf ? getComputedStyle(wf).columnCount : "0", n: items.length,
      distinctH: new Set(hs).size, hasCat: !!document.querySelector("#cmBody .cm-wf-cat"),
      firstTitle: (document.querySelector("#cmBody .cm-wf-t")||{}).textContent||"",
      page: (typeof cmState!=="undefined"? cmState.items.filter(x=>x.kind==="article").length : 0) };
  `);
  check('文章瀑布流：两列 + 卡片数等于文章数', String(art.twoCol) === "2" && art.n === art.page && art.n > 0,
    `col=${art.twoCol} cards=${art.n}/${art.page}`);
  check('文章瀑布流：封面高度错落（≥2 种）且带分类角标', art.distinctH >= 2 && art.hasCat, `h=${art.distinctH} cat=${art.hasCat}`);
  await shot(SHOT_ART);

  /* 4) 种草瀑布流 */
  await click('#cmNav [data-cm-view="note"]');
  await sleep(600);
  const note = await ev(`
    const items = [...document.querySelectorAll("#cmBody .cm-wf-i")];
    return { n: items.length, page: (typeof cmState!=="undefined"? cmState.items.filter(x=>x.kind==="note").length : 0),
      likes: document.querySelectorAll("#cmBody .cm-wf-f .cm-act").length,
      hasImg: document.querySelectorAll("#cmBody .cm-wf-img").length };
  `);
  check('种草瀑布流：卡片数等于种草数且带图 + 点赞', note.n === note.page && note.n > 0 && note.hasImg > 0 && note.likes > 0,
    `cards=${note.n}/${note.page} img=${note.hasImg} like=${note.likes}`);
  await shot(SHOT_NOTE);

  /* 5) 帖子列表 + 圈子筛选 */
  await click('#cmNav [data-cm-view="post"]');
  await sleep(500);
  const post = await ev(`
    return { rows: document.querySelectorAll("#cmBody .cm-row").length,
      page: (typeof cmState!=="undefined"? cmState.items.filter(x=>x.kind==="post").length : 0),
      tags: document.querySelectorAll("#cmBody .cm-tag").length };
  `);
  check('帖子列表：行数等于帖子数且显示圈子标签', post.rows === post.page && post.rows > 0 && post.tags > 0,
    `rows=${post.rows}/${post.page} tags=${post.tags}`);

  /* 6) 圈子列表 → 点圈子筛选帖子 */
  await click('#cmNav [data-cm-view="circle"]');
  await sleep(500);
  const cir = await ev(`
    const rows = [...document.querySelectorAll("#cmBody .cm-row")];
    const id = rows[0] ? rows[0].dataset.cmCircle : "";
    return { rows: rows.length, id, page: (typeof cmState!=="undefined"? cmState.circles.length : 0) };
  `);
  check('圈子列表：行数等于圈子数', cir.rows === cir.page && cir.rows > 0, `rows=${cir.rows}/${cir.page}`);

  await ev(`document.querySelector('#cmBody [data-cm-circle="${cir.id}"]').click(); return 1;`);
  await sleep(600);
  const filt = await ev(`
    const bar = document.querySelector("#cmBody .cm-fbar");
    const rows = [...document.querySelectorAll("#cmBody .cm-row")];
    const cid = Number('${cir.id}');
    return { bar: bar ? bar.textContent.trim() : "", rows: rows.length,
      allMatch: rows.length ? (typeof cmState!=="undefined" && cmState.items.filter(x=>x.kind==="post" && x.circle_id===cid).length === rows.length) : false,
      view: (typeof cmState!=="undefined"? cmState.view : "") };
  `);
  check('点圈子 → 切到帖子并按圈子筛选', filt.view === "post" && filt.rows > 0 && filt.allMatch && filt.bar.indexOf("只看圈子") >= 0,
    `rows=${filt.rows} bar=${filt.bar}`);

  /* 7) 动态时间线 */
  await click('#cmNav [data-cm-view="feed"]');
  await sleep(500);
  const feed = await ev(`
    return { n: document.querySelectorAll("#cmBody .cm-feed").length,
      page: (typeof cmState!=="undefined"? cmState.items.filter(x=>x.kind==="feed").length : 0),
      pubBar: !!document.querySelector('#cmBody [data-cm-pub]'),
      times: [...document.querySelectorAll("#cmBody .cm-feed-t")].map(x=>x.textContent.trim()).slice(0,4) };
  `);
  check('动态时间线：条数等于动态数 + 顶部发布入口', feed.n === feed.page && feed.n > 0 && feed.pubBar,
    `n=${feed.n}/${feed.page} bar=${feed.pubBar} times=${feed.times.join("/")}`);
  /* 演示数据会随时间变旧（11-25 的几条现在都显示「1天前」），这里只校验格式是相对时间、
     且不是一律「刚刚」，不再要求标签必须互不相同 */
  const REL = /^(刚刚|\d+\s*分钟前|\d+\s*小时前|\d+\s*天前|昨天|\d+\s*周前|\d{2}-\d{2})$/;
  check('动态时间显示相对时间（非全部「刚刚」）',
    feed.times.length > 0 && feed.times.every(t=>REL.test(t)) && !feed.times.every(t=>t === "刚刚"),
    feed.times.join("/"));

  /* 8) 详情弹层：先按真实点击验证卡片能打开，再用一篇「有封面 + 多段正文」的文章验结构
     （社区里可能有用户自己发的短文/无封面文章，不能假定列表第一条一定是最完整的） */
  await ev(`document.querySelector('#cmNav [data-cm-view="article"]').click(); return 1;`);
  await sleep(400);
  await ev(`document.querySelector('#cmBody .cm-wf-i').click(); return 1;`);
  await sleep(700);
  const detOpen = await ev(`
    const mask = document.querySelector("#appSheetMask");
    const panel = document.querySelector("#appSheetPanel");
    return { open: !!(mask && mask.classList.contains("open")),
      title: (panel.querySelector(".cm-d-t")||{}).textContent||"" };
  `);
  check('点文章卡 → 弹层打开并带标题', detOpen.open && detOpen.title.trim().length > 0,
    `open=${detOpen.open} title=${detOpen.title.slice(0, 14)}`);
  await ev(`document.querySelector('#appSheetPanel [data-cm-close]').click(); return 1;`);
  await sleep(400);
  const rich = await ev(`
    const arts = (cmState.items||[]).filter(x=>x.kind==="article");
    const ok = arts.find(x=>((x.images||[]).length) && String(x.content||"").split(/\\n+/).filter(Boolean).length>=2) || arts[0];
    if(!ok) return null;
    cmOpenDetail(cmKey(ok));
    return { title:ok.title, imgs:(ok.images||[]).length };
  `);
  await sleep(600);
  const det = await ev(`
    const mask = document.querySelector("#appSheetMask");
    const panel = document.querySelector("#appSheetPanel");
    return { open: mask && mask.classList.contains("open"),
      title: (panel.querySelector(".cm-d-t")||{}).textContent||"",
      paras: panel.querySelectorAll(".cm-d-p").length,
      img: panel.querySelectorAll(".cm-d-img").length,
      foot: !!panel.querySelector(".cm-d-foot") };
  `);
  check('文章详情：标题/段落/封面/底栏齐全',
    !!rich && det.open && det.title === rich.title && det.paras >= 2 && det.img >= 1 && det.foot,
    `open=${det.open} paras=${det.paras} img=${det.img} title=${det.title.slice(0, 14)}`);
  await ev(`document.querySelector('#appSheetPanel [data-cm-close]').click(); return 1;`);
  await sleep(400);

  /* 9) 点赞（本地） */
  await ev(`document.querySelector('#cmNav [data-cm-view="note"]').click(); return 1;`);
  await sleep(400);
  const likeRes = await ev(`
    const btn = document.querySelector("#cmBody .cm-act[data-cm-like]");
    const k = btn.dataset.cmLike;
    const before = Number(btn.textContent.replace(/\\D/g,"")) || 0;
    btn.click();
    await new Promise(r=>setTimeout(r,300));
    const nb = document.querySelector('#cmBody .cm-act[data-cm-like="'+k+'"]');
    const after = Number(nb.textContent.replace(/\\D/g,"")) || 0;
    const saved = JSON.parse(localStorage.getItem("mama_community_ui")||"{}");
    return { k, before, after, on: nb.classList.contains("on"), saved: !!(saved.like && saved.like[k]) };
  `);
  check('点赞：数字 +1、状态高亮并写入本地', likeRes.after === likeRes.before + 1 && likeRes.on && likeRes.saved,
    `${likeRes.k} ${likeRes.before}→${likeRes.after} saved=${likeRes.saved}`);

  /* 10) 发布动态 → 落库 */
  const before = await ev(`return (typeof cmState!=="undefined" ? cmState.items.filter(x=>x.kind==="feed").length : 0);`);
  await ev(`document.querySelector("#cmPubBtn").click(); return 1;`);
  await sleep(600);
  const pubMenu = await ev(`return document.querySelectorAll("#appSheetPanel .cm-pub-m").length;`);
  check('头部「发布」先弹出类型选择（动态/帖子/种草/文章）', pubMenu === 4, "types=" + pubMenu);
  await ev(`document.querySelector('#appSheetPanel [data-cm-pubtype="feed"]').click(); return 1;`);
  await sleep(600);
  const pubPanel = await ev(`
    const ta = document.querySelector("#cmPubTa");
    return { open: !!ta, add: document.querySelectorAll("#cmPubImgs [data-cm-pubadd]").length,
      file: !!document.querySelector("#cmPubFile") };
  `);
  check('发布弹层：文本框 + 配图上传入口', pubPanel.open && pubPanel.add === 1 && pubPanel.file, JSON.stringify(pubPanel));

  const marker = "QA 社区发布 " + Date.now();
  const picked = await ev(`
    document.querySelector("#cmPubTa").value = ${JSON.stringify(marker)};
    const cv = document.createElement("canvas"); cv.width = 320; cv.height = 240;
    const cx = cv.getContext("2d"); cx.fillStyle = "#F0A93C"; cx.fillRect(0, 0, 320, 240);
    const blob = await new Promise(r => cv.toBlob(r, "image/jpeg", .9));
    await cmPubAddFiles([new File([blob], "qa-community.jpg", { type: "image/jpeg" })]);
    return { cells: document.querySelectorAll("#cmPubImgs .cm-pub-img").length,
      urls: (cmState.pub.imgs || []).slice() };
  `);
  check('配图真实上传：预览 1 张且地址落在 uploads/',
    picked.cells === 1 && picked.urls.length === 1 && /^uploads\//.test(picked.urls[0]), JSON.stringify(picked));
  await ev(`document.querySelector("#cmPubSend").click(); return 1;`);
  await sleep(2600);
  picked.urls.forEach(u => { try { fs.unlinkSync(path.join(__dirname, String(u).replace(/^\/+/, ''))); } catch (_) {} });
  const after = await ev(`
    const feeds = (typeof cmState!=="undefined" ? cmState.items.filter(x=>x.kind==="feed") : []);
    return { view: (typeof cmState!=="undefined"? cmState.view : ""),
      n: feeds.length, first: feeds[0] ? feeds[0].content : "",
      firstImgs: feeds[0] ? (feeds[0].images||[]).length : 0,
      firstAuthor: feeds[0] ? feeds[0].author : "",
      sheetClosed: !document.querySelector("#appSheetMask").classList.contains("open"),
      inDom: document.querySelector("#cmBody .cm-feed-x") ? document.querySelector("#cmBody .cm-feed-x").textContent.trim() : "" };
  `);
  check('发布成功：切到动态、新动态在最前且带图',
    after.view === "feed" && after.n === before + 1 && after.first === marker && after.firstImgs === 1 && after.sheetClosed,
    `n=${before}→${after.n} author=${after.firstAuthor} first=${after.first.slice(0, 16)}`);
  check('新动态渲染在列表首位', after.inDom === marker, after.inDom.slice(0, 16));

  /* 清理本次测试写入的动态与上传图片，避免反复回归污染数据 */
  try { mysql(`DELETE FROM t_feeds WHERE content = '${marker}';`); } catch (_) {}
  if (picked.urls && picked.urls[0]) {
    try { fs.unlinkSync(path.join(__dirname, String(picked.urls[0]).replace(/^\/+/, ''))); } catch (_) {}
  }
  console.log("\n发布标记:", marker);
  let pass = 0;
  results.forEach(r => { if (r.p) pass++; console.log(`${r.p ? "PASS" : "FAIL"}  ${r.n}${r.extra ? "  [" + r.extra + "]" : ""}`); });
  console.log(`\n${pass}/${results.length} 通过`);
  if (child) child.kill();
  process.exit(pass === results.length ? 0 : 1);
})().catch(e => { console.error("测试异常:", e.message); if (child) child.kill(); process.exit(1); });
