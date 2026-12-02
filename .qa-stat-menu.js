/* 运营端菜单改版 + 评论 / 售后 / 数据统计
   覆盖：左侧菜单层级（评论管理是分组，订单管理 → 评论管理 → 售后管理；数据统计一个板块一页）、
        评论审核 / 回复 / 两次点击删除、售后受理 / 驳回必填原因 / 完成、
        统计总览卡片跳转、各板块 KPI 与库内真实数字一致、快捷时间与非法区间拦截、代理契约。
   运行：node .qa-stat-menu.js（需本地代理 8787、MySQL、Edge）
   测试数据：order_no / ticket_no / user_name 以 QA-STAT 开头的评论与售后单，跑完删除 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const ADMIN = 'http://127.0.0.1:8787/admin.html';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });
const kids = [];

function mysql(sql) {
  return execFileSync(MYSQL, ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4', 'mama_shop', '-r', '-N', '-e', sql],
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}
const clean = () => {
  mysql("DELETE FROM t_comment WHERE target_type='goods' AND (order_no LIKE 'QA-STAT%' OR user_name LIKE 'QA统计%');");
  mysql("DELETE FROM t_order_aftersale WHERE ticket_no LIKE 'QA-STAT%' OR order_no LIKE 'QA-STAT%';");
};
const day = n => {
  const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n);
  const p = x => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

async function boot(url, port, tag, w, h) {
  const profile = path.join(os.tmpdir(), `wb-qa-stat-${tag}-` + Date.now());
  fs.rmSync(profile, { recursive: true, force: true });
  const child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', `--window-size=${w || 1560},${h || 1040}`, '--force-device-scale-factor=1', url], { stdio: 'ignore' });
  kids.push(child);
  let target;
  for (let i = 0; i < 60; i++) {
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
  clean();
  /* 两条待审核评价 + 两张待处理售后单（一张用于驳回、一张用于完成） */
  mysql(`INSERT INTO t_comment (target_type,target_id,target_title,order_no,user_name,user_key,rating,content,imgs,status,reply,created_at) VALUES
    ('goods',1,'QA 测试商品一','QA-STAT-R1','QA统计用户','13800009999',4,'QA 评论内容：包装完整，宝宝喜欢',JSON_ARRAY(),'待审核','',NOW() - INTERVAL 2 HOUR),
    ('goods',2,'QA 测试商品二','QA-STAT-R2','QA统计用户','13800009999',2,'QA 评论内容：物流有点慢',JSON_ARRAY(),'待审核','',NOW() - INTERVAL 1 HOUR);`);
  mysql(`INSERT INTO t_order_aftersale (ticket_no,order_no,user_name,phone,type,reason,amount,qty,status,remark,agent,apply_at) VALUES
    ('QA-STAT-AF1','QA-STAT-R1','QA统计用户','13800009999','仅退款','QA 售后原因：拍错了',99.00,1,'待处理','','',NOW() - INTERVAL 3 HOUR),
    ('QA-STAT-AF2','QA-STAT-R2','QA统计用户','13800009999','退货退款','QA 售后原因：尺寸不合适',128.00,2,'待处理','','',NOW() - INTERVAL 2 HOUR);`);

  const cfgs = { host: '127.0.0.1', port: '3306', user: 'root', password: 'm240511', database: 'mama_shop' };
  const post = async (p, body) => {
    const r = await fetch('http://127.0.0.1:8787' + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({}, cfgs, body)) });
    return { status: r.status, j: await r.json() };
  };

  /* ---------- 1. 代理契约 ---------- */
  const board = await post('/db/stat', { from: day(-29), to: day(0) });
  const b = board.j.board || {};
  check('代理：/db/stat 返回全部板块',
    board.j.ok === true && !!b.goods && !!b.order && !!b.review && !!b.aftersale && !!b.user && !!b.act && !!b.community && !!b.cs && !!b.ai && !!b.kb,
    Object.keys(b).join(','));
  check('代理：商品数 / 订单数与库内一致', (() => {
    const g = Number(mysql('SELECT COUNT(*) FROM t_goods;').trim());
    const o = Number(mysql("SELECT COUNT(*) FROM t_orders WHERE status<>'已取消';").trim());
    return Number(b.goods.total) === g && Number(b.order.total) === o;
  })(), `goods=${b.goods && b.goods.total} order=${b.order && b.order.total}`);
  check('代理：支付方式按「未支付」归并', (b.order.byPay || []).some(x => x.k === '未支付'), JSON.stringify(b.order.byPay));
  check('代理：售后「已同意」折算成处理中',
    (b.aftersale.byStatus || []).every(x => x.k !== '已同意'), JSON.stringify(b.aftersale.byStatus));
  check('代理：评论评分分布 1-5 星齐全或有数据', Array.isArray(b.review.byRating), JSON.stringify(b.review.byRating));

  const rvList = await post('/db/reviews', { q: 'QA-STAT' });
  check('代理：评论按关键词过滤到 2 条', rvList.j.ok === true && rvList.j.rows.length === 2, rvList.j.rows && rvList.j.rows.length);
  const afsList = await post('/db/aftersales', { q: 'QA-STAT' });
  check('代理：售后按关键词过滤到 2 张', afsList.j.ok === true && afsList.j.rows.length === 2, afsList.j.rows && afsList.j.rows.length);
  const badOp = await post('/db/review/op', { id: 0, op: 'approve' });
  check('代理：评论操作缺 id 直接 400', badOp.status === 400 && badOp.j.ok === false, badOp.status);
  const rejectNoRemark = await post('/db/aftersale/op', { id: afsList.j.rows[0].id, op: 'reject', remark: '' });
  check('代理：驳回售后不填原因被拒', rejectNoRemark.j.ok === false, JSON.stringify(rejectNoRemark.j));

  /* ---------- 2. 菜单层级 ---------- */
  const A = await boot(ADMIN, 9396, 'admin');
  await A.ev(`localStorage.setItem('mama_op_session', JSON.stringify({login_name:'admin',name:'超级管理员',employee_no:'E001',role:'超级管理员',at:Date.now()})); location.reload(); return 1;`);
  await sleep(2200);
  const menu = await A.ev(`
    opHideLogin(); opApplyIdentity();
    const ids = [...document.querySelectorAll('#menu [data-page]')].map(b=>b.dataset.page);
    const lvl = id => { const b=document.querySelector('#menu [data-page="'+id+'"]'); return b ? !!b.closest('.m-sub') : null; };
    const statKids = [...document.querySelectorAll('#statSub [data-page]')].map(b=>b.dataset.page);
    const cmKids = [...document.querySelectorAll('#reviewSub [data-page]')].map(b=>b.dataset.page);
    const top = [...document.querySelectorAll('#menu > .m-item')].map(b=>b.textContent.trim());
    return { ids, reviewLvl:lvl('review'), afsLvl:lvl('aftersale'), orderLvl:lvl('order'),
      statBtn: !!document.querySelector('#statBtn'), statKids, cmKids, top,
      cmBtn: !!document.querySelector('#reviewBtn'), cmOpen: (document.getElementById('reviewSub')||{}).className,
      iOrder: top.indexOf('订单管理'), iCm: top.indexOf('评论管理'), iAfs: top.indexOf('售后管理') };`);
  check('菜单：评论管理是分组，排在订单管理下面', menu.cmBtn === true && menu.iCm === menu.iOrder + 1,
    `order=${menu.iOrder} 评论管理=${menu.iCm} btn=${menu.cmBtn}`);
  check('菜单：售后管理紧跟评论管理', menu.iAfs === menu.iCm + 1, `评论管理=${menu.iCm} afs=${menu.iAfs}`);
  check('菜单：评论管理下五个子页（商品 / 文章 / 种草 / 帖子 / 动态）',
    menu.cmKids.length === 5 && menu.cmKids.join(',') === 'review,reviewArticle,reviewNote,reviewPost,reviewFeed',
    menu.cmKids.join(','));
  check('菜单：五个评论页都在二级菜单里，商品评论不再与订单同级',
    menu.reviewLvl === true && menu.orderLvl === false && menu.afsLvl === false,
    `review=${menu.reviewLvl} order=${menu.orderLvl} afs=${menu.afsLvl}`);
  check('菜单：出现「数据统计」分组', menu.statBtn === true);
  check('菜单：数据统计下 10 个板块各一页',
    menu.statKids.length === 10 && menu.statKids[0] === 'statOverview'
    && ['statGoods','statOrder','statReview','statAfter','statUser','statAct','statCommunity','statCs','statAi'].every(id=>menu.statKids.includes(id)),
    menu.statKids.join(','));

  /* ---------- 3. 评论管理 ---------- */
  const rv = await A.ev(`
    switchPage('review');
    for(let i=0;i<50;i++){ await new Promise(r=>setTimeout(r,200)); if(document.querySelectorAll('#reviewBody .gt tbody tr[data-rvrow]').length) break; }
    const q = document.getElementById('rvQ');
    q.value = 'QA-STAT'; q.dispatchEvent(new Event('input',{bubbles:true}));
    await new Promise(r=>setTimeout(r,300));
    const rows = [...document.querySelectorAll('#reviewBody .gt tbody tr[data-rvrow]')];
    return { n: rows.length, cnt: (document.getElementById('rvCnt')||{}).textContent,
      chips: [...document.querySelectorAll('[data-rvfilter="status"]')].map(b=>b.textContent.trim()),
      first: rows[0] ? rows[0].textContent.replace(/\\s+/g,' ').slice(0,120) : '',
      hasStar: !!document.querySelector('.rv-star') };`);
  check('评论页：搜索 QA-STAT 命中 2 条', rv.n === 2, rv.n + ' / ' + rv.cnt);
  check('评论页：状态胶囊带数量（全部 / 待审核 / 已通过 / 已驳回）',
    rv.chips.length === 4 && rv.chips[0].startsWith('全部') && rv.chips[1].startsWith('待审核'), rv.chips.join(' | '));
  check('评论页：评分以星级展示', rv.hasStar === true);

  const rvFilter = await A.ev(`
    [...document.querySelectorAll('[data-rvfilter="status"]')].find(b=>b.dataset.v==='已通过').click();
    await new Promise(r=>setTimeout(r,250));
    const passed = document.querySelectorAll('#reviewBody .gt tbody tr[data-rvrow]').length;
    [...document.querySelectorAll('[data-rvfilter="status"]')].find(b=>b.dataset.v==='').click();
    await new Promise(r=>setTimeout(r,250));
    const all = document.querySelectorAll('#reviewBody .gt tbody tr[data-rvrow]').length;
    return { passed, all };`);
  check('评论页：切「已通过」后 QA 数据被筛掉（0 条）', rvFilter.passed === 0, rvFilter.passed);
  check('评论页：切回「全部」恢复 2 条', rvFilter.all === 2, rvFilter.all);

  const rvApprove = await A.ev(`
    const btn = document.querySelector('#reviewBody [data-rvact="approve"]');
    const id = Number(btn.dataset.id);
    btn.click();
    await new Promise(r=>setTimeout(r,1600));
    return { id, rows: [...document.querySelectorAll('#reviewBody .gt tbody tr[data-rvrow]')].length,
      toast: (document.getElementById('toast')||{}).textContent };`);
  const rvSt = mysql(`SELECT status FROM t_comment WHERE id=${rvApprove.id};`).trim();
  check('评论页：点「通过」写库为已通过', rvSt === '已通过', rvSt + ' / ' + rvApprove.toast);

  const rvReply = await A.ev(`
    const btn = [...document.querySelectorAll('#reviewBody [data-rvact="reply"]')][0];
    const id = Number(btn.dataset.id);
    btn.click();
    await new Promise(r=>setTimeout(r,300));
    const ta = document.querySelector('#reviewBody [data-rvdraft]');
    ta.value = 'QA 商家回复：谢谢支持';
    document.querySelector('#reviewBody [data-rvact="replysave"]').click();
    for(let i=0;i<40;i++){ await new Promise(r=>setTimeout(r,200)); if(!document.querySelector('#reviewBody [data-rvdraft]') && !rvState.loading) break; }
    return { id, hasReplyBlock: !!document.querySelector('.rv-reply') };`);
  const rvReplyDb = mysql(`SELECT reply FROM t_comment WHERE id=${rvReply.id};`).trim();
  check('评论页：回复写库并显示在评价下方',
    rvReplyDb === 'QA 商家回复：谢谢支持' && rvReply.hasReplyBlock === true, rvReplyDb);

  const rvDel = await A.ev(`
    const id = Number(document.querySelector('#reviewBody [data-rvact="delete"]').dataset.id);
    document.querySelector('#reviewBody [data-rvact="delete"]').click();
    await new Promise(r=>setTimeout(r,300));
    const label = document.querySelector('#reviewBody [data-rvact="delete"]').textContent.trim();
    return { id, label, toast: (document.getElementById('toast')||{}).textContent };`);
  check('评论页：第一次点删除只变成「确认删除」', rvDel.label === '确认删除', rvDel.label + ' / ' + rvDel.toast);
  const rvDel2 = await A.ev(`
    document.querySelector('#reviewBody [data-rvact="delete"]').click();
    for(let i=0;i<40;i++){ await new Promise(r=>setTimeout(r,200)); if(document.querySelectorAll('#reviewBody .gt tbody tr[data-rvrow]').length===1) break; }
    return document.querySelectorAll('#reviewBody .gt tbody tr[data-rvrow]').length;`);
  const rvGone = mysql(`SELECT COUNT(*) FROM t_comment WHERE id=${rvDel.id};`).trim();
  check('评论页：第二次点击真正删除，列表剩 1 条', rvDel2 === 1 && rvGone === '0', `rows=${rvDel2} db=${rvGone}`);

  /* ---------- 4. 售后管理 ---------- */
  const afs = await A.ev(`
    switchPage('aftersale');
    for(let i=0;i<50;i++){ await new Promise(r=>setTimeout(r,200)); if(document.querySelectorAll('#afsBody .gt tbody tr[data-afsrow]').length) break; }
    const q = document.getElementById('afsQ');
    q.value = 'QA-STAT'; q.dispatchEvent(new Event('input',{bubbles:true}));
    await new Promise(r=>setTimeout(r,300));
    return { n: document.querySelectorAll('#afsBody .gt tbody tr[data-afsrow]').length,
      chips: [...document.querySelectorAll('[data-afsfilter="status"]')].map(b=>b.textContent.trim()),
      typeSel: !!document.querySelector('[data-afsfilter="type"]') };`);
  check('售后页：搜索 QA-STAT 命中 2 张', afs.n === 2, afs.n);
  check('售后页：状态胶囊 + 类型筛选都在',
    afs.chips.length === 5 && afs.chips[1].startsWith('待处理') && afs.typeSel === true, afs.chips.join(' | '));

  const afsAccept = await A.ev(`
    const btn = document.querySelector('#afsBody [data-afsact="accept"]');
    const id = Number(btn.dataset.id);
    btn.click();
    await new Promise(r=>setTimeout(r,1600));
    return { id, toast:(document.getElementById('toast')||{}).textContent };`);
  const afsSt = mysql(`SELECT status,agent FROM t_order_aftersale WHERE id=${afsAccept.id};`).replace(/\n/g, ' ').trim();
  check('售后页：受理写库为处理中并记处理人', afsSt.indexOf('处理中') === 0 && afsSt.indexOf('运营客服') > 0, afsSt);

  const afsRejectNo = await A.ev(`
    const btn = document.querySelector('#afsBody [data-afsact="reject"]');
    const id = Number(btn.dataset.id);
    btn.click();
    await new Promise(r=>setTimeout(r,350));
    return { id, open: !!document.querySelector('#afsBody [data-afsdraft]'), toast:(document.getElementById('toast')||{}).textContent };`);
  const afsSt2 = mysql(`SELECT status FROM t_order_aftersale WHERE id=${afsRejectNo.id};`).trim();
  check('售后页：不填原因点驳回 → 展开详情并提示，状态不动',
    afsRejectNo.open === true && afsRejectNo.toast.indexOf('驳回需要填写原因') >= 0 && afsSt2 === '处理中',
    afsRejectNo.toast + ' / ' + afsSt2);

  const afsReject = await A.ev(`
    const ta = document.querySelector('#afsBody [data-afsdraft]');
    ta.value = 'QA 驳回原因：已拆封不支持仅退款';
    document.querySelector('#afsBody [data-afsact="reject"]').click();
    await new Promise(r=>setTimeout(r,1600));
    return (document.getElementById('toast')||{}).textContent;`);
  const afsSt3 = mysql(`SELECT status,remark,handle_at IS NOT NULL FROM t_order_aftersale WHERE id=${afsRejectNo.id};`).replace(/\n/g, ' ').trim();
  check('售后页：填原因驳回 → 已拒绝 + 备注 + 处理时间',
    afsSt3.indexOf('已拒绝') === 0 && afsSt3.indexOf('QA 驳回原因') > 0 && /1$/.test(afsSt3), afsSt3 + ' / ' + afsReject);

  const afsFinish = await A.ev(`
    const btn = [...document.querySelectorAll('#afsBody [data-afsact="finish"]')][0];
    if(!btn) return { none:true };
    const id = Number(btn.dataset.id);
    btn.click();
    await new Promise(r=>setTimeout(r,1600));
    return { id, toast:(document.getElementById('toast')||{}).textContent };`);
  const afsSt4 = afsFinish.id ? mysql(`SELECT status FROM t_order_aftersale WHERE id=${afsFinish.id};`).trim() : '';
  check('售后页：标记完成写库为已完成', afsFinish.id && afsSt4 === '已完成', afsSt4 + ' / ' + afsFinish.toast);

  /* ---------- 5. 数据统计 ---------- */
  const ov = await A.ev(`
    switchPage('statOverview');
    for(let i=0;i<60;i++){ await new Promise(r=>setTimeout(r,250)); if(document.querySelectorAll('.st-card').length) break; }
    return { cards: [...document.querySelectorAll('.st-card')].map(c=>c.querySelector('.st-card-h b').textContent.trim()),
      kpiEmpty: !document.querySelector('.st-card-b b'),
      from: (document.getElementById('stFrom')||{}).value, to: (document.getElementById('stTo')||{}).value,
      quickOn: document.querySelector('[data-statq].on') ? document.querySelector('[data-statq].on').dataset.statq : '' };`);
  check('统计总览：10 张板块卡（商品 / 订单 / 评论 / 售后 / 用户 / 活动 / 社区 / 客服 / AI / 知识库）',
    ov.cards.length === 10 && ['商品','订单','评论','售后','用户','活动','社区','客服','AI','知识库'].every(x=>ov.cards.includes(x)),
    ov.cards.join(','));
  check('统计总览：默认近 30 天且快捷按钮高亮',
    ov.quickOn === '30' && ov.from === day(-29) && ov.to === day(0), `${ov.from} ~ ${ov.to}`);

  const jump = await A.ev(`
    [...document.querySelectorAll('.st-card')].find(c=>c.textContent.indexOf('商品')>=0).click();
    await new Promise(r=>setTimeout(r,900));
    return { page: state.page, title: (document.querySelector('.pg.on h2')||{}).textContent };`);
  check('统计总览：点「商品」卡片进入商品数据页', jump.page === 'statGoods', jump.page + ' / ' + jump.title);

  const gKpi = await A.ev(`
    for(let i=0;i<40;i++){ await new Promise(r=>setTimeout(r,200)); if(document.querySelectorAll('.svcstat-kpi b').length) break; }
    return [...document.querySelectorAll('.svcstat-kpi b')].map(b=>b.textContent.trim());`);
  const gTotal = mysql('SELECT COUNT(*) FROM t_goods;').trim();
  const gOn = mysql('SELECT COUNT(*) FROM t_goods WHERE status=1;').trim();
  check('商品数据：商品总数 / 在售与库内一致',
    gKpi[0] === gTotal && gKpi[1] === gOn, `${gKpi[0]}/${gKpi[1]} vs ${gTotal}/${gOn}`);

  const oKpi = await A.ev(`
    switchPage('statOrder');
    for(let i=0;i<40;i++){ await new Promise(r=>setTimeout(r,200)); if(document.querySelectorAll('.svcstat-kpi b').length) break; }
    return { kpi:[...document.querySelectorAll('.svcstat-kpi b')].map(b=>b.textContent.trim()),
      blocks: [...document.querySelectorAll('.st-block-h b')].map(b=>b.textContent.trim()),
      bars: document.querySelectorAll('.st-bar-row').length };`);
  const gmv = Number(mysql("SELECT COALESCE(SUM(amount),0) FROM t_orders WHERE status<>'已取消' AND created_at>='2026-11-01';").trim());
  check('订单数据：有 KPI、状态 / 支付 / 趋势三块图',
    oKpi.kpi.length >= 4 && oKpi.blocks.length >= 3 && oKpi.bars > 5, oKpi.blocks.join(' | ') + ' bars=' + oKpi.bars);
  check('订单数据：销售额是金额格式', /^¥[\d,]+\.\d{2}$/.test(oKpi.kpi[1] || ''), oKpi.kpi[1] + ' / 库内 ' + gmv);

  const rvKpi = await A.ev(`
    switchPage('statReview');
    for(let i=0;i<40;i++){ await new Promise(r=>setTimeout(r,200)); if(document.querySelectorAll('.svcstat-kpi b').length) break; }
    return [...document.querySelectorAll('.svcstat-kpi b')].map(b=>b.textContent.trim());`);
  const rvTotal = mysql("SELECT COUNT(*) FROM t_comment WHERE target_type='goods';").trim();
  check('评论数据：评价总数与库内一致', rvKpi[0] === rvTotal, rvKpi[0] + ' vs ' + rvTotal);

  const pages = ['statAfter','statUser','statAct','statCommunity','statCs','statAi'];
  const each = await A.ev(`
    const out = [];
    for(const id of ${JSON.stringify(pages)}){
      switchPage(id);
      for(let i=0;i<40;i++){ await new Promise(r=>setTimeout(r,150)); if(document.querySelectorAll('.svcstat-kpi b').length) break; }
      out.push({ id, kpi: document.querySelectorAll('.svcstat-kpi b').length,
        blocks: document.querySelectorAll('.st-block').length,
        blank: !document.querySelector('.pg.on .svcstat-kpi') });
    }
    return out;`);
  check('其余 6 个板块页都渲染出 KPI 与图表块',
    each.every(x=>x.kpi >= 3 && x.blocks >= 1 && !x.blank),
    each.map(x=>x.id + ':' + x.kpi + '/' + x.blocks).join(' '));

  const q7 = await A.ev(`
    switchPage('statGoods');
    await new Promise(r=>setTimeout(r,500));
    document.querySelector('[data-statq="7"]').click();
    await new Promise(r=>setTimeout(r,1200));
    return { from: document.getElementById('stFrom').value, to: document.getElementById('stTo').value,
      on: document.querySelector('[data-statq].on') ? document.querySelector('[data-statq].on').dataset.statq : '' };`);
  check('统计：切「近 7 天」时间框与接口区间同步',
    q7.on === '7' && q7.from === day(-6) && q7.to === day(0), `${q7.from} ~ ${q7.to}`);

  const badRange = await A.ev(`
    const f = document.getElementById('stFrom'), t = document.getElementById('stTo');
    f.value = '2026-12-31'; t.value = '2026-01-01';
    document.querySelector('[data-statop="search"]').click();
    await new Promise(r=>setTimeout(r,300));
    return { toast:(document.getElementById('toast')||{}).textContent, from: statBoard.from, to: statBoard.to };`);
  check('统计：开始晚于结束被拦下，不改查询区间',
    badRange.toast.indexOf('开始日期不能晚于结束日期') >= 0 && badRange.from !== '2026-12-31',
    badRange.toast + ' / ' + badRange.from);

  const allRange = await A.ev(`
    document.querySelector('[data-statq="all"]').click();
    await new Promise(r=>setTimeout(r,1200));
    const f = document.getElementById('stFrom');
    return { from: statBoard.from, to: statBoard.to, disabled: f.disabled };`);
  check('统计：选「全部」清空区间并禁用日期框', allRange.from === '' && allRange.to === '' && allRange.disabled === true,
    `${allRange.from}~${allRange.to} disabled=${allRange.disabled}`);

  /* 还原默认区间，避免影响后续手工查看 */
  await A.ev(`document.querySelector('[data-statq="30"]').click(); await new Promise(r=>setTimeout(r,600)); return 1;`);

  /* ---------- 6. 输出 ---------- */
  const pass = results.filter(r=>r.p).length;
  results.forEach(r=>console.log(`${r.p ? 'PASS' : 'FAIL'}  ${r.n}${r.p ? '' : '   → ' + r.extra}`));
  console.log(`\n合计 ${pass}/${results.length} 通过`);
  clean();
  kids.forEach(k=>{ try{ k.kill(); }catch(_){} });
  process.exit(pass === results.length ? 0 : 1);
})().catch(e => {
  console.error('测试异常：', e && e.message || e);
  try { clean(); } catch (_) {}
  kids.forEach(k=>{ try{ k.kill(); }catch(_){} });
  process.exit(1);
});
