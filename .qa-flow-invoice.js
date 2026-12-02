/* 报销单发票附件：上传 → 渲染 → 提交 → 详情查看 */
const http = require("http");
const fs = require("fs");
const { spawn } = require("child_process");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PORT = 9338;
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
  const ev1 = async (e, a) => { const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: !!a }); return r.exceptionDetails ? { __err: (r.exceptionDetails.exception || {}).description || r.exceptionDetails.text } : r.result.value; };
  const waitFor = async (expr, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 15000)) { if (await ev1(expr)) return true; await sleep(250); } return false; };
  await send("Page.navigate", { url: "http://127.0.0.1:8787/admin.html" });
  await sleep(2500);
  await ev1(`localStorage.setItem("mama_op_session", JSON.stringify({login_name:"emp0001",name:"陈小芽",role:"超级管理员"}));
            localStorage.setItem("mama_ac_identity", JSON.stringify({name:"陈小芽",role:"超级管理员"})); "ok"`);
  await send("Page.reload"); await sleep(3200);
  await waitFor(`!!document.querySelector('[data-page="flowExpense"]')`, 20000);
  await ev1(`switchPage("flowExpense"); "ok"`);
  await sleep(1500);
  await ev1(`(()=>{const b=Array.from(document.querySelectorAll('[data-flowop="add"]')).find(x=>x.offsetParent!==null); b&&b.click(); return !!b;})()`);
  await waitFor(`!!document.getElementById("ffInput")`, 8000);
  await sleep(1200);

  console.log("附件块存在：", await ev1(`JSON.stringify({drop:!!document.getElementById("ffDrop"),add:!!document.getElementById("ffAdd"),input:!!document.getElementById("ffInput"),hint:(document.querySelector("#ffDrop .flow-fhint")||{}).innerText})`));

  /* 造一个真实 File 走一遍上传（PNG + PDF） */
  console.log("上传结果：", await ev1(`(async()=>{
    const b64png="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const bin=atob(b64png), arr=new Uint8Array(bin.length);
    for(let i=0;i<bin.length;i++) arr[i]=bin.charCodeAt(i);
    const f1=new File([arr],"打车发票.png",{type:"image/png"});
    const f2=new File([new Uint8Array([37,80,68,70,45,49,46,52,10])],"电子发票.pdf",{type:"application/pdf"});
    await flowAddFiles([f1,f2]);
    const st=flowState.form;
    return JSON.stringify({files:st.files, uploading:st.uploading});
  })()`, true));

  await sleep(600);
  console.log("渲染：", await ev1(`JSON.stringify({
    items: document.querySelectorAll("#ffFileList .ff-item").length,
    imgs: Array.from(document.querySelectorAll("#ffFileList img")).map(i=>i.getAttribute("src")),
    pdf: Array.from(document.querySelectorAll("#ffFileList .ff-doc")).map(d=>d.innerText),
    invoiceCnt: (document.getElementById("ffInvoice")||{}).value
  })`));

  const png1 = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync("D:/Personal/Desktop/网训/shot-expense-invoice-form.png", Buffer.from(png1.data, "base64"));

  /* 填完提交 */
  await ev1(`(()=>{
    const set=(id,v)=>{const el=document.getElementById(id); if(el){el.value=v; el.dispatchEvent(new Event("input",{bubbles:true}));}};
    set("ffTitle","QA-发票附件UI验证"); set("ffAmount","128.5"); set("ffDetail","验证附件上传与详情展示");
    return 1;})()`);
  await sleep(500);
  await ev1(`document.querySelector("#flowFormMask [data-flowop='save']").click(); "ok"`);
  await sleep(2600);
  console.log("提交提示：", await ev1(`(document.querySelector('.toast,.toast-wrap')||{}).innerText||"无"`));
  console.log("列表行：", await ev1(`(()=>{const tr=Array.from(document.querySelectorAll("#flowBody-flowExpense tbody tr")).find(x=>x.innerText.indexOf("QA-发票附件UI验证")>=0);
     return tr? tr.innerText.replace(/\\s+/g," ").trim() : "无";})()`));

  /* 打开详情看附件 */
  await ev1(`(()=>{const tr=Array.from(document.querySelectorAll("#flowBody-flowExpense tbody tr")).find(x=>x.innerText.indexOf("QA-发票附件UI验证")>=0);
     const b=tr&&tr.querySelector('[data-flowop="view"]'); b&&b.click(); return !!b;})()`);
  await sleep(1500);
  console.log("详情附件：", await ev1(`JSON.stringify({
     chips: Array.from(document.querySelectorAll("#flowViewBody .ff-chip")).map(a=>a.innerText.replace(/\\s+/g," ").trim()),
     hrefs: Array.from(document.querySelectorAll("#flowViewBody .ff-chip")).map(a=>a.getAttribute("href"))
  })`));
  const png2 = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync("D:/Personal/Desktop/网训/shot-expense-invoice-detail.png", Buffer.from(png2.data, "base64"));

  ws.close(); proc.kill(); console.log("DONE");
})().catch(e => { console.log("FATAL", e.message); process.exit(1); });
