const http = require("http"), { spawn } = require("child_process");
const EDGE = "C://Program Files (x86)//Microsoft//Edge//Application//msedge.exe", PORT = 9376;
const jget = p => new Promise((res, rej) => { const r = http.request({ host: "127.0.0.1", port: PORT, path: p }, x => { let d = ""; x.on("data", c => d += c); x.on("end", () => { try { res(JSON.parse(d)) } catch (e) { rej(e) } }) }); r.on("error", rej); r.end(); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const proc = spawn(EDGE, ["--headless=new", "--remote-debugging-port=" + PORT, "--user-data-dir=C://Users//mingzhenxing//AppData//Local//Temp//wb-cdp-" + Date.now(), "--window-size=1440,1200", "--no-first-run", "about:blank"], { stdio: "ignore" });
  let ver = null; for (let i = 0; i < 40 && !ver; i++) { try { ver = await jget("/json/version") } catch (_) { await sleep(250) } }
  const tab = (await jget("/json/list")).find(t => t.type === "page");
  const ws = new WebSocket(tab.webSocketDebuggerUrl); let id = 0; const w = new Map(); const errs = [];
  const send = (m, p) => new Promise((res, rej) => { const mid = ++id; w.set(mid, { res, rej }); ws.send(JSON.stringify({ id: mid, method: m, params: p || {} })) });
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && w.has(m.id)) { const q = w.get(m.id); w.delete(m.id); m.error ? q.rej(new Error(JSON.stringify(m.error))) : q.res(m.result) } if (m.method === "Runtime.exceptionThrown") errs.push((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text) };
  await new Promise(r => ws.onopen = r);
  await send("Runtime.enable"); await send("Page.enable");
  const ev1 = async e => { const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true }); return r.exceptionDetails ? { __err: (r.exceptionDetails.exception || {}).description } : r.result.value };
  const shot = async p => { const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }); require("fs").writeFileSync(p, Buffer.from(r.data, "base64")); };
  await send("Page.navigate", { url: "http://127.0.0.1:8787/admin.html" }); await sleep(2600);
  await ev1(`localStorage.setItem("mama_op_session", JSON.stringify({login_name:"emp0001",name:"陈小芽",role:"超级管理员"}));"ok"`);
  await send("Page.reload"); await sleep(3200);
  for (let i = 0; i < 50; i++) { if (await ev1(`!!document.querySelector('[data-page="settings"]')`)) break; await sleep(300) }
  await ev1(`switchPage("settings");"ok"`); await sleep(600);
  await ev1(`document.querySelector('[data-stab="ruleConfig"]').click();"ok"`); await sleep(2200);
  await ev1(`document.querySelector('.rc-tab[data-v="tier"]').click();"ok"`); await sleep(1500);
  console.log("页签：", await ev1(`Array.from(document.querySelectorAll(".rc-tab")).map(x=>x.innerText.replace(/\\s+/g,"")).join(" | ")`));
  await shot("D:/Personal/Desktop/网训/shot-tier-1.png");

  /* 1) 新增等级（城市选没被占用的） */
  await ev1(`document.querySelector('[data-rcop="tieradd"]').click();"ok"`); await sleep(500);
  await ev1(`document.getElementById("tierFName").value="测试新等级";document.getElementById("tierFCode").value="7";
    document.getElementById("tierTagInput").value="保定、廊坊";document.querySelector('[data-rcop="tieraddtag"]').click();"ok"`);
  await sleep(300);
  await ev1(`document.querySelector('#tierFormMask [data-rcop="tiersave"]').click();"ok"`); await sleep(2200);
  console.log("新增后：", await ev1(`JSON.stringify(tierState.rows.map(r=>r.tier_code+":"+r.tier_name+":"+(r.cities||[]).join("/")))`));

  /* 2) 冲突迁移：把保定的城市塞进「一线」，走移入并保存 */
  const fid = await ev1(`(tierState.rows.find(r=>r.tier_code==="1")||{}).id`);
  await ev1(`tierOpenForm(${fid});"ok"`); await sleep(400);
  await ev1(`document.getElementById("tierTagInput").value="保定";document.querySelector('[data-rcop="tieraddtag"]').click();"ok"`);
  await sleep(300);
  await ev1(`document.querySelector('#tierFormMask [data-rcop="tiersave"]').click();"ok"`); await sleep(800);
  console.log("冲突提示：", await ev1(`(document.getElementById("tierClash")||{}).innerText.replace(/\\s+/g," ")`));
  await shot("D:/Personal/Desktop/网训/shot-tier-2.png");
  await ev1(`document.querySelector('[data-rcop="tiersavemove"]').click();"ok"`); await sleep(2400);
  console.log("迁移后：", await ev1(`JSON.stringify(tierState.rows.map(r=>r.tier_code+":"+(r.cities||[]).join("/")))`));
  console.log("提示：", await ev1(`(document.querySelector(".toast")||{}).innerText||""`));

  /* 3) 还原：删测试等级，一线去掉保定 */
  const tid = await ev1(`(tierState.rows.find(r=>r.tier_code==="7")||{}).id`);
  await ev1(`tierOpenDel(${tid});"ok"`); await sleep(400);
  await ev1(`document.querySelector('#tierDelMask [data-rcop="tierdelok"]').click();"ok"`); await sleep(2000);
  await ev1(`tierOpenForm(${fid});"ok"`); await sleep(400);
  await ev1(`(()=>{const tags=[...document.querySelectorAll("#tierTagBox .tier-tag")];const t=tags.find(x=>x.innerText.indexOf("保定")>=0);if(t)t.querySelector("button").click();return tags.length})()`);
  await sleep(300);
  await ev1(`document.querySelector('#tierFormMask [data-rcop="tiersave"]').click();"ok"`); await sleep(2000);
  console.log("还原后：", await ev1(`JSON.stringify(tierState.rows.map(r=>r.tier_code+":"+r.tier_name+":"+(r.cities||[]).join("/")))`));

  /* 4) 标准页 chips / 弹窗下拉 / AI 提示词 */
  await ev1(`document.querySelector('.rc-tab[data-v="std"]').click();"ok"`); await sleep(1600);
  console.log("标准页 chips：", await ev1(`Array.from(document.querySelectorAll(".std-tchip")).map(x=>x.innerText.replace(/\\s+/g,"")).join(" | ")`));
  await ev1(`stdOpenForm(0);"ok"`); await sleep(500);
  console.log("弹窗下拉：", await ev1(`Array.from(document.getElementById("stdFTier").options).map(o=>o.value+"="+o.text).join(" | ")`));
  await ev1(`stdCloseForm();"ok"`);
  console.log("AI 标准文本：", await ev1(`aiApproveStdText(stdState.rows.filter(r=>r.std_type==="hotel")).replace(/\\n/g," // ")`));
  console.log("城市识别：", await ev1(`JSON.stringify(aiApproveCity({title:"深圳客户拜访",detail:"打车去南山"}))`));
  await shot("D:/Personal/Desktop/网训/shot-tier-3.png");
  console.log("JS 错误：", errs.length ? errs.join(" | ") : "无");
  ws.close(); proc.kill(); console.log("DONE");
})().catch(e => { console.log("FATAL", e.message); process.exit(1) });
