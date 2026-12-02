# Electron 单机化 + SQLite 可行性评估

> 分支：`electron`（基于 `main@b51bbf6`）
> 评估日期：2026-12-01（同日决策更新：不做付费签名、数据目录进系统设置、备份最小化、本期补代理设置页）
> 关联方案：[Electron 单机化（Windows 10+ / Linux）+ SQLite 改造方案](./electron-单机化改造方案.md)
> 结论先行：**可行，建议采用「Electron 45 + 内置 `node:sqlite`」；不要为 SQLite 在安装包里携带 Prisma 原生引擎。**

---

## 1. 结论

| 问题 | 结论 | 依据 |
| --- | --- | --- |
| Electron 单机化 | **可行** | 服务端是标准 Node `http` 服务，前端全部走同源 `/api/*` + SSE，保留回环 HTTP 即可零改动复用 `web/` |
| Windows 10+ | **可行** | Electron 官方支持 Windows 10 及以上 x64；NSIS 可做 per-user 安装、无需管理员；只监听 `127.0.0.1` 不触发入站防火墙规则 |
| Linux | **可行** | Electron 官方提供 Linux x64；已确认只出 `deb` + `tar.gz`；需处理 Ubuntu 24.04 的 user namespace 限制、`chrome-sandbox` 权限与中文字体 |
| 数据库切 SQLite | **可行** | 全量 Schema 只改 2 个 `String[]` + 去掉 `@db.*` 即可在 Prisma 6.19.3 下 validate/push；21 张表、441 行 baseline SQL 可在 6ms 内建库 |
| 运行库选型 | **建议 `node:sqlite`** | Electron 45 内置 Node 24.22 + SQLite 3.53；零原生模块、零 OpenSSL 依赖、可单文件打包；Prisma 引擎 17.5MB 且 Linux 依赖 `libssl.so.3` |

### 1.1 三个改变原计划的发现

1. **数据库当前不是主流程必需。**
   服务端只有「写库」，没有任何「读库」业务查询；除模型配置外，读不到 DB 也不影响主流程。
   本机 `.env` 没有 `DATABASE_URL`，`pnpm test` 的 94 项测试、`tsc --noEmit` 均通过。
   写库调用全部被 `try/catch` 包住（`server/index.ts:216-234, 659-702, 776-820`），失败只打日志。
2. **Prisma 6.19.3 对 SQLite 的支持比原计划假设好。**
   `enum`、`Json`、`Decimal`、`BigInt` 都能通过 `prisma validate`、`db push` 并正常读写；
   真正不支持的只有**标量数组**（`String[]`）和 **`@db.*` 原生类型**。原计划“enum 全部改 String、Decimal 改微美元整数”的判断不成立。
3. **Prisma 原生引擎不适合“单机分发优先”的场景。**
   引擎单文件 17.5MB，`NEEDED` 依赖 `libssl.so.3` / `libcrypto.so.3`；
   在 Ubuntu 20.04、CentOS 7 一类只带 OpenSSL 1.1 的机器上无法加载。
   对比：Electron 内置 `node:sqlite` 不增加任何二进制，也不受 glibc/OpenSSL 影响。

---

## 2. 验证环境与方法

| 项目 | 值 |
| --- | --- |
| 仓库 | `ec-listing-foundry`，`electron@b51bbf6` |
| 运行环境 | 容器内**没有独立 Node**，使用 Electron 44.7.0 的 `ELECTRON_RUN_AS_NODE=1` 作为 Node 运行时 |
| Node / ABI | Node 24.21.0，`modules=149`，`napi=10` |
| SQLite | Node 内置 SQLite 3.53.4 |
| Prisma | 6.19.3（仓库锁定版本） |
| 前端 | `web/app.js` 4448 行，`fetch('/api/*')` + `EventSource` |
| 测试基线 | `tsc --noEmit` 0 错误；`tsx --test tests/*.test.ts` 94/94 通过 |

> 说明：验证环境用 Electron 的 Node 模式代替独立 Node，只能证明 **Node-API / 纯 JS 层**可用，不能替代真实 Electron 窗口与安装包冒烟。真实 GUI 与安装包验证放在 P0（见方案 §15）。

---

## 3. SQLite 能力实测

### 3.1 转换方式

把 `prisma/schema.prisma` 复制到临时目录，只做三处修改：

```diff
- provider = "postgresql"
+ provider = "sqlite"
- cost Decimal? @db.Decimal(12, 4)
+ cost Decimal?
- evidenceIds String[] @default([])
+ evidenceIds String  @default("[]")
- platformKeys String[] @default([])
+ platformKeys String  @default("[]")
```

其余 enum、Json、BigInt、索引、外键、`@@map` 全部保留。

### 3.2 结果

| 验证项 | 结果 | 证据 / 说明 |
| --- | --- | --- |
| `prisma validate` | ✅ | `The schema at schema.prisma is valid` |
| `prisma db push` | ✅ | 21 张表，113ms |
| `prisma migrate diff --from-empty ... --script` | ✅ 441 行 | 纯 SQL，可直接作为 SQLite baseline |
| enum | ✅ | 落库为 `TEXT`，默认值写成 `'A'`；无 `CHECK` 约束，非法值由 Prisma Client 拒绝 |
| `Json` | ✅ | 建表为 `JSONB`（SQLite 实际按 TEXT 亲和性存储），读写正常 |
| `Json` 路径过滤 | ⚠️ 受限 | `where: { json: { path: ['a'], equals: 1 } }` 在 SQLite 下报参数类型错误；当前业务没有 JSON 查询，不要新增 |
| `Decimal` | ✅ | 建表为 `DECIMAL`，`12.3456` 往返一致；超过 2^53 或高精度会按 REAL 丢精度，成本类 4 位小数安全 |
| `BigInt` | ✅ | 建表为 `BIGINT`，`9007199254740993n` 往返一致；`JSON.stringify` 不支持 BigInt，当前未序列化该字段 |
| `String[]` | ❌ | `Field "tags" ... can't be a list`（P1012），必须改 TEXT JSON |
| `@db.Decimal(12,4)` | ❌ | `Native type Decimal is not supported for sqlite connector`，必须删 `@db.*` |
| 外键 / 级联 | ✅ | 建表保留 `ON DELETE CASCADE/SET NULL`；连接默认 `foreign_keys=1` |
| 索引 / 唯一键 | ✅ | 28 个索引正常生成 |

### 3.3 Prisma 连接默认 PRAGMA（实测）

| PRAGMA | 默认值 | 结论 |
| --- | --- | --- |
| `journal_mode` | `delete` | 需要显式改 `WAL` |
| `foreign_keys` | `1` | Prisma 已开启，不要假设默认关闭 |
| `busy_timeout` | `5000` | 单实例够用 |
| `synchronous` | `2` (FULL) | 可接受；若追求吞吐可在 WAL 下改 NORMAL |

注意：`prisma.$executeRawUnsafe('PRAGMA journal_mode=WAL')` 会报 “Execute returned results, which is not allowed in SQLite”，因为该 PRAGMA 返回一行。需要用 `$queryRawUnsafe`，或改用 `node:sqlite` 的 `db.exec()`（实测可直接设置）。

### 3.4 `node:sqlite` 实测（Electron 44.7 / Node 24.21）

| 能力 | 结果 |
| --- | --- |
| `require('node:sqlite')` | ✅ `DatabaseSync / StatementSync / Session / constants / backup` |
| 执行 441 行 baseline | ✅ 21 张表，6ms |
| `PRAGMA journal_mode=WAL` | ✅ 返回 `wal` |
| `PRAGMA foreign_keys=ON` | ✅ 外键违规被拒绝（`FOREIGN KEY constraint failed`） |
| JSON1 | ✅ `json_extract(evidenceIds,'$[0]')` 正常 |
| `INSERT ... RETURNING` | ✅ |
| `VACUUM INTO` 备份 | ✅ 生成可读副本 |
| 事务 | ✅ `BEGIN/COMMIT` 包裹多语句正常 |

> `node:sqlite` 自 Node 22.13 / 23.4 起不再需要 `--experimental-sqlite` 标志（[Node 文档](https://nodejs.org/api/sqlite.html)），但仍是实验性 API（Node 24 为 Stability 1.1，Node 25.7 起为 Release Candidate）。API 已覆盖本项目全部需求；升级 Electron 时把它列入回归项即可。
> 本次实测用的是 Electron 44.7（Node 24.21），方案目标 Electron 45.5（Node 24.22）；两者同属 Node 24 线，P0 门禁需在 45.5 上再确认一次。

---

## 4. 代码事实核查（改造依据）

| 事实 | 位置 | 对方案的影响 |
| --- | --- | --- |
| 服务端是 `tsx server/index.ts`，Node 内置 `http`，监听 `0.0.0.0:4173` | `server/index.ts:1205` | Electron 内改为 `127.0.0.1:<持久端口>`（前端 localStorage 依赖稳定 origin），需把 `listen` 从模块顶层移到 `startServer()` |
| 静态目录、上传、任务、日志全部按 `process.cwd()` 拼 | `server/index.ts:67-70` | `cwd` 在安装目录可能只读，必须改为运行时路径 |
| 重启依赖 `spawn(process.execPath, process.execArgv, ...)` | `server/index.ts:77-93` | 打包后 `execArgv` 是 tsx 参数，必须改为 `app.relaunch()` |
| 数据目录写死在 5 个文件 | `src/lib/data/catalog.ts:27`、`billing/rate.ts:17`、`billing/usage.ts:20`、`config/model-config.ts:21-22` | 统一收口到 `src/lib/runtime/paths.ts` |
| 品类包已支持 `ECOM_DATA_DIR` 覆盖 | `src/lib/data/catalog.ts:139` | 仅 CLI/dev 兼容；桌面版显式传 `assetsRoot`，不要求用户改环境变量 |
| Prisma 使用面：`persist.ts`（400 行）+ `model-config.ts` 两处 `appConfig` + `seed.ts` | `src/lib/db/persist.ts`、`model-config.ts:340,408`、`prisma/seed.ts` | 替换面小；`seed.ts` 在桌面版可退役 |
| 服务端没有任何 DB 读取 | `grep 'prisma.' server/index.ts` 无结果 | SQLite 是“历史记录/配置”能力，不是主流程依赖 |
| 业务代码没有写 `Decimal` / `BigInt` 字段 | `persist.ts` 未使用 `cost*` / `seed` | 不必为精度大改业务；字段保留即可 |
| 模型配置按 `DATABASE_URL` 是否存在决定存 DB 还是本地文件 | `model-config.ts:340,408` | 桌面版应改为“DB 可用即用 DB”，不要继续把 `DATABASE_URL` 当开关 |
| 前端全部相对路径 + SSE，无前端框架/CDN | `web/app.js`（`/api/*`、`EventSource`、`a[download]`） | 保留同源 HTTP 即可零改动 |
| 帮助页加载 GitHub 头像 | `web/help.html:82` | 离线时头像裂图，已有 `onerror` 移除；不影响主流程 |
| `ECOM_ENV=production` 才禁用 Mock 生图 | `src/lib/ai/router.ts:9-10,35-36`；前端 `isProductionMode()` 在 `web/app.js:1322` | 桌面主进程必须默认注入 `ECOM_ENV=production`，否则无密钥时会出现 Mock 假图 |
| `data/uploads` 311MB / 121 个文件，`data/jobs` 80KB | `du -sh data/*` | 安装包只带 `category-packs/templates/platform-rules/schemas/manifest.json`，绝不能整目录打包 |
| Prisma 引擎 17.5MB，依赖 OpenSSL 3 | `libquery_engine-debian-openssl-3.0.x.so.node`，`readelf -d` | 走 Prisma 方案时 Linux 兼容面收窄；`node:sqlite` 无此问题 |

---

## 5. 数据库访问层方案对比

| 方案 | 运行时 | 体积/依赖 | 代码改动 | 风险 | 结论 |
| --- | --- | --- | --- | --- | --- |
| **A. Prisma + `@prisma/adapter-better-sqlite3`** | Prisma Client（Rust-free） + better-sqlite3 | better-sqlite3 原生模块（社区报告约 27MB），需按 Electron ABI 重建；6.19.3 适配器要求 `better-sqlite3 ^11.9` | 小 | 原生模块 ABI、Windows 编译工具链、Linux prebuild 覆盖 | ❌ 不推荐 |
| **B. Prisma + 原生查询引擎** | 现有 `PrismaClient` 不变 | 每平台 17.5MB 引擎；Linux 需 `libssl.so.3/libcrypto.so.3`；需 `asarUnpack` + 引擎路径处理 | 最小（只改 schema/URL） | 打包路径、pnpm 符号链接、老 Linux 发行版 | ⚠️ 备选 |
| **C. `node:sqlite` + 薄 repository** | Electron 内置 SQLite | 0MB 额外依赖；无原生模块、无 OpenSSL 依赖 | 重写 `persist.ts`（400 行）+ `seed.ts` 退役，新增 `db/` 约 500 行 | `node:sqlite` 实验状态；手写 SQL 的维护成本 | ✅ **推荐** |

### 5.1 为什么推荐 C

1. **代码可打包成单文件**：esbuild 可以把 server + zod 打成一个 `main.cjs`，安装包内没有 `node_modules`，也没有 `.node` 需要 `asarUnpack`。
2. **跨平台一致**：Windows / Linux 都不需要编译工具链，CI 只做打包，不做 native rebuild。
3. **DB 使用面窄且是旁路**：只有写历史记录和读写模型配置，重写风险可控；业务主流程不依赖 DB 成功。
4. **避免 Prisma 与 Electron 的长期耦合**：Prisma 7/8 已转向 driver adapter + Rust-free，6.19 的原生引擎路线后续还要再迁一次。

### 5.2 什么情况下退回 B

- P0 门禁发现目标 Electron 版本没有 `node:sqlite`，或 `node:sqlite` 在打包后不可用；
- 团队不接受手写 SQL 的维护成本。

退回 B 时必须补齐：`binaryTargets` 按平台生成、引擎 `asarUnpack`、`PRISMA_QUERY_ENGINE_LIBRARY` 兜底、Ubuntu 20.04/CentOS 7 不支持 OpenSSL 3 的说明。

---

## 6. 平台可行性

### 6.1 Windows 10+

| 事项 | 结论 |
| --- | --- |
| 运行版本 | Electron 45.x 官方支持 Windows 10 及以上 x64（[Electron README](https://github.com/electron/electron/blob/main/README.md#platform-support)） |
| 安装方式 | electron-builder NSIS，`perMachine:false`，装到 `%LOCALAPPDATA%\Programs\ListingFoundry`，无需管理员 |
| 数据目录 | 默认 `%LOCALAPPDATA%\ListingFoundry\data`（不用 Roaming，避免 311MB 上传图被漫游配置同步）；用户可在系统设置改到其它本地盘，支持迁移与回滚，不需要改环境变量 |
| 网络 | 只监听 `127.0.0.1` 持久端口；不需要入站防火墙规则 |
| 签名 | **本期不做**（证书/云签名服务需付费）；发布未签名包 + `SHA256SUMS`，文档说明 SmartScreen 提示 |
| 中文用户名 | Node/Electron 对 UTF-8 路径无问题；需在中文用户名 + 中文商品名下实测导出 ZIP |
| 杀软 | 未签名可能触发 SmartScreen/误报；不自动改系统设置，文档说明“更多信息 → 仍要运行” |

### 6.2 Linux

| 事项 | 结论 |
| --- | --- |
| 发行版基线 | 建议 Ubuntu 22.04 / 24.04、Debian 12 x64；Electron 官方只保证仍在支持期内的发行版 |
| 包格式 | 已确认只出 `deb`（系统集成，安装需 root）+ `tar.gz`（免安装，解压即用、不需要 sudo）；不做 AppImage |
| deb | 安装到 `/opt/ListingFoundry`；卸载保留用户数据；依赖由 electron-builder 生成（GTK3/NSS/ALSA/GBM 等） |
| tar.gz | 解压到用户目录直接运行；`chrome-sandbox` 无 setuid，受限发行版可能需要 `--no-sandbox` |
| Ubuntu 24.04 沙箱 | 默认限制非特权 user namespace；deb 打包需把 `chrome-sandbox` 设为 `root:root 4755`；tar.gz 提供 `--no-sandbox` 文档兜底（仅信任环境） |
| 中文字体 | 最小化安装的 Linux 可能没有 CJK 字体，界面/预览会出方框；文档要求安装 `fonts-noto-cjk`，或在安装包内附带子集字体 |
| 动态库 | 走 `node:sqlite` 时无 OpenSSL 依赖；走 Prisma 引擎时需要 OpenSSL 3 |
| 数据目录 | 默认 `$XDG_DATA_HOME/ListingFoundry/data`（默认 `~/.local/share/ListingFoundry/data`），权限 `0700/0600`；可在系统设置迁移到其它本地盘 |
| 显示 | X11 / Wayland 都可；Wayland 下 `--ozone-platform-hint=auto` 可作兜底 |

---

## 7. 残余风险与未验证项

| 项 | 状态 | 处理 |
| --- | --- | --- |
| 真实 Electron 窗口 + 打包后 `node:sqlite` | 未验证 | P0 门禁：最小 Electron 工程打包后跑 `SELECT 1` 与建库 |
| electron-builder 安装包 | 未验证 | P0/P3 在 Win10 22H2、Win11、Ubuntu 22.04/24.04 各装一次 |
| `node:sqlite` API 稳定性 | 实验状态 | 锁定 Electron 版本；升级时跑 DB 回归；必要时退回 B |
| Ubuntu 24.04 tar.gz 沙箱 | 未验证 | P5 在 Ubuntu 24.04 用 deb 与 tar.gz 各启动一次；tar.gz 失败时验证 `--no-sandbox` |
| Linux 中文字体 | 未验证 | P5 在最小化 Ubuntu 容器里检查界面与 SVG 预览 |
| Windows 未签名分发 | 明确范围 | 发布 `SHA256SUMS`；干净机记录 SmartScreen 实际提示；不承诺零拦截 |
| 数据目录迁移 | 未验证 | P3 测 move/fresh、失败回滚、中断重跑、目标盘拔出 |
| 备份范围 | 已知 | 首期只备 DB（清空 `app_configs`）+ jobs + billing；uploads/config/logs 视为可丢弃，恢复后重新配置/上传 |
| Prisma 备选方案 | 未验证 | 只做纸面备选，不在 P0 投入 |
| 现有 PostgreSQL 历史数据 | 不迁移 | 桌面版从空库开始；如需历史，按 §14 的导出/导入方案另行评估 |
| 网络代理 | 现有能力只支持环境变量 `ECOM_IMAGE_PROXY` / `ECOM_LLM_PROXY` | **本期补系统设置页**（直连/手动 HTTP(S)），保存后注入同一组变量；不支持 SOCKS5/PAC |

---

## 8. 结论与下一步

**Go。** 建议按 P0 门禁先花 0.5 人日验证“Electron 打包后 `node:sqlite` 可用 + 能起现有服务 + 能加载现有页面”，通过后进入路径抽象与 SQLite 重写。

2026-12-01 已确认：`node:sqlite`；Linux 只出 `deb` + `tar.gz`；数据目录默认 `LOCALAPPDATA`/`XDG_DATA_HOME`，可在系统设置中迁移；**不做付费代码签名**；首期备份为 DB（清空 `app_configs`）+ jobs + billing；**本期补网络代理设置页**。按此范围约 **9.5 人日 + 15% 缓冲 ≈ 11 人日**（不含未来签名/证书周期）。

若 P0 失败：

1. 先确认是否只是打包配置问题（`node:sqlite` 被 external / 被 polyfill）；
2. 仍失败则退回方案 B（Prisma 原生引擎），并按 §5.2 补齐平台引擎与 OpenSSL 说明；
3. 不回退到 PostgreSQL，也不引入 Docker。
