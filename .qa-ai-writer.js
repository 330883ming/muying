/* 「AI 帮我写」测试（App 发布页 + 运营端 AI 写作配置）
   覆盖：种草/文章表单的入口与面板、写作角度胶囊、生成（无密钥走本地模板）、
        解析格式、填入标题/正文/标签、后台第六个 AI 场景、保存下发到 App
   运行：node .qa-ai-writer.js（需 127.0.0.1:8787 本地服务） */
const { spawn, execFileSync } = require('child_process');
const MYSQL = 'D:////Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9373;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-aiw-' + Date.now());
const sleep = ms => new Promise(r => setTimeout(r, ms));

const R = [];
const ok = (name, cond, extra) => { R.push({ name, pass: !!cond, extra: extra === undefined ? '' : String(extra) }); };

(async () => {
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  /* 本测试会保存「AI 写作」配置，先拍快照，结束时原样还原，避免污染运营端数据库 */
  let AI_SNAP = null;
  try {
    const r = await fetch('http://127.0.0.1:8787/db/ai/config', { method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify(Object.assign({ host:'127.0.0.1', port:'3306', user:'root', password:'m240511', database:'mama_shop' }, { scene:'writer' })) }).then(x=>x.json());
    AI_SNAP = (r.rows || [])[0] || null;
  } catch (_) {}
  const child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--window-size=430,960', '--force-device-scale-factor=2',
    'http://127.0.0.1:8787/index.html'], { stdio: 'ignore' });

  let target;
  for (let i = 0; i < 80; i++) {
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
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value)) || r.exceptionDetails.text);
    return r.result.value;
  }
  async function waitFor(expr, ms) {
    const end = Date.now() + (ms || 8000);
    while (Date.now() < end) { try { if (await ev(`return !!(${expr})`)) return true; } catch (_) {} await sleep(200); }
    return false;
  }

  try {
    /* ---------- 1. App：登录并打开种草表单 ---------- */
    await waitFor('typeof cmOpenPublishForm === "function"', 15000);
    await ev(`localStorage.setItem("mama_app_session", JSON.stringify({phone:"13800000001",nickname:"QA妈妈",level:"普通用户"}));
      localStorage.removeItem("mama_ai_config"); localStorage.removeItem("mama_llm_config");
      location.reload(); return 1;`);
    await sleep(1200);
    await waitFor('typeof cmOpenPublishForm === "function"', 15000);

    await ev(`cmOpenPublishForm("note"); return 1;`);
    await sleep(600);

    const entry = await ev(`const b=$("#cmAiWOpen"); return b ? {txt:b.textContent.trim(), panelHidden: $("#cmAiW").hidden} : null;`);
    ok("种草表单有「AI 帮我写」入口", entry && /AI 帮我写/.test(entry.txt), entry && entry.txt);
    ok("面板默认收起", entry && entry.panelHidden === true);

    const chips = await ev(`$("#cmAiWOpen").click(); return {hidden:$("#cmAiW").hidden,
      chips:[...document.querySelectorAll("#cmAiW [data-cm-aiwstyle]")].map(x=>x.textContent.trim()),
      head:$("#cmAiW .p-head").textContent.trim()};`);
    ok("点开后展开面板", chips.hidden === false);
    ok("写作角度来自配置（默认 4 个）", chips.chips.length === 4, chips.chips.join("/"));
    ok("面板标题带 AI 名称", /小芽 AI 写作/.test(chips.head), chips.head);

    /* ---------- 2. 生成（无密钥 → 本地模板） ---------- */
    await ev(`$("#cmAiWTopic").value = "八个月断夜奶的三天实操";
      const b=[...document.querySelectorAll("#cmAiW [data-cm-aiwstyle]")].find(x=>x.textContent.trim()==="避坑提醒"); b.click();
      $("#cmAiWGo").click(); return 1;`);
    const genDone = await waitFor('$("#cmAiWGo").textContent.trim()==="重新生成"', 15000);
    ok("生成流程结束", genDone);

    const out = await ev(`return {hidden:$("#cmAiWOut").hidden, title:($("#cmAiWOut b")||{}).textContent||"",
      body:(($("#cmAiWOut p")||{}).textContent||""), tags:[...document.querySelectorAll("#cmAiWOut .o-tags i")].map(x=>x.textContent.trim()),
      note:($("#cmAiWNote")||{}).textContent||"", styleOn:[...document.querySelectorAll("#cmAiW [data-cm-aiwstyle].on")].map(x=>x.textContent.trim())};`);
    ok("结果预览出现", out.hidden === false);
    ok("标题非空且不超 40 字", out.title.length > 0 && out.title.length <= 40, out.title + " (" + out.title.length + ")");
    ok("正文有实质内容", out.body.length > 100, out.body.length + " 字");
    ok("标签最多 5 个", out.tags.length >= 1 && out.tags.length <= 5, out.tags.join(","));
    ok("选了写作角度", out.styleOn.length === 1, out.styleOn.join(","));
    ok("未接模型时明确标注是模板草稿", /本地模板|未接入/.test(out.note), out.note);

    /* ---------- 3. 填入正文 ---------- */
    const applied = await ev(`$("#cmAiWUse").click(); return {title:$("#cmPubTitle").value, body:$("#cmPubTa").value,
      count:$("#cmPubCount").textContent, tags:[...document.querySelectorAll("#cmPubTagBox .cm-pub-tag")].map(x=>x.textContent.replace("✕","")),
      hidden:$("#cmAiW").hidden};`);
    ok("标题已填入编辑器", applied.title.length > 0, applied.title);
    ok("正文已填入编辑器", applied.body.length > 100, applied.body.length);
    ok("字数统计同步更新", applied.count === applied.body.trim().length + " 字", applied.count);
    ok("标签已补进标签框", applied.tags.length >= 1, applied.tags.join(","));
    ok("填入后面板收起", applied.hidden === true);

    /* ---------- 4. 文章表单 + 解析/提示词单元 ---------- */
    const article = await ev(`cmOpenPublishForm("article"); const b=$("#cmAiWOpen");
      return b ? {txt:b.textContent.trim(), panel:!!$("#cmAiW"), placeholder:($("#cmAiWTopic")||{}).placeholder||""} : null;`);
    ok("文章表单也有入口", article && /AI 帮我写/.test(article.txt));
    ok("文章入口文案区分", article && /断夜奶/.test(article.placeholder), article && article.placeholder);

    const unit = await ev(`const d=aiWriterParse("标题：夜奶怎么断\\n标签：#断奶, 夜醒、睡眠\\n正文：\\n第一段内容\\n\\n第二段内容","note","x");
      const d2=aiWriterParse("没有按格式来的一段文字，直接当正文用。","note","没有按格式来的一段文字");
      const s=aiWriterSystemPrompt("article","干货攻略");
      const loc=aiWriterLocal("断夜奶","article","经验分享");
      return {title:d.title,tags:d.tags,body:d.content,plainTitle:d2.title,plainBody:d2.content,
        hasFmt:/标题：/.test(s)&&/标签：/.test(s)&&/正文：/.test(s), len:/700-1000/.test(s),
        locHead:/一、/.test(loc.content)&&loc.content.length>300};`);
    ok("解析标题/标签/正文", unit.title === "夜奶怎么断" && unit.tags.join(",") === "断奶,夜醒,睡眠" && /第一段内容/.test(unit.body), unit.tags.join(","));
    ok("未按格式时整段当正文", /没有按格式来/.test(unit.plainBody) && !/标题：/.test(unit.plainBody), unit.plainBody.slice(0, 20));
    ok("提示词包含三段输出格式", unit.hasFmt && unit.len);
    ok("本地文章模板有小标题结构", unit.locHead);

    /* ---------- 5. 运营端：AI 写作配置页 ---------- */
    await ev(`localStorage.setItem("mama_op_session", JSON.stringify({login_name:"admin",name:"超级管理员",role:"超级管理员"}));
      location.href="http://127.0.0.1:8787/admin.html"; return 1;`);
    await sleep(1500);
    await waitFor('typeof renderPages === "function" && !!document.querySelector(".ai-side .ai-sub")', 15000);
    await sleep(400);

    const side = await ev(`state.page="settings"; state.setTab="ai"; state.ai.scene="writer";
      renderMenu(); renderPages(); renderCrumb(); return 1;`).then(() => ev(`return {
        count:document.querySelectorAll(".ai-side .ai-sub").length,
        names:[...document.querySelectorAll(".ai-side .ai-sub span")].map(x=>x.textContent.trim()),
        title:(document.querySelector("#settingsBody h3")||{}).textContent||"",
        hasName:!!$("#aiName"), hasGreeting:!!$("#aiGreeting"), hasQuick:!!$("#aiQuick"),
        hasRoute:!!$("#aiRouteWords"), hasFallback:!!$("#aiFallback"),
        quickLabel:[...document.querySelectorAll("#settingsBody .lc-item label")].map(x=>x.textContent.trim()).join("|"),
        foot:(document.querySelector("#settingsBody .lc-tip")||{}).textContent||""
      };`));
    ok("AI 能力列表 = 7 个场景 + 运营小助手", side.count === 8 && side.names[6] === "AI 内容审核" && side.names[7] === "运营小助手", side.names.join("/"));
    ok("新增 AI 写作场景", side.names.includes("AI 写作"));
    ok("写作页不出现开场白/越界关键词", !side.hasGreeting && !side.hasRoute, side.quickLabel);
    ok("必填字段保留名称/提示词/兜底", side.hasName && side.hasQuick && side.hasFallback);
    ok("写作页标注可选写作角度", /可选写作角度/.test(side.quickLabel));

    /* 改名称 + 加一个角度后保存 */
    const saved = await ev(`$("#aiName").value="QA 写作助手"; $("#aiName").dispatchEvent(new Event("input",{bubbles:true}));
      $("#aiQuick").value="经验分享\\n干货攻略\\n避坑提醒\\n清单盘点\\nQA角度"; $("#aiQuick").dispatchEvent(new Event("input",{bubbles:true}));
      document.querySelector('#settingsBody [data-aop="save"]').click();
      await new Promise(r=>setTimeout(r,300));
      let p=null; try{ p=JSON.parse(localStorage.getItem("mama_ai_config")||"null"); }catch(_){}
      const w=p&&p.data&&p.data.writer||{};
      return {name:w.name, quick:w.quick, sys:(w.system||"").length, model:w.model,
        report:(document.querySelector("#aiResult")||{}).textContent||"",
        toast:(document.querySelector("#toast")||{}).textContent||""};`);
    ok("保存后写入 mama_ai_config 的 writer", saved.name === "QA 写作助手", saved.name);
    ok("写作角度按行保存", /QA角度/.test(String(saved.quick)), String(saved.quick).replace(/\n/g, "/"));
    ok("写作提示词与模型一并保存", saved.sys > 20 && saved.model === "deepseek", saved.model);
    ok("校验通过并保存", /配置已保存/.test(saved.report), saved.report.slice(0, 40));

    /* ---------- 6. 回 App 验证配置生效 ---------- */
    await ev(`location.href="http://127.0.0.1:8787/index.html"; return 1;`);
    await sleep(1500);
    await waitFor('typeof cmOpenPublishForm === "function"', 15000);
    await sleep(400);
    const appCfg = await ev(`cmOpenPublishForm("article"); $("#cmAiWOpen").click();
      return {name:aiWriterFields().name, head:$("#cmAiW .p-head").textContent.trim(),
        chips:[...document.querySelectorAll("#cmAiW [data-cm-aiwstyle]")].map(x=>x.textContent.trim())};`);
    ok("App 读到后台下发的写作配置", appCfg.name === "QA 写作助手", appCfg.name);
    ok("面板标题与角度跟随配置", /QA 写作助手/.test(appCfg.head) && appCfg.chips.includes("QA角度"), appCfg.chips.join("/"));

    /* ---------- 7. 真实模型分支：拦截 fetch 校验请求体与解析 ---------- */
    await ev(`localStorage.setItem("mama_llm_config", JSON.stringify({model:"deepseek",api:"https://api.deepseek.com",
        path:"/v1/chat/completions",key:"sk-qa-fake",ver:"deepseek-chat",temp:0.7,maxTok:512,timeout:30,ctx:0,retry:0,real:true}));
      aiApplyConfig(JSON.parse(localStorage.getItem("mama_llm_config")));
      const BS = String.fromCharCode(10);
      window.__qaFetch = window.fetch;
      window.__qaCap = null;
      window.fetch = async (url, opt)=>{
        if(String(url).indexOf("/v1/chat/completions") >= 0){
          window.__qaCap = JSON.parse(opt.body);
          return new Response(JSON.stringify({model:"deepseek-chat",
            choices:[{message:{content:[ "标题：模型写的夜奶攻略","标签：#断奶, 睡眠","正文：","模型正文第一段","","模型正文第二段" ].join(BS)}}],
            usage:{total_tokens:180}}), {status:200, headers:{"Content-Type":"application/json"}});
        }
        return window.__qaFetch(url, opt);
      };
      cmOpenPublishForm("note"); $("#cmAiWOpen").click(); $("#cmAiWTopic").value="断夜奶"; $("#cmAiWGo").click();
      return 1;`);
    const realDone = await waitFor('$("#cmAiWGo").textContent.trim()==="重新生成"', 15000);
    const real = await ev(`const cap=window.__qaCap||{}; const msgs=cap.messages||[];
      const r={title:(($("#cmAiWOut b")||{}).textContent||""), body:(($("#cmAiWOut p")||{}).textContent||""),
        note:($("#cmAiWNote")||{}).textContent||"", model:cap.model, maxTok:cap.max_tokens,
        sys:(msgs[0]||{}).content||"", user:(msgs[1]||{}).content||""};
      window.fetch = window.__qaFetch; localStorage.removeItem("mama_llm_config");
      aiApplyConfig(null); return r;`);
    ok("真实分支能跑完", realDone);
    ok("请求按场景配置下发模型与输出上限", real.model === "deepseek-chat" && real.maxTok >= 900, real.model + " / " + real.maxTok);
    ok("system 用后台写作人设 + 三段格式", /标题：/.test(real.sys) && /正文：/.test(real.sys), real.sys.slice(0, 24));
    ok("user 带上用户话题与体裁要求", /断夜奶/.test(real.user) && /种草/.test(real.user));
    ok("模型返回按格式拆成标题/正文", real.title === "模型写的夜奶攻略" && /模型正文第一段/.test(real.body), real.title);
    ok("真实生成时不提示本地模板", !/本地模板/.test(real.note), real.note);

  } catch (e) {
    ok("执行未抛异常", false, e && e.message);
  } finally {
    if (AI_SNAP) {
      try {
        await fetch('http://127.0.0.1:8787/db/ai/config/save', { method:'POST', headers:{'Content-Type':'application/json'},
          body: JSON.stringify(Object.assign({ host:'127.0.0.1', port:'3306', user:'root', password:'m240511', database:'mama_shop' }, AI_SNAP, { savedBy: AI_SNAP.saved_by || '' })) });
        execFileSync(MYSQL, ['-h127.0.0.1','-uroot','--default-character-set=utf8mb4','mama_shop','-e',
          `UPDATE t_ai_config SET version=${Number(AI_SNAP.version)||1}, saved_by='' WHERE scene='writer';`],
          { env: Object.assign({}, process.env, { MYSQL_PWD:'m240511' }) });
      } catch (_) {}
    }
    try { ws.close(); } catch (_) {}
    try { child.kill(); } catch (_) {}
    try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  }

  const pass = R.filter(x => x.pass).length;
  R.forEach(x => console.log((x.pass ? "PASS " : "FAIL ") + x.name + (x.extra ? "  → " + x.extra : "")));
  console.log(`\n${pass}/${R.length} passed`);
  process.exit(pass === R.length ? 0 : 1);
})();
