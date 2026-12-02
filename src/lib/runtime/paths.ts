/**
 * 运行时路径唯一出口。
 *
 * 桌面版由 Electron 主进程在启动服务前显式传入 dataRoot / assetsRoot；
 * CLI 与测试未配置时回退到 ECOM_* 环境变量与仓库根目录下的 data/，
 * 保证 `pnpm dev` 与 tests/* 行为不变。
 *
 * 规则（方案 §5.1）：
 * 1. 所有路径在调用时解析，禁止在模块顶层固化 process.cwd()；
 * 2. 桌面版不读取用户环境变量，只使用 startServer 显式传入的路径；
 * 3. dataRoot 可写（DB/上传图/任务/账单/配置/日志/备份）；
 *    assetsRoot 只读（品类包/模板/规则/schemas/manifest/db migrations）。
 */
import path from 'node:path';

export interface RuntimePaths {
  /** 可写数据根。 */
  dataRoot: string;
  /** 只读资源根：品类包 / 模板 / 平台规则 / schemas / manifest / db/migrations。 */
  assetsRoot: string;
  dbDir: string;
  dbFile: string;
  migrationsDir: string;
  backupsDir: string;
  uploadsDir: string;
  jobsDir: string;
  billingDir: string;
  /** 本地运行统计（如视觉策略成功耗时），用于估算倒计时；不属于业务数据。 */
  metricsDir: string;
  configDir: string;
  logsDir: string;
}

export interface RuntimePathInput {
  dataRoot?: string;
  assetsRoot?: string;
  migrationsDir?: string;
}

function devDataRoot(): string {
  return path.resolve(process.cwd(), 'data');
}

function resolveDataRoot(input?: string): string {
  if (input) return path.resolve(input);
  if (process.env.ECOM_DATA_DIR) return path.resolve(process.env.ECOM_DATA_DIR);
  return devDataRoot();
}

function resolveAssetsRoot(input: string | undefined, dataRoot: string): string {
  if (input) return path.resolve(input);
  if (process.env.ECOM_ASSETS_DIR) return path.resolve(process.env.ECOM_ASSETS_DIR);
  // 旧语义：ECOM_DATA_DIR 同时作为资源目录（CLI/dev 兼容）。
  if (process.env.ECOM_DATA_DIR) return path.resolve(process.env.ECOM_DATA_DIR);
  return dataRoot;
}

function buildPaths(input: RuntimePathInput): RuntimePaths {
  const dataRoot = resolveDataRoot(input.dataRoot);
  const assetsRoot = resolveAssetsRoot(input.assetsRoot, dataRoot);
  const dbDir = path.join(dataRoot, 'db');
  return {
    dataRoot,
    assetsRoot,
    dbDir,
    dbFile: path.join(dbDir, 'listingfoundry.db'),
    migrationsDir: input.migrationsDir
      ? path.resolve(input.migrationsDir)
      : path.join(assetsRoot, 'db', 'migrations'),
    backupsDir: path.join(dataRoot, 'backups'),
    uploadsDir: path.join(dataRoot, 'uploads'),
    jobsDir: path.join(dataRoot, 'jobs'),
    billingDir: path.join(dataRoot, 'billing'),
    metricsDir: path.join(dataRoot, 'metrics'),
    configDir: path.join(dataRoot, 'config'),
    logsDir: path.join(dataRoot, 'logs'),
  };
}

let current: RuntimePaths | null = null;

/** 由 startServer() 最先调用；Electron 主进程显式传入 dataRoot / assetsRoot。 */
export function configureRuntime(input: RuntimePathInput = {}): RuntimePaths {
  current = buildPaths(input);
  return current;
}

/** 未配置时按 dev 默认值即时解析，不缓存到模块顶层。 */
export function getRuntimePaths(): RuntimePaths {
  if (!current) current = buildPaths({});
  return current;
}

/** 仅测试使用：清空已配置路径，下一次 getRuntimePaths() 重新解析环境变量。 */
export function resetRuntimePaths(): void {
  current = null;
}

/** 计算而不落地，用于校验目标目录等场景。 */
export function pathsFor(dataRoot: string, assetsRoot?: string): RuntimePaths {
  return buildPaths({ dataRoot, ...(assetsRoot ? { assetsRoot } : {}) });
}
