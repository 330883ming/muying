const http=require("http"),{spawn}=require("child_process"),fs=require("fs");
const EDGE="C://Program Files (x86)//Microsoft//Edge//Application//msedge.exe",PORT=9367;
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
  const shot=async name=>{const r=await send("Page.captureScreenshot",{format:"png",captureBeyondViewport:true});fs.writeFileSync(name,Buffer.from(r.data,"base64"));console.log("截图:",name);};
  await send("Page.navigate",{url:"http://127.0.0.1:8787/admin.html"});await sleep(2600);
  await ev1(`localStorage.setItem("mama_op_session", JSON.stringify({login_name:"emp0001",name:"陈小芽",role:"超级管理员"}));"ok"`);
  await send("Page.reload");await sleep(3200);
  for(let i=0;i<50;i++){if(await ev1(`!!document.querySelector('[data-page="settings"]')`))break;await sleep(300)}
  await ev1(`switchPage("settings");"ok"`);await sleep(800);
  await ev1(`document.querySelector('[data-stab="ruleConfig"]').click();"ok"`);await sleep(2600);

  console.log("页签：", await ev1(`Array.from(document.querySelectorAll(".rc-tab")).map(x=>x.innerText.replace(/\\s+/g,"")).join(" | ")`));

  /* 新增标准弹窗外观 */
  await ev1(`document.querySelector('[data-rcop="stdadd"]').click();"ok"`);await sleep(600);
  console.log("弹窗字段：", await ev1(`Array.from(document.querySelectorAll("#stdFormMask .f-item>label")).map(x=>x.innerText.replace(/\\*/g,"").trim()).join(" / ")`));
  console.log("默认单位：", await ev1(`document.getElementById("stdFUnit").value`), "| 默认等级：", await ev1(`document.getElementById("stdFTier").value`));
  await shot("D:/Personal/Desktop/网训/.qa-std-form.png");
  /* 切到“本地”，等级控件应隐藏 */
  await ev1(`(()=>{const s=document.getElementById("stdFS");s.value="local";s.dispatchEvent(new Event("change",{bubbles:true}));return "ok"})()`);await sleep(300);
  console.log("本地时等级区显示：", await ev1(`getComputedStyle(document.getElementById("stdFTW")).display`), "| tier=", await ev1(`document.getElementById("stdFTier").value`));
  await ev1(`(()=>{const s=document.getElementById("stdFS");s.value="out";s.dispatchEvent(new Event("change",{bubbles:true}));return "ok"})()`);
  /* 选省 → 市，等级自动带出 */
  await ev1(`(()=>{const p=document.getElementById("stdFProv");p.value="广东";p.dispatchEvent(new Event("change",{bubbles:true}));return "ok"})()`);await sleep(300);
  await ev1(`(()=>{const c=document.getElementById("stdFCity");c.value="深圳";c.dispatchEvent(new Event("change",{bubbles:true}));return "ok"})()`);await sleep(300);
  console.log("选深圳后等级：", await ev1(`document.getElementById("stdFTier").value`), "| 单位：", await ev1(`document.getElementById("stdFUnit").value`));
  await ev1(`document.querySelector('#stdFormMask [data-rcop="stdformclose"]').click();"ok"`);await sleep(300);

  /* AI 审批取标准 */
  console.log("差旅单标准条数：", await ev1(`aiApproveStandards({category:"差旅"}).then(a=>a.length)`));
  console.log("招待单标准条数：", await ev1(`aiApproveStandards({category:"招待"}).then(a=>a.length)`));
  console.log("提示词片段：\n" + await ev1(`aiApproveStandards({category:"差旅"}).then(a=>aiApproveStdText(a))`));

  console.log("JS 错误：", errs.length?errs.join(" | "):"无");
  ws.close();proc.kill();console.log("DONE");
})().catch(e=>{console.log("FATAL",e.message);process.exit(1)});
