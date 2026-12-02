/* 订单「立即付款」→ 收银台（支付宝 / 微信 / 银行卡 + 支付密码）
   覆盖：三种渠道是否齐全、必须先选渠道、密码页展示、错误密码被拒、
        正确密码 123456 后待付款 → 待发货、支付方式落库、
        重复付款 / 越权付款被拒、「我的」页已移除账户余额
   运行：node .qa-order-pay.js（需本地代理 8787、MySQL、Edge）
   测试数据：订单号 QA-PAY- 开头，跑完删除 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const PORT = 9377;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-orderpay-' + Date.now());
const APP = 'http://127.0.0.1:8787/index.html';
const PHONE = '13800000001';
const ORDER_NO = 'QA-PAY-' + Date.now();
const AMOUNT = 128.00;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });
let child;

function mysql(sql) {
  return execFileSync(MYSQL, ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4', 'mama_shop', '-r', '-N', '-e', sql],
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}
const clean = () => mysql(`DELETE FROM t_orders WHERE order_no LIKE 'QA-PAY-%';`);
function seedOrder() {
  mysql(`INSERT INTO t_orders (order_no,user_name,phone,items,qty,goods_amount,discount,freight,amount,pay_method,status,address)
    VALUES ('${ORDER_NO}','小满妈妈','${PHONE}',JSON_ARRAY(JSON_OBJECT('id',1,'name','测试奶粉','q',1)),1,
    ${AMOUNT},0,0,${AMOUNT},'','待付款','浙江省杭州市西湖区测试路 1 号');`);
}
const statusOf = () => mysql(`SELECT status FROM t_orders WHERE order_no='${ORDER_NO}';`).trim();
const methodOf = () => mysql(`SELECT pay_method FROM t_orders WHERE order_no='${ORDER_NO}';`).trim();

(async () => {
  clean();
  seedOrder();

  fs.rmSync(PROFILE, { recursive: true, force: true });
  child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--window-size=460,940', '--force-device-scale-factor=2', APP], { stdio: 'ignore' });

  let target;
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
      if (target) break;
    } catch (_) {}
    await sleep(250);
  }
  if (!target) throw new Error('CDP 未就绪');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pending = new Map();
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
  };
  const send = (method, params) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params: params || {} })); });
  await send('Runtime.enable'); await send('Page.enable');
  async function ev(expr) {
    const r = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails.exception && (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value);
      throw new Error(d || r.exceptionDetails.text);
    }
    return r.result.value;
  }
  for (let i = 0; i < 90; i++) {
    try { if (await ev('return document.readyState') === 'complete') break; } catch (_) {}
    await sleep(200);
  }
  await sleep(900);

  /* 登录演示账号并打开待付款列表 */
  const boot = await ev(`
    const c = document.querySelector("[data-appdemo]"); if(c) c.click();
    await appDoLogin();
    openOrders("待付款");
    for(let i=0;i<40;i++){
      await new Promise(r=>setTimeout(r,300));
      if(ordersData.some(o=>o.order_no === "${ORDER_NO}")) break;
    }
    return { login: !!appSession.user, phone: appCurrentPhone(),
      hasOrder: ordersData.some(o=>o.order_no === "${ORDER_NO}") };`);
  check('演示账号已登录并读到待付款订单', boot.login && boot.phone === PHONE && boot.hasOrder, JSON.stringify(boot));

  /* ---------- 1. 收银台：三种渠道 ---------- */
  const sheet1 = await ev(`
    const card = [...document.querySelectorAll(".ord-card")].find(c=>c.textContent.indexOf("${ORDER_NO}") >= 0);
    if(!card) return { err:"没找到订单卡" };
    const btn = card.querySelector('[data-ord-act="pay"]');
    if(!btn) return { err:"没有立即付款按钮" };
    btn.click();
    await new Promise(r=>setTimeout(r,300));
    const panel = document.querySelector("#appSheetPanel");
    return {
      open: document.querySelector("#appSheetMask").classList.contains("open"),
      text: panel.textContent,
      methods: [...panel.querySelectorAll("[data-paymethod]")].map(b=>b.dataset.paymethod),
      nextDisabled: (()=>{ const b=panel.querySelector("[data-paynext]"); return b ? b.disabled : null; })(),
      hasPwd: !!panel.querySelector("#payPwd")
    };`);
  check('点「立即付款」打开收银台', sheet1.open === true && (sheet1.text || '').indexOf('收银台') >= 0,
    sheet1.err || (sheet1.text || '').slice(0, 40));
  check('列出支付宝 / 微信 / 银行卡三种支付方式',
    JSON.stringify(sheet1.methods) === JSON.stringify(['支付宝支付', '微信支付', '银行卡支付']),
    JSON.stringify(sheet1.methods));
  check('未选渠道时「下一步」禁用、不先出密码输入', sheet1.nextDisabled === true && sheet1.hasPwd === false,
    JSON.stringify({ nextDisabled: sheet1.nextDisabled, hasPwd: sheet1.hasPwd }));
  check('收银台显示应付金额 ¥128.00', (sheet1.text || '').indexOf('128.00') >= 0, (sheet1.text || '').slice(0, 120));

  /* ---------- 2. 选微信支付 ---------- */
  const pick = await ev(`
    const b = [...document.querySelectorAll("[data-paymethod]")].find(x=>x.dataset.paymethod === "微信支付");
    if(!b) return { err:"没有微信支付" };
    b.click();
    await new Promise(r=>setTimeout(r,250));
    const panel = document.querySelector("#appSheetPanel");
    const on = panel.querySelector(".pay-m.on");
    return { on: on ? on.dataset.paymethod : "",
      nextDisabled: (panel.querySelector("[data-paynext]")||{}).disabled };`);
  check('选中渠道高亮，且「下一步」可点', pick.on === '微信支付' && pick.nextDisabled === false,
    JSON.stringify(pick));

  /* ---------- 3. 进入密码页 ---------- */
  const pwdPage = await ev(`
    const b = document.querySelector("[data-paynext]");
    if(!b) return { err:"没有下一步" };
    b.click();
    await new Promise(r=>setTimeout(r,250));
    const panel = document.querySelector("#appSheetPanel");
    const input = panel.querySelector("#payPwd");
    return { text: panel.textContent, hasInput: !!input,
      inputType: input ? input.type : "", maxLength: input ? input.maxLength : 0,
      okDisabled: (panel.querySelector("[data-payok]")||{}).disabled };`);
  check('下一步进入 6 位支付密码页', pwdPage.hasInput === true && pwdPage.maxLength === 6 && pwdPage.inputType === 'password',
    JSON.stringify(pwdPage).slice(0, 160));
  check('密码页显示所选的微信支付', (pwdPage.text || '').indexOf('微信支付') >= 0, (pwdPage.text || '').slice(0, 100));
  check('未输密码时确认按钮禁用', pwdPage.okDisabled === true, String(pwdPage.okDisabled));

  /* ---------- 4. 错误密码 ---------- */
  await ev(`
    const el = document.querySelector("#payPwd");
    el.value = "111111";
    el.dispatchEvent(new Event("input", { bubbles:true }));
    return 1;`);
  await sleep(1500);
  const wrong = await ev(`
    const panel = document.querySelector("#appSheetPanel");
    return { err: (panel.querySelector("#payErr")||{}).textContent || "",
      open: document.querySelector("#appSheetMask").classList.contains("open"),
      status: ((ordersData||[]).find(x=>x.order_no === "${ORDER_NO}")||{}).status };`);
  check('错误密码被拒并提示', wrong.err.indexOf('密码') >= 0, wrong.err);
  check('错误密码不会改订单状态', statusOf() === '待付款' && wrong.status === '待付款',
    `db=${statusOf()} ui=${wrong.status}`);
  check('密码错误后弹层仍在，可重输', wrong.open === true, String(wrong.open));

  /* ---------- 5. 正确密码 123456 ---------- */
  await ev(`
    const el = document.querySelector("#payPwd");
    if(!el) return 0;
    el.value = "123456";
    el.dispatchEvent(new Event("input", { bubbles:true }));
    return 1;`);
  await sleep(300);
  for (let i = 0; i < 25 && statusOf() !== '待发货'; i++) await sleep(300);
  await sleep(500);
  const paid = await ev(`
    const card = [...document.querySelectorAll(".ord-card")].find(c=>c.textContent.indexOf("${ORDER_NO}") >= 0);
    return { status: ((ordersData||[]).find(x=>x.order_no === "${ORDER_NO}")||{}).status,
      sheetOpen: document.querySelector("#appSheetMask").classList.contains("open"),
      cardInList: !!card,
      noPayBtn: card ? !card.querySelector('[data-ord-act="pay"]') : true };`);
  check('正确密码后订单转为待发货', paid.status === '待发货' && statusOf() === '待发货',
    `ui=${paid.status} db=${statusOf()}`);
  check('支付成功后弹层关闭', paid.sheetOpen === false, String(paid.sheetOpen));
  check('待付款列表里该单已消失（无付款按钮）', paid.cardInList === false || paid.noPayBtn === true,
    JSON.stringify({ inList: paid.cardInList, noPay: paid.noPayBtn }));
  check('数据库落库支付方式为微信支付', methodOf() === '微信支付', methodOf());

  /* ---------- 6. 接口边界 ---------- */
  const api = await ev(`
    const post = async (body) => {
      const r = await fetch(AI_PROXY + "/db/order/pay", { method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify(Object.assign({}, appDbCfg(), body)) });
      return await r.json();
    };
    const noPwd = await post({ phone:"${PHONE}", order_no:"${ORDER_NO}", pay_method:"支付宝支付" });
    const badPwd = await post({ phone:"${PHONE}", order_no:"${ORDER_NO}", pay_method:"支付宝支付", pay_pwd:"000000" });
    const badMethod = await post({ phone:"${PHONE}", order_no:"${ORDER_NO}", pay_method:"账户余额", pay_pwd:"123456" });
    const again = await post({ phone:"${PHONE}", order_no:"${ORDER_NO}", pay_method:"支付宝支付", pay_pwd:"123456" });
    const other = await post({ phone:"13900000000", order_no:"${ORDER_NO}", pay_method:"支付宝支付", pay_pwd:"123456" });
    return { noPwd, badPwd, badMethod, again, other };`);
  check('接口：不传密码被拒', api.noPwd.ok === false && String(api.noPwd.error).indexOf('6 位支付密码') >= 0,
    JSON.stringify(api.noPwd));
  check('接口：错误密码被拒', api.badPwd.ok === false && String(api.badPwd.error).indexOf('密码不正确') >= 0,
    JSON.stringify(api.badPwd));
  check('接口：非法支付方式被拒（不再支持账户余额）', api.badMethod.ok === false && String(api.badMethod.error).indexOf('支付方式') >= 0,
    JSON.stringify(api.badMethod));
  check('接口：已付款订单重复付款被拒', api.again.ok === false && String(api.again.error).indexOf('不需要重复付款') >= 0,
    JSON.stringify(api.again));
  check('接口：别人的订单不允许付款', api.other.ok === false && String(api.other.error).indexOf('订单不存在') >= 0,
    JSON.stringify(api.other));

  /* ---------- 7. 我的页不再有账户余额 ---------- */
  const mine = await ev(`
    switchTab("mine");
    await new Promise(r=>setTimeout(r,350));
    return { hasTile: !!document.querySelector('[data-mine-asset="balance"]'),
      hasText: document.body.innerText.indexOf("账户余额") >= 0,
      assets: [...document.querySelectorAll("[data-mine-asset]")].map(e=>e.dataset.mineAsset) };`);
  check('「我的」页已移除账户余额入口', mine.hasTile === false && mine.hasText === false, JSON.stringify(mine));

  /* ---------- 收尾 ---------- */
  clean();
  const left = mysql(`SELECT COUNT(*) FROM t_orders WHERE order_no LIKE 'QA-PAY-%';`).trim();
  check('测试订单已清理', left === '0', left);

  console.log('\n==== 订单收银台支付测试结果 ====');
  results.forEach((r, i) => console.log(`${r.p ? 'PASS' : 'FAIL'}  ${i + 1}. ${r.n}${r.p ? '' : '  → ' + r.extra}`));
  const failed = results.filter(r => !r.p).length;
  console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed}，失败 ${failed}`);

  try { child.kill(); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch(e => {
  console.error(e);
  try { clean(); } catch (_) {}
  try { child && child.kill(); } catch (_) {}
  process.exit(1);
});
