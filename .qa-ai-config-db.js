/* 运营端「系统设置 → AI 配置 → AI 导购」落库测试
   覆盖：t_ai_config 表结构（字段与页面 9 项一一对应）、六场景种子数据、
        打开后台从库回读、改库后「从数据库重读」、表单保存写库（version/saved_by）、
        清掉 localStorage 后仍以库为准、校验不通过不落库、恢复默认回写库
   运行：node .qa-ai-config-db.js（需本地代理 8787 与 MySQL 可用） */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const PORT = 9387;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-aicfg-' + Date.now());
const URL_ADMIN = 'http://127.0.0.1:8787/admin.html';
const SHOT = path.join(os.tmpdir(), 'wb-shot-aicfg.png');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const stamp = String(Date.now()).slice(-6);
let child;
const results = [];
const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });
const DB = { host: '127.0.0.1', port: '3306', user: 'root', password: 'm240511', database: 'mama_shop' };
const DEF_GREETING = '你好呀～我是小芽，你的专属母婴导购。想给宝贝挑点什么？告诉我月龄和预算，我帮你选。';

function mysql(sql) {
  return execFileSync(MYSQL, ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4', 'mama_shop', '-e', sql],
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}
const apiRead = scene => fetch('http://127.0.0.1:8787/db/ai/config', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(Object.assign({}, DB, scene ? { scene } : {}))
}).then(r => r.json());
const apiSave = row => fetch('http://127.0.0.1:8787/db/ai/config/save', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(Object.assign({}, DB, row))
}).then(r => r.json());

(async () => {
  /* ---------- 1. 表结构（只看库，不依赖浏览器） ---------- */
  const cols = mysql("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_ai_config' ORDER BY ORDINAL_POSITION;")
    .split(/\r?\n/).map(s => s.trim()).filter(s => s && s !== 'COLUMN_NAME');
  const need = ['scene', 'scene_name', 'avatar', 'name', 'greeting', 'quick', 'system_prompt',
    'fallback', 'model', 'route_words', 'data_tables', 'status', 'version', 'saved_by', 'created_at', 'updated_at'];
  check('t_ai_config 已建表', cols.length >= need.length, cols.length + ' 列');
  check('页面 9 个字段在表里都有对应列', need.every(c => cols.includes(c)), need.filter(c => !cols.includes(c)).join(',') || '齐备');
  const uni = mysql("SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_ai_config' AND COLUMN_NAME='scene' AND NON_UNIQUE=0;")
    .split(/\r?\n/).filter(Boolean)[1];
  check('scene 唯一键（一个场景一行）', Number(uni) === 1, uni);

  /* ---------- 2. 种子数据：七个场景各一行 ---------- */
  let all = await apiRead();
  check('接口能读出七个场景', all.ok && all.total === 7, JSON.stringify({ ok: all.ok, total: all.total }));
  const scenes = (all.rows || []).map(r => r.scene).join('/');
  check('场景顺序与后台侧栏一致', scenes === 'guide/service/skin/match/baby/writer/audit', scenes);
  const g0 = (all.rows || [])[0] || {};
  check('导购行字段完整（名称/开场白/模型/数据表）',
    g0.name === '小芽 AI 导购' && g0.model === 'deepseek' && (g0.tables || []).join() === 't_goods',
    JSON.stringify({ name: g0.name, model: g0.model, tables: g0.tables }));
  check('多行快捷提示语按原样存储（换行保留）', /^推荐几款纸尿裤\n/.test(g0.quick || ''), JSON.stringify(g0.quick));

  /* 把导购开场白改成能识别的标记，稍后验证「库 → 页面」 */
  const MARK_DB = 'QA库里的开场白-' + stamp;
  const saveDb = await apiSave(Object.assign({}, {
    scene: 'guide', avatar: g0.avatar, name: g0.name, greeting: MARK_DB, quick: g0.quick,
    system: g0.system, fallback: g0.fallback, model: g0.model,
    routeWords: g0.routeWords, tables: g0.tables, savedBy: 'QA脚本'
  }));
  check('直接改库成功并返回新版本', saveDb.ok && saveDb.version > g0.version, JSON.stringify(saveDb));
  const verAfterDb = saveDb.version;

  /* ---------- 3. 浏览器：后台读库 ---------- */
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--window-size=1500,940', '--force-device-scale-factor=1',
    'http://127.0.0.1:8787/health'], { stdio: 'ignore' });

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
  const waitFor = async (expr, ms) => {
    const t0 = Date.now();
    while (Date.now() - t0 < (ms || 12000)) {
      try { if (await ev(`return (${expr})`)) return true; } catch (_) {}
      await sleep(200);
    }
    return false;
  };

  for (let i = 0; i < 80; i++) { try { if (await ev('return document.readyState') === 'complete') break; } catch (_) {} await sleep(250); }
  await sleep(1000);

  /* 先在同源空白页写好「已迁移」标记与登录态，再进后台：
     否则后台首次打开会自动把浏览器默认值迁进库，覆盖刚写入的标记 */
  await ev(`
    localStorage.setItem("mama_ai_db_v1", "1");
    localStorage.setItem("mama_op_session", JSON.stringify({ login_name:"emp0001", name:"陈小芽", role:"超级管理员", employee_no:"E001", at:Date.now() }));
    return 1;`);
  await send('Page.navigate', { url: URL_ADMIN });
  await sleep(1200);
  for (let i = 0; i < 80; i++) { try { if (await ev('return document.readyState') === 'complete' && await ev('return typeof renderSettings === "function"')) break; } catch (_) {} await sleep(250); }
  await sleep(600);
  await ev(`state.page="settings"; state.setTab="ai"; state.ai.scene="guide"; renderMenu(); renderPages(); renderCrumb(); return 1;`);
  const loaded = await waitFor('state.ai.db && state.ai.db.loaded === true', 12000);
  check('打开 AI 配置后从 t_ai_config 回读成功', loaded);

  const view = await ev(`
    const v = id => (($(id)||{}).value || "");
    return { name:v("#aiName"), greeting:v("#aiGreeting"), quick:v("#aiQuick"), system:v("#aiSystem"),
      fallback:v("#aiFallback"), route:v("#aiRouteWords"), model:v("#aiModel"),
      badge:(($("#aiDbBadge")||{}).textContent||"").trim(),
      tables: (state.ai.data.guide.tables||[]).join(","),
      pool: aiTablePool(),
      foot: ((document.querySelector("#settingsBody .lc-foot .lc-tip")||{}).textContent||"") };`);
  check('页面显示的是库里那份开场白（不是代码默认值）', view.greeting === MARK_DB, view.greeting);
  check('名称 / 模型 / 数据表也来自库', view.name === '小芽 AI 导购' && view.model === 'deepseek' && view.tables === 't_goods',
    JSON.stringify({ name: view.name, model: view.model, tables: view.tables }));
  check('顶部徽标显示已落库与版本号', /已落库/.test(view.badge) && new RegExp('v' + verAfterDb).test(view.badge), view.badge);
  check('数据依赖候选里不出现配置表自身', view.pool.indexOf('t_ai_config') < 0, view.pool.length + ' 张');
  check('底栏说明写明写入 t_ai_config', /t_ai_config/.test(view.foot), view.foot.slice(0, 30));

  /* ---------- 4. 改库 → 「从数据库重读」按钮 ---------- */
  const MARK_READ = 'QA重读后的开场白-' + stamp;
  const r1 = await apiSave(Object.assign({}, {
    scene: 'guide', avatar: g0.avatar, name: g0.name, greeting: MARK_READ, quick: g0.quick,
    system: g0.system, fallback: g0.fallback, model: g0.model,
    routeWords: g0.routeWords, tables: g0.tables, savedBy: 'QA脚本'
  }));
  await ev(`document.querySelector('[data-aop="reloaddb"]').click(); return 1;`);
  const reRead = await waitFor(`(($("#aiGreeting")||{}).value||"") === ${JSON.stringify(MARK_READ)}`, 12000);
  check('点「从数据库重读」把库里的新值刷进表单', reRead && r1.ok, 'v' + r1.version);

  /* ---------- 5. 表单编辑 → 保存 → 落库 ---------- */
  const MARK_UI = 'QA后台保存的开场白-' + stamp;
  await ev(`
    const g = $("#aiGreeting"); g.value = ${JSON.stringify(MARK_UI)};
    g.dispatchEvent(new Event("input", { bubbles:true }));
    document.querySelector('[data-aop="save"]').click(); return 1;`);
  let dbNow = null;
  for (let i = 0; i < 40; i++) {
    dbNow = (await apiRead('guide')).rows[0];
    if (dbNow.greeting === MARK_UI) break;
    await sleep(300);
  }
  check('保存后开场白写入数据库', dbNow && dbNow.greeting === MARK_UI, dbNow && dbNow.greeting);
  check('保存后 version 递增', dbNow && dbNow.version > r1.version, (dbNow && dbNow.version) + ' > ' + r1.version);
  check('保存人记下当前登录人', dbNow && dbNow.saved_by === '陈小芽', dbNow && dbNow.saved_by);
  const appCfg = await ev(`
    const p = JSON.parse(localStorage.getItem("mama_ai_config")||"null");
    return { greeting: p && p.guide && p.guide.greeting, tables: p && p.guide && p.guide.tables, hasData: !!(p && p.data && p.data.guide) };`);
  check('同时写给 App 的配置包也更新了', appCfg.greeting === MARK_UI && (appCfg.tables || []).join() === 't_goods', JSON.stringify(appCfg));
  const badge2 = await ev(`return (($("#aiDbBadge")||{}).textContent||"").trim();`);
  check('徽标版本号跟着保存更新', new RegExp('v' + (dbNow && dbNow.version)).test(badge2), badge2);
  await shot(SHOT);

  /* ---------- 6. 清掉 localStorage 再打开：仍以库为准 ---------- */
  await ev(`localStorage.removeItem("mama_ai_config"); location.reload(); return 1;`);
  await sleep(2600);
  await ev(`state.page="settings"; state.setTab="ai"; state.ai.scene="guide"; renderMenu(); renderPages(); renderCrumb(); return 1;`);
  await waitFor('state.ai.db && state.ai.db.loaded === true', 15000);
  const afterReload = await ev(`return (($("#aiGreeting")||{}).value||"");`);
  check('清空本地缓存后重新打开，配置来自数据库', afterReload === MARK_UI, afterReload);

  /* ---------- 7. 校验不通过时不落库 ---------- */
  const before = (await apiRead('guide')).rows[0].version;
  await ev(`
    const n = $("#aiName"); n.value = "";
    n.dispatchEvent(new Event("input", { bubbles:true }));
    document.querySelector('[data-aop="save"]').click(); return 1;`);
  await sleep(1200);
  const after = (await apiRead('guide')).rows[0];
  check('名称为空被拦下，数据库版本不变', after.version === before && after.name === '小芽 AI 导购', after.version + ' / ' + after.name);
  const marked = await ev(`return !!document.querySelector("#settingsBody .lc-item.bad");`);
  check('校验失败时对应字段标红', marked === true);

  /* ---------- 8. 恢复默认 → 回写数据库 ---------- */
  await ev(`document.querySelector('[data-aop="reset"]').click(); return 1;`);
  let def = null;
  for (let i = 0; i < 40; i++) {
    def = (await apiRead('guide')).rows[0];
    if (def.greeting === DEF_GREETING) break;
    await sleep(300);
  }
  check('恢复默认后库里的开场白回到默认值', def && def.greeting === DEF_GREETING, def && def.greeting);
  check('恢复默认后数据依赖回到 t_goods', def && (def.tables || []).join() === 't_goods', def && (def.tables || []).join());

  /* 与代码里的默认配置逐字段对齐，确认恢复默认不是只改了一两个字段 */
  const diff = await ev(`
    const d = aiSceneDefault("guide"), f = state.ai.data.guide;
    const out = [];
    ["avatar","name","greeting","quick","system","fallback","model","routeWords"].forEach(k=>{
      if(String(d[k]||"") !== String(f[k]||"")) out.push(k);
    });
    if((d.tables||[]).join() !== (f.tables||[]).join()) out.push("tables");
    return out;`);
  check('恢复默认后表单与默认配置完全一致', Array.isArray(diff) && diff.length === 0, JSON.stringify(diff));

  /* ---------- 汇总 ---------- */
  const pass = results.filter(r => r.p).length;
  console.log('');
  results.forEach((r, i) => console.log(`${r.p ? 'PASS' : 'FAIL'} ${String(i + 1).padStart(2)}. ${r.n}${r.p ? '' : '  → ' + r.extra}`));
  console.log(`\n${pass}/${results.length} passed`);
  try { ws.close(); } catch (_) {}
  try { child.kill(); } catch (_) {}
  process.exit(pass === results.length ? 0 : 1);
})().catch(e => {
  console.error('测试异常：', e && e.message);
  results.forEach((r, i) => console.log(`${r.p ? 'PASS' : 'FAIL'} ${String(i + 1).padStart(2)}. ${r.n}`));
  try { child && child.kill(); } catch (_) {}
  process.exit(1);
});
