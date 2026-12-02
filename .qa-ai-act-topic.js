/* AI 活动回答：按用户问的品类 / 品牌筛活动
   覆盖：品类词与别名（奶粉 / 尿不湿 / 奶瓶）、品牌词（爱他美）、
        问奶粉券时不给纸尿裤 / 辅食 / 玩具券、全场通用券兜底并说明、
        不指定品类时照旧列全部、等级过滤（白金会员能看到奶粉专享券）
   运行：node .qa-ai-act-topic.js（需本地代理 8787 与 MySQL、Edge 可用）
   只读页面状态，不改数据库 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9376;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-acttopic-' + Date.now());
const APP = 'http://127.0.0.1:8787/index.html';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let child;
const results = [];
const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });

(async () => {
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
  await send('Runtime.enable');
  await send('Page.enable');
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

  /* 登录演示账号，活动接口按真实等级返回 */
  const login = await ev(`
    const c = document.querySelector("[data-appdemo]"); if(c) c.click();
    await appDoLogin();
    await new Promise(r=>setTimeout(r,300));
    return !!appCurrentPhone();`);
  check('演示账号已登录', login === true, login);

  /* ---------- 1. 品类 / 品牌识别 ---------- */
  const topic = await ev(`
    return {
      t1: aiActTopicOf("奶粉的优惠券"),
      t2: aiActTopicOf("尿不湿有什么活动"),
      t3: aiActTopicOf("奶瓶的优惠"),
      t4: aiActTopicOf("爱他美的券"),
      t5: aiActTopicOf("有什么优惠")
    };`);
  check('问「奶粉」识别出品类 奶粉', (topic.t1.cats || []).indexOf('奶粉') >= 0, JSON.stringify(topic.t1));
  check('「尿不湿」归并到 纸尿裤', (topic.t2.cats || []).indexOf('纸尿裤') >= 0, JSON.stringify(topic.t2));
  check('「奶瓶」归并到 喂养', (topic.t3.cats || []).indexOf('喂养') >= 0, JSON.stringify(topic.t3));
  check('「爱他美」识别出品牌', (topic.t4.brands || []).indexOf('爱他美') >= 0, JSON.stringify(topic.t4));
  check('不指定品类时不产生主题（照旧列全部）',
    (topic.t5.cats || []).length === 0 && (topic.t5.brands || []).length === 0, JSON.stringify(topic.t5));

  /* ---------- 2. 按主题筛选（统一用全量活动，再切等级，避免依赖演示账号的等级） ---------- */
  const pick = await ev(`
    const res = await fetch(AI_PROXY + "/db/activities", { method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify(Object.assign({}, appDbCfg())) });
    const j = await res.json();
    const all = (j.activities || []).filter(a=>a.status === 1 && a.visible === 1);
    const oldRows = aiActSnap.rows, oldLevel = aiActSnap.level;
    aiActSnap.rows = all;
    const q = s => { const m = aiActAnswer(s, "service"); return { codes:m.rows.map(a=>a.code), say:m.say, exact:m.exact, extra:m.extra }; };
    aiActSnap.level = "普通用户";
    const milk = q("奶粉的优惠券"), diaper = q("纸尿裤的优惠券"), brand = q("爱他美的券"),
          any = q("有什么优惠"), milkAll = q("奶粉有活动吗");
    aiActSnap.level = "白金会员";
    const milkVip = q("奶粉的优惠券");
    aiActSnap.rows = oldRows; aiActSnap.level = oldLevel;
    return { total:all.length, milk, diaper, brand, any, milkAll, milkVip };`);
  check('活动数据已加载（上架且显示）', pick.total > 0, `rows=${pick.total}`);

  check('普通用户问奶粉券：不给纸尿裤 / 辅食 / 玩具券',
    ['YH-004', 'YH-005', 'YH-006', 'YH-007'].every(c => pick.milk.codes.indexOf(c) < 0), pick.milk.codes.join(','));
  check('普通用户问奶粉券：全场通用券仍然保留（新人券）',
    pick.milk.codes.indexOf('YH-001') >= 0, pick.milk.codes.join(','));
  check('普通用户问奶粉券：说明「没有奶粉专属」并给出替代',
    pick.milk.exact === 0 && pick.milk.say.indexOf('没有「奶粉」专属') >= 0 && pick.milk.say.indexOf('全场通用') >= 0,
    `${pick.milk.say} exact=${pick.milk.exact}`);

  check('问纸尿裤券：给出纸尿裤券并排在前面',
    pick.diaper.codes[0] === 'YH-005' && pick.diaper.exact >= 1, `${pick.diaper.codes.join(',')} exact=${pick.diaper.exact}`);
  check('问纸尿裤券：文案点明「纸尿裤」且带上通用券',
    pick.diaper.say.indexOf('「纸尿裤」') >= 0 && pick.diaper.say.indexOf('全场通用') >= 0, pick.diaper.say);

  check('问品牌券：只留品牌相关与全场通用',
    pick.brand.codes.indexOf('YH-005') < 0 && pick.brand.say.indexOf('「爱他美」') >= 0, pick.brand.say);

  check('不指定品类时照旧列出全部优惠券（≥3 张）',
    pick.any.codes.length >= 3 && pick.any.say.indexOf('可参加的活动都在下面啦') >= 0,
    `${pick.any.codes.join(',')} / ${pick.any.say}`);

  check('问「奶粉有活动吗」：给出奶粉的满减 / 拼团，不给纸尿裤活动',
    pick.milkAll.codes.indexOf('PT-004') < 0
      && (pick.milkAll.codes.indexOf('MJ-001') >= 0 || pick.milkAll.codes.indexOf('PT-003') >= 0),
    pick.milkAll.codes.join(','));

  /* ---------- 3. 等级过滤：白金会员能看到奶粉专享券 ---------- */
  check('白金会员问奶粉券：出现奶粉专享券 YH-004',
    pick.milkVip.codes.indexOf('YH-004') >= 0, pick.milkVip.codes.join(','));
  check('白金会员问奶粉券：仍不夹带纸尿裤券',
    pick.milkVip.codes.indexOf('YH-005') < 0, pick.milkVip.codes.join(','));
  check('白金会员问奶粉券：文案说清命中几张 + 通用券',
    pick.milkVip.exact >= 1 && pick.milkVip.say.indexOf('「奶粉」') >= 0
      && pick.milkVip.say.indexOf('全场通用') >= 0, `${pick.milkVip.say} exact=${pick.milkVip.exact}`);

  console.log('\n==== AI 活动主题匹配测试结果 ====');
  results.forEach((r, i) => console.log(`${r.p ? 'PASS' : 'FAIL'}  ${i + 1}. ${r.n}${r.p ? '' : '  → ' + r.extra}`));
  const failed = results.filter(r => !r.p).length;
  console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed}，失败 ${failed}`);

  try { child.kill(); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch(e => {
  console.error(e);
  try { child && child.kill(); } catch (_) {}
  process.exit(1);
});
