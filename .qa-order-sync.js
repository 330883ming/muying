/* 订单链路闭环：App 提交订单落库 + 购物车空态归零 + 运营端读真实订单 + 状态机双端同步
   覆盖：
   1) App 购物车结算后 t_orders 新增行，底部合计/结算按钮归零、空态正确
   2) 运营端订单管理从 /db/orders（t_orders）读取，能看到 App 新下的单
   3) 同一状态机：App 付款/取消/确认收货、运营端发货/完成，双方刷新后状态一致
   4) 越权与非法流转被服务端拒绝
   运行：node .qa-order-sync.js（需本地代理 8787、MySQL、Edge）
   测试数据：order_no LIKE 'QA-SYNC-%'，跑完删除 */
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
const clean = () => mysql("DELETE FROM t_orders WHERE order_no LIKE 'QA-SYNC-%';");

async function post(p, body) {
  const r = await fetch('http://127.0.0.1:8787' + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, CFG, body || {}))
  });
  return { status: r.status, j: await r.json() };
}

async function boot(url, port) {
  const profile = path.join(os.tmpdir(), 'wb-qa-ordersync-' + Date.now() + '-' + port);
  fs.rmSync(profile, { recursive: true, force: true });
  const child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--window-size=800,1000', '--force-device-scale-factor=1', url], { stdio: 'ignore' });
  kids.push(child);
  let target;
  for (let i = 0; i < 80; i++) {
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

(async () => {
  clean();
  const A = await boot(APP, 9411);
  const B = await boot(ADMIN, 9412);

  /* ---------- 1. App 登录 + 购物车结算落库 ---------- */
  const maxIdBefore = num('SELECT COALESCE(MAX(id),0) FROM t_orders;');
  const login = await A.ev(`
    const demo = document.querySelector('[data-appdemo]'); if(demo) demo.click();
    await appDoLogin();
    await new Promise(r=>setTimeout(r,500));
    /* 结算前必须有收货地址，QA 演示账号补一条 */
    const key = 'mama_app_extra_${PHONE}';
    const x = JSON.parse(localStorage.getItem(key) || '{}');
    x.addrs = [{id:9001,name:'QA收货',phone:'${PHONE}',region:'浙江省杭州市西湖区',detail:'测试路 1 号',def:true,tag:'家'}];
    localStorage.setItem(key, JSON.stringify(x));
    return { phone: appCurrentPhone(), login: !!appSession.user, addrs: x.addrs.length };`);
  check('App 演示账号登录成功（含收货地址）', login.login && login.phone === PHONE && login.addrs === 1, JSON.stringify(login));

  const before = await A.ev(`
    switchTab('cart');
    state.cart = [{id:1,qty:1,sel:true}];
    renderCart();
    await new Promise(r=>setTimeout(r,900));
    return {
      cnt: document.querySelector('#cartCnt').textContent,
      btn: document.querySelector('#checkoutBtn').textContent,
      total: document.querySelector('#totalNum').textContent,
      rows: document.querySelectorAll('#cartShops .cart-item').length
    };`);
  check('购物车已选 1 件，合计与按钮正常', before.rows === 1 && /结算\(1\)/.test(before.btn) && Number(before.total) > 0, JSON.stringify(before));

  const submit = await A.ev(`
    state.cart = [{id:1,qty:1,sel:true}]; renderCart();
    await new Promise(r=>setTimeout(r,700));
    document.querySelector('#checkoutBtn').click();
    await new Promise(r=>setTimeout(r,400));
    const go = document.querySelector('#appSheetPanel [data-ckgo]');
    if(!go) return { err:'结算弹层没有提交按钮' };
    go.click();
    await new Promise(r=>setTimeout(r,1800));
    switchTab('cart');
    await new Promise(r=>setTimeout(r,200));
    return {
      empty: getComputedStyle(document.querySelector('#cartEmpty')).display,
      body: getComputedStyle(document.querySelector('#cartBody')).display,
      cnt: document.querySelector('#cartCnt').textContent,
      total: document.querySelector('#totalNum').textContent,
      btn: document.querySelector('#checkoutBtn').textContent,
      save: document.querySelector('#saveTip').textContent,
      cart: state.cart.length
    };`);
  check('提交订单后购物车清空且显示空态', submit.empty !== 'none' && submit.body === 'none' && submit.cart === 0, JSON.stringify(submit));
  check('空态下底部合计与结算按钮归零（截图残留问题）',
    /^0\.00$/.test(submit.total) && /结算\(0\)/.test(submit.btn) && /共 0 件/.test(submit.cnt) && /¥0\.00/.test(submit.save),
    JSON.stringify(submit));

  const newNo = val(`SELECT order_no FROM t_orders WHERE phone='${PHONE}' AND id>${maxIdBefore} ORDER BY id DESC LIMIT 1;`);
  check('订单真实写入 t_orders（不再只留前端演示）', /^MM\d+/.test(newNo), newNo);
  check('新订单状态为待付款', val(`SELECT status FROM t_orders WHERE order_no='${newNo}';`) === '待付款', newNo);
  check('下单明细带商品主键与下单时价格',
    val(`SELECT JSON_EXTRACT(items,'$[0].price') IS NOT NULL AND JSON_EXTRACT(items,'$[0].id') IS NOT NULL FROM t_orders WHERE order_no='${newNo}';`) === '1',
    val(`SELECT items FROM t_orders WHERE order_no='${newNo}';`));

  /* ---------- 2. 运营端订单管理读真实订单 ---------- */
  await B.ev(`
    localStorage.setItem('mama_op_session', JSON.stringify({login_name:'admin',name:'超级管理员',employee_no:'E001',role:'超级管理员',at:Date.now()}));
    location.reload(); return 1;`);
  await sleep(2200);
  const admin = await B.ev(`
    opHideLogin(); opApplyIdentity(); switchPage('order');
    for(let i=0;i<50;i++){
      await new Promise(r=>setTimeout(r,200));
      if(ORDERS.some(o=>o.no === '${newNo}')) break;
    }
    const body = document.querySelector('#orderBody');
    return {
      n: ORDERS.length,
      has: ORDERS.some(o=>o.no === '${newNo}'),
      row: [...body.querySelectorAll('tr[data-orow]')].some(tr=>tr.textContent.indexOf('${newNo}')>=0),
      legacy: ORDERS.some(o=>String(o.no).indexOf('BY261116') === 0),
      text: body.textContent.slice(0,120)
    };`);
  check('运营端订单页从数据库读到 App 新订单', admin.has && admin.n > 0, JSON.stringify(admin));
  check('运营端不再显示写死的 BY261116 演示订单', !admin.legacy, 'legacy=' + admin.legacy);
  check('新订单出现在运营端列表首屏', admin.row, 'row=' + admin.row);

  /* ---------- 3. 状态机：App 付款 → 运营端发货 → App 确认收货 → 运营端完成 ---------- */
  const pay = await post('/db/order/pay', { phone: PHONE, order_no: newNo, pay_method: '支付宝支付', pay_pwd: '123456' });
  check('App 付款：待付款 → 待发货', pay.j.ok === true && pay.j.to === '待发货'
    && val(`SELECT status FROM t_orders WHERE order_no='${newNo}';`) === '待发货', JSON.stringify(pay.j));

  const ship = await post('/db/order/status', { admin: true, order_no: newNo, to: '待收货', remark: 'QA-SYNC 已发货' });
  check('运营端发货：待发货 → 待收货（含备注落库）', ship.j.ok === true && ship.j.to === '待收货'
    && val(`SELECT status FROM t_orders WHERE order_no='${newNo}';`) === '待收货'
    && val(`SELECT remark FROM t_orders WHERE order_no='${newNo}';`).indexOf('QA-SYNC') >= 0, JSON.stringify(ship.j));

  const appView = await A.ev(`
    openOrders('全部');
    for(let i=0;i<50;i++){
      await new Promise(r=>setTimeout(r,200));
      const o = ordersData.find(x=>x.order_no === '${newNo}');
      if(o && o.status === '待收货') break;
    }
    const card = [...document.querySelectorAll('.ord-card')].find(c=>c.textContent.indexOf('${newNo}')>=0);
    return { status:(ordersData.find(x=>x.order_no === '${newNo}')||{}).status, card: card && card.textContent.slice(0,120) };`);
  check('运营端发货后 App 重新同步显示待收货', appView.status === '待收货' && !!appView.card, JSON.stringify(appView));

  const confirm = await post('/db/order/status', { phone: PHONE, order_no: newNo, action: 'confirm' });
  check('App 确认收货：待收货 → 待评价', confirm.j.ok === true && confirm.j.to === '待评价'
    && val(`SELECT status FROM t_orders WHERE order_no='${newNo}';`) === '待评价', JSON.stringify(confirm.j));

  const done = await post('/db/order/status', { admin: true, order_no: newNo, to: '已完成' });
  check('运营端完成：待评价 → 已完成', done.j.ok === true && done.j.to === '已完成', JSON.stringify(done.j));

  const adminView = await B.ev(`
    await loadOrdersAdmin({silent:true});
    const o = ORDERS.find(x=>x.no === '${newNo}');
    return { status: o && o.status, remark: o && o.remark };`);
  check('App 侧流转后运营端回读状态一致', adminView.status === '已完成' && /QA-SYNC/.test(adminView.remark || ''), JSON.stringify(adminView));

  /* ---------- 4. 取消分支与越权/非法流转 ---------- */
  const cancelSeed = 'QA-SYNC-CANCEL-' + Date.now();
  mysql(`INSERT INTO t_orders (order_no,user_name,phone,items,qty,goods_amount,discount,freight,amount,pay_method,status,address)
    VALUES ('${cancelSeed}','小满妈妈','${PHONE}',JSON_ARRAY(JSON_OBJECT('id',1,'name','测试商品','q',1)),1,
    99.00,0,0,99.00,'','待付款','浙江省杭州市测试路 1 号');`);
  const cancel = await post('/db/order/status', { phone: PHONE, order_no: cancelSeed, action: 'cancel' });
  check('App 取消订单：待付款 → 已取消', cancel.j.ok === true && cancel.j.to === '已取消', JSON.stringify(cancel.j));
  const payCanceled = await post('/db/order/pay', { phone: PHONE, order_no: cancelSeed, pay_method: '微信支付', pay_pwd: '123456' });
  check('已取消订单不能再付款', payCanceled.j.ok === false, JSON.stringify(payCanceled.j));

  const illegal = await post('/db/order/status', { phone: PHONE, order_no: newNo, action: 'cancel' });
  check('非法流转被拒（已完成 → 已取消）', illegal.j.ok === false && Array.isArray(illegal.j.allowed), JSON.stringify(illegal.j));
  const spoof = await post('/db/order/status', { phone: PHONE, order_no: newNo, to: '待付款' });
  check('App 不能借接口传 to 越权改状态', spoof.status === 400 && spoof.j.ok === false, JSON.stringify(spoof));
  const wrongUser = await post('/db/order/status', { phone: '13800000002', order_no: newNo, action: 'confirm' });
  check('非本人订单不得操作', wrongUser.j.ok === false, JSON.stringify(wrongUser.j));

  /* ---------- 5. 运营端 UI 改状态 → App 可见刷新同步 ---------- */
  const againNo = 'QA-SYNC-UI-' + Date.now();
  mysql(`INSERT INTO t_orders (order_no,user_name,phone,items,qty,goods_amount,discount,freight,amount,pay_method,status,address)
    VALUES ('${againNo}','小满妈妈','${PHONE}',JSON_ARRAY(JSON_OBJECT('id',1,'name','测试商品','q',1)),1,
    88.00,0,0,88.00,'微信支付','待发货','浙江省杭州市测试路 2 号');`);
  const adminEdit = await B.ev(`
    await loadOrdersAdmin({silent:true});
    openOrderEdit('${againNo}');
    const opts = [...document.querySelectorAll('#oqStatus option')].map(o=>o.value);
    document.querySelector('#oqStatus').value = '待收货';
    document.querySelector('#oqRemark').value = 'QA-SYNC UI 流转';
    await saveOrderEdit();
    await new Promise(r=>setTimeout(r,600));
    return { opts, st: (ORDERS.find(o=>o.no === '${againNo}')||{}).status };`);
  check('运营端编辑弹窗只列合法流转目标', adminEdit.opts.join(',') === '待发货,待收货,已取消', JSON.stringify(adminEdit.opts));
  check('运营端 UI 保存后库和页面状态一致', adminEdit.st === '待收货'
    && val(`SELECT status FROM t_orders WHERE order_no='${againNo}';`) === '待收货', JSON.stringify(adminEdit));

  const appVisible = await A.ev(`
    await loadOrders({silent:true});
    const o = ordersData.find(x=>x.order_no === '${againNo}');
    return o && o.status;`);
  check('运营端改状态后 App 刷新显示待收货', appVisible === '待收货', String(appVisible));
  check('运营端 UI 备注同步写入数据库',
    val(`SELECT remark FROM t_orders WHERE order_no='${againNo}';`).indexOf('QA-SYNC UI') >= 0,
    val(`SELECT remark FROM t_orders WHERE order_no='${againNo}';`));

  /* 清掉本次新建的真实订单，保留演示库原有数据 */
  mysql(`DELETE FROM t_orders WHERE order_no LIKE 'QA-SYNC-%'
    OR order_no IN ('${newNo}','${againNo}');`);
  for (const k of kids) { try { k.kill(); } catch (_) {} }
  const pass = results.filter(x => x.p).length;
  console.log('\n========== 订单落库 / 双端状态机 QA ==========');
  results.forEach((r, i) => console.log(`${r.p ? 'PASS' : 'FAIL'} ${String(i + 1).padStart(2, '0')}. ${r.n}${r.extra ? '  [' + r.extra + ']' : ''}`));
  console.log(`\n通过 ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
})().catch(e => {
  console.error('QA 异常：', e && e.stack || e);
  clean();
  for (const k of kids) { try { k.kill(); } catch (_) {} }
  process.exit(1);
});
