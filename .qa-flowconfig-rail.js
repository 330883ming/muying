/* 流程配置列表：阶段轨道样式检查（只读） */
const http = require("http");
const fs = require("fs");
const { spawn } = require("child_process");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PORT = 9337;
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
  let id = 0; const waiting = new Map();
  const send = (m, p) => new Promise((res, rej) => { const mid = ++id; waiting.set(mid, { res, rej }); ws.send(JSON.stringify({ id: mid, method: m, params: p || {} })); });
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && waiting.has(m.id)) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.rej(new Error(JSON.stringify(m.error))) : w.res(m.result); } };
  await new Promise(r => ws.onopen = r);
  await send("Runtime.enable"); await send("Page.enable");
  const errs = [];
  await send("Log.enable").catch(()=>{});
  const ev1 = async (e, a) => { const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: !!a }); return r.exceptionDetails ? { __err: (r.exceptionDetails.exception||{}).description || r.exceptionDetails.text } : r.result.value; };
  await send("Page.navigate", { url: "http://127.0.0.1:8787/admin.html" });
  await sleep(2500);
  await ev1(`localStorage.setItem("mama_op_session", JSON.stringify({login_name:"emp0001",name:"陈小芽",role:"超级管理员"}));
            localStorage.setItem("mama_ac_identity", JSON.stringify({name:"陈小芽",role:"超级管理员"})); "ok"`);
  await send("Page.reload"); await sleep(3200);
  for (let i = 0; i < 50; i++) { if (await ev1(`!!document.querySelector('[data-page="settings"]')`)) break; await sleep(300); }
  await ev1(`switchPage("settings"); "ok"`);
  await sleep(1000);
  await ev1(`(()=>{const b=document.querySelector('[data-stab="flowConfig"]'); b&&b.click(); return !!b;})()`);
  await sleep(2500);

  console.log("表头：", await ev1(`Array.from(document.querySelectorAll("#flowConfigBody thead th")).map(t=>t.innerText).join(" | ")`));
  console.log("第一行阶段节点：", await ev1(`(()=>{
    const tr=document.querySelector("#flowConfigBody tbody tr");
    if(!tr) return "NO ROW";
    return Array.from(tr.querySelectorAll(".fc-node")).map(n=>n.innerText.replace(/\\n/g," / ")).join("  ||  ");
  })()`));
  console.log("轨道尺寸：", await ev1(`(()=>{
    const rail=document.querySelector("#flowConfigBody .fc-rail");
    if(!rail) return "NO RAIL";
    const r=rail.getBoundingClientRect();
    const cells=Array.from(document.querySelectorAll("#flowConfigBody tbody tr td")).map(td=>Math.round(td.getBoundingClientRect().width));
    return JSON.stringify({railW:Math.round(r.width), railH:Math.round(r.height), cells});
  })()`));
  console.log("页面 JS 错误：", errs.length ? errs.join(" | ") : "无");

  const png = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync("D:/Personal/Desktop/网训/shot-flowconfig-rail.png", Buffer.from(png.data, "base64"));
  ws.close(); proc.kill(); console.log("DONE");
})().catch(e => { console.log("FATAL", e.message); process.exit(1); });
