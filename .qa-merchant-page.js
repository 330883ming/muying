/* 商品绑定商家 + 商品卡进店 + App 商家主页 + 后台商家字段
   覆盖：
   1) t_goods.merchant_id 全部有效；/db/goods 返回 merchant_id / merchant / merchant_short
   2) 显式指定商家保存后不被品牌自动归类的逻辑覆盖
   3) App 商品卡出现可点击店名；点击后打开商家主页，信息与商品列表正确
   4) 运营端商品列表/表单出现「商家」字段，且与数据库归属一致
   运行：node .qa-merchant-page.js（需本地代理 8787、MySQL、Edge）
   说明：只写一条 QA-MER-BIND 临时商品并在结束时删除。 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const APP = 'http://127.0.0.1:8787/index.html';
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
const clean = () => mysql("DELETE FROM t_goods WHERE name='QA-MER-BIND';");

async function post(p, body) {
  const r = await fetch('http://127.0.0.1:8787' + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, CFG, body || {}))
  });
  return { status: r.status, j: await r.json() };
}

async function boot(url, port) {
  const profile = path.join(os.tmpdir(), 'wb-qa-merpage-' + port + '-' + Date.now());
  fs.rmSync(profile, { recursive: true, force: true });
  const child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--window-size=1200,1000', '--force-device-scale-factor=1', url], { stdio: 'ignore' });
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

(async () => {
  let A = null, B = null;
  try {
    clean();

    /* ---------- 1. 数据层 ---------- */
    const orphan = num('SELECT COUNT(*) FROM t_goods g LEFT JOIN t_merchant m ON m.id=g.merchant_id WHERE m.id IS NULL OR g.merchant_id IS NULL OR g.merchant_id=0;');
    check('所有商品都有有效商家归属', orphan === 0, 'orphan=' + orphan);

    const api = await post('/db/goods');
    const goods = api.j && api.j.goods || [];
    check('/db/goods 返回全部商品', api.j.ok && goods.length === 231, 'rows=' + goods.length);
    check('/db/goods 每行都带商家字段',
      goods.length > 0 && goods.every(g => Number(g.merchant_id) > 0 && String(g.merchant || '').length > 0 && String(g.merchant_short || '').length > 0));

    const sample = goods.find(g => Number(g.merchant_id) === 5);
    check('样例商品归属正确（商家 5）', !!sample && sample.merchant === '进口奶粉海淘店', sample && sample.merchant);

    const saved = await post('/db/goods/save', { goods: [{
      id: 0, name: 'QA-MER-BIND', spec: '1件', cat: '奶粉', brand: '测试品牌', tags: '',
      price: 1, stock: 1, fav: 0, share: 0, status: 1, image: '', merchant_id: 5
    }] });
    const bound = val("SELECT merchant_id FROM t_goods WHERE name='QA-MER-BIND' ORDER BY id DESC LIMIT 1;");
    check('显式指定商家保存后不被覆盖', saved.j.ok && bound === '5', 'saved=' + saved.j.ok + ' merchant_id=' + bound);
    const qaId = num("SELECT id FROM t_goods WHERE name='QA-MER-BIND' ORDER BY id DESC LIMIT 1;");
    if (qaId) await post('/db/goods/delete', { ids: [qaId] });
    check('QA 临时商品已清理', num("SELECT COUNT(*) FROM t_goods WHERE name='QA-MER-BIND'") === 0);
    check('商品总数未被测试改变', num('SELECT COUNT(*) FROM t_goods') === 231);

    /* ---------- 2. App 商品卡 → 商家主页 ---------- */
    A = await boot(APP, 9421);
    for (let i = 0; i < 60; i++) {
      const st = await A.ev("return goodsSrc.mode + '|' + PRODUCTS.length;");
      if (st.indexOf('db|') === 0 && Number(st.split('|')[1]) > 100) break;
      await sleep(200);
    }
    const appState = await A.ev("return {mode:goodsSrc.mode, n:PRODUCTS.length, withShop:PRODUCTS.filter(p=>p.merchant_id&&p.merchant).length};");
    check('App 已从数据库同步商品', appState.mode === 'db' && appState.n === 216, JSON.stringify(appState));
    check('App 商品对象都带商家信息', appState.withShop === appState.n, JSON.stringify(appState));

    const cards = await A.ev(`
      const list = [...document.querySelectorAll('#homeGrid .p-card')];
      return { n:list.length, shops:list.map(el=>{const b=el.querySelector('.p-shop');return b?{mid:Number(b.dataset.merchant),name:b.textContent.replace(/^🏪\\s*/,'')}:null;}).filter(Boolean) };`);
    check('首页商品卡展示商家名称', cards.n > 0 && cards.shops.length === cards.n, JSON.stringify(cards).slice(0, 160));
    check('商品卡商家名称都绑定了商家主键', cards.shops.every(x => x.mid > 0 && x.name.length > 0));

    const target = cards.shops[0];
    await A.ev(`
      const btn = [...document.querySelectorAll('#homeGrid .p-shop')].find(b=>Number(b.dataset.merchant)===${target.mid});
      if(!btn) throw new Error('找不到商家按钮');
      btn.click(); return 1;`);
    for (let i = 0; i < 60; i++) {
      const st = await A.ev("return document.querySelector('#appSub').classList.contains('open') ? 'open' : 'closed';");
      if (st === 'open') break;
      await sleep(150);
    }
    await sleep(1400);
    const shop = await A.ev(`
      const body = document.querySelector('#appSubBody');
      return {
        open: document.querySelector('#appSub').classList.contains('open'),
        title: document.querySelector('#appSubTitle').textContent,
        flag: body.dataset.merchantPage || '',
        hero: !!body.querySelector('.mp-hero'),
        stGoods: ((window.__merchantPages||{})[${target.mid}] || {}).goods && window.__merchantPages[${target.mid}].goods.length,
        stErr: ((window.__merchantPages||{})[${target.mid}] || {}).err || '',
        stats: body.querySelectorAll('.mp-stat').length,
        cards: body.querySelectorAll('.mp-grid .c-card').length,
        nestedShops: body.querySelectorAll('.mp-grid .p-shop').length,
        ids: [...body.querySelectorAll('.mp-grid .c-card')].map(el=>Number(el.dataset.pid))
      };`);
    const expectCount = num(`SELECT COUNT(*) FROM t_goods WHERE merchant_id=${target.mid} AND status=1;`);
    check('点击店名打开商家主页', shop.open && shop.flag === '1' && shop.hero, JSON.stringify(shop).slice(0, 220));
    check('商家主页标题是商家名称', shop.title === target.name, shop.title + ' vs ' + target.name);
    check('商家主页展示 9 项商家信息', shop.stats === 9, 'stats=' + shop.stats);
    check('商家主页商品数与数据库一致', shop.cards === expectCount && expectCount > 0, shop.cards + ' vs ' + expectCount);
    check('商家主页商品全部属于该商家',
      shop.ids.length === expectCount && shop.ids.every(id => (goods.find(g => Number(g.id) === id) || {}).merchant_id === target.mid),
      'ids=' + shop.ids.length);
    check('店内商品卡不再重复显示进店按钮', shop.nestedShops === 0, 'nested=' + shop.nestedShops);

    await A.ev("document.querySelector('#appSubBack').click(); return 1;");
    await sleep(400);
    check('商家主页可正常返回', !(await A.ev("return document.querySelector('#appSub').classList.contains('open');")));

    /* ---------- 3. 运营端商品字段 ---------- */
    B = await boot(ADMIN, 9422);
    for (let i = 0; i < 60; i++) {
      const st = await B.ev("return typeof GOODS!=='undefined' ? GOODS.length : 0;");
      if (st > 100) break;
      await sleep(200);
    }
    await B.ev("switchPage('goods'); renderGoods(); return 1;");
    await sleep(400);
    const admin = await B.ev(`
      const heads=[...document.querySelectorAll('#goodsBody .gt th')].map(x=>x.textContent.trim());
      const first=GOODS[0];
      openGoodsModal(first.id);
      const sel=document.querySelector('#fMerchant');
      return {
        heads,
        rowCells:document.querySelectorAll('#goodsBody .gt tbody tr:first-child td').length,
        options:sel?sel.options.length:0,
        value:sel?Number(sel.value):0,
        dbMid:Number(first.merchant_id)
      };`);
    check('运营端商品列表新增「商家」列', admin.heads.indexOf('商家') >= 0, JSON.stringify(admin.heads));
    check('运营端商品表单新增所属商家', admin.options >= 10, 'options=' + admin.options);
    check('运营端表单商家与数据库一致', admin.value === admin.dbMid && admin.dbMid > 0, admin.value + ' vs ' + admin.dbMid);
    await B.ev("hideMask('#gMask'); return 1;");
  } catch (e) {
    check('执行过程无异常', false, (e && e.stack) || String(e));
  } finally {
    clean();
    for (const k of kids) { try { k.kill(); } catch (_) {} }
    const pass = results.filter(x => x.p).length;
    console.log('\n===== 商家绑定与商家主页 QA =====');
    results.forEach(r => console.log((r.p ? 'PASS' : 'FAIL') + '  ' + r.n + (r.extra ? '  [' + r.extra + ']' : '')));
    console.log(`\n${pass}/${results.length} passed`);
    process.exit(pass === results.length ? 0 : 1);
  }
})();
