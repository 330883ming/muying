# 贝优芽 · 母婴电商教学原型

面向 0-3 岁家庭母婴精选电商的**全链路可运行原型**：App 端 + 运营后台 + 本地服务，一套代码即开即用，用于教学演示与 AI 能力验证。

- **技术栈**：原生 HTML / CSS / JS 单文件页面 · 零依赖 Node 服务 · 本机 MySQL 8.0
- **无构建、无 npm、无框架**：双击 bat 就能跑，整个文件夹拷走即可用
- **七个 AI 场景**：导购 / 客服 / 测肤 / 找同款 / 育儿行为解读 / 内容写作 / 审批，另加运营小助手

---

## 快速开始

| 操作 | 方法 |
|---|---|
| 启动 | 双击 **`启动应用.bat`**（自动拉起本地服务并打开 `http://127.0.0.1:8787/portal.html`） |
| 关闭 | 双击 **`关闭本地服务.bat`** |
| 首次建库 / 重置演示数据 | 双击 **`初始化全部数据.bat`**（按依赖顺序跑完 33 个脚本，见下） |
| 只重建商品 | 双击 **`重建商品数据.bat`**（223 件，会删掉手工加的商品，有二次确认） |
| 查看数据 | 双击 **`查看数据.bat`** |
| 只看页面 | 直接打开 `portal.html`（file:// 可跑，但数据库相关功能不可用） |

**运行前置**：Node.js 18+、MySQL 8.0（库名 `mama_shop`，字符集 utf8mb4）、Edge 或 Chrome。
**改数据库口令只改一个地方**：`_db-config.bat`。

### 数据库怎么重建

`初始化全部数据.bat` 按固定顺序执行 33 个 SQL。顺序不是随便排的，两处必须遵守：

1. **`init-orders.sql` 必须在 `init-merchant.sql` 之前** —— 演示订单占用 id 100–109，商家那 170 单用自增 id 从 110 起，才不会和演示订单抢同一段 id（否则每次重建都会吃掉 10 张商家订单）。
2. **`init-composition.sql` 必须在 `rebuild-goods.sql` 之后** —— 它是给「已存在的商品」补成分，跑在商品重建之前只能补到 23 条。

33 个脚本全部幂等，**连跑两遍行数不变**（已实测：37 张表、229 商品、178 订单，两轮一致）。

---

## 目录结构

```
portal.html              一体化预览壳：App / 后台 / 并排三模式，双 iframe + postMessage 桥
index.html               App 端：首页 / 分类 / 社区 / 购物车 / 我的 + 七个 AI 场景
admin.html               运营后台：商品、订单、评论、售后、用户、活动、社区、
                         知识库、客服、审批流、报销标准、数据统计、系统设置
proxy.js                 本地服务：静态托管 + /db/* 数据接口 + /v1/chat/completions 大模型转发
activity.html            独立活动中心页（App 内跳转用）

init-*.sql               建表 + 种子数据（按模块拆分，可重复执行）
upgrade-*.sql            增量升级脚本（补列 / 补数据）
rebuild-goods.sql        223 件商品的一次性重建脚本
view-data.sql            数据速览查询

初始化全部数据.bat        一键从空库建到可用演示态：按依赖顺序跑 33 个 SQL，幂等
_db-config.bat            MySQL 路径 / 地址 / 口令的唯一出处，其它 bat 都调它
重建商品数据.bat / 查看数据.bat    单点操作：只重建 223 件商品 / 数据速览
启动应用.bat / 启动本地代理.bat / 关闭本地服务.bat / 启动本地代理.vbs

> bat 正文必须保持纯 ASCII：cmd.exe 用控制台代码页（中文系统是 GBK）读 .bat，
> 正文里的中文会被错误解码并吞掉后面的字符。中文只出现在文件名里。

tests/smoke.js           冒烟测试：无头 Edge 打开三个页面，检查 JS 异常与关键 DOM
assets/goods/            11 张品类配图
uploads/                 用户上传（商品图 / 社区封面），数据库按相对路径引用
writing-skills/          两份写作技能样例（skill.md 格式）
.workbuddy/memory/       逐日开发日志：需求 → 改动 → 验证 → 遗留问题
贝优芽_AI能力产品需求文档_V1.0.docx    AI 能力产品需求文档（目标态与验收清单）
贝优芽项目全景.xmind      项目全景脑图
```

---

## 架构

```
浏览器 ──► portal.html（iframe 外壳，__mama postMessage 桥）
             ├── index.html   App 端
             └── admin.html   运营后台
                     │
                     ▼  fetch /db/*、/v1/chat/completions
             proxy.js（127.0.0.1:8787，零依赖）
                     ├── 静态托管（页面与接口同源，规避 CORS/CSP）
                     ├── execFile(mysql.exe) ──► MySQL mama_shop
                     └── 转发 ──► DeepSeek / 阿里云百炼
```

三条横向链路，改动最需谨慎：

1. **数据访问层**（`proxy.js` 的 `runSql` / `sqlStr` / `sqlNum`）：每条查询 fork 一次 `mysql.exe`，SQL 字符串拼接，跨语句无事务。
2. **AI 条件解析层**（`index.html` 的 `ai*` 函数群）：意图路由、预算/排序/阈值解析、知识库证据注入、JSON 契约解析与兜底。
3. **跨 iframe 消息层**（`portal.html`）：`llm:sync` / `ai:sync` / `ai:live` / `goods:changed` 等十余种消息，两端字段必须一致。

---

## 测试

```bash
# 先启动本地服务（双击「启动应用.bat」），再执行：
node tests/smoke.js
```

无头浏览器实测 App / 后台 / 门户三页，输出探针数值与 JS 异常，异常时退出码为 1。零依赖（只用 Node 内置模块）。

---

## 已知问题（清理时确认，尚未全修）

- **`/db/*` 接口无鉴权**：本地服务不校验身份，`/db/employee` 会返回员工登录口令明文。（已加 Host/Origin 闸门，见下，但同源页面本身仍无需登录即可调全部接口）
- **API Key 会下发到浏览器**：`/db/ai/model/key` 把密钥明文返回前端，再由前端放进 `Authorization` 头。（第 2 档待做：改成代理端注入，前端永不接触密钥）
- **MySQL 口令硬编码**：`m240511` 出现在多个 bat、前端默认值与 SQL 脚本中（故本仓库为**私有**）。
- **建表来源不唯一**：`init-*.sql` / `upgrade-*.sql` / `proxy.js` 内置自动迁移三处都可能建表。
- **三张遗留表**：`t_kb_service`、`t_rule_config`、`t_schema_migration` 已无代码使用。

### 安全边界（已收紧的部分）

`proxy.js` 入口加了 Host / Origin 闸门，替代原来的 `Access-Control-Allow-Origin: *`：

| 请求来源 | 结果 |
|---|---|
| 本机同源页面（`http://127.0.0.1:8787`、`localhost`） | 放行，回显该 Origin |
| 其它任何网站的跨域请求（含预检） | **403**，不再能跨站读走 API Key |
| Host 头不是回环地址（DNS rebinding） | **403** |
| 不带 Origin（curl / 本地脚本 / 冒烟测试） | 放行 |
| `Origin: null`（file:// 双击打开） | 只放行静态资源，`/db/*` 与 `/upload/*` 仍 403 |

实测 9 个用例全过，且三个页面 0 条 JS 异常、商品与活动仍正常读库。

> 更完整的改造清单见 `贝优芽_AI能力产品需求文档_V1.0.docx` 的「附录 A：工程现状与 PRD 条款对照」。
