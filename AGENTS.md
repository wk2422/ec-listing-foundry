# 套图工坊（ListingFoundry）开发规范（项目级，必须遵守）

本规范适用于本项目**全部存量代码与后续新增代码**。适配器层之外，不允许出现针对某个模型供应商的专用分支。

## 1. 配置隔离

- 生图配置只读 `IMAGE_*`（含 `IMAGE_TASK_*`）；文本/识图配置只读 `LLM_*`。
- 业务代码不得直接读取 `ARK_API_KEY` / `OPENAI_API_KEY` / `SENSENOVA_API_KEY` / `PROXY_*` / `TASK_*` 等厂商私有变量。
- 旧变量仅在 `src/lib/ai/*` 与 `src/lib/llm/*` 的适配器内作为兼容回退，不得向业务层扩散。
- 密钥只写入本地 `.env`，不得提交、打印或用于日志。

## 2. 分层边界

- `src/lib/ai/*`、`src/lib/llm/*` 是适配层：允许出现厂商名、端点、协议差异、环境变量回退。
- `src/lib/compile/*`、`src/lib/workflow/*`、`src/lib/plan/*`、`src/lib/job/*`、`server/index.ts`、`web/*` 是业务层：只能调用统一接口，不得判断具体供应商。
- 非标准协议（如任务式生图的创建→轮询→下载）只允许封装在适配器内部。

## 3. 能力开关，不做供应商判断

- 禁止：`if (provider.id === 'ark' | 'sensenova' | 'openai' | 'task')`。
- 正确做法：在 `ImageProvider` / `LlmProvider` 或其配置上声明能力，例如 `simulatedDelayMs`、`supportsReferenceImages`、`jsonMode`、`sizeFor`。
- 新增能力时，先问“这是模型能力还是实验配置”，把它做成显式开关。

## 4. 响应归一

- 图片统一返回 `Buffer + mime + meta`，由调用方决定落盘或转 data URL。
- 文本统一返回 `text + json?`；JSON 解析统一走宽松回退，不假设模型一定遵守 `response_format`。
- 生图 `url` / `b64_json`、聊天 `content` / `reasoning_content` 等差异在适配器内消化。

## 5. AI 生成边界（新流程）

- **不再有事实层**：不得新增 `factSchema`、事实表、事实校对、事实缺口、事实推断、事实门槛或事实证据编号。
- **不再有固定答案库**：品类包只保留购买决策路径、卖点维度、合规红线、图位策略与详情配方；不得新增固定主图/详情候选库，也不得把品类视觉规范作为最终结果。
- **AI 负责内容**：商品描述、卖点候选、整套视觉策略、每张图的画面内容，均由模型结合商品描述、图片、平台、卖点生成。
- **代码负责格式**：提示词标签、段落顺序、画质句、产品一致性句、主体占比、无文字句、负向词底线、比例，由渲染器固定输出；AI 不能增删段落或修改固定句。
- **先全局后单张**：所有图位共享同一套背景、光源方向、色板、材质基调；单张内容不得另起一套风格。
- **全局策略可修改**：人可以确认、重新生成、直接改策略内容；改完策略后，已生成的提示词必须标记过期并重新生成。

## 6. 降级必须存在

- 任何新功能必须定义“模型不可用/参数不支持/返回异常”时的确定性行为。
- AI 失败默认**停止并提示重试**，不得静默回退到固定候选或固定视觉规范。
- 用户手动选择“规则草稿”时，才允许生成中性安全兜底；界面和导出必须标注“AI 未参与”，不得伪装成 AI 生成。
- 无密钥、未配置能力、模型报错都不能让主流程崩溃；返回明确提示或用户可选择的兜底。

## 7. 测试矩阵

- 新增模型能力时，至少覆盖“支持”和“不支持”两种 provider 的 fake 测试。
- 必须覆盖：AI 策略失败、提示词内容失败、格式非法、候选/图位不齐、全局一致性、平台约束、规则草稿来源标记。
- `tests/conventions.test.ts` 静态检查供应商分支与越权环境变量；改动适配层以外的相关代码时必须保持通过。
- 变更规范时同步更新 `docs/开发规范.md`、`AGENTS.md` 和 README。

## 8. 提交前检查

1. `node --check web/app.js`
2. `tsc --noEmit`
3. `tsx --test tests/*.test.ts`
4. `python3 scripts/validate_data.py`
5. 确认没有新增 `provider.id === ...` 业务分支
6. 确认没有把密钥写入非 `.env` 文件
7. 确认没有重新引入事实层、固定候选库或固定品类视觉规范

## 9. 单机版（electron 分支）附加约束

### 9.1 路径

- 数据/资源路径唯一出口是 `src/lib/runtime/paths.ts`；`server/app.ts` 与 `src/lib/*` 不得再出现 `process.cwd()`（CLI 入口 `server/index.ts`、`src/lib/runtime/`、`src/lib/db/` 例外）。
- 桌面版由 Electron 主进程**显式传入** `dataRoot` / `assetsRoot`，不读取 `ECOM_DATA_DIR` / `ECOM_ASSETS_DIR`；这两个变量只保留给 CLI/dev 与测试。
- `dataRoot` 可写：DB / uploads / jobs / billing / metrics（本地耗时统计，仅用于估算倒计时）/ config / logs / backups；`assetsRoot` 只读：品类包 / 模板 / 规则 / schemas / manifest / db migrations。两者必须同时传，只传一个会回退到同一目录。

### 9.2 SQLite

- `node:sqlite` 与 SQL 只允许出现在 `src/lib/db/`；业务层只调用 repository（`persist.ts` / `app-config.ts` / `backup.ts`）。Windows 7/8 32 位（Electron 22 / Node 16）没有 `node:sqlite` 时，`driver.ts` 自动回退到 `sqlite-legacy.ts` 的 `node-sqlite3-wasm` 后端；两边都必须保持同一套 repository 接口。
- 迁移文件在 `data/db/migrations/*.sql`，运行时由 `src/lib/db/migrate.ts` 执行；迁移前 `VACUUM INTO` 备份，失败回滚，**不得静默建空库**。
- Schema 改动流程：改 `prisma/schema.prisma` → `DATABASE_URL="file:./dev.db" pnpm prisma migrate diff ...` → 新增 `000N_*.sql`。Prisma 只做开发期建模，运行时不得 import `@prisma/client`。
- `String[]` 用 TEXT JSON（`encodeList` / `decodeList`）；SQLite 不接受 boolean 绑定，用 0/1。

### 9.3 Electron 边界

- 只有 `electron/` 可以 `import 'electron'`；`server/` 与 `src/lib/` 不感知 Electron，桌面能力通过 `StartServerOptions.desktop` 回调注入。
- 页面继续走同源 HTTP + SSE，保持 `contextIsolation` / `sandbox` / `nodeIntegration:false`，不引入 preload 直连。
- 桌面版只监听 `127.0.0.1:<持久端口>`；`/api/*` 与 `/uploads/*` 必须校验一次性 token；token 不落盘、不写日志。
- 数据目录迁移：先写 `appRoot/relocation.json`，重启后在服务启动前执行；指针 `data-location.json` 最后原子写；旧目录改名保留，失败不得改指针。

### 9.4 配置、密钥与备份

- 配置读取顺序：DB `app_configs` → `config/*.enc` → 环境变量 → 默认值；保存时 DB 成功即完成，DB 失败才写本地加密文件，并在 `storage` 字段体现。
- 密钥优先 `safeStorage`（Windows DPAPI / Linux keyring），不可用才回退 `config/.secret`（0600）；明文密钥不得进 DB、日志、备份。
- 网络代理默认关闭；开关打开后才配置 HTTP(S) 代理。`getRuntimeModelEnv()` 负责注入/删除 `ECOM_LLM_PROXY` / `ECOM_IMAGE_PROXY`；关闭或直连必须删除旧变量，代理失败明确报错，不静默直连。
- 导出备份为单个 `.lfbak`：AES-256-GCM 加密 + HMAC-SHA256 签名；包含 DB（清空 `app_configs`）+ jobs + billing + uploads + metrics + 模型/网络便携配置快照；不含 logs/backups/profile。入口为「系统设置 → 备份与迁移」或应用菜单，路径由桌面回调的原生对话框选择，页面不提交路径。
- 恢复备份必须先关闭服务与 SQLite 连接；先验签（确认是系统导出）再解密，再校验逐文件 sha256、DB integrity 与 schema 版本；通过后才把当前库快照到 `backups/pre-restore-*.db`，旧 `jobs/billing/uploads/metrics/config` 改名保留；配置用当前机器密钥重新加密后写回；全部成功后写 `.restore-pending.json`，首启提示后删除。
- 备份文件中的 API Key 与代理密码必须处于加密载荷内，禁止明文出现在 `.lfbak` 头部、日志或临时明文文件中；加密/签名密钥为应用级固定材料，需在文档中说明其边界。
- 恢复后缺上传图导致的任务不得静默续跑：用 `planJobResume()` 标记 `blocked` 并提示重新上传。
- 生成前用 `src/lib/storage/space.ts` 检查 dataRoot 剩余空间（至少 512MB），不足返回 507，不阻塞 CLI 之外的启动。

### 9.5 测试与提交前检查

新增/必须保持通过的测试：

- `tests/runtime-paths.test.ts`、`tests/db-migrate.test.ts`、`tests/db-sqlite.test.ts`；
- `tests/server-start.test.ts`、`tests/network-config.test.ts`、`tests/model-config-db.test.ts`；
- `tests/data-dir.test.ts`、`tests/backup.test.ts`、`tests/backup-restore.test.ts`；
- `tests/storage-space.test.ts`、`tests/job-resume.test.ts`；
- `tests/model-check.test.ts`、`tests/prompt-request.test.ts`；
- `tests/conventions.test.ts` 静态检查：业务层 `process.cwd()`、`node:sqlite` 越界、`@prisma/client` 进入运行时、`PROXY_*`/`TASK_*` 越权读取。

提交前：

1. `node --check web/app.js`
2. `tsc --noEmit`
3. `tsx --test tests/*.test.ts`
4. `python3 scripts/validate_data.py`
5. `pnpm build:desktop`（确认 bundle 含 `node:sqlite` 与 `node-sqlite3-wasm`、不含 `better-sqlite3` / `@prisma/client`）
6. `node scripts/build-win.mjs`（独立 Node.js ≥22.13；同时生成 Windows 10/11 x64 与 Windows 7/8 ia32 的 NSIS + 绿色 zip + SHA256SUMS）
7. 确认没有新增 `provider.id === ...`、`process.cwd()`、明文密钥或 SQL 越界
