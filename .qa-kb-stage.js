/* 客服知识库拆三张表（售前 / 售中 / 售后）
   覆盖：三张表数据、页签切换只看本表、新增写入对应表、编辑禁止换表、
        删除从对应表移除、代理接口按 stage 过滤、App 帮助页按阶段分组
   运行：node .qa-kb-stage.js（需本地代理 8787 与 MySQL 可用） */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C://Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D://Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const PORT = 9363;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-kb-' + Date.now());
const ADMIN = 'http://127.0.0.1:8787/admin.html';
const APP = 'http://127.0.0.1:8787/index.html';
const PROXY = 'http://127.0.0.1:8787';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let child;
const results = [];
const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });

function mysql(sql) {
  return execFileSync(MYSQL, ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4', 'mama_shop', '-e', sql],
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}
const sqlEsc = s => String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
function cell(sql) {
  const out = mysql(sql).trim().split('\n');
  return (out[1] || '').trim();
}

const STAMP = Date.now();
const Q_NEW = 'QA三表' + STAMP + ' 奶粉可以先试喝吗？';

(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--window-size=430,940', '--force-device-scale-factor=2', ADMIN], { stdio: 'ignore' });

  let target;
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
      if (target) break;
    } catch (_) {}
    await sleep(250);
  }
  if (!target) throw new Error('CDP 未就绪');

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
    if (r.exceptionDetails) {
      const d = r.exceptionDetails.exception && (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value);
      throw new Error(d || r.exceptionDetails.text);
    }
    return r.result.value;
  }
  async function waitReady() {
    for (let i = 0; i < 90; i++) {
      try { if (await ev('return document.readyState') === 'complete') break; } catch (_) {}
      await sleep(200);
    }
  }

  /* ---------- 0. 数据库三张表本身 ---------- */
  const nPre = cell(`SELECT COUNT(*) FROM t_kb_pre;`);
  const nIn = cell(`SELECT COUNT(*) FROM t_kb_in;`);
  const nAfter = cell(`SELECT COUNT(*) FROM t_kb_after;`);
  check('三张表都有数据（售前 6 / 售中 9 / 售后 5）',
    nPre === '6' && nIn === '9' && nAfter === '5', `pre=${nPre} in=${nIn} after=${nAfter}`);
  const dupPre = cell(`SELECT COUNT(*) FROM t_kb_pre WHERE id IN (1,2,3,4,5,6,7,9,10,11,12,13,19,20);`);
  const dupAfter = cell(`SELECT COUNT(*) FROM t_kb_after WHERE id IN (1,2,3,4,5,6,7,8,14,15,16,17,18,19,20);`);
  check('售前/售中/售后没有串表（每条只在一张表里）', dupPre === '0' && dupAfter === '0', `pre=${dupPre} after=${dupAfter}`);

  /* ---------- 1. 代理接口：按 stage 过滤 ---------- */
  const cfg = { host: '127.0.0.1', port: 3306, user: 'root', password: 'm240511', database: 'mama_shop' };
  const call = async body => (await (await fetch(PROXY + '/db/kb', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({}, cfg, body))
  })).json());
  const all = await call({});
  const preOnly = await call({ stage: 'pre' });
  const bad = await call({ stage: 'oops' });
  check('不带 stage 时三张表合并返回 20 条',
    all.ok && all.total === 20 && all.rows.every(r => ['pre', 'in', 'after'].indexOf(r.stage) >= 0), JSON.stringify({ ok: all.ok, total: all.total }));
  check('stage=pre 只返回售前 6 条',
    preOnly.ok && preOnly.total === 6 && preOnly.rows.every(r => r.stage === 'pre'), JSON.stringify({ total: preOnly.total }));
  check('非法 stage 被拒绝（400）', bad.ok === false && /pre \/ in \/ after/.test(bad.error || ''), JSON.stringify(bad));

  /* ---------- 2. 后台页面：页签 + 只看本表 ---------- */
  await waitReady();
  await ev(`localStorage.setItem('mama_op_session', JSON.stringify({login_name:'admin',name:'超级管理员',employee_no:'E001',role:'超级管理员',at:Date.now()})); location.reload(); return 1;`);
  await sleep(1800);
  await waitReady();
  await sleep(600);
  const page = await ev(`
    opHideLogin(); opApplyIdentity(); switchPage('kbService');
    await loadKb();
    await new Promise(r=>setTimeout(r,300));
    return {
      tabs:[...document.querySelectorAll('#kbBody .kb-stage')].map(b=>({t:b.textContent.replace(/\\s+/g,' ').trim(), on:b.classList.contains('on')})),
      rows:document.querySelectorAll('#kbBody tbody tr').length,
      src:(document.querySelector('#kbBody .kb-src')||{}).textContent.replace(/\\s+/g,' ').trim()
    };
  `);
  check('三个页签分别是售前 / 售中 / 售后三张表',
    page.tabs.length === 3 && page.tabs[0].t.indexOf('售前') === 0 && page.tabs[0].t.indexOf('t_kb_pre') > 0
    && page.tabs[1].t.indexOf('售中') === 0 && page.tabs[1].t.indexOf('t_kb_in') > 0
    && page.tabs[2].t.indexOf('售后') === 0 && page.tabs[2].t.indexOf('t_kb_after') > 0,
    JSON.stringify(page.tabs));
  check('默认停在售前，只显示售前表的 6 行', page.tabs[0].on && page.rows === 6, JSON.stringify({ rows: page.rows }));
  check('数据来源标注当前表 t_kb_pre', /t_kb_pre/.test(page.src), page.src);

  const inTab = await ev(`
    document.querySelector('#kbBody [data-kbop="stage"][data-stage="in"]').click();
    await new Promise(r=>setTimeout(r,250));
    const qs=[...document.querySelectorAll('#kbBody .kb-q')].map(e=>e.textContent);
    return { rows:document.querySelectorAll('#kbBody tbody tr').length, qs,
      src:(document.querySelector('#kbBody .kb-src')||{}).textContent.replace(/\\s+/g,' ').trim() };
  `);
  check('切到售中显示 9 行且都是订单/物流类', inTab.rows === 9 && inTab.qs.every(q => /订单|发货|快递|物流|手机号|支付|地址/.test(q)),
    JSON.stringify({ rows: inTab.rows, qs: inTab.qs }));
  check('数据来源跟着切到 t_kb_in', /t_kb_in/.test(inTab.src), inTab.src);

  /* ---------- 3. 新增：写入当前页签那张表 ---------- */
  const added = await ev(`
    document.querySelector('#kbBody [data-kbop="stage"][data-stage="pre"]').click();
    await new Promise(r=>setTimeout(r,200));
    document.querySelector('[data-kbop="add"]').click();
    await new Promise(r=>setTimeout(r,200));
    const st = document.querySelector('#kbStage');
    const opts = [...st.options].map(o=>o.value);
    const defStage = st.value;
    st.value = 'pre';
    document.querySelector('#kbCat').value = '商品';
    document.querySelector('#kbQuestion').value = '${Q_NEW}';
    document.querySelector('#kbAnswer').value = '可以先申请 99 元试喝装，正装下单后可抵扣。';
    document.querySelector('#kbKeywords').value = 'QA,试喝,奶粉';
    document.querySelector('#kbSort').value = '999';
    saveKb();
    await new Promise(r=>setTimeout(r,1600));
    const row = [...document.querySelectorAll('#kbBody tbody tr')].find(tr=>tr.textContent.indexOf('${Q_NEW}')>=0);
    return { opts, defStage, hasRow:!!row, mask:document.querySelector('#kbMask').classList.contains('show'),
      editId: row ? (row.querySelector('[data-kbop="edit"]')||{}).dataset.id : '' };
  `);
  check('弹窗里有服务阶段下拉（三项）', added.opts.join(',') === 'pre,in,after', JSON.stringify(added.opts));
  check('新增后写入售前表并立刻出现在售前页签', added.hasRow === true && added.mask === false, JSON.stringify(added).slice(0, 200));
  const inPre = cell(`SELECT COUNT(*) FROM t_kb_pre WHERE question='${sqlEsc(Q_NEW)}';`);
  const inIn = cell(`SELECT COUNT(*) FROM t_kb_in WHERE question='${sqlEsc(Q_NEW)}';`);
  const inAfter = cell(`SELECT COUNT(*) FROM t_kb_after WHERE question='${sqlEsc(Q_NEW)}';`);
  check('数据库里只写进 t_kb_pre，没有写进另外两张表',
    inPre === '1' && inIn === '0' && inAfter === '0', `pre=${inPre} in=${inIn} after=${inAfter}`);

  /* ---------- 4. 编辑：不允许换表 ---------- */
  const edit = await ev(`
    const row = [...document.querySelectorAll('#kbBody tbody tr')].find(tr=>tr.textContent.indexOf('${Q_NEW}')>=0);
    row.querySelector('[data-kbop="edit"]').click();
    await new Promise(r=>setTimeout(r,250));
    const st = document.querySelector('#kbStage');
    return { disabled:!!st.disabled, value:st.value,
      title:(document.querySelector('#kbMdTitle')||{}).textContent||'',
      note:(document.querySelector('#kbStageNote')||{}).textContent||'' };
  `);
  check('编辑已入库条目时阶段下拉被禁用（不能跨表搬）', edit.disabled === true && edit.value === 'pre', JSON.stringify(edit));
  check('弹窗标题标明当前属于「售前」', /售前/.test(edit.title), edit.title);
  await ev(`document.querySelector('#kbMask [data-kbop="kbclose"]').click(); return 1;`);

  /* ---------- 5. 删除：只从对应表移除 ---------- */
  const del = await ev(`
    const row = [...document.querySelectorAll('#kbBody tbody tr')].find(tr=>tr.textContent.indexOf('${Q_NEW}')>=0);
    row.querySelector('[data-kbop="del"]').click();
    await new Promise(r=>setTimeout(r,200));
    document.querySelector('#kbDelMask [data-kbop="kbdelconfirm"]').click();
    await new Promise(r=>setTimeout(r,1500));
    return { left:[...document.querySelectorAll('#kbBody .kb-q')].filter(e=>e.textContent.indexOf('${Q_NEW}')>=0).length };
  `);
  const leftPre = cell(`SELECT COUNT(*) FROM t_kb_pre WHERE question='${sqlEsc(Q_NEW)}';`);
  check('删除后从 t_kb_pre 移除，页面也不再有这条', del.left === 0 && leftPre === '0', `ui=${del.left} db=${leftPre}`);
  const back6 = cell(`SELECT COUNT(*) FROM t_kb_pre;`);
  check('售前表回到 6 条', back6 === '6', back6);

  /* ---------- 6. App 帮助页按阶段分组 ---------- */
  await send('Page.navigate', { url: APP });
  await sleep(2600);
  await waitReady();
  await ev(`
    document.querySelector("#appLoginPhone").value = "13800000001";
    document.querySelector("#appLoginPwd").value = "123456";
    document.querySelector("#appLoginBtn").click();
    return 1;
  `);
  await sleep(1500);
  const app = await ev(`
    switchTab('mine');
    await new Promise(r=>setTimeout(r,400));
    const li = document.querySelector('[data-mine-li="help"]');
    if(li) li.click();
    await new Promise(r=>setTimeout(r,1800));
    return { labels:[...document.querySelectorAll('.sk-label')].map(e=>e.textContent.replace(/\\s+/g,' ').trim()).filter(t=>/条/.test(t)),
      faq:document.querySelectorAll('.faq').length,
      firstQ:(document.querySelector('.faq .faq-q span')||{}).textContent||'' };
  `);
  check('App 帮助页按售前 / 售中 / 售后分组展示',
    app.labels.length >= 3 && /售前咨询/.test(app.labels[0] || '') && /售中跟进/.test(app.labels[1] || '') && /售后处理/.test(app.labels[2] || ''),
    JSON.stringify(app.labels));
  check('三组合计 20 条问答全都在', app.faq === 20, JSON.stringify({ faq: app.faq }));

  /* ---------- 收尾：清理测试数据 ---------- */
  mysql(`DELETE FROM t_kb_pre WHERE question='${sqlEsc(Q_NEW)}'; DELETE FROM t_kb_in WHERE question='${sqlEsc(Q_NEW)}'; DELETE FROM t_kb_after WHERE question='${sqlEsc(Q_NEW)}';`);
  const left = cell(`SELECT (SELECT COUNT(*) FROM t_kb_pre)+(SELECT COUNT(*) FROM t_kb_in)+(SELECT COUNT(*) FROM t_kb_after);`);
  check('测试数据已清理，三表合计回到 20 条', left === '20', left);

  console.log('\n==== 客服知识库三张表测试结果 ====');
  results.forEach((r, i) => console.log(`${r.p ? 'PASS' : 'FAIL'}  ${i + 1}. ${r.n}${r.p ? '' : '  → ' + r.extra}`));
  const failed = results.filter(r => !r.p).length;
  console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed}，失败 ${failed}`);

  try { await send('Browser.close'); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch(async err => {
  console.error('测试异常:', err && err.message || err);
  try { child && child.kill(); } catch (_) {}
  process.exit(2);
});
