/* 店铺商品卡关闭 + 评价回流商品评论区 + 移除 App 评论状态机
   覆盖：
   1) 从商品卡店名进店铺，店内商品卡能打开商品详情，关闭后店铺页仍正常
   2) App 商品详情不再渲染「评论状态机」面板（详情与全部评价弹层都不出现）
   3) 下单 → 付款 → 收货 → 待评价 → 写评价，评价立刻出现在商品卡评论区（本人可见，标审核中）
   4) 审核通过后进入「已通过」，游客与其他用户也能看到；商品详情头部评价数同步
   运行：node .qa-store-review.js（需本地代理 8787、MySQL、Edge）
   说明：整个流程用一件临时 QA 订单，结束时删除订单与评价并还原商品评价数。 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const APP = 'http://127.0.0.1:8787/index.html';
const CFG = { host: '127.0.0.1', port: '3306', user: 'root', password: 'm240511', database: 'mama_shop' };
const PHONE = '13800000001';
const GID = 11;                       /* 婴儿睡袋：原本 0 条已通过评价 */
const CONTENT = 'QA 店铺评价：睡袋面料很软，整夜没踢被子，回购第二件了';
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

async function boot(url, port) {
  const profile = path.join(os.tmpdir(), 'wb-qa-storerv-' + port + '-' + Date.now());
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

/* 轮询页面条件，避免页面端 setTimeout 在 headless 下的不稳定 */
async function until(ev, expr, tries, gap) {
  for (let i = 0; i < (tries || 40); i++) {
    try { if (await ev(expr)) return true; } catch (_) {}
    await sleep(gap || 200);
  }
  return false;
}

let ORDER_NO = '';
let COMMENT_ID = 0;
function clean() {
  if (ORDER_NO) {
    mysql(`DELETE FROM t_comment WHERE target_type='goods' AND order_no='${ORDER_NO}';`);
    mysql(`DELETE FROM t_orders WHERE order_no='${ORDER_NO}';`);
  }
  mysql(`UPDATE t_goods g LEFT JOIN (SELECT target_id,COUNT(*) n FROM t_comment
    WHERE target_type='goods' AND status='已通过' GROUP BY target_id) r ON r.target_id=g.id
    SET g.comments=COALESCE(r.n,0) WHERE g.id=${GID};`);
}

(async () => {
  let A = null;
  try {
    clean();

    const mid = num(`SELECT merchant_id FROM t_goods WHERE id=${GID};`);
    check('样例商品有商家归属', mid > 0, 'merchant=' + mid);

    /* ---------- 0. 造一单待评价订单 ---------- */
    const created = await post('/db/order/create', {
      phone: PHONE, address: 'QA 店铺评价测试地址', items: [{ id: GID, q: 1 }]
    });
    ORDER_NO = (created.j && created.j.order && created.j.order.order_no) || '';
    check('QA 订单创建成功', created.j.ok && /^MM\d+/.test(ORDER_NO), JSON.stringify(created.j).slice(0, 160));
    for (const to of ['待发货', '待收货', '待评价']) {
      const r = await post('/db/order/status', { admin: true, order_no: ORDER_NO, to });
      if (!r.j.ok && !r.j.noop) throw new Error('推进状态失败 ' + to + ' ' + JSON.stringify(r.j));
    }
    check('QA 订单已推进到待评价', val(`SELECT status FROM t_orders WHERE order_no='${ORDER_NO}';`) === '待评价');

    /* ---------- 1. App 登录 ---------- */
    A = await boot(APP, 9431);
    await until(A.ev, "return typeof goodsSrc!=='undefined' && goodsSrc.mode==='db' && PRODUCTS.length>100;", 80);
    await A.ev(`
      const demo = document.querySelector('[data-appdemo]'); if(demo) demo.click();
      await appDoLogin();
      await new Promise(r=>setTimeout(r,400));
      return 1;`);
    check('App 演示账号已登录', (await A.ev("return !!appSession.user;")));

    /* ---------- 2. 进店铺 → 打开商品卡 → 关闭 ---------- */
    await A.ev(`window.appOpenMerchant(${mid}); return 1;`);
    await until(A.ev, "return !!document.querySelector('#appSubBody .mp-grid .c-card');", 60);
    const shop = await A.ev(`
      const body = document.querySelector('#appSubBody');
      return {
        open: document.querySelector('#appSub').classList.contains('open'),
        hero: !!body.querySelector('.mp-hero'),
        cards: body.querySelectorAll('.mp-grid .c-card').length,
        hasTarget: !!body.querySelector('.mp-grid .c-card[data-pid="${GID}"]')
      };`);
    check('店铺页正常打开并列出商品', shop.open && shop.hero && shop.cards > 0, JSON.stringify(shop));
    check('目标商品在店铺商品列表中', shop.hasTarget);

    await A.ev(`document.querySelector('#appSubBody .mp-grid .c-card[data-pid="${GID}"]').click(); return 1;`);
    const opened = await until(A.ev, "return document.querySelector('#appSheetMask').classList.contains('open') && !!document.querySelector('#pdRvInner');", 50);
    check('店铺内点击商品卡打开商品详情', opened);

    const loaded = await until(A.ev, "return !/正在读取评价/.test((document.querySelector('#pdRvInner')||{}).textContent||'');", 60, 250);
    check('商品详情评价区读取完成', loaded);

    const detail = await A.ev(`
      const box = document.querySelector('#pdRvInner');
      return {
        sm: document.querySelectorAll('#appSheetPanel .pd-sm').length,
        smFlow: document.querySelectorAll('#appSheetPanel .pd-sm-node').length,
        hasText: (document.querySelector('#appSheetPanel').textContent || '').indexOf('评论状态机') >= 0,
        go: !!box.querySelector('[data-rvfromdetail]'),
        head: box.textContent.replace(/\\s+/g, ' ').slice(0, 60)
      };`);
    check('商品详情不再显示评论状态机面板', detail.sm === 0 && detail.smFlow === 0 && !detail.hasText, JSON.stringify(detail));
    check('无评价时仍给本人「去评价」入口', detail.go, detail.head);

    await A.ev(`document.querySelector('#appSheetPanel .sheet-title [data-sheet-close]').click(); return 1;`);
    await sleep(400);
    const afterClose = await A.ev(`
      return {
        mask: document.querySelector('#appSheetMask').classList.contains('open'),
        panel: document.querySelector('#appSheetPanel').innerHTML.length,
        sub: document.querySelector('#appSub').classList.contains('open'),
        cards: document.querySelectorAll('#appSubBody .mp-grid .c-card').length
      };`);
    check('关闭商品卡后回到店铺页', !afterClose.mask && afterClose.panel === 0 && afterClose.sub && afterClose.cards > 0, JSON.stringify(afterClose));

    await A.ev("document.querySelector('#appSubBack').click(); return 1;");
    await sleep(400);
    check('店铺页可正常返回', !(await A.ev("return document.querySelector('#appSub').classList.contains('open');")));

    /* ---------- 3. 待评价订单写评价 ---------- */
    const ordId = num(`SELECT id FROM t_orders WHERE order_no='${ORDER_NO}';`);
    await A.ev(`openOrders('全部'); return 1;`);
    await until(A.ev, `return !!document.querySelector('[data-ord-id="${ordId}"]');`, 60, 250);
    const cardText = await A.ev(`
      const c = document.querySelector('[data-ord-id="${ordId}"]');
      return { status: c.querySelector('.ord-status').textContent.trim(), btn: !!c.querySelector('[data-ord-act="review"]') };`);
    check('订单卡片状态为待评价且有评价入口', cardText.status === '待评价' && cardText.btn, JSON.stringify(cardText));

    await A.ev(`
      document.querySelector('[data-ord-id="${ordId}"] [data-ord-act="review"]').click();
      return 1;`);
    await until(A.ev, `return !!document.querySelector('#appSheetPanel [data-rvitem="${GID}"]');`, 40);
    const form = await A.ev(`
      const it = document.querySelector('#appSheetPanel [data-rvitem="${GID}"]');
      return { title: (document.querySelector('#appSheetPanel .sheet-title span')||{}).textContent, foot: it.querySelector('.rv-form-foot small').textContent };`);
    check('评价与售后同页，评价为可选', form.title === '评价与售后' && /审核/.test(form.foot), JSON.stringify(form));

    await A.ev(`
      const it = document.querySelector('#appSheetPanel [data-rvitem="${GID}"]');
      it.querySelector('[data-rvstar="5"]').click();
      const ta = it.querySelector('[data-rvtext]');
      ta.value = ${JSON.stringify(CONTENT)};
      ta.dispatchEvent(new Event('input', {bubbles:true}));
      return it.dataset.rating;`);
    await A.ev(`
      document.querySelector('#appSheetPanel [data-rvsubmit="${GID}"]').click();
      return 1;`);
    await sleep(1800);

    COMMENT_ID = num(`SELECT id FROM t_comment WHERE target_type='goods' AND target_id=${GID}
      AND order_no='${ORDER_NO}' ORDER BY id DESC LIMIT 1;`);
    check('评价已落库（t_comment，待审核）',
      COMMENT_ID > 0 && val(`SELECT status FROM t_comment WHERE id=${COMMENT_ID};`) === '待审核',
      'id=' + COMMENT_ID + ' status=' + val(`SELECT status FROM t_comment WHERE id=${COMMENT_ID};`));
    check('评价内容与星级正确',
      val(`SELECT content FROM t_comment WHERE id=${COMMENT_ID};`) === CONTENT &&
      val(`SELECT rating FROM t_comment WHERE id=${COMMENT_ID};`) === '5');

    /* ---------- 4. 评价回流商品卡评论区 ---------- */
    await A.ev(`window.appOpenDetail(${GID}); return 1;`);
    const back = await until(A.ev, `
      const t = (document.querySelector('#pdRvInner') || {}).textContent || '';
      return t.indexOf('QA 店铺评价') >= 0;`, 60, 250);
    check('新评价立刻出现在商品详情评论区', back);

    const mineView = await A.ev(`
      const box = document.querySelector('#pdRvInner');
      const badge = box.querySelector('.pd-rv-badge');
      return {
        badge: badge ? badge.textContent.trim() : '',
        tip: box.querySelector('.pd-rv-tip') ? box.querySelector('.pd-rv-tip').textContent : '',
        content: box.querySelector('.pd-rv-txt') ? box.querySelector('.pd-rv-txt').textContent : '',
        sm: document.querySelectorAll('#appSheetPanel .pd-sm').length,
        head: (document.querySelector('#pdRvCnt') || {}).textContent || ''
      };`);
    check('本人可见并标注审核中', mineView.badge === '审核中' && /审核/.test(mineView.tip), JSON.stringify(mineView).slice(0, 200));
    check('评论区正文就是刚写的内容', mineView.content === CONTENT, mineView.content);
    check('详情页仍无状态机面板', mineView.sm === 0);

    const other = await post('/db/goods/reviews', { goods_id: GID, phone: '13800000002' });
    check('审核前对其他用户不可见', other.j.ok && other.j.rows.length === 0 && Number(other.j.stats.count) === 0,
      'rows=' + (other.j.rows || []).length);
    const guest = await post('/db/goods/reviews', { goods_id: GID });
    check('审核前对游客不可见', guest.j.ok && guest.j.rows.length === 0, 'rows=' + (guest.j.rows || []).length);

    /* ---------- 5. 审核通过后对所有人可见 ---------- */
    const apr = await post('/db/review/op', { op: 'approve', id: COMMENT_ID });
    check('运营端审核通过成功', apr.j.ok, JSON.stringify(apr.j));
    check('商品评价数回写 t_goods.comments', num(`SELECT comments FROM t_goods WHERE id=${GID};`) === 1,
      'comments=' + num(`SELECT comments FROM t_goods WHERE id=${GID};`));

    await A.ev(`window.appReloadRv(${GID}); return 1;`);
    const okView = await until(A.ev, `
      const b = document.querySelector('#pdRvInner .pd-rv-badge');
      return !!b && b.textContent.trim() !== '审核中';`, 60, 250);
    const finalView = await A.ev(`
      const box = document.querySelector('#pdRvInner');
      return {
        badge: (box.querySelector('.pd-rv-badge') || {}).textContent || '',
        count: (box.querySelector('.pd-rv-h') || {}).textContent || '',
        head: (document.querySelector('#pdRvCnt') || {}).textContent || '',
        sm: document.querySelectorAll('#appSheetPanel .pd-sm').length
      };`);
    check('审核通过后徽章回到普通态', okView && finalView.badge === '有评论', JSON.stringify(finalView.badge));
    check('评论区统计与头部评价数同步', /1 条已通过/.test(finalView.count) && /1 条评价/.test(finalView.head), JSON.stringify(finalView).slice(0, 160));

    const other2 = await post('/db/goods/reviews', { goods_id: GID, phone: '13800000002' });
    check('审核后对其他用户可见',
      other2.j.ok && other2.j.rows.length === 1 && Number(other2.j.stats.count) === 1, 'rows=' + (other2.j.rows || []).length);

    /* 全部评价弹层也不再有状态机 */
    await A.ev(`window.appOpenRvAll(${GID}); return 1;`);
    await sleep(400);
    const all = await A.ev(`
      return { open: document.querySelector('#appSheetMask').classList.contains('open'),
        sm: document.querySelectorAll('#appSheetPanel .pd-sm').length,
        text: (document.querySelector('#appSheetPanel').textContent || '').indexOf('评论状态机') >= 0,
        rows: document.querySelectorAll('#appSheetPanel .pd-rv-item').length };`);
    check('全部评价弹层无状态机且含这条评价', all.open && all.sm === 0 && !all.text && all.rows >= 1, JSON.stringify(all));
  } catch (e) {
    check('执行过程无异常', false, (e && e.stack) || String(e));
  } finally {
    clean();
    check('QA 订单与评价已清理',
      (!ORDER_NO || num(`SELECT COUNT(*) FROM t_orders WHERE order_no='${ORDER_NO}';`) === 0) &&
      num(`SELECT COUNT(*) FROM t_comment WHERE target_type='goods' AND target_id=${GID} AND content LIKE 'QA %';`) === 0);
    check('商品评价数已还原', num(`SELECT comments FROM t_goods WHERE id=${GID};`) === 0,
      'comments=' + num(`SELECT comments FROM t_goods WHERE id=${GID};`));
    for (const k of kids) { try { k.kill(); } catch (_) {} }
    const pass = results.filter(x => x.p).length;
    console.log('\n===== 店铺商品卡 + 评价回流商品评论区 QA =====');
    results.forEach(r => console.log((r.p ? 'PASS' : 'FAIL') + '  ' + r.n + (r.extra ? '  [' + r.extra + ']' : '')));
    console.log(`\n${pass}/${results.length} passed`);
    process.exit(pass === results.length ? 0 : 1);
  }
})();
