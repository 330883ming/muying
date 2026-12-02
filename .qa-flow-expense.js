/* 报销申请表单：申请人/部门字段 + 部门联动流程 */
const http = require("http");
const fs = require("fs");
const { spawn } = require("child_process");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PORT = 9335;
function jget(path) {
  return new Promise((res, rej) => {
    const req = http.request({ host: "127.0.0.1", port: PORT, path }, r => {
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
  const send = (method, params) => new Promise((res, rej) => {
    const mid = ++id; waiting.set(mid, { res, rej });
    ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
  });
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && waiting.has(m.id)) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.rej(new Error(JSON.stringify(m.error))) : w.res(m.result); }
  };
  await new Promise(r => ws.onopen = r);
  await send("Runtime.enable"); await send("Page.enable");
  const ev1 = async (expr, awaitPromise) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: !!awaitPromise });
    if (r.exceptionDetails) return { __err: (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text };
    return r.result.value;
  };
  const waitFor = async (expr, ms) => {
    const t0 = Date.now();
    while (Date.now() - t0 < (ms || 15000)) { if (await ev1(expr)) return true; await sleep(250); }
    return false;
  };
  await send("Page.navigate", { url: "http://127.0.0.1:8787/admin.html" });
  await sleep(2500);
  await ev1(`localStorage.setItem("mama_op_session", JSON.stringify({login_name:"emp0004",name:"张悦",role:"客服专员"}));
            localStorage.setItem("mama_ac_identity", JSON.stringify({name:"张悦",role:"客服专员"})); "ok"`);
  await send("Page.reload");
  await sleep(3000);
  await waitFor(`!!document.querySelector('[data-page="flowExpense"]')`, 20000);
  await ev1(`switchPage("flowExpense"); "ok"`);
  await sleep(1500);
  await ev1(`(()=>{const p=document.querySelector('[data-page="flowExpense"]'); return 1;})()`);
  const opened = await ev1(`(()=>{const b=Array.from(document.querySelectorAll('[data-flowop="add"]')).find(x=>x.offsetParent!==null);
    if(!b) return "no-btn"; b.click(); return "clicked";})()`);
  console.log("打开报销表单：", opened);
  await waitFor(`!!document.getElementById("ffDept")`, 8000);
  await sleep(1200);
  console.log("字段与部门：", await ev1(`(()=>{
    const box=document.getElementById("ffRouteBox");
    return JSON.stringify({
      labels:Array.from(document.querySelectorAll("#flowFormBody .f-item label")).map(x=>x.innerText.trim()),
      name:(document.getElementById("ffApplyName")||{}).value,
      dept:(document.getElementById("ffDept")||{}).value,
      route: box? box.innerText.replace(/\\s+/g," ").trim() : "NO BOX"
    });})()`));
  const png = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync("D:/Personal/Desktop/网训/shot-flow-expense.png", Buffer.from(png.data, "base64"));
  ws.close(); proc.kill(); console.log("DONE");
})().catch(e => { console.log("FATAL", e.message); process.exit(1); });
