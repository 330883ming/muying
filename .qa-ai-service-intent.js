/* AI 客服 · 意图识别（售前 / 售中 / 售后，由模型判阶段）
   覆盖：后台面板位置与控件、试识别（模型 / 关键词 / 兜底三条路）、关掉开关不调模型、
        保存后 intent_rules 落库、重开页面回显、App 端按判定取话术与知识库、
        模型判不出回关键词、都判不出按兜底、手动点过阶段仍按提问判定（判不出才兜底）、关闭后只走关键词
   运行：node .qa-ai-service-intent.js（需本地代理 8787 与 MySQL、Edge 可用）
   注意：会改 t_ai_config 里 service 那一行，跑完还原 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const ADMIN = 'http://127.0.0.1:8787/admin.html';
const APP = 'http://127.0.0.1:8787/index.html';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });
const kids = [];

function mysql(sql) {
  return execFileSync(MYSQL, ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4', 'mama_shop', '-r', '-N', '-e', sql],
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}
const hexLit = s => 'CONVERT(0x' + Buffer.from(String(s == null ? '' : s), 'utf8').toString('hex') + ' USING utf8mb4)';
function serviceRow() {
  const raw = mysql(`SELECT JSON_OBJECT(
    'name',name,'greeting',greeting,'quick',quick,'system',system_prompt,'fallback',fallback,
    'model',model,'route_words',COALESCE(route_words,''),'data_tables',COALESCE(data_tables,''),
    'stage_rules',COALESCE(stage_rules,''),'intent_rules',COALESCE(intent_rules,''),
    'saved_by',COALESCE(saved_by,''),'version',version) FROM t_ai_config WHERE scene='service';`).trim();
  return raw ? JSON.parse(raw) : null;
}
function restoreService(s) {
  if (!s) return;
  const lit = v => (v ? 'CONVERT(0x' + Buffer.from(String(v), 'utf8').toString('hex') + ' USING utf8mb4)' : "''");
  mysql(`UPDATE t_ai_config SET
    name=${hexLit(s.name)}, greeting=${hexLit(s.greeting)}, quick=${hexLit(s.quick)},
    system_prompt=${hexLit(s.system)}, fallback=${hexLit(s.fallback)}, model=${hexLit(s.model)},
    route_words=${hexLit(s.route_words)}, data_tables=${hexLit(s.data_tables)},
    stage_rules=${lit(s.stage_rules)}, intent_rules=${lit(s.intent_rules)},
    saved_by=${hexLit(s.saved_by)}, version=${Number(s.version)}
    WHERE scene='service';`);
}

/* 每个页面单独起一个无头浏览器：后台与 App 互不干扰，避免导航把执行上下文换掉 */
async function boot(url, port, tag) {
  const profile = path.join(os.tmpdir(), `wb-qa-intent-${tag}-` + Date.now());
  fs.rmSync(profile, { recursive: true, force: true });
  const child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--window-size=1500,1000', '--force-device-scale-factor=1', url], { stdio: 'ignore' });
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
  /* 等真正的页面加载完：about:blank 也是 complete，必须同时看 location.href */
  for (let i = 0; i < 120; i++) {
    try {
      const st = await ev('return location.href + "|" + document.readyState');
      if (st.indexOf('127.0.0.1:8787') >= 0 && st.split('|')[1] === 'complete') break;
    } catch (_) {}
    await sleep(200);
  }
  return { child, ws, send, ev };
}

let snap = null;

(async () => {
  snap = serviceRow();
  check('已快照 service 配置行，便于测试后还原', !!snap, snap ? 'v' + snap.version : 'missing');

  /* ================= 后台 ================= */
  const A = await boot(ADMIN, 9377, 'admin');
  await A.ev(`localStorage.setItem('mama_op_session', JSON.stringify({login_name:'admin',name:'超级管理员',employee_no:'E001',role:'超级管理员',at:Date.now()})); location.reload(); return 1;`);
  await sleep(1800);
  for (let i = 0; i < 40; i++) { try { if (await A.ev('return document.readyState') === 'complete') break; } catch (_) {} await sleep(200); }
  await A.ev(`
    opHideLogin(); opApplyIdentity(); switchPage('settings');
    state.setTab = 'ai'; state.ai.scene = 'service'; state.ai.serviceStage = 'pre'; renderSettings();
    await new Promise(r=>setTimeout(r,900));
    return 1;
  `);

  /* ---------- 1. 面板位置与控件 ---------- */
  const panel = await A.ev(`
    const card = document.querySelector('#aiSvcIntent');
    const tabs = document.querySelector('#settingsBody .ai-au-types');
    const pm = document.querySelector('#settingsBody [data-ai-intent="model"]');
    const un = document.querySelector('#settingsBody [data-ai-intent="unknown"]');
    const pt = document.querySelector('#aiIntentPrompt');
    return {
      exists: !!card,
      aboveTabs: !!(card && tabs && (card.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING)),
      title: (card && card.querySelector('.ai-intent-h b') || {}).textContent || '',
      on: !!(document.querySelector('#aiIntentOn') || {}).checked,
      modelOpts: pm ? [...pm.options].map(o=>o.value) : [],
      unknownOpts: un ? [...un.options].map(o=>o.value) : [],
      prompt: pt ? pt.value : ''
    };`);
  check('客服配置页出现「意图识别」卡片', panel.exists && panel.title === '意图识别', panel.title);
  check('意图识别在三个阶段页签上方', panel.aboveTabs === true, panel.aboveTabs);
  check('默认开启，模型跟随全局，判不出沿用上一轮',
    panel.on === true && panel.modelOpts[0] === 'inherit' && panel.unknownOpts.join(',') === 'keep,pre,in,after',
    JSON.stringify({ on: panel.on, model: panel.modelOpts, unknown: panel.unknownOpts }));
  check('默认分类提示词写清 pre / in / after',
    /pre/.test(panel.prompt) && /in/.test(panel.prompt) && /after/.test(panel.prompt) && /只输出/.test(panel.prompt),
    panel.prompt.slice(0, 40));

  /* ---------- 2. 试识别：模型给了 after ---------- */
  const tryAI = await A.ev(`
    ensureLlmConfigs();
    llmConfigs.deepseek = Object.assign({}, llmDefault('deepseek'), { key:'sk-test' });
    let calls = 0;
    const of = window.fetch;
    window.fetch = async (u, o) => {
      if(String(u).indexOf('/v1/chat/completions') >= 0){
        calls++;
        return { ok:true, status:200, json: async()=>({ choices:[{ message:{ content:'after' } }] }) };
      }
      return of(u, o);
    };
    document.querySelector('#aiIntentQ').value = '这个不太合适';
    document.querySelector('#settingsBody [data-intent-op="try"]').click();
    await new Promise(r=>setTimeout(r,900));
    window.fetch = of;
    return { calls, text:(document.querySelector('#aiIntentRes')||{}).textContent || '' };`);
  check('试识别会调用模型并显示「AI 判定 售后」', tryAI.calls === 1 && /AI 判定 售后/.test(tryAI.text), tryAI.text.slice(0, 60));
  check('试识别同时给出关键词与兜底的对照',
    /关键词/.test(tryAI.text) && /兜底/.test(tryAI.text) && /最终采用/.test(tryAI.text), tryAI.text.slice(0, 80));

  /* ---------- 3. 模型答非所问 → 关键词兜底 ---------- */
  const tryBad = await A.ev(`
    const of = window.fetch;
    window.fetch = async (u, o) => {
      if(String(u).indexOf('/v1/chat/completions') >= 0)
        return { ok:true, status:200, json: async()=>({ choices:[{ message:{ content:'这个要看具体情况哦' } }] }) };
      return of(u, o);
    };
    document.querySelector('#aiIntentQ').value = '收到就压瘪了，我要退货';
    document.querySelector('#settingsBody [data-intent-op="try"]').click();
    await new Promise(r=>setTimeout(r,900));
    window.fetch = of;
    return { text:(document.querySelector('#aiIntentRes')||{}).textContent || '' };`);
  check('模型回复不是三选一时不硬认，落到关键词「售后」',
    /AI 未给出结果/.test(tryBad.text) && /关键词 售后/.test(tryBad.text) && /最终采用 售后/.test(tryBad.text),
    tryBad.text.slice(0, 100));

  /* ---------- 4. 关掉开关：不调模型，标记已关闭 ---------- */
  const off = await A.ev(`
    const cb = document.querySelector('#aiIntentOn');
    cb.checked = false; cb.dispatchEvent(new Event('change',{bubbles:true}));
    await new Promise(r=>setTimeout(r,150));
    let calls = 0;
    const of = window.fetch;
    window.fetch = async (u, o) => { if(String(u).indexOf('/v1/chat/completions') >= 0) calls++; return of(u, o); };
    document.querySelector('#aiIntentQ').value = '这个不太合适';
    document.querySelector('#settingsBody [data-intent-op="try"]').click();
    await new Promise(r=>setTimeout(r,500));
    window.fetch = of;
    return { calls, offClass: document.querySelector('#aiSvcIntent').classList.contains('off'),
      label:(document.querySelector('#aiSvcIntent .ai-intent-sw span')||{}).textContent || '',
      text:(document.querySelector('#aiIntentRes')||{}).textContent || '',
      on: aiServiceIntent(aiCur()).on };`);
  check('关掉开关后卡片置灰、标签变为已关闭', off.offClass === true && off.label === '已关闭' && off.on === false,
    `${off.offClass} / ${off.label} / ${off.on}`);
  check('关掉后试识别不调用模型，只按关键词', off.calls === 0 && /AI 已关闭/.test(off.text), `${off.calls} 次 / ${off.text.slice(0, 40)}`);

  /* ---------- 5. 重新打开开关并保存到库 ---------- */
  const saved = await A.ev(`
    const cb = document.querySelector('#aiIntentOn');
    cb.checked = true; cb.dispatchEvent(new Event('change',{bubbles:true}));
    const un = document.querySelector('#settingsBody [data-ai-intent="unknown"]');
    un.value = 'pre'; un.dispatchEvent(new Event('input',{bubbles:true}));
    const md = document.querySelector('#settingsBody [data-ai-intent="model"]');
    md.value = 'deepseek'; md.dispatchEvent(new Event('input',{bubbles:true}));
    const pt = document.querySelector('#aiIntentPrompt');
    pt.value += '\\n备注：拿不准就回 after。';
    pt.dispatchEvent(new Event('input',{bubbles:true}));
    await new Promise(r=>setTimeout(r,150));
    document.querySelector('#settingsBody [data-aop="save"]').click();
    await new Promise(r=>setTimeout(r,1500));
    return { intent: aiServiceIntent(aiCur()), ver: state.ai.db.versions.service || 0 };`);
  check('保存前的表单值已写回配置对象',
    saved.intent.on === true && saved.intent.model === 'deepseek' && saved.intent.unknown === 'pre'
    && /拿不准就回 after/.test(saved.intent.prompt),
    JSON.stringify({ on: saved.intent.on, model: saved.intent.model, unknown: saved.intent.unknown }));

  let dbIntent = null;
  for (let i = 0; i < 20; i++) {
    const raw = mysql(`SELECT COALESCE(intent_rules,'') FROM t_ai_config WHERE scene='service';`).trim();
    if (raw) { try { dbIntent = JSON.parse(raw); } catch (_) {} }
    if (dbIntent && dbIntent.model === 'deepseek') break;
    await sleep(300);
  }
  check('intent_rules 落库且字段完整（on / model / unknown / prompt）',
    !!dbIntent && dbIntent.on === true && dbIntent.model === 'deepseek' && dbIntent.unknown === 'pre'
    && /拿不准就回 after/.test(String(dbIntent.prompt || '')),
    JSON.stringify(dbIntent && { on: dbIntent.on, model: dbIntent.model, unknown: dbIntent.unknown }));
  const verAfter = Number((mysql(`SELECT version FROM t_ai_config WHERE scene='service';`).trim() || 0));
  check('保存后版本号 +1', verAfter === Number(snap.version) + 1, `${snap.version} → ${verAfter}`);

  /* ---------- 6. 重新载入页面，回显库里的设置 ---------- */
  const reload = await A.ev(`
    state.ai.dirty = false;
    await loadAiConfigFromDb(true);
    state.ai.scene = 'service'; renderSettings();
    await new Promise(r=>setTimeout(r,600));
    return { on: !!(document.querySelector('#aiIntentOn')||{}).checked,
      model: (document.querySelector('#settingsBody [data-ai-intent="model"]')||{}).value || '',
      unknown: (document.querySelector('#settingsBody [data-ai-intent="unknown"]')||{}).value || '',
      promptHas: ((document.querySelector('#aiIntentPrompt')||{}).value || '').indexOf('拿不准就回 after') >= 0 };`);
  check('从库里重新读回后，开关 / 模型 / 兜底 / 提示词都对得上',
    reload.on === true && reload.model === 'deepseek' && reload.unknown === 'pre' && reload.promptHas,
    JSON.stringify(reload));

  /* ================= App ================= */
  const B = await boot(APP, 9378, 'app');
  await sleep(1200);
  await B.ev(`const c=document.querySelector("[data-appdemo]"); if(c) c.click(); await appDoLogin(); await new Promise(r=>setTimeout(r,700)); return 1;`);

  /* ---------- 7. 模型判阶段 ---------- */
  const appAI = await B.ev(`
    aiCfg = { model:'deepseek', key:'sk-test', api:'https://api.deepseek.com/v1', path:'/chat/completions',
      ver:'deepseek-chat', temp:0.7, maxTok:512, timeout:10, ctx:0, retry:0, real:true };
    aiSceneData = { service:{ intent:{ on:true, model:'inherit', unknown:'keep' } } };
    aiOpenService();
    await new Promise(r=>setTimeout(r,1400));
    const seen = [];
    const of = window.aiFetchOnce;
    window.aiFetchOnce = async (url, msgs, c) => {
      const isIntent = String(msgs[0].content).indexOf('意图分类器') >= 0;
      seen.push({ isIntent, sys: msgs[0].content.slice(0, 30), maxTok: c.maxTok });
      return { kind:'ok', status:200, ms:80, content:isIntent ? 'after' : '收到货有问题都可以退换的～', data:{} };
    };
    aiSendText('这个不太合适');
    /* 等最后一条气泡出现来源标注再收尾，避免抢在第二次调用前把桩摘掉 */
    for(let i=0;i<80;i++){
      await new Promise(r=>setTimeout(r,250));
      const all=[...document.querySelectorAll('#aiBody .msg')];
      const last=all[all.length-1];
      if(last && last.querySelector('.ai-src')) break;
    }
    window.aiFetchOnce = of;
    const msgs=[...document.querySelectorAll('#aiBody .msg')];
    const last=msgs[msgs.length-1];
    return { seen, stage:aiServiceStage, by:aiIntentLast.by,
      src:(last.querySelector('.ai-src')||{}).textContent || '',
      onBtn:[...document.querySelectorAll('#aiStageBar .st')].filter(b=>b.classList.contains('on')).map(b=>b.dataset.svcStage),
      note:document.querySelector('#aiDataSrc').textContent };`);
  check('App 提问时先调分类模型（maxTok 很小），再按判定阶段调客服模型',
    appAI.seen.length === 2 && appAI.seen[0].isIntent === true && appAI.seen[0].maxTok === 16 && appAI.seen[1].isIntent === false,
    JSON.stringify(appAI.seen));
  check('模型判 after：阶段切到售后，话术用售后口径',
    appAI.stage === 'after' && appAI.by === 'ai' && appAI.seen[1].sys.indexOf('售后客服') >= 0,
    `${appAI.stage} / ${appAI.by} / ${appAI.seen[1].sys}`);
  check('回复来源标注写明「AI 判阶段」', appAI.src.indexOf('售后') >= 0 && appAI.src.indexOf('AI 判阶段') >= 0, appAI.src);
  check('底部阶段按钮与数据来源同步到售后', appAI.onBtn.join(',') === 'after' && appAI.note.indexOf('t_kb_after') >= 0,
    `${appAI.onBtn} / ${appAI.note}`);

  /* ---------- 8. 模型判不出 → 关键词 → 兜底 ---------- */
  const appFallback = await B.ev(`
    const of = window.aiFetchOnce;
    window.aiFetchOnce = async () => ({ kind:'ok', status:200, ms:60, content:'嗯…', data:{} });
    const a = await aiServiceIntentPick('我要退货');
    aiSceneData = { service:{ intent:{ on:true, unknown:'pre' } } };
    aiServiceStage = 'in';
    const b = await aiServiceIntentPick('嗯嗯');
    aiSceneData = { service:{ intent:{ on:false } } };
    let calls = 0;
    window.aiFetchOnce = async () => { calls++; return { kind:'ok', status:200, ms:10, content:'pre', data:{} }; };
    const c = await aiServiceIntentPick('我的快递到哪了');
    const cCalls = calls;
    /* 下面两条都要求模型判不出：换成回一句含糊的话 */
    window.aiFetchOnce = async () => ({ kind:'ok', status:200, ms:10, content:'嗯…', data:{} });
    aiSceneData = { service:{ intent:{ on:true, unknown:'keep' } } };
    aiServiceStageLock = true; aiServiceStage = 'after';
    const d = await aiServiceIntentPick('有什么优惠');
    const dLock = aiServiceStageLock;
    aiServiceStageLock = true; aiServiceStage = 'after';
    const e = await aiServiceIntentPick('在吗');
    const eLock = aiServiceStageLock;
    aiServiceStageLock = false; aiServiceStage = 'in';
    window.aiFetchOnce = of;
    return { a, b, c, d, dLock, e, eLock, calls:cCalls };`);
  check('模型判不出时回落到阶段识别词（退货 → 售后）', appFallback.a.stage === 'after' && appFallback.a.by === 'words',
    JSON.stringify(appFallback.a));
  check('模型与关键词都判不出时按兜底固定阶段（pre）', appFallback.b.stage === 'pre' && appFallback.b.by === 'unknown',
    JSON.stringify(appFallback.b));
  check('关掉意图识别后完全不调模型，只按关键词（快递 → 售中）',
    appFallback.calls === 0 && appFallback.c.stage === 'in' && appFallback.c.by === 'words',
    `${appFallback.calls} 次 / ${JSON.stringify(appFallback.c)}`);
  check('手动点过售后，但问题明显是售前「优惠」：自动切到售前并解锁',
    appFallback.d.stage === 'pre' && appFallback.d.by === 'words' && appFallback.d.changed === true
      && appFallback.d.wasLock === true && appFallback.dLock === false,
    `${JSON.stringify(appFallback.d)} lock=${appFallback.dLock}`);
  check('判不出阶段时仍沿用手动点的售后（兜底不丢）',
    appFallback.e.stage === 'after' && appFallback.e.by === 'lock' && appFallback.e.changed === false
      && appFallback.eLock === true,
    `${JSON.stringify(appFallback.e)} lock=${appFallback.eLock}`);

  /* ---------- 8.5 手动点过阶段再提问：仍按问题自动切开，并在气泡间留提示 ---------- */
  const appAuto = await B.ev(`
    aiScene = 'service';
    aiOpenService();
    aiBusy = false;
    aiClearMsgs();
    aiSceneData = { service:{ intent:{ on:true, model:'inherit', unknown:'keep' } } };
    aiServiceStageLock = true; aiServiceStage = 'after'; aiStageRender();
    const of = window.aiFetchOnce;
    window.aiFetchOnce = async (url, msgs, c) => {
      const isIntent = String(msgs[0].content).indexOf('意图分类器') >= 0;
      return { kind:'ok', status:200, ms:70, content:isIntent ? '嗯…' : '优惠券在活动中心可以领哦～', data:{} };
    };
    aiSendText('尺码怎么选？');
    for(let i=0;i<80;i++){
      await new Promise(r=>setTimeout(r,250));
      const all=[...document.querySelectorAll('#aiBody .msg')];
      const last=all[all.length-1];
      if(last && last.querySelector('.ai-src')) break;
    }
    window.aiFetchOnce = of;
    const msgs=[...document.querySelectorAll('#aiBody .msg')];
    const last=msgs[msgs.length-1];
    const prev=last.previousElementSibling;
    const tip=prev && prev.classList.contains('ai-stage-tip') ? prev : document.querySelector('.ai-stage-tip.auto');
    return { stage:aiServiceStage, lock:aiServiceStageLock, by:aiIntentLast.by,
      tip:tip?tip.textContent:'', tipAuto:!!(tip&&tip.classList.contains('auto')),
      src:(last.querySelector('.ai-src')||{}).textContent||'',
      onBtn:[...document.querySelectorAll('#aiStageBar .st')].filter(b=>b.classList.contains('on')).map(b=>b.dataset.svcStage),
      autoOn:[...document.querySelectorAll('#aiStageBar .auto')].some(b=>b.classList.contains('on')) };`);
  check('手动点过售后，提问「有什么优惠」仍自动切成售前',
    appAuto.stage === 'pre' && appAuto.onBtn.join(',') === 'pre', `${appAuto.stage} / ${appAuto.onBtn}`);
  check('自动切换后解除手动指定，底部回到「自动」',
    appAuto.lock === false && appAuto.autoOn === true, `lock=${appAuto.lock} auto=${appAuto.autoOn}`);
  check('提问与回答之间留下「已自动切换到 售前」提示（虚线样式）',
    appAuto.tipAuto && appAuto.tip.indexOf('已自动切换到') >= 0 && appAuto.tip.indexOf('售前') >= 0, appAuto.tip);
  check('回复来源标注写明阶段与判定方式（售前 · 识别词匹配）',
    appAuto.src.indexOf('售前') >= 0 && appAuto.src.indexOf('识别词匹配') >= 0, appAuto.src);

  /* ---------- 9. 解析与提示词注入 ---------- */
  const misc = await B.ev(`
    return {
      p1: aiIntentParse('after'), p2: aiIntentParse('售后'), p3: aiIntentParse('PRE'),
      p4: aiIntentParse('这个不好说'), p5: aiIntentParse('pre 还是 after'),
      sysShot: aiServiceSystemPrompt('有什么优惠', 'after').indexOf('【当前服务阶段】售后') >= 0,
      kbShot: aiServiceSystemPrompt('有什么优惠', 'after').indexOf('售后知识库') >= 0,
      kbWrong: aiServiceSystemPrompt('有什么优惠', 'after').indexOf('售前知识库') >= 0
    };`);
  check('解析：after / 售后 / PRE 都能认，多余或含糊的回复不认',
    misc.p1 === 'after' && misc.p2 === 'after' && misc.p3 === 'pre' && misc.p4 === '' && misc.p5 === '',
    JSON.stringify(misc));
  check('提示词按传入阶段取，不会被句中的关键词改走（传售后就问售后知识库）',
    misc.sysShot && misc.kbShot && !misc.kbWrong, JSON.stringify(misc));

  /* ---------- 收尾：还原 ---------- */
  restoreService(snap);
  const back = Number((mysql(`SELECT version FROM t_ai_config WHERE scene='service';`).trim() || 0));
  check('已还原 service 配置（版本回到测试前）', back === Number(snap.version), `${back} vs ${snap.version}`);

  console.log('\n==== AI 客服意图识别测试结果 ====');
  results.forEach((r, i) => console.log(`${r.p ? 'PASS' : 'FAIL'}  ${i + 1}. ${r.n}${r.p ? '' : '  → ' + r.extra}`));
  const failed = results.filter(r => !r.p).length;
  console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed}，失败 ${failed}`);

  kids.forEach(k => { try { k.kill(); } catch (_) {} });
  process.exit(failed ? 1 : 0);
})().catch(async err => {
  console.error('测试异常:', err && err.message || err);
  try { restoreService(snap); console.log('已还原 service 配置'); } catch (e) { console.error('还原失败:', e.message); }
  kids.forEach(k => { try { k.kill(); } catch (_) {} });
  process.exit(2);
});
