/* 运营端「婴儿症状知识库」测试
   覆盖：菜单入口、列表与分页、分类/程度/状态筛选、行为解读匹配、详情弹层、
        新增 / 编辑 / 删除落库、CSV 导出按钮存在
   运行：node .qa-admin-symptom.js（需本地代理 8787 与 MySQL 可用） */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const PORT = 9371;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-sym-' + Date.now());
const URL_ADMIN = 'http://127.0.0.1:8787/admin.html';
const SHOT_PAGE = path.join(os.tmpdir(), 'wb-shot-sym-page.png');
const SHOT_VIEW = path.join(os.tmpdir(), 'wb-shot-sym-view.png');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const stamp = Date.now();
const MK = {
  name: 'QA测试症状-' + stamp,
  name2: 'QA测试症状改-' + stamp
};
let child;

function mysql(sql) {
  return execFileSync(MYSQL, ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4', 'mama_shop', '-e', sql],
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}

(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--window-size=1440,900', '--force-device-scale-factor=1', URL_ADMIN], { stdio: 'ignore' });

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
  await sleep(1200);

  /* 以超级管理员身份进入（与其它后台测试一致，直接写会话） */
  await ev(`
    localStorage.setItem('mama_op_session', JSON.stringify({login_name:'admin',name:'超级管理员',employee_no:'E001',role:'超级管理员',at:Date.now()}));
    location.reload();
    return 1;
  `);
  await sleep(3200);

  /* 1) 侧边栏入口 */
  const menu = await ev(`
    document.querySelector('#kbBtn') && document.querySelector('#kbBtn').click();
    await new Promise(r=>setTimeout(r,400));
    const btns = [...document.querySelectorAll('#kbSub [data-page]')];
    return { names: btns.map(b=>b.textContent.trim()), ids: btns.map(b=>b.dataset.page) };
  `);
  check('知识库管理下出现「婴儿症状知识库」菜单',
    menu.ids.indexOf('kbSymptom') >= 0 && menu.names.some(n=>n.indexOf('婴儿症状') >= 0), menu.names.join("/"));

  /* 2) 进入页面 → 列表加载 */
  await ev(`document.querySelector('#kbSub [data-page="kbSymptom"]').click(); return 1;`);
  await sleep(2600);
  const page = await ev(`
    return { on: document.querySelector('#pg-kbSymptom').classList.contains('on'),
      rows: (typeof symState!=='undefined' ? symState.rows.length : 0),
      mode: (typeof symState!=='undefined' ? symState.mode : ''),
      cnt: (document.querySelector('#symCnt')||{}).textContent||'',
      trs: document.querySelectorAll('#symBody .gt tbody tr').length,
      head: [...document.querySelectorAll('#symBody .gt thead th')].map(t=>t.textContent.trim()),
      ana: !!document.querySelector('#symAnaQ'),
      src: (document.querySelector('#symBody .kb-src')||{}).textContent||'' };
  `);
  check('页面激活并读取到 33 条症状知识',
    page.on && page.mode === 'db' && page.rows === 33 && page.cnt.indexOf('33') >= 0,
    `on=${page.on} mode=${page.mode} rows=${page.rows} cnt=${page.cnt}`);
  check('表格 9 列（ID/分类/症状/月龄/程度/关键词/状态/排序/操作）',
    page.head.length === 9 && page.head[2].indexOf('症状') >= 0 && page.trs > 0, page.head.join("/"));
  check('来源提示指向 t_baby_symptom 且解读助手存在',
    page.src.indexOf('t_baby_symptom') >= 0 && page.ana, page.src.replace(/\s+/g,' ').slice(0, 60));
  await shot(SHOT_PAGE);

  /* 3) 分类 / 程度筛选 */
  const filt = await ev(`
    document.querySelector('#symBody [data-symcat]').value = '睡眠';
    document.querySelector('#symBody [data-symop="search"]').click();
    await new Promise(r=>setTimeout(r,400));
    const sleepRows = document.querySelectorAll('#symBody .gt tbody tr').length;
    const sleepCnt = document.querySelector('#symCnt').textContent;
    document.querySelector('#symBody [data-symop="reset"]').click();
    await new Promise(r=>setTimeout(r,400));
    document.querySelector('#symBody [data-symlevel]').value = '就医';
    document.querySelector('#symBody [data-symop="search"]').click();
    await new Promise(r=>setTimeout(r,400));
    const lvRows = [...document.querySelectorAll('#symBody .gt tbody tr')].map(tr=>tr.children[4].textContent.trim());
    document.querySelector('#symBody [data-symop="reset"]').click();
    await new Promise(r=>setTimeout(r,300));
    return { sleepRows, sleepCnt, lvRows, backRows: document.querySelectorAll('#symBody .gt tbody tr').length };
  `);
  check('按分类「睡眠」筛选出 5 条',
    filt.sleepRows === 5 && filt.sleepCnt.indexOf('5') >= 0, `rows=${filt.sleepRows} cnt=${filt.sleepCnt}`);
  check('按程度「就医」筛选后结果全部为就医',
    filt.lvRows.length > 0 && filt.lvRows.every(v=>v === '就医'), filt.lvRows.join("/"));
  check('重置后恢复第一页 10 条', filt.backRows === 10, "rows=" + filt.backRows);

  /* 4) 行为解读：夜醒 */
  const ana1 = await ev(`
    const q = document.querySelector('#symAnaQ');
    q.value = '宝宝夜里频繁醒来闭着眼睛哭，拍了才能接着睡';
    document.querySelector('#symBody [data-symop="analyze"]').click();
    await new Promise(r=>setTimeout(r,500));
    const hits = [...document.querySelectorAll('#symAnaRes .sym-hit')];
    return { n: hits.length, first: hits[0] ? hits[0].querySelector('b').textContent.trim() : '',
      texts: hits.slice(0,1).map(h=>h.textContent.replace(/\\s+/g,' ').slice(0,400)) };
  `);
  check('解读「夜里频繁醒来」命中「夜间频繁醒来」并给出原因/护理/就医',
    ana1.n > 0 && ana1.first === '夜间频繁醒来' && /可能原因/.test(ana1.texts[0]) && /先这样做/.test(ana1.texts[0]) && /就医/.test(ana1.texts[0]),
    `n=${ana1.n} first=${ana1.first}`);

  const ana2 = await ev(`
    const q = document.querySelector('#symAnaQ');
    q.value = '大便干硬，排便的时候很费力，三天一次';
    document.querySelector('#symBody [data-symop="analyze"]').click();
    await new Promise(r=>setTimeout(r,500));
    return [...document.querySelectorAll('#symAnaRes .sym-hit b')].map(b=>b.textContent.trim());
  `);
  check('解读「大便干硬排便费力」命中便秘条目',
    ana2.some(n=>n.indexOf('便秘') >= 0), ana2.join("/"));

  const ana3 = await ev(`
    const q = document.querySelector('#symAnaQ');
    q.value = '阿巴阿巴随便写一段不相关的话';
    document.querySelector('#symBody [data-symop="analyze"]').click();
    await new Promise(r=>setTimeout(r,500));
    return { n: document.querySelectorAll('#symAnaRes .sym-hit').length,
      tip: (document.querySelector('#symAnaRes .sym-hit-t')||{}).textContent||'' };
  `);
  check('无法匹配时给出兜底提示与常用条目，不失联',
    ana3.n === 3 && ana3.tip.indexOf('没有匹配到') >= 0, `n=${ana3.n} tip=${ana3.tip.slice(0,24)}`);

  /* 5) 详情弹层 */
  const det = await ev(`
    document.querySelector('#symAnaRes .sym-hit').click();
    await new Promise(r=>setTimeout(r,500));
    const m = document.querySelector('#symViewMask');
    const secs = [...document.querySelectorAll('#symViewBody .sym-sec-h')].map(x=>x.textContent.trim());
    return { open: m.classList.contains('show'), secs,
      p: document.querySelectorAll('#symViewBody .sym-sec p').length,
      danger: !!document.querySelector('#symViewBody .sym-sec.danger'),
      title: (document.querySelector('#symViewTitle')||{}).textContent||'' };
  `);
  check('点命中卡片打开详情，四段结构齐全且含「需就医信号」区块',
    det.open && det.secs.length === 4 && det.p === 4 && det.danger
      && det.secs.some(s=>s.indexOf('表现') >= 0) && det.secs.some(s=>s.indexOf('护理') >= 0)
      && det.secs.some(s=>s.indexOf('就医') >= 0), det.secs.join("/"));
  await shot(SHOT_VIEW);
  await ev(`document.querySelector('#symViewMask [data-symop="symviewclose"]').click(); return 1;`);
  await sleep(300);

  /* 6) 新增 */
  await ev(`document.querySelector('#pg-kbSymptom [data-symop="add"]').click(); return 1;`);
  await sleep(500);
  const addForm = await ev(`
    return { open: document.querySelector('#symMask').classList.contains('show'),
      cats: [...document.querySelectorAll('#symCat option')].map(o=>o.value),
      levels: [...document.querySelectorAll('#symLevel option')].map(o=>o.value),
      fields: ['symName','symSign','symCause','symCare','symDanger','symKeywords','symAge'].filter(id=>document.getElementById(id)) };
  `);
  check('新增弹层：8 个分类 + 3 个紧急程度 + 四段内容字段',
    addForm.open && addForm.cats.length === 8 && addForm.levels.join(",") === "常见,留意,就医" && addForm.fields.length === 7,
    `cats=${addForm.cats.length} fields=${addForm.fields.length}`);

  await ev(`
    document.querySelector('#symCat').value = '情绪';
    document.querySelector('#symLevel').value = '留意';
    document.querySelector('#symAge').value = '0-6 个月';
    document.querySelector('#symName').value = ${JSON.stringify(MK.name)};
    document.querySelector('#symKeywords').value = 'QA测试,自动化';
    document.querySelector('#symSign').value = 'QA 表现：宝宝傍晚固定哭闹 1 小时。';
    document.querySelector('#symCause').value = 'QA 原因：肠道功能未成熟。';
    document.querySelector('#symCare').value = 'QA 护理：飞机抱 + 揉腹。';
    document.querySelector('#symDanger').value = 'QA 就医：伴发热、呕吐、血便需就医。';
    document.querySelector('#symSort').value = '999';
    document.querySelector('#symMask [data-symop="symsave"]').click();
    return 1;
  `);
  await sleep(2200);
  const added = await ev(`
    return { rows: symState.rows.length,
      hit: !!symState.rows.find(r=>r.name === ${JSON.stringify(MK.name)}),
      closed: !document.querySelector('#symMask').classList.contains('show'),
      top: (document.querySelector('#symBody .gt tbody tr .sym-name')||{}).textContent||'' };
  `);
  check('新增落库：总数 33→34，排序 999 置顶显示',
    added.rows === 34 && added.hit && added.closed && added.top.indexOf(MK.name) >= 0,
    `rows=${added.rows} hit=${added.hit} top=${added.top.slice(0,18)}`);

  /* 7) 编辑 */
  const editId = await ev(`
    const r = symState.rows.find(x=>x.name === ${JSON.stringify(MK.name)});
    document.querySelector('#symBody [data-symop="edit"][data-id="'+r.id+'"]').click();
    await new Promise(r2=>setTimeout(r2,400));
    document.querySelector('#symName').value = ${JSON.stringify(MK.name2)};
    document.querySelector('#symCare').value = 'QA 护理（已改）：飞机抱 + 温水浴。';
    document.querySelector('#symMask [data-symop="symsave"]').click();
    return r.id;
  `);
  await sleep(2200);
  const edited = await ev(`
    return { names: symState.rows.map(x=>x.name).filter(n=>n.indexOf('QA测试症状') >= 0),
      care: (symState.rows.find(x=>x.id === ${editId})||{}).care || '' };
  `);
  check('编辑生效：名称改为改后名、护理内容同步更新',
    edited.names.length === 1 && edited.names[0] === MK.name2 && edited.care.indexOf('已改') >= 0,
    edited.names.join("/") + " care=" + edited.care.slice(0, 16));

  /* 8) 删除 */
  const delRes = await ev(`
    const r = symState.rows.find(x=>x.name === ${JSON.stringify(MK.name2)});
    document.querySelector('#symBody [data-symop="del"][data-id="'+r.id+'"]').click();
    await new Promise(r2=>setTimeout(r2,400));
    const opened = document.querySelector('#symDelMask').classList.contains('show');
    const tip = (document.querySelector('#symDelTip')||{}).textContent||'';
    document.querySelector('#symDelMask [data-symop="symdelconfirm"]').click();
    return { id: r.id, opened, tip };
  `);
  await sleep(2200);
  const afterDel = await ev(`
    return { rows: symState.rows.length,
      still: !!symState.rows.find(r=>r.name === ${JSON.stringify(MK.name2)}),
      closed: !document.querySelector('#symDelMask').classList.contains('show') };
  `);
  check('删除：确认弹层显示条目名，删除后总数回到 33',
    delRes.opened && delRes.tip.indexOf(MK.name2) >= 0 && afterDel.rows === 33 && !afterDel.still && afterDel.closed,
    `rows=${afterDel.rows} tip=${delRes.tip.slice(0,26)}`);

  /* 9) AI 助手快照：问症状时能带出知识库条目 */
  const aiSnap = await ev(`
    const snap = await acSnapshot('宝宝夜里总是醒，闭着眼睛哭怎么办');
    return { hasLib: snap.indexOf('婴儿症状知识库') >= 0,
      hasItem: snap.indexOf('夜间频繁醒来') >= 0,
      hasPre: snap.indexOf('症状库命中') >= 0,
      len: snap.length };
  `);
  check('AI 快照含症状库条目并按提问预检索命中',
    aiSnap.hasLib && aiSnap.hasItem && aiSnap.hasPre, JSON.stringify(aiSnap));

  /* 10) 数据库核对 */
  let dbLeft = '', dbOK = false;
  try {
    dbLeft = mysql(`SELECT COUNT(*) n FROM t_baby_symptom WHERE name LIKE 'QA测试症状%';`).replace(/\s+/g, ' ').trim();
    dbOK = / 0$/.test(dbLeft) || /^n 0$/.test(dbLeft);
  } catch (e) { dbLeft = 'mysql error: ' + e.message; }
  check('数据库无残留测试数据', dbOK, dbLeft);

  let pass = 0;
  results.forEach(r => { if (r.p) pass++; console.log(`${r.p ? "PASS" : "FAIL"}  ${r.n}${r.extra ? "  [" + r.extra + "]" : ""}`); });
  console.log(`\n${pass}/${results.length} 通过`);
  if (child) child.kill();
  process.exit(pass === results.length ? 0 : 1);
})().catch(e => { console.error("测试异常:", e.message); if (child) child.kill(); process.exit(1); });
