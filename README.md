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
| 只看页面 | 直接打开 `portal.html`（file:// 可跑，但数据库相关功能不可用） |

**运行前置**：Node.js 18+、MySQL 8.0（库名 `mama_shop`，字符集 utf8mb4）、Edge 或 Chrome。

首次建库：依次执行 `init-db.sql`，再按需双击各「初始化 / 升级」bat。商品全量数据用 **`重建商品数据.bat`**（223 件，含品牌、标签、品类图）。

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

初始化*.bat / 升级*.bat    双击执行对应 SQL（已处理 utf8mb4 与 mysql.exe 路径）
启动应用.bat / 启动本地代理.bat / 关闭本地服务.bat / 启动本地代理.vbs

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

## 已知问题（清理时确认，尚未修）

- **`/db/*` 接口无鉴权**：本地服务不校验身份，`/db/employee` 会返回员工登录口令明文。
- **API Key 会下发到浏览器**：`/db/ai/model/key` 把密钥明文返回前端，再由前端放进 `Authorization` 头。
- **MySQL 口令硬编码**：`m240511` 出现在多个 bat、前端默认值与 SQL 脚本中（故本仓库为**私有**）。
- **建表来源不唯一**：`init-*.sql` / `upgrade-*.sql` / `proxy.js` 内置自动迁移三处都可能建表。
- **三张遗留表**：`t_kb_service`、`t_rule_config`、`t_schema_migration` 已无代码使用。

> 更完整的改造清单见 `贝优芽_AI能力产品需求文档_V1.0.docx` 的「附录 A：工程现状与 PRD 条款对照」。
