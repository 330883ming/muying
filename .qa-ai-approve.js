/* AI 配置 → AI 审批：场景入口、表单字段、信息卡、保存落库 */
const http = require("http");
const fs = require("fs");
const { spawn } = require("child_process");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PORT = 9357;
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
  await ev1(`switchPage("settings"); "ok"`);
  await sleep(900);
  await ev1(`(()=>{const b=document.querySelector('[data-stab="ai"]'); b&&b.click(); return !!b;})()`);
  await sleep(1200);
  console.log("AI 能力列表：", await ev1(`Array.from(document.querySelectorAll(".ai-side .ai-sub")).map(b=>b.innerText.trim()).join(" | ")`));
  await ev1(`(()=>{const b=document.querySelector('[data-asc="approve"]'); b&&b.click(); return !!b;})()`);
  await sleep(1500);
  console.log("标题：", await ev1(`(document.querySelector(".ai-main .lc-head h3")||{}).innerText||"无"`));
  console.log("副标题：", await ev1(`(document.querySelector(".ai-main .lc-head p")||{}).innerText||"无"`));
  console.log("字段标签：", await ev1(`Array.from(document.querySelectorAll(".ai-main .lc-item > label")).map(l=>l.innerText.replace(/\\s+/g,"")).join(" | ")`));
  console.log("判定依据卡：", await ev1(`(document.getElementById("aiApproveInfo")||{}).innerText ? (document.getElementById("aiApproveInfo").innerText.replace(/\\s+/g," ").slice(0,160)) : "无"`));
  console.log("规则计数：", await ev1(`(document.getElementById("aiApRuleCnt")||{}).textContent||"无"`));
  await sleep(1200);
  console.log("规则计数(1.2s后)：", await ev1(`(document.getElementById("aiApRuleCnt")||{}).textContent||"无"`));
  console.log("开场白是否存在：", await ev1(`!!document.getElementById("aiGreeting")`));

  /* 点保存，验证能写进 t_ai_config */
  await ev1(`document.querySelector('[data-aop="save"]').click(); "ok"`);
  await sleep(3000);
  console.log("保存结果：", await ev1(`(document.getElementById("aiResult")||{}).innerText ? document.getElementById("aiResult").innerText.replace(/\\s+/g," ").slice(0,160) : "无"`));
  console.log("toast：", await ev1(`Array.from(document.querySelectorAll(".toast,.toast-wrap")).map(x=>x.innerText.replace(/\\s+/g," ").trim()).join(" | ")||"无"`));

  await ev1(`document.getElementById("aiApproveInfo").scrollIntoView({block:"center"}); "ok"`);
  await sleep(500);
  const png = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync("D:/Personal/Desktop/网训/shot-ai-approve.png", Buffer.from(png.data, "base64"));
  console.log("页面 JS 错误：", errs.length ? errs.join(" | ") : "无");
  ws.close(); proc.kill(); console.log("DONE");
})().catch(e => { console.log("FATAL", e.message); process.exit(1); });
