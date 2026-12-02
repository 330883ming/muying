/* 商家管理 - 商品统计
   覆盖：t_merchant 表结构、商品归属完整性、售后单商品主键、
        统计字段口径（商品种类/数量/收藏/转发/交易额/订单/退单/退单率）、
        信誉与等级自动计算、菜单位置与页面渲染、搜索/筛选/排序/重置/导出/空态。
   运行：node .qa-merchant.js（需本地代理 8787、MySQL、Edge）
   说明：只读统计，不写入业务数据；页面态测试后会把 mgState 还原。 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MYSQL = 'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe';
const ADMIN = 'http://127.0.0.1:8787/admin.html';
const CFG = { host: '127.0.0.1', user: 'root', password: 'm240511', database: 'mama_shop' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (n, p, extra) => results.push({ n, p, extra: extra === undefined ? '' : String(extra) });
const kids = [];

function mysql(sql) {
  return execFileSync(MYSQL, ['-h127.0.0.1', '-uroot', '--default-character-set=utf8mb4', 'mama_shop', '-r', '-N', '-e', sql],
    { env: Object.assign({}, process.env, { MYSQL_PWD: 'm240511' }), encoding: 'utf8' });
}
const num = sql => Number(String(mysql(sql)).trim()) || 0;
const val = sql => String(mysql(sql)).trim();
const post = async (p, body) => {
  const r = await fetch('http://127.0.0.1:8787' + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, CFG, body))
  });
  return r.json();
};

async function boot(url, port) {
  const profile = path.join(os.tmpdir(), 'wb-qa-mg-' + port + '-' + Date.now());
  fs.rmSync(profile, { recursive: true, force: true });
  const child = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--window-size=1600,1080', '--force-device-scale-factor=1', url], { stdio: 'ignore' });
  kids.push(child);
  let target;
  for (let i = 0; i < 90; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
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
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails.exception && (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value);
      throw new Error(d || r.exceptionDetails.text);
    }
    return r.result.value;
  };
  for (let i = 0; i < 120; i++) {
    try {
      const st = await ev('return location.href + "|" + document.readyState');
      if (st.indexOf('127.0.0.1:8787') >= 0 && st.split('|')[1] === 'complete') break;
    } catch (_) {}
    await sleep(200);
  }
  return { child, ws, send, ev };
}

/* 与服务端完全一致的口径，用来重算某一家商家的统计值 */
const dealSql = mid => `SELECT CONCAT(COUNT(DISTINCT li.order_no),'|',ROUND(COALESCE(SUM(li.amount*li.q/NULLIF(li.lq,0)),0),2),'|',COALESCE(SUM(li.q),0))
  FROM (SELECT o.order_no,o.amount,it.gid,it.q,SUM(it.q) OVER (PARTITION BY o.order_no) lq
    FROM t_orders o JOIN JSON_TABLE(COALESCE(o.items,JSON_ARRAY()),'$[*]'
      COLUMNS(gid BIGINT PATH '$.id', q INT PATH '$.q')) it
    WHERE o.status NOT IN ('已取消','已退款','待付款')) li
  JOIN t_goods g ON g.id=li.gid WHERE g.merchant_id=${mid}`;

(async () => {
  let ui = null;
  try {
    /* ---------- 1. 表结构 ---------- */
    check('表结构：t_merchant 已创建',
      num("SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_merchant'") === 1);
    check('表结构：商品表新增 merchant_id 归属商家',
      num("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_goods' AND COLUMN_NAME='merchant_id'") === 1);
    check('表结构：merchant_id 建了索引',
      num("SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_goods' AND INDEX_NAME='idx_goods_merchant'") >= 1);
    check('表结构：售后单新增 goods_id（退单可归到商品）',
      num("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='mama_shop' AND TABLE_NAME='t_order_aftersale' AND COLUMN_NAME='goods_id'") === 1);
    check('数据：所有商品都有有效归属商家',
      num(`SELECT COUNT(*) FROM t_goods g LEFT JOIN t_merchant m ON m.id=g.merchant_id WHERE m.id IS NULL`) === 0,
      'orphan=' + num('SELECT COUNT(*) FROM t_goods g LEFT JOIN t_merchant m ON m.id=g.merchant_id WHERE m.id IS NULL'));
    check('数据：商家共 10 家且都有商品',
      num('SELECT COUNT(*) FROM t_merchant') === 10
      && num('SELECT COUNT(*) FROM (SELECT merchant_id FROM t_goods GROUP BY merchant_id) x') === 10,
      'merchants=' + num('SELECT COUNT(*) FROM t_merchant'));
    check('数据：每个商家的主营品牌都能命中商品',
      num(`SELECT COUNT(*) FROM t_merchant m WHERE m.id>1 AND m.brand_scope<>''
        AND NOT EXISTS (SELECT 1 FROM t_goods g JOIN t_merchant x ON x.id=g.merchant_id
          WHERE x.id=m.id AND FIND_IN_SET(g.brand,m.brand_scope)>0)`) === 0);

    /* ---------- 2. 接口口径 ---------- */
    const api = await post('/db/merchants', {});
    check('接口：/db/merchants 返回成功', api.ok === true, api.error || '');
    check('接口：商家行数与表一致', (api.rows || []).length === num('SELECT COUNT(*) FROM t_merchant'),
      (api.rows || []).length);
    const sum = api.summary || {};
    check('接口：summary 商品总数与 t_goods 一致', Number(sum.goods) === num('SELECT COUNT(*) FROM t_goods'),
      sum.goods + ' vs ' + num('SELECT COUNT(*) FROM t_goods'));
    check('接口：summary 商品种类与库内去重类目一致',
      Number(sum.cats) === num('SELECT COUNT(DISTINCT category) FROM t_goods'), sum.cats);
    check('接口：summary 订单数与有效订单聚合一致',
      Number(sum.orders) === num(`SELECT COUNT(DISTINCT o.order_no) FROM t_orders o
        JOIN JSON_TABLE(COALESCE(o.items,JSON_ARRAY()),'$[*]'
          COLUMNS(gid BIGINT PATH '$.id')) it ON TRUE
        JOIN t_goods g ON g.id=it.gid
        WHERE o.status NOT IN ('已取消','已退款','待付款')`),
      sum.orders);
    check('接口：summary 退单数与有效售后单一致',
      Number(sum.refunds) === num("SELECT COUNT(*) FROM t_order_aftersale WHERE status<>'已拒绝' AND goods_id IS NOT NULL"),
      sum.refunds);
    check('接口：退单率 = 退单数 / 订单数',
      Math.abs(Number(sum.refund_rate) - (sum.orders ? Math.round(sum.refunds * 1000 / sum.orders) / 10 : 0)) < 0.05,
      sum.refund_rate + '%');

    const rows = (api.rows || []).slice().sort((a, b) => a.id - b.id);
    let goodsOk = true, catOk = true, favOk = true, dealOk = true, refundOk = true, creditOk = true, rateOk = true;
    for (const r of rows) {
      const g = num(`SELECT COUNT(*) FROM t_goods WHERE merchant_id=${r.id}`);
      if (Number(r.goods) !== g || Number(r.on_sale) + Number(r.off_sale) !== g) goodsOk = false;
      const cats = num(`SELECT COUNT(DISTINCT category) FROM t_goods WHERE merchant_id=${r.id}`);
      if (Number(r.cats) !== cats) catOk = false;
      const fav = num(`SELECT COALESCE(SUM(favorite),0) FROM t_goods WHERE merchant_id=${r.id}`);
      const sh = num(`SELECT COALESCE(SUM(share),0) FROM t_goods WHERE merchant_id=${r.id}`);
      if (Number(r.favorite) !== fav || Number(r.share) !== sh) favOk = false;
      const d = val(dealSql(r.id)).split('|');
      if (Number(d[0]) !== Number(r.orders) || Math.abs(Number(d[1]) - Number(r.gmv)) > 0.05) dealOk = false;
      const rf = num(`SELECT COUNT(*) FROM t_order_aftersale a JOIN t_goods g ON g.id=a.goods_id
        WHERE g.merchant_id=${r.id} AND a.status<>'已拒绝'`);
      if (Number(r.refunds) !== rf) refundOk = false;
      const expectRate = Number(r.orders) ? Math.round(Number(r.refunds) * 1000 / Number(r.orders)) / 10 : 0;
      if (Math.abs(Number(r.refund_rate) - expectRate) > 0.05) rateOk = false;
      const base = num(`SELECT base_credit FROM t_merchant WHERE id=${r.id}`);
      let c = base + (Number(r.rv_rate) - 80) * 0.3 + Math.min(6, Number(r.orders) * 0.1) - Number(r.refund_rate) * 0.5;
      c = Math.max(0, Math.min(100, Math.round(c * 10) / 10));
      if (Math.abs(c - Number(r.credit)) > 0.15) creditOk = false;
    }
    check('接口：每家商品数量与在售/下架拆分都对得上', goodsOk);
    check('接口：商品种类 = 该商家去重类目数', catOk);
    check('接口：收藏量 / 转发量 = 商品表求和', favOk);
    check('接口：交易额 / 订单数按订单明细分摊重算一致', dealOk);
    check('接口：退单数按售后单商品归属统计一致', refundOk);
    check('接口：退单率逐家重算一致', rateOk);
    check('接口：信誉分与「基础分+好评率+订单量-退单率」公式一致', creditOk);

    const levelOf = c => c >= 86 ? '钻石商家' : c >= 80 ? '金牌商家' : c >= 74 ? '银牌商家' : c >= 68 ? '铜牌商家' : '普通商家';
    check('接口：商家等级按信誉分自动分档', rows.every(r => r.level === levelOf(Number(r.credit))),
      rows.map(r => r.credit + r.level).join(' '));
    check('接口：等级分布覆盖多个档位（不是清一色）',
      new Set(rows.map(r => r.level)).size >= 3, [...new Set(rows.map(r => r.level))].join('/'));

    /* ---------- 3. 后台页面 ---------- */
    ui = await boot(ADMIN, 9461);
    await ui.ev(`document.querySelector('#opLoginName').value='emp0001';
      document.querySelector('#opLoginPwd').value='123456';
      document.querySelector('#loginBtn').click(); return 1;`);
    await sleep(2800);
    await ui.ev(`switchPage('merchant'); return 1;`);
    await sleep(1600);

    const order = await ui.ev(`return [...document.querySelectorAll('#menu [data-page]')].map(b=>b.dataset.page);`);
    const im = order.indexOf('merchant'), ig = order.indexOf('goods');
    check('菜单：商家管理 › 商品统计 排在商品管理之前', im >= 0 && ig >= 0 && im < ig, order.join(' > '));

    const page = await ui.ev(`return {
      page: state.page,
      rows: mgState.rows.length,
      kpi: document.querySelectorAll('#merchantBody .svcstat-kpi').length,
      tr: document.querySelectorAll('#merchantBody .mg-table tbody tr').length,
      td: (document.querySelector('#merchantBody .mg-table tbody tr')||{children:[]}).children.length,
      groups: [...document.querySelectorAll('#merchantBody .mg-h1 th')].map(th=>th.textContent.trim()),
      heads: [...document.querySelectorAll('#merchantBody .mg-h2 th')].map(th=>th.textContent.trim()),
      title: (document.querySelector('#pg-merchant h2')||{}).textContent||'',
      cnt: (document.querySelector('#mgCnt')||{}).textContent||'',
      hasBatTip: document.querySelector('#merchantBody').textContent.indexOf('初始化商家数据') >= 0
    };`);
    check('页面：默认进入商品统计页', page.page === 'merchant');
    check('页面：KPI 五张卡（商家/商品/收藏转发/交易额/退单率）', page.kpi === 5, page.kpi);
    check('页面：表格按商家逐行渲染', page.tr === 10, page.tr);
    check('页面：每行 11 列（商家/等级/信誉 + 商品 4 + 交易 1 + 行为 3）', page.td === 11, page.td);
    check('页面：表头分三组「商品数据 / 交易数据 / 行为数据」',
      page.groups.indexOf('商品数据') >= 0 && page.groups.indexOf('交易数据') >= 0 && page.groups.indexOf('行为数据') >= 0,
      page.groups.join('/'));
    check('页面：二级表头包含全部必展示字段',
      ['商品种类','商品数量','收藏量','转发量','交易额','订单数','退单数','退单率'].every(h => page.heads.indexOf(h) >= 0),
      page.heads.join('/'));
    check('页面：标题带商家总数', /共 10 家/.test(page.cnt), page.cnt);

    const cell = await ui.ev(`const tr=document.querySelectorAll('#merchantBody .mg-table tbody tr')[0];
      return { name:(tr.children[0].querySelector('.mg-name')||{}).textContent||'',
        lv:(tr.children[1].textContent||'').trim(),
        credit:(tr.children[2].textContent||'').trim(),
        money:(tr.children[7].textContent||'').trim(),
        rate:(tr.children[10].textContent||'').trim() };`);
    check('页面：商家行有名称 + 等级徽章 + 信誉分',
      cell.name.length > 1 && /商家/.test(cell.lv) && /^\d+(\.\d)?$/.test(cell.credit.replace(/[^\d.]/g, '').slice(0, 4)),
      JSON.stringify(cell));
    check('页面：交易额带 ¥、退单率带 %',
      /^¥[\d,]+\.\d{2}$/.test(cell.money) && /%$/.test(cell.rate), cell.money + ' / ' + cell.rate);

    /* ---------- 4. 筛选 / 排序 / 重置 ---------- */
    const search = await ui.ev(`const q=document.querySelector('#mgQ'); q.value='奶粉';
      q.dispatchEvent(new Event('input',{bubbles:true}));
      await new Promise(r=>setTimeout(r,300));
      return { tr: document.querySelectorAll('#merchantBody .mg-table tbody tr').length,
        foot: (document.querySelector('#merchantBody .g-foot')||{}).textContent||'' };`);
    check('筛选：搜「奶粉」只留下命中的商家', search.tr > 0 && search.tr < 10, search.tr + ' 行');
    check('筛选：底部提示已筛选数量', /已筛选/.test(search.foot), search.foot.trim().slice(0, 40));

    const lv = await ui.ev(`const q=document.querySelector('#mgQ'); q.value='';
      q.dispatchEvent(new Event('input',{bubbles:true}));
      const s=document.querySelector('#mgLevel'); s.value='diamond';
      s.dispatchEvent(new Event('change',{bubbles:true}));
      await new Promise(r=>setTimeout(r,300));
      const rows=[...document.querySelectorAll('#merchantBody .mg-table tbody tr')];
      return { n: rows.length, all: rows.every(tr=>/钻石/.test(tr.children[1].textContent)) };`);
    check('筛选：按等级只显示该档商家', lv.n >= 1 && lv.all, lv.n + ' 家');

    const sort = await ui.ev(`const s=document.querySelector('#mgLevel'); s.value='';
      s.dispatchEvent(new Event('change',{bubbles:true}));
      const so=document.querySelector('#mgSort'); so.value='refund_rate';
      so.dispatchEvent(new Event('change',{bubbles:true}));
      await new Promise(r=>setTimeout(r,300));
      const rows=[...document.querySelectorAll('#merchantBody .mg-table tbody tr')];
      return { n: rows.length, rates: rows.map(tr=>parseFloat(tr.children[10].textContent)||0) };`);
    check('排序：切到退单率后从高到低排列',
      sort.n === 10 && sort.rates.every((v, i, a) => i === 0 || a[i - 1] >= v),
      sort.rates.join(','));

    const reset = await ui.ev(`const b=document.querySelector('[data-mgop="reset"]');
      if(!b) return { has:false };
      b.click();
      await new Promise(r=>setTimeout(r,300));
      return { has:true, tr: document.querySelectorAll('#merchantBody .mg-table tbody tr').length,
        q:(document.querySelector('#mgQ')||{}).value, lv:(document.querySelector('#mgLevel')||{}).value };`);
    check('筛选：重置后恢复全部商家', reset.has && reset.tr === 10 && reset.q === '' && reset.lv === '',
      JSON.stringify(reset));

    /* ---------- 5. 导出与空态 ---------- */
    const exp = await ui.ev(`let txt='', name='';
      const oldCreate = URL.createObjectURL;
      URL.createObjectURL = (b)=>{ txt='blob'; return 'blob:qa'; };
      const oldClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function(){ name = this.download || ''; };
      mgExport();
      URL.createObjectURL = oldCreate; HTMLAnchorElement.prototype.click = oldClick;
      return { name, toast: (document.querySelector('.toast')||{}).textContent||'' };`);
    check('导出：生成 CSV 且文件名带日期',
      /商家商品统计_\d{4}-\d{2}-\d{2}\.csv/.test(exp.name), exp.name + ' / ' + exp.toast);

    const empty = await ui.ev(`const bak = mgState.rows; mgState.rows = []; renderMerchant();
      const txt = document.querySelector('#merchantBody').textContent;
      mgState.rows = bak; renderMerchant();
      return { tip: txt.indexOf('还没有商家数据') >= 0, restored: document.querySelectorAll('#merchantBody .mg-table tbody tr').length };`);
    check('空态：无商家时提示先执行初始化脚本', empty.tip === true);
    check('空态：数据恢复后重新渲染出行', empty.restored === 10, empty.restored);

    const err = await ui.ev(`const bakR = mgState.rows, bakS = mgState.sum, bakE = mgState.err;
      mgState.rows = []; mgState.sum = null; mgState.err = '表 t_merchant 不存在';
      renderMerchant();
      const txt = document.querySelector('#merchantBody').textContent;
      mgState.rows = bakR; mgState.sum = bakS; mgState.err = bakE; renderMerchant();
      return { tip: txt.indexOf('商家数据读取失败') >= 0 && txt.indexOf('初始化商家数据') >= 0 };`);
    check('异常态：接口失败时给出可操作提示', err.tip === true);

    ui.ws.close(); kids.forEach(k => { try { k.kill(); } catch (_) {} }); ui = null;
  } catch (e) {
    check('用例执行完成（未抛异常）', false, e && e.message);
  } finally {
    if (ui) { try { ui.ws.close(); } catch (_) {} }
    kids.forEach(k => { try { k.kill(); } catch (_) {} });
    const pass = results.filter(r => r.p).length;
    results.forEach(r => console.log(`${r.p ? '✓' : '✗'} ${r.n}${r.extra ? '  →  ' + r.extra : ''}`));
    console.log(`\n${pass}/${results.length} 通过`);
    process.exit(pass === results.length ? 0 : 1);
  }
})();
