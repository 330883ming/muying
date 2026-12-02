/* 商品表单：互动数据（收藏 / 转发 / 评论）不可手工录入测试
   覆盖：新增/编辑弹窗无这三个输入框、只读展示当前值、
        新增商品入库后 favorite/share/comments 为 0、
        编辑已有商品不会覆盖库里的互动数据、
        CSV 导入即使带「收藏量/转发量/评论量」列也一律忽略
   运行：node .qa-goods-form.js（需本地代理 8787 与 MySQL 可用） */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const PORT = 9345;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-goodsform-' + Date.now());
const URL_ADMIN = 'http://127.0.0.1:8787/admin.html';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let child;
const results = [];
const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });

function mysql(sql) {
  return execFileSync(MYSQL, ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4', 'mama_shop', '-e', sql],
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}
const sqlEsc = s => String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
function cell(sql) {
  const out = mysql(sql).trim().split('\n');
  return (out[1] || '').trim();
}

const STAMP = Date.now();
const NAME_NEW = 'QA互动新增 ' + STAMP;
const NAME_IMPORT = 'QA互动导入 ' + STAMP;

(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true });

  child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--window-size=1500,940', '--force-device-scale-factor=1', URL_ADMIN], { stdio: 'ignore' });

  let target;
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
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
  async function ev(expr) {
    const r = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails.exception && (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value);
      throw new Error(d || r.exceptionDetails.text);
    }
    return r.result.value;
  }
  for (let i = 0; i < 80; i++) {
    try { if (await ev('return document.readyState') === 'complete') break; } catch (_) {}
    await sleep(200);
  }
  await sleep(600);
  await ev(`localStorage.setItem('mama_op_session', JSON.stringify({login_name:'admin',name:'超级管理员',employee_no:'E001',role:'超级管理员',at:Date.now()}));
    location.reload(); return 1;`);
  await sleep(1600);
  for (let i = 0; i < 60; i++) {
    try { if (await ev('return document.readyState') === 'complete') break; } catch (_) {}
    await sleep(200);
  }
  await sleep(800);

  const boot = await ev(`
    opHideLogin(); opApplyIdentity(); switchPage('goods');
    const ok = await loadGoods({silent:true});
    return { ok, mode: gSrc.mode, rows: GOODS.length };
  `);
  check('进入商品管理并读到数据库数据', boot.ok && boot.mode === 'db' && boot.rows > 0, JSON.stringify(boot));

  /* ---------- 1. 弹窗不再有互动数据输入框 ---------- */
  const form = await ev(`
    openGoodsModal(null);
    const has = id => !!document.querySelector('#' + id);
    const hint = (document.querySelector('#gFavHint')||{}).textContent || '';
    const out = { fav: has('fFav'), share: has('fShare'), comment: has('fComment'), hint };
    hideMask('#gMask');
    return out;
  `);
  check('新增弹窗没有收藏 / 转发 / 评论三个输入框',
    !form.fav && !form.share && !form.comment, JSON.stringify({ fav: form.fav, share: form.share, comment: form.comment }));
  check('改为只读说明「由 App 用户行为累计、后台不可编辑」',
    /不可编辑/.test(form.hint) && /用户行为/.test(form.hint), form.hint.slice(0, 60));

  /* ---------- 2.5 商品文案用「商品」那套规则做预检（保存前闸门会用到） ---------- */
  const warn = await ev(`
    const hit = aiGoodsWarn({ name:"全网第一 好用纸尿裤", brand:"", tags:"" });
    const clean = aiGoodsWarn({ name:"纯棉连体衣", brand:"", tags:"纯棉" });
    return { hit: hit ? { level:hit.level, dims:hit.dims, reason:hit.reason } : null, clean };
  `);
  check('商品文案命中「第一」时判成待复核（走「商品」审核规则）',
    !!warn.hit && warn.hit.level !== 'pass' && (warn.hit.dims || []).join(',').indexOf('虚假宣传') >= 0,
    JSON.stringify(warn.hit));
  check('干净商品名不产生审核命中', warn.clean === null, JSON.stringify(warn.clean));

  /* ---------- 3. 新增商品：库里的互动数据为 0 ---------- */
  const saved = await ev(`
    openGoodsModal(null);
    document.querySelector('#fName').value = '${NAME_NEW}';
    document.querySelector('#fSpec').value = 'QA 规格';
    const cat = document.querySelector('#fCat');
    cat.value = cat.options[0].value;
    document.querySelector('#fPrice').value = '19.9';
    document.querySelector('#fStock').value = '8';
    document.querySelector('#fTags').value = 'QA,测试';
    saveGoods();
    await new Promise(r=>setTimeout(r,1600));
    const g = GOODS.find(x=>x.name==='${NAME_NEW}');
    return { found: !!g, id: g && g.id, fav: g && g.fav, share: g && g.share, comment: g && g.comment };
  `);
  check('新增商品后列表内互动数据为 0', saved.found && Number(saved.fav) === 0 && Number(saved.share) === 0 && Number(saved.comment) === 0, JSON.stringify(saved));

  const dbNew = mysql(`SELECT favorite, share, comments FROM t_goods WHERE name='${sqlEsc(NAME_NEW)}' ORDER BY id DESC LIMIT 1;`).trim().split('\n')[1] || '';
  check('数据库里 favorite / share / comments 均为 0', dbNew.replace(/\s+/g, ',') === '0,0,0', dbNew);

  /* ---------- 3. 编辑已有商品不覆盖库里的互动数据 ---------- */
  mysql(`UPDATE t_goods SET favorite=12, share=5, comments=3 WHERE name='${sqlEsc(NAME_NEW)}';`);
  const editRes = await ev(`
    await loadGoods({silent:true});
    const g = GOODS.find(x=>x.name==='${NAME_NEW}');
    openGoodsModal(g.id);
    const hint = (document.querySelector('#gFavHint')||{}).textContent || '';
    document.querySelector('#fPrice').value = '29.9';
    saveGoods();
    await new Promise(r=>setTimeout(r,1600));
    return { hint, fav: (GOODS.find(x=>x.id===g.id)||{}).fav };
  `);
  check('编辑弹窗只读展示当前互动数据（12 / 5 / 3）',
    /12/.test(editRes.hint) && /5/.test(editRes.hint) && /3/.test(editRes.hint), editRes.hint.slice(0, 80));
  const dbAfterEdit = mysql(`SELECT favorite, share, comments, price FROM t_goods WHERE name='${sqlEsc(NAME_NEW)}' ORDER BY id DESC LIMIT 1;`).trim().split('\n')[1] || '';
  check('改价格保存后互动数据保持 12 / 5 / 3 不被清零',
    /^12\s+5\s+3\s+29\.90/.test(dbAfterEdit.trim()), dbAfterEdit.trim());

  /* ---------- 4. CSV 导入忽略互动数据列 ---------- */
  const csv = ['名称,规格,分类,状态,价格,库存,收藏量,转发量,评论量,品牌,标签',
    `${NAME_IMPORT},QA箱,出行,上架中,9.9,20,999,888,777,QA,导入`].join('\\n');
  const imp = await ev(`
    gImportParse("${csv}");
    await new Promise(r=>setTimeout(r,1600));
    const g = GOODS.find(x=>x.name==='${NAME_IMPORT}');
    return { found: !!g, fav: g && g.fav, share: g && g.share, comment: g && g.comment, rows: GOODS.length };
  `);
  check('导入带互动数据列的商品后，页面内三项强制为 0',
    imp.found && Number(imp.fav) === 0 && Number(imp.share) === 0 && Number(imp.comment) === 0, JSON.stringify(imp));
  const dbImp = mysql(`SELECT favorite, share, comments FROM t_goods WHERE name='${sqlEsc(NAME_IMPORT)}' ORDER BY id DESC LIMIT 1;`).trim().split('\n')[1] || '';
  check('数据库里导入商品互动数据同样是 0（忽略 CSV 的 999/888/777）', dbImp.replace(/\s+/g, ',') === '0,0,0', dbImp);

  /* ---------- 收尾 ---------- */
  mysql(`DELETE FROM t_goods WHERE name IN ('${sqlEsc(NAME_NEW)}','${sqlEsc(NAME_IMPORT)}');`);
  const left = cell(`SELECT COUNT(*) FROM t_goods WHERE name LIKE 'QA互动%${STAMP}%';`);
  check('测试商品已从数据库清理', left === '0', left);

  console.log('\n==== 商品互动数据不可手工录入 测试结果 ====');
  results.forEach((r, i) => console.log(`${r.p ? 'PASS' : 'FAIL'}  ${i + 1}. ${r.n}${r.p ? '' : '  → ' + r.extra}`));
  const failed = results.filter(r => !r.p).length;
  console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed}，失败 ${failed}`);

  try { await send('Browser.close'); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch(async err => {
  console.error('测试异常:', err && err.message || err);
  try { child && child.kill(); } catch (_) {}
  process.exit(2);
});
