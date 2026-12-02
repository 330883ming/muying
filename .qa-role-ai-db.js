/* 角色权限 + AI 配置（模型槽位 / 运营小助手）落库验证
   覆盖：
   1) 四张新表存在，员工表补 role_id
   2) 接口：/db/roles、/db/ai/models（密钥只回尾号）、/db/ai/model/key、/db/ai/assist
   3) 运营端首次加载把默认角色权限种进库（t_role_perm 有行且与菜单页面一致）
   4) 角色增删：新增入库并回填 ID、勾页面权限写库、刷新后从库读回、系统内置不可删
   5) 模型槽位：保存密钥入库、列表不回明文、单独取明文、刷新后读回、清除密钥
   6) 运营小助手：改开场白入库、刷新后从库读回
   运行：node .qa-role-ai-db.js（需本地代理 8787、MySQL、Edge）
   测试数据：QA 角色 / QA 密钥，跑完清理并恢复原值 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const ADMIN = 'http://127.0.0.1:8787/admin.html';
const CFG = { host: '127.0.0.1', port: '3306', user: 'root', password: 'm240511', database: 'mama_shop' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (n, p, extra) => results.push({ n, p: !!p, extra: extra === undefined ? '' : String(extra) });
const kids = [];

function mysql(sql) {
  return execFileSync(MYSQL, ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4', 'mama_shop', '-r', '-N', '-e', sql],
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}
const num = sql => Number(String(mysql(sql)).trim()) || 0;
const val = sql => String(mysql(sql)).trim();

async function post(p, body) {
  const r = await fetch('http://127.0.0.1:8787' + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, CFG, body || {}))
  });
  return { status: r.status, j: await r.json() };
}

async function boot(port, tag) {
  const profile = path.join(os.tmpdir(), 'wb-qa-raidb-' + tag + '-' + port + '-' + Date.now());
  fs.rmSync(profile, { recursive: true, force: true });
  const child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--window-size=1280,1000', '--force-device-scale-factor=1', ADMIN], { stdio: 'ignore' });
  kids.push(child);
  let target;
  for (let i = 0; i < 90; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
      if (target) break;
    } catch (_) {}
    await sleep(250);
  }
  if (!target) throw new Error('CDP 未就绪 port=' + port);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pending = new Map();
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
    }
  };
  const send = (method, params) => new Promise((res, rej) => {
    const id = ++seq; pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
  await send('Runtime.enable'); await send('Page.enable');
  const ev = async expr => {
    const r = await send('Runtime.evaluate', {
      expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true, userGesture: true
    });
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
  await sleep(600);
  return { child, ws, send, ev };
}

(async () => {
  let B = null;
  const QA_ROLE = 'QA角色-' + String(Date.now()).slice(-6);
  const QA_KEY = 'sk-qa-role-ai-db-1234567890';
  let qaRoleId = 0;
  let oldKey = '', oldGreeting = '';
  try {
    /* ---------- 0. 记录原值，便于收尾恢复 ---------- */
    oldKey = val(`SELECT api_key FROM t_ai_model WHERE slot='deepseek';`);
    oldGreeting = val(`SELECT greeting FROM t_ai_assist_role WHERE role_key='__default__';`);
    mysql(`DELETE FROM t_role WHERE name LIKE 'QA角色-%';
      DELETE FROM t_ai_assist_role WHERE role_key LIKE 'QA-%';`);

    /* ---------- 1. 表结构 ---------- */
    const tbls = val(`SELECT GROUP_CONCAT(table_name) FROM information_schema.tables
      WHERE table_schema=DATABASE() AND table_name IN ('t_role','t_role_perm','t_ai_assist_role','t_ai_model');`).split(',');
    check('建表：t_role / t_role_perm / t_ai_assist_role / t_ai_model 都存在',
      tbls.length === 4, tbls.join(','));
    check('建表：t_employee 补上 role_id 列',
      num(`SELECT COUNT(*) FROM information_schema.columns
        WHERE table_schema=DATABASE() AND table_name='t_employee' AND column_name='role_id';`) === 1);
    check('数据：内置 4 个角色已入库', num(`SELECT COUNT(*) FROM t_role WHERE is_system=1;`) === 4);
    check('数据：员工表 role_id 已回填',
      num(`SELECT COUNT(*) FROM t_employee WHERE role_id IS NULL;`) === 0,
      num(`SELECT COUNT(*) FROM t_employee WHERE role_id IS NULL;`) + ' 行未回填');

    /* ---------- 2. 接口 ---------- */
    const roles = await post('/db/roles', {});
    const roleNames = (roles.j.rows || []).map(r => r.name);
    check('接口：/db/roles 返回库里的角色（内置 4 个齐全）',
      roles.j.ok && ['超级管理员', '运营管理员', '客服专员', '数据查看员'].every(n => roleNames.indexOf(n) >= 0),
      JSON.stringify(roleNames));
    check('接口：超管标记 all=true 且不落权限行',
      (roles.j.rows || []).some(r => r.name === '超级管理员' && r.all && Object.keys(r.perms).length === 0));

    const models = await post('/db/ai/models', {});
    check('接口：/db/ai/models 返回模型槽位', models.j.ok && models.j.total >= 2, JSON.stringify(models.j).slice(0, 160));
    check('接口：模型列表不回明文密钥',
      (models.j.rows || []).every(r => !('key' in r) && typeof r.keyTail === 'string'),
      JSON.stringify((models.j.rows[0] || {})).slice(0, 160));

    /* ---------- 3. 运营端加载 → 权限种进库 ---------- */
    B = await boot(9461, 'admin');
    await B.ev(`document.querySelector('#opLoginName').value='emp0001';
      document.querySelector('#opLoginPwd').value='123456';
      document.querySelector('#loginBtn').click(); return 1;`);
    await sleep(3200);
    check('同步：运营端加载后角色权限已写入 t_role_perm（不再只存浏览器）',
      num(`SELECT COUNT(*) FROM t_role_perm;`) > 0, num(`SELECT COUNT(*) FROM t_role_perm;`) + ' 行');
    check('同步：运营管理员在库里有「订单管理」页面权限',
      num(`SELECT COUNT(*) FROM t_role_perm p JOIN t_role r ON r.id=p.role_id
        WHERE r.name='运营管理员' AND p.page_id='order';`) === 1,
      val(`SELECT JSON_EXTRACT(ops,'$') FROM t_role_perm p JOIN t_role r ON r.id=p.role_id
        WHERE r.name='运营管理员' AND p.page_id='order';`));
    check('同步：运营小助手 5 个角色人设已入库',
      num(`SELECT COUNT(*) FROM t_ai_assist_role;`) >= 5,
      num(`SELECT COUNT(*) FROM t_ai_assist_role;`) + ' 行');

    /* ---------- 4. 角色新增 / 权限 / 读回 / 删除 ---------- */
    await B.ev(`switchPage('settings'); return 1;`);
    await sleep(800);
    await B.ev(`document.querySelector('[data-stab="role"]').click(); return 1;`);
    await sleep(900);

    const added = await B.ev(`
      let n = 0;
      window.prompt = () => (n++ === 0 ? '${QA_ROLE}' : 'QA 临时角色');
      document.querySelector('[data-roleadd]').click();
      await new Promise(r=>setTimeout(r,1500));
      const r = roleState.roles.find(x=>x.name==='${QA_ROLE}');
      return { id: r ? r.id : 0, total: roleState.roles.length, cur: roleState.current };`);
    check('新增角色：前端拿到库分配的 ID 且与当前选中一致',
      added.id > 0 && added.cur === added.id, JSON.stringify(added));
    qaRoleId = num(`SELECT id FROM t_role WHERE name='${QA_ROLE}';`);
    check('新增角色：t_role 已落库且 ID 与前端一致',
      qaRoleId > 0 && qaRoleId === added.id, 'db=' + qaRoleId + ' ui=' + added.id);

    const permed = await B.ev(`
      const cb = document.querySelector('[data-rolepage="goods"]');
      if(!cb) return { err:'没有商品基本信息页面' };
      cb.click();
      await new Promise(r=>setTimeout(r,1200));
      const r = roleState.roles.find(x=>x.id===${qaRoleId});
      return { perms: r ? Object.keys(r.perms) : [] };`);
    check('勾选权限：前端记录商品基本信息页面',
      (permed.perms || []).indexOf('goods') >= 0, JSON.stringify(permed));
    check('勾选权限：t_role_perm 写入该页面（带父模块与页面名）',
      num(`SELECT COUNT(*) FROM t_role_perm WHERE role_id=${qaRoleId} AND page_id='goods';`) === 1 &&
      val(`SELECT group_id FROM t_role_perm WHERE role_id=${qaRoleId} AND page_id='goods';`) === 'goods' &&
      val(`SELECT page_name FROM t_role_perm WHERE role_id=${qaRoleId} AND page_id='goods';`) === '商品基本信息',
      val(`SELECT CONCAT(group_id,'|',page_name,'|',ops) FROM t_role_perm WHERE role_id=${qaRoleId} AND page_id='goods';`));

    /* 刷新：角色与权限应全部从库读回 */
    await B.send('Page.reload', { ignoreCache: true });
    await sleep(4200);
    const after = await B.ev(`
      const r = roleState.roles.find(x=>x.name==='${QA_ROLE}');
      return { has: !!r, perms: r ? Object.keys(r.perms) : [], total: roleState.roles.length };`);
    check('刷新读回：QA 角色仍在且来自数据库', after.has && after.total === added.total, JSON.stringify(after));
    check('刷新读回：商品基本信息权限从库恢复', (after.perms || []).indexOf('goods') >= 0, JSON.stringify(after.perms));

    const delSys = await post('/db/role/delete', { id: 1 });
    check('保护：系统内置角色不允许删除',
      delSys.j.ok === false && /内置/.test(delSys.j.error || ''), JSON.stringify(delSys.j));

    await B.ev(`switchPage('settings'); return 1;`);
    await sleep(600);
    await B.ev(`document.querySelector('[data-stab="role"]').click(); return 1;`);
    await sleep(800);
    const del = await B.ev(`
      window.confirm = () => true;
      const it = [...document.querySelectorAll('[data-roleid]')].find(b=>b.textContent.includes('${QA_ROLE}'));
      if(it) it.click();
      await new Promise(r=>setTimeout(r,500));
      document.querySelector('[data-roledel]').click();
      await new Promise(r=>setTimeout(r,1500));
      return { left: roleState.roles.filter(x=>x.name==='${QA_ROLE}').length };`);
    check('删除角色：前端已移除', del.left === 0, JSON.stringify(del));
    check('删除角色：t_role 已删除', num(`SELECT COUNT(*) FROM t_role WHERE name='${QA_ROLE}';`) === 0);
    check('删除角色：权限行级联清空', num(`SELECT COUNT(*) FROM t_role_perm WHERE role_id=${qaRoleId};`) === 0);

    /* ---------- 5. 模型槽位 ---------- */
    await B.ev(`document.querySelector('[data-stab="llm"]').click(); return 1;`);
    await sleep(900);
    const saved = await B.ev(`
      state.llm.model = 'deepseek';
      const inp = document.querySelector('#settingsBody [data-llm="key"]');
      if(!inp) return { err:'没有密钥输入框' };
      inp.value = '${QA_KEY}';
      inp.dispatchEvent(new Event('input',{bubbles:true}));
      llmAction('save');
      await new Promise(r=>setTimeout(r,1800));
      return { key: (llmConfigs['deepseek']||{}).key || '', model: state.llm.model };`);
    check('模型保存：密钥写入 t_ai_model',
      val(`SELECT api_key FROM t_ai_model WHERE slot='deepseek';`) === QA_KEY, JSON.stringify(saved).slice(0, 120));

    const listed = await post('/db/ai/models', {});
    const ds = (listed.j.rows || []).find(r => r.slot === 'deepseek') || {};
    check('模型列表：只回尾号、不回明文', ds.keySet === true && ds.keyTail === QA_KEY.slice(-4) && !('key' in ds),
      JSON.stringify(ds).slice(0, 160));
    const keyApi = await post('/db/ai/model/key', { slot: 'deepseek' });
    check('模型密钥：单独取明文接口可用', keyApi.j.ok && keyApi.j.key === QA_KEY, JSON.stringify(keyApi.j).slice(0, 120));

    await B.send('Page.reload', { ignoreCache: true });
    await sleep(5000);
    const back = await B.ev(`
      const c = llmConfigs['deepseek'] || {};
      return { key: c.key || '', api: c.api || '', def: !!c.def };`);
    check('刷新读回：模型密钥从库恢复到前端', back.key === QA_KEY, JSON.stringify(back).slice(0, 160));

    const cleared = await post('/db/ai/model/clear', { slot: 'deepseek' });
    check('清除密钥：库里 api_key 置空且连通标记复位',
      cleared.j.ok && val(`SELECT api_key FROM t_ai_model WHERE slot='deepseek';`) === '' &&
      num(`SELECT connected FROM t_ai_model WHERE slot='deepseek';`) === 0, JSON.stringify(cleared.j));

    /* ---------- 6. 运营小助手 ---------- */
    await B.ev(`switchPage('settings'); return 1;`);
    await sleep(600);
    await B.ev(`document.querySelector('[data-stab="ai"]').click(); return 1;`);
    await sleep(700);
    await B.ev(`document.querySelector('[data-asc="assistant"]').click(); return 1;`);
    await sleep(900);
    const newGreet = 'QA 小助手开场白 ' + String(Date.now()).slice(-5);
    const asSaved = await B.ev(`
      const g = document.querySelector('#settingsBody [data-aac="greeting"]');
      if(!g) return { err:'没有开场白输入框' };
      g.value = '${newGreet}';
      aacAction('save');
      await new Promise(r=>setTimeout(r,1400));
      return { v: g.value };`);
    check('助手保存：开场白写入 t_ai_assist_role',
      val(`SELECT greeting FROM t_ai_assist_role WHERE role_key='__default__';`) === newGreet,
      JSON.stringify(asSaved).slice(0, 120) + ' db=' + val(`SELECT greeting FROM t_ai_assist_role WHERE role_key='__default__';`).slice(0, 30));

    await B.send('Page.reload', { ignoreCache: true });
    await sleep(4500);
    const asBack = await B.ev(`
      switchPage('settings');
      await new Promise(r=>setTimeout(r,400));
      document.querySelector('[data-stab="ai"]').click();
      await new Promise(r=>setTimeout(r,400));
      document.querySelector('[data-asc="assistant"]').click();
      await new Promise(r=>setTimeout(r,700));
      const g = document.querySelector('#settingsBody [data-aac="greeting"]');
      return { v: g ? g.value : '' };`);
    check('助手读回：刷新后开场白来自数据库', asBack.v === newGreet, JSON.stringify(asBack).slice(0, 160));

  } catch (e) {
    check('脚本执行未抛异常', false, e.message);
  } finally {
    /* 收尾：删 QA 角色、恢复密钥与开场白 */
    try {
      mysql(`DELETE FROM t_role WHERE name LIKE 'QA角色-%';
        DELETE FROM t_ai_assist_role WHERE role_key LIKE 'QA-%';`);
      if (oldKey) mysql(`UPDATE t_ai_model SET api_key='${oldKey}' WHERE slot='deepseek';`);
      else mysql(`UPDATE t_ai_model SET api_key='',connected=0,validated=0 WHERE slot='deepseek';`);
      if (oldGreeting) mysql(`UPDATE t_ai_assist_role SET greeting='${oldGreeting.replace(/'/g, "''")}' WHERE role_key='__default__';`);
      /* 上一次 QA 可能已污染兜底开场白：这里固定恢复成内置默认文案 */
      mysql(`UPDATE t_ai_assist_role
        SET greeting='你好，我是运营小助手～可以问我订单状态、商品同步、客服知识库或后台操作路径。'
        WHERE role_key='__default__' AND greeting LIKE 'QA%';`);
    } catch (_) {}
    kids.forEach(k => { try { k.kill(); } catch (_) {} });
    const pass = results.filter(r => r.p).length;
    console.log('\n===== 角色权限 + AI 配置落库 =====');
    results.forEach(r => console.log((r.p ? 'PASS ' : 'FAIL ') + r.n + (r.p || !r.extra ? '' : '  << ' + r.extra)));
    console.log(`\n${pass}/${results.length} 通过`);
    process.exit(pass === results.length ? 0 : 1);
  }
})();
