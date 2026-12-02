/**
 * 数据目录解析、校验与迁移（方案 §5.3）。
 *
 * 只使用 Node API，不 import electron，便于单元测试。
 * 主进程负责原生对话框，本模块负责文件系统操作与状态文件。
 *
 * 状态文件（均位于 appRoot）：
 * - data-location.json：唯一用户级数据目录指针，原子写；
 * - relocation.json：待执行的目录迁移，重启后在服务启动前完成。
 */
import { cp, mkdir, open, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { checkDatabaseIntegrity } from '../src/lib/db/backup.js';

export const DATA_LOCATION_FILE = 'data-location.json';
export const RELOCATION_FILE = 'relocation.json';
export const DATA_MARKER_FILE = '.listingfoundry-data';

const SUBDIRS = ['db', 'uploads', 'jobs', 'billing', 'metrics', 'config', 'logs', 'backups'] as const;
const COPY_ENTRIES = ['db', 'uploads', 'jobs', 'billing', 'metrics', 'config', 'backups'] as const;
const MAX_WINDOWS_PATH = 180;

export interface DataLocationPointer {
  version: 1;
  dataRoot: string;
  updatedAt: string;
}

export type PointerStatus = 'ok' | 'missing' | 'invalid' | 'unavailable';

export interface ResolveDataDirResult {
  dataRoot: string;
  defaultRoot: string;
  isCustom: boolean;
  pointerStatus: PointerStatus;
  error?: string;
}

export interface DataDirContext {
  appRoot: string;
  assetsRoot: string;
  installRoot?: string;
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const handle = await open(tmp, 'w');
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(tmp, file);
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export function defaultDataRoot(appRoot: string): string {
  return path.join(appRoot, 'data');
}

export function pointerFile(appRoot: string): string {
  return path.join(appRoot, DATA_LOCATION_FILE);
}

export function relocationFile(appRoot: string): string {
  return path.join(appRoot, RELOCATION_FILE);
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory();
  } catch {
    return false;
  }
}

/** 两级解析：指针 → 默认目录；指针损坏/目标缺失时不静默回退（由主进程弹窗）。 */
export async function resolveDataDir(appRoot: string): Promise<ResolveDataDirResult> {
  const defaultRoot = defaultDataRoot(appRoot);
  let raw: string;
  try {
    raw = await readFile(pointerFile(appRoot), 'utf8');
  } catch {
    return { dataRoot: defaultRoot, defaultRoot, isCustom: false, pointerStatus: 'missing' };
  }

  let pointer: Partial<DataLocationPointer>;
  try {
    pointer = JSON.parse(raw) as Partial<DataLocationPointer>;
  } catch {
    return {
      dataRoot: defaultRoot,
      defaultRoot,
      isCustom: false,
      pointerStatus: 'invalid',
      error: 'data-location.json 不是合法 JSON',
    };
  }
  const dataRoot = typeof pointer.dataRoot === 'string' ? pointer.dataRoot : '';
  if (pointer.version !== 1 || !dataRoot || !path.isAbsolute(dataRoot)) {
    return {
      dataRoot: defaultRoot,
      defaultRoot,
      isCustom: false,
      pointerStatus: 'invalid',
      error: 'data-location.json 缺少绝对路径或版本不受支持',
    };
  }
  if (!(await isDirectory(dataRoot))) {
    return {
      dataRoot: defaultRoot,
      defaultRoot,
      isCustom: true,
      pointerStatus: 'unavailable',
      error: `数据目录不可用：${dataRoot}`,
    };
  }
  return { dataRoot, defaultRoot, isCustom: true, pointerStatus: 'ok' };
}

export async function writeDataLocation(appRoot: string, dataRoot: string): Promise<void> {
  if (!path.isAbsolute(dataRoot)) throw new Error('数据目录必须是绝对路径');
  await writeJsonAtomic(pointerFile(appRoot), {
    version: 1,
    dataRoot,
    updatedAt: new Date().toISOString(),
  } satisfies DataLocationPointer);
}

export async function clearDataLocation(appRoot: string): Promise<void> {
  await rm(pointerFile(appRoot), { force: true });
}

async function dirStats(dir: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  try {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const nested = await dirStats(full);
        files += nested.files;
        bytes += nested.bytes;
      } else if (entry.isFile()) {
        files += 1;
        bytes += (await stat(full)).size;
      }
    }
  } catch {
    // 不存在时按空目录处理
  }
  return { files, bytes };
}

async function isDirectoryEmpty(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).length === 0;
  } catch {
    return true;
  }
}

async function canWrite(dir: string): Promise<boolean> {
  try {
    const probe = path.join(dir, '.lf-write-test');
    await writeFile(probe, 'ok', 'utf8');
    await unlink(probe);
    return true;
  } catch {
    return false;
  }
}

export interface ValidateOptions {
  /** 允许目标已存在且为空目录（默认 true）。 */
  requireEmpty?: boolean;
  /** 剩余空间下限（字节），由主进程用 statfs 计算后传入。 */
  minFreeBytes?: number;
  freeBytes?: number;
}

/** 目标目录校验：任一失败即中止，原目录继续可用。 */
export async function validateDataDir(
  target: string,
  context: DataDirContext,
  options: ValidateOptions = {},
): Promise<{ ok: boolean; issues: string[] }> {
  const issues: string[] = [];
  if (!path.isAbsolute(target)) {
    return { ok: false, issues: ['目标必须是绝对路径'] };
  }
  if (/^\\\\/.test(target)) issues.push('不支持 UNC 网络路径');
  if (path.parse(target).root === target) issues.push('不能选择文件系统根目录');
  if (target.length > MAX_WINDOWS_PATH) issues.push(`路径过长（>${MAX_WINDOWS_PATH} 字符）`);

  const appRoot = path.resolve(context.appRoot);
  const assetsRoot = path.resolve(context.assetsRoot);
  const resolved = path.resolve(target);
  const defaultRoot = defaultDataRoot(appRoot);
  if (resolved === appRoot) issues.push('不能选择应用数据根目录本身');
  if (isInside(appRoot, resolved) && resolved !== defaultRoot) {
    issues.push('不能选择 appRoot 内部目录（profile/state 不随数据迁移）');
  }
  if (isInside(assetsRoot, resolved) && resolved !== assetsRoot) issues.push('不能选择安装包资源目录内部');
  if (resolved === assetsRoot) issues.push('不能选择安装包资源目录');
  if (context.installRoot && isInside(path.resolve(context.installRoot), resolved)) {
    issues.push('不能选择安装目录内部');
  }
  if (isInside(resolved, appRoot) && resolved !== appRoot) issues.push('不能选择 appRoot 的祖先目录');

  const exists = await isDirectory(resolved);
  if (exists && (options.requireEmpty ?? true) && !(await isDirectoryEmpty(resolved))) {
    issues.push('目标目录必须为空（已有数据的目录请直接打开，不做合并）');
  }

  if (!issues.length) {
    await mkdir(resolved, { recursive: true });
    if (!(await canWrite(resolved))) issues.push('目标目录不可写（或受系统保护）');
    if (options.minFreeBytes && typeof options.freeBytes === 'number' && options.freeBytes < options.minFreeBytes) {
      issues.push('目标磁盘剩余空间不足');
    }
  }
  return { ok: issues.length === 0, issues };
}

export type RelocationMode = 'move' | 'fresh';
export type RelocationPhase = 'pending' | 'copying' | 'verified' | 'switched';

export interface RelocationPlan {
  version: 1;
  mode: RelocationMode;
  from: string;
  to: string;
  phase: RelocationPhase;
  createdAt: string;
}

export async function readRelocation(appRoot: string): Promise<RelocationPlan | null> {
  try {
    const parsed = JSON.parse(await readFile(relocationFile(appRoot), 'utf8')) as Partial<RelocationPlan>;
    if (parsed.version !== 1) return null;
    if (parsed.mode !== 'move' && parsed.mode !== 'fresh') return null;
    if (typeof parsed.from !== 'string' || typeof parsed.to !== 'string') return null;
    return {
      version: 1,
      mode: parsed.mode,
      from: parsed.from,
      to: parsed.to,
      phase: parsed.phase ?? 'pending',
      createdAt: parsed.createdAt ?? new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export async function writeRelocation(appRoot: string, plan: RelocationPlan): Promise<void> {
  await writeJsonAtomic(relocationFile(appRoot), plan);
}

export async function clearRelocation(appRoot: string): Promise<void> {
  await rm(relocationFile(appRoot), { force: true });
}

async function writeMarker(dir: string): Promise<void> {
  await writeFile(
    path.join(dir, DATA_MARKER_FILE),
    `${JSON.stringify({ version: 1, createdAt: new Date().toISOString() }, null, 2)}\n`,
    'utf8',
  );
}

export interface RelocationResult {
  applied: boolean;
  to?: string;
  error?: string;
  /** 旧目录改名后的位置。 */
  previous?: string;
}

function stamp(date = new Date()): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

/**
 * 执行待迁移（服务启动前调用）：
 * - 校验失败/复制中断：删除暂存目录、指针不变、返回 error；
 * - 已写指针但未清 relocation：校验目标后直接清状态；
 * - move 成功后旧目录改名为 *.old-<ts>，保留人工确认。
 */
export async function applyPendingRelocation(
  appRoot: string,
  context: DataDirContext,
): Promise<RelocationResult> {
  const plan = await readRelocation(appRoot);
  if (!plan) return { applied: false };

  if (plan.phase === 'switched') {
    const pointer = await resolveDataDir(appRoot);
    if (pointer.isCustom && path.resolve(pointer.dataRoot) === path.resolve(plan.to) && (await isDirectory(plan.to))) {
      await clearRelocation(appRoot);
      return { applied: true, to: plan.to };
    }
    return { applied: false, error: '迁移已完成但数据目录指针不一致，请重新选择数据目录' };
  }

  const target = path.resolve(plan.to);
  const validation = await validateDataDir(target, context);
  if (!validation.ok) {
    await clearRelocation(appRoot);
    return { applied: false, error: validation.issues.join('；') };
  }

  if (plan.mode === 'fresh') {
    for (const dir of SUBDIRS) await mkdir(path.join(target, dir), { recursive: true });
    await writeMarker(target);
    await writeDataLocation(appRoot, target);
    await clearRelocation(appRoot);
    return { applied: true, to: target };
  }

  const source = path.resolve(plan.from);
  if (!(await isDirectory(source))) {
    await clearRelocation(appRoot);
    return { applied: false, error: `原数据目录不存在：${source}` };
  }

  const staging = `${target}.lf-incoming-${stamp()}`;
  try {
    await writeRelocation(appRoot, { ...plan, phase: 'copying' });
    // 清理上次中断留下的暂存目录，避免同盘出现多个半成品。
    const parent = path.dirname(target);
    const prefix = `${path.basename(target)}.lf-incoming-`;
    for (const entry of await readdir(parent).catch(() => [] as string[])) {
      if (entry.startsWith(prefix)) await rm(path.join(parent, entry), { recursive: true, force: true });
    }
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });

    for (const entry of COPY_ENTRIES) {
      const from = path.join(source, entry);
      if (!(await isDirectory(from))) continue;
      await cp(from, path.join(staging, entry), { recursive: true });
      const sourceStats = await dirStats(from);
      const targetStats = await dirStats(path.join(staging, entry));
      if (sourceStats.files !== targetStats.files || sourceStats.bytes !== targetStats.bytes) {
        throw new Error(`复制校验失败：${entry}（${sourceStats.files}/${sourceStats.bytes}）`);
      }
    }

    // 日志尽力复制，不阻断迁移
    const logsSource = path.join(source, 'logs');
    if (await isDirectory(logsSource)) {
      await cp(logsSource, path.join(staging, 'logs'), { recursive: true }).catch(() => undefined);
    }

    const stagedDb = path.join(staging, 'db', 'listingfoundry.db');
    if (await isDirectory(path.join(staging, 'db'))) {
      const integrity = checkDatabaseIntegrity(stagedDb);
      if (!integrity.ok) throw new Error(`数据库副本校验失败：${integrity.detail}`);
    }

    await writeMarker(staging);
    await writeRelocation(appRoot, { ...plan, phase: 'verified' });

    // 目标此时为空目录（validate 已确认）；同盘 rename 原子替换。
    await rm(target, { recursive: true, force: true });
    await rename(staging, target);
    await writeDataLocation(appRoot, target);
    await writeRelocation(appRoot, { ...plan, phase: 'switched' });
    await clearRelocation(appRoot);

    let previous: string | undefined;
    if (source !== target) {
      previous = `${source}.old-${stamp()}`;
      await rename(source, previous).catch(() => {
        previous = undefined;
      });
    }
    return { applied: true, to: target, ...(previous ? { previous } : {}) };
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    await clearRelocation(appRoot).catch(() => undefined);
    return { applied: false, error: error instanceof Error ? error.message : String(error) };
  }
}
