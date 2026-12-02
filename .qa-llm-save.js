/* 保存模型配置：正常落库 / 服务不可达 两种提示 */
const http = require("http");
const fs = require("fs");
const { spawn } = require("child_process");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PORT = 9351;
function jget(p) {
  return new Promise((res, rej) => {
    const req = http.request({ host: "127.0.0.1", port: PORT, path: p }, r => {
      let d = ""; r.on("data", c => d += c); r.on("end", () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } });
    });
    req.on("error", rej); req.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const prof = "C:\\Users\\mingzhenxing\\AppData\\Local\\Temp\\wb-cdp-" + Date.now();
  const proc = spawn(EDGE, ["--headless=new", "--remote-debugging-port=" + PORT, "--user-data-dir=" + prof,
    "--window-size=1440,1100", "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
  let ver = null;
  for (let i = 0; i < 40 && !ver; i++) { try { ver = await jget("/json/version"); } catch (_) { await sleep(250); } }
  const list = await jget("/json/list");
  const tab = (list || []).find(t => t.type === "page");
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  let id = 0; const waiting = new Map(); const errs = [];
  const send = (m, p) => new Promise((res, rej) => { const mid = ++id; waiting.set(mid, { res, rej }); ws.send(JSON.stringify({ id: mid, method: m, params: p || {} })); });
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && waiting.has(m.id)) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.rej(new Error(JSON.stringify(m.error))) : w.res(m.result); }
    if (m.method === "Runtime.exceptionThrown") errs.push((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text);
  };
  await new Promise(r => ws.onopen = r);
  await send("Runtime.enable"); await send("Page.enable");
  const ev1 = async (e, a) => { const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: !!a }); return r.exceptionDetails ? { __err: (r.exceptionDetails.exception || {}).description || r.exceptionDetails.text } : r.result.value; };
  const shot = async (name) => { const p = await send("Page.captureScreenshot", { format: "png" }); fs.writeFileSync("D:/Personal/Desktop/网训/" + name, Buffer.from(p.data, "base64")); };

  await send("Page.navigate", { url: "http://127.0.0.1:8787/admin.html" });
  await sleep(2500);
  await ev1(`localStorage.setItem("mama_op_session", JSON.stringify({login_name:"emp0001",name:"陈小芽",role:"超级管理员"}));
            localStorage.setItem("mama_ac_identity", JSON.stringify({name:"陈小芽",role:"超级管理员"})); "ok"`);
  await send("Page.reload"); await sleep(3200);
  for (let i = 0; i < 50; i++) { if (await ev1(`!!document.querySelector('[data-page="settings"]')`)) break; await sleep(300); }
  await ev1(`switchPage("settings"); "ok"`);
  await sleep(1200);
  await ev1(`(()=>{const b=document.querySelector('[data-stab="llm"]'); b&&b.click(); return !!b;})()`);
  await sleep(1500);
  console.log("模型槽位：", await ev1(`state.llm.model`));

  const readReport = `(()=>{const r=document.getElementById("lcResult");
    return JSON.stringify({head:(r.querySelector(".lc-sum")||{}).innerText||"",
      net:(r.querySelector(".lc-net")||{}).innerText||"",
      cls:r.className});})()`;

  /* 场景 1：服务在线，正常保存 */
  await ev1(`document.querySelector('[data-lop="save"]').click(); "ok"`);
  await sleep(2500);
  console.log("① 正常保存 →", await ev1(readReport));
  console.log("① toast:", await ev1(`(document.querySelector(".toast,.toast-wrap")||{}).innerText||"无"`));
  await ev1(`document.getElementById("lcResult").scrollIntoView({block:"center"}); "ok"`);
  await sleep(600);
  await shot("shot-llm-save-ok.png");

  /* 场景 2：模拟服务不可达（只让模型写库这个请求失败） */
  await sleep(2600);
  await ev1(`(()=>{const of=window.fetch;
    window.fetch=function(u,o){ if(String(u).indexOf("/db/ai/model/save")>=0) return Promise.reject(new TypeError("Failed to fetch"));
      return of.apply(this,arguments); }; return "stubbed";})()`);
  await ev1(`document.querySelector('[data-lop="save"]').click(); "ok"`);
  await sleep(2500);
  console.log("② 写库失败 →", await ev1(readReport));
  console.log("② toast:", await ev1(`Array.from(document.querySelectorAll(".toast,.toast-wrap")).map(x=>x.innerText.replace(/\\s+/g," ").trim()).join(" | ")||"无"`));
  await ev1(`document.getElementById("lcResult").scrollIntoView({block:"center"}); "ok"`);
  await sleep(600);
  await shot("shot-llm-save-fail.png");

  console.log("页面 JS 错误：", errs.length ? errs.join(" | ") : "无");
  ws.close(); proc.kill(); console.log("DONE");
})().catch(e => { console.log("FATAL", e.message); process.exit(1); });
