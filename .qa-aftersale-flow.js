/* 售后状态机 + 列表展示（双端）
   覆盖：
   1) 售后单状态机：待处理 → 处理中 → 已完成 / 已驳回
   2) App 订单卡进入售后后，徽章显示售后单状态（不再笼统显示「退款中」），进度条变三段
   3) 运营端「完成」→ 订单同步为已完成，App 列表徽章同步为已完成，仍在「已完成」页签
   4) 运营端「驳回」→ 售后单显示已驳回，订单退回申请前的状态（本例待评价）
   5) 运营端售后列表四态筛选 / 已结单不再出现完成、驳回按钮
   运行：node .qa-aftersale-flow.js（需本地代理 8787、MySQL、Edge）
   测试数据：QA 订单 + 售后单，跑完删除 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const APP = 'http://127.0.0.1:8787/index.html';
const ADMIN = 'http://127.0.0.1:8787/admin.html';
const PHONE = '13800000001';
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

async function boot(url, port, tag) {
  const profile = path.join(os.tmpdir(), 'wb-qa-afsf-' + tag + '-' + port + '-' + Date.now());
  fs.rmSync(profile, { recursive: true, force: true });
  const child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--window-size=860,1000', '--force-device-scale-factor=1', url], { stdio: 'ignore' });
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
  return { child, ws, ev };
}

/* 造一张待评价订单：order/create 后改单号为 QA 前缀，再推到待评价 */
async function makeOrder(tag, orderNo) {
  const created = await post('/db/order/create', {
    phone: PHONE, address: 'QA 售后状态机地址', items: [{ id: 1, q: 1 }, { id: 3, q: 2 }]
  });
  if (!created.j.ok) throw new Error('QA 订单创建失败：' + created.j.error);
  mysql(`UPDATE t_orders SET order_no='${orderNo}' WHERE order_no='${created.j.order.order_no}';`);
  for (const to of ['待发货', '待收货', '待评价']) {
    const tr = await post('/db/order/status', { admin: true, order_no: orderNo, to });
    if (!tr.j.ok) throw new Error('推进订单失败：' + tr.j.error);
  }
  return orderNo;
}

/* 读 App 订单卡：徽章文字、进度条段数、按钮文案 */
const CARD_JS = (orderNo, filter) => `
  openOrders('${filter || '全部'}');
  await new Promise(r=>setTimeout(r,900));
  await loadOrders({silent:true});
  await new Promise(r=>setTimeout(r,300));
  const card = [...document.querySelectorAll('#ordList .ord-card')]
    .find(c => c.textContent.includes('${orderNo}'));
  if(!card) return { err:'列表里没有这张订单' };
  return {
    status: (card.querySelector('.ord-status')||{}).textContent || '',
    cls: (card.querySelector('.ord-status')||{}).className || '',
    steps: card.querySelectorAll('.ord-stepbar i').length,
    acts: [...card.querySelectorAll('[data-ord-act]')].map(b=>b.textContent.trim()),
    text: card.textContent.replace(/\\s+/g,' ').slice(0, 120)
  };`;

(async () => {
  let A = null, B = null, orderA = '', orderB = '', ticketA = 0, ticketB = 0;
  try {
    orderA = 'QA-AFSF-A-' + Date.now();
    orderB = 'QA-AFSF-B-' + Date.now();
    mysql(`DELETE FROM t_order_aftersale WHERE order_no LIKE 'QA-AFSF-%';
      DELETE FROM t_orders WHERE order_no LIKE 'QA-AFSF-%';`);

    /* ---------- 1. 两张待评价订单 ---------- */
    await makeOrder('A', orderA);
    await makeOrder('B', orderB);
    check('数据：两张 QA 订单已进入待评价',
      val(`SELECT GROUP_CONCAT(status) FROM t_orders WHERE order_no IN ('${orderA}','${orderB}');`) === '待评价,待评价');

    /* ---------- 2. 申请售后 → 待处理 ---------- */
    const ca = await post('/db/aftersale/create', {
      phone: PHONE, order_no: orderA, goods_id: 1, type: '退货退款', qty: 1, reason: 'QA 状态机：尺码不合适，未拆封'
    });
    check('接口：售后申请提交成功（待处理）', ca.j.ok && ca.j.ticket && ca.j.ticket.state === '待处理', JSON.stringify(ca.j).slice(0, 200));
    ticketA = num(`SELECT id FROM t_order_aftersale WHERE order_no='${orderA}' ORDER BY id DESC LIMIT 1;`);
    check('接口：申请后订单转「退款中」', ca.j.order.status === '退款中' && val(`SELECT status FROM t_orders WHERE order_no='${orderA}';`) === '退款中',
      JSON.stringify(ca.j.order));

    /* ---------- 3. App 列表：徽章跟售后单走 ---------- */
    A = await boot(APP, 9441, 'app');
    const login = await A.ev(`
      const demo = document.querySelector('[data-appdemo]'); if(demo) demo.click();
      await appDoLogin();
      await new Promise(r=>setTimeout(r,600));
      return { phone: appCurrentPhone(), login: !!appSession.user };`);
    check('App：演示账号登录成功', login.login && login.phone === PHONE, JSON.stringify(login));

    const cardWait = await A.ev(CARD_JS(orderA, '售后'));
    check('App 列表：售后页签能筛到该订单', !cardWait.err, JSON.stringify(cardWait).slice(0, 160));
    check('App 列表：徽章显示售后单状态「待处理」（不再是退款中）', cardWait.status === '待处理', cardWait.status);
    check('App 列表：进度条切换为售后三段', cardWait.steps === 3, cardWait.steps);
    check('App 列表：售后单可点「查看售后」', cardWait.acts.indexOf('查看售后') >= 0, JSON.stringify(cardWait.acts));

    /* ---------- 4. 运营端受理 → 处理中 ---------- */
    B = await boot(ADMIN, 9442, 'admin');
    await B.ev(`document.querySelector('#opLoginName').value='emp0001';
      document.querySelector('#opLoginPwd').value='123456';
      document.querySelector('#loginBtn').click(); return 1;`);
    await sleep(2800);
    await B.ev(`switchPage('aftersale'); return 1;`);
    await sleep(1800);
    const chips = await B.ev(`return [...document.querySelectorAll('#afsBody [data-afsfilter="status"]')].map(b=>b.textContent.replace(/\\d+$/,'').trim());`);
    check('运营端：售后状态筛选为四态（待处理 / 处理中 / 已完成 / 已驳回）',
      ['全部', '待处理', '处理中', '已完成', '已驳回'].every(x => chips.indexOf(x) >= 0), JSON.stringify(chips));

    const acc = await post('/db/aftersale/op', { id: ticketA, op: 'accept', agent: 'QA客服' });
    check('运营端：受理成功（处理中）', acc.j.ok && acc.j.state === '处理中', JSON.stringify(acc.j));
    const cardDoing = await A.ev(CARD_JS(orderA, '售后'));
    check('App 列表：受理后徽章变「处理中」', cardDoing.status === '处理中', JSON.stringify(cardDoing).slice(0, 160));

    /* ---------- 5. 运营端完成 → 订单已完成 ---------- */
    const fin = await post('/db/aftersale/op', { id: ticketA, op: 'finish', agent: 'QA客服', remark: 'QA：已退款完成' });
    check('运营端：完成售后（已完成）', fin.j.ok && fin.j.state === '已完成', JSON.stringify(fin.j));
    check('订单同步：售后完成把订单推进到「已完成」',
      fin.j.order_status === '已完成' && val(`SELECT status FROM t_orders WHERE order_no='${orderA}';`) === '已完成',
      JSON.stringify(fin.j));

    const cardDone = await A.ev(CARD_JS(orderA, '全部'));
    check('App 列表：徽章显示「已完成」', cardDone.status === '已完成', JSON.stringify(cardDone).slice(0, 160));
    check('App 列表：完成后仍可「查看售后」', cardDone.acts.indexOf('查看售后') >= 0, JSON.stringify(cardDone.acts));
    const inDone = await A.ev(CARD_JS(orderA, '已完成'));
    check('App 列表：「已完成」页签能看到该订单', !inDone.err, JSON.stringify(inDone).slice(0, 120));

    const detail = await A.ev(`
      const card = [...document.querySelectorAll('#ordList .ord-card')].find(c=>c.textContent.includes('${orderA}'));
      card.querySelector('[data-ord-act="detail"]').click();
      await new Promise(r=>setTimeout(r,1500));
      const body = document.querySelector('#appSubBody');
      return { title: (document.querySelector('#appSubTitle')||{}).textContent || '',
        state: (body.querySelector('.as-state')||{}).textContent || '',
        steps: body.querySelectorAll('.as-flow i').length,
        text: body.textContent.replace(/\\s+/g,' ').slice(0, 200) };`);
    check('App 售后详情：状态为「已完成」并带三段进度', detail.state === '已完成' && detail.steps === 3, JSON.stringify(detail).slice(0, 200));
    check('App 售后详情：展示处理说明', /处理说明/.test(detail.text) && /QA：已退款完成/.test(detail.text), detail.text);

    /* ---------- 6. 驳回：售后单已驳回，订单退回原状态 ---------- */
    const cb = await post('/db/aftersale/create', {
      phone: PHONE, order_no: orderB, goods_id: 1, type: '仅退款', qty: 1, reason: 'QA 状态机：想直接退款'
    });
    check('接口：第二张订单售后申请成功', cb.j.ok === true, JSON.stringify(cb.j).slice(0, 160));
    ticketB = num(`SELECT id FROM t_order_aftersale WHERE order_no='${orderB}' ORDER BY id DESC LIMIT 1;`);

    const rej = await post('/db/aftersale/op', { id: ticketB, op: 'reject', agent: 'QA客服', remark: 'QA：已拆封，不符合退货条件' });
    check('运营端：驳回成功（已驳回）', rej.j.ok && rej.j.state === '已驳回', JSON.stringify(rej.j));
    check('售后状态：库里写「已驳回」而不是「已拒绝」',
      val(`SELECT status FROM t_order_aftersale WHERE id=${ticketB};`) === '已驳回',
      val(`SELECT status FROM t_order_aftersale WHERE id=${ticketB};`));
    check('订单同步：驳回后退回申请前的状态「待评价」',
      rej.j.order_status === '待评价' && val(`SELECT status FROM t_orders WHERE order_no='${orderB}';`) === '待评价',
      JSON.stringify(rej.j) + ' / ' + val(`SELECT status FROM t_orders WHERE order_no='${orderB}';`));

    const cardRej = await A.ev(CARD_JS(orderB, '全部'));
    check('App 列表：徽章显示「已驳回」', cardRej.status === '已驳回', JSON.stringify(cardRej).slice(0, 160));
    check('App 列表：驳回后订单回到待评价操作区', cardRej.acts.join('|').indexOf('评价') >= 0, JSON.stringify(cardRej.acts));

    /* ---------- 7. 运营端列表：结单行不再给完成 / 驳回 ---------- */
    const adminRows = await B.ev(`
      await loadAftersales(true);
      await new Promise(r=>setTimeout(r,400));
      const one = t => {
        const r = afsState.rows.find(x=>x.ticket_no===t) || {};
        const tr = document.querySelector('[data-afsrow="' + (r.id||0) + '"]');
        return { state: r.state || '', text: tr ? tr.textContent.replace(/\\s+/g,' ') : '',
          acts: tr ? [...tr.querySelectorAll('[data-afsact]')].map(b=>b.textContent.trim()) : [] };
      };
      return {
        a: one('${val(`SELECT ticket_no FROM t_order_aftersale WHERE id=${ticketA};`)}'),
        b: one('${val(`SELECT ticket_no FROM t_order_aftersale WHERE id=${ticketB};`)}'),
        tags: [...document.querySelectorAll('#afsBody .st-tag')].map(x=>x.textContent.trim())
      };`);
    check('运营端列表：完成单显示「已完成」', adminRows.a.state === '已完成' && /已完成/.test(adminRows.a.text), JSON.stringify(adminRows.a).slice(0, 160));
    check('运营端列表：驳回单显示「已驳回」', adminRows.b.state === '已驳回' && /已驳回/.test(adminRows.b.text), JSON.stringify(adminRows.b).slice(0, 160));
    check('运营端列表：已结单不再出现完成 / 驳回按钮',
      adminRows.a.acts.join('|') === '详情' && adminRows.b.acts.join('|') === '详情',
      JSON.stringify({ a: adminRows.a.acts, b: adminRows.b.acts }));
    check('运营端列表：状态标签只用四态',
      adminRows.tags.every(t => ['待处理', '处理中', '已完成', '已驳回'].indexOf(t) >= 0), JSON.stringify(adminRows.tags).slice(0, 120));
  } catch (e) {
    check('执行异常：' + (e && e.message || e), false);
  } finally {
    try {
      mysql(`DELETE FROM t_order_aftersale WHERE order_no LIKE 'QA-AFSF-%';
        DELETE FROM t_orders WHERE order_no LIKE 'QA-AFSF-%';`);
      check('清理：QA 订单 / 售后单已删除',
        num(`SELECT (SELECT COUNT(*) FROM t_order_aftersale WHERE order_no LIKE 'QA-AFSF-%')
          + (SELECT COUNT(*) FROM t_orders WHERE order_no LIKE 'QA-AFSF-%');`) === 0);
    } catch (e) { check('清理失败：' + e.message, false); }
    kids.forEach(k => { try { k.kill(); } catch (_) {} });
    const pass = results.filter(r => r.p).length;
    results.forEach(r => console.log((r.p ? 'PASS ' : 'FAIL ') + r.n + (r.extra ? ' | ' + r.extra : '')));
    console.log(`\n${pass}/${results.length} 通过`);
    process.exit(pass === results.length ? 0 : 1);
  }
})();
