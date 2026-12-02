# 套图工坊 · ListingFoundry

> 对外展示名为「套图工坊 / ListingFoundry」；内部 `%LOCALAPPDATA%\ListingFoundry` 数据目录沿用旧名，避免升级后找不到已有数据。

本地电商套图工作台：商品识图 → 卖点 → 视觉策略 → 提示词 → 生图 → 导出。`electron` 分支为单机版，内置本地 HTTP 服务与 SQLite，不依赖 Node.js、Python、Docker 或 PostgreSQL。

## 运行形态

- **CLI / 开发**：`pnpm dev`（`tsx server/index.ts`），默认监听 `127.0.0.1:4173`。
- **桌面版**：Electron 主进程启动同一套 `server/app.ts`，监听 `127.0.0.1:47831`（冲突时 47831–47840 顺延），浏览器窗口加载同源页面。
- 前端继续走同源 HTTP + SSE，不引入 preload；`/api/*` 与 `/uploads/*` 由一次性 token 保护。

## 快速开始

```bash
pnpm install
pnpm dev                 # CLI 开发模式，读取 .env
pnpm dev:desktop         # 构建桌面 bundle 后启动 Electron 开发版
pnpm build:desktop       # 仅生成 dist/main.cjs 与只读资源
pnpm dist:win            # Windows：10/11 x64 + 7/8 ia32 的安装包与绿色 zip（未签名）
pnpm dist:linux          # Linux deb + tar.gz x64
```

开发环境需要 Node.js ≥ 22.13（`node:sqlite`）；桌面运行版由 Electron 45 自带 Node 24，无需用户安装运行时。

## Windows 打包（10/11 64 位 + 7/8 32 位）

- 目标：
  - Windows 10 / Windows 11 **64 位**：Electron 45.5.0；
  - Windows 7 SP1 / 8 / 8.1 **32 位（也可在 64 位系统运行）**：Electron 22.3.27（最后一个支持 Windows 7/8 的大版本，内置 Node 16）。
- `pnpm dist:win` 一次生成两套产物（文件名格式：项目名-版本号-平台名-系统类型）：
  - `release/ListingFoundry-<版本>-windows-win10-11-x64.exe`：Windows 10/11 的 per-user NSIS 安装程序；
  - `release/ListingFoundry-<版本>-windows-win10-11-x64.zip`：Windows 10/11 绿色解压包；
  - `release/ListingFoundry-<版本>-windows-win7-8-ia32.exe`：Windows 7/8 32 位安装程序；
  - `release/ListingFoundry-<版本>-windows-win7-8-ia32.zip`：Windows 7/8 32 位绿色解压包；
  - `release/SHA256SUMS.txt`：全部产物的 SHA256。
- 只打其中一套：`pnpm dist:win:modern`（10/11）或 `pnpm dist:win:legacy`（7/8）。
- Windows 7/8 版本首次构建会下载 Electron 22.3.27 到 `.cache/`（可用 `pnpm fetch:electron-legacy` 预取）；该版本使用 WebAssembly 版 SQLite（`node-sqlite3-wasm`），因为 Node 16 没有 `node:sqlite`。功能与 64 位一致，只是数据库操作稍慢。
- 构建环境必须是**独立的 Node.js ≥ 22.13**，不能在 `ELECTRON_RUN_AS_NODE=1` 的 Electron 内置 Node 里打包（electron-builder 会把 `.asar` 当目录读取而失败）。`scripts/build-win.mjs` 会前置检查并给出明确提示。
- `electron-builder.yml` 固定 `electronDist: node_modules/electron/dist`，直接复用 `pnpm install` 下载的 Electron 45.5.0；`electron-builder.legacy.yml` 指向 `.cache/electron-22.3.27-win32-ia32`，避免构建时再去 GitHub 下载。
- 首次打包 NSIS 需要 electron-builder 的 NSIS/winCodeSign 缓存；离线机器请先在有网环境完成一次打包，或预先准备 `%LOCALAPPDATA%\electron-builder\Cache`。
- Windows 7 需要 SP1、KB2999226（Universal C Runtime）与 SHA-2 更新；Electron 22 已停止安全更新，建议只在无法升级系统的机器上使用。

## 数据与配置

| 项 | 桌面版位置 | 说明 |
| --- | --- | --- |
| 应用根目录 | Windows `%LOCALAPPDATA%\ListingFoundry`；Linux `$XDG_DATA_HOME/ListingFoundry` | 固定引导目录，含 profile / state / data-location.json |
| 数据目录 | `<应用根目录>/data` | DB、上传图、任务、账单、耗时统计、配置、日志、备份；可在「系统设置 → 数据目录」迁移到其它本地盘 |
| 只读资源 | 安装包 `resources/data` | 品类包、模板、平台规则、schemas、manifest、db migrations |
| 数据库 | `<数据目录>/db/listingfoundry.db` | SQLite WAL，运行时使用 `node:sqlite`，Prisma 仅用于开发期建模 |

桌面版不读取 `ECOM_DATA_DIR` / `ECOM_ASSETS_DIR`；这两个变量只用于 CLI/dev 与测试。数据目录的“更改位置 / 恢复默认位置”只在 Electron 桌面版提供（需要原生目录选择与迁移回调），CLI 开发预览会返回 501 并提示运行 `pnpm dev:desktop`。密钥优先 `safeStorage`（Windows DPAPI / Linux keyring），不可用时回退 `config/.secret`（0600）。

## 模型与网络代理

- 生图配置只读 `IMAGE_*`，文本/识图配置只读 `LLM_*`；业务代码不直接读取厂商私有变量。
- 桌面版在「系统设置 → 模型与密钥」保存配置；优先写数据库，失败才落本地加密文件。火山引擎支持三种接入方式：标准 API（按量付费，`/api/v3`）、Coding Plan（专属 Key + `/api/coding/v3`，仅文本/代码场景）、Agent Plan（专属 Key + `/api/plan/v3`，含生图）；套餐 Key 不可混用。
- **生产环境默认不配置任何模型**：打包版首次启动时文本模型与生图模型都是「不使用」，主界面持续提示「请先配置或导入模型与密钥」，AI 识图/卖点/策略/提示词/生图按钮也会先做配置检查。
- **重置模型与密钥**：会把文本模型设为「不使用文本模型」、图片模型设为「不使用图片模型」，清空全部 Key，并提示重新配置或从备份导入；不会回落到 `.env` 里的旧密钥。
- DeepSeek 文本按官方文档接入 `deepseek-flash` / `deepseek-v4-pro`，支持 `reasoning_effort` 与 JSON 输出；账单按接口返回的 `usage` 区分缓存命中 token，并按北京时间高峰/空闲时段计价（可用 `LLM_DEEPSEEK_RATE_PERIOD` 覆盖）。
- 商汤 SenseNova 生图：无参考图走 `/images/generations`，有参考图走 `/images/edits`；固定关闭水印与提示词扩写。公测期免费，价目表按 ¥0 统计。
- 整库备份/换机迁移：`系统设置 → 备份与迁移` 导出单个 `.lfbak` 文件，使用 AES-256-GCM 加密并由系统签名，包含数据库、任务、账单、上传图、耗时统计、模型与网络配置；恢复前先验签再解密，失败不会修改现有数据。恢复会把当前配置密钥落到 `config/.secret`，避免重启后无法解密模型配置。
- 「模型与密钥」支持分别保存文本模型或生图模型，也可一次保存全部；测试连通性会按已配置项执行。文本测试发一次极简对话，生图测试只请求 `/models` 验证端点与 API Key，不实际生图。
- 「系统设置 → 网络代理」默认关闭；打开开关后才填写 HTTP(S) 代理信息，关闭时不配置代理并清除 `ECOM_LLM_PROXY` / `ECOM_IMAGE_PROXY`。代理作用于文本、生图与汇率请求；不支持 SOCKS5/PAC，代理失败明确报错，不静默直连。
- 「系统设置 → 字号」可分别调整主功能区正文（12–20px）与标题（16–36px），通过 CSS 变量即时生效并保存在本机，不改变图片比例与卡片布局。
- AI 失败会停止并提示重试；规则草稿会标注「AI 未参与」，不伪装成 AI 生成。

## 备份与迁移

- 入口：「系统设置 → 备份与迁移」或应用菜单「文件 → 导出备份 / 从备份恢复」；路径由原生对话框选择。
- 备份文件包含数据库（`app_configs` 清空）、`jobs`、`billing`、`uploads`、`metrics` 与模型/网络配置快照；不含 `logs`、`backups`、`profile`。
- 恢复前先做 HMAC 签名校验，再解密并校验文件 sha256、数据库完整性与 schema 版本；通过后才快照当前库到 `backups/pre-restore-*.db`，旧 `jobs/billing/uploads/metrics/config` 改名保留；成功后自动重启。
- 备份文件的加密/签名密钥是应用级固定材料，用于跨机器恢复和来源格式校验；请把 `.lfbak` 当作敏感文件保管。
- 数据目录迁移先写 `relocation.json`，重启后复制校验，指针最后原子写；失败不改指针、旧目录保留。

## 检查命令

```bash
node --check web/app.js
pnpm typecheck
pnpm test
python3 scripts/validate_data.py
pnpm build:desktop
```

`pnpm build:desktop` 会校验 bundle 含 `node:sqlite`、不含 `better-sqlite3` / `@prisma/client`，并拒绝把上传图、任务、账单、配置、日志打进安装包。

## 分发说明

Windows 使用 per-user NSIS 安装包与绿色解压 zip，卸载/删除程序目录都不删除用户数据；Linux 提供 `deb`（安装需 root）与 `tar.gz`（解压即用）。本期**不做代码签名**：产物为未签名包并附 `SHA256SUMS`，Windows 首次运行可能出现 SmartScreen 提示，请按发布页说明校验哈希后运行。

详细方案与约束见 [`docs/electron-单机化改造方案.md`](docs/electron-单机化改造方案.md)、[`docs/开发规范.md`](docs/开发规范.md)、[`docs/打包与Windows兼容性.md`](docs/打包与Windows兼容性.md) 与 [`AGENTS.md`](AGENTS.md)。
