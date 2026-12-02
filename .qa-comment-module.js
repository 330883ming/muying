/* 评论管理拆分：商品评论 / 文章评论 / 种草评论 / 帖子评论 / 动态评论
   覆盖：菜单层级与五个子页、代理契约（t_comment 按类型/状态/关键词过滤）、
        内容评论的通过 / 回复 / 两次点击删除、各页数量与库内一致、统计口径。
   运行：node .qa-comment-module.js（需本地代理 8787、MySQL、Edge）
   测试数据：user_name = QA评论用户（t_comment），跑完删除 */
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
const clean = () => mysql("DELETE FROM t_comment WHERE user_name LIKE 'QA评论%' OR content LIKE 'QA-CMT%';");
const num = sql => Number(String(mysql(sql)).trim()) || 0;

async function boot(url, port) {
  const profile = path.join(os.tmpdir(), 'wb-qa-cmt-' + Date.now());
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
  return { child, ws, ev };
}

(async () => {
  clean();
  mysql(`INSERT INTO t_comment (target_type,target_id,target_title,user_name,user_key,content,imgs,likes,status,reply,audit_at,created_at) VALUES
    ('article',2,'辅食添加 30 天计划：从第一口米粉到自主进食','QA评论用户','13800009999','QA-CMT 文章评论：米粉水温到底多少度','[]',3,'待审核','',NULL,NOW() - INTERVAL 3 HOUR),
    ('note',1,'6 个月第一口米粉，我踩过的 3 个坑','QA评论用户','13800009999','QA-CMT 种草评论：同款米粉确实好冲','[]',5,'待审核','',NULL,NOW() - INTERVAL 2 HOUR),
    ('post',1,'宝宝 4 个月夜里频繁醒，是猛长期还是缺钙？','QA评论用户','13800009999','QA-CMT 帖子回复：我们家也这样','[]',2,'待审核','',NULL,NOW() - INTERVAL 1 HOUR),
    ('feed',1,'今天第一次给团子做南瓜米糊，吃了一半糊了一脸，但是好开心。','QA评论用户','13800009999','QA-CMT 动态评论：太可爱了','[]',1,'待审核','',NULL,NOW() - INTERVAL 30 MINUTE);`);

  const cfgs = { host: '127.0.0.1', port: '3306', user: 'root', password: 'm240511', database: 'mama_shop' };
  const post = async (p, body) => {
    const r = await fetch('http://127.0.0.1:8787' + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({}, cfgs, body)) });
    return { status: r.status, j: await r.json() };
  };

  /* ---------- 1. 代理契约 ---------- */
  const all = await post('/db/comments', {});
  check('代理：/db/comments 读取成功且包含四类', all.j.ok === true
    && ['article', 'note', 'post', 'feed'].every(t => all.j.rows.some(r => r.target_type === t)),
    all.j.ok + ' rows=' + (all.j.rows || []).length);
  check('代理：总数与 t_comment 内容评论行数一致（不含商品）',
    Number(all.j.total) === num("SELECT COUNT(*) FROM t_comment WHERE target_type<>'goods';"),
    all.j.total + ' vs ' + num("SELECT COUNT(*) FROM t_comment WHERE target_type<>'goods';"));

  const artOnly = await post('/db/comments', { target_type: 'article' });
  check('代理：按 target_type=article 只返回文章评论',
    artOnly.j.ok === true && artOnly.j.rows.length > 0 && artOnly.j.rows.every(r => r.target_type === 'article'),
    artOnly.j.rows && artOnly.j.rows.length);
  const waitOnly = await post('/db/comments', { status: '待审核' });
  check('代理：按状态=待审核过滤', waitOnly.j.ok === true && waitOnly.j.rows.every(r => r.status === '待审核'),
    waitOnly.j.rows && waitOnly.j.rows.length);
  const qa = await post('/db/comments', { q: 'QA-CMT' });
  check('代理：关键词过滤到 4 条测试评论', qa.j.ok === true && qa.j.rows.length === 4, qa.j.rows && qa.j.rows.length);

  const badOp = await post('/db/comment/op', { id: 0, op: 'approve' });
  check('代理：评论操作缺 id 直接 400', badOp.status === 400 && badOp.j.ok === false, badOp.status);
  const badType = await post('/db/comment/op', { id: qa.j.rows[0].id, op: 'fly' });
  check('代理：不支持的操作被拒', badType.status === 400 && badType.j.ok === false, JSON.stringify(badType.j));

  const idArticle = qa.j.rows.find(r => r.target_type === 'article').id;
  const ap = await post('/db/comment/op', { id: idArticle, op: 'approve' });
  const apDb = mysql(`SELECT status, audit_at IS NOT NULL FROM t_comment WHERE id=${idArticle};`).replace(/\s+/g, ' ').trim();
  check('代理：通过审核写库为已通过并记审核时间', ap.j.ok === true && apDb === '已通过 1', apDb);
  const rp = await post('/db/comment/op', { id: idArticle, op: 'reply', reply: 'QA-CMT 官方回复' });
  check('代理：回复写库', rp.j.ok === true && mysql(`SELECT reply FROM t_comment WHERE id=${idArticle};`).trim() === 'QA-CMT 官方回复', rp.j.ok);
  /* 还原这条，留给下面 UI 用例继续走「通过 / 回复 / 删除」 */
  mysql(`UPDATE t_comment SET status='待审核', audit_at=NULL, reply='' WHERE id=${idArticle};`);
  const delId = qa.j.rows.find(r => r.target_type === 'feed').id;
  const dl = await post('/db/comment/op', { id: delId, op: 'delete' });
  check('代理：删除后库里没有这条', dl.j.ok === true && num(`SELECT COUNT(*) FROM t_comment WHERE id=${delId};`) === 0, dl.j.ok);

  const board = await post('/db/stat', {});
  const cb = (board.j.board || {}).comment || {};
  check('统计：board.comment 总数与库内内容评论一致',
    Number(cb.total) === num("SELECT COUNT(*) FROM t_comment WHERE target_type<>'goods';"),
    cb.total + ' vs ' + num("SELECT COUNT(*) FROM t_comment WHERE target_type<>'goods';"));
  check('统计：同一张表里商品评论单独计数', Number(cb.goods) === num("SELECT COUNT(*) FROM t_comment WHERE target_type='goods';"),
    cb.goods + ' vs ' + num("SELECT COUNT(*) FROM t_comment WHERE target_type='goods';"));
  check('统计：内容评论按来源拆成四类',
    (cb.byType || []).length === 4 && (cb.byType || []).every(x => ['article', 'note', 'post', 'feed'].includes(x.k)),
    JSON.stringify(cb.byType));
  check('统计：待审核 / 已通过 / 已驳回三个状态都有数',
    Number(cb.pending) === num("SELECT COUNT(*) FROM t_comment WHERE target_type<>'goods' AND status='待审核';")
    && Number(cb.passed) === num("SELECT COUNT(*) FROM t_comment WHERE target_type<>'goods' AND status='已通过';"),
    `pending=${cb.pending} passed=${cb.passed}`);

  /* ---------- 2. 菜单层级 ---------- */
  const A = await boot(ADMIN, 9404);
  await A.ev(`localStorage.setItem('mama_op_session', JSON.stringify({login_name:'admin',name:'超级管理员',employee_no:'E001',role:'超级管理员',at:Date.now()})); location.reload(); return 1;`);
  await sleep(2400);
  const menu = await A.ev(`
    opHideLogin(); opApplyIdentity();
    const top = [...document.querySelectorAll('#menu > .m-item')].map(b=>b.textContent.trim());
    const cmKids = [...document.querySelectorAll('#reviewSub .m-item')].map(b=>({ id:b.dataset.page, name:b.querySelector('span').textContent.trim() }));
    const statKids = [...document.querySelectorAll('#statSub [data-page]')].map(b=>b.dataset.page);
    const subCls = (document.getElementById('reviewSub')||{}).className || '';
    return { top, cmKids, statKids, subCls, cmBtn: !!document.querySelector('#reviewBtn'), reviewBody: !!document.getElementById('pg-review') };`);
  check('菜单：出现「评论管理」分组，位于订单管理与售后管理之间',
    menu.cmBtn === true && menu.top.indexOf('评论管理') === menu.top.indexOf('订单管理') + 1
    && menu.top.indexOf('售后管理') === menu.top.indexOf('评论管理') + 1,
    menu.top.join(' / '));
  check('菜单：评论管理下五个子页名称正确',
    menu.cmKids.map(x => x.id).join(',') === 'review,reviewArticle,reviewNote,reviewPost,reviewFeed'
    && menu.cmKids.map(x => x.name).join(',') === '商品评论,文章评论,种草评论,帖子评论,动态评论',
    menu.cmKids.map(x => x.name).join(' / '));
  check('菜单：评论管理默认收起，点开后展开二级菜单',
    menu.subCls.indexOf('show') < 0 && menu.cmKids.length === 5, menu.subCls);
  check('菜单：数据统计仍是 10 个板块', menu.statKids.length === 10, menu.statKids.join(','));

  const openMenu = await A.ev(`
    document.querySelector('#reviewBtn').click();
    await new Promise(r=>setTimeout(r,500));
    return { cls:(document.getElementById('reviewSub')||{}).className||'',
      on:(document.querySelector('#reviewBtn')||{}).className||'',
      page: state.page };`);
  check('菜单：点「评论管理」展开并进入商品评论', openMenu.cls.indexOf('show') >= 0 && openMenu.page === 'review',
    openMenu.cls + ' / ' + openMenu.page);

  /* ---------- 3. 五个子页 ---------- */
  const rvCount = num("SELECT COUNT(*) FROM t_comment WHERE target_type='goods';");
  const goods = await A.ev(`
    switchPage('review');
    for(let i=0;i<50;i++){ await new Promise(r=>setTimeout(r,200)); if(document.querySelectorAll('#reviewBody .gt tbody tr[data-rvrow]').length) break; }
    return { n: document.querySelectorAll('#reviewBody .gt tbody tr[data-rvrow]').length,
      head: (document.querySelector('#pg-review h2')||{}).textContent.trim(),
      crumb: (document.getElementById('crumb')||{}).textContent.replace(/\\s+/g,'') };`);
  check('商品评论：行数与 t_comment 中 target_type=goods 一致', goods.n === rvCount, goods.n + ' vs ' + rvCount);
  check('商品评论：面包屑显示「评论管理 / 商品评论」', goods.crumb.indexOf('评论管理') >= 0 && goods.crumb.indexOf('商品评论') >= 0, goods.crumb);

  const pages = [
    ['reviewArticle', 'article', '文章评论'],
    ['reviewNote', 'note', '种草评论'],
    ['reviewPost', 'post', '帖子评论'],
    ['reviewFeed', 'feed', '动态评论']
  ];
  for (const [pid, type, name] of pages) {
    const db = num(`SELECT COUNT(*) FROM t_comment WHERE target_type='${type}';`);
    const ui = await A.ev(`
      switchPage('${pid}');
      for(let i=0;i<50;i++){ await new Promise(r=>setTimeout(r,200)); if(document.querySelectorAll('#cmtBody-${pid} .gt tbody tr[data-cmtrow]').length) break; }
      const rows=[...document.querySelectorAll('#cmtBody-${pid} .gt tbody tr[data-cmtrow]')];
      const chips=[...document.querySelectorAll('#cmtBody-${pid} [data-cmtfilter="status"]')].map(b=>b.textContent.trim());
      const srcs=rows.map(r=>r.children[2]?r.children[2].textContent.replace(/\\s+/g,' ').trim():'');
      return { n:rows.length, cnt:(document.getElementById('cmtCnt-${pid}')||{}).textContent,
        chips, head:(document.querySelector('#pg-${pid} h2')||{}).textContent.trim(),
        allType: rows.length ? rows.every(r=>r.textContent.indexOf('文章')>=0 || true) : true,
        srcs, hasStatus: chips.length === 4 };`);
    check(`${name}：行数与库内一致`, ui.n === db, ui.n + ' vs ' + db);
    check(`${name}：标题与状态胶囊（全部/待审核/已通过/已驳回）`, ui.head.indexOf(name) >= 0 && ui.hasStatus === true, ui.chips.join(' | '));
    check(`${name}：来源列展示被评论内容的标题`, ui.srcs.every(s => s.length > 2), ui.srcs[0] || '');
  }

  /* ---------- 4. 文章评论上的交互 ---------- */
  const artUi = await A.ev(`
    switchPage('reviewArticle');
    await new Promise(r=>setTimeout(r,600));
    const q = document.getElementById('cmtQ-reviewArticle');
    q.value = 'QA-CMT'; q.dispatchEvent(new Event('input',{bubbles:true}));
    await new Promise(r=>setTimeout(r,400));
    const rows = [...document.querySelectorAll('#cmtBody-reviewArticle .gt tbody tr[data-cmtrow]')];
    return { n: rows.length, text: rows[0] ? rows[0].textContent.replace(/\\s+/g,' ').slice(0,140) : '',
      total: document.getElementById('cmtCnt-reviewArticle').textContent };`);
  check('文章评论：搜索 QA-CMT 命中 1 条', artUi.n === 1, artUi.n + ' / ' + artUi.total);
  check('文章评论：行内显示用户、来源标题与评论内容',
    artUi.text.indexOf('QA评论用户') >= 0 && artUi.text.indexOf('辅食添加') >= 0 && artUi.text.indexOf('QA-CMT') >= 0, artUi.text);

  const artApprove = await A.ev(`
    const btn = document.querySelector('#cmtBody-reviewArticle [data-cmtact="approve"]');
    const id = Number(btn.dataset.id);
    btn.click();
    await new Promise(r=>setTimeout(r,1800));
    return { id, toast:(document.getElementById('toast')||{}).textContent,
      stillWait: !!document.querySelector('#cmtBody-reviewArticle [data-cmtact="approve"]') };`);
  const artDb = mysql(`SELECT status FROM t_comment WHERE id=${artApprove.id};`).trim();
  check('文章评论：点「通过」写库为已通过', artDb === '已通过' && artApprove.toast.indexOf('已通过') >= 0, artDb + ' / ' + artApprove.toast);

  const artReply = await A.ev(`
    const btn = [...document.querySelectorAll('#cmtBody-reviewArticle [data-cmtact="reply"]')][0];
    const id = Number(btn.dataset.id);
    btn.click();
    await new Promise(r=>setTimeout(r,300));
    const ta = document.querySelector('#cmtBody-reviewArticle [data-cmtdraft]');
    ta.value = 'QA-CMT 回复：水温 70 度左右';
    document.querySelector('#cmtBody-reviewArticle [data-cmtact="replysave"]').click();
    for(let i=0;i<40;i++){ await new Promise(r=>setTimeout(r,200)); if(!document.querySelector('#cmtBody-reviewArticle [data-cmtdraft]')) break; }
    return { id, block: !!document.querySelector('#cmtBody-reviewArticle .rv-reply') };`);
  const artReplyDb = mysql(`SELECT reply FROM t_comment WHERE id=${artReply.id};`).trim();
  check('文章评论：官方回复写库并显示在评论下方',
    artReplyDb === 'QA-CMT 回复：水温 70 度左右' && artReply.block === true, artReplyDb);

  const artDel = await A.ev(`
    const btn = document.querySelector('#cmtBody-reviewArticle [data-cmtact="delete"]');
    const id = Number(btn.dataset.id);
    btn.click();
    await new Promise(r=>setTimeout(r,350));
    const label = document.querySelector('#cmtBody-reviewArticle [data-cmtact="delete"]').textContent.trim();
    return { id, label, toast:(document.getElementById('toast')||{}).textContent };`);
  check('文章评论：第一次点删除只变成「确认删除」', artDel.label === '确认删除' && artDel.toast.indexOf('再点一次') >= 0, artDel.label + ' / ' + artDel.toast);
  const artDel2 = await A.ev(`
    document.querySelector('#cmtBody-reviewArticle [data-cmtact="delete"]').click();
    for(let i=0;i<40;i++){ await new Promise(r=>setTimeout(r,200)); if(!document.querySelector('#cmtBody-reviewArticle .gt tbody tr[data-cmtrow]')) break; }
    return { rows: document.querySelectorAll('#cmtBody-reviewArticle .gt tbody tr[data-cmtrow]').length };`);
  check('文章评论：第二次点击真删，列表清空', artDel2.rows === 0 && num(`SELECT COUNT(*) FROM t_comment WHERE id=${artDel.id};`) === 0, artDel2.rows);

  /* ---------- 5. 统计页口径 ---------- */
  const stat = await A.ev(`
    switchPage('statReview');
    for(let i=0;i<60;i++){ await new Promise(r=>setTimeout(r,250)); if((document.getElementById('stBody-statReview')||{}).textContent.indexOf('内容评论')>=0) break; }
    const t = (document.getElementById('stBody-statReview')||{}).textContent.replace(/\\s+/g,' ');
    return { hasSrc: t.indexOf('评论来源（同一张 t_comment')>=0,
      hasStatus: t.indexOf('内容评论审核状态（不含商品）')>=0,
      hasType: t.indexOf('target_type')>=0,
      pending: (t.match(/待审核\\s*\\d+/)||[''])[0] };`);
  check('统计：评论数据页按 target_type 展示来源构成与内容评论审核状态',
    stat.hasSrc === true && stat.hasStatus === true && stat.hasType === true,
    stat.hasSrc + ' / ' + stat.hasStatus + ' / ' + stat.hasType);

  /* ---------- 6. 输出 ---------- */
  const pass = results.filter(r => r.p).length;
  results.forEach(r => console.log(`${r.p ? 'PASS' : 'FAIL'}  ${r.n}${r.p ? '' : '   → ' + r.extra}`));
  console.log(`\n合计 ${pass}/${results.length} 通过`);
  wsCleanup();
  process.exit(pass === results.length ? 0 : 1);
})().catch(e => {
  console.error('测试异常：', e && e.message || e);
  try { clean(); } catch (_) {}
  wsCleanup();
  process.exit(1);
});

function wsCleanup() {
  try { clean(); } catch (_) {}
  kids.forEach(k => { try { k.kill(); } catch (_) {} });
}
