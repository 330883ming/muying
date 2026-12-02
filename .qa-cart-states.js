/* 购物车九种形态 端到端测试
   覆盖：limit_qty 字段 / 演示商品与活动、/db/cart/items 接口状态识别、
        App 空车、初始渲染、按商家分组、一键填充、形态标签、限购禁加、
        下架售罄禁选、倒计时、商家全选、结算跳过无效商品。
   运行：node .qa-cart-states.js（需本地代理 8787、MySQL、Edge）
   说明：购物车是本地 state，不落库；测试不结算，不污染数据库。 */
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
const post = async (p, body) => {
  const r = await fetch(PROXY + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, CFG, body))
  });
  return r.json();
};

async function boot(url, port) {
  const profile = path.join(os.tmpdir(), 'wb-qa-cs-' + port + '-' + Date.now());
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
  try {
    /* ========== 1. 数据库 ========== */
    check('limit_qty 字段存在', num("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_goods' AND COLUMN_NAME='limit_qty'") === 1);
    check('6 件演示商品就绪', num('SELECT COUNT(*) FROM t_goods WHERE id BETWEEN 226 AND 231') === 6);
    check('2 个演示活动就绪', num('SELECT COUNT(*) FROM t_activity WHERE id IN (9001,9002)') === 2);
    check('演示商品覆盖 5 个商家', num('SELECT COUNT(DISTINCT merchant_id) FROM t_goods WHERE id BETWEEN 226 AND 231') === 5);
    check('售罄演示商品 stock=0', num('SELECT stock FROM t_goods WHERE id=229') === 0);
    check('下架演示商品 status=0', num('SELECT status FROM t_goods WHERE id=230') === 0);
    check('限购演示商品 limit_qty=2', num('SELECT limit_qty FROM t_goods WHERE id=228') === 2);

    /* ========== 2. 接口：九种形态 ========== */
    const j = await post('/db/cart/items', {});
    check('接口 ok', !!j.ok, j.error);
    const m = {};
    (j.items || []).forEach(r => m[r.id] = r);
    check('226=正常', m[226] && m[226].cartState === 'normal' && m[226].buyable === true, m[226] && m[226].cartState);
    check('227=参加优惠', m[227] && m[227].states.indexOf('promo') >= 0 && m[227].act_off > 0, m[227] && m[227].states);
    check('228=限购(2件)', m[228] && m[228].cartState === 'limited' && m[228].limit_qty === 2, m[228] && m[228].cartState);
    check('229=已售罄不可买', m[229] && m[229].cartState === 'soldout' && m[229].buyable === false, m[229] && m[229].cartState);
    check('230=已下架不可买', m[230] && m[230].cartState === 'offline' && m[230].buyable === false, m[230] && m[230].cartState);
    check('231=活动即将到期', m[231] && m[231].states.indexOf('expiring') >= 0 && m[231].act_left_sec > 0 && m[231].act_left_sec <= 48 * 3600, m[231] && m[231].act_left_sec);
    check('231 活动价作为结算价', m[231] && m[231].settlePrice === 129 && m[231].settlePrice !== m[231].price, m[231] && m[231].settlePrice);
    check('每条带商家名', (j.items || []).every(r => r.merchant && r.merchant.length > 0));
    check('按商家id排序', (j.items || []).every((r, i, a) => i === 0 || a[i-1].merchant_id <= r.merchant_id));
    const one = await post('/db/cart/items', { ids: [226] });
    check('ids 过滤只返回指定商品', one.ok && one.items.length === 1 && one.items[0].id === 226 && one.demo === false, one.items && one.items.length);

    /* ========== 3. UI：空购物车 ========== */
    ui = await boot(APP, 9412);
    await sleep(2600);
    await ui.ev(`document.querySelector('#appLoginPhone').value='${PHONE}';document.querySelector('#appLoginPwd').value='123456';return 1;`);
    await ui.ev(`await appDoLogin(); return localStorage.getItem('mama_app_session')`);
    await sleep(2200);
    check('登录成功', !!(await ui.ev(`return localStorage.getItem('mama_app_session')`)));
    await ui.ev(`state.cart=[];renderCart();switchTab('cart');return 1;`);
    await sleep(400);
    const emptyShown = await ui.ev(`return getComputedStyle(document.querySelector('#cartEmpty')).display !== 'none'`);
    check('空车：显示空状态', emptyShown);
    const bodyHidden = await ui.ev(`return getComputedStyle(document.querySelector('#cartBody')).display === 'none'`);
    check('空车：隐藏商品列表', bodyHidden);

    /* ========== 4. UI：初始 3 件分 3 店 ========== */
    await ui.ev(`state.cart=[{id:1,qty:1,sel:true},{id:3,qty:2,sel:true},{id:8,qty:1,sel:true}];renderCart();return 1;`);
    await sleep(1600);
    const initShops = await ui.ev(`return document.querySelectorAll('.cart-shop').length`);
    check('初始：3 件商品分组渲染', initShops >= 1, 'shops=' + initShops);

    /* ========== 5. UI：一键填充 + 九种形态 ========== */
    await ui.ev(`document.querySelector('#cartDemoFill').click();return 1;`);
    await sleep(1800);
    const shops = await ui.ev(`return document.querySelectorAll('.cart-shop').length`);
    check('填充后：5 个商家分组', shops === 5, 'shops=' + shops);
    const rows = await ui.ev(`return document.querySelectorAll('.cart-item').length`);
    check('填充后：6 件商品', rows === 6, 'rows=' + rows);
    const tags = await ui.ev(`return Array.from(document.querySelectorAll('.ci-stat')).map(x=>x.textContent).join('|')`);
    check('形态标签：满减', tags.indexOf('满100减20') >= 0, tags);
    check('形态标签：限购', tags.indexOf('每单限购 2 件') >= 0);
    check('形态标签：售罄', tags.indexOf('已售罄') >= 0);
    check('形态标签：下架', tags.indexOf('已下架') >= 0);
    check('形态标签：即将到期', tags.indexOf('即将结束') >= 0);
    const cdCount = await ui.ev(`return document.querySelectorAll('.ci-expire').length`);
    check('只有即将到期显示倒计时', cdCount === 1, 'cd=' + cdCount);
    const cdText = await ui.ev(`return document.querySelector('.ci-expire').textContent`);
    check('倒计时格式含小时', /\d+小时\d+分\d+秒/.test(cdText), cdText);
    const grayRows = await ui.ev(`return document.querySelectorAll('.cart-item.offline,.cart-item.soldout').length`);
    check('下架/售罄商品灰显', grayRows === 2, 'gray=' + grayRows);
    const invalidBar = await ui.ev(`return document.querySelector('#cartInvalidBar').textContent`);
    check('无效商品提示条', invalidBar.indexOf('2 件') >= 0, invalidBar);

    /* 无效商品未被勾选 */
    const badChecked = await ui.ev(`return document.querySelector('.cart-item[data-row="229"] .cb').classList.contains('on') || document.querySelector('.cart-item[data-row="230"] .cb').classList.contains('on')`);
    check('下架/售罄默认不勾选', badChecked === false);
    /* 点击下架商品仍不勾选 */
    await ui.ev(`document.querySelector('.cart-item[data-row="230"] .cb').click();return 1;`);
    await sleep(300);
    const afterClick = await ui.ev(`return document.querySelector('.cart-item[data-row="230"] .cb').classList.contains('on')`);
    check('下架商品点击无法勾选', afterClick === false);
    /* 商家全选：店1(226,227) 先取消再点全选（全选是 toggle） */
    await ui.ev(`[226,227].forEach(id=>{var it=state.cart.find(i=>i.id===id);if(it)it.sel=false;});renderCart();return 1;`);
    await sleep(400);
    await ui.ev(`document.querySelector('[data-shopsel="1"]').click();return 1;`);
    await sleep(400);
    const shop1Sel = await ui.ev(`return document.querySelector('.cart-item[data-row="226"] .cb').classList.contains('on') && document.querySelector('.cart-item[data-row="227"] .cb').classList.contains('on')`);
    check('商家全选生效', shop1Sel);

    /* ========== 6. UI：限购禁加 ========== */
    await ui.ev(`var b=document.querySelector('.cart-item[data-row="228"] [data-step="1"]');if(b)b.click();return 1;`);
    await sleep(400);
    const qty = await ui.ev(`return document.querySelector('.cart-item[data-row="228"] .stepper span').textContent`);
    check('限购商品可加到上限', qty === '2', 'qty=' + qty);
    const plusDisabled = await ui.ev(`return document.querySelector('.cart-item[data-row="228"] [data-step="1"]').disabled`);
    check('达上限后加号禁用', plusDisabled === true);
    const limitTip = await ui.ev(`return document.querySelector('.cart-item[data-row="228"] .ci-disabled')?.textContent || ''`);
    check('显示限购上限提示', limitTip.indexOf('限购上限') >= 0, limitTip);

    /* ========== 7. UI：结算跳过无效商品 ========== */
    const checkoutTxt = await ui.ev(`return document.querySelector('#checkoutBtn').textContent`);
    /* demoFill 后勾选：226(1)+227(1)+228(2)+231(1)=5 件；229/230 无效应排除 */
    check('结算数量只算可买且勾选', /结算\(5\)/.test(checkoutTxt), checkoutTxt);
    /* 直接调用结算入口，验证不会把下架/售罄带进去 */
    const filtered = await ui.ev(`var ids=state.cart.filter(i=>{var f=cartInfo(i.id);return i.sel&&f&&f.buyable}).map(i=>i.id);return ids.join(',')`);
    check('结算过滤掉下架/售罄', filtered.indexOf('229') < 0 && filtered.indexOf('230') < 0, filtered);

    /* ========== 8. UI：数量 1 时点减号 = 取消该商品 ========== */
    const before = await ui.ev(`return { inState: state.cart.some(i=>i.id===226),
      qty: (state.cart.find(i=>i.id===226)||{}).qty,
      disabled: document.querySelector('.cart-item[data-row="226"] [data-step="-1"]').disabled }`);
    check('数量 1 的减号可点击（不再禁用）', before.inState === true && before.qty === 1 && before.disabled === false,
      JSON.stringify(before));
    await ui.ev(`document.querySelector('.cart-item[data-row="226"] [data-step="-1"]').click();return 1;`);
    await sleep(450);
    const gone = await ui.ev(`return { inState: state.cart.some(i=>i.id===226),
      inDom: !!document.querySelector('.cart-item[data-row="226"]'),
      count: cartCount() }`);
    check('点减号取消整件商品（状态与列表同步移除）', gone.inState === false && gone.inDom === false,
      JSON.stringify(gone));

  } catch (e) {
    check('测试执行异常', false, (e && e.message) || String(e));
  } finally {
    kids.forEach(k => { try { k.kill(); } catch (_) {} });
  }

  const pass = results.filter(r => r.p).length;
  console.log('\n========== 购物车形态 QA ==========');
  results.forEach(r => console.log((r.p ? 'PASS  ' : 'FAIL  ') + r.n + (r.extra ? '  → ' + r.extra : '')));
  console.log('========== ' + pass + '/' + results.length + ' ==========');
  process.exit(pass === results.length ? 0 : 1);
})();
