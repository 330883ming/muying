const http=require("http"),{spawn}=require("child_process"),fs=require("fs");
const EDGE="C://Program Files (x86)//Microsoft//Edge//Application//msedge.exe",PORT=9366;
const jget=p=>new Promise((res,rej)=>{const r=http.request({host:"127.0.0.1",port:PORT,path:p},x=>{let d="";x.on("data",c=>d+=c);x.on("end",()=>{try{res(JSON.parse(d))}catch(e){rej(e)}})});r.on("error",rej);r.end();});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  const proc=spawn(EDGE,["--headless=new","--remote-debugging-port="+PORT,"--user-data-dir=C://Users//mingzhenxing//AppData//Local//Temp//wb-cdp-"+Date.now(),"--window-size=1440,1200","--no-first-run","about:blank"],{stdio:"ignore"});
  let ver=null;for(let i=0;i<40&&!ver;i++){try{ver=await jget("/json/version")}catch(_){await sleep(250)}}
  const tab=(await jget("/json/list")).find(t=>t.type==="page");
  const ws=new WebSocket(tab.webSocketDebuggerUrl);let id=0;const w=new Map();const errs=[];
  const send=(m,p)=>new Promise((res,rej)=>{const mid=++id;w.set(mid,{res,rej});ws.send(JSON.stringify({id:mid,method:m,params:p||{}}))});
  ws.onmessage=ev=>{const m=JSON.parse(ev.data);if(m.id&&w.has(m.id)){const q=w.get(m.id);w.delete(m.id);m.error?q.rej(new Error(JSON.stringify(m.error))):q.res(m.result)}if(m.method==="Runtime.exceptionThrown")errs.push((m.params.exceptionDetails.exception||{}).description||m.params.exceptionDetails.text)};
  await new Promise(r=>ws.onopen=r);
  await send("Runtime.enable");await send("Page.enable");
  const ev1=async e=>{const r=await send("Runtime.evaluate",{expression:e,returnByValue:true,awaitPromise:true});return r.exceptionDetails?{__err:(r.exceptionDetails.exception||{}).description}:r.result.value};
  const shot=async name=>{const r=await send("Page.captureScreenshot",{format:"png",captureBeyondViewport:true});fs.writeFileSync(name,Buffer.from(r.data,"base64"));console.log("截图:",name);};
  await send("Page.navigate",{url:"http://127.0.0.1:8787/admin.html"});await sleep(2600);
  await ev1(`localStorage.setItem("mama_op_session", JSON.stringify({login_name:"emp0001",name:"陈小芽",role:"超级管理员"}));"ok"`);
  await send("Page.reload");await sleep(3200);
  for(let i=0;i<50;i++){if(await ev1(`!!document.querySelector('[data-page="settings"]')`))break;await sleep(300)}
  await ev1(`switchPage("settings");"ok"`);await sleep(800);
  await ev1(`(()=>{const b=document.querySelector('[data-stab="ruleConfig"]');b&&b.click();return !!b})()`);await sleep(2400);

  console.log("页签：", await ev1(`Array.from(document.querySelectorAll(".rc-tab")).map(x=>x.innerText.replace(/\\s+/g,"")).join(" | ")`));
  console.log("类型数：", await ev1(`document.querySelectorAll(".std-chip").length`));
  console.log("表头：", await ev1(`Array.from(document.querySelectorAll(".std-gt th")).map(x=>x.innerText).join("/")`));
  console.log("行数：", await ev1(`document.querySelectorAll(".std-gt tbody tr").length`));
  console.log("前3行：", await ev1(`Array.from(document.querySelectorAll(".std-gt tbody tr")).slice(0,3).map(t=>t.innerText.replace(/\\s+/g," ").trim()).join(" || ")`));
  await shot("D:/Personal/Desktop/网训/.qa-std-1.png");

  /* 只看差旅住宿 */
  await ev1(`document.querySelector('[data-rcop="stdtype"][data-v="hotel"]').click();"ok"`);await sleep(500);
  console.log("住宿行数：", await ev1(`document.querySelectorAll(".std-gt tbody tr").length`),
    "| 提示：", await ev1(`(document.querySelector(".std-hit")||{}).innerText||"-"`));

  /* 选浙江 → 杭州，等级应自动二线 */
  await ev1(`(()=>{const s=document.getElementById("stdProv");s.value="浙江";s.dispatchEvent(new Event("change",{bubbles:true}));return "ok"})()`);await sleep(500);
  console.log("城市选项：", await ev1(`Array.from(document.querySelectorAll("#stdCity option")).map(o=>o.value).join(",")`));
  await ev1(`(()=>{const s=document.getElementById("stdCity");s.value="杭州";s.dispatchEvent(new Event("change",{bubbles:true}));return "ok"})()`);await sleep(500);
  console.log("命中条：", await ev1(`(document.querySelector(".std-hit")||{}).innerText.replace(/\\s+/g," ")`));
  console.log("当前等级高亮：", await ev1(`(document.querySelector(".std-tchip.on")||{}).innerText`),
    "| 高亮行：", await ev1(`Array.from(document.querySelectorAll(".std-gt tbody tr.cur")).map(t=>t.innerText.replace(/\\s+/g," ")).join(" || ")`));
  await shot("D:/Personal/Desktop/网训/.qa-std-2.png");

  /* 切一线对比 */
  await ev1(`document.querySelector('[data-rcop="stdtier"][data-v="1"]').click();"ok"`);await sleep(500);
  console.log("一线提示：", await ev1(`(document.querySelector(".std-hit")||{}).innerText.replace(/\\s+/g," ")`));
  console.log("一线表体：", await ev1(`Array.from(document.querySelectorAll(".std-gt tbody tr")).map(t=>t.innerText.replace(/\\s+/g," ")).join(" || ")`));

  /* 本地 */
  await ev1(`document.querySelector('[data-rcop="stdscope"][data-v="local"]').click();"ok"`);await sleep(500);
  console.log("本地提示：", await ev1(`(document.querySelector(".std-hit")||{}).innerText.replace(/\\s+/g," ")`));
  console.log("本地行：", await ev1(`Array.from(document.querySelectorAll(".std-gt tbody tr")).map(t=>t.innerText.replace(/\\s+/g," ")).join(" || ")`));
  await shot("D:/Personal/Desktop/网训/.qa-std-3.png");

  /* 办公用品：不应出现省市 */
  await ev1(`document.querySelector('[data-rcop="stdtype"][data-v="office"]').click();"ok"`);await sleep(500);
  console.log("办公行：", await ev1(`Array.from(document.querySelectorAll(".std-gt tbody tr")).map(t=>t.innerText.replace(/\\s+/g," ")).join(" || ")`),
    "| 有省市选择？", await ev1(`!!document.getElementById("stdProv")`));

  /* 新增一条标准 */
  await ev1(`document.querySelector('[data-rcop="stdadd"]').click();"ok"`);await sleep(500);
  await ev1(`(()=>{document.getElementById("stdFT").value="meal";
    document.getElementById("stdFT").dispatchEvent(new Event("change",{bubbles:true}));
    document.getElementById("stdFS").value="out";
    document.getElementById("stdFTier").value="1";
    document.getElementById("stdFAmt").value="188";
    document.getElementById("stdFRemark").value="QA-一线餐补临时标准";
    return "filled"})()`);
  await ev1(`document.querySelector('#stdFormMask [data-rcop="stdsave"]').click();"ok"`);await sleep(2200);
  console.log("保存后 toast：", await ev1(`Array.from(document.querySelectorAll(".toast")).map(x=>x.innerText.trim()).join(" | ")||"无"`));
  await ev1(`document.querySelector('[data-rcop="stdtype"][data-v="meal"]').click();"ok"`);await sleep(400);
  await ev1(`document.querySelector('[data-rcop="stdscope"][data-v="out"]').click();"ok"`);await sleep(400);
  const added=await ev1(`(()=>{const tr=Array.from(document.querySelectorAll(".std-gt tbody tr")).find(t=>t.innerText.indexOf("188")>=0);return tr?tr.innerText.replace(/\\s+/g," ").trim():"没找到"})()`);
  console.log("新增行：", added);

  /* 删除刚加的 */
  await ev1(`(()=>{const tr=Array.from(document.querySelectorAll(".std-gt tbody tr")).find(t=>t.innerText.indexOf("188")>=0);
    const b=tr&&tr.querySelector('[data-rcop="stddel"]');b&&b.click();return !!b})()`);await sleep(500);
  await ev1(`document.querySelector('#stdDelMask [data-rcop="stddelok"]').click();"ok"`);await sleep(2000);
  console.log("删除后还在？", await ev1(`!!Array.from(document.querySelectorAll(".std-gt tbody tr")).find(t=>t.innerText.indexOf("188")>=0)`));

  /* 判定规则页签 */
  await ev1(`document.querySelector('[data-rcop="tab"][data-v="rule"]').click();"ok"`);await sleep(2000);
  console.log("规则页表头：", await ev1(`Array.from(document.querySelectorAll("#ruleConfigBody thead th")).map(x=>x.innerText).join("/")`));
  console.log("规则行数：", await ev1(`document.querySelectorAll("#ruleConfigBody tbody tr").length`));
  await shot("D:/Personal/Desktop/网训/.qa-std-4.png");

  console.log("JS 错误：", errs.length?errs.join(" | "):"无");
  ws.close();proc.kill();console.log("DONE");
})().catch(e=>{console.log("FATAL",e.message);process.exit(1)});
