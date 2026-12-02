const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9345;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-acjump-' + Date.now());
const URL_APP = 'http://127.0.0.1:8787/admin.html';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let child;

(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--window-size=1600,1000', '--force-device-scale-factor=1', URL_APP], { stdio: 'ignore' });

  let target;
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
      if (target) break;
    } catch (_) {}
    await sleep(250);
  }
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
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception && (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value) || r.exceptionDetails.text);
    return r.result.value;
  }
  const results = [];
  const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });

  for (let i = 0; i < 60; i++) { try { if (await ev(`return document.readyState`) === 'complete') break; } catch (_) {} await sleep(200); }
  await sleep(500);
  await ev(`localStorage.setItem('mama_op_session', JSON.stringify({login_name:'admin',name:'超级管理员',employee_no:'E001',role:'超级管理员',at:Date.now()})); location.reload(); return 1;`);
  await sleep(1800);
  for (let i = 0; i < 60; i++) { try { if (await ev(`return document.readyState`) === 'complete') break; } catch (_) {} await sleep(200); }
  await sleep(700);

  const prime = await ev(`
    opHideLogin(); opApplyIdentity();
    acToggle(true);
    await loadActivities({silent:true});
    if(!GOODS.length) await loadGoods({silent:true});
    if(!USERS.length) await loadUsers({silent:true});
    switchPage('goods');
    return { acts: ACT_SRC.rows.length, goods: GOODS.length, users: USERS.length, page: state.page };
  `);
  check('预载活动/商品/用户', prime.acts > 0 && prime.goods > 0 && prime.users > 0, JSON.stringify(prime));

  const card = await ev(`
    const box = document.querySelector('#acBody');
    box.innerHTML = '<div class="ac-row"><div class="ac-bubble"></div></div>';
    acSetRow(box.firstChild, '<<<CARD>>>' + JSON.stringify({type:'list', title:'小皮相关活动', items:[
      {name:'辅食尝鲜 满99减20', price:'已结束', meta:'满减 · 普通用户'},
      {name:'有机棉连体衣 2人团', price:'进行中', meta:'拼团 · 普通用户'},
      {name:'2026年11月汇总', price:'42 场', meta:'非实体条目'}
    ], note:'测试卡片'}) + '<<<CARD>>>');
    return [...box.querySelectorAll('.ac-card-item')].map(el=>({t:el.textContent.trim().slice(0,14), link:el.classList.contains('is-link'), acre:el.dataset.acre||'', go:!!el.querySelector('.ac-card-go')}));
  `);
  check('实体条目可点击、非实体条目不可点', card[0].link && card[1].link && !card[2].link && card[0].go, JSON.stringify(card));
  check('活动条目解析到正确 id', card[0].acre === 'activity:5' && card[1].acre === 'activity:20', JSON.stringify(card.map(c => c.acre)));

  await ev(`document.querySelector('#acBody [data-acre="activity:5"]').click(); return 1;`);
  await sleep(900);
  const jumpAct = await ev(`
    const tr = document.querySelector('#actBody-actFull tr[data-actrow="5"]');
    return { page: state.page, panel: document.querySelector('#acPanel').classList.contains('on'),
      row: !!tr, hit: !!(tr && tr.classList.contains('ac-hit')),
      text: tr ? tr.textContent.replace(/\\s+/g,' ').slice(0,30) : '',
      scrollY: Math.round(document.querySelector('#content').scrollTop) };
  `);
  check('点活动卡 → 跳到满减页并高亮该行', jumpAct.page === 'actFull' && jumpAct.row && jumpAct.hit && !jumpAct.panel, JSON.stringify(jumpAct));

  await sleep(2600);
  const unhi = await ev(`return !!document.querySelector('tr.ac-hit');`);
  check('高亮 3 秒后自动取消', unhi === false, String(unhi));

  const card2 = await ev(`
    switchPage('goods');
    const box = document.querySelector('#acBody');
    box.innerHTML = '<div class="ac-row"><div class="ac-bubble"></div></div>';
    acSetRow(box.firstChild, '<<<CARD>>>' + JSON.stringify({type:'goods', title:'相关商品', items:[
      {name:'婴儿有机棉连体衣', price:'¥89.00', meta:'0-3月 / 有机棉'},
      {name:'小满妈妈', price:'860 分', meta:'白金会员'}
    ]}) + '<<<CARD>>>');
    const items = [...box.querySelectorAll('.ac-card-item')];
    return items.map(el=>el.dataset.acre||'');
  `);
  check('商品卡解析 goods:1、用户卡解析 user:1', card2[0] === 'goods:1' && card2[1] === 'user:1', JSON.stringify(card2));

  await ev(`document.querySelector('#acBody [data-acre="goods:1"]').click(); return 1;`);
  await sleep(800);
  const jumpGoods = await ev(`
    const tr = document.querySelector('#goodsBody tr[data-grow="1"]');
    return { page: state.page, row: !!tr, hit: !!(tr && tr.classList.contains('ac-hit')) };
  `);
  check('点商品卡 → 跳到商品管理并高亮', jumpGoods.page === 'goods' && jumpGoods.row && jumpGoods.hit, JSON.stringify(jumpGoods));

  await ev(`
    document.querySelector('#acBody').innerHTML = '<div class="ac-row"><div class="ac-bubble"></div></div>';
    acSetRow(document.querySelector('#acBody').firstChild, '<<<CARD>>>' + JSON.stringify({type:'list', items:[{name:'小满妈妈', price:'860 分'}]}) + '<<<CARD>>>');
    document.querySelector('#acBody [data-acre="user:1"]').click();
    return 1;
  `);
  await sleep(800);
  const jumpUser = await ev(`
    const tr = document.querySelector('#userBody tr[data-urow="1"]');
    return { page: state.page, row: !!tr, hit: !!(tr && tr.classList.contains('ac-hit')) };
  `);
  check('点用户卡 → 跳到用户管理并高亮', jumpUser.page === 'user' && jumpUser.row && jumpUser.hit, JSON.stringify(jumpUser));

  console.log('\n==== 卡片定位跳转测试 ====');
  results.forEach((r, i) => console.log(`${r.p ? 'PASS' : 'FAIL'}  ${i + 1}. ${r.n}${r.p ? '' : '  → ' + r.extra}`));
  const failed = results.filter(r => !r.p).length;
  console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed}，失败 ${failed}`);
  try { await send('Browser.close'); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('异常:', e.message); try { child && child.kill(); } catch (_) {} process.exit(2); });
