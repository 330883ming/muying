#!/usr/bin/env node
/* 冒烟测试（替代此前 61 个一次性 CDP 脚本）
 *
 * 做法：无头 Edge 实开三个页面，收集 JS 异常，核对关键 DOM。
 *   node tests/smoke.js
 *
 * 前置：本地服务已在 127.0.0.1:8787 运行（双击「启动应用.bat」）
 * 依赖：零依赖 —— 只用 Node 内置模块，Node 22+ 自带全局 WebSocket
 * 退出码：0 全通过 / 1 有异常
 */
const http = require("http");
const os = require("os");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const BASE = process.env.SMOKE_BASE || "http://127.0.0.1:8787";
const DEBUG_PORT = Number(process.env.SMOKE_CDP_PORT) || 9377;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const EDGE_CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"
];

function findBrowser() {
  for (const p of EDGE_CANDIDATES) if (fs.existsSync(p)) return p;
  throw new Error("找不到 Edge / Chrome，请安装其一或设置 SMOKE_BROWSER 环境变量");
}

function get(port, p) {
  return new Promise((res, rej) => {
    const r = http.request({ host: "127.0.0.1", port, path: p, timeout: 3000 }, x => {
      let d = ""; x.on("data", c => d += c);
      x.on("end", () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } });
    });
    r.on("error", rej); r.on("timeout", () => r.destroy(new Error("timeout"))); r.end();
  });
}

const PAGES = [
  {
    name: "App 端", url: BASE + "/index.html", settle: 3500,
    probes: {
      "页面容器 .page": "document.querySelectorAll('.page').length",
      "在售商品卡": "document.querySelectorAll('[data-pid], .gcard, .p-card').length",
      "AI 入口按钮": "document.querySelectorAll('.ai-chip, .ai-entry, [data-ai]').length"
    }
  },
  {
    name: "运营后台", url: BASE + "/admin.html", settle: 4500,
    seed: "localStorage.setItem('mama_op_session', JSON.stringify({login_name:'emp0001',name:'陈小芽',role:'超级管理员'}));",
    probes: {
      "菜单项": "document.querySelectorAll('#menu .m-item').length",
      "页面清单 PAGES": "typeof PAGES!=='undefined'?PAGES.length:-1",
      "侧栏存在": "!!document.querySelector('.side')"
    }
  },
  {
    name: "门户", url: BASE + "/portal.html", settle: 4000,
    probes: {
      "iframe": "document.querySelectorAll('iframe').length",
      "分段按钮": "document.querySelectorAll('.seg button').length"
    }
  }
];

(async () => {
  // 1) 服务在线？
  try {
    await get(DEBUG_PORT, "/json/version").catch(() => {});
    const health = await new Promise((res, rej) => {
      http.get(BASE + "/health", r => { let d = ""; r.on("data", c => d += c); r.on("end", () => res(d)); })
        .on("error", rej);
    });
    console.log("服务 /health: " + health.trim());
  } catch (e) {
    console.error("本地服务未运行（" + BASE + "）。请先双击「启动应用.bat」，再重跑本脚本。");
    process.exit(1);
  }

  // 2) 起浏览器
  const profile = path.join(os.tmpdir(), "muying-smoke-" + Date.now());
  const proc = spawn(findBrowser(), [
    "--headless=new", "--remote-debugging-port=" + DEBUG_PORT,
    "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check",
    "--window-size=1440,1100", "about:blank"
  ], { stdio: "ignore" });

  let ver = null;
  for (let i = 0; i < 60 && !ver; i++) {
    try { ver = await get(DEBUG_PORT, "/json/version"); } catch (_) { await sleep(250); }
  }
  if (!ver) { proc.kill(); throw new Error("浏览器调试端口未就绪"); }

  let tab = null;
  for (let i = 0; i < 20 && !tab; i++) {
    const list = await get(DEBUG_PORT, "/json/list");
    tab = list.find(t => t.type === "page");
    if (!tab) await sleep(250);
  }

  // 3) 连 CDP
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  const waiters = new Map();
  const errors = [];
  let seq = 0;
  const send = (method, params) => new Promise((res, rej) => {
    const id = ++seq; waiters.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && waiters.has(m.id)) {
      const w = waiters.get(m.id); waiters.delete(m.id);
      m.error ? w.rej(new Error(JSON.stringify(m.error))) : w.res(m.result);
    }
    if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails;
      errors.push((d.exception && (d.exception.description || d.exception.value)) || d.text);
    }
  };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  await send("Runtime.enable");
  await send("Page.enable");

  const evaluate = async expr => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    return r.exceptionDetails
      ? { __err: (r.exceptionDetails.exception || {}).description || r.exceptionDetails.text }
      : r.result.value;
  };

  // 4) 逐页检查
  let failures = 0;
  const rows = [];
  for (const pg of PAGES) {
    errors.length = 0;
    await send("Page.navigate", { url: pg.url });
    await sleep(700);
    if (pg.seed) { await evaluate(pg.seed); await send("Page.reload"); }
    await sleep(pg.settle);

    const line = { page: pg.name, probes: {}, jsErrors: errors.length };
    for (const [label, expr] of Object.entries(pg.probes)) {
      const v = await evaluate(expr);
      if (v && typeof v === "object" && v.__err) { line.probes[label] = "ERR"; failures++; }
      else line.probes[label] = v;
    }
    if (errors.length) {
      failures += errors.length;
      line.errDetail = errors.join(" | ").slice(0, 300);
    }
    rows.push(line);
  }

  ws.close();
  proc.kill();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (_) {}

  // 5) 报告
  console.log("\n页面          探针                                         JS 异常");
  console.log("-".repeat(84));
  for (const r of rows) {
    const p = Object.entries(r.probes).map(([k, v]) => k + "=" + v).join("  ");
    console.log((r.page + " ".repeat(12)).slice(0, 12) + "  " + p.padEnd(46).slice(0, 46) + "  " + (r.jsErrors || "无"));
    if (r.errDetail) console.log("   " + r.errDetail);
  }
  console.log("-".repeat(84));
  console.log(failures === 0 ? "PASS 三个页面均无 JS 异常" : "FAIL 共 " + failures + " 处问题");
  process.exit(failures === 0 ? 0 : 1);
})().catch(err => {
  console.error("FATAL " + err.message);
  process.exit(1);
});
