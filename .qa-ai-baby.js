/* App 端「AI 婴幼儿行为解读」+ 运营端 AI 配置联动测试
   覆盖：首页入口、场景切换、知识库读取与命中、四段答案结构、未命中追问、
        越界提问转介、我的页「育儿顾问」入口、后台 AI 配置新场景、保存后 App 同步
   运行：node .qa-ai-baby.js（需本地代理 8787 与 MySQL 可用） */
const { spawn, execFileSync } = require('child_process');
const MYSQL = 'D:////Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9381;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-baby-' + Date.now());
const URL_APP = 'http://127.0.0.1:8787/index.html';
const URL_ADMIN = 'http://127.0.0.1:8787/admin.html';
const SHOT_APP = path.join(os.tmpdir(), 'wb-shot-baby-app.png');
const SHOT_ADMIN = path.join(os.tmpdir(), 'wb-shot-baby-admin.png');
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
  async function shot(file) {
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  }
  const results = [];
  const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });

  async function waitReady() {
    for (let i = 0; i < 80; i++) { try { if (await ev(`return document.readyState`) === 'complete') break; } catch (_) {} await sleep(250); }
    await sleep(1600);
  }
  /* 发一个问题并等机器人回复结束 */
  async function ask(q) {
    return await ev(`
      document.querySelector('#aiInput').value = ${JSON.stringify(q)};
      document.querySelector('#aiInput').dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector('#aiSend').click();
      const body = document.querySelector('#aiBody');
      for(let i=0;i<80;i++){
        await new Promise(r=>setTimeout(r,150));
        const msgs = [...body.querySelectorAll('.msg.bot')];
        const last = msgs[msgs.length-1];
        if(!last) continue;
        const b = last.querySelector('.bubble');
        if(b && !b.querySelector('.typing') && b.textContent.trim().length > 4){
          await new Promise(r=>setTimeout(r,260));
          const b2 = last.querySelector('.bubble');
          return { html:b2.innerHTML, text:b2.textContent, secs:b2.querySelectorAll('.ab-sec').length };
        }
      }
      return { html:'', text:'', secs:0 };
    `);
  }

  await waitReady();

  /* 登录演示账号：与其它 App 测试一致 */
  await ev(`
    document.querySelector("#appLoginPhone").value = "13800000001";
    document.querySelector("#appLoginPwd").value = "123456";
    document.querySelector("#appLoginBtn").click();
    return 1;
  `);
  await sleep(1800);

  /* 1) 首页入口 */
  const entry = await ev(`
    const b = document.querySelector('#babyEntry');
    return b ? { exist:true, text:b.textContent.replace(/\\s+/g,' ').trim() } : { exist:false, text:'' };
  `);
  check('首页出现「AI 婴幼儿行为解读」入口', entry.exist && entry.text.indexOf('婴幼儿行为解读') >= 0, entry.text);

  await ev(`document.querySelector('#babyEntry').click(); return 1;`);
  await sleep(1400);
  const opened = await ev(`
    return {
      open: document.querySelector('#aiPage').classList.contains('open'),
      scene: typeof aiScene !== 'undefined' ? aiScene : '',
      name: document.querySelector('#aiHeadName').textContent.trim(),
      sub: document.querySelector('#aiWelcomeSub').textContent.trim(),
      chips: [...document.querySelectorAll('#aiChips .chip')].map(c=>c.textContent.trim()),
      src: document.querySelector('#aiDataSrc').textContent.replace(/\\s+/g,' ').trim()
    };
  `);
  check('点击入口打开行为解读会话', opened.open && opened.scene === 'baby', opened.scene);
  check('头部名称取后台/默认配置（小芽 AI 育儿）', opened.name === '小芽 AI 育儿', opened.name);
  check('欢迎副标题为该场景专属文案', opened.sub.indexOf('夜醒') >= 0, opened.sub);
  check('快捷提示语来自场景配置（3 条）', opened.chips.length === 3, opened.chips.join(' / '));
  check('数据来源标注 t_baby_symptom 且已加载 33 条',
    opened.src.indexOf('t_baby_symptom') >= 0 && opened.src.indexOf('已加载 33 条') >= 0, opened.src);
  const sceneUI = await ev(`
    const caps = document.querySelector('.ai-caps');
    return {
      capsHidden: caps ? caps.classList.contains('hide') : false,
      hint: document.querySelector('#aiHint').textContent.trim()
    };
  `);
  check('导购专属能力卡在行为解读场景收起', sceneUI.capsHidden === true, String(sceneUI.capsHidden));
  check('底部提示改为知识库口径（不再写图片识别）',
    sceneUI.hint.indexOf('行为知识库') >= 0 && sceneUI.hint.indexOf('图片识别') < 0, sceneUI.hint);

  /* 2) 知识库命中：夜醒 */
  const a1 = await ask('宝宝夜里总是醒，一晚好几次，怎么办');
  await shot(SHOT_APP);
  check('问夜醒 → 命中「夜间频繁醒来」', a1.text.indexOf('夜间频繁醒来') >= 0, a1.text.slice(0, 90));
  check('答案按四段结构渲染（表现/原因/护理/就医）', a1.secs >= 3, 'ab-sec 数量 ' + a1.secs);
  check('答案带「出现这些情况请及时就医」红旗提示', a1.text.indexOf('请及时就医') >= 0, '');
  check('答案标注数据来自 t_baby_symptom', a1.text.indexOf('t_baby_symptom') >= 0, '');

  /* 3) 别名命中：便秘 / 认生 */
  const a2 = await ask('宝宝三天没拉大便，拉出来很干');
  check('问「三天没拉、便干」→ 命中「便秘（大便干硬）」', a2.text.indexOf('便秘') >= 0, a2.text.slice(0, 80));
  const a3 = await ask('宝宝一见生人就哭，是不是有问题');
  check('问「见生人就哭」→ 命中「认生、分离焦虑」', a3.text.indexOf('认生') >= 0, a3.text.slice(0, 80));

  /* 4) 未命中 → 结构化追问，不硬编答案 */
  const a4 = await ask('宝宝今天特别开心');
  check('无匹配提问 → 给出月龄/时长/伴随症状的追问',
    a4.text.indexOf('月龄') >= 0 && a4.text.indexOf('持续') >= 0, a4.text.slice(0, 80));

  /* 5) 越界提问 → 转介客服 */
  const a5 = await ask('我的订单到哪了');
  const route = await ev(`
    const msgs = [...document.querySelectorAll('#aiBody .msg.bot')];
    const last = msgs[msgs.length-1];
    const btn = last && last.querySelector('[data-route-ai]');
    return { has: !!btn, to: btn ? btn.dataset.routeAi : '', text: last ? last.textContent.replace(/\\s+/g,' ').slice(0,60) : '' };
  `);
  check('行为解读里问订单 → 出现转介卡（→ 客服）', route.has && route.to === 'service', route.text);
  await ev(`
    const btns = [...document.querySelectorAll('#aiBody [data-route-ai]')];
    if(btns.length) btns[btns.length-1].click();
    return 1;
  `);
  await sleep(900);
  const afterRoute = await ev(`return typeof aiScene !== 'undefined' ? aiScene : ''`);
  check('点转介后切到 AI 客服场景', afterRoute === 'service', afterRoute);

  /* 6) 我的页「育儿顾问」也进入行为解读 */
  const advisor = await ev(`
    document.querySelector('#aiBack').click();
    await new Promise(r=>setTimeout(r,500));
    switchTab('mine');
    await new Promise(r=>setTimeout(r,600));
    const li = document.querySelector('[data-mine-li="advisor"]');
    if(!li) return { ok:false, scene:'' };
    li.click();
    await new Promise(r=>setTimeout(r,1200));
    return { ok:true, scene: typeof aiScene !== 'undefined' ? aiScene : '' };
  `);
  check('我的 → 育儿顾问 打开行为解读（而非导购）', advisor.ok && advisor.scene === 'baby', advisor.scene);

  /* 7) 后台 AI 配置出现新场景 */
  await send('Page.navigate', { url: URL_ADMIN });
  await sleep(2200);
  await ev(`
    localStorage.setItem('mama_op_session', JSON.stringify({login_name:'admin',name:'超级管理员',employee_no:'E001',role:'超级管理员',at:Date.now()}));
    location.reload();
    return 1;
  `);
  await sleep(3400);

  const admin = await ev(`
    const p = PAGES.find(x=>x.id==='settings');
    if(p) switchPage('settings');
    await new Promise(r=>setTimeout(r,600));
    const tab = document.querySelector('[data-stab="ai"]');
    if(tab) tab.click();
    await new Promise(r=>setTimeout(r,700));
    return {
      scenes: AI_SCENES.map(s=>s.id),
      subs: [...document.querySelectorAll('.ai-side .ai-sub')].map(b=>({id:b.dataset.asc, txt:b.textContent.trim()}))
    };
  `);
  check('AI 配置侧栏含「AI 育儿」与「AI 写作」（共 7 个场景 + 小助手）',
    admin.scenes.indexOf('baby') >= 0 && admin.scenes.indexOf('writer') >= 0 && admin.subs.length === 8, admin.subs.map(s=>s.txt).join(' / '));

  const form = await ev(`
    document.querySelector('.ai-side .ai-sub[data-asc="baby"]').click();
    await new Promise(r=>setTimeout(r,700));
    return {
      name: (document.querySelector('#aiName')||{}).value || '',
      sys: (document.querySelector('#aiSystem')||{}).value || '',
      words: (document.querySelector('#aiRouteWords')||{}).value || '',
      model: (document.querySelector('#aiModel')||{}).value || '',
      tables: [...document.querySelectorAll('#aiTablePicker .msel-opt.on')].map(b=>b.dataset.t),
      sync: (document.querySelector('#aiSyncNote')||{}).textContent || ''
    };
  `);
  check('AI 育儿表单带出默认名称与育儿提示词',
    form.name === '小芽 AI 育儿' && form.sys.indexOf('育儿') >= 0, form.name);
  check('AI 育儿默认模型为 DeepSeek（文本）', form.model === 'deepseek', form.model);
  check('数据依赖默认勾选 t_baby_symptom', form.tables.indexOf('t_baby_symptom') >= 0, JSON.stringify(form.tables));
  check('意图关键词已预置行为词表', form.words.split(/\s+/).filter(Boolean).length >= 20,
    form.words.split(/\s+/).filter(Boolean).length + ' 个');
  check('同步说明指向 App 首页 AI 育儿入口', form.sync.indexOf('AI 育儿') >= 0, form.sync.replace(/\s+/g,' ').slice(0, 80));

  /* 8) 改名保存 → App 端同步 */
  const saved = await ev(`
    const n = document.querySelector('#aiName');
    n.value = '小芽 AI 育儿（QA）';
    n.dispatchEvent(new Event('input',{bubbles:true}));
    const btn = document.querySelector('[data-aop="save"]');
    if(btn) btn.click();
    await new Promise(r=>setTimeout(r,900));
    const p = JSON.parse(localStorage.getItem('mama_ai_config')||'null');
    return { name: p && p.data && p.data.baby ? p.data.baby.name : '', sceneCount: p && p.data ? Object.keys(p.data).length : 0 };
  `);
  check('保存后配置写入 mama_ai_config.data.baby', saved.name === '小芽 AI 育儿（QA）', saved.name);
  check('配置包内含 7 个场景（5 聊天 + 写作 + 内容审核）', saved.sceneCount === 7, saved.sceneCount);

  await shot(SHOT_ADMIN);

  await send('Page.navigate', { url: URL_APP });
  await waitReady();
  const synced = await ev(`
    const b = document.querySelector('#babyEntry');
    b.click();
    await new Promise(r=>setTimeout(r,1200));
    return { name: document.querySelector('#aiHeadName').textContent.trim(), scene: aiScene };
  `);
  check('后台改名后 App 行为解读头部同步生效', synced.name === '小芽 AI 育儿（QA）', synced.name);

  /* 9) 还原默认，避免测试数据留在配置里 */
  await send('Page.navigate', { url: URL_ADMIN });
  await sleep(2200);
  const restored = await ev(`
    const p = PAGES.find(x=>x.id==='settings'); if(p) switchPage('settings');
    await new Promise(r=>setTimeout(r,600));
    document.querySelector('[data-stab="ai"]').click();
    await new Promise(r=>setTimeout(r,700));
    document.querySelector('.ai-side .ai-sub[data-asc="baby"]').click();
    await new Promise(r=>setTimeout(r,600));
    const btn = document.querySelector('[data-aop="reset"]');
    if(btn) btn.click();
    await new Promise(r=>setTimeout(r,900));
    const cfg = JSON.parse(localStorage.getItem('mama_ai_config')||'null');
    return { name: cfg && cfg.data && cfg.data.baby ? cfg.data.baby.name : '' };
  `);
  check('恢复默认后名称回到「小芽 AI 育儿」', restored.name === '小芽 AI 育儿', restored.name);
  /* 内容已通过「恢复默认」写回数据库，这里只把版本号与保存人复位，保持 t_ai_config 干净 */
  try{
    execFileSync(MYSQL, ['-h127.0.0.1','-uroot','--default-character-set=utf8mb4','mama_shop','-e',
      "UPDATE t_ai_config SET version=1, saved_by='' WHERE scene='baby';"],
      { env: Object.assign({}, process.env, { MYSQL_PWD:'m240511' }) });
  }catch(_){}

  /* 汇总 */
  const pass = results.filter(r => r.p).length;
  console.log('\nAI 婴幼儿行为解读 · 测试结果 ' + pass + '/' + results.length + '\n');
  results.forEach((r, i) => {
    console.log((r.p ? '✓' : '✗') + ' ' + String(i + 1).padStart(2, '0') + '. ' + r.n + (r.extra ? '  → ' + r.extra : ''));
  });
  console.log('\n截图：' + SHOT_APP + '\n      ' + SHOT_ADMIN);
  ws.close();
  child.kill();
  process.exit(pass === results.length ? 0 : 1);
})().catch(e => { console.error('测试异常：', e); try { child.kill(); } catch (_) {} process.exit(1); });
