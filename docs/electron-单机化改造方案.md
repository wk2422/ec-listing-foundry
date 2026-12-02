# Electron 单机化（Windows 10+ / Linux）+ SQLite 改造方案

> 分支：`electron`（基于 `main@b51bbf6`）
> 版本：v2.2 · 2026-12-01
> 可行性依据：[Electron + SQLite 可行性评估](./electron-sqlite-可行性评估.md)
> 状态：决策已确认（D1/D5/D6/D8/D9/D10）；P0 门禁通过后进入编码
> 本版变更：不做付费代码签名；数据目录改到「系统设置」；备份只保留可重建数据（DB/jobs/billing）；本期补网络代理设置页；工期 9.5 人日 + 15% 缓冲 ≈ 11 人日
> 适用范围：仅 `electron` 分支；`main` 继续维护 PostgreSQL + 本地 Node 服务形态
>
> 2026-12-02 更新：用户导出备份已改为整库 `.lfbak`（AES-256-GCM + HMAC-SHA256），包含 uploads、metrics 与模型/网络配置快照，恢复前先验签。本文档中“备份不含 uploads/config”的旧描述以 §6.6 顶部说明、README 与 `docs/开发规范.md` 为准。

---

## 1. 目标与验收口径

### 1.1 产品目标

1. 交付 **Windows 10 22H2+ / Windows 11 x64** 与 **Linux x64** 的单机安装包；Windows 走 per-user 安装，不需要管理员权限；Linux 的 `tar.gz` 解压即用、不需要 sudo，`deb` 走系统包管理，安装时需要 root（deb 的标准行为）。
2. 不依赖 Node.js、Python、Docker、外部数据库；安装后双击即用。
3. 界面继续使用现有 `web/`（4448 行，零重写），技术形态是「Electron 主进程 + 回环 HTTP 服务 + 浏览器窗口」。
4. 数据库从 PostgreSQL 切到 **本地 SQLite 单文件**；数据库、上传图、任务记录、账单、模型密钥、日志全部落在用户数据目录，且数据目录位置可以在**系统设置**中更改并迁移（§5.3）。
5. 商品识别 / 卖点 / 策略 / 提示词 / 生图仍走现有 `IMAGE_*` / `LLM_*` 适配层；AI 失败必须明确提示，不静默兜底（遵守 `AGENTS.md` 第 6 条）。
6. 网络代理在**系统设置**中配置，作用于文本、生图、汇率请求；不要求用户修改系统环境变量。
7. 卸载不删除用户数据；重装可继续使用原数据。

### 1.2 技术目标

| 目标 | 口径 |
| --- | --- |
| 运行形态 | Electron main 内启动 `http` 服务；`BrowserWindow` 加载 `http://127.0.0.1:<持久端口>/` |
| 数据库 | `<dataRoot>/db/listingfoundry.db`，SQLite 3.5x，WAL，外键开启 |
| 运行库 | **`node:sqlite`**（Electron 内置 Node 24），不携带 Prisma 引擎、不引入原生模块 |
| 资源 | 品类包 / 模板 / 平台规则只读，随安装包分发；上传图 / 任务 / 账单可写 |
| 打包 | electron-builder：Windows NSIS（per-user）+ Linux deb / tar.gz |
| 体积 | Windows 安装包目标 < 120MB；Linux tar.gz 目标 < 130MB |
| 安全 | `contextIsolation` + `sandbox` + `nodeIntegration:false`；仅回环监听；一次性 token；密钥不进日志 |
| 离线 | 除 AI 调用外均可离线；无网络时首屏不阻塞、汇率秒级返回默认值 |
| 网络代理 | 系统设置内配置 HTTP/HTTPS 代理（直连/手动）；作用于文本、生图、汇率请求；不支持 SOCKS5/PAC |

### 1.3 非目标（本期不做）

- macOS 打包；自动更新（`electron-updater`）；崩溃上报；多用户 / 局域网共享。
- **Windows Authenticode 代码签名与证书采购**：证书/云签名服务需付费，本期不做；发布未签名包 + `SHA256SUMS`，文档说明 SmartScreen 提示（§9.7）。
- 把 `uploads/`、`config/`、`logs/` 纳入备份：这三类视为可丢弃/可重建，恢复后重新上传、重新配置即可（§6.6）。
- 把 `web/` 改成 IPC 直连（收益低、风险高，见 §4.4）。
- 迁移旧 PostgreSQL 历史数据（提供导出/导入路径，不作为验收项，见 §14）。
- 托盘常驻、开机自启、系统级文件关联、多语言界面。

---

## 2. 决策摘要（2026-12-01 已确认）

| 编号 | 决策 | 选择 | 理由 |
| --- | --- | --- | --- |
| D1 | 运行时数据库 | **`node:sqlite` + 薄 repository** | 零原生依赖、可单文件打包；Prisma 引擎 17.5MB 且 Linux 依赖 OpenSSL 3 |
| D2 | Prisma 的定位 | **仅开发期**：`schema.prisma` 作为数据模型，`prisma migrate diff` 生成 SQLite baseline；运行时删除 `@prisma/client` | 保留建模能力，去掉打包负担 |
| D3 | 前端形态 | 保持同源 HTTP + SSE，不重写 `web/` | 全部 `fetch('/api/*')`、`EventSource`、`a[download]` 零改动 |
| D4 | 监听地址 | `127.0.0.1:<持久端口>`（默认 47831，冲突时顺延并写回）+ 一次性 token | 前端 `localStorage` 以 origin（含端口）为作用域，随机端口会丢设置；固定回环端口 + token 仍能防本机其它程序盗用 |
| D5 | 数据目录 | 默认 Windows `%LOCALAPPDATA%\ListingFoundry\data`；Linux `$XDG_DATA_HOME/ListingFoundry/data`；**支持用户在设置中更改并迁移**（§5.3） | 避免 311MB 上传图进入 Roaming/漫游配置；同时满足换盘/大容量磁盘需求 |
| D6 | 打包目标 | Windows NSIS x64；Linux **deb + tar.gz**（不做 AppImage） | 覆盖系统集成与免安装两种场景；避开 AppImage 的 FUSE 与 Ubuntu 24.04 沙箱问题 |
| D7 | 原生模块 | **零原生模块**（不装 better-sqlite3，不跑 `electron-rebuild`） | 降低 CI/ABI/杀软风险 |
| D8 | 更新与签名 | **本期不做 Windows 代码签名**（证书/云签名服务需付费）；不做自动更新 | 不投入证书成本；发布未签名包 + `SHA256SUMS`，文档明确 SmartScreen 可能提示；后续有预算再评估 |
| D9 | 备份策略 | 只备份 **DB（清空 `app_configs`）+ jobs + billing**；uploads/config/logs 视为可丢弃/可重建 | 恢复后系统能稳定启动并重新配置；避免数百 MB 源图、密钥材料与跨机不可解密的配置 |
| D10 | 网络代理 | 系统设置页配置 **HTTP/HTTPS 代理**（直连/手动）；不支持 SOCKS5/PAC | 不要求用户改环境变量；文本、生图、汇率请求共用同一配置 |

> 若 D1 在 P0 门禁失败，退回「Prisma 原生引擎」备选方案（§6.8），其余决策不变。

---

## 3. 现状盘点（改造依据，均已在可行性评估中核实）

| 现状 | 位置 | 对 Electron 的影响 |
| --- | --- | --- |
| 运行方式 `tsx server/index.ts`，Node 内置 `http` | `package.json:10-11`、`server/index.ts:1205` | 生产不能依赖 tsx/node_modules；需编译为 CJS 并由主进程 `startServer()` 调用 |
| 静态、上传、任务、日志目录全部基于 `process.cwd()` | `server/index.ts:67-70` | 打包后 `cwd` 可能是只读安装目录，必须改为运行时路径 |
| 监听 `0.0.0.0:4173` | `server/index.ts:1205` | 改为回环持久端口；`listen` 从模块顶层移入 `startServer()` |
| 重启靠 `spawn(process.execPath, process.execArgv, ...)` | `server/index.ts:77-93` | 打包后 `execArgv` 是 tsx 参数，改为 `app.relaunch(); app.exit(0)` |
| 数据目录写死在 5 个文件 | `src/lib/data/catalog.ts:27`、`billing/rate.ts:17`、`billing/usage.ts:20`、`config/model-config.ts:21-22` | 统一收口到 `src/lib/runtime/paths.ts`；禁止再新增 `process.cwd()` |
| 品类包已支持 `ECOM_DATA_DIR` 覆盖 | `src/lib/data/catalog.ts:139` | 仅 CLI/dev 兼容；桌面版新增显式 `assetsRoot`，不要求用户改环境变量 |
| Prisma 使用面窄：`persist.ts` 400 行 + `model-config.ts` 两处 `appConfig` + `seed.ts` | `src/lib/db/persist.ts`、`model-config.ts:340,408`、`prisma/seed.ts` | 替换面可控；`seed.ts` 在桌面版退役 |
| **服务端没有 DB 读取**；写库失败只记日志 | `server/index.ts:216-234, 659-702, 776-820` | SQLite 是历史/配置能力，不是主流程依赖；失败可提示但不阻断生成 |
| 业务代码未写 `Decimal` / `BigInt` 字段 | `persist.ts` 全量 | 不必为 Decimal 精度大改业务 |
| 模型配置按 `DATABASE_URL` 是否存在决定存 DB 还是本地文件 | `model-config.ts:340,408` | 桌面版改为按「DB 是否可用」判断，不再把 `DATABASE_URL` 当开关 |
| `data/uploads` 311MB / 121 个文件 | `du -sh data/*` | 安装包只带 `category-packs/templates/platform-rules/schemas/manifest.json` |
| 前端同源相对路径 + SSE + `a[download]` | `web/app.js:668,691,3042` | 保留同源 HTTP 即可；下载交给 Electron `will-download` |
| 帮助页加载 GitHub 头像 | `web/help.html:82` | 离线裂图，已有 `onerror` 移除；不影响主流程 |
| `ECOM_ENV=production` 才禁用 Mock | `src/lib/ai/router.ts:9-10,35-36`、`web/app.js:1322` | 打包版必须注入 `ECOM_ENV=production`；`!app.isPackaged` 时允许 `development` 以便 Mock 联调 |
| Python 脚本仅开发期使用 | `scripts/*.py`、`package.json:7-9` | 打包链路不得依赖 Python |

---

## 4. 目标架构

### 4.1 进程模型

```
ListingFoundry(.exe / Linux 可执行文件)
└─ Electron main（electron/main.ts）
   ├─ 单实例锁 app.requestSingleInstanceLock()
   ├─ 解析 appRoot / dataRoot / assetsRoot，处理待执行的数据目录迁移
   ├─ 初始化日志、safeStorage、一次性 runtimeToken、选择持久端口
   ├─ startServer({ webDir, dataRoot, assetsRoot, port, host: '127.0.0.1', token, desktop })
   │    └─ 打开 DB → PRAGMA → 迁移（迁移前备份）→ 恢复任务 → listen
   ├─ BrowserWindow → loadURL(`http://127.0.0.1:${port}/`)
   ├─ session.webRequest 注入 x-app-token
   └─ 菜单：导出备份 / 日志 / 关于 / 退出；数据目录与网络代理在「系统设置」页
```

- 服务端跑在 **main 进程**内：`node:sqlite` 是同步 API，但本项目单次写入都是毫秒级；AI 请求本身是异步 I/O，不阻塞窗口。
- `desktop` 是主进程注入的回调（选择/打开数据目录、重启、读取磁盘信息），服务端不 import `electron`；CLI 不传时相关接口返回 501。
- 不引入 `utilityProcess`：当前收益不足，且 SSE / 静态文件 / DB 同进程更简单。若后续出现长事务阻塞，再把服务迁到 utility process，接口不变。

### 4.2 目录布局

```
安装目录（只读）                            appRoot（固定）
<install>/                                  %LOCALAPPDATA%\ListingFoundry\
  ListingFoundry.exe / listingfoundry          data-location.json   # 系统设置写入的 dataRoot 指针
  resources/                                   state/
    app.asar                                     server.json / window.json
      dist/main.cjs                            profile/             # Electron userData
      web/                                       Local Storage / Cache / GPUCache
    data/                                      data/                # dataRoot（默认，可迁移）
      manifest.json                              db/listingfoundry.db
      category-packs/*.json                      uploads/
      templates/*.json                           jobs/
      platform-rules/*.json                      billing/
      schemas/*.json                             config/
      README.md                                    models.enc / network.enc / secret.bin
      db/migrations/*.sql                        logs/
                                                 backups/
```

| 根 | Windows | Linux | 内容 |
| --- | --- | --- | --- |
| `appRoot` | `%LOCALAPPDATA%\ListingFoundry` | `${XDG_DATA_HOME:-~/.local/share}/ListingFoundry` | 固定引导目录：数据目录指针、Electron profile、端口/窗口状态 |
| `profileRoot` | `<appRoot>\profile` | `<appRoot>/profile` | Electron `userData`：localStorage、Cache；**不随数据目录迁移** |
| `dataRoot` | 默认 `<appRoot>\data`；可在系统设置中改为其它本地盘 | 默认 `<appRoot>/data`；可在系统设置中修改 | DB、上传图、任务、账单、配置、日志、备份 |
| `assetsRoot` | `<install>\resources\data` | `<deb 安装目录>/resources/data` 或 `<tar.gz 解压目录>/resources/data` | 品类包、模板、规则、Schema、manifest |
| dev 模式 | `./data`（同一目录同时充当 `dataRoot` / `assetsRoot`） | 同左 | `pnpm dev` 行为不变 |

> 选择 `LOCALAPPDATA` / `XDG_DATA_HOME` 而不是 Electron 默认 `userData`（Windows 在 Roaming）：上传图可能到数百 MB，不能进入漫游配置。
> **profile 与 data 分开**：`app.setPath('userData', <appRoot>/profile)`。这样即使用户把数据目录换到 D 盘，`localStorage` 中的主题/默认品类/生图范围仍然保留；Chromium 的锁文件与缓存也不会落在移动硬盘上。
> Electron 没有名为 `localAppData` 的 `app.getPath()`；Windows 用 `process.env.LOCALAPPDATA`（缺省回退 `path.join(os.homedir(), 'AppData', 'Local')`），Linux 用 `${XDG_DATA_HOME:-~/.local/share}`。
> **端口必须稳定**：`web/app.js:127,157` 把主题、默认品类、生图范围等设置存 `localStorage`，而 localStorage 的作用域包含端口。随机端口会导致每次启动设置重置。主进程从 `appRoot/state/server.json` 读取上次端口（默认 47831），被占用时在 47831–47840 内顺延并写回；token 仍每次启动重新生成。

### 4.3 启动与退出时序

```
启动
  1. requestSingleInstanceLock() 失败 → 唤醒已有窗口并退出
  2. 解析 appRoot → 读 data-location.json → 默认 `<appRoot>/data` → 得到 dataRoot（§5.3；桌面版不读用户环境变量/命令行）
  3. app.setPath('userData', appRoot/profile)；mkdir -p appRoot/profile appRoot/state
  4. 若存在 relocation.json → 先执行数据目录迁移（§5.3）；失败则回到原目录继续启动
  5. mkdir -p dataRoot 各子目录；写临时文件验证可写；失败 → 原生对话框 + 退出
  6. 读 assetsRoot/manifest.json；缺文件/校验失败 → 提示“安装包损坏”
  7. safeStorage 解密/生成配置密钥 → 注入 ECOM_CONFIG_SECRET
  8. startServer()：打开 DB → PRAGMA(WAL/foreign_keys/busy_timeout) → 迁移
     迁移前 VACUUM INTO backups/db-<ts>.db；失败 → 对话框（打开备份目录/退出），不建空库
     迁移成功后恢复未完成任务 resumeIncompleteJobs，再 listen
  9. 创建窗口、注入 token、loadURL
退出
  1. before-quit：查询运行中任务 → 有则弹确认（退出将中断，下次续跑）
  2. server.close() → DB wal_checkpoint(TRUNCATE) → db.close()
  3. 关闭窗口，退出
```

### 4.4 为什么保留 HTTP，而不是 IPC 直连

`web/app.js` 全部走相对路径 `/api/*`、`EventSource('/api/jobs/:id/events')` 和 `a[download]`。
只要页面由同一个源提供，前端零改动。改成 `file://` + IPC 需要改全部请求、重写 SSE、改下载、处理 CORS 与路径，收益不足以抵消风险。

安全加固不靠改前端，而在 Electron 侧统一做：

- 只监听回环 + 持久端口；
- 主进程生成 32 字节 `runtimeToken`，通过 `session.webRequest.onBeforeSendHeaders` 注入 `x-app-token`；
- 服务端对 `/api/*`、`/uploads/*` 校验 token；缺失返回 403。
- 这样本机其它程序即使猜到端口，也无法调用模型接口或读取用户图片；页面本身零改动。

### 4.5 单实例与重启

- `requestSingleInstanceLock()`：第二次启动只聚焦已有窗口，不新建端口/DB。
- `/api/restart`：桌面版由主进程注入 `restart = () => { app.relaunch(); app.exit(0); }`；CLI 保留现有 `spawn`。
- `deb` 安装的 `process.execPath` 是 `/opt/ListingFoundry/listingfoundry`，`tar.gz` 是解压目录内的可执行文件，两者路径稳定，直接 `app.relaunch()` 即可；不需要 AppImage 的 `APPIMAGE` 特殊处理。
- 数据目录迁移（§5.3）也走 `app.relaunch()`：先写 `relocation.json`，重启后在服务启动前完成复制与校验。
- 前端重启逻辑（`web/app.js:789-830`）轮询 `/api/health` 的 `startedAt`；桌面版 relaunch 后页面会重新加载，旧轮询自然结束，不需要改前端。
- 不在进程内重启 HTTP 服务：模块级缓存（catalog / jobStates）难以干净重置，整应用重启更可靠。

---

## 5. 路径抽象（P1 核心）

### 5.1 唯一出口

新增 `src/lib/runtime/paths.ts`：

```ts
export interface RuntimePaths {
  dataRoot: string;      // 可写根
  assetsRoot: string;    // 只读：品类包/模板/规则/schemas/manifest
  dbFile: string;        // dataRoot/db/listingfoundry.db
  dbDir: string;
  backupsDir: string;
  uploadsDir: string;
  jobsDir: string;
  billingDir: string;
  configDir: string;
  logsDir: string;
  migrationsDir: string; // assetsRoot/db/migrations（随安装包只读）
}

export function configureRuntime(input: {
  dataRoot?: string;
  assetsRoot?: string;
  migrationsDir?: string;
}): RuntimePaths;

export function getRuntimePaths(): RuntimePaths; // 未配置时回退到 dev 默认值
```

规则：

1. `configureRuntime()` 由 `startServer()` 最先调用；Electron 主进程显式传入 `dataRoot` / `assetsRoot`。
2. 未配置时回退：
   - `dataRoot = process.env.ECOM_DATA_DIR ?? path.resolve(process.cwd(), 'data')`
   - `assetsRoot = process.env.ECOM_ASSETS_DIR ?? process.env.ECOM_DATA_DIR ?? path.resolve(process.cwd(), 'data')`
   - 保证现有 `pnpm dev`、`tests/*` 行为不变。
3. 桌面版通过 `startServer({ dataRoot, assetsRoot })` **显式传参**，不设置/不读取用户环境变量；`ECOM_ASSETS_DIR` / `ECOM_DATA_DIR` 只保留给 CLI 与测试。两个参数必须同时传：只传 `dataRoot` 时 `assetsRoot` 会回退到可写目录，导致 catalog 找不到品类包。`ECOM_DATA_DIR` 的旧语义（catalog 目录）由 `ECOM_ASSETS_DIR` 接管，`catalog.ts` 的默认值改为读取运行时路径。
4. **所有路径在调用时解析**，不得在模块顶层把 `process.cwd()` 固化成常量。下面这些常量全部改为函数：
   - `server/index.ts`：`WEB_DIR` / `UPLOADS_DIR` / `JOBS_DIR` / `LOGS_DIR`
   - `src/lib/data/catalog.ts`：`DEFAULT_DATA_DIR`
   - `src/lib/billing/rate.ts`：`RATE_FILE`
   - `src/lib/billing/usage.ts`：`BILLING_DIR`
   - `src/lib/config/model-config.ts`：`CONFIG_FILE` / `SECRET_FILE`
   - 新增 `src/lib/config/network-config.ts`：`NETWORK_FILE`
5. 在 `tests/conventions.test.ts` 增加静态检查：`server/` 与 `src/lib/`（除 `runtime/`、`db/` 外）出现 `process.cwd()` 即失败。
6. 路径拼接只用 `path.join` / `path.resolve`，不要手写分隔符；Windows 反斜杠由 Node 处理。

### 5.2 注入顺序（容易踩坑）

ESM/CJS 的静态 import 会在主进程代码执行前求值。因此：

- `electron/main.ts` **先**计算 `appRoot` / `dataRoot` / `assetsRoot`、`app.setPath('userData', ...)`、准备 `safeStorage` 与 token；
- **再** `await import('../server/app.js')`（动态 import），把 `dataRoot` / `assetsRoot` / `port` / `token` / `desktop` 作为参数传给 `startServer()`；
- 不通过 `ECOM_DATA_DIR` 给桌面版传路径；环境变量只用于 CLI/dev 兼容。
- `model-config.ts` / `network-config.ts` 的配置文件路径必须是函数，不能是模块顶层常量；否则 import 时就固定了旧路径。

### 5.3 数据目录位置可修改

**可以改，而且本期就做。** 默认路径只是初始值，不是硬编码。设计目标：换盘（C 盘满）、放大容量磁盘、企业统一目录、便携使用都不需要重装或手工搬文件。

#### 5.3.1 解析顺序

| 顺序 | 来源 | 是否持久化 | 用途 |
| --- | --- | --- | --- |
| 1 | `<appRoot>/data-location.json` | **是** | 系统设置「数据目录」写入；唯一的用户级入口 |
| 2 | `<appRoot>/data` | 默认 | 首次启动 / 恢复默认位置 |

- 桌面版**不读取** `--data-dir`、`ECOM_DATA_DIR` 或用户环境变量；用户不需要改 `%LOCALAPPDATA%` / `XDG_DATA_HOME`。
- `appRoot`（指针 + Electron profile + 端口/窗口状态）固定在用户目录，体积小；可迁移的是 `dataRoot`（DB/上传图/任务/账单/配置/日志/备份）。
- `ECOM_DATA_DIR` 只作为 CLI/dev 的兼容回退（§5.1），不进入桌面版解析链；主进程解析后通过 `startServer({ dataRoot })` 显式传入。
- 只接受**绝对路径**；相对路径直接报错，不猜 `cwd`。
- 指针文件原子写：先写 `data-location.json.tmp`，`fsync` 后 `rename` 覆盖，避免半截 JSON。
- 指针存在但目标不可用时（移动硬盘拔掉、网络盘离线、目录被删），**不得静默回退默认目录**，否则会新建空库让用户以为数据丢了。弹对话框：
  - `重新选择目录`：native 目录选择；空目录初始化，已有合法数据直接打开，非法则继续提示；确认后原子写指针并重启。
  - `使用默认目录（仅本次）`：不改指针；默认目录有数据则打开，没有则建空库，并在窗口标题/日志显示“当前使用默认目录，指针仍指向原路径”。
  - `退出`。
- 指针 JSON 损坏（截断/非 JSON/缺字段）同样走上述对话框，不自动删除指针。

```json
{
  "version": 1,
  "dataRoot": "D:\\ListingFoundryData",
  "updatedAt": "2026-12-01T12:00:00.000Z"
}
```

#### 5.3.2 修改入口与交互

入口：**系统设置 → 数据目录**（不是 Electron 菜单，也不要求用户改环境变量）。

1. 展示当前路径、是否自定义、所在盘剩余空间；按钮：`打开目录` / `更改位置…` / `恢复默认位置`。占用空间按需计算，避免每次打开设置都扫 300MB 上传目录。
2. 页面调用 `POST /api/system/data-dir/select`，主进程 `dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })` 选择目标。**目标路径只能来自 native dialog**，页面不能提交任意路径字符串。
3. 选择模式（`dialog.showMessageBox`）：
   - **迁移现有数据（推荐）**：复制 DB/上传图/任务/账单/配置/日志/备份到新位置，校验通过后切换；旧目录保留为 `*.old-<时间戳>`，确认无误后可删。
   - **在新位置新建空目录**：只写指针，旧数据原样留在旧路径（仍可用「打开数据目录」找回），新目录从空库开始。
   - 取消。
4. 写入 `appRoot/relocation.json`，`app.relaunch()`；重启后、服务启动前执行迁移。这样不需要在运行中停 HTTP/DB，也不会出现“复制一半时窗口还在写库”。

实现边界：

- 服务端新增 `GET /api/system/data-dir`、`POST /api/system/data-dir/select`、`POST /api/system/data-dir/open`、`POST /api/system/data-dir/reset`，通过 `startServer({ desktop })` 注入的回调调用 `dialog` / `shell.openPath` / `app.relaunch`；仍受一次性 token 保护。
- 保持 `sandbox: true` + 无 preload：页面只发同源 HTTP 请求，不直接拿 Electron API。
- CLI 模式没有 `desktop` 回调，相关接口返回 501；`pnpm dev` 仍可用 `ECOM_DATA_DIR` 指定数据目录。

「恢复默认位置」：默认目录不存在或为空时，按 `move`/`fresh` 流程切回；若默认目录已有数据，则提示“默认位置已有数据，请先改名或选择其它目录”，**不覆盖**。

`relocation.json`：

```json
{
  "version": 1,
  "mode": "move",
  "from": "C:\\Users\\me\\AppData\\Local\\ListingFoundry\\data",
  "to": "D:\\ListingFoundryData",
  "phase": "pending",
  "createdAt": "2026-12-01T12:00:00.000Z"
}
```

`phase` 取值 `pending → copying → verified → switched`，用于崩溃后续跑/回滚。

#### 5.3.3 校验与迁移流程

目标目录校验（任一失败即中止，原目录继续可用）：

- 目标不能位于安装目录、`appRoot/profile`、`assetsRoot` 之内；不能等于 `appRoot`，也不能是 `appRoot` 的祖先目录（避免和 profile/安装文件混在一起）。
- 目标不能是文件系统根（如 `D:\`、`/`）。
- 目标为空目录（或不存在，可创建）；迁移与“新建空目录”都要求空目标。若目标已是合法数据目录，拒绝合并，提示在系统设置中打开该目录或换一个空目录。
- 可写测试：创建并删除 `.lf-write-test`；POSIX 权限 `0700`。
- 剩余空间 ≥ 源数据体积 × 1.15（迁移）或 ≥ 200MB（空目录）。
- Windows 拒绝 UNC（`\\server\share`）；映射网络盘无法可靠识别，检测到写入延迟异常时提示“不支持网络盘”，允许用户返回重选。
- Windows 路径长度 ≤ 180 字符，给 `db/`、`uploads/` 和临时文件留余量。

迁移步骤（`mode=move`）：

1. 打开旧库做 `PRAGMA quick_check`，并 `wal_checkpoint(TRUNCATE)`；失败则提示先修复/从备份恢复，不迁移。
2. 在目标同盘的父目录下建暂存目录 `<to>.lf-incoming-<ts>/`（与 `<to>` 同一文件系统），避免目标半成品被误认为完整数据。
3. 复制清单：`db/`、`uploads/`、`jobs/`、`billing/`、`config/`（含 `network.enc`）、`backups/`；`logs/` 尽力复制，单个日志被占用时跳过、不阻断。
4. 校验：逐文件大小、文件数、总字节数与源一致；DB 副本跑 `PRAGMA integrity_check`；写入 `.listingfoundry-data`（含 schema 版本、迁移时间）。
5. 确认 `<to>` 仍为空；若 `<to>` 已存在则删除该空目录 → `rename(<to>.lf-incoming-<ts>, <to>)`（同盘原子）→ 原子写 `data-location.json` → `phase=switched` → 删除 `relocation.json`。
6. 旧目录改名为 `<name>.old-<ts>`（同盘 rename，秒级）；弹窗告知位置，提供“打开旧目录 / 删除旧目录”。

`mode=fresh`：目标校验通过后直接建 `db/ uploads/ jobs/ billing/ config/ logs/ backups/` 与 `.listingfoundry-data`，原子写指针，不复制旧数据；旧目录保持原样。

失败与中断：

- 任一校验失败：删除暂存目录，**指针不变**，弹窗说明原因，按原目录启动。
- 复制中杀进程/断电：下次启动发现 `relocation.json` 且 `phase != switched`，删除暂存目录后重试；已写入指针但未删 `relocation.json` 时，校验目标通过后直接清状态，不重复复制。
- 迁移期间显示 420×160 无边框进度窗（`electron/relocation.html`），任务栏进度；不启动 HTTP 服务，避免并发写库。

#### 5.3.4 迁移后的影响

| 项 | 行为 |
| --- | --- |
| 界面设置（主题/默认品类/生图范围） | 存在 `appRoot/profile` 的 localStorage，**不迁移也保留** |
| 端口/窗口状态 | 存在 `appRoot/state`，不随 `dataRoot` 移动；避免 origin 变化导致 localStorage 失效 |
| DB / 上传图 / 任务 / 账单 / 模型配置 | 随 `move` 一起迁移；`fresh` 不迁移 |
| API Key | `config/` 随迁移；Windows DPAPI / Linux keyring 绑定当前用户，同机换目录仍可解密 |
| 备份 | 新备份写到新 `dataRoot/backups`；旧备份留在旧目录 |
| 卸载 | 卸载器只删安装目录；自定义 dataRoot 不会被删，文档说明 |
| 便携模式 | 系统设置可指向移动硬盘/U 盘，但**不推荐长期使用**：盘符可能变化，WAL 需要可靠文件锁，FAT32/exFAT/网络盘不支持 |

支持的文件系统：Windows NTFS、Linux ext4/xfs/btrfs。**不支持** FAT32/exFAT、SMB/NFS、OneDrive 等同步盘作为 dataRoot；这些位置可以放“导出备份”，但不能直接跑 SQLite WAL。

#### 5.3.5 权限与边界

- 数据目录是用户级目录，不需要管理员；若用户选了 `C:\Program Files` 等受保护目录，写测试失败并提示换目录。
- 迁移只由主进程执行，单实例锁保证不会两个进程同时搬。
- 任何路径都不得拼进 shell 字符串；只用 `fs` API，避免空格/中文/引号注入。
- `data-location.json` 与 `relocation.json` 只存路径，不含密钥；日志中路径可按需打码（用户名/盘符）。

#### 5.3.6 测试

| 测试 | 覆盖 |
| --- | --- |
| `tests/data-dir-resolve.test.ts` | 两级解析（指针/默认）；相对路径拒绝；JSON 损坏；目标缺失；指针不改默认；桌面版不读环境变量 |
| `tests/data-dir-relocate.test.ts` | 临时目录 `move` 全量复制与校验；`fresh` 不复制；失败指针不变；中断后重跑幂等；旧目录保留 |
| 手工 | 系统设置中改到 D 盘、中文/空格路径、只读目标、U 盘拔出、指针损坏、迁移中强杀进程 |

---

## 6. SQLite 方案（P2 核心）

### 6.1 数据库形态

- 文件：`<dataRoot>/db/listingfoundry.db`；`new DatabaseSync(dbFile)` 直接接收绝对路径，不需要 Prisma 的 `file:` URL，也不存在 Windows 反斜杠转义问题。
- 连接：`new DatabaseSync(dbFile)`，启动时执行：
  ```sql
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  PRAGMA synchronous = NORMAL;
  ```
- 单实例锁保证不会有两个进程同时写库。
- 退出前 `PRAGMA wal_checkpoint(TRUNCATE)`，确保 `-wal` 落盘。
- 数据库文件权限：POSIX `0600`，目录 `0700`；Windows 继承用户 ACL。

### 6.2 Schema 映射（实测结论）

| Prisma 特性 | 处理 | 说明 |
| --- | --- | --- |
| `provider = "postgresql"` | 改 `"sqlite"` | 仅作为建模与 `migrate diff` 输入 |
| 10 个 enum | **保留** | Prisma 6.19.3 实测支持 SQLite，落库为 `TEXT`；无 `CHECK`，由 TypeScript 联合类型 + repository 校验 |
| `Json?`（约 15 处） | **保留** | 建表为 `JSONB`（TEXT 亲和性），repository 用 `JSON.stringify/parse` |
| `String[]`（2 处） | `evidenceIds`、`platformKeys` 改 `String @default("[]")`，存 JSON 文本 | SQLite 不支持标量数组；`db/json.ts` 提供 `encodeList/decodeList` |
| `Decimal @db.Decimal(12,4)`（3 处） | 删除 `@db.*`，保留 `Decimal` | 实测可用；当前业务未写这三个字段。若后续启用成本字段，建议改 `INTEGER` 微美元，避免 REAL 精度问题 |
| `BigInt`（2 处） | 保留 | 实测可用；若未来 API 序列化，转字符串输出 |
| `@@index` / `@@unique` / `@@map` | 原样保留 | 28 个索引正常生成 |
| `onDelete: Cascade/Restrict/SetNull` | 原样保留 | 必须 `PRAGMA foreign_keys=ON` |

> 不要使用 JSON 路径过滤（`where: { json: { path: ... } }`）：SQLite 下语义/参数与 PostgreSQL 不同，当前业务也没有这种查询。

### 6.3 Baseline 迁移

不延续 PostgreSQL 迁移目录（含 `CREATE TYPE` 等 PG 方言），在 `electron` 分支重建：

```bash
# 开发期一次性生成（Prisma 只在这里出现）
DATABASE_URL="file:./dev.db" pnpm prisma migrate diff \
  --from-empty --to-schema-datamodel prisma/schema.prisma --script \
  > data/db/migrations/0001_init_sqlite.sql
```

- 产物：21 张表 + 28 个索引，约 441 行；实测 `node:sqlite` 执行 6ms。
- 迁移文件随安装包放在 `resources/data/db/migrations/*.sql`（只读，`assetsRoot/db/migrations`）。
- SQLite baseline 直接提交到 `data/db/migrations/0001_init_sqlite.sql`，dev 与打包版共用同一份，避免“开发能跑、打包缺文件”。
- `electron` 分支删除 PostgreSQL baseline `prisma/migrations/20261201000000_ai_flow_baseline/`，避免把 PG 方言打进安装包；`prisma/schema.prisma` 仅保留为建模输入。
- 运行时迁移不依赖 Prisma schema engine：

```ts
// src/lib/db/migrate.ts
export function migrate(db: DatabaseSync, dir: string): void {
  db.exec(`CREATE TABLE IF NOT EXISTS _app_migrations (
    id TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  )`);
  const applied = new Set(db.prepare('SELECT id FROM _app_migrations').all().map(r => String(r.id)));
  for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    if (applied.has(file)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(readFileSync(path.join(dir, file), 'utf8'));
      db.prepare('INSERT INTO _app_migrations (id, applied_at) VALUES (?, ?)')
        .run(file, new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw new Error(`数据库迁移失败：${file}：${String(error)}`);
    }
  }
}
```

- 启动顺序：打开 DB → PRAGMA → 迁移 → 校验 catalog → 起服务 → 开窗。
- 迁移失败必须弹原生对话框（打开数据目录 / 打开备份目录 / 退出），**不允许静默建空库**。
- 迁移前备份：`VACUUM INTO '<backups>/db-<时间戳>.db'`，保留最近 5 份；路径中的单引号需转义。

### 6.4 数据访问层

```
src/lib/db/
  driver.ts        # openDatabase / getDb / closeDb / transaction
  migrate.ts       # 迁移执行器
  json.ts          # JSON / list 编解码
  ids.ts           # randomUUID
  time.ts          # ISO 时间
  enums.ts         # TS 联合类型与常量（替代 @prisma/client 的 enum）
  app-config.ts    # app_configs 读写
  persist.ts       # 保持原有导出 API，内部改为 SQL
```

实现要点：

1. `persist.ts` 对外签名保持不变（`persistProduct` / `persistSellingPoints` / `persistSuite` / `persistGenerationJob` / `updateMarketingCopy` / `updatePromptDocs`），`server/index.ts` 只改 import 来源或完全不动。
2. `id` 用 `randomUUID()`；schema 的 `TEXT` 不关心 cuid 格式。
3. `updatedAt` 没有数据库默认值，所有 insert/update 显式写 ISO 时间。
4. `persistSuite` 用 `BEGIN IMMEDIATE ... COMMIT` 包住，避免中途失败留下半套数据；失败抛错，由 server 的 `try/catch` 记录并继续返回业务结果。
5. `persistSellingPoints` / `Plan` 的 `createMany` 改为循环 `prepare().run()`，放在同一事务。
6. `persistGenerationJob` 的 `findFirst` + `create` 改为 prepared statement；Asset/GenerationItem 在同一事务。
7. 列表字段：`encodeList()` 写 `JSON.stringify`，`decodeList()` 读并容错（坏数据返回 `[]`，不抛）。
8. 金额：当前不写；未来用 `INTEGER` 微美元 + `toMicro/fromMicro`。
9. 所有 SQL 只在 `src/lib/db/` 内出现；业务层不写 SQL（与 AI 适配层同等级边界）。

### 6.5 模型与网络配置存储

现状：`DATABASE_URL` 存在就写 `app_configs`，否则写 `data/config/models.enc`；密钥用 AES-256-GCM，密钥来自 `ECOM_CONFIG_SECRET` 或同目录 `.secret`。

桌面版改造：

1. 不再用 `DATABASE_URL` 判断，改为 `isDbAvailable()`。
2. 读取顺序：DB 的 `app_configs` → 本地 `models.enc`（兼容旧数据/DB 损坏回退）→ 环境变量 → 空配置。
3. 保存：DB 成功即完成；DB 失败才写本地 `models.enc`，并在返回的 `storage` 字段里体现（UI 已有 `storage` / `databaseAvailable`）。
4. 密钥：
   - `safeStorage.isEncryptionAvailable()` 为 true **且** `safeStorage.getSelectedStorageBackend() !== 'basic_text'`：用 `safeStorage` 加密 32 字节随机密钥，存 `config/secret.bin`（0600），启动时解密并注入 `ECOM_CONFIG_SECRET`。
   - 不可用（Linux 无 keyring / 仅 basic_text）：回退生成 `config/.secret`（0600），日志与设置页提示“系统密钥环不可用”。
   - 任何情况下都不把明文密钥写入 DB、日志、备份。
5. 备份提示：`safeStorage` 绑定的 `secret.bin` 不可跨机；`config/.secret` 是本地 AES 密钥文件，复制到新机器仍可解密（等同明文密钥，需谨慎保管）。默认备份不包含 `config/`，跨机恢复后重填 API Key 与代理密码。
6. 网络代理单独存 `app_configs` 的 `network-config`，本地回退 `config/network.enc`，复用同一 AES-256-GCM 密钥；字段：`mode`（`direct` / `manual`）、`host`、`port`、`username`、`password`、`updatedAt`。
   - `GET /api/settings/network` 只返回 `mode/host/port/username/hasPassword/source`，**不回显密码**；`POST` 保存时空密码表示保留原密码。
   - `POST /api/settings/network/test` 用固定目标（OpenAI / DeepSeek）测试隧道，返回 `reachable`、HTTP 状态、耗时；不接收任意 URL，避免 SSRF。
   - 读取顺序：DB 的 `network-config` → `config/network.enc` → 兼容旧 `ECOM_LLM_PROXY` / `ECOM_IMAGE_PROXY` → 直连。UI 显示 `source`，让用户知道当前是否仍在吃旧环境变量。
7. `getRuntimeModelEnv()` 根据网络配置设置或**删除** `ECOM_LLM_PROXY` / `ECOM_IMAGE_PROXY`。直连模式必须删除变量，避免旧 `.env`/父进程环境残留；适配器已支持这两个变量，业务层不读取 `PROXY_*`（遵守 `AGENTS.md` 第 1 条）。
8. 把加密/密钥读取抽到 `src/lib/config/secure-store.ts`，`models.enc` 与 `network.enc` 共用，避免两份密钥逻辑漂移。
9. 代理不可用时 AI 请求**明确报错**，不静默回退直连；否则会绕过企业代理策略，也掩盖配置错误。

### 6.6 备份与恢复

> 2026-12 更新：用户导出备份已改为单个 `.lfbak` 文件（AES-256-GCM 加密 + HMAC-SHA256 签名），包含 DB、jobs、billing、uploads、metrics 与模型/网络便携配置；恢复先验签再解密。以下目录方案为历史设计记录，以 README 与 `docs/开发规范.md` 为准。

备份目标不是“完整归档”，而是**恢复后系统能稳定启动、继续工作**。因此只备份不可重建、体积可控的数据；`uploads/`、`config/`、`logs/` 明确视为可丢弃/可重建。

| 类型 | 触发 | 位置 | 保留 |
| --- | --- | --- | --- |
| 自动迁移备份 | 每次 DB 迁移前 | `<dataRoot>/backups/db-<ts>.db` | 最近 5 份，自动清理 |
| 用户导出备份 | 系统设置 → 备份 | 用户选择目录（默认 `app.getPath('documents')`） | 用户自管 |

> 自动迁移备份是本地安全副本，可能含 `app_configs` 密文，**仅留在 `dataRoot/backups`，不外发**；用户导出备份才会清空 `app_configs` 并排除 `config/`。

#### 6.6.1 首期范围（P4/P6）

导出为**目录**（不引 ZIP 依赖，避免大包损坏/半截文件）：

```
ListingFoundry-backup-<yyyyMMdd-HHmmss>/
  db/listingfoundry.db      # VACUUM INTO 后清空 app_configs 的干净快照
  jobs/                     # 任务 JSON
  billing/                  # 账单/用量
  backup-meta.json
```

生成流程：

1. 在目标父目录建暂存目录 `<name>.tmp-<ts>/`，写完后 `rename` 为最终目录；失败只删暂存目录。
2. `VACUUM INTO` 生成 DB 快照；打开快照执行 `DELETE FROM app_configs;`，再 `PRAGMA integrity_check`。`app_configs` 目前只有模型配置与网络代理；未来新增用户配置也按“可丢弃”处理。
3. 复制 `jobs/`、`billing/`；不复制 `uploads/`、`config/`、`logs/`、`profile/`、`backups/`。
4. 计算 DB SHA-256 与字节数，最后写 `backup-meta.json`（manifest 最后落盘，保证不完整备份不会被误认）。
5. 导出前检查目标盘剩余空间 ≥ DB+jobs+billing 体积 × 2；失败保留暂存目录并提示路径。
6. 若有运行中任务，提示“建议等待完成后再备份”；用户坚持继续时仍生成，但 `jobs/` 可能与 DB 快照差几秒，恢复时以 DB 为准。

`backup-meta.json`：

```json
{
  "formatVersion": 2,
  "appVersion": "0.1.0",
  "schemaVersion": "0001_init_sqlite.sql",
  "createdAt": "2026-12-01T12:00:00.000Z",
  "platform": "win32-x64",
  "included": ["db", "jobs", "billing"],
  "excluded": ["uploads", "config", "logs", "profile", "backups"],
  "configStripped": true,
  "uploadsIncluded": false,
  "dbSha256": "...",
  "dbBytes": 123456,
  "restoreNotes": "恢复后需重新配置模型/代理，并重新上传商品图；历史任务中的图片可能缺失"
}
```

| 对象 | 首期 | 原因 |
| --- | --- | --- |
| `db/listingfoundry.db` | ✅ | 商品/套图/提示词/卖点/历史记录，核心业务数据；**清空 `app_configs`** |
| `jobs/` | ✅ | 任务历史与续跑状态，体积小 |
| `billing/` | ✅ | 用量与账单，体积小 |
| `uploads/` | ❌ | 用户上传图可重新上传；成图可重新生成；当前 311MB，纳入备份会让导出变慢且易失败 |
| `config/` | ❌ | 用户配置可重新填写；`models.enc`/`network.enc`/`secret.bin`/`.secret` 含密钥材料，跨机不可用 |
| `logs/` | ❌ | 排障用，可再生，可能含路径/提示词片段 |
| `profile/` | ❌ | localStorage/缓存，可由用户重设 |
| `backups/` | ❌ | 避免备份套备份 |

恢复后的状态（必须可预期）：

- `app_configs` 为空 → 设置页显示“未配置模型”，首次启动弹出配置清单；AI 按钮返回明确错误，不崩溃。
- `uploads/` 缺失 → 历史记录中的图片显示占位图（`img.onerror` 统一处理，不显示裂图）；商品描述、卖点、提示词、文案仍在，可重新上传后再生成。
- 恢复后首次扫描 `jobs/`，对依赖缺失输入图的任务只做标记（不删除记录）；续跑按钮禁用并提示“请重新上传输入图”。
- `jobs/` 中依赖缺失输入图的任务 → 标记“输入缺失，无法续跑”，提供删除/重新开始；不反复重试。
- `billing/` 独立，不受影响。

恢复流程：

1. 退出应用。
2. 校验 `backup-meta.json`：`formatVersion` 支持、`schemaVersion` 不高于当前应用、`dbSha256` 匹配。
3. 对 DB 跑 `PRAGMA integrity_check`；失败拒绝恢复。
4. 当前 DB 先复制到 `backups/pre-restore-<ts>.db`。
5. 覆盖 `db/listingfoundry.db`，删除 `-wal` / `-shm`；`jobs/`、`billing/` 先改名为 `*.pre-restore-<ts>`，再复制备份内容；`config/` 也改名为 `config.pre-restore-<ts>`，确保恢复后从“未配置”开始，不误用旧密钥。
6. 写 `<dataRoot>/.restore-pending.json`，启动应用；迁移器按需向前升级 schema。
7. 首启显示恢复提示：`本次备份未包含上传图与配置；请先配置模型/代理，再按需重新上传图片。` 用户确认后删除标记。
8. 若备份 `schemaVersion` 高于当前应用：拒绝恢复并提示“请先升级应用”，不允许降级打开。
9. 旧格式（含 `config/` 或 ZIP）恢复时，**忽略 `config/` 与密钥材料**，只取 DB/jobs/billing。

安全提示：备份仍包含商品资料、提示词与任务记录，按敏感数据保管；因为已清空 `app_configs` 且不含 `config/`，备份中不应出现明文或密文密钥。

#### 6.6.2 后续备份路线

按“稳定运行”排序，不追求把可丢弃数据也备全：

| 阶段 | 内容 | 说明 |
| --- | --- | --- |
| B1 | **自动备份** | 每日首次启动触发；保留 7 日 + 4 周；失败在设置页提示；仍写用户指定目录 |
| B2 | **恢复向导** | 一键校验/预恢复备份/覆盖；恢复后清单（配置模型、代理、重新上传图片）；缺失资产检测 |
| B3 | **备份加密** | 可选口令，scrypt 派生密钥 + AES-256-GCM；默认关闭，避免用户忘记口令 |
| B4 | **外部备份目标** | 移动硬盘/NAS/SMB 只作为备份目录；dataRoot 仍必须是本地盘 |

明确不做：

- 不把 `uploads/`、`config/`、`logs/` 纳入产品备份；用户需要完整图片归档时，用「打开数据目录」手动复制整个 `dataRoot`。
- 不做增量备份（uploads 不纳入后收益很低）、不做云同步/对象存储上传。
- 不把备份写进 `dataRoot` 内部（随盘一起坏）。

### 6.7 失败行为

| 场景 | 行为 |
| --- | --- |
| 首次启动建库失败 | 原生对话框：错误摘要 + 打开数据目录 + 退出；不进入无 DB 模式 |
| 迁移失败 | 回滚 + 保留备份 + 对话框；不建空库、不覆盖旧库 |
| 运行中写库失败 | 记日志（含错误码），HTTP 仍返回业务结果；日志里可看到“记录未保存” |
| DB 文件损坏 | 启动时检测到 `SQLITE_CORRUPT` → 对话框：打开备份目录 / 打开数据目录 / 退出；不自动删库 |
| 磁盘满 | 启动自检剩余空间；生成前预检；失败返回明确错误 |

### 6.8 备选：Prisma 原生引擎（仅当 P0 门禁失败）

- `provider = "sqlite"`，`binaryTargets = ["native", "windows", "debian-openssl-3.0.x"]`。
- 引擎 `asarUnpack`，设置 `PRISMA_QUERY_ENGINE_LIBRARY` 兜底。
- Linux 只支持带 OpenSSL 3 的发行版（Ubuntu 22.04+ / Debian 12+ / Fedora 36+）。
- 安装包增加约 17.5MB；pnpm 符号链接需 `node-linker=hoisted` 或改用 npm 打包。
- 其余章节（路径、打包、Linux 沙箱、测试）不变。

---

## 7. 服务端模块化（P1/P3）

### 7.1 文件拆分

```
server/app.ts      # createServer + startServer，无顶层 listen
server/index.ts    # CLI 入口：dotenv + startServer + 控制台提示（pnpm dev 不变）
```

```ts
// server/app.ts
export interface DesktopHost {
  getDataDirInfo(): Promise<{ path: string; defaultPath: string; isCustom: boolean; freeBytes: number }>;
  selectDataDir(): Promise<{ canceled: boolean; path?: string; mode?: 'move' | 'fresh' }>;
  openPath(target: string): Promise<void>;
  relaunch(): void;
}

export interface StartServerOptions {
  webDir: string;
  dataRoot: string;
  assetsRoot: string;
  host?: string;            // 默认 127.0.0.1
  port?: number;            // 桌面传持久端口；CLI 默认 4173；0 仅测试用
  token?: string;           // 桌面版必传
  desktop?: DesktopHost;    // Electron 注入；CLI 不传
  // DB 由 startServer 内部打开：dbFile = dataRoot/db/listingfoundry.db
  // migrationsDir = assetsRoot/db/migrations；close() 时一并关闭
  production?: boolean;
  restart?: () => void;     // 默认 spawn；Electron 传 app.relaunch
  log?: (line: string) => void;
}

export interface RunningServer {
  port: number;
  url: string;
  close(): Promise<void>;
}

export async function startServer(options: StartServerOptions): Promise<RunningServer>;
```

- `server.listen` 从 1205 行移到 `startServer()`，`await` `listening` 后返回真实端口。
- `startServer()` 内部：`configureRuntime` → 建目录 → 打开 DB → 迁移 → 建 HTTP → listen；`close()` 关闭 HTTP 与 DB。主进程不直接持有 DB，只负责对话框与重试。
- `listen` 遇到 `EADDRINUSE`：关闭已打开资源并抛出可识别错误；主进程顺延到下一个端口重试（最多 10 个）。迁移是幂等的，重试不会破坏数据。
- `/api/restart` 使用 `options.restart`，不再直接 `spawn`。
- 新增设置/系统路由（全部走 token 中间件）：
  - `GET/POST /api/settings/network`、`POST /api/settings/network/test`：网络代理读写与连通性测试。
  - `GET /api/system/data-dir`、`POST /api/system/data-dir/select|open|reset`：数据目录查看/选择/打开/恢复默认；内部只调用 `options.desktop`，不 import `electron`。
  - `options.desktop` 缺失（CLI）时返回 501 `DESKTOP_UNAVAILABLE`，前端隐藏相关按钮。
- token 中间件：
  ```ts
  if (options.token && (pathname.startsWith('/api/') || pathname.startsWith('/uploads/'))) {
    if (req.headers['x-app-token'] !== options.token) {
      sendError(res, 403, 'FORBIDDEN', '无效的运行时令牌');
      return;
    }
  }
  ```
- `production` 参数用于 `/api/catalog.runtime.production` 与 `ECOM_ENV`；打包版固定 true，开发版由 `app.isPackaged` 决定。
- 日志：`console.log/error` 保留，由 Electron 主进程 tee 到 `logs/server.log`；或注入 `log` 回调。不要为此重写所有调用点。
- 退出：`RunningServer.close()` 关闭 HTTP、SSE、DB、停止接受新请求。

### 7.2 CLI 入口保持开发体验

`server/index.ts`：

```ts
import 'dotenv/config';
import path from 'node:path';
import { startServer } from './app.js';

const dataRoot = process.env.ECOM_DATA_DIR ?? path.resolve('data');
startServer({
  webDir: path.resolve('web'),
  dataRoot,
  assetsRoot: process.env.ECOM_ASSETS_DIR ?? dataRoot,
  port: Number(process.env.PORT ?? 4173),
}).then(({ url }) => {
  console.log(`套图工坊已启动：${url}`);
}).catch((error: unknown) => {
  console.error('启动失败：', error instanceof Error ? error.message : error);
  process.exit(1);
});
```

- `.env` 只在 CLI 入口加载；Electron 入口不 import `dotenv/config`。
- `pnpm dev` / `pnpm start` 行为不变。

---

## 8. Electron 主进程（P3）

### 8.1 职责清单

| 模块 | 职责 |
| --- | --- |
| `electron/main.ts` | 单实例、路径、safeStorage、启动服务、创建窗口、菜单、退出保护；实现 `DesktopHost` 回调 |
| `electron/data-dir.ts` | 解析指针 / 默认；校验；迁移与回滚；给 `desktop` 回调提供实现（§5.3） |
| `electron/relocation.html` | 迁移进度窗（无边框、无 Node 集成） |
| `electron/menu.ts` | 文件/编辑/视图/帮助；导出备份、日志、关于、退出；数据目录/代理不放在菜单，统一在系统设置 |
| `electron/logger.ts` | `main.log` / `server.log` 滚动（5MB × 3），tee `console` |
| `electron/preload.ts` | **首期不需要**。系统设置通过同源 HTTP + `desktop` 回调完成；保持 `sandbox:true`，不暴露 Electron API |

`web/app.js` 的「系统设置」新增两节（复用现有 `.settings-section` 样式，不引前端框架）：

- **数据目录**：显示当前路径/是否自定义/剩余空间；`打开目录`、`更改位置…`、`恢复默认位置`。点击后只调用 `/api/system/data-dir/*`，路径由 native dialog 返回；页面不提交任意路径。迁移触发后显示“正在重启并迁移”，由主进程进度窗接管。
- **网络代理**：模式（直连/手动 HTTP）、host、port、用户名、密码（留空保持不变）、`保存`、`测试连接`、`清除认证`。只支持 HTTP/HTTPS 代理，不支持 SOCKS5/PAC；测试目标固定为 OpenAI/DeepSeek，避免 SSRF。保存后下一次 AI 请求即生效，不需要重启。
- 命名区分：模型配置里的 `proxy` 是 **OpenAI 兼容中转站**（provider），不是网络代理；系统设置新增的是 **HTTP 代理**（网络层），两者独立，UI 文案不要都叫“代理”。

### 8.2 路径与资源

- `webDir = path.join(app.getAppPath(), 'web')`；asar 内 `fs.readFile` 由 Electron 补丁支持，无需解包。
- `assetsRoot = path.join(process.resourcesPath, 'data')`。
- `migrationsDir = path.join(assetsRoot, 'db', 'migrations')`。
- `dataRoot` 见 §4.2 与 §5.3：默认 `<appRoot>/data`，由系统设置写入的指针覆盖；启动前 `mkdir -p` 并做写权限自检。桌面版不读 CLI/环境变量。
- `profileRoot = path.join(appRoot, 'profile')`，固定不变；`app.setPath('userData', profileRoot)`，确保 localStorage 不随数据目录迁移丢失。
- `stateRoot = path.join(appRoot, 'state')`，存 `server.json` / `window.json`；不放进 `dataRoot`，避免恢复备份或迁移数据目录时改变端口/origin。

### 8.3 窗口安全

```ts
new BrowserWindow({
  width: 1440, height: 900, minWidth: 1100, minHeight: 720,
  show: false,
  backgroundColor: '#f7f7f8',
  webPreferences: {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    spellcheck: false,
  },
});
```

- `session.setPermissionRequestHandler((_wc, _permission, cb) => cb(false))`：不需要摄像头/麦克风/定位/通知。
- `setWindowOpenHandler`：同源 `target="_blank"`（`/help.html`）允许在受控子窗口打开（同一 session，token 注入继续生效）；外链只允许白名单（如 `https://github.com/...`）通过 `shell.openExternal` 打开；其余 deny。
- `will-navigate`：只允许 `http://127.0.0.1:<port>`；外链走系统浏览器。
- CSP 由服务端返回头：`default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://avatars.githubusercontent.com; connect-src 'self'; object-src 'none'; frame-ancestors 'none'`。
  - `script-src` 需要 `'unsafe-inline'`，因为 `web/index.html` 有内联主题脚本；后续可加 nonce 收紧。
- 开发者工具：仅 `!app.isPackaged` 或 `ECOM_DEVTOOLS=1` 时允许。

### 8.4 token 注入

```ts
const token = randomBytes(32).toString('hex');
session.defaultSession.webRequest.onBeforeSendHeaders(
  { urls: [`http://127.0.0.1:${port}/*`] },
  (details, callback) => {
    details.requestHeaders['x-app-token'] = token;
    callback({ requestHeaders: details.requestHeaders });
  },
);
```

- 必须在 `loadURL` 前注册。
- `EventSource`、`<img src="/uploads/...">`、`a[download]` 都走同一 session，均会带上 token。
- 不把 token 暴露给页面 JS（不需要 preload）。

### 8.5 下载与另存为

- `session.on('will-download')`：`item.setSaveDialogOptions({ defaultPath: join(downloads, item.getFilename()), filters })`，让用户选目录。
- 现有 `/api/export` 返回 `application/zip` + `filename*=UTF-8''...`；Electron 会保留中文文件名，需在 Win10/11 实测解压不乱码。
- 记住上次导出目录：写 `appRoot/state/window.json`，下次 `defaultPath` 优先使用。

### 8.6 退出保护

- `before-quit`：
  1. 若已有 `quitting` 标志，放行；
  2. 调 `GET /api/jobs`（带 token）检查 `status === 'running'`；
  3. 有运行中任务 → `dialog.showMessageBoxSync`：「有 N 个任务进行中，退出将中断；未完成图位会在下次启动续跑」→ 退出/取消；
  4. 用户确认 → 置 `quitting=true`，`server.close()` → `app.quit()`。
- 不要无限等待任务完成；默认让用户选择，避免关不掉。

### 8.7 崩溃与日志

- `process.on('uncaughtException')` / `unhandledRejection`：写日志 + 弹“发生错误，已记录日志”，不静默。
- `webContents.on('render-process-gone')`：提示 + `reload()`。
- 日志按 5MB 滚动保留 3 份；设置页/菜单可打开日志目录。
- 日志中禁止出现 API Key、Authorization、完整提示词（提示词可截断到 200 字）。

### 8.8 窗口状态与体验

- 保存/恢复窗口尺寸、位置、最大化状态到 `appRoot/state/window.json`；多显示器拔插时校验可见区域。
- 首屏 loading：`ready-to-show` 后再 `show()`，避免白屏。
- 网络错误页：`did-fail-load` 显示本地静态错误页（说明服务未启动/端口被占用）+ 重试按钮。
- Linux 下 `app.commandLine.appendSwitch('ozone-platform-hint', 'auto')` 可选；GPU 崩溃时提供 `--disable-gpu` 文档开关。

---

## 9. 打包与构建（P4/P5）

### 9.1 依赖

| 包 | 版本（2026-12-01） | 用途 |
| --- | --- | --- |
| `electron` | `45.5.0`（Node 24.22.3 / Chromium 156） | 运行时 |
| `electron-builder` | `26.18.0` | NSIS / deb / tar.gz；本期不配置证书/签名 |
| `esbuild` | 最新 0.2x | 把 main + server 打成 CJS 单文件 |
| `prisma` | `6.19.3`（devDependency） | 仅 `schema.prisma` 校验与 `migrate diff` |
| `zod` | 现有 | 打包进 server bundle |
| `dotenv` | 现有（devDependency） | 仅 CLI 开发用 |

- **不新增** `better-sqlite3`、`@prisma/client`、`electron-rebuild`、`electron-log`、`yazl`（备份导出目录，不打包 ZIP）。
- 采用「单文件 bundle」后，运行时 `dependencies` 置空：`zod` 被 esbuild 打进 `dist/main.cjs`，`zod` / `dotenv` / `prisma` 全部移到 `devDependencies`；electron-builder 不会再把 `node_modules` 打进安装包。
- `package.json` 增加 `"productName": "ListingFoundry"`、`"main": "dist/main.cjs"`、`"engines": { "node": ">=22.13.0" }`（本地开发/测试需要 `node:sqlite`；Electron 45 自带 Node 24）。
- 删除 `package.json` 的 `prisma.seed` 配置与 `prisma/seed.ts`；桌面版不再 seed，品类包在首次保存套图时按需 upsert。
- 删除 `db:push` / `db:migrate` / `db:seed` / `db:seed:dry` 脚本，保留 `db:validate`，新增 `db:diff`（生成 SQLite baseline，仅开发期使用）。

### 9.2 构建脚本

```
scripts/build-desktop.mjs
  - esbuild electron/main.ts → dist/main.cjs（platform=node, format=cjs, external=electron）
  - esbuild electron/preload.ts → dist/preload.cjs（若启用）
  - 校验 data 白名单：不得包含 uploads/jobs/billing/config/logs
  - 复制 data 白名单到 build-resources/data
  - 复制 web/（保持原样，无需编译）
```

`package.json`：

```json
{
  "scripts": {
    "dev:desktop": "pnpm build:desktop && electron .",
    "build:desktop": "node scripts/build-desktop.mjs",
    "dist:win": "pnpm build:desktop && electron-builder --win --x64",
    "dist:linux": "pnpm build:desktop && electron-builder --linux --x64",
    "dist:all": "pnpm build:desktop && electron-builder --win --linux --x64"
  }
}
```

> `dist:all` 只建议在 CI 或 Linux 上跑；Windows 上构建 Linux `deb`/`tar.gz` 需要 WSL/Docker，不作为本地要求。

### 9.3 electron-builder 配置（要点）

```yaml
appId: com.listingfoundry.desktop
productName: ListingFoundry
executableName: ListingFoundry
artifactName: ${productName}-${version}-${os}-${arch}.${ext}
directories:
  output: release
  buildResources: build
files:
  - dist/**/*
  - web/**/*
  - package.json
extraResources:
  - from: build-resources/data
    to: data
    filter: ["manifest.json", "category-packs/**", "templates/**", "platform-rules/**", "schemas/**", "db/**", "README.md"]
asar: true
npmRebuild: false
win:
  target: [{ target: nsis, arch: [x64] }]
  icon: build/icon.ico
nsis:
  oneClick: false
  perMachine: false
  allowToChangeInstallationDirectory: true
  createDesktopShortcut: true
  shortcutName: 套图工坊
  deleteAppDataOnUninstall: false
linux:
  target: [deb, tar.gz]
  category: Graphics
  icon: build/icons
  maintainer: wk2422
  synopsis: 套图工坊 · ListingFoundry
```

- `productName` 用 ASCII，保证安装路径与 userData 路径为纯 ASCII；窗口标题、快捷方式显示「套图工坊」。
- 图标需要新增 `build/icon.ico`、`build/icons/{16..512}.png`；当前仓库没有品牌图标，P4 补。
- `deleteAppDataOnUninstall: false`：卸载保留用户数据。
- 本期**不配置** `win.signtoolOptions` / `win.azureSignOptions`，CI 不注入 `WIN_CSC_LINK` / `CSC_LINK`；构建产物保持未签名（§9.7）。
- 不要用自签名证书冒充正式签名；自签名在干净机器上仍会触发 SmartScreen。

### 9.4 资源白名单（必须自动化校验）

安装包只允许：

```
data/manifest.json
data/category-packs/**
data/templates/**
data/platform-rules/**
data/schemas/**
data/README.md
data/db/migrations/*.sql
```

禁止：`data/uploads/**`（311MB）、`data/jobs/**`、`data/billing/**`、`data/config/**`、`data/logs/**`、`data/examples/**`、`tests/**`、`scripts/**`、`docs/**`。

构建脚本在打包前执行检查：若目标目录出现禁止路径，直接失败；并在 CI 里断言产物大小。

### 9.5 CI 矩阵

```yaml
# .github/workflows/desktop.yml
jobs:
  build:
    strategy:
      matrix:
        include:
          - os: windows-2022
            target: win
          - os: ubuntu-22.04
            target: linux
    runs-on: ${{ matrix.os }}
    steps:
      - checkout
      - setup-node@v4 with node-version: 24
      - pnpm install --frozen-lockfile
      - pnpm typecheck
      - pnpm test
      - pnpm build:desktop
      - electron-builder --${{ matrix.target }} --x64 --publish never
      - upload-artifact
```

- Linux 用 **ubuntu-22.04** 构建，保证 `tar.gz`/`deb` 的 glibc 基线不高于 22.04。
- Windows 用 `windows-2022`，NSIS 不需要额外工具链。
- Windows job **不注入任何签名证书**；构建后生成 `SHA256SUMS`，并检查产物确实未签名（`Get-AuthenticodeSignature` 为 `NotSigned`）。Linux job 同样生成 `SHA256SUMS`。
- 不在 CI 里跑真实 GUI；安装包冒烟在本地虚拟机/真机按 §16 执行。

### 9.6 版本与产物

- 版本号沿用 `package.json` 的 `version`；产物名 `ListingFoundry-0.1.0-win-x64.exe`、`ListingFoundry-0.1.0-linux-amd64.deb`、`ListingFoundry-0.1.0-linux-x64.tar.gz`。
- 每个产物附带 `SHA256SUMS`；Windows 产物为未签名安装包，发布说明标注“未签名”，不提供 `signtool verify` 结果。
- 首期不做自动更新；升级流程：退出应用 → 覆盖安装（deb 用 `dpkg -i`）→ 数据目录不变。

### 9.7 Windows 代码签名（本期不做）

**结论：本期不做 Authenticode 签名。** OV/EV 证书、硬件 token、Azure Trusted Signing 都需要付费或企业资质；按当前范围不投入。

影响：

- 首次运行可能出现“Windows 已保护你的电脑”SmartScreen 提示，用户需点“更多信息 → 仍要运行”。
- 部分杀软可能误报；不能承诺零拦截。
- 无法提供 `signtool verify` 的“已验证发布者”，关于页/发布页必须明确标注“未签名构建”。

缓解：

1. 每个产物提供 `SHA256SUMS`，README/发布页给出校验命令（Windows `Get-FileHash -Algorithm SHA256`，Linux `sha256sum -c`）。
2. 只从固定发布渠道分发；安装包文件名带版本与平台，避免被替换。
3. 文档明确未签名事实；**不用自签名证书冒充正式签名**，也不引导用户关闭 SmartScreen。
4. 企业内网如需白名单，由客户 IT 按哈希/路径配置，应用不修改系统安全设置。

后续触发条件：对外大规模分发、SmartScreen 拦截成为主要投诉、或企业客户明确要求签名时，再评估 OV/EV 或 Azure Trusted Signing；届时单独排期。

工作量：本期 0；未来签名接入约 +0.5 人日（不含证书采购/审核周期）。

---

## 10. Windows 10+ 运行细节

| 事项 | 方案 |
| --- | --- |
| 支持版本 | Windows 10 22H2 x64 / Windows 11 x64（Electron 官方支持 Windows 10 及以上） |
| 安装 | NSIS per-user，默认 `%LOCALAPPDATA%\Programs\ListingFoundry`，无需 UAC |
| 数据 | 默认 `%LOCALAPPDATA%\ListingFoundry\data`；卸载保留；可在系统设置改到其它本地盘（§5.3） |
| 端口 | `127.0.0.1:47831`（持久，冲突时 47831–47840 顺延）；不监听 `0.0.0.0`，不触发入站防火墙规则 |
| 单实例 | `requestSingleInstanceLock()`；第二次启动聚焦已有窗口 |
| 中文用户名 | `%LOCALAPPDATA%` 可能含中文；Node/Electron/SQLite 均按 UTF-8 处理，需在中文用户名下实测导出 ZIP |
| 长路径 | 数据目录默认在用户目录下，路径较短；自定义目录限制 ≤180 字符；仍避免拼接超长商品名到文件名（导出已有截断） |
| 签名 | **本期不签名**（证书需付费）；发布未签名包 + `SHA256SUMS`，详见 §9.7 |
| 杀软 | 未签名可能触发 SmartScreen/误报；文档说明“更多信息 → 仍要运行”，不自动改系统设置 |
| 字体 | 系统自带 Microsoft YaHei；SVG 预览直接可用 |
| 休眠 | 生成中可阻止系统休眠（`powerSaveBlocker`，可选）；先做“不阻止”，文档提示 |
| 卸载 | 保留数据；重装后继续使用；提供“打开数据目录”方便手动清理 |

---

## 11. Linux 运行细节

| 事项 | 方案 |
| --- | --- |
| 基线 | Ubuntu 22.04 / 24.04、Debian 12 x64；其它发行版不承诺 |
| 包格式 | `deb`（系统集成，安装需 root）+ `tar.gz`（免安装、解压即用，不需要 sudo）；**不做 AppImage** |
| deb | 安装到 `/opt/ListingFoundry`，`dpkg -i` 或软件中心；卸载 `apt remove` 保留用户数据；依赖由 electron-builder 生成（GTK3/NSS/ALSA/GBM 等），P5 在最小化系统实测 |
| tar.gz | 解压到任意用户目录（如 `~/apps/ListingFoundry`），运行 `./listingfoundry`；不写系统目录，适合无 root 环境 |
| Ubuntu 24.04 沙箱 | 默认限制非特权 user namespace；deb 的 `chrome-sandbox` 由打包脚本设为 `root:root 4755`；tar.gz 无 setuid，若启动失败可 `--no-sandbox`（仅信任环境）或调整 AppArmor；P5 实测两种包 |
| 数据 | 默认 `${XDG_DATA_HOME:-~/.local/share}/ListingFoundry/data`，权限 `0700`；DB `0600`；可在系统设置改到其它本地盘（§5.3） |
| 中文字体 | 最小化安装需 `fonts-noto-cjk`；文档列为运行前提；后续可在安装包内附带子集字体 |
| 动态库 | 走 `node:sqlite`，无 OpenSSL 额外依赖；Chromium 依赖随包分发；glibc 基线由 ubuntu-22.04 构建保证 |
| 显示 | X11 / Wayland；Wayland 下必要时 `--ozone-platform-hint=auto` |
| 桌面项 | deb 自动创建 `.desktop`；tar.gz 附带 `ListingFoundry.desktop` 示例，用户可复制到 `~/.local/share/applications` |
| 单实例 | 同 Windows；重复启动聚焦已有窗口 |
| 托盘 | 不做 |

---

## 12. 安全与合规

1. **渲染进程**：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`；首期不启用 preload。
2. **导航**：禁止任意 `will-navigate` / `window.open`；外链白名单 + `shell.openExternal`。
3. **接口**：只监听回环；`/api/*` 与 `/uploads/*` 校验一次性 token；token 不落盘、不写日志。
4. **密钥**：AES-256-GCM 保持不变；密钥优先 `safeStorage`（Windows DPAPI / Linux keyring），不可用才回退 0600 `.secret` 并提示；明文密钥不进 DB/日志/备份。代理密码与 API Key 同等级保护。
5. **AI 失败**：保持 `AGENTS.md` 第 6 条——停止并提示，不静默回退固定候选；`ECOM_ENV=production` 禁用 Mock。
6. **供应商边界**：继续只在 `src/lib/ai/*`、`src/lib/llm/*` 出现厂商名；业务层不新增 `provider.id === ...`。
7. **SQL 边界**：`node:sqlite` 与 SQL 只允许出现在 `src/lib/db/`；业务层只调用 repository。
8. **CSP**：服务端返回 CSP；禁止 `object-src`；后续把内联主题脚本改为外链后可去掉 `'unsafe-inline'`。
9. **日志脱敏**：请求头、API Key、Authorization、完整提示词不写日志。
10. **数据目录**：POSIX `0700` / DB `0600`；Windows 继承用户 ACL；自定义位置拒绝 UNC/同步盘；备份默认不含密钥材料，导出目录按敏感数据提示。
11. **网络代理**：密码与 API Key 同等级加密，接口不回显；日志不记录 `Proxy-Authorization`；代理不可用时明确报错，不静默直连。
12. **未签名分发**：发布页/关于页标注“未签名构建”，提供 `SHA256SUMS`；不把自签名证书描述为正式签名，不引导关闭 SmartScreen。

---

## 13. 离线与网络

| 场景 | 行为 |
| --- | --- |
| 无网络启动 | 页面、品类包、历史记录、规则草稿均可用；AI 按钮返回 503 + 明确提示 |
| 汇率 | `rate.ts` 先返回缓存/默认值，再后台刷新；首次离线不得卡 6 秒（P1 一起改） |
| 帮助页头像 | GitHub 头像加载失败已有 `onerror` 移除；不阻塞 |
| 代理 | 系统设置 → 网络代理：直连/手动 HTTP(S)，支持 host/port/用户名/密码；作用于文本、生图、汇率请求；不支持 SOCKS5/PAC；本机地址直连；密码加密保存 |
| 代理失败 | 明确报“代理不可用/隧道失败”，不回退直连；避免绕过企业代理策略或掩盖配置错误 |
| 超时 | AI 请求沿用现有超时；桌面不额外加长 |
| 环境变量 | 不要求用户改 `ECOM_*_PROXY`；旧变量仅兼容，界面保存后由数据库配置覆盖。桌面版不依赖 `ECOM_DATA_DIR` 改数据目录 |
| 遥测 | 无 |

---

## 14. 旧数据迁移（可选，不作为验收）

- 桌面版从空 SQLite 开始；不读取 PostgreSQL。
- 若用户有旧 `data/jobs/*.json` + `data/uploads/`：退出应用后把两个目录复制到 `<dataRoot>/`，历史任务即可显示（任务记录是文件，不依赖 DB）。
- 旧 `models.enc` / `network.enc`：复制到 `<dataRoot>/config/`，且保留旧 `.secret`，否则无法解密。
- 如确需迁移 PostgreSQL 业务表（商品/套图/提示词），另写一次性脚本 `scripts/migrate-pg-to-sqlite.ts`（约 0.5 人日）：从 PG 读出 → 按 SQLite schema 写入 → 校验数量与抽样 JSON。**本期不做。**

---

## 15. 分阶段实施计划

| 阶段 | 内容 | 产出 | 验收口径 | 预估 |
| --- | --- | --- | --- | --- |
| **P0 门禁** | 最小 Electron 工程 + `node:sqlite`（建表/SELECT）+ esbuild + electron-builder；在 Linux 打一次 `deb`/`tar.gz` | 可启动的壳 | 打包后 `SELECT 1` 成功；窗口能打开；确认无原生模块 | 0.5 人日 |
| **P1 路径与服务模块化** | `runtime/paths.ts`；7 个文件改懒路径；`server/app.ts` + CLI；token/CSP；conventions 静态检查 | 开发/桌面两种模式都能起服务 | `pnpm test` 全绿；桌面模式数据落 `dataRoot`；无 `process.cwd()` 回潮 | 1 人日 |
| **P2 SQLite** | schema 改 sqlite、baseline、`db/*`、`persist.ts` 重写、`model-config` 去 Prisma、网络配置存储、seed 退役 | 单文件库跑通全流程 | 全新环境 0 配置完成“识图→策略→提示词→生图→落库→导出”；迁移两次幂等；坏 SQL 回滚 | 2.5 人日 |
| **P3 主进程** | 单实例、safeStorage、菜单、token 注入、下载、日志、退出保护、崩溃处理；**数据目录解析/指针/迁移/进度窗；系统设置数据目录 API；网络代理设置页** | 可用桌面壳 | 关窗/断网/重复启动/运行中退出 4 场景通过；数据目录迁移/回滚、代理连通性测试通过 | 2.5 人日 |
| **P4 Windows 打包** | NSIS、图标、资源白名单、首启备份、系统设置数据目录、卸载保留；**不做签名** | 未签名 `.exe` | Win10 22H2 + Win11 干净虚拟机安装即用；SmartScreen 提示有文档说明 | 1 人日 |
| **P5 Linux 打包** | deb/tar.gz、沙箱与字体文档、desktop 项、`chrome-sandbox` 权限 | Linux 产物 | Ubuntu 22.04/24.04 的 deb 与 tar.gz 各启动一次 | 1 人日 |
| **P6 测试与文档** | 测试矩阵、README/开发规范/.env.example/AGENTS 同步、CI | 文档 + CI | §17 清单全部通过 | 1 人日 |

**合计约 9.5 人日；加 15% 缓冲约 11 人日**（含网络代理设置页与备份；不含代码签名/证书、自动更新、旧 PG 数据迁移）。

### 阶段依赖

`P0 → P1 → P2 → P3 → P4 → P5 → P6`。
P2 与 P3 在 P1 完成后可并行（P2 只动数据层，P3 只动进程/窗口），但 P4/P5 的安装包验收必须等 P2 完成。
本期不做代码签名，P4 不会被证书采购阻塞；若未来要签名，需单独排期并预留证书审核 1–2 周。

---

## 16. 测试矩阵

### 16.1 自动化测试（新增/扩展）

| 文件 | 覆盖 |
| --- | --- |
| `tests/runtime-paths.test.ts` | CLI/dev 的 `ECOM_DATA_DIR` / `ECOM_ASSETS_DIR` 回退；桌面显式传参优先；Windows 风格路径拼接 |
| `tests/db-sqlite.test.ts` | 临时库建表；`persistProduct` / `persistSellingPoints` / `persistSuite` / `persistGenerationJob` 往返；`evidenceIds` / `platformKeys` JSON 编解码；外键级联；坏 JSON 容错 |
| `tests/db-migrate.test.ts` | 空库迁移；重复执行幂等；坏 SQL 回滚；`_app_migrations` 记录；备份文件生成 |
| `tests/data-dir-resolve.test.ts` | 数据目录两级解析（指针/默认）；相对路径拒绝；指针 JSON 损坏/目标缺失不回退默认；桌面不读环境变量 |
| `tests/data-dir-relocate.test.ts` | `move` 全量复制与校验；`fresh` 不复制；失败指针不变；中断重跑幂等；旧目录保留 |
| `tests/backup.test.ts` | `backup-meta.json` 字段；DB sha256；目录内容白名单；`app_configs` 已清空；uploads/config/logs 不在包内；schema 版本过高拒绝恢复 |
| `tests/network-config.test.ts` | 直连/手动代理读写；密码不回显；空密码保留；保存后 `ECOM_*_PROXY` 注入/删除；代理失败不静默直连 |
| `tests/model-config-db.test.ts` | DB 读写配置；DB 不可用回退 `models.enc`；密钥不出现在明文文件/DB；`storage` 字段正确 |
| `tests/billing-offline.test.ts` | 无网络时汇率走缓存/默认值且不阻塞（fake fetch / fake timers） |
| `tests/server-start.test.ts` | `startServer({port:0})` 返回真实端口；`/api/health`；token 403/200；静态页 200；SSE 可建立；无 `desktop` 时系统路由 501 |
| 手工（P3） | 确认 `session.webRequest` 的 token 注入覆盖 `fetch`、`EventSource`、`<img src="/uploads/...">`、`a[download]` 四类请求；确认系统设置页无 preload 也能改数据目录/代理 |
| `tests/conventions.test.ts` 扩展 | 业务层禁止 `process.cwd()`；`node:sqlite` 只允许 `src/lib/db/`；禁止 `@prisma/client` 进入运行时；禁止新增 `provider.id === ...`；业务层禁止读取 `PROXY_*`；禁止密钥写入非 `.env`/非 DB 配置 |

### 16.2 手工冒烟矩阵

每个平台执行同一套流程：

1. 干净环境安装 → 首次启动（建库、建目录）→ 配置文本/生图密钥。
2. 上传 8 张图 → 识图 → 卖点 → 策略 → 提示词 → 生成 → 单张重生。
3. 导出 ZIP（中文商品名）→ 解压检查文件名与图片数量。
4. 历史记录 → 清除历史 → 重新生成。
5. 重启应用 → 数据仍在；双击第二次 → 聚焦已有窗口。
6. 生成中关窗 → 确认提示 → 取消/退出 → 再次启动续跑。
7. 断网启动 → 首屏不卡 → AI 明确报错 → 恢复网络后可继续。
8. 系统设置：打开/更改数据目录（迁移 + 回滚）、配置网络代理并测试、导出备份、按文档恢复备份。
9. 恢复不含 uploads/config 的备份：应用能启动；提示配置模型/代理；缺失图片显示占位；历史文案/提示词仍在；任务不崩溃。
10. 卸载 → 数据保留 → 重装 → 数据仍在。
11. 中文用户名 / 中文商品名 / 空格路径各一遍。
12. 数据目录迁到另一块本地盘（含中文/空格路径）→ 重启后历史、上传图、密钥仍在。
13. 代理填错端口/密码：AI 明确报错；改回直连后恢复；不出现静默直连。

平台：

- Windows 10 22H2 x64
- Windows 11 x64
- Ubuntu 22.04 x64（deb + tar.gz）
- Ubuntu 24.04 x64（deb + tar.gz；tar.gz 在受限沙箱下必要时 `--no-sandbox`）

---

## 17. 验收清单

- [ ] Windows 10 22H2 / Windows 11 干净虚拟机：安装无需管理员，双击可用；安装包**未签名**，SmartScreen 提示按文档操作；`SHA256SUMS` 校验通过。
- [ ] Linux Ubuntu 22.04 / 24.04：deb 安装可启动（安装需 root）；tar.gz 解压即用、不需要 sudo；中文字体正常。
- [ ] 全新环境无 `.env`、无 Node、无数据库，完成完整业务流程。
- [ ] 数据库为单文件，迁移幂等；迁移失败不建空库、不覆盖旧库。
- [ ] 系统设置中可查看/更改数据目录，迁移到其它本地盘失败可回滚；迁移后 localStorage 设置、历史、上传图、密钥仍在。
- [ ] 系统设置中可配置网络代理并测试；直连/手动切换生效；代理失败明确报错，无静默直连。
- [ ] 导出备份不含 uploads/config/logs；DB `app_configs` 已清空；恢复后能启动、提示重新配置，缺失图片显示占位而不崩溃。
- [ ] 关窗/断网/重复启动/运行中退出/卸载重装 5 个场景通过。
- [ ] 中文用户名 + 中文商品名导出 ZIP 正常。
- [ ] 日志与导出备份中无明文 API Key；`models.enc` / `network.enc` / DB 配置为密文；备份不含 `config/`、`secret.bin`、`.secret`。
- [ ] 安装包不含 `data/uploads`、`data/jobs`、`tests`、`scripts`、`docs`、`node_modules`（除 bundle 外）。
- [ ] 安装包体积：Windows < 120MB，Linux tar.gz < 130MB。
- [ ] `pnpm typecheck`、`pnpm test`、`python3 scripts/validate_data.py`、conventions 全部通过。
- [ ] `AGENTS.md` / `docs/开发规范.md` / README / `.env.example` 已同步。

---

## 18. 风险与对策

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| `node:sqlite` 在目标 Electron 打包后不可用 | P2 返工 | P0 门禁先验证；失败按 §6.8 退回 Prisma 引擎 |
| `node:sqlite` API 仍实验性，升级 Electron 破坏 | 启动失败 | 锁定 Electron 版本；升级前跑 `db-sqlite` 全量测试；重大升级单独分支 |
| 手写 SQL 与 Prisma 行为差异 | 数据错误 | baseline 直接由 Prisma 生成；repository 往返测试 + 抽样对比 |
| 迁移失败/断电导致 DB 损坏 | 数据丢失 | 迁移前 `VACUUM INTO` 备份；WAL；退出 checkpoint；保留 5 份 |
| `cwd` 只读导致写盘失败 | 上传/落库全挂 | P1 路径收口 + 启动写权限自检 + conventions 静态检查 |
| Ubuntu 24.04 限制非特权 user namespace，tar.gz 无 setuid 沙箱时启动失败 | Linux 用户打不开 | deb 打包设置 `chrome-sandbox` 4755；tar.gz 文档给 `--no-sandbox` 兜底；P5 实测两种包 |
| Linux 缺中文字体 | 界面/预览方框 | 文档要求 `fonts-noto-cjk`；后续考虑内置子集 |
| 未签名导致 SmartScreen/杀软拦截 | 用户不敢安装/误报 | 发布 `SHA256SUMS`；文档写清“更多信息 → 仍要运行”；固定渠道分发；后续有预算再签名 |
| 用户把代理密码/地址配错 | AI 全部失败 | 设置页提供“测试连接”；错误明确显示隧道/认证失败；不回退直连 |
| 数据目录迁移中断或目标盘拔出 | 启动失败/看似丢数据 | 指针最后原子写；旧目录保留；缺失目标不静默回退；暂存目录可清理 |
| 用户把 dataRoot 选到网络盘/同步盘 | SQLite 锁异常/损坏 | 拒绝 UNC；提示不支持 SMB/NFS/OneDrive；备份可以放这些位置，dataRoot 不行 |
| 上传图数百 MB 占满磁盘 | 生成失败 | 生成前预检剩余空间；备份不含 uploads；文档给清理方式 |
| 恢复备份后缺 uploads/config | 历史图片裂图/模型未配置 | 前端占位图 + 首启配置清单；缺失输入的任务标记不可续跑；不自动删除记录 |
| 备份清空 `app_configs` 被误认为配置丢失 | 用户困惑 | 设置页/恢复提示明确说明“配置需重新填写”；备份 manifest 标注 `configStripped: true` |
| 端口/令牌被本机程序探测 | 模型额度被盗 | 持久端口 + 一次性 token + 仅回环；token 不暴露给页面 |
| 端口冲突导致 origin 变化 | localStorage 设置重置 | 默认端口 + 47831–47840 顺延；冲突时提示用户；后续可用 preload 迁移设置 |
| 双分支长期漂移 | 合并困难 | 改动集中在新增 `runtime/`、`db/`、`electron/`；`main` 功能按周回合 |
| CI 构建出的 tar.gz/deb glibc 过高 | 老 Linux 打不开 | 固定 ubuntu-22.04 构建；文档写最低基线 |

---

## 19. 决策记录与剩余待定

### 19.1 已确认（2026-12-01）

| 项 | 结论 |
| --- | --- |
| 运行时数据库 | **确认 `node:sqlite` + 薄 repository**；Prisma 只做开发期建模/生成 baseline（§6） |
| Linux 包格式 | **只出 `deb` + `tar.gz`，不做 AppImage**；deb 安装需 root，tar.gz 不需要 sudo（§11） |
| 数据目录 | 默认 `%LOCALAPPDATA%\ListingFoundry\data` / `$XDG_DATA_HOME/ListingFoundry/data`；**用户可在系统设置中更改并迁移**，不要求改环境变量（§5.3） |
| Windows 代码签名 | **本期不做**（证书/云签名服务需付费）；发布未签名包 + `SHA256SUMS`，文档说明 SmartScreen（§9.7） |
| 首期备份范围 | **DB（清空 `app_configs`）+ jobs + billing**；uploads/config/logs 视为可丢弃/可重建（§6.6） |
| 备份后续 | B1 自动备份 → B2 恢复向导 → B3 备份加密 → B4 外部目标；不把 uploads/config/logs 纳入产品备份 |
| 网络代理 | **本期补系统设置页**：直连/手动 HTTP(S)，作用于文本、生图、汇率；不支持 SOCKS5/PAC（§6.5、§13） |

### 19.2 仍需确认

1. **是否保留 `prisma` 作为 devDependency**（推荐保留，用于 `schema.prisma` 校验与 `migrate diff`）。
2. **产品图标 / 安装包显示名**：安装目录 ASCII `ListingFoundry`，显示名「套图工坊」是否确认。
3. **可移动盘作为 dataRoot**：建议允许但二次确认并标记“不推荐”；还是直接拒绝（当前按“允许但警告”设计）。
4. **Linux 最低支持**：Ubuntu 22.04 / Debian 12 是否作为硬门槛；更老的发行版不承诺。
5. **未来是否补代码签名**：本期明确不做；若后续对外大规模分发再评估预算与证书方式。

---

## 20. 附录

### A. 与原计划（v1）的差异

| 项 | v1 | v2.2 | 原因 |
| --- | --- | --- | --- |
| 平台范围 | 仅 Windows | Windows 10+ / Linux | 本次需求扩展 |
| 数据库运行时 | Prisma + better-sqlite3 adapter | `node:sqlite`（Prisma 仅开发期） | 避免 17.5MB 引擎 / 27MB 原生模块 / OpenSSL 依赖 |
| enum | 全部改 `String` | **保留 enum** | Prisma 6.19.3 实测支持 SQLite |
| Decimal | 改微美元 `Int` | 保留 `Decimal`；未来成本字段再改整数 | 实测可用，且当前业务未写该字段 |
| `String[]` | 改 TEXT JSON | 同左 | 唯一真正不支持的 Schema 特性 |
| 迁移 | 运行时自研 + 可选 Prisma | baseline 用 Prisma 生成，运行时用 `node:sqlite` 执行 | 兼顾正确性与打包体积 |
| 打包 | esbuild + asarUnpack 原生模块 | esbuild 单文件，零原生模块 | 简化跨平台 |
| Linux 格式 | AppImage + deb + tar.gz | **deb + tar.gz** | 避开 FUSE 与 Ubuntu 24.04 沙箱问题 |
| 备份 | 打包 db + uploads + jobs + billing | **db（清空 app_configs）+ jobs + billing**；uploads/config/logs 明确不备 | 体积/密钥风险；恢复后重新配置即可 |
| 数据目录 | `userData` | 默认 `LOCALAPPDATA`/`XDG_DATA_HOME`，**系统设置中可迁移** | 避免漫游同步；支持换盘；不改环境变量 |
| 签名 | 首期不签名 | **本期仍不签名**（证书付费） | 不投入证书成本；发布 SHA256SUMS |
| 工期 | 8.5 人日 | 9.5 人日 + 15% 缓冲 ≈ 11 人日 | 增加数据目录设置、代理页与备份 |
| 网络代理 | 仅环境变量 | **系统设置页**（直连/手动 HTTP(S)） | 不要求用户改环境变量 |

### B. 关键命令速查

```bash
# 开发
pnpm dev

# 桌面开发（需先装 electron）
pnpm dev:desktop

# 生成 SQLite baseline（仅开发期，schema provider 先改 sqlite）
DATABASE_URL="file:./dev.db" pnpm prisma migrate diff \
  --from-empty --to-schema-datamodel prisma/schema.prisma --script \
  > data/db/migrations/0001_init_sqlite.sql

# 打包
pnpm dist:win
pnpm dist:linux

# 测试
pnpm typecheck
pnpm test
python3 scripts/validate_data.py
```

### C. 分支说明

- 本地 `electron` 分支基于 `main@b51bbf6`，`origin/electron` 已建立跟踪。
- 本方案只涉及 `electron` 分支；`main` 的 PostgreSQL 方案与 README 不改。
- 若 `origin` 仍走 HTTPS 且网络不可达，可切换为 SSH：

```bash
git remote set-url origin git@github.com:wk2422/ec-listing-foundry.git
```
