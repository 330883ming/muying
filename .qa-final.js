const http=require("http"),{spawn}=require("child_process");
const EDGE="C://Program Files (x86)//Microsoft//Edge//Application//msedge.exe",PORT=9365;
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
  for(let i=0;i<50;i++){if(await ev1(`!!document.querySelector('[data-page="flowTrip"]')`))break;await sleep(300)}
  await ev1(`switchPage("flowTrip");"ok"`);await sleep(2200);
  console.log("出差页行数：", await ev1(`document.querySelectorAll("#flowBody-flowTrip tbody tr").length`), "| 错误：", await ev1(`flowState.err`));
  console.log("出差页 AI 标记：", await ev1(`document.querySelectorAll("#flowBody-flowTrip .ai-chip").length`));
  await ev1(`switchPage("flowExpense");"ok"`);await sleep(2000);
  await ev1(`(()=>{const b=document.querySelector('#flowBody-flowExpense [data-flowop="box"][data-v="inbox"]');b&&b.click();return !!b})()`);await sleep(2200);
  console.log("报销收件箱行数：", await ev1(`document.querySelectorAll("#flowBody-flowExpense tbody tr").length`), "| AI 标记数：", await ev1(`document.querySelectorAll("#flowBody-flowExpense .ai-chip").length`));
  await ev1(`switchPage("settings");"ok"`);await sleep(700);
  await ev1(`(()=>{const b=document.querySelector('[data-stab="ruleConfig"]');b&&b.click();return !!b})()`);await sleep(2000);
  console.log("规则条数：", await ev1(`document.querySelectorAll("#ruleConfigBody tbody tr").length`));
  console.log("JS 错误：", errs.length?errs.join(" | "):"无");
  ws.close();proc.kill();console.log("DONE");
})().catch(e=>{console.log("FATAL",e.message);process.exit(1)});
