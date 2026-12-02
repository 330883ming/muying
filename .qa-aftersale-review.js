/* 评价与售后同页 + 独立售后申请页 + 运营端售后管理同步
   覆盖：
   1) 订单卡片「评价 / 售后」打开同一页；评价自愿，不评直接关闭不写库
   2) 评价仍可单独提交，进入待审核
   3) 同页「申请售后」进入独立页，可选商品 / 类型 / 件数 / 原因
   4) 提交后 t_order_aftersale 新增待处理工单，订单转「退款中」
   5) App 售后进度页与运营端售后管理都能看到同一张工单，受理后状态同步
   6) 越权 / 非法类型 / 超额件数被服务端拒绝
   运行：node .qa-aftersale-review.js（需本地代理 8787、MySQL、Edge）
   测试数据：QA 订单 + 该订单的评论 / 售后单，跑完删除 */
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
  const profile = path.join(os.tmpdir(), 'wb-qa-afs-' + tag + '-' + port + '-' + Date.now());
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

(async () => {
  let A = null, B = null, orderNo = '';
  try {
    orderNo = 'QA-AFS-' + Date.now();
    mysql(`DELETE FROM t_order_aftersale WHERE order_no LIKE 'QA-AFS-%';
      DELETE FROM t_comment WHERE order_no LIKE 'QA-AFS-%';
      DELETE FROM t_orders WHERE order_no LIKE 'QA-AFS-%';`);

    /* ---------- 1. 造一张待评价订单 ---------- */
    const created = await post('/db/order/create', {
      phone: PHONE, address: 'QA 售后测试地址', items: [{ id: 1, q: 1 }, { id: 3, q: 2 }]
    });
    check('接口：QA 订单创建成功', created.j.ok === true, JSON.stringify(created.j).slice(0, 160));
    if (!created.j.ok) throw new Error('QA 订单创建失败：' + created.j.error);
    const autoNo = created.j.order.order_no;
    /* 生成的单号统一改成 QA-AFS- 前缀，便于清理且不影响状态机 */
    mysql(`UPDATE t_orders SET order_no='${orderNo}' WHERE order_no='${autoNo}';`);
    for (const to of ['待发货', '待收货', '待评价']) {
      const tr = await post('/db/order/status', { admin: true, order_no: orderNo, to });
      if (!tr.j.ok) throw new Error('推进订单失败：' + tr.j.error);
    }
    check('数据：QA 订单已进入待评价', val(`SELECT status FROM t_orders WHERE order_no='${orderNo}';`) === '待评价');

    /* ---------- 2. App 登录 + 打开订单 ---------- */
    A = await boot(APP, 9431, 'app');
    const login = await A.ev(`
      const demo = document.querySelector('[data-appdemo]'); if(demo) demo.click();
      await appDoLogin();
      await new Promise(r=>setTimeout(r,600));
      return { phone: appCurrentPhone(), login: !!appSession.user };`);
    check('App：演示账号登录成功', login.login && login.phone === PHONE, JSON.stringify(login));

    const opened = await A.ev(`
      openOrders('待评价');
      await new Promise(r=>setTimeout(r,1200));
      const card = [...document.querySelectorAll('#ordList .ord-card')]
        .find(c => c.textContent.includes('${orderNo}'));
      return { cards: document.querySelectorAll('#ordList .ord-card').length, hit: !!card };`);
    check('App：订单列表能找到 QA 订单', opened.hit, JSON.stringify(opened));

    /* ---------- 3. 同页评价 + 售后入口 ---------- */
    const sheet = await A.ev(`
      const card = [...document.querySelectorAll('#ordList .ord-card')]
        .find(c => c.textContent.includes('${orderNo}'));
      const btn = card && card.querySelector('[data-ord-act="review"]');
      if(!btn) return { err:'没有评价/售后按钮' };
      btn.click();
      await new Promise(r=>setTimeout(r,450));
      const panel = document.querySelector('#appSheetPanel');
      return {
        title: (panel.querySelector('.sheet-title span')||{}).textContent || '',
        tip: panel.textContent.replace(/\\s+/g,' ').slice(0, 120),
        hasAfter: !!panel.querySelector('[data-rv-aftersale]'),
        items: panel.querySelectorAll('[data-rvitem]').length,
        afterText: (panel.querySelector('[data-rv-aftersale]')||{}).textContent || ''
      };`);
    check('评价/售后：同一页打开', sheet.title === '评价与售后', JSON.stringify(sheet).slice(0, 200));
    check('评价/售后：明确评价自愿、不强制', /自愿|可以不评/.test(sheet.tip), sheet.tip);
    check('评价/售后：同页有申请售后入口', sheet.hasAfter && /申请售后/.test(sheet.afterText), JSON.stringify(sheet));

    /* 不评价直接关闭：不应产生评论 */
    const skipped = await A.ev(`
      document.querySelector('#appSheetPanel [data-sheet-close]').click();
      await new Promise(r=>setTimeout(r,250));
      return { open: document.querySelector('#appSheetMask').classList.contains('open') };`);
    check('评价自愿：不评价可直接关闭页面', skipped.open === false, JSON.stringify(skipped));
    check('评价自愿：关闭后没有写评论', num(`SELECT COUNT(*) FROM t_comment WHERE order_no='${orderNo}';`) === 0);

    /* ---------- 4. 单独提交评价 ---------- */
    const reviewed = await A.ev(`
      const card = [...document.querySelectorAll('#ordList .ord-card')]
        .find(c => c.textContent.includes('${orderNo}'));
      card.querySelector('[data-ord-act="review"]').click();
      await new Promise(r=>setTimeout(r,400));
      const item = document.querySelector('#appSheetPanel [data-rvitem]');
      if(!item) return { err:'没有待评价商品' };
      item.querySelector('[data-rvstar="5"]').click();
      item.querySelector('[data-rvtext]').value = 'QA 同页评价：评价自愿，内容真实';
      item.querySelector('[data-rvsubmit]').click();
      await new Promise(r=>setTimeout(r,1900));
      return { open: document.querySelector('#appSheetMask').classList.contains('open'),
        text: document.querySelector('#appSheetPanel').textContent.replace(/\\s+/g,' ').slice(0,100) };`);
    check('评价：提交后写入待审核评论',
      num(`SELECT COUNT(*) FROM t_comment WHERE order_no='${orderNo}' AND target_type='goods' AND status='待审核';`) === 1,
      JSON.stringify(reviewed).slice(0, 160));
    check('评价：同页售后入口仍保留（评价不是售后前置）',
      reviewed.open && /申请售后/.test(reviewed.text), reviewed.text);

    /* ---------- 5. 独立售后申请页 ---------- */
    const asOpen = await A.ev(`
      const btn = document.querySelector('#appSheetPanel [data-rv-aftersale]');
      if(!btn) return { err:'评价页没有售后入口' };
      btn.click();
      await new Promise(r=>setTimeout(r,550));
      return {
        open: document.querySelector('#appSub').classList.contains('open'),
        title: (document.querySelector('#appSubTitle')||{}).textContent || '',
        types: [...document.querySelectorAll('#appSubBody [data-astype]')].map(b=>b.textContent),
        goods: document.querySelectorAll('#appSubBody [data-asgoods]').length,
        selected: document.querySelectorAll('#appSubBody .as-goods.on').length,
        reason: !!document.querySelector('#asReason'),
        submit: !!document.querySelector('[data-assubmit]')
      };`);
    check('售后：从评价页进入独立申请页', asOpen.open && asOpen.title === '申请售后', JSON.stringify(asOpen).slice(0, 200));
    check('售后：支持选择退货退款等类型', ['仅退款', '退货退款', '换货', '补发'].every(t => asOpen.types.includes(t)), (asOpen.types || []).join('/'));
    check('售后：可选商品并填写原因', asOpen.goods === 2 && asOpen.selected === 1 && asOpen.reason && asOpen.submit, JSON.stringify(asOpen));

    /* 超额件数：此时订单仍是待评价，应由件数校验拦住，而不是状态拦截 */
    const over = await post('/db/aftersale/create', {
      phone: PHONE, order_no: orderNo, goods_id: 3, type: '仅退款', qty: 9, reason: '测试超额'
    });
    check('边界：超过购买件数被拒', over.j.ok === false && /剩余可申请/.test(over.j.error || ''), JSON.stringify(over.j).slice(0, 120));

    const submitted = await A.ev(`
      const g = document.querySelector('#appSubBody [data-asgoods="3"]');
      if(g){ g.click(); await new Promise(r=>setTimeout(r,220)); }
      const t = [...document.querySelectorAll('#appSubBody [data-astype]')].find(b=>b.textContent==='退货退款');
      t.click();
      await new Promise(r=>setTimeout(r,220));
      document.querySelector('#asReason').value = 'QA：尺码不合适，未拆封申请退货';
      document.querySelector('#asReason').dispatchEvent(new Event('input', { bubbles:true }));
      document.querySelector('[data-assubmit]').click();
      await new Promise(r=>setTimeout(r,2200));
      const body = document.querySelector('#appSubBody');
      return { success: body.textContent.includes('售后申请已提交'),
        text: body.textContent.replace(/\\s+/g,' ').slice(0, 180) };`);
    const ticketNo = val(`SELECT ticket_no FROM t_order_aftersale WHERE order_no='${orderNo}' ORDER BY id DESC LIMIT 1;`);
    const ticketId = num(`SELECT id FROM t_order_aftersale WHERE order_no='${orderNo}' ORDER BY id DESC LIMIT 1;`);
    check('售后：提交成功页显示工单号', submitted.success && !!ticketNo && submitted.text.includes(ticketNo), submitted.text);
    check('售后：运营端售后表新增一条待处理工单',
      num(`SELECT COUNT(*) FROM t_order_aftersale WHERE order_no='${orderNo}' AND type='退货退款' AND status='待处理' AND phone='${PHONE}';`) === 1,
      ticketNo);
    check('售后：退款金额按商品下单单价计算',
      String(val(`SELECT amount FROM t_order_aftersale WHERE id=${ticketId};`)) === '139.00',
      val(`SELECT amount FROM t_order_aftersale WHERE id=${ticketId};`));
    check('售后：订单同步转为退款中', val(`SELECT status FROM t_orders WHERE order_no='${orderNo}';`) === '退款中');

    /* ---------- 6. App 售后进度页 ---------- */
    const detail = await A.ev(`
      const btn = document.querySelector('#appSubBody [data-asdetail]');
      if(!btn) return { err:'成功页没有查看售后入口' };
      btn.click();
      await new Promise(r=>setTimeout(r,1400));
      return { tickets: document.querySelectorAll('#appSubBody .as-ticket').length,
        text: document.querySelector('#appSubBody').textContent.replace(/\\s+/g,' ').slice(0, 200),
        state: (document.querySelector('#appSubBody .as-state')||{}).textContent || '' };`);
    check('售后进度：App 能看到本单工单', detail.tickets === 1 && detail.text.includes(ticketNo), JSON.stringify(detail).slice(0, 200));
    check('售后进度：初始状态显示待处理', detail.state === '待处理', detail.state);

    /* 订单卡片「查看售后」也要能进同一张工单 */
    const cardDetail = await A.ev(`
      const back = document.querySelector('#appSubBody [data-asback]');
      if(back) back.click();
      await new Promise(r=>setTimeout(r,300));
      openOrders('全部');
      await new Promise(r=>setTimeout(r,1200));
      const card = [...document.querySelectorAll('#ordList .ord-card')]
        .find(c => c.textContent.includes('${orderNo}'));
      if(!card) return { err:'订单卡片丢失' };
      const btn = card.querySelector('[data-ord-act="detail"]');
      if(!btn) return { err:'没有查看售后按钮', text: card.textContent.replace(/\\s+/g,' ').slice(0,100) };
      btn.click();
      await new Promise(r=>setTimeout(r,1200));
      return { title: (document.querySelector('#appSubTitle')||{}).textContent || '',
        tickets: document.querySelectorAll('#appSubBody .as-ticket').length };
    `);
    check('售后：订单卡片「查看售后」可打开本单工单', cardDetail.title === '我的售后' && cardDetail.tickets === 1, JSON.stringify(cardDetail));

    /* ---------- 7. 运营端售后管理同步 ---------- */
    B = await boot(ADMIN, 9432, 'admin');
    await B.ev(`document.querySelector('#opLoginName').value='emp0001';
      document.querySelector('#opLoginPwd').value='123456';
      document.querySelector('#loginBtn').click(); return 1;`);
    await sleep(2800);
    await B.ev(`switchPage('aftersale'); return 1;`);
    await sleep(1800);
    const adminView = await B.ev(`return {
      page: state.page,
      rows: afsState.rows.length,
      hit: afsState.rows.some(r=>r.ticket_no==='${ticketNo}'),
      dom: document.querySelector('#afsBody').textContent.includes('${ticketNo}'),
      stateText: (afsState.rows.find(r=>r.ticket_no==='${ticketNo}')||{}).state || ''
    };`);
    check('运营端：售后管理出现用户新提交的工单', adminView.page === 'aftersale' && adminView.hit && adminView.dom, JSON.stringify(adminView));
    check('运营端：工单初始状态为待处理', adminView.stateText === '待处理', adminView.stateText);

    /* 运营端受理 → App 刷新进度 → 状态一致 */
    const accepted = await post('/db/aftersale/op', { id: ticketId, op: 'accept', agent: 'QA客服' });
    check('运营端：受理工单成功', accepted.j.ok === true, JSON.stringify(accepted.j));
    const appAfterAccept = await A.ev(`
      const btn = document.querySelector('#appSubBody [data-asreload]');
      if(btn) btn.click();
      await new Promise(r=>setTimeout(r,1200));
      return { state: (document.querySelector('#appSubBody .as-state')||{}).textContent || '',
        text: document.querySelector('#appSubBody').textContent.replace(/\\s+/g,' ').slice(0, 160) };`);
    check('双端同步：受理后 App 进度显示处理中', appAfterAccept.state === '处理中', JSON.stringify(appAfterAccept).slice(0, 160));
    const adminAfterAccept = await B.ev(`
      await loadAftersales(true);
      await new Promise(r=>setTimeout(r,400));
      const r = afsState.rows.find(x=>x.ticket_no==='${ticketNo}');
      return { state: r ? r.state : '', agent: r ? r.agent : '' };`);
    check('双端同步：运营端受理后状态与处理人一致', adminAfterAccept.state === '处理中' && adminAfterAccept.agent === 'QA客服', JSON.stringify(adminAfterAccept));

    /* ---------- 8. 安全与边界 ---------- */
    const other = await post('/db/aftersales', { phone: '13900000002', order_no: orderNo });
    check('越权：其他账号查不到这张售后单', other.j.ok === true && (other.j.rows || []).length === 0, JSON.stringify(other.j).slice(0, 120));
    const badType = await post('/db/aftersale/create', {
      phone: PHONE, order_no: orderNo, goods_id: 1, type: '随便退', qty: 1, reason: '测试'
    });
    check('边界：非法院后类型被拒', badType.j.ok === false, JSON.stringify(badType.j).slice(0, 120));
    const dup = await post('/db/aftersale/create', {
      phone: PHONE, order_no: orderNo, goods_id: 1, type: '仅退款', qty: 1, reason: '重复申请测试'
    });
    check('边界：订单已退款中不允许再申请', dup.j.ok === false && /暂不能申请售后/.test(dup.j.error || ''), JSON.stringify(dup.j).slice(0, 120));

  } catch (e) {
    check('QA 执行未抛异常', false, e && e.message);
  } finally {
    /* ---------- 清理测试数据 ---------- */
    try {
      mysql(`DELETE FROM t_order_aftersale WHERE order_no LIKE 'QA-AFS-%';
        DELETE FROM t_comment WHERE order_no LIKE 'QA-AFS-%';
        DELETE FROM t_orders WHERE order_no LIKE 'QA-AFS-%';`);
    } catch (_) {}
    const leftover = num("SELECT COUNT(*) FROM t_orders WHERE order_no LIKE 'QA-AFS-%';")
      + num("SELECT COUNT(*) FROM t_order_aftersale WHERE order_no LIKE 'QA-AFS-%';")
      + num("SELECT COUNT(*) FROM t_comment WHERE order_no LIKE 'QA-AFS-%';");
    check('清理：QA 订单 / 评论 / 售后单已删除', leftover === 0, 'leftover=' + leftover);
    for (const k of kids) { try { k.kill(); } catch (_) {} }
    const pass = results.filter(x => x.p).length;
    for (const r of results) console.log((r.p ? 'PASS' : 'FAIL') + ' ' + r.n + (r.extra ? ' | ' + r.extra : ''));
    console.log(`\n${pass}/${results.length} 通过`);
    if (pass !== results.length) process.exitCode = 1;
  }
})();
