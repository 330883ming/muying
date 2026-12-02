const http=require("http"),{spawn}=require("child_process");
const EDGE="C://Program Files (x86)//Microsoft//Edge//Application//msedge.exe",PORT=9363;
const jget=p=>new Promise((res,rej)=>{const r=http.request({host:"127.0.0.1",port:PORT,path:p},x=>{let d="";x.on("data",c=>d+=c);x.on("end",()=>{try{res(JSON.parse(d))}catch(e){rej(e)}})});r.on("error",rej);r.end();});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  const proc=spawn(EDGE,["--headless=new","--remote-debugging-port="+PORT,"--user-data-dir=C://Users//mingzhenxing//AppData//Local//Temp//wb-cdp-"+Date.now(),"--window-size=1440,1100","--no-first-run","about:blank"],{stdio:"ignore"});
  let ver=null;for(let i=0;i<40&&!ver;i++){try{ver=await jget("/json/version")}catch(_){await sleep(250)}}
  const tab=(await jget("/json/list")).find(t=>t.type==="page");
  const ws=new WebSocket(tab.webSocketDebuggerUrl);let id=0;const w=new Map();const errs=[];
  const send=(m,p)=>new Promise((res,rej)=>{const mid=++id;w.set(mid,{res,rej});ws.send(JSON.stringify({id:mid,method:m,params:p||{}}))});
  ws.onmessage=ev=>{const m=JSON.parse(ev.data);if(m.id&&w.has(m.id)){const q=w.get(m.id);w.delete(m.id);m.error?q.rej(new Error(JSON.stringify(m.error))):q.res(m.result)}if(m.method==="Runtime.exceptionThrown")errs.push((m.params.exceptionDetails.exception||{}).description||m.params.exceptionDetails.text)};
  await new Promise(r=>ws.onopen=r);
  await send("Runtime.enable");await send("Page.enable");
  const ev1=async e=>{const r=await send("Runtime.evaluate",{expression:e,returnByValue:true,awaitPromise:true});return r.exceptionDetails?{__err:(r.exceptionDetails.exception||{}).description}:r.result.value};
  await send("Page.navigate",{url:"http://127.0.0.1:8787/admin.html"});await sleep(2600);
  await ev1(`localStorage.setItem("mama_op_session", JSON.stringify({login_name:"emp0001",name:"陈小芽",role:"超级管理员"}));"ok"`);
  await send("Page.reload");await sleep(3200);
  for(let i=0;i<50;i++){if(await ev1(`!!document.querySelector('[data-page="settings"]')`))break;await sleep(300)}
  await ev1(`switchPage("settings");"ok"`);await sleep(800);
  await ev1(`(()=>{const b=document.querySelector('[data-stab="ruleConfig"]');b&&b.click();return !!b})()`);await sleep(2200);
  console.log("初始行数：", await ev1(`document.querySelectorAll("#ruleConfigBody tbody tr").length`));

  await ev1(`document.querySelector('#ruleConfigBody [data-rcop="add"]').click();"ok"`);await sleep(600);
  await ev1(`(()=>{document.getElementById("rcName").value="QA-测试规则";
    document.getElementById("rcDetail").value="办公用品单笔不超过 100 元，超出必须说明原因。";
    document.getElementById("rcAmt").value="100";
    document.getElementById("rcRuleScope").value="办公";
    return "filled"})()`);
  await ev1(`document.querySelector('#rcFormMask [data-rcop="save"]').click();"ok"`);await sleep(2200);
  console.log("新增后 toast：", await ev1(`Array.from(document.querySelectorAll(".toast,.toast-wrap")).map(x=>x.innerText.trim()).join(" | ")||"无"`));
  console.log("新增后行数：", await ev1(`document.querySelectorAll("#ruleConfigBody tbody tr").length`));
  console.log("新行文本：", await ev1(`(()=>{const tr=Array.from(document.querySelectorAll("#ruleConfigBody tbody tr")).find(t=>t.innerText.indexOf("QA-测试规则")>=0);return tr?tr.innerText.replace(/\\s+/g," ").trim():"没找到"})()`));

  await ev1(`(()=>{const tr=Array.from(document.querySelectorAll("#ruleConfigBody tbody tr")).find(t=>t.innerText.indexOf("QA-测试规则")>=0);
    const b=tr&&tr.querySelector('[data-rcop="toggle"]');b&&b.click();return !!b})()`);await sleep(2000);
  console.log("停用后：", await ev1(`(()=>{const tr=Array.from(document.querySelectorAll("#ruleConfigBody tbody tr")).find(t=>t.innerText.indexOf("QA-测试规则")>=0);return tr?tr.innerText.replace(/\\s+/g," ").trim():"没找到"})()`));

  await ev1(`(()=>{const tr=Array.from(document.querySelectorAll("#ruleConfigBody tbody tr")).find(t=>t.innerText.indexOf("QA-测试规则")>=0);
    const b=tr&&tr.querySelector('[data-rcop="del"]');b&&b.click();return !!b})()`);await sleep(600);
  await ev1(`document.querySelector('#rcDelMask [data-rcop="delok"]').click();"ok"`);await sleep(2200);
  console.log("删除后行数：", await ev1(`document.querySelectorAll("#ruleConfigBody tbody tr").length`),
    "| 还在？", await ev1(`!!Array.from(document.querySelectorAll("#ruleConfigBody tbody tr")).find(t=>t.innerText.indexOf("QA-测试规则")>=0)`));
  console.log("JS 错误：", errs.length?errs.join(" | "):"无");
  ws.close();proc.kill();console.log("DONE");
})().catch(e=>{console.log("FATAL",e.message);process.exit(1)});
