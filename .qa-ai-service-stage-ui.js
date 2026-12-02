/* AI 客服：输入框上方的售前 / 售中 / 售后按钮
   覆盖：只在客服场景显示、按钮顺序与知识库条数、点按钮锁阶段并同步提示词/知识库/快捷语、
        点过按钮后提问仍按问题自动切换（并解锁）、点「自动」交回识别、切阶段不清空会话、导购场景收起
   运行：node .qa-ai-service-stage-ui.js（需本地代理 8787 与 MySQL、Edge 可用）
   只读页面状态，不改数据库 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9375;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-svcui-' + Date.now());
const APP = 'http://127.0.0.1:8787/index.html';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let child;
const results = [];
const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });

(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--window-size=460,940', '--force-device-scale-factor=2', APP], { stdio: 'ignore' });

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
  for (let i = 0; i < 90; i++) {
    try { if (await ev('return document.readyState') === 'complete') break; } catch (_) {}
    await sleep(200);
  }
  await sleep(1000);

  /* 登录演示账号（客服入口在登录后） */
  const login = await ev(`
    const c = document.querySelector("[data-appdemo]"); if(c) c.click();
    await appDoLogin();
    await new Promise(r=>setTimeout(r,300));
    return !!document.querySelector("#csEntry");`);
  check('演示账号已登录，客服入口存在', login === true, login);

  /* ---------- 结构：条在输入框上方 ---------- */
  const dom = await ev(`
    const bar = document.querySelector("#aiStageBar");
    const comp = bar && bar.parentNode;
    return {
      exists: !!bar,
      inComposer: !!comp && comp.classList.contains("ai-composer"),
      beforeRow: !!bar && !!document.querySelector("#aiStageBar + .ai-preview + .ai-row"),
      hiddenAtGuide: bar ? getComputedStyle(bar).display : "none"
    };`);
  check('输入框上方存在阶段按钮容器 #aiStageBar', dom.exists);
  check('#aiStageBar 在 .ai-composer 内、位于输入行之前', dom.inComposer && dom.beforeRow);
  check('导购场景不显示阶段按钮', dom.hiddenAtGuide === 'none', dom.hiddenAtGuide);

  /* ---------- 进入客服场景，等知识库加载 ---------- */
  await ev('aiOpenService(); return 1');
  for (let i = 0; i < 40; i++) {
    const ok = await ev('return Array.isArray(aiKbRows)');
    if (ok) break;
    await sleep(300);
  }
  await sleep(300);

  const init = await ev(`
    const bar = document.querySelector("#aiStageBar");
    const btns = [...bar.querySelectorAll("[data-svc-stage]")];
    const st = btns.filter(b=>b.dataset.svcStage !== "auto");
    return {
      display: getComputedStyle(bar).display,
      names: st.map(b=>b.childNodes[0].textContent.trim()),
      counts: st.map(b=>Number((b.querySelector("i")||{}).textContent||0)),
      kbCounts: AI_SERVICE_STAGE_IDS.map(id=>aiKbStageRows(id).length),
      stage: aiServiceStage, lock: aiServiceStageLock,
      on: st.filter(b=>b.classList.contains("on")).map(b=>b.dataset.svcStage),
      autoOn: bar.querySelector(".auto").classList.contains("on"),
      src: document.querySelector("#aiDataSrc").textContent
    };`);
  check('客服场景显示阶段按钮', init.display === 'flex', init.display);
  check('按钮顺序为 售前 / 售中 / 售后', init.names.join(',') === '售前,售中,售后', init.names.join(','));
  check('按钮上的条数等于各阶段知识库条数', JSON.stringify(init.counts) === JSON.stringify(init.kbCounts),
    `${init.counts.join('/')} vs ${init.kbCounts.join('/')}`);
  check('初始为自动识别（未锁定）', init.lock === false && init.autoOn === true, `lock=${init.lock} auto=${init.autoOn}`);
  check('初始高亮阶段与当前阶段一致', init.on.length === 1 && init.on[0] === init.stage, init.on.join(','));
  check('数据来源显示当前阶段与知识库表', init.src.indexOf('t_kb_') >= 0 && init.src.indexOf('客服知识库') >= 0, init.src);

  /* ---------- 点「售后」 ---------- */
  const after = await ev(`
    const before = document.querySelectorAll("#aiBody .msg").length;
    document.querySelector('[data-svc-stage="after"]').click();
    await new Promise(r=>setTimeout(r,400));
    const bar = document.querySelector("#aiStageBar");
    const st = [...bar.querySelectorAll(".st")];
    const p = aiServiceSystemPrompt("怎么申请退货");
    return {
      stage: aiServiceStage, lock: aiServiceStageLock,
      on: st.filter(b=>b.classList.contains("on")).map(b=>b.dataset.svcStage),
      autoOn: bar.querySelector(".auto").classList.contains("on"),
      src: document.querySelector("#aiDataSrc").textContent,
      prompt: p.slice(0, 40),
      stageLine: p.indexOf("【当前服务阶段】售后") >= 0,
      kbLine: p.indexOf("t_kb_after") >= 0,
      chips: [...document.querySelectorAll("#aiChips .chip")].map(c=>c.textContent),
      tip: (document.querySelector(".ai-stage-tip") || {}).textContent || "",
      msgs: document.querySelectorAll("#aiBody .msg").length,
      msgsBefore: before
    };`);
  check('点「售后」后阶段锁定为 after', after.stage === 'after' && after.lock === true, `stage=${after.stage} lock=${after.lock}`);
  check('「售后」高亮且只有它高亮', after.on.length === 1 && after.on[0] === 'after', after.on.join(','));
  check('锁定后「自动」不再高亮', after.autoOn === false, after.autoOn);
  check('提示词切成售后口径', after.prompt.indexOf('售后客服') >= 0, after.prompt);
  check('提示词注入【当前服务阶段】售后', after.stageLine, after.stageLine);
  check('提示词知识库锁定 t_kb_after', after.kbLine, after.kbLine);
  check('数据来源同步为售后与 t_kb_after', after.src.indexOf('售后') >= 0 && after.src.indexOf('t_kb_after') >= 0, after.src);
  check('快捷语把售后问题排到第一位', /退货|退款|换货/.test(after.chips[0] || ''), (after.chips || []).join(' / '));
  check('会话中出现「已切换到 售后」分隔提示', after.tip.indexOf('售后') >= 0, after.tip);
  check('切换阶段不清空已有对话', after.msgs >= after.msgsBefore, `${after.msgsBefore} → ${after.msgs}`);

  /* ---------- 手动点过阶段，提问仍按问题判定 ---------- */
  const keep = await ev(`
    const s = aiServiceStageOf("这个奶粉有什么优惠活动");
    return { s, lock: aiServiceStageLock };`);
  check('手动点过售后后问售前问题，阶段跟着问题换成售前并解锁',
    keep.s === 'pre' && keep.lock === false, `${keep.s} lock=${keep.lock}`);

  /* ---------- 点「售前」 ---------- */
  const pre = await ev(`
    document.querySelector('[data-svc-stage="pre"]').click();
    await new Promise(r=>setTimeout(r,300));
    const p = aiServiceSystemPrompt("优惠券怎么用");
    return {
      stage: aiServiceStage,
      prompt: p.slice(0, 40),
      kbLine: p.indexOf("t_kb_pre") >= 0,
      src: document.querySelector("#aiDataSrc").textContent,
      on: [...document.querySelectorAll("#aiStageBar .st")].filter(b=>b.classList.contains("on")).map(b=>b.dataset.svcStage)
    };`);
  check('点「售前」后切到售前口径', pre.stage === 'pre' && pre.prompt.indexOf('售前客服') >= 0, `${pre.stage} / ${pre.prompt}`);
  check('售前提示词知识库锁定 t_kb_pre', pre.kbLine, pre.kbLine);
  check('数据来源同步为售前与 t_kb_pre', pre.src.indexOf('售前') >= 0 && pre.src.indexOf('t_kb_pre') >= 0, pre.src);
  check('「售前」高亮、售后取消高亮', pre.on.length === 1 && pre.on[0] === 'pre', pre.on.join(','));

  /* ---------- 点「自动」 ---------- */
  const auto = await ev(`
    document.querySelector('[data-svc-stage="auto"]').click();
    await new Promise(r=>setTimeout(r,200));
    const locked = aiServiceStageLock;
    const s = aiServiceStageOf("我的订单到哪了");
    await new Promise(r=>setTimeout(r,100));
    return {
      locked, s,
      autoOn: document.querySelector("#aiStageBar .auto").classList.contains("on"),
      on: [...document.querySelectorAll("#aiStageBar .st")].filter(b=>b.classList.contains("on")).map(b=>b.dataset.svcStage),
      src: document.querySelector("#aiDataSrc").textContent
    };`);
  check('点「自动」解除锁定', auto.locked === false && auto.autoOn === true, `lock=${auto.locked} auto=${auto.autoOn}`);
  check('自动模式按提问识别到售中', auto.s === 'in', auto.s);
  check('自动识别后按钮与来源跟随到售中', auto.on[0] === 'in' && auto.src.indexOf('t_kb_in') >= 0, `${auto.on.join(',')} / ${auto.src}`);

  /* ---------- 锁定阶段后真实发一句，气泡来源带阶段名 ---------- */
  const flow = await ev(`
    document.querySelector('[data-svc-stage="after"]').click();
    await new Promise(r=>setTimeout(r,200));
    aiSendText("怎么申请退货");
    for(let i=0;i<80;i++){
      await new Promise(r=>setTimeout(r,500));
      if(!aiBusy){ break; }
    }
    await new Promise(r=>setTimeout(r,400));
    const msgs = [...document.querySelectorAll("#aiBody .msg")];
    const last = msgs[msgs.length-1];
    return {
      src: (last.querySelector(".ai-src") || {}).textContent || "",
      text: (last.querySelector(".bubble") || {}).textContent || "",
      user: (msgs[msgs.length-2].querySelector(".bubble") || {}).textContent || ""
    };`);
  check('用户这句已上屏', flow.user.indexOf('怎么申请退货') >= 0, flow.user);
  check('客服回复的来源标注带「售后」', flow.src.indexOf('售后') >= 0, flow.src);
  check('回复内容非空', String(flow.text).trim().length > 4, flow.text.slice(0, 40));

  /* ---------- 切到导购，阶段条收起；再进客服恢复自动 ---------- */
  const back = await ev(`
    aiOpenScene("guide");
    await new Promise(r=>setTimeout(r,300));
    const hidden = getComputedStyle(document.querySelector("#aiStageBar")).display;
    aiOpenService();
    await new Promise(r=>setTimeout(r,400));
    return {
      hidden,
      display: getComputedStyle(document.querySelector("#aiStageBar")).display,
      lock: aiServiceStageLock,
      autoOn: document.querySelector("#aiStageBar .auto").classList.contains("on")
    };`);
  check('回到导购页阶段按钮收起', back.hidden === 'none', back.hidden);
  check('再次进入客服页恢复自动识别', back.display === 'flex' && back.lock === false && back.autoOn === true,
    `${back.display} lock=${back.lock} auto=${back.autoOn}`);

  console.log('\n==== AI 客服阶段按钮（UI）测试结果 ====');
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
