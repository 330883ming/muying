/* AI 客服按售前 / 售中 / 售后分三套提示词与三张知识库
   覆盖：三页签与顺序、切阶段换提示词与知识库、切走再切回不丢改动、
        保存后 stage_rules 三段齐全、恢复默认只恢复当前阶段、
        App 端阶段识别 / 提示词注入 / 只在本阶段知识库里检索 / 来源标注
   运行：node .qa-ai-service-stage.js（需本地代理 8787 与 MySQL、Edge 可用）
   注意：会用后还原 t_ai_config 里 service 那一行 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const PORT = 9373;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-svc-' + Date.now());
const ADMIN = 'http://127.0.0.1:8787/admin.html';
const APP = 'http://127.0.0.1:8787/index.html';
const PROXY = 'http://127.0.0.1:8787';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let child;
const results = [];
const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });

function mysql(sql) {
  return execFileSync(MYSQL, ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4', 'mama_shop', '-r', '-N', '-e', sql],
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}
const hexLit = s => 'CONVERT(0x' + Buffer.from(String(s == null ? '' : s), 'utf8').toString('hex') + ' USING utf8mb4)';
function cell(sql) {
  const out = mysql(sql).trim().split('\n');
  return (out[0] || '').trim();
}
function cellJSON(sql) {
  const raw = mysql(sql).trim();
  if (!raw) return null;
  return JSON.parse(raw);
}

const MARK = 'QA售后标记' + Date.now();
let snap = null;

(async () => {
  /* ---------- 0. 快照 service 行 ---------- */
  snap = cellJSON(`SELECT JSON_OBJECT(
    'name',name,'greeting',greeting,'quick',quick,'system',system_prompt,'fallback',fallback,
    'model',model,'route_words',route_words,'data_tables',data_tables,
    'stage_rules',COALESCE(stage_rules,''),'saved_by',saved_by,'version',version)
    FROM t_ai_config WHERE scene='service';`);
  check('已快照 service 配置行，便于测试后还原', !!snap, snap ? 'v' + snap.version : 'missing');

  fs.rmSync(PROFILE, { recursive: true, force: true });
  child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--window-size=1500,1000', '--force-device-scale-factor=1', ADMIN], { stdio: 'ignore' });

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
  async function waitReady() {
    for (let i = 0; i < 90; i++) {
      try { if (await ev('return document.readyState') === 'complete') break; } catch (_) {}
      await sleep(200);
    }
  }

  /* ---------- 1. 后台：三个页签 ---------- */
  await waitReady();
  await ev(`localStorage.setItem('mama_op_session', JSON.stringify({login_name:'admin',name:'超级管理员',employee_no:'E001',role:'超级管理员',at:Date.now()})); location.reload(); return 1;`);
  await sleep(1800);
  await waitReady();
  await ev(`
    opHideLogin(); opApplyIdentity(); switchPage('settings');
    state.setTab = 'ai'; state.ai.scene = 'service'; state.ai.serviceStage = 'pre'; renderSettings();
    await new Promise(r=>setTimeout(r,900));
    return 1;
  `);
  const tabs = await ev(`
    return {
      list:[...document.querySelectorAll('#settingsBody [data-svc-stage]')].map(b=>({
        id:b.dataset.svcStage, on:b.classList.contains('on'),
        name:(b.querySelector('b')||{}).textContent||'', tbl:(b.querySelector('span')||{}).textContent||''})),
      sec:[...document.querySelectorAll('#settingsBody .lc-sec')].map(e=>e.textContent.trim()),
      sys:(document.querySelector('#aiSystem')||{}).value||'',
      words:(document.querySelector('#aiSvcWords')||{}).value||'',
      kb:(document.querySelector('#aiSvcKb')||{}).value||'',
      opts:[...(document.querySelector('#aiSvcKb')||{options:[]}).options].map(o=>o.value)
    };
  `);
  check('顶部三个页签依次是售前 / 售中 / 售后，并标出各自的表',
    tabs.list.length === 3 && tabs.list[0].name === '售前' && tabs.list[0].tbl === 't_kb_pre'
    && tabs.list[1].name === '售中' && tabs.list[1].tbl === 't_kb_in'
    && tabs.list[2].name === '售后' && tabs.list[2].tbl === 't_kb_after',
    JSON.stringify(tabs.list));
  check('默认停在售前，策略区标题跟着变', tabs.list[0].on && tabs.sec.indexOf('对话策略 · 售前') >= 0, tabs.sec.join('|'));
  check('售前那套提示词是购买前口径', /售前客服小芽/.test(tabs.sys) && /成分/.test(tabs.sys), tabs.sys.slice(0, 60));
  check('售前默认指向 t_kb_pre，下拉里只有三张知识库表',
    tabs.kb === 't_kb_pre' && tabs.opts.join(',') === 't_kb_pre,t_kb_in,t_kb_after', JSON.stringify({ kb: tabs.kb, opts: tabs.opts }));

  /* ---------- 2. 切阶段：提示词 / 识别词 / 知识库一起换 ---------- */
  const after = await ev(`
    document.querySelector('#settingsBody [data-svc-stage="after"]').click();
    await new Promise(r=>setTimeout(r,250));
    return { sys:(document.querySelector('#aiSystem')||{}).value||'',
      fb:(document.querySelector('#aiFallback')||{}).value||'',
      words:(document.querySelector('#aiSvcWords')||{}).value||'',
      kb:(document.querySelector('#aiSvcKb')||{}).value||'',
      sec:[...document.querySelectorAll('#settingsBody .lc-sec')].map(e=>e.textContent.trim()).pop(),
      on:(document.querySelector('#settingsBody [data-svc-stage="after"]')||{}).className||'' };
  `);
  check('切到售后：提示词换成收货后口径', /售后客服小芽/.test(after.sys) && /退换货/.test(after.sys), after.sys.slice(0, 60));
  check('切到售后：兜底、识别词、知识库一起换',
    /售后需要核对/.test(after.fb) && /退货/.test(after.words) && after.kb === 't_kb_after', JSON.stringify({ fb: after.fb.slice(0, 20), kb: after.kb }));
  check('切到售后：策略区标题变为「对话策略 · 售后」，页签高亮', /售后/.test(after.sec) && /on/.test(after.on), after.sec);

  /* ---------- 3. 切走再切回不丢改动 ---------- */
  const keep = await ev(`
    document.querySelector('#aiSystem').value = '${MARK} 你是售后客服，先安抚再给步骤。';
    document.querySelector('#aiSystem').dispatchEvent(new Event('input',{bubbles:true}));
    document.querySelector('#settingsBody [data-svc-stage="pre"]').click();
    await new Promise(r=>setTimeout(r,200));
    const preSys=(document.querySelector('#aiSystem')||{}).value||'';
    document.querySelector('#settingsBody [data-svc-stage="after"]').click();
    await new Promise(r=>setTimeout(r,200));
    return { preSys, backSys:(document.querySelector('#aiSystem')||{}).value||'' };
  `);
  check('切到售前时表单是售前那套（没有串到售后）', /售前客服小芽/.test(keep.preSys) && keep.preSys.indexOf(MARK) < 0, keep.preSys.slice(0, 40));
  check('切回售后，刚才的改动还在', keep.backSys.indexOf(MARK) === 0, keep.backSys.slice(0, 40));

  /* ---------- 4. 保存：stage_rules 三段齐全 ---------- */
  await ev(`
    aiAction('save');
    await new Promise(r=>setTimeout(r,2200));
    return 1;
  `);
  const dbStages = cellJSON(`SELECT COALESCE(stage_rules,'') FROM t_ai_config WHERE scene='service';`);
  check('库里写入了 stage_rules', !!dbStages && typeof dbStages === 'object', typeof dbStages);
  const ids = dbStages ? Object.keys(dbStages).sort().join(',') : '';
  check('stage_rules 三段齐全（after,in,pre）', ids === 'after,in,pre', ids);
  check('每段都带提示词 / 兜底 / 识别词 / 知识库',
    ['pre', 'in', 'after'].every(k => dbStages && dbStages[k]
      && String(dbStages[k].system || '').length > 10
      && String(dbStages[k].fallback || '').length > 4
      && String(dbStages[k].words || '').length > 6
      && /^t_kb_(pre|in|after)$/.test(String(dbStages[k].kb || ''))),
    JSON.stringify(dbStages && dbStages.pre));
  check('三段的默认知识库各自对应（售前 pre / 售中 in / 售后 after）',
    dbStages && dbStages.pre.kb === 't_kb_pre' && dbStages.in.kb === 't_kb_in' && dbStages.after.kb === 't_kb_after',
    JSON.stringify(['pre', 'in', 'after'].map(k => dbStages && dbStages[k] && dbStages[k].kb)));
  check('售后的改动真的落库了', dbStages && String(dbStages.after.system).indexOf(MARK) === 0, dbStages && dbStages.after.system.slice(0, 40));
  const verAfterSave = Number(cell(`SELECT version FROM t_ai_config WHERE scene='service';`));
  check('保存后 version +1', verAfterSave > Number(snap.version), `${snap.version} → ${verAfterSave}`);

  /* ---------- 5. 恢复默认只恢复当前阶段 ---------- */
  const reset = await ev(`
    state.ai.serviceStage = 'after'; renderSettings();
    await new Promise(r=>setTimeout(r,400));
    aiAction('reset');
    await new Promise(r=>setTimeout(r,2200));
    return { sys:(document.querySelector('#aiSystem')||{}).value||'' };
  `);
  const dbAfterReset = cellJSON(`SELECT COALESCE(stage_rules,'') FROM t_ai_config WHERE scene='service';`);
  check('恢复默认后售后回到内置话术，标记消失',
    reset.sys.indexOf(MARK) < 0 && /售后客服小芽/.test(reset.sys) && String(dbAfterReset.after.system).indexOf(MARK) < 0,
    reset.sys.slice(0, 40));
  check('恢复默认没有动售前 / 售中', /售前客服小芽/.test(String(dbAfterReset.pre.system)) && /售中客服小芽/.test(String(dbAfterReset.in.system)),
    JSON.stringify({ pre: dbAfterReset.pre.system.slice(0, 12), in: dbAfterReset.in.system.slice(0, 12) }));

  /* ---------- 6. App：阶段识别 + 提示词 + 知识库 ---------- */
  const cfg = await (await fetch(PROXY + '/db/ai/config', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host: '127.0.0.1', port: 3306, user: 'root', password: 'm240511', database: 'mama_shop', scene: 'service' })
  })).json();
  const svc = (cfg.rows || [])[0] || {};

  await send('Page.navigate', { url: APP });
  await sleep(2400);
  await waitReady();
  /* 把后台这行下发成 App 的 localStorage 载荷，模拟门户同步 */
  await ev(`
    const p = { guide:{name:'小芽 AI 导购', avatar:'🌱', quick:'推荐几款纸尿裤', tables:['t_goods']},
      data:{ service: ${JSON.stringify({
        name: svc.name, avatar: svc.avatar, greeting: svc.greeting, quick: svc.quick,
        model: svc.model, tables: svc.tables, routeWords: svc.routeWords, stages: svc.stages
      })} }, savedAt:Date.now(), reason:'qa' };
    localStorage.setItem('mama_ai_config', JSON.stringify(p));
    localStorage.setItem('mama_ai_config_mirror', JSON.stringify(p));
    location.reload(); return 1;
  `).catch(() => {});
  await sleep(2400);
  await waitReady();
  await ev(`
    try{
      document.querySelector("#appLoginPhone").value = "13800000001";
      document.querySelector("#appLoginPwd").value = "123456";
      document.querySelector("#appLoginBtn").click();
    }catch(_){}
    return 1;
  `);
  await sleep(1600);

  const app = await ev(`
    aiScene = 'service';
    aiServiceStage = 'in';
    await loadAiKb(true);
    await new Promise(r=>setTimeout(r,600));
    const cnt = {};
    ['pre','in','after'].forEach(k=>{ cnt[k] = aiKbStageRows(k).length; });
    const detect = { pre: aiServiceStageOf('有什么优惠活动，能便宜点吗'),
      in: aiServiceStageOf('我的订单发货了吗，快递到哪了'),
      after: aiServiceStageOf('收到的东西破损了怎么申请退货') };
    aiServiceStage = 'in';
    const pPre = aiServiceSystemPrompt('优惠券怎么用，有什么活动');
    const pAfter = aiServiceSystemPrompt('收到的东西破损了怎么退货');
    const pIn = aiServiceSystemPrompt('我的订单发货了吗');
    aiServiceStage = 'pre'; applyServiceSrcNote();
    const notePre = (document.querySelector('#aiDataSrc')||{}).textContent||'';
    aiServiceStage = 'after'; applyServiceSrcNote();
    const noteAfter = (document.querySelector('#aiDataSrc')||{}).textContent||'';
    aiServiceStage = 'in';
    const cfgAfter = aiServiceFields('after');
    return { cnt, detect,
      stagesKeys:Object.keys(aiServiceStages()),
      pPre, pIn, pAfter, notePre, noteAfter,
      cfgAfter:{ kb:cfgAfter.kbTable, name:cfgAfter.stageName },
      cover:{ pre:aiServiceInKb('优惠券怎么用'), after:aiServiceInKb('退款多久到账') } };
  `);
  check('App 三张知识库各自加载到 6 / 9 / 5 条',
    app.cnt.pre === 6 && app.cnt.in === 9 && app.cnt.after === 5, JSON.stringify(app.cnt));
  check('阶段识别：优惠 → 售前，发货物流 → 售中，破损退货 → 售后',
    app.detect.pre === 'pre' && app.detect.in === 'in' && app.detect.after === 'after', JSON.stringify(app.detect));
  check('售前提示词注入售前知识库内容（优惠券 / 活动）',
    /售前/.test(app.pPre) && /【知识库检索/.test(app.pPre) && /t_kb_pre/.test(app.pPre), app.pPre.slice(0, 120));
  check('售后提示词注入售后知识库内容（退货 / 退款）',
    /售后/.test(app.pAfter) && /t_kb_after/.test(app.pAfter), app.pAfter.slice(0, 120));
  check('售中提示词只查 t_kb_in，不混入其他表',
    /售中/.test(app.pIn) && /t_kb_in/.test(app.pIn) && app.pIn.indexOf('t_kb_pre') < 0 && app.pIn.indexOf('t_kb_after') < 0,
    app.pIn.slice(0, 140));
  check('数据来源标注当前阶段与条数', /售前/.test(app.notePre) && /6 条/.test(app.notePre)
    && /售后/.test(app.noteAfter) && /5 条/.test(app.noteAfter), app.notePre + ' | ' + app.noteAfter);
  check('后台下发的 stages 覆盖到 App（三段都在）', app.stagesKeys.sort().join(',') === 'after,in,pre', app.stagesKeys.join(','));
  check('售后阶段绑定的知识库表是 t_kb_after', app.cfgAfter.kb === 't_kb_after' && app.cfgAfter.name === '售后', JSON.stringify(app.cfgAfter));

  /* ---------- 收尾：还原快照 ---------- */
  if (snap) {
    mysql(`UPDATE t_ai_config SET
      name=${hexLit(snap.name)}, greeting=${hexLit(snap.greeting)}, quick=${hexLit(snap.quick)},
      system_prompt=${hexLit(snap.system)}, fallback=${hexLit(snap.fallback)}, model=${hexLit(snap.model)},
      route_words=${hexLit(snap.route_words)}, data_tables=${hexLit(snap.data_tables)},
      stage_rules=${snap.stage_rules ? 'CONVERT(0x' + Buffer.from(snap.stage_rules, 'utf8').toString('hex') + ' USING utf8mb4)' : "''"},
      saved_by=${hexLit(snap.saved_by)}, version=${Number(snap.version)}
      WHERE scene='service';`);
  }
  const back = Number(cell(`SELECT version FROM t_ai_config WHERE scene='service';`));
  check('已还原 service 配置（版本回到测试前）', back === Number(snap.version), `${back} vs ${snap.version}`);

  console.log('\n==== AI 客服三阶段测试结果 ====');
  results.forEach((r, i) => console.log(`${r.p ? 'PASS' : 'FAIL'}  ${i + 1}. ${r.n}${r.p ? '' : '  → ' + r.extra}`));
  const failed = results.filter(r => !r.p).length;
  console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed}，失败 ${failed}`);

  try { await send('Browser.close'); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch(async err => {
  console.error('测试异常:', err && err.message || err);
  if (snap) {
    try {
      mysql(`UPDATE t_ai_config SET
        name=${hexLit(snap.name)}, greeting=${hexLit(snap.greeting)}, quick=${hexLit(snap.quick)},
        system_prompt=${hexLit(snap.system)}, fallback=${hexLit(snap.fallback)}, model=${hexLit(snap.model)},
        route_words=${hexLit(snap.route_words)}, data_tables=${hexLit(snap.data_tables)},
        stage_rules=${snap.stage_rules ? 'CONVERT(0x' + Buffer.from(snap.stage_rules, 'utf8').toString('hex') + ' USING utf8mb4)' : "''"},
        saved_by=${hexLit(snap.saved_by)}, version=${Number(snap.version)}
        WHERE scene='service';`);
      console.log('已还原 service 配置');
    } catch (e) { console.error('还原失败:', e.message); }
  }
  try { child && child.kill(); } catch (_) {}
  process.exit(2);
});
