/* 验证：新建出差申请表单里的申请人/部门字段 + 部门切换联动流程展示 */
const http = require("http");
const fs = require("fs");
const { spawn } = require("child_process");

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PORT = 9333;

function jget(path, method) {
  return new Promise((res, rej) => {
    const req = http.request({ host: "127.0.0.1", port: PORT, path, method: method || "GET" }, r => {
      let d = ""; r.on("data", c => d += c); r.on("end", () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } });
    });
    req.on("error", rej); req.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const prof = "C:\\Users\\mingzhenxing\\AppData\\Local\\Temp\\wb-cdp-" + Date.now();
  const proc = spawn(EDGE, [
    "--headless=new", "--remote-debugging-port=" + PORT, "--user-data-dir=" + prof,
    "--window-size=1440,1000", "--no-first-run", "--no-default-browser-check",
    "about:blank"
  ], { stdio: "ignore" });

  let ver = null;
  for (let i = 0; i < 40 && !ver; i++) {
    try { ver = await jget("/json/version"); } catch (_) { await sleep(250); }
  }
  if (!ver) { console.log("EDGE FAILED"); proc.kill(); process.exit(1); }

  const list = await jget("/json/list");
  const tab = (list || []).find(t => t.type === "page");
  if (!tab) { console.log("NO TAB"); proc.kill(); process.exit(1); }
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  let id = 0; const waiting = new Map();
  const send = (method, params) => new Promise((res, rej) => {
    const mid = ++id; waiting.set(mid, { res, rej });
    ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
  });
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && waiting.has(m.id)) {
      const w = waiting.get(m.id); waiting.delete(m.id);
      m.error ? w.rej(new Error(JSON.stringify(m.error))) : w.res(m.result);
    }
  };
  await new Promise(r => ws.onopen = r);
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.navigate", { url: "http://127.0.0.1:8787/admin.html" });
  await sleep(3000);

  const ev1 = async (expr, awaitPromise) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: !!awaitPromise });
    if (r.exceptionDetails) return { __err: (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text };
    return r.result.value;
  };
  const waitFor = async (expr, ms) => {
    const t0 = Date.now();
    while (Date.now() - t0 < (ms || 15000)) {
      if (await ev1(expr)) return true;
      await sleep(250);
    }
    return false;
  };

  await sleep(2500);
  /* 预置登录态（emp0001 陈小芽 / 超级管理员） */
  await ev1(`localStorage.setItem("mama_op_session", JSON.stringify({login_name:"emp0001",name:"陈小芽",role:"超级管理员"}));
            localStorage.setItem("mama_ac_identity", JSON.stringify({name:"陈小芽",role:"超级管理员"})); "ok"`);
  await send("Page.reload");
  await sleep(3000);
  await waitFor(`!!document.querySelector('[data-page="flowTrip"]')`, 20000);

  await ev1(`switchPage("flowTrip"); "ok"`);
  await waitFor(`!!document.querySelector('#flowBody-flowTrip [data-flowop="add"]') || !!document.querySelector('.flow-empty')`, 15000);

  await ev1(`(()=>{const b=document.querySelector('#flowBody-flowTrip [data-flowop="add"]'); if(b){b.click();return 1;} return 0;})()`);
  await sleep(300);
  if (!(await ev1(`!!document.getElementById("ffDept")`))) {
    await ev1(`document.querySelector('[data-flowop="add"]').click(); "ok"`);
  }
  await sleep(1200);

  const shot1 = await ev1(`(()=>{
    const box=document.getElementById("ffRouteBox");
    return JSON.stringify({
      name: (document.getElementById("ffApplyName")||{}).value,
      depts: Array.from((document.getElementById("ffDept")||{options:[]}).options).map(o=>o.value),
      dept: (document.getElementById("ffDept")||{}).value,
      route: box ? box.innerText.replace(/\\s+/g," ").trim() : "NO BOX",
      labels: Array.from(document.querySelectorAll("#flowFormBody .f-item label")).map(x=>x.innerText.trim())
    });
  })()`);
  console.log("STEP1 默认(按本人部门 运营中心)：", shot1);

  /* 切到商品部：该部门同时有 #6 / #3 两条流程，应取最新一条 */
  const shot2 = await ev1(`(async()=>{
    const sel=document.getElementById("ffDept");
    sel.value="商品部"; sel.dispatchEvent(new Event("change",{bubbles:true}));
    await new Promise(r=>setTimeout(r,1600));
    const box=document.getElementById("ffRouteBox");
    return JSON.stringify({dept:sel.value, route:box.innerText.replace(/\\s+/g," ").trim()});
  })()`, true);
  console.log("STEP2 切到商品部：", shot2);

  /* 切到技术部：只有 #6 一条流程 */
  const shot3 = await ev1(`(async()=>{
    const sel=document.getElementById("ffDept");
    sel.value="技术部"; sel.dispatchEvent(new Event("change",{bubbles:true}));
    await new Promise(r=>setTimeout(r,1600));
    const box=document.getElementById("ffRouteBox");
    return JSON.stringify({dept:sel.value, route:box.innerText.replace(/\\s+/g," ").trim()});
  })()`, true);
  console.log("STEP3 切到技术部：", shot3);

  /* 截图留档 */
  const png = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync("D:/Personal/Desktop/网训/shot-flow-applicant.png", Buffer.from(png.data, "base64"));

  ws.close(); proc.kill();
  console.log("DONE");
})().catch(e => { console.log("FATAL", e.message); process.exit(1); });
