/* AI 客服统计 · 下钻（用户明细 / 转人工会话）
   覆盖：列表「转人工率」列位置、转人工次数可点、用户明细页的 KPI 与转人工记录、
        记录与工单的配对（对得上给「查看会话」，对不上写未匹配）、
        点记录/整行进会话页、返回链路、空态、接口失败提示、代理 /db/aistat/detail 契约。
   运行：node .qa-ai-svc-drill.js（需本地代理 8787、MySQL、Edge）
   测试数据：user_key 以 qa-drl 开头的埋点、session_no 以 QA-DRL 开头的工单，跑完删除 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const ADMIN = 'http://127.0.0.1:8787/admin.html';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });
const kids = [];

function mysql(sql) {
  return execFileSync(MYSQL, ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4', 'mama_shop', '-r', '-N', '-e', sql],
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}
const clean = () => {
  mysql("DELETE FROM t_cs_message WHERE session_id IN (SELECT id FROM t_cs_session WHERE session_no LIKE 'QA-DRL%');");
  mysql("DELETE FROM t_cs_session WHERE session_no LIKE 'QA-DRL%';");
  mysql("DELETE FROM t_ai_stat_event WHERE user_key LIKE 'qa-drl%';");
};
const day = n => {
  const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n);
  const p = x => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

async function boot(url, port, tag, w, h) {
  const profile = path.join(os.tmpdir(), `wb-qa-drill-${tag}-` + Date.now());
  fs.rmSync(profile, { recursive: true, force: true });
  const child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', `--window-size=${w || 1500},${h || 1000}`, '--force-device-scale-factor=1', url], { stdio: 'ignore' });
  kids.push(child);
  let target;
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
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
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails.exception && (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value);
      throw new Error(d || r.exceptionDetails.text);
    }
    return r.result.value;
  };
  for (let i = 0; i < 120; i++) {
    try {
      const st = await ev('return location.href + "|" + document.readyState');
      if (st.indexOf('127.0.0.1:8787') >= 0 && st.split('|')[1] === 'complete') break;
    } catch (_) {}
    await sleep(200);
  }
  return { child, ws, send, ev };
}

(async () => {
  clean();
  /* 用户 A：2 打开 / 4 咨询 / 2 转人工，其中一条转人工有同昵称工单（2 小时内），另一条没有；
     用户 B：只打开 1 次、没提问没转人工 → 空态与空转人工率 */
  mysql(`INSERT INTO t_ai_stat_event (scene,stage,event,user_key,user_name,detail,created_at) VALUES
    ('service','pre','open','qa-drl-a','QA明细用户','',NOW() - INTERVAL 2 DAY),
    ('service','pre','open','qa-drl-a','QA明细用户','',NOW() - INTERVAL 1 DAY),
    ('service','pre','chat','qa-drl-a','QA明细用户','有没有新客券',NOW() - INTERVAL 2 DAY),
    ('service','pre','chat','qa-drl-a','QA明细用户','适合多大宝宝',NOW() - INTERVAL 1 DAY),
    ('service','pre','chat','qa-drl-a','QA明细用户','首单能便宜多少',NOW() - INTERVAL 3 HOUR),
    ('service','pre','chat','qa-drl-a','QA明细用户','怎么领券',NOW() - INTERVAL 3 HOUR),
    ('service','pre','transfer','qa-drl-a','QA明细用户','连续 2 次提问超出知识库覆盖范围',NOW() - INTERVAL 2 HOUR),
    ('service','pre','transfer','qa-drl-a','QA明细用户','用户主动请求转人工',NOW() - INTERVAL 40 MINUTE),
    ('service','pre','open','qa-drl-b','QA空用户','',NOW());`);
  mysql(`INSERT INTO t_cs_session (session_no,user_name,scene,reason,miss_count,last_q,status,agent,created_at,updated_at)
    VALUES ('QA-DRL-01','QA明细用户','service','连续 2 次提问超出知识库覆盖范围',2,'你们家的奶粉能寄到海外吗？',1,'客服小美',NOW() - INTERVAL 2 HOUR,NOW() - INTERVAL 110 MINUTE);`);
  const sid = Number(mysql("SELECT id FROM t_cs_session WHERE session_no='QA-DRL-01';").trim());
  mysql(`INSERT INTO t_cs_message (session_id,sender,content,agent_name,created_at) VALUES
    (${sid},'user','你们家的奶粉能寄到海外吗？','',NOW() - INTERVAL 2 HOUR),
    (${sid},'bot','这个我不太确定，帮你转人工确认一下～','',NOW() - INTERVAL 2 HOUR),
    (${sid},'system','用户已提交转人工，等待客服接入','',NOW() - INTERVAL 2 HOUR),
    (${sid},'agent','这边帮您确认一下，海外暂时只能走转运仓哦','客服小美',NOW() - INTERVAL 110 MINUTE);`);

  /* ---------- 1. 代理接口 ---------- */
  const cfgs = { host: '127.0.0.1', port: '3306', user: 'root', password: 'm240511', database: 'mama_shop' };
  const post = async (p, body) => {
    const r = await fetch('http://127.0.0.1:8787' + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({}, cfgs, body)) });
    return { status: r.status, j: await r.json() };
  };
  const det = await post('/db/aistat/detail', { scene: 'service', stage: 'pre', user_key: 'qa-drl-a', user_name: 'QA明细用户', from: day(-7), to: day(0) });
  check('代理：/db/aistat/detail 返回事件、汇总与工单',
    det.status === 200 && det.j.ok === true && Array.isArray(det.j.events) && Array.isArray(det.j.tickets),
    det.status + ' ' + JSON.stringify(det.j).slice(0, 160));
  check('代理：汇总与埋点一致（2 打开 / 4 咨询 / 2 转人工）',
    det.j.summary.opens === 2 && det.j.summary.chats === 4 && det.j.summary.transfers === 2, JSON.stringify(det.j.summary));
  check('代理：明细事件 8 条、按时间倒序',
    det.j.events.length === 8 && det.j.events[0].created_at >= det.j.events[det.j.events.length - 1].created_at,
    det.j.events.length + ' ' + (det.j.events[0] || {}).created_at);
  check('代理：按昵称 + 时间窗匹配到 1 张工单，带 user_name / reason / status',
    det.j.tickets.length === 1 && det.j.tickets[0].user_name === 'QA明细用户' && det.j.tickets[0].status === 1,
    JSON.stringify(det.j.tickets));
  const detBad = await post('/db/aistat/detail', { scene: 'service', user_key: '' });
  check('代理：缺 user_key 直接 400', detBad.status === 400 && detBad.j.ok === false, detBad.status);
  const detOld = await post('/db/aistat/detail', { scene: 'service', user_key: 'qa-drl-a', from: day(-40), to: day(-30) });
  check('代理：时间范围外没有事件',
    detOld.j.ok === true && detOld.j.events.length === 0 && detOld.j.summary.chats === 0, JSON.stringify(detOld.j.summary));

  /* ---------- 2. 后台：列顺序与点击下钻 ---------- */
  const A = await boot(ADMIN, 9394, 'admin');
  await A.ev(`localStorage.setItem('mama_op_session', JSON.stringify({login_name:'admin',name:'超级管理员',employee_no:'E001',role:'超级管理员',at:Date.now()})); location.reload(); return 1;`);
  await sleep(2100);
  const cols = await A.ev(`
    opHideLogin(); opApplyIdentity();
    switchPage('aiServiceStat');
    await new Promise(r=>setTimeout(r,1700));
    const th = [...document.querySelectorAll('#asSvcTable thead th')].map(x=>x.textContent.trim());
    const btn = document.querySelector('[data-svcstat="transfer"]');
    return {
      th,
      afterTransfer: th[th.indexOf('转人工次数') + 1],
      badgeText: (btn||{}).textContent || '',
      nameLink: !!document.querySelector('.svcd-link[data-svcstat="user"]'),
      drillInMenu: !!document.querySelector('.m-sub [data-page="aiSvcUser"]') || !!document.querySelector('.m-sub [data-page="aiSvcSession"]')
    };`);
  check('表头：转人工率紧跟在转人工次数后面',
    cols.th.join('|') === '用户|打开次数|咨询次数|转人工次数|转人工率|最近咨询' && cols.afterTransfer === '转人工率', cols.th.join('|'));
  check('转人工次数做成可点胶囊，昵称也可点', /2/.test(cols.badgeText) && cols.nameLink === true, JSON.stringify(cols));
  check('两个下钻页不出现在左侧菜单', cols.drillInMenu === false, cols.drillInMenu);

  const user = await A.ev(`
    document.querySelector('[data-svcstat="transfer"]').click();
    await new Promise(r=>setTimeout(r,1500));
    const kpis = [...document.querySelectorAll('.svcd-kpi')].map(x=>x.textContent.trim());
    const rows = [...document.querySelectorAll('#svcdTransfer tbody tr')].map(tr=>tr.textContent.replace(/\\s+/g,' ').trim());
    const sessBtns = document.querySelectorAll('button[data-svcstat="sess"]').length;
    const clickRows = document.querySelectorAll('#svcdTransfer tbody tr[data-svcstat="sess"]').length;
    return {
      page: state.page, crumb: document.getElementById('crumb').textContent,
      menuOn: [...document.querySelectorAll('.m-sub .m-item.on')].map(x=>x.textContent.trim()),
      kpis, rows, sessBtns, clickRows,
      hasBack: !!document.querySelector('[data-svcstat="back"]'),
      chats: document.querySelectorAll('.svcd-line').length
    };`);
  check('点转人工次数进入「用户明细」新页面', user.page === 'aiSvcUser' && /用户明细/.test(user.crumb), user.page + ' | ' + user.crumb);
  check('面包屑带上来源「AI 效果统计 / AI 客服」', /AI 效果统计/.test(user.crumb) && /AI 客服/.test(user.crumb), user.crumb);
  check('左菜单仍高亮「ai客服」，并有返回按钮',
    user.menuOn.length === 1 && user.menuOn[0] === 'ai客服' && user.hasBack === true, JSON.stringify(user.menuOn));
  check('明细页 KPI：2 打开 / 4 咨询 / 2 转人工 / 50%',
    user.kpis.join(' | ') === '打开次数2 | 咨询次数4 | 转人工次数2 | 转人工率50%', user.kpis.join(' | '));
  check('转人工记录按事件列出 2 条', user.rows.length === 2, user.rows.length + ' ' + JSON.stringify(user.rows));
  check('对得上工单的那条给「查看会话」，对不上的写未匹配',
    user.sessBtns === 1 && user.clickRows === 1 && user.rows.join(' ').indexOf('未匹配到工单') >= 0,
    user.sessBtns + '/' + user.clickRows + ' ' + JSON.stringify(user.rows));
  check('最近咨询列表有 4 条', user.chats === 4, user.chats);

  /* 整行可点：直接点 <tr> 上的 data-svcstat */
  const sess = await A.ev(`
    const tr = document.querySelector('#svcdTransfer tbody tr[data-svcstat="sess"]');
    tr.click();
    await new Promise(r=>setTimeout(r,1600));
    const box = document.getElementById('asBody-aiSvcSession');
    return {
      page: state.page, crumb: document.getElementById('crumb').textContent,
      msgs: box.querySelectorAll('.as-chat .msg').length,
      info: box.textContent.replace(/\\s+/g,' '),
      status: (box.querySelector('.cs-st')||{}).textContent || '',
      agentBubble: box.querySelectorAll('.as-chat .msg.me').length
    };`);
  check('点整行进入「转人工会话」新页面', sess.page === 'aiSvcSession' && /转人工会话/.test(sess.crumb), sess.page + ' | ' + sess.crumb);
  check('会话页读到 4 条消息（含客服回复）', sess.msgs === 4 && sess.agentBubble === 1, sess.msgs + ' / 客服气泡 ' + sess.agentBubble);
  check('工单信息完整：昵称、原因、接待客服、状态', /QA明细用户/.test(sess.info) && /客服小美/.test(sess.info) && /接待中/.test(sess.status),
    sess.status + ' | ' + sess.info.slice(0, 120));

  const back = await A.ev(`
    document.querySelector('[data-svcstat="backUser"]').click();
    await new Promise(r=>setTimeout(r,900));
    const a = state.page;
    const kept = document.querySelectorAll('#svcdTransfer tbody tr').length;
    document.querySelector('[data-svcstat="back"]').click();
    await new Promise(r=>setTimeout(r,1100));
    return { a, kept, b: state.page, menuOn:[...document.querySelectorAll('.m-sub .m-item.on')].map(x=>x.textContent.trim()) };`);
  check('会话页可返回用户明细，且明细不丢（不重新加载）', back.a === 'aiSvcUser' && back.kept === 2, JSON.stringify(back));
  check('再返回统计页，菜单回到「ai客服」', back.b === 'aiServiceStat' && back.menuOn[0] === 'ai客服', JSON.stringify(back));

  /* ---------- 3. 空态与失败提示 ---------- */
  const empty = await A.ev(`
    const link = [...document.querySelectorAll('.svcd-link')].find(b=>b.dataset.name==='QA空用户');
    if(!link) return { none:true };
    link.click();
    await new Promise(r=>setTimeout(r,1400));
    const kpis = [...document.querySelectorAll('.svcd-kpi')].map(x=>x.textContent.trim());
    return { page: state.page, kpis, txt: document.getElementById('asBody-aiSvcUser').textContent.replace(/\\s+/g,' ') };`);
  check('点昵称也能进明细（只有打开、没有咨询的用户）', empty.page === 'aiSvcUser', JSON.stringify(empty).slice(0, 120));
  check('没有咨询时转人工率留空而不是 0%', /转人工率—/.test(empty.kpis.join('').replace(/\s/g, '')), empty.kpis.join(' | '));
  check('没有转人工时给出空态说明', /这段时间没有转人工记录/.test(empty.txt), empty.txt.slice(0, 90));

  const fail = await A.ev(`
    document.querySelector('[data-svcstat="back"]').click();
    await new Promise(r=>setTimeout(r,800));
    const of = window.fetch;
    window.fetch = async () => { throw new Error('network down'); };
    asUserOpen('qa-drl-a','QA明细用户','transfer');
    await new Promise(r=>setTimeout(r,700));
    window.fetch = of;
    const txt = document.getElementById('asBody-aiSvcUser').textContent.replace(/\\s+/g,' ');
    const hasBack = !!document.querySelector('[data-svcstat="back"]');
    return { page: state.page, txt, hasBack };`);
  check('明细接口失败时页面给提示且仍可返回', fail.page === 'aiSvcUser' && /读取失败/.test(fail.txt) && fail.hasBack, fail.txt.slice(0, 100));

  /* ---------- 收尾 ---------- */
  clean();
  const left = Number(mysql("SELECT COUNT(*) FROM t_ai_stat_event WHERE user_key LIKE 'qa-drl%';").trim())
    + Number(mysql("SELECT COUNT(*) FROM t_cs_session WHERE session_no LIKE 'QA-DRL%';").trim());
  check('测试埋点与工单已清理干净', left === 0, left);

  console.log('\n==== AI 客服统计下钻测试结果 ====');
  results.forEach((r, i) => console.log(`${r.p ? 'PASS' : 'FAIL'}  ${i + 1}. ${r.n}${r.p ? '' : '  → ' + r.extra}`));
  const failed = results.filter(r => !r.p).length;
  console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed}，失败 ${failed}`);

  kids.forEach(k => { try { k.kill(); } catch (_) {} });
  process.exit(failed ? 1 : 0);
})().catch(err => {
  console.error('测试异常:', err && err.message || err);
  try { clean(); console.log('已清理测试数据'); } catch (_) {}
  kids.forEach(k => { try { k.kill(); } catch (_) {} });
  process.exit(2);
});
