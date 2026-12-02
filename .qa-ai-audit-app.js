/* App 端「发布前 AI 初审」测试
   覆盖：审核配置从 t_ai_config(audit) 读取、种草命中「第一」被拦下且不写库、
        结论卡片三要素（结论 / 命中维度 / 理由）、「去修改」清掉结论、
        改写后同一条内容能正常发布并落库、收尾清理测试数据与上传图片
   运行：node .qa-ai-audit-app.js（需本地代理 8787 与 MySQL 可用） */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const PORT = 9393;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-auditapp-' + Date.now());
const URL_APP = 'http://127.0.0.1:8787/index.html';
const SHOT = path.join(os.tmpdir(), 'wb-shot-cm-audit.png');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let child;
const results = [];
const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });

function mysql(sql) {
  return execFileSync(MYSQL, ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4', 'mama_shop', '-e', sql],
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}
const sqlEsc = s => String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const noteCount = () => Number((mysql('SELECT COUNT(*) AS n FROM t_notes;').trim().split('\n')[1] || '0').trim());

const STAMP = Date.now();
const TITLE = 'QA 初审 ' + STAMP;
const BAD_BODY = '这款纸尿裤是全网第一好用的，闭眼买就行，绝对不红屁屁。';
const OK_BODY = '今天给六个月宝宝加了南瓜泥，蒸熟压成泥，吃了两勺没有过敏，记录一下做法。';

(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const before = noteCount();

  child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--window-size=430,900', '--force-device-scale-factor=2', URL_APP], { stdio: 'ignore' });

  let target;
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
      if (target) break;
    } catch (_) {}
    await sleep(250);
  }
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
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception && (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value) || r.exceptionDetails.text);
    return r.result.value;
  }
  const click = sel => ev(`const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return false; el.click(); return true;`);
  const waitFor = async (expr, ms) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      try { if (await ev(expr)) return true; } catch (_) {}
      await sleep(220);
    }
    return false;
  };

  for (let i = 0; i < 80; i++) { try { if (await ev(`return document.readyState`) === 'complete') break; } catch (_) {} await sleep(250); }
  await sleep(2200);

  /* 登录（发布需要登录态） */
  await ev(`
    document.querySelector("#appLoginPhone").value = "13800000001";
    document.querySelector("#appLoginPwd").value = "123456";
    document.querySelector("#appLoginBtn").click();
    return 1;
  `);
  await sleep(2000);

  /* 审核配置：默认覆盖种草/帖子/文章，不覆盖动态 */
  const covers = await ev(`return { note:cmAuditCovers("note"), post:cmAuditCovers("post"),
    article:cmAuditCovers("article"), feed:cmAuditCovers("feed") };`);
  check('审核对象：种草/帖子/文章在范围内，动态默认不审',
    covers.note && covers.post && covers.article && !covers.feed, JSON.stringify(covers));

  /* 从 t_ai_config 读审核规则（后台保存过的维度/监控词） */
  await ev(`await cmAuditSync(); return 1;`);
  const cfg = await ev(`const f=aiAuditFields(); return { dims:aiAuditDims(f), words:aiAuditWords(f), tables:f.tables };`);
  check('发布前从 t_ai_config 读到审核维度与监控词',
    cfg.dims.length >= 4 && cfg.words.includes('第一') && cfg.tables.includes('t_notes'),
    JSON.stringify({ dims: cfg.dims.length, hasFirst: cfg.words.includes('第一'), tables: cfg.tables }));

  /* 打开发布表单：种草 */
  await click('[data-tab-btn="community"]');
  await sleep(1600);
  await click('#cmPubBtn');
  await sleep(600);
  await click('#appSheetPanel [data-cm-pubtype="note"]');
  await sleep(700);

  const filled = await ev(`
    document.querySelector("#cmPubTitle").value = ${JSON.stringify(TITLE)};
    const ta = document.querySelector("#cmPubTa");
    ta.value = ${JSON.stringify(BAD_BODY)};
    ta.dispatchEvent(new Event("input", { bubbles:true }));
    const cv = document.createElement("canvas"); cv.width = 320; cv.height = 240;
    const cx = cv.getContext("2d"); cx.fillStyle = "#F0A93C"; cx.fillRect(0,0,320,240);
    const blob = await new Promise(r => cv.toBlob(r, "image/jpeg", .9));
    await cmPubAddFiles([new File([blob], "qa-audit.jpg", { type:"image/jpeg" })]);
    return { cover: !!cmState.pub.cover, url: cmState.pub.cover || "" };
  `);
  check('发布表单已填好标题/正文/封面', filled.cover && !!filled.url, JSON.stringify(filled));

  /* 1) 含「第一」→ 应被拦下 */
  const beforePost = noteCount();
  await click('#cmPubSend');
  const shown = await waitFor(`const el=document.querySelector("#cmPubAudit"); return !!(el && !el.hidden && /warn|err/.test(el.className));`, 15000);
  const blocked = await ev(`
    const el = document.querySelector("#cmPubAudit");
    const mask = document.querySelector("#appSheetMask");
    return {
      shown: !!(el && !el.hidden), cls: el ? el.className : "",
      text: el ? el.textContent.replace(/\\s+/g," ").trim() : "",
      tags: el ? [...el.querySelectorAll(".cm-au-tag")].map(x=>x.textContent.trim()) : [],
      force: !!(el && el.querySelector('[data-cm-aubtn="force"]')),
      sheetOpen: !!(mask && mask.classList.contains("open"))
    };
  `);
  check('命中「第一」被拦下：结论卡出现且弹层未关闭', shown && blocked.shown && blocked.sheetOpen, JSON.stringify({ cls: blocked.cls, sheetOpen: blocked.sheetOpen }));
  check('结论为「建议人工复核」，并列出命中维度（含虚假宣传）',
    /建议人工复核/.test(blocked.text) && blocked.tags.includes("虚假宣传"), blocked.tags.join('/') + " | " + blocked.text.slice(0, 70));
  check('结论卡写明判定依据与「第一」命中原文',
    /理由/.test(blocked.text) && /第一/.test(blocked.text), blocked.text.slice(0, 120));
  check('复核态提供「去修改」与「仍然发布」两个出口', blocked.force && /去修改/.test(blocked.text), "force=" + blocked.force);
  const btnState = await ev(`const b=document.querySelector("#cmPubSend"); return b ? { disabled:b.disabled, text:b.textContent.trim() } : null;`);
  await sleep(450);
  const shotRes = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(SHOT, Buffer.from(shotRes.data, 'base64'));
  const afterBlock = noteCount();
  check('被拦下时没有写入 t_notes', afterBlock === beforePost, `${beforePost} → ${afterBlock}`);
  check('发布按钮恢复可用（没有卡在「AI 初审中」）',
    !!btnState && !btnState.disabled && /发布种草/.test(btnState.text), JSON.stringify(btnState));

  /* 2) 去修改 → 结论清掉，回到可编辑 */
  await click('[data-cm-aubtn="edit"]');
  await sleep(400);
  const cleared = await ev(`const el=document.querySelector("#cmPubAudit");
    return { hidden: !el || el.hidden, focus: document.activeElement && document.activeElement.id };`);
  check('点「去修改」清掉结论并回到正文', cleared.hidden && cleared.focus === "cmPubTa", JSON.stringify(cleared));

  /* 3) 改成合规内容 → 正常发布 */
  await ev(`
    const ta = document.querySelector("#cmPubTa");
    ta.value = ${JSON.stringify(OK_BODY)};
    ta.dispatchEvent(new Event("input", { bubbles:true }));
    return 1;
  `);
  await click('#cmPubSend');
  const closed = await waitFor(`const m=document.querySelector("#appSheetMask"); return !(m && m.classList.contains("open"));`, 20000);
  const okToast = await ev(`const t=document.querySelector("#toast"); return t?t.textContent.trim():"";`);
  const afterPost = noteCount();
  check('改写后初审通过并成功发布（t_notes +1）', closed && afterPost === beforePost + 1, `closed=${closed} ${beforePost} → ${afterPost}`);
  check('发布成功提示带「初审通过」', /初审通过/.test(okToast), okToast);
  const row = mysql(`SELECT title FROM t_notes WHERE title='${sqlEsc(TITLE)}' ORDER BY id DESC LIMIT 1;`).trim().split('\n')[1] || '';
  check('库里能查到这条种草', row.trim() === TITLE, row.trim());

  /* 4) 图片审核：没配视觉模型时如实标注「图片未审核」 */
  const noVision = await ev(`
    const f = aiAuditFields();
    aiModelConfigs.qwen = null;
    const r = await cmAuditRunAll("note", "干净标题", "今天带宝宝去公园晒太阳，回来睡了两个小时。", [], ["uploads/qa-not-exist.jpg"]);
    return { hasVision: !!aiAuditVisionConfig(), scope:r.scope || "", level:r.level };
  `);
  check('未配置千问视觉密钥：结论标「图片未审核」，文字照常判',
    !noVision.hasVision && /图片未审核/.test(noVision.scope) && noVision.level === "pass",
    JSON.stringify(noVision));

  /* 5) 图片命中导流：与文字结论合并后拦下（视觉调用用桩，避免依赖真实密钥） */
  const imgBlocked = await ev(`
    window.aiVisionCall = async () => ({ raw: JSON.stringify({
      level:"review", dims:["广告导流"], reason:"封面右下角有二维码和微信号",
      action:"换一张不带联系方式的图片后再发" }), ms:1, status:200, tries:1, via:true });
    aiModelConfigs.qwen = { key:"sk-qa", api:"https://dashscope.aliyuncs.com/compatible-mode",
      path:"/v1/chat/completions", model:"qwen", ver:"qwen3-vl-plus", temp:0, maxTok:400, timeout:20, retry:0 };
    cmOpenPublishForm("note");
    await new Promise(r=>setTimeout(r,500));
    document.querySelector("#cmPubTitle").value = ${JSON.stringify('QA 图片初审 ' + STAMP)};
    const ta = document.querySelector("#cmPubTa");
    ta.value = "今天带宝宝去公园晒太阳，回来睡了两个小时，记录一下。";
    ta.dispatchEvent(new Event("input", { bubbles:true }));
    const cv = document.createElement("canvas"); cv.width = 320; cv.height = 240;
    const cx = cv.getContext("2d"); cx.fillStyle = "#8FBF6A"; cx.fillRect(0,0,320,240);
    const blob = await new Promise(r => cv.toBlob(r, "image/jpeg", .9));
    await cmPubAddFiles([new File([blob], "qa-audit-img.jpg", { type:"image/jpeg" })]);
    const cover = cmState.pub.cover || "";
    document.querySelector("#cmPubSend").click();
    return { cover };
  `);
  const imgShown = await waitFor(`const el=document.querySelector("#cmPubAudit"); return !!(el && !el.hidden && /warn|err/.test(el.className));`, 15000);
  const imgCard = await ev(`
    const el = document.querySelector("#cmPubAudit");
    return { text: el ? el.textContent.replace(/\\s+/g," ").trim() : "",
      tags: el ? [...el.querySelectorAll(".cm-au-tag")].map(x=>x.textContent.trim()) : [],
      sheetOpen: !!document.querySelector("#appSheetMask.open") };
  `);
  check('图片命中导流 → 拦在发布前且弹层未关闭',
    imgShown && imgCard.sheetOpen, JSON.stringify({ shown: imgShown, open: imgCard.sheetOpen }));
  check('图片结论合并进卡片：命中「广告导流」、范围写明「文字 + 图片」',
    imgCard.tags.includes("广告导流") && /范围.*文字 \+ 图片/.test(imgCard.text),
    JSON.stringify({ tags: imgCard.tags, text: imgCard.text.slice(-80) }));
  const imgAfter = noteCount();
  check('图片违规时同样没有写入 t_notes', imgAfter === afterPost, `${afterPost} → ${imgAfter}`);
  await sleep(450);
  const shotImg = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(os.tmpdir(), 'wb-shot-cm-audit-img.png'), Buffer.from(shotImg.data, 'base64'));
  if (imgBlocked.cover) { try { fs.unlinkSync(path.join(__dirname, String(imgBlocked.cover).replace(/^\/+/, ''))); } catch (_) {} }

  /* 收尾：删测试数据与上传图片 */
  mysql(`DELETE FROM t_notes WHERE title='${sqlEsc(TITLE)}';`);
  if (filled.url) { try { fs.unlinkSync(path.join(__dirname, String(filled.url).replace(/^\/+/, ''))); } catch (_) {} }
  const finalN = noteCount();
  check('测试数据已清理（t_notes 回到原数量）', finalN === before, `${afterPost} → ${finalN}`);

  const pass = results.filter(r => r.p).length;
  results.forEach(r => console.log((r.p ? 'PASS ' : 'FAIL ') + r.n + (r.p ? '' : '  ← ' + r.extra)));
  console.log(`\n${pass}/${results.length} passed`);
  ws.close();
  child.kill();
  process.exit(pass === results.length ? 0 : 1);
})().catch(e => { console.error('ERROR', e.message); try { child && child.kill(); } catch (_) {} process.exit(1); });
