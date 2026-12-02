# 打包与 Windows 兼容性（10/11 64 位 + 7/8 32 位）

## 结论

- **Windows 10 / 11 64 位**：Electron 45.5.0（官方支持 Windows 10 及以上 x64/arm64）。
- **Windows 7 SP1 / 8 / 8.1 32 位**：Electron 22.3.27（最后一个支持 Windows 7/8 的大版本），也可在 64 位系统运行。
- 之前「无法编译出 Windows 10/11 安装程序」不是 Electron 版本不兼容，而是构建链路的问题。

## Windows 10/11 构建链路修复记录

1. **electron-builder 重新下载 Electron**：默认按 `package.json` 的 Electron 版本去 GitHub 下载 `electron-v45.5.0-win32-x64.zip`，国内网络经常在下载阶段 `ECONNRESET`。
   - 修复：`electron-builder.yml` 增加 `electronDist: node_modules/electron/dist`，直接复用 `pnpm install` 装好的运行时。
2. **在 Electron 内置 Node 里打包**：如果构建终端带有 `ELECTRON_RUN_AS_NODE=1`，electron-builder 读取 `.asar` 时会把归档当目录，报 `ENOENT ... app.asar` 或 `EISDIR`。
   - 修复：`scripts/build-win.mjs` 检测 `process.versions.electron` 并直接拒绝，要求使用独立的 Node.js ≥ 22.13。
3. **缺少 pnpm**：electron-builder 需要调用 `pnpm list --prod --json` 解析生产依赖。
   - 修复：打包前检查 `pnpm --version`，失败时给出明确提示。
4. **Electron 二进制缺失**：pnpm 11 默认不执行未审批的 install 脚本；`node_modules/electron/dist` 不存在时改用 `node node_modules/electron/install.js`（或 `pnpm rebuild electron`）补装。
5. **首次打包需要 NSIS 工具链**：electron-builder 会下载 NSIS / winCodeSign 到 `%LOCALAPPDATA%\electron-builder\Cache`。离线机器需先在有网环境完成一次打包，或预置缓存。

## Windows 7/8 32 位为什么用 Electron 22

- Electron 23（Chromium 110）起不再支持 Windows 7/8/8.1，因此只能用 22.x。
- Electron 22 内置 **Node.js 16**：
  - 没有 `node:sqlite`：`src/lib/db/driver.ts` 在运行时自动回退到 `node-sqlite3-wasm`（SQLite 的 WebAssembly 构建，带真实文件系统访问），业务层仍只调用 repository。
  - 没有全局 `fetch` 与 `AbortSignal.timeout`：`src/lib/runtime/node-compat.ts` 用 `undici` 补齐，仅在缺失时生效。
- `scripts/fetch-electron-legacy.mjs` 从 npmmirror / GitHub 下载 `electron-v22.3.27-win32-ia32.zip` 到 `.cache/`（不提交 git），`electron-builder.legacy.yml` 通过 `electronDist` 复用它。
- 打包时 `ECOM_BUILD_TARGET=node16` 让 esbuild 把语法降到 Node 16；现代构建仍是 `node24`。

### 旧系统注意事项

- Windows 7 必须是 SP1，并安装 KB2999226（Universal C Runtime）与 SHA-2 代码签名支持。
- Electron 22 / Chromium 108 已停止安全更新，只有无法升级系统的机器才建议使用该版本。
- `node-sqlite3-wasm` 用 `<db>.lock` 目录模拟文件锁；进程被强杀会残留锁。`driver.ts` 通过 `<db>.owner` 里的 PID 判断持有者是否存活，自动清理异常退出的残留锁，避免“database is locked”卡死。
- 该版本的数据目录同样是 `%LOCALAPPDATA%\ListingFoundry`，可与 64 位版本共用数据，但不要同时运行两个版本。

## 产物

| 产物 | 适用系统 |
| --- | --- |
| `release/ListingFoundry-<版本>-windows-win10-11-x64.exe` | Windows 10/11 x64 NSIS 安装包（per-user，无需管理员） |
| `release/ListingFoundry-<版本>-windows-win10-11-x64.zip` | Windows 10/11 x64 绿色解压包 |
| `release/ListingFoundry-<版本>-windows-win7-8-ia32.exe` | Windows 7 SP1/8/8.1 32 位安装包 |
| `release/ListingFoundry-<版本>-windows-win7-8-ia32.zip` | Windows 7 SP1/8/8.1 32 位绿色解压包 |
| `release/SHA256SUMS.txt` | 全部产物的 SHA256 |

命名格式：`项目名-版本号-平台名-系统类型.扩展名`，例如 `ListingFoundry-0.1.2-windows-win10-11-x64.exe`。

## 0.1.2 实测记录（2026-12-02）

测试对象是 `release/` 下按新命名生成的产物，使用本地假模型服务（OpenAI 兼容 `/v1/chat/completions`、`/v1/images/generations`）驱动真实 UI 流程，通过 Chrome DevTools Protocol 操作页面。

| 测试对象 | 流程 | 结果 |
| --- | --- | --- |
| `ListingFoundry-0.1.2-windows-win10-11-x64`（解压目录） | 2 次完整流程 + 重启 | 通过 |
| `ListingFoundry-0.1.2-windows-win7-8-ia32`（解压目录） | 2 次完整流程 + 重启 | 通过 |
| `ListingFoundry-0.1.2-windows-win10-11-x64.zip`（解压后运行） | 2 次完整流程 + 重启 | 通过 |
| `ListingFoundry-0.1.2-windows-win7-8-ia32.zip`（解压后运行） | 2 次完整流程 + 重启 | 通过 |

每次完整流程覆盖：上传商品图 → AI 识图 → 生成 6 条卖点 → 选 3 条 → 生成 15 个图位的视觉策略 → 图位确认 → 生成 15 条提示词 → 生成 15 张图（全部可访问、HTTP 200）→ 营销文案 → 主图/详情分页切换。重启后任务记录、模型配置均保留；Windows 7/8 构建重启时自动清理 WebAssembly SQLite 的残留锁。

### 配置密钥回退修复（实测发现）

在没有可用系统密钥环的会话里，`secret.bin` 可能无法解密。旧逻辑会静默重新生成 `secret.bin`，导致已保存的模型 Key 永久无法解密。现在：

- 解密失败时**保留** `secret.bin`，改用 `config/.secret` 并写入日志；
- 后续保存的配置在每次启动都能正常解密；
- 实测连续 3 次启动，`secret.bin` 哈希保持不变，第二次启动后保存的模型配置可跨重启读取。

绿色包解压后双击 `启动套图工坊.cmd` 或 `ListingFoundry.exe` 即可运行；用户数据在 `%LOCALAPPDATA%\ListingFoundry`，删除程序目录不会删除数据。

## 复现与验证

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm dist:win              # 同时打 10/11 x64 与 7/8 ia32
pnpm dist:win:modern       # 只打 10/11 x64
pnpm dist:win:legacy       # 只打 7/8 ia32
```

`pnpm dist:win` 实际执行 `node scripts/build-win.mjs`：

1. 检查 Node / pnpm / 本地 Electron 运行时；
2. 用 `ECOM_BUILD_TARGET=node24` 生成现代 bundle，electron-builder 产出 x64 安装包与 zip；
3. 检查/下载 Electron 22.3.27，用 `ECOM_BUILD_TARGET=node16` 重新生成 bundle，产出 ia32 安装包与 zip；
4. 校验四个产物存在并写入 `SHA256SUMS.txt`。

## 生产环境模型默认值

- 打包版 `app.isPackaged === true`，服务端 `production` 为真，`ECOM_ENV=production`。
- 没有保存过模型配置时：文本模型与生图模型都默认「不使用」，`textReady/imageReady/ready` 均为 `false`。
- 主界面顶部持续显示「请先配置或导入模型与密钥」，AI 操作前会先检查配置。
- 「重置模型与密钥」写入显式的 none 配置，而不是删除记录，避免重置后又回落到 `.env` 旧密钥。

## 提示词「请求不合法」修复记录

排查发现两类问题，都会让一个本来正常的提示词请求被 400 拒绝：

1. **前端二次拆分把策略改坏**：视觉风格页允许按顿号/逗号/换行拆条，`readStrategyForm()` 在第 4 步「图位确认」没有这些输入框时仍会把草稿数组 join 再 split。模型把两条约束写成一个带换行的字符串时，会拆出 1 字碎片（`composition` / `consistencyRules` 要求至少 2 字），整个请求被拒。
   - 修复：只有页面上确实存在对应输入框时才读取并拆分；否则保留草稿原数组。
2. **策略未覆盖全部图位**：视觉策略生成中断或模型漏图位时，第 4 步用空字段兜底，用户补完内容后提交，服务端仍会因缺少字段/图位报「请求不合法」。
   - 修复：前端提交前用 `promptRequestIssues()` 做完整检查（商品信息、卖点、图位、策略），缺图位直接提示「视觉策略缺少图位「白底图」，请返回视觉风格页重新生成」；服务端 `promptStrategyIssues()` 再校验一次，返回 `INCOMPLETE_STRATEGY` 和中文原因，不再出现不可读的英文路径。
3. **裁剪按码点而非 UTF-16**：`[...text].slice(0, 60)` 对 emoji / 生僻字裁剪后仍可能超过 zod 的 `.length` 上限；现在按 UTF-16 长度裁剪。
4. **错误信息中文化**：`describePromptIssues()` 把 `Required`、`String must contain at least N character(s)` 等翻译成「不能为空」「至少 N 个字」，并给字段中文名。

## 提示词「部分失败」的常驻提示（0.1.2）

提示词流式生成按图位分块请求。某个图位连续失败时，服务端会先回传已完成图位的 `partial`，再以 `error` 结束整条流——这是对的，但前端第 5 步只把错误写进 `state.strategyError` 并弹 3 秒 toast，而第 5 步不渲染该字段。结果：页面停在「12/15」，看起来一切正常，`生成 →` 仍可点，点下去只会静默生成 12 张。修复：

- **常驻错误条**：第 5 步按「参与生成的图位」与「已编译提示词」求差集，只要有缺口就渲染红色常驻提示，列出具体图位名，不再依赖 toast；错误事件与流被中断（只有 `partial` 没有 `done`/`error`）都会进入同一提示。
- **阻止生图**：`generateImages()` 生成前再校验一次缺口，缺任何一张就阻止提交并回到提示词页；第 5 步的「生成 →」与结果页的「生成本套」在缺口存在时直接禁用。
- **可恢复**：「补齐缺失提示词」只对缺失图位重新流式生成，合并进已有编译结果，并保留用户已勾选的图位；「全部重新生成」走原路径。
- **服务端契约有测试**：`tests/prompt-stream.test.ts` 断言单个图位失败时抛 `PROMPT_FAILED`、失败前已完成的图位仍先回传、失败图位不出现在已回传结果中。

针对性测试用假模型服务在第 5 步注入失败：让第 11 个图位起的画面内容请求返回 500，页面停在 **8/15**（主图 5 + 详情 3），出现常驻红色提示并列出 7 个缺失图位，「生成 →」被禁用；把按钮强制解除禁用再点击也不会提交生图任务，并回到提示词页保留提示。关掉注入点后点「补齐缺失提示词」，补齐到 **15/15**、提示消失、按钮恢复可用；继续生成得到 15/15 张成图（任务 `BDT8DKM2`，`done=15 / failed=0`）。
