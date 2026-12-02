/* 零依赖本地服务（转发代理 + 静态站点）
 * 1) /v1/chat/completions → 按 model 前缀转发到 DeepSeek 或阿里云百炼（密钥不落盘、不打印）
 * 2) /db/test → 用本机 mysql 客户端真实连接 MySQL，返回版本与数据表（密码不落盘、不打印）
 * 3) /  → 直接托管本项目页面（portal.html / index.html / admin.html），页面与接口同源，
 *         规避 file:// 下的 CSP、跨域与 localStorage 隔离问题
 * 启动：node proxy.js、双击「启动本地代理.bat」，或由开机自启静默拉起；只监听 127.0.0.1。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const PORT = Number(process.env.DS_PROXY_PORT) || 8787;
const TARGET = 'https://api.deepseek.com/v1/chat/completions';
/* 上游路由：按请求体 model 前缀选供应商；默认仍是 DeepSeek，保证旧调用不回归。
   key 继续走前端 Authorization 透传；如配置 DASHSCOPE_API_KEY，百炼请求可改用环境变量的 key。 */
const UPSTREAMS = {
  deepseek: { host: 'api.deepseek.com', url: 'https://api.deepseek.com/v1/chat/completions', envKey: '' },
  qwen:     { host: 'dashscope.aliyuncs.com', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', envKey: 'DASHSCOPE_API_KEY' }
};
function pickUpstream(model){
  const m = String(model || '').toLowerCase();
  if (/^qwen/.test(m) || /^qwen3/.test(m)) return UPSTREAMS.qwen;
  if (/^deepseek/.test(m)) return UPSTREAMS.deepseek;
  return UPSTREAMS.deepseek;
}
/* ---------- 安全边界：Host 与 Origin 校验 ----------
 * 历史问题（已修）：原来是 Access-Control-Allow-Origin: * 且 /db/* 没有任何鉴权，
 * 意味着你浏览器里随便打开一个网站，它都能跨域 POST 到 127.0.0.1:8787，
 * 把 /db/ai/model/key 返回的 API Key 明文读走（实测可复现）。
 *
 * 现在的规则：
 *   1) Host 必须是本机回环地址，挡住 DNS rebinding（恶意域名解析到 127.0.0.1）；
 *   2) 带 Origin 的请求只放行本机同源页面，其余一律 403；
 *   3) Origin 为 null（file:// 直接双击打开）只允许读取静态资源，
 *      /db/* 与 /upload/* 仍然拒绝——那条降级路径本来就用不了数据库；
 *   4) 不带 Origin 的请求照旧放行，curl / 本地脚本 / 冒烟测试不受影响。
 */
const PORT_STR = String(PORT);
const ALLOWED_ORIGINS = new Set([
  'http://127.0.0.1:' + PORT_STR,
  'http://localhost:' + PORT_STR,
  'http://[::1]:' + PORT_STR
]);
const ALLOWED_HOSTS = new Set([
  '127.0.0.1:' + PORT_STR,
  'localhost:' + PORT_STR,
  '[::1]:' + PORT_STR
]);
const CORS_BASE = {
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
  'Vary': 'Origin'
};
/* 每个响应按该请求的实际 Origin 回显，不再无脑 *
 * res.__cors 在请求入口处按 Origin 计算好；没有它时退回不加 CORS 头。 */
function corsFor(res) {
  return Object.assign({}, CORS_BASE, (res && res.__cors) || {});
}
/* 需要鉴权语义的路径：这些一律不接受 null 来源 */
function isApiPath(p) {
  return p.startsWith('/db/') || p.startsWith('/upload/') || p === '/v1/chat/completions';
}
const MYSQL_BIN = [
  'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe',
  'C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe',
  'C:\\Program Files\\MySQL\\MySQL Server 8.1\\bin\\mysql.exe'
].find(p => fs.existsSync(p)) || 'mysql';
const ts = () => '[' + new Date().toLocaleTimeString('zh-CN') + ']';

/* ---------- 静态站点：让页面与接口同源 ---------- */
const ROOT = __dirname;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf'
};

function serveStatic(pathname, res) {
  let rel;
  try { rel = decodeURIComponent(pathname); }
  catch (_) { rel = pathname; }
  if (rel === '/' || rel === '') rel = '/portal.html';
  const lower = rel.toLowerCase();
  /* 不对外提供服务器源码与本地脚本 */
  if (lower === '/proxy.js' || lower === '/启动本地代理.vbs') {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Forbidden');
  }
  const target = path.join(ROOT, rel);
  const inside = target === ROOT || target.startsWith(ROOT + path.sep);
  if (!inside) { res.writeHead(403, corsFor(res)); return res.end('Forbidden'); }
  const ext = path.extname(target).toLowerCase();
  if (!MIME[ext]) { res.writeHead(403, corsFor(res)); return res.end('Forbidden'); }
  fs.readFile(target, (err, buf) => {
    if (err) {
      res.writeHead(404, { ...corsFor(res), 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not found: ' + rel);
    }
    /* 静态资源保留 CORS：后台若用 file:// 双击打开，页面 fetch 取 /uploads/xxx.jpg
       属于跨域，没有 Access-Control-Allow-Origin 会被浏览器拦成「Failed to fetch」。
       现在不再放开 *，而是按请求 Origin 回显：本机同源页面回显该源，
       file:// 的 null 源也放行（但只限静态资源，见请求入口的 isApiPath 判断）。 */
    res.writeHead(200, {
      ...corsFor(res),
      'Content-Type': MIME[ext],
      'Cache-Control': 'no-store',
      'Content-Length': buf.length
    });
    res.end(buf);
  });
}

function json(res, status, obj) {
  res.writeHead(status, { ...corsFor(res), 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

async function readBody(req, limit = 2 * 1024 * 1024) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) return null;
  }
  return body;
}

/* ---------- 社区发布配图上传 ----------
 * 前端已用 canvas 压到 1280px 内再转 base64，这里只做校验、落盘、回相对地址。
 * 只接受真实图片（按文件头判定，不看扩展名），文件名强制重建，杜绝路径穿越。 */
const UPLOAD_DIR = path.join(ROOT, 'uploads');
const UPLOAD_MAX = 5 * 1024 * 1024;
function uploadExt(buf) {
  if (buf.length > 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return '.jpg';
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return '.png';
  if (buf.length > 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return '.webp';
  if (buf.length > 6 && buf.slice(0, 3).toString('ascii') === 'GIF') return '.gif';
  return '';
}
function saveUpload(body, res) {
  let payload;
  try { payload = JSON.parse(body); }
  catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
  const raw = String(payload.data || '').replace(/^data:[^,]*,/, '');
  if (!raw) return json(res, 400, { ok: false, error: '缺少图片数据' });
  let buf;
  try { buf = Buffer.from(raw, 'base64'); }
  catch (_) { return json(res, 400, { ok: false, error: '图片数据不是合法 base64' }); }
  if (!buf.length) return json(res, 400, { ok: false, error: '图片数据为空' });
  if (buf.length > UPLOAD_MAX) return json(res, 413, { ok: false, error: '单张图片不能超过 5MB' });
  const ext = uploadExt(buf);
  if (!ext) return json(res, 400, { ok: false, error: '只支持 jpg / png / webp / gif 图片' });
  const base = String(payload.name || '').toLowerCase().replace(/\.[^.]+$/, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'img';
  const name = base + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5) + ext;
  try {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
    console.log(ts() + ' UPLOAD OK ' + name + ' ' + Math.round(buf.length / 1024) + 'KB');
    json(res, 200, { ok: true, url: 'uploads/' + name, bytes: buf.length });
  } catch (e) {
    json(res, 500, { ok: false, error: '图片写入失败：' + e.message });
  }
}

/* ---------- 报销发票附件上传：图片 + PDF ----------
 * 发票可能是手机拍照，也可能是电子发票 PDF，所以单独开一个入口，
 * 不复用商品图上传（那边只收图片、单张 5MB）。同样按文件头判定类型，文件名强制重建。 */
const INVOICE_MAX = 10 * 1024 * 1024;
function invoiceExt(buf) {
  const img = uploadExt(buf);
  if (img) return { ext: img, kind: 'image' };
  if (buf.length > 5 && buf.slice(0, 5).toString('ascii') === '%PDF-') return { ext: '.pdf', kind: 'pdf' };
  return '';
}
function saveInvoice(body, res) {
  let payload;
  try { payload = JSON.parse(body); }
  catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
  const raw = String(payload.data || '').replace(/^data:[^,]*,/, '');
  if (!raw) return json(res, 400, { ok: false, error: '缺少附件数据' });
  let buf;
  try { buf = Buffer.from(raw, 'base64'); }
  catch (_) { return json(res, 400, { ok: false, error: '附件数据不是合法 base64' }); }
  if (!buf.length) return json(res, 400, { ok: false, error: '附件内容为空' });
  if (buf.length > INVOICE_MAX) return json(res, 413, { ok: false, error: '单个附件不能超过 10MB' });
  const hit = invoiceExt(buf);
  if (!hit) return json(res, 400, { ok: false, error: '只支持 jpg / png / webp / gif 图片或 PDF' });
  const name = 'inv-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + hit.ext;
  const shown = String(payload.name || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 80);
  try {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
    console.log(ts() + ' INVOICE OK ' + name + ' ' + Math.round(buf.length / 1024) + 'KB');
    json(res, 200, { ok: true, url: 'uploads/' + name, bytes: buf.length, kind: hit.kind, name: shown });
  } catch (e) {
    json(res, 500, { ok: false, error: '附件写入失败：' + e.message });
  }
}

/* ---------- AI 写作技能：上传 skill.md ----------
 * 运营自己写好的技能文件落盘备份到 skills/；前端同时解析出 name/description/正文，
 * 通过 AI 配置同步给 App。只收纯文本，文件名强制重建，杜绝路径穿越。 */
const SKILL_DIR = path.join(ROOT, 'skills');
const SKILL_MAX = 64 * 1024;
function saveSkillUpload(body, res) {
  let payload;
  try { payload = JSON.parse(body); }
  catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
  const content = payload.content;
  if (typeof content !== 'string' || !content.trim())
    return json(res, 400, { ok: false, error: 'skill.md 内容为空' });
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > SKILL_MAX) return json(res, 413, { ok: false, error: '单个 skill.md 不能超过 64KB' });
  const original = String(payload.name || 'skill.md').replace(/\\/g, '/').split('/').pop() || 'skill.md';
  const ext = path.extname(original).toLowerCase();
  if (!['.md', '.markdown', '.txt'].includes(ext))
    return json(res, 400, { ok: false, error: '只支持 .md / .markdown / .txt 文本文件' });
  const base = original.replace(/\.[^.]+$/, '')
    .replace(/[^a-z0-9\u4e00-\u9fa5._-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'skill';
  const name = base + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5) + '.md';
  try {
    fs.mkdirSync(SKILL_DIR, { recursive: true });
    fs.writeFileSync(path.join(SKILL_DIR, name), content, 'utf8');
    console.log(ts() + ' SKILL OK ' + name + ' ' + bytes + 'B');
    json(res, 200, { ok: true, url: 'skills/' + name, bytes });
  } catch (e) {
    json(res, 500, { ok: false, error: 'skill.md 写入失败：' + e.message });
  }
}

/* 真实数据库连接探测：仅允许本机，避免代理被当成任意 MySQL 跳板 */
function dbTest(body, res) {
  let cfg;
  try { cfg = JSON.parse(body); }
  catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }

  const host = String(cfg.host || '').trim();
  const port = String(cfg.port || '').trim();
  const user = String(cfg.user || '').trim();
  const password = String(cfg.password == null ? '' : cfg.password);
  const database = String(cfg.database || '').trim();

  if (!/^(127\.0\.0\.1|localhost|::1)$/i.test(host))
    return json(res, 403, { ok: false, error: '本地代理只允许连接本机 MySQL（127.0.0.1 / localhost）' });
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    return json(res, 400, { ok: false, error: '端口不合法' });
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(user))
    return json(res, 400, { ok: false, error: '用户名不合法' });
  if (!/^[A-Za-z0-9_]{1,64}$/.test(database))
    return json(res, 400, { ok: false, error: '数据库名不合法' });

  const sql = 'SELECT VERSION(), DATABASE(), '
    + '(SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()); SHOW TABLES;';
  const t0 = Date.now();
  execFile(MYSQL_BIN,
    ['-u', user, '-h', host, '-P', port, '-D', database, '-B', '-N', '--default-character-set=utf8mb4', '-e', sql],
    { env: { ...process.env, MYSQL_PWD: password }, timeout: 15000, maxBuffer: 1024 * 1024 },
    (err, stdout, stderr) => {
      const elapsed = Date.now() - t0;
      if (err) {
        const detail = String(stderr || err.message || '连接失败')
          .split(/\r?\n/).map(s => s.trim())
          .filter(s => s && !/^mysql: \[Warning\]/i.test(s)).pop() || err.message;
        console.log(ts() + ' DB TEST FAIL ' + detail);
        return json(res, 200, { ok: false, error: detail, elapsed });
      }
      const lines = String(stdout).split(/\r?\n/).filter(Boolean);
      const head = (lines[0] || '').split('\t');
      const tables = lines.slice(1).map(s => s.trim()).filter(Boolean);
      lastDbCfg = { host, port, user, password, database };
      console.log(ts() + ' DB TEST OK db=' + database + ' tables=' + tables.length + ' ' + elapsed + 'ms');
      json(res, 200, {
        ok: true, version: head[0] || '', database: head[1] || database,
        tableCount: Number(head[2]) || tables.length, tables, elapsed
      });
    });
}

/* ---------- 业务数据读写：商品表 t_goods ---------- */
/* 与 /db/test 一致的安全约束：只允许连本机，密码仅经环境变量传给 mysql 客户端 */
let lastDbCfg = null;  /* 最近一次成功连接；客户端未带密码时兜底，仅存内存 */
function dbParts(cfg) {
  const fb = lastDbCfg || {};
  return {
    host: String((cfg && cfg.host) || fb.host || '127.0.0.1').trim(),
    port: String((cfg && cfg.port) || fb.port || '3306').trim(),
    user: String((cfg && cfg.user) || fb.user || 'root').trim(),
    password: String((cfg && cfg.password) != null ? cfg.password : (fb.password || '')),
    database: String((cfg && cfg.database) || fb.database || 'mama_shop').trim()
  };
}
function dbConn(cfg, sql) {
  const p = dbParts(cfg);
  if (!/^(127\.0\.0\.1|localhost|::1)$/i.test(p.host)) throw new Error('本地服务只允许连接本机 MySQL');
  if (!/^\d{1,5}$/.test(p.port) || Number(p.port) < 1 || Number(p.port) > 65535) throw new Error('端口不合法');
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(p.user)) throw new Error('用户名不合法');
  if (!/^[A-Za-z0-9_]{1,64}$/.test(p.database)) throw new Error('数据库名不合法');
  return {
    parts: p,
    args: ['-u', p.user, '-h', p.host, '-P', p.port, '-D', p.database,
      '-B', '-N', '--raw', '--default-character-set=utf8mb4', '-e', sql],
    env: { ...process.env, MYSQL_PWD: p.password }
  };
}

function runSql(cfg, sql) {
  const c = dbConn(cfg, sql);
  return new Promise((resolve, reject) => {
    execFile(MYSQL_BIN, c.args, { env: c.env, timeout: 20000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || err.message || 'SQL 执行失败')
            .split(/\r?\n/).map(s => s.trim())
            .filter(s => s && !/^mysql: \[Warning\]/i.test(s)).pop() || err.message;
          return reject(new Error(detail));
        }
        lastDbCfg = c.parts;
        resolve(String(stdout));
      });
  });
}

/* 动态读取当前库的全部表名：供后台「数据表多选」实时填充，不再依赖前端写死列表 */
async function dbTables(cfg, res) {
  const t0 = Date.now();
  try {
    const out = await runSql(cfg, 'SHOW TABLES;');
    const tables = String(out).split(/\r?\n/).map(s => s.trim()).filter(Boolean)
      .filter(s => !/^mysql: \[Warning\]/i.test(s));
    console.log(ts() + ' DB TABLES OK count=' + tables.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, tables, database: dbParts(cfg).database, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 读取全部商品：用 JSON_ARRAYAGG 输出合法 JSON，避免中文 / 制表符解析歧义 */
async function dbGoods(cfg, res) {
  /* 评论数取自统一评论表 t_comment 中 target_type='goods' 的「已通过」记录，
     并按商品主键聚合出平均分 / 好评率 / 一条代表评价：
     App 商品详情、运营端商品列表与 AI 导购的口碑推荐都读这一份，避免各算一套。 */
  const sql = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
    SELECT JSON_OBJECT('id',g.id,'name',g.name,'spec',g.spec,'category',g.category,
      'brand',g.brand,'tags',g.tags,
      'price',g.price,'stock',g.stock,'favorite',g.favorite,'share',g.share,
      'comments',COALESCE(r.n,0),'rv_avg',COALESCE(r.avg,0),'rv_rate',COALESCE(r.rate,0),
      'rv_best',COALESCE(r.best,''),
      'merchant_id',COALESCE(g.merchant_id,1),
      'merchant',COALESCE(m.name,'平台自营旗舰店'),
      'merchant_short',COALESCE(m.short_name,'自营'),
      'image',g.image,'status',g.status) AS j
    FROM t_goods g
    LEFT JOIN t_merchant m ON m.id = g.merchant_id
    LEFT JOIN (
      SELECT target_id AS goods_id, COUNT(*) AS n, ROUND(AVG(rating),1) AS avg,
        ROUND(SUM(rating >= 4) * 100 / COUNT(*)) AS rate,
        SUBSTRING_INDEX(GROUP_CONCAT(CASE WHEN rating >= 4 AND content <> '' THEN content END
          ORDER BY created_at DESC SEPARATOR '\\n'), '\\n', 1) AS best
      FROM t_comment WHERE target_type = 'goods' AND status = '已通过' GROUP BY target_id
    ) r ON r.goods_id = g.id
    ORDER BY g.id) x;`;

  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, sql)).trim();
    let goods;
    try { goods = JSON.parse(out); } catch (_) {
      throw new Error('数据库返回不是合法 JSON：' + out.slice(0, 120));
    }
    if (!Array.isArray(goods)) throw new Error('数据库返回格式异常');
    console.log(ts() + ' DB GOODS OK rows=' + goods.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, goods, total: goods.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* ============ 活动：单表 t_activity，type 字段区分六类 ============
 * 管理端六页与 App 活动中心共用这里，避免两处各存一份导致数据不一致。
 * 状态码口径：status=1 上架 / 0 下架；visible=1 显示 / 0 隐藏；
 * state 由服务端按 status + 起止时间统一计算，前端不再各自推断。 */
const ACTIVITY_TYPES = new Set(['满减','满折','满赠券','拼团','秒杀','优惠券']);
function actDate(v, end) {
  const s = String(v == null ? '' : v).trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return 'NULL';
  return sqlStr(s.slice(0,10) + (end ? ' 23:59:59' : ' 00:00:00'), 20);
}
/* ===== 会员等级 / 活动适用人群：三档包含关系 =====
 * 普通用户 = 全部等级可用；会员 = 会员及以上可用；白金会员 = 仅白金会员可用。
 * 因此「当前用户能参加的活动」= 标注人群不高于自己等级的活动：
 *   普通用户 → 只看 普通用户
 *   会员     → 看 普通用户 + 会员
 *   白金会员 → 三档全看
 * 与运营端「活动管理/用户管理」的等级口径完全一致。 */
const ACT_LEVELS = ['普通用户', '会员', '白金会员'];
function normActLevel(v) {
  const s = String(v == null ? '' : v).trim();
  return ACT_LEVELS.includes(s) ? s : '普通用户';
}
function actVisibleAudiences(level) {
  switch (normActLevel(level)) {
    case '白金会员': return ['普通用户', '会员', '白金会员'];
    case '会员':     return ['普通用户', '会员'];
    default:         return ['普通用户'];
  }
}
/* App 端等级以 t_users.level 为准（与用户管理同一字段）；字段为旧值/异常时按积分兜底。
 * 查不到用户（游客或已注销）按最低档「普通用户」处理，只给全场通用活动。 */
async function appUserLevel(cfg, phone) {
  const ph = String(phone == null ? '' : phone).trim();
  if (!/^1\d{10}$/.test(ph)) return '普通用户';
  try {
    const out = (await runSql(cfg, `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
      SELECT JSON_OBJECT('level',COALESCE(level,''),'points',COALESCE(points,0)) AS j
      FROM t_users WHERE phone=${sqlStr(ph, 20)} LIMIT 1) x;`)).trim();
    const arr = JSON.parse(out);
    if (!Array.isArray(arr) || !arr.length) return '普通用户';
    const lv = String(arr[0].level || '').trim();
    if (ACT_LEVELS.includes(lv)) return lv;
    const pts = Number(arr[0].points) || 0;
    return pts >= 800 ? '白金会员' : (pts >= 300 ? '会员' : '普通用户');
  } catch (_) { return '普通用户'; }
}

async function dbActivities(cfg, payload, res) {
  const p = payload || {};
  const where = [];
  let appLevel = null, appAudiences = null;
  const type = String(p.type || '').trim();
  if (type) {
    if (!ACTIVITY_TYPES.has(type)) return json(res, 400, { ok:false, error:'活动类型不合法' });
    where.push(`type=${sqlStr(type, 30)}`);
  }
  /* App 拉活动只取「已上架且显示」的，并按当前登录用户等级过滤适用人群；
     管理端（不传 app）不受等级限制，永远拿到全量活动，便于六页管理与编辑。 */
  if (p.app === true || p.app === 1 || p.app === '1') {
    /* App 只展示还能参加的活动：已上架 + 显示 + 未结束（进行中/未开始），
       已结束即使仍上架也不再出现在活动中心、AI 卡片和领券入口。 */
    where.push('status=1', 'visible=1', '(end_at IS NULL OR end_at >= NOW())');
    appLevel = await appUserLevel(cfg, p.phone || p.userPhone);
    appAudiences = actVisibleAudiences(appLevel);
  } else {
    if (p.status === 0 || p.status === 1 || p.status === '0' || p.status === '1')
      where.push(`status=${Number(p.status) ? 1 : 0}`);
    if (p.visible === 0 || p.visible === 1 || p.visible === '0' || p.visible === '1')
      where.push(`visible=${Number(p.visible) ? 1 : 0}`);
  }
  const kw = String(p.keyword || p.name || '').trim();
  if (kw) {
    const like = sqlStr('%' + kw + '%', 130);
    where.push(`(title LIKE ${like} OR code LIKE ${like} OR goods LIKE ${like})`);
  }
  ['audience','brand','category'].forEach(k => {
    const v = String(p[k] || '').trim();
    if (v) where.push(`${k}=${sqlStr(v, k === 'audience' ? 40 : 60)}`);
  });
  const stateSql = `CASE WHEN status=0 THEN '已下架'
    WHEN start_at IS NOT NULL AND start_at>NOW() THEN '未开始'
    WHEN end_at IS NOT NULL AND end_at<NOW() THEN '已结束'
    ELSE '进行中' END`;
  const sql = `SET SESSION group_concat_max_len=8388608;
    SELECT CONCAT('[',COALESCE(GROUP_CONCAT(JSON_OBJECT(
      'id',id,'code',code,'name',title,'type',type,
      'audience',audience,'brand',brand,'category',category,'goods',goods,
      'start',DATE_FORMAT(start_at,'%Y-%m-%d'),'end',DATE_FORMAT(end_at,'%Y-%m-%d'),
      'start_at',DATE_FORMAT(start_at,'%Y-%m-%d %H:%i:%s'),
      'end_at',DATE_FORMAT(end_at,'%Y-%m-%d %H:%i:%s'),
      'status',status,'visible',visible,'state',${stateSql},
      'threshold',threshold,'off',off_amount,'discount',discount,'gift',gift_amount,
      'people',people,'price',price,'stock',stock,'amount',coupon_amount,
      'created_at',DATE_FORMAT(created_at,'%Y-%m-%d %H:%i:%s')
    ) ORDER BY id DESC SEPARATOR ','),''),']') FROM t_activity${where.length ? ' WHERE ' + where.join(' AND ') : ''};`;
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out); } catch (_) { throw new Error('活动数据返回不是合法 JSON：' + out.slice(0,120)); }
    if (!Array.isArray(rows)) throw new Error('活动数据格式异常');
    /* App 端权威等级过滤：数据库层直接剔除高于当前等级的活动，
       AI 快照、AI 卡片、活动中心三处共用这一份结果，口径不会打架。 */
    if (appAudiences) {
      rows = rows.filter(r => appAudiences.includes(normActLevel(r.audience)));
    }
    const wantState = String(p.state || '').trim();
    if (wantState) rows = rows.filter(r => r.state === wantState);
    const counts = {};
    rows.forEach(a => { counts[a.state] = (counts[a.state] || 0) + 1; });
    console.log(ts() + ' DB ACTIVITIES OK rows=' + rows.length +
      (appLevel ? ' appLevel=' + appLevel + ' audience=' + appAudiences.join('/') : '') +
      ' ' + (Date.now()-t0) + 'ms');
    json(res, 200, { ok:true, activities:rows, total:rows.length, stateCounts:counts,
      level: appLevel, audienceScope: appAudiences, elapsed:Date.now()-t0 });
  } catch (e) {
    json(res, 200, { ok:false, error:e.message, elapsed:Date.now()-t0 });
  }
}
async function dbActivitySave(cfg, rows, res) {
  if (!Array.isArray(rows) || !rows.length)
    return json(res, 400, { ok:false, error:'没有需要保存的活动' });
  if (rows.length > 500)
    return json(res, 413, { ok:false, error:'单次最多保存 500 条活动' });
  const t0 = Date.now();
  try {
    const vals = rows.map(a => {
      const id = Number(a.id) > 0 ? Math.floor(Number(a.id)) : 'NULL';
      const type = String(a.type || '').trim();
      if (!ACTIVITY_TYPES.has(type)) throw new Error('活动类型不合法：' + type);
      const code = String(a.code || '').trim().slice(0, 30);
      if (!code) throw new Error('活动编号不能为空');
      /* 适用人群只允许三档（普通用户/会员/白金会员，包含关系）；
         其余旧值（含已废弃的「全部人群」）一律归一为最宽档「普通用户」，避免旧数据回流 */
      const AUD = ['普通用户', '会员', '白金会员'];
      const audience = AUD.includes(String(a.audience || '').trim()) ? String(a.audience).trim() : '普通用户';
      return '(' + [
        id, sqlStr(code,30), sqlStr(a.name || a.title || '',120), sqlStr(type,30),
        sqlStr(audience,40), sqlStr(a.brand || '全部品牌',60),
        sqlStr(a.category || '全部分类',60), sqlStr(a.goods || '全场商品',255),
        actDate(a.start,false), actDate(a.end,true),
        Number(a.status) === 0 ? 0 : 1, Number(a.visible) === 0 ? 0 : 1,
        sqlNum(a.threshold), sqlNum(a.off), sqlNum(a.discount), sqlNum(a.gift),
        sqlNum(a.people), sqlNum(a.price), sqlNum(a.stock), sqlNum(a.amount)
      ].join(',') + ')';
    }).join(',');
    const sql = `INSERT INTO t_activity
      (id,code,title,type,audience,brand,category,goods,start_at,end_at,status,visible,
       threshold,off_amount,discount,gift_amount,people,price,stock,coupon_amount)
      VALUES ${vals} ON DUPLICATE KEY UPDATE
      code=VALUES(code),title=VALUES(title),type=VALUES(type),audience=VALUES(audience),
      brand=VALUES(brand),category=VALUES(category),goods=VALUES(goods),
      start_at=VALUES(start_at),end_at=VALUES(end_at),status=VALUES(status),visible=VALUES(visible),
      threshold=VALUES(threshold),off_amount=VALUES(off_amount),discount=VALUES(discount),
      gift_amount=VALUES(gift_amount),people=VALUES(people),price=VALUES(price),
      stock=VALUES(stock),coupon_amount=VALUES(coupon_amount),updated_at=NOW();`;
    await runSql(cfg, sql);
    console.log(ts() + ' DB ACTIVITY SAVE OK rows=' + rows.length + ' ' + (Date.now()-t0) + 'ms');
    json(res, 200, { ok:true, saved:rows.length, elapsed:Date.now()-t0 });
  } catch (e) {
    json(res, 200, { ok:false, error:e.message, elapsed:Date.now()-t0 });
  }
}

/* 读取订单：App「我的-全部订单」数据源。
   返回 orders（含明细 items JSON）与 statusCounts（按状态聚合，供入口角标用）。
   历史状态「已发货」在服务端归一到「待收货」，保持状态机口径一致。 */
async function dbOrders(cfg, payload, res) {
  /* 数据隔离：App 端带登录手机号，只看自己的订单；运营端不传，看全表。
     传了手机号但格式非法时返回空列表，绝不退化成全表，避免越权看到他人订单。 */
  let where = '';
  const hasPhone = !!(payload && Object.prototype.hasOwnProperty.call(payload, 'phone'));
  const rawPhone = hasPhone ? String(payload.phone == null ? '' : payload.phone).trim() : '';
  if (hasPhone) {
    /* 空串 = App 未登录；非法格式 = 参数伪造。两种情况都返回空，绝不退化成全表。
       运营端不传 phone 字段，才看全表。 */
    if (!/^1\d{10}$/.test(rawPhone))
      return json(res, 200, { ok:true, orders:[], statusCounts:{}, total:0 });
    where = ` WHERE phone=${sqlStr(rawPhone, 20)}`;
  }
  /* MySQL 8 的 JSON_ARRAYAGG 不保证派生表里的 ORDER BY 生效，改用 GROUP_CONCAT(... ORDER BY ...)
     保证「最近订单」真的是最近下单的，客服查单/订单页角标才不会拿旧单当最新。 */
  try { await ensureOrderRemark(cfg); } catch (_) {}
  const sql = `SET SESSION group_concat_max_len=8388608;
    SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
      'id',id,'order_no',order_no,'user_name',user_name,'phone',phone,
      'remark',COALESCE(remark,''),
      'items',COALESCE(items,JSON_ARRAY()),'qty',qty,
      'goods_amount',goods_amount,'discount',discount,'freight',freight,'amount',amount,
      'pay_method',pay_method,
      'status',CASE WHEN status='已发货' THEN '待收货' ELSE status END,
      'address',address,
      'reviewed_ids',(SELECT COALESCE(JSON_ARRAYAGG(r.target_id),JSON_ARRAY())
        FROM t_comment r WHERE r.target_type='goods' AND r.order_no = t_orders.order_no),
      'aftersale',COALESCE((SELECT JSON_OBJECT(
          'state',CASE a.status WHEN '已同意' THEN '处理中' WHEN '已拒绝' THEN '已驳回' ELSE a.status END,
          'ticket',a.ticket_no,'type',a.type,'amount',a.amount,'qty',a.qty,
          'remark',COALESCE(a.remark,''),'agent',COALESCE(a.agent,''),
          'handle_at',IFNULL(DATE_FORMAT(a.handle_at,'%Y-%m-%d %H:%i'),''),
          'cnt',(SELECT COUNT(*) FROM t_order_aftersale b WHERE b.order_no = a.order_no))
        FROM t_order_aftersale a WHERE a.order_no = t_orders.order_no
        ORDER BY a.apply_at DESC, a.id DESC LIMIT 1), JSON_OBJECT()),
      'created_at',DATE_FORMAT(created_at,'%Y-%m-%d %H:%i:%s')
    ) ORDER BY created_at DESC, id DESC SEPARATOR ','),''),']') FROM t_orders${where};`;
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, sql)).trim();
    let orders;
    try { orders = JSON.parse(out); } catch (_) {
      throw new Error('数据库返回不是合法 JSON：' + out.slice(0, 120));
    }
    if (!Array.isArray(orders)) throw new Error('数据库返回格式异常');
    const statusCounts = {};
    orders.forEach(o => {
      const s = o.status || '未知';
      statusCounts[s] = (statusCounts[s] || 0) + 1;
      /* 售后单摘要摊平到订单行，App 订单卡与运营端订单页直接读，不用再单独查一次售后表 */
      const a = (o.aftersale && typeof o.aftersale === 'object') ? o.aftersale : {};
      o.afs_state = a.state ? afsNormState(a.state) : '';
      o.afs_ticket = a.ticket || '';
      o.afs_type = a.type || '';
      o.afs_cnt = Number(a.cnt) || 0;
      if (o.afs_state) statusCounts['售后·' + o.afs_state] = (statusCounts['售后·' + o.afs_state] || 0) + 1;
    });
    console.log(ts() + ' DB ORDERS OK rows=' + orders.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok:true, orders, statusCounts, total:orders.length, elapsed:Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok:false, error:e.message, elapsed:Date.now() - t0 });
  }
}

/* 删除商品：只接受正整数 id，写回本机 t_goods */
async function dbGoodsDelete(cfg, ids, res) {
  if (!Array.isArray(ids) || !ids.length)
    return json(res, 400, { ok:false, error:'没有需要删除的商品' });
  if (ids.length > 500)
    return json(res, 413, { ok:false, error:'单次最多删除 500 条' });
  const clean = ids.map(Number).filter(n => Number.isInteger(n) && n > 0);
  if (!clean.length) return json(res, 400, { ok:false, error:'商品 ID 不合法' });
  const sql = `DELETE FROM t_goods WHERE id IN (${clean.join(',')}); SELECT ROW_COUNT();`;
  const t0 = Date.now();
  try {
    const out = await runSql(cfg, sql);
    const lines = String(out).split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    const rowCount = Number(lines[lines.length - 1]);
    const deleted = Number.isFinite(rowCount) ? rowCount : clean.length;
    console.log(ts() + ' DB GOODS DELETE OK ids=' + clean.join(',') + ' rows=' + deleted);
    json(res, 200, { ok:true, deleted, ids:clean, elapsed:Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok:false, error:e.message, elapsed:Date.now() - t0 });
  }
}

/* 字符串按 MySQL 字面量转义（execFile 不经 shell，此处只处理 SQL 引号） */
function sqlStr(v, max) {
  let s = String(v == null ? '' : v).slice(0, max || 255);
  s = s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"')
       .replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\0/g, '\\0').replace(/\x1a/g, '\\Z');
  return "'" + s + "'";
}
function sqlNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : '0';
}

/* 新增 / 编辑 / 批量导入统一走 UPSERT；id<=0 由 AUTO_INCREMENT 分配 */
/* 商品归属商家：只兜底「未填 / 填了不存在的商家」，绝不覆盖用户显式选择的商家。
   后台商品表单由运营人员指定；初始化脚本按品牌分配一次，之后以 t_goods.merchant_id 为准。 */
async function syncGoodsMerchant(cfg) {
  try {
    await runSql(cfg, `UPDATE t_goods g
      LEFT JOIN t_merchant m ON m.id = g.merchant_id
      SET g.merchant_id = 1
      WHERE g.merchant_id IS NULL OR g.merchant_id = 0 OR m.id IS NULL;`);
  } catch (e) {
    console.warn(ts() + ' SYNC GOODS MERCHANT FAIL ' + e.message);
  }
}

async function dbGoodsSave(cfg, rows, res) {
  if (!Array.isArray(rows) || !rows.length)
    return json(res, 400, { ok: false, error: '没有需要保存的商品' });
  if (rows.length > 500)
    return json(res, 413, { ok: false, error: '单次最多保存 500 条' });
  /* 商家主键先验真：显式选择了有效商家才写；没带或带错就传 0，
     新增行兜底到平台自营，编辑行保留原商家，避免旧客户端把归属洗掉。 */
  const askedMids = [...new Set(rows.map(g => Math.floor(Number(g.merchant_id)) || 0).filter(n => n > 0))];
  const validMids = new Set();
  if (askedMids.length) {
    try {
      const out = await runSql(cfg, `SELECT id FROM t_merchant WHERE id IN (${askedMids.join(',')});`);
      String(out).split(/\r?\n/).map(s => Number(s.trim())).forEach(n => {
        if (Number.isInteger(n) && n > 0) validMids.add(n);
      });
    } catch (e) {
      console.warn(ts() + ' GOODS MERCHANT VALIDATE FAIL ' + e.message);
    }
  }
  const vals = rows.map(g => {
    const id = Number(g.id) > 0 ? Math.floor(Number(g.id)) : 'NULL';
    const rawMid = Math.floor(Number(g.merchant_id)) || 0;
    const mid = validMids.has(rawMid) ? rawMid : 0;
    // 同时接受 http(s) 外链、/assets/goods/xxx.png 内置图、uploads/xxx.png 后台上传图；
    // 其余（如 data: 预览图）按“未提交”保留原值——data URL 塞不进 varchar(255)
    const rawImage = String(g.image || '');
    const image = (/^(https?:\/\/|\/assets\/[A-Za-z0-9_./-]+\.(png|jpe?g|webp|svg)|\/?uploads\/[A-Za-z0-9_.-]+\.(png|jpe?g|webp|gif))$/i.test(rawImage) ? rawImage : '').slice(0, 255);
    const brand = String(g.brand == null ? '' : g.brand).trim().slice(0, 40);
    const tags = String(g.tags == null ? '' : g.tags).trim().slice(0, 255);
    const status = Number(g.status) === 0 ? 0 : 1;
    return '(' + [id, mid, sqlStr(g.name, 120), sqlStr(g.spec, 80), sqlStr(g.cat, 40),
      sqlStr(brand, 40), sqlStr(tags, 255),
      sqlNum(g.price), sqlNum(g.stock), sqlNum(g.fav), sqlNum(g.share),
      0, sqlStr(image, 255), status].join(',') + ')';
  }).join(',');
  /* brand / tags 为空表示「本次未提交该字段」，保留库里原值，避免后台旧表单编辑时被清空 */
  const sql = `INSERT INTO t_goods (id,merchant_id,name,spec,category,brand,tags,price,stock,favorite,share,comments,image,status)
    VALUES ${vals} ON DUPLICATE KEY UPDATE
    merchant_id=IF(VALUES(merchant_id)>0,VALUES(merchant_id),merchant_id),
    name=VALUES(name),spec=VALUES(spec),category=VALUES(category),
    brand=IF(VALUES(brand)='',brand,VALUES(brand)),tags=IF(VALUES(tags)='',tags,VALUES(tags)),
    price=VALUES(price),
    stock=VALUES(stock),favorite=VALUES(favorite),share=VALUES(share),comments=comments,
    image=IF(VALUES(image)='',image,VALUES(image)),status=VALUES(status);`;
  const t0 = Date.now();
  try {
    await runSql(cfg, sql);
    await syncGoodsMerchant(cfg);
    console.log(ts() + ' DB GOODS SAVE OK rows=' + rows.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, saved: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 读取商品成分：按 goods_id 返回 JSON 对象，前端按商品 id 匹配展示 */
async function dbComposition(cfg, res, goodsId) {
  /* 带 goods_id 时只取该商品：App 端问成分时按需拉单条，不把整表读进内存 */
  const gid = Math.floor(Number(goodsId)) || 0;
  const sql = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
    SELECT JSON_OBJECT('goods_id',goods_id,'name',name,'ingredients',COALESCE(ingredients,''),
      'nutrition',COALESCE(nutrition,''),'allergen',allergen,'origin',origin,
      'shelf_life',shelf_life,'usage',COALESCE(\`usage\`,''),'notice',COALESCE(notice,'')) AS j
    FROM t_goods_composition ${gid > 0 ? `WHERE goods_id=${gid}` : ''} ORDER BY goods_id) x;`;
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out); } catch (_) {
      throw new Error('成分数据返回不是合法 JSON：' + out.slice(0, 120));
    }
    if (!Array.isArray(rows)) throw new Error('成分数据格式异常');
    console.log(ts() + ' DB COMPOSITION OK rows=' + rows.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, rows, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 保存商品成分：单个商品一条，按 goods_id UPSERT */
async function dbCompositionSave(cfg, row, res) {
  if (!row || !(Number(row.goods_id) > 0))
    return json(res, 400, { ok: false, error: '缺少合法的 goods_id' });
  const gid = Math.floor(Number(row.goods_id));
  const sql = `INSERT INTO t_goods_composition
    (goods_id,name,ingredients,nutrition,allergen,origin,shelf_life,\`usage\`,notice)
    VALUES (${gid},${sqlStr(row.name, 120)},${sqlStr(row.ingredients, 4000)},
      ${sqlStr(row.nutrition, 4000)},${sqlStr(row.allergen, 255)},${sqlStr(row.origin, 120)},
      ${sqlStr(row.shelf_life, 80)},${sqlStr(row.usage, 4000)},${sqlStr(row.notice, 4000)})
    ON DUPLICATE KEY UPDATE
    name=VALUES(name),ingredients=VALUES(ingredients),nutrition=VALUES(nutrition),
    allergen=VALUES(allergen),origin=VALUES(origin),shelf_life=VALUES(shelf_life),
    \`usage\`=VALUES(\`usage\`),notice=VALUES(notice);`;
  const t0 = Date.now();
  try {
    await runSql(cfg, sql);
    console.log(ts() + ' DB COMPOSITION SAVE OK goods_id=' + gid + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, saved: 1, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 客服知识库按服务阶段拆成三张表：售前 / 售中 / 售后。
   表名只从这里取，前端传什么都不会拼进 SQL，避免注入。 */
const KB_TABLES = { pre:'t_kb_pre', in:'t_kb_in', after:'t_kb_after' };
const KB_STAGE_NAMES = { pre:'售前', in:'售中', after:'售后' };
function kbTable(stage) {
  return KB_TABLES[String(stage || '').trim().toLowerCase()] || '';
}

/* 读取客服知识库：不带 stage 时三张表合并（App 客服帮助页一次取全）；
   带 stage 时只读那一张（后台切页签用）。 */
async function dbKb(cfg, res, stage) {
  const want = String(stage || '').trim().toLowerCase();
  if (want && !kbTable(want))
    return json(res, 400, { ok: false, error: '服务阶段不合法：只支持 pre / in / after' });
  const one = want => `SELECT '${want}' AS stage, sort_no, id,
      JSON_OBJECT('id',id,'stage','${want}','category',category,'question',question,
        'answer',COALESCE(answer,''),'keywords',COALESCE(keywords,''),
        'status',status,'sort_no',sort_no) AS j
    FROM ${KB_TABLES[want]}`;
  const inner = want ? one(want) : Object.keys(KB_TABLES).map(one).join(' UNION ALL ');
  const sql = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
    ${inner} ORDER BY sort_no DESC, id) x;`;
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out); } catch (_) {
      throw new Error('知识库数据返回不是合法 JSON：' + out.slice(0, 120));
    }
    if (!Array.isArray(rows)) throw new Error('知识库数据格式异常');
    console.log(ts() + ' DB KB OK stage=' + (want || 'all') + ' rows=' + rows.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, stage: want || 'all', rows, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 新增/编辑客服知识：按 stage 决定写哪张表，id<=0 由该表 AUTO_INCREMENT 分配 */
async function dbKbSave(cfg, row, res) {
  if (!row || !String(row.question || '').trim())
    return json(res, 400, { ok: false, error: '问题不能为空' });
  const stage = String(row.stage || '').trim().toLowerCase();
  const tbl = kbTable(stage);
  if (!tbl) return json(res, 400, { ok: false, error: '请选择服务阶段（售前 / 售中 / 售后）' });
  const id = Number(row.id) > 0 ? Math.floor(Number(row.id)) : 'NULL';
  const sql = `INSERT INTO ${tbl} (id,category,question,answer,keywords,status,sort_no)
    VALUES (${id},${sqlStr(row.category, 40)},${sqlStr(row.question, 255)},
      ${sqlStr(row.answer, 8000)},${sqlStr(row.keywords, 255)},
      ${Number(row.status) === 0 ? 0 : 1},${sqlNum(row.sort_no)})
    ON DUPLICATE KEY UPDATE
    category=VALUES(category),question=VALUES(question),answer=VALUES(answer),
    keywords=VALUES(keywords),status=VALUES(status),sort_no=VALUES(sort_no);`;
  const t0 = Date.now();
  try {
    await runSql(cfg, sql);
    console.log(ts() + ' DB KB SAVE OK stage=' + stage + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, saved: 1, stage, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 删除客服知识：只接受正整数 id，且必须指明阶段（三张表的 id 各自独立） */
async function dbKbDelete(cfg, ids, res, stage) {
  const tbl = kbTable(stage);
  if (!tbl) return json(res, 400, { ok: false, error: '请指明要删除的是售前 / 售中 / 售后哪张表' });
  if (!Array.isArray(ids) || !ids.length)
    return json(res, 400, { ok: false, error: '没有需要删除的条目' });
  const clean = ids.map(Number).filter(n => Number.isInteger(n) && n > 0);
  if (!clean.length) return json(res, 400, { ok: false, error: 'ID 不合法' });
  const sql = `DELETE FROM ${tbl} WHERE id IN (${clean.join(',')}); SELECT ROW_COUNT();`;
  const t0 = Date.now();
  try {
    const out = await runSql(cfg, sql);
    const lines = String(out).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const rowCount = Number(lines[lines.length - 1]);
    const deleted = Number.isFinite(rowCount) ? rowCount : clean.length;
    console.log(ts() + ' DB KB DELETE OK stage=' + stage + ' ids=' + clean.join(',') + ' rows=' + deleted);
    json(res, 200, { ok: true, deleted, ids: clean, stage, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* ============ AI 效果统计：t_ai_stat_event ============
 * App 端三处打点：打开客服对话（open）、发送一次提问（chat）、转人工成功（transfer）。
 * 后台「AI 效果统计 → AI 客服」按 场景 + 服务阶段 + 时间范围 聚合，按用户分组。
 * 打点失败不能影响聊天主流程，接口本身也只回 ok:false，不抛异常给前端。 */
const AI_STAT_SCENES = ['service', 'guide', 'skin', 'find'];
const AI_STAT_STAGES = ['pre', 'in', 'after'];
const AI_STAT_EVENTS = ['open', 'chat', 'transfer'];

async function dbAiStatReport(cfg, ev, res) {
  const src = ev && typeof ev === 'object' ? ev : {};
  const scene = AI_STAT_SCENES.indexOf(String(src.scene || '').trim()) >= 0
    ? String(src.scene).trim() : 'service';
  let stage = String(src.stage || '').trim().toLowerCase();
  if (AI_STAT_STAGES.indexOf(stage) < 0) stage = '';
  const event = AI_STAT_EVENTS.indexOf(String(src.event || '').trim()) >= 0
    ? String(src.event).trim() : '';
  if (!event) return json(res, 400, { ok: false, error: '事件类型不合法：只支持 open / chat / transfer' });
  /* 非客服场景（导购/测肤/找同款）没有服务阶段，统一留空 */
  if (scene !== 'service') stage = '';
  const userKey = String(src.user_key || '').trim().slice(0, 64) || 'anon';
  const userName = String(src.user_name || '').trim().slice(0, 60) || '匿名访客';
  const sql = `INSERT INTO t_ai_stat_event (scene,stage,event,user_key,user_name,detail)
    VALUES (${sqlStr(scene, 20)},${sqlStr(stage, 10)},${sqlStr(event, 16)},
      ${sqlStr(userKey, 64)},${sqlStr(userName, 60)},${sqlStr(src.detail, 255)});`;
  const t0 = Date.now();
  try {
    await runSql(cfg, sql);
    console.log(ts() + ' AI STAT ' + event + ' scene=' + scene + ' stage=' + (stage || '-') + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, event, scene, stage, elapsed: Date.now() - t0 });
  } catch (e) {
    const miss = /doesn't exist|Unknown table/i.test(e.message);
    json(res, 200, {
      ok: false,
      error: miss ? '表 t_ai_stat_event 不存在，请先双击「初始化AI客服统计.bat」建表' : e.message,
      elapsed: Date.now() - t0
    });
  }
}

/* 时间参数：接受 YYYY-MM-DD 或完整时间，start 取当天 00:00:00，end 取次日 00:00:00（左闭右开） */
function statDay(v, plusDay) {
  const s = String(v || '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return '';
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (!isFinite(d.getTime())) return '';
  if (plusDay) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10) + ' 00:00:00';
}

async function dbAiStat(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const scene = AI_STAT_SCENES.indexOf(String(p.scene || '').trim()) >= 0
    ? String(p.scene).trim() : 'service';
  const stage = AI_STAT_STAGES.indexOf(String(p.stage || '').trim().toLowerCase()) >= 0
    ? String(p.stage).trim().toLowerCase() : '';
  const from = statDay(p.from, false);
  const to = statDay(p.to, true);
  const where = [`scene=${sqlStr(scene, 20)}`];
  if (stage) where.push(`stage=${sqlStr(stage, 10)}`);
  if (from) where.push(`created_at>=${sqlStr(from, 19)}`);
  if (to) where.push(`created_at<${sqlStr(to, 19)}`);
  const sql = `SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
      'user_key',user_key,'user_name',user_name,
      'opens',opens,'chats',chats,'transfers',transfers,
      'last_at',last_at)), JSON_ARRAY()) FROM (
    SELECT user_key,
      SUBSTRING_INDEX(MAX(CONCAT(DATE_FORMAT(created_at,'%Y-%m-%d %H:%i:%s'),'|',user_name)),'|',-1) AS user_name,
      SUM(event='open') AS opens, SUM(event='chat') AS chats, SUM(event='transfer') AS transfers,
      DATE_FORMAT(MAX(created_at),'%Y-%m-%d %H:%i:%s') AS last_at
    FROM t_ai_stat_event
    WHERE ${where.join(' AND ')}
    GROUP BY user_key
    ORDER BY chats DESC, opens DESC, MAX(created_at) DESC) x;`;
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out); } catch (_) {
      throw new Error('统计数据返回不是合法 JSON：' + out.slice(0, 120));
    }
    if (!Array.isArray(rows)) throw new Error('统计数据格式异常');
    const list = rows.map(r => ({
      user_key: String(r.user_key || ''),
      user_name: String(r.user_name || '匿名访客'),
      opens: Number(r.opens) || 0,
      chats: Number(r.chats) || 0,
      transfers: Number(r.transfers) || 0,
      last_at: String(r.last_at || '')
    }));
    const summary = list.reduce((a, r) => {
      a.opens += r.opens; a.chats += r.chats; a.transfers += r.transfers; return a;
    }, { users: list.length, opens: 0, chats: 0, transfers: 0 });
    console.log(ts() + ' AI STAT QUERY scene=' + scene + ' stage=' + (stage || 'all')
      + ' users=' + list.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, scene, stage, from: from.slice(0, 10), to: to.slice(0, 10), summary, rows: list, elapsed: Date.now() - t0 });
  } catch (e) {
    const miss = /doesn't exist|Unknown table/i.test(e.message);
    json(res, 200, {
      ok: false,
      error: miss ? '表 t_ai_stat_event 不存在，请先双击「初始化AI客服统计.bat」建表' : e.message,
      elapsed: Date.now() - t0
    });
  }
}

/* 单个用户的明细：事件流水（打开 / 咨询 / 转人工）+ 能对上的转人工工单。
 * 工单表 t_cs_session 没有 user_key，只能按 user_name + 时间窗口大致对上，
 * 所以这里只做「参考关联」——次数与时间线一律以事件为准，工单对不上也不影响统计。 */
async function dbAiStatDetail(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const scene = AI_STAT_SCENES.indexOf(String(p.scene || '').trim()) >= 0
    ? String(p.scene).trim() : 'service';
  let stage = String(p.stage || '').trim().toLowerCase();
  if (AI_STAT_STAGES.indexOf(stage) < 0) stage = '';
  const userKey = String(p.user_key || '').trim().slice(0, 64);
  const userName = String(p.user_name || '').trim().slice(0, 60);
  if (!userKey) return json(res, 400, { ok: false, error: '缺少 user_key，无法定位用户' });
  const from = statDay(p.from, false);
  const to = statDay(p.to, true);
  const where = [`scene=${sqlStr(scene, 20)}`, `user_key=${sqlStr(userKey, 64)}`];
  if (stage) where.push(`stage=${sqlStr(stage, 10)}`);
  if (from) where.push(`created_at>=${sqlStr(from, 19)}`);
  if (to) where.push(`created_at<${sqlStr(to, 19)}`);

  const t0 = Date.now();
  try {
    const sqlEv = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
      SELECT JSON_OBJECT('event',event,'stage',COALESCE(stage,''),
        'detail',COALESCE(detail,''),
        'created_at',DATE_FORMAT(created_at,'%Y-%m-%d %H:%i:%s')) AS j
      FROM t_ai_stat_event
      WHERE ${where.join(' AND ')}
      ORDER BY created_at DESC, id DESC LIMIT 300) x;`;
    let events = [];
    try { events = JSON.parse((await runSql(cfg, sqlEv)).trim() || '[]'); } catch (_) { events = []; }
    if (!Array.isArray(events)) events = [];

    /* 工单：同一昵称 + 同一时间窗口；表不存在或没有记录都只是「关联不上」，不报错 */
    let tickets = [];
    if (userName) {
      const tw = [`user_name=${sqlStr(userName, 60)}`];
      if (from) tw.push(`created_at>=${sqlStr(from, 19)}`);
      if (to) tw.push(`created_at<${sqlStr(to, 19)}`);
      const sqlTk = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
        SELECT JSON_OBJECT('id',id,'session_no',COALESCE(session_no,''),
          'user_name',COALESCE(user_name,''),
          'reason',COALESCE(reason,''),'status',status,'agent',COALESCE(agent,''),
          'miss_count',miss_count,'last_q',COALESCE(last_q,''),
          'last_msg',COALESCE(last_msg,''),
          'created_at',DATE_FORMAT(created_at,'%Y-%m-%d %H:%i:%s'),
          'updated_at',DATE_FORMAT(updated_at,'%Y-%m-%d %H:%i:%s')) AS j
        FROM t_cs_session WHERE ${tw.join(' AND ')} ORDER BY id DESC LIMIT 100) x;`;
      try { tickets = JSON.parse((await runSql(cfg, sqlTk)).trim() || '[]'); } catch (_) { tickets = []; }
      if (!Array.isArray(tickets)) tickets = [];
    }

    const summary = events.reduce((a, e) => {
      const k = String(e.event || '');
      if (k === 'open') a.opens++;
      else if (k === 'chat') a.chats++;
      else if (k === 'transfer') a.transfers++;
      return a;
    }, { opens: 0, chats: 0, transfers: 0 });

    console.log(ts() + ' AI STAT DETAIL scene=' + scene + ' stage=' + (stage || 'all')
      + ' user=' + userKey + ' events=' + events.length + ' tickets=' + tickets.length
      + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, {
      ok: true, scene, stage, from: from.slice(0, 10), to: to.slice(0, 10),
      user_key: userKey, user_name: userName || '匿名访客',
      summary, events, tickets, elapsed: Date.now() - t0
    });
  } catch (e) {
    const miss = /doesn't exist|Unknown table/i.test(e.message);
    json(res, 200, {
      ok: false,
      error: miss ? '表 t_ai_stat_event 不存在，请先双击「初始化AI客服统计.bat」建表' : e.message,
      elapsed: Date.now() - t0
    });
  }
}

/* ============ 评论管理：t_comment（统一评论表，商品评论 = target_type 'goods'） ============
 * 运营端「评论管理」与「数据统计 - 评论数据」共用这一张表；商品 / 文章 / 种草 / 帖子 /
 * 动态只是 target_type 不同，审核、回复、删除走同一套逻辑。
 * 状态三档：待审核 / 已通过 / 已驳回；审核动作记 audit_at，商家回复只写 reply，不改状态。 */
const REVIEW_STATUS = ['待审核', '已通过', '已驳回'];

async function dbReviews(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const where = [`target_type='goods'`];
  const st = String(p.status || '').trim();
  if (REVIEW_STATUS.indexOf(st) >= 0) where.push(`status=${sqlStr(st, 20)}`);
  const rt = Number(p.rating);
  if (Number.isInteger(rt) && rt >= 1 && rt <= 5) where.push(`rating=${rt}`);
  const gid = Number(p.goods_id);
  if (Number.isInteger(gid) && gid > 0) where.push(`target_id=${gid}`);
  const q = String(p.q || '').trim().slice(0, 40);
  if (q) {
    const like = sqlStr('%' + q + '%', 80);
    where.push(`(order_no LIKE ${like} OR user_name LIKE ${like} OR target_title LIKE ${like} OR content LIKE ${like}
      OR CAST(target_id AS CHAR) = ${sqlStr(q.replace(/\D/g, ''), 20)})`);
  }
  const w = 'WHERE ' + where.join(' AND ');
  const sql = `SET SESSION group_concat_max_len=8388608;
    SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
      'id',id,'target_type',target_type,'order_no',COALESCE(order_no,''),
      'user_name',user_name,'phone',COALESCE(user_key,''),
      'goods_id',target_id,'goods_name',target_title,'rating',rating,'content',content,
      'imgs',COALESCE(imgs,JSON_ARRAY()),'status',status,'reply',COALESCE(reply,''),
      'created_at',DATE_FORMAT(created_at,'%Y-%m-%d %H:%i:%s'),
      'audit_at',IFNULL(DATE_FORMAT(audit_at,'%Y-%m-%d %H:%i:%s'),''))
      ORDER BY created_at DESC, id DESC SEPARATOR ','), ''), ']')
    FROM (SELECT * FROM t_comment ${w} ORDER BY created_at DESC, id DESC LIMIT 500) r;`;
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out || '[]'); } catch (_) {
      throw new Error('评论数据返回不是合法 JSON：' + out.slice(0, 120));
    }
    if (!Array.isArray(rows)) throw new Error('评论数据格式异常');
    console.log(ts() + ' DB REVIEWS OK rows=' + rows.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, rows, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    const miss = /doesn't exist|Unknown table/i.test(e.message);
    json(res, 200, { ok: false, error: miss ? '表 t_comment 不存在，请先双击「初始化评论数据.bat」' : e.message });
  }
}

/* 评论操作：通过 / 驳回 / 回复 / 删除（统一评论表，只动作商品评论时同步商品评论数） */
async function dbReviewOp(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const id = Math.floor(Number(p.id));
  if (!(id > 0)) return json(res, 400, { ok: false, error: '评论 ID 不合法' });
  const op = String(p.op || '').trim();
  let sql = '';
  if (op === 'approve' || op === 'reject') {
    const st = op === 'approve' ? '已通过' : '已驳回';
    sql = `UPDATE t_comment SET status=${sqlStr(st, 20)},audit_at=NOW() WHERE id=${id} AND target_type='goods'; SELECT ROW_COUNT();`;
  } else if (op === 'reply') {
    const reply = String(p.reply == null ? '' : p.reply).trim().slice(0, 500);
    if (!reply) return json(res, 400, { ok: false, error: '回复内容不能为空' });
    sql = `UPDATE t_comment SET reply=${sqlStr(reply, 500)} WHERE id=${id} AND target_type='goods'; SELECT ROW_COUNT();`;
  } else if (op === 'delete') {
    sql = `DELETE FROM t_comment WHERE id=${id} AND target_type='goods'; SELECT ROW_COUNT();`;
  } else {
    return json(res, 400, { ok: false, error: '不支持的评论操作：' + op });
  }
  const t0 = Date.now();
  try {
    /* 审核状态变化会影响商品评论数，先记住这条评论挂在哪个商品主键上 */
    let goodsId = 0;
    if (op === 'approve' || op === 'reject' || op === 'delete') {
      const gidOut = (await runSql(cfg, `SELECT goods_id FROM t_comment
        WHERE id=${id} AND target_type='goods' LIMIT 1;`)).trim();
      goodsId = Number(String(gidOut).replace(/[^0-9]/g, '')) || 0;
    }
    const out = await runSql(cfg, sql);
    const lines = String(out).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const affected = Number(lines[lines.length - 1]) || 0;
    if (!affected) return json(res, 200, { ok: false, error: '这条评论不存在或已被删除' });
    /* 商品评论数按「已通过」条数回写 t_goods.comments，只动这一件商品 */
    if (goodsId > 0) await syncGoodsComments(cfg, goodsId);
    console.log(ts() + ' DB REVIEW OP ' + op + ' id=' + id + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, op, id, affected, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message });
  }
}

/* 商品评论数以 t_comment 中 target_type='goods' 的「已通过」条数为准，回写到 t_goods.comments。
   传入 goodsId 只更新这一件商品；不传则整表校正（初始化脚本外一般不用）。
   评论通过 / 驳回 / 删除 / 新增后都调用，避免商品列表与评论管理两套数字。 */
async function syncGoodsComments(cfg, goodsId) {
  const gid = Math.floor(Number(goodsId)) || 0;
  try {
    await runSql(cfg, `UPDATE t_goods g
      LEFT JOIN (SELECT target_id, COUNT(*) AS n FROM t_comment
        WHERE target_type='goods' AND status='已通过' GROUP BY target_id) r
        ON r.target_id = g.id
      SET g.comments = COALESCE(r.n, 0)${gid > 0 ? ` WHERE g.id = ${gid}` : ''};`);
  } catch (e) {
    console.warn(ts() + ' SYNC GOODS COMMENTS FAIL ' + e.message);
  }
}

/* ============ App 商品详情：某个商品主键下的评价 ============
 * 只返回「已通过」的评价，附带条数 / 平均分 / 好评率；
 * 带手机号时额外返回该用户是否买过、哪些订单还能评价（商品详情页据此决定入口）。 */
async function dbGoodsReviews(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const gid = Math.floor(Number(p.goods_id));
  if (!(gid > 0)) return json(res, 400, { ok: false, error: '商品 ID 不合法' });
  const phone = String(p.phone == null ? '' : p.phone).trim().slice(0, 20);
  const t0 = Date.now();
  try {
    /* 已通过的评价对所有人可见；本人刚提交的「待审核」评价也一并返回（只对本人可见），
       这样下单 → 写评价之后，商品卡评论区立刻能看到自己刚写的那条，不用等审核。 */
    const hasPhone = /^1\d{10}$/.test(phone);
    const mineCond = hasPhone ? ` OR user_key=${sqlStr(phone, 20)}` : '';
    const mineExpr = hasPhone ? `user_key=${sqlStr(phone, 20)}` : '0';
    const rowsOut = (await runSql(cfg, `SET SESSION group_concat_max_len=8388608;
      SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
        'id',id,'user_name',user_name,'user_key',user_key,'rating',rating,'content',content,
        'imgs',COALESCE(imgs,JSON_ARRAY()),'reply',COALESCE(reply,''),
        'reply_at',DATE_FORMAT(reply_at,'%Y-%m-%d %H:%i'),
        'reply2',COALESCE(reply2,''),
        'reply2_at',DATE_FORMAT(reply2_at,'%Y-%m-%d %H:%i'),
        'state',CASE WHEN COALESCE(reply2,'')<>'' THEN '追加回复'
                     WHEN COALESCE(reply,'')<>'' THEN '有回复' ELSE '有评论' END,
        'can_followup',(user_key=${sqlStr(phone,20)} AND COALESCE(reply,'')<>'' AND COALESCE(reply2,'')=''),
        'status',status,
        'mine',(${mineExpr}),
        'auditing',(status<>'已通过'),
        'created_at',DATE_FORMAT(created_at,'%Y-%m-%d'))
        ORDER BY (status='已通过') DESC, created_at DESC, id DESC SEPARATOR ','), ''), ']')
      FROM (SELECT * FROM t_comment
        WHERE target_type='goods' AND target_id=${gid}
          AND (status='已通过'${mineCond})
        ORDER BY created_at DESC, id DESC LIMIT 20) r;`)).trim();
    let rows; try { rows = JSON.parse(rowsOut || '[]'); } catch (_) { throw new Error('评价数据返回不是合法 JSON'); }
    if (!Array.isArray(rows)) throw new Error('评价数据格式异常');

    const statOut = (await runSql(cfg, `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
      SELECT JSON_OBJECT('count',COUNT(*),'avg',ROUND(COALESCE(AVG(rating),0),1),
        'rate',ROUND(COALESCE(SUM(rating>=4)*100/NULLIF(COUNT(*),0),0))) AS j
      FROM t_comment WHERE target_type='goods' AND target_id=${gid} AND status='已通过') x;`)).trim();
    let stat = { count: 0, avg: 0, rate: 0 };
    try { const a = JSON.parse(statOut); if (Array.isArray(a) && a[0]) stat = a[0]; } catch (_) {}

    /* 商品级状态机：按「该商品已通过评价里走到最远的那一条」定位当前态。
       流转：无评论(0) → 有评论(1) → 有回复(2) → 追加回复(3)。
       counts 给出每一态的评价条数，供前端状态机节点显示。 */
    const STATE_FLOW = ['无评论', '有评论', '有回复', '追加回复'];
    const smOut = (await runSql(cfg, `SELECT COALESCE(JSON_OBJECT(
        'n',COUNT(*),'replied',SUM(COALESCE(reply,'')<>''),'followup',SUM(COALESCE(reply2,'')<>''),
        'mine_followup',MAX(CASE WHEN user_key=${sqlStr(phone,20)} THEN (COALESCE(reply2,'')<>'') END)
      ),JSON_OBJECT('n',0,'replied',0,'followup',0,'mine_followup',NULL))
      FROM t_comment WHERE target_type='goods' AND target_id=${gid} AND status='已通过';`)).trim();
    let sm = { n: 0, replied: 0, followup: 0, mine_followup: 0 };
    try { const o = JSON.parse(smOut); if (o && typeof o === 'object') sm = o; } catch (_) {}
    const n = Number(sm.n) || 0, replied = Number(sm.replied) || 0, followup = Number(sm.followup) || 0;
    const step = n === 0 ? 0 : (followup > 0 ? 3 : (replied > 0 ? 2 : 1));
    const machine = {
      state: STATE_FLOW[step], step,
      states: STATE_FLOW,
      counts: { 无评论: n === 0 ? 1 : 0, 有评论: n, 有回复: replied, 追加回复: followup },
      next: step < 3 ? STATE_FLOW[step + 1] : ''
    };

    let purchased = 0, pending = [];
    if (/^1\d{10}$/.test(phone)) {
      const out = (await runSql(cfg, `SET SESSION group_concat_max_len=8388608;
        SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
          'order_no',o.order_no,'status',o.status)
          ORDER BY o.created_at DESC SEPARATOR ','), ''), ']')
        FROM t_orders o
        WHERE o.phone=${sqlStr(phone, 20)} AND o.status IN ('待评价','已完成')
          AND JSON_CONTAINS(COALESCE(o.items,JSON_ARRAY()), JSON_OBJECT('id',${gid}))
          AND NOT EXISTS (SELECT 1 FROM t_comment r
            WHERE r.target_type='goods' AND r.order_no=o.order_no AND r.target_id=${gid});`)).trim();
      try { const a = JSON.parse(out || '[]'); if (Array.isArray(a)) pending = a; } catch (_) {}
      const cnt = (await runSql(cfg, `SELECT COUNT(*) FROM t_orders
        WHERE phone=${sqlStr(phone, 20)} AND status IN ('待评价','已完成')
          AND JSON_CONTAINS(COALESCE(items,JSON_ARRAY()), JSON_OBJECT('id',${gid}));`)).trim();
      purchased = Number(String(cnt).replace(/[^0-9]/g, '')) || 0;
    }
    console.log(ts() + ' DB GOODS REVIEWS goods=' + gid + ' rows=' + rows.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, goods_id: gid, stats: stat, rows, machine,
      purchased, pending, can_review: pending.length > 0, elapsed: Date.now() - t0 });
  } catch (e) {
    const miss = /doesn't exist|Unknown table/i.test(e.message);
    json(res, 200, { ok: false, error: miss ? '表 t_comment 不存在，请先双击「初始化评论数据.bat」' : e.message });
  }
}

/* ============ App 发表商品评价 ============
 * 前置条件（缺一不可，全部在服务端校验）：
 *   1) 已登录且手机号合法；
 *   2) 订单存在、属于当前手机号；
 *   3) 订单状态为「待评价 / 已完成」（即已付款收货）；
 *   4) 订单明细里确实包含该商品主键；
 *   5) 同一订单同一商品只能评价一次（唯一键兜底）。
 * 商品名从 t_goods 按主键读取，不信任前端传的名称；新评价默认「待审核」。
 * 该订单所有商品都评价完后，状态从「待评价」推进到「已完成」。 */
async function dbReviewCreate(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const phone = String(p.phone == null ? '' : p.phone).trim().slice(0, 20);
  const orderNo = String(p.order_no == null ? '' : p.order_no).trim().slice(0, 40);
  const gid = Math.floor(Number(p.goods_id));
  const rating = Math.floor(Number(p.rating));
  const content = String(p.content == null ? '' : p.content).trim().slice(0, 500);
  if (!/^1\d{10}$/.test(phone)) return json(res, 400, { ok: false, error: '请先登录后再评价' });
  if (!orderNo) return json(res, 400, { ok: false, error: '订单号为空' });
  if (!(gid > 0)) return json(res, 400, { ok: false, error: '商品 ID 不合法' });
  if (!(rating >= 1 && rating <= 5)) return json(res, 400, { ok: false, error: '请选择 1~5 星评分' });
  if (!content) return json(res, 400, { ok: false, error: '请写几句使用感受' });
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
      SELECT JSON_OBJECT('id',id,'order_no',order_no,'status',status,
        'items',COALESCE(items,JSON_ARRAY()),'user_name',user_name) AS j
      FROM t_orders WHERE order_no=${sqlStr(orderNo, 40)} AND phone=${sqlStr(phone, 20)} LIMIT 1) x;`)).trim();
    let rows; try { rows = JSON.parse(out); } catch (_) { throw new Error('订单数据返回不是合法 JSON'); }
    if (!Array.isArray(rows) || !rows.length)
      return json(res, 200, { ok: false, error: '订单不存在，或不属于当前账号' });
    const o = rows[0];
    const st = String(o.status || '');
    if (st === '待付款' || st === '待发货')
      return json(res, 200, { ok: false, error: `订单还是「${st}」，付款收货后才能评价` });
    if (st === '待收货')
      return json(res, 200, { ok: false, error: '确认收货后才能评价' });
    if (st !== '待评价' && st !== '已完成')
      return json(res, 200, { ok: false, error: `订单当前是「${st}」，不支持下评价` });

    const items = Array.isArray(o.items) ? o.items : [];
    if (!items.some(it => Number(it && it.id) === gid))
      return json(res, 200, { ok: false, error: '这件商品不在该订单里，不能评价' });

    const done = (await runSql(cfg, `SELECT COUNT(*) FROM t_comment
      WHERE target_type='goods' AND order_no=${sqlStr(orderNo, 40)} AND target_id=${gid};`)).trim();
    if (Number(String(done).replace(/[^0-9]/g, '')) > 0)
      return json(res, 200, { ok: false, error: '这件商品已经评价过了' });

    const gOut = (await runSql(cfg, `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
      SELECT JSON_OBJECT('id',id,'name',name) AS j FROM t_goods WHERE id=${gid} LIMIT 1) x;`)).trim();
    let gs; try { gs = JSON.parse(gOut); } catch (_) { throw new Error('商品数据返回不是合法 JSON'); }
    if (!Array.isArray(gs) || !gs.length)
      return json(res, 200, { ok: false, error: '商品不存在或已被删除' });
    const goods = gs[0];

    await runSql(cfg, `INSERT INTO t_comment
      (target_type,target_id,target_title,order_no,user_name,user_key,rating,content,imgs,status,reply,likes)
      VALUES ('goods',${gid},${sqlStr(goods.name, 200)},${sqlStr(orderNo, 40)},
      ${sqlStr(o.user_name || '', 60)},${sqlStr(phone, 20)},${rating},${sqlStr(content, 1000)},
      JSON_ARRAY(),'待审核','',0);`);

    let orderStatus = st;
    const uniq = Array.from(new Set(items.map(it => Number(it && it.id)).filter(n => n > 0)));
    const reviewed = (await runSql(cfg, `SELECT COUNT(DISTINCT target_id) FROM t_comment
      WHERE target_type='goods' AND order_no=${sqlStr(orderNo, 40)};`)).trim();
    const reviewedN = Number(String(reviewed).replace(/[^0-9]/g, '')) || 0;
    if (st === '待评价' && reviewedN >= uniq.length && uniq.length > 0) {
      await runSql(cfg, `UPDATE t_orders SET status='已完成' WHERE order_no=${sqlStr(orderNo, 40)} AND status='待评价';`);
      orderStatus = '已完成';
    }
    await syncGoodsComments(cfg, gid);
    console.log(ts() + ' APP REVIEW CREATE OK order_no=' + orderNo + ' goods=' + gid +
      ' rating=' + rating + ' reviewed=' + reviewedN + '/' + uniq.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, review: { order_no: orderNo, goods_id: gid, goods_name: goods.name,
      rating, status: '待审核' }, order_status: orderStatus, order_done: orderStatus === '已完成',
      reviewed: reviewedN, total: uniq.length, elapsed: Date.now() - t0 });
  } catch (e) {
    const dup = /Duplicate entry/i.test(e.message);
    const miss = /doesn't exist|Unknown table/i.test(e.message);
    json(res, 200, { ok: false, error: dup ? '这件商品已经评价过了'
      : (miss ? '表 t_comment 不存在，请先双击「初始化评论数据.bat」' : e.message) });
  }
}

/* ============ 评论状态机：用户对商家回复「追加回复」（对话式再回复） ============
 * 状态流转：无评论 → 有评论 → 有回复（商家 reply）→ 追加回复（用户 reply2）。
 * 服务端校验（缺一不可）：
 *   1) 已登录且手机号合法；
 *   2) 评价存在、target_type='goods'、status='已通过'；
 *   3) 评价人就是当前用户（user_key = phone），只有本人能追评自己的评价；
 *   4) 商家已经回复过（reply 非空）——没有回复就没有「再回复」；
 *   5) 尚未追评过（reply2 为空），一笔评价只能追加一次，避免刷屏；
 *   6) 内容 2~500 字。 */
async function dbReviewFollowup(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const phone = String(p.phone == null ? '' : p.phone).trim().slice(0, 20);
  const id = Math.floor(Number(p.id));
  const content = String(p.content == null ? '' : p.content).trim().slice(0, 500);
  if (!/^1\d{10}$/.test(phone)) return json(res, 400, { ok: false, error: '请先登录后再追加回复' });
  if (!(id > 0)) return json(res, 400, { ok: false, error: '评价 ID 不合法' });
  if (content.length < 2) return json(res, 400, { ok: false, error: '追加回复至少写 2 个字' });
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
      SELECT JSON_OBJECT('id',id,'user_key',user_key,'status',status,'reply',COALESCE(reply,''),
        'reply2',COALESCE(reply2,''),'goods_id',goods_id) AS j
      FROM t_comment WHERE id=${id} AND target_type='goods') x;`)).trim();
    let rows; try { rows = JSON.parse(out); } catch (_) { throw new Error('评价数据返回不是合法 JSON'); }
    if (!Array.isArray(rows) || !rows.length)
      return json(res, 200, { ok: false, error: '这条评价不存在' });
    const r = rows[0];
    if (String(r.status) !== '已通过') return json(res, 200, { ok: false, error: '这条评价还没通过审核，暂时不能追评' });
    if (String(r.user_key) !== phone) return json(res, 200, { ok: false, error: '只能给自己写过的评价追加回复' });
    if (!String(r.reply || '')) return json(res, 200, { ok: false, error: '商家还没回复这条评价，暂时不能追评' });
    if (String(r.reply2 || '')) return json(res, 200, { ok: false, error: '这条评价已经追评过了' });

    await runSql(cfg, `UPDATE t_comment
       SET reply2=${sqlStr(content, 500)}, reply2_at=NOW()
       WHERE id=${id} AND target_type='goods' AND reply2=''; SELECT ROW_COUNT();`);
    const chkOut = (await runSql(cfg, `SELECT JSON_OBJECT('reply2',COALESCE(reply2,''),
      'reply2_at',DATE_FORMAT(reply2_at,'%Y-%m-%d %H:%i')) FROM t_comment WHERE id=${id};`)).trim();
    let chk = { reply2: '' };
    try { chk = JSON.parse(chkOut); } catch (_) {}
    if (String(chk.reply2 || '').trim() !== content)
      return json(res, 200, { ok: false, error: '追评未写入，请重试' });
    console.log(ts() + ' APP REVIEW FOLLOWUP OK id=' + id + ' goods=' + r.goods_id + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, id, goods_id: Number(r.goods_id) || 0, state: '追加回复',
      reply2: content, reply2_at: chk.reply2_at || '', elapsed: Date.now() - t0 });
  } catch (e) {
    const miss = /doesn't exist|Unknown column/i.test(e.message);
    json(res, 200, { ok: false, error: miss ? '请先双击「初始化评论状态机.bat」升级评论表' : e.message });
  }
}

/* ============ 内容评论：t_comment（article / note / post / feed） ============
 * 全部评论都在 t_comment，用 target_type 区分：
 *   goods 商品（带 order_no / rating，走 /db/reviews 与 /db/review/*）
 *   article 文章 / note 种草 / post 帖子 / feed 动态（本组接口）
 * 本接口默认只返回内容评论，商品评论请用 /db/reviews，避免运营端五个子页重复计数。 */
const COMMENT_TYPES = ['goods', 'article', 'note', 'post', 'feed'];
const COMMENT_TYPE_NAME = { goods: '商品', article: '文章', note: '种草', post: '帖子', feed: '动态' };
const COMMENT_STATUS = ['待审核', '已通过', '已驳回'];

async function dbComments(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const where = [];
  const tp = String(p.target_type || '').trim();
  if (COMMENT_TYPES.indexOf(tp) >= 0) where.push(`target_type=${sqlStr(tp, 20)}`);
  else where.push(`target_type <> 'goods'`);
  const tid = Math.floor(Number(p.target_id || 0));
  if (tid > 0) where.push(`target_id=${tid}`);
  const st = String(p.status || '').trim();
  if (COMMENT_STATUS.indexOf(st) >= 0) where.push(`status=${sqlStr(st, 20)}`);
  const q = String(p.q || '').trim().slice(0, 40);
  if (q) {
    const like = sqlStr('%' + q + '%', 80);
    where.push(`(target_title LIKE ${like} OR user_name LIKE ${like} OR content LIKE ${like})`);
  }
  const w = 'WHERE ' + where.join(' AND ');
  const sql = `SET SESSION group_concat_max_len=8388608;
    SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
      'id',id,'target_type',target_type,'target_id',target_id,'target_title',target_title,
      'order_no',COALESCE(order_no,''),'rating',rating,
      'user_name',user_name,'user_key',COALESCE(user_key,''),'content',content,
      'imgs',COALESCE(imgs,JSON_ARRAY()),'likes',likes,'status',status,'reply',COALESCE(reply,''),
      'created_at',DATE_FORMAT(created_at,'%Y-%m-%d %H:%i:%s'),
      'audit_at',IFNULL(DATE_FORMAT(audit_at,'%Y-%m-%d %H:%i:%s'),''))
      ORDER BY created_at DESC, id DESC SEPARATOR ','), ''), ']')
    FROM (SELECT * FROM t_comment ${w} ORDER BY created_at DESC, id DESC LIMIT 500) c;`;
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out || '[]'); } catch (_) {
      throw new Error('内容评论返回不是合法 JSON：' + out.slice(0, 120));
    }
    if (!Array.isArray(rows)) throw new Error('内容评论数据格式异常');
    console.log(ts() + ' DB COMMENTS OK rows=' + rows.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, rows, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    const miss = /doesn't exist|Unknown table/i.test(e.message);
    json(res, 200, { ok: false, error: miss ? '表 t_comment 不存在，请先双击「初始化评论数据.bat」' : e.message });
  }
}

/* App 发内容评论：文章 / 种草 / 帖子 / 动态共用 t_comment，
   target_type 区分内容类型，user_key 记手机号，发布后直接显示（运营端仍可审核/删除）。
   帖子回复数同步写回 t_posts.replies，保证 App 列表与详情里的评论数一致。 */
async function dbCommentCreate(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const tp = String(p.target_type || '').trim();
  if (tp === 'goods' || COMMENT_TYPES.indexOf(tp) < 0)
    return json(res, 400, { ok:false, error:'不支持的内容评论类型' });
  const tid = Math.floor(Number(p.target_id || 0));
  if (!(tid > 0)) return json(res, 400, { ok:false, error:'内容 ID 不合法' });
  const content = String(p.content == null ? '' : p.content).trim().slice(0, 1000);
  if (!content) return json(res, 400, { ok:false, error:'评论内容不能为空' });
  const phone = String(p.phone == null ? '' : p.phone).trim().slice(0, 20);
  if (!/^1\d{10}$/.test(phone)) return json(res, 400, { ok:false, error:'请先登录再评论' });
  const u = String(p.user_name == null ? '' : p.user_name).trim().slice(0, 60) || phone.slice(0, 3) + '****' + phone.slice(-4);
  const title = String(p.target_title == null ? '' : p.target_title).trim().slice(0, 200);
  const t0 = Date.now();
  try {
    await runSql(cfg, `INSERT INTO t_comment
      (target_type,target_id,target_title,order_no,user_name,user_key,rating,content,imgs,status,reply,likes)
      VALUES (${sqlStr(tp,20)},${tid},${sqlStr(title,200)},NULL,${sqlStr(u,60)},${sqlStr(phone,20)},NULL,
      ${sqlStr(content,1000)},JSON_ARRAY(),'已通过','',0);`);
    if (tp === 'post') await runSql(cfg, `UPDATE t_posts SET replies=replies+1 WHERE id=${tid};`);
    console.log(ts() + ' DB COMMENT CREATE ' + tp + '#' + tid + ' ' + (Date.now()-t0) + 'ms');
    json(res, 200, { ok:true, target_type:tp, target_id:tid, content, elapsed:Date.now()-t0 });
  } catch (e) {
    json(res, 200, { ok:false, error:e.message });
  }
}

/* 内容评论操作：通过 / 驳回 / 回复 / 删除（与商品评论保持同一套审核口径） */
async function dbCommentOp(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const id = Math.floor(Number(p.id));
  if (!(id > 0)) return json(res, 400, { ok: false, error: '评论 ID 不合法' });
  const op = String(p.op || '').trim();
  let sql = '';
  if (op === 'approve' || op === 'reject') {
    const st = op === 'approve' ? '已通过' : '已驳回';
    sql = `UPDATE t_comment SET status=${sqlStr(st, 20)},audit_at=NOW() WHERE id=${id} AND target_type<>'goods'; SELECT ROW_COUNT();`;
  } else if (op === 'reply') {
    const reply = String(p.reply == null ? '' : p.reply).trim().slice(0, 500);
    if (!reply) return json(res, 400, { ok: false, error: '回复内容不能为空' });
    sql = `UPDATE t_comment SET reply=${sqlStr(reply, 500)} WHERE id=${id} AND target_type<>'goods'; SELECT ROW_COUNT();`;
  } else if (op === 'delete') {
    sql = `DELETE FROM t_comment WHERE id=${id} AND target_type<>'goods'; SELECT ROW_COUNT();`;
  } else {
    return json(res, 400, { ok: false, error: '不支持的评论操作：' + op });
  }
  const t0 = Date.now();
  try {
    const out = await runSql(cfg, sql);
    const lines = String(out).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const affected = Number(lines[lines.length - 1]) || 0;
    if (!affected) return json(res, 200, { ok: false, error: '这条评论不存在或已被删除' });
    console.log(ts() + ' DB COMMENT OP ' + op + ' id=' + id + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, op, id, affected, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message });
  }
}

/* ============ 售后管理：t_order_aftersale ============
 * 售后单状态机：待处理 → 处理中 → 已完成 / 已驳回（老库里的「已拒绝」统一折算成「已驳回」，
 * 「已同意」是中间态，折算成「处理中」），保证列表、筛选、详情、统计四处口径一致。 */
const AFS_STATE = { '待处理': '待处理', '处理中': '处理中', '已同意': '处理中', '已完成': '已完成', '已驳回': '已驳回', '已拒绝': '已驳回' };
const AFS_OPEN = ['待处理', '处理中', '已同意'];
function afsNormState(s) { return AFS_STATE[String(s == null ? '' : s).trim()] || String(s == null ? '' : s).trim() || '待处理'; }
/* 老库可能还没有 prev_status 列：记录申请售后前的订单状态，驳回时按原路退回 */
async function ensureAfsPrevStatus(cfg) {
  try {
    const out = (await runSql(cfg, `SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_order_aftersale' AND COLUMN_NAME='prev_status';`)).trim();
    if (!Number(String(out).replace(/[^0-9]/g, '')))
      await runSql(cfg, `ALTER TABLE t_order_aftersale ADD COLUMN prev_status VARCHAR(20) NOT NULL DEFAULT '';`);
  } catch (_) { /* 没有加列权限时降级：驳回一律回到「已完成」 */ }
}
/* 售后单关单后回写订单：完成 → 已完成；驳回 → 退回申请前的状态。
   同一订单还有没结单的售后单时先不动，避免多件商品售后互相覆盖。 */
async function afsSyncOrder(cfg, orderNo, mode, prevStatus) {
  if (!orderNo) return '';
  try {
    const openOut = (await runSql(cfg, `SELECT COUNT(*) FROM t_order_aftersale
      WHERE order_no=${sqlStr(orderNo, 40)} AND status IN (${AFS_OPEN.map(s => sqlStr(s, 20)).join(',')});`)).trim();
    if (Number(String(openOut).replace(/[^0-9]/g, '')) > 0) return '';
    let to = '已完成';
    if (mode === 'reject') {
      const back = orderNormStatus(prevStatus);
      if (back && ORDER_FLOW[back] && back !== '退款中' && back !== '已取消' && back !== '已退款') to = back;
    }
    const cap = { body: null };
    await dbOrderTransition(cfg, { order_no: orderNo, admin: true, action: 'after', to }, {
      writeHead() {}, end(s) { try { cap.body = JSON.parse(s); } catch (_) {} }
    });
    if (cap.body && cap.body.ok) {
      console.log(ts() + ' AFTERSALE SYNC ORDER order_no=' + orderNo + ' -> ' + to + ' (' + mode + ')');
      return to;
    }
    return '';
  } catch (e) {
    console.warn(ts() + ' AFTERSALE SYNC ORDER FAIL ' + e.message);
    return '';
  }
}

async function dbAftersales(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const where = [];
  const stRaw = String(p.status || '').trim();
  const st = stRaw ? afsNormState(stRaw) : '';
  if (st === '处理中') where.push(`status IN ('处理中','已同意')`);
  else if (st === '已驳回') where.push(`status IN ('已驳回','已拒绝')`);
  else if (st === '待处理' || st === '已完成') where.push(`status=${sqlStr(st, 20)}`);
  const tp = String(p.type || '').trim();
  if (['仅退款', '退货退款', '换货', '补发'].indexOf(tp) >= 0) where.push(`type=${sqlStr(tp, 20)}`);
  const q = String(p.q || '').trim().slice(0, 40);
  if (q) {
    const like = sqlStr('%' + q + '%', 80);
    where.push(`(ticket_no LIKE ${like} OR order_no LIKE ${like} OR user_name LIKE ${like} OR reason LIKE ${like})`);
  }
  /* App 端查看自己的售后单：带合法手机号时强制按本人过滤，不允许越权看别人的工单 */
  const phone = String(p.phone || '').trim().slice(0, 20);
  if (/^1\d{10}$/.test(phone)) {
    where.push(`phone=${sqlStr(phone, 20)}`);
    const forOrder = String(p.order_no || '').trim().slice(0, 40);
    if (forOrder) where.push(`order_no=${sqlStr(forOrder, 40)}`);
  }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const sql = `SET SESSION group_concat_max_len=8388608;
    SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
      'id',id,'ticket_no',ticket_no,'order_no',order_no,'goods_id',goods_id,
      'user_name',user_name,'phone',phone,'type',type,'reason',reason,
      'amount',amount,'qty',qty,'status',status,'remark',COALESCE(remark,''),
      'agent',COALESCE(agent,''),
      'apply_at',DATE_FORMAT(apply_at,'%Y-%m-%d %H:%i:%s'),
      'handle_at',IFNULL(DATE_FORMAT(handle_at,'%Y-%m-%d %H:%i:%s'),''))
      ORDER BY apply_at DESC, id DESC SEPARATOR ','), ''), ']')
    FROM (SELECT * FROM t_order_aftersale ${w} ORDER BY apply_at DESC, id DESC LIMIT 500) r;`;
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out || '[]'); } catch (_) {
      throw new Error('售后数据返回不是合法 JSON：' + out.slice(0, 120));
    }
    if (!Array.isArray(rows)) throw new Error('售后数据格式异常');
    rows.forEach(r => { r.state = afsNormState(r.status); r.status = r.state; });
    console.log(ts() + ' DB AFTERSALES OK rows=' + rows.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, rows, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    const miss = /doesn't exist|Unknown table/i.test(e.message);
    json(res, 200, { ok: false, error: miss ? '表 t_order_aftersale 不存在，请先执行数据库初始化脚本' : e.message });
  }
}

/* 售后操作：受理 / 完成 / 驳回。
   完成与驳回都会回写订单：完成 → 已完成；驳回 → 退回申请前状态，
   这样 App 订单列表、运营端订单管理、售后详情三处看到的是同一个结果。 */
async function dbAftersaleOp(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const id = Math.floor(Number(p.id));
  if (!(id > 0)) return json(res, 400, { ok: false, error: '工单 ID 不合法' });
  const op = String(p.op || '').trim();
  const agent = String(p.agent == null ? '' : p.agent).trim().slice(0, 40) || '运营客服';
  const remark = String(p.remark == null ? '' : p.remark).trim().slice(0, 500);
  let set = '';
  if (op === 'accept') set = `status='处理中',agent=${sqlStr(agent, 40)},remark=${sqlStr(remark || '已受理，正在处理', 500)}`;
  else if (op === 'finish') set = `status='已完成',agent=${sqlStr(agent, 40)},handle_at=NOW(),remark=${sqlStr(remark || '已处理完成', 500)}`;
  else if (op === 'reject') {
    if (!remark) return json(res, 400, { ok: false, error: '驳回需要填写原因' });
    set = `status='已驳回',agent=${sqlStr(agent, 40)},handle_at=NOW(),remark=${sqlStr(remark, 500)}`;
  } else {
    return json(res, 400, { ok: false, error: '不支持的售后操作：' + op });
  }
  const t0 = Date.now();
  try {
    await ensureAfsPrevStatus(cfg);
    let orderNo = '', prevStatus = '';
    try {
      const out = (await runSql(cfg, `SELECT order_no,COALESCE(prev_status,'') FROM t_order_aftersale WHERE id=${id} LIMIT 1;`)).trim();
      const [no, prev] = String(out).split(/\r?\n/)[0].split('\t');
      orderNo = String(no || '').trim();
      prevStatus = String(prev || '').trim();
    } catch (e) {
      const out = (await runSql(cfg, `SELECT order_no FROM t_order_aftersale WHERE id=${id} LIMIT 1;`)).trim();
      orderNo = String(out).split(/\r?\n/)[0].trim();
    }
    const sql = `UPDATE t_order_aftersale SET ${set} WHERE id=${id}; SELECT ROW_COUNT();`;
    const out = await runSql(cfg, sql);
    const lines = String(out).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const affected = Number(lines[lines.length - 1]) || 0;
    if (!affected) return json(res, 200, { ok: false, error: '这张售后单不存在或已被删除' });
    /* 关单（完成 / 驳回）才联动订单；受理只是中间态，订单继续停在「退款中」 */
    const orderStatus = (op === 'accept') ? '' : await afsSyncOrder(cfg, orderNo, op, prevStatus);
    console.log(ts() + ' DB AFTERSALE OP ' + op + ' id=' + id + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, op, id, affected, state: afsNormState(op === 'accept' ? '处理中' : (op === 'finish' ? '已完成' : '已驳回')),
      order_no: orderNo, order_status: orderStatus, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message });
  }
}

/* ============ App 申请售后：写 t_order_aftersale，订单同步进入「退款中」 ============
 * 用户只能对本人订单、且处于可售后状态（待发货/待收货/待评价/已完成）的商品申请；
 * 同一商品已申请但未处理完的件数会累计校验，避免超额退款。 */
const AFS_TYPES = ['仅退款', '退货退款', '换货', '补发'];
async function dbAftersaleCreate(cfg, payload, res) {
  const p = payload || {};
  const phone = String(p.phone == null ? '' : p.phone).trim().slice(0, 20);
  const orderNo = String(p.order_no == null ? '' : p.order_no).trim().slice(0, 40);
  const goodsId = Number(p.goods_id);
  const type = String(p.type == null ? '' : p.type).trim().slice(0, 20);
  const reason = String(p.reason == null ? '' : p.reason).trim().slice(0, 255);
  const qty = Math.floor(Number(p.qty) || 0);
  if (!/^1\d{10}$/.test(phone)) return json(res, 400, { ok: false, error: '请先登录后再申请售后' });
  if (!orderNo) return json(res, 400, { ok: false, error: '订单号为空' });
  if (AFS_TYPES.indexOf(type) < 0) return json(res, 400, { ok: false, error: '请选择售后类型' });
  if (!Number.isInteger(goodsId) || goodsId <= 0) return json(res, 400, { ok: false, error: '请选择售后商品' });
  if (reason.length < 2) return json(res, 400, { ok: false, error: '请填写售后原因（至少 2 个字）' });
  if (qty < 1 || qty > 99) return json(res, 400, { ok: false, error: '售后件数不合法' });
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
      SELECT JSON_OBJECT('id',id,'order_no',order_no,'phone',phone,'user_name',user_name,
        'status',status,'items',items,'amount',amount,'qty',qty) AS j
      FROM t_orders WHERE order_no=${sqlStr(orderNo, 40)} LIMIT 1) x;`)).trim();
    let rows;
    try { rows = JSON.parse(out); } catch (_) { throw new Error('订单数据返回不是合法 JSON'); }
    if (!Array.isArray(rows) || !rows.length)
      return json(res, 200, { ok: false, error: '订单不存在' });
    const o = rows[0];
    if (String(o.phone) !== phone)
      return json(res, 200, { ok: false, error: '订单不属于当前账号' });
    const st = orderNormStatus(o.status);
    if (!ORDER_FLOW[st] || ORDER_FLOW[st].indexOf('退款中') < 0)
      return json(res, 200, { ok: false, from: st, error: `订单当前是「${st}」，暂不能申请售后` });

    let items = o.items;
    if (typeof items === 'string') { try { items = JSON.parse(items); } catch (_) { items = []; } }
    const hit = (Array.isArray(items) ? items : []).find(it => Number(it && it.id) === goodsId);
    if (!hit) return json(res, 200, { ok: false, error: '这件商品不在该订单里' });
    const bought = Math.max(1, Math.floor(Number(hit.q) || 1));
    const usedOut = (await runSql(cfg, `SELECT COALESCE(SUM(qty),0) FROM t_order_aftersale
      WHERE order_no=${sqlStr(orderNo, 40)} AND goods_id=${goodsId}
        AND status NOT IN ('已驳回','已拒绝','已完成');`)).trim();
    const used = Math.max(0, Number(usedOut) || 0);
    if (used + qty > bought)
      return json(res, 200, { ok: false, error: `该商品剩余可申请 ${Math.max(0, bought - used)} 件` });

    const unitPrice = Number(hit.price) > 0 ? Number(hit.price)
      : (Number(o.amount) || 0) / Math.max(1, Number(o.qty) || 1);
    const amount = Math.round(unitPrice * qty * 100) / 100;
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    let ticketNo = '';
    for (let i = 0; i < 5; i++) {
      ticketNo = 'AS' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
        pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) +
        String(Math.floor(Math.random() * 900) + 100);
      const exists = Number((await runSql(cfg,
        `SELECT COUNT(*) FROM t_order_aftersale WHERE ticket_no=${sqlStr(ticketNo, 40)};`)).trim()) || 0;
      if (!exists) break;
    }
    await ensureAfsPrevStatus(cfg);
    let prevCol = '';
    try {
      const chk = (await runSql(cfg, `SELECT COUNT(*) FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_order_aftersale' AND COLUMN_NAME='prev_status';`)).trim();
      if (Number(String(chk).replace(/[^0-9]/g, ''))) prevCol = ',prev_status';
    } catch (_) {}
    await runSql(cfg, `INSERT INTO t_order_aftersale
      (ticket_no,order_no,goods_id,user_name,phone,type,reason,amount,qty,status,remark,agent,apply_at${prevCol})
      VALUES (${sqlStr(ticketNo, 40)},${sqlStr(orderNo, 40)},${goodsId},
        ${sqlStr(o.user_name || '', 60)},${sqlStr(phone, 20)},${sqlStr(type, 20)},
        ${sqlStr(reason, 255)},${amount.toFixed(2)},${qty},'待处理','','',NOW()${prevCol ? ',' + sqlStr(st, 20) : ''});`);

    /* 订单状态统一走状态机入口：refund = 当前状态 → 退款中 */
    let status = st;
    const cap = { body: null };
    await dbOrderTransition(cfg, { phone, order_no: orderNo, action: 'refund' }, {
      writeHead() {}, end(s) { try { cap.body = JSON.parse(s); } catch (_) {} }
    });
    if (cap.body && cap.body.ok) status = cap.body.to;
    console.log(ts() + ' APP AFTERSALE CREATE OK ticket=' + ticketNo + ' order_no=' + orderNo +
      ' type=' + type + ' qty=' + qty + ' amount=' + amount.toFixed(2) + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, ticket: { id: 0, ticket_no: ticketNo, order_no: orderNo,
      goods_id: goodsId, type, reason, amount, qty, status: '待处理', state: '待处理' },
      order: { order_no: orderNo, status }, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* ============ 商家管理：商品统计（全部按库内数据实时聚合） ============
 * 运营端「商家管理 - 商品统计」的每一列都从业务表算，不落冗余字段：
 *   商品种类 = COUNT(DISTINCT category)     商品数量 = 商品行数（含在售/下架）
 *   收藏量 / 转发量 = SUM(favorite) / SUM(share)
 *   交易额    = 订单实付金额按「该商家商品件数 / 订单总件数」分摊后求和
 *   订单数    = 含该商家商品的订单数（排除已取消、已退款）
 *   退单数    = 关联订单含该商家商品的售后单数（排除已驳回）
 *   退单率    = 退单数 / 订单数
 *   商家信誉  = 基础分 + 好评率加成 + 订单量加成 - 退单率扣分（0~100）
 *   商家等级  = 按信誉分自动分档，不手填
 * 口径写在这里，前端只展示，避免前后端各算一套。 */
const MERCHANT_LEVELS = [
  { min: 86, name: '钻石商家', key: 'diamond' },
  { min: 80, name: '金牌商家', key: 'gold' },
  { min: 74, name: '银牌商家', key: 'silver' },
  { min: 68, name: '铜牌商家', key: 'bronze' },
  { min: 0,  name: '普通商家', key: 'normal' }
];

/* ============ App 购物车：商品状态（商家 / 优惠 / 下架 / 售罄 / 限购 / 活动到期） ============
 * 按商品 id 列表查 t_goods（含下架 status=0），JOIN 商家，LEFT JOIN 当前进行中的活动，
 * 给每件商品算出购物车形态：
 *   offline  已下架   status=0
 *   soldout  已售罄   status=1 且 stock=0
 *   limited  限购     limit_qty>0（每单最多 limit_qty 件）
 *   expiring 活动即将到期  命中活动且 48 小时内结束
 *   promo    参加优惠  命中满减/满折/限时抢购等活动
 *   normal   普通在售
 * 一件商品可同时有多个形态（如限购+优惠），用 states 数组返回，cartState 取优先级最高的主形态。
 * ids 为空时返回演示商品（id 226~231），供「演示填充」一键塞满九种形态。 */
async function dbCartItems(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  let ids = Array.isArray(p.ids) ? p.ids.map(n => Math.floor(Number(n))).filter(n => n > 0) : [];
  const demoOnly = !ids.length;
  if (demoOnly) ids = [226, 227, 228, 229, 230, 231];
  const idList = ids.slice(0, 100).join(',');
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, `SET SESSION group_concat_max_len=8388608;
      SELECT CONCAT('[', COALESCE(GROUP_CONCAT(j ORDER BY mid,gid SEPARATOR ','),''),']') FROM (
        SELECT JSON_OBJECT(
          'id',g.id,'name',g.name,'spec',g.spec,'category',g.category,'brand',g.brand,
          'price',g.price,'stock',g.stock,'limit_qty',g.limit_qty,'status',g.status,
          'merchant_id',g.merchant_id,
          'merchant',COALESCE(m.name,'平台自营旗舰店'),
          'merchant_short',COALESCE(m.short_name,'自营'),
          'act_id',a.id,'act_title',COALESCE(a.title,''),'act_type',COALESCE(a.type,''),
          'act_price',COALESCE(a.price,0),
          'act_threshold',COALESCE(a.threshold,0),'act_off',COALESCE(a.off_amount,0),
          'act_discount',COALESCE(a.discount,0),
          'act_end_at',DATE_FORMAT(a.end_at,'%Y-%m-%d %H:%i'),
          'act_left_sec',CASE WHEN a.end_at IS NULL THEN 0 ELSE GREATEST(0,TIMESTAMPDIFF(SECOND,NOW(),a.end_at)) END
        ) AS j, g.merchant_id AS mid, g.id AS gid
        FROM t_goods g
        LEFT JOIN t_merchant m ON m.id=g.merchant_id
        LEFT JOIN t_activity a ON a.status=1 AND a.visible=1
          AND a.goods <> '全场商品' AND g.name LIKE CONCAT('%',a.goods,'%')
          AND NOW() BETWEEN a.start_at AND a.end_at
        WHERE g.id IN (${idList})
        GROUP BY g.id, m.id, a.id
      ) x;`)).trim();
    let rows; try { rows = JSON.parse(out || '[]'); } catch (_) { throw new Error('购物车商品数据不是合法 JSON'); }
    if (!Array.isArray(rows)) throw new Error('购物车商品数据格式异常');

    /* 同一商品可能命中多条活动，SQL 按 (g.id,a.id) 分组会产生多行；这里按商品折叠，保留最优活动 */
    const merged = {};
    rows.forEach(r => {
      const k = Number(r.id);
      const cur = merged[k];
      if (!cur) { merged[k] = Object.assign({}, r); return; }
      /* 活动价 > 满减 > 其它；即将到期的优先展示 */
      const rank = x => (Number(x.act_price) > 0 ? 30 : 0) + (Number(x.act_off) > 0 ? 20 : 0) + (Number(x.act_left_sec) > 0 && Number(x.act_left_sec) <= 48 * 3600 ? 40 : 0);
      if (rank(r) > rank(cur)) merged[k] = Object.assign({}, cur, r);
    });

    const PRIORITY = { offline: 5, soldout: 4, expiring: 3, limited: 2, promo: 1, normal: 0 };
    const items = Object.keys(merged).map(k => {
      const r = merged[k];
      const states = [];
      if (Number(r.status) === 0) states.push('offline');
      if (Number(r.status) !== 0 && Number(r.stock) <= 0) states.push('soldout');
      if (Number(r.limit_qty) > 0) states.push('limited');
      if (r.act_id) {
        const left = Number(r.act_left_sec) || 0;
        if (left > 0 && left <= 48 * 3600) states.push('expiring');
        else states.push('promo');
      }
      if (!states.length) states.push('normal');
      const cartState = states.slice().sort((a, b) => PRIORITY[b] - PRIORITY[a])[0];
      const buyable = Number(r.status) !== 0 && Number(r.stock) > 0;
      /* 结算价：限时抢购有活动价则用活动价，否则用售价 */
      const settlePrice = r.act_id && Number(r.act_price) > 0 ? Number(r.act_price) : Number(r.price);
      return Object.assign({}, r, {
        id: Number(r.id), status: Number(r.status), stock: Number(r.stock),
        limit_qty: Number(r.limit_qty), merchant_id: Number(r.merchant_id),
        price: Number(r.price), settlePrice,
        states, cartState, buyable,
        expiring: states.indexOf('expiring') >= 0,
        act_left_sec: Number(r.act_left_sec) || 0
      });
    }).sort((a, b) => a.merchant_id - b.merchant_id || a.id - b.id);

    console.log(ts() + ' DB CART ITEMS n=' + items.length + (demoOnly ? ' demo' : '') + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, demo: demoOnly, items, elapsed: Date.now() - t0 });
  } catch (e) {
    const miss = /doesn't exist|Unknown column/i.test(e.message);
    json(res, 200, { ok: false, error: miss ? '请先双击「初始化购物车演示.bat」升级商品表' : e.message });
  }
}

async function dbMerchants(cfg, payload, res) {
  const t0 = Date.now();
  const q1 = async (sql, fb) => {
    try {
      const out = (await runSql(cfg, sql)).trim();
      if (!out) return fb;
      const v = JSON.parse(out);
      return v == null ? fb : v;
    } catch (e) {
      console.warn(ts() + ' MERCHANT QUERY FAIL ' + e.message);
      return fb;
    }
  };
  const arr = sql => `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (${sql}) x;`;

  try {
    const [base, deals, refunds, kinds] = await Promise.all([
      /* 商家基础信息 + 商品聚合 + 评价好评率 */
      q1(arr(`SELECT JSON_OBJECT(
          'id',m.id,'name',m.name,'short_name',m.short_name,'type',m.type,
          'brand_scope',COALESCE(m.brand_scope,''),'category_scope',COALESCE(m.category_scope,''),
          'join_at',DATE_FORMAT(m.join_at,'%Y-%m-%d'),'status',m.status,'base_credit',m.base_credit,
          'cats',COALESCE(g.cats,0),'goods',COALESCE(g.n,0),'on_sale',COALESCE(g.on_sale,0),
          'off_sale',COALESCE(g.off_sale,0),'favorite',COALESCE(g.fav,0),'share',COALESCE(g.share,0),
          'stock',COALESCE(g.stock,0),'cat_list',COALESCE(g.cat_list,''),
          'rv_n',COALESCE(r.n,0),'rv_rate',COALESCE(r.rate,0)) AS j
        FROM t_merchant m
        LEFT JOIN (
          SELECT merchant_id, COUNT(*) AS n, SUM(status=1) AS on_sale, SUM(status=0) AS off_sale,
            COUNT(DISTINCT category) AS cats, SUM(favorite) AS fav, SUM(share) AS share, SUM(stock) AS stock,
            SUBSTRING_INDEX(GROUP_CONCAT(DISTINCT category ORDER BY category SEPARATOR '、'),'、',4) AS cat_list
          FROM t_goods GROUP BY merchant_id
        ) g ON g.merchant_id = m.id
        LEFT JOIN (
          SELECT g2.merchant_id, COUNT(*) AS n,
            ROUND(SUM(c.rating >= 4) * 100 / COUNT(*)) AS rate
          FROM t_comment c JOIN t_goods g2 ON g2.id = c.target_id
          WHERE c.target_type='goods' AND c.status='已通过'
          GROUP BY g2.merchant_id
        ) r ON r.merchant_id = m.id
        ORDER BY m.id`), []),

      /* 订单数 + 交易额：按订单明细分摊实付金额，跨店订单各算各的 */
      q1(arr(`SELECT JSON_OBJECT('mid',g.merchant_id,'orders',COUNT(DISTINCT li.order_no),
          'gmv',ROUND(COALESCE(SUM(li.amount * li.q / NULLIF(li.lq,0)),0),2),
          'qty',COALESCE(SUM(li.q),0)) AS j
        FROM (
          SELECT o.order_no, o.amount, it.gid, it.q,
            SUM(it.q) OVER (PARTITION BY o.order_no) AS lq
          FROM t_orders o
          JOIN JSON_TABLE(COALESCE(o.items, JSON_ARRAY()), '$[*]'
            COLUMNS(gid BIGINT PATH '$.id', q INT PATH '$.q')) it
          WHERE o.status NOT IN ('已取消','已退款','待付款')
        ) li JOIN t_goods g ON g.id = li.gid
        GROUP BY g.merchant_id`), []),

      /* 退单：售后单已带商品主键（goods_id），直接按商品归属算到商家；已驳回不计入 */
      q1(arr(`SELECT JSON_OBJECT('mid',g.merchant_id,'refunds',COUNT(*),
          'refund_amount',ROUND(COALESCE(SUM(a.amount),0),2)) AS j
        FROM t_order_aftersale a
        JOIN t_goods g ON g.id = a.goods_id
        WHERE a.status NOT IN ('已拒绝','已驳回')
        GROUP BY g.merchant_id`), []),

      /* 平台整体口径：订单按全平台去重（跨店订单在每家会各算一次，合计不能直接相加） */
      q1(`SELECT JSON_OBJECT(
          'kinds',(SELECT COUNT(DISTINCT category) FROM t_goods),
          'goods',(SELECT COUNT(*) FROM t_goods),
          'on_sale',(SELECT COUNT(*) FROM t_goods WHERE status=1),
          'orders',(SELECT COUNT(DISTINCT o.order_no) FROM t_orders o
            JOIN JSON_TABLE(COALESCE(o.items, JSON_ARRAY()), '$[*]'
              COLUMNS(gid BIGINT PATH '$.id')) it ON TRUE
            JOIN t_goods g ON g.id = it.gid
            WHERE o.status NOT IN ('已取消','已退款','待付款')),
          'refunds',(SELECT COUNT(*) FROM t_order_aftersale
            WHERE status NOT IN ('已拒绝','已驳回') AND goods_id IS NOT NULL));`, {})
    ]);

    const dealMap = new Map(deals.map(x => [Number(x.mid), x]));
    const refundMap = new Map(refunds.map(x => [Number(x.mid), x]));
    const rows = base.map(m => {
      const d = dealMap.get(Number(m.id)) || {};
      const rf = refundMap.get(Number(m.id)) || {};
      const orders = Number(d.orders) || 0;
      const refunds_ = Number(rf.refunds) || 0;
      const gmv = Number(d.gmv) || 0;
      const rvRate = Number(m.rv_rate) || 0;
      const refundRate = orders > 0 ? Math.round(refunds_ * 1000 / orders) / 10 : 0;
      /* 信誉 = 基础分(60~84) + 好评率加成(每点 0.3) + 订单量加成(最多 6) - 退单率扣分(每点 0.5) */
      let credit = (Number(m.base_credit) || 60)
        + (rvRate - 80) * 0.3
        + Math.min(6, orders * 0.1)
        - refundRate * 0.5;
      credit = Math.max(0, Math.min(100, Math.round(credit * 10) / 10));
      const lv = MERCHANT_LEVELS.find(x => credit >= x.min) || MERCHANT_LEVELS[MERCHANT_LEVELS.length - 1];
      return {
        id: Number(m.id), name: m.name, short_name: m.short_name, type: m.type,
        brand_scope: m.brand_scope, category_scope: m.category_scope,
        join_at: m.join_at, status: m.status,
        cats: Number(m.cats) || 0, cat_list: m.cat_list || '',
        goods: Number(m.goods) || 0, on_sale: Number(m.on_sale) || 0, off_sale: Number(m.off_sale) || 0,
        favorite: Number(m.favorite) || 0, share: Number(m.share) || 0, stock: Number(m.stock) || 0,
        rv_n: Number(m.rv_n) || 0, rv_rate: rvRate,
        credit, level: lv.name, level_key: lv.key,
        gmv, orders, qty: Number(d.qty) || 0,
        refunds: refunds_, refund_rate: refundRate,
        refund_amount: Number(rf.refund_amount) || 0
      };
    });

    const sum = (k) => rows.reduce((s, r) => s + (Number(r[k]) || 0), 0);
    /* 订单 / 退单总数用平台去重口径，避免跨店订单在每家重复计入后相加虚高 */
    const totalOrders = Number(kinds.orders) || 0;
    const totalRefunds = Number(kinds.refunds) || 0;
    const summary = {
      merchants: rows.length,
      cats: Number(kinds.kinds) || 0,
      goods: Number(kinds.goods) || 0,
      on_sale: Number(kinds.on_sale) || 0,
      favorite: sum('favorite'),
      share: sum('share'),
      gmv: Math.round(sum('gmv') * 100) / 100,
      orders: totalOrders,
      refunds: totalRefunds,
      refund_rate: totalOrders > 0 ? Math.round(totalRefunds * 1000 / totalOrders) / 10 : 0,
      credit: rows.length ? Math.round(rows.reduce((s, r) => s + r.credit, 0) / rows.length * 10) / 10 : 0,
      rv_n: sum('rv_n'),
      refund_amount: Math.round(sum('refund_amount') * 100) / 100
    };
    console.log(ts() + ' DB MERCHANTS OK rows=' + rows.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, rows, summary, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    const miss = /doesn't exist|Unknown table|Unknown column/i.test(e.message);
    json(res, 200, {
      ok: false,
      error: miss ? '表 t_merchant 或 t_goods.merchant_id 不存在，请先双击「初始化商家数据.bat」' : e.message
    });
  }
}

/* ============ App 社交数据：统一收藏表 + 关注/粉丝 ============
 * 收藏七类（goods/note/feed/article/post/circle/merchant）都存在 t_favorite，
 * 靠 target_type + target_id 定位；展示详情按主键 JOIN 各业务表实时取，不落冗余。
 * 关注关系 t_follow：我的关注 = follower_phone=我，我的粉丝 = followee_id=我的用户id。 */

/* 用手机号查 t_users.id（粉丝查询要用「我是谁」的用户主键） */
async function userIdOfPhone(cfg, phone) {
  if (!/^1\d{10}$/.test(phone)) return 0;
  try {
    const out = (await runSql(cfg, `SELECT id FROM t_users WHERE phone=${sqlStr(phone, 20)} LIMIT 1;`)).trim();
    return Number(String(out).replace(/[^0-9]/g, '')) || 0;
  } catch (_) { return 0; }
}

/* 收藏列表：一次查出七类，按 f.id 倒序；详情字段从各业务表补 */
async function dbFavList(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const phone = String(p.phone == null ? '' : p.phone).trim().slice(0, 20);
  if (!/^1\d{10}$/.test(phone)) return json(res, 400, { ok: false, error: '请先登录' });
  const t0 = Date.now();
  try {
    const sql = `SET SESSION group_concat_max_len=8388608;
      SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
        'id', f.id, 'type', f.target_type, 'target_id', f.target_id,
        'title', x.title, 'sub', x.sub, 'img', COALESCE(x.img,''),
        'price', COALESCE(x.price,''), 'created_at', DATE_FORMAT(f.created_at,'%Y-%m-%d'))
        ORDER BY f.id DESC SEPARATOR ','), ''), ']')
      FROM t_favorite f
      JOIN (
        SELECT 'goods' AS k, g.id AS id, g.name AS title,
          CONCAT(g.spec,' · ',g.brand) AS sub, g.image AS img, CONCAT('¥',g.price) AS price
        FROM t_goods g
        UNION ALL
        SELECT 'note', n.id, n.title, COALESCE(u.nickname,'妈妈用户'),
          COALESCE(NULLIF(n.cover,''), JSON_UNQUOTE(JSON_EXTRACT(n.images,'$[0]')), ''), ''
        FROM t_notes n LEFT JOIN t_users u ON u.id=n.user_id
        UNION ALL
        SELECT 'feed', fd.id, LEFT(fd.content,60), COALESCE(u.nickname,'妈妈用户'),
          JSON_UNQUOTE(JSON_EXTRACT(fd.images,'$[0]')), ''
        FROM t_feeds fd LEFT JOIN t_users u ON u.id=fd.user_id
        UNION ALL
        SELECT 'article', a.id, a.title, COALESCE(a.author,'贝优芽育儿组'), a.cover, ''
        FROM t_article a
        UNION ALL
        SELECT 'post', po.id, po.title, COALESCE(u.nickname,'妈妈用户'), '', ''
        FROM t_posts po LEFT JOIN t_users u ON u.id=po.user_id
        UNION ALL
        SELECT 'circle', c.id, c.name, c.description, '', ''
        FROM t_circle c
        UNION ALL
        SELECT 'merchant', m.id, m.name, CONCAT(m.type,' · ',m.short_name), '', ''
        FROM t_merchant m
      ) x ON x.k = f.target_type AND x.id = f.target_id
      WHERE f.phone=${sqlStr(phone, 20)};`;
    let rows;
    try { rows = JSON.parse((await runSql(cfg, sql)).trim() || '[]'); }
    catch (_) { throw new Error('收藏数据返回不是合法 JSON'); }
    if (!Array.isArray(rows)) throw new Error('收藏数据格式异常');
    const counts = {};
    (rows || []).forEach(r => { counts[r.type] = (counts[r.type] || 0) + 1; });
    console.log(ts() + ' DB FAV LIST phone=' + phone + ' rows=' + rows.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, rows, counts, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    const miss = /doesn't exist|Unknown table|Unknown column/i.test(e.message);
    json(res, 200, { ok: false,
      error: miss ? '表 t_favorite 不存在，请先双击「初始化社交数据.bat」' : e.message });
  }
}

/* 收藏操作：add 幂等（IGNORE），remove 按 phone+type+target 精确删除 */
async function dbFavOp(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const phone = String(p.phone == null ? '' : p.phone).trim().slice(0, 20);
  const type = String(p.target_type || '').trim().slice(0, 12);
  const targetId = Math.floor(Number(p.target_id));
  const op = String(p.op || '').trim();
  const TYPES = ['goods','note','feed','article','post','circle','merchant'];
  if (!/^1\d{10}$/.test(phone)) return json(res, 400, { ok: false, error: '请先登录' });
  if (TYPES.indexOf(type) < 0) return json(res, 400, { ok: false, error: '收藏类型不正确' });
  if (!(targetId > 0)) return json(res, 400, { ok: false, error: '目标 ID 不合法' });
  let sql = '';
  if (op === 'add') {
    sql = `INSERT IGNORE INTO t_favorite (phone,target_type,target_id) VALUES
      (${sqlStr(phone,20)}, ${sqlStr(type,12)}, ${targetId});`;
  } else if (op === 'remove') {
    sql = `DELETE FROM t_favorite WHERE phone=${sqlStr(phone,20)}
      AND target_type=${sqlStr(type,12)} AND target_id=${targetId};`;
  } else return json(res, 400, { ok: false, error: '不支持的收藏操作：' + op });
  const t0 = Date.now();
  try {
    await runSql(cfg, sql);
    console.log(ts() + ' DB FAV OP ' + op + ' ' + type + '#' + targetId + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, op, type, target_id: targetId, elapsed: Date.now() - t0 });
  } catch (e) {
    const miss = /doesn't exist|Unknown table/i.test(e.message);
    json(res, 200, { ok: false,
      error: miss ? '表 t_favorite 不存在，请先双击「初始化社交数据.bat」' : e.message });
  }
}

/* 关注 / 粉丝列表：following=我关注的人，followers=关注我的人 */
async function dbFollowList(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const phone = String(p.phone == null ? '' : p.phone).trim().slice(0, 20);
  if (!/^1\d{10}$/.test(phone)) return json(res, 400, { ok: false, error: '请先登录' });
  const t0 = Date.now();
  try {
    const myId = await userIdOfPhone(cfg, phone);
    const mkObj = `JSON_OBJECT('id',u.id,'nickname',u.nickname,'avatar',COALESCE(u.avatar,''),
      'level',COALESCE(u.level,'普通用户'),'points',COALESCE(u.points,0),'baby_month',u.baby_month,
      'followed_at',DATE_FORMAT(f.created_at,'%Y-%m-%d'))`;
    const arr = `SET SESSION group_concat_max_len=8388608;
      SELECT CONCAT('[', COALESCE(GROUP_CONCAT(j ORDER BY jt SEPARATOR ','), ''), ']') FROM (`;
    const followingSql = `${arr}
        SELECT ${mkObj} AS j, f.created_at AS jt
        FROM t_follow f JOIN t_users u ON u.id=f.followee_id
        WHERE f.follower_phone=${sqlStr(phone,20)}) x;`;
    const followersSql = `${arr}
        SELECT ${mkObj} AS j, f.created_at AS jt
        FROM t_follow f JOIN t_users u ON u.phone=f.follower_phone
        WHERE f.followee_id=${myId}) x;`;
    const [fOut, fansOut] = await Promise.all([
      runSql(cfg, followingSql), runSql(cfg, followersSql)
    ]);
    let following, followers;
    try { following = JSON.parse(fOut.trim() || '[]'); } catch (_) { throw new Error('关注数据返回不是合法 JSON'); }
    try { followers = JSON.parse(fansOut.trim() || '[]'); } catch (_) { throw new Error('粉丝数据返回不是合法 JSON'); }
    console.log(ts() + ' DB FOLLOW LIST phone=' + phone + ' following=' + following.length
      + ' followers=' + followers.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, following, followers, my_id: myId,
      following_count: following.length, followers_count: followers.length, elapsed: Date.now() - t0 });
  } catch (e) {
    const miss = /doesn't exist|Unknown table/i.test(e.message);
    json(res, 200, { ok: false,
      error: miss ? '表 t_follow 不存在，请先双击「初始化社交数据.bat」' : e.message });
  }
}

/* 关注操作：add 幂等，remove 精确删除；不允许关注自己 */
async function dbFollowOp(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const phone = String(p.phone == null ? '' : p.phone).trim().slice(0, 20);
  const targetId = Math.floor(Number(p.target_id || p.followee_id));
  const op = String(p.op || '').trim();
  if (!/^1\d{10}$/.test(phone)) return json(res, 400, { ok: false, error: '请先登录' });
  if (!(targetId > 0)) return json(res, 400, { ok: false, error: '用户 ID 不合法' });
  const t0 = Date.now();
  try {
    const myId = await userIdOfPhone(cfg, phone);
    if (myId === targetId && op === 'add') return json(res, 200, { ok: false, error: '不能关注自己' });
    let sql = '';
    if (op === 'add') {
      sql = `INSERT IGNORE INTO t_follow (follower_phone,followee_id) VALUES
        (${sqlStr(phone,20)}, ${targetId});`;
    } else if (op === 'remove') {
      sql = `DELETE FROM t_follow WHERE follower_phone=${sqlStr(phone,20)} AND followee_id=${targetId};`;
    } else return json(res, 400, { ok: false, error: '不支持的关注操作：' + op });
    await runSql(cfg, sql);
    console.log(ts() + ' DB FOLLOW OP ' + op + ' target=' + targetId + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, op, target_id: targetId, elapsed: Date.now() - t0 });
  } catch (e) {
    const miss = /doesn't exist|Unknown table/i.test(e.message);
    json(res, 200, { ok: false,
      error: miss ? '表 t_follow 不存在，请先双击「初始化社交数据.bat」' : e.message });
  }
}

/* ============ 数据统计：一块业务一页，这里一次算完所有板块 ============
 * 口径统一为「时间区间左闭右开」，与 AI 客服统计一致；
 * 订单金额只算有效单（排除已取消），退款金额只算已完成的售后单。 */
async function dbStatBoard(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const from = statDay(p.from, false);
  const to = statDay(p.to, true);
  const t0 = Date.now();
  const range = col => {
    const w = [];
    if (from) w.push(`${col}>=${sqlStr(from, 19)}`);
    if (to) w.push(`${col}<${sqlStr(to, 19)}`);
    return w.length ? ' AND ' + w.join(' AND ') : '';
  };
  const q1 = async (sql, fb) => {
    try {
      const out = (await runSql(cfg, sql)).trim();
      if (!out) return fb;
      const v = JSON.parse(out);
      return v == null ? fb : v;
    } catch (_) { return fb; }
  };
  const arr = sql => `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (${sql}) x;`;
  try {
    const [
      goods, goodsCats, goodsBrands,
      ordAll, ordRange, ordStatus, ordPay, ordTrend,
      revAll, revRange, revStatus, revRating, revTop,
      afsAll, afsRange, afsStatus, afsType, afsRefund,
      userAll, userRange, userLevel,
      actAll, actType, actState,
      comm,
      csAll, csMsgAll, csMsgRange,
      aiRange, aiScene,
      kb, cmtAll, cmtByType, cmtByStatus
    ] = await Promise.all([
      q1(`SELECT JSON_OBJECT('total',COUNT(*),'on',COALESCE(SUM(status=1),0),'off',COALESCE(SUM(status=0),0),
        'stock',COALESCE(SUM(stock),0),'low',COALESCE(SUM(stock<20),0),
        'priceAvg',ROUND(COALESCE(AVG(price),0),2),'priceMax',COALESCE(MAX(price),0),
        'comments',COALESCE(SUM(comments),0)) FROM t_goods;`, {}),
      q1(arr(`SELECT JSON_OBJECT('k',category,'n',COUNT(*)) AS j FROM t_goods GROUP BY category ORDER BY COUNT(*) DESC LIMIT 8`), []),
      q1(arr(`SELECT JSON_OBJECT('k',brand,'n',COUNT(*)) AS j FROM t_goods GROUP BY brand ORDER BY COUNT(*) DESC LIMIT 6`), []),
      q1(`SELECT JSON_OBJECT('total',COUNT(*),'gmv',COALESCE(SUM(amount),0),'qty',COALESCE(SUM(qty),0))
        FROM t_orders WHERE status<>'已取消';`, {}),
      q1(`SELECT JSON_OBJECT('total',COUNT(*),'gmv',COALESCE(SUM(amount),0),'qty',COALESCE(SUM(qty),0))
        FROM t_orders WHERE status<>'已取消'${range('created_at')};`, {}),
      q1(arr(`SELECT JSON_OBJECT('k',status,'n',COUNT(*),'amt',COALESCE(SUM(amount),0)) AS j
        FROM t_orders WHERE 1=1${range('created_at')} GROUP BY status ORDER BY COUNT(*) DESC`), []),
      q1(arr(`SELECT JSON_OBJECT('k',k,'n',n) AS j FROM (
        SELECT CASE WHEN pay_method='' THEN '未支付' ELSE pay_method END AS k, COUNT(*) AS n
        FROM t_orders WHERE 1=1${range('created_at')} GROUP BY k ORDER BY n DESC) t`), []),
      q1(arr(`SELECT JSON_OBJECT('d',DATE_FORMAT(d,'%m-%d'),'n',n,'amt',amt) AS j FROM (
        SELECT DATE(created_at) d, COUNT(*) n, COALESCE(SUM(amount),0) amt FROM t_orders
        WHERE status<>'已取消' AND created_at>=DATE_SUB(CURDATE(), INTERVAL 13 DAY)
        GROUP BY d ORDER BY d) t`), []),
      q1(`SELECT JSON_OBJECT('total',COUNT(*),'avg',ROUND(COALESCE(AVG(rating),0),2),
        'good',COALESCE(SUM(rating>=4),0),'bad',COALESCE(SUM(rating<=2),0),
        'withImg',COALESCE(SUM(imgs IS NOT NULL AND JSON_LENGTH(imgs)>0),0),
        'replied',COALESCE(SUM(reply<>''),0)) FROM t_comment WHERE target_type='goods';`, {}),
      q1(`SELECT JSON_OBJECT('total',COUNT(*),'avg',ROUND(COALESCE(AVG(rating),0),2))
        FROM t_comment WHERE target_type='goods'${range('created_at')};`, {}),
      q1(arr(`SELECT JSON_OBJECT('k',status,'n',COUNT(*)) AS j FROM t_comment
        WHERE target_type='goods' GROUP BY status ORDER BY COUNT(*) DESC`), []),
      q1(arr(`SELECT JSON_OBJECT('k',CONCAT(rating,' 星'),'n',COUNT(*)) AS j FROM t_comment
        WHERE target_type='goods' GROUP BY rating ORDER BY rating DESC`), []),
      q1(arr(`SELECT JSON_OBJECT('k',target_title,'n',COUNT(*),'avg',ROUND(AVG(rating),2)) AS j
        FROM t_comment WHERE target_type='goods'
        GROUP BY target_title ORDER BY COUNT(*) DESC LIMIT 6`), []),
      q1(`SELECT JSON_OBJECT('total',COUNT(*),'amount',COALESCE(SUM(amount),0)) FROM t_order_aftersale;`, {}),
      q1(`SELECT JSON_OBJECT('total',COUNT(*),'amount',COALESCE(SUM(amount),0)) FROM t_order_aftersale WHERE 1=1${range('apply_at')};`, {}),
      q1(arr(`SELECT JSON_OBJECT('k',k,'n',n) AS j FROM (
        SELECT CASE WHEN status='已同意' THEN '处理中'
          WHEN status='已拒绝' THEN '已驳回' ELSE status END AS k, COUNT(*) AS n
        FROM t_order_aftersale GROUP BY k ORDER BY n DESC) t`), []),
      q1(arr(`SELECT JSON_OBJECT('k',type,'n',COUNT(*),'amt',COALESCE(SUM(amount),0)) AS j
        FROM t_order_aftersale GROUP BY type ORDER BY COUNT(*) DESC`), []),
      q1(`SELECT JSON_OBJECT('refund',COALESCE(SUM(amount),0)) FROM t_order_aftersale WHERE status='已完成';`, {}),
      q1(`SELECT JSON_OBJECT('total',COUNT(*),'points',COALESCE(SUM(points),0)) FROM t_users;`, {}),
      q1(`SELECT JSON_OBJECT('total',COUNT(*)) FROM t_users WHERE 1=1${range('created_at')};`, {}),
      q1(arr(`SELECT JSON_OBJECT('k',level,'n',COUNT(*)) AS j FROM t_users GROUP BY level ORDER BY COUNT(*) DESC`), []),
      q1(`SELECT JSON_OBJECT('total',COUNT(*),'visible',COALESCE(SUM(visible=1),0),'on',COALESCE(SUM(status=1),0)) FROM t_activity;`, {}),
      q1(arr(`SELECT JSON_OBJECT('k',type,'n',COUNT(*)) AS j FROM t_activity GROUP BY type ORDER BY COUNT(*) DESC`), []),
      q1(arr(`SELECT JSON_OBJECT('k',k,'n',n) AS j FROM (
        SELECT CASE WHEN status=0 THEN '已下架'
          WHEN start_at IS NOT NULL AND start_at>NOW() THEN '未开始'
          WHEN end_at IS NOT NULL AND end_at<NOW() THEN '已结束' ELSE '进行中' END AS k, COUNT(*) AS n
        FROM t_activity GROUP BY k ORDER BY n DESC) t`), []),
      q1(`SELECT JSON_OBJECT('article',(SELECT COUNT(*) FROM t_article),
        'notes',(SELECT COUNT(*) FROM t_notes),'circle',(SELECT COUNT(*) FROM t_circle),
        'post',(SELECT COUNT(*) FROM t_posts),'feed',(SELECT COUNT(*) FROM t_feeds),
        'notesWait',(SELECT COUNT(*) FROM t_notes WHERE status='待发布'),
        'postHide',(SELECT COUNT(*) FROM t_posts WHERE status='已隐藏'),
        'articleRange',(SELECT COUNT(*) FROM t_article WHERE 1=1${range('created_at')}),
        'notesRange',(SELECT COUNT(*) FROM t_notes WHERE 1=1${range('created_at')}),
        'postRange',(SELECT COUNT(*) FROM t_posts WHERE 1=1${range('created_at')}))`, {}),
      q1(`SELECT JSON_OBJECT('sessions',COUNT(*),'pending',COALESCE(SUM(status=0),0),
        'serving',COALESCE(SUM(status=1),0),'done',COALESCE(SUM(status=2),0),
        'sessionsRange',COALESCE(SUM(created_at${from ? '>=' + sqlStr(from, 19) : ">='1970-01-01'"}),0)) FROM t_cs_session;`, {}),
      q1(`SELECT COUNT(*) FROM t_cs_message;`, 0),
      q1(`SELECT COUNT(*) FROM t_cs_message WHERE 1=1${range('created_at')};`, 0),
      q1(`SELECT JSON_OBJECT('opens',COALESCE(SUM(event='open'),0),'chats',COALESCE(SUM(event='chat'),0),
        'transfers',COALESCE(SUM(event='transfer'),0),'users',COUNT(DISTINCT user_key))
        FROM t_ai_stat_event WHERE 1=1${range('created_at')};`, {}),
      q1(arr(`SELECT JSON_OBJECT('k',scene,'opens',COALESCE(SUM(event='open'),0),
        'chats',COALESCE(SUM(event='chat'),0),'transfers',COALESCE(SUM(event='transfer'),0)) AS j
        FROM t_ai_stat_event WHERE 1=1${range('created_at')} GROUP BY scene ORDER BY COUNT(*) DESC`), []),
      q1(`SELECT JSON_OBJECT('pre',(SELECT COUNT(*) FROM t_kb_pre),'in',(SELECT COUNT(*) FROM t_kb_in),
        'after',(SELECT COUNT(*) FROM t_kb_after),'symptom',(SELECT COUNT(*) FROM t_baby_symptom))`, {}),
      /* 内容评论（文章 / 种草 / 帖子 / 动态）：与商品评论同表，按 target_type 排除 goods；
         商品评论的条数由上面的 review 板块给出，两边不重复计数 */
      q1(`SELECT JSON_OBJECT('total',COUNT(*),'pending',COALESCE(SUM(status='待审核'),0),
        'passed',COALESCE(SUM(status='已通过'),0),'rejected',COALESCE(SUM(status='已驳回'),0),
        'replied',COALESCE(SUM(reply<>''),0),
        'goods',(SELECT COUNT(*) FROM t_comment WHERE target_type='goods'))
        FROM t_comment WHERE target_type<>'goods';`, {}),
      q1(arr(`SELECT JSON_OBJECT('k',target_type,'n',COUNT(*)) AS j FROM t_comment
        WHERE target_type<>'goods' GROUP BY target_type ORDER BY COUNT(*) DESC`), []),
      q1(arr(`SELECT JSON_OBJECT('k',status,'n',COUNT(*)) AS j FROM t_comment
        WHERE target_type<>'goods' GROUP BY status ORDER BY COUNT(*) DESC`), [])
    ]);

    const board = {
      from: from.slice(0, 10), to: to ? to.slice(0, 10) : '',
      goods: Object.assign({}, goods, { cats: goodsCats || [], brands: goodsBrands || [] }),
      order: Object.assign({}, ordAll, {
        range: ordRange || {}, byStatus: ordStatus || [], byPay: ordPay || [], trend: ordTrend || []
      }),
      review: Object.assign({}, revAll, {
        range: revRange || {}, byStatus: revStatus || [], byRating: revRating || [], top: revTop || []
      }),
      aftersale: Object.assign({}, afsAll, {
        range: afsRange || {}, byStatus: afsStatus || [], byType: afsType || [], refund: (afsRefund || {}).refund || 0
      }),
      user: Object.assign({}, userAll, { range: userRange || {}, byLevel: userLevel || [] }),
      act: Object.assign({}, actAll, { byType: actType || [], byState: actState || [] }),
      community: comm || {},
      cs: Object.assign({}, csAll, { msgs: Number(csMsgAll) || 0, msgsRange: Number(csMsgRange) || 0 }),
      ai: Object.assign({}, aiRange, { byScene: aiScene || [] }),
      comment: Object.assign({}, cmtAll, { byType: cmtByType || [], byStatus: cmtByStatus || [] }),
      kb: kb || {}
    };
    console.log(ts() + ' DB STAT BOARD OK from=' + (board.from || '-') + ' to=' + (board.to || '-')
      + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, board, elapsed: Date.now() - t0 });
  } catch (e) {
    console.log(ts() + ' DB STAT BOARD FAIL ' + e.message);
    json(res, 200, { ok: false, error: e.message });
  }
}

/* ============ 婴儿症状知识库：t_baby_symptom ============
 * 运营端「知识库管理 - 婴儿症状知识库」使用；同时供 AI 助手做行为解读时检索。
 * 一条记录 = 一个可观察的症状/行为，四段结构固定：表现特征 → 常见原因 → 家庭护理 → 需就医信号 */
async function dbSymptom(cfg, res) {
  const sql = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
    SELECT JSON_OBJECT('id',id,'name',name,'category',category,'age_range',age_range,
      'level',level,'keywords',keywords,'sign',COALESCE(sign,''),
      'cause',COALESCE(cause,''),'care',COALESCE(care,''),'danger',COALESCE(danger,''),
      'status',status,'sort_no',sort_no,
      'updated_at',DATE_FORMAT(updated_at,'%Y-%m-%d %H:%i:%s')) AS j
    FROM t_baby_symptom ORDER BY sort_no DESC, id) x;`;
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out); } catch (_) {
      throw new Error('症状库数据返回不是合法 JSON：' + out.slice(0, 120));
    }
    if (!Array.isArray(rows)) throw new Error('症状库数据格式异常');
    console.log(ts() + ' DB SYMPTOM OK rows=' + rows.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, rows, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 新增/编辑症状知识：按 id UPSERT；name 唯一键冲突时同样走更新 */
async function dbSymptomSave(cfg, row, res) {
  if (!row || !String(row.name || '').trim())
    return json(res, 400, { ok: false, error: '症状/行为名称不能为空' });
  const LV = ['常见', '留意', '就医'];
  const level = LV.indexOf(String(row.level || '')) >= 0 ? String(row.level) : '常见';
  const id = Number(row.id) > 0 ? Math.floor(Number(row.id)) : 'NULL';
  const sql = `INSERT INTO t_baby_symptom
      (id,name,category,age_range,level,keywords,sign,cause,care,danger,status,sort_no)
    VALUES (${id},${sqlStr(row.name, 120)},${sqlStr(row.category, 40)},${sqlStr(row.age_range, 40)},
      ${sqlStr(level, 20)},${sqlStr(row.keywords, 255)},${sqlStr(row.sign, 4000)},
      ${sqlStr(row.cause, 4000)},${sqlStr(row.care, 4000)},${sqlStr(row.danger, 4000)},
      ${Number(row.status) === 0 ? 0 : 1},${sqlNum(row.sort_no)})
    ON DUPLICATE KEY UPDATE
    name=VALUES(name),category=VALUES(category),age_range=VALUES(age_range),level=VALUES(level),
    keywords=VALUES(keywords),sign=VALUES(sign),cause=VALUES(cause),care=VALUES(care),
    danger=VALUES(danger),status=VALUES(status),sort_no=VALUES(sort_no);`;
  const t0 = Date.now();
  try {
    await runSql(cfg, sql);
    console.log(ts() + ' DB SYMPTOM SAVE OK ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, saved: 1, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 删除症状知识：只接受正整数 id */
async function dbSymptomDelete(cfg, ids, res) {
  if (!Array.isArray(ids) || !ids.length)
    return json(res, 400, { ok: false, error: '没有需要删除的条目' });
  const clean = ids.map(Number).filter(n => Number.isInteger(n) && n > 0);
  if (!clean.length) return json(res, 400, { ok: false, error: 'ID 不合法' });
  const sql = `DELETE FROM t_baby_symptom WHERE id IN (${clean.join(',')}); SELECT ROW_COUNT();`;
  const t0 = Date.now();
  try {
    const out = await runSql(cfg, sql);
    const lines = String(out).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const rowCount = Number(lines[lines.length - 1]);
    const deleted = Number.isFinite(rowCount) ? rowCount : clean.length;
    console.log(ts() + ' DB SYMPTOM DELETE OK ids=' + clean.join(',') + ' rows=' + deleted);
    json(res, 200, { ok: true, deleted, ids: clean, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* ============ 员工管理：t_employee 读写 ============ */
/* 读取员工：按 id 输出；时间统一格式化，前端筛选直接走内存 */
async function dbEmployee(cfg, res) {
  const sql = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
    SELECT JSON_OBJECT('id',id,'employee_no',employee_no,'name',name,'phone',phone,
      'login_name',COALESCE(login_name,''),'login_password',COALESCE(login_password,''),
      'role',role,'department',department,'status',status,
      'last_login_at',DATE_FORMAT(last_login_at,'%Y-%m-%d %H:%i:%s'),
      'remark',COALESCE(remark,''),
      'created_at',DATE_FORMAT(created_at,'%Y-%m-%d %H:%i:%s')) AS j
    FROM t_employee ORDER BY id) x;`;
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out); } catch (_) {
      throw new Error('员工数据返回不是合法 JSON：' + out.slice(0, 120));
    }
    if (!Array.isArray(rows)) throw new Error('员工数据格式异常');
    console.log(ts() + ' DB EMPLOYEE OK rows=' + rows.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, rows, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 新增/编辑员工：按 id UPSERT；留空的最后登录时间保留原值 */
async function dbEmployeeSave(cfg, row, res) {
  if (!row || !String(row.employee_no || '').trim()) return json(res, 400, { ok: false, error: '工号不能为空' });
  if (!String(row.name || '').trim()) return json(res, 400, { ok: false, error: '姓名不能为空' });
  const id = Number(row.id) > 0 ? Math.floor(Number(row.id)) : 'NULL';
  const login = `NULLIF(${sqlStr(row.last_login_at || '', 19)},'')`;
  const roleName = String(row.role || '未设置').slice(0, 40);
  const sql = `INSERT INTO t_employee
    (id,employee_no,name,phone,login_name,login_password,role,role_id,department,status,last_login_at,remark)
    VALUES (${id},${sqlStr(row.employee_no, 32)},${sqlStr(row.name, 40)},
      ${sqlStr(row.phone, 20)},${sqlStr(row.login_name, 40)},${sqlStr(row.login_password, 64)},
      ${sqlStr(roleName, 40)},
      (SELECT id FROM t_role WHERE name=${sqlStr(roleName, 40)} LIMIT 1),
      ${sqlStr(row.department || '未设置', 40)},${Number(row.status) === 0 ? 0 : 1},
      ${login},${sqlStr(row.remark, 255)})
    ON DUPLICATE KEY UPDATE
    employee_no=VALUES(employee_no),name=VALUES(name),phone=VALUES(phone),
    login_name=VALUES(login_name),login_password=VALUES(login_password),
    role=VALUES(role),role_id=VALUES(role_id),department=VALUES(department),status=VALUES(status),
    last_login_at=COALESCE(VALUES(last_login_at),t_employee.last_login_at),
    remark=VALUES(remark);`;
  const t0 = Date.now();
  try {
    await runSql(cfg, sql);
    console.log(ts() + ' DB EMPLOYEE SAVE OK ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, saved: 1, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 删除员工：只接受正整数 id */
async function dbEmployeeDelete(cfg, ids, res) {
  if (!Array.isArray(ids) || !ids.length) return json(res, 400, { ok: false, error: '没有需要删除的员工' });
  const clean = ids.map(Number).filter(n => Number.isInteger(n) && n > 0);
  if (!clean.length) return json(res, 400, { ok: false, error: 'ID 不合法' });
  const sql = `DELETE FROM t_employee WHERE id IN (${clean.join(',')}); SELECT ROW_COUNT();`;
  const t0 = Date.now();
  try {
    const out = await runSql(cfg, sql);
    const lines = String(out).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const rowCount = Number(lines[lines.length - 1]);
    const deleted = Number.isFinite(rowCount) ? rowCount : clean.length;
    console.log(ts() + ' DB EMPLOYEE DELETE OK ids=' + clean.join(',') + ' rows=' + deleted);
    json(res, 200, { ok: true, deleted, ids: clean, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* ============ 运营端登录：校验 t_employee 的 login_name / login_password ============
 * 只返回可公开字段（绝不回传密码）；账号或密码错误统一提示，避免枚举账号。
 * 登录成功后写回 last_login_at，员工列表里能看到最新登录时间。 */
async function dbLogin(cfg, payload, res) {
  const name = String((payload && payload.login_name) || '').trim().slice(0, 40);
  const pwd  = String((payload && payload.loginPwd) == null ? '' : payload.loginPwd).slice(0, 64);
  if (!name || !pwd) return json(res, 400, { ok: false, error: '请输入账号和密码' });
  const t0 = Date.now();
  try {
    const match = `login_name=${sqlStr(name, 40)} AND login_password=${sqlStr(pwd, 64)}`;
    const sql = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
      SELECT JSON_OBJECT('id',id,'employee_no',employee_no,'name',name,'phone',phone,
        'login_name',login_name,'role',role,'department',department) AS j
      FROM t_employee WHERE ${match} AND status=1 LIMIT 1) x;`;
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out); } catch (_) {
      throw new Error('登录结果返回不是合法 JSON：' + out.slice(0, 120));
    }
    if (!Array.isArray(rows) || !rows.length) {
      /* 区分「停用」与「账号或密码错误」：都要先匹配到账号，不泄露其他信息 */
      const disabled = Number((await runSql(cfg,
        `SELECT COUNT(*) FROM t_employee WHERE ${match} AND status=0;`)).trim()) > 0;
      const error = disabled ? '该账号已停用，请联系管理员' : '账号或密码错误';
      console.log(ts() + ' DB LOGIN FAIL name=' + name + ' ' + (Date.now() - t0) + 'ms');
      return json(res, 200, { ok: false, error, elapsed: Date.now() - t0 });
    }
    const emp = rows[0];
    try { await runSql(cfg, `UPDATE t_employee SET last_login_at=NOW() WHERE id=${Number(emp.id) || 0};`); }
    catch (_) { /* 登录本身成功，时间写回失败不影响登录 */ }
    console.log(ts() + ' DB LOGIN OK name=' + name + ' user=' + emp.name + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, employee: emp, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* ============ App 端登录：校验 t_users 的 phone / login_password ============
 * 老库可能还没有 login_password 列，先探测；缺失时返回明确提示，引导执行升级脚本。 */
async function dbAppLogin(cfg, payload, res) {
  const phone = String((payload && payload.phone) || '').trim().slice(0, 20);
  const pwd  = String((payload && payload.loginPwd) == null ? '' : payload.loginPwd).slice(0, 64);
  if (!/^1\d{10}$/.test(phone)) return json(res, 400, { ok: false, error: '请输入 11 位手机号' });
  if (!pwd) return json(res, 400, { ok: false, error: '请输入密码' });
  const t0 = Date.now();
  try {
    /* 列是否存在：information_schema 探测，避免Information_schema权限差异时直接回退到 SELECT 报错 */
    let hasPwd = true;
    try {
      const dbName = dbParts(cfg).database;
      const probe = await runSql(cfg,
        `SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='${dbName.replace(/'/g,"\\'")}' AND TABLE_NAME='t_users' AND COLUMN_NAME='login_password';`);
      hasPwd = Number(probe.trim()) > 0;
    } catch (_) { /* 探测失败按有列处理，交给下面 SELECT 的真实报错 */ }
    if (!hasPwd) {
      return json(res, 200, { ok: false, needUpgrade: true,
        error: '用户表缺少 login_password 列，请先执行 upgrade-users-login.sql' });
    }
    const sql = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
      SELECT JSON_OBJECT('id',id,'openid',openid,'nickname',nickname,'phone',phone,
        'avatar',COALESCE(avatar,''),'baby_month',baby_month,'level',level,'points',points) AS j
      FROM t_users WHERE phone=${sqlStr(phone, 20)} AND login_password=${sqlStr(pwd, 64)} LIMIT 1) x;`;
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out); } catch (_) {
      throw new Error('登录结果返回不是合法 JSON：' + out.slice(0, 120));
    }
    if (!Array.isArray(rows) || !rows.length)
      return json(res, 200, { ok: false, error: '手机号或密码错误', elapsed: Date.now() - t0 });
    console.log(ts() + ' APP LOGIN OK phone=' + phone + ' user=' + rows[0].nickname + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, user: rows[0], elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* ============ App 端注册：写入 t_users，默认等级 普通用户 ============
 * 与后台员工账号体系完全隔离：注册入口不接受角色参数，只能成为 C 端用户。 */
async function dbRegister(cfg, payload, res) {
  const phone    = String((payload && payload.phone) || '').trim().slice(0, 20);
  const pwd      = String((payload && payload.loginPwd) == null ? '' : payload.loginPwd).slice(0, 64);
  const nickname = String((payload && payload.nickname) || '').trim().slice(0, 30);
  const babyRaw  = (payload && payload.baby_month) == null ? '' : String(payload.baby_month).trim();
  const t0 = Date.now();
  if (!/^1\d{10}$/.test(phone)) return json(res, 400, { ok: false, error: '请输入 11 位手机号' });
  if (pwd.length < 6) return json(res, 400, { ok: false, error: '密码至少 6 位' });
  if (!nickname) return json(res, 400, { ok: false, error: '请输入昵称' });
  let babyMonth = null;
  if (babyRaw !== '') {
    babyMonth = Number(babyRaw);
    if (!Number.isInteger(babyMonth) || babyMonth < 0 || babyMonth > 120)
      return json(res, 400, { ok: false, error: '宝宝月龄请填 0-120 的整数' });
  }
  try {
    /* 列探测：老库缺列时明确提示升级，避免抛出难懂的 SQL 错误 */
    let hasPwd = true;
    try {
      const dbName = dbParts(cfg).database;
      const probe = await runSql(cfg,
        `SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='${dbName.replace(/'/g,"\\'")}' AND TABLE_NAME='t_users' AND COLUMN_NAME='login_password';`);
      hasPwd = Number(probe.trim()) > 0;
    } catch (_) { /* 探测失败按有列处理，交给下方真实 SQL 报错 */ }
    if (!hasPwd) {
      return json(res, 200, { ok: false, needUpgrade: true,
        error: '用户表缺少 login_password 列，请先执行 upgrade-users-login.sql' });
    }
    const exists = Number((await runSql(cfg,
      `SELECT COUNT(*) FROM t_users WHERE phone=${sqlStr(phone, 20)};`)).trim()) > 0;
    if (exists) return json(res, 200, { ok: false, error: '该手机号已注册，请直接登录' });

    /* openid 有唯一键，注册用户用带时间戳的占位值，避免多行空串冲突 */
    const openid = 'reg_' + phone + '_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
    await runSql(cfg, `INSERT INTO t_users
      (openid, nickname, phone, avatar, baby_month, level, points, login_password)
      VALUES (${sqlStr(openid, 64)}, ${sqlStr(nickname, 30)}, ${sqlStr(phone, 20)}, '',
      ${babyMonth == null ? 'NULL' : Number(babyMonth)}, '普通用户', 0, ${sqlStr(pwd, 64)});`);

    /* 回读真实 id（phone 已保证唯一），供前端会话与后续下单使用 */
    let newId = 0;
    try {
      const idOut = (await runSql(cfg,
        `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
           SELECT JSON_OBJECT('id',id,'points',points) AS j
           FROM t_users WHERE phone=${sqlStr(phone, 20)} LIMIT 1) x;`)).trim();
      const arr = JSON.parse(idOut);
      if (Array.isArray(arr) && arr.length) newId = Number(arr[0].id) || 0;
    } catch (_) { /* 回读失败不影响注册成功 */ }

    const user = { id: newId, nickname, phone, avatar: '', baby_month: babyMonth,
                   level: '普通用户', points: 0 };
    console.log(ts() + ' APP REGISTER OK phone=' + phone + ' user=' + nickname + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, user, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* ============ App 端下单：金额由服务端按 t_goods 现价计算，防止前端改价 ============
 * 写入 t_orders，状态固定「待付款」；优惠券抵扣、满 99 包邮规则与服务端保持一致。 */
async function dbOrderCreate(cfg, payload, res) {
  const p = payload || {};
  const phone = String(p.phone || '').trim().slice(0, 20);
  const address = String(p.address || '').trim().slice(0, 255);
  const couponOff = Math.max(0, Math.min(9999, Number(p.discount) || 0));
  const items = Array.isArray(p.items) ? p.items : [];
  if (!/^1\d{10}$/.test(phone)) return json(res, 400, { ok: false, error: '请先登录后再下单' });
  if (!items.length) return json(res, 400, { ok: false, error: '订单商品为空' });
  if (!address) return json(res, 400, { ok: false, error: '请先选择收货地址' });
  for (const it of items) {
    const id = Number(it && it.id), q = Number(it && it.q);
    if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(q) || q < 1 || q > 99)
      return json(res, 400, { ok: false, error: '商品明细不合法' });
  }
  const t0 = Date.now();
  try {
    /* 用户昵称（下单人）与商品现价一次性校验 */
    const userOut = (await runSql(cfg, `SELECT nickname FROM t_users WHERE phone=${sqlStr(phone, 20)} LIMIT 1;`)).trim();
    const nickname = userOut.replace(/\s+/g, '');
    if (!nickname) return json(res, 200, { ok: false, error: '账号不存在，请重新登录' });

    const ids = items.map(it => Number(it.id));
    const goodsOut = (await runSql(cfg, `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
      SELECT JSON_OBJECT('id',id,'name',name,'price',price,'status',status) AS j
      FROM t_goods WHERE id IN (${ids.join(',')})) x;`)).trim();
    let goods;
    try { goods = JSON.parse(goodsOut); } catch (_) { throw new Error('商品数据返回不是合法 JSON'); }
    if (!Array.isArray(goods)) throw new Error('商品数据格式异常');

    let qty = 0, goodsAmount = 0;
    const itemObjs = [];
    for (const it of items) {
      const g = goods.find(x => Number(x.id) === Number(it.id));
      if (!g) return json(res, 200, { ok: false, error: `商品 ${it.id} 已下架或不存在` });
      if (Number(g.status) === 0) return json(res, 200, { ok: false, error: `「${g.name}」已下架，请先移除` });
      const q = Number(it.q);
      qty += q;
      goodsAmount += Number(g.price) * q;
      /* 把下单时价格一并落进明细，运营端详情不会因 later 改价而失真 */
      itemObjs.push({ id: Number(g.id), name: String(g.name), q, price: Number(g.price) });
    }
    goodsAmount = Math.round(goodsAmount * 100) / 100;

    /* 优惠与运费：券抵扣不超过商品总额；满 99 包邮，否则固定 8 元 */
    const discount = Math.round(Math.min(couponOff, goodsAmount) * 100) / 100;
    const freight = (goodsAmount - discount) >= 99 ? 0 : 8;
    const amount = Math.round((goodsAmount - discount + freight) * 100) / 100;

    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const orderNo = 'MM' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
      pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) +
      String(Math.floor(Math.random() * 900) + 100);

    const itemsJson = 'JSON_ARRAY(' + itemObjs.map(o =>
      `JSON_OBJECT('id',${o.id},'name',${sqlStr(o.name, 120)},'q',${o.q},'price',${o.price})`).join(',') + ')';
    await runSql(cfg, `INSERT INTO t_orders
      (order_no, user_name, phone, items, qty, goods_amount, discount, freight, amount, pay_method, status, address)
      VALUES (${sqlStr(orderNo, 40)}, ${sqlStr(nickname, 60)}, ${sqlStr(phone, 20)},
      ${itemsJson}, ${qty}, ${goodsAmount.toFixed(2)}, ${discount.toFixed(2)}, ${freight.toFixed(2)},
      ${amount.toFixed(2)}, '', '待付款', ${sqlStr(address, 255)});`);

    /* 回读自增 id（order_no 唯一键保证只有一行） */
    let newId = 0;
    try {
      const idOut = (await runSql(cfg,
        `SELECT id FROM t_orders WHERE order_no=${sqlStr(orderNo, 40)} LIMIT 1;`)).trim();
      newId = Number(String(idOut).replace(/[^0-9]/g, '')) || 0;
    } catch (_) { /* 回读失败不影响下单成功 */ }

    console.log(ts() + ' APP ORDER CREATE OK order_no=' + orderNo + ' phone=' + phone +
      ' amount=' + amount.toFixed(2) + ' qty=' + qty + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, order: { id: newId, order_no: orderNo, qty, goods_amount: goodsAmount,
      discount, freight, amount, status: '待付款' }, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* ============ App 端付款：待付款 → 待发货 ============
 * 余额扣减在 App 本地（演示环境的「账户余额」就是本机余额），
 * 服务端只负责把订单状态从「待付款」推进到「待发货」并记下支付方式，
 * 状态不是「待付款」时拒绝，避免重复付款或跳过状态机。 */
/* 收银台：App 端可选三种渠道，演示环境支付密码统一 123456。
   服务端也做一次校验，避免绕过前端直接调接口把订单改成待发货。 */
const PAY_METHODS = ['支付宝支付', '微信支付', '银行卡支付'];
const PAY_PASSWORD = '123456';
async function dbOrderPay(cfg, payload, res) {
  /* 统一走状态机入口：付款 = action 'pay'（待付款 → 待发货）。
     前端无权传 admin / to，避免借付款接口跳状态。 */
  const p = Object.assign({}, payload || {}, { action: 'pay' });
  delete p.admin; delete p.role; delete p.to; delete p.status;
  const method = String(p.pay_method == null ? '' : p.pay_method).trim();
  if (PAY_METHODS.indexOf(method) < 0)
    return json(res, 200, { ok: false, error: '请选择支付方式：支付宝 / 微信 / 银行卡' });
  const pwd = String(p.pay_pwd == null ? '' : p.pay_pwd).trim();
  if (!/^\d{6}$/.test(pwd))
    return json(res, 200, { ok: false, error: '请输入 6 位支付密码' });
  if (pwd !== PAY_PASSWORD)
    return json(res, 200, { ok: false, error: '支付密码不正确，请重新输入' });
  p.pay_method = method;
  return dbOrderTransition(cfg, p, res);
}

/* ============ 订单状态机：App 与运营端共用的唯一流转入口 ============
 * 待付款 ─付款→ 待发货 ─发货→ 待收货 ─确认收货→ 待评价 ─评价→ 已完成
 *    └取消→ 已取消                    └售后→ 退款中 ─售后完成→ 已完成
 * 售后单「完成」把订单推进到已完成，售后单「驳回」把订单退回申请前的状态；
 * 历史状态「已发货」统一归一为「待收货」；已取消 / 已退款为终态。
 * App 只能用 action(pay/cancel/confirm) 做本人订单的三种操作；
 * 运营端带 admin:true，可传 to 做任意合法流转，并写入内部备注。 */
const ORDER_FLOW = {
  '待付款': ['待发货', '已取消'],
  '待发货': ['待收货', '已取消'],
  '待收货': ['待评价', '退款中'],
  '待评价': ['已完成', '退款中'],
  '退款中': ['已退款', '待收货', '待评价', '已完成'],
  '已完成': ['退款中'],
  '已取消': [],
  '已退款': []
};
const ORDER_ACTION_TO = { pay: '待发货', cancel: '已取消', confirm: '待评价', ship: '待收货', refund: '退款中' };
function orderNormStatus(s) {
  s = String(s == null ? '' : s).trim();
  return s === '已发货' ? '待收货' : s;
}
async function ensureOrderRemark(cfg) {
  try {
    const out = (await runSql(cfg, `SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='t_orders' AND COLUMN_NAME='remark';`)).trim();
    if (!Number(String(out).replace(/[^0-9]/g, '')))
      await runSql(cfg, `ALTER TABLE t_orders ADD COLUMN remark VARCHAR(255) NOT NULL DEFAULT '';`);
  } catch (_) { /* 老库无权限加列时，备注功能降级，不影响状态流转 */ }
}
async function dbOrderTransition(cfg, payload, res) {
  const p = payload || {};
  const phone = String(p.phone == null ? '' : p.phone).trim().slice(0, 20);
  const admin = p.admin === true || p.admin === 1 || p.admin === '1' || p.role === 'admin';
  const orderNo = String(p.order_no == null ? '' : p.order_no).trim().slice(0, 40);
  const action = String(p.action == null ? '' : p.action).trim().slice(0, 20);
  const t0 = Date.now();
  if (!admin && !/^1\d{10}$/.test(phone))
    return json(res, 400, { ok: false, error: '请先登录后再操作订单' });
  if (!orderNo) return json(res, 400, { ok: false, error: '订单号为空' });
  if (!admin && !ORDER_ACTION_TO[action])
    return json(res, 400, { ok: false, error: '不支持的订单操作' });
  const to = admin ? orderNormStatus(p.to || p.status || '') : ORDER_ACTION_TO[action];
  if (!to || !ORDER_FLOW[to])
    return json(res, 400, { ok: false, error: '目标订单状态不合法' });
  try {
    await ensureOrderRemark(cfg);
    const out = (await runSql(cfg, `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
      SELECT JSON_OBJECT('id',id,'order_no',order_no,'phone',phone,'status',status,
        'amount',amount,'pay_method',pay_method,'remark',COALESCE(remark,'')) AS j
      FROM t_orders WHERE order_no=${sqlStr(orderNo, 40)} LIMIT 1) x;`)).trim();
    let rows;
    try { rows = JSON.parse(out); } catch (_) { throw new Error('订单数据返回不是合法 JSON'); }
    if (!Array.isArray(rows) || !rows.length)
      return json(res, 200, { ok: false, error: '订单不存在' });
    const o = rows[0];
    if (!admin && String(o.phone) !== phone)
      return json(res, 200, { ok: false, error: '订单不存在，或不属于当前账号' });
    const from = orderNormStatus(o.status);
    const allowed = ORDER_FLOW[from] || [];
    if (to === from) {
      /* App 的三种操作都是推进状态，重复提交一律拒绝，避免重复扣款/重复流转 */
      if (!admin)
        return json(res, 200, { ok: false, from, to, allowed,
          error: action === 'pay' ? `该订单当前是「${from}」，不需要重复付款` : `订单当前已是「${from}」，无需重复操作` });
      /* 运营端只改备注、不改状态也要落库 */
      let remarkOut = String(o.remark || '');
      if (admin && Object.prototype.hasOwnProperty.call(p, 'remark')) {
        remarkOut = String(p.remark == null ? '' : p.remark).trim().slice(0, 255);
        await runSql(cfg, `UPDATE t_orders SET remark=${sqlStr(remarkOut, 255)} WHERE id=${Number(o.id)};`);
      }
      return json(res, 200, { ok: true, noop: true, from, to, allowed,
        order: { id: Number(o.id), order_no: o.order_no, status: to,
          amount: Number(o.amount) || 0, pay_method: o.pay_method || '', remark: remarkOut } });
    }
    if (allowed.indexOf(to) < 0)
      return json(res, 200, { ok: false, from, to, allowed,
        error: `订单当前是「${from}」，不能直接流转到「${to}」` });
    const sets = [`status=${sqlStr(to, 20)}`];
    let payMethod = String(o.pay_method || '');
    if (to === '待发货' && action === 'pay') {
      payMethod = String(p.pay_method || '支付宝支付').trim().slice(0, 30) || '支付宝支付';
      sets.push(`pay_method=${sqlStr(payMethod, 30)}`);
    }
    if (admin && Object.prototype.hasOwnProperty.call(p, 'remark'))
      sets.push(`remark=${sqlStr(String(p.remark == null ? '' : p.remark).trim().slice(0, 255), 255)}`);
    await runSql(cfg, `UPDATE t_orders SET ${sets.join(',')}
      WHERE id=${Number(o.id)} AND status=${sqlStr(o.status, 20)};`);
    console.log(ts() + ' ORDER TRANSITION OK order_no=' + orderNo + ' ' + from + ' -> ' + to +
      ' admin=' + admin + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, from, to, allowed: ORDER_FLOW[to] || [],
      order: { id: Number(o.id), order_no: o.order_no, status: to,
        amount: Number(o.amount) || 0, pay_method: payMethod, remark: '' } });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* ============ App 端修改密码：校验原密码后更新 login_password ============ */
async function dbAppPasswd(cfg, payload, res) {
  const p = payload || {};
  const phone = String(p.phone || '').trim().slice(0, 20);
  const oldPwd = String(p.oldPwd == null ? '' : p.oldPwd).slice(0, 64);
  const newPwd = String(p.newPwd == null ? '' : p.newPwd).slice(0, 64);
  if (!/^1\d{10}$/.test(phone)) return json(res, 400, { ok: false, error: '请先登录' });
  if (!oldPwd) return json(res, 400, { ok: false, error: '请输入原密码' });
  if (newPwd.length < 6) return json(res, 400, { ok: false, error: '新密码至少 6 位' });
  if (newPwd === oldPwd) return json(res, 400, { ok: false, error: '新密码不能与原密码相同' });
  const t0 = Date.now();
  try {
    const hit = Number((await runSql(cfg,
      `SELECT COUNT(*) FROM t_users WHERE phone=${sqlStr(phone, 20)} AND login_password=${sqlStr(oldPwd, 64)};`)).trim()) > 0;
    if (!hit) return json(res, 200, { ok: false, error: '原密码不正确' });
    await runSql(cfg, `UPDATE t_users SET login_password=${sqlStr(newPwd, 64)} WHERE phone=${sqlStr(phone, 20)};`);
    console.log(ts() + ' APP PASSWD OK phone=' + phone + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* ============ App 端修改资料：昵称 / 宝宝月龄 ============ */
async function dbAppProfile(cfg, payload, res) {
  const p = payload || {};
  const phone = String(p.phone || '').trim().slice(0, 20);
  const nickname = String(p.nickname || '').trim().slice(0, 30);
  let babyMonth = null;
  if (p.baby_month != null && String(p.baby_month).trim() !== '') {
    babyMonth = Number(p.baby_month);
    if (!Number.isInteger(babyMonth) || babyMonth < 0 || babyMonth > 120)
      return json(res, 400, { ok: false, error: '宝宝月龄请填 0-120 的整数' });
  }
  if (!/^1\d{10}$/.test(phone)) return json(res, 400, { ok: false, error: '请先登录' });
  if (!nickname) return json(res, 400, { ok: false, error: '昵称不能为空' });
  const t0 = Date.now();
  try {
    const babySet = babyMonth == null ? 'baby_month=baby_month' : `baby_month=${babyMonth}`;
    await runSql(cfg, `UPDATE t_users SET nickname=${sqlStr(nickname, 30)}, ${babySet} WHERE phone=${sqlStr(phone, 20)};`);
    /* 回读完整资料，前端会话直接替换 */
    const out = (await runSql(cfg, `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
      SELECT JSON_OBJECT('id',id,'openid',openid,'nickname',nickname,'phone',phone,
        'avatar',COALESCE(avatar,''),'baby_month',baby_month,'level',level,'points',points) AS j
      FROM t_users WHERE phone=${sqlStr(phone, 20)} LIMIT 1) x;`)).trim();
    let rows; try { rows = JSON.parse(out); } catch (_) { throw new Error('资料返回不是合法 JSON'); }
    if (!Array.isArray(rows) || !rows.length) return json(res, 200, { ok: false, error: '账号不存在' });
    console.log(ts() + ' APP PROFILE OK phone=' + phone + ' nickname=' + nickname + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, user: rows[0], elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* ============ 运营端用户管理：读取 t_users 会员列表 ============
 * 只返回展示所需字段，绝不返回 login_password。
 * 关联 t_orders（按 phone）统计订单数与累计消费；按宝宝月龄自动打标签。 */
async function dbUsers(cfg, res) {
  const t0 = Date.now();
  try {
    const sql = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
      SELECT JSON_OBJECT(
        'id', u.id, 'openid', COALESCE(u.openid,''), 'nickname', u.nickname,
        'phone', COALESCE(u.phone,''), 'level', COALESCE(u.level,'普通用户'),
        'points', COALESCE(u.points,0), 'baby_month', u.baby_month,
        'avatar', COALESCE(u.avatar,''),
        'created_at', DATE_FORMAT(u.created_at,'%Y-%m-%d %H:%i:%s'),
        'order_count', IFNULL((SELECT COUNT(*) FROM t_orders o WHERE o.phone=u.phone),0),
        'total_amount', IFNULL((SELECT ROUND(SUM(o.amount),2) FROM t_orders o WHERE o.phone=u.phone),0)
      ) AS j FROM t_users u ORDER BY u.id DESC) x;`;
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out); } catch (_) {
      throw new Error('用户数据返回不是合法 JSON：' + out.slice(0, 120));
    }
    if (!Array.isArray(rows)) throw new Error('用户数据格式异常');
    /* 宝宝月龄标签：运营页「自动打标签」承诺 */
    rows.forEach(r => {
      const m = r.baby_month;
      const n = Number(m);
      r.baby_tag = (m == null || m === '' || !isFinite(n)) ? '未填写'
        : (n < 6 ? '新生儿' : (n < 12 ? '辅食期' : (n < 36 ? '幼儿期' : '学龄前')));
    });
    console.log(ts() + ' DB USERS OK rows=' + rows.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok:true, rows, total:rows.length, elapsed:Date.now()-t0 });
  } catch (e) {
    json(res, 200, { ok:false, error:e.message, elapsed:Date.now()-t0 });
  }
}

/* 编辑用户：只改 t_users 的展示字段；新增用户一律走 /db/register（与 App 注册同一条链路） */
async function dbUserSave(cfg, row, res) {
  if (!row || typeof row !== 'object')
    return json(res, 400, { ok: false, error: '缺少用户数据' });
  const id = Number(row.id) > 0 ? Math.floor(Number(row.id)) : 0;
  if (!id) return json(res, 400, { ok: false, error: '缺少用户 ID；新增用户请走注册流程' });
  const nickname = String(row.nickname || '').trim().slice(0, 60);
  const phone    = String(row.phone || '').trim().slice(0, 20);
  const level    = String(row.level || '普通用户').trim().slice(0, 20);
  const points   = Math.max(0, Math.floor(Number(row.points) || 0));
  const pwd      = String(row.login_password == null ? '' : row.login_password).slice(0, 64);
  if (!nickname) return json(res, 400, { ok: false, error: '昵称不能为空' });
  if (phone && !/^1\d{10}$/.test(phone)) return json(res, 400, { ok: false, error: '手机号需为 11 位数字' });
  if (!/^[\u4e00-\u9fa5A-Za-z0-9]{1,20}$/.test(level))
    return json(res, 400, { ok: false, error: '会员等级不合法' });
  if (pwd && pwd.length < 6) return json(res, 400, { ok: false, error: '密码至少 6 位（留空表示不修改）' });
  let baby = null;
  const babyRaw = row.baby_month == null ? '' : String(row.baby_month).trim();
  if (babyRaw !== '') {
    baby = Number(babyRaw);
    if (!Number.isInteger(baby) || baby < 0 || baby > 120)
      return json(res, 400, { ok: false, error: '宝宝月龄请填 0-120 的整数' });
  }
  const t0 = Date.now();
  try {
    if (phone) {
      const dup = Number((await runSql(cfg,
        `SELECT COUNT(*) FROM t_users WHERE phone=${sqlStr(phone, 20)} AND id<>${id};`)).trim()) > 0;
      if (dup) return json(res, 200, { ok: false, error: '该手机号已被其他用户占用' });
    }
    const pwdSet = pwd ? `,login_password=${sqlStr(pwd, 64)}` : '';
    await runSql(cfg, `UPDATE t_users SET
      nickname=${sqlStr(nickname, 60)},phone=${sqlStr(phone, 20)},
      level=${sqlStr(level, 20)},points=${points},
      baby_month=${baby == null ? 'NULL' : baby}${pwdSet}
      WHERE id=${id};`);
    console.log(ts() + ' DB USER SAVE OK id=' + id + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, id, saved: 1, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 删除用户：只接受正整数 id；名下订单不级联删除，避免连带丢交易记录 */
async function dbUserDelete(cfg, ids, res) {
  if (!Array.isArray(ids) || !ids.length)
    return json(res, 400, { ok: false, error: '没有需要删除的用户' });
  const clean = ids.map(Number).filter(n => Number.isInteger(n) && n > 0);
  if (!clean.length) return json(res, 400, { ok: false, error: '用户 ID 不合法' });
  if (clean.length > 200) return json(res, 413, { ok: false, error: '单次最多删除 200 个用户' });
  const sql = `DELETE FROM t_users WHERE id IN (${clean.join(',')}); SELECT ROW_COUNT();`;
  const t0 = Date.now();
  try {
    const out = await runSql(cfg, sql);
    const lines = String(out).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const rowCount = Number(lines[lines.length - 1]);
    const deleted = Number.isFinite(rowCount) ? rowCount : clean.length;
    console.log(ts() + ' DB USER DELETE OK ids=' + clean.join(',') + ' rows=' + deleted);
    json(res, 200, { ok: true, deleted, ids: clean, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* ============ 社区：App「妈妈社区」 ============
 * 与管理端「社区管理」五个页面共用同一批表：
 *   文章管理=t_article · 种草管理=t_notes · 圈子管理=t_circle
 *   帖子管理=t_posts  · 动态管理=t_feeds
 * 一次请求把「圈子 + 四类内容」全部取回，避免 App 首屏连开 4 个请求
 * （每个请求都要 execFile 一次 mysql.exe，合并后只有一次进程开销）。
 * 前端按 created_at 统一排序，这里各分支只做条数上限，不做排序。 */
async function dbCommunity(cfg, res) {
  const sql = `SELECT JSON_OBJECT(
    'circles', (SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
        'id', c.id, 'name', c.name, 'description', COALESCE(c.description,''), 'members', c.members,
        'created_at', DATE_FORMAT(c.created_at,'%Y-%m-%d %H:%i:%s'))), JSON_ARRAY())
      FROM t_circle c WHERE c.status = '正常'),
    'authors', (SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
        'id', u.id, 'nickname', u.nickname, 'level', COALESCE(u.level,'普通用户'),
        'points', COALESCE(u.points,0), 'baby_month', u.baby_month)), JSON_ARRAY()) FROM (
        SELECT id, nickname, level, points, baby_month FROM t_users
        WHERE nickname <> '' AND nickname <> '爸爸' ORDER BY points DESC, id ASC LIMIT 8) u),
    'items', (SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
      (SELECT JSON_OBJECT(
        'kind','note','id',n.id,'title',n.title,'content',COALESCE(n.content,''),
        'images',COALESCE(n.images,JSON_ARRAY()),'cover',COALESCE(n.cover,''),
        'tags',COALESCE(n.tags,''),'publish_at',DATE_FORMAT(n.publish_at,'%Y-%m-%d %H:%i'),
        'likes',n.likes,'replies',0,'views',0,
        'circle_id',n.circle_id,'goods_id',n.goods_id,
        'author',COALESCE(NULLIF(u.nickname,''),'妈妈用户'),'author_id',COALESCE(u.id,0),
        'avatar',COALESCE(u.avatar,''),'level',COALESCE(u.level,'普通用户'),
        'baby_month',u.baby_month,'circle',COALESCE(c.name,''),
        'created_at',DATE_FORMAT(n.created_at,'%Y-%m-%d %H:%i:%s')) AS j
      FROM t_notes n
      LEFT JOIN t_users u ON u.id = n.user_id
      LEFT JOIN t_circle c ON c.id = n.circle_id
      WHERE n.status = '已发布' ORDER BY n.id DESC LIMIT 60)
      UNION ALL
      (SELECT JSON_OBJECT(
        'kind','post','id',p.id,'title',p.title,'content',COALESCE(p.content,''),
        'images',JSON_ARRAY(),'likes',0,'replies',p.replies,'views',0,
        'circle_id',p.circle_id,'goods_id',0,
        'author',COALESCE(NULLIF(u.nickname,''),'妈妈用户'),'author_id',COALESCE(u.id,0),
        'level',COALESCE(u.level,'普通用户'),'baby_month',u.baby_month,'circle',COALESCE(c.name,''),
        'created_at',DATE_FORMAT(p.created_at,'%Y-%m-%d %H:%i:%s')) AS j
      FROM t_posts p
      LEFT JOIN t_users u ON u.id = p.user_id
      LEFT JOIN t_circle c ON c.id = p.circle_id
      WHERE p.status = '正常' ORDER BY p.top DESC, p.id DESC LIMIT 60)
      UNION ALL
      (SELECT JSON_OBJECT(
        'kind','article','id',a.id,'title',a.title,'content',COALESCE(a.content,''),
        'category',COALESCE(a.category,''),
        'images',IF(a.cover='',JSON_ARRAY(),JSON_ARRAY(a.cover)),'likes',0,'replies',0,'views',a.views,
        'circle_id',a.circle_id,'goods_id',0,
        'author',COALESCE(NULLIF(a.author,''),'贝优芽育儿组'),'level','官方',
        'baby_month',NULL,'circle',COALESCE(c.name,''),
        'created_at',DATE_FORMAT(a.created_at,'%Y-%m-%d %H:%i:%s')) AS j
      FROM t_article a
      LEFT JOIN t_circle c ON c.id = a.circle_id
      WHERE a.status = '已发布' ORDER BY a.id DESC LIMIT 30)
      UNION ALL
      (SELECT JSON_OBJECT(
        'kind','feed','id',f.id,'title','','content',COALESCE(f.content,''),
        'images',COALESCE(f.images,JSON_ARRAY()),'likes',f.likes,'replies',0,'views',0,
        'circle_id',0,'goods_id',0,
        'author',COALESCE(NULLIF(u.nickname,''),'妈妈用户'),'author_id',COALESCE(u.id,0),
        'level',COALESCE(u.level,'普通用户'),'baby_month',u.baby_month,'circle','',
        'created_at',DATE_FORMAT(f.created_at,'%Y-%m-%d %H:%i:%s')) AS j
      FROM t_feeds f
      LEFT JOIN t_users u ON u.id = f.user_id
      WHERE f.status = '正常' ORDER BY f.id DESC LIMIT 60)
    ) x)) AS doc;`;
  const t0 = Date.now();
  try {
    /* 定时发布：到点的「待发布」种草先转「已发布」，随后再读，保证 App 与后台状态一致 */
    try {
      await runSql(cfg, `UPDATE t_notes SET status = '已发布'
        WHERE status = '待发布' AND publish_at IS NOT NULL AND publish_at <= NOW();`);
    } catch (_) { /* 表里还没有 publish_at 字段时忽略，不影响正常读取 */ }
    const out = (await runSql(cfg, sql)).trim();
    let doc;
    try { doc = JSON.parse(out); } catch (_) {
      throw new Error('社区数据返回不是合法 JSON：' + out.slice(0, 120));
    }
    const circles = Array.isArray(doc && doc.circles) ? doc.circles : [];
    const authors = Array.isArray(doc && doc.authors) ? doc.authors : [];
    const items = Array.isArray(doc && doc.items) ? doc.items : [];
    console.log(ts() + ' DB COMMUNITY OK circles=' + circles.length + ' authors=' + authors.length
      + ' items=' + items.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, circles, authors, items, total: items.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* App 发布动态：写 t_feeds，作者按手机号回查 t_users；图片只存本地相对路径（最多 3 张） */
async function dbFeedSave(cfg, row, res) {
  if (!row || typeof row !== 'object')
    return json(res, 400, { ok: false, error: '缺少动态内容' });
  const content = String(row.content == null ? '' : row.content).trim().slice(0, 500);
  if (!content) return json(res, 400, { ok: false, error: '说点什么再发布吧' });
  const phone = String(row.phone || '').trim().slice(0, 20);
  const imgs = (Array.isArray(row.images) ? row.images : [])
    .map(x => String(x == null ? '' : x).trim()).filter(Boolean).slice(0, 3);
  const sql = `INSERT INTO t_feeds (user_id, content, images, likes, status)
    VALUES (IFNULL((SELECT id FROM t_users WHERE phone = ${sqlStr(phone, 20)} LIMIT 1), 0),
      ${sqlStr(content, 500)}, ${sqlStr(JSON.stringify(imgs), 1000)}, 0, '正常');
    SELECT LAST_INSERT_ID();`;
  const t0 = Date.now();
  try {
    const out = await runSql(cfg, sql);
    const lines = String(out).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const id = Number(lines[lines.length - 1]) || 0;
    console.log(ts() + ' DB FEED SAVE OK id=' + id + ' imgs=' + imgs.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, id, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* App 社区发布（悬浮按钮）：动态 / 帖子 / 种草 / 文章 四类共用一次写入
 * 动态=t_feeds · 帖子=t_posts · 种草=t_notes · 文章=t_article
 * 与 /db/community 读取的表完全一致，发完立即出现在 App 与管理端「社区管理」里 */
async function dbCommunitySave(cfg, row, res) {
  if (!row || typeof row !== 'object')
    return json(res, 400, { ok: false, error: '缺少发布内容' });
  const KINDS = { feed: '动态', post: '帖子', note: '种草', article: '文章' };
  const kind = String(row.kind || '').trim();
  if (!KINDS[kind]) return json(res, 400, { ok: false, error: '发布类型不正确，只能是 feed/post/note/article' });

  const title = String(row.title == null ? '' : row.title).trim().slice(0, 150);
  const content = String(row.content == null ? '' : row.content).trim();
  const phone = String(row.phone || '').trim().slice(0, 20);
  const circleId = Math.max(0, Number(row.circle_id) || 0);
  const goodsId = Math.max(0, Number(row.goods_id) || 0);
  const imgs = (Array.isArray(row.images) ? row.images : [])
    .map(x => String(x == null ? '' : x).trim()).filter(Boolean).slice(0, 3);

  /* 各类型必填校验与长度限制（与前端提示保持一致） */
  if (kind === 'feed' && !content) return json(res, 400, { ok: false, error: '说点什么再发布吧' });
  if (kind === 'post' && !content && !title) return json(res, 400, { ok: false, error: '标题或内容至少填一个' });
  if (kind === 'note') {
    if (!title) return json(res, 400, { ok: false, error: '给这条种草起个标题' });
    if (!content) return json(res, 400, { ok: false, error: '写点使用感受再发布吧' });
  }
  if (kind === 'article') {
    if (!title) return json(res, 400, { ok: false, error: '给文章起个标题' });
    if (!content) return json(res, 400, { ok: false, error: '文章正文还不能为空' });
  }
  if (content.length > 5000) return json(res, 413, { ok: false, error: '正文最多 5000 字' });

  /* 作者：按手机号回查 t_users；查不到时动态/帖子/种草挂 0，文章署名「妈妈用户」 */
  const uid = `IFNULL((SELECT id FROM t_users WHERE phone = ${sqlStr(phone, 20)} LIMIT 1), 0)`;
  const nick = `IFNULL((SELECT NULLIF(nickname,'') FROM t_users WHERE phone = ${sqlStr(phone, 20)} LIMIT 1), '妈妈用户')`;
  const jImgs = sqlStr(JSON.stringify(imgs), 1000);
  let sql;

  if (kind === 'feed') {
    sql = `INSERT INTO t_feeds (user_id, content, images, likes, status)
      VALUES (${uid}, ${sqlStr(content, 500)}, ${jImgs}, 0, '正常');`;
  } else if (kind === 'post') {
    sql = `INSERT INTO t_posts (circle_id, user_id, title, content, replies, top, status)
      VALUES (${sqlNum(circleId)}, ${uid}, ${sqlStr(title, 150)}, ${sqlStr(content, 5000)}, 0, 0, '正常');`;
  } else if (kind === 'note') {
    /* 种草：封面上传后同时写 cover 与 images（瀑布流取 images[0]，管理端用 cover） */
    const cover = String(row.cover || (imgs[0] || '')).trim().slice(0, 255);
    const tags = (Array.isArray(row.tags) ? row.tags : String(row.tags || '').split(/[,，\s]+/))
      .map(x => String(x == null ? '' : x).trim().replace(/^#/, '')).filter(Boolean).slice(0, 5)
      .map(x => x.slice(0, 12));
    /* 发布方式：now=立即发布（已发布）；schedule=指定时间（待发布，到点由读取接口自动转已发布） */
    const mode = String(row.publish_mode || 'now') === 'schedule' ? 'schedule' : 'now';
    let status = '已发布', publishAt = 'NULL';
    if (mode === 'schedule') {
      const at = String(row.publish_at || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(at))
        return json(res, 400, { ok: false, error: '指定发布时间格式应为 2026-11-26 20:30' });
      const t = new Date(at.replace(' ', 'T'));
      if (isNaN(t.getTime())) return json(res, 400, { ok: false, error: '指定的发布时间不合法' });
      if (t.getTime() < Date.now() - 60 * 1000)
        return json(res, 400, { ok: false, error: '指定的发布时间要晚于当前时间' });
      status = '待发布';
      publishAt = sqlStr(at.replace('T', ' ').slice(0, 19), 20);
    }
    sql = `INSERT INTO t_notes (user_id, circle_id, goods_id, title, content, tags, images, cover, likes, status, publish_at)
      VALUES (${uid}, ${sqlNum(circleId)}, ${sqlNum(goodsId)}, ${sqlStr(title, 150)},
        ${sqlStr(content, 5000)}, ${sqlStr(tags.join(','), 200)}, ${jImgs},
        ${sqlStr(cover, 255)}, 0, ${sqlStr(status, 20)}, ${publishAt});`;
  } else {
    sql = `INSERT INTO t_article (title, author, category, content, views, status, circle_id, cover)
      VALUES (${sqlStr(title, 150)}, ${nick}, ${sqlStr(String(row.category || '妈妈分享'), 40)},
        ${sqlStr(content, 5000)}, 0, '已发布', ${sqlNum(circleId)}, ${sqlStr(imgs[0] || '', 200)});`;
  }
  sql += ' SELECT LAST_INSERT_ID();';

  const t0 = Date.now();
  try {
    const out = await runSql(cfg, sql);
    const lines = String(out).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const id = Number(lines[lines.length - 1]) || 0;
    console.log(ts() + ' DB COMMUNITY SAVE OK kind=' + kind + ' id=' + id
      + ' imgs=' + imgs.length + ' circle=' + circleId + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, kind, label: KINDS[kind], id, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* App 端「写种草」的关联商品下拉：只列当前用户【已完成】订单里买过的商品
 * 没有已完成订单时返回空数组，前端提示「下单收货后才能关联」 */
async function dbMyGoods(cfg, payload, res) {
  const phone = String(payload.phone || '').trim().slice(0, 20);
  if (!phone) return json(res, 400, { ok: false, error: '缺少用户手机号' });
  const sql = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
    SELECT JSON_OBJECT(
      'id',g.id,'name',g.name,'spec',COALESCE(g.spec,''),'brand',COALESCE(g.brand,''),
      'price',g.price,'image',COALESCE(g.image,''),'category',COALESCE(g.category,''),
      'orders',COUNT(DISTINCT o.id),
      'last_buy',DATE_FORMAT(MAX(o.created_at),'%Y-%m-%d')) AS j
    FROM t_orders o
    JOIN JSON_TABLE(COALESCE(o.items,'[]'), '$[*]' COLUMNS (gid BIGINT PATH '$.id')) jt
    JOIN t_goods g ON g.id = jt.gid
    WHERE o.phone = ${sqlStr(phone, 20)} AND o.status = '已完成'
    GROUP BY g.id, g.name, g.spec, g.brand, g.price, g.image, g.category
    ORDER BY MAX(o.created_at) DESC, g.id DESC) x;`;
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out); } catch (_) {
      throw new Error('商品数据返回不是合法 JSON：' + out.slice(0, 120));
    }
    if (!Array.isArray(rows)) rows = [];
    console.log(ts() + ' DB MY GOODS OK rows=' + rows.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, rows, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 运营端「社区管理」：五个页面直读库，字段口径与 App 端展示一致
 * 文章=t_article · 种草=t_notes · 圈子=t_circle · 帖子=t_posts · 动态=t_feeds */
const CM_TABLE = { article: 't_article', note: 't_notes', circle: 't_circle', post: 't_posts', feed: 't_feeds' };
/* 上下架/隐藏只允许在各自的状态词表内切换，避免写入 App 不认识的字符串 */
const CM_STATUS = {
  article: ['已发布', '已下架'],
  note: ['已发布', '待发布', '已下架'],
  post: ['正常', '已隐藏'],
  feed: ['正常', '已隐藏'],
  circle: ['正常', '已停用']
};
const CM_SELECT = {
  article: `SELECT JSON_OBJECT(
      'id',a.id,'title',a.title,'author',COALESCE(NULLIF(a.author,''),'贝优芽育儿组'),
      'category',a.category,'cover',a.cover,'views',a.views,'status',a.status,
      'circle_id',a.circle_id,'circle',COALESCE(c.name,''),
      'content',COALESCE(a.content,''),
      'created_at',DATE_FORMAT(a.created_at,'%Y-%m-%d %H:%i')) AS j
    FROM t_article a LEFT JOIN t_circle c ON c.id = a.circle_id ORDER BY a.id DESC`,
  note: `SELECT JSON_OBJECT(
      'id',n.id,'title',n.title,'author',COALESCE(NULLIF(u.nickname,''),'妈妈用户'),
      'avatar',COALESCE(u.avatar,''),
      'phone',COALESCE(u.phone,''),'circle_id',n.circle_id,'circle',COALESCE(c.name,''),
      'goods_id',n.goods_id,'goods',COALESCE(g.name,''),'likes',n.likes,'status',n.status,
      'images',COALESCE(n.images,JSON_ARRAY()),'cover',COALESCE(n.cover,''),
      'tags',COALESCE(n.tags,''),
      'publish_mode',IF(n.publish_at IS NULL,'immediate','schedule'),
      'publish_at',DATE_FORMAT(n.publish_at,'%Y-%m-%d %H:%i'),
      'content',COALESCE(n.content,''),
      'created_at',DATE_FORMAT(n.created_at,'%Y-%m-%d %H:%i')) AS j
    FROM t_notes n LEFT JOIN t_users u ON u.id = n.user_id
    LEFT JOIN t_circle c ON c.id = n.circle_id LEFT JOIN t_goods g ON g.id = n.goods_id
    ORDER BY n.id DESC`,
  circle: `SELECT JSON_OBJECT(
      'id',c.id,'name',c.name,'description',c.description,'members',c.members,'status',c.status,
      'posts',(SELECT COUNT(*) FROM t_posts p WHERE p.circle_id = c.id),
      'notes',(SELECT COUNT(*) FROM t_notes n WHERE n.circle_id = c.id),
      'created_at',DATE_FORMAT(c.created_at,'%Y-%m-%d %H:%i')) AS j
    FROM t_circle c ORDER BY c.id ASC`,
  post: `SELECT JSON_OBJECT(
      'id',p.id,'title',p.title,'author',COALESCE(NULLIF(u.nickname,''),'妈妈用户'),
      'phone',COALESCE(u.phone,''),'circle_id',p.circle_id,'circle',COALESCE(c.name,''),
      'replies',p.replies,'top',p.top,'status',p.status,
      'content',COALESCE(p.content,''),
      'created_at',DATE_FORMAT(p.created_at,'%Y-%m-%d %H:%i')) AS j
    FROM t_posts p LEFT JOIN t_users u ON u.id = p.user_id
    LEFT JOIN t_circle c ON c.id = p.circle_id
    ORDER BY p.top DESC, p.id DESC`,
  feed: `SELECT JSON_OBJECT(
      'id',f.id,'content',f.content,'author',COALESCE(NULLIF(u.nickname,''),'妈妈用户'),
      'phone',COALESCE(u.phone,''),'likes',f.likes,'status',f.status,
      'images',COALESCE(f.images,JSON_ARRAY()),
      'created_at',DATE_FORMAT(f.created_at,'%Y-%m-%d %H:%i')) AS j
    FROM t_feeds f LEFT JOIN t_users u ON u.id = f.user_id ORDER BY f.id DESC`
};
async function dbCommunityAdmin(cfg, payload, res) {
  const type = String(payload.type || 'article');
  if (!CM_TABLE[type]) return json(res, 400, { ok: false, error: '未知的社区资源类型' });
  const sql = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (${CM_SELECT[type]}) x;`;
  const t0 = Date.now();
  try {
    if (type === 'note') {
      try {
        await runSql(cfg, `UPDATE t_notes SET status = '已发布'
          WHERE status = '待发布' AND publish_at IS NOT NULL AND publish_at <= NOW();`);
      } catch (_) {}
    }
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out); } catch (_) {
      throw new Error('社区数据返回不是合法 JSON：' + out.slice(0, 120));
    }
    if (!Array.isArray(rows)) throw new Error('社区数据格式异常');
    console.log(ts() + ' DB COMMUNITY ADMIN OK type=' + type + ' rows=' + rows.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, type, rows, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
/* 社区内容操作：删除 / 改状态 / 帖子置顶。id 只接受正整数 */
async function dbCommunityOp(cfg, payload, res) {
  const type = String(payload.type || '');
  const table = CM_TABLE[type];
  if (!table) return json(res, 400, { ok: false, error: '未知的社区资源类型' });
  const ids = (Array.isArray(payload.ids) ? payload.ids : [])
    .map(n => Math.floor(Number(n))).filter(n => n > 0).slice(0, 500);
  if (!ids.length) return json(res, 400, { ok: false, error: '缺少要操作的内容 id' });
  const action = String(payload.action || '');
  const where = `id IN (${ids.join(',')})`;
  let sql;
  if (action === 'delete') {
    sql = `DELETE FROM ${table} WHERE ${where};`;
  } else if (action === 'status') {
    const st = String(payload.status || '');
    if (CM_STATUS[type].indexOf(st) < 0)
      return json(res, 400, { ok: false, error: '状态值不合法，只能是：' + CM_STATUS[type].join(' / ') });
    sql = `UPDATE ${table} SET status = ${sqlStr(st, 20)} WHERE ${where};`;
  } else if (action === 'top') {
    if (type !== 'post') return json(res, 400, { ok: false, error: '只有帖子支持置顶' });
    sql = `UPDATE t_posts SET top = ${Number(payload.top) ? 1 : 0} WHERE ${where};`;
  } else {
    return json(res, 400, { ok: false, error: '未知操作，只能是 delete / status / top' });
  }
  const t0 = Date.now();
  try {
    await runSql(cfg, sql);
    console.log(ts() + ' DB COMMUNITY OP OK type=' + type + ' action=' + action + ' ids=' + ids.length
      + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, type, action, affected: ids.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}


/* 读取客服接待会话（t_cs_session），按状态、创建时间倒序 */
async function dbCs(cfg, res) {
  const sql = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
    SELECT JSON_OBJECT('id',id,'session_no',session_no,'user_name',user_name,
      'scene',scene,'reason',reason,'miss_count',miss_count,'last_q',last_q,
      'status',status,'agent',agent,'chat',COALESCE(chat,'[]'),
      'last_msg',COALESCE(last_msg,''),'unread',COALESCE(unread,0),
      'last_msg_at',DATE_FORMAT(last_msg_at,'%Y-%m-%d %H:%i:%s'),
      'created_at',DATE_FORMAT(created_at,'%Y-%m-%d %H:%i:%s'),
      'updated_at',DATE_FORMAT(updated_at,'%Y-%m-%d %H:%i:%s')) AS j
    FROM t_cs_session ORDER BY status ASC, id DESC) x;`;
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out); } catch (_) {
      throw new Error('会话数据返回不是合法 JSON：' + out.slice(0, 120));
    }
    if (!Array.isArray(rows)) throw new Error('会话数据格式异常');
    console.log(ts() + ' DB CS OK rows=' + rows.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, rows, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 新增/编辑会话：id<=0 自动分配编号并插入；否则按 id 更新 */
async function dbCsSave(cfg, row, res) {
  if (!row || typeof row !== 'object')
    return json(res, 400, { ok: false, error: '缺少会话数据' });
  const t0 = Date.now();
  try {
    if (!(Number(row.id) > 0)) {
      const no = String(row.session_no || '').trim() || ('CS' + Date.now());
      const chatJson = sqlStr(row.chat, 20000);
      /* 建会话 + 把 App 侧对话上下文转成消息行，人工客服打开就能看到前因后果 */
      const sql = `INSERT INTO t_cs_session
        (session_no,user_name,scene,reason,miss_count,last_q,status,agent,chat)
        VALUES (${sqlStr(no, 32)},${sqlStr(row.user_name, 60)},${sqlStr(row.scene, 20)},
          ${sqlStr(row.reason, 255)},${sqlNum(row.miss_count)},${sqlStr(row.last_q, 255)},
          ${sqlNum(row.status)},${sqlStr(row.agent, 40)},${chatJson});
      SET @sid = LAST_INSERT_ID();
      INSERT INTO t_cs_message (session_id,sender,content,created_at)
      SELECT @sid, IF(jt.role='me','user','bot'), jt.text, NOW()
      FROM JSON_TABLE(COALESCE(NULLIF(${chatJson},''),'[]'),
        '$[*]' COLUMNS (role VARCHAR(16) PATH '$.role', text TEXT PATH '$.text')) AS jt
      WHERE jt.text IS NOT NULL AND jt.text <> '';
      UPDATE t_cs_session s SET
        s.last_msg = COALESCE((SELECT LEFT(m.content,200) FROM t_cs_message m WHERE m.session_id=@sid ORDER BY m.id DESC LIMIT 1),''),
        s.last_msg_at = (SELECT MAX(m.created_at) FROM t_cs_message m WHERE m.session_id=@sid)
      WHERE s.id=@sid;
      SELECT @sid;`;
      const out = await runSql(cfg, sql);
      const lines = String(out).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const newId = Number(lines[lines.length - 1]) || 0;
      console.log(ts() + ' DB CS INSERT OK no=' + no + ' id=' + newId + ' ' + (Date.now() - t0) + 'ms');
      return json(res, 200, { ok: true, inserted: 1, id: newId, session_no: no, elapsed: Date.now() - t0 });
    }
    const id = Math.floor(Number(row.id));
    const sql = `UPDATE t_cs_session SET
      user_name=${sqlStr(row.user_name, 60)},scene=${sqlStr(row.scene, 20)},
      reason=${sqlStr(row.reason, 255)},miss_count=${sqlNum(row.miss_count)},
      last_q=${sqlStr(row.last_q, 255)},status=${sqlNum(row.status)},
      agent=${sqlStr(row.agent, 40)},chat=${sqlStr(row.chat, 20000)}
      WHERE id=${id}; SELECT ROW_COUNT();`;
    const out = await runSql(cfg, sql);
    const lines = String(out).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const affected = Number(lines[lines.length - 1]) || 0;
    console.log(ts() + ' DB CS UPDATE OK id=' + id + ' rows=' + affected);
    json(res, 200, { ok: true, updated: 1, id, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 仅更新会话状态 / 接待客服（接待页「接入」「完成」用） */
async function dbCsStatus(cfg, payload, res) {
  const id = Math.floor(Number(payload.id));
  if (!(id > 0)) return json(res, 400, { ok: false, error: 'ID 不合法' });
  const status = Math.max(0, Math.min(Number(payload.status) || 0, 2));
  /* 结单（status=2）时把未读清零：会话已归档，不该再挂着红点 */
  const sql = `UPDATE t_cs_session SET status=${status},agent=${sqlStr(payload.agent, 40)}${status === 2 ? ',unread=0' : ''}
    WHERE id=${id}; SELECT ROW_COUNT();`;
  const t0 = Date.now();
  try {
    const out = await runSql(cfg, sql);
    const lines = String(out).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const affected = Number(lines[lines.length - 1]) || 0;
    console.log(ts() + ' DB CS STATUS OK id=' + id + ' status=' + status);
    json(res, 200, { ok: true, updated: affected, id, status, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 删除会话：只接受正整数 id */
async function dbCsDelete(cfg, ids, res) {
  if (!Array.isArray(ids) || !ids.length)
    return json(res, 400, { ok: false, error: '没有需要删除的会话' });
  const clean = ids.map(Number).filter(n => Number.isInteger(n) && n > 0);
  if (!clean.length) return json(res, 400, { ok: false, error: 'ID 不合法' });
  const sql = `DELETE FROM t_cs_session WHERE id IN (${clean.join(',')}); SELECT ROW_COUNT();`;
  const t0 = Date.now();
  try {
    const out = await runSql(cfg, sql);
    const lines = String(out).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const rowCount = Number(lines[lines.length - 1]);
    const deleted = Number.isFinite(rowCount) ? rowCount : clean.length;
    console.log(ts() + ' DB CS DELETE OK ids=' + clean.join(',') + ' rows=' + deleted);
    json(res, 200, { ok: true, deleted, ids: clean, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 读取某个会话的消息：after_id 支持增量拉取（App / 后台轮询只取新消息）
   mark_read=true 时把用户消息标记已读并清零未读角标 */
async function dbCsMsg(cfg, payload, res) {
  const sid = Math.floor(Number(payload.session_id));
  if (!(sid > 0)) return json(res, 400, { ok: false, error: '会话 ID 不合法' });
  const after = Math.max(0, Math.floor(Number(payload.after_id) || 0));
  const t0 = Date.now();
  try {
    const sqlMsg = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
      SELECT JSON_OBJECT('id',id,'session_id',session_id,'sender',sender,
        'content',content,'agent_name',agent_name,
        'created_at',DATE_FORMAT(created_at,'%Y-%m-%d %H:%i:%s')) AS j
      FROM t_cs_message WHERE session_id=${sid} AND id>${after} ORDER BY id ASC) x;`;
    let messages = [];
    try { messages = JSON.parse((await runSql(cfg, sqlMsg)).trim() || '[]'); } catch (_) { messages = []; }
    if (!Array.isArray(messages)) messages = [];

    /* with_chat：下钻页要看早期「只存了对话快照、没有消息行」的工单，才把 chat 一并带回来；
       接待页在轮询，默认不带，避免每次都把这坨文本拉一遍 */
    const wantChat = !!payload.with_chat;
    const sqlMeta = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
      SELECT JSON_OBJECT('id',id,'status',status,'agent',COALESCE(agent,''),
        'user_name',COALESCE(user_name,''),'session_no',COALESCE(session_no,''),
        'unread',COALESCE(unread,0),'chat',${wantChat ? "COALESCE(chat,'')" : "''"}) AS j
      FROM t_cs_session WHERE id=${sid}) x;`;
    let meta = null;
    try { meta = JSON.parse((await runSql(cfg, sqlMeta)).trim() || '[]')[0] || null; } catch (_) { meta = null; }

    if (payload.mark_read) {
      await runSql(cfg, `UPDATE t_cs_message SET read_flag=1
        WHERE session_id=${sid} AND sender='user' AND read_flag=0;
        UPDATE t_cs_session SET unread=0 WHERE id=${sid};`);
      if (meta) meta.unread = 0;
    }
    console.log(ts() + ' DB CS MSG OK sid=' + sid + ' after=' + after + ' rows=' + messages.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, messages, session: meta, total: messages.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 发送一条会话消息：sender=user（App 用户）/ agent（人工客服）/ bot / system
   同时更新会话的最后消息、未读数；客服首次回复会自动把「待接入」置为「接待中」 */
async function dbCsMsgSend(cfg, payload, res) {
  const sid = Math.floor(Number(payload.session_id));
  if (!(sid > 0)) return json(res, 400, { ok: false, error: '会话 ID 不合法' });
  const sender = ['user', 'agent', 'bot', 'system'].indexOf(String(payload.sender)) >= 0
    ? String(payload.sender) : 'user';
  const content = String(payload.content == null ? '' : payload.content).trim().slice(0, 2000);
  if (!content) return json(res, 400, { ok: false, error: '消息内容不能为空' });
  const agent = String(payload.agent_name || '').trim().slice(0, 40);
  const t0 = Date.now();
  try {
    const sql = `INSERT INTO t_cs_message (session_id,sender,content,agent_name,read_flag)
      VALUES (${sid},'${sender}',${sqlStr(content, 2000)},${sqlStr(agent, 40)},${sender === 'user' ? 0 : 1});
    SET @mid = LAST_INSERT_ID();
    UPDATE t_cs_session SET
      last_msg = ${sqlStr(content.slice(0, 200), 255)},
      last_msg_at = NOW(),
      unread = CASE WHEN '${sender}'='user' THEN unread + 1 ELSE 0 END,
      status = CASE WHEN '${sender}'='agent' AND status = 0 THEN 1 ELSE status END,
      agent  = CASE WHEN '${sender}'='agent' AND agent = '' THEN ${sqlStr(agent, 40)} ELSE agent END
    WHERE id = ${sid};
    SELECT @mid;`;
    const out = await runSql(cfg, sql);
    const lines = String(out).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const mid = Number(lines[lines.length - 1]) || 0;
    console.log(ts() + ' DB CS MSG SEND OK sid=' + sid + ' sender=' + sender + ' mid=' + mid + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, id: mid, sender, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* ============ AI 场景配置：t_ai_config ============
 * 运营端「系统设置 → AI 配置」七个场景各一行；AI 导购那一行就是 App 首页
 * 「AI 导购」的完整配置：形象（avatar/name/greeting）、话术（system/quick/fallback）、
 * 模型（model）与数据依赖（data_tables）。AI 内容审核那行只在后台使用，
 * quick 存审核维度、route_words 存重点监控词、data_tables 存审核对象表。
 * 一个场景一行（scene 唯一键），保存走 UPSERT 并把 version +1，便于排查
 * 「后台改了但 App 还是老话术」这类问题。 */
const AI_CONFIG_SCENES = ['guide', 'service', 'skin', 'match', 'baby', 'writer', 'audit', 'approve'];
const AI_CONFIG_NAMES = {
  guide: 'AI 导购', service: 'AI 客服', skin: 'AI 测肤',
  match: 'AI 找同款', baby: 'AI 育儿', writer: 'AI 写作', audit: 'AI 内容审核',
  approve: 'AI 审批'
};
const AI_CONFIG_MODELS = ['inherit', 'deepseek', 'qwen', 'qwen-vl-plus', 'qwen-vl-ocr'];

/* 表还没建时给出可操作的提示，不要把 MySQL 原始报错直接摔给运营 */
function aiConfigErr(e) {
  const m = String((e && e.message) || e);
  if (/Unknown column ['`]?type_rules/i.test(m))
    return '表 t_ai_config 缺少 type_rules 列（内容审核按内容类型分套提示词），请先双击「初始化AI配置.bat」补列';
  if (/Unknown column ['`]?stage_rules/i.test(m))
    return '表 t_ai_config 缺少 stage_rules 列（AI 客服按售前 / 售中 / 售后分套提示词），请先双击「初始化AI配置.bat」补列';
  if (/Unknown column ['`]?intent_rules/i.test(m))
    return '表 t_ai_config 缺少 intent_rules 列（AI 客服的意图识别配置），请先双击「初始化AI配置.bat」补列';
  return /doesn'?t exist|does not exist/i.test(m)
    ? '表 t_ai_config 不存在，请先双击项目目录下的「初始化AI配置.bat」'
    : m;
}

/* 内容审核的五种内容类型：各自一套维度 / 规则 / 处置口径 / 监控词。
   服务端只做长度与结构收敛，不补默认值——默认值在运营端，避免两边各写一份。 */
const AUDIT_TYPE_IDS = ['article', 'post', 'note', 'feed', 'goods'];
function normAuditTypes(src) {
  const out = {};
  if (!src || typeof src !== 'object' || Array.isArray(src)) return out;
  AUDIT_TYPE_IDS.forEach(id => {
    const t = src[id];
    if (!t || typeof t !== 'object' || Array.isArray(t)) return;
    out[id] = {
      quick: String(t.quick == null ? '' : t.quick)
        .split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 6).join('\n'),
      system: String(t.system == null ? '' : t.system).trim().slice(0, 2000),
      fallback: String(t.fallback == null ? '' : t.fallback).trim().slice(0, 600),
      routeWords: String(t.routeWords == null ? '' : t.routeWords).trim().slice(0, 800)
    };
  });
  return out;
}

/* AI 客服的三个服务阶段：售前 / 售中 / 售后 各一套提示词 + 一张知识库表。
   知识库表名只接受这三张（白名单），避免前端把任意表名写进来。 */
const SERVICE_STAGE_IDS = ['pre', 'in', 'after'];
const SERVICE_KB_TABLES = ['t_kb_pre', 't_kb_in', 't_kb_after'];
function normServiceStages(src) {
  const out = {};
  if (!src || typeof src !== 'object' || Array.isArray(src)) return out;
  SERVICE_STAGE_IDS.forEach(id => {
    const s = src[id];
    if (!s || typeof s !== 'object' || Array.isArray(s)) return;
    const kb = String(s.kb == null ? '' : s.kb).trim();
    out[id] = {
      system: String(s.system == null ? '' : s.system).trim().slice(0, 2000),
      fallback: String(s.fallback == null ? '' : s.fallback).trim().slice(0, 600),
      words: String(s.words == null ? '' : s.words).trim().slice(0, 800),
      kb: SERVICE_KB_TABLES.indexOf(kb) >= 0 ? kb : ('t_kb_' + id)
    };
  });
  return out;
}

/* AI 客服的「意图识别」：用户提问后先让模型判阶段，再取对应话术与知识库。
   只存开关 / 模型 / 分类提示词 / 判不出时的兜底；提示词为空时前端用内置默认值。 */
const SERVICE_INTENT_MODELS = ['inherit', 'deepseek', 'qwen'];
const SERVICE_INTENT_UNKNOWN = ['keep', 'pre', 'in', 'after'];
function normIntentRules(src) {
  if (!src || typeof src !== 'object' || Array.isArray(src)) return null;
  const model = String(src.model == null ? '' : src.model).trim();
  const unknown = String(src.unknown == null ? '' : src.unknown).trim();
  return {
    on: !(src.on === false || src.on === 0 || src.on === '0' || src.on === 'false'),
    model: SERVICE_INTENT_MODELS.indexOf(model) >= 0 ? model : 'inherit',
    unknown: SERVICE_INTENT_UNKNOWN.indexOf(unknown) >= 0 ? unknown : 'keep',
    prompt: String(src.prompt == null ? '' : src.prompt).trim().slice(0, 1500)
  };
}

async function dbAiConfig(cfg, payload, res) {
  const scene = String((payload && payload.scene) || '').trim();
  const only = AI_CONFIG_SCENES.indexOf(scene) >= 0;
  const sql = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
    SELECT JSON_OBJECT('id',id,'scene',scene,'scene_name',scene_name,
      'avatar',COALESCE(avatar,''),'name',name,'greeting',COALESCE(greeting,''),
      'quick',COALESCE(quick,''),'system',COALESCE(system_prompt,''),
      'fallback',COALESCE(fallback,''),'model',COALESCE(model,'inherit'),
      'routeWords',COALESCE(route_words,''),'tables',COALESCE(data_tables,''),
      'types',COALESCE(type_rules,''),
      'stages',COALESCE(stage_rules,''),
      'intent',COALESCE(intent_rules,''),
      'status',status,'version',version,'saved_by',COALESCE(saved_by,''),
      'updated_at',DATE_FORMAT(updated_at,'%Y-%m-%d %H:%i:%s')) AS j
    FROM t_ai_config${only ? ' WHERE scene=' + sqlStr(scene, 20) : ''} ORDER BY id) x;`;
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out); } catch (_) {
      throw new Error('AI 配置返回不是合法 JSON：' + out.slice(0, 120));
    }
    if (!Array.isArray(rows)) throw new Error('AI 配置数据格式异常');
    /* 表名逗号串 → 数组，前端直接当多选值用 */
    rows.forEach(r => {
      r.tables = String(r.tables || '').split(',').map(s => s.trim()).filter(Boolean);
      /* 内容审核：每种内容类型一套规则，存 JSON 文本；解析失败就当没配，前端会用默认值兜底 */
      let ty = {};
      try { ty = r.types ? JSON.parse(r.types) : {}; } catch (_) { ty = {}; }
      r.types = (ty && typeof ty === 'object' && !Array.isArray(ty)) ? ty : {};
      /* AI 客服：售前 / 售中 / 售后 三套话术与知识库，同样存 JSON 文本 */
      let sg = {};
      try { sg = r.stages ? JSON.parse(r.stages) : {}; } catch (_) { sg = {}; }
      r.stages = (sg && typeof sg === 'object' && !Array.isArray(sg)) ? sg : {};
      /* AI 客服的意图识别：没配过就留空对象，App 端按内置默认值兜底 */
      let it = null;
      try { it = r.intent ? JSON.parse(r.intent) : null; } catch (_) { it = null; }
      r.intent = (it && typeof it === 'object' && !Array.isArray(it)) ? normIntentRules(it) : null;
      r.version = Number(r.version) || 1;
    });
    console.log(ts() + ' DB AI CONFIG OK rows=' + rows.length + (only ? ' scene=' + scene : '') + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, rows, scene: only ? scene : '', total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: aiConfigErr(e), elapsed: Date.now() - t0 });
  }
}

/* 保存单个场景：字段按运营端表单校验，超出上限直接截断而不是报错（前端已限长） */
async function dbAiConfigSave(cfg, payload, res) {
  const scene = String((payload && payload.scene) || '').trim();
  if (AI_CONFIG_SCENES.indexOf(scene) < 0)
    return json(res, 400, { ok: false, error: '场景标识不合法' });
  const name = String(payload.name || '').trim();
  if (!name) return json(res, 400, { ok: false, error: '名称不能为空' });
  if (name.length > 30) return json(res, 400, { ok: false, error: '名称不超过 30 字' });

  const avatar = String(payload.avatar == null ? '' : payload.avatar).trim().slice(0, 255);
  const greeting = String(payload.greeting == null ? '' : payload.greeting).trim().slice(0, 600);
  const fallback = String(payload.fallback == null ? '' : payload.fallback).trim().slice(0, 600);
  const system = String(payload.system == null ? '' : payload.system).trim().slice(0, 2000);
  /* 快捷提示语：每行一条，最多 6 条，空行丢弃（写作场景是可选写作角度） */
  const quick = String(payload.quick == null ? '' : payload.quick)
    .split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 6).join('\n');
  const routeWords = String(payload.routeWords == null ? '' : payload.routeWords).trim().slice(0, 2000);
  const model = AI_CONFIG_MODELS.indexOf(String(payload.model || '')) >= 0
    ? String(payload.model) : 'inherit';
  /* 数据依赖：只收合法表名，去重后最多 20 张 */
  const rawTables = Array.isArray(payload.tables) ? payload.tables : [];
  const tables = rawTables.map(t => String(t || '').trim())
    .filter((t, i, a) => /^[A-Za-z0-9_]{1,64}$/.test(t) && a.indexOf(t) === i)
    .slice(0, 20);
  const savedBy = String(payload.savedBy == null ? '' : payload.savedBy).trim().slice(0, 60);
  /* 内容审核：文章 / 帖子 / 种草 / 动态 / 商品 各一套维度·规则·处置·监控词。
     JSON 里全是引号、反斜杠和换行，走十六进制字面量写库，避开各层转义把 JSON 打坏 */
  const typeRules = scene === 'audit' ? JSON.stringify(normAuditTypes(payload.types)) : '';
  const typeRulesSql = typeRules ? '0x' + Buffer.from(typeRules, 'utf8').toString('hex') : "''";
  /* AI 客服：售前 / 售中 / 售后 三套话术 · 兜底 · 识别词 · 知识库表，同样走十六进制字面量 */
  const stageRules = scene === 'service' ? JSON.stringify(normServiceStages(payload.stages)) : '';
  const stageRulesSql = stageRules ? '0x' + Buffer.from(stageRules, 'utf8').toString('hex') : "''";
  /* AI 客服的意图识别：开关 · 模型 · 分类提示词 · 判不出时的兜底（同样走十六进制字面量） */
  const intentRules = scene === 'service' ? JSON.stringify(normIntentRules(payload.intent) || {}) : '';
  const intentRulesSql = intentRules ? '0x' + Buffer.from(intentRules, 'utf8').toString('hex') : "''";

  const sql = `INSERT INTO t_ai_config
      (scene,scene_name,avatar,name,greeting,quick,system_prompt,fallback,model,route_words,data_tables,type_rules,stage_rules,intent_rules,saved_by)
    VALUES
      (${sqlStr(scene, 20)},${sqlStr(AI_CONFIG_NAMES[scene], 40)},${sqlStr(avatar, 255)},
       ${sqlStr(name, 60)},${sqlStr(greeting, 600)},${sqlStr(quick, 1000)},
       ${sqlStr(system, 2000)},${sqlStr(fallback, 600)},${sqlStr(model, 40)},
       ${sqlStr(routeWords, 2000)},${sqlStr(tables.join(','), 500)},${typeRulesSql},${stageRulesSql},${intentRulesSql},${sqlStr(savedBy, 60)})
    ON DUPLICATE KEY UPDATE
      scene_name=VALUES(scene_name),avatar=VALUES(avatar),name=VALUES(name),
      greeting=VALUES(greeting),quick=VALUES(quick),system_prompt=VALUES(system_prompt),
      fallback=VALUES(fallback),model=VALUES(model),route_words=VALUES(route_words),
      data_tables=VALUES(data_tables),type_rules=VALUES(type_rules),stage_rules=VALUES(stage_rules),
      intent_rules=VALUES(intent_rules),saved_by=VALUES(saved_by),
      version=version+1;
    SELECT version, DATE_FORMAT(updated_at,'%Y-%m-%d %H:%i:%s')
    FROM t_ai_config WHERE scene=${sqlStr(scene, 20)};`;
  const t0 = Date.now();
  try {
    const out = String(await runSql(cfg, sql)).trim();
    const line = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean).pop() || '';
    const [ver, at] = line.split('\t');
    console.log(ts() + ' DB AI CONFIG SAVE OK scene=' + scene + ' v=' + (ver || '?') + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, {
      ok: true, saved: 1, scene, version: Number(ver) || 1,
      updated_at: at || '', tables, elapsed: Date.now() - t0
    });
  } catch (e) {
    json(res, 200, { ok: false, error: aiConfigErr(e), elapsed: Date.now() - t0 });
  }
}

/* ============ 角色权限：t_role + t_role_perm ============
 * 一行角色 + 一行「角色×页面」，ops 存该页面被授予的操作权限数组。
 * 超级管理员 all_perm=1，不写权限行（服务端与前端都直接判全权）。
 * 系统内置角色（is_system=1）允许改说明 / 权限，但不允许改名或删除。 */
function normRolePages(src) {
  const list = [];
  if (!Array.isArray(src)) return list;
  src.slice(0, 120).forEach(raw => {
    if (!raw || typeof raw !== 'object') return;
    const id = String(raw.id || '').trim();
    if (!/^[A-Za-z0-9_]{1,40}$/.test(id)) return;
    if (list.some(x => x.id === id)) return;
    const ops = (Array.isArray(raw.ops) ? raw.ops : [])
      .map(x => String(x == null ? '' : x).trim())
      .filter((x, i, a) => x && x.length <= 20 && a.indexOf(x) === i).slice(0, 20);
    list.push({
      id,
      group: String(raw.group || '').trim().slice(0, 40),
      name: String(raw.name || '').trim().slice(0, 40),
      ops
    });
  });
  return list;
}

function permRowsSql(roleId, pages) {
  if (!pages.length) return '';
  const vals = pages.map(p => {
    const json = JSON.stringify(p.ops);
    /* ops 是 JSON 列：0x 字面量默认 binary，必须先转成 utf8mb4 才能当 JSON 写入 */
    const hex = 'CONVERT(0x' + Buffer.from(json, 'utf8').toString('hex') + ' USING utf8mb4)';
    return `(${roleId},${sqlStr(p.id, 40)},${sqlStr(p.group, 40)},${sqlStr(p.name, 40)},${hex})`;
  }).join(',');
  return `INSERT INTO t_role_perm (role_id,page_id,group_id,page_name,ops) VALUES ${vals};`;
}

async function dbRoles(cfg, payload, res) {
  const sql = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
    SELECT JSON_OBJECT('id',r.id,'name',r.name,'code',COALESCE(r.code,''),
      'desc',r.description,'system',r.is_system,'all',r.all_perm,
      'permVer',r.perm_ver,'status',r.status,'sort',r.sort,
      'updated_at',DATE_FORMAT(r.updated_at,'%Y-%m-%d %H:%i:%s'),
      'pages',(SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
          'id',p.page_id,'group',p.group_id,'name',p.page_name,
          'ops',COALESCE(p.ops,JSON_ARRAY()))),JSON_ARRAY())
        FROM t_role_perm p WHERE p.role_id=r.id)) AS j
    FROM t_role r WHERE r.status=1 ORDER BY r.sort,r.id) x;
    SELECT COUNT(*) FROM t_role;
    SELECT COUNT(*) FROM t_role_perm;`;
  const t0 = Date.now();
  try {
    const out = String(await runSql(cfg, sql)).trim();
    const lines = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const roleCnt = Number(lines[lines.length - 2]) || 0;
    const permCnt = Number(lines[lines.length - 1]) || 0;
    const jsonLine = lines.slice(0, Math.max(1, lines.length - 2)).join('');
    let rows;
    try { rows = JSON.parse(jsonLine); } catch (_) {
      throw new Error('角色返回不是合法 JSON：' + jsonLine.slice(0, 120));
    }
    if (!Array.isArray(rows)) throw new Error('角色数据格式异常');
    rows.forEach(r => {
      const perms = {};
      (r.pages || []).forEach(p => { perms[p.id] = Array.isArray(p.ops) ? p.ops : []; });
      r.perms = perms;
      r.all = !!r.all;
      r.system = !!r.system;
      r.permVer = Number(r.permVer) || 0;
      delete r.pages;
    });
    console.log(ts() + ' DB ROLES OK rows=' + rows.length + ' perms=' + permCnt + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, rows, total: rows.length, permRows: permCnt, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

async function dbRoleSave(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const name = String(p.name || '').trim();
  if (!name) return json(res, 400, { ok: false, error: '角色名称不能为空' });
  if (name.length > 40) return json(res, 400, { ok: false, error: '角色名称不超过 40 字' });
  const desc = String(p.desc == null ? '' : p.desc).trim().slice(0, 200);
  const all = p.all === true || p.all === 1 || p.all === '1' ? 1 : 0;
  const permVer = Math.max(0, Math.floor(Number(p.permVer) || 0));
  const sort = Math.max(0, Math.floor(Number(p.sort) || 0));
  const id = Math.floor(Number(p.id) || 0);
  const pages = all ? [] : normRolePages(p.pages);
  /* 新角色编码：self_<时间戳后 6 位>，保证 code 唯一（NULL 也唯一，这里给个可读值） */
  const code = id > 0 ? null : 'self_' + String(Date.now()).slice(-8);

  /* 角色 + 权限一起提交：中途任何一句失败，连接断开时整笔回滚，不留下半截角色。
     有 id 时按 id upsert（库里缺行也能补上，便于前端 id 与 t_role.id 保持一致）。 */
  let sql = 'START TRANSACTION;\n';
  if (id > 0) {
    sql += `INSERT INTO t_role (id,name,code,description,is_system,all_perm,perm_ver,status,sort)
      VALUES (${id},${sqlStr(name, 40)},NULL,${sqlStr(desc, 200)},0,${all},${permVer},1,${sort})
      ON DUPLICATE KEY UPDATE
        name=VALUES(name),description=VALUES(description),all_perm=VALUES(all_perm),
        perm_ver=VALUES(perm_ver),sort=VALUES(sort),status=1;
      SET @rid = ${id};`;
  } else {
    sql += `INSERT INTO t_role (name,code,description,is_system,all_perm,perm_ver,status,sort)
      VALUES (${sqlStr(name, 40)},${sqlStr(code, 40)},${sqlStr(desc, 200)},0,${all},${permVer},1,${sort});
      SET @rid = LAST_INSERT_ID();`;
  }
  sql += `DELETE FROM t_role_perm WHERE role_id=@rid;
    ${permRowsSql('@rid', pages)}
    COMMIT;
    SELECT @rid, (SELECT COUNT(*) FROM t_role_perm WHERE role_id=@rid);`;

  const t0 = Date.now();
  try {
    const out = String(await runSql(cfg, sql)).trim();
    const last = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean).pop() || '';
    const [ridStr, cntStr] = last.split('\t');
    const rid = Number(ridStr) || id;
    if (!rid) throw new Error('角色保存后没有拿到 ID');
    console.log(ts() + ' DB ROLE SAVE OK id=' + rid + ' perms=' + (Number(cntStr) || 0) + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, {
      ok: true, id: rid, name, created: id <= 0,
      permRows: Number(cntStr) || 0, elapsed: Date.now() - t0
    });
  } catch (e) {
    const msg = /Duplicate entry/.test(e.message) ? '角色名称已存在，换个名字试试' : e.message;
    json(res, 200, { ok: false, error: msg, elapsed: Date.now() - t0 });
  }
}

async function dbRoleDelete(cfg, payload, res) {
  const id = Math.floor(Number(payload && payload.id));
  if (!(id > 0)) return json(res, 400, { ok: false, error: '角色 ID 不合法' });
  const t0 = Date.now();
  try {
    const info = String(await runSql(cfg,
      `SELECT is_system,(SELECT COUNT(*) FROM t_employee WHERE role_id=${id}) FROM t_role WHERE id=${id};`)).trim();
    if (!info) return json(res, 200, { ok: false, error: '这个角色不存在或已被删除' });
    const [sysStr, empStr] = info.split(/\t/);
    if (Number(sysStr) === 1) return json(res, 200, { ok: false, error: '系统内置角色不能删除' });
    if (Number(empStr) > 0)
      return json(res, 200, { ok: false, error: '还有 ' + Number(empStr) + ' 名员工在用这个角色，先改派再删除' });
    await runSql(cfg, `DELETE FROM t_role WHERE id=${id};`);
    console.log(ts() + ' DB ROLE DELETE id=' + id + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, id, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* ============ 运营小助手：t_ai_assist_role ============
 * 每个角色一套「角色定义 / 约束 / 提示词 / 开场白 / 说明 / 快捷提问」，
 * __default__ 为未配置角色的兜底。整包保存，避免逐字段覆盖丢内容。 */
function normQuickList(src) {
  if (!Array.isArray(src)) return [];
  return src.map(x => String(x == null ? '' : x).trim())
    .filter((x, i, a) => x && x.length <= 60 && a.indexOf(x) === i).slice(0, 6);
}

async function dbAiAssist(cfg, payload, res) {
  const sql = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
    SELECT JSON_OBJECT('role_key',role_key,'role_name',role_name,
      'role',role_def,'constraint',constraint_text,'prompt',COALESCE(prompt,''),
      'greeting',greeting,'note',note,'quick',COALESCE(quick,JSON_ARRAY()),
      'status',status,'saved_by',COALESCE(saved_by,''),
      'updated_at',DATE_FORMAT(updated_at,'%Y-%m-%d %H:%i:%s')) AS j
    FROM t_ai_assist_role ORDER BY sort,id) x;`;
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out); } catch (_) { throw new Error('运营小助手返回不是合法 JSON：' + out.slice(0, 120)); }
    if (!Array.isArray(rows)) throw new Error('运营小助手数据格式异常');
    rows.forEach(r => { r.quick = normQuickList(r.quick); });
    console.log(ts() + ' DB AI ASSIST OK rows=' + rows.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, rows, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

async function dbAiAssistSave(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const items = Array.isArray(p.rows) ? p.rows : (p.role_key ? [p] : []);
  if (!items.length) return json(res, 400, { ok: false, error: '没有要保存的助手配置' });
  if (items.length > 30) return json(res, 400, { ok: false, error: '一次最多保存 30 个角色' });
  const savedBy = String(p.savedBy == null ? '' : p.savedBy).trim().slice(0, 60);

  const vals = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i] || {};
    const key = String(it.role_key || '').trim();
    if (!key || key.length > 40) return json(res, 400, { ok: false, error: '角色标识不合法' });
    const quick = JSON.stringify(normQuickList(it.quick));
    const hex = 'CONVERT(0x' + Buffer.from(quick, 'utf8').toString('hex') + ' USING utf8mb4)';
    vals.push(`(${sqlStr(key, 40)},${sqlStr(String(it.role_name || '').slice(0, 40), 40)},
      ${sqlStr(String(it.role || '').slice(0, 2000), 2000)},
      ${sqlStr(String(it.constraint || '').slice(0, 2000), 2000)},
      ${sqlStr(String(it.prompt || '').slice(0, 4000), 4000)},
      ${sqlStr(String(it.greeting || '').slice(0, 600), 600)},
      ${sqlStr(String(it.note || '').slice(0, 200), 200)},
      ${hex},${Number(it.sort) || i},${sqlStr(savedBy, 60)})`);
  }
  const sql = `INSERT INTO t_ai_assist_role
      (role_key,role_name,role_def,constraint_text,prompt,greeting,note,quick,sort,saved_by)
    VALUES ${vals.join(',')}
    ON DUPLICATE KEY UPDATE
      role_name=VALUES(role_name),role_def=VALUES(role_def),constraint_text=VALUES(constraint_text),
      prompt=VALUES(prompt),greeting=VALUES(greeting),note=VALUES(note),
      quick=VALUES(quick),sort=VALUES(sort),saved_by=VALUES(saved_by);
    SELECT COUNT(*) FROM t_ai_assist_role;`;
  const t0 = Date.now();
  try {
    const out = String(await runSql(cfg, sql)).trim();
    const total = Number(out.split(/\r?\n/).filter(Boolean).pop()) || 0;
    console.log(ts() + ' DB AI ASSIST SAVE OK rows=' + items.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, saved: items.length, total, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* ============ 大模型槽位：t_ai_model ============
 * 每个模型一套独立配置（地址 / 版本 / 密钥 / 采样参数），切模型不覆盖另一家。
 * 密钥只在本地原型落库：接口不回显日志，页面用密码框展示；生产应交后端代理持有。 */
async function dbAiModels(cfg, payload, res) {
  const sql = `SELECT COALESCE(JSON_ARRAYAGG(j), JSON_ARRAY()) FROM (
    SELECT JSON_OBJECT('slot',slot,'name',display_name,'api',api_base,'ver',api_ver,
      'path',api_path,'key',api_key,'temp',temperature,'maxTok',max_tokens,
      'timeout',timeout_sec,'ctx',ctx_len,'conc',concurrency,'retry',retry_num,
      'def',is_default,'probe',probe,'connected',connected,'validated',validated,
      'note',note,'status',status,
      'lastTest',IFNULL(DATE_FORMAT(last_test_at,'%Y-%m-%d %H:%i:%s'),''),
      'updated_at',DATE_FORMAT(updated_at,'%Y-%m-%d %H:%i:%s')) AS j
    FROM t_ai_model WHERE status=1 ORDER BY id) x;`;
  const t0 = Date.now();
  try {
    const out = (await runSql(cfg, sql)).trim();
    let rows;
    try { rows = JSON.parse(out); } catch (_) { throw new Error('模型配置返回不是合法 JSON：' + out.slice(0, 120)); }
    if (!Array.isArray(rows)) throw new Error('模型配置数据格式异常');
    rows.forEach(r => {
      r.keySet = !!String(r.key || '');
      /* 列表只给尾号，配合页面「已配置 · 尾号 xxxx」；需要明文时单独取 */
      r.keyTail = String(r.key || '').slice(-4);
      r.temp = Number(r.temp);
      r.def = !!r.def; r.probe = !!r.probe;
      r.connected = !!r.connected; r.validated = !!r.validated;
      delete r.key;
    });
    console.log(ts() + ' DB AI MODELS OK rows=' + rows.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, rows, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* 取明文密钥：仅当页面要真正调用模型时用，一次只取一个槽位 */
async function dbAiModelKey(cfg, payload, res) {
  const slot = String((payload && payload.slot) || '').trim().slice(0, 40);
  if (!slot) return json(res, 400, { ok: false, error: '槽位不能为空' });
  const t0 = Date.now();
  try {
    const out = String(await runSql(cfg,
      `SELECT api_key FROM t_ai_model WHERE slot=${sqlStr(slot, 40)};`)).trim();
    json(res, 200, { ok: true, slot, key: out, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

async function dbAiModelSave(cfg, payload, res) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const slot = String(p.slot || '').trim();
  if (!slot || slot.length > 40) return json(res, 400, { ok: false, error: '模型槽位不合法' });
  const name = String(p.name == null ? '' : p.name).trim().slice(0, 60) || slot;
  const api = String(p.api == null ? '' : p.api).trim().slice(0, 255);
  const ver = String(p.ver == null ? '' : p.ver).trim().slice(0, 80);
  const path = String(p.path == null ? '/v1/chat/completions' : p.path).trim().slice(0, 120) || '/v1/chat/completions';
  const note = String(p.note == null ? '' : p.note).trim().slice(0, 200);
  const num = (v, def, min, max) => {
    const n = Math.floor(Number(v));
    if (!isFinite(n)) return def;
    return Math.min(max, Math.max(min, n));
  };
  const temp = Math.min(2, Math.max(0, Number(p.temp) || 0.7));
  const maxTok = num(p.maxTok, 4096, 1, 32000);
  const timeout = num(p.timeout, 30, 1, 300);
  const ctx = num(p.ctx, 10, 1, 100);
  const conc = num(p.conc, 5, 1, 50);
  const retry = num(p.retry, 1, 0, 10);
  const isDef = p.def === true || p.def === 1 ? 1 : 0;
  const probe = p.probe === false || p.probe === 0 ? 0 : 1;
  /* connected / validated 是「探测结果」，不跟普通保存一起被覆盖：
     只有前端明确带了这个字段（测试链接、恢复默认）才写，否则保留库里原值 */
  const hasC = p.connected !== undefined && p.connected !== null;
  const hasV = p.validated !== undefined && p.validated !== null;
  const connected = p.connected ? 1 : 0;
  const validated = p.validated ? 1 : 0;
  const keepC = hasC ? 1 : 0, keepV = hasV ? 1 : 0;
  /* key 传空 = 保留库里原值（避免掩码回写把密钥清掉）；clearKey 才是真清空 */
  const rawKey = String(p.key == null ? '' : p.key).trim().slice(0, 255);
  const clearKey = p.clearKey === true;
  const keyExpr = clearKey ? "''" : (rawKey ? sqlStr(rawKey, 255) : 'api_key');

  /* 默认槽位唯一：先把其它槽位取消默认 */
  const sql = `${isDef ? `UPDATE t_ai_model SET is_default=0 WHERE slot<>${sqlStr(slot, 40)};` : ''}
    INSERT INTO t_ai_model (slot,display_name,api_base,api_ver,api_path,api_key,
      temperature,max_tokens,timeout_sec,ctx_len,concurrency,retry_num,
      is_default,probe,connected,validated,note,status,last_test_at)
    VALUES (${sqlStr(slot, 40)},${sqlStr(name, 60)},${sqlStr(api, 255)},${sqlStr(ver, 80)},
      ${sqlStr(path, 120)},${rawKey ? sqlStr(rawKey, 255) : "''"},
      ${temp},${maxTok},${timeout},${ctx},${conc},${retry},
      ${isDef},${probe},${connected},${validated},${sqlStr(note, 200)},1,
      ${hasC || hasV ? 'NOW()' : 'NULL'})
    ON DUPLICATE KEY UPDATE
      display_name=VALUES(display_name),api_base=VALUES(api_base),api_ver=VALUES(api_ver),
      api_path=VALUES(api_path),api_key=${keyExpr},temperature=VALUES(temperature),
      max_tokens=VALUES(max_tokens),timeout_sec=VALUES(timeout_sec),ctx_len=VALUES(ctx_len),
      concurrency=VALUES(concurrency),retry_num=VALUES(retry_num),is_default=VALUES(is_default),
      probe=VALUES(probe),
      connected=IF(${keepC},VALUES(connected),connected),
      validated=IF(${keepV},VALUES(validated),validated),
      note=VALUES(note),status=1,
      last_test_at=IF(${hasC || hasV ? 1 : 0},VALUES(last_test_at),last_test_at);
    SELECT api_key FROM t_ai_model WHERE slot=${sqlStr(slot, 40)};`;
  const t0 = Date.now();
  try {
    const out = String(await runSql(cfg, sql)).trim();
    const key = out.split(/\r?\n/).filter(Boolean).pop() || '';
    console.log(ts() + ' DB AI MODEL SAVE OK slot=' + slot + ' key=' + (key ? 'set(' + key.length + ')' : 'empty') + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, {
      ok: true, slot, keySet: !!key, keyTail: String(key).slice(-4),
      elapsed: Date.now() - t0
    });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

async function dbAiModelClear(cfg, payload, res) {
  const slot = String((payload && payload.slot) || '').trim().slice(0, 40);
  const t0 = Date.now();
  try {
    const where = slot ? `WHERE slot=${sqlStr(slot, 40)}` : '';
    const out = String(await runSql(cfg,
      `UPDATE t_ai_model SET api_key='',connected=0,validated=0 ${where}; SELECT ROW_COUNT();`)).trim();
    const n = Number(out.split(/\r?\n/).filter(Boolean).pop()) || 0;
    console.log(ts() + ' DB AI MODEL CLEAR slot=' + (slot || 'ALL') + ' n=' + n + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, cleared: n, slot, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

/* ============ 流程管理：出差申请 / 报销申请 ============
   「我申请的」= apply_by 等于当前登录账号；「我收到的」= approver_login 等于当前登录账号。
   两张表结构对称，字段差异用 FLOW_META 描述，避免写两套几乎一样的函数。 */
const FLOW_META = {
  trip: {
    table: 't_flow_trip', prefix: 'TRIP',
    cols: ['id','apply_no','title','apply_by','apply_name','department','destination',
           'start_date','end_date','days','transport','budget','reason',
           'approver_login','approver_name','status','approve_remark','approve_by','approve_at','created_at',
           'config_id','config_name','stage_now','stage_total']
  },
  expense: {
    table: 't_flow_expense', prefix: 'BX',
    cols: ['id','apply_no','title','apply_by','apply_name','department','category',
           'amount','occur_date','invoice_cnt','detail','attachments',
           'approver_login','approver_name','status','approve_remark','approve_by','approve_at','created_at',
           'config_id','config_name','stage_now','stage_total']
  }
};
function flowMeta(kind) {
  const k = String(kind || '').trim();
  if (!FLOW_META[k]) throw new Error('流程类型不合法（应为 trip 或 expense）');
  return FLOW_META[k];
}
function flowLogin(v) {
  const s = String(v == null ? '' : v).trim();
  return /^[A-Za-z0-9_@.\-]{2,40}$/.test(s) ? s : '';
}
function flowDate(v) {
  const s = String(v == null ? '' : v).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? `'${s}'` : 'NULL';
}
/* 发票附件：只接受本服务 /upload/invoice 落盘的相对地址，前端传别的值一律丢弃 */
function flowFiles(v) {
  let arr = v;
  if (typeof arr === 'string') { try { arr = JSON.parse(arr); } catch (_) { arr = []; } }
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const f of arr) {
    if (out.length >= 9) break;
    const url = String((f && f.url) || '').trim();
    if (!/^uploads\/[A-Za-z0-9._-]{1,80}$/.test(url)) continue;
    const kind = (f && f.kind) === 'pdf' ? 'pdf' : 'image';
    const name = String((f && f.name) || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 80);
    const size = Math.max(0, Math.min(INVOICE_MAX, Number(f && f.size) || 0));
    out.push({ url, name, size, kind });
  }
  return out;
}
/* 建表/迁移只做一次，避免每个请求都跑 information_schema 查询 */
const flowReadySet = new Set();
async function flowAddCol(cfg, table, col, ddl) {
  const n = Number((await runSql(cfg,
    `SELECT COUNT(*) FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='${table}' AND COLUMN_NAME='${col}';`
  )).trim().split(/\r?\n/).filter(Boolean).pop()) || 0;
  if (!n) await runSql(cfg, `ALTER TABLE ${table} ADD COLUMN ${ddl};`);
}
async function ensureFlowTables(cfg) {
  const key = `${cfg.host}:${cfg.port}/${cfg.database}`;
  if (flowReadySet.has(key)) return;
  const ddl = [
    `CREATE TABLE IF NOT EXISTS t_flow_trip (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      apply_no VARCHAR(32) NOT NULL, title VARCHAR(120) NOT NULL DEFAULT '',
      apply_by VARCHAR(40) NOT NULL, apply_name VARCHAR(40) NOT NULL DEFAULT '',
      department VARCHAR(40) NOT NULL DEFAULT '', destination VARCHAR(80) NOT NULL DEFAULT '',
      start_date DATE DEFAULT NULL, end_date DATE DEFAULT NULL, days INT NOT NULL DEFAULT 0,
      transport VARCHAR(20) NOT NULL DEFAULT '高铁', budget DECIMAL(10,2) NOT NULL DEFAULT 0,
      reason VARCHAR(500) NOT NULL DEFAULT '', approver_login VARCHAR(40) NOT NULL,
      approver_name VARCHAR(40) NOT NULL DEFAULT '', status VARCHAR(20) NOT NULL DEFAULT '待审批',
      approve_remark VARCHAR(255) NOT NULL DEFAULT '', approve_by VARCHAR(40) NOT NULL DEFAULT '',
      approve_at DATETIME DEFAULT NULL,
      config_id BIGINT UNSIGNED NOT NULL DEFAULT 0, config_name VARCHAR(60) NOT NULL DEFAULT '',
      stage_now INT NOT NULL DEFAULT 0, stage_total INT NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id), UNIQUE KEY uk_trip_no (apply_no),
      KEY idx_trip_apply (apply_by,status), KEY idx_trip_appr (approver_login,status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS t_flow_expense (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      apply_no VARCHAR(32) NOT NULL, title VARCHAR(120) NOT NULL DEFAULT '',
      apply_by VARCHAR(40) NOT NULL, apply_name VARCHAR(40) NOT NULL DEFAULT '',
      department VARCHAR(40) NOT NULL DEFAULT '', category VARCHAR(20) NOT NULL DEFAULT '差旅',
      amount DECIMAL(10,2) NOT NULL DEFAULT 0, occur_date DATE DEFAULT NULL,
      invoice_cnt INT NOT NULL DEFAULT 0, detail VARCHAR(500) NOT NULL DEFAULT '',
      approver_login VARCHAR(40) NOT NULL, approver_name VARCHAR(40) NOT NULL DEFAULT '',
      status VARCHAR(20) NOT NULL DEFAULT '待审批',
      approve_remark VARCHAR(255) NOT NULL DEFAULT '', approve_by VARCHAR(40) NOT NULL DEFAULT '',
      approve_at DATETIME DEFAULT NULL,
      config_id BIGINT UNSIGNED NOT NULL DEFAULT 0, config_name VARCHAR(60) NOT NULL DEFAULT '',
      stage_now INT NOT NULL DEFAULT 0, stage_total INT NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id), UNIQUE KEY uk_exp_no (apply_no),
      KEY idx_exp_apply (apply_by,status), KEY idx_exp_appr (approver_login,status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS t_flow_task (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      kind VARCHAR(10) NOT NULL, apply_id BIGINT UNSIGNED NOT NULL,
      stage_no INT NOT NULL DEFAULT 1, stage_name VARCHAR(40) NOT NULL DEFAULT '',
      approver_login VARCHAR(40) NOT NULL, approver_name VARCHAR(40) NOT NULL DEFAULT '',
      status VARCHAR(20) NOT NULL DEFAULT '待审批', remark VARCHAR(255) NOT NULL DEFAULT '',
      approve_by VARCHAR(40) NOT NULL DEFAULT '', approve_at DATETIME DEFAULT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id), UNIQUE KEY uk_task (kind, apply_id, stage_no),
      KEY idx_task_appr (approver_login, status), KEY idx_task_apply (kind, apply_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
  ];
  for (const sql of ddl) await runSql(cfg, sql + ';');
  /* 老库补列（表可能已存在但没有新字段） */
  for (const t of ['t_flow_trip', 't_flow_expense']) {
    await flowAddCol(cfg, t, 'config_id', 'config_id BIGINT UNSIGNED NOT NULL DEFAULT 0');
    await flowAddCol(cfg, t, 'config_name', "config_name VARCHAR(60) NOT NULL DEFAULT ''");
    await flowAddCol(cfg, t, 'stage_now', 'stage_now INT NOT NULL DEFAULT 0');
    await flowAddCol(cfg, t, 'stage_total', 'stage_total INT NOT NULL DEFAULT 0');
  }
  /* 报销单的发票附件（图片/PDF 的相对地址，存 JSON 数组） */
  await flowAddCol(cfg, 't_flow_expense', 'attachments', "attachments TEXT NULL COMMENT '发票附件 JSON'");
  /* 存量单据补单级任务，保证详情里能显示审批进度 */
  for (const [kind, table] of [['trip', 't_flow_trip'], ['expense', 't_flow_expense']]) {
    await runSql(cfg, `INSERT INTO t_flow_task
        (kind,apply_id,stage_no,stage_name,approver_login,approver_name,status,remark,approve_by,approve_at)
      SELECT '${kind}', t.id, 1, '审批', t.approver_login, t.approver_name,
        CASE t.status WHEN '已通过' THEN '已通过' WHEN '已驳回' THEN '已驳回'
                      WHEN '已撤销' THEN '已跳过' ELSE '待审批' END,
        t.approve_remark, t.approve_by, t.approve_at
      FROM ${table} t
      WHERE NOT EXISTS (SELECT 1 FROM t_flow_task k WHERE k.kind='${kind}' AND k.apply_id=t.id);`);
    await runSql(cfg, `UPDATE ${table} SET stage_total=1,
        stage_now=CASE WHEN status='待审批' THEN 1 ELSE 2 END WHERE stage_total=0;`);
  }
  flowReadySet.add(key);
}
/* 部门命中的全部流程：按「最新创建的在前」（与流程配置列表的 id 倒序一致） */
async function flowRouteCandidates(cfg, dept) {
  const d = String(dept || '').trim();
  if (!d) return [];
  const out = String(await runSql(cfg,
    `SELECT CONCAT_WS('\\t', c.id, c.flow_name, DATE_FORMAT(c.updated_at,'%Y-%m-%d %H:%i'))
     FROM t_flow_config c
     WHERE FIND_IN_SET(${sqlStr(d, 40)}, REPLACE(REPLACE(c.depts,'，',','),' ',''))
     ORDER BY c.id DESC;`)).trim().split(/\r?\n/).filter(Boolean);
  return out.map(line => {
    const [id, name, at] = line.split('\t');
    return { id: Number(id), flow_name: name || '', updated_at: at || '' };
  }).filter(x => x.id);
}
/* 按申请人所属部门匹配流程配置；命中返回带阶段的路由，未命中返回 null（走手工选审批人）
   一个部门可能配了多条流程，此时统一取「最新创建的那一条」 */
async function flowMatchRoute(cfg, dept) {
  const d = String(dept || '').trim();
  if (!d) return null;
  await ensureFlowConfigTables(cfg);
  const cands = await flowRouteCandidates(cfg, d);
  if (!cands.length) return null;
  const hit = cands[0];
  const idStr = String(hit.id), flowName = hit.flow_name;
  if (!Number(idStr)) return null;
  const stagesOut = String(await runSql(cfg,
    `SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
       'stage_no',stage_no,'stage_name',stage_name,
       'approver_login',approver_login,'approver_name',approver_name
     ) ORDER BY stage_no SEPARATOR ','),''),']')
     FROM t_flow_stage WHERE config_id=${Number(idStr)};`));
  const line = stagesOut.trim().split(/\r?\n/).filter(l => l.trim().startsWith('[')).pop() || '[]';
  const stages = fcParseArray(line)
    .sort((a, b) => Number(a.stage_no) - Number(b.stage_no))
    .map((s, i) => ({
      stage_no: i + 1,
      stage_name: String(s.stage_name || '').slice(0, 40) || `第 ${i + 1} 级审批`,
      approver_login: String(s.approver_login || ''),
      approver_name: String(s.approver_name || '')
    }))
    .filter(s => s.approver_login);
  if (!stages.length) return null;
  return {
    id: Number(idStr), flow_name: flowName || '', stages,
    updated_at: hit.updated_at || '',
    candidates: cands
  };
}
/* 重建一张申请的阶段任务（新增/编辑/改部门时用），并算出当前轮到谁 */
async function flowBuildTasks(cfg, kind, applyId, route, manual, me) {
  await runSql(cfg, `DELETE FROM t_flow_task WHERE kind=${sqlStr(kind, 10)} AND apply_id=${Number(applyId)};`);
  const stages = route && route.stages.length
    ? route.stages
    : [{ stage_no: 1, stage_name: '审批', approver_login: manual.login, approver_name: manual.name || manual.login }];
  const values = stages.map(s =>
    `(${sqlStr(kind, 10)},${Number(applyId)},${Number(s.stage_no)},${sqlStr(s.stage_name, 40)},
      ${sqlStr(s.approver_login, 40)},${sqlStr(s.approver_name, 40)},'待审批')`).join(',');
  await runSql(cfg, `INSERT INTO t_flow_task
      (kind,apply_id,stage_no,stage_name,approver_login,approver_name,status) VALUES ${values};`);
  /* 某一级的审批人正好是申请人：自己不能审自己，这一级直接记为已通过（不影响后面的级别） */
  if (me) {
    await runSql(cfg, `UPDATE t_flow_task SET status='已通过',remark='本人提交，自动通过',
      approve_by=${sqlStr(me, 40)},approve_at=NOW()
      WHERE kind=${sqlStr(kind, 10)} AND apply_id=${Number(applyId)}
        AND approver_login=${sqlStr(me, 40)} AND status='待审批';`);
  }
  const curLine = (await runSql(cfg,
    `SELECT CONCAT_WS('\\t',stage_no,stage_name,approver_login,approver_name)
       FROM t_flow_task WHERE kind=${sqlStr(kind, 10)} AND apply_id=${Number(applyId)}
         AND status='待审批' ORDER BY stage_no LIMIT 1;`
  )).trim().split(/\r?\n/).filter(Boolean).pop() || '';
  const [no, sName, aLogin, aName] = curLine.split('\t');
  const cur = Number(no) > 0
    ? { stage_no: Number(no), stage_name: sName || '', approver_login: aLogin || '', approver_name: aName || '' }
    : null;
  return { total: stages.length, cur, stages };
}
/* 把申请表的「当前审批人 / 当前阶段 / 流程信息」对齐到任务表；没有待办说明全部自动通过 */
async function keepOrFinish(cfg, table, id, built, route) {
  const cfgId = route ? Number(route.id) : 0;
  const cfgName = route ? String(route.flow_name || '').slice(0, 60) : '';
  if (!built.cur) {
    await runSql(cfg, `UPDATE ${table} SET status='已通过',approve_at=NOW(),approve_by='系统',
      stage_now=${Number(built.total)},stage_total=${Number(built.total)},
      config_id=${cfgId},config_name=${sqlStr(cfgName, 60)} WHERE id=${Number(id)};`);
    return { done: true };
  }
  await runSql(cfg, `UPDATE ${table} SET
    approver_login=${sqlStr(built.cur.approver_login, 40)},
    approver_name=${sqlStr(built.cur.approver_name, 40)},
    stage_now=${Number(built.cur.stage_no)},stage_total=${Number(built.total)},
    config_id=${cfgId},config_name=${sqlStr(cfgName, 60)} WHERE id=${Number(id)};`);
  return { done: false, cur: built.cur };
}

/* 列出「我申请的」或「我收到的」，并带回两侧的状态计数，供选项卡角标使用 */
async function dbFlowList(cfg, payload, res) {
  const t0 = Date.now();
  try {
    const m = flowMeta(payload && payload.kind);
    const login = flowLogin(payload && payload.login);
    const box = String((payload && payload.box) || 'mine') === 'inbox' ? 'inbox' : 'mine';
    if (!login) return json(res, 200, { ok: true, rows: [], counts: {}, error: '缺少登录账号' });
    await ensureFlowTables(cfg);
    const loginSql = sqlStr(login, 40);
    const kind = String(payload && payload.kind || 'trip');
    /* 「我收到的」= 当前轮到我审批的 + 我已经审批过的（多级流转后前一环节仍能回看） */
    const inboxPart = `(t.approver_login=${loginSql} AND t.status='待审批'
      OR EXISTS (SELECT 1 FROM t_flow_task k
                 WHERE k.kind=${sqlStr(kind, 10)} AND k.apply_id=t.id AND k.approver_login=${loginSql}))`;
    const where = box === 'inbox' ? inboxPart : `t.apply_by=${loginSql}`;
    const fields = m.cols.map(c => {
      if (c === 'start_date' || c === 'end_date' || c === 'occur_date')
        return `'${c}',IF(${c} IS NULL OR YEAR(${c})<1970,'',DATE_FORMAT(${c},'%Y-%m-%d'))`;
      if (c === 'approve_at')
        return `'approve_at',IF(approve_at IS NULL OR YEAR(approve_at)<1970,'',DATE_FORMAT(approve_at,'%Y-%m-%d %H:%i'))`;
      if (c === 'created_at')
        return `'created_at',DATE_FORMAT(created_at,'%Y-%m-%d %H:%i')`;
      return `'${c}',${c}`;
    }).join(',');
    const sql = `SET SESSION group_concat_max_len=4194304;
      SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(${fields}) ORDER BY t.created_at DESC, t.id DESC SEPARATOR ','),''), ']')
      FROM ${m.table} t WHERE ${where};
      SELECT
        SUM(CASE WHEN t.apply_by=${loginSql} AND t.status='待审批' THEN 1 ELSE 0 END),
        SUM(CASE WHEN t.apply_by=${loginSql} THEN 1 ELSE 0 END),
        SUM(CASE WHEN t.approver_login=${loginSql} AND t.status='待审批' THEN 1 ELSE 0 END),
        SUM(CASE WHEN ${box === 'inbox' ? inboxPart : `t.approver_login=${loginSql}`} THEN 1 ELSE 0 END)
      FROM ${m.table} t WHERE t.apply_by=${loginSql} OR ${box === 'inbox' ? inboxPart : `t.approver_login=${loginSql}`};`;
    const out = String(await runSql(cfg, sql));
    const lines = out.trim().split(/\r?\n/).filter(Boolean);
    const rowLine = lines.find(l => l.trim().startsWith('[')) || '[]';
    let rows;
    try { rows = JSON.parse(rowLine.trim()); } catch (_) { throw new Error('数据库返回不是合法 JSON'); }
    const nums = (lines[lines.length - 1] || '').split('\t').map(x => Number(x) || 0);
    json(res, 200, {
      ok: true, box, rows,
      counts: {
        minePending: nums[0] || 0, mineTotal: nums[1] || 0,
        inboxPending: nums[2] || 0, inboxTotal: nums[3] || 0
      },
      elapsed: Date.now() - t0
    });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
/* 新增 / 编辑申请：只有「待审批」且申请人本人可以改 */
async function dbFlowSave(cfg, payload, res) {
  const t0 = Date.now();
  try {
    const m = flowMeta(payload && payload.kind);
    const row = (payload && payload.row) || {};
    const me = flowLogin(row.apply_by);
    if (!me) return json(res, 400, { ok: false, error: '缺少申请人账号，请重新登录' });
    const title = String(row.title || '').trim().slice(0, 120);
    if (!title) return json(res, 400, { ok: false, error: '请填写事由标题' });
    const name = String(row.apply_name || '').trim().slice(0, 40);
    const dept = String(row.department || '').trim().slice(0, 40);
    await ensureFlowTables(cfg);
    /* 所属部门命中「流程配置」就按配置逐级审批（忽略前端选的人）；未命中才走手工单级审批 */
    const route = await flowMatchRoute(cfg, dept);
    let approver = '', approverName = '';
    if (route) {
      approver = route.stages[0].approver_login;
      approverName = route.stages[0].approver_name;
    } else {
      approver = flowLogin(row.approver_login);
      if (!approver) return json(res, 400, { ok: false, error: '请选择审批人' });
      if (approver === me) return json(res, 400, { ok: false, error: '审批人不能是自己' });
      approverName = String(row.approver_name || '').trim().slice(0, 40);
    }
    const kindName = String(payload && payload.kind || '').trim();

    let setSql = '';
    if (m.table === 't_flow_trip') {
      const dest = String(row.destination || '').trim().slice(0, 80);
      if (!dest) return json(res, 400, { ok: false, error: '请填写出差地点' });
      const sd = flowDate(row.start_date), ed = flowDate(row.end_date);
      if (sd === 'NULL' || ed === 'NULL') return json(res, 400, { ok: false, error: '请选择出差起止日期' });
      const days = Math.max(1, Math.min(365, Number(row.days) || Math.round(
        (new Date(String(row.end_date).slice(0,10)) - new Date(String(row.start_date).slice(0,10))) / 86400000) + 1 || 1));
      const budget = Math.max(0, Number(row.budget) || 0);
      setSql = `destination=${sqlStr(dest, 80)},start_date=${sd},end_date=${ed},days=${Math.floor(days)},
        transport=${sqlStr(String(row.transport || '高铁').slice(0, 20), 20)},budget=${budget.toFixed(2)},
        reason=${sqlStr(String(row.reason || '').slice(0, 500), 500)}`;
    } else {
      const cat = String(row.category || '差旅').trim().slice(0, 20);
      const amount = Number(row.amount) || 0;
      if (!(amount > 0)) return json(res, 400, { ok: false, error: '报销金额需大于 0' });
      const od = flowDate(row.occur_date);
      if (od === 'NULL') return json(res, 400, { ok: false, error: '请选择费用发生日期' });
      /* 发票附件：图片/PDF 相对地址；没填张数时按附件数量补齐 */
      const files = flowFiles(row.attachments);
      const filesJson = JSON.stringify(files);
      if (filesJson.length > 4000) return json(res, 400, { ok: false, error: '发票附件过多，请精简后再提交' });
      const invCnt = Math.max(0, Math.floor(Number(row.invoice_cnt) || 0)) || files.length;
      setSql = `category=${sqlStr(cat, 20)},amount=${amount.toFixed(2)},occur_date=${od},
        invoice_cnt=${Math.max(0, Math.floor(invCnt))},
        attachments=${sqlStr(filesJson, 4000)},
        detail=${sqlStr(String(row.detail || '').slice(0, 500), 500)}`;
    }
    const common = `title=${sqlStr(title, 120)},approver_login=${sqlStr(approver, 40)},
      approver_name=${sqlStr(approverName, 40)},apply_name=${sqlStr(name, 40)},department=${sqlStr(dept, 40)}`;
    const id = Number(row.id) > 0 ? Math.floor(Number(row.id)) : 0;
    if (id) {
      /* 已经有审批人处理过（流转到第 2 级及以后）就不能再改内容，否则等于改了一个正在审批的单子 */
      const guard = Number((await runSql(cfg,
        `SELECT COUNT(*) FROM ${m.table} WHERE id=${id} AND apply_by=${sqlStr(me, 40)}
           AND status='待审批' AND stage_now<=1;`
      )).trim().split(/\r?\n/).filter(Boolean).pop()) || 0;
      if (!guard) return json(res, 200, { ok: false, error: '只有「待审批」且还没有人处理过的本人申请可以修改' });
      await runSql(cfg, `UPDATE ${m.table} SET ${common},${setSql} WHERE id=${id};`);
      const built = await flowBuildTasks(cfg, kindName, id, route, { login: approver, name: approverName }, me);
      await keepOrFinish(cfg, m.table, id, built, route);
      console.log(ts() + ' FLOW SAVE UPDATE ' + m.table + ' id=' + id + ' ' + (Date.now() - t0) + 'ms');
      return json(res, 200, { ok: true, id, saved: 1, elapsed: Date.now() - t0 });
    }
    /* 单号：前缀 + 日期 + 当日 4 位流水，并发下靠唯一键兜底重试一次 */
    let applyNo = '';
    for (let i = 0; i < 2 && !applyNo; i++) {
      const out = (await runSql(cfg,
        `SELECT CONCAT('${m.prefix}', DATE_FORMAT(NOW(),'%Y%m%d'), '-', LPAD(COUNT(*)+1+${i},4,'0'))
           FROM ${m.table} WHERE apply_no LIKE CONCAT('${m.prefix}', DATE_FORMAT(NOW(),'%Y%m%d'), '%');`
      )).trim().split(/\r?\n/).filter(Boolean).pop();
      const cand = String(out || '').trim();
      const dup = Number((await runSql(cfg,
        `SELECT COUNT(*) FROM ${m.table} WHERE apply_no=${sqlStr(cand, 32)};`
      )).trim().split(/\r?\n/).filter(Boolean).pop()) || 0;
      if (cand && !dup) applyNo = cand;
    }
    if (!applyNo) return json(res, 200, { ok: false, error: '单号生成失败，请重试' });
    await runSql(cfg, `INSERT INTO ${m.table} SET apply_no=${sqlStr(applyNo, 32)},apply_by=${sqlStr(me, 40)},status='待审批',${common},${setSql};`);
    const newId = Number((await runSql(cfg, `SELECT id FROM ${m.table} WHERE apply_no=${sqlStr(applyNo, 32)};`
    )).trim().split(/\r?\n/).filter(Boolean).pop()) || 0;
    /* 按流程配置生成逐级审批任务，当前审批人回写申请表 */
    const built = await flowBuildTasks(cfg, kindName, newId, route, { login: approver, name: approverName }, me);
    const kept = await keepOrFinish(cfg, m.table, newId, built, route);
    console.log(ts() + ' FLOW SAVE NEW ' + m.table + ' no=' + applyNo
      + ' stages=' + built.total + ' cur=' + (kept.cur ? kept.cur.stage_no : 'done')
      + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, {
      ok: true, id: newId, apply_no: applyNo, saved: 1,
      stages: built.total, stage_now: kept.cur ? kept.cur.stage_no : built.total,
      config_name: route ? route.flow_name : '',
      next_approver: kept.cur ? kept.cur.approver_name : '',
      elapsed: Date.now() - t0
    });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
/* 审批 / 驳回 / 撤销 / 删除：审批人才能通过驳回，申请人才能撤销删除 */
async function dbFlowOp(cfg, payload, res) {
  const t0 = Date.now();
  try {
    const m = flowMeta(payload && payload.kind);
    const login = flowLogin(payload && payload.login);
    const action = String((payload && payload.action) || '').trim();
    const id = Number(payload && payload.id) > 0 ? Math.floor(Number(payload.id)) : 0;
    if (!login || !id) return json(res, 400, { ok: false, error: '缺少申请 ID 或登录账号' });
    await ensureFlowTables(cfg);
    const line = (await runSql(cfg,
      `SELECT CONCAT_WS('\\t',apply_by,approver_login,status,stage_now,stage_total) FROM ${m.table} WHERE id=${id};`
    )).trim().split(/\r?\n/).filter(Boolean).pop() || '';
    const [applyBy, approverLogin, status, stageNowStr, stageTotalStr] = line.split('\t');
    if (!applyBy) return json(res, 200, { ok: false, error: '申请不存在或已被删除' });
    const stageTotal = Number(stageTotalStr) || 0;
    const remark = String((payload && payload.remark) || '').trim().slice(0, 255);
    const opName = String((payload && payload.name) || '').trim().slice(0, 40);
    const kind = String(payload && payload.kind || 'trip');

    if (action === 'approve' || action === 'reject') {
      if (approverLogin !== login) return json(res, 200, { ok: false, error: '当前不是轮到你审批，不能处理这条申请' });
      if (status !== '待审批') return json(res, 200, { ok: false, error: '该申请已处理，不能重复审批' });
      if (action === 'reject' && !remark) return json(res, 400, { ok: false, error: '驳回需要填写意见' });
      /* 当前待办阶段（多级流转） */
      const curLine = (await runSql(cfg,
        `SELECT CONCAT_WS('\\t',stage_no,stage_name) FROM t_flow_task
           WHERE kind=${sqlStr(kind, 10)} AND apply_id=${id} AND status='待审批'
           ORDER BY stage_no LIMIT 1;`
      )).trim().split(/\r?\n/).filter(Boolean).pop() || '';
      const curNo = Number(curLine.split('\t')[0]) || 0;

      if (action === 'reject') {
        /* 这一级驳回，整单终止；后面还没轮到的级别标记为已跳过，保留完整的审批痕迹 */
        if (curNo) {
          await runSql(cfg, `UPDATE t_flow_task SET status='已驳回',remark=${sqlStr(remark, 255)},
            approve_by=${sqlStr(opName || login, 40)},approve_at=NOW()
            WHERE kind=${sqlStr(kind, 10)} AND apply_id=${id} AND stage_no=${curNo};`);
          await runSql(cfg, `UPDATE t_flow_task SET status='已跳过'
            WHERE kind=${sqlStr(kind, 10)} AND apply_id=${id} AND stage_no>${curNo} AND status='待审批';`);
        }
        await runSql(cfg, `UPDATE ${m.table} SET status='已驳回',
          approve_remark=${sqlStr(remark, 255)},approve_by=${sqlStr(opName || login, 40)},approve_at=NOW()
          WHERE id=${id};`);
        console.log(ts() + ' FLOW 已驳回 ' + m.table + ' id=' + id + ' stage=' + curNo + ' by=' + login);
        return json(res, 200, { ok: true, id, status: '已驳回', stage_now: curNo, elapsed: Date.now() - t0 });
      }

      /* 通过：先记本级，再看还有没有下一级 */
      if (curNo) {
        await runSql(cfg, `UPDATE t_flow_task SET status='已通过',remark=${sqlStr(remark, 255)},
          approve_by=${sqlStr(opName || login, 40)},approve_at=NOW()
          WHERE kind=${sqlStr(kind, 10)} AND apply_id=${id} AND stage_no=${curNo};`);
      }
      const nextLine = (await runSql(cfg,
        `SELECT CONCAT_WS('\\t',stage_no,stage_name,approver_login,approver_name) FROM t_flow_task
           WHERE kind=${sqlStr(kind, 10)} AND apply_id=${id} AND status='待审批'
           ORDER BY stage_no LIMIT 1;`
      )).trim().split(/\r?\n/).filter(Boolean).pop() || '';
      const [nNo, nStage, nLogin, nName] = nextLine.split('\t');

      if (Number(nNo) > 0) {
        /* 还有下一级：状态仍是「待审批」，只是换审批人，整单不算完成 */
        await runSql(cfg, `UPDATE ${m.table} SET approver_login=${sqlStr(nLogin, 40)},
          approver_name=${sqlStr(nName, 40)},stage_now=${Number(nNo)},
          approve_remark=${sqlStr(remark, 255)},approve_by=${sqlStr(opName || login, 40)}
          WHERE id=${id};`);
        console.log(ts() + ' FLOW 流转 ' + m.table + ' id=' + id + ' ' + curNo + '→' + nNo + ' next=' + nLogin);
        return json(res, 200, {
          ok: true, id, status: '待审批', stage_now: Number(nNo), stage_total: stageTotal,
          next_stage_name: nStage || '', next_approver: nName || nLogin || '', done: false,
          elapsed: Date.now() - t0
        });
      }
      /* 最后一级通过，整单才完成 */
      await runSql(cfg, `UPDATE ${m.table} SET status='已通过',stage_now=${stageTotal},
        approve_remark=${sqlStr(remark, 255)},approve_by=${sqlStr(opName || login, 40)},approve_at=NOW()
        WHERE id=${id};`);
      console.log(ts() + ' FLOW 已通过 ' + m.table + ' id=' + id + ' by=' + login);
      return json(res, 200, {
        ok: true, id, status: '已通过', stage_now: stageTotal, stage_total: stageTotal, done: true,
        elapsed: Date.now() - t0
      });
    }
    if (action === 'cancel') {
      if (applyBy !== login) return json(res, 200, { ok: false, error: '只能撤销自己提交的申请' });
      if (status !== '待审批') return json(res, 200, { ok: false, error: '已处理的申请不能撤销' });
      await runSql(cfg, `UPDATE t_flow_task SET status='已跳过'
        WHERE kind=${sqlStr(kind, 10)} AND apply_id=${id} AND status='待审批';`);
      await runSql(cfg, `UPDATE ${m.table} SET status='已撤销',
        approve_remark=${sqlStr(remark || '申请人主动撤销', 255)} WHERE id=${id};`);
      return json(res, 200, { ok: true, id, status: '已撤销', elapsed: Date.now() - t0 });
    }
    if (action === 'delete') {
      if (applyBy !== login) return json(res, 200, { ok: false, error: '只能删除自己提交的申请' });
      if (status === '待审批') return json(res, 200, { ok: false, error: '待审批的申请请先撤销再删除' });
      await runSql(cfg, `DELETE FROM t_flow_task WHERE kind=${sqlStr(kind, 10)} AND apply_id=${id};`);
      await runSql(cfg, `DELETE FROM ${m.table} WHERE id=${id};`);
      return json(res, 200, { ok: true, id, deleted: 1, elapsed: Date.now() - t0 });
    }
    return json(res, 400, { ok: false, error: '不支持的操作：' + action });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
/* ---------- 流程配置：流程名称 + 适用部门 + 多级阶段（阶段名称 / 审批人） ---------- */
async function ensureFlowConfigTables(cfg) {
  const ddl = [
    `CREATE TABLE IF NOT EXISTS t_flow_config (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      flow_name VARCHAR(60) NOT NULL DEFAULT '',
      depts VARCHAR(255) NOT NULL DEFAULT '',
      remark VARCHAR(255) NOT NULL DEFAULT '',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id), KEY idx_fc_name (flow_name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS t_flow_stage (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      config_id BIGINT UNSIGNED NOT NULL,
      stage_no INT NOT NULL DEFAULT 1,
      stage_name VARCHAR(40) NOT NULL DEFAULT '',
      approver_login VARCHAR(40) NOT NULL DEFAULT '',
      approver_name VARCHAR(40) NOT NULL DEFAULT '',
      PRIMARY KEY (id), KEY idx_fs_cfg (config_id, stage_no)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
  ];
  for (const sql of ddl) await runSql(cfg, sql + ';');
}
function fcParseArray(line) {
  try {
    const v = JSON.parse(String(line || '[]').trim());
    return Array.isArray(v) ? v : [];
  } catch (_) { return []; }
}

/* ---------- 报销规则（规则配置页）+ AI 审批结论 ----------
   t_ai_rule：运营维护的报销规则，AI 审批时按单据费用类型取「适用范围内」的启用规则判定；
   t_flow_ai_review：每次 AI 审批的结论留档，详情里能回看历史。 */
async function ensureRuleTables(cfg) {
  const ddl = [
    `CREATE TABLE IF NOT EXISTS t_ai_rule (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      rule_name VARCHAR(60) NOT NULL DEFAULT '',
      rule_type VARCHAR(20) NOT NULL DEFAULT 'limit',
      scope VARCHAR(20) NOT NULL DEFAULT 'all',
      limit_amt DECIMAL(12,2) NOT NULL DEFAULT 0,
      limit_days INT NOT NULL DEFAULT 0,
      need_invoice TINYINT NOT NULL DEFAULT 0,
      need_detail TINYINT NOT NULL DEFAULT 0,
      level VARCHAR(10) NOT NULL DEFAULT 'warn',
      detail VARCHAR(300) NOT NULL DEFAULT '',
      status TINYINT NOT NULL DEFAULT 1,
      sort_no INT NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id), KEY idx_ar_scope (scope, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS t_flow_ai_review (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      kind VARCHAR(10) NOT NULL DEFAULT 'expense',
      apply_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
      decision VARCHAR(10) NOT NULL DEFAULT 'review',
      score INT NOT NULL DEFAULT 0,
      hit_count INT NOT NULL DEFAULT 0,
      summary VARCHAR(600) NOT NULL DEFAULT '',
      detail MEDIUMTEXT NULL,
      model VARCHAR(40) NOT NULL DEFAULT '',
      src VARCHAR(10) NOT NULL DEFAULT 'model',
      reviewer VARCHAR(60) NOT NULL DEFAULT '',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id), KEY idx_far (kind, apply_id, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
  ];
  for (const sql of ddl) await runSql(cfg, sql + ';');
}
/* GROUP_CONCAT 默认上限 1024 字节，规则一多就会截断成非法 JSON 而「查不到数据」；
   统一先放开长度，再从输出里挑出以 [ 开头的那一行解析 */
function fcJsonLine(out) {
  const lines = String(out || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  const hit = lines.filter(x => x.startsWith('[')).pop();
  return hit ? fcParseArray(hit) : [];
}
const RULE_TYPES = ['limit', 'paper', 'time', 'compliance', 'other'];
const RULE_SCOPES = ['all', '差旅', '招待', '办公', '交通', '其他'];
const RULE_LEVELS = ['block', 'warn'];
/* 规则列表：筛选 + 关键词都在库侧过滤，数据量再大也不会拖慢页面 */
async function dbRuleList(cfg, payload, res) {
  const t0 = Date.now();
  try {
    await ensureRuleTables(cfg);
    const q = String((payload && payload.q) || '').trim().slice(0, 40);
    const scope = String((payload && payload.scope) || '').trim();
    const type = String((payload && payload.type) || '').trim();
    const status = String((payload && payload.status) || '').trim();
    const where = [];
    if (q) where.push(`(rule_name LIKE ${sqlStr('%' + q + '%', 80)} OR detail LIKE ${sqlStr('%' + q + '%', 80)})`);
    if (RULE_SCOPES.indexOf(scope) >= 0) where.push(`scope=${sqlStr(scope, 20)}`);
    if (RULE_TYPES.indexOf(type) >= 0) where.push(`rule_type=${sqlStr(type, 20)}`);
    if (status === '0' || status === '1') where.push(`status=${Number(status)}`);
    const out = await runSql(cfg,
      `SET SESSION group_concat_max_len=4194304;
       SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
         'id',id,'rule_name',rule_name,'rule_type',rule_type,'scope',scope,
         'limit_amt',CAST(limit_amt AS CHAR),'limit_days',limit_days,
         'need_invoice',need_invoice,'need_detail',need_detail,
         'level',level,'detail',detail,'status',status,'sort_no',sort_no,
         'updated_at',DATE_FORMAT(updated_at,'%Y-%m-%d %H:%i')
       ) ORDER BY sort_no ASC, id ASC SEPARATOR ','),''),']')
       FROM t_ai_rule${where.length ? ' WHERE ' + where.join(' AND ') : ''};`);
    const rows = fcJsonLine(out).map(r => ({
      id: Number(r.id) || 0,
      rule_name: r.rule_name || '',
      rule_type: RULE_TYPES.indexOf(r.rule_type) >= 0 ? r.rule_type : 'other',
      scope: RULE_SCOPES.indexOf(r.scope) >= 0 ? r.scope : 'all',
      limit_amt: Number(r.limit_amt) || 0,
      limit_days: Number(r.limit_days) || 0,
      need_invoice: Number(r.need_invoice) ? 1 : 0,
      need_detail: Number(r.need_detail) ? 1 : 0,
      level: RULE_LEVELS.indexOf(r.level) >= 0 ? r.level : 'warn',
      detail: r.detail || '',
      status: Number(r.status) ? 1 : 0,
      sort_no: Number(r.sort_no) || 0,
      updated_at: r.updated_at || ''
    }));
    json(res, 200, { ok: true, rows, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
async function dbRuleSave(cfg, payload, res) {
  const t0 = Date.now();
  try {
    await ensureRuleTables(cfg);
    const p = payload && typeof payload === 'object' ? payload : {};
    const id = Number(p.id) || 0;
    const name = String(p.rule_name || '').trim().slice(0, 60);
    if (!name) return json(res, 400, { ok: false, error: '规则名称不能为空' });
    const type = RULE_TYPES.indexOf(String(p.rule_type || '')) >= 0 ? String(p.rule_type) : 'other';
    const scope = RULE_SCOPES.indexOf(String(p.scope || '')) >= 0 ? String(p.scope) : 'all';
    const amt = Math.max(0, Math.min(99999999, Number(p.limit_amt) || 0));
    const days = Math.max(0, Math.min(3650, Math.floor(Number(p.limit_days) || 0)));
    const needInv = Number(p.need_invoice) ? 1 : 0;
    const needDet = Number(p.need_detail) ? 1 : 0;
    const level = RULE_LEVELS.indexOf(String(p.level || '')) >= 0 ? String(p.level) : 'warn';
    const detail = String(p.detail || '').trim().slice(0, 300);
    const status = Number(p.status) === 0 ? 0 : 1;
    const sortNo = Math.max(0, Math.min(9999, Math.floor(Number(p.sort_no) || 0)));
    const cols = `rule_name=${sqlStr(name, 60)},rule_type=${sqlStr(type, 20)},scope=${sqlStr(scope, 20)},
      limit_amt=${amt.toFixed(2)},limit_days=${days},need_invoice=${needInv},need_detail=${needDet},
      level=${sqlStr(level, 10)},detail=${sqlStr(detail, 300)},status=${status},sort_no=${sortNo}`;
    if (id) {
      await runSql(cfg, `UPDATE t_ai_rule SET ${cols} WHERE id=${id};`);
      return json(res, 200, { ok: true, id, elapsed: Date.now() - t0 });
    }
    /* 自增 ID 必须和 INSERT 同一次连接里取，单独再发 SELECT LAST_INSERT_ID() 会拿到 0 */
    const out = String(await runSql(cfg, `INSERT INTO t_ai_rule SET ${cols}; SELECT LAST_INSERT_ID();`)).trim();
    const newId = Number(out.split(/\r?\n/).map(x => x.trim()).filter(Boolean).pop()) || 0;
    json(res, 200, { ok: true, id: newId, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
async function dbRuleDelete(cfg, payload, res) {
  const t0 = Date.now();
  try {
    await ensureRuleTables(cfg);
    const ids = (Array.isArray(payload && payload.ids) ? payload.ids : [payload && payload.id])
      .map(n => Number(n)).filter(n => n > 0).slice(0, 200);
    if (!ids.length) return json(res, 400, { ok: false, error: '请指定要删除的规则' });
    await runSql(cfg, `DELETE FROM t_ai_rule WHERE id IN (${ids.join(',')});`);
    json(res, 200, { ok: true, deleted: ids.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
/* ---------- 报销标准（报销类型 × 本地/外地 × 城市等级） ----------
   规则回答「什么算不合规」，标准回答「这个类型在这些城市最多花多少」。
   AI 审批时按单据的城市等级取对应标准，超标准算一条命中。 */
const STD_TYPES = ['hotel', 'traffic', 'citytraffic', 'meal', 'host', 'office', 'other'];
const STD_SCOPES = ['local', 'out', 'none'];
const STD_TIERS = ['0', '1', '2', '3', '9']; /* 内置语义：0 本地 / 9 不分城市；其余等级来自 t_city_tier，可自行增删改 */
/* 类型 / 范围 / 等级 / 金额 / 单位 / 超标处理 / 说明 */
const STD_SEED = [
  ['hotel', 'local', '0', 300, '元/人/晚', 'warn', '常驻地同城住宿按本地标准，超标需部门负责人说明'],
  ['hotel', 'out', '1', 600, '元/人/晚', 'block', '一线城市（北上广深）住宿标准'],
  ['hotel', 'out', '2', 450, '元/人/晚', 'block', '二线城市（省会及新一线）住宿标准'],
  ['hotel', 'out', '3', 320, '元/人/晚', 'warn', '三线及以下城市住宿标准'],
  ['traffic', 'local', '0', 200, '元/人/次', 'warn', '常驻地市内因公出行，优先公共交通'],
  ['traffic', 'out', '1', 1200, '元/人/次', 'block', '一线城市往返城际交通（高铁二等座 / 经济舱）'],
  ['traffic', 'out', '2', 900, '元/人/次', 'block', '二线城市往返城际交通'],
  ['traffic', 'out', '3', 700, '元/人/次', 'warn', '三线及以下城市往返城际交通'],
  ['citytraffic', 'local', '0', 50, '元/人/天', 'warn', '常驻地市内交通，打车需说明事由'],
  ['citytraffic', 'out', '1', 100, '元/人/天', 'warn', '一线城市市内交通（地铁 / 公交 / 打车）'],
  ['citytraffic', 'out', '2', 80, '元/人/天', 'warn', '二线城市市内交通'],
  ['citytraffic', 'out', '3', 60, '元/人/天', 'warn', '三线及以下城市市内交通'],
  ['meal', 'local', '0', 80, '元/人/天', 'warn', '常驻地因公误餐补贴'],
  ['meal', 'out', '1', 150, '元/人/天', 'warn', '一线城市出差餐补'],
  ['meal', 'out', '2', 120, '元/人/天', 'warn', '二线城市出差餐补'],
  ['meal', 'out', '3', 100, '元/人/天', 'warn', '三线及以下城市出差餐补'],
  ['host', 'local', '0', 200, '元/人/次', 'warn', '本地招待客户，需注明对象与人数'],
  ['host', 'out', '1', 300, '元/人/次', 'warn', '一线城市招待标准'],
  ['host', 'out', '2', 250, '元/人/次', 'warn', '二线城市招待标准'],
  ['host', 'out', '3', 200, '元/人/次', 'warn', '三线及以下城市招待标准'],
  ['office', 'none', '9', 1500, '元/次', 'warn', '办公用品单次采购上限，大批量走统一采购'],
  ['other', 'none', '9', 1000, '元/次', 'warn', '其他费用的默认上限，超标准转人工复核']
];
/* ---------- 城市等级（可自定义：等级名称 + 包含哪些城市） ----------
   报销标准按「城市等级」存，等级本身不写死：改名字、加减城市、新增一档都在这张表里。
   tier_code 是标准记录引用的键（1/2/3…），0 本地 / 9 不分城市 是内置语义，不放进这张表。 */
const TIER_CODE_RE = /^[0-9A-Za-z]{1,8}$/;
const TIER_SEED = [
  ['1', '一线', ['北京', '上海', '广州', '深圳'], 0, '一线城市，住宿与交通标准最高', 10],
  ['2', '二线', ['天津', '重庆', '杭州', '宁波', '南京', '苏州', '无锡', '成都', '武汉', '西安', '济南', '青岛',
    '福州', '厦门', '泉州', '长沙', '郑州', '沈阳', '大连', '合肥', '南昌', '南宁', '昆明', '贵阳', '石家庄', '太原',
    '哈尔滨', '长春', '呼和浩特', '乌鲁木齐', '兰州', '海口', '三亚', '银川', '西宁', '拉萨', '东莞', '佛山', '珠海'], 0,
    '省会 / 新一线 / 计划单列市', 20],
  ['3', '三线及以下', [], 1, '没有单独列进上面等级的城市，都按这一档执行', 30]
];
function tierNormCities(v) {
  const arr = Array.isArray(v) ? v : String(v || '').split(/[,，、;；\s\n]+/);
  const seen = new Set(), out = [];
  arr.forEach(x => {
    const c = String(x || '').trim().slice(0, 20);
    if (!c || seen.has(c)) return;
    seen.add(c);
    out.push(c);
  });
  return out.slice(0, 300);
}
async function ensureTierTable(cfg) {
  await runSql(cfg, `CREATE TABLE IF NOT EXISTS t_city_tier (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    tier_code VARCHAR(8) NOT NULL,
    tier_name VARCHAR(30) NOT NULL DEFAULT '',
    cities TEXT,
    is_fallback TINYINT NOT NULL DEFAULT 0,
    remark VARCHAR(200) NOT NULL DEFAULT '',
    status TINYINT NOT NULL DEFAULT 1,
    sort_no INT NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id), UNIQUE KEY uk_tier_code (tier_code)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`);
  const out = String(await runSql(cfg, 'SELECT COUNT(*) FROM t_city_tier;'));
  const n = Number(out.split(/\r?\n/).map(x => x.trim()).filter(Boolean).pop()) || 0;
  if (!n) {
    const vals = TIER_SEED.map(r =>
      `(${sqlStr(r[0], 8)},${sqlStr(r[1], 30)},${sqlStr(r[2].join(','), 4000)},${r[3]},
        ${sqlStr(r[4], 200)},1,${r[5]})`).join(',');
    await runSql(cfg, `INSERT INTO t_city_tier (tier_code,tier_name,cities,is_fallback,remark,status,sort_no)
      VALUES ${vals};`);
  }
}
function tierRowJson(r) {
  return {
    id: Number(r.id) || 0,
    tier_code: String(r.tier_code || '').slice(0, 8),
    tier_name: r.tier_name || '',
    cities: tierNormCities(r.cities),
    is_fallback: Number(r.is_fallback) ? 1 : 0,
    remark: r.remark || '',
    status: Number(r.status) ? 1 : 0,
    sort_no: Number(r.sort_no) || 0,
    std_count: Number(r.std_count) || 0,
    updated_at: r.updated_at || ''
  };
}
async function dbTierList(cfg, payload, res) {
  const t0 = Date.now();
  try {
    await ensureTierTable(cfg);
    const out = await runSql(cfg,
      `SET SESSION group_concat_max_len=4194304;
       SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
         'id',t.id,'tier_code',t.tier_code,'tier_name',t.tier_name,'cities',t.cities,
         'is_fallback',t.is_fallback,'remark',t.remark,'status',t.status,'sort_no',t.sort_no,
         'std_count',(SELECT COUNT(*) FROM t_exp_std s WHERE s.city_tier=t.tier_code),
         'updated_at',DATE_FORMAT(t.updated_at,'%Y-%m-%d %H:%i')
       ) ORDER BY t.sort_no, CAST(t.tier_code AS UNSIGNED), t.id SEPARATOR ','),''),']')
       FROM t_city_tier t;`);
    const rows = fcJsonLine(out).map(tierRowJson);
    json(res, 200, { ok: true, rows, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
async function dbTierSave(cfg, payload, res) {
  const t0 = Date.now();
  try {
    await ensureTierTable(cfg);
    const p = payload && typeof payload === 'object' ? payload : {};
    const id = Number(p.id) || 0;
    const code = String(p.tier_code || '').trim().slice(0, 8);
    const name = String(p.tier_name || '').trim().slice(0, 30);
    if (!name) return json(res, 400, { ok: false, error: '请填写等级名称，如「一线」「新一线」' });
    if (!TIER_CODE_RE.test(code)) {
      return json(res, 400, { ok: false, error: '等级代码只能是 1-8 位字母或数字' });
    }
    if (code === '0' || code === '9') {
      return json(res, 400, { ok: false, error: '0 / 9 是内置语义（本地 / 不分城市），请换一个代码，如 4' });
    }
    const cities = tierNormCities(p.cities);
    const isFallback = Number(p.is_fallback) ? 1 : 0;
    const remark = String(p.remark || '').trim().slice(0, 200);
    const status = Number(p.status) === 0 ? 0 : 1;
    const sortNo = Math.max(0, Math.min(9999, Math.floor(Number(p.sort_no) || 0)));
    const cols = `tier_code=${sqlStr(code, 8)},tier_name=${sqlStr(name, 30)},cities=${sqlStr(cities.join(','), 4000)},
      is_fallback=${isFallback},remark=${sqlStr(remark, 200)},status=${status},sort_no=${sortNo}`;
    if (isFallback) await runSql(cfg, 'UPDATE t_city_tier SET is_fallback=0;');
    if (id) {
      await runSql(cfg, `UPDATE t_city_tier SET ${cols} WHERE id=${id};`);
      return json(res, 200, { ok: true, id, elapsed: Date.now() - t0 });
    }
    const dup = String(await runSql(cfg, `SELECT COUNT(*) FROM t_city_tier WHERE tier_code=${sqlStr(code, 8)};`));
    if (Number(dup.split(/\r?\n/).map(x => x.trim()).filter(Boolean).pop()) > 0) {
      return json(res, 400, { ok: false, error: `等级代码「${code}」已被占用，换一个` });
    }
    const out = String(await runSql(cfg, `INSERT INTO t_city_tier SET ${cols}; SELECT LAST_INSERT_ID();`)).trim();
    const newId = Number(out.split(/\r?\n/).map(x => x.trim()).filter(Boolean).pop()) || 0;
    json(res, 200, { ok: true, id: newId, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
async function dbTierDelete(cfg, payload, res) {
  const t0 = Date.now();
  try {
    await ensureTierTable(cfg);
    const ids = (Array.isArray(payload && payload.ids) ? payload.ids : [payload && payload.id])
      .map(n => Number(n)).filter(n => n > 0).slice(0, 200);
    if (!ids.length) return json(res, 400, { ok: false, error: '请指定要删除的城市等级' });
    const out = String(await runSql(cfg,
      `SELECT CONCAT(tier_code,':',(SELECT COUNT(*) FROM t_exp_std s WHERE s.city_tier=t.tier_code))
       FROM t_city_tier t WHERE t.id IN (${ids.join(',')});`));
    const used = out.split(/\r?\n/).map(x => x.trim()).filter(Boolean)
      .map(x => x.split(':')).filter(a => Number(a[1]) > 0);
    if (used.length) {
      return json(res, 400, { ok: false,
        error: `等级「${used.map(a => a[0]).join('、')}」下还有 ${used.map(a => a[1]).join('/')} 条报销标准，先把这些标准改到别的等级或删掉再删等级` });
    }
    await runSql(cfg, `DELETE FROM t_city_tier WHERE id IN (${ids.join(',')});`);
    json(res, 200, { ok: true, deleted: ids.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
/* 标准里引用的等级必须真实存在，避免留下孤立的「等级 7」 */
async function stdTierOk(cfg, code) {
  if (code === '0' || code === '9') return true;
  const out = String(await runSql(cfg, `SELECT COUNT(*) FROM t_city_tier WHERE tier_code=${sqlStr(code, 8)};`));
  return (Number(out.split(/\r?\n/).map(x => x.trim()).filter(Boolean).pop()) || 0) > 0;
}
async function stdSeed(cfg) {
  const vals = STD_SEED.map(r =>
    `(${sqlStr(r[0], 20)},${sqlStr(r[1], 10)},${sqlStr(r[2], 4)},${Number(r[3]).toFixed(2)},
      ${sqlStr(r[4], 20)},${sqlStr(r[5], 10)},${sqlStr(r[6], 200)},1,0)`).join(',');
  await runSql(cfg, `INSERT INTO t_exp_std
    (std_type,trip_scope,city_tier,amount,unit,level,remark,status,sort_no) VALUES ${vals};`);
}
async function ensureStdTable(cfg) {
  await runSql(cfg, `CREATE TABLE IF NOT EXISTS t_exp_std (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    std_type VARCHAR(20) NOT NULL DEFAULT 'hotel',
    trip_scope VARCHAR(10) NOT NULL DEFAULT 'out',
    city_tier VARCHAR(4) NOT NULL DEFAULT '2',
    province VARCHAR(20) NOT NULL DEFAULT '',
    city VARCHAR(20) NOT NULL DEFAULT '',
    amount DECIMAL(12,2) NOT NULL DEFAULT 0,
    unit VARCHAR(20) NOT NULL DEFAULT '元/人/天',
    level VARCHAR(10) NOT NULL DEFAULT 'warn',
    remark VARCHAR(200) NOT NULL DEFAULT '',
    status TINYINT NOT NULL DEFAULT 1,
    sort_no INT NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id), KEY idx_es (std_type, trip_scope, city_tier)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`);
  /* 等级代码可自定义后变长，老库顺手放宽到 8 位 */
  try { await runSql(cfg, "ALTER TABLE t_exp_std MODIFY city_tier VARCHAR(8) NOT NULL DEFAULT '2';"); } catch (_) {}
  /* 空表时铺一套默认标准，页面第一次打开就有东西可看 */
  const out = String(await runSql(cfg, 'SELECT COUNT(*) FROM t_exp_std;'));
  const n = Number(out.split(/\r?\n/).map(x => x.trim()).filter(Boolean).pop()) || 0;
  if (!n) await stdSeed(cfg);
}
function stdRowJson(r) {
  return {
    id: Number(r.id) || 0,
    std_type: STD_TYPES.indexOf(r.std_type) >= 0 ? r.std_type : 'other',
    trip_scope: STD_SCOPES.indexOf(r.trip_scope) >= 0 ? r.trip_scope : 'out',
    city_tier: TIER_CODE_RE.test(String(r.city_tier || '')) ? String(r.city_tier) : '9',
    province: r.province || '', city: r.city || '',
    amount: Number(r.amount) || 0,
    unit: r.unit || '', level: r.level === 'block' ? 'block' : 'warn',
    remark: r.remark || '', status: Number(r.status) ? 1 : 0,
    sort_no: Number(r.sort_no) || 0,
    updated_at: r.updated_at || ''
  };
}
async function dbStdList(cfg, payload, res) {
  const t0 = Date.now();
  try {
    await ensureStdTable(cfg);
    const out = await runSql(cfg,
      `SET SESSION group_concat_max_len=4194304;
       SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
         'id',id,'std_type',std_type,'trip_scope',trip_scope,'city_tier',city_tier,
         'province',province,'city',city,'amount',CAST(amount AS CHAR),'unit',unit,
         'level',level,'remark',remark,'status',status,'sort_no',sort_no,
         'updated_at',DATE_FORMAT(updated_at,'%Y-%m-%d %H:%i')
       ) ORDER BY std_type, trip_scope, CAST(city_tier AS UNSIGNED), id SEPARATOR ','),''),']')
       FROM t_exp_std;`);
    const rows = fcJsonLine(out).map(stdRowJson);
    json(res, 200, { ok: true, rows, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
async function dbStdSave(cfg, payload, res) {
  const t0 = Date.now();
  try {
    await ensureStdTable(cfg);
    await ensureTierTable(cfg);
    const p = payload && typeof payload === 'object' ? payload : {};
    const id = Number(p.id) || 0;
    const type = STD_TYPES.indexOf(String(p.std_type || '')) >= 0 ? String(p.std_type) : 'other';
    const scope = STD_SCOPES.indexOf(String(p.trip_scope || '')) >= 0 ? String(p.trip_scope) : 'none';
    const tier = TIER_CODE_RE.test(String(p.city_tier || '')) ? String(p.city_tier).slice(0, 8) : '9';
    if (!(await stdTierOk(cfg, tier))) {
      return json(res, 400, { ok: false, error: '这个城市等级已经不存在了，请先到「城市等级」页确认，再重新选一次' });
    }
    const province = String(p.province || '').trim().slice(0, 20);
    const city = String(p.city || '').trim().slice(0, 20);
    if (province && !city || city && !province) {
      return json(res, 400, { ok: false, error: '省份和城市要一起填，留空表示该等级通用' });
    }
    const amount = Math.max(0, Math.min(9999999, Number(p.amount) || 0));
    const unit = String(p.unit || '元/人/天').trim().slice(0, 20);
    const level = String(p.level || '') === 'block' ? 'block' : 'warn';
    const remark = String(p.remark || '').trim().slice(0, 200);
    const status = Number(p.status) === 0 ? 0 : 1;
    const sortNo = Math.max(0, Math.min(9999, Math.floor(Number(p.sort_no) || 0)));
    const cols = `std_type=${sqlStr(type, 20)},trip_scope=${sqlStr(scope, 10)},city_tier=${sqlStr(tier, 4)},
      province=${sqlStr(province, 20)},city=${sqlStr(city, 20)},amount=${amount.toFixed(2)},
      unit=${sqlStr(unit, 20)},level=${sqlStr(level, 10)},remark=${sqlStr(remark, 200)},
      status=${status},sort_no=${sortNo}`;
    if (id) {
      await runSql(cfg, `UPDATE t_exp_std SET ${cols} WHERE id=${id};`);
      return json(res, 200, { ok: true, id, elapsed: Date.now() - t0 });
    }
    const out = String(await runSql(cfg, `INSERT INTO t_exp_std SET ${cols}; SELECT LAST_INSERT_ID();`)).trim();
    const newId = Number(out.split(/\r?\n/).map(x => x.trim()).filter(Boolean).pop()) || 0;
    json(res, 200, { ok: true, id: newId, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
async function dbStdDelete(cfg, payload, res) {
  const t0 = Date.now();
  try {
    await ensureStdTable(cfg);
    const ids = (Array.isArray(payload && payload.ids) ? payload.ids : [payload && payload.id])
      .map(n => Number(n)).filter(n => n > 0).slice(0, 200);
    if (!ids.length) return json(res, 400, { ok: false, error: '请指定要删除的标准' });
    await runSql(cfg, `DELETE FROM t_exp_std WHERE id IN (${ids.join(',')});`);
    json(res, 200, { ok: true, deleted: ids.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
/* AI 审批结论落库：detail 里存命中规则、理由与建议的完整 JSON */
async function dbAiReviewSave(cfg, payload, res) {
  const t0 = Date.now();
  try {
    await ensureRuleTables(cfg);
    const p = payload && typeof payload === 'object' ? payload : {};
    const kind = String(p.kind || 'expense').slice(0, 10);
    const applyId = Number(p.apply_id) || 0;
    if (!applyId) return json(res, 400, { ok: false, error: '缺少单据 ID' });
    const decision = ['pass', 'review', 'reject'].indexOf(String(p.decision)) >= 0 ? String(p.decision) : 'review';
    const score = Math.max(0, Math.min(100, Math.floor(Number(p.score) || 0)));
    const hits = Array.isArray(p.hits) ? p.hits : [];
    const summary = String(p.summary || '').trim().slice(0, 600);
    const detail = JSON.stringify({
      hits, advice: String(p.advice || '').slice(0, 500),
      rules: Number(p.rule_count) || 0
    });
    const model = String(p.model || '').slice(0, 40);
    const src = String(p.src || 'model') === 'local' ? 'local' : 'model';
    const who = String(p.reviewer || '').slice(0, 60);
    const hex = '0x' + Buffer.from(detail, 'utf8').toString('hex');
    const out = String(await runSql(cfg, `INSERT INTO t_flow_ai_review
      (kind,apply_id,decision,score,hit_count,summary,detail,model,src,reviewer)
      VALUES (${sqlStr(kind, 10)},${applyId},${sqlStr(decision, 10)},${score},${hits.length},
        ${sqlStr(summary, 600)},${hex},${sqlStr(model, 40)},${sqlStr(src, 10)},${sqlStr(who, 60)});
      SELECT LAST_INSERT_ID();`)).trim();
    const newId = Number(out.split(/\r?\n/).map(x => x.trim()).filter(Boolean).pop()) || 0;
    json(res, 200, { ok: true, id: newId, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
/* 列表用：每张单据最近一次结论（只回必要字段，列表里显示成一个小标记） */
async function dbAiReviewMap(cfg, payload, res) {
  const t0 = Date.now();
  try {
    await ensureRuleTables(cfg);
    const kind = String((payload && payload.kind) || 'expense').slice(0, 10);
    const out = await runSql(cfg,
      `SET SESSION group_concat_max_len=4194304;
       SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
         'apply_id',apply_id,'decision',decision,'score',score,
         'at',DATE_FORMAT(created_at,'%m-%d %H:%i')
       ) SEPARATOR ','),''),']') FROM (
         SELECT apply_id,decision,score,created_at FROM t_flow_ai_review r
         WHERE kind=${sqlStr(kind, 10)}
           AND id=(SELECT MAX(id) FROM t_flow_ai_review x WHERE x.kind=r.kind AND x.apply_id=r.apply_id)
       ) t;`);
    const rows = fcJsonLine(out);
    const map = {};
    rows.forEach(r => { map[String(Number(r.apply_id))] = { decision: r.decision, score: Number(r.score) || 0, at: r.at || '' }; });
    json(res, 200, { ok: true, map, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
/* 详情里回看：最近 N 次结论（含命中明细） */
async function dbAiReviewList(cfg, payload, res) {
  const t0 = Date.now();
  try {
    await ensureRuleTables(cfg);
    const kind = String((payload && payload.kind) || 'expense').slice(0, 10);
    const id = Number(payload && payload.apply_id) || 0;
    if (!id) return json(res, 400, { ok: false, error: '缺少单据 ID' });
    const out = await runSql(cfg,
      `SET SESSION group_concat_max_len=4194304;
       SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
         'id',id,'decision',decision,'score',score,'hit_count',hit_count,
         'summary',summary,'detail',detail,'model',model,'src',src,'reviewer',reviewer,
         'created_at',DATE_FORMAT(created_at,'%Y-%m-%d %H:%i')
       ) ORDER BY id DESC SEPARATOR ','),''),']')
       FROM (SELECT * FROM t_flow_ai_review WHERE kind=${sqlStr(kind, 10)} AND apply_id=${id} ORDER BY id DESC LIMIT 10) t;`);
    const rows = fcJsonLine(out).map(r => {
      let d = {};
      try { d = JSON.parse(r.detail || '{}') || {}; } catch (_) { d = {}; }
      return Object.assign({}, r, { id: Number(r.id) || 0, hits: Array.isArray(d.hits) ? d.hits : [],
        advice: d.advice || '', rule_count: Number(d.rules) || 0 });
    });
    json(res, 200, { ok: true, rows, total: rows.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
/* 列表：流程 + 其阶段一次性返回（阶段按 stage_no 排序），前端直接渲染 */
async function dbFlowConfigList(cfg, payload, res) {
  const t0 = Date.now();
  try {
    await ensureFlowConfigTables(cfg);
    const out = String(await runSql(cfg,
      `SET SESSION group_concat_max_len=4194304;
       SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
         'id',id,'flow_name',flow_name,'depts',depts,'remark',remark,
         'created_at',DATE_FORMAT(created_at,'%Y-%m-%d %H:%i')
       ) ORDER BY id DESC SEPARATOR ','),''),']') FROM t_flow_config;
       SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
         'id',id,'config_id',config_id,'stage_no',stage_no,
         'stage_name',stage_name,'approver_login',approver_login,'approver_name',approver_name
       ) ORDER BY config_id, stage_no, id SEPARATOR ','),''),']') FROM t_flow_stage;`));
    const lines = out.trim().split(/\r?\n/).filter(l => l.trim().startsWith('['));
    const configs = fcParseArray(lines[0]);
    const stages = fcParseArray(lines[1]);
    const rows = configs.map(c => {
      const list = stages.filter(s => Number(s.config_id) === Number(c.id))
        .sort((a, b) => Number(a.stage_no) - Number(b.stage_no) || Number(a.id) - Number(b.id));
      return {
        id: Number(c.id), flow_name: c.flow_name || '', depts: c.depts || '',
        deptList: String(c.depts || '').split(',').map(x => x.trim()).filter(Boolean),
        remark: c.remark || '', created_at: c.created_at || '',
        stages: list, stageNames: list.map(s => s.stage_name)
      };
    });
    json(res, 200, { ok: true, rows, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
/* 元数据：审批人下拉（在职员工姓名）+ 适用部门下拉（员工部门去重） */
async function dbFlowConfigMeta(cfg, payload, res) {
  const t0 = Date.now();
  try {
    await ensureFlowConfigTables(cfg);
    const out = String(await runSql(cfg,
      `SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
         'login_name',login_name,'name',name,'department',department,'role',role
       ) ORDER BY id SEPARATOR ','),''),']')
       FROM t_employee WHERE status=1;`)).trim();
    const lines = out.split(/\r?\n/).filter(l => l.trim().startsWith('['));
    const emps = fcParseArray(lines[lines.length - 1] || '[]');
    const depts = [];
    emps.forEach(e => {
      const d = String(e.department || '').trim();
      if (d && depts.indexOf(d) < 0) depts.push(d);
    });
    json(res, 200, { ok: true, emps, depts, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
/* 新增 / 编辑：部门与审批人都回查数据库，前端传不存在的值一律丢弃 */
async function dbFlowConfigSave(cfg, payload, res) {
  const t0 = Date.now();
  try {
    const row = (payload && payload.row) || {};
    const name = String(row.flow_name || '').trim().slice(0, 60);
    if (!name) return json(res, 400, { ok: false, error: '请填写流程名称' });
    const deptIn = Array.isArray(row.depts) ? row.depts : String(row.depts || '').split(',');
    const deptList = [];
    deptIn.forEach(d => {
      const v = String(d || '').trim().slice(0, 40);
      if (v && deptList.indexOf(v) < 0 && deptList.length < 20) deptList.push(v);
    });
    if (!deptList.length) return json(res, 400, { ok: false, error: '请选择适用部门' });
    const stagesIn = Array.isArray(row.stages) ? row.stages : [];
    if (!stagesIn.length) return json(res, 400, { ok: false, error: '请至少添加一个流程阶段' });
    if (stagesIn.length > 10) return json(res, 400, { ok: false, error: '流程阶段最多 10 级' });
    const remark = String(row.remark || '').trim().slice(0, 255);

    await ensureFlowConfigTables(cfg);
    /* 以库里的在职员工为准：名字、部门都以后端为准，避免前端传脏值 */
    const empOut = String(await runSql(cfg,
      `SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
         'login_name',login_name,'name',name,'department',department
       ) ORDER BY id SEPARATOR ','),''),']') FROM t_employee WHERE status=1;`));
    const empLines = empOut.split(/\r?\n/).filter(l => l.trim().startsWith('['));
    const emps = fcParseArray(empLines[empLines.length - 1] || '[]');
    const empMap = {};
    emps.forEach(e => { empMap[String(e.login_name)] = e; });
    const badDept = deptList.find(d => !emps.some(e => String(e.department || '') === d));
    if (badDept) return json(res, 400, { ok: false, error: `部门「${badDept}」不在员工档案中，请先在员工管理维护` });

    const stages = [];
    for (let i = 0; i < stagesIn.length; i++) {
      const s = stagesIn[i] || {};
      const sname = String(s.stage_name || '').trim().slice(0, 40);
      const login = flowLogin(s.approver_login);
      if (!sname) return json(res, 400, { ok: false, error: `第 ${i + 1} 个阶段缺少阶段名称` });
      if (!login) return json(res, 400, { ok: false, error: `第 ${i + 1} 个阶段请选择审批人` });
      const emp = empMap[login];
      if (!emp) return json(res, 400, { ok: false, error: `第 ${i + 1} 个阶段的审批人不在在职员工中` });
      if (stages.some(x => x.approver_login === login && x.stage_name === sname))
        return json(res, 400, { ok: false, error: `第 ${i + 1} 个阶段与前面重复（同阶段名称 + 同审批人）` });
      stages.push({ stage_name: sname, approver_login: login, approver_name: String(emp.name || '').slice(0, 40) });
    }

    const id = Number(row.id) > 0 ? Math.floor(Number(row.id)) : 0;
    const deptCsv = deptList.join(',');
    let newId = id;
    if (id) {
      const exists = Number((await runSql(cfg, `SELECT COUNT(*) FROM t_flow_config WHERE id=${id};`
      )).trim().split(/\r?\n/).filter(Boolean).pop()) || 0;
      if (!exists) return json(res, 200, { ok: false, error: '该流程配置不存在或已被删除' });
      await runSql(cfg, `UPDATE t_flow_config SET flow_name=${sqlStr(name, 60)},
        depts=${sqlStr(deptCsv, 255)},remark=${sqlStr(remark, 255)} WHERE id=${id};`);
    } else {
      const out = await runSql(cfg,
        `INSERT INTO t_flow_config SET flow_name=${sqlStr(name, 60)},
           depts=${sqlStr(deptCsv, 255)},remark=${sqlStr(remark, 255)};
         SELECT LAST_INSERT_ID();`);
      newId = Number(out.trim().split(/\r?\n/).filter(Boolean).pop()) || 0;
      if (!newId) return json(res, 200, { ok: false, error: '流程配置写入失败，请重试' });
    }

    /* 阶段整体重建：删旧插新放在一个事务里，避免出现半套阶段 */
    let sql = 'START TRANSACTION;\n' + `DELETE FROM t_flow_stage WHERE config_id=${newId};\n`;
    stages.forEach((s, i) => {
      sql += `INSERT INTO t_flow_stage SET config_id=${newId},stage_no=${i + 1},
        stage_name=${sqlStr(s.stage_name, 40)},approver_login=${sqlStr(s.approver_login, 40)},
        approver_name=${sqlStr(s.approver_name, 40)};\n`;
    });
    sql += 'COMMIT;';
    await runSql(cfg, sql);
    console.log(ts() + ' FLOW CONFIG SAVE id=' + newId + ' stages=' + stages.length + ' ' + (Date.now() - t0) + 'ms');
    json(res, 200, { ok: true, id: newId, saved: 1, stages: stages.length, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
async function dbFlowConfigDelete(cfg, payload, res) {
  const t0 = Date.now();
  try {
    const id = Number(payload && payload.id) > 0 ? Math.floor(Number(payload.id)) : 0;
    if (!id) return json(res, 400, { ok: false, error: '缺少流程配置 ID' });
    await ensureFlowConfigTables(cfg);
    const exists = Number((await runSql(cfg, `SELECT COUNT(*) FROM t_flow_config WHERE id=${id};`
    )).trim().split(/\r?\n/).filter(Boolean).pop()) || 0;
    if (!exists) return json(res, 200, { ok: false, error: '该流程配置不存在或已被删除' });
    await runSql(cfg, `START TRANSACTION;
      DELETE FROM t_flow_stage WHERE config_id=${id};
      DELETE FROM t_flow_config WHERE id=${id};
      COMMIT;`);
    console.log(ts() + ' FLOW CONFIG DELETE id=' + id);
    json(res, 200, { ok: true, id, deleted: 1, elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
/* 表单预览：按申请人部门返回会走哪条流程（命中就显示逐级审批人，未命中则前端退回手选） */
async function dbFlowRoute(cfg, payload, res) {
  const t0 = Date.now();
  try {
    await ensureFlowTables(cfg);
    const dept = String((payload && payload.department) || '').trim().slice(0, 40);
    const route = await flowMatchRoute(cfg, dept);
    /* 同一部门可能配了多条流程：把候选一起带回，前端好提示「按最新一条执行」 */
    let candidates = [];
    try { candidates = await flowRouteCandidates(cfg, dept); } catch (_) { candidates = []; }
    json(res, 200, {
      ok: true, department: dept,
      matched: !!route,
      config_id: route ? route.id : 0,
      flow_name: route ? route.flow_name : '',
      updated_at: route ? route.updated_at : '',
      candidates: candidates,
      matched_count: candidates.length,
      stages: route ? route.stages : [],
      elapsed: Date.now() - t0
    });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
/* 详情：一张申请的逐级审批进度 */
async function dbFlowTasks(cfg, payload, res) {
  const t0 = Date.now();
  try {
    const kind = String((payload && payload.kind) || 'trip');
    if (kind !== 'trip' && kind !== 'expense') return json(res, 400, { ok: false, error: '流程类型不合法' });
    const id = Number(payload && payload.id) > 0 ? Math.floor(Number(payload.id)) : 0;
    if (!id) return json(res, 400, { ok: false, error: '缺少申请 ID' });
    await ensureFlowTables(cfg);
    const out = String(await runSql(cfg,
      `SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
         'stage_no',stage_no,'stage_name',stage_name,
         'approver_login',approver_login,'approver_name',approver_name,
         'status',status,'remark',remark,'approve_by',approve_by,
         'approve_at',IF(approve_at IS NULL OR YEAR(approve_at)<1970,'',DATE_FORMAT(approve_at,'%Y-%m-%d %H:%i'))
       ) ORDER BY stage_no SEPARATOR ','),''),']')
       FROM t_flow_task WHERE kind=${sqlStr(kind, 10)} AND apply_id=${id};`));
    const line = out.trim().split(/\r?\n/).filter(l => l.trim().startsWith('[')).pop() || '[]';
    json(res, 200, { ok: true, rows: fcParseArray(line), elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}
/* 审批人候选：在职员工，只返回选择器需要的字段 */
async function dbFlowEmployees(cfg, payload, res) {
  const t0 = Date.now();
  try {
    const out = String(await runSql(cfg,
      `SELECT CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT(
         'login_name',login_name,'name',name,'department',department,'role',role
       ) ORDER BY id SEPARATOR ','),''), ']')
       FROM t_employee WHERE status=1;`)).trim();
    let rows = [];
    try { rows = JSON.parse(out); } catch (_) { rows = []; }
    json(res, 200, { ok: true, rows: Array.isArray(rows) ? rows : [], elapsed: Date.now() - t0 });
  } catch (e) {
    json(res, 200, { ok: false, error: e.message, elapsed: Date.now() - t0 });
  }
}

const server = http.createServer(async (req, res) => {
  let u;
  try { u = new URL(req.url, 'http://127.0.0.1:' + PORT); }
  catch (_) { return json(res, 400, { error: { message: 'Bad request URL' } }); }

  /* ---------- Host / Origin 闸门 ----------
   * 必须在任何路由之前执行：既挡住跨站页面读本机接口，也挡住 DNS rebinding
   * （恶意域名解析到 127.0.0.1 后，Host 头就是那个域名，不是回环地址）。 */
  const reqHost = String(req.headers.host || '');
  if (reqHost && !ALLOWED_HOSTS.has(reqHost)) {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: false, error: '只接受 127.0.0.1 / localhost 访问' }));
  }
  const reqOrigin = String(req.headers.origin || '');
  if (!reqOrigin) {
    /* 没有 Origin：curl、本地脚本、冒烟测试。浏览器发出的跨站请求一定带 Origin。 */
    res.__cors = {};
  } else if (ALLOWED_ORIGINS.has(reqOrigin)) {
    res.__cors = { 'Access-Control-Allow-Origin': reqOrigin };
  } else if (reqOrigin === 'null' && !isApiPath(u.pathname)) {
    /* file:// 直接双击打开的降级路径：只放行静态资源，/db/* 与 /upload/* 仍然拒绝 */
    res.__cors = { 'Access-Control-Allow-Origin': 'null' };
  } else {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: false, error: '来源不被允许：' + reqOrigin }));
  }

  if (req.method === 'OPTIONS') {
    if (!res.__cors || !res.__cors['Access-Control-Allow-Origin']) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: '来源不被允许' }));
    }
    res.writeHead(204, corsFor(res));
    return res.end();
  }
  if (u.pathname === '/health' && req.method === 'GET') {
    return json(res, 200, { ok: true, version: 3, target: 'api.deepseek.com + local MySQL + static site' });
  }
  if (u.pathname === '/upload/img' && req.method === 'POST') {
    const body = await readBody(req, 8 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    return saveUpload(body, res);
  }
  if (u.pathname === '/upload/invoice' && req.method === 'POST') {
    const body = await readBody(req, 20 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: '附件太大，单份不能超过 10MB' });
    return saveInvoice(body, res);
  }
  if (u.pathname === '/upload/skill' && req.method === 'POST') {
    const body = await readBody(req, 256 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    return saveSkillUpload(body, res);
  }
  if (u.pathname === '/db/test' && req.method === 'POST') {
    const body = await readBody(req);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    return dbTest(body, res);
  }
  if (u.pathname === '/db/tables' && req.method === 'POST') {
    const body = await readBody(req);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    return dbTables(payload, res);
  }
  if ((u.pathname === '/db/ai/config' || u.pathname === '/db/ai/config/save') && req.method === 'POST') {
    const body = await readBody(req);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/ai/config') return dbAiConfig(payload, payload, res);
    return dbAiConfigSave(payload, payload, res);
  }
  if ((u.pathname === '/db/roles' || u.pathname === '/db/role/save'
      || u.pathname === '/db/role/delete') && req.method === 'POST') {
    const body = await readBody(req);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/roles') return dbRoles(payload, payload, res);
    if (u.pathname === '/db/role/delete') return dbRoleDelete(payload, payload, res);
    return dbRoleSave(payload, payload, res);
  }
  if ((u.pathname === '/db/ai/assist' || u.pathname === '/db/ai/assist/save') && req.method === 'POST') {
    const body = await readBody(req);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/ai/assist') return dbAiAssist(payload, payload, res);
    return dbAiAssistSave(payload, payload, res);
  }
  if ((u.pathname === '/db/ai/models' || u.pathname === '/db/ai/model/save'
      || u.pathname === '/db/ai/model/key' || u.pathname === '/db/ai/model/clear') && req.method === 'POST') {
    const body = await readBody(req);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/ai/models') return dbAiModels(payload, payload, res);
    if (u.pathname === '/db/ai/model/key') return dbAiModelKey(payload, payload, res);
    if (u.pathname === '/db/ai/model/clear') return dbAiModelClear(payload, payload, res);
    return dbAiModelSave(payload, payload, res);
  }
  if ((u.pathname === '/db/goods' || u.pathname === '/db/goods/save' || u.pathname === '/db/goods/delete') && req.method === 'POST') {
    const body = await readBody(req, 8 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/goods') return dbGoods(payload, res);
    if (u.pathname === '/db/goods/save') return dbGoodsSave(payload, payload.goods, res);
    return dbGoodsDelete(payload, payload.ids, res);
  }
  if ((u.pathname === '/db/flow/list' || u.pathname === '/db/flow/save'
      || u.pathname === '/db/flow/op' || u.pathname === '/db/flow/emps'
      || u.pathname === '/db/flow/route' || u.pathname === '/db/flow/tasks') && req.method === 'POST') {
    const body = await readBody(req, 512 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/flow/list') return dbFlowList(payload, payload, res);
    if (u.pathname === '/db/flow/save') return dbFlowSave(payload, payload, res);
    if (u.pathname === '/db/flow/emps') return dbFlowEmployees(payload, payload, res);
    if (u.pathname === '/db/flow/route') return dbFlowRoute(payload, payload, res);
    if (u.pathname === '/db/flow/tasks') return dbFlowTasks(payload, payload, res);
    return dbFlowOp(payload, payload, res);
  }
  if ((u.pathname === '/db/flowconfig/list' || u.pathname === '/db/flowconfig/meta'
      || u.pathname === '/db/flowconfig/save' || u.pathname === '/db/flowconfig/delete') && req.method === 'POST') {
    const body = await readBody(req, 512 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/flowconfig/list') return dbFlowConfigList(payload, payload, res);
    if (u.pathname === '/db/flowconfig/meta') return dbFlowConfigMeta(payload, payload, res);
    if (u.pathname === '/db/flowconfig/save') return dbFlowConfigSave(payload, payload, res);
    return dbFlowConfigDelete(payload, payload, res);
  }
  if ((u.pathname === '/db/rule/list' || u.pathname === '/db/rule/save' || u.pathname === '/db/rule/delete'
      || u.pathname === '/db/std/list' || u.pathname === '/db/std/save' || u.pathname === '/db/std/delete'
      || u.pathname === '/db/tier/list' || u.pathname === '/db/tier/save' || u.pathname === '/db/tier/delete'
      || u.pathname === '/db/ai/review/save' || u.pathname === '/db/ai/review/map'
      || u.pathname === '/db/ai/review/list') && req.method === 'POST') {
    const body = await readBody(req, 512 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/rule/list') return dbRuleList(payload, payload, res);
    if (u.pathname === '/db/rule/save') return dbRuleSave(payload, payload, res);
    if (u.pathname === '/db/rule/delete') return dbRuleDelete(payload, payload, res);
    if (u.pathname === '/db/std/list') return dbStdList(payload, payload, res);
    if (u.pathname === '/db/std/save') return dbStdSave(payload, payload, res);
    if (u.pathname === '/db/std/delete') return dbStdDelete(payload, payload, res);
    if (u.pathname === '/db/tier/list') return dbTierList(payload, payload, res);
    if (u.pathname === '/db/tier/save') return dbTierSave(payload, payload, res);
    if (u.pathname === '/db/tier/delete') return dbTierDelete(payload, payload, res);
    if (u.pathname === '/db/ai/review/save') return dbAiReviewSave(payload, payload, res);
    if (u.pathname === '/db/ai/review/map') return dbAiReviewMap(payload, payload, res);
    return dbAiReviewList(payload, payload, res);
  }
  if ((u.pathname === '/db/activities' || u.pathname === '/db/activity/save') && req.method === 'POST') {
    const body = await readBody(req, 2 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok:false, error:'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok:false, error:'请求体不是合法 JSON' }); }
    if (u.pathname === '/db/activities') return dbActivities(payload, payload, res);
    const rows = Array.isArray(payload.activities) ? payload.activities
      : (payload.activity ? [payload.activity] : []);
    return dbActivitySave(payload, rows, res);
  }
  if (u.pathname === '/db/order/pay' && req.method === 'POST') {
    const body = await readBody(req, 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    return dbOrderPay(payload, payload, res);
  }
  if (u.pathname === '/db/order/status' && req.method === 'POST') {
    const body = await readBody(req, 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    return dbOrderTransition(payload, payload, res);
  }
  if ((u.pathname === '/db/reviews' || u.pathname === '/db/review/op'
      || u.pathname === '/db/review/create' || u.pathname === '/db/review/followup'
      || u.pathname === '/db/goods/reviews') && req.method === 'POST') {
    const body = await readBody(req, 512 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/reviews') return dbReviews(payload, payload, res);
    if (u.pathname === '/db/review/create') return dbReviewCreate(payload, payload, res);
    if (u.pathname === '/db/review/followup') return dbReviewFollowup(payload, payload, res);
    if (u.pathname === '/db/goods/reviews') return dbGoodsReviews(payload, payload, res);
    return dbReviewOp(payload, payload, res);
  }
  if ((u.pathname === '/db/comments' || u.pathname === '/db/comment/create'
      || u.pathname === '/db/comment/op') && req.method === 'POST') {
    const body = await readBody(req, 512 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/comments') return dbComments(payload, payload, res);
    if (u.pathname === '/db/comment/create') return dbCommentCreate(payload, payload, res);
    return dbCommentOp(payload, payload, res);
  }
  if ((u.pathname === '/db/aftersales' || u.pathname === '/db/aftersale/op'
      || u.pathname === '/db/aftersale/create') && req.method === 'POST') {
    const body = await readBody(req, 512 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/aftersales') return dbAftersales(payload, payload, res);
    if (u.pathname === '/db/aftersale/create') return dbAftersaleCreate(payload, payload, res);
    return dbAftersaleOp(payload, payload, res);
  }
  if (u.pathname === '/db/merchants' && req.method === 'POST') {
    const body = await readBody(req, 256 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    return dbMerchants(payload, payload, res);
  }
  if (u.pathname === '/db/cart/items' && req.method === 'POST') {
    const body = await readBody(req, 256 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    return dbCartItems(payload, payload, res);
  }
  if ((u.pathname === '/db/fav/list' || u.pathname === '/db/fav/op'
      || u.pathname === '/db/follow/list' || u.pathname === '/db/follow/op') && req.method === 'POST') {
    const body = await readBody(req, 256 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/fav/list') return dbFavList(payload, payload, res);
    if (u.pathname === '/db/fav/op') return dbFavOp(payload, payload, res);
    if (u.pathname === '/db/follow/list') return dbFollowList(payload, payload, res);
    return dbFollowOp(payload, payload, res);
  }
  if (u.pathname === '/db/stat' && req.method === 'POST') {
    const body = await readBody(req, 256 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    return dbStatBoard(payload, payload, res);
  }
  if (u.pathname === '/db/orders' && req.method === 'POST') {
    const body = await readBody(req, 2 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    return dbOrders(payload, payload, res);
  }
  if ((u.pathname === '/db/composition' || u.pathname === '/db/composition/save') && req.method === 'POST') {
    const body = await readBody(req, 2 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/composition') return dbComposition(payload, res, payload.goods_id);
    return dbCompositionSave(payload, payload.composition, res);
  }
  if ((u.pathname === '/db/kb' || u.pathname === '/db/kb/save' || u.pathname === '/db/kb/delete') && req.method === 'POST') {
    const body = await readBody(req, 2 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/kb') return dbKb(payload, res, payload.stage);
    if (u.pathname === '/db/kb/save') return dbKbSave(payload, payload.kb, res);
    return dbKbDelete(payload, payload.ids, res, payload.stage);
  }
  if ((u.pathname === '/db/aistat' || u.pathname === '/db/aistat/report'
      || u.pathname === '/db/aistat/detail') && req.method === 'POST') {
    const body = await readBody(req, 256 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/aistat/report') return dbAiStatReport(payload, payload.event, res);
    if (u.pathname === '/db/aistat/detail') return dbAiStatDetail(payload, payload, res);
    return dbAiStat(payload, payload, res);
  }
  if ((u.pathname === '/db/symptom' || u.pathname === '/db/symptom/save' || u.pathname === '/db/symptom/delete') && req.method === 'POST') {
    const body = await readBody(req, 2 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/symptom') return dbSymptom(payload, res);
    if (u.pathname === '/db/symptom/save') return dbSymptomSave(payload, payload.sym, res);
    return dbSymptomDelete(payload, payload.ids, res);
  }
  if (u.pathname === '/db/users' && req.method === 'POST') {
    const body = await readBody(req, 2 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    return dbUsers(payload, res);
  }
  if ((u.pathname === '/db/user/save' || u.pathname === '/db/user/delete') && req.method === 'POST') {
    const body = await readBody(req, 2 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    /* 注意：行数据必须放在 profile 里，不能叫 user，否则会覆盖 dbCfg().user（数据库账号） */
    if (u.pathname === '/db/user/save') return dbUserSave(payload, payload.profile, res);
    return dbUserDelete(payload, payload.ids, res);
  }
  if ((u.pathname === '/db/community/manage' || u.pathname === '/db/community/op') && req.method === 'POST') {
    const body = await readBody(req, 2 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/community/manage') return dbCommunityAdmin(payload, payload, res);
    return dbCommunityOp(payload, payload, res);
  }
  if (u.pathname === '/db/community' && req.method === 'POST') {
    const body = await readBody(req, 2 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    return dbCommunity(payload, res);
  }
  if (u.pathname === '/db/community/my-goods' && req.method === 'POST') {
    const body = await readBody(req, 256 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    return dbMyGoods(payload, payload, res);
  }
  if (u.pathname === '/db/feed/save' && req.method === 'POST') {
    const body = await readBody(req, 512 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    /* 行数据同样不能叫 user（会覆盖 dbCfg 的数据库账号） */
    return dbFeedSave(payload, payload.feed, res);
  }
  if (u.pathname === '/db/community/save' && req.method === 'POST') {
    const body = await readBody(req, 512 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    /* 行数据不能叫 user（会覆盖 dbCfg 的数据库账号） */
    return dbCommunitySave(payload, payload.item, res);
  }
  if (u.pathname === '/db/register' && req.method === 'POST') {
    const body = await readBody(req, 2 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    return dbRegister(payload, payload, res);
  }
  if (u.pathname === '/db/order/create' && req.method === 'POST') {
    const body = await readBody(req, 2 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    return dbOrderCreate(payload, payload, res);
  }
  if (u.pathname === '/db/app-passwd' && req.method === 'POST') {
    const body = await readBody(req, 64 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    return dbAppPasswd(payload, payload, res);
  }
  if (u.pathname === '/db/app-profile' && req.method === 'POST') {
    const body = await readBody(req, 64 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    return dbAppProfile(payload, payload, res);
  }
  if (u.pathname === '/db/app-login' && req.method === 'POST') {
    const body = await readBody(req, 2 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    return dbAppLogin(payload, payload, res);
  }
  if (u.pathname === '/db/login' && req.method === 'POST') {
    const body = await readBody(req, 2 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    return dbLogin(payload, payload, res);
  }
  if ((u.pathname === '/db/employee' || u.pathname === '/db/employee/save' || u.pathname === '/db/employee/delete') && req.method === 'POST') {
    const body = await readBody(req, 2 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/employee') return dbEmployee(payload, res);
    if (u.pathname === '/db/employee/save') return dbEmployeeSave(payload, payload.employee, res);
    return dbEmployeeDelete(payload, payload.ids, res);
  }
  if ((u.pathname === '/db/cs' || u.pathname === '/db/cs/save' || u.pathname === '/db/cs/status'
      || u.pathname === '/db/cs/delete' || u.pathname === '/db/cs/msg'
      || u.pathname === '/db/cs/msg/send') && req.method === 'POST') {
    const body = await readBody(req, 2 * 1024 * 1024);
    if (body === null) return json(res, 413, { ok: false, error: 'Body too large' });
    let payload;
    try { payload = JSON.parse(body); }
    catch (_) { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    if (u.pathname === '/db/cs') return dbCs(payload, res);
    if (u.pathname === '/db/cs/save') return dbCsSave(payload, payload.session, res);
    if (u.pathname === '/db/cs/status') return dbCsStatus(payload, payload, res);
    if (u.pathname === '/db/cs/msg') return dbCsMsg(payload, payload, res);
    if (u.pathname === '/db/cs/msg/send') return dbCsMsgSend(payload, payload, res);
    return dbCsDelete(payload, payload.ids, res);
  }
  /* 页面与静态资源：同源托管，浏览器不再受 file:// 的 CSP / 跨域限制 */
  if (req.method === 'GET' && u.pathname !== '/v1/chat/completions') {
    return serveStatic(u.pathname, res);
  }
  if (u.pathname !== '/v1/chat/completions' || req.method !== 'POST') {
    return json(res, 404, { error: { message: 'Not found. Try GET /, POST /db/test, POST /db/tables, POST /db/goods, POST /db/goods/save, POST /db/goods/delete, POST /db/activities, POST /db/activity/save, POST /db/orders, POST /db/composition, POST /db/composition/save, POST /db/kb, POST /db/kb/save, POST /db/kb/delete, POST /db/symptom, POST /db/symptom/save, POST /db/symptom/delete, POST /db/employee, POST /db/employee/save, POST /db/employee/delete, POST /db/cs, POST /db/cs/save, POST /db/cs/status, POST /db/cs/delete, POST /db/cs/msg, POST /db/cs/msg/send, POST /db/community, POST /db/community/save, POST /db/feed/save or POST /v1/chat/completions.' } });
  }

  // 视觉模型请求带 base64 图片，放宽到 8MB（前端已压缩，通常远小于此）
  const body = await readBody(req, 8 * 1024 * 1024);
  if (body === null) return json(res, 413, { error: { message: 'Body too large' } });
  let auth = String(req.headers.authorization || '');
  let model = '';
  try { const parsed = JSON.parse(body); model = String(parsed && parsed.model || ''); } catch (_) {}
  const up = pickUpstream(model);
  /* 若服务端配了对应环境变量密钥，优先用它，避免把前端密钥转投到第三方域名 */
  if (up.envKey && process.env[up.envKey]) auth = 'Bearer ' + process.env[up.envKey].trim();
  const t0 = Date.now();
  /* 网络抖动时自动重试（最多 3 次，间隔递增）；HTTP 4xx/5xx 属于上游正常应答，不重试 */
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const upstream = await fetch(up.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: auth },
        body,
        signal: AbortSignal.timeout(60000)
      });
      const text = await upstream.text();
      res.writeHead(upstream.status, {
        ...corsFor(res),
        'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8'
      });
      res.end(text);
      const retried = attempt > 1 ? ' (retry ' + (attempt - 1) + ')' : '';
      console.log(ts() + ' POST ' + upstream.status + ' ' + (Date.now() - t0) + 'ms [' + up.host + ' model=' + (model || 'default') + ']' + retried);
      return;
    } catch (err) {
      lastErr = err;
      const cause = err && err.cause ? ' (' + (err.cause.code || err.cause.message || 'unknown') + ')' : '';
      console.log(ts() + ' PROXY ERROR attempt ' + attempt + '/3: ' + err.message + cause);
      if (attempt < 3) await new Promise(r => setTimeout(r, 800 * attempt));
    }
  }
  json(res, 502, { error: { message: 'Local proxy could not reach ' + up.host + '（已自动重试 2 次）: ' + lastErr.message + '。通常是本机到外部 API 的网络瞬断，稍后重问即可；若连续失败请检查网络。', type: 'proxy_error' } });
});

server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error('端口 ' + PORT + ' 已被占用。请关闭已有代理，或用 DS_PROXY_PORT 换一个端口。');
  } else {
    console.error(err);
  }
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(ts() + ' Local service ready: http://127.0.0.1:' + PORT);
  console.log('  http://127.0.0.1:' + PORT + '/portal.html   -> 统一预览（App + 运营后台）');
  console.log('  /v1/chat/completions -> DeepSeek (default) | 百炼 qwen-* -> dashscope.aliyuncs.com');
  console.log('  /db/test             -> local MySQL via ' + MYSQL_BIN);
  console.log('  /db/tables           -> dynamic table list (SHOW TABLES)');
  console.log('  /db/goods            -> read t_goods (real rows)');
  console.log('  /db/goods/save       -> upsert t_goods');
  console.log('  /db/goods/delete     -> delete t_goods rows by id');
  console.log('  /db/activities       -> read t_activity (all six types, one table)');
  console.log('  /db/activity/save    -> upsert t_activity by id/code');
  console.log('  /db/orders           -> read t_orders (with status counts)');
  console.log('  /db/order/pay        -> 待付款 -> 待发货 (余额支付, 记 pay_method)');
  console.log('  /db/order/status     -> 订单状态机统一入口 (App action / 运营端 to)');
  console.log('  /db/reviews          -> t_comment target_type=goods (status / rating / goods_id / keyword)');
  console.log('  /db/review/create    -> 已购商品发表评价 (校验本人订单 + 订单含该商品)');
  console.log('  /db/goods/reviews    -> 商品评价 + 好评率 + 评论状态机(无评论/有评论/有回复/追加回复)');
  console.log('  /db/review/followup  -> 用户对商家回复追加回复(对话式再回复, 仅本人已通过评价)');
  console.log('  /db/review/op        -> approve | reject | reply | delete (t_comment)');
  console.log('  /db/comments         -> t_comment 内容评论 (article / note / post / feed)');
  console.log('  /db/comment/op       -> approve | reject | reply | delete');
  console.log('  /db/aftersales       -> read t_order_aftersale (state normalised, 已同意 -> 处理中)');
  console.log('  /db/aftersale/op     -> accept | finish | reject');
  console.log('  /db/aftersale/create -> App 申请售后：落工单 + 订单转「退款中」');
  console.log('  /db/merchants        -> 商家商品统计 (商品种类/数量/收藏/转发/交易额/订单/退单/信誉/等级)');
  console.log('  /db/cart/items       -> 购物车商品状态 (商家分组/优惠/下架/售罄/限购/活动即将到期)');
  console.log('  /db/fav/list|op      -> 统一收藏表七类 (goods/note/feed/article/post/circle/merchant) 读取/增删');
  console.log('  /db/follow/list|op   -> 我的关注 / 我的粉丝 读取/增删');
  console.log('  /db/stat             -> one-shot board for every module (goods/order/review/aftersale/user/act/community/cs/ai/kb/comment)');
  console.log('  /db/composition      -> read t_goods_composition');
  console.log('  /db/composition/save -> upsert t_goods_composition by goods_id');
  console.log('  /db/kb              -> read t_kb_pre / t_kb_in / t_kb_after (stage=pre|in|after, empty=all)');
  console.log('  /db/symptom         -> read t_baby_symptom (infant symptom knowledge base)');
  console.log('  /db/symptom/save    -> upsert one t_baby_symptom row');
  console.log('  /db/symptom/delete  -> delete t_baby_symptom rows by id');
  console.log('  /db/kb/save         -> upsert one of the three KB tables by stage + id');
  console.log('  /db/kb/delete       -> delete rows from the table named by stage');
  console.log('  /db/login           -> verify admin login against t_employee');
  console.log('  /db/app-login       -> verify App login against t_users (phone + password)');
  console.log('  /db/register        -> App self-registration into t_users (normal member only)');
  console.log('  /db/users           -> read t_users member list for admin user management');
  console.log('  /db/user/save       -> update t_users profile by id (add = /db/register)');
  console.log('  /db/community       -> read circles + articles/notes/posts/feeds for App community page');
  console.log('  /db/community/save  -> publish one item (feed/post/note/article) from App community FAB');
  console.log('  /db/feed/save       -> insert one user feed into t_feeds (App publish)');
  console.log('  /db/user/delete     -> delete t_users rows by id');
  console.log('  /db/employee        -> read t_employee (admin staff)');
  console.log('  /db/employee/save   -> upsert t_employee by id');
  console.log('  /db/employee/delete -> delete t_employee rows by id');
  console.log('  /db/cs              -> read t_cs_session (customer service reception)');
  console.log('  /db/cs/save         -> insert/update t_cs_session');
  console.log('  /db/cs/status       -> update t_cs_session status/agent');
  console.log('  /db/cs/delete       -> delete t_cs_session rows by id');
  console.log('  /db/cs/msg          -> read t_cs_message (after_id for incremental polling)');
  console.log('  /db/cs/msg/send     -> append a message (user/agent) to t_cs_message');
  console.log('  /db/aistat          -> aggregate AI usage events by user (open/chat/transfer)');
  console.log('  /db/aistat/detail   -> one user\'s event timeline + matched transfer tickets');
  console.log('Keep this process running. Ctrl+C to stop.');
});

/* 常驻优先：单个请求异常不应让整个服务退出 */
process.on('uncaughtException', err => {
  console.error(ts() + ' UNCAUGHT ' + (err && err.stack ? err.stack.split('\n')[0] : err));
});
process.on('unhandledRejection', err => {
  console.error(ts() + ' UNHANDLED ' + err);
});
