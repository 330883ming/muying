/* 商品评论关联商品主键 + 已购才能评价 + AI 导购读口碑
   覆盖：表结构（外键 / 唯一键 / 商品名与主键一致）、评论数与好评率聚合、
        商品详情评价区、待评价逐件评价、非本人/非本单/重复评价被拒、
        审核通过后商品评论数回写、后台列表展示商品ID。
   运行：node .qa-review-goods.js（需本地代理 8787、MySQL、Edge）
   测试数据：订单号 QA-RV- 开头 + 商品 2/3 的测试评价，跑完删除并校正评论数 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const PORT = 9391;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-rv-' + Date.now());
const APP = 'http://127.0.0.1:8787/index.html';
const ADMIN = 'http://127.0.0.1:8787/admin.html';
const PHONE = '13800000001';
const ORDER = 'QA-RV-' + Date.now();
const CFG = { host: '127.0.0.1', user: 'root', password: 'm240511', database: 'mama_shop' };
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
  const r = await fetch('http://127.0.0.1:8787' + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, CFG, body))
  });
  return r.json();
};
const cleanup = () => {
  mysql(`DELETE FROM t_comment WHERE target_type='goods' AND order_no LIKE 'QA-RV-%';
    DELETE FROM t_orders WHERE order_no LIKE 'QA-RV-%';
    UPDATE t_goods g LEFT JOIN (SELECT target_id,COUNT(*) n FROM t_comment WHERE target_type='goods' AND status='已通过' GROUP BY target_id) r
      ON r.target_id=g.id SET g.comments=COALESCE(r.n,0) WHERE g.id IN (2,3);`);
};

async function boot(url, port) {
  const profile = path.join(os.tmpdir(), 'wb-qa-rv-p' + port + '-' + Date.now());
  fs.rmSync(profile, { recursive: true, force: true });
  const child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--window-size=1560,1040', '--force-device-scale-factor=1', url], { stdio: 'ignore' });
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
  cleanup();
  mysql(`INSERT INTO t_orders (order_no,user_name,phone,items,qty,goods_amount,discount,freight,amount,pay_method,status,address)
    VALUES ('${ORDER}','小满妈妈','${PHONE}',
      JSON_ARRAY(JSON_OBJECT('id',2,'name','A2 幼儿配方奶粉 2段','q',1),JSON_OBJECT('id',3,'name','超薄透气纸尿裤 L码','q',1)),
      2,407,0,0,407,'','待评价','浙江省杭州市西湖区测试路 1 号');`);

  /* ---------- 1. 表结构：全部评论一张表，商品评论关联商品主键 ---------- */
  const tb = num(`SELECT COUNT(*) FROM information_schema.TABLES
    WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_comment';`);
  const oldTb = num(`SELECT COUNT(*) FROM information_schema.TABLES
    WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_order_review';`);
  check('表结构：全部评论只保留 t_comment 一张表（旧 t_order_review 已合并删除）',
    tb === 1 && oldTb === 0, 't_comment=' + tb + ' / t_order_review=' + oldTb);
  const fk = num(`SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
    WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_comment'
      AND CONSTRAINT_NAME='fk_cm_goods' AND CONSTRAINT_TYPE='FOREIGN KEY';`);
  check('表结构：t_comment.goods_id 生成列外键指向 t_goods(id)', fk === 1, 'fk=' + fk);
  const uk = num(`SELECT COUNT(*) FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_comment' AND INDEX_NAME='uk_cm_order_target';`);
  check('表结构：唯一键 (order_no, target_id) 防同单同商品重复评价', uk === 2, 'index_cols=' + uk);
  const typeCol = num(`SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_comment' AND COLUMN_NAME='target_type';`);
  check('表结构：用 target_type 区分评论类型', typeCol === 1, 'target_type=' + typeCol);
  const orphan = num(`SELECT COUNT(*) FROM t_comment c LEFT JOIN t_goods g ON g.id=c.goods_id
    WHERE c.target_type='goods' AND (c.goods_id IS NULL OR g.id IS NULL);`);
  check('数据：没有挂不到商品的孤儿评价', orphan === 0, 'orphan=' + orphan);
  const mismatch = num(`SELECT COUNT(*) FROM t_comment c JOIN t_goods g ON g.id=c.goods_id
    WHERE c.target_type='goods' AND c.target_title<>g.name;`);
  check('数据：商品评价的名称快照与主键指向的商品一致', mismatch === 0, 'mismatch=' + mismatch);
  const byType = mysql(`SELECT target_type, COUNT(*) FROM t_comment GROUP BY target_type ORDER BY target_type;`).trim().split(/\r?\n/);
  check('数据：同一张表里同时有商品与内容评论', byType.length >= 2 && byType.join(' ').indexOf('goods') >= 0, byType.join(' | '));
  const seeded = num(`SELECT COUNT(*) FROM t_comment WHERE target_type='goods' AND status='已通过';`);
  check('数据：存在已通过的演示评价供详情/AI 使用', seeded > 0, 'approved=' + seeded);

  /* ---------- 2. 聚合口径：评论数 / 好评率来自本表 ---------- */
  const dbStat = mysql(`SELECT COUNT(*), ROUND(SUM(rating>=4)*100/NULLIF(COUNT(*),0)) FROM t_comment WHERE target_type='goods' AND target_id=2 AND status='已通过';`)
    .trim().split('\t');
  const goods = await post('/db/goods', {});
  const g2 = (goods.goods || []).find(x => Number(x.id) === 2);
  check('接口：/db/goods 的评论数 = 商品主键下已通过评价条数',
    g2 && Number(g2.comments) === Number(dbStat[0]), g2 && `${g2.comments} vs ${dbStat[0]}`);
  check('接口：/db/goods 返回好评率（rating>=4 占比）',
    g2 && Number(g2.rv_rate) === Number(dbStat[1]), g2 && `${g2.rv_rate} vs ${dbStat[1]}`);
  check('接口：/db/goods 返回代表评价摘要（供 AI 引用）',
    g2 && String(g2.rv_best || '').length > 4, g2 && String(g2.rv_best).slice(0, 30));

  const det = await post('/db/goods/reviews', { goods_id: 2, phone: PHONE });
  const onlyApproved = (det.rows || []).length === Number(dbStat[0]);
  check('接口：详情评价只返回「已通过」的评价', det.ok && onlyApproved, `${(det.rows || []).length} vs ${dbStat[0]}`);
  check('接口：详情统计（条数/平均分/好评率）与库一致',
    Number(det.stats.count) === Number(dbStat[0]) && Number(det.stats.rate) === Number(dbStat[1]),
    JSON.stringify(det.stats));
  const pendingOrder = (det.pending || []).some(x => x.order_no === ORDER);
  check('接口：当前账号有该商品的待评价订单，can_review=true', det.can_review === true && pendingOrder,
    JSON.stringify(det.pending));
  const detGuest = await post('/db/goods/reviews', { goods_id: 2 });
  check('接口：未登录不返回待评价订单', detGuest.ok && detGuest.can_review === false && (detGuest.pending || []).length === 0,
    JSON.stringify(detGuest.pending));

  /* 同一张 t_comment：内容评论接口默认排除商品，指定 target_type=goods 可单独取 */
  const cmContent = await post('/db/comments', {});
  check('接口：/db/comments 默认只返回内容评论，不混入商品',
    cmContent.ok && cmContent.rows.length > 0 && cmContent.rows.every(r => r.target_type !== 'goods'),
    cmContent.rows.length + ' 条 / ' + [...new Set(cmContent.rows.map(r => r.target_type))].join(','));
  const cmGoods = await post('/db/comments', { target_type: 'goods' });
  check('接口：同一接口传 target_type=goods 可单独取商品评论',
    cmGoods.ok && cmGoods.rows.length > 0 && cmGoods.rows.every(r => r.target_type === 'goods'),
    cmGoods.rows.length + ' 条');

  /* ---------- 3. 服务端校验：只有买过这件商品才能评 ---------- */
  const rWrongPhone = await post('/db/review/create', { phone: '13800000002', order_no: ORDER, goods_id: 2, rating: 5, content: 'QA 越权评价测试' });
  check('校验：别人的订单不能评价', rWrongPhone.ok === false && /不属于当前账号/.test(rWrongPhone.error), rWrongPhone.error);
  const rNotInOrder = await post('/db/review/create', { phone: PHONE, order_no: ORDER, goods_id: 7, rating: 5, content: 'QA 未购买评价测试' });
  check('校验：订单里没有的商品不能评价', rNotInOrder.ok === false && /不在该订单/.test(rNotInOrder.error), rNotInOrder.error);
  mysql(`INSERT INTO t_orders (order_no,user_name,phone,items,qty,goods_amount,amount,status,address)
    VALUES ('${ORDER}-PAY','小满妈妈','${PHONE}',JSON_ARRAY(JSON_OBJECT('id',2,'name','x','q',1)),1,268,268,'待付款','测试地址');`);
  const rUnpaid = await post('/db/review/create', { phone: PHONE, order_no: ORDER + '-PAY', goods_id: 2, rating: 5, content: 'QA 未付款评价测试' });
  check('校验：未付款订单不能评价', rUnpaid.ok === false && /付款收货后/.test(rUnpaid.error), rUnpaid.error);

  /* ---------- 4. App：详情评价区 + 待评价提交 ---------- */
  const A = await boot(APP, PORT);
  await sleep(1200);
  await A.ev(`localStorage.setItem("mama_app_session", JSON.stringify({phone:"${PHONE}",nickname:"小满妈妈",level:"白金会员",baby_month:12,points:0})); location.reload(); return 1;`);
  await sleep(2600);
  await A.ev(`window.appOpenDetail(2); return 1;`);
  await sleep(1500);
  const rvUI = await A.ev(`
    const box = document.querySelector("#pdRv");
    return { has: !!box, txt: (box||{}).textContent||"", rows: document.querySelectorAll("#pdRv .pd-rv-item").length };`);
  check('App：商品详情展示该主键下的评价与好评率',
    rvUI.has && /好评率/.test(rvUI.txt) && rvUI.rows > 0 && rvUI.rows <= 3, rvUI.rows + ' 条 / ' + rvUI.txt.replace(/\s+/g, ' ').slice(0, 40));

  const noRv = await A.ev(`
    window.appCloseSheet();
    window.appOpenDetail(225);
    await new Promise(r=>setTimeout(r,1200));
    const box = document.querySelector("#pdRv");
    return { txt:(box||{}).textContent||"", go: !!document.querySelector("#pdRv [data-rvfromdetail]") };`);
  check('App：没有评价的商品显示暂无评价，且未购买时没有写评价入口',
    /暂无已通过的评价/.test(noRv.txt) && /购买过这件商品/.test(noRv.txt) && noRv.go === false,
    noRv.txt.replace(/\s+/g, ' ').slice(0, 60));
  await A.ev(`window.appCloseSheet(); return 1;`);

  await A.ev(`document.querySelector('[data-order-filter="全部"]').click(); return 1;`);
  await sleep(1800);
  const ord = await A.ev(`const o=(ordersData||[]).find(x=>x.order_no==="${ORDER}"); return o?{id:o.id,status:o.status,btn:!!document.querySelector('[data-ord-id="'+o.id+'"] [data-ord-act="review"]')}:null;`);
  check('App：待评价订单出现「去评价」入口', ord && ord.status === '待评价' && ord.btn === true, JSON.stringify(ord));
  await A.ev(`const o=(ordersData||[]).find(x=>x.order_no==="${ORDER}"); document.querySelector('[data-ord-id="'+o.id+'"] [data-ord-act="review"]').click(); return 1;`);
  await sleep(500);
  const form = await A.ev(`return { rows: document.querySelectorAll('#appSheetPanel [data-rvitem]').length,
    title: (document.querySelector('#appSheetPanel .sheet-title')||{}).textContent||'' };`);
  check('App：评价表单逐件列出订单商品', form.rows === 2 && /评价与售后/.test(form.title), JSON.stringify(form));

  await A.ev(`const b=document.querySelector('#appSheetPanel [data-rvitem]');
    b.querySelector('[data-rvstar="5"]').click();
    b.querySelector('[data-rvtext]').value='QA：奶粉冲开细腻，宝宝喝了没有胀气，会回购。';
    b.querySelector('[data-rvsubmit]').click(); return 1;`);
  await sleep(2400);
  const after1 = await A.ev(`return { done: document.querySelectorAll('#appSheetPanel .rv-done').length,
    rows: document.querySelectorAll('#appSheetPanel [data-rvitem]').length };`);
  const dbRv = mysql(`SELECT target_id,target_title,rating,status FROM t_comment WHERE target_type='goods' AND order_no='${ORDER}' AND target_id=2;`).trim().split('\t');
  check('App：提交后写库为待审核，商品名取自主键对应商品',
    dbRv[0] === '2' && dbRv[1] === 'A2 幼儿配方奶粉 2段' && dbRv[2] === '5' && dbRv[3] === '待审核',
    dbRv.join(' / '));
  check('App：已评价商品标记「已评价」且不再出现表单', after1.done === 1 && after1.rows === 1, JSON.stringify(after1));

  const dup = await post('/db/review/create', { phone: PHONE, order_no: ORDER, goods_id: 2, rating: 4, content: 'QA 重复评价' });
  check('校验：同一订单同一商品不能重复评价', dup.ok === false && /已经评价过/.test(dup.error), dup.error);

  await A.ev(`const b=document.querySelector('#appSheetPanel [data-rvitem]');
    b.querySelector('[data-rvstar="4"]').click();
    b.querySelector('[data-rvtext]').value='QA：纸尿裤夜用没有漏，早上起来也干爽。';
    b.querySelector('[data-rvsubmit]').click(); return 1;`);
  await sleep(2800);
  const after2 = await A.ev(`return { open: document.querySelector('#appSheetMask').classList.contains('open'),
    status: (ordersData||[]).find(x=>x.order_no==="${ORDER}").status };`);
  check('App：订单商品全部评价后状态推进为已完成', after2.open === false && after2.status === '已完成', JSON.stringify(after2));
  const dbOrder = val(`SELECT status FROM t_orders WHERE order_no='${ORDER}';`);
  check('数据库：订单状态同步为已完成', dbOrder === '已完成', dbOrder);

  /* ---------- 5. 审核通过 → 商品评论数 / 详情 / AI 数据同步 ---------- */
  const beforeComments = num('SELECT comments FROM t_goods WHERE id=2;');
  const rvId = num(`SELECT MAX(id) FROM t_comment WHERE target_type='goods' AND order_no='${ORDER}' AND target_id=2;`);
  const approved = await post('/db/review/op', { id: rvId, op: 'approve' });
  const afterComments = num('SELECT comments FROM t_goods WHERE id=2;');
  check('审核：通过后商品评论数 +1', approved.ok === true && afterComments === beforeComments + 1,
    `${beforeComments} -> ${afterComments}`);
  const det2 = await post('/db/goods/reviews', { goods_id: 2, phone: PHONE });
  check('审核：通过后详情评价接口能读到这条评价',
    det2.ok && (det2.rows || []).some(r => r.content.indexOf('QA：奶粉冲开细腻') === 0),
    (det2.rows || []).length + ' 条');
  const goods2 = (await post('/db/goods', {})).goods.find(x => Number(x.id) === 2);
  check('AI 导购：商品目录口径同步（评论数 / 好评率 / 口碑摘要）',
    Number(goods2.comments) === afterComments && Number(goods2.rv_rate) > 0 && !!goods2.rv_best,
    `${goods2.comments}条 ${goods2.rv_rate}%`);

  /* AI 导购：目录带好评率，口碑类提问把真实评价摘要注入提示词 */
  const aiPrompt = await A.ev(`
    const cat = aiCatalog();
    const sys = aiSystemPrompt("哪款奶粉口碑最好，评价怎么样");
    const line = (sys.match(/【用户口碑[^\\n]*/) || [""])[0];
    return { catRate: /好评\\d+%/.test(cat), hasRv: sys.indexOf("【用户口碑") >= 0,
      hasRule: sys.indexOf("禁止编造评价") >= 0, line };`);
  check('AI 导购：商品目录带好评率，口碑提问注入已通过评价摘要并禁止编造',
    aiPrompt.catRate && aiPrompt.hasRv && aiPrompt.hasRule, aiPrompt.line.slice(0, 90));

  /* 回滚这条评价的审核状态，验证评论数回落 */
  await post('/db/review/op', { id: rvId, op: 'reject' });
  check('审核：驳回后商品评论数回落', num('SELECT comments FROM t_goods WHERE id=2;') === beforeComments,
    'comments=' + num('SELECT comments FROM t_goods WHERE id=2;'));

  /* ---------- 6. 后台：商品评论展示商品ID ---------- */
  const B = await boot(ADMIN, PORT + 1);
  await sleep(1800);
  const adminUI = await B.ev(`
    const nav = [...document.querySelectorAll('#menu [data-page], #menu [data-nav], [data-page]')].find(el => (el.dataset.page||'') === 'review');
    if(nav) nav.click();
    await new Promise(r=>setTimeout(r,2200));
    const q = document.querySelector('#rvQ');
    if(q){ q.value = '${ORDER}'; q.dispatchEvent(new KeyboardEvent('keydown', { key:'Enter', bubbles:true })); q.dispatchEvent(new Event('input', { bubbles:true })); }
    await new Promise(r=>setTimeout(r,900));
    const rows = [...document.querySelectorAll('#reviewBody tr[data-rvrow]')];
    return { page: (typeof state!=='undefined' && state.page) || '', rows: rows.length,
      txts: rows.map(r => r.textContent || '') };`);
  check('后台：商品评论列表显示商品主键（商品ID #2 / #3）',
    adminUI.rows >= 2
      && (adminUI.txts || []).some(t => t.indexOf('商品ID #2') >= 0)
      && (adminUI.txts || []).some(t => t.indexOf('商品ID #3') >= 0),
    adminUI.rows + ' 行 / ' + (adminUI.txts || []).map(t => t.replace(/\s+/g, ' ').slice(0, 60)).join(' | '));

  kids.forEach(k => { try { k.kill(); } catch (_) {} });
  cleanup();
  check('清理：测试评价与订单已删除', num(`SELECT COUNT(*) FROM t_comment WHERE target_type='goods' AND order_no LIKE 'QA-RV-%';`) === 0);

  const pass = results.filter(r => r.p).length;
  results.forEach(r => console.log((r.p ? 'PASS  ' : 'FAIL  ') + r.n + (r.p ? '' : '  → ' + r.extra)));
  console.log('\n合计 ' + pass + '/' + results.length + ' 通过');
  if (pass !== results.length) process.exitCode = 1;
})().catch(e => {
  console.error('ERR', e.message);
  kids.forEach(k => { try { k.kill(); } catch (_) {} });
  try { cleanup(); } catch (_) {}
  process.exitCode = 1;
});
