/* App 我的 - 收藏(七类) / 我的关注 / 我的粉丝 端到端测试
   覆盖：t_favorite / t_follow 表结构、演示数据、proxy 接口增删幂等、
        App 登录后我的页入口、收藏页七类 tab、取消收藏、关注/粉丝列表与回关/取消。
   运行：node .qa-fav-follow.js（需本地代理 8787、MySQL、Edge）
   说明：写入测试后恢复原状；测试账号 13800000001。 */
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
const val = sql => String(mysql(sql)).trim();
const post = async (p, body) => {
  const r = await fetch(PROXY + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, CFG, body))
  });
  return r.json();
};

async function boot(url, port) {
  const profile = path.join(os.tmpdir(), 'wb-qa-ff-' + port + '-' + Date.now());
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
    if (m.id && pending.has(m.id)) {
      const resolve = pending.get(m.id); pending.delete(m.id);
      resolve(m.result);
    }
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
  return { child, ws, send, ev };
}

(async () => {
  let ui = null;
  const t0Favorite = num(`SELECT COUNT(*) FROM t_favorite`);
  const t0Follow = num(`SELECT COUNT(*) FROM t_follow`);
  try {
    /* ---------- 1. 表结构 ---------- */
    check('t_favorite 表存在', num(`SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_favorite'`) === 1);
    check('t_follow 表存在', num(`SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_follow'`) === 1);
    check('t_favorite.target_type 字段存在', num(`SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_favorite' AND COLUMN_NAME='target_type'`) === 1);
    check('t_favorite 唯一键防止重复收藏', num(`SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_favorite' AND INDEX_NAME='uk_fav'`) === 3);
    check('t_follow 唯一键防止重复关注', num(`SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_follow' AND INDEX_NAME='uk_follow'`) === 2);

    /* ---------- 2. 演示数据：七类齐全 ---------- */
    const types = val(`SELECT GROUP_CONCAT(DISTINCT target_type ORDER BY target_type) FROM t_favorite WHERE phone='${PHONE}'`);
    check('演示收藏覆盖七类', types === 'article,circle,feed,goods,merchant,note,post', types);
    check('演示关注 >= 5', num(`SELECT COUNT(*) FROM t_follow WHERE follower_phone='${PHONE}'`) >= 5);
    check('演示粉丝 >= 2', num(`SELECT COUNT(*) FROM t_follow WHERE followee_id=1`) >= 2);

    /* ---------- 3. 接口：列表 ---------- */
    const favList = await post('/db/fav/list', { phone: PHONE });
    check('/db/fav/list 返回 ok', favList.ok === true, favList.error || '');
    check('/db/fav/list 含七类', favList.ok && Object.keys(favList.counts || {}).length === 7, JSON.stringify(favList.counts || {}));
    check('/db/fav/list 详情带标题', favList.ok && (favList.rows || []).every(r => typeof r.title === 'string'));
    const flRow = (favList.rows || []).find(r => r.type === 'goods');
    check('/db/fav/list 商品详情带价格', !!flRow && /^¥/.test(flRow.price), flRow && flRow.price);

    const fwList = await post('/db/follow/list', { phone: PHONE });
    check('/db/follow/list 返回 ok', fwList.ok === true, fwList.error || '');
    check('/db/follow/list my_id=1', fwList.my_id === 1, fwList.my_id);
    check('/db/follow/list following 有数据', (fwList.following || []).length >= 5);
    check('/db/follow/list followers 有数据', (fwList.followers || []).length >= 2);
    check('/db/follow/list 用户带昵称/等级', (fwList.following || []).every(u => u.nickname && u.level));

    /* ---------- 4. 接口：增删幂等 ---------- */
    const before = num(`SELECT COUNT(*) FROM t_favorite WHERE phone='${PHONE}' AND target_type='circle' AND target_id=2`);
    await post('/db/fav/op', { phone: PHONE, op: 'add', target_type: 'circle', target_id: 2 });
    await post('/db/fav/op', { phone: PHONE, op: 'add', target_type: 'circle', target_id: 2 });
    check('收藏 add 幂等（重复不翻倍）', num(`SELECT COUNT(*) FROM t_favorite WHERE phone='${PHONE}' AND target_type='circle' AND target_id=2`) === Math.max(1, before));
    await post('/db/fav/op', { phone: PHONE, op: 'remove', target_type: 'circle', target_id: 2 });
    check('收藏 remove 精确删除', num(`SELECT COUNT(*) FROM t_favorite WHERE phone='${PHONE}' AND target_type='circle' AND target_id=2`) === 0);
    if (before) await post('/db/fav/op', { phone: PHONE, op: 'add', target_type: 'circle', target_id: 2 });

    const selfFollow = await post('/db/follow/op', { phone: PHONE, op: 'add', target_id: 1 });
    check('禁止关注自己', selfFollow.ok === false, selfFollow.error || '');
    const fBefore = num(`SELECT COUNT(*) FROM t_follow WHERE follower_phone='${PHONE}' AND followee_id=105`);
    await post('/db/follow/op', { phone: PHONE, op: 'add', target_id: 105 });
    await post('/db/follow/op', { phone: PHONE, op: 'add', target_id: 105 });
    check('关注 add 幂等', num(`SELECT COUNT(*) FROM t_follow WHERE follower_phone='${PHONE}' AND followee_id=105`) === Math.max(1, fBefore));
    await post('/db/follow/op', { phone: PHONE, op: 'remove', target_id: 105 });
    check('关注 remove 精确删除', num(`SELECT COUNT(*) FROM t_follow WHERE follower_phone='${PHONE}' AND followee_id=105`) === 0);
    if (fBefore) await post('/db/follow/op', { phone: PHONE, op: 'add', target_id: 105 });

    /* ---------- 5. UI：登录 + 我的页入口 ---------- */
    ui = await boot(APP, 9366);
    await sleep(3500);
    await ui.ev(`document.querySelector('#appLoginPhone').value='${PHONE}';
      document.querySelector('#appLoginPwd').value='123456';
      return document.querySelector('#appLoginPhone').value;`);
    await ui.ev(`return typeof appDoLogin;`);
    await ui.ev(`await appDoLogin(); return localStorage.getItem('mama_app_session')`);
    await sleep(3000);
    let login = await ui.ev(`return !!localStorage.getItem('mama_app_session')`);
    check('登录成功', !!login);

    await ui.ev(`return switchTab('mine')`);
    /* 等收藏/关注异步加载完成（Node 端轮询，避免 headless 内 setTimeout 被节流） */
    let ready = 0;
    for (let i = 0; i < 40; i++) {
      ready = await ui.ev(`return Number(document.querySelector('#msFav').textContent) || 0`);
      if (ready > 0) break;
      await sleep(250);
    }
    const mineLinks = await ui.ev(`return {
      fav: !!document.querySelector('[data-mine-li="fav"]'),
      following: !!document.querySelector('[data-mine-li="following"]'),
      fans: !!document.querySelector('[data-mine-li="fans"]')
    }`);
    check('我的页有"我的收藏"入口', mineLinks.fav);
    check('我的页有"我的关注"入口（与收藏同级）', mineLinks.following);
    check('我的页有"我的粉丝"入口（与收藏同级）', mineLinks.fans);
    const counts = await ui.ev(`return {
      msFav: document.querySelector('#msFav').textContent,
      liFollowing: document.querySelector('#liFollowing').textContent,
      liFans: document.querySelector('#liFans').textContent
    }`);
    check('我的页收藏数来自数据库', Number(counts.msFav) >= 16, JSON.stringify(counts));
    check('我的页关注数显示', /人/.test(counts.liFollowing) && parseInt(counts.liFollowing) >= 5, counts.liFollowing);
    check('我的页粉丝数显示', /人/.test(counts.liFans) && parseInt(counts.liFans) >= 2, counts.liFans);

    /* ---------- 6. UI：收藏页七类 tab ---------- */
    await ui.ev(`return document.querySelector('[data-mine-li="fav"]').click()`);
    await sleep(1200);
    check('收藏页标题正确', await ui.ev(`return document.querySelector('#appSubTitle').textContent`) === '我的收藏');
    const tabInfo = await ui.ev(`return (function(){
      var tabs=[].slice.call(document.querySelectorAll('[data-favtab]')).map(function(x){return x.textContent.replace(/[0-9]/g,'');});
      return {n:tabs.length, tabs:tabs, rows:document.querySelectorAll('[data-favgo]').length};
    })()`);
    check('收藏页七个分类 tab', tabInfo.n === 7, JSON.stringify(tabInfo.tabs));
    check('七个 tab 名称正确', ['商品','种草','动态','文章','帖子','圈子','商家'].every(n => tabInfo.tabs.indexOf(n) >= 0), JSON.stringify(tabInfo.tabs));
    check('商品分类默认有收藏行', tabInfo.rows > 0, 'rows=' + tabInfo.rows);

    await ui.ev(`return document.querySelector('[data-favtab="merchant"]').click()`);
    await sleep(300);
    const merchantRows = await ui.ev(`return [].slice.call(document.querySelectorAll('[data-favgo]')).map(function(x){return x.dataset.favgo;})`);
    check('切到商家 tab 显示商家收藏', merchantRows.length >= 3 && merchantRows.every(s => s.indexOf('merchant|') === 0), JSON.stringify(merchantRows));

    await ui.ev(`return document.querySelector('[data-favtab="note"]').click()`);
    await sleep(300);
    const noteRows = await ui.ev(`return [].slice.call(document.querySelectorAll('[data-favgo]')).map(function(x){return x.dataset.favgo;})`);
    check('切到种草 tab 显示种草收藏', noteRows.length >= 2 && noteRows.every(s => s.indexOf('note|') === 0), JSON.stringify(noteRows));

    /* 取消收藏：切回商家 tab 再点商家 2 */
    await ui.ev(`return document.querySelector('[data-favtab="merchant"]').click()`);
    await sleep(300);
    const cmBefore = num(`SELECT COUNT(*) FROM t_favorite WHERE phone='${PHONE}' AND target_type='merchant' AND target_id=2`);
    const cmClicked = await ui.ev(`return (function(){var b=[].slice.call(document.querySelectorAll('[data-favrm]')).find(function(x){return x.dataset.favrm==='merchant|2';}); if(b) b.click(); return !!b;})()`);
    await sleep(1500);
    const cmToast = await ui.ev(`return document.querySelector('#toast').textContent`);
    check('UI 取消收藏落库', cmClicked && num(`SELECT COUNT(*) FROM t_favorite WHERE phone='${PHONE}' AND target_type='merchant' AND target_id=2`) === 0, 'clicked=' + cmClicked + ' before=' + cmBefore + ' toast=' + cmToast);
    if (cmBefore) await post('/db/fav/op', { phone: PHONE, op: 'add', target_type: 'merchant', target_id: 2 });

    /* ---------- 7. UI：关注 / 粉丝页 ---------- */
    await ui.ev(`return document.querySelector('#appSubBack').click()`);
    await sleep(300);
    await ui.ev(`return document.querySelector('[data-mine-li="following"]').click()`);
    await sleep(1000);
    check('我的关注页标题', await ui.ev(`return document.querySelector('#appSubTitle').textContent`) === '我的关注');
    const followCards = await ui.ev(`return document.querySelectorAll('[data-ffrm]').length`);
    check('我的关注页渲染关注列表', followCards >= 5, 'cards=' + followCards);

    await ui.ev(`return document.querySelector('#appSubBack').click()`);
    await sleep(300);
    await ui.ev(`return document.querySelector('[data-mine-li="fans"]').click()`);
    await sleep(1000);
    check('我的粉丝页标题', await ui.ev(`return document.querySelector('#appSubTitle').textContent`) === '我的粉丝');
    const fanCards = await ui.ev(`return [].slice.call(document.querySelectorAll('[data-ffadd]')).map(function(x){return Number(x.dataset.ffadd);})`);
    check('我的粉丝页渲染粉丝列表', fanCards.indexOf(2) >= 0 || fanCards.indexOf(6) >= 0, JSON.stringify(fanCards));

    /* 粉丝回关 */
    const fanId = fanCards.find(id => num(`SELECT COUNT(*) FROM t_follow WHERE follower_phone='${PHONE}' AND followee_id=${id}`) === 0) || 0;
    if (fanId) {
      const ffClicked = await ui.ev(`return (function(){var b=document.querySelector('[data-ffadd="${fanId}"]'); if(b) b.click(); return !!b;})()`);
      await sleep(1500);
      check('UI 粉丝回关落库', ffClicked && num(`SELECT COUNT(*) FROM t_follow WHERE follower_phone='${PHONE}' AND followee_id=${fanId}`) === 1, 'clicked=' + ffClicked + ' fanId=' + fanId);
      await post('/db/follow/op', { phone: PHONE, op: 'remove', target_id: fanId });
    } else {
      check('UI 粉丝回关落库（全部已互关，跳过）', true);
    }

    /* ---------- 8. 数据恢复核对 ---------- */
    check('测试后收藏总数未变', num(`SELECT COUNT(*) FROM t_favorite`) === t0Favorite, 'diff=' + (num(`SELECT COUNT(*) FROM t_favorite`) - t0Favorite));
    check('测试后关注总数未变', num(`SELECT COUNT(*) FROM t_follow`) === t0Follow, 'diff=' + (num(`SELECT COUNT(*) FROM t_follow`) - t0Follow));
  } catch (e) {
    check('测试执行异常', false, (e && e.stack) || String(e));
  } finally {
    kids.forEach(k => { try { k.kill(); } catch (_) {} });
    const pass = results.filter(r => r.p).length;
    console.log('\n===== QA 我的收藏/关注/粉丝 =====');
    results.forEach(r => console.log((r.p ? 'PASS' : 'FAIL') + '  ' + r.n + (r.extra ? ('  → ' + r.extra) : '')));
    console.log(`\n${pass}/${results.length} PASS`);
    process.exit(pass === results.length ? 0 : 1);
  }
})();
