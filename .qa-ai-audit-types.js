/* App 端「按内容类型取审核规则」测试
   覆盖：运营端下发的 types 按发布位置取用（种草拿种草那套、文章拿文章那套）、
        没配类型时退回通用规则、审核范围（tables）仍然决定哪些发布要审、
        本地预审用的是该类型的监控词、结论里带类型名
   运行：node .qa-ai-audit-types.js（需本地代理 8787） */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9407;
const PROFILE = path.join(os.tmpdir(), 'wb-qa-audittypes-' + Date.now());
const URL_APP = 'http://127.0.0.1:8787/index.html';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let child;
const results = [];
const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });

(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--window-size=430,900', URL_APP], { stdio: 'ignore' });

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
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value)) || r.exceptionDetails.text);
    return r.result.value;
  }
  for (let i = 0; i < 80; i++) { try { if (await ev('return document.readyState') === 'complete') break; } catch (_) {} await sleep(200); }
  await sleep(800);

  /* 用运营端真实下发的结构（types 里五种内容各一套）直接灌进内存，避开网络不确定性 */
  const got = await ev(`
    aiSceneData = aiSceneData || {};
    aiSceneData.audit = {
      avatar:"🛡️", name:"小芽 AI 内容审核", model:"deepseek",
      tables:["t_notes","t_posts","t_article"],
      quick:"通用维度A\\n通用维度B", system:"通用规则", fallback:"通用处置", routeWords:"通用词",
      types:{
        note:{ quick:"虚假宣传\\n广告导流", system:"种草审核员：重点看软广与功效", fallback:"种草拿不准转人工", routeWords:"内部价 医院同款" },
        article:{ quick:"来源存疑\\n软文导流", system:"文章审核员：重点看来源与引用", fallback:"文章拿不准转人工", routeWords:"转载 文献" },
        post:{ quick:"人身攻击", system:"帖子审核员", fallback:"", routeWords:"挂人" }
      }
    };
    const note = aiAuditFields("note"), art = aiAuditFields("article"), none = aiAuditFields();
    return {
      noteSys: note.system, noteDims: String(note.quick).split("\\n"),
      artSys: art.system, artDims: String(art.quick).split("\\n"),
      defSys: none.system, defDims: String(none.quick).split("\\n"),
      noteWords: note.routeWords,
      coversNote: cmAuditCovers("note"), coversPost: cmAuditCovers("post"),
      coversFeed: cmAuditCovers("feed"), coversArticle: cmAuditCovers("article"),
      tables: note.tables
    };
  `);
  check('种草取「种草」那套规则（提示词 / 维度都是种草的）',
    got.noteSys.indexOf('种草审核员') >= 0 && got.noteDims.join('/') === '虚假宣传/广告导流', got.noteSys.slice(0, 16));
  check('文章取「文章」那套规则，与种草互不相同',
    got.artSys.indexOf('文章审核员') >= 0 && got.artSys !== got.noteSys && got.artDims[0] === '来源存疑', got.artSys.slice(0, 16));
  check('不传类型时退回通用规则（兼容旧调用）',
    got.defSys === '通用规则' && got.defDims[0] === '通用维度A', got.defSys);
  check('监控词跟着类型走（种草是 内部价 / 医院同款）',
    got.noteWords.indexOf('内部价') >= 0 && got.noteWords.indexOf('通用词') < 0, got.noteWords);

  /* 审核范围仍由共用的 tables 决定：动态没勾就不审 */
  check('审核范围按共用 tables：种草/帖子/文章要审，动态不审',
    got.coversNote && got.coversPost && got.coversArticle && !got.coversFeed,
    JSON.stringify({ note: got.coversNote, post: got.coversPost, article: got.coversArticle, feed: got.coversFeed }));

  const run = await ev(`
    const r = await cmAuditRunAll("note", "标题", "想要的姐妹找我拿内部价，微信私聊", [], []);
    const art = await cmAuditRunAll("article", "标题", "想要的姐妹找我拿内部价，微信私聊", [], []);
    return { note: { level:r.level, dims:r.dims, type:r.typeName, src:r.src },
             art: { level:art.level, dims:art.dims, type:art.typeName } };
  `);
  check('本地预审用的是种草那套监控词，且结论标出「种草」',
    run.note.level !== 'pass' && run.note.type === '种草' && run.note.dims.length > 0,
    JSON.stringify(run.note));
  check('同一条内容按文章规则判时类型名不同（规则没串用）',
    run.art.type === '文章' && run.art.type !== run.note.type, JSON.stringify(run.art));

  console.log('\n==== App 按内容类型取审核规则 测试结果 ====');
  results.forEach((r, i) => console.log(`${r.p ? 'PASS' : 'FAIL'}  ${i + 1}. ${r.n}${r.p ? '' : '  → ' + r.extra}`));
  const failed = results.filter(r => !r.p).length;
  console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed}，失败 ${failed}`);

  try { await send('Browser.close'); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch(async err => {
  console.error('测试异常:', err && err.message || err);
  try { child && child.kill(); } catch (_) {}
  process.exit(2);
});
