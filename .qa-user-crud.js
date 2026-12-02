const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9341;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-ucrud-' + Date.now());
const URL_APP = 'http://127.0.0.1:8787/admin.html';

const sleep = ms => new Promise(r => setTimeout(r, ms));
let child;

async function waitForTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find(t => t.type === 'page');
      if (page && page.webSocketDebuggerUrl) return page;
    } catch (_) {}
    await sleep(250);
  }
  throw new Error('CDP 未就绪');
}

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let seq = 0;
  const pending = new Map();
  const ready = new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
    }
  };
  const send = (method, params) => new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
  return { ws, ready, send };
}

(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check',
    '--window-size=1440,900', '--disable-extensions', URL_APP], { stdio: 'ignore' });

  const target = await waitForTarget();
  const { send, ready } = cdp(target.webSocketDebuggerUrl);
  await ready;
  await send('Runtime.enable');
  await send('Page.enable');

  async function ev(expr, timeoutMsg) {
    const r = await send('Runtime.evaluate', {
      expression: `(async()=>{${expr}})()`,
      awaitPromise: true, returnByValue: true, userGesture: true
    });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails.exception && (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value);
      throw new Error((timeoutMsg ? timeoutMsg + ' → ' : '') + (d || r.exceptionDetails.text));
    }
    return r.result.value;
  }

  async function waitReady() {
    for (let i = 0; i < 80; i++) {
      try {
        const ok = await ev(`return document.readyState`);
        if (ok === 'complete') return;
      } catch (_) {}
      await sleep(200);
    }
    throw new Error('页面加载超时');
  }

  const results = [];
  const check = (name, pass, extra) => {
    results.push({ name, pass, extra: extra === undefined ? '' : String(extra) });
  };

  await waitReady();
  await sleep(600);

  await ev(`
    localStorage.setItem('mama_op_session', JSON.stringify({login_name:'admin',name:'超级管理员',employee_no:'E001',role:'超级管理员',at:Date.now()}));
    location.reload();
    return 'ok';
  `);
  await sleep(1500);
  await waitReady();
  await sleep(900);

  const boot = await ev(`
    opHideLogin(); opApplyIdentity(); switchPage('user');
    await loadUsers({silent:true});
    return { rows: USERS.length, page: state.page };
  `);
  check('进入用户管理并同步数据', boot && boot.page === 'user' && boot.rows > 0, JSON.stringify(boot));

  const dom = await ev(`
    return {
      th: document.querySelectorAll('#userBody table.gt thead th').length,
      ck: document.querySelectorAll('#userBody .u-ck').length,
      hasAll: !!document.querySelector('#uCkAll'),
      ops: [...document.querySelectorAll('#userBody tbody tr:first-child .op-btn')].map(b=>b.textContent.trim()),
      addBtn: !!document.querySelector('#pg-user [data-uop="add"]'),
      addTxt: (document.querySelector('#pg-user .pg-actions')||{}).textContent || '',
      batchHidden: getComputedStyle(document.querySelector('#uBatchBtn')).display === 'none'
    };
  `);
  check('表格新增勾选列 + 操作列三个按钮', dom.th === 8 && dom.ck === Math.min(10, boot.rows) && dom.ops.join('/') === '详情/编辑/删除', JSON.stringify(dom));
  check('用户管理没有「新增用户」入口（账号只由 App 注册产生）',
    !dom.addBtn && dom.addTxt.indexOf('新增') < 0 && dom.batchHidden, JSON.stringify(dom));

  /* 直接调 openUserForm(0) 也不能打开新增弹窗 */
  const addTry = await ev(`
    const t0 = document.querySelector('#toast') ? document.querySelector('#toast').textContent : '';
    openUserForm(0);
    const shown = document.querySelector('#uFormMask').classList.contains('show');
    const t1 = document.querySelector('#toast') ? document.querySelector('#toast').textContent : '';
    hideMask('#uFormMask');
    return { shown, t1, changed: t1 !== t0 };
  `);
  check('强行调新增也不弹窗，并提示去 App 注册', !addTry.shown && /不支持新增/.test(addTry.t1), JSON.stringify(addTry));

  /* 测试用户走 App 注册接口造（后台 UI 已不提供新增），再验证编辑 / 删除 */
  const TEST_PHONE = '13900000098';
  await ev(`
    await fetch(LLM_PROXY + '/db/register', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ ...dbCfg(), nickname:'QA测试号', phone:'${TEST_PHONE}', loginPwd:'123456', baby_month:7 })
    });
    await loadUsers({silent:true});
    return 1;
  `);
  const addRes = await ev(`
    const u = USERS.find(x=>x.phone==='${TEST_PHONE}');
    return { found: !!u, id: u && u.id, level: u && u.level, points: u && u.points, baby: u && u.baby_month };
  `);
  check('App 注册产生的账号能同步进后台列表', addRes.found && addRes.level === '普通用户' && Number(addRes.baby) === 7, JSON.stringify(addRes));

  const id = addRes.id;
  const editRes = await ev(`
    openUserForm(${id});
    const before = {
      title: document.querySelector('#uFormTitle').textContent,
      levelShown: getComputedStyle(document.querySelector('#ufLevelWrap')).display !== 'none',
      pwdLabel: document.querySelector('#ufPwdLabel').textContent,
      nick: document.querySelector('#ufNick').value
    };
    document.querySelector('#ufNick').value = 'QA测试号改';
    document.querySelector('#ufLevel').value = '会员';
    document.querySelector('#ufPoints').value = '250';
    await saveUserForm();
    const u = USERS.find(x=>Number(x.id)===${id});
    return { before, nick: u && u.nickname, level: u && u.level, points: u && u.points, len: USERS.length };
  `);
  check('编辑弹窗回填并保存（昵称/等级/积分），标题为「编辑用户」',
    editRes.nick === 'QA测试号改' && editRes.level === '会员' && Number(editRes.points) === 250
      && editRes.before.levelShown && editRes.before.title === '编辑用户' && editRes.before.pwdLabel === '重置密码',
    JSON.stringify(editRes));

  const delRes = await ev(`
    openUserDel([${id}]);
    const open = document.querySelector('#uDelMask').classList.contains('show');
    const txt = document.querySelector('#uDelTarget').textContent;
    await confirmDelUsers();
    return { open, txt, gone: !USERS.some(x=>Number(x.id)===${id}), maskClosed: !document.querySelector('#uDelMask').classList.contains('show') };
  `);
  check('删除弹窗 → 确认删除 → 列表移除', delRes.open && delRes.txt.includes('1 个账号') && delRes.gone && delRes.maskClosed, JSON.stringify(delRes));

  const batch = await ev(`
    switchPage('user');
    await loadUsers({silent:true});
    document.querySelector('#uCkAll').click();
    const cnt = uSelIds.size;
    const btn = document.querySelector('#uBatchBtn');
    const visible = getComputedStyle(btn).display !== 'none';
    const label = btn.textContent;
    document.querySelector('#uCkAll').click();
    return { cnt, visible, label, after: uSelIds.size };
  `);
  check('全选 → 批量删除按钮出现并计数 → 取消全选', batch.cnt > 0 && batch.visible && batch.label.includes(String(batch.cnt)) && batch.after === 0, JSON.stringify(batch));

  const consoleErrs = await ev(`
    return (window.__qaErr || []).length;
  `).catch(() => 0);

  console.log('\n==== 用户管理 CRUD 自动化结果 ====');
  results.forEach((r, i) => console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${i + 1}. ${r.name}${r.pass ? '' : '  → ' + r.extra}`));
  const failed = results.filter(r => !r.pass).length;
  console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed}，失败 ${failed}`);

  const dbCount = await ev(`return USERS.length;`).catch(() => -1);
  console.log('页面当前用户数:', dbCount);

  try { await send('Browser.close'); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch(async err => {
  console.error('测试异常:', err && err.message || err);
  try { child && child.kill(); } catch (_) {}
  process.exit(2);
});
