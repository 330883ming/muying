/* App 端功能补全 · 端到端冒烟测试（headless Edge + 自研 CDP 客户端，零依赖）
   流程：打开 index.html → 登录 13800000001 → 领券 → 加购 → 结算下单 → 校验订单落库 →
   我的页数字 → 收藏 / 地址 / 签到 / 帮助 / 账号页可打开 */
const { spawn } = require("child_process");
const http = require("http");

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const PORT = 9222;
const URL0 = "http://127.0.0.1:8787/index.html";

function httpJson(path){
  return new Promise((ok, no)=>{
    http.get({ host:"127.0.0.1", port:PORT, path }, res=>{
      let d = ""; res.on("data", c => d += c); res.on("end", ()=>{ try{ ok(JSON.parse(d)); }catch(e){ no(e); } });
    }).on("error", no);
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async ()=>{
  /* 1) 启动 headless Edge */
  const edge = spawn(EDGE, [
    "--headless=new", "--remote-debugging-port=" + PORT,
    "--user-data-dir=" + process.env.TEMP + "/edge-e2e-" + Date.now(),
    "--no-first-run", "--window-size=414,896", "about:blank"
  ], { stdio:"ignore" });
  let ready = false;
  for(let i = 0; i < 30; i++){
    await sleep(400);
    try{ await httpJson("/json/version"); ready = true; break; }catch(_){}
  }
  if(!ready){ console.log("FAIL: Edge 未启动"); process.exit(1); }

  /* 2) 找到页面 tab 建立 WS */
  const pages = await httpJson("/json");
  const page = pages.find(p => p.type === "page");
  const WebSocket = globalThis.WebSocket; /* Node 22 内置 */
  const sock = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no)=>{
    sock.addEventListener("open", ok);
    sock.addEventListener("error", ev => no(new Error("WS 连接失败")));
  });

  let seq = 0; const pending = new Map();
  const send = (method, params = {}) => new Promise((ok, no)=>{
    const id = ++seq;
    pending.set(id, { ok, no });
    sock.send(JSON.stringify({ id, method, params }));
  });
  sock.addEventListener("message", raw => {
    const m = JSON.parse(raw.data);
    if(m.id && pending.has(m.id)){
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.no(new Error(m.error.message)) : p.ok(m.result);
    }
  });
  const results = [];
  const check = (name, pass, extra) => { results.push({ name, pass, extra }); console.log((pass?"PASS":"FAIL") + "  " + name + (extra?("  → "+extra):"")); };

  async function expr(js){
    const r = await send("Runtime.evaluate", { expression: js, returnByValue: true, awaitPromise: true });
    return r.result && r.result.value;
  }

  try{
    await send("Page.enable");
    await send("Page.navigate", { url: URL0 });
    await sleep(3200); /* 等登录页 + 商品同步 */

    /* ---- 登录 ---- */
    await expr(`document.querySelector("#appLoginPhone") && (document.querySelector("#appLoginPhone").value = "13800000001")`);
    await expr(`document.querySelector("#appLoginPwd") && (document.querySelector("#appLoginPwd").value = "123456")`);
    await expr(`document.querySelector("#appLoginForm") && document.querySelector("#appLoginForm").requestSubmit()`);
    await sleep(2500);
    let login = await expr(`!!(localStorage.getItem("mama_app_session"))`);
    check("登录 13800000001", login, login ? "" : "session 未写入");

    /* ---- 我的页数字（登录后积分应为 860） ---- */
    let pts = await expr(`document.querySelector("#msPoints") && document.querySelector("#msPoints").textContent`);
    check("我的页积分显示真实值 860", pts === "860", "实际: " + pts);

    /* ---- 领券中心：领新人券 ---- */
    await expr(`document.querySelector(".banner-cta").click()`);
    await sleep(600);
    let ccOpen = await expr(`document.querySelector("#appSubTitle").textContent`);
    check("领券中心打开", ccOpen === "领券中心", "标题: " + ccOpen);
    await expr(`document.querySelector('[data-claim="new10"]').click()`);
    await sleep(400);
    let msCpn = await expr(`document.querySelector("#msCoupon").textContent`);
    check("领券后优惠券计数=1", msCpn === "1", "实际: " + msCpn);

    /* ---- 关闭子页，打开商品详情弹层 ---- */
    await expr(`document.querySelector("#appSubBack").click()`);
    await sleep(500);
    await expr(`document.querySelector("#navGrid") && switchTab("cat")`);
    await sleep(400);
    const pid = await expr(`(function(){ const c = document.querySelector("#catGrid [data-pid]"); return c ? c.dataset.pid : 0; })()`);
    await expr(`document.querySelector("#catGrid [data-pid]").click()`);
    await sleep(500);
    let sheetOpen = await expr(`document.querySelector("#appSheetMask").classList.contains("open")`);
    check("商品详情弹层打开", sheetOpen, "商品id=" + pid);

    /* ---- 详情里点收藏 ----
       收藏数现以数据库 t_favorite 为准（七类合计，演示数据 16 条）；
       点击加入收藏后 msFav 应反映数据库总数（>0），且商品收藏状态切换成功。 */
    const favBefore = Number(await expr(`document.querySelector("#msFav").textContent`)) || 0;
    await expr(`document.querySelector("[data-dfav]").click()`);
    await sleep(1200);
    let favCnt = await expr(`document.querySelector("#msFav").textContent`);
    let favOn = await expr(`document.querySelector("[data-dfav]").classList.contains("on")`);
    check("详情页收藏生效（数据库收藏数 >0 且状态切换）",
      Number(favCnt) > 0 && favOn && Number(favCnt) >= favBefore,
      "收藏数 " + favBefore + "→" + favCnt + " on=" + favOn);

    /* ---- 立即购买 → 结算弹层 ---- */
    await expr(`document.querySelector("[data-dbuy]").click()`);
    await sleep(600);
    let ckOpen = await expr(`document.querySelector("#appSheetPanel [data-ckgo]") ? true : false`);
    check("结算弹层打开", ckOpen);

    /* ---- 无地址时应提示：先去添加地址 ---- */
    await expr(`document.querySelector("[data-ckgo]").click()`);
    await sleep(600);
    let noAddr = await expr(`document.querySelector("#toast").classList.contains("show") && /收货地址/.test(document.querySelector("#toast").textContent)`);
    check("无地址提交被拦截并提示", noAddr);

    /* ---- 添加地址 ---- */
    await expr(`document.querySelector("[data-ckaddr]").click()`);
    await sleep(600);
    let addrPage = await expr(`document.querySelector("#appSubTitle").textContent`);
    check("地址选择页打开", addrPage === "选择收货地址", "标题: " + addrPage);
    await expr(`document.querySelector("[data-addrform]") ? 0 : 0`); /* 选择模式没有新增按钮，返回用我的页新增 */
    await expr(`document.querySelector("#appSubBack").click()`);
    await sleep(500);
    await expr(`switchTab("mine")`);
    await sleep(300);
    await expr(`document.querySelector('[data-mine-li="addr"]').click()`);
    await sleep(700);
    /* 子页必须真的出现在手机屏内：之前它挂在 AI 页里，被 translateX(100%) 推出屏幕 */
    const subVis = await expr(`(()=>{
      const sub = document.querySelector('#appSub'); const r = sub.getBoundingClientRect();
      return { open: sub.classList.contains('open'), left: Math.round(r.left), top: Math.round(r.top),
        title: document.querySelector('#appSubTitle').textContent };
    })()`);
    check("我的 → 收货地址子页显示在屏幕内",
      subVis.open && subVis.title === "收货地址" && subVis.left >= 0 && subVis.top < 200, JSON.stringify(subVis));
    await expr(`document.querySelector('#appSubBody [onclick*="__hardAddrForm"]').click()`);
    await sleep(400);
    await expr(`document.querySelector("#haName").value = "小满妈妈"`);
    await expr(`document.querySelector("#haPhone").value = "13800000001"`);
    await expr(`document.querySelector("#haRegion").value = "上海市浦东新区"`);
    await expr(`document.querySelector("#haDetail").value = "张江路 88 号 3 栋 502"`);
    await expr(`document.querySelector("#haDef").checked = true`);
    await expr(`document.querySelector('[onclick*="__hardAddrSave"]').click()`);
    await sleep(600);
    let addrCnt = await expr(`document.querySelector("#liAddr").textContent`);
    check("新增地址生效（1 个地址）", /1 个地址/.test(addrCnt), "实际: " + addrCnt);
    await expr(`document.querySelector("#appSubBack").click()`);
    await sleep(400);

    /* ---- 回购物车走完整结算 ---- */
    await expr(`switchTab("cat")`);
    await sleep(300);
    await expr(`document.querySelector("#catGrid [data-pid]").click()`);
    await sleep(500);
    await expr(`document.querySelector("[data-dadd]").click()`);
    await sleep(500);
    await expr(`switchTab("cart")`);
    await sleep(400);
    const orderCountBefore = await expr(`fetch("http://127.0.0.1:8787/db/orders",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(Object.assign({},appDbCfg(),{phone:"13800000001"}))}).then(r=>r.json()).then(j=>j.total)`);
    await expr(`document.querySelector("#checkoutBtn").click()`);
    await sleep(700);
    /* 选用第一张可用券 */
    const hasCpn = await expr(`!!document.querySelector("[data-ckcpn]:not([data-ckcpn='-1'])")`);
    if(hasCpn) await expr(`document.querySelector("[data-ckcpn]:not([data-ckcpn='-1'])").click()`);
    await sleep(500);
    await expr(`document.querySelector("[data-ckgo]").click()`);
    await sleep(3000);
    const orderCountAfter = await expr(`fetch("http://127.0.0.1:8787/db/orders",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(Object.assign({},appDbCfg(),{phone:"13800000001"}))}).then(r=>r.json()).then(j=>j.total)`);
    check("下单写入数据库（订单数 +1）", Number(orderCountAfter) === Number(orderCountBefore) + 1,
      `下单前 ${orderCountBefore} / 下单后 ${orderCountAfter}`);
    const ordPage = await expr(`document.querySelector("#page-orders").classList.contains("is-active") ? (document.querySelector("#ordTabs [data-ord-filter='待付款']").classList.contains("on") ? "待付款列表" : "订单页") : "未跳转"`);
    check("下单后跳转订单页（待付款）", ordPage === "待付款列表", ordPage);

    /* ---- 券已使用 ---- */
    await expr(`switchTab("mine")`);
    await sleep(400);
    let cpnUsed = await expr(`document.querySelector("#msCoupon").textContent`);
    check("下单用掉优惠券（计数回到 0）", cpnUsed === "0", "实际: " + cpnUsed);

    /* ---- 育儿豆签到 ---- */
    await expr(`document.querySelector('[data-mine-asset="beans"]').click()`);
    await sleep(500);
    await expr(`document.querySelector("[data-checkin]") && document.querySelector("[data-checkin]").click()`);
    await sleep(500);
    let beans = await expr(`document.querySelector("#asBeans").textContent`);
    check("每日签到 +5 育儿豆", beans === "5", "实际: " + beans);

    /* ---- 帮助中心加载 KB ---- */
    await expr(`document.querySelector("#appSubBack").click()`);
    await sleep(400);
    await expr(`document.querySelector('[data-mine-li="help"]').click()`);
    await sleep(1500);
    let faqCnt = await expr(`document.querySelectorAll("#appSubBody .faq").length`);
    check("客服帮助加载知识库 FAQ", faqCnt > 0, "条数: " + faqCnt);
    await expr(`document.querySelector("#appSubBack").click()`);
    await sleep(300);

    /* ---- 账号页改昵称 ---- */
    await expr(`document.querySelector('[data-mine-li="account"]').click()`);
    await sleep(600);
    await expr(`document.querySelector("#accNick").value = "小满妈妈"`);
    await expr(`document.querySelector("[data-accsave]").click()`);
    await sleep(1800);
    let nickOk = await expr(`document.querySelector("#mineName").textContent.indexOf("小满妈妈") >= 0`);
    check("账号页保存资料同步我的页", nickOk);
    await expr(`document.querySelector("#appSubBack").click()`);
    await sleep(300);

    /* ---- 隐私开关 ---- */
    await expr(`document.querySelector('[data-mine-li="privacy"]').click()`);
    await sleep(500);
    const tgBefore = await expr(`document.querySelector('[data-tg="rec"]').classList.contains("on")`);
    await expr(`document.querySelector('[data-tg="rec"]').click()`);
    await sleep(400);
    const tgAfter = await expr(`document.querySelector('[data-tg="rec"]').classList.contains("on")`);
    check("隐私开关切换持久化", tgBefore !== tgAfter, `切换前 ${tgBefore} → 切换后 ${tgAfter}`);
  }catch(err){
    check("执行中断", false, err.message);
  }

  /* 汇总 */
  const pass = results.filter(r=>r.pass).length;
  console.log(`\n==== 结果：${pass}/${results.length} 通过 ====`);
  try{ sock.close(); }catch(_){}
  edge.kill();
  setTimeout(()=>process.exit(pass === results.length ? 0 : 2), 300);
})().catch(e=>{ console.log("启动失败:", e.message); process.exit(1); });
