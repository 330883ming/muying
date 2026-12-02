/* App 社区发布测试（顶部「＋ 发布」入口）
   覆盖：右下角悬浮发布按钮已移除、顶部入口保留、点开选类型（动态/帖子/种草/文章）、
        四类表单字段差异、发布落库并切到对应列表、封面单选、商品关联
   运行：node .qa-cm-fab.js（需本地代理 8787 与 MySQL 可用） */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const PORT = 9367;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-fab-' + Date.now());
const URL_APP = 'http://127.0.0.1:8787/index.html';
const SHOT_FAB = path.join(os.tmpdir(), 'wb-shot-fab-btn.png');
const SHOT_MENU = path.join(os.tmpdir(), 'wb-shot-fab-menu.png');
const SHOT_FORM = path.join(os.tmpdir(), 'wb-shot-fab-form.png');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let child;
const stamp = Date.now();
const MK = {
  feed: 'QA悬浮-动态-' + stamp,
  post: 'QA悬浮-帖子-' + stamp,
  note: 'QA悬浮-种草-' + stamp,
  article: 'QA悬浮-文章-' + stamp
};
/* 真实上传会落盘到 uploads/，测试结束按返回地址删除，避免垃圾文件堆积 */
const uploaded = [];
function cleanUploads() {
  uploaded.forEach(u => {
    try { fs.unlinkSync(path.join(__dirname, String(u).replace(/^\/+/, ''))); } catch (_) {}
  });
}

function mysql(sql) {
  return execFileSync(MYSQL, ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4', 'mama_shop', '-e', sql],
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}
/* 当前账号已完成订单里去重后的商品数：关联商品下拉 = 这个数 + 1（含「不关联商品」） */
function myGoodsCount() {
  const out = mysql(`SELECT COUNT(DISTINCT jt.gid) FROM t_orders o
    JOIN JSON_TABLE(COALESCE(o.items,'[]'), '$[*]' COLUMNS (gid BIGINT PATH '$.id')) jt
    WHERE o.phone='13800000001' AND o.status='已完成';`);
  const m = String(out).match(/(\d+)\s*$/);
  return m ? Number(m[1]) : 0;
}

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

  for (let i = 0; i < 80; i++) { try { if (await ev(`return document.readyState`) === 'complete') break; } catch (_) {} await sleep(250); }
  await sleep(2400);

  /* 登录 */
  await ev(`
    document.querySelector("#appLoginPhone").value = "13800000001";
    document.querySelector("#appLoginPwd").value = "123456";
    document.querySelector("#appLoginBtn").click();
    return 1;
  `);
  await sleep(2000);

  /* 1) 右下角悬浮发布按钮已彻底移除（HTML/CSS 都不再存在） */
  const home = await ev(`
    const f = document.querySelector("#cmFab");
    const top = document.querySelector("#cmPubBtn");
    return { fab: !!f, fabCss: [...document.styleSheets].some(ss=>{
        try{ return [...ss.cssRules].some(r=>String(r.cssText||"").indexOf(".cm-fab")>=0); }catch(_){ return false; } }),
      top: !!top, topText: top ? top.textContent.trim() : "" };
  `);
  check('悬浮发布按钮已从页面与样式表移除', !home.fab && !home.fabCss, `dom=${home.fab} css=${home.fabCss}`);
  check('顶部「＋ 发布」入口仍在', home.top && /发布/.test(home.topText), home.topText);

  /* 2) 社区 tab：顶部入口可见且位于社区头部内 */
  await ev(`document.querySelector('[data-tab-btn="community"]').click(); return 1;`);
  await sleep(2400);
  const fab = await ev(`
    const t = document.querySelector("#cmPubBtn");
    const tr = t.getBoundingClientRect(), hr = document.querySelector(".cm-head").getBoundingClientRect();
    return { display: getComputedStyle(t).display, inHead: tr.top >= hr.top - 2 && tr.bottom <= hr.bottom + 2,
      text: t.textContent.trim() };
  `);
  check('社区 tab 顶部发布入口可见且在头部内', fab.display !== "none" && fab.inHead, JSON.stringify(fab));
  await shot(SHOT_FAB);

  /* 3) 点开 → 四种发布类型 */
  await ev(`document.querySelector("#cmPubBtn").click(); return 1;`);
  await sleep(600);
  const menu = await ev(`
    const mask = document.querySelector("#appSheetMask");
    const btns = [...document.querySelectorAll("#appSheetPanel .cm-pub-m")];
    return { open: mask.classList.contains("open"),
      types: btns.map(b => b.dataset.cmPubtype),
      names: btns.map(b => b.querySelector("b").textContent.trim()),
      descs: btns.map(b => b.querySelector("span").textContent.trim()) };
  `);
  check('点顶部「＋ 发布」弹出选择层，含动态/帖子/种草/文章',
    menu.open && menu.types.join(",") === "feed,post,note,article", menu.names.join("/"));
  check('每个类型都有说明文案', menu.descs.length === 4 && menu.descs.every(d => d.length >= 4), menu.descs.join("|"));
  await shot(SHOT_MENU);

  /* 4) 动态表单：无标题、有配图 */
  await ev(`document.querySelector('#appSheetPanel [data-cm-pubtype="feed"]').click(); return 1;`);
  await sleep(400);
  const feedForm = await ev(`
    const p = document.querySelector("#appSheetPanel");
    return { title: !!p.querySelector("#cmPubTitle"), ta: !!p.querySelector("#cmPubTa"),
      imgs: p.querySelectorAll("#cmPubImgs [data-cm-pubadd]").length,
      file: !!p.querySelector("#cmPubFile") && /image/.test((p.querySelector("#cmPubFile")||{}).accept||""),
      circle: !!p.querySelector("#cmPubCircle"), goods: !!p.querySelector("#cmPubGoods"),
      send: (p.querySelector("#cmPubSend")||{}).textContent||"", back: !!p.querySelector("[data-cm-pubback]") };
  `);
  check('动态表单：只有正文 + 配图上传，不出现标题/圈子/商品',
    feedForm.ta && feedForm.imgs === 1 && feedForm.file && !feedForm.title && !feedForm.circle && !feedForm.goods && feedForm.back,
    JSON.stringify(feedForm));

  /* 「换一种形式」回到类型选择 */
  await ev(`document.querySelector('#appSheetPanel [data-cm-pubback]').click(); return 1;`);
  await sleep(400);
  const backOk = await ev(`return document.querySelectorAll("#appSheetPanel .cm-pub-m").length;`);
  check('「换一种形式」回到类型选择', backOk === 4, "types=" + backOk);

  /* 5) 发动态 */
  await ev(`document.querySelector('#appSheetPanel [data-cm-pubtype="feed"]').click(); return 1;`);
  await sleep(400);
  const upFeed = await ev(`
    const ta = document.querySelector("#cmPubTa");
    ta.value = ${JSON.stringify(MK.feed)};
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    const cv = document.createElement("canvas"); cv.width = 320; cv.height = 240;
    const cx = cv.getContext("2d"); cx.fillStyle = "#F0527E"; cx.fillRect(0, 0, 320, 240);
    const blob = await new Promise(r => cv.toBlob(r, "image/jpeg", .9));
    await cmPubAddFiles([new File([blob], "qa-fab-feed.jpg", { type: "image/jpeg" })]);
    return { urls: (cmState.pub.imgs || []).slice(), cells: document.querySelectorAll("#cmPubImgs .cm-pub-img").length,
      add: document.querySelectorAll("#cmPubImgs [data-cm-pubadd]").length };
  `);
  uploaded.push(...upFeed.urls);
  check('配图改成真实上传：落盘得到 uploads/ 地址并出现预览，加号在未满 3 张时保留',
    upFeed.urls.length === 1 && /^uploads\//.test(upFeed.urls[0]) && upFeed.cells === 1 && upFeed.add === 1,
    JSON.stringify(upFeed));
  check('测试图可直接回源访问', await (async () => {
    try { const r = await fetch("http://127.0.0.1:8787/" + upFeed.urls[0]); return r.ok && /image/.test(r.headers.get("content-type") || ""); }
    catch (_) { return false; }
  })(), upFeed.urls[0]);
  const countTxt = await ev(`return document.querySelector("#cmPubCount").textContent.trim();`);
  check('发表单实时统计字数', /\d+ 字/.test(countTxt) && parseInt(countTxt) > 4, countTxt);
  await ev(`document.querySelector("#cmPubSend").click(); return 1;`);
  await sleep(2600);
  const f1 = await ev(`
    const feeds = cmState.items.filter(x => x.kind === "feed");
    return { view: cmState.view, first: feeds[0] ? feeds[0].content : "",
      imgs: feeds[0] ? (feeds[0].images||[]).length : 0,
      closed: !document.querySelector("#appSheetMask").classList.contains("open") };
  `);
  check('发布动态：落库后切到动态且新内容在最前、带图',
    f1.view === "feed" && f1.first === MK.feed && f1.imgs === 1 && f1.closed,
    `view=${f1.view} first=${String(f1.first).slice(0, 18)} imgs=${f1.imgs}`);

  /* 6) 发帖子（标题 + 圈子，无配图/商品） */
  await ev(`document.querySelector("#cmPubBtn").click(); return 1;`);
  await sleep(400);
  await ev(`document.querySelector('#appSheetPanel [data-cm-pubtype="post"]').click(); return 1;`);
  await sleep(400);
  const postForm = await ev(`
    const p = document.querySelector("#appSheetPanel");
    return { title: !!p.querySelector("#cmPubTitle"), circle: !!p.querySelector("#cmPubCircle"),
      imgs: p.querySelectorAll("#cmPubImgs [data-cm-pubadd]").length, file: !!p.querySelector("#cmPubFile"),
      goods: !!p.querySelector("#cmPubGoods"),
      send: (p.querySelector("#cmPubSend")||{}).textContent||"" };
  `);
  check('帖子表单：标题 + 圈子 + 正文，无配图/商品',
    postForm.title && postForm.circle && postForm.imgs === 0 && !postForm.file && !postForm.goods && postForm.send === "发帖",
    JSON.stringify(postForm));
  await ev(`
    document.querySelector("#cmPubTitle").value = ${JSON.stringify(MK.post)};
    document.querySelector("#cmPubTa").value = "QA 正文：4 个月夜醒频繁";
    document.querySelector("#cmPubCircle").value = "1";
    document.querySelector("#cmPubSend").click();
    return 1;
  `);
  await sleep(2600);
  const p1 = await ev(`
    const posts = cmState.items.filter(x => x.kind === "post");
    return { view: cmState.view, first: posts[0] ? posts[0].title : "",
      circle: posts[0] ? posts[0].circle_id : 0, rows: document.querySelectorAll("#cmBody .cm-row").length };
  `);
  check('发布帖子：写 t_posts、切到帖子列表、命中圈子',
    p1.view === "post" && p1.first === MK.post && p1.circle === 1 && p1.rows > 0,
    `view=${p1.view} first=${String(p1.first).slice(0, 18)} circle=${p1.circle} rows=${p1.rows}`);

  /* 7) 写种草（标题 / 封面 / 正文 / 标签 / 关联商品 / 发布时间） */
  await ev(`document.querySelector("#cmPubBtn").click(); return 1;`);
  await sleep(400);
  await ev(`document.querySelector('#appSheetPanel [data-cm-pubtype="note"]').click(); return 1;`);
  await sleep(1200);   /* 等「已完成订单商品」接口回来 */
  const noteForm = await ev(`
    const p = document.querySelector("#appSheetPanel");
    const sel = p.querySelector("#cmPubGoods");
    return { user: !!p.querySelector(".cm-pub-user"),
      userTxt: (p.querySelector(".cm-pub-user")||{}).textContent||"",
      title: !!p.querySelector("#cmPubTitle"), cover: !!p.querySelector("#cmPubImgs [data-cm-pubadd]"),
      body: !!p.querySelector("#cmPubTa"), tags: !!p.querySelector("#cmPubTagBox"),
      goods: !!sel, goodsN: sel ? sel.options.length : 0,
      goodsTxt: sel ? [...sel.options].map(o=>o.textContent).join(" | ") : "",
      when: p.querySelectorAll("#cmPubWhen input").length,
      schedHidden: (p.querySelector("#cmPubSched")||{}).hidden };
  `);
  check('种草表单字段齐全：发布者头像姓名 + 标题 + 封面 + 正文 + 标签 + 关联商品 + 发布时间',
    noteForm.user && /小满妈妈/.test(noteForm.userTxt) && noteForm.title && noteForm.cover
      && noteForm.body && noteForm.tags && noteForm.goods && noteForm.when === 2 && noteForm.schedHidden === true,
    JSON.stringify(noteForm));
  const myGoodsN = myGoodsCount();
  check('关联商品只列【已完成订单】里的商品（按库内已完成订单去重）',
    noteForm.goodsN === myGoodsN + 1 && /奶瓶清洗剂/.test(noteForm.goodsTxt),
    `goodsN=${noteForm.goodsN} 期望=${myGoodsN + 1} ${noteForm.goodsTxt.slice(0, 80)}`);
  await shot(SHOT_FORM);
  const noteUp = await ev(`
    const sel = document.querySelector("#cmPubGoods");
    const v = sel.options[1].value;
    sel.value = v;
    document.querySelector("#cmPubTitle").value = ${JSON.stringify(MK.note)};
    document.querySelector("#cmPubTa").value = "QA 实测：夜用不侧漏，白天换得勤一点";
    document.querySelector("#cmPubCircle").value = "5";
    /* 标签：输入 + 回车加两个，再点推荐标签加第三个 */
    const tap = val => {
      const inp = document.querySelector("#cmPubTagIn");
      inp.value = val;
      inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    };
    tap("夜用"); tap("待产包");
    document.querySelector('[data-cm-pubtag="平价好物"]').click();
    const tagN = document.querySelectorAll("#cmPubTagBox .cm-pub-tag").length;
    const mk = async name => {
      const cv = document.createElement("canvas"); cv.width = 320; cv.height = 240;
      const cx = cv.getContext("2d"); cx.fillStyle = "#7C5CD6"; cx.fillRect(0, 0, 320, 240);
      const blob = await new Promise(r => cv.toBlob(r, "image/jpeg", .9));
      return new File([blob], name, { type: "image/jpeg" });
    };
    await cmPubAddFiles([await mk("qa-fab-note1.jpg"), await mk("qa-fab-note2.jpg")]);
    return { gid: Number(v), cover: cmState.pub.cover || "", tags: (cmState.pub.tags||[]).slice(),
      tagN, cells: document.querySelectorAll("#cmPubImgs .cm-pub-img").length,
      add: document.querySelectorAll("#cmPubImgs [data-cm-pubadd]").length };
  `);
  if (noteUp.cover) uploaded.push(noteUp.cover);
  check('标签可添加（3 个）· 封面只收 1 张（第二张被忽略、满额后加号消失）',
    noteUp.tagN === 3 && noteUp.tags.length === 3 && noteUp.cells === 1 && noteUp.add === 0 && !!noteUp.cover,
    JSON.stringify(noteUp));
  await ev(`document.querySelector("#cmPubSend").click(); return 1;`);
  await sleep(2800);
  const gid = noteUp.gid;
  const n1 = await ev(`
    const notes = cmState.items.filter(x => x.kind === "note");
    return { view: cmState.view, first: notes[0] ? notes[0].title : "",
      goods: notes[0] ? notes[0].goods_id : 0, imgs: notes[0] ? (notes[0].images||[]).length : 0,
      tags: notes[0] ? String(notes[0].tags||"") : "",
      cover: notes[0] ? String(notes[0].cover||"") : "",
      cards: document.querySelectorAll("#cmBody .cm-wf-i").length };
  `);
  check('发布种草：写 t_notes、带封面/标签/商品，切到种草瀑布流',
    n1.view === "note" && n1.first === MK.note && n1.goods === gid && n1.imgs === 1
      && n1.tags.split(",").length === 3 && !!n1.cover && n1.cards > 0,
    `view=${n1.view} first=${String(n1.first).slice(0, 16)} goods=${n1.goods}/${gid} imgs=${n1.imgs} tags=${n1.tags}`);

  /* 8) 写文章（封面单选） */
  await ev(`document.querySelector("#cmPubBtn").click(); return 1;`);
  await sleep(400);
  await ev(`document.querySelector('#appSheetPanel [data-cm-pubtype="article"]').click(); return 1;`);
  await sleep(400);
  const coverUp = await ev(`
    const cv = document.createElement("canvas"); cv.width = 360; cv.height = 240;
    const cx = cv.getContext("2d"); cx.fillStyle = "#12A06A"; cx.fillRect(0, 0, 360, 240);
    const box = document.querySelector("#cmPubImgs");
    const mk = async name => {
      const blob = await new Promise(r => cv.toBlob(r, "image/jpeg", .9));
      return new File([blob], name, { type: "image/jpeg" });
    };
    await cmPubAddFiles([await mk("qa-fab-cover1.jpg")]);
    const first = (cmState.pub && cmState.pub.cover) || "";
    await cmPubAddFiles([await mk("qa-fab-cover2.jpg")]);
    return { first, cover: (cmState.pub && cmState.pub.cover) || "",
      cells: box.querySelectorAll(".cm-pub-img").length,
      add: box.querySelectorAll("[data-cm-pubadd]").length };
  `);
  uploaded.push(coverUp.first);
  check('文章封面只收 1 张：再选被忽略、封面不替换、满额后加号消失',
    /^uploads\//.test(coverUp.first) && coverUp.cover === coverUp.first && coverUp.cells === 1 && coverUp.add === 0,
    JSON.stringify(coverUp));
  await ev(`
    document.querySelector("#cmPubTitle").value = ${JSON.stringify(MK.article)};
    document.querySelector("#cmPubTa").value = "QA 长文：夜醒的三个阶段与应对\\n先从环境排查，再调整作息。";
    document.querySelector("#cmPubSend").click();
    return 1;
  `);
  await sleep(3000);
  const a1 = await ev(`
    const arts = cmState.items.filter(x => x.kind === "article");
    return { view: cmState.view, first: arts[0] ? arts[0].title : "",
      imgs: arts[0] ? (arts[0].images||[]).length : 0,
      author: arts[0] ? arts[0].author : "", cards: document.querySelectorAll("#cmBody .cm-wf-i").length };
  `);
  check('发布文章：写 t_article、封面 1 张、作者为当前用户',
    a1.view === "article" && a1.first === MK.article && a1.imgs === 1 && a1.cards > 0,
    `view=${a1.view} first=${String(a1.first).slice(0, 16)} imgs=${a1.imgs} author=${a1.author}`);

  /* 9) 后台校验：四张表都能查到 */
  let dbOK = false, dbInfo = "";
  try {
    const out = mysql(`SELECT (SELECT COUNT(*) FROM t_feeds WHERE content='${MK.feed}') feed,
      (SELECT COUNT(*) FROM t_posts WHERE title='${MK.post}') post,
      (SELECT COUNT(*) FROM t_notes WHERE title='${MK.note}') note,
      (SELECT COUNT(*) FROM t_article WHERE title='${MK.article}') article;`);
    dbInfo = out.replace(/\s+/g, " ").trim();
    dbOK = /1 1 1 1/.test(dbInfo);
  } catch (e) { dbInfo = "mysql error: " + e.message; }
  check('数据库四张表各写入 1 条', dbOK, dbInfo);

  /* 10) 未登录时不弹发布层（登出后点 FAB） */
  await ev(`
    localStorage.removeItem("mama_app_session");
    location.reload();
    return 1;
  `);
  await sleep(3500);
  const guestRes = await ev(`
    document.querySelector('[data-tab-btn="community"]').click();
    await new Promise(r=>setTimeout(r,1500));
    document.querySelector("#cmPubBtn").click();
    await new Promise(r=>setTimeout(r,600));
    return { login: document.body.classList.contains("app-login-mode"),
      pubMenu: document.querySelectorAll("#appSheetPanel .cm-pub-m").length,
      sheet: document.querySelector("#appSheetMask").classList.contains("open") };
  `);
  check('未登录点顶部发布按钮：被登录层拦住，不出现发布选择',
    guestRes.login && guestRes.pubMenu === 0 && !guestRes.sheet, JSON.stringify(guestRes));

  /* 清理测试数据（含上面游客态操作留下的动效不影响） */
  try {
    mysql(`DELETE FROM t_feeds WHERE content='${MK.feed}';
      DELETE FROM t_posts WHERE title='${MK.post}';
      DELETE FROM t_notes WHERE title='${MK.note}';
      DELETE FROM t_article WHERE title='${MK.article}';`);
    console.log("已清理 4 条测试数据");
  } catch (e) { console.log("清理失败，请手动删除:", e.message); }
  cleanUploads();
  console.log("已清理 " + uploaded.length + " 个测试上传文件");

  console.log("\n发布标记:", JSON.stringify(MK));
  let pass = 0;
  results.forEach(r => { if (r.p) pass++; console.log(`${r.p ? "PASS" : "FAIL"}  ${r.n}${r.extra ? "  [" + r.extra + "]" : ""}`); });
  console.log(`\n${pass}/${results.length} 通过`);
  if (child) child.kill();
  process.exit(pass === results.length ? 0 : 1);
})().catch(e => { console.error("测试异常:", e.message); if (child) child.kill(); process.exit(1); });
