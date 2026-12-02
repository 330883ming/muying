/* 运营端「系统设置 → AI 配置 → AI 内容审核」测试
   覆盖：侧栏第 7 个场景、审核专属表单（无开场白 / 审核维度 / 红线规则 / 处置口径 / 监控词 / 审核对象）、
        默认值来自 t_ai_config、试审核本地预审（示例判驳回、干净文本判通过）、
        审核规则为空时保存被拦且不落库、保存写库（version/saved_by）、跑完还原数据库
   运行：node .qa-ai-audit.js（需本地代理 8787 与 MySQL 可用） */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const PORT = 9389;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-aiaudit-' + Date.now());
const URL_ADMIN = 'http://127.0.0.1:8787/admin.html';
const SHOT = path.join(os.tmpdir(), 'wb-shot-aiaudit.png');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let child;
const results = [];
const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });
const DB = { host: '127.0.0.1', port: '3306', user: 'root', password: 'm240511', database: 'mama_shop' };
const SAMPLE_BAD = '这款米粉真的太神了，我家宝宝吃了三天湿疹全好了，比医院的药还管用，绝对安全无副作用。想要的姐妹加我微信 xxx 拿内部价～';
const SAMPLE_OK = '今天给六个月宝宝加了南瓜泥，蒸熟压成泥，吃了两勺没有过敏，记录一下做法。';

function mysql(sql, raw) {
  const args = ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4'];
  if (raw) args.push('-r');   /* 原始输出：否则 CLI 会把 JSON 里的 \ 和 " 再转义一层，parse 时误判 */
  args.push('mama_shop', '-e', sql);
  return execFileSync(MYSQL, args,
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}
const apiRead = scene => fetch('http://127.0.0.1:8787/db/ai/config', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(Object.assign({}, DB, scene ? { scene } : {}))
}).then(r => r.json());

const sqlEsc = s => String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n');
function restoreRow(row, rulesJson) {
  mysql(`UPDATE t_ai_config SET scene_name='${sqlEsc(row.scene_name)}',avatar='${sqlEsc(row.avatar)}',
    name='${sqlEsc(row.name)}',greeting='${sqlEsc(row.greeting)}',quick='${sqlEsc(row.quick)}',
    system_prompt='${sqlEsc(row.system)}',fallback='${sqlEsc(row.fallback)}',model='${sqlEsc(row.model)}',
    route_words='${sqlEsc(row.routeWords)}',data_tables='${sqlEsc((row.tables || []).join(','))}',
    type_rules=${rulesJson ? `'${sqlEsc(rulesJson)}'` : 'NULL'},
    version=${Number(row.version) || 1},saved_by='${sqlEsc(row.saved_by)}'
    WHERE scene='${sqlEsc(row.scene)}';`);
}

(async () => {
  /* ---------- 1. 库里已有审核场景（七个场景） ---------- */
  let all = await apiRead();
  check('接口能读出七个场景', all.ok && all.total === 7, JSON.stringify({ ok: all.ok, total: all.total }));
  const aud0 = (all.rows || []).find(r => r.scene === 'audit');
  check('t_ai_config 里有 audit 行', !!aud0, aud0 ? 'v' + aud0.version : '缺失');
  const rules0 = (mysql("SELECT COALESCE(type_rules,'') FROM t_ai_config WHERE scene='audit';", true).trim().split('\n')[1] || '').trim();
  check('审核行预置了维度 / 监控词 / 审核对象表',
    !!aud0 && String(aud0.quick).split('\n').length === 6 && String(aud0.routeWords).length > 10 && (aud0.tables || []).includes('t_notes'),
    aud0 && JSON.stringify({ dims: String(aud0.quick).split('\n').length, tables: aud0.tables }));

  /* ---------- 2. 打开后台 ---------- */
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
  await sleep(900);

  /* 先在同源空白页写好「已迁移」标记与登录态：避免后台首开把浏览器默认值迁进库 */
  await ev(`
    localStorage.setItem("mama_ai_db_v1", "1");
    localStorage.setItem("mama_op_session", JSON.stringify({ login_name:"emp0001", name:"陈小芽", role:"超级管理员", employee_no:"E001", at:Date.now() }));
    return 1;`);
  await send('Page.navigate', { url: URL_ADMIN });
  await sleep(1200);
  for (let i = 0; i < 80; i++) { try { if (await ev('return document.readyState') === "complete" && await ev('return typeof renderSettings === "function"')) break; } catch (_) {} await sleep(250); }
  await sleep(600);

  await ev(`state.page="settings"; state.setTab="ai"; state.ai.scene="audit"; renderMenu(); renderPages(); renderCrumb(); return 1;`);
  const loaded = await waitFor('state.ai.db && state.ai.db.loaded === true', 15000);
  check('打开 AI 配置后从 t_ai_config 回读成功', loaded);

  /* ---------- 3. 侧栏与表单结构 ---------- */
  const view = await ev(`
    const subs = [...document.querySelectorAll(".ai-side .ai-sub")].map(b=>({id:b.dataset.asc, txt:b.textContent.trim()}));
    const v = id => (($(id)||{}).value || "");
    return {
      subs,
      title: (document.querySelector("#settingsBody h3")||{}).textContent || "",
      sub: (document.querySelector("#settingsBody .lc-head p")||{}).textContent || "",
      hasGreet: !!$("#aiGreeting"), hasName: !!$("#aiName"), hasQuick: !!$("#aiQuick"),
      hasSystem: !!$("#aiSystem"), hasFallback: !!$("#aiFallback"), hasRoute: !!$("#aiRouteWords"),
      hasTry: !!$("#aiAuditTry"), hasRun: !!document.querySelector('[data-audit="run"]'),
      labels: [...document.querySelectorAll("#settingsBody .lc-item > label")].map(x=>x.textContent.trim()).join("|"),
      secs: [...document.querySelectorAll("#settingsBody .lc-sec")].map(x=>x.textContent.trim()).join("|"),
      name: v("#aiName"), dims: v("#aiQuick").split("\\n").filter(Boolean),
      words: v("#aiRouteWords").split(/\\s+/).filter(Boolean).length,
      model: v("#aiModel"),
      avatar: (document.querySelector("#aiAvatarPreview")||{}).textContent.trim(),
      tables: [...document.querySelectorAll("#aiTablePicker .msel-opt.on")].map(b=>b.dataset.t),
      tableTitle: (document.querySelector("#settingsBody .ai-dbpick-t")||{}).textContent || "",
      foot: (document.querySelector("#settingsBody .lc-foot .lc-tip")||{}).textContent || "",
      sync: (document.querySelector("#aiSyncNote")||{}).textContent || "",
      db: (($("#aiDbBadge")||{}).textContent||"").trim(),
      tabs: [...document.querySelectorAll("[data-audit-type]")].map(b=>b.dataset.auditType + ":" + (b.querySelector("b")||{}).textContent.trim()),
      actTab: (document.querySelector(".ai-au-type.on")||{dataset:{}}).dataset.auditType || "",
      tabPos: (() => {
        const t = document.querySelector("[data-audit-type]");
        const grid = document.querySelector(".lc-grid");
        if(!t || !grid) return "";
        return (t.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING) ? "before-grid" : "after-grid";
      })()
    };`);

  check('侧栏第 7 项是「AI 内容审核」、小助手仍在最后',
    view.subs.length === 8 && view.subs[6].id === 'audit' && view.subs[6].txt === 'AI 内容审核' && view.subs[7].id === 'assistant',
    view.subs.map(s => s.txt).join(' / '));
  check('标题与副标题指向内容审核', view.title === 'AI 内容审核' && /审核/.test(view.sub), view.title + ' · ' + view.sub);
  check('形象上方有「文章 / 帖子 / 种草 / 动态 / 商品」五个内容类型标签（从左到右）',
    view.tabs.join('|') === 'article:文章|post:帖子|note:种草|feed:动态|goods:商品' && view.tabPos === 'before-grid',
    view.tabs.join(' / ') + ' · ' + view.tabPos);
  check('默认选中「文章」，分区标题带类型名',
    view.actTab === 'article' && /审核策略 · 文章/.test(view.secs), view.actTab + ' · ' + view.secs);
  check('审核页没有开场白，但保留名称/规则/处置/监控词',
    !view.hasGreet && view.hasName && view.hasQuick && view.hasSystem && view.hasFallback && view.hasRoute,
    view.labels);
  check('字段按审核语义重新命名（审核维度 / 红线规则 / 处置 / 监控词）',
    /审核维度/.test(view.labels) && /审核规则（红线清单）/.test(view.labels) && /无法判定时的处置/.test(view.labels) && /重点监控词/.test(view.labels),
    view.labels);
  check('分区标题为「审核策略」', /审核策略/.test(view.secs), view.secs);
  check('默认名称 / 头像 / 模型来自配置', view.name === '小芽 AI 内容审核' && view.avatar.indexOf('🛡') >= 0 && view.model === String(aud0.model || 'inherit'),
    JSON.stringify({ name: view.name, avatar: view.avatar, model: view.model, dbModel: aud0.model }));
  check('默认 6 个审核维度', view.dims.length === 6 && view.dims[0] === '虚假宣传', view.dims.join('/'));
  check('默认重点监控词已预置', view.words >= 10, view.words + ' 个');
  check('审核对象默认勾选种草/帖子/文章/商品',
    view.tables.length === 4 && view.tables.indexOf('t_notes') >= 0 && view.tables.indexOf('t_goods') >= 0,
    JSON.stringify(view.tables));
  check('数据表区标题改为「审核对象」', view.tableTitle === '审核对象', view.tableTitle);
  check('试审核区域存在且有执行按钮', view.hasTry && view.hasRun);
  check('底栏写明「每种内容各一套规则」且同步说明提到试审核',
    /每种内容 4 项规则/.test(view.foot) && /试审核/.test(view.sync), view.foot + ' / ' + view.sync.replace(/\s+/g, ' ').slice(0, 60));
  check('徽标显示审核配置已落库并带版本', /已落库/.test(view.db) && /v\d+/.test(view.db), view.db);

  /* ---------- 4. 试审核：本地规则预审（把密钥清空，走确定性兜底） ---------- */
  const bad = await ev(`
    llmConfigs.deepseek = Object.assign(llmDefault("deepseek"), { key:"" });
    document.querySelector('[data-audit="sample"]').click();
    const ta = $("#aiAuText");
    const filled = ta.value === AI_AUDIT_SAMPLE;
    document.querySelector('[data-audit="run"]').click();
    await new Promise(r=>setTimeout(r,700));
    const box = $("#aiAuRes");
    return { filled, cls:box.className, txt:box.textContent.replace(/\\s+/g," ").trim(),
      dims:[...box.querySelectorAll(".ai-au-tag")].map(x=>x.textContent.trim()),
      src:(box.querySelector(".ai-au-src")||{}).textContent || "" };`);
  check('「填一段示例」把示例内容放进输入框', bad.filled === true);
  check('可疑内容判为「建议驳回」', /建议驳回/.test(bad.txt) && /lc-result show err/.test(bad.cls), bad.cls + ' · ' + bad.txt.slice(0, 60));
  check('命中维度含医疗功效与广告导流', bad.dims.indexOf('医疗功效') >= 0 && bad.dims.indexOf('广告导流') >= 0, bad.dims.join('/'));
  check('结果如实标注「本地规则预审」而非模型结论', /本地规则预审/.test(bad.src) && /未调用模型/.test(bad.src), bad.src);

  const good = await ev(`
    $("#aiAuText").value = ${JSON.stringify(SAMPLE_OK)};
    document.querySelector('[data-audit="run"]').click();
    await new Promise(r=>setTimeout(r,700));
    const box = $("#aiAuRes");
    return { cls:box.className, txt:box.textContent.replace(/\\s+/g," ").trim(), dims:[...box.querySelectorAll(".ai-au-tag")].map(x=>x.textContent.trim()) };`);
  check('正常育儿记录判为「可发布」且无命中维度',
    /可发布/.test(good.txt) && /lc-result show ok/.test(good.cls) && good.dims.length === 0, good.cls + ' · ' + good.txt.slice(0, 50));

  const cleared = await ev(`
    document.querySelector('[data-audit="clear"]').click();
    return { text: $("#aiAuText").value, res: $("#aiAuRes").className };`);
  check('「清空」同时清掉输入与上次结果', cleared.text === '' && !/show/.test(cleared.res), cleared.res);

  /* ---------- 4.5 切换内容类型：规则与提示词各是各的，改完切回来还在 ---------- */
  const switched = await ev(`
    const sys = () => $("#aiSystem").value, dims = () => $("#aiQuick").value.split("\\n").filter(Boolean);
    const articleSys = sys();
    document.querySelector('[data-audit-type="post"]').click();
    await new Promise(r=>setTimeout(r,120));
    const post = { sys: sys(), dims: dims(), on: (document.querySelector(".ai-au-type.on")||{dataset:{}}).dataset.auditType };
    $("#aiQuick").value = "人身攻击\\n引战对立\\n谣言不实";
    $("#aiQuick").dispatchEvent(new Event("input",{bubbles:true}));
    document.querySelector('[data-audit-type="note"]').click();
    await new Promise(r=>setTimeout(r,120));
    const note = { sys: sys(), dims: dims(), on: (document.querySelector(".ai-au-type.on")||{dataset:{}}).dataset.auditType };
    document.querySelector('[data-audit-type="post"]').click();
    await new Promise(r=>setTimeout(r,120));
    const back = dims();
    document.querySelector('[data-audit-type="article"]').click();
    await new Promise(r=>setTimeout(r,120));
    return { articleSys, post, note, back, articleDims: dims(), articleBack: sys() === articleSys };
  `);
  check('切到「帖子」→ 显示帖子审核员规则，维度是帖子那套',
    switched.post.on === 'post' && /帖子审核员/.test(switched.post.sys) && switched.post.dims[0] === '人身攻击',
    switched.post.dims.join('/'));
  check('切到「种草」→ 换成种草审核员规则，提示词与帖子不同',
    switched.note.on === 'note' && /种草审核员/.test(switched.note.sys) && switched.note.sys !== switched.post.sys,
    switched.note.dims.join('/'));
  check('在「帖子」里改的维度，切走再切回仍然保留（各类型互不覆盖）',
    switched.back.join('/') === '人身攻击/引战对立/谣言不实', switched.back.join('/'));
  check('切回「文章」→ 恢复文章那套 6 个维度与原文提示词',
    switched.articleBack && switched.articleDims.length === 6 && switched.articleDims[0] === '虚假宣传',
    switched.articleDims.join('/'));

  /* ---------- 5. 规则为空时保存被拦，不落库 ---------- */
  const verBefore = (await apiRead('audit')).rows[0].version;
  const blocked = await ev(`
    const s = $("#aiSystem"); s.value = "";
    s.dispatchEvent(new Event("input",{bubbles:true}));
    document.querySelector('[data-aop="save"]').click();
    await new Promise(r=>setTimeout(r,900));
    return {
      sysBad: !!$("#aiSystem").closest(".lc-item").classList.contains("bad"),
      report: (($("#aiResult")||{}).textContent||"").replace(/\\s+/g," ").trim().slice(0,120)
    };`);
  await sleep(600);
  const verAfterBlock = (await apiRead('audit')).rows[0].version;
  check('审核规则为空时保存被拦并标红', blocked.sysBad && /未通过/.test(blocked.report), blocked.report.slice(0, 60));
  check('校验失败时数据库版本不变', verAfterBlock === verBefore, verBefore + ' → ' + verAfterBlock);

  /* ---------- 6. 填回规则 → 保存 → 写库 ---------- */
  const MARK = '重跑 QA 校验：' + String(Date.now()).slice(-6);
  const saved = await ev(`
    const s = $("#aiSystem"); s.value = "你是母婴社区内容审核员，按维度逐条判定。" + ${JSON.stringify(MARK)};
    s.dispatchEvent(new Event("input",{bubbles:true}));
    let body = null; const of = window.fetch;
    window.fetch = function(u,o){ if(String(u).indexOf("/db/ai/config/save")>=0 && o) body = o.body; return of.apply(this, arguments); };
    document.querySelector('[data-aop="save"]').click();
    await new Promise(r=>setTimeout(r,900));
    window.fetch = of;
    return { dirty: state.ai.dirty, badge: (($("#aiBadge")||{}).textContent||"").trim(),
      bodyHasTypes: body ? body.indexOf('"types"') >= 0 : false,
      bodyLen: body ? body.length : 0,
      typesSnip: (() => { if(!body) return ""; const i = body.indexOf('"types"'); return i < 0 ? "" : body.slice(i, i + 90); })(),
      typeKeys: Object.keys((aiCur().types)||{}) };`);
  let audNow = null;
  for (let i = 0; i < 40; i++) {
    audNow = (await apiRead('audit')).rows[0];
    if (String(audNow.system).indexOf(MARK) >= 0) break;
    await sleep(300);
  }
  check('保存后审核规则写入 t_ai_config', audNow && String(audNow.system).indexOf(MARK) >= 0, (audNow && String(audNow.system).slice(-24)) || '');
  check('保存请求带上了五种类型的规则', saved.bodyHasTypes && saved.typeKeys.length === 5,
    JSON.stringify({ has: saved.bodyHasTypes, len: saved.bodyLen, keys: saved.typeKeys, snip: saved.typesSnip }));
  check('保存后 version 递增、保存人记下当前登录人',
    audNow && audNow.version > verAfterBlock && audNow.saved_by === '陈小芽',
    (audNow && audNow.version) + ' / ' + (audNow && audNow.saved_by));
  check('审核维度按多行原样存库', audNow && String(audNow.quick).split('\n').length === 6, audNow && JSON.stringify(String(audNow.quick).slice(0, 20)));

  const rawRules = mysql("SELECT COALESCE(type_rules,'') AS tr FROM t_ai_config WHERE scene='audit';", true);
  const rulesNow = (() => {
    const raw = (rawRules.trim().split('\n')[1] || '').trim();
    try { return JSON.parse(raw || '{}'); } catch (_) { return {}; }
  })();
  const sysSet = ['article', 'post', 'note', 'feed', 'goods'].map(k => rulesNow[k] && rulesNow[k].system);
  check('五种内容类型的规则一起落库，且提示词互不相同',
    sysSet.every(Boolean) && new Set(sysSet).size === 5, Object.keys(rulesNow).join('/'));
  check('落库的是当前类型（文章）修改后的规则',
    !!rulesNow.article && String(rulesNow.article.system).indexOf(MARK) >= 0,
    rulesNow.article ? String(rulesNow.article.system).slice(-18) : '缺 article');
  await shot(SHOT);

  /* ---------- 7. 还原数据库：把审核行改回测试前的内容与版本 ---------- */
  restoreRow(aud0, rules0);
  const audBack = (await apiRead('audit')).rows[0];
  check('测试结束后审核配置已还原', audBack && audBack.version === aud0.version && audBack.name === aud0.name
    && String(audBack.system).indexOf(MARK) < 0, 'v' + (audBack && audBack.version));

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
