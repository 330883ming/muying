/* 端到端：新建出差申请（选部门→按最新流程）→ 提交 → 撤销 → 删除 */
const http = require("http");
const fs = require("fs");
const { spawn } = require("child_process");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PORT = 9334;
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
  const proc = spawn(EDGE, ["--headless=new", "--remote-debugging-port=" + PORT, "--user-data-dir=" + prof,
    "--window-size=1440,1100", "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
  let ver = null;
  for (let i = 0; i < 40 && !ver; i++) { try { ver = await jget("/json/version"); } catch (_) { await sleep(250); } }
  if (!ver) { console.log("EDGE FAILED"); proc.kill(); process.exit(1); }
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
  await ev1(`localStorage.setItem("mama_op_session", JSON.stringify({login_name:"emp0001",name:"陈小芽",role:"超级管理员"}));
            localStorage.setItem("mama_ac_identity", JSON.stringify({name:"陈小芽",role:"超级管理员"})); "ok"`);
  await send("Page.reload");
  await sleep(3000);
  await waitFor(`!!document.querySelector('[data-page="flowTrip"]')`, 20000);
  await ev1(`switchPage("flowTrip"); "ok"`);
  await sleep(1200);
  await waitFor(`!!document.querySelector('[data-flowop="add"]') || !!document.querySelector('#flowBody-flowTrip .flow-empty')`, 15000);

  /* 打开新建表单 */
  await ev1(`(()=>{const b=document.querySelector('[data-flowop="add"]'); b&&b.click(); return 1;})()`);
  await waitFor(`!!document.getElementById("ffDept")`, 8000);
  await sleep(900);

  /* 填表：部门选客服部（3 条命中的流程里取最新 #6） */
  console.log("表单填写：", await ev1(`(()=>{
    const set=(id,v)=>{const el=document.getElementById(id); if(!el) return 0; el.value=v; el.dispatchEvent(new Event("input",{bubbles:true})); return 1;};
    const sel=document.getElementById("ffDept"); sel.value="客服部"; sel.dispatchEvent(new Event("change",{bubbles:true}));
    set("ffTitle","QA-部门流程联动验证");
    set("ffDest","苏州工业园区");
    set("ffBudget","1800");
    set("ffReason","验证申请人部门联动与最新流程匹配");
    const st=document.getElementById("ffStart"), en=document.getElementById("ffEnd");
    st.value="2026-12-05"; st.dispatchEvent(new Event("change",{bubbles:true}));
    en.value="2026-12-07"; en.dispatchEvent(new Event("change",{bubbles:true}));
    return JSON.stringify({dept:sel.value, days:document.getElementById("ffDays").value});
  })()`));
  await sleep(1600);
  console.log("提交前流程块：", await ev1(`document.getElementById("ffRouteBox").innerText.replace(/\\s+/g," ").trim()`));

  await ev1(`document.querySelector("#flowFormMask [data-flowop='save']").click(); "ok"`);
  await sleep(2500);
  console.log("提交后提示：", await ev1(`(document.querySelector('.toast,.toast-wrap')||{}).innerText||"无"`));
  console.log("列表首行：", await ev1(`(()=>{const tr=document.querySelector("#flowBody-flowTrip tbody tr");
    return tr? tr.innerText.replace(/\\s+/g," ").trim() : "无行";})()`));

  /* 只处理本次新建的那张单（按标题定位），避免误动演示数据 */
  const rowId = await ev1(`(()=>{const tr=Array.from(document.querySelectorAll("#flowBody-flowTrip tbody tr"))
      .find(x=>x.innerText.indexOf("QA-部门流程联动验证")>=0);
    return tr? tr.dataset.flowrow : "";})()`);
  console.log("本次新建单据 id：", rowId);
  if (rowId) {
    await ev1(`document.querySelector('#flowBody-flowTrip tbody tr[data-flowrow="${rowId}"] [data-flowop="cancel"]').click(); "ok"`);
    await sleep(600);
    await ev1(`document.getElementById("flowActOk").click(); "ok"`);
    await sleep(2200);
    console.log("撤销后状态：", await ev1(`(()=>{const tr=document.querySelector("#flowBody-flowTrip tbody tr[data-flowrow='${rowId}']");
      return tr? tr.innerText.replace(/\\s+/g," ").trim() : "无行";})()`));
    /* 删除（验证 del → delete 映射） */
    const delBtn = await ev1(`!!document.querySelector('#flowBody-flowTrip tbody tr[data-flowrow="${rowId}"] [data-flowop="del"]')`);
    console.log("有删除按钮：", delBtn);
    if (delBtn) {
      await ev1(`document.querySelector('#flowBody-flowTrip tbody tr[data-flowrow="${rowId}"] [data-flowop="del"]').click(); "ok"`);
      await sleep(600);
      await ev1(`document.getElementById("flowActOk").click(); "ok"`);
      await sleep(2200);
      console.log("删除后是否还在列表：", await ev1(`!!document.querySelector('#flowBody-flowTrip tbody tr[data-flowrow="${rowId}"]')`));
      console.log("删除提示：", await ev1(`(document.querySelector('.toast,.toast-wrap')||{}).innerText||"无"`));
    }
  }
  const png = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync("D:/Personal/Desktop/网训/shot-flow-submit.png", Buffer.from(png.data, "base64"));
  ws.close(); proc.kill(); console.log("DONE");
})().catch(e => { console.log("FATAL", e.message); process.exit(1); });
