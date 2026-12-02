/* 报销单 AI 审批：详情卡、本地预检、落库与列表标记 */
const http = require("http");
const fs = require("fs");
const { spawn } = require("child_process");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PORT = 9359;
const jget = p => new Promise((res, rej) => {
  const r = http.request({ host: "127.0.0.1", port: PORT, path: p }, x => { let d = ""; x.on("data", c => d += c); x.on("end", () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } }); });
  r.on("error", rej); r.end();
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const proc = spawn(EDGE, ["--headless=new", "--remote-debugging-port=" + PORT, "--user-data-dir=C:\\Users\\mingzhenxing\\AppData\\Local\\Temp\\wb-cdp-" + Date.now(), "--window-size=1440,1100", "--no-first-run", "about:blank"], { stdio: "ignore" });
  let ver = null;
  for (let i = 0; i < 40 && !ver; i++) { try { ver = await jget("/json/version"); } catch (_) { await sleep(250); } }
  const tab = (await jget("/json/list")).find(t => t.type === "page");
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  let id = 0; const w = new Map(); const errs = [];
  const send = (m, p) => new Promise((res, rej) => { const mid = ++id; w.set(mid, { res, rej }); ws.send(JSON.stringify({ id: mid, method: m, params: p || {} })); });
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && w.has(m.id)) { const q = w.get(m.id); w.delete(m.id); m.error ? q.rej(new Error(JSON.stringify(m.error))) : q.res(m.result); }
    if (m.method === "Runtime.exceptionThrown") errs.push((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text);
  };
  await new Promise(r => ws.onopen = r);
  await send("Runtime.enable"); await send("Page.enable");
  const ev1 = async e => { const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true }); return r.exceptionDetails ? { __err: (r.exceptionDetails.exception || {}).description } : r.result.value; };
  await send("Page.navigate", { url: "http://127.0.0.1:8787/admin.html" });
  await sleep(2600);
  await ev1(`localStorage.setItem("mama_op_session", JSON.stringify({login_name:"emp0001",name:"陈小芽",role:"超级管理员"})); "ok"`);
  await send("Page.reload"); await sleep(3200);
  for (let i = 0; i < 50; i++) { if (await ev1(`!!document.querySelector('[data-page="settings"]')`)) break; await sleep(300); }
  await ev1(`switchPage("flowExpense"); "ok"`);
  await sleep(2000);
  console.log("页面：", await ev1(`state.page`), "错误：", await ev1(`flowState.err`));
  /* 陈小芽没有自己申请过报销，切到「我收到的」 */
  await ev1(`(()=>{const b=document.querySelector('#flowBody-flowExpense [data-flowop="box"][data-v="inbox"]'); b&&b.click(); return !!b;})()`);
  await sleep(2600);
  console.log("列表行数：", await ev1(`document.querySelectorAll("#flowBody-flowExpense tbody tr").length`));

  /* 本地预检：直接用真实单据跑规则匹配（不调模型） */
  console.log("本地预检(招待单 #3)：", await ev1(`(async()=>{
    const row = flowState.rows.find(r=>Number(r.id)===3) || flowState.rows[0] || null;
    if(!row) return "没有单据";
    const all = ruleEnsure ? await ruleEnsure() : [];
    const rules = all.filter(r=>r.scope==="all"||r.scope===row.category);
    const v = aiApproveLocal(row, rules);
    return JSON.stringify({title:row.title, category:row.category, amount:row.amount, decision:v.decision, score:v.score, hits:v.hits.map(h=>h.rule+"："+h.reason)});
  })()`));

  /* 详情弹窗 → AI 审批 */
  await ev1(`(()=>{const b=document.querySelector('#flowBody-flowExpense [data-flowop="view"]'); b&&b.click(); return !!b;})()`);
  await sleep(1600);
  console.log("详情 AI 区：", await ev1(`(document.getElementById("flowViewAi")||{}).innerText ? document.getElementById("flowViewAi").innerText.replace(/\\s+/g," ").slice(0,120) : "无"`));
  await ev1(`(()=>{const b=document.querySelector('#flowViewAi [data-flowop="ai"]'); b&&b.click(); return !!b;})()`);
  await sleep(12000);
  console.log("审批结论：", await ev1(`(document.getElementById("flowViewAi")||{}).innerText ? document.getElementById("flowViewAi").innerText.replace(/\\s+/g," ").slice(0,320) : "无"`));
  const png = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync("D:/Personal/Desktop/网训/shot-flow-ai-view.png", Buffer.from(png.data, "base64"));

  await ev1(`flowCloseView(); "ok"`);
  await sleep(500);
  await ev1(`flowState.rows=[]; flowLoad(true); "ok"`);
  await sleep(2600);
  console.log("列表 AI 标记：", await ev1(`Array.from(document.querySelectorAll("#flowBody-flowExpense .ai-chip")).map(x=>x.innerText).join(" | ")||"无"`));

  /* 审批弹窗里的 AI 预审（「我收到的」里 #3 待审批） */
  await ev1(`(()=>{const b=document.querySelector('#flowBody-flowExpense [data-flowop="box"][data-v="inbox"]'); b&&b.click(); return !!b;})()`);
  await sleep(2400);
  console.log("收件箱行数：", await ev1(`document.querySelectorAll("#flowBody-flowExpense tbody tr").length`));
  await ev1(`(()=>{const b=document.querySelector('#flowBody-flowExpense [data-flowop="approve"]'); b&&b.click(); return !!b;})()`);
  await sleep(900);
  console.log("AI 区可见：", await ev1(`(()=>{const w=document.getElementById("flowActAiWrap"); return w? w.style.display!=="none" : "无";})()`));
  await ev1(`(()=>{const b=document.getElementById("flowActAiBtn"); b&&b.click(); return !!b;})()`);
  await sleep(12000);
  console.log("审批弹窗结论：", await ev1(`(document.getElementById("flowActAiBox")||{}).innerText ? document.getElementById("flowActAiBox").innerText.replace(/\s+/g," ").slice(0,320) : "无"`));
  console.log("采纳按钮：", await ev1(`!!document.querySelector('#flowActAiBox [data-flowop="aiadopt"]')`));
  await ev1(`(()=>{const b=document.querySelector('#flowActAiBox [data-flowop="aiadopt"]'); b&&b.click(); return !!b;})()`);
  await sleep(600);
  console.log("审批意见已填：", await ev1(`(document.getElementById("flowActRemark")||{}).value||"空"`));
  const png2 = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync("D:/Personal/Desktop/网训/shot-flow-ai-act.png", Buffer.from(png2.data, "base64"));
  await ev1(`flowCloseAct(); "ok"`);
  console.log("页面 JS 错误：", errs.length ? errs.join(" | ") : "无");
  ws.close(); proc.kill(); console.log("DONE");
})().catch(e => { console.log("FATAL", e.message); process.exit(1); });
