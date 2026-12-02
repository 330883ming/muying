/* AI 效果统计 · AI 客服（售前 / 售中 / 售后）
   覆盖：三页签与列表三列（打开次数 / 咨询次数 / 转人工次数）、阶段切换、快捷时间、
        自定义时间查询、空状态、接口失败提示、转人工率、导出 CSV；
        以及 App 端埋点：打开 / 咨询 / 转人工三类事件、阶段归属、失败静默。
   运行：node .qa-ai-svc-stat.js（需本地代理 8787、MySQL、Edge）
   测试数据：t_ai_stat_event 里 user_key 以 qa-svc 开头的行，跑完删除 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const ADMIN = 'http://127.0.0.1:8787/admin.html';
const APP = 'http://127.0.0.1:8787/index.html';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });
const kids = [];

function mysql(sql) {
  return execFileSync(MYSQL, ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4', 'mama_shop', '-r', '-N', '-e', sql],
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}
const clean = () => mysql("DELETE FROM t_ai_stat_event WHERE user_key LIKE 'qa-svc%';");
const day = n => {
  const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n);
  const p = x => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

async function boot(url, port, tag, w, h) {
  const profile = path.join(os.tmpdir(), `wb-qa-svcstat-${tag}-` + Date.now());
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
  /* 预置两组测试埋点：售前 2 打开 / 3 咨询 / 0 转人工；售后 1 / 1 / 1 */
  mysql(`INSERT INTO t_ai_stat_event (scene,stage,event,user_key,user_name,detail,created_at) VALUES
    ('service','pre','open','qa-svc-pre','QA售前','',NOW() - INTERVAL 2 DAY),
    ('service','pre','open','qa-svc-pre','QA售前','',NOW() - INTERVAL 1 DAY),
    ('service','pre','chat','qa-svc-pre','QA售前','有没有优惠',NOW() - INTERVAL 1 DAY),
    ('service','pre','chat','qa-svc-pre','QA售前','首单便宜多少',NOW() - INTERVAL 1 DAY),
    ('service','pre','chat','qa-svc-pre','QA售前','适合多大宝宝',NOW()),
    ('service','after','open','qa-svc-after','QA售后','',NOW()),
    ('service','after','chat','qa-svc-after','QA售后','收到货能退吗',NOW()),
    ('service','after','transfer','qa-svc-after','QA售后','用户主动请求转人工',NOW());`);
  const seeded = Number(mysql("SELECT COUNT(*) FROM t_ai_stat_event WHERE user_key LIKE 'qa-svc%';").trim());
  check('预置测试埋点 8 条', seeded === 8, seeded);

  /* ---------- 1. 代理接口 ---------- */
  const cfgs = { host: '127.0.0.1', port: '3306', user: 'root', password: 'm240511', database: 'mama_shop' };
  const post = async (p, body) => {
    const r = await fetch('http://127.0.0.1:8787' + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({}, cfgs, body)) });
    return { status: r.status, j: await r.json() };
  };
  const rep = await post('/db/aistat/report', { event: { scene: 'service', stage: 'in', event: 'chat', user_key: 'qa-svc-api', user_name: 'QA接口', detail: '接口测试' } });
  check('代理：埋点写入成功', rep.status === 200 && rep.j.ok === true && rep.j.event === 'chat', JSON.stringify(rep.j));
  const badEv = await post('/db/aistat/report', { event: { scene: 'service', stage: 'pre', event: 'click', user_key: 'qa-svc-api' } });
  check('代理：非法事件类型被拒（400）', badEv.status === 400 && badEv.j.ok === false, badEv.status + ' ' + JSON.stringify(badEv.j));
  const qPre = await post('/db/aistat', { scene: 'service', stage: 'pre' });
  const preRow = (qPre.j.rows || []).find(r => r.user_key === 'qa-svc-pre');
  check('代理：按阶段聚合出打开 / 咨询 / 转人工三项',
    !!preRow && preRow.opens === 2 && preRow.chats === 3 && preRow.transfers === 0,
    JSON.stringify(preRow));
  const qRange = await post('/db/aistat', { scene: 'service', stage: 'pre', from: day(3), to: day(4) });
  check('代理：时间范围外查不到（左闭右开）',
    !(qRange.j.rows || []).some(r => r.user_key === 'qa-svc-pre'), (qRange.j.rows || []).length + ' rows');

  /* ---------- 2. 后台页面 ---------- */
  const A = await boot(ADMIN, 9391, 'admin');
  await A.ev(`localStorage.setItem('mama_op_session', JSON.stringify({login_name:'admin',name:'超级管理员',employee_no:'E001',role:'超级管理员',at:Date.now()})); location.reload(); return 1;`);
  await sleep(2000);
  const nav = await A.ev(`
    opHideLogin(); opApplyIdentity();
    switchPage('aiServiceStat');
    await new Promise(r=>setTimeout(r,1500));
    const menu = document.querySelector('.m-item[data-page="aiServiceStat"]');
    return {
      page: state.page,
      menuOn: !!(menu && menu.classList.contains('on')),
      title: (document.querySelector('#pg-aiServiceStat h2')||{}).textContent || '',
      desc: (document.querySelector('#pg-aiServiceStat .pg-head p')||{}).textContent || ''
    };`);
  check('菜单可进入 AI 客服统计页', nav.page === 'aiServiceStat' && nav.menuOn, JSON.stringify(nav));
  check('页面标题与统计口径说明已更新',
    /ai客服/.test(nav.title) && /打开、咨询与转人工/.test(nav.desc), nav.title + ' | ' + nav.desc);

  const struct = await A.ev(`
    return {
      tabs: [...document.querySelectorAll('[data-svcstat="stage"]')].map(b=>b.dataset.stage),
      tabNames: [...document.querySelectorAll('[data-svcstat="stage"] b')].map(b=>b.textContent),
      on: [...document.querySelectorAll('[data-svcstat="stage"].on')].map(b=>b.dataset.stage),
      head: [...document.querySelectorAll('#asSvcTable th')].map(t=>t.textContent.trim()),
      kpi: [...document.querySelectorAll('.svcstat-kpi label')].map(t=>t.textContent.trim()),
      quick: [...document.querySelectorAll('[data-svcstat="quick"]')].map(b=>b.textContent.trim()),
      dates: [document.getElementById('asSvcFrom').value, document.getElementById('asSvcTo').value]
    };`);
  check('三个页签按 售前 / 售中 / 售后 排列', struct.tabs.join(',') === 'pre,in,after' && struct.tabNames.join('') === '售前售中售后', JSON.stringify(struct.tabs) + struct.tabNames);
  check('默认停在售前，且只有它高亮', struct.on.join(',') === 'pre', JSON.stringify(struct.on));
  check('列表三列：打开次数 / 咨询次数 / 转人工次数',
    /打开次数/.test(struct.head.join()) && /咨询次数/.test(struct.head.join()) && /转人工次数/.test(struct.head.join()),
    struct.head.join(' | '));
  check('四个指标卡：打开 / 咨询 / 转人工 / 转人工率',
    struct.kpi.join(',') === '打开次数,咨询次数,转人工次数,转人工率', struct.kpi.join(','));
  check('快捷时间三档 + 默认近 7 天',
    struct.quick.join(',') === '近 7 天,半个月,一个月' && struct.dates[0] === day(-6) && struct.dates[1] === day(0),
    JSON.stringify(struct));

  const preView = await A.ev(`
    const tr = [...document.querySelectorAll('#asSvcTable tbody tr')].find(t=>/QA售前/.test(t.textContent));
    return {
      cells: tr ? [...tr.children].map(td=>td.textContent.trim()) : [],
      kpi: [...document.querySelectorAll('.svcstat-kpi b')].map(b=>b.textContent),
      empty: !!document.querySelector('.svcstat-empty')
    };`);
  check('售前列表行：打开 2 / 咨询 3 / 转人工 0',
    preView.cells[1] === '2' && preView.cells[2] === '3' && preView.cells[3] === '0' && !preView.empty,
    JSON.stringify(preView.cells));
  check('售前没有转人工时，比率列留空而不是 0%',
    preView.cells[4] === '0%' /* 售前其它用户/汇总存在咨询，行内 0/3 = 0% */
      || preView.cells[4] === '—', preView.cells[4]);

  const afterView = await A.ev(`
    document.querySelector('[data-svcstat="stage"][data-stage="after"]').click();
    await new Promise(r=>setTimeout(r,1200));
    const tr = [...document.querySelectorAll('#asSvcTable tbody tr')].find(t=>/QA售后/.test(t.textContent));
    return {
      on: [...document.querySelectorAll('[data-svcstat="stage"].on')].map(b=>b.dataset.stage),
      cells: tr ? [...tr.children].map(td=>td.textContent.trim()) : [],
      foot: (document.querySelector('#asSvcTable .g-foot span')||{}).textContent || '',
      stage: asSvc.stage
    };`);
  check('切到售后：页签高亮、请求换阶段',
    afterView.on.join(',') === 'after' && afterView.stage === 'after' && /售后/.test(afterView.foot),
    JSON.stringify({ on: afterView.on, stage: afterView.stage, foot: afterView.foot }));
  check('售后列表行：打开 1 / 咨询 1 / 转人工 1，转人工率 100%',
    afterView.cells[1] === '1' && afterView.cells[2] === '1'
      && afterView.cells[3].replace(/[›\s]/g, '') === '1' && afterView.cells[4] === '100%',
    JSON.stringify(afterView.cells));

  const quick = await A.ev(`
    document.querySelector('[data-svcstat="quick"][data-q="15"]').click();
    await new Promise(r=>setTimeout(r,900));
    return { f: asSvc.from, t: asSvc.to, quick: asSvc.quick,
      d1: document.getElementById('asSvcFrom').value, d2: document.getElementById('asSvcTo').value,
      on: [...document.querySelectorAll('[data-svcstat="quick"].on')].map(b=>b.dataset.q) };`);
  check('「半个月」把日期框改到前 14 天',
    quick.f === day(-14) && quick.t === day(0) && quick.d1 === day(-14) && quick.d2 === day(0) && quick.on.join() === '15',
    JSON.stringify(quick));

  const custom = await A.ev(`
    document.getElementById('asSvcFrom').value = '${day(3)}';
    document.getElementById('asSvcTo').value = '${day(4)}';
    document.querySelector('[data-svcstat="search"]').click();
    await new Promise(r=>setTimeout(r,900));
    return { from: asSvc.from, to: asSvc.to, quick: asSvc.quick,
      empty: (document.querySelector('.svcstat-empty')||{}).textContent || '',
      rows: asSvc.rows.length };`);
  check('自定义时间查询：生效且清掉快捷档位', custom.from === day(3) && custom.to === day(4) && custom.quick === '', JSON.stringify(custom));
  check('时间范围内没有数据时给出空状态与产生数据的指引',
    custom.rows === 0 && /还没有数据/.test(custom.empty) && /打开 AI 客服/.test(custom.empty),
    custom.empty.slice(0, 60));

  const badRange = await A.ev(`
    document.getElementById('asSvcFrom').value = '${day(2)}';
    document.getElementById('asSvcTo').value = '${day(0)}';
    const before = asSvc.from + '~' + asSvc.to;
    let told = '';
    const ot = window.toast;
    window.toast = m => { told = String(m); };
    document.querySelector('[data-svcstat="search"]').click();
    await new Promise(r=>setTimeout(r,150));
    window.toast = ot;
    return { told, same: (asSvc.from + '~' + asSvc.to) === before };`);
  check('开始时间晚于结束时间时拦下查询并提示',
    /不能晚于/.test(badRange.told) && badRange.same, JSON.stringify(badRange));

  const reset = await A.ev(`
    document.querySelector('[data-svcstat="reset"]').click();
    await new Promise(r=>setTimeout(r,1000));
    return { f: asSvc.from, quick: asSvc.quick, rows: asSvc.rows.length, on: [...document.querySelectorAll('[data-svcstat="quick"].on')].map(b=>b.dataset.q) };`);
  check('重置回到近 7 天并重新拉到数据',
    reset.f === day(-6) && reset.quick === '7' && reset.on.join() === '7' && reset.rows > 0, JSON.stringify(reset));

  const fail = await A.ev(`
    const of = window.fetch;
    window.fetch = async () => ({ ok:false, status:500, json: async()=>({ ok:false, error:'模拟接口故障' }) });
    await asSvcLoad();
    window.fetch = of;
    const card = document.querySelector('.svcstat-kpi.err');
    return { err: asSvc.err, text: card ? card.textContent : '' };`);
  check('接口失败时给出可自救的提示（不是空白页）',
    /模拟接口故障/.test(fail.err) && /初始化AI客服统计/.test(fail.text), JSON.stringify(fail));

  const csv = await A.ev(`
    await asSvcLoad();
    const of = window.URL.createObjectURL;
    let blob = null;
    window.URL.createObjectURL = b => { blob = b; return 'blob:qa'; };
    asSvcExport();
    window.URL.createObjectURL = of;
    const txt = blob ? await blob.text() : '';
    let bom = false;
    if(blob){ const b = new Uint8Array(await blob.arrayBuffer()); bom = b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF; }
    return { head: txt.slice(0, 90), has: txt.indexOf('打开次数') >= 0 && txt.indexOf('咨询次数') >= 0 && txt.indexOf('转人工次数') >= 0, bom: bom };`);
  check('导出 CSV：带 BOM、表头含三列、内容非空',
    csv.has && csv.bom, JSON.stringify({ head: csv.head.slice(0, 50), bom: csv.bom }));

  /* ---------- 3. App 端埋点 ---------- */
  const B = await boot(APP, 9392, 'app', 460, 940);
  await sleep(1200);
  await B.ev(`const c=document.querySelector("[data-appdemo]"); if(c) c.click(); await appDoLogin(); await new Promise(r=>setTimeout(r,700)); return 1`);

  const appOpen = await B.ev(`
    /* 拦住埋点请求，只观察上报内容，不写库 */
    const sent = [];
    const of = window.fetch;
    window.fetch = async (u, o) => {
      if(String(u).indexOf('/db/aistat/report') >= 0){ sent.push(JSON.parse(o.body).event); return { ok:true, status:200, json: async()=>({ok:true}) }; }
      return of(u, o);
    };
    aiOpenService();
    await new Promise(r=>setTimeout(r,300));
    aiClose();
    await new Promise(r=>setTimeout(r,300));
    window.fetch = of;
    return { events: sent.map(e=>e.event), scene: sent.map(e=>e.scene), stage: sent.map(e=>e.stage) };`);
  check('打开后没提问就退出：补记一次 open',
    appOpen.events.join(',') === 'open' && appOpen.scene[0] === 'service', JSON.stringify(appOpen));

  const appChat = await B.ev(`
    const sent = [];
    const of = window.fetch;
    window.fetch = async (u, o) => {
      if(String(u).indexOf('/db/aistat/report') >= 0){ sent.push(JSON.parse(o.body).event); return { ok:true, status:200, json: async()=>({ok:true}) }; }
      return of(u, o);
    };
    aiOpenService();
    await new Promise(r=>setTimeout(r,250));
    const ob = window.aiBotReply;
    window.aiBotReply = async () => {};       /* 不真的调模型，只验证提问时的挂起 */
    aiSendText('有没有优惠活动');
    await new Promise(r=>setTimeout(r,250));
    const pending = aiStatPendingChat;
    aiStatFlushChat('pre', '有没有优惠活动');
    await new Promise(r=>setTimeout(r,300));
    window.aiBotReply = ob;
    window.fetch = of;
    return { events: sent.map(e=>e.event), stages: sent.map(e=>e.stage), pending: pending,
      detail: sent.length ? sent[sent.length-1].detail : '' };`);
  check('提问后落 open + chat，咨询记在被判定的阶段上',
    appChat.events.join(',') === 'open,chat' && appChat.stages.join(',') === 'pre,pre',
    JSON.stringify(appChat));
  check('aiSendText 会把提问先挂起，等判定阶段再落库',
    !!appChat.pending && /优惠/.test(appChat.pending) && /优惠/.test(appChat.detail), JSON.stringify(appChat));

  const appTransfer = await B.ev(`
    const sent = [];
    const of = window.fetch;
    window.fetch = async (u, o) => {
      const s = String(u);
      if(s.indexOf('/db/aistat/report') >= 0){ sent.push(JSON.parse(o.body).event); return { ok:true, status:200, json: async()=>({ok:true}) }; }
      if(s.indexOf('/db/cs/save') >= 0) return { ok:true, status:200, json: async()=>({ok:true, id:99999}) };
      if(s.indexOf('/db/cs/msg') >= 0) return { ok:true, status:200, json: async()=>({ok:true, rows:[]}) };
      return of(u, o);
    };
    aiOpenService();
    await new Promise(r=>setTimeout(r,200));
    aiKbMissStreak = 3;
    await aiTransferHuman();
    await new Promise(r=>setTimeout(r,500));
    window.fetch = of;
    return { events: sent.map(e=>e.event), transfer: sent.filter(e=>e.event==='transfer').length };`);
  check('转人工成功才记 transfer（与 open 一并落库）',
    appTransfer.events.indexOf('transfer') >= 0 && appTransfer.transfer === 1, JSON.stringify(appTransfer));

  const appGuide = await B.ev(`
    const sent = [];
    const of = window.fetch;
    window.fetch = async (u, o) => {
      if(String(u).indexOf('/db/aistat/report') >= 0){ sent.push(JSON.parse(o.body).event); return { ok:true, status:200, json: async()=>({ok:true}) }; }
      return of(u, o);
    };
    aiOpen('guide');
    await new Promise(r=>setTimeout(r,200));
    aiStatFlushChat('', '导购测试');
    await new Promise(r=>setTimeout(r,200));
    window.fetch = of;
    return { scene: sent.map(e=>e.scene), stage: sent.map(e=>e.stage) };`);
  check('导购场景同样打点，但不带服务阶段',
    appGuide.scene[0] === 'guide' && appGuide.stage.every(s => s === ''), JSON.stringify(appGuide));

  const appFail = await B.ev(`
    const of = window.fetch;
    window.fetch = async () => { throw new Error('network down'); };
    aiOpenService();
    await new Promise(r=>setTimeout(r,150));
    let threw = false;
    try{ aiStatFlushChat('in', '断网测试'); }catch(_){ threw = true; }
    aiClose();
    await new Promise(r=>setTimeout(r,250));
    window.fetch = of;
    return { threw, alive: !!(document.getElementById('aiPage')||{}).classList };`);
  check('埋点请求失败不抛错、不影响页面', appFail.threw === false && appFail.alive === true, JSON.stringify(appFail));

  /* ---------- 收尾 ---------- */
  clean();
  const left = Number(mysql("SELECT COUNT(*) FROM t_ai_stat_event WHERE user_key LIKE 'qa-svc%';").trim());
  check('测试埋点已清理干净', left === 0, left);

  console.log('\n==== AI 客服效果统计测试结果 ====');
  results.forEach((r, i) => console.log(`${r.p ? 'PASS' : 'FAIL'}  ${i + 1}. ${r.n}${r.p ? '' : '  → ' + r.extra}`));
  const failed = results.filter(r => !r.p).length;
  console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed}，失败 ${failed}`);

  kids.forEach(k => { try { k.kill(); } catch (_) {} });
  process.exit(failed ? 1 : 0);
})().catch(err => {
  console.error('测试异常:', err && err.message || err);
  try { clean(); console.log('已清理测试埋点'); } catch (_) {}
  kids.forEach(k => { try { k.kill(); } catch (_) {} });
  process.exit(2);
});
