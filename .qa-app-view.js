/* App 端「AI 导购商品卡 - 查看按钮 + 商品信息」测试
   覆盖：卡片出现「查看」、点击打开详情弹层、弹层展示品牌/特点/成分/产地/保质期、加购不受影响。
   运行：node .qa-app-view.js（需本地代理 8787 与 MySQL 可用） */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9359;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-appview-' + Date.now());
const URL_APP = 'http://127.0.0.1:8787/index.html';
const SHOT = path.join(os.tmpdir(), 'wb-shot-appview.png');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let child;

(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--window-size=430,900', '--force-device-scale-factor=2', URL_APP], { stdio: 'ignore' });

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

  for (let i = 0; i < 80; i++) { try { if (await ev(`return document.readyState`) === 'complete') break; } catch (_) {} await sleep(250); }
  await sleep(2600);

  /* 用演示账号登录：未登录时登录层会盖住详情弹层，测不到真实视觉效果 */
  await ev(`
    document.querySelector("#appLoginPhone").value = "13800000001";
    document.querySelector("#appLoginPwd").value = "123456";
    document.querySelector("#appLoginBtn").click();
    return 1;
  `);
  await sleep(2200);
  const logged = await ev(`
    const lp = document.querySelector("#loginPage");
    return { hidden: !lp || getComputedStyle(lp).display === "none", phone: (typeof appCurrentPhone === "function" ? appCurrentPhone() : "") };
  `);
  check('演示账号登录成功（登录层已隐藏）', logged.hidden === true, JSON.stringify(logged));

  /* 打开 AI 页并注入一张真实商品卡（3 号花王纸尿裤） */
  const card = await ev(`
    aiOpen();
    const body = document.querySelector("#aiBody");
    const row = document.createElement("div");
    row.className = "msg bot";
    row.innerHTML = '<div class="ava">芽</div><div class="bubble">' + aiProdHTML([3, 45]) + '</div>';
    body.appendChild(row);
    const btns = [...row.querySelectorAll(".bp-view")];
    return { views: btns.length, label: btns[0] ? btns[0].textContent.trim() : "",
      hasAdd: !!row.querySelector(".bp-add"), opsWrapped: !!row.querySelector(".bp-ops"),
      brandOnCard: (row.querySelector(".bp-brand") || {}).textContent || "" };
  `);
  check('每张商品卡都有「查看」按钮（2 张卡）', card.views === 2 && card.label === '查看', JSON.stringify(card));
  check('加购按钮保留且被收进操作列', card.hasAdd === true && card.opsWrapped === true, JSON.stringify(card));

  await ev(`document.querySelectorAll(".bp-view")[0].click(); return 1;`);
  await sleep(1200);

  const sheet = await ev(`
    const mask = document.querySelector("#appSheetMask");
    const panel = document.querySelector("#appSheetPanel");
    const txt = (panel ? panel.textContent : "").replace(/\\s+/g, " ").trim();
    const rows = [...panel.querySelectorAll(".pd-desc-r")].map(el => el.querySelector("span").textContent + ":" + el.querySelector("b").textContent);
    return { open: !!(mask && mask.classList.contains("open")), title: (panel.querySelector(".sheet-title span") || {}).textContent || "",
      name: (panel.querySelector(".pd-name") || {}).textContent || "", txt: txt.slice(0, 500), rows,
      hasDesc: !!panel.querySelector(".pd-desc"), qty: (panel.querySelector(".stepper span") || {}).textContent || "" };
  `);
  const rowMap = {};
  (sheet.rows || []).forEach(x => { const i = x.indexOf(':'); if (i > 0) rowMap[x.slice(0, i)] = x.slice(i + 1); });

  check('点「查看」打开商品详情弹层', sheet.open === true && sheet.title.indexOf('商品详情') >= 0, JSON.stringify({ open: sheet.open, title: sheet.title }));
  check('弹层标题为该商品', (sheet.name || '').indexOf('超薄透气纸尿裤') >= 0, sheet.name);
  check('展示「商品信息」区块', sheet.hasDesc === true, String(sheet.hasDesc));
  check('展示品牌', rowMap['品牌'] === '花王', JSON.stringify(rowMap['品牌']));
  check('展示规格与分类', !!rowMap['规格'] && !!rowMap['分类'], JSON.stringify([rowMap['规格'], rowMap['分类']]));
  check('展示特点（来自 tags）', !!rowMap['特点'], JSON.stringify(rowMap['特点']));
  check('展示主要成分（来自成分表）', !!rowMap['主要成分'], JSON.stringify(rowMap['主要成分']));
  check('展示产地 / 保质期', !!rowMap['产地'] && !!rowMap['保质期'], JSON.stringify([rowMap['产地'], rowMap['保质期']]));
  check('请求成分后未重置已选数量', sheet.qty === '1', sheet.qty);

  /* 关闭弹层后加购仍正常（不受操作列改造影响） */
  await ev(`document.querySelector("#appSheetMask").click(); return 1;`);
  await sleep(300);
  const addOK = await ev(`
    const before = state.cart.reduce((s, i) => s + i.qty, 0);
    document.querySelectorAll(".bp-add")[0].click();
    await new Promise(r => setTimeout(r, 300));
    return { before, after: state.cart.reduce((s, i) => s + i.qty, 0) };
  `);
  check('加购按钮仍可用', addOK.after > addOK.before, JSON.stringify(addOK));

  /* 截图留档：重新打开弹层 */
  await ev(`window.appOpenDetail(3); return 1;`);
  await sleep(2800);   /* 等加购 toast 消失，截图才干净 */
  try {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(SHOT, Buffer.from(shot.data, 'base64'));
  } catch (_) {}

  console.log('\n==== App 端 AI 商品卡「查看」测试 ====');
  results.forEach((x, i) => console.log((x.p ? 'PASS  ' : 'FAIL  ') + (i + 1) + '. ' + x.n + (x.p ? '' : '\n        → ' + x.extra)));
  console.log('\n合计 ' + results.length + ' 项，通过 ' + results.filter(x => x.p).length + '，失败 ' + results.filter(x => !x.p).length);
  console.log('截图：' + SHOT);

  if (child) child.kill();
  process.exit(results.every(x => x.p) ? 0 : 1);
})().catch(e => { console.error('ERR', e.message); if (child) child.kill(); process.exit(1); });
