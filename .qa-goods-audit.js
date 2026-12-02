/* 商品审核（文案 + 商品图）：保存前闸门 + 存量检测
   覆盖：商品规则启用、「第一」类绝对化用语命中、review 可人工放行、
        reject 拦住不写库、上传图落成 uploads/ 短路径并写进 image 字段、
        配了千问视觉模型时商品图会被审且取更严结论、存量检测能扫出「第一」商品
   运行：node .qa-goods-audit.js（需本地代理 8787 与 MySQL 可用） */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const PORT = 9347;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-godesaudit-' + Date.now());
const URL_ADMIN = 'http://127.0.0.1:8787/admin.html';
const PROXY = 'http://127.0.0.1:8787';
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
const N_REVIEW = 'QA审核' + STAMP + ' 天下第一的奶粉 小孩吃了赛刘翔';
const N_REJECT = 'QA驳回' + STAMP + ' 最好的奶粉 100% 根治 加微信';
const N_IMG = 'QA图片' + STAMP + ' 纯棉纱布浴巾';
const N_VIS = 'QA视觉' + STAMP + ' 纯棉婴儿浴巾';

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
  const ready = async () => {
    for (let i = 0; i < 80; i++) {
      try { if (await ev('return document.readyState') === 'complete') break; } catch (_) {}
      await sleep(200);
    }
  };
  await ready();
  await sleep(600);
  await ev(`localStorage.setItem('mama_op_session', JSON.stringify({login_name:'admin',name:'超级管理员',employee_no:'E001',role:'超级管理员',at:Date.now()}));
    location.reload(); return 1;`);
  await sleep(1600);
  await ready();
  await sleep(800);

  const boot = await ev(`
    opHideLogin(); opApplyIdentity(); switchPage('goods');
    const ok = await loadGoods({silent:true});
    return { ok, mode: gSrc.mode, rows: GOODS.length };
  `);
  check('进入商品管理并读到数据库数据', boot.ok && boot.mode === 'db' && boot.rows > 0, JSON.stringify(boot));

  /* ---------- 1. 规则：商品审核已启用 ---------- */
  const rules = await ev(`
    const f = aiGoodsRules();
    return { on:!!f.on, dims:aiAuditDims(f), words:aiAuditWords(f).length, model:!!f.model };
  `);
  check('商品审核规则默认启用（审核对象含 t_goods）', rules.on === true, JSON.stringify(rules));
  check('商品审核维度已加载', (rules.dims || []).length >= 6, JSON.stringify(rules.dims));
  check('商品规则含「图不对版 / 人像隐私」（旧库里没有也会自动补齐）',
    (rules.dims || []).indexOf('图不对版') >= 0 && (rules.dims || []).indexOf('人像隐私') >= 0,
    JSON.stringify(rules.dims));

  /* ---------- 2. 文案预审能抓到「第一」 ---------- */
  const hit = await ev(`
    const f = aiGoodsRules();
    const a = aiAuditLocal(f, aiGoodsText({ name:'天下第一的奶粉，小孩吃了赛刘翔', cat:'奶粉' }));
    const b = aiAuditLocal(f, aiGoodsText({ name:'全棉时代 婴儿纯棉纱布浴巾', cat:'童装', tags:'纯棉' }));
    return { aLv:a.level, aDims:a.dims, aReason:a.reason, bLv:b.level };
  `);
  check('「天下第一」被商品规则命中（虚假宣传）',
    hit.aLv !== 'pass' && (hit.aDims || []).join(',').indexOf('虚假宣传') >= 0, JSON.stringify(hit));
  check('干净商品名不误报', hit.bLv === 'pass', hit.bLv);

  /* ---------- 3. review：弹审核结论，人工放行才写库 ---------- */
  const gate = await ev(`
    openGoodsModal(null);
    document.querySelector('#fName').value = '${N_REVIEW}';
    document.querySelector('#fSpec').value = 'QA箱';
    const cat = document.querySelector('#fCat'); cat.value = cat.options[0].value;
    document.querySelector('#fPrice').value = '88';
    document.querySelector('#fStock').value = '5';
    saveGoods();
    await new Promise(r=>setTimeout(r,1600));
    const m = document.querySelector('#gAuditMask');
    const force = document.querySelector('#gAuditForce');
    return { show:m.classList.contains('show'),
      res:document.querySelector('#gAuditRes').textContent,
      force:getComputedStyle(force).display !== 'none',
      forceTxt:force.textContent };
  `);
  check('保存前弹出审核结论', gate.show === true, JSON.stringify(gate).slice(0, 200));
  check('结论为「建议人工复核」并列出命中项', /人工复核/.test(gate.res) && /第一/.test(gate.res), gate.res.slice(0, 120));
  check('review 档保留「仍然保存」入口', gate.force === true, gate.forceTxt);
  const cntGate = cell(`SELECT COUNT(*) FROM t_goods WHERE name='${sqlEsc(N_REVIEW)}';`);
  check('审核未放行前不写库', cntGate === '0', cntGate);

  await ev(`document.querySelector('#gAuditForce').click(); return 1;`);
  await sleep(1800);
  const cntForced = cell(`SELECT COUNT(*) FROM t_goods WHERE name='${sqlEsc(N_REVIEW)}';`);
  check('点「仍然保存」后才写进数据库', cntForced === '1', cntForced);

  /* ---------- 4. reject：只能回去改，不写库 ---------- */
  const rej = await ev(`
    openGoodsModal(null);
    document.querySelector('#fName').value = '${N_REJECT}';
    document.querySelector('#fSpec').value = 'QA箱';
    const cat = document.querySelector('#fCat'); cat.value = cat.options[0].value;
    document.querySelector('#fPrice').value = '10';
    document.querySelector('#fStock').value = '1';
    saveGoods();
    await new Promise(r=>setTimeout(r,1600));
    const force = document.querySelector('#gAuditForce');
    const box = document.querySelector('#gAuditRes');
    return { show:document.querySelector('#gAuditMask').classList.contains('show'),
      res:box.textContent, force:getComputedStyle(force).display !== 'none' };
  `);
  check('命中多条红线时结论升为「建议驳回」', /建议驳回/.test(rej.res), rej.res.slice(0, 120));
  check('reject 档隐藏「仍然保存」，只能返回修改', rej.force === false, JSON.stringify({ show: rej.show, force: rej.force }));
  const cntRej = cell(`SELECT COUNT(*) FROM t_goods WHERE name='${sqlEsc(N_REJECT)}';`);
  check('被驳回的商品没有写进数据库', cntRej === '0', cntRej);
  await ev(`document.querySelector('#gAuditMask [data-gop="gaudit-close"]').click(); return 1;`);

  /* ---------- 5. 上传图落成短路径并写进 image ---------- */
  const up = await ev(`
    openGoodsModal(null);
    const c = document.createElement('canvas'); c.width = 80; c.height = 80;
    const x = c.getContext('2d'); x.fillStyle = '#f7b8cd'; x.fillRect(0,0,80,80);
    const blob = await new Promise(ok => c.toBlob(ok, 'image/png'));
    const file = new File([blob], 'qa.png', { type:'image/png' });
    await goodsPickImage(file);
    return { path:gUpPath, preview:String(gUpData).slice(0, 40) };
  `);
  check('上传商品图后拿到 uploads/ 短路径', /^uploads\/[A-Za-z0-9_.-]+\.(png|jpe?g|webp|gif)$/.test(up.path), up.path);
  check('预览地址已换成服务端地址（不再把 data URL 塞进库）', /^http/.test(up.preview), up.preview);

  const saved = await ev(`
    document.querySelector('#fName').value = '${N_IMG}';
    document.querySelector('#fSpec').value = '90x90cm';
    const cat = document.querySelector('#fCat'); cat.value = cat.options[0].value;
    document.querySelector('#fPrice').value = '19.9';
    document.querySelector('#fStock').value = '8';
    saveGoods();
    await new Promise(r=>setTimeout(r,1800));
    const box = document.querySelector('#gAuditRes');
    const force = document.querySelector('#gAuditForce');
    return { gate:document.querySelector('#gAuditMask').classList.contains('show'),
      path:gUpPath,
      res:(box||{}).textContent || '',
      force:force ? getComputedStyle(force).display !== 'none' : false };
  `);
  check('没配视觉模型时，新上传的商品图不默认通过（转待复核并说明图未审）',
    saved.gate === true && /商品图未审核/.test(saved.res) && /人工复核/.test(saved.res), saved.res.slice(0, 160));
  check('待复核档仍允许人工看过图后放行', saved.force === true, JSON.stringify({ gate: saved.gate, force: saved.force }));
  await ev(`document.querySelector('#gAuditForce').click(); return 1;`);
  await sleep(1600);
  const dbImg = cell(`SELECT image FROM t_goods WHERE name='${sqlEsc(N_IMG)}' ORDER BY id DESC LIMIT 1;`);
  check('人工放行后商品图路径写进了 image 字段', /^uploads\//.test(dbImg), dbImg);
  let imgStatus = 0;
  try { imgStatus = (await fetch(PROXY + '/' + dbImg)).status; } catch (_) {}
  check('服务端能访问这张商品图', imgStatus === 200, imgStatus);

  /* ---------- 5.5 编辑老商品、没换图：不因模型没配把历史图重新卡一遍 ---------- */
  const keepId = cell(`SELECT id FROM t_goods WHERE name='${sqlEsc(N_IMG)}' ORDER BY id DESC LIMIT 1;`);
  const keep = await ev(`
    openGoodsModal(${keepId || 0});
    saveGoods();
    await new Promise(r=>setTimeout(r,1200));
    return { gate:document.querySelector('#gAuditMask').classList.contains('show'), path:gUpPath };
  `);
  check('编辑旧商品未换图时不触发图片审核降级', keep.gate === false, JSON.stringify(keep));

  /* ---------- 5.6 商品图提示词：带商品上下文 + 人像隐私 / 图不对版 ---------- */
  const prompt = await ev(`
    const f = aiGoodsRules();
    const p = aiGoodsImgPrompt(f, { name:'婴幼儿配方奶粉', cat:'奶粉', brand:'受他美', spec:'1111' });
    return { name:/婴幼儿配方奶粉/.test(p), privacy:/人像隐私/.test(p),
      mismatch:/图不对版/.test(p), gesture:/竖中指/.test(p), selfie:/自拍/.test(p) };
  `);
  check('商品图提示词带上了商品名 / 分类 / 品牌', prompt.name === true, JSON.stringify(prompt));
  check('商品图提示词包含「人像隐私」维度', prompt.privacy === true && prompt.selfie === true, JSON.stringify(prompt));
  check('商品图提示词包含「图不对版」与不雅手势', prompt.mismatch === true && prompt.gesture === true, JSON.stringify(prompt));

  /* ---------- 6. 配了视觉模型：商品图参与审核，取更严结论 ---------- */
  const vis = await ev(`
    const of = window.fetch;
    let reqBody = "";
    llmConfigs.qwen = Object.assign({}, llmDefault('qwen'), { key:'sk-qa-test' });
    window.fetch = function(u, o){
      const s = String(u);
      if(s.indexOf('/v1/chat/completions') >= 0 && o && typeof o.body === 'string' && o.body.indexOf('qwen') >= 0){
        reqBody = o.body;
        return Promise.resolve(new Response(JSON.stringify({ choices:[{ message:{ content:'{"level":"reject","dims":["人像隐私","图不对版"],"reason":"主图是真人自拍，不是奶粉","action":"换成商品实拍图"}' } }] }),
          { status:200, headers:{ 'Content-Type':'application/json' } }));
      }
      return of.apply(this, arguments);
    };
    openGoodsModal(null);
    gUpData = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
    setUpPic(gUpData);
    document.querySelector('#fName').value = '${N_VIS}';
    document.querySelector('#fSpec').value = '1条';
    const cat = document.querySelector('#fCat'); cat.value = cat.options[0].value;
    document.querySelector('#fPrice').value = '29';
    document.querySelector('#fStock').value = '3';
    saveGoods();
    await new Promise(r=>setTimeout(r,2200));
    const box = document.querySelector('#gAuditRes');
    const out = { show:document.querySelector('#gAuditMask').classList.contains('show'),
      res:box.textContent, src:(document.querySelector('#gAuditRes .ai-au-src')||{}).textContent || '',
      reqBody };
    window.fetch = of;
    llmConfigs.qwen = Object.assign({}, llmDefault('qwen'), { key:'' });
    return out;
  `);
  check('商品图被视觉模型审到（人像隐私命中后升级为驳回）',
    /建议驳回/.test(vis.res) && /人像隐私/.test(vis.res) && /真人自拍/.test(vis.res), vis.res.slice(0, 160));
  check('送审请求带上了商品名与「人像隐私 / 图不对版」规则',
    String(vis.reqBody || '').indexOf(N_VIS) >= 0 && /人像隐私/.test(vis.reqBody || '') && /图不对版/.test(vis.reqBody || ''),
    `len=${String(vis.reqBody || '').length} nameAt=${String(vis.reqBody || '').indexOf(N_VIS)} privAt=${String(vis.reqBody || '').indexOf('人像隐私')}`);
  check('结果标注「文案 + 商品图」并说明图片来源',
    /文案 \+ 商品图/.test(vis.res) && /视觉模型判定/.test(vis.src), vis.src.slice(0, 120));
  const cntVis = cell(`SELECT COUNT(*) FROM t_goods WHERE name='${sqlEsc(N_VIS)}';`);
  check('图片命中后不写库', cntVis === '0', cntVis);
  await ev(`document.querySelector('#gAuditMask [data-gop="gaudit-close"]').click(); return 1;`);

  /* ---------- 7. 存量检测：扫得出「第一」商品 ---------- */
  const scan = await ev(`
    switchPage('goods');
    const inp = document.querySelector('#goodsBody [data-fk="name"]');
    inp.value = '第一';
    collectFilters(); gState.page = 1; gState.size = 10; renderGoods();
    const list = gPageRows().map(g=>g.name);
    gScanOpen();
    await new Promise(r=>setTimeout(r,2600));
    const rows = [...document.querySelectorAll('#gScanList .gs-row')].map(el=>el.textContent.replace(/\\s+/g,' ').trim());
    const prog = (document.querySelector('#gScanProg')||{}).textContent || '';
    document.querySelector('#gScanMask [data-gop="gscan-close"]').click();
    return { list, rows, prog };
  `);
  check('存量检测覆盖当前页商品', scan.list.length >= 1 && scan.rows.length === scan.list.length,
    JSON.stringify({ list: scan.list.length, rows: scan.rows.length }));
  check('含「第一」的商品被判成待复核，不是通过',
    scan.rows.length >= 1 && scan.rows.every(t => /人工复核|建议驳回/.test(t)), scan.rows.join(' | ').slice(0, 200));
  check('检测结果汇总有统计口径', /通过 \d+ · 待复核 \d+ · 建议驳回 \d+/.test(scan.prog), scan.prog);

  /* ---------- 8. 列表直接标出有风险的商品 ---------- */
  const flags = await ev(`
    return [...document.querySelectorAll('#goodsBody [data-grow]')].map(r=>({ id:r.dataset.grow, t:r.textContent.replace(/\\s+/g,' ') }));
  `);
  check('商品列表里直接标出「文案待复核」',
    flags.length >= 1 && flags.every(r => /文案待复核/.test(r.t)), flags.map(r => r.id + ':' + /文案待复核/.test(r.t)).join(' '));

  /* ---------- 收尾 ---------- */
  mysql(`DELETE FROM t_goods WHERE name IN ('${sqlEsc(N_REVIEW)}','${sqlEsc(N_REJECT)}','${sqlEsc(N_IMG)}','${sqlEsc(N_VIS)}');`);
  const left = cell(`SELECT COUNT(*) FROM t_goods WHERE name LIKE 'QA审核${STAMP}%' OR name LIKE 'QA驳回${STAMP}%' OR name LIKE 'QA图片${STAMP}%' OR name LIKE 'QA视觉${STAMP}%';`);
  check('测试商品已从数据库清理', left === '0', left);

  console.log('\n==== 商品审核（文案 + 商品图）测试结果 ====');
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
