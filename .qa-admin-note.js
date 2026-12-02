/* 运营端「种草管理」字段对齐 App 端 测试
   覆盖：封面 / 标签 / 关联商品 / 作者头像+姓名 / 发布时间 / 待发布状态与筛选、详情弹层、
        定时到点自动转「已发布」并出现在 App 种草列表
   运行：node .qa-admin-note.js（需本地代理 8787 与 MySQL 可用） */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const PORT = 9383;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-noteadmin-' + Date.now());
const URL_ADMIN = 'http://127.0.0.1:8787/admin.html';
const SHOT_LIST = path.join(os.tmpdir(), 'wb-shot-noteadmin-list.png');
const SHOT_DETAIL = path.join(os.tmpdir(), 'wb-shot-noteadmin-detail.png');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const stamp = Date.now();
const MARK_NOW = 'QA种草-立即-' + stamp;
const MARK_LATER = 'QA种草-定时-' + stamp;
let child;
const results = [];
const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });
const DB = { host: '127.0.0.1', port: '3306', user: 'root', pass: 'm240511', name: 'mama_shop' };

function mysql(sql) {
  return execFileSync(MYSQL, ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4', 'mama_shop', '-e', sql],
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}
function one(sql) {
  const out = mysql(sql).split(/\r?\n/).filter(Boolean);
  return out.length > 1 ? out[1] : '';
}
const saveNote = item => fetch('http://127.0.0.1:8787/db/community/save', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(Object.assign({}, DB, { item: Object.assign({ kind: 'note', phone: '13800000001' }, item) }))
}).then(r => r.json());

(async () => {
  try { mysql(`DELETE FROM t_notes WHERE title LIKE 'QA种草-%';`); } catch (_) {}

  /* 两条数据：立即发布 / 10 分钟后定时（3 个标签 + 封面 + 关联已购商品） */
  const at = new Date(Date.now() + 10 * 60 * 1000);
  const pad = n => String(n).padStart(2, '0');
  const atStr = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const r1 = await saveNote({ title: MARK_NOW, content: '立即发布正文：夜用一周实测不侧漏。',
    cover: 'assets/goods/diaper.png', images: ['assets/goods/diaper.png'],
    tags: ['夜用', '待产包', '平价好物'], goods_id: 20, circle_id: 2, publish_mode: 'now' });
  const r2 = await saveNote({ title: MARK_LATER, content: '定时发布正文：辅食机实测。',
    cover: 'assets/goods/food.png', images: ['assets/goods/food.png'],
    tags: ['辅食'], goods_id: 17, circle_id: 0, publish_mode: 'schedule', publish_at: atStr });
  check('接口写入两条种草（立即 / 定时）', r1.ok && r2.ok, JSON.stringify({ a: r1.error || r1.id, b: r2.error || r2.id }));
  if (!r1.ok || !r2.ok) { console.error('造数据失败'); process.exit(1); }
  await sleep(600);
  const dbRow = mysql(`SELECT status, tags, cover, publish_at FROM t_notes WHERE title='${MARK_LATER}';`)
    .split(/\r?\n/)[1] || '';
  check('定时那条落库为「待发布」且带发布时间与标签', /待发布/.test(dbRow) && /辅食/.test(dbRow), dbRow.trim());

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
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value)) || r.exceptionDetails.text);
    return r.result.value;
  };
  const shot = async file => {
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  };

  for (let i = 0; i < 80; i++) { try { if (await ev('return document.readyState') === 'complete') break; } catch (_) {} await sleep(250); }
  await sleep(1200);
  await ev(`
    localStorage.setItem("mama_op_session", JSON.stringify({ login_name:"emp0001", name:"陈小芽", role:"超级管理员", employee_no:"E001", at:Date.now() }));
    location.reload(); return 1;
  `);
  await sleep(3200);
  check('后台已登录', await ev(`return !document.documentElement.classList.contains("login-mode");`));

  /* 进入种草管理 */
  await ev(`
    const nav = [...document.querySelectorAll("[data-page]")].find(x => x.dataset.page === "grass");
    if (nav) nav.click();
    return 1;
  `);
  await sleep(2500);
  const head = await ev(`return [...document.querySelectorAll("#pg-grass table.gt thead th")].map(x=>x.textContent.trim()).join(",");`);
  check('表头含 封面 / 标签 / 关联商品 / 作者 / 发布时间',
    ["封面", "标签", "关联商品", "作者", "发布时间"].every(h => head.indexOf(h) >= 0), head);

  const list = await ev(`
    const rows = [...document.querySelectorAll("#pg-grass table.gt tbody tr")];
    const pick = t => { const tr = rows.find(x => x.textContent.indexOf(t) >= 0); if(!tr) return null;
      return { text: tr.textContent.replace(/\\s+/g," ").trim(),
        ava: !!tr.querySelector(".cm-ava"), author: (tr.querySelector(".cm-user b")||{}).textContent||"",
        phone: (tr.querySelector(".cm-user small")||{}).textContent||"",
        tags: [...tr.querySelectorAll(".cm-taglist i")].map(x=>x.textContent),
        status: (tr.querySelector(".st-tag")||{}).textContent||"",
        when: (tr.querySelector(".cm-when")||{}).textContent||"",
        thumb: !!tr.querySelector(".cm-thumb img") }; };
    return { total: rows.length, now: pick(${JSON.stringify(MARK_NOW)}), later: pick(${JSON.stringify(MARK_LATER)}),
      cnt: (document.querySelector("#cmCnt-grass")||{}).textContent||"" };
  `);
  check('立即发布的行：头像 + 姓名 + 手机号 + 3 个标签 + 封面缩略图',
    !!list.now && list.now.ava && list.now.author === '小满妈妈' && /138/.test(list.now.phone)
      && list.now.tags.length === 3 && list.now.thumb, JSON.stringify(list.now));
  check('定时发布的行：状态「待发布」，发布时间列显示定时',
    !!list.later && list.later.status === '待发布' && /定时/.test(list.later.when), JSON.stringify(list.later));
  await shot(SHOT_LIST);

  /* 状态筛选「待发布」只剩定时那条 */
  const filtered = await ev(`
    const sel = document.querySelector("#pg-grass [data-cmstatus]");
    sel.value = "待发布";
    document.querySelector('#pg-grass [data-cmop="search"]').click();
    await new Promise(r=>setTimeout(r,500));
    const rows = [...document.querySelectorAll("#pg-grass table.gt tbody tr")];
    return { n: rows.length, txt: rows.map(x=>x.textContent).join(" "), cnt: (document.querySelector("#cmCnt-grass")||{}).textContent||"" };
  `);
  check('状态筛选「待发布」只留下定时内容',
    filtered.n === 1 && filtered.txt.indexOf(MARK_LATER) >= 0 && filtered.txt.indexOf(MARK_NOW) < 0,
    JSON.stringify(filtered));

  /* 详情弹层：作者卡 + 标签 + 发布时间 */
  const detail = await ev(`
    document.querySelector('#pg-grass [data-cmop="reset"]').click();
    await new Promise(r=>setTimeout(r,400));
    const rows = [...document.querySelectorAll("#pg-grass table.gt tbody tr")];
    const tr = rows.find(x => x.textContent.indexOf(${JSON.stringify(MARK_NOW)}) >= 0);
    tr.querySelector('[data-cmop="view"]').click();
    await new Promise(r=>setTimeout(r,500));
    const body = document.querySelector("#cmMdBody");
    return { open: document.querySelector("#cmMask").classList.contains("show"),
      author: !!body.querySelector(".cm-author .cm-ava"),
      meta: [...body.querySelectorAll(".cm-meta span")].map(x=>x.textContent).join(" | "),
      cover: !!body.querySelector(".cm-imgs img"),
      text: body.textContent.replace(/\\s+/g," ").slice(0,120) };
  `);
  check('详情弹层：作者头像卡 + 标签 + 发布时间 + 封面图',
    detail.open && detail.author && /标签：#夜用/.test(detail.meta) && /发布/.test(detail.meta) && detail.cover,
    detail.meta);
  await shot(SHOT_DETAIL);
  await ev(`document.querySelector('#cmMdFoot [data-cmop="close"]').click(); return 1;`);

  /* 到点自动发布：把 publish_at 改到过去 → App 接口可读、后台状态转已发布 */
  mysql(`UPDATE t_notes SET publish_at = NOW() - INTERVAL 2 MINUTE WHERE title = '${MARK_LATER}';`);
  const app = await (await fetch('http://127.0.0.1:8787/db/community', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host: '127.0.0.1', port: '3306', user: 'root', password: 'm240511', database: 'mama_shop' })
  })).json();
  const hit = (app.items || []).find(x => x.kind === 'note' && x.title === MARK_LATER);
  check('到点后 App 种草列表可见，且带标签与封面',
    !!hit && String(hit.tags || '') === '辅食' && !!hit.cover, hit ? `tags=${hit.tags} cover=${hit.cover}` : 'not found');
  const st = one(`SELECT status FROM t_notes WHERE title='${MARK_LATER}';`);
  check('到点后库里状态自动转为「已发布」', st.trim() === '已发布', st.trim());

  /* 清理 */
  try { mysql(`DELETE FROM t_notes WHERE title IN ('${MARK_NOW}','${MARK_LATER}');`); } catch (_) {}
  const left = one('SELECT COUNT(*) FROM t_notes;');
  const cnt = mysql('SELECT COUNT(*) FROM t_notes;').split(/\r?\n/)[1] || '';
  results.forEach(r => console.log(`${r.p ? 'PASS' : 'FAIL'}  ${r.n}${r.extra ? '  [' + r.extra + ']' : ''}`));
  const ok = results.filter(r => r.p).length;
  console.log(`\n${ok}/${results.length} 通过`);
  console.log('剩余种草条数:', cnt.trim());
  ws.close(); if (child) child.kill();
  process.exit(ok === results.length ? 0 : 1);
})().catch(e => {
  console.error('测试异常:', e.message);
  results.forEach(r => console.log(`${r.p ? 'PASS' : 'FAIL'}  ${r.n}`));
  if (child) child.kill();
  process.exit(1);
});
