/* AI 写作「上传 skill.md」专项测试
   覆盖：后台上传区（点击/拖拽/多选）、frontmatter 与纯 Markdown 解析、多个同名 SKILL.md 共存、
        启停/查看/删除/清空/数量上限、保存下发、服务端落盘、其它场景无技能区、
        无技能时 App 仍可成稿、App 只列已启用技能且技能正文注入 system
   运行：node .qa-ai-writer-skills.js（需 127.0.0.1:8787 本地服务） */
const { spawn, execFileSync } = require('child_process');
const MYSQL = 'D:////Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const fs = require('fs'), os = require('os'), path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9381;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-skillmd-' + Date.now());
const ROOT = __dirname;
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
    try { const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = l.find(t => t.type === 'page' && t.webSocketDebuggerUrl); if (target) break; } catch (_) {}
    await sleep(250);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pending = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); } };
  const send = (method, params) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params: params || {} })); });
  await send('Runtime.enable'); await send('Page.enable');
  async function ev(expr) {
    const r = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value)) || r.exceptionDetails.text);
    return r.result.value;
  }
  async function waitFor(expr, ms) {
    const end = Date.now() + (ms || 12000);
    while (Date.now() < end) { try { if (await ev(`return !!(${expr})`)) return true; } catch (_) {} await sleep(200); }
    return false;
  }
  /* 页面里注入：构造 File 塞进隐藏的 file input，走真实 change 事件 */
  const HELPERS = `window.__qaPick = function(arr){
    const inp = document.querySelector("#aiSkillFile");
    if(!inp) return false;
    const dt = new DataTransfer();
    arr.forEach(x => dt.items.add(new File([x.t], x.n, {type:"text/markdown"})));
    try { inp.files = dt.files; } catch(_) { Object.defineProperty(inp,"files",{value:dt.files,configurable:true}); }
    inp.dispatchEvent(new Event("change",{bubbles:true}));
    return true;
  };
  window.__qaRows = function(){ return [...document.querySelectorAll("#aiWriterSkills [data-aisk-row]")].map(r=>({
    name:(r.querySelector(".ai-sk-meta b")||{}).textContent||"",
    desc:(r.querySelector(".ai-sk-meta span")||{}).textContent||"",
    file:(r.querySelector(".ai-sk-file")||{}).textContent||"",
    on:!!(r.querySelector('[data-aisk-f="on"]')||{}).checked,
    raw:(r.querySelector(".ai-sk-raw")||{}).textContent||""
  })); };`;

  try {
    /* ---------- A. App：没有上传任何 skill.md 时仍可成稿 ---------- */
    await waitFor('typeof cmOpenPublishForm === "function"', 15000);
    await ev(`localStorage.setItem("mama_app_session", JSON.stringify({phone:"13800000001",nickname:"QA妈妈",level:"普通用户"}));
      localStorage.removeItem("mama_ai_config"); localStorage.removeItem("mama_llm_config");
      location.reload(); return 1;`);
    await sleep(1200);
    await waitFor('typeof cmOpenPublishForm === "function"', 15000);
    await ev(`cmOpenPublishForm("note"); $("#cmAiWOpen").click(); return 1;`);
    await sleep(400);

    const empty = await ev(`const sel=$("#cmAiWSkill"); return {exists:!!sel, disabled:!!sel&&sel.disabled,
      opts:sel?[...sel.options].map(o=>o.textContent.trim()):[],
      desc:($("#cmAiWSkillDesc")||{}).textContent||"",
      label:($("#cmAiW .cm-ai-skill label")||{}).textContent||"",
      n:aiWriterSkills().length};`);
    ok("无技能时下拉存在但禁用", empty.exists && empty.disabled, "disabled=" + empty.disabled);
    ok("无技能时不预置任何内置技能", empty.n === 0 && empty.opts.length === 1, empty.opts.join("/"));
    ok("空态提示引导上传 skill.md", /上传并启用 skill\.md/.test(empty.desc), empty.desc);
    ok("技能区标注来源为上传的 skill.md", /skill\.md/.test(empty.label), empty.label);

    /* 无技能时仍可生成：system 不应出现「本次技能」 */
    await ev(`localStorage.setItem("mama_llm_config", JSON.stringify({model:"deepseek",api:"https://api.deepseek.com",
        path:"/v1/chat/completions",key:"sk-qa-fake",ver:"deepseek-chat",temp:0.7,maxTok:512,timeout:30,ctx:0,retry:0,real:true}));
      aiApplyConfig(JSON.parse(localStorage.getItem("mama_llm_config")));
      const BS = String.fromCharCode(10);
      window.__qaFetch = window.fetch; window.__qaCap = null;
      window.fetch = async (url, opt)=>{
        if(String(url).indexOf("/v1/chat/completions") >= 0){
          window.__qaCap = JSON.parse(opt.body);
          return new Response(JSON.stringify({model:"deepseek-chat",
            choices:[{message:{content:[ "标题：无技能也能写","标签：夜奶","正文：","这是无技能生成的正文" ].join(BS)}}],
            usage:{total_tokens:80}}), {status:200, headers:{"Content-Type":"application/json"}});
        }
        return window.__qaFetch(url, opt);
      };
      $("#cmAiWTopic").value="断夜奶"; $("#cmAiWGo").click(); return 1;`);
    const noSkillDone = await waitFor('$("#cmAiWGo").textContent.trim()==="重新生成"', 15000);
    const noSkillCap = await ev(`const c=window.__qaCap||{}, m=c.messages||[];
      const r={sys:(m[0]||{}).content||"", user:(m[1]||{}).content||"", title:(($("#cmAiWOut b")||{}).textContent||"")};
      window.fetch=window.__qaFetch; localStorage.removeItem("mama_llm_config"); aiApplyConfig(null); return r;`);
    ok("无技能时生成流程跑完", noSkillDone, noSkillCap.title);
    ok("无技能时 system 不注入技能段", !/本次技能/.test(noSkillCap.sys), noSkillCap.sys.slice(0, 30));
    ok("无技能时 user 仍带话题", /断夜奶/.test(noSkillCap.user));

    /* 旧版本内置的 5 项示例技能若残留在配置里，不能回流到 App */
    const migratedApp = await ev(`const bak = aiSceneData;
      aiSceneData = { writer:{ skills:[
        {id:"draft",name:"一键成稿",prompt:"旧内置",on:true},
        {id:"polish",name:"润色优化",prompt:"旧内置",on:true},
        {id:"expand",name:"扩写充实",prompt:"旧内置",on:true},
        {id:"shorten",name:"精简凝练",prompt:"旧内置",on:true},
        {id:"title",name:"标题与标签",prompt:"旧内置",on:true} ]} };
      const n = aiWriterSkills().length;
      aiSceneData = bak; return n;`);
    ok("旧内置示例技能不会回流到 App 下拉", migratedApp === 0, "n=" + migratedApp);

    /* ---------- B. 后台：上传 skill.md ---------- */
    await ev(`localStorage.setItem("mama_op_session", JSON.stringify({login_name:"admin",name:"超级管理员",role:"超级管理员"}));
      location.href="http://127.0.0.1:8787/admin.html"; return 1;`);
    await sleep(1800);
    await waitFor('typeof renderPages === "function"', 15000);
    await ev(`state.page="settings"; state.setTab="ai"; state.ai.scene="writer"; renderMenu(); renderPages(); renderCrumb(); return 1;`);
    await sleep(400);
    await ev(HELPERS);

    const mig = await ev(`return aiSkillMigrate([
      {id:"draft",name:"一键成稿",prompt:"旧内置",on:true},
      {id:"polish",name:"润色优化",prompt:"旧内置",on:true},
      {id:"sk1",name:"我的技能",file:"我的.md",prompt:"自己写的",on:true}
    ]).map(x=>x.name);`);
    ok("后台恢复配置时自动丢弃旧内置示例", mig.length === 1 && mig[0] === "我的技能", mig.join("/"));

    const page = await ev(`return {has:!!$("#aiWriterSkills"), drop:!!$("#aiSkDrop"), file:!!$("#aiSkillFile"),
      rows:document.querySelectorAll("#aiWriterSkills [data-aisk-row]").length,
      empty:!!document.querySelector("#aiWriterSkills .ai-sk-empty"),
      title:(($("#aiWriterSkills .ai-sk-h")||{}).textContent||"").trim(),
      tip:(($("#aiWriterSkills .ai-sk-tip")||{}).textContent||"").trim(),
      fmt:(($("#aiWriterSkills .ai-sk-fmt")||{}).textContent||"").trim(),
      addBtn:!!document.querySelector('#aiWriterSkills [data-aisk="add"]'),
      nameInput:!!document.querySelector('#aiWriterSkills [data-aisk-f="name"]')};`);
    ok("写作页有上传式技能配置区", page.has && page.drop && page.file);
    ok("初始 0 项技能且显示空态", page.rows === 0 && page.empty, "rows=" + page.rows);
    ok("已彻底移除逐字段表单", !page.addBtn && !page.nameInput);
    ok("标注仅 AI 写作拥有", /仅 AI 写作拥有/.test(page.title), page.title);
    ok("说明技能来自自己上传的 skill.md", /自己写好的.*skill\.md|skill\.md 决定/.test(page.tip), page.tip.slice(0, 40));
    ok("给出 frontmatter 格式说明", /name:/.test(page.fmt) && /description:/.test(page.fmt) && /---/.test(page.fmt));

    /* 其它场景不应出现技能区 */
    const guide = await ev(`document.querySelector('.ai-side .ai-sub[data-asc="guide"]').click();
      return !!$("#aiWriterSkills");`);
    ok("AI 导购页没有技能配置区", guide === false);
    const baby = await ev(`document.querySelector('.ai-side .ai-sub[data-asc="baby"]').click();
      return !!$("#aiWriterSkills");`);
    ok("AI 育儿页也没有技能配置区", baby === false);
    await ev(`document.querySelector('.ai-side .ai-sub[data-asc="writer"]').click(); return 1;`);
    await sleep(300);
    await ev(HELPERS);

    /* 上传 1：标准 frontmatter */
    const MD1 = ["---", "name: QA 成稿", "description: QA 用的成稿技能", "---", "",
      "请按 QA 规则写：先说宝宝月龄，再给三条可执行要点，不要写成提纲。"].join("\n");
    await ev(`window.__qaPick([{t:${JSON.stringify(MD1)},n:"QA-成稿.md"}]); return 1;`);
    await waitFor('document.querySelectorAll("#aiWriterSkills [data-aisk-row]").length===1', 12000);
    const one = await ev(`return window.__qaRows();`);
    ok("上传 skill.md 后新增 1 项技能", one.length === 1, JSON.stringify(one.map(x=>x.name)));
    ok("解析 frontmatter 的 name / description", one[0].name === "QA 成稿" && /QA 用的成稿技能/.test(one[0].desc), one[0].name + " / " + one[0].desc);
    ok("列表显示上传的文件名", /QA-成稿\.md/.test(one[0].file), one[0].file);
    ok("frontmatter 之后的正文成为技能要求", /三条可执行要点/.test(one[0].raw), one[0].raw.slice(0, 40));
    ok("新技能默认启用", one[0].on === true);

    /* 查看原文可展开 */
    const viewed = await ev(`const b=document.querySelector('#aiWriterSkills [data-aisk="view"]');
      const pre=document.querySelector("#aiWriterSkills .ai-sk-raw");
      const before=pre.hidden; b.click(); const after=pre.hidden; return {before,after};`);
    ok("查看原文可展开/收起", viewed.before === true && viewed.after === false, JSON.stringify(viewed));

    /* 上传 2：纯 Markdown（无 frontmatter），首个 # 作技能名 */
    const MD2 = ["# QA 润色", "", "逐句润色已有文字，保留原意与事实，删掉空话套话。", "不要另起炉灶换主题。"].join("\n");
    await ev(`window.__qaPick([{t:${JSON.stringify(MD2)},n:"QA-润色.md"}]); return 1;`);
    await waitFor('document.querySelectorAll("#aiWriterSkills [data-aisk-row]").length===2', 12000);
    const two = await ev(`return window.__qaRows();`);
    ok("普通 Markdown 也能上传", two.length === 2, two.map(x=>x.name).join("/"));
    ok("纯 Markdown 用首个 # 标题作技能名", two[1].name === "QA 润色", two[1].name);
    ok("纯 Markdown 全文作技能要求", /逐句润色/.test(two[1].raw));

    /* 核心回归：一次选多个「文件名都叫 SKILL.md、内容不同」的技能，必须全部保留 */
    const SK = [1,2,3].map(i => ["---", "name: QA 技能" + i, "description: 第 " + i + " 个自带技能", "---", "",
      "这是第 " + i + " 个技能的要求，正文互不相同。"].join("\n"));
    await ev(`window.__qaPick(${JSON.stringify(SK.map(t=>({t,n:"SKILL.md"})))}); return 1;`);
    await waitFor('window.__qaRows().length===5', 15000);
    const multi = await ev(`return window.__qaRows();`);
    ok("一次上传 3 个同名 SKILL.md 全部保留（共 5 项）", multi.length === 5, "rows=" + multi.length);
    ok("同名文件的技能各自独立解析", /QA 技能1/.test(multi[2].name) && /QA 技能2/.test(multi[3].name) && /QA 技能3/.test(multi[4].name), multi.map(x=>x.name).join("/"));
    ok("列表保留原始文件名 SKILL.md", multi.slice(2).every(x=>/SKILL\.md/.test(x.file)), multi.map(x=>x.file).join("/"));
    ok("同名文件内容互不相同、未被互相覆盖", new Set(multi.slice(2).map(x=>x.raw)).size === 3);

    /* 文件名与技能名都相同但内容不同 → 追加（重名自动加序号），不再替换掉原技能 */
    const MD1B = ["---", "name: QA 成稿", "description: 另一版说明", "---", "", "这是另一个版本的要求：只输出一段话。"].join("\n");
    await ev(`window.__qaPick([{t:${JSON.stringify(MD1B)},n:"QA-成稿.md"}]); return 1;`);
    await waitFor('window.__qaRows().length===6', 12000);
    const appended = await ev(`return window.__qaRows();`);
    ok("同名 skill.md 内容不同时追加而非替换", appended.length === 6, "rows=" + appended.length);
    ok("重名技能自动加序号便于区分", /QA 成稿 2/.test(appended[5].name), appended[5].name);
    ok("原有同名技能保持不变", /三条可执行要点/.test(appended[0].raw), appended[0].raw.slice(0, 30));

    /* 内容完全相同的同一份文件重复上传 → 跳过，不堆叠 */
    await ev(`window.__qaPick([{t:${JSON.stringify(MD1B)},n:"QA-成稿.md"}]); return 1;`);
    await sleep(700);
    const dupRows = await ev(`return window.__qaRows();`);
    ok("内容完全相同的文件会被跳过", dupRows.length === 6, "rows=" + dupRows.length);

    /* 停用 / 启用 */
    const toggled = await ev(`const rows=[...document.querySelectorAll("#aiWriterSkills [data-aisk-row]")];
      const cb=rows[1].querySelector('[data-aisk-f="on"]'); cb.checked=false; cb.dispatchEvent(new Event("change",{bubbles:true}));
      return {n:rows.length, cnt:(($("#aiSkOnCnt")||{}).textContent||"").trim(), off:rows[1].classList.contains("off")};`);
    ok("停用技能后启用计数减 1", Number(toggled.cnt) === toggled.n - 1 && toggled.off, "cnt=" + toggled.cnt + "/" + toggled.n);

    /* 替换某一项：只替换该项，不新增 */
    await ev(`document.querySelector('#aiWriterSkills [data-aisk="replace"][data-aisk-i="0"]').click(); return 1;`);
    const repMode = await ev(`return aiSkillReplaceIdx;`);
    ok("点替换会进入单项替换模式", repMode === 0, String(repMode));
    const MD3 = ["---", "name: QA 清单", "description: 只写清单", "---", "", "只输出 3 条清单，每条一行。"].join("\n");
    await ev(`window.__qaPick([{t:${JSON.stringify(MD3)},n:"QA-清单.md"}]); return 1;`);
    await waitFor('/QA 清单/.test((document.querySelector("#aiWriterSkills .ai-sk-meta b")||{}).textContent||"")', 12000);
    const afterRep = await ev(`return window.__qaRows();`);
    ok("替换只改指定项、总数不变", afterRep.length === 6 && afterRep[0].name === "QA 清单", afterRep.map(x=>x.name).join("/"));
    ok("替换后另一项保持停用", afterRep[1].on === false, "on=" + afterRep[1].on);

    /* 删除 / 清空 */
    await ev(`document.querySelector('#aiWriterSkills [data-aisk="del"][data-aisk-i="1"]').click(); return 1;`);
    await sleep(250);
    const afterDel = await ev(`return window.__qaRows();`);
    ok("删除技能后总数减 1", afterDel.length === 5 && afterDel[0].name === "QA 清单", afterDel.map(x=>x.name).join("/"));

    /* 旧上限 6 已放开：一次传 8 个技能（文件名都叫 SKILL.md），必须全部保留 */
    await ev(`document.querySelector('#aiWriterSkills [data-aisk="clear"]').click(); return 1;`);
    await sleep(250);
    const BATCH = Array.from({length:8}, (_,k)=>["---","name: QA 批量"+(k+1),"description: 批量技能 "+(k+1),"---","",
      "这是批量技能 "+(k+1)+" 的要求，正文互不相同。"].join("\n"));
    await ev(`window.__qaPick(${JSON.stringify(BATCH.map(t=>({t,n:"SKILL.md"})))}); return 1;`);
    await waitFor('window.__qaRows().length===8', 15000);
    await sleep(400);
    const batch = await ev(`return window.__qaRows();`);
    ok("一次上传 8 个同名 SKILL.md 全部保留", batch.length === 8, "rows=" + batch.length);
    ok("8 个技能内容各不相同、无互相覆盖", new Set(batch.map(x=>x.raw)).size === 8);
    const maxN = await ev(`return AI_WRITER_SKILL_MAX;`);
    ok("旧版 6 项上限已放开到 20", maxN === 20, "max=" + maxN);
    const ui = await ev(`return {title:(($("#aiWriterSkills .ai-sk-h")||{}).textContent||""),
      drop:(($("#aiWriterSkills .ai-sk-drop .tx")||{}).textContent||""),
      fmt:(($("#aiWriterSkills .ai-sk-fmt")||{}).textContent||"")};`);
    ok("界面标注可上传多个与最多 20 项", /可上传多个/.test(ui.title) && /最多 20 项/.test(ui.title) && /一次可选多个/.test(ui.drop), ui.title.trim().slice(0, 50));
    ok("格式说明改为同名文件分别保留", /分别保留/.test(ui.fmt) && !/再次上传会替换/.test(ui.fmt), ui.fmt.slice(-45));

    /* 清空后重新上传两份，一份停用，保存 */
    await ev(`document.querySelector('#aiWriterSkills [data-aisk="clear"]').click(); return 1;`);
    await sleep(250);
    const cleared = await ev(`return {rows:window.__qaRows().length, empty:!!document.querySelector("#aiWriterSkills .ai-sk-empty")};`);
    ok("清空全部后回到 0 项与空态", cleared.rows === 0 && cleared.empty, JSON.stringify(cleared));

    const MDF = ["---", "name: 用户成稿技能", "description: 我自己写的成稿技能", "---", "",
      "先写宝宝月龄和使用场景，再按背景、具体做法、真实效果展开，最后给一句能马上照做的建议。"].join("\n");
    const MDP = ["---", "name: 用户润色技能", "description: 我自己写的润色技能", "---", "",
      "在已有正文上逐句润色，保留原意与事实。"].join("\n");
    await ev(`window.__qaPick([{t:${JSON.stringify(MDF)},n:"我的成稿.md"},{t:${JSON.stringify(MDP)},n:"我的润色.md"}]); return 1;`);
    await waitFor('window.__qaRows().length===2', 12000);
    await ev(`const cb=[...document.querySelectorAll("#aiWriterSkills [data-aisk-row]")][1].querySelector('[data-aisk-f="on"]');
      cb.checked=false; cb.dispatchEvent(new Event("change",{bubbles:true})); return 1;`);

    const saved = await ev(`document.querySelector('#settingsBody [data-aop="save"]').click();
      await new Promise(r=>setTimeout(r,300));
      let p=null; try{p=JSON.parse(localStorage.getItem("mama_ai_config")||"null");}catch(_){}
      const w=(p&&p.data&&p.data.writer)||{}, s=Array.isArray(w.skills)?w.skills:[];
      return {total:s.length, first:s[0]||{}, off:s.filter(x=>x.on===false).map(x=>x.name),
        guideSkills:(p&&p.data&&p.data.guide)?p.data.guide.skills:undefined,
        report:(($("#aiResult")||{}).textContent||"")};`);
    ok("保存后技能写入配置包", saved.total === 2, "total=" + saved.total);
    ok("保存项含原始 skill.md 全文与文件名", /我的成稿\.md/.test(saved.first.file) && /真实效果/.test(saved.first.raw || ""), saved.first.file);
    ok("停用状态保存为 on=false", saved.off.length === 1 && /用户润色技能/.test(saved.off[0]), saved.off.join("/"));
    ok("其它场景配置不含 skills 字段", saved.guideSkills === undefined);
    ok("保存校验通过且含技能项", /配置已保存/.test(saved.report) && /技能配置/.test(saved.report), saved.report.slice(0, 30));

    /* 服务端落盘备份 */
    await sleep(500);
    const files = fs.existsSync(path.join(ROOT, 'skills')) ? fs.readdirSync(path.join(ROOT, 'skills')) : [];
    ok("上传的 skill.md 备份到服务端 skills/", files.some(f => /QA|我的/.test(f)), files.slice(0, 3).join("/"));

    /* ---------- C. 回 App：只列已启用技能，技能正文注入 system ---------- */
    await ev(`location.href="http://127.0.0.1:8787/index.html"; return 1;`);
    await sleep(1600);
    await waitFor('typeof cmOpenPublishForm === "function"', 15000);
    await sleep(300);
    const app = await ev(`cmOpenPublishForm("article"); $("#cmAiWOpen").click();
      const sel=$("#cmAiWSkill"); return {disabled:sel.disabled, opts:[...sel.options].map(o=>o.textContent.trim()),
        desc:($("#cmAiWSkillDesc")||{}).textContent||"", names:aiWriterSkills().map(s=>s.name)};`);
    ok("App 下拉只列已启用技能", app.opts.length === 1 && /用户成稿技能/.test(app.opts[0]), app.opts.join("/"));
    ok("停用技能不出现在下拉", !app.opts.join("/").includes("用户润色技能"));
    ok("下拉启用且显示技能说明", !app.disabled && /我自己写的成稿技能/.test(app.desc), app.desc);

    await ev(`localStorage.setItem("mama_llm_config", JSON.stringify({model:"deepseek",api:"https://api.deepseek.com",
        path:"/v1/chat/completions",key:"sk-qa-fake",ver:"deepseek-chat",temp:0.7,maxTok:512,timeout:30,ctx:0,retry:0,real:true}));
      aiApplyConfig(JSON.parse(localStorage.getItem("mama_llm_config")));
      const BS = String.fromCharCode(10);
      window.__qaFetch = window.fetch; window.__qaCap = null;
      window.fetch = async (url, opt)=>{
        if(String(url).indexOf("/v1/chat/completions") >= 0){
          window.__qaCap = JSON.parse(opt.body);
          return new Response(JSON.stringify({model:"deepseek-chat",
            choices:[{message:{content:[ "标题：带技能的稿子","标签：夜奶","正文：","这是带技能生成的正文" ].join(BS)}}],
            usage:{total_tokens:100}}), {status:200, headers:{"Content-Type":"application/json"}});
        }
        return window.__qaFetch(url, opt);
      };
      $("#cmPubTa").value = "我原来写的正文：宝宝夜里总醒，试了很多办法。";
      $("#cmAiWTopic").value = "断夜奶"; $("#cmAiWGo").click(); return 1;`);
    const done = await waitFor('$("#cmAiWGo").textContent.trim()==="重新生成"', 15000);
    const cap = await ev(`const c=window.__qaCap||{}, m=c.messages||[];
      const r={sys:(m[0]||{}).content||"", user:(m[1]||{}).content||"",
        skillTag:(($("#cmAiWOut .o-skill")||{}).textContent||"")};
      window.fetch=window.__qaFetch; localStorage.removeItem("mama_llm_config"); aiApplyConfig(null); return r;`);
    ok("带上传技能生成流程跑完", done);
    ok("system 注入上传技能的正文要求", /用户成稿技能/.test(cap.sys) && /真实效果/.test(cap.sys), cap.sys.slice(0, 40));
    ok("user 带上编辑器已有正文", /已有正文/.test(cap.user) && /我原来写的正文/.test(cap.user));
    ok("结果预览标注所用技能", /用户成稿技能/.test(cap.skillTag), cap.skillTag);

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
    /* 清理测试上传到服务端 skills/ 的备份文件，保留用户自己放的文件 */
    try {
      const dir = path.join(ROOT, 'skills');
      if (fs.existsSync(dir)) fs.readdirSync(dir).filter(f => /^(QA-|我的|用户|probe|SKILL)/.test(f))
        .forEach(f => { try { fs.unlinkSync(path.join(dir, f)); } catch (_) {} });
    } catch (_) {}
  }
  const pass = R.filter(x => x.pass).length;
  R.forEach(x => console.log((x.pass ? "PASS " : "FAIL ") + x.name + (x.extra ? "  → " + x.extra : "")));
  console.log(`\n${pass}/${R.length} passed`);
  process.exit(pass === R.length ? 0 : 1);
})();
