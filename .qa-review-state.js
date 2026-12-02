/* 商品详情评论状态机 端到端测试
   覆盖：reply_at/reply2/reply2_at 字段、四态(无评论/有评论/有回复/追加回复)接口判定、
        追加回复接口校验(本人/他人/重复/无回复/未登录)、can_followup、
        App 登录打开商品详情的状态机流转条渲染、本人追评落库与状态推进、取消与未登录提示。
   运行：node .qa-review-state.js（需本地代理 8787、MySQL、Edge）
   说明：写入测试后恢复原状；测试账号 13800000001。
   状态机节点商品：11=无评论 1=有评论 3=有回复(评价53可追评) 2/7=追加回复。 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const APP = 'http://127.0.0.1:8787/index.html';
const PROXY = 'http://127.0.0.1:8787';
const CFG = { host: '127.0.0.1', user: 'root', password: 'm240511', database: 'mama_shop' };
const PHONE = '13800000001';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });
const kids = [];

function mysql(sql) {
  return execFileSync(MYSQL, ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4', 'mama_shop', '-r', '-N', '-e', sql],
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}
const num = sql => Number(String(mysql(sql)).trim()) || 0;
const val = sql => String(mysql(sql)).trim();
const post = async (p, body) => {
  const r = await fetch(PROXY + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, CFG, body))
  });
  return r.json();
};

async function boot(url, port) {
  const profile = path.join(os.tmpdir(), 'wb-qa-rs-' + port + '-' + Date.now());
  fs.rmSync(profile, { recursive: true, force: true });
  const child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--window-size=430,900', '--force-device-scale-factor=1', 'about:blank'], { stdio: 'ignore' });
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
  if (!target) throw new Error('CDP 未就绪');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pending = new Map();
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const resolve = pending.get(m.id); pending.delete(m.id); resolve(m.result); }
  };
  const send = (method, params) => new Promise(resolve => {
    const id = ++seq; pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url });
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true });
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
  await sleep(1200);
  return { ev, child };
}

(async () => {
  let ui;
  const RID = 53;           // 商品3 小满妈妈 有回复无追评 → 可追评
  const FOLLOW_GOODS = 3;
  const FU_TEXT = 'QA追评：按店家建议换了夜用款，宝宝一觉到天亮，非常感谢！';
  try {
    /* ========== 1. 表结构 ========== */
    check('reply_at 字段存在', num("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_comment' AND COLUMN_NAME='reply_at'") === 1);
    check('reply2 字段存在', num("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_comment' AND COLUMN_NAME='reply2'") === 1);
    check('reply2_at 字段存在', num("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_comment' AND COLUMN_NAME='reply2_at'") === 1);

    /* ========== 2. 接口：四态判定 ========== */
    const g11 = await post('/db/goods/reviews', { goods_id: 11, phone: PHONE });
    check('商品11=无评论态(step0)', g11.ok && g11.machine.state === '无评论' && g11.machine.step === 0, g11.machine && g11.machine.state);

    const g1 = await post('/db/goods/reviews', { goods_id: 1, phone: PHONE });
    check('商品1=有评论态(step1)', g1.ok && g1.machine.state === '有评论' && g1.machine.step === 1, g1.machine && g1.machine.state);

    const g3 = await post('/db/goods/reviews', { goods_id: 3, phone: PHONE });
    check('商品3=有回复态(step2)', g3.ok && g3.machine.state === '有回复' && g3.machine.step === 2, g3.machine && g3.machine.state);
    check('状态机 next=追加回复', g3.ok && g3.machine.next === '追加回复', g3.machine && g3.machine.next);
    check('states 四态齐全', g3.ok && JSON.stringify(g3.machine.states) === JSON.stringify(['无评论', '有评论', '有回复', '追加回复']));

    const g2 = await post('/db/goods/reviews', { goods_id: 2, phone: PHONE });
    check('商品2=追加回复终态(step3)', g2.ok && g2.machine.state === '追加回复' && g2.machine.step === 3, g2.machine && g2.machine.state);
    check('终态 next 为空', g2.ok && g2.machine.next === '');
    const fuRow = g2.rows.find(r => Number(r.id) === 52);
    check('评价行带 state=追加回复', !!fuRow && fuRow.state === '追加回复', fuRow && fuRow.state);
    check('评价行带 reply2 内容', !!fuRow && fuRow.reply2.indexOf('谢谢店家') >= 0);
    check('评价行带 reply2_at 时间', !!fuRow && !!fuRow.reply2_at, fuRow && fuRow.reply2_at);
    check('评价行带 reply_at 时间', !!fuRow && !!fuRow.reply_at);

    /* ========== 3. can_followup：本人已通过且商家已回复且未追评 ========== */
    const r53 = g3.rows.find(r => Number(r.id) === RID);
    check('本人可追评评价 can_followup=true', !!r53 && r53.can_followup === true, r53 && r53.can_followup);
    const g3other = await post('/db/goods/reviews', { goods_id: 3, phone: '13800000002' });
    const r53o = g3other.rows.find(r => Number(r.id) === RID);
    check('他人对同评价 can_followup=false', !!r53o && r53o.can_followup === false, r53o && r53o.can_followup);

    /* ========== 4. 追加回复接口校验 ========== */
    const bad1 = await post('/db/review/followup', { phone: '13800000002', id: RID, content: '冒充他人追评' });
    check('他人追评被拒', !bad1.ok && /只能给自己/.test(bad1.error), bad1.error);
    const bad2 = await post('/db/review/followup', { phone: PHONE, id: 52, content: '重复追评' });
    check('重复追评被拒', !bad2.ok && /已经追评过/.test(bad2.error), bad2.error);
    const bad3 = await post('/db/review/followup', { phone: PHONE, id: 85, content: '这条没回复' });
    check('无商家回复追评被拒', !bad3.ok, bad3.error);
    const bad4 = await post('/db/review/followup', { phone: '', id: RID, content: '未登录追评' });
    check('未登录追评被拒(400)', !bad4.ok);

    /* ========== 5. UI：登录 + 商品详情状态机渲染 ========== */
    ui = await boot(APP, 9388);
    await sleep(2600);
    await ui.ev(`document.querySelector('#appLoginPhone').value='${PHONE}';document.querySelector('#appLoginPwd').value='123456';return 1;`);
    await ui.ev(`await appDoLogin(); return localStorage.getItem('mama_app_session')`);
    await sleep(2200);
    check('登录成功', !!(await ui.ev(`return localStorage.getItem('mama_app_session')`)));

    /* 打开商品3（有回复态）详情 */
    await ui.ev(`return window.appOpenDetail(3)`);
    await sleep(1800);
    /* App 端已按需求移除「评论状态机」面板：只保留评价列表与徽章，这里反向校验不再渲染 */
    const noSm = await ui.ev(`return {
      nodes: document.querySelectorAll('#pdRvInner .pd-sm-node').length,
      text: (document.querySelector('#pdRvInner').textContent || '').indexOf('评论状态机') >= 0 };`);
    check('详情不再渲染评论状态机面板', noSm.nodes === 0 && !noSm.text, JSON.stringify(noSm));
    const smBadge = await ui.ev(`return [...document.querySelectorAll('#pdRvInner .pd-rv-badge')].map(x=>x.textContent.trim()).join('|')`);
    check('评价徽章沿用状态语义（含商家已回复）', smBadge.indexOf('商家已回复') >= 0, smBadge);
    const hasFuBtn = await ui.ev(`return !!document.querySelector('#pdRvInner [data-rvfu="53"]')`);
    check('本人评价显示追加回复按钮', hasFuBtn);

    /* 点击追加回复 → 输入 → 发送 */
    await ui.ev(`return document.querySelector('#pdRvInner [data-rvfu="53"]').click()`);
    await sleep(300);
    const hasTa = await ui.ev(`return !!document.querySelector('#pdRvInner .pd-fu-box textarea')`);
    check('追加回复输入框展开', hasTa);
    const fuText = FU_TEXT.replace(/'/g, "\\'");
    await ui.ev(`document.querySelector('#pdRvInner .pd-fu-box textarea').value='${fuText}';return 1;`);
    await ui.ev(`return document.querySelector('#pdRvInner [data-rvfu-send="53"]').click()`);
    await sleep(2000);
    check('UI 追评落库', num(`SELECT COUNT(*) FROM t_comment WHERE id=${RID} AND reply2 LIKE 'QA追评%'`) === 1);
    const badgeAfter = await ui.ev(`return [...document.querySelectorAll('#pdRvInner .pd-rv-badge')].map(x=>x.textContent.trim()).join('|')`);
    check('UI 追评后徽章推进到已追评', badgeAfter.indexOf('已追评') >= 0, badgeAfter);
    const fuShown = await ui.ev(`return (document.querySelector('#pdRvInner').textContent || '').indexOf('我追加回复') >= 0`);
    check('UI 追评内容就地展示', fuShown);

    /* 还原数据 */
    mysql(`UPDATE t_comment SET reply2='', reply2_at=NULL WHERE id=${RID};`);
    check('测试数据已还原', num(`SELECT COUNT(*) FROM t_comment WHERE id=${RID} AND reply2<>''`) === 0);

    /* ========== 6. 未登录提示 ========== */
    await ui.ev(`localStorage.removeItem('mama_app_session');location.reload();return 1;`);
    await sleep(2200);
    await ui.ev(`return window.appOpenDetail(3)`);
    await sleep(1600);
    const hasLoginBtn = await ui.ev(`return !!document.querySelector('#pdRvInner [data-rvfulogin]')`);
    check('未登录显示登录提示按钮', hasLoginBtn);

  } catch (e) {
    check('测试执行异常', false, (e && e.message) || String(e));
  } finally {
    kids.forEach(k => { try { k.kill(); } catch (_) {} });
    /* 兜底还原 */
    try { mysql(`UPDATE t_comment SET reply2='', reply2_at=NULL WHERE id=53 AND reply2 LIKE 'QA追评%';`); } catch (_) {}
  }

  const pass = results.filter(r => r.p).length;
  console.log('\n========== 评论状态机 QA ==========');
  results.forEach(r => console.log((r.p ? 'PASS  ' : 'FAIL  ') + r.n + (r.extra ? '  → ' + r.extra : '')));
  console.log('========== ' + pass + '/' + results.length + ' ==========');
  process.exit(pass === results.length ? 0 : 1);
})();
