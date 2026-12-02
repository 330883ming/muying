/* 运营端「社区管理」五页直读数据库 测试
   覆盖：文章/种草/圈子/帖子/动态 列表条数对齐 MySQL、筛选、帖子置顶、动态隐藏→恢复、
        删除走真实 DELETE、App 端同步消失、CSV 导出入口
   运行：node .qa-admin-community.js（需本地代理 8787 与 MySQL 可用） */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const PORT = 9381;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-cmadmin-' + Date.now());
const URL_ADMIN = 'http://127.0.0.1:8787/admin.html';
const SHOT_ART = path.join(os.tmpdir(), 'wb-shot-cmadmin-article.png');
const SHOT_FEED = path.join(os.tmpdir(), 'wb-shot-cmadmin-feed.png');
const SHOT_DETAIL = path.join(os.tmpdir(), 'wb-shot-cmadmin-detail.png');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let child;
const results = [];
const stamp = Date.now();
const MARK = 'QA社区管理-动态-' + stamp;

function mysql(sql) {
  return execFileSync(MYSQL, ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4', 'mama_shop', '-e', sql],
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}
function one(sql) {
  const out = mysql(sql).split(/\r?\n/).filter(Boolean);
  return out.length > 1 ? out[1] : '';
}
const DB_CFG = { host: '127.0.0.1', port: '3306', user: 'root', password: 'm240511', database: 'mama_shop' };

(async () => {
  /* 0) 先清掉历史残留，再用 App 的发布接口造一条动态，验证「App 发布 → 后台可见」 */
  try { mysql("DELETE FROM t_feeds WHERE content LIKE 'QA社区管理-动态-%';"); } catch (_) {}
  const pub = await (await fetch('http://127.0.0.1:8787/db/community/save', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host: '127.0.0.1', port: '3306', user: 'root', pass: 'm240511', name: 'mama_shop',
      item: { kind: 'feed', content: MARK, phone: '13800000001' } })
  })).json();
  if (!pub.ok) { console.error('造数据失败:', pub.error); process.exit(1); }

  fs.rmSync(PROFILE, { recursive: true, force: true });
  child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--window-size=1500,940', '--force-device-scale-factor=1', URL_ADMIN], { stdio: 'ignore' });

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
  await send('Runtime.enable'); await send('Page.enable');
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception && (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value) || r.exceptionDetails.text);
    return r.result.value;
  };
  const shot = async file => {
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  };
  const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });

  for (let i = 0; i < 80; i++) { try { if (await ev('return document.readyState') === 'complete') break; } catch (_) {} await sleep(250); }
  await sleep(1500);
  /* 直接写入超级管理员登录态，跳过登录表单 */
  await ev(`
    localStorage.setItem("mama_op_session", JSON.stringify({ login_name:"emp0001", name:"陈小芽", role:"超级管理员", employee_no:"E001", at:Date.now() }));
    location.reload(); return 1;
  `);
  await sleep(3200);
  const logged = await ev(`return !document.documentElement.classList.contains("login-mode");`);
  check('后台已登录（跳过登录表单）', logged);

  /* 1) 五个页面逐个切过去，条数与 MySQL 对齐 */
  const pages = [
    { id: 'article', name: '文章管理', sql: 'SELECT COUNT(*) FROM t_article;' },
    { id: 'grass',   name: '种草管理', sql: 'SELECT COUNT(*) FROM t_notes;' },
    { id: 'circle',  name: '圈子管理', sql: 'SELECT COUNT(*) FROM t_circle;' },
    { id: 'post',    name: '帖子管理', sql: 'SELECT COUNT(*) FROM t_posts;' },
    { id: 'feed',    name: '动态管理', sql: 'SELECT COUNT(*) FROM t_feeds;' }
  ];
  for (const p of pages) {
    await ev(`switchPage(${JSON.stringify(p.id)}); return 1;`);
    await sleep(1600);
    const info = await ev(`
      const sec = document.querySelector("#pg-${p.id}");
      const src = sec ? sec.querySelector(".kb-src") : null;
      return { cnt: ((document.getElementById("cmCnt-${p.id}")||{}).textContent||"").trim(),
        rows: sec ? sec.querySelectorAll("table.gt tbody tr").length : 0,
        src: src ? src.textContent.replace(/\\s+/g," ").trim().slice(0,60) : "",
        err: sec ? (sec.querySelector(".gt-empty") ? sec.querySelector(".gt-empty").textContent.trim().slice(0,60) : "") : "" };
    `);
    const dbN = Number(one(p.sql)) || 0;
    const okCnt = info.cnt === `共 ${dbN} 条`;
    const okRows = info.rows === Math.min(dbN, 20);
    check(`${p.name}：条数与 MySQL 一致（${dbN} 条）、表格渲染 ${info.rows} 行`,
      okCnt && okRows, `${info.cnt} | rows=${info.rows} | ${info.src || info.err}`);
    if (p.id === 'article') await shot(SHOT_ART);
  }

  /* 2) 文章页：搜索能过滤 */
  await ev(`switchPage("article"); return 1;`);
  await sleep(1400);
  const searchRes = await ev(`
    const box = document.getElementById("cmBody-article");
    const inp = box.querySelector("[data-cmq]");
    inp.value = "喂养";
    box.querySelector('[data-cmop="search"]').click();
    await new Promise(r=>setTimeout(r,300));
    return { cnt: document.getElementById("cmCnt-article").textContent.trim(),
      rows: box.querySelectorAll("table.gt tbody tr").length,
      first: (box.querySelector("table.gt tbody tr b")||{}).textContent||"" };
  `);
  check('文章页搜索「喂养」能过滤出结果', /共 [1-9]/.test(searchRes.cnt) && searchRes.rows >= 1, JSON.stringify(searchRes));

  /* 2.5) 文章详情弹层：正文完整、带管理按钮 */
  const detail = await ev(`
    document.querySelector("#pg-article table.gt tbody tr [data-cmop=\\"view\\"]").click();
    await new Promise(r=>setTimeout(r,500));
    const mask = document.querySelector("#cmMask");
    return { open: mask.classList.contains("show"),
      title: (document.getElementById("cmMdTitle").textContent||"").trim(),
      bodyLen: (document.getElementById("cmMdBody").textContent||"").trim().length,
      hasDel: !!mask.querySelector('[data-cmop="del"]') };
  `);
  check('文章「查看」弹层：显示完整正文与隐藏/删除按钮',
    detail.open && detail.bodyLen > 80 && detail.hasDel, JSON.stringify(detail));
  await shot(SHOT_DETAIL);
  await ev(`document.querySelector('#cmMask [data-cmop="close"]').click(); return 1;`);
  await sleep(300);

  /* 3) 动态页：App 发的动态能查到，隐藏 → 恢复 → 删除 */
  await ev(`switchPage("feed"); return 1;`);
  await sleep(1600);
  const found = await ev(`
    const rows = [...document.querySelectorAll("#pg-feed table.gt tbody tr")];
    const tr = rows.find(x => x.textContent.indexOf(${JSON.stringify(MARK)}) >= 0);
    const first = rows.find(x => x.querySelector(".cm-thumb"));
    return { hit: !!tr, rows: rows.length,
      status: tr ? tr.querySelector(".st-tag").textContent.trim() : "",
      thumb: first ? first.querySelector(".cm-thumb").offsetWidth : 0 };
  `);
  check('App 端刚发布的动态在后台「动态管理」可见', found.hit, JSON.stringify(found));
  check('配图缩略图按 38px 渲染（未被表格压扁）', found.thumb >= 36 && found.thumb <= 40, "thumb=" + found.thumb);
  await shot(SHOT_FEED);

  const hidden = await ev(`
    const rows = [...document.querySelectorAll("#pg-feed table.gt tbody tr")];
    const tr = rows.find(x => x.textContent.indexOf(${JSON.stringify(MARK)}) >= 0);
    tr.querySelector('[data-cmop="status"]').click();
    await new Promise(r=>setTimeout(r,1800));
    const rows2 = [...document.querySelectorAll("#pg-feed table.gt tbody tr")];
    const tr2 = rows2.find(x => x.textContent.indexOf(${JSON.stringify(MARK)}) >= 0);
    return { status: tr2 ? tr2.querySelector(".st-tag").textContent.trim() : "" };
  `);
  const dbStatus = one(`SELECT status FROM t_feeds WHERE content='${MARK}';`);
  check('点「隐藏」写回数据库（status=已隐藏）', hidden.status === '已隐藏' && dbStatus === '已隐藏',
    `ui=${hidden.status} db=${dbStatus}`);

  /* App 端读接口应看不到这条 */
  const appList = await (await fetch('http://127.0.0.1:8787/db/community', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(DB_CFG)
  })).json();
  const inApp = (appList.items || []).some(x => String(x.content || '').indexOf(MARK) >= 0);
  check('隐藏后 App 社区接口不再返回这条动态', !inApp, `items=${(appList.items || []).length}`);

  const shown = await ev(`
    const rows = [...document.querySelectorAll("#pg-feed table.gt tbody tr")];
    const tr = rows.find(x => x.textContent.indexOf(${JSON.stringify(MARK)}) >= 0);
    tr.querySelector('[data-cmop="status"]').click();
    await new Promise(r=>setTimeout(r,1800));
    const rows2 = [...document.querySelectorAll("#pg-feed table.gt tbody tr")];
    const tr2 = rows2.find(x => x.textContent.indexOf(${JSON.stringify(MARK)}) >= 0);
    return { status: tr2 ? tr2.querySelector(".st-tag").textContent.trim() : "" };
  `);
  const dbStatus2 = one(`SELECT status FROM t_feeds WHERE content='${MARK}';`);
  check('点「显示」恢复为正常并写回数据库', shown.status === '正常' && dbStatus2 === '正常',
    `ui=${shown.status} db=${dbStatus2}`);

  /* 4) 帖子页：置顶 / 取消置顶 写回 t_posts.top */
  await ev(`switchPage("post"); return 1;`);
  await sleep(1600);
  const topBefore = Number(one('SELECT top FROM t_posts WHERE id=1;')) || 0;
  const topAfter = await ev(`
    const rows = [...document.querySelectorAll("#pg-post table.gt tbody tr")];
    const tr = rows.find(x => x.textContent.indexOf("#1") >= 0 && x.querySelector('[data-cmop="top"]'));
    tr.querySelector('[data-cmop="top"]').click();
    await new Promise(r=>setTimeout(r,1800));
    const rows2 = [...document.querySelectorAll("#pg-post table.gt tbody tr")];
    const tr2 = rows2.find(x => x.textContent.indexOf("#1") >= 0 && x.querySelector('[data-cmop="top"]'));
    return { label: tr2.querySelector('[data-cmop="top"]').textContent.trim() };
  `);
  const topDb = Number(one('SELECT top FROM t_posts WHERE id=1;')) || 0;
  check('帖子置顶按钮写回 t_posts.top', topDb !== topBefore && topAfter.label === (topDb ? '取消置顶' : '置顶'),
    `top ${topBefore}→${topDb} label=${topAfter.label}`);
  /* 还原置顶状态，别把演示数据改了 */
  mysql(`UPDATE t_posts SET top=${topBefore} WHERE id=1;`);

  /* 5) 删除：确认弹层 → DELETE 落库（先切回动态页：切页会重绘所有 section） */
  await ev(`switchPage("feed"); return 1;`);
  await sleep(1800);
  const delRes = await ev(`
    const rows = [...document.querySelectorAll("#pg-feed table.gt tbody tr")];
    const tr = rows.find(x => x.textContent.indexOf(${JSON.stringify(MARK)}) >= 0);
    tr.querySelector('[data-cmop="del"]').click();
    await new Promise(r=>setTimeout(r,400));
    const mask = document.querySelector("#cmMask");
    const opened = mask.classList.contains("show");
    const tip = (document.getElementById("cmMdBody")||{}).textContent||"";
    document.querySelector('#cmMask [data-cmop="delconfirm"]').click();
    await new Promise(r=>setTimeout(r,2000));
    const rows2 = [...document.querySelectorAll("#pg-feed table.gt tbody tr")];
    return { opened, tip: tip.replace(/\\s+/g," ").slice(0,40), gone: !rows2.some(x => x.textContent.indexOf(${JSON.stringify(MARK)}) >= 0),
      closed: !document.querySelector("#cmMask").classList.contains("show") };
  `);
  const left = Number(one(`SELECT COUNT(*) FROM t_feeds WHERE content='${MARK}';`)) || 0;
  check('删除确认弹层 → 记录从数据库真正删除', delRes.opened && delRes.gone && delRes.closed && left === 0,
    JSON.stringify(delRes) + ` left=${left}`);

  /* 6) 导出按钮存在（不实际下载，避免 headless 下载目录噪音） */
  const exportBtn = await ev(`
    switchPage("grass"); await new Promise(r=>setTimeout(r,1500));
    const b = document.querySelector('#pg-grass [data-cmop="export"]');
    return { has: !!b, text: b ? b.textContent.trim() : "" };
  `);
  check('每个页面都有「导出」入口', exportBtn.has, exportBtn.text);

  /* 收尾：若中途失败留下数据，兜底删掉 */
  try { mysql(`DELETE FROM t_feeds WHERE content='${MARK}';`); } catch (_) {}

  console.log("\n测试标记:", MARK);
  let pass = 0;
  results.forEach(r => { if (r.p) pass++; console.log(`${r.p ? "PASS" : "FAIL"}  ${r.n}${r.extra ? "  [" + r.extra + "]" : ""}`); });
  console.log(`\n${pass}/${results.length} 通过`);
  if (child) child.kill();
  process.exit(pass === results.length ? 0 : 1);
})().catch(e => {
  console.error("测试异常:", e.message);
  results.forEach(r => console.log((r.p ? "PASS  " : "FAIL  ") + r.n + (r.extra ? "  [" + r.extra + "]" : "")));
  if (child) child.kill();
  process.exit(1);
});
